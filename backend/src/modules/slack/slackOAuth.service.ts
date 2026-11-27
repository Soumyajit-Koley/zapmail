import crypto from 'node:crypto';
import { SlackConnectionStatus } from '@prisma/client';
import { env } from '../../config/env';
import { logger } from '../../config/logger';
import { redisClient } from '../../config/redis';
import { prisma, withTenantTransaction } from '../../database';
import { ApiError } from '../../utils/ApiError';
import { decryptSecret, encryptSecret, sha256Hex } from '../../utils/crypto';
import {
  PUBLIC_SLACK_CONNECTION_SELECT,
  type PublicSlackConnection,
  type SlackOAuthStatePayload,
  type SlackOAuthV2AccessResponse,
} from './slack.types';

const SLACK_AUTHORIZE_URL = 'https://slack.com/oauth/v2/authorize';
const SLACK_TOKEN_EXCHANGE_URL = 'https://slack.com/api/oauth.v2.access';
const SLACK_AUTH_REVOKE_URL = 'https://slack.com/api/auth.revoke';
const SLACK_OAUTH_STATE_TTL_SECONDS = 10 * 60;

function stateRedisKey(state: string): string {
  return `${env.REDIS_KEY_PREFIX}:oauth:slack:state:${sha256Hex(state)}`;
}

