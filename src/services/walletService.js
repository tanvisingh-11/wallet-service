'use strict';

const mongoose = require('mongoose');
const Wallet = require('../models/wallet');
const Transaction = require('../models/transaction');
const { config } = require('../config');
const { toUnits, fromUnits, MAX_UNITS } = require('../utils/money');
const {
  ValidationError,
  NotFoundError,
  InsufficientFundsError,
  IdempotencyConflictError,
} = require('../utils/errors');
const { validateName, validateDescription, toObjectId } = require('../utils/validate');
const { requestHash, isIdempotencyConflict } = require('../utils/idempotency');

/**
 * Options for every money-moving transaction:
 * - snapshot reads + majority writes: once we answer 200, the write survives a
 *   primary failover (w:1 could be rolled back after we told the client "done").
 * - the driver's withTransaction helper retries TransientTransactionError
 *   (write conflicts between concurrent requests on the same wallet) and
 *   UnknownTransactionCommitResult (network blip during commit) for us.
 */
const TXN_OPTIONS = {
  readPreference: 'primary',
  readConcern: { level: 'snapshot' },
  writeConcern: { w: 'majority' },
  maxCommitTimeMS: 10_000,
};

const runInTransaction = (work) => mongoose.connection.transaction(work, TXN_OPTIONS);

// ---------- DTOs (DB shape -> API shape) ----------

function walletDTO(w) {
  return { id: String(w._id), balance: fromUnits(w.balance), name: w.name, date: w.date };
}

function transactionDTO(t) {
  return {
    id: String(t._id),
    walletId: String(t.walletId),
    amount: fromUnits(t.amount),
    balance: fromUnits(t.balance),
    description: t.description,
    date: t.date,
    type: t.type,
  };
}

// ---------- Idempotent replays ----------

/** Rebuilds the original POST /setup response for a wallet created with `key`. */
async function replaySetup(key, hash) {
  const wallet = await Wallet.findOne({ idempotencyKey: key }).lean();
  if (!wallet) return null;
  if (wallet.requestHash !== hash) throw new IdempotencyConflictError();
  const setupTxn = await Transaction.findOne({ walletId: wallet._id })
    .sort({ date: 1, _id: 1 })
    .lean();
  return {
    id: String(wallet._id),
    balance: fromUnits(setupTxn ? setupTxn.balance : wallet.balance),
    transactionId: setupTxn ? String(setupTxn._id) : null,
    name: wallet.name,
    date: wallet.date,
  };
}

/** Rebuilds the original POST /transact response for a transaction created with `key`. */
async function replayTransact(walletId, key, hash) {
  const txn = await Transaction.findOne({ walletId, idempotencyKey: key }).lean();
  if (!txn) return null;
  if (txn.requestHash !== hash) throw new IdempotencyConflictError();
  return { balance: fromUnits(txn.balance), transactionId: String(txn._id) };
}

// ---------- Commands ----------

/**
 * POST /setup
 * Creates the wallet and its opening "Setup" CREDIT transaction atomically, so
 * the ledger always sums to the wallet balance from the very first entry.
 *
 * Returns { result, replayed }. `replayed` is true when the Idempotency-Key was
 * seen before and the original response is being returned.
 */
async function setupWallet({ name, balance } = {}, { idempotencyKey } = {}) {
  const cleanName = validateName(name);
  const units = balance === undefined || balance === null || balance === '' ? 0 : toUnits(balance, 'balance');
  if (units < 0) throw new ValidationError('balance cannot be negative');

  const hash = idempotencyKey ? requestHash({ op: 'setup', name: cleanName, balance: units }) : undefined;

  if (idempotencyKey) {
    const replay = await replaySetup(idempotencyKey, hash);
    if (replay) return { result: replay, replayed: true };
  }

  let wallet;
  let txn;
  try {
    await runInTransaction(async (session) => {
      const date = new Date();
      [wallet] = await Wallet.create(
        [{ name: cleanName, balance: units, date, idempotencyKey, requestHash: hash }],
        { session },
      );
      [txn] = await Transaction.create(
        [{ walletId: wallet._id, amount: units, balance: units, description: 'Setup', type: 'CREDIT', date }],
        { session },
      );
    });
  } catch (err) {
    // A concurrent duplicate committed first: its transaction won, ours was rolled back.
    if (idempotencyKey && isIdempotencyConflict(err)) {
      const replay = await replaySetup(idempotencyKey, hash);
      if (replay) return { result: replay, replayed: true };
    }
    throw err;
  }

  return {
    result: {
      id: String(wallet._id),
      balance: fromUnits(wallet.balance),
      transactionId: String(txn._id),
      name: wallet.name,
      date: wallet.date,
    },
    replayed: false,
  };
}

