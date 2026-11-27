/**
 * Error handling middleware
 */

import { Request, Response, NextFunction } from 'express';
import { logger, errorToObject } from '../utils/logger';

export class ApiError extends Error {
  constructor(
    public code: string,
    message: string,
    public statusCode: number = 400,
    public details?: Record<string, unknown>
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/** Human-readable messages for domain error codes (the code itself stays machine-readable). */
const USER_MESSAGES: Record<string, string> = {
  INVALID_PHONE_NUMBER: 'Enter a valid phone number: +234 followed by 10 digits, or +237 followed by 9 digits.',
  PHONE_NUMBER_ALREADY_EXISTS: 'This phone number is already registered. Please log in instead.',
  REGISTRATION_IN_PROGRESS: 'A registration for this number is already in progress. Please try again in a few seconds.',
  USER_NOT_FOUND: 'No account was found. Please check the details, or sign up first.',
  NO_VERIFICATION_CODE_SENT: 'No verification code is pending for this number. Please request a new code.',
  VERIFICATION_CODE_EXPIRED: 'This code has expired. Please request a new one.',
  INVALID_VERIFICATION_CODE: 'That code is not correct. Please check it and try again.',
  TOO_MANY_ATTEMPTS: 'Too many wrong attempts. Please request a new code.',
};

/**
 * Global error handler
 */
export function errorHandler(err: Error | ApiError, req: Request, res: Response, next: NextFunction) {
  const requestId = (req as any).requestId;

  if (err instanceof ApiError) {
    if (err.details?.retryAfterSeconds) res.setHeader('Retry-After', String(err.details.retryAfterSeconds));
    if (err.statusCode >= 500) logger.error('api.error', { requestId, code: err.code, path: req.path, ...errorToObject(err) });
    return res.status(err.statusCode).json({
      success: false,
      error: {
        code: err.code,
        message: err.message,
        statusCode: err.statusCode,
        ...(err.details || {}),
      },
    });
  }

  // Handle common error messages
  const errorMap: Record<string, { code: string; statusCode: number }> = {
    INVALID_PHONE_NUMBER: { code: 'INVALID_PHONE_NUMBER', statusCode: 400 },
    PHONE_NUMBER_ALREADY_EXISTS: {
      code: 'PHONE_NUMBER_ALREADY_EXISTS',
      statusCode: 409,
    },
    REGISTRATION_IN_PROGRESS: { code: 'REGISTRATION_IN_PROGRESS', statusCode: 409 },
    USER_NOT_FOUND: { code: 'USER_NOT_FOUND', statusCode: 404 },
    GROUP_NOT_FOUND: { code: 'GROUP_NOT_FOUND', statusCode: 404 },
    CONTRIBUTION_NOT_FOUND: {
      code: 'CONTRIBUTION_NOT_FOUND',
      statusCode: 404,
    },
    NO_VERIFICATION_CODE_SENT: {
      code: 'NO_VERIFICATION_CODE_SENT',
      statusCode: 400,
    },
    VERIFICATION_CODE_EXPIRED: {
      code: 'VERIFICATION_CODE_EXPIRED',
      statusCode: 400,
    },
    INVALID_VERIFICATION_CODE: {
      code: 'INVALID_VERIFICATION_CODE',
      statusCode: 400,
    },
    TOO_MANY_ATTEMPTS: { code: 'TOO_MANY_ATTEMPTS', statusCode: 429 },
    SESSION_NOT_FOUND: { code: 'SESSION_NOT_FOUND', statusCode: 404 },
    AI_SERVICE_ERROR: { code: 'AI_SERVICE_ERROR', statusCode: 503 },
    USER_OR_GROUP_NOT_FOUND: {
      code: 'USER_OR_GROUP_NOT_FOUND',
      statusCode: 404,
    },
  };

  const errorConfig = errorMap[err.message] || {
    code: 'INTERNAL_SERVER_ERROR',
    statusCode: 500,
  };

  // Unexpected failures are logged with their stack; domain errors (404, 409, ...) are already
  // visible in the access log written by requestLogger.
  if (errorConfig.statusCode >= 500) {
    logger.error('api.unhandled_error', { requestId, path: req.path, ...errorToObject(err), stack: err.stack });
  }

  // Internal 500s never leak their message to the client
  const message =
    errorConfig.statusCode >= 500 && errorConfig.code === 'INTERNAL_SERVER_ERROR'
      ? 'Something went wrong on our side. Please try again.'
      : USER_MESSAGES[errorConfig.code] || err.message;

  return res.status(errorConfig.statusCode).json({
    success: false,
    error: {
      code: errorConfig.code,
      message,
      statusCode: errorConfig.statusCode,
    },
  });
}

/**
 * 404 Not Found handler
 */
export function notFoundHandler(req: Request, res: Response) {
  res.status(404).json({
    success: false,
    error: {
      code: 'NOT_FOUND',
      message: `Route ${req.method} ${req.path} not found`,
      statusCode: 404,
    },
  });
}