function timingSafeCompare(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function sanitizeSlackReturnTo(rawReturnTo?: string): string {
  if (
    !rawReturnTo ||
    !rawReturnTo.startsWith('/') ||
    rawReturnTo.startsWith('//') ||
    rawReturnTo.includes('\\') ||
    /[\u0000-\u001f]/.test(rawReturnTo)
  ) {
    return '/dashboard/settings/integrations';
  }
  return rawReturnTo;
}

export async function createSlackAuthorizationRequest(params: {
  tenantId: string;
  userId: string;
  returnTo?: string;
}): Promise<{
  authorizationUrl: string;
  txBindingToken: string;
  ttlSeconds: number;
}> {
  const state = crypto.randomBytes(32).toString('base64url');
  const txBindingToken = crypto.randomBytes(32).toString('base64url');

  const payload: SlackOAuthStatePayload = {
    tenantId: params.tenantId,
    userId: params.userId,
    txBindingHash: sha256Hex(txBindingToken),
    returnTo: sanitizeSlackReturnTo(params.returnTo),
    createdAt: Date.now(),
  };

  if (redisClient.status === 'wait') {
    await redisClient.connect();
  }

  await redisClient.set(
    stateRedisKey(state),
    JSON.stringify(payload),
    'EX',
    SLACK_OAUTH_STATE_TTL_SECONDS,
  );

  const authUrl = new URL(SLACK_AUTHORIZE_URL);
  authUrl.searchParams.set('client_id', env.SLACK_CLIENT_ID);
  authUrl.searchParams.set('scope', env.SLACK_OAUTH_SCOPES);
  authUrl.searchParams.set('redirect_uri', env.SLACK_REDIRECT_URI);
  authUrl.searchParams.set('state', state);

  return {
    authorizationUrl: authUrl.toString(),
    txBindingToken,
    ttlSeconds: SLACK_OAUTH_STATE_TTL_SECONDS,
  };
}

export async function consumeSlackOAuthState(params: {
  state: string;
  txBindingCookie: string | undefined;
}): Promise<SlackOAuthStatePayload> {
  if (!params.txBindingCookie) {
    throw ApiError.unauthorized('Missing Slack OAuth browser verification cookie');
  }

  if (redisClient.status === 'wait') {
    await redisClient.connect();
  }

  const rawStored = await redisClient.getdel(stateRedisKey(params.state));
  if (!rawStored) {
    throw ApiError.unauthorized('Invalid or expired Slack OAuth state');
  }

  let stored: SlackOAuthStatePayload;
  try {
    stored = JSON.parse(rawStored) as SlackOAuthStatePayload;
  } catch {
    throw ApiError.unauthorized('Corrupted Slack OAuth state');
  }

  if (!timingSafeCompare(sha256Hex(params.txBindingCookie), stored.txBindingHash)) {
    throw ApiError.unauthorized('Slack OAuth browser session binding mismatch');
  }

  return stored;
}

export async function completeSlackOAuthCallback(params: {
  code: string;
  state: string;
  txBindingCookie: string | undefined;
}): Promise<{
  connection: PublicSlackConnection;
  tenantId: string;
  userId: string;
  returnTo: string;
}> {
  const stored = await consumeSlackOAuthState({
    state: params.state,
    txBindingCookie: params.txBindingCookie,
  });

  const formBody = new URLSearchParams({
    client_id: env.SLACK_CLIENT_ID,
    client_secret: env.SLACK_CLIENT_SECRET,
    code: params.code,
    redirect_uri: env.SLACK_REDIRECT_URI,
  });

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), env.SLACK_WEBHOOK_TIMEOUT_MS);

  let tokenResponse: SlackOAuthV2AccessResponse;
  try {
    const response = await fetch(SLACK_TOKEN_EXCHANGE_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: formBody.toString(),
      signal: controller.signal,
    });

    if (!response.ok) {
      throw ApiError.serviceUnavailable(
        `Slack OAuth token exchange failed with HTTP ${response.status}`,
      );
    }

    tokenResponse = (await response.json()) as SlackOAuthV2AccessResponse;
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw ApiError.serviceUnavailable('Failed to contact Slack OAuth API for token exchange');
  } finally {
    clearTimeout(timeout);
  }

  if (!tokenResponse.ok) {
    throw ApiError.badRequest(
      `Slack OAuth authorization failed: ${tokenResponse.error ?? 'unknown_error'}`,
      { code: 'SLACK_OAUTH_EXCHANGE_FAILED', slackError: tokenResponse.error },
    );
  }

  const workspaceId = tokenResponse.team?.id;
  const workspaceName = tokenResponse.team?.name;
  const webhookUrl = tokenResponse.incoming_webhook?.url;
  const accessToken = tokenResponse.access_token;

  if (!workspaceId || !workspaceName) {
    throw ApiError.badRequest('Slack OAuth response did not include workspace details');
  }

  if (!webhookUrl || !webhookUrl.startsWith('https://hooks.slack.com/')) {
    throw ApiError.badRequest(
      'Slack OAuth response did not include a valid incoming webhook URL; ensure incoming-webhook scope is approved',
    );
  }

  if (!accessToken) {
    throw ApiError.badRequest('Slack OAuth response did not include an access token');
  }

  const accessTokenEncrypted = encryptSecret(accessToken);
  const refreshTokenEncrypted = tokenResponse.refresh_token
    ? encryptSecret(tokenResponse.refresh_token)
    : null;
  const webhookUrlEncrypted = encryptSecret(webhookUrl);
  const tokenExpiresAt =
    typeof tokenResponse.expires_in === 'number' && tokenResponse.expires_in > 0
      ? new Date(Date.now() + tokenResponse.expires_in * 1000)
      : null;

  const connection = await withTenantTransaction(stored.tenantId, async (tx) => {
    await tx.slackConnection.updateMany({
      where: {
        tenantId: stored.tenantId,
        workspaceId: { not: workspaceId },
        status: SlackConnectionStatus.ACTIVE,
      },
      data: {
        status: SlackConnectionStatus.REVOKED,
        accessTokenEncrypted: null,
        refreshTokenEncrypted: null,
        webhookUrlEncrypted: null,
        disconnectedAt: new Date(),
      },
    });

    return tx.slackConnection.upsert({
      where: {
        tenantId_workspaceId: {
          tenantId: stored.tenantId,
          workspaceId,
        },
      },
      create: {
        tenantId: stored.tenantId,
        connectedByUserId: stored.userId,
        workspaceId,
        workspaceName,
        botUserId: tokenResponse.bot_user_id ?? null,
        accessTokenEncrypted,
        refreshTokenEncrypted,
        webhookUrlEncrypted,
        webhookConfigurationUrl: tokenResponse.incoming_webhook?.configuration_url ?? null,
        tokenExpiresAt,
        encryptionKeyVersion: 1,
        scopes: tokenResponse.scope ?? env.SLACK_OAUTH_SCOPES,
        defaultChannelId: tokenResponse.incoming_webhook?.channel_id ?? null,
        defaultChannelName: tokenResponse.incoming_webhook?.channel ?? null,
        status: SlackConnectionStatus.ACTIVE,
        lastError: null,
        disconnectedAt: null,
      },
      update: {
        connectedByUserId: stored.userId,
        workspaceName,
        botUserId: tokenResponse.bot_user_id ?? null,
        accessTokenEncrypted,
        refreshTokenEncrypted,
        webhookUrlEncrypted,
        webhookConfigurationUrl: tokenResponse.incoming_webhook?.configuration_url ?? null,
        tokenExpiresAt,
        encryptionKeyVersion: 1,
        scopes: tokenResponse.scope ?? env.SLACK_OAUTH_SCOPES,
        defaultChannelId: tokenResponse.incoming_webhook?.channel_id ?? null,
        defaultChannelName: tokenResponse.incoming_webhook?.channel ?? null,
        status: SlackConnectionStatus.ACTIVE,
        lastError: null,
        disconnectedAt: null,
      },
      select: PUBLIC_SLACK_CONNECTION_SELECT,
    });
  });

  logger.info(
    {
      tenantId: stored.tenantId,
      userId: stored.userId,
      connectionId: connection.id,
      workspaceId: connection.workspaceId,
      channelName: connection.defaultChannelName,
    },
    'Slack workspace connected with encrypted incoming webhook credentials',
  );

  return {
    connection,
    tenantId: stored.tenantId,
    userId: stored.userId,
    returnTo: stored.returnTo,
  };
}

