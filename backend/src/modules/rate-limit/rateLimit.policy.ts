import { env } from '../../config/env';
import type { EffectiveRateLimitPolicy } from './rateLimit.types';

/**
 * Resolves effective per-sender/per-campaign policy.
 * Campaign quota cannot exceed sender quota, sender quota cannot exceed the
 * platform ceiling, and the effective sender spacing cannot be below the
 * platform minimum send interval.
 */
export function resolveEffectiveRateLimitPolicy(params: {
  senderHourlyLimit?: number | null;
  senderMinDelayMs?: number | null;
  campaignHourlyLimit?: number | null;
  campaignDelayBetweenEmailsMs?: number | null;
}): EffectiveRateLimitPolicy {
  const platformMax = env.MAX_EMAILS_PER_HOUR_PER_SENDER;
  const platformDefault = env.DEFAULT_MAX_EMAILS_PER_HOUR_PER_SENDER;

  const rawSenderLimit =
    params.senderHourlyLimit && params.senderHourlyLimit > 0
      ? params.senderHourlyLimit
      : platformDefault;
  const effectiveSenderHourlyLimit = Math.max(1, Math.min(rawSenderLimit, platformMax));

  const rawCampaignLimit =
    params.campaignHourlyLimit && params.campaignHourlyLimit > 0
      ? params.campaignHourlyLimit
      : effectiveSenderHourlyLimit;
  const effectiveCampaignHourlyLimit = Math.max(
    1,
    Math.min(rawCampaignLimit, effectiveSenderHourlyLimit),
  );

  const effectiveSpacingMs = Math.max(
    env.MIN_DELAY_BETWEEN_SENDS_MS,
    params.senderMinDelayMs ?? 0,
    params.campaignDelayBetweenEmailsMs ?? 0,
  );

  return {
    effectiveSenderHourlyLimit,
    effectiveCampaignHourlyLimit,
    effectiveSpacingMs,
    rateLimitWindowMs: env.RATE_LIMIT_WINDOW_MS,
  };
}
