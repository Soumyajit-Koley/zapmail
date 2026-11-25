import type { NextFunction, Request, Response } from 'express';
import { env } from '../config/env';
import { clearAuthCookies, resolveSessionContext } from '../modules/auth/session.service';
import { ApiError } from '../utils/ApiError';

export async function requireAuth(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const rawToken = req.cookies?.[env.SESSION_COOKIE_NAME] as string | undefined;

    if (!rawToken) {
      next(ApiError.unauthorized('Authentication required'));
      return;
    }

    const authContext = await resolveSessionContext(rawToken);
    if (!authContext) {
      clearAuthCookies(res);
      next(ApiError.unauthorized('Session is invalid or expired'));
      return;
    }

    req.auth = authContext;
    next();
  } catch (error) {
    next(error);
  }
}
