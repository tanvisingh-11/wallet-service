# Wallet Service: HighLevel Full Stack Challenge

A wallet backend (setup, credit/debit, transaction history, wallet details) with a 2-page web UI.

**Stack:** Node.js 22 · Express 5 · MongoDB (Mongoose 8) · vanilla HTML/CSS/JS UI served by the same app.

| | |
|---|---|
| **Live app (UI)** | [https://highlevel-wallet-service-d21c.onrender.com/](https://highlevel-wallet-service-d21c.onrender.com/) |
| **API base URL** | `https://highlevel-wallet-service-d21c.onrender.com` |
| **Demo video** | `<loom link>` |

> The hosted service runs on a free tier and sleeps after inactivity, so the first request can take up to about 50 s while it wakes up.

---

## Contents

1. [API reference with sample queries](#1-api-reference)
2. [Setup instructions](#2-setup-instructions)
3. [Database and query design](#3-database-and-query-design)
4. [UI](#4-ui)
5. [Project structure](#5-project-structure)
6. [Testing](#6-testing)
7. [Production readiness: idempotency, retries and failure handling](#7-production-readiness-idempotency-retries-and-failure-handling)
8. [Design decisions and trade-offs](#8-design-decisions-and-trade-offs)

---

## 1. API reference

The URLs, request fields and response fields follow the challenge spec exactly. All ids are system-generated (MongoDB ObjectIds as 24-char hex strings). `date` is a JS `Date`, which serialises to ISO-8601 in JSON. Amounts and balances accept up to **4 decimal places**.

In the examples below `BASE=https://highlevel-wallet-service-d21c.onrender.com` (or `http://localhost:3000` locally).

**Optional on both POST endpoints: `Idempotency-Key` header.** Send a unique value (a UUID) per logical action. If the same request is sent again with the same key (retry after a timeout, double click), the original response is returned with `Idempotent-Replayed: true` and nothing is applied twice. Reusing a key with a different body returns `409`. The UI always sends one. See [§7](#7-production-readiness-idempotency-retries-and-failure-handling).

### 1.1 Initialize wallet: `POST /setup`

| Body field | Type | Required | Notes |
|---|---|---|---|
| `name` | string | yes | 1–100 chars |
| `balance` | number | no | ≥ 0, up to 4 decimals, default 0 |

```bash
curl -X POST "$BASE/setup" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: 6f1d2c1e-7a8b-4c1d-9e2f-0a1b2c3d4e5f" \
  -d '{ "balance": 20.5612, "name": "Hello world" }'
```

```json
200 OK
{
  "id": "6750a1f2c3d4e5f6a7b8c9d0",
  "balance": 20.5612,
  "transactionId": "6750a1f2c3d4e5f6a7b8c9d1",
  "name": "Hello world",
  "date": "2026-12-03T16:40:02.512Z"
}
```

Setup also writes an opening **`Setup` CREDIT** transaction for the initial balance (as in the spec example), so the ledger always adds up to the balance. Sending the same request again with the same `Idempotency-Key` returns this same wallet instead of creating a second one.

### 1.2 Credit / Debit: `POST /transact/:walletId`

| | Field | Type | Notes |
|---|---|---|---|
| param | `walletId` | string | wallet id |
| body | `amount` | number | **positive = credit, negative = debit**, non-zero, up to 4 decimals |
| body | `description` | string | optional, up to 255 chars |

```bash
# Credit 10
curl -X POST "$BASE/transact/6750a1f2c3d4e5f6a7b8c9d0" \
  -H "Content-Type: application/json" \
  -d '{ "amount": 10, "description": "Recharge" }'
```

```json
200 OK
{ "balance": 30.5612, "transactionId": "6750a20bc3d4e5f6a7b8c9d2" }
```

```bash
# Debit 4.1203
curl -X POST "$BASE/transact/6750a1f2c3d4e5f6a7b8c9d0" \
  -H "Content-Type: application/json" \
  -d '{ "amount": -4.1203, "description": "Coffee" }'
```

```json
200 OK
{ "balance": 26.4409, "transactionId": "6750a215c3d4e5f6a7b8c9d3" }
```

**Safe retry with an idempotency key.** Run this twice: the second call returns the same body plus the header `Idempotent-Replayed: true`, and the wallet is debited only once.

```bash
curl -i -X POST "$BASE/transact/6750a1f2c3d4e5f6a7b8c9d0" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: 0b9e4c1a-3f2d-4e5a-8b7c-6d5e4f3a2b1c" \
  -d '{ "amount": -5, "description": "Lunch" }'
```

A debit larger than the balance is rejected and nothing is written:

```json
422 Unprocessable Entity
{ "error": { "code": "INSUFFICIENT_FUNDS", "message": "Insufficient balance for this debit" } }
```

### 1.3 Fetch transactions: `GET /transactions?walletId={walletId}&skip={skip}&limit={limit}`

| Query | Required | Default | Notes |
|---|---|---|---|
| `walletId` | yes | | |
| `skip` | no | `0` | ≥ 0 |
| `limit` | no | `10` | 1–100 |
| `sortBy` | no | `date` | *extra:* `date` or `amount` (used by the UI table) |
| `order` | no | `desc` | *extra:* `asc` or `desc` |

The response body is an **array** (as specified). The total number of transactions for the wallet is returned in the **`X-Total-Count`** response header, which the UI uses for pagination.

```bash
curl -i "$BASE/transactions?walletId=6750a1f2c3d4e5f6a7b8c9d0&skip=0&limit=10"
```

```json
200 OK
X-Total-Count: 3

[
  {
    "id": "6750a215c3d4e5f6a7b8c9d3",
    "walletId": "6750a1f2c3d4e5f6a7b8c9d0",
    "amount": -4.1203,
    "balance": 26.4409,
    "description": "Coffee",
    "date": "2026-12-03T16:41:09.120Z",
    "type": "DEBIT"
  },
  {
    "id": "6750a20bc3d4e5f6a7b8c9d2",
    "walletId": "6750a1f2c3d4e5f6a7b8c9d0",
    "amount": 10,
    "balance": 30.5612,
    "description": "Recharge",
    "date": "2026-12-03T16:40:59.004Z",
    "type": "CREDIT"
  },
  {
    "id": "6750a1f2c3d4e5f6a7b8c9d1",
    "walletId": "6750a1f2c3d4e5f6a7b8c9d0",
    "amount": 20.5612,
    "balance": 20.5612,
    "description": "Setup",
    "date": "2026-12-03T16:40:02.512Z",
    "type": "CREDIT"
  }
]
```

`amount` is signed (negative for debits, mirroring the request), `balance` is the wallet balance **after** that transaction, and `type` is `CREDIT` or `DEBIT`.

Sorted by amount, smallest first:

```bash
curl "$BASE/transactions?walletId=6750a1f2c3d4e5f6a7b8c9d0&skip=0&limit=25&sortBy=amount&order=asc"
```

### 1.4 Get wallet: `GET /wallet/:id`

```bash
curl "$BASE/wallet/6750a1f2c3d4e5f6a7b8c9d0"
```

```json
200 OK
{
  "id": "6750a1f2c3d4e5f6a7b8c9d0",
  "balance": 26.4409,
  "name": "Hello world",
  "date": "2026-12-03T16:40:02.512Z"
}
```

### 1.5 Extra endpoints

| Endpoint | Purpose |
|---|---|
| `GET /transactions/export?walletId=…[&sortBy=…&order=…]` | Downloads **all** transactions as CSV, streamed from a DB cursor (used by the UI's *Export CSV* button) |
| `GET /health/live` | **Liveness:** the process is up and serving HTTP. Deliberately doesn't touch MongoDB, so a DB outage doesn't cause restart loops. Used by the Docker `HEALTHCHECK` |
| `GET /health/ready` | **Readiness:** pings MongoDB (2 s timeout). `200 {"status":"ok","db":"up"}` or `503`. Also returns `503` as soon as graceful shutdown starts, so the load balancer drains the instance first |
| `GET /health` | Alias of `/health/ready` (Render's `healthCheckPath`) |

```bash
curl -o transactions.csv "$BASE/transactions/export?walletId=6750a1f2c3d4e5f6a7b8c9d0"
```

### 1.6 Errors

All errors share one shape: `{ "error": { "code", "message" } }`.

| Status | Code | When |
|---|---|---|
| 400 | `VALIDATION_ERROR` | missing or invalid field, more than 4 decimals, zero amount, bad `skip`/`limit` |
| 400 | `INVALID_JSON` | body is not valid JSON |
| 404 | `NOT_FOUND` | wallet does not exist (or the id is malformed) |
| 409 | `IDEMPOTENCY_KEY_REUSED` | an `Idempotency-Key` was reused with a different request body |
| 413 | `PAYLOAD_TOO_LARGE` | body over 10 KB |
| 422 | `INSUFFICIENT_FUNDS` | debit larger than the current balance |
| 429 | `RATE_LIMITED` | more than `RATE_LIMIT_MAX` requests per minute from one IP (`Retry-After` header) |
| 500 | `INTERNAL_ERROR` | unexpected error (details are logged, not returned) |
| 503 | `SERVICE_UNAVAILABLE` | database temporarily unreachable or overloaded (`Retry-After` header). Safe to retry with the same `Idempotency-Key` |

Every error body also includes a `requestId` that matches the `X-Request-Id` response header and the server logs.

### 1.7 Full walkthrough (the example from the brief)

```bash
BASE=http://localhost:3000
ID=$(curl -s -X POST $BASE/setup -H 'Content-Type: application/json' \
      -d '{"balance":10,"name":"Wallet A"}' | sed -E 's/.*"id":"([a-f0-9]+)".*/\1/')
curl -s -X POST $BASE/transact/$ID -H 'Content-Type: application/json' \
      -d '{"amount":2.4,"description":"Recharge"}'           # {"balance":12.4,...}
curl -s "$BASE/transactions?walletId=$ID&skip=0&limit=10"     # [Recharge 2.4, Setup 10]
curl -s $BASE/wallet/$ID                                      # {"balance":12.4,"name":"Wallet A",...}
```

---

## 2. Setup instructions

### Prerequisites

- Node.js **22+**
- MongoDB running as a **replica set** (MongoDB Atlas, any tier including free M0, or the provided Docker Compose). A replica set is needed because wallet updates use multi-document transactions.

### Option A: Docker Compose (easiest, everything included)

```bash
docker compose up --build
# open http://localhost:3000
```

This starts a single-node MongoDB replica set (initialised automatically) and the API.

### Option B: Run Node locally

```bash
npm install
cp .env.example .env           # then set MONGODB_URI
npm run dev                    # or: npm start
# open http://localhost:3000
```

For `MONGODB_URI` you can use either:
- **Atlas:** `mongodb+srv://<user>:<pass>@<cluster>.mongodb.net/wallet?retryWrites=true&w=majority`
- **Mongo from Docker Compose only** (`docker compose up mongo`): `mongodb://localhost:27017/wallet?directConnection=true`

Indexes are created automatically on startup.

### Environment variables

| Variable | Required | Default | |
|---|---|---|---|
| `MONGODB_URI` | yes | | replica-set connection string |
| `PORT` | no | `3000` | |
| `NODE_ENV` | no | `development` | set `production` when deployed (enables HSTS and static caching) |
| `MONGODB_MAX_POOL_SIZE` | no | `20` | MongoDB connection pool size |
| `QUERY_TIMEOUT_MS` | no | `5000` | server-side time limit for each read query |
| `RATE_LIMIT_MAX` | no | `300` | requests per IP per window; `0` disables |
| `RATE_LIMIT_WINDOW_MS` | no | `60000` | |
| `TRUST_PROXY` | no | `true` | Express `trust proxy` setting, so client IPs are correct behind Render's proxy |
| `SHUTDOWN_TIMEOUT_MS` | no | `10000` | how long in-flight requests get to finish on deploy/shutdown |

### Deployment (Render + MongoDB Atlas)

1. **Atlas:** create a free M0 cluster, add a database user, and under *Network Access* allow `0.0.0.0/0` (Render uses dynamic IPs). Copy the `mongodb+srv://…/wallet` connection string.
2. **Render:** *New → Blueprint* and select this repo (it uses `render.yaml`), or create a *Web Service* with build command `npm ci --omit=dev` and start command `node src/server.js`. `npm ci` needs `package-lock.json` committed.
3. Set `MONGODB_URI` and `NODE_ENV=production`, then deploy. Check that `https://<app>.onrender.com/health` returns `{"status":"ok","db":"up"}`.

The API has no auth, as the brief requests. CORS is open, so the API can be called from any origin.

---

## 3. Database and query design

### Collections

**`wallets`**

| Field | Type | Notes |
|---|---|---|
| `_id` | ObjectId | wallet id |
| `name` | string | |
| `balance` | int64-safe integer | **units of 0.0001**: 12.4 is stored as `124000` |
| `date` | Date | created at |
| `idempotencyKey`, `requestHash` | string | internal, only when `/setup` was called with an `Idempotency-Key`; never returned |

**`transactions`** (append-only ledger; documents are never updated or deleted)

| Field | Type | Notes |
|---|---|---|
| `_id` | ObjectId | transaction id |
| `walletId` | ObjectId | references `wallets._id` |
| `amount` | integer units | signed: `+` credit, `-` debit |
| `balance` | integer units | wallet balance **after** this transaction |
| `description` | string | |
| `type` | `CREDIT` \| `DEBIT` | derived from the sign of `amount` |
| `date` | Date | |
| `idempotencyKey`, `requestHash` | string | internal, only when `/transact` was called with an `Idempotency-Key`; never returned |

**Invariant:** for every wallet, `SUM(transactions.amount) == wallets.balance`, and each transaction's `balance` equals the running total at that point.

### Money precision: integers, not floats

Floats can't represent most decimals exactly (`0.1 + 0.2 = 0.30000000000000004`). Every amount is therefore:

1. **parsed from its decimal string** into an integer number of 1/10,000 units (`"4.1203"` becomes `41203`) without any float multiplication, and rejected if it has more than 4 decimals;
2. **stored and added as an integer**, where integer arithmetic is exact (the maximum is 10¹⁵ units, well within `Number.MAX_SAFE_INTEGER`);
3. **divided by 10,000 only when building the response**, so the API still returns plain numbers such as `12.4`.

I chose integer units over `Decimal128` because MongoDB's `$inc` on an integer is atomic and exact, the values stay as simple JS numbers, and the conversion happens in one small module (`src/utils/money.js`) that is unit tested.

### Race conditions

A naive `read balance → compute → write balance` loses updates when two requests interleave, and two concurrent debits can both pass an "enough balance?" check. `POST /transact` avoids this:

```js
await mongoose.connection.transaction(async (session) => {
  // (1) atomic, conditional balance change: the check and the write are one operation
  const wallet = await Wallet.findOneAndUpdate(
    { _id: walletId, balance: { $gte: debitUnits } },   // guard: no overdraft
    { $inc: { balance: deltaUnits } },
    { new: true, session },
  );
  if (!wallet) throw notFoundOrInsufficientFunds;
  // (2) ledger entry with the exact post-update balance
  await Transaction.create([{ walletId, amount: deltaUnits, balance: wallet.balance, ... }], { session });
});
```

- **(1)** MongoDB applies `findOneAndUpdate` atomically under a document-level lock. The balance guard and the `$inc` happen as a single operation, so concurrent debits can never both spend the same money, and no update is lost. No application-level lock or version field is needed.
- **The multi-document transaction** around (1) and (2) means a wallet change and its ledger row are committed together or not at all. The `balance` stored on the transaction is the value produced by that exact update. Concurrent writers to the same wallet get a `WriteConflict`, which the driver's transaction helper retries automatically, so in effect writes to one wallet are serialised.
- `POST /setup` creates the wallet and its opening `Setup` transaction in one transaction for the same reason.

The test suite checks this: 50 concurrent debits of 1 against a balance of 20 give exactly 20 successes, 30 `INSUFFICIENT_FUNDS` responses, a final balance of 0, and 20 distinct "balance after" values from 19 down to 0.

### Indexes and queries

| Index | Serves |
|---|---|
| `transactions { walletId: 1, date: -1, _id: -1 }` | `GET /transactions` (default newest first), CSV export, `countDocuments({ walletId })` |
| `transactions { walletId: 1, amount: -1, _id: -1 }` | `GET /transactions?sortBy=amount` |
| `wallets { _id }` (default) | `GET /wallet/:id`, `POST /transact` |
| `transactions { walletId: 1, idempotencyKey: 1 }` **unique, partial** | exactly-once `POST /transact` per key and wallet; replay lookup |
| `wallets { idempotencyKey: 1 }` **unique, partial** | exactly-once `POST /setup` per key; replay lookup |

The idempotency indexes are *partial* (only documents that have a key), so requests without a key cost nothing extra. Indexes are created at startup with `createIndexes()`, which only adds missing indexes and never drops existing ones.

- Each listing query is `find({ walletId }).sort({ date|amount: ±1, _id: ±1 }).skip(skip).limit(limit)`. It is answered from the index with no in-memory sort, and MongoDB walks the index backwards for ascending order. `_id` is the tie-breaker, so pages stay stable when two transactions share a timestamp or amount.
- The page query and `countDocuments` (for `X-Total-Count`) run in parallel.
- CSV export **streams** a cursor (`batchSize: 500`) and respects back-pressure, so memory use stays flat however many transactions a wallet has. Description cells are escaped and protected against spreadsheet formula injection.
- `limit` is capped at 100. Offset pagination (`skip`) was required by the spec. For very deep pages, keyset pagination (`date < lastDate`) would be the next step (see §7).

---

## 4. UI

The UI is served by the same app at `/` and needs no build step.

**Page 1: Wallet (`/`)**
- If no wallet id is saved in `localStorage`, it shows a form with **Username** and an optional **Initial balance**, which calls `POST /setup`.
- The wallet id is saved in `localStorage`, so returning visitors see their wallet's name and balance (`GET /wallet/:id`). A stale id (wallet not found) is cleared automatically.
- The transaction form has an **amount** field, a **Credit / Debit toggle**, an optional description and **Submit**. The balance updates straight from the response.
- A link leads to the transactions page.

**Page 2: Transactions (`/transactions.html`)**
- A table of transactions with server-side **pagination** (Previous/Next, rows per page 10/25/50/100, "Showing x–y of N").
- Click the **Date** or **Amount** headers to **sort** (ascending/descending). Sorting runs on the server, so it is correct across all pages, not just the visible one.
- **Export CSV** downloads every transaction for the wallet in the current sort order.

---

## 5. Project structure

```
src/
  server.js                 # boot: validate config, connect DB, create indexes, listen, timeouts, graceful shutdown
  app.js                    # express app: middleware, routes, static UI, error mapping (incl. 503 for DB outages)
  config.js                 # env parsing + validation
  middleware/index.js       # request id + logging, security headers, CORS, no-store, rate limit
  routes/walletRoutes.js    # HTTP layer: /setup, /transact/:walletId, /transactions, /transactions/export, /wallet/:id
  services/walletService.js # business logic, transactions, DTO mapping
  models/wallet.js          # wallets schema
  models/transaction.js     # transactions schema + indexes
  utils/money.js            # decimal string <-> integer units
  utils/validate.js         # input validation, paging/sort parsing
  utils/errors.js           # typed errors -> HTTP status
  utils/csv.js              # CSV escaping
  utils/idempotency.js      # Idempotency-Key parsing, request hashing, duplicate detection
  utils/logger.js           # JSON-lines structured logger
public/
  index.html, transactions.html, css/styles.css, js/{api,home,transactions}.js
test/
  unit.test.js              # unit tests (no DB): money, CSV, idempotency helpers
  api.test.js               # end-to-end API tests on an in-memory Mongo replica set
Dockerfile, docker-compose.yml, render.yaml, .env.example
```

---

## 6. Testing

```bash
npm install
npm test            # unit + API tests (downloads a MongoDB binary on first run)
npm run test:unit   # unit tests only, no DB needed
```

**Smoke test against a running service** (local or deployed, no dependencies):

```bash
npm run smoke                                          # http://localhost:3000
node scripts/smoke-test.js https://highlevel-wallet-service-d21c.onrender.com
```

It checks every endpoint and error case end to end, including 4-decimal precision, idempotent retries, 10 simultaneous duplicate requests, 15 simultaneous debits that must not overdraw, pagination, sorting, CSV export, headers and both UI pages. It only modifies wallets it creates.

The API tests use `mongodb-memory-server` to start a real single-node replica set and cover:
- the brief's walkthrough (setup, credit, list, get) and the exact response shapes;
- 4-decimal precision (`20.5612 + 4.1203 + 0.321 − 1.0045 = 23.998`) and rejection of a 5th decimal;
- overdraft rejection and DEBIT typing;
- **concurrency:** 50 parallel debits that never overdraw, plus 40 parallel credits that are never lost;
- **idempotency:** a retry with the same key is applied once and replays the response; 20 concurrent duplicates move money exactly once; 10 concurrent duplicate setups create one wallet; reusing a key with a different body gives 409; a failed request doesn't use up its key;
- pagination and sorting by date and amount, CSV export and escaping;
- liveness/readiness probes (readiness turns 503 during shutdown, liveness stays 200);
- request id, `no-store` and security headers;
- validation and 404 cases.

---

## 7. Production readiness: idempotency, retries and failure handling

### Duplicate requests and idempotency

**The problem.** The dangerous case for a wallet isn't a malformed request. It's a *correct request sent twice*:
- The client times out but the server already committed, so the client retries.
- The user double-clicks Submit.
- A mobile network drops the response, or a proxy retries a POST.

Without protection, each of these debits the wallet twice.

**The solution.** `POST /setup` and `POST /transact` accept an `Idempotency-Key` header, the same pattern Stripe and Adyen use.

1. **Key lookup.** If a transaction with this key already exists for the wallet, the stored response is returned (same `transactionId`, same balance-after) with `Idempotent-Replayed: true`. Nothing is applied again.
2. **The key is stored on the ledger row it created**, inside the same MongoDB transaction as the balance `$inc`. The key and the money commit together or roll back together. There is no separate key store that could disagree with the ledger.
3. **Concurrent duplicates.** Two identical requests can both pass step 1 at the same moment. A **unique index on `(walletId, idempotencyKey)`** settles it: the second ledger insert fails with a duplicate-key error, MongoDB rolls back its whole transaction (including its `$inc`), and the service returns the first request's response. Correctness comes from the database's unique index, not from an application lock.
4. **Key reuse with a different body.** A SHA-256 hash of the normalised request is stored with the key. The same key with a different amount or description returns `409 IDEMPOTENCY_KEY_REUSED` instead of silently returning a response for a different operation.
5. **Failures don't use up a key.** A request that fails, for example with `422` insufficient funds, rolls back and stores nothing, so the client can retry the same key later.

The UI generates a UUID per action and **keeps the same key when a request times out or returns 429/5xx**, so pressing Submit again is always safe. It gets a new key only after a definitive answer. The Submit button is also disabled while a request is in flight.

The key is optional, so the API stays exactly as specified. Clients that send no key get at-least-once behaviour on retry, which is the standard trade-off.

### What else could go wrong, and how it is handled

| Risk | Handling |
|---|---|
| Two debits race and overdraw | Atomic conditional `$inc` (`balance >= debit` checked inside the update) |
| Lost update from concurrent writes | `$inc` is atomic; wallet + ledger in one transaction; write conflicts are retried by the driver |
| Ledger and balance disagree after a crash | Wallet update and ledger insert are one multi-document transaction (all or nothing) |
| Server says "success" but the write is lost on failover | Transactions commit with `writeConcern: majority` and snapshot reads |
| Commit outcome unknown (network blip during commit) | Driver retries the commit (`UnknownTransactionCommitResult`). If it still fails the client gets `503` and retries safely with the same key |
| Float rounding errors | Integer units of 0.0001, parsed from the decimal string |
| Balance overflow | Credits guarded so the balance stays ≤ 10¹⁵ units (within `MAX_SAFE_INTEGER`) |
| Database down or slow | Readiness probe (`/health/ready`) pings the DB, so traffic only goes to instances that can reach it; liveness (`/health/live`) doesn't depend on the DB, so a DB outage doesn't trigger restart loops; DB errors map to `503` + `Retry-After` instead of `500`; reads have a `maxTimeMS` limit |
| Abuse / request floods | Per-IP rate limit (`429` + `Retry-After`), 10 KB body limit, `limit` ≤ 100, `skip` ≤ 1,000,000 |
| Huge CSV export | Streamed from a cursor with back-pressure; stops reading if the client disconnects |
| Deploys cutting requests mid-transaction | `SIGTERM` flips readiness to `503`, stops new connections, waits for in-flight requests, then closes the DB pool |
| Proxy keep-alive 502s / slow clients | `keepAliveTimeout` 65 s (above load-balancer idle timeouts), header and request timeouts |
| Stale balances from caches | `Cache-Control: no-store` on all API responses |
| Browser attacks on the UI | CSP, `X-Frame-Options: DENY`, `nosniff`, HSTS in production; user text rendered with `textContent` only; CSV formula-injection guard |
| Debugging production issues | JSON-lines logs with a request id that is echoed in `X-Request-Id` and in every error body |
| Bad configuration | Env vars validated at startup; the process exits immediately with a clear message |
| Missing indexes | Created at startup before the server accepts traffic; `createIndexes()` never drops indexes |

### Known limits and next steps at scale

- **Rate limiting is in memory, per instance.** With several instances it should move to Redis or the platform's edge rate limiting.
- **Hot wallets.** All writes to one wallet are serialised by design, which is correct. A single wallet receiving thousands of writes per second would need a queue or sharded sub-balances.
- **Idempotency keys are kept for good** (they're part of the ledger row). At large scale they could move to a TTL collection, such as 24 h retention like Stripe.
- **Deep pagination** uses `skip`, as the spec requires. Keyset pagination (`date < lastSeenDate`) would make deep pages O(1).
- **Auth** is intentionally absent (the brief asks for an open API). In production every wallet would belong to an authenticated user.
- **Metrics/tracing** (Prometheus, OpenTelemetry) would sit on top of the request-id logging.

---

## 8. Design decisions and trade-offs

- **Signed `amount` in the ledger.** The request uses a signed amount, and the ledger stores the same value, together with `type`. Sorting by amount then orders debits below credits, and summing the column gives the balance.
- **Malformed ids return 404, not 400.** A wallet id that is not a valid ObjectId can't exist, and this keeps storage details out of the API.
- **`X-Total-Count` header** keeps the `/transactions` body exactly as specified (an array) while still giving the UI a total for pagination.
- **Idempotency via a unique index on the ledger** rather than a separate key store (Redis or a keys table). The key commits atomically with the money, and the database settles races. The cost is that keys live as long as the ledger.
- **No extra dependencies** for security headers, CORS, rate limiting or logging. Each is a few lines and easy to review. In a larger codebase I'd use `helmet`, `express-rate-limit` with a Redis store, and `pino`.
