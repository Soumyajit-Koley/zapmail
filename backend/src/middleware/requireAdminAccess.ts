import { TenantRole } from '@prisma/client';
import type { NextFunction, Request, Response } from 'express';
import { env } from '../config/env';
import { logger } from '../config/logger';
import { ApiError } from '../utils/ApiError';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const ADMIN_ROLES = new Set<TenantRole>([TenantRole.OWNER, TenantRole.ADMIN]);

function isTrustedAdminMutationOrigin(req: Request): boolean {
  const host = req.get('host');
  const expectedOrigins = new Set<string>(env.corsOriginList);
  if (host) {
    expectedOrigins.add(`http://${host}`);
    expectedOrigins.add(`https://${host}`);
  }

  const secFetchSite = req.get('sec-fetch-site');
  if (
    secFetchSite &&
    secFetchSite !== 'same-origin' &&
    secFetchSite !== 'same-site' &&
    secFetchSite !== 'none'
  ) {
    return false;
  }

  const originHeader = req.get('origin');
  if (originHeader) {
    return expectedOrigins.has(originHeader);
  }

  const refererHeader = req.get('referer');
  if (refererHeader) {
    try {
      return expectedOrigins.has(new URL(refererHeader).origin);
    } catch {
      return false;
    }
  }

  return env.isTest;
}

export function requireAdminAccess(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  if (!req.auth?.user || !req.auth?.tenant) {
    next(ApiError.unauthorized('Administrator authentication required'));
    return;
  }

  if (!ADMIN_ROLES.has(req.auth.tenant.role)) {
    next(ApiError.forbidden('Administrator role required to access queue dashboard'));
    return;
  }

  if (
    env.adminAllowedEmailList.length > 0 &&
    !env.adminAllowedEmailList.includes(req.auth.user.email.toLowerCase())
  ) {
    next(ApiError.forbidden('Your account is not authorized for queue administration'));
    return;
  }

  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.setHeader('Pragma', 'no-cache');

  next();
}

export function protectAdminQueueMutation(
  req: Request,
  _res: Response,
  next: NextFunction,
): void {
  if (SAFE_METHODS.has(req.method.toUpperCase())) {
    next();
    return;
  }

  if (env.BULL_BOARD_READ_ONLY) {
    next(ApiError.forbidden('Queue dashboard is running in read-only mode'));
    return;
  }

  if (!isTrustedAdminMutationOrigin(req)) {
    next(ApiError.forbidden('Untrusted origin for administrative queue action'));
    return;
  }

  logger.warn(
    {
      auditAction: 'BULL_BOARD_ADMIN_MUTATION',
      method: req.method,
      path: req.originalUrl,
      userId: req.auth?.user.id,
      userEmail: req.auth?.user.email,
      tenantId: req.auth?.tenant.id,
      role: req.auth?.tenant.role,
      ip: req.ip,
      requestId: req.requestId,
    },
    'Administrator executed queue management action via Bull Board',
  );

  next();
}
