'use strict';

require('dotenv').config();
const mongoose = require('mongoose');
const { config, assertStartupConfig } = require('./config');
const logger = require('./utils/logger');
const { createApp } = require('./app');

async function connectDb() {
  mongoose.set('strictQuery', true);
  // Indexes are created explicitly below; don't let Mongoose build them lazily in prod.
  mongoose.set('autoIndex', false);

  mongoose.connection.on('disconnected', () => logger.warn('mongo_disconnected'));
  mongoose.connection.on('reconnected', () => logger.info('mongo_reconnected'));
  mongoose.connection.on('error', (err) => logger.error('mongo_error', { err: err.message }));

  await mongoose.connect(config.mongoUri, {
    serverSelectionTimeoutMS: 10_000,
    maxPoolSize: config.mongoMaxPoolSize,
    retryWrites: true,
    writeConcern: { w: 'majority' },
  });

  // createIndexes only ADDS missing indexes (unlike syncIndexes, it never drops any).
  // The unique idempotency indexes must exist before traffic is accepted.
  await Promise.all(Object.values(mongoose.models).map((m) => m.createIndexes()));
  logger.info('mongo_connected');
}

async function main() {
  assertStartupConfig();
  await connectDb();

  const app = createApp();
  const server = app.listen(config.port, () => logger.info('listening', { port: config.port, env: config.env }));

  // Keep-alive longer than typical load-balancer idle timeouts (60s) to avoid
  // sporadic 502s; bound how long a slow client may take to send a request.
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;
  server.requestTimeout = 70_000;

  let shuttingDown = false;
  const shutdown = (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info('shutdown_start', { signal });
    // Readiness probe now returns 503, so the load balancer stops routing new traffic here.
    app.locals.shuttingDown = true;
    // Stop accepting connections, let in-flight requests (and their DB
    // transactions) finish, then close the pool.
    server.close(async () => {
      await mongoose.disconnect().catch(() => {});
      logger.info('shutdown_complete');
      process.exit(0);
    });
    server.closeIdleConnections?.();
    setTimeout(() => {
      logger.error('shutdown_timeout');
      process.exit(1);
    }, config.shutdownTimeoutMs).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

// Crash loudly on programming errors; the platform restarts the process.
process.on('unhandledRejection', (reason) => {
  logger.error('unhandled_rejection', { err: reason instanceof Error ? reason.stack : String(reason) });
  process.exit(1);
});
process.on('uncaughtException', (err) => {
  logger.error('uncaught_exception', { err: err.stack });
  process.exit(1);
});

main().catch((err) => {
  logger.error('startup_failed', { err: err.stack || err.message });
  process.exit(1);
});
