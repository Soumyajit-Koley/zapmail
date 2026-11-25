import crypto from 'node:crypto';
import { CodeChallengeMethod, OAuth2Client } from 'google-auth-library';
import { env } from '../../config/env';
import { redisClient } from '../../config/redis';
import { ApiError } from '../../utils/ApiError';
import { sha256Hex } from '../../utils/crypto';
import { normalizeEmailAddress } from '../../utils/emailNormalize';
import type { OAuthStatePayload, VerifiedGoogleProfile } from './auth.types';

const OAUTH_STATE_TTL_SECONDS = 10 * 60;
const GOOGLE_ISSUERS = new Set(['https://accounts.google.com', 'accounts.google.com']);

const oauthClient = new OAuth2Client({
  clientId: env.GOOGLE_CLIENT_ID,
  clientSecret: env.GOOGLE_CLIENT_SECRET,
  redirectUri: env.GOOGLE_CALLBACK_URL,
});

function stateRedisKey(state: string): string {
  return `${env.REDIS_KEY_PREFIX}:oauth:google:state:${sha256Hex(state)}`;
}

function timingSafeCompareStrings(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

export function sanitizeReturnTo(rawReturnTo?: string, fallback = '/dashboard'): string {
  if (
    !rawReturnTo ||
    !rawReturnTo.startsWith('/') ||
    rawReturnTo.startsWith('//') ||
    rawReturnTo.includes('\\')
  ) {
    return fallback;
  }

  try {
    const frontendOrigin = new URL(env.FRONTEND_URL).origin;
    const resolved = new URL(rawReturnTo, frontendOrigin);
    if (resolved.origin !== frontendOrigin) {
      return fallback;
    }
    return `${resolved.pathname}${resolved.search}${resolved.hash}`;
  } catch {
    return fallback;
  }
}

export async function createGoogleAuthorizationRequest(rawReturnTo?: string): Promise<{
  authorizationUrl: string;
  txBindingToken: string;
  ttlSeconds: number;
}> {
  const state = crypto.randomBytes(32).toString('base64url');
  const nonce = crypto.randomBytes(32).toString('base64url');
  const codeVerifier = crypto.randomBytes(32).toString('base64url');
  const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');
  const txBindingToken = crypto.randomBytes(32).toString('base64url');

  const payload: OAuthStatePayload = {
    nonce,
    codeVerifier,
    txBindingHash: sha256Hex(txBindingToken),
    returnTo: sanitizeReturnTo(rawReturnTo),
    createdAt: Date.now(),
  };

  if (redisClient.status === 'wait') {
    await redisClient.connect();
  }

  await redisClient.set(
    stateRedisKey(state),
    JSON.stringify(payload),
    'EX',
    OAUTH_STATE_TTL_SECONDS,
  );

  const baseAuthUrl = oauthClient.generateAuthUrl({
    access_type: 'online',
    scope: ['openid', 'email', 'profile'],
    state,
    prompt: 'select_account',
    include_granted_scopes: true,
    code_challenge: codeChallenge,
    code_challenge_method: CodeChallengeMethod.S256,
  });

  const authUrl = new URL(baseAuthUrl);
  authUrl.searchParams.set('nonce', nonce);

  return {
    authorizationUrl: authUrl.toString(),
    txBindingToken,
    ttlSeconds: OAUTH_STATE_TTL_SECONDS,
  };
}

export async function exchangeAndVerifyGoogleCallback(params: {
  code: string;
  state: string;
  txBindingCookie: string | undefined;
}): Promise<{ profile: VerifiedGoogleProfile; returnTo: string }> {
  if (!params.txBindingCookie) {
    throw ApiError.unauthorized('Missing OAuth browser verification cookie');
  }

  const rawStored = await redisClient.getdel(stateRedisKey(params.state));
  if (!rawStored) {
    throw ApiError.unauthorized('Invalid or expired OAuth state');
  }

  let stored: OAuthStatePayload;
  try {
    stored = JSON.parse(rawStored) as OAuthStatePayload;
  } catch {
    throw ApiError.unauthorized('Corrupted OAuth state');
  }

  const incomingTxHash = sha256Hex(params.txBindingCookie);
  if (!timingSafeCompareStrings(incomingTxHash, stored.txBindingHash)) {
    throw ApiError.unauthorized('OAuth session binding mismatch');
  }

  const { tokens } = await oauthClient.getToken({
    code: params.code,
    codeVerifier: stored.codeVerifier,
    redirect_uri: env.GOOGLE_CALLBACK_URL,
  });

  if (!tokens.id_token) {
    throw ApiError.unauthorized('Google did not return an OpenID Connect ID token');
  }

  const ticket = await oauthClient.verifyIdToken({
    idToken: tokens.id_token,
    audience: env.GOOGLE_CLIENT_ID,
  });

  const payload = ticket.getPayload();
  if (!payload) {
    throw ApiError.unauthorized('Unable to decode verified Google ID token');
  }

  if (!payload.iss || !GOOGLE_ISSUERS.has(payload.iss)) {
    throw ApiError.unauthorized('Invalid Google token issuer');
  }

  if (!payload.nonce || !timingSafeCompareStrings(payload.nonce, stored.nonce)) {
    throw ApiError.unauthorized('OAuth OpenID Connect nonce mismatch');
  }

  if (!payload.sub || !payload.email) {
    throw ApiError.unauthorized('Google profile is missing required identity claims');
  }

  if (!payload.email_verified) {
    throw ApiError.forbidden('Google account email must be verified before signing in');
  }

  const normalizedEmail = normalizeEmailAddress(payload.email);
  const displayName =
    payload.name?.trim() ||
    [payload.given_name, payload.family_name].filter(Boolean).join(' ').trim() ||
    normalizedEmail.split('@')[0];

  return {
    profile: {
      googleId: payload.sub,
      email: normalizedEmail,
      emailVerified: true,
      name: displayName,
      avatar: payload.picture ?? null,
    },
    returnTo: stored.returnTo,
  };
}
