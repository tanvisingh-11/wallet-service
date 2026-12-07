'use strict';

class AppError extends Error {
  constructor(status, code, message) {
    super(message);
    this.name = this.constructor.name;
    this.status = status;
    this.code = code;
  }
}

class ValidationError extends AppError {
  constructor(message) {
    super(400, 'VALIDATION_ERROR', message);
  }
}

class NotFoundError extends AppError {
  constructor(message) {
    super(404, 'NOT_FOUND', message);
  }
}

class IdempotencyConflictError extends AppError {
  constructor(message = 'This Idempotency-Key was already used with a different request') {
    super(409, 'IDEMPOTENCY_KEY_REUSED', message);
  }
}

class InsufficientFundsError extends AppError {
  constructor(message = 'Insufficient balance for this debit') {
    super(422, 'INSUFFICIENT_FUNDS', message);
  }
}

class RateLimitError extends AppError {
  constructor(retryAfterSeconds) {
    super(429, 'RATE_LIMITED', 'Too many requests, please slow down');
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

module.exports = {
  AppError,
  ValidationError,
  NotFoundError,
  IdempotencyConflictError,
  InsufficientFundsError,
  RateLimitError,
};
