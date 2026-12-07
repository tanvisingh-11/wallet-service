'use strict';

const mongoose = require('mongoose');
const { ValidationError, NotFoundError } = require('./errors');

const NAME_MAX = 100;
const DESCRIPTION_MAX = 255;
const LIMIT_DEFAULT = 10;
const LIMIT_MAX = 100;

function requireString(value, field, max, { required = true } = {}) {
  if (value === undefined || value === null || value === '') {
    if (required) throw new ValidationError(`${field} is required`);
    return '';
  }
  if (typeof value !== 'string') throw new ValidationError(`${field} must be a string`);
  const trimmed = value.trim();
  if (required && trimmed === '') throw new ValidationError(`${field} is required`);
  if (trimmed.length > max) throw new ValidationError(`${field} must be at most ${max} characters`);
  return trimmed;
}

const validateName = (v) => requireString(v, 'name', NAME_MAX);
const validateDescription = (v) => requireString(v, 'description', DESCRIPTION_MAX, { required: false });

/**
 * Ids are MongoDB ObjectIds. A malformed id cannot match any wallet, so it is
 * reported as "not found" (404) rather than leaking storage details.
 */
function toObjectId(id, what = 'Wallet') {
  if (typeof id !== 'string' || !mongoose.isValidObjectId(id) || !/^[a-f\d]{24}$/i.test(id)) {
    throw new NotFoundError(`${what} not found`);
  }
  return new mongoose.Types.ObjectId(id);
}

function parseNonNegativeInt(value, field, fallback) {
  if (value === undefined || value === '') return fallback;
  if (!/^\d+$/.test(String(value))) {
    throw new ValidationError(`${field} must be a non-negative integer`);
  }
  return Number(value);
}

function parsePaging(query) {
  const skip = parseNonNegativeInt(query.skip, 'skip', 0);
  const limit = parseNonNegativeInt(query.limit, 'limit', LIMIT_DEFAULT);
  if (limit < 1 || limit > LIMIT_MAX) {
    throw new ValidationError(`limit must be between 1 and ${LIMIT_MAX}`);
  }
  if (skip > 1_000_000) throw new ValidationError('skip is too large');
  return { skip, limit };
}

function parseSort(query) {
  const sortBy = query.sortBy === undefined ? 'date' : query.sortBy;
  const order = query.order === undefined ? 'desc' : query.order;
  if (!['date', 'amount'].includes(sortBy)) {
    throw new ValidationError("sortBy must be 'date' or 'amount'");
  }
  if (!['asc', 'desc'].includes(order)) {
    throw new ValidationError("order must be 'asc' or 'desc'");
  }
  return { sortBy, order };
}

module.exports = {
  validateName,
  validateDescription,
  toObjectId,
  parsePaging,
  parseSort,
  LIMIT_MAX,
};
