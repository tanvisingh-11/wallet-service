'use strict';

/**
 * End-to-end API tests against a real in-memory MongoDB replica set
 * (replica set is required for multi-document transactions).
 *
 *   npm install && npm test
 *
 * The first run downloads a MongoDB binary (~100 MB) via mongodb-memory-server.
 */
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');

let deps;
try {
  deps = {
    request: require('supertest'),
    mongoose: require('mongoose'),
    MongoMemoryReplSet: require('mongodb-memory-server').MongoMemoryReplSet,
  };
} catch {
  deps = null;
}

const run = deps ? test.describe : test.describe.skip;

run('Wallet API', () => {
  let replSet;
  let app;
  const { request, mongoose, MongoMemoryReplSet } = deps || {};

  test.before(async () => {
    replSet = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
    await mongoose.connect(replSet.getUri());
    await Promise.all(Object.values(mongoose.models).map((m) => m.syncIndexes()));
    app = require('../src/app').createApp();
  });

  test.after(async () => {
    await mongoose.disconnect();
    await replSet.stop();
  });

  const setup = (body) => request(app).post('/setup').send(body);
  const transact = (id, body) => request(app).post(`/transact/${id}`).send(body);

  test('spec walkthrough: setup -> credit -> transactions -> wallet', async () => {
    const s = await setup({ balance: 10, name: 'Wallet A' }).expect(200);
    assert.equal(s.body.balance, 10);
    assert.equal(s.body.name, 'Wallet A');
    assert.ok(s.body.id && s.body.transactionId && s.body.date);

    const t = await transact(s.body.id, { amount: 2.4, description: 'Recharge' }).expect(200);
    assert.equal(t.body.balance, 12.4);
    assert.ok(t.body.transactionId);

    const list = await request(app).get(`/transactions?walletId=${s.body.id}&skip=0&limit=10`).expect(200);
    assert.ok(Array.isArray(list.body));
    assert.equal(list.headers['x-total-count'], '2');
    assert.deepEqual(
      list.body.map(({ amount, balance, description, type, walletId }) => ({ amount, balance, description, type, walletId })),
      [
        { amount: 2.4, balance: 12.4, description: 'Recharge', type: 'CREDIT', walletId: s.body.id },
        { amount: 10, balance: 10, description: 'Setup', type: 'CREDIT', walletId: s.body.id },
      ],
    );
    for (const txn of list.body) assert.deepEqual(Object.keys(txn).sort(), ['amount', 'balance', 'date', 'description', 'id', 'type', 'walletId']);

    const w = await request(app).get(`/wallet/${s.body.id}`).expect(200);
    assert.deepEqual(Object.keys(w.body).sort(), ['balance', 'date', 'id', 'name']);
    assert.equal(w.body.balance, 12.4);
  });

  test('4-decimal precision is exact', async () => {
    const s = await setup({ balance: 20.5612, name: 'Precise' }).expect(200);
    await transact(s.body.id, { amount: 4.1203 }).expect(200);
    await transact(s.body.id, { amount: 0.321 }).expect(200);
    const r = await transact(s.body.id, { amount: -1.0045 }).expect(200);
    assert.equal(r.body.balance, 23.998);
    await transact(s.body.id, { amount: 1.00001 }).expect(400);
  });

  test('debit is recorded as DEBIT and cannot overdraw', async () => {
    const s = await setup({ balance: 5, name: 'Debit' }).expect(200);
    const r = await transact(s.body.id, { amount: -5, description: 'Spend' }).expect(200);
    assert.equal(r.body.balance, 0);
    const over = await transact(s.body.id, { amount: -0.0001 }).expect(422);
    assert.equal(over.body.error.code, 'INSUFFICIENT_FUNDS');
    const list = await request(app).get(`/transactions?walletId=${s.body.id}`).expect(200);
    assert.equal(list.body[0].type, 'DEBIT');
    assert.equal(list.body[0].amount, -5);
  });

  test('race condition: concurrent debits never overdraw and ledger stays consistent', async () => {
    const s = await setup({ balance: 20, name: 'Race' }).expect(200);
    const results = await Promise.all(Array.from({ length: 50 }, () => transact(s.body.id, { amount: -1 })));
    const ok = results.filter((r) => r.status === 200);
    const rejected = results.filter((r) => r.status === 422);
    assert.equal(ok.length, 20);
    assert.equal(rejected.length, 30);

    const w = await request(app).get(`/wallet/${s.body.id}`).expect(200);
    assert.equal(w.body.balance, 0);

    // Every successful debit saw a distinct "balance after" (19, 18, ..., 0).
    const after = ok.map((r) => r.body.balance).sort((a, b) => a - b);
    assert.deepEqual(after, Array.from({ length: 20 }, (_, i) => i));

    const list = await request(app).get(`/transactions?walletId=${s.body.id}&limit=100`).expect(200);
    assert.equal(list.body.length, 21);
    assert.equal(list.body.reduce((sum, t) => sum + t.amount, 0), 0);
  });

  test('concurrent credits are not lost', async () => {
    const s = await setup({ name: 'Credits' }).expect(200);
    assert.equal(s.body.balance, 0);
    await Promise.all(Array.from({ length: 40 }, () => transact(s.body.id, { amount: 0.25 }).expect(200)));
    const w = await request(app).get(`/wallet/${s.body.id}`).expect(200);
    assert.equal(w.body.balance, 10);
  });

  test('pagination and sorting', async () => {
    const s = await setup({ balance: 100, name: 'Paging' }).expect(200);
    for (const amount of [5, -3, 12, 1, -7]) {
      // sequential so dates are ordered
      // eslint-disable-next-line no-await-in-loop
      await transact(s.body.id, { amount }).expect(200);
    }
    const page1 = await request(app).get(`/transactions?walletId=${s.body.id}&skip=0&limit=2`).expect(200);
    const page2 = await request(app).get(`/transactions?walletId=${s.body.id}&skip=2&limit=2`).expect(200);
    assert.equal(page1.headers['x-total-count'], '6');
    assert.deepEqual(page1.body.map((t) => t.amount), [-7, 1]);
    assert.deepEqual(page2.body.map((t) => t.amount), [12, -3]);

    const byAmount = await request(app)
      .get(`/transactions?walletId=${s.body.id}&limit=10&sortBy=amount&order=asc`)
      .expect(200);
    assert.deepEqual(byAmount.body.map((t) => t.amount), [-7, -3, 1, 5, 12, 100]);
  });

  test('CSV export streams all rows', async () => {
    const s = await setup({ balance: 1, name: 'CSV' }).expect(200);
    await transact(s.body.id, { amount: 2, description: 'a, "quoted" desc' }).expect(200);
    const res = await request(app).get(`/transactions/export?walletId=${s.body.id}`).expect(200);
    assert.match(res.headers['content-type'], /text\/csv/);
    const lines = res.text.trim().split('\n');
    assert.equal(lines[0], 'id,walletId,amount,balance,description,date,type');
    assert.equal(lines.length, 3);
    assert.ok(lines[1].includes('"a, ""quoted"" desc"'));
  });

  // ---------- Idempotency / duplicate requests ----------

  const KEY = () => `test-${Date.now()}-${Math.random().toString(36).slice(2)}`;

  test('transact: retry with same Idempotency-Key is applied once and replays the response', async () => {
    const s = await setup({ balance: 10, name: 'Idem' }).expect(200);
    const key = KEY();
    const first = await transact(s.body.id, { amount: -3, description: 'Pay' }).set('Idempotency-Key', key).expect(200);
    assert.equal(first.headers['idempotent-replayed'], undefined);
    // a later transaction in between must not change the replayed response
    await transact(s.body.id, { amount: 1 }).expect(200);
    const again = await transact(s.body.id, { amount: -3, description: 'Pay' }).set('Idempotency-Key', key).expect(200);
    assert.equal(again.headers['idempotent-replayed'], 'true');
    assert.deepEqual(again.body, first.body); // same transactionId and same balance-after (7)

    const w = await request(app).get(`/wallet/${s.body.id}`).expect(200);
    assert.equal(w.body.balance, 8); // 10 - 3 + 1, debit applied once
    const list = await request(app).get(`/transactions?walletId=${s.body.id}`).expect(200);
    assert.equal(list.body.length, 3);
  });

  test('transact: 20 concurrent duplicates with one key move money exactly once', async () => {
    const s = await setup({ balance: 100, name: 'Idem race' }).expect(200);
    const key = KEY();
    const results = await Promise.all(
      Array.from({ length: 20 }, () => transact(s.body.id, { amount: -10, description: 'Once' }).set('Idempotency-Key', key)),
    );
    assert.ok(results.every((r) => r.status === 200), results.map((r) => r.status).join(','));
    assert.equal(new Set(results.map((r) => r.body.transactionId)).size, 1);
    assert.ok(results.every((r) => r.body.balance === 90));
    assert.equal(results.filter((r) => r.headers['idempotent-replayed'] === 'true').length, 19);

    const w = await request(app).get(`/wallet/${s.body.id}`).expect(200);
    assert.equal(w.body.balance, 90);
    const list = await request(app).get(`/transactions?walletId=${s.body.id}`).expect(200);
    assert.equal(list.body.length, 2);
  });

  test('transact: same key with a different payload is rejected with 409', async () => {
    const s = await setup({ balance: 10, name: 'Idem conflict' }).expect(200);
    const key = KEY();
    await transact(s.body.id, { amount: 1 }).set('Idempotency-Key', key).expect(200);
    const res = await transact(s.body.id, { amount: 2 }).set('Idempotency-Key', key).expect(409);
    assert.equal(res.body.error.code, 'IDEMPOTENCY_KEY_REUSED');
  });

  test('transact: a failed request (insufficient funds) does not burn the key', async () => {
    const s = await setup({ balance: 1, name: 'Idem fail' }).expect(200);
    const key = KEY();
    await transact(s.body.id, { amount: -5 }).set('Idempotency-Key', key).expect(422);
    await transact(s.body.id, { amount: 10 }).expect(200);
    const ok = await transact(s.body.id, { amount: -5 }).set('Idempotency-Key', key).expect(200);
    assert.equal(ok.body.balance, 6);
  });

  test('transact: same key on two different wallets are independent', async () => {
    const a = await setup({ balance: 5, name: 'A' }).expect(200);
    const b = await setup({ balance: 5, name: 'B' }).expect(200);
    const key = KEY();
    await transact(a.body.id, { amount: 1 }).set('Idempotency-Key', key).expect(200);
    const rb = await transact(b.body.id, { amount: 1 }).set('Idempotency-Key', key).expect(200);
    assert.equal(rb.headers['idempotent-replayed'], undefined);
  });

  test('setup: duplicate and concurrent duplicate requests create one wallet', async () => {
    const key = KEY();
    const results = await Promise.all(
      Array.from({ length: 10 }, () => setup({ balance: 5, name: 'Once' }).set('Idempotency-Key', key)),
    );
    assert.ok(results.every((r) => r.status === 200), results.map((r) => r.status).join(','));
    assert.equal(new Set(results.map((r) => r.body.id)).size, 1);
    assert.equal(new Set(results.map((r) => r.body.transactionId)).size, 1);

    const later = await setup({ balance: 5, name: 'Once' }).set('Idempotency-Key', key).expect(200);
    assert.equal(later.body.id, results[0].body.id);
    assert.equal(later.headers['idempotent-replayed'], 'true');
    await setup({ balance: 6, name: 'Once' }).set('Idempotency-Key', key).expect(409);
  });

  test('invalid Idempotency-Key is rejected', async () => {
    await setup({ name: 'x' }).set('Idempotency-Key', 'not valid!').expect(400);
  });

  test('health probes: liveness, readiness and /health alias', async () => {
    const live = await request(app).get('/health/live').expect(200);
    assert.equal(live.body.status, 'ok');
    const ready = await request(app).get('/health/ready').expect(200);
    assert.deepEqual(ready.body, { status: 'ok', db: 'up' });
    await request(app).get('/health').expect(200);
    app.locals.shuttingDown = true;
    try {
      await request(app).get('/health/ready').expect(503);
      await request(app).get('/health/live').expect(200); // still alive while draining
    } finally {
      app.locals.shuttingDown = false;
    }
  });

  test('responses carry request id, no-store and security headers', async () => {
    const res = await request(app).get('/transactions').set('X-Request-Id', 'abc-123').expect(400);
    assert.equal(res.headers['x-request-id'], 'abc-123');
    assert.equal(res.body.error.requestId, 'abc-123');
    assert.equal(res.headers['cache-control'], 'no-store');
    assert.equal(res.headers['x-content-type-options'], 'nosniff');
  });

  test('validation and not-found errors', async () => {
    await setup({ balance: 10 }).expect(400); // name missing
    await setup({ name: 'x', balance: -1 }).expect(400);
    await setup({ name: 'x', balance: 'abc' }).expect(400);
    const s = await setup({ name: 'Errors' }).expect(200);
    await transact(s.body.id, { amount: 0 }).expect(400);
    await transact(s.body.id, {}).expect(400);
    await transact('000000000000000000000000', { amount: 1 }).expect(404);
    await transact('not-an-id', { amount: 1 }).expect(404);
    await request(app).get('/wallet/000000000000000000000000').expect(404);
    await request(app).get('/transactions').expect(400);
    await request(app).get(`/transactions?walletId=${s.body.id}&limit=0`).expect(400);
    await request(app).get(`/transactions?walletId=${s.body.id}&skip=-1`).expect(400);
    await request(app).post('/setup').set('Content-Type', 'application/json').send('{bad json').expect(400);
  });
});
