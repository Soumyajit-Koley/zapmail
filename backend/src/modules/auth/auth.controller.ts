import type { Request, Response } from 'express';
import { env } from '../../config/env';
import { logger } from '../../config/logger';
import { ApiError } from '../../utils/ApiError';
import { sendSuccess } from '../../utils/response';
import { authenticateWithGoogleProfile } from './auth.service';
import {
  createGoogleAuthorizationRequest,
  exchangeAndVerifyGoogleCallback,
} from './googleOAuth.service';
import {
  buildSessionCookieOptions,
  clearAuthCookies,
  revokeSession,
  setAuthCookies,
} from './session.service';

export async function initiateGoogleAuth(req: Request, res: Response): Promise<void> {
  const returnTo = typeof req.query.returnTo === 'string' ? req.query.returnTo : undefined;
  const { authorizationUrl, txBindingToken, ttlSeconds } =
    await createGoogleAuthorizationRequest(returnTo);

  res.cookie(env.OAUTH_TX_COOKIE_NAME, txBindingToken, {
    ...buildSessionCookieOptions(ttlSeconds * 1000),
    path: '/api/v1/auth/google/callback',
  });

  res.redirect(302, authorizationUrl);
}

export async function handleGoogleCallback(req: Request, res: Response): Promise<void> {
  const oauthError = typeof req.query.error === 'string' ? req.query.error : undefined;
  const code = typeof req.query.code === 'string' ? req.query.code : undefined;
  const state = typeof req.query.state === 'string' ? req.query.state : undefined;
  const txBindingCookie = req.cookies?.[env.OAUTH_TX_COOKIE_NAME] as string | undefined;

  res.clearCookie(env.OAUTH_TX_COOKIE_NAME, {
    ...buildSessionCookieOptions(),
    path: '/api/v1/auth/google/callback',
  });

  if (oauthError) {
    logger.warn({ oauthError, requestId: req.requestId }, 'Google OAuth returned error');
    const failUrl = new URL('/login', env.FRONTEND_URL);
    failUrl.searchParams.set('authError', oauthError);
    res.redirect(302, failUrl.toString());
    return;
  }

  if (!code || !state) {
    throw ApiError.badRequest('Missing required OAuth code or state parameter');
  }

  const { profile, returnTo } = await exchangeAndVerifyGoogleCallback({
    code,
    state,
    txBindingCookie,
  });

  const { session, userId, tenantId } = await authenticateWithGoogleProfile({
    profile,
    ipAddress: req.ip,
    userAgent: req.get('user-agent'),
  });

  setAuthCookies(res, session.rawSessionToken, session.rawCsrfToken);

  logger.info(
    { userId, tenantId, sessionId: session.sessionId, requestId: req.requestId },
    'User authenticated via Google OAuth',
  );

  const redirectTarget = new URL(returnTo, env.FRONTEND_URL);
  res.redirect(302, redirectTarget.toString());
}

export async function getCurrentSession(req: Request, res: Response): Promise<void> {
  if (!req.auth) {
    throw ApiError.unauthorized('Authentication required');
  }

  sendSuccess(req, res, {
    user: req.auth.user,
    tenant: req.auth.tenant,
    memberships: req.auth.memberships,
    session: {
      expiresAt: req.auth.sessionExpiresAt.toISOString(),
    },
  });
}

export async function logoutSession(req: Request, res: Response): Promise<void> {
  if (!req.auth) {
    throw ApiError.unauthorized('Authentication required');
  }

  await revokeSession(req.auth.sessionId);
  clearAuthCookies(res);

  logger.info(
    {
      userId: req.auth.user.id,
      tenantId: req.auth.tenant.id,
      sessionId: req.auth.sessionId,
      requestId: req.requestId,
    },
    'User session revoked and logged out',
  );

  sendSuccess(req, res, { loggedOut: true });
}