export async function getTenantSlackStatus(tenantId: string): Promise<{
  connected: boolean;
  connection: PublicSlackConnection | null;
}> {
  const active = await prisma.slackConnection.findFirst({
    where: { tenantId, status: SlackConnectionStatus.ACTIVE },
    select: PUBLIC_SLACK_CONNECTION_SELECT,
    orderBy: { updatedAt: 'desc' },
  });

  if (active) {
    return { connected: true, connection: active };
  }

  const latest = await prisma.slackConnection.findFirst({
    where: { tenantId },
    select: PUBLIC_SLACK_CONNECTION_SELECT,
    orderBy: { updatedAt: 'desc' },
  });

  return { connected: false, connection: latest };
}

export async function disconnectTenantSlack(tenantId: string): Promise<{
  disconnected: boolean;
  workspaceId?: string;
}> {
  const active = await prisma.slackConnection.findFirst({
    where: { tenantId, status: SlackConnectionStatus.ACTIVE },
    select: {
      id: true,
      workspaceId: true,
      accessTokenEncrypted: true,
    },
  });

  if (!active) {
    return { disconnected: false };
  }

  if (active.accessTokenEncrypted) {
    try {
      const accessToken = decryptSecret(active.accessTokenEncrypted);
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 5_000);
      try {
        await fetch(SLACK_AUTH_REVOKE_URL, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          signal: controller.signal,
        });
      } finally {
        clearTimeout(timeout);
      }
    } catch (error) {
      logger.warn(
        { err: error, tenantId, workspaceId: active.workspaceId },
        'Best-effort Slack auth.revoke failed during disconnect; proceeding with local revocation',
      );
    }
  }

  await withTenantTransaction(tenantId, async (tx) => {
    await tx.slackConnection.update({
      where: { id: active.id },
      data: {
        status: SlackConnectionStatus.REVOKED,
        accessTokenEncrypted: null,
        refreshTokenEncrypted: null,
        webhookUrlEncrypted: null,
        lastError: null,
        disconnectedAt: new Date(),
      },
    });
  });

  logger.info(
    { tenantId, connectionId: active.id, workspaceId: active.workspaceId },
    'Disconnected Slack workspace and scrubbed encrypted credentials',
  );

  return { disconnected: true, workspaceId: active.workspaceId };
}
