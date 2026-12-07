'use strict';

/**
 * Minimal structured logger: one JSON object per line on stdout/stderr, which
 * hosting log viewers (Render, Datadog, CloudWatch...) can search and filter.
 */

const silent = process.env.NODE_ENV === 'test';

function write(level, msg, fields = {}) {
  if (silent && level !== 'error') return;
  const line = JSON.stringify({ level, time: new Date().toISOString(), msg, ...fields });
  if (level === 'error') process.stderr.write(`${line}\n`);
  else process.stdout.write(`${line}\n`);
}

function child(base) {
  return {
    info: (msg, fields) => write('info', msg, { ...base, ...fields }),
    warn: (msg, fields) => write('warn', msg, { ...base, ...fields }),
    error: (msg, fields) => write('error', msg, { ...base, ...fields }),
  };
}

module.exports = { ...child({}), child };
