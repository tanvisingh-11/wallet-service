'use strict';

const crypto = require('crypto');
const { ValidationError } = require('./errors');

/**
 * Idempotency keys (Stripe-style).
 *
 * A client sends `Idempotency-Key: <unique value>` on POST /setup and
 * POST /transact. If the same request is sent again (double click, network
 * retry after a timeout, load-balancer retry), the original result is returned
 * and money moves only once.
 *
 * The key is stored on the document the request created (the wallet for
 * /setup, the ledger transaction for /transact) under a UNIQUE index, so the
 * database itself rejects a second write with the same key. No separate store
 * or lock is needed, and the key commits or rolls back together with the money.
 *
 * Alongside the key we store a hash of the request payload. Reusing a key with
 * a DIFFERENT payload is a client bug and gets 409 instead of a silent replay.
 */

const HEADER = 'Idempotency-Key';
const KEY_RE = /^[A-Za-z0-9_\-:.]{1,128}$/;

/** Returns the validated key, or undefined when the header is absent. */
function readIdempotencyKey(req) {
  const raw = req.get(HEADER);
  if (raw === undefined) return undefined;
  const key = raw.trim();
  if (!KEY_RE.test(key)) {
    throw new ValidationError(
      `${HEADER} must be 1-128 characters of letters, digits, '-', '_', ':' or '.' (a UUID is recommended)`,
    );
  }
  return key;
}

/** Stable hash of the normalised request payload (keys sorted). */
function requestHash(payload) {
  const canonical = JSON.stringify(Object.keys(payload).sort().map((k) => [k, payload[k]]));
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

/** True when `err` is a duplicate-key error on an idempotency index. */
function isIdempotencyConflict(err) {
  const code = err && (err.code ?? (err.errorResponse && err.errorResponse.code));
  if (code !== 11000) return false;
  const pattern = err.keyPattern || (err.errorResponse && err.errorResponse.keyPattern) || {};
  return Object.prototype.hasOwnProperty.call(pattern, 'idempotencyKey')
    || /idempotencyKey/.test(String(err.message));
}

module.exports = { HEADER, readIdempotencyKey, requestHash, isIdempotencyConflict };
