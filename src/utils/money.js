'use strict';

/**
 * Money handling.
 *
 * All amounts and balances are stored and computed as INTEGERS in
 * "units" of 1/10,000 (4 decimal places). 20.5612 -> 205612.
 *
 * Why: IEEE-754 floats can't represent most decimals exactly
 * (0.1 + 0.2 !== 0.3). Integer addition is exact, and MongoDB's `$inc`
 * on an integer field is atomic, so the database can apply the change
 * without a read-modify-write in application code.
 *
 * Input is parsed from its decimal STRING form (never multiplied as a
 * float), so 4.1203 becomes exactly 41203 units.
 */

const { ValidationError } = require('./errors');

const DECIMALS = 4;
const SCALE = 10 ** DECIMALS; // 10_000
const SCALE_BIG = BigInt(SCALE);

// Upper bound for any single amount / balance (in units). Keeps every
// value inside Number.MAX_SAFE_INTEGER so integer math stays exact.
// 10^15 units = 100,000,000,000 (1e11) in currency.
const MAX_UNITS = 10 ** 15;

const DECIMAL_RE = /^[+-]?\d+(\.\d+)?$/;

/**
 * Parse a user-supplied amount (number or numeric string) into integer units.
 * Throws ValidationError for anything that is not a plain decimal with
 * at most 4 fraction digits.
 */
function toUnits(value, field = 'amount') {
  let str;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new ValidationError(`${field} must be a finite number`);
    }
    str = String(value); // e.g. 1e-7 -> "1e-7", rejected by the regex below
  } else if (typeof value === 'string' && value.trim() !== '') {
    str = value.trim();
  } else {
    throw new ValidationError(`${field} must be a number`);
  }

  if (!DECIMAL_RE.test(str)) {
    throw new ValidationError(`${field} must be a plain decimal number (e.g. 20.5612)`);
  }

  const negative = str.startsWith('-');
  const unsigned = str.replace(/^[+-]/, '');
  const [intPart, fracPart = ''] = unsigned.split('.');

  if (fracPart.length > DECIMALS) {
    throw new ValidationError(`${field} supports at most ${DECIMALS} decimal places`);
  }

  const units = BigInt(intPart) * SCALE_BIG + BigInt(fracPart.padEnd(DECIMALS, '0'));
  if (units > BigInt(MAX_UNITS)) {
    throw new ValidationError(`${field} is too large`);
  }

  const n = Number(units);
  return negative && n !== 0 ? -n : n;
}

/** Convert integer units back to a JS number for API responses (12.4, not 124000). */
function fromUnits(units) {
  return units / SCALE;
}

module.exports = { toUnits, fromUnits, SCALE, DECIMALS, MAX_UNITS };
