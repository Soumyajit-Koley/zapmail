import { env } from '../../config/env';
import { logger } from '../../config/logger';
import { resolveEffectiveRateLimitPolicy } from './rateLimit.policy';
import {
  buildRateLimitKeys,
  getRateLimitRedisClient,
  type RateLimitRedisClient,
} from './rateLimit.redis';
import type {
  CommitSendSlotInput,
  RateLimitDecisionReason,
  ReleaseSendSlotInput,
  ReserveSendSlotDecision,
  ReserveSendSlotInput,
} from './rateLimit.types';

export async function reserveEmailSendSlot(
  input: ReserveSendSlotInput,
  client: RateLimitRedisClient = getRateLimitRedisClient(),
): Promise<ReserveSendSlotDecision> {
  const policy = resolveEffectiveRateLimitPolicy({
    senderHourlyLimit: input.senderHourlyLimit,
    senderMinDelayMs: input.senderMinDelayMs,
    campaignHourlyLimit: input.campaignHourlyLimit,
    campaignDelayBetweenEmailsMs: input.campaignDelayBetweenEmailsMs,
  });

  const keys = buildRateLimitKeys(input.senderId, input.campaignId);
  if (client.status === 'wait') await client.connect();

  const raw = await client.reserveEmailSlot(
    keys.senderStateKey,
    keys.reservedSetKey,
    keys.campaignStateKey,
    keys.reservationOwnerKey,
    keys.reservationLeaseKey,
    keys.reservationStatusKey,
    keys.deferredUntilKey,
    keys.deferredReasonKey,
    input.emailId,
    input.reservationToken,
    policy.effectiveSenderHourlyLimit,
    policy.effectiveCampaignHourlyLimit,
    policy.effectiveSpacingMs,
    env.RATE_LIMIT_SPACING_GUARD_MS,
    policy.rateLimitWindowMs,
    env.RATE_LIMIT_RESERVATION_LEASE_MS,
  );

  const [
    allowedFlag,
    reason,
    redisNowMs,
    windowStartMs,
    windowEndMs,
    retryAtMs,
    currentCount,
    limitValue,
    shouldEmitFlag,
    senderCount,
    campaignCount,
  ] = raw;
  const reservationOwnerToken = raw[12];

  return {
    allowed: Number(allowedFlag) === 1,
    alreadyReserved: reason === 'ALREADY_RESERVED',
    reservationToken: String(reservationOwnerToken || input.reservationToken),
    reason: reason as RateLimitDecisionReason,
    redisNowMs: Number(redisNowMs),
    windowStartMs: Number(windowStartMs),
    windowEndMs: Number(windowEndMs),
    retryAtMs: Number(retryAtMs),
    currentCount: Number(currentCount),
    limitValue: Number(limitValue),
    shouldEmitEvent: Number(shouldEmitFlag) === 1,
    senderCount: Number(senderCount),
    campaignCount: Number(campaignCount),
    policy,
  };
}

export async function commitEmailSendSlot(
  input: CommitSendSlotInput,
  client: RateLimitRedisClient = getRateLimitRedisClient(),
): Promise<{ committed: boolean; retryAtMs: number }> {
  const keys = buildRateLimitKeys(input.senderId, input.campaignId);
  if (client.status === 'wait') await client.connect();

  const [committed, retryAtMs] = await client.commitEmailSlot(
    keys.senderStateKey,
    keys.reservedSetKey,
    keys.reservationOwnerKey,
    keys.reservationLeaseKey,
    keys.reservationStatusKey,
    keys.deferredUntilKey,
    keys.deferredReasonKey,
    input.emailId,
    input.reservationToken,
    input.dispatchToken,
    input.windowStartMs,
    input.spacingMs,
    input.guardMs,
    input.rateLimitWindowMs,
  );
  return {
    committed: Number(committed) === 1,
    retryAtMs: Number(retryAtMs),
  };
}

export async function releaseEmailSendSlot(
  input: ReleaseSendSlotInput,
  client: RateLimitRedisClient = getRateLimitRedisClient(),
): Promise<boolean> {
  try {
    const keys = buildRateLimitKeys(input.senderId, input.campaignId);
    if (client.status === 'wait') await client.connect();

    const released = await client.releaseEmailSlot(
      keys.senderStateKey,
      keys.reservedSetKey,
      keys.campaignStateKey,
      keys.reservationOwnerKey,
      keys.reservationLeaseKey,
      keys.reservationStatusKey,
      keys.deferredUntilKey,
      keys.deferredReasonKey,
      input.emailId,
      input.windowStartMs,
      input.reservationToken,
      input.allowCommitted ? 1 : 0,
      input.preserveDeferral ? 1 : 0,
    );
    return Number(released) === 1;
  } catch (error) {
    logger.warn(
      { err: error, senderId: input.senderId, emailId: input.emailId },
      'Failed to release unused Redis rate-limit reservation',
    );
    return false;
  }
}

export async function rollbackRateLimitNotificationClaim(input: {
  senderId: string;
  campaignId: string;
  emailId: string;
  windowStartMs: number;
  reservationToken: string;
  reason: 'SENDER_HOURLY_LIMIT' | 'CAMPAIGN_HOURLY_LIMIT';
}, client: RateLimitRedisClient = getRateLimitRedisClient()): Promise<boolean> {
  const keys = buildRateLimitKeys(input.senderId, input.campaignId);
  if (client.status === 'wait') await client.connect();
  const stateKey = input.reason === 'SENDER_HOURLY_LIMIT'
    ? keys.senderStateKey
    : keys.campaignStateKey;
  const rolledBack = await client.rollbackRateLimitNotificationClaim(
    stateKey,
    keys.deferredUntilKey,
    keys.deferredReasonKey,
    input.windowStartMs,
    input.reservationToken,
    input.emailId,
    input.reason,
  );
  return Number(rolledBack) === 1;
}

export async function getSenderHourlyQuotaUsage(
  senderId: string,
  senderHourlyLimit: number,
  client: RateLimitRedisClient = getRateLimitRedisClient(),
): Promise<{
  senderId: string;
  usedInCurrentHour: number;
  effectiveHourlyLimit: number;
  remainingInCurrentHour: number;
  windowStart: Date;
  windowEnd: Date;
  nextAllowedAt: Date | null;
}> {
  if (client.status === 'wait') await client.connect();

  const [secStr, usecStr] = await client.time();
  const nowMs = Number(secStr) * 1000 + Math.floor(Number(usecStr) / 1000);
  const windowMs = env.RATE_LIMIT_WINDOW_MS;
  const windowStartMs = Math.floor(nowMs / windowMs) * windowMs;
  const windowEndMs = windowStartMs + windowMs;
  const { senderStateKey } = buildRateLimitKeys(senderId, 'inspect');
  const state = await client.hgetall(senderStateKey);
  const policy = resolveEffectiveRateLimitPolicy({ senderHourlyLimit });
  const storedWindow = Number(state.window_start_ms ?? 0);
  const usedInCurrentHour = storedWindow === windowStartMs ? Number(state.count ?? 0) : 0;
  const nextAllowedMs = Number(state.next_allowed_ms ?? 0);

  return {
    senderId,
    usedInCurrentHour,
    effectiveHourlyLimit: policy.effectiveSenderHourlyLimit,
    remainingInCurrentHour: Math.max(0, policy.effectiveSenderHourlyLimit - usedInCurrentHour),
    windowStart: new Date(windowStartMs),
    windowEnd: new Date(windowEndMs),
    nextAllowedAt: nextAllowedMs > nowMs ? new Date(nextAllowedMs) : null,
  };
}
