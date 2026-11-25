import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { env } from '../config/env';
import { ApiError } from '../utils/ApiError';
import { sha256Hex } from '../utils/crypto';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function timingSafeHexEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function isAllowedOrigin(req: Request): boolean {
  const originHeader = req.get('origin');
  if (originHeader) {
    return env.corsOriginList.includes(originHeader);
  }

  const refererHeader = req.get('referer');
  if (refererHeader) {
    try {
      const refererOrigin = new URL(refererHeader).origin;
      return env.corsOriginList.includes(refererOrigin);
    } catch {
      return false;
    }
  }

  return env.isTest;
}

export function requireCsrfProtection(
  req: Request,
  _res: Response,
  next: NextFunction,
): void {
  if (SAFE_METHODS.has(req.method.toUpperCase())) {
    next();
    return;
  }

  if (!req.auth) {
    next(ApiError.unauthorized('Authentication required'));
    return;
  }

  if (!isAllowedOrigin(req)) {
    next(ApiError.forbidden('Invalid request origin'));
    return;
  }

  const headerToken = req.get('x-csrf-token');
  const cookieToken = req.cookies?.[env.CSRF_COOKIE_NAME] as string | undefined;

  if (!headerToken || !cookieToken) {
    next(ApiError.forbidden('Missing CSRF token'));
    return;
  }

  const headerHash = sha256Hex(headerToken);
  const cookieHash = sha256Hex(cookieToken);

  if (
    !timingSafeHexEqual(headerHash, req.auth.csrfTokenHash) ||
    !timingSafeHexEqual(cookieHash, req.auth.csrfTokenHash)
  ) {
    next(ApiError.forbidden('Invalid CSRF token'));
    return;
  }

  next();
}
