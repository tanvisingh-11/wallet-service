'use strict';

const crypto = require('crypto');
const logger = require('../utils/logger');
const { RateLimitError } = require('../utils/errors');

/**
 * Request id: reuse the caller's X-Request-Id when it looks sane (so a request
 * can be traced across services), otherwise generate one. It is echoed in the
 * response header, attached to every log line and included in error bodies.
 */
function requestContext() {
  return (req, res, next) => {
    const incoming = req.get('X-Request-Id');
    req.id = incoming && /^[A-Za-z0-9_\-.:]{1,128}$/.test(incoming) ? incoming : crypto.randomUUID();
    res.set('X-Request-Id', req.id);
    req.log = logger.child({ requestId: req.id });

    const start = process.hrtime.bigint();
    res.on('finish', () => {
      req.log.info('request', {
        method: req.method,
        path: req.path,
        status: res.statusCode,
        durationMs: Math.round(Number(process.hrtime.bigint() - start) / 1e5) / 10,
        ip: req.ip,
        replayed: res.get('Idempotent-Replayed') === 'true' || undefined,
      });
    });
    next();
  };
}

/** Security headers (what `helmet` would set for this app) without the dependency. */
function securityHeaders({ isProduction }) {
  return (req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('X-Frame-Options', 'DENY');
    res.set('Referrer-Policy', 'no-referrer');
    res.set(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; "
        + "connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
    );
    if (isProduction) res.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    next();
  };
}

/** The API is intentionally open (no auth, per the brief), so allow any origin. */
function cors() {
  return (req, res, next) => {
    res.set('Access-Control-Allow-Origin', '*');
    res.set('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
    res.set('Access-Control-Allow-Headers', 'Content-Type, Idempotency-Key, X-Request-Id');
    res.set(
      'Access-Control-Expose-Headers',
      'X-Total-Count, Content-Disposition, Idempotent-Replayed, X-Request-Id, Retry-After',
    );
    res.set('Access-Control-Max-Age', '600');
    if (req.method === 'OPTIONS') return res.sendStatus(204);
    return next();
  };
}

/** Balances, ledgers and errors must never be served from a browser or proxy cache. */
function noStore() {
  return (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  };
}

/**
 * Per-IP fixed-window rate limiter, in memory.
 * Good enough for a single instance; with several instances this would move to
 * Redis (or the platform's edge rate limiting) so the limit is shared.
 */
function rateLimit({ windowMs, max }) {
  if (!max) return (req, res, next) => next();
  const hits = new Map(); // ip -> { count, resetAt }

  const sweep = setInterval(() => {
    const now = Date.now();
    for (const [ip, entry] of hits) if (entry.resetAt <= now) hits.delete(ip);
  }, windowMs);
  sweep.unref();

  return (req, res, next) => {
    const now = Date.now();
    const key = req.ip || 'unknown';
    let entry = hits.get(key);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + windowMs };
      hits.set(key, entry);
    }
    entry.count += 1;
    res.set('RateLimit-Limit', String(max));
    res.set('RateLimit-Remaining', String(Math.max(0, max - entry.count)));
    if (entry.count > max) {
      const retryAfter = Math.ceil((entry.resetAt - now) / 1000);
      res.set('Retry-After', String(retryAfter));
      return next(new RateLimitError(retryAfter));
    }
    return next();
  };
}

module.exports = { requestContext, securityHeaders, cors, noStore, rateLimit };
