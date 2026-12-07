'use strict';

// Pure unit tests (no database, no npm dependencies): `node --test test/money.test.js`
const test = require('node:test');
const assert = require('node:assert/strict');
const { toUnits, fromUnits } = require('../src/utils/money');
const { csvCell } = require('../src/utils/csv');

test('toUnits converts decimals exactly (no float drift)', () => {
  assert.equal(toUnits(20.5612), 205612);
  assert.equal(toUnits(4.1203), 41203);
  assert.equal(toUnits(0.321), 3210);
  assert.equal(toUnits(1.0045), 10045);
  assert.equal(toUnits(0.1), 1000);
  assert.equal(toUnits(10), 100000);
  assert.equal(toUnits(-2.4), -24000);
  assert.equal(toUnits('12.4'), 124000);
  assert.equal(toUnits('-0.0001'), -1);
  assert.equal(toUnits(0), 0);
  assert.ok(Object.is(toUnits('-0'), 0), 'negative zero is normalised');
});

test('integer unit math avoids 0.1 + 0.2 problem', () => {
  assert.notEqual(0.1 + 0.2, 0.3);
  assert.equal(fromUnits(toUnits(0.1) + toUnits(0.2)), 0.3);
  // 10 + 2.4 = 12.4 (spec example)
  assert.equal(fromUnits(toUnits(10) + toUnits(2.4)), 12.4);
  // many small credits stay exact
  let units = 0;
  for (let i = 0; i < 1000; i += 1) units += toUnits(0.0001);
  assert.equal(fromUnits(units), 0.1);
});

test('toUnits rejects invalid input', () => {
  const bad = [1.00001, '1.00001', 'abc', '', '  ', null, undefined, NaN, Infinity, {}, [], true, '1e3', 1e-7, '1,000', '0x10'];
  for (const v of bad) {
    assert.throws(() => toUnits(v), { name: 'ValidationError' }, `expected ${String(v)} to be rejected`);
  }
});

test('toUnits rejects amounts beyond the safe maximum', () => {
  assert.throws(() => toUnits('100000000000.0001'), /too large/);
  assert.equal(toUnits('100000000000'), 10 ** 15);
});

test('csvCell escapes quotes/commas and neutralises formulas', () => {
  assert.equal(csvCell('Recharge'), 'Recharge');
  assert.equal(csvCell('a,b'), '"a,b"');
  assert.equal(csvCell('say "hi"'), '"say ""hi"""');
  assert.equal(csvCell('=SUM(A1)'), "'=SUM(A1)");
  assert.equal(csvCell(-2.5), '-2.5');
  assert.equal(csvCell(undefined), '');
});

const { readIdempotencyKey, requestHash, isIdempotencyConflict } = require('../src/utils/idempotency');

const fakeReq = (value) => ({ get: (h) => (h === 'Idempotency-Key' ? value : undefined) });

test('readIdempotencyKey accepts UUIDs, rejects junk, is optional', () => {
  assert.equal(readIdempotencyKey(fakeReq(undefined)), undefined);
  assert.equal(readIdempotencyKey(fakeReq(' 3f1c2a9e-5b7d-4c1e-9a2b-1d2e3f4a5b6c ')), '3f1c2a9e-5b7d-4c1e-9a2b-1d2e3f4a5b6c');
  for (const bad of ['', 'has space', 'x'.repeat(129), 'semi;colon', '{"a":1}']) {
    assert.throws(() => readIdempotencyKey(fakeReq(bad)), { name: 'ValidationError' }, bad);
  }
});

test('requestHash is stable regardless of key order and changes with payload', () => {
  const a = requestHash({ op: 'transact', amount: 100, description: 'x' });
  const b = requestHash({ description: 'x', amount: 100, op: 'transact' });
  const c = requestHash({ op: 'transact', amount: 101, description: 'x' });
  assert.equal(a, b);
  assert.notEqual(a, c);
});

test('isIdempotencyConflict only matches duplicate keys on the idempotency index', () => {
  assert.equal(isIdempotencyConflict({ code: 11000, keyPattern: { walletId: 1, idempotencyKey: 1 } }), true);
  assert.equal(isIdempotencyConflict({ code: 11000, keyPattern: { _id: 1 } }), false);
  assert.equal(isIdempotencyConflict({ code: 112 }), false);
  assert.equal(isIdempotencyConflict(null), false);
});
