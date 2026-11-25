import { Prisma } from '@prisma/client';
import type { ErrorRequestHandler } from 'express';
import { ZodError } from 'zod';
import { env } from '../config/env';
import { logger } from '../config/logger';
import type { ApiErrorResponse } from '../types/common';
import { ApiError } from '../utils/ApiError';

export const errorHandler: ErrorRequestHandler = (err, req, res, _next) => {
  let statusCode = 500;
  let code = 'INTERNAL_SERVER_ERROR';
  let message = 'An unexpected error occurred';
  let details: unknown;

  if (err instanceof ApiError) {
    statusCode = err.statusCode;
    code = err.code;
    message = err.message;
    details = err.details;
  } else if (err instanceof ZodError) {
    statusCode = 400;
    code = 'VALIDATION_ERROR';
    message = 'Request validation failed';
    details = err.issues.map((issue) => ({
      path: issue.path.join('.'),
      message: issue.message,
    }));
  } else if (err instanceof Prisma.PrismaClientKnownRequestError) {
    if (err.code === 'P2002') {
      statusCode = 409;
      code = 'UNIQUE_CONSTRAINT_VIOLATION';
      message = 'A record with the provided unique value already exists';
      details = err.meta;
    } else if (err.code === 'P2025') {
      statusCode = 404;
      code = 'RECORD_NOT_FOUND';
      message = 'The requested record does not exist';
    } else if (err.code === 'P2003') {
      statusCode = 400;
      code = 'FOREIGN_KEY_VIOLATION';
      message = 'Invalid relational reference provided';
    }
  } else if (err instanceof SyntaxError && 'body' in err) {
    statusCode = 400;
    code = 'INVALID_JSON';
    message = 'Malformed JSON request payload';
  }

  if (statusCode >= 500) {
    logger.error(
      {
        err,
        requestId: req.requestId,
        method: req.method,
        path: req.originalUrl,
      },
      'Unhandled server error',
    );
  } else {
    logger.warn(
      {
        statusCode,
        code,
        requestId: req.requestId,
        method: req.method,
        path: req.originalUrl,
      },
      message,
    );
  }

  const payload: ApiErrorResponse = {
    success: false,
    error: {
      code,
      message: statusCode >= 500 && env.isProduction ? 'Internal server error' : message,
      ...(details !== undefined ? { details } : {}),
    },
    requestId: req.requestId,
  };

  res.status(statusCode).json(payload);
};
