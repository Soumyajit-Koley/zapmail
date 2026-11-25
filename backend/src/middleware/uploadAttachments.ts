import type { NextFunction, Request, RequestHandler, Response } from 'express';
import multer from 'multer';
import { env } from '../config/env';
import { ApiError } from '../utils/ApiError';

const attachmentMulter = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: env.MAX_ATTACHMENT_SIZE_MB * 1024 * 1024,
    files: env.MAX_ATTACHMENTS_PER_CAMPAIGN,
  },
});

function handleMulterError(error: unknown, next: NextFunction): void {
  if (error instanceof multer.MulterError) {
    if (error.code === 'LIMIT_FILE_SIZE') {
      next(
        ApiError.badRequest(
          `Each attachment must be at most ${env.MAX_ATTACHMENT_SIZE_MB}MB`,
        ),
      );
      return;
    }
    if (error.code === 'LIMIT_FILE_COUNT' || error.code === 'LIMIT_UNEXPECTED_FILE') {
      next(
        ApiError.badRequest(
          `Maximum of ${env.MAX_ATTACHMENTS_PER_CAMPAIGN} attachments allowed per request`,
        ),
      );
      return;
    }
    next(ApiError.badRequest(error.message));
    return;
  }

  next(error);
}

/**
 * Parses multipart/form-data file uploads under field name "attachments" while
 * letting standard application/json requests pass through untouched.
 */
export const parseOptionalAttachmentsUpload: RequestHandler = (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  if (!req.is('multipart/form-data')) {
    next();
    return;
  }

  const handler = attachmentMulter.array('attachments', env.MAX_ATTACHMENTS_PER_CAMPAIGN);
  handler(req, res, (err) => {
    if (err) {
      handleMulterError(err, next);
      return;
    }
    next();
  });
};

export const requireAttachmentsUpload: RequestHandler = (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  const handler = attachmentMulter.array('attachments', env.MAX_ATTACHMENTS_PER_CAMPAIGN);
  handler(req, res, (err) => {
    if (err) {
      handleMulterError(err, next);
      return;
    }
    next();
  });
};
