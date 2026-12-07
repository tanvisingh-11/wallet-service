#!/usr/bin/env node
'use strict';

/**
 * End-to-end smoke test against a RUNNING service (local or deployed).
 * No dependencies (uses Node's built-in fetch).
 *
 *   node scripts/smoke-test.js                              # http://localhost:3000
 *   node scripts/smoke-test.js https://<your-app>.onrender.com
 *
 * It creates a few test wallets; it never modifies wallets it didn't create.
 */

const crypto = require('crypto');

const BASE = (process.argv[2] || process.env.BASE_URL || 'http://localhost:3000').replace(/\/$/, '');
let passed = 0;
let failed = 0;

async function call(method, path, { body, key, headers = {} } = {}) {
  const h = { ...headers };
  if (body !== undefined) h['Content-Type'] = 'application/json';
  if (key) h['Idempotency-Key'] = key;
  const res = await fetch(BASE + path, {
    method,
    headers: h,
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = undefined; }
  return { status: res.status, body: json, text, headers: res.headers };
}

function check(name, condition, detail) {
  if (condition) {
    passed += 1;
    console.log(`  ✓ ${name}`);
  } else {
    failed += 1;
    console.log(`  ✗ ${name}${detail === undefined ? '' : `\n      got: ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`}`);
  }
}

const section = (title) => console.log(`\n${title}`);
const newKey = () => crypto.randomUUID();

async function main() {
  console.log(`Smoke testing ${BASE}`);

  section('Health');
  const health = await call('GET', '/health');
  check('GET /health -> 200 with db up', health.status === 200 && health.body?.db === 'up', health.body ?? health.status);
  const live = await call('GET', '/health/live');
  check('GET /health/live -> 200 (liveness, no DB check)', live.status === 200 && live.body?.status === 'ok', live.body ?? live.status);
  const ready = await call('GET', '/health/ready');
  check('GET /health/ready -> 200 with db up (readiness)', ready.status === 200 && ready.body?.db === 'up', ready.body ?? ready.status);
  if (health.status !== 200) {
    console.log('\nService is not healthy; stopping. Is it running and connected to MongoDB?');
    process.exit(1);
  }

  section('1. POST /setup');
  const setup = await call('POST', '/setup', { body: { balance: 10, name: 'Wallet A' } });
  const id = setup.body?.id;
  check('200 with { id, balance, transactionId, name, date }',
    setup.status === 200 && id && setup.body.transactionId && setup.body.date && setup.body.name === 'Wallet A',
    setup.body);
  check('balance is 10', setup.body?.balance === 10, setup.body?.balance);
  const noBal = await call('POST', '/setup', { body: { name: 'No balance' } });
  check('balance is optional (defaults to 0)', noBal.status === 200 && noBal.body.balance === 0, noBal.body);
  check('missing name -> 400', (await call('POST', '/setup', { body: { balance: 5 } })).status === 400);
  check('negative balance -> 400', (await call('POST', '/setup', { body: { name: 'x', balance: -1 } })).status === 400);

  section('2. POST /transact/:walletId');
  const credit = await call('POST', `/transact/${id}`, { body: { amount: 2.4, description: 'Recharge' } });
  check('credit 2.4 -> balance 12.4 (spec example)', credit.status === 200 && credit.body.balance === 12.4, credit.body);
  check('response has { balance, transactionId }', Boolean(credit.body?.transactionId), credit.body);
  const debit = await call('POST', `/transact/${id}`, { body: { amount: -2.4, description: 'Spend' } });
  check('debit -2.4 -> balance 10', debit.status === 200 && debit.body.balance === 10, debit.body);
  const over = await call('POST', `/transact/${id}`, { body: { amount: -1000 } });
  check('overdraft -> 422 INSUFFICIENT_FUNDS', over.status === 422 && over.body?.error?.code === 'INSUFFICIENT_FUNDS', over.body);
  check('zero amount -> 400', (await call('POST', `/transact/${id}`, { body: { amount: 0 } })).status === 400);
  check('unknown wallet -> 404', (await call('POST', '/transact/000000000000000000000000', { body: { amount: 1 } })).status === 404);
  check('invalid JSON -> 400', (await call('POST', `/transact/${id}`, { body: '{bad' })).status === 400);

  section('4-decimal precision');
  const p = await call('POST', '/setup', { body: { balance: 20.5612, name: 'Precision' } });
  check('setup with 20.5612 keeps all 4 decimals', p.body?.balance === 20.5612, p.body);
  await call('POST', `/transact/${p.body.id}`, { body: { amount: 4.1203 } });
  await call('POST', `/transact/${p.body.id}`, { body: { amount: 0.321 } });
  const p3 = await call('POST', `/transact/${p.body.id}`, { body: { amount: -1.0045 } });
  check('20.5612 + 4.1203 + 0.321 - 1.0045 = 23.998 exactly', p3.body?.balance === 23.998, p3.body);
  const tiny = await call('POST', '/setup', { body: { name: 'Float' } });
  await call('POST', `/transact/${tiny.body.id}`, { body: { amount: 0.1 } });
  const f = await call('POST', `/transact/${tiny.body.id}`, { body: { amount: 0.2 } });
  check('0.1 + 0.2 = 0.3 (no float error)', f.body?.balance === 0.3, f.body);
  const five = await call('POST', `/transact/${p.body.id}`, { body: { amount: 1.00001 } });
  check('5 decimals -> 400', five.status === 400, five.body);
  check('5 decimals on setup -> 400', (await call('POST', '/setup', { body: { name: 'x', balance: 1.00001 } })).status === 400);

  section('Idempotency (duplicate requests)');
  const ik = await call('POST', '/setup', { body: { balance: 100, name: 'Idempotency' } });
  const iid = ik.body.id;
  const key = newKey();
  const first = await call('POST', `/transact/${iid}`, { body: { amount: -10, description: 'Pay' }, key });
  const second = await call('POST', `/transact/${iid}`, { body: { amount: -10, description: 'Pay' }, key });
  check('first request applied (balance 90)', first.status === 200 && first.body.balance === 90, first.body);
  check('retry returns same response', second.status === 200
    && second.body.transactionId === first.body.transactionId && second.body.balance === 90, second.body);
  check('retry has Idempotent-Replayed: true', second.headers.get('idempotent-replayed') === 'true');
  const afterRetry = await call('GET', `/wallet/${iid}`);
  check('wallet debited only once (balance 90)', afterRetry.body?.balance === 90, afterRetry.body);
  const reuse = await call('POST', `/transact/${iid}`, { body: { amount: -20, description: 'Pay' }, key });
  check('same key + different amount -> 409', reuse.status === 409 && reuse.body?.error?.code === 'IDEMPOTENCY_KEY_REUSED', reuse.body);
  check('malformed key -> 400', (await call('POST', `/transact/${iid}`, { body: { amount: 1 }, key: 'bad key!' })).status === 400);

  const raceKey = newKey();
  const dupes = await Promise.all(
    Array.from({ length: 10 }, () => call('POST', `/transact/${iid}`, { body: { amount: -5, description: 'Race' }, key: raceKey })),
  );
  const ids = new Set(dupes.map((r) => r.body?.transactionId));
  check('10 simultaneous duplicates all return 200', dupes.every((r) => r.status === 200), dupes.map((r) => r.status));
  check('...with ONE transactionId', ids.size === 1, [...ids]);
  const afterRace = await call('GET', `/wallet/${iid}`);
  check('...and money moved once (balance 85)', afterRace.body?.balance === 85, afterRace.body);

  const sk = newKey();
  const s1 = await call('POST', '/setup', { body: { name: 'Setup once', balance: 1 }, key: sk });
  const s2 = await call('POST', '/setup', { body: { name: 'Setup once', balance: 1 }, key: sk });
  check('POST /setup retry returns the same wallet', s1.body?.id && s1.body.id === s2.body?.id, [s1.body?.id, s2.body?.id]);

  section('Race conditions (no idempotency key)');
  const r = await call('POST', '/setup', { body: { balance: 5, name: 'Race' } });
  const debits = await Promise.all(
    Array.from({ length: 15 }, () => call('POST', `/transact/${r.body.id}`, { body: { amount: -1 } })),
  );
  const ok = debits.filter((d) => d.status === 200).length;
  const rejected = debits.filter((d) => d.status === 422).length;
  check('15 simultaneous debits of 1 on balance 5: exactly 5 succeed', ok === 5 && rejected === 10, { ok, rejected });
  const rw = await call('GET', `/wallet/${r.body.id}`);
  check('balance never goes negative (ends at 0)', rw.body?.balance === 0, rw.body);

  section('3. GET /transactions');
  const list = await call('GET', `/transactions?walletId=${id}&skip=0&limit=10`);
  check('200 with an array', list.status === 200 && Array.isArray(list.body), list.status);
  const t0 = list.body?.[0] || {};
  check('items have id, walletId, amount, balance, description, date, type',
    ['id', 'walletId', 'amount', 'balance', 'description', 'date', 'type'].every((k) => k in t0), t0);
  check('newest first (Spend, Recharge, Setup)',
    list.body?.map((t) => t.description).join(',') === 'Spend,Recharge,Setup', list.body?.map((t) => t.description));
  check('types are CREDIT/DEBIT', list.body?.map((t) => t.type).join(',') === 'DEBIT,CREDIT,CREDIT');
  check('X-Total-Count header is 3', list.headers.get('x-total-count') === '3', list.headers.get('x-total-count'));
  const page2 = await call('GET', `/transactions?walletId=${id}&skip=1&limit=1`);
  check('pagination: skip=1&limit=1 returns Recharge', page2.body?.length === 1 && page2.body[0].description === 'Recharge', page2.body);
  const sorted = await call('GET', `/transactions?walletId=${id}&limit=10&sortBy=amount&order=asc`);
  check('sortBy=amount&order=asc', sorted.body?.map((t) => t.amount).join(',') === '-2.4,2.4,10', sorted.body?.map((t) => t.amount));
  check('missing walletId -> 400', (await call('GET', '/transactions')).status === 400);
  check('limit=0 -> 400', (await call('GET', `/transactions?walletId=${id}&limit=0`)).status === 400);

  section('CSV export');
  const csv = await call('GET', `/transactions/export?walletId=${id}`);
  const lines = csv.text.trim().split('\n');
  check('200 text/csv', csv.status === 200 && /text\/csv/.test(csv.headers.get('content-type') || ''));
  check('header + 3 rows', lines[0] === 'id,walletId,amount,balance,description,date,type' && lines.length === 4, lines.length);

  section('4. GET /wallet/:id');
  const w = await call('GET', `/wallet/${id}`);
  check('200 with { id, balance, name, date }', w.status === 200
    && ['id', 'balance', 'name', 'date'].every((k) => k in w.body) && w.body.balance === 10, w.body);
  check('unknown wallet -> 404', (await call('GET', '/wallet/000000000000000000000000')).status === 404);

  section('Production headers');
  check('X-Request-Id on responses', Boolean(w.headers.get('x-request-id')));
  check('Cache-Control: no-store on API', w.headers.get('cache-control') === 'no-store', w.headers.get('cache-control'));
  check('X-Content-Type-Options: nosniff', w.headers.get('x-content-type-options') === 'nosniff');

  section('UI');
  const page1 = await call('GET', '/');
  const pageTx = await call('GET', '/transactions.html');
  check('page 1 (/) served', page1.status === 200 && page1.text.includes('Create your wallet'));
  check('page 2 (/transactions.html) served', pageTx.status === 200 && pageTx.text.includes('Export CSV'));

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error(`\nCould not reach ${BASE}: ${err.message}`);
  console.error('Start the service first (docker compose up --build) or pass the right URL.');
  process.exit(1);
});
