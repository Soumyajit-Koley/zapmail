import type { CookieOptions, Request, Response } from 'express';
import { env } from '../../config/env';
import { logger } from '../../config/logger';
import { getAuthenticatedTenantId } from '../../middleware/authorizeTenant';
import { ApiError } from '../../utils/ApiError';
import { sendSuccess } from '../../utils/response';
import {
  completeSlackOAuthCallback,
  consumeSlackOAuthState,
  createSlackAuthorizationRequest,
  disconnectTenantSlack,
  getTenantSlackStatus,
} from './slackOAuth.service';

function buildSlackOAuthCookieOptions(maxAgeMs?: number): CookieOptions {
  return {
    httpOnly: true,
    secure: env.isProduction || env.SESSION_COOKIE_SAME_SITE === 'none',
    sameSite: env.SESSION_COOKIE_SAME_SITE === 'none' ? 'none' : 'lax',
    path: '/api/v1/integrations/slack/callback',
    ...(env.SESSION_COOKIE_DOMAIN ? { domain: env.SESSION_COOKIE_DOMAIN } : {}),
    ...(maxAgeMs !== undefined ? { maxAge: maxAgeMs } : {}),
  };
}

export async function connectSlackController(req: Request, res: Response): Promise<void> {
  const tenantId = getAuthenticatedTenantId(req);
  const userId = req.auth?.user.id;
  if (!userId) {
    throw ApiError.unauthorized('Authentication required');
  }

  const returnTo = typeof req.query.returnTo === 'string' ? req.query.returnTo : undefined;
  const { authorizationUrl, txBindingToken, ttlSeconds } =
    await createSlackAuthorizationRequest({
      tenantId,
      userId,
      returnTo,
    });

  res.cookie(
    env.SLACK_OAUTH_TX_COOKIE_NAME,
    txBindingToken,
    buildSlackOAuthCookieOptions(ttlSeconds * 1000),
  );

  res.redirect(302, authorizationUrl);
}

export async function slackCallbackController(req: Request, res: Response): Promise<void> {
  const oauthError = typeof req.query.error === 'string' ? req.query.error : undefined;
  const code = typeof req.query.code === 'string' ? req.query.code : undefined;
  const state = typeof req.query.state === 'string' ? req.query.state : undefined;
  const txBindingCookie = req.cookies?.[env.SLACK_OAUTH_TX_COOKIE_NAME] as string | undefined;

  res.clearCookie(env.SLACK_OAUTH_TX_COOKIE_NAME, buildSlackOAuthCookieOptions());

  if (oauthError) {
    let returnTo = '/dashboard/settings/integrations';
    let stateValidated = false;
    if (state && txBindingCookie) {
      try {
        const stored = await consumeSlackOAuthState({ state, txBindingCookie });
        returnTo = stored.returnTo;
        stateValidated = true;
      } catch (stateError) {
        logger.warn(
          { errorType: stateError instanceof Error ? stateError.name : 'UnknownError', requestId: req.requestId },
          'Slack OAuth denial callback failed state/browser validation',
        );
      }
    }

    const reason = !stateValidated
      ? 'invalid_state'
      : oauthError === 'access_denied'
        ? 'access_denied'
        : 'oauth_failed';
    logger.warn(
      { requestId: req.requestId, errorCode: reason },
      'Slack OAuth authorization was not completed',
    );
    const failUrl = new URL(returnTo, env.FRONTEND_URL);
    failUrl.searchParams.set('slack', 'error');
    failUrl.searchParams.set('reason', reason);
    res.redirect(302, failUrl.toString());
    return;
  }

  if (!code || !state) {
    const failUrl = new URL('/dashboard/settings/integrations', env.FRONTEND_URL);
    failUrl.searchParams.set('slack', 'error');
    failUrl.searchParams.set('reason', 'invalid_callback');
    res.redirect(302, failUrl.toString());
    return;
  }

  try {
    const { connection, returnTo } = await completeSlackOAuthCallback({
      code,
      state,
      txBindingCookie,
    });

    const redirectTarget = new URL(returnTo, env.FRONTEND_URL);
    redirectTarget.searchParams.set('slack', 'connected');
    redirectTarget.searchParams.set('workspace', connection.workspaceName);
    res.redirect(302, redirectTarget.toString());
  } catch (error) {
    logger.warn(
      { errorType: error instanceof Error ? error.name : 'UnknownError', requestId: req.requestId },
      'Slack OAuth callback could not complete; redirecting to integration settings',
    );
    const failUrl = new URL('/dashboard/settings/integrations', env.FRONTEND_URL);
    failUrl.searchParams.set('slack', 'error');
    failUrl.searchParams.set('reason', 'oauth_failed');
    res.redirect(302, failUrl.toString());
  }
}

export async function getSlackStatusController(req: Request, res: Response): Promise<void> {
  const tenantId = getAuthenticatedTenantId(req);
  const status = await getTenantSlackStatus(tenantId);

  sendSuccess(req, res, status);
}

export async function disconnectSlackController(req: Request, res: Response): Promise<void> {
  const tenantId = getAuthenticatedTenantId(req);
  const result = await disconnectTenantSlack(tenantId);

  sendSuccess(req, res, result);
}
