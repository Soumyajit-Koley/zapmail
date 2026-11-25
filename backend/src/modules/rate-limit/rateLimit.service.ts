import { env } from '../../config/env';
import { logger } from '../../config/logger';
import { resolveEffectiveRateLimitPolicy } from './rateLimit.policy';
import {
  buildRateLimitKeys,
  getRateLimitRedisClient,
  type RateLimitRedisClient,
} from './rateLimit.redis';
import type {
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

  if (client.status === 'wait') {
    await client.connect();
  }

  const raw = await client.reserveEmailSlot(
    keys.senderStateKey,
    keys.reservedSetKey,
    keys.campaignStateKey,
    input.emailId,
    policy.effectiveSenderHourlyLimit,
    policy.effectiveCampaignHourlyLimit,
    policy.effectiveSpacingMs,
    env.RATE_LIMIT_SPACING_GUARD_MS,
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

  return {
    allowed: Number(allowedFlag) === 1,
    alreadyReserved: reason === 'ALREADY_RESERVED',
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

export async function releaseEmailSendSlot(
  input: ReleaseSendSlotInput,
  client: RateLimitRedisClient = getRateLimitRedisClient(),
): Promise<boolean> {
  try {
    const keys = buildRateLimitKeys(input.senderId, input.campaignId);
    if (client.status === 'wait') {
      await client.connect();
    }
    const released = await client.releaseEmailSlot(
      keys.senderStateKey,
      keys.reservedSetKey,
      keys.campaignStateKey,
      input.emailId,
      input.windowStartMs,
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
  if (client.status === 'wait') {
    await client.connect();
  }

  const [secStr, usecStr] = await client.time();
  const nowMs = Number(secStr) * 1000 + Math.floor(Number(usecStr) / 1000);
  const hourMs = 3_600_000;
  const windowStartMs = Math.floor(nowMs / hourMs) * hourMs;
  const windowEndMs = windowStartMs + hourMs;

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
