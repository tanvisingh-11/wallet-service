'use strict';

const path = require('path');
const express = require('express');
const mongoose = require('mongoose');
const walletRoutes = require('./routes/walletRoutes');
const { config } = require('./config');
const { AppError } = require('./utils/errors');
const logger = require('./utils/logger');
const { requestContext, securityHeaders, cors, noStore, rateLimit } = require('./middleware');

/** Errors from MongoDB that mean "try again shortly", not "bad request". */
function isTransientDbError(err) {
  const name = err && err.name;
  return name === 'MongoNetworkError'
    || name === 'MongoServerSelectionError'
    || name === 'MongoNetworkTimeoutError'
    || name === 'MongooseServerSelectionError'
    || (err && err.code === 50) // MaxTimeMSExpired
    || (err && typeof err.hasErrorLabel === 'function'
      && (err.hasErrorLabel('TransientTransactionError') || err.hasErrorLabel('UnknownTransactionCommitResult')));
}

function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy);

  app.use(requestContext());
  app.use(securityHeaders(config));
  app.use(cors());

  // ---------- Health probes (not rate limited) ----------
  // Liveness:  is the process alive and serving HTTP? Deliberately does NOT
  //            check MongoDB: a DB outage must not make the platform restart
  //            every app instance (that wouldn't fix the DB).
  // Readiness: should this instance receive traffic? Requires a DB ping, and
  //            turns 503 as soon as graceful shutdown starts so the load
  //            balancer drains the instance before it exits.
  // /health:   alias of readiness (used by Render, Docker and the README).
  app.locals.shuttingDown = false;
  const startedAt = Date.now();

  async function pingDb(timeoutMs = 2000) {
    if (mongoose.connection.readyState !== 1) return false;
    let timer;
    try {
      return await Promise.race([
        mongoose.connection.db.admin().ping().then(() => true),
        new Promise((resolve) => { timer = setTimeout(() => resolve(false), timeoutMs); }),
      ]);
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  app.get('/health/live', (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.status(200).json({ status: 'ok', uptimeSeconds: Math.round((Date.now() - startedAt) / 1000) });
  });

  async function readiness(req, res) {
    res.set('Cache-Control', 'no-store');
    if (app.locals.shuttingDown) {
      return res.status(503).json({ status: 'shutting_down', db: 'unknown' });
    }
    const dbUp = await pingDb();
    return res.status(dbUp ? 200 : 503).json({ status: dbUp ? 'ok' : 'degraded', db: dbUp ? 'up' : 'down' });
  }
  app.get('/health/ready', readiness);
  app.get('/health', readiness);

  // API. The middleware is scoped to API paths so static UI files are not
  // rate limited and stay cacheable. ('/transactions' does not match '/transactions.html'.)
  const API_PATHS = ['/setup', '/transact', '/transactions', '/wallet'];
  app.use(
    API_PATHS,
    rateLimit({ windowMs: config.rateLimitWindowMs, max: config.rateLimitMax }),
    noStore(),
    express.json({ limit: '10kb' }),
  );
  app.use(walletRoutes);

  // UI (page 1: index.html, page 2: transactions.html)
  app.use(express.static(path.join(__dirname, '..', 'public'), {
    extensions: ['html'],
    maxAge: config.isProduction ? '1h' : 0,
  }));

  app.use((req, res) => {
    res.status(404).json({
      error: { code: 'NOT_FOUND', message: `Route ${req.method} ${req.path} not found`, requestId: req.id },
    });
  });

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    const send = (status, code, message) => {
      if (res.headersSent) return res.destroy(err);
      return res.status(status).json({ error: { code, message, requestId: req.id } });
    };

    if (err instanceof AppError) return send(err.status, err.code, err.message);
    if (err.type === 'entity.parse.failed') return send(400, 'INVALID_JSON', 'Request body is not valid JSON');
    if (err.type === 'entity.too.large') return send(413, 'PAYLOAD_TOO_LARGE', 'Request body too large');
    if (err.type === 'encoding.unsupported' || err.type === 'charset.unsupported') {
      return send(415, 'UNSUPPORTED_ENCODING', err.message);
    }
    if (err instanceof mongoose.Error.ValidationError) return send(400, 'VALIDATION_ERROR', err.message);
    if (isTransientDbError(err)) {
      (req.log || logger).warn('db_unavailable', { err: err.message, name: err.name });
      res.set('Retry-After', '2');
      // Safe to retry: with the same Idempotency-Key a retry can't double-apply.
      return send(503, 'SERVICE_UNAVAILABLE', 'Temporarily unavailable, please retry');
    }

    (req.log || logger).error('unhandled_error', { err: err.message, stack: err.stack });
    return send(500, 'INTERNAL_ERROR', 'Something went wrong');
  });

  return app;
}

module.exports = { createApp };