/**
 * POST /transact/:walletId
 *
 * Race conditions:
 *  1. The balance change is ONE atomic conditional update:
 *       findOneAndUpdate({ _id, balance: { $gte: debit } }, { $inc: { balance: delta } })
 *     The check and the write happen together, so two concurrent debits can
 *     never both spend the same money (no lost updates, no overdraft).
 *  2. The update and the ledger insert run in one multi-document transaction:
 *     the "balance after" stored on the transaction always equals the balance
 *     produced by that exact update, and a failure leaves no partial write.
 *     Concurrent writers to the same wallet get a WriteConflict, which the
 *     driver retries, so writes to one wallet are effectively serialised.
 *
 * Duplicate requests (Idempotency-Key):
 *  3. A key that was already used returns the original response (no 2nd charge).
 *  4. Two identical requests racing each other: both may pass step 3, but the
 *     ledger insert of the loser violates the unique (walletId, idempotencyKey)
 *     index, so its whole transaction, including the $inc, is rolled back,
 *     and it returns the winner's response.
 */
async function transact(walletIdParam, { amount, description } = {}, { idempotencyKey } = {}) {
  const walletId = toObjectId(walletIdParam);
  const delta = toUnits(amount, 'amount');
  if (delta === 0) throw new ValidationError('amount must be non-zero');
  const cleanDescription = validateDescription(description);
  const type = delta > 0 ? 'CREDIT' : 'DEBIT';

  const hash = idempotencyKey
    ? requestHash({ op: 'transact', walletId: String(walletId), amount: delta, description: cleanDescription })
    : undefined;

  if (idempotencyKey) {
    const replay = await replayTransact(walletId, idempotencyKey, hash);
    if (replay) return { result: replay, replayed: true };
  }

  // Debit: there must be enough money. Credit: balance must stay within MAX_UNITS.
  const balanceGuard = delta < 0 ? { $gte: -delta } : { $lte: MAX_UNITS - delta };

  let result;
  try {
    await runInTransaction(async (session) => {
      const wallet = await Wallet.findOneAndUpdate(
        { _id: walletId, balance: balanceGuard },
        { $inc: { balance: delta } },
        { new: true, session, lean: true, projection: { balance: 1 } },
      );

      if (!wallet) {
        const exists = await Wallet.exists({ _id: walletId }).session(session);
        if (!exists) throw new NotFoundError('Wallet not found');
        if (delta < 0) throw new InsufficientFundsError();
        throw new ValidationError('Credit would exceed the maximum wallet balance');
      }

      const [txn] = await Transaction.create(
        [{
          walletId,
          amount: delta,
          balance: wallet.balance,
          description: cleanDescription,
          type,
          date: new Date(),
          idempotencyKey,
          requestHash: hash,
        }],
        { session },
      );
      result = { balance: fromUnits(wallet.balance), transactionId: String(txn._id) };
    });
  } catch (err) {
    if (idempotencyKey && isIdempotencyConflict(err)) {
      const replay = await replayTransact(walletId, idempotencyKey, hash);
      if (replay) return { result: replay, replayed: true };
    }
    throw err;
  }

  return { result, replayed: false };
}

// ---------- Queries ----------

async function getWallet(idParam) {
  const wallet = await Wallet.findById(toObjectId(idParam))
    .select({ name: 1, balance: 1, date: 1 })
    .maxTimeMS(config.queryTimeoutMs)
    .lean();
  if (!wallet) throw new NotFoundError('Wallet not found');
  return walletDTO(wallet);
}

function sortSpec(sortBy, order) {
  const dir = order === 'asc' ? 1 : -1;
  return sortBy === 'amount' ? { amount: dir, _id: dir } : { date: dir, _id: dir };
}

const TXN_FIELDS = { walletId: 1, amount: 1, balance: 1, description: 1, date: 1, type: 1 };

/**
 * GET /transactions
 * Returns { items, total }; the route sends `items` as the body (an array, per
 * the spec) and `total` in the X-Total-Count header for UI pagination.
 */
async function listTransactions(walletIdParam, { skip, limit, sortBy, order }) {
  const walletId = toObjectId(walletIdParam);
  const [exists, items, total] = await Promise.all([
    Wallet.exists({ _id: walletId }),
    Transaction.find({ walletId })
      .select(TXN_FIELDS)
      .sort(sortSpec(sortBy, order))
      .skip(skip)
      .limit(limit)
      .maxTimeMS(config.queryTimeoutMs)
      .lean(),
    Transaction.countDocuments({ walletId }).maxTimeMS(config.queryTimeoutMs),
  ]);
  if (!exists) throw new NotFoundError('Wallet not found');
  return { items: items.map(transactionDTO), total };
}

/** Cursor over ALL transactions of a wallet (used for streaming CSV export). */
async function transactionCursor(walletIdParam, { sortBy, order }) {
  const walletId = toObjectId(walletIdParam);
  const exists = await Wallet.exists({ _id: walletId });
  if (!exists) throw new NotFoundError('Wallet not found');
  return Transaction.find({ walletId })
    .select(TXN_FIELDS)
    .sort(sortSpec(sortBy, order))
    .lean()
    .cursor({ batchSize: 500 });
}

module.exports = {
  setupWallet,
  transact,
  getWallet,
  listTransactions,
  transactionCursor,
  transactionDTO,
};
