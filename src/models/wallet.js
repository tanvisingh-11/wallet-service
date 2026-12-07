'use strict';

const mongoose = require('mongoose');

/**
 * wallets collection
 *
 * balance is an integer number of units (1 unit = 0.0001). It is only ever
 * changed with an atomic, conditional `$inc` (see services/walletService.js).
 *
 * idempotencyKey / requestHash are set only when POST /setup was called with an
 * Idempotency-Key header; they are internal and never returned by the API.
 */
const walletSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 100 },
    balance: {
      type: Number,
      required: true,
      min: 0,
      validate: { validator: Number.isSafeInteger, message: 'balance must be integer units' },
    },
    date: { type: Date, required: true, default: Date.now },
    idempotencyKey: { type: String },
    requestHash: { type: String },
  },
  { versionKey: false, collection: 'wallets' },
);

// One wallet per Idempotency-Key. Partial: wallets created without a key are not indexed.
walletSchema.index(
  { idempotencyKey: 1 },
  { unique: true, partialFilterExpression: { idempotencyKey: { $type: 'string' } } },
);

module.exports = mongoose.models.Wallet || mongoose.model('Wallet', walletSchema);
