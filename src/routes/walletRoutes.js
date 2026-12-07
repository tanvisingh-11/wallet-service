'use strict';

const express = require('express');
const service = require('../services/walletService');
const { ValidationError } = require('../utils/errors');
const { parsePaging, parseSort } = require('../utils/validate');
const { readIdempotencyKey } = require('../utils/idempotency');
const { csvRow } = require('../utils/csv');

const router = express.Router();

// Express 5 forwards rejected promises from async handlers to the error middleware.

function sendCommandResult(res, { result, replayed }) {
  // Tells the client this is a stored response to an earlier identical request.
  if (replayed) res.set('Idempotent-Replayed', 'true');
  res.status(200).json(result);
}

// 1. Initialize wallet
router.post('/setup', async (req, res) => {
  const idempotencyKey = readIdempotencyKey(req);
  sendCommandResult(res, await service.setupWallet(req.body, { idempotencyKey }));
});

// 2. Credit / Debit
router.post('/transact/:walletId', async (req, res) => {
  const idempotencyKey = readIdempotencyKey(req);
  sendCommandResult(res, await service.transact(req.params.walletId, req.body, { idempotencyKey }));
});

function requireWalletId(query) {
  const { walletId } = query;
  if (walletId === undefined || walletId === '') throw new ValidationError('walletId is required');
  return walletId;
}

// 3. Fetch transactions (body is an array, exactly as specified).
//    Optional extras for the UI: sortBy=date|amount, order=asc|desc.
//    Total row count is returned in the X-Total-Count header.
router.get('/transactions', async (req, res) => {
  const walletId = requireWalletId(req.query);
  const { skip, limit } = parsePaging(req.query);
  const { sortBy, order } = parseSort(req.query);
  const { items, total } = await service.listTransactions(walletId, { skip, limit, sortBy, order });
  res.set('X-Total-Count', String(total));
  res.status(200).json(items);
});

// CSV export of ALL transactions for a wallet (streamed, so memory use stays flat).
const CSV_COLUMNS = ['id', 'walletId', 'amount', 'balance', 'description', 'date', 'type'];

/** Resolves when the socket can take more data, or false if the client went away. */
function waitForDrain(res) {
  return new Promise((resolve) => {
    const done = (ok) => {
      res.off('drain', onDrain);
      res.off('close', onClose);
      resolve(ok);
    };
    const onDrain = () => done(true);
    const onClose = () => done(false);
    res.once('drain', onDrain);
    res.once('close', onClose);
  });
}

router.get('/transactions/export', async (req, res) => {
  const walletId = requireWalletId(req.query);
  const { sortBy, order } = parseSort(req.query);
  // Validates walletId as an ObjectId, so it is safe to put in the header below.
  const cursor = await service.transactionCursor(walletId, { sortBy, order });

  res.status(200);
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', `attachment; filename="transactions-${walletId}.csv"`);
  res.write(csvRow(CSV_COLUMNS));

  try {
    for await (const doc of cursor) {
      if (res.destroyed) break; // client disconnected: stop reading from the DB
      const t = service.transactionDTO(doc);
      const row = CSV_COLUMNS.map((c) => (c === 'date' ? new Date(t.date).toISOString() : t[c]));
      if (!res.write(csvRow(row)) && !(await waitForDrain(res))) break;
    }
    if (!res.destroyed) res.end();
  } catch (err) {
    // Headers are already sent; the only safe thing left is to abort the stream.
    req.log?.error('csv_export_failed', { err: err.message });
    res.destroy(err);
  } finally {
    await cursor.close().catch(() => {});
  }
});

// 4. Get wallet
router.get('/wallet/:id', async (req, res) => {
  res.status(200).json(await service.getWallet(req.params.id));
});

module.exports = router;
