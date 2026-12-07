'use strict';

const mongoose = require('mongoose');

/**
 * transactions collection: an append-only ledger.
 *
 * amount  - signed integer units (+ credit, - debit)
 * balance - wallet balance in integer units AFTER this transaction was applied
 *
 * Documents are never updated or deleted, so the ledger can always be
 * replayed: sum(amount) for a wallet === wallet.balance.
 *
 * idempotencyKey / requestHash are set only when POST /transact was called with
 * an Idempotency-Key header; they are internal and never returned by the API.
 */
const transactionSchema = new mongoose.Schema(
  {
    walletId: { type: mongoose.Schema.Types.ObjectId, ref: 'Wallet', required: true },
    amount: { type: Number, required: true, validate: Number.isSafeInteger },
    balance: { type: Number, required: true, min: 0, validate: Number.isSafeInteger },
    description: { type: String, default: '', trim: true, maxlength: 255 },
    type: { type: String, required: true, enum: ['CREDIT', 'DEBIT'] },
    date: { type: Date, required: true, default: Date.now },
    idempotencyKey: { type: String },
    requestHash: { type: String },
  },
  { versionKey: false, collection: 'transactions' },
);

// GET /transactions sorted by date (newest first by default). `_id` is the
// tie-breaker so pages are stable when two transactions share a timestamp.
// MongoDB walks the index backwards for ascending order, so one index serves both.
transactionSchema.index({ walletId: 1, date: -1, _id: -1 });

// GET /transactions?sortBy=amount
transactionSchema.index({ walletId: 1, amount: -1, _id: -1 });

// Exactly-once POST /transact: a key can be used once per wallet. The unique
// index is what makes concurrent duplicates safe: the second insert fails and
// its whole transaction (including the balance $inc) is rolled back.
transactionSchema.index(
  { walletId: 1, idempotencyKey: 1 },
  { unique: true, partialFilterExpression: { idempotencyKey: { $type: 'string' } } },
);

module.exports = mongoose.models.Transaction || mongoose.model('Transaction', transactionSchema);
