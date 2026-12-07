'use strict';

/**
 * All runtime configuration in one place, validated at startup so a bad
 * deployment fails immediately instead of on the first request.
 */

function int(name, fallback, { min = 0 } = {}) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min) {
    throw new Error(`Invalid ${name}=${raw}: expected an integer >= ${min}`);
  }
  return n;
}

function trustProxy(raw) {
  if (raw === undefined || raw === '' || raw === 'true') return true;
  if (raw === 'false') return false;
  if (/^\d+$/.test(raw)) return Number(raw);
  return raw; // e.g. "loopback, 10.0.0.0/8"
}

const env = process.env.NODE_ENV || 'development';

const config = {
  env,
  isProduction: env === 'production',
  isTest: env === 'test',
  port: int('PORT', 3000, { min: 1 }),
  mongoUri: process.env.MONGODB_URI,
  mongoMaxPoolSize: int('MONGODB_MAX_POOL_SIZE', 20, { min: 1 }),
  // Upper bound for any single read query (ms).
  queryTimeoutMs: int('QUERY_TIMEOUT_MS', 5000, { min: 100 }),
  // Express "trust proxy": needed behind Render/Heroku/NGINX for correct client IPs.
  trustProxy: trustProxy(process.env.TRUST_PROXY),
  // Per-IP fixed-window rate limit. RATE_LIMIT_MAX=0 disables it.
  rateLimitWindowMs: int('RATE_LIMIT_WINDOW_MS', 60_000, { min: 1000 }),
  rateLimitMax: int('RATE_LIMIT_MAX', env === 'test' ? 0 : 300),
  shutdownTimeoutMs: int('SHUTDOWN_TIMEOUT_MS', 10_000, { min: 1000 }),
};

function assertStartupConfig() {
  if (!config.mongoUri) {
    throw new Error('MONGODB_URI is not set. Copy .env.example to .env and fill it in.');
  }
}

module.exports = { config, assertStartupConfig };
