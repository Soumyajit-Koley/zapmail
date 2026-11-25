import { env } from '../../config/env';
import type { EffectiveRateLimitPolicy } from './rateLimit.types';

/**
 * Resolves the authoritative runtime rate-limit policy by combining:
 * 1. Platform-level ceiling (MAX_EMAILS_PER_HOUR_PER_SENDER)
 * 2. Sender-level hourly quota & minimum spacing
 * 3. Campaign-level hourly quota & inter-send delay
 * 4. Platform-level minimum delay floor (MIN_DELAY_BETWEEN_SENDS_MS)
 *
 * Guarantees:
 *   effectiveCampaignHourlyLimit <= effectiveSenderHourlyLimit <= MAX_EMAILS_PER_HOUR_PER_SENDER
 *   effectiveSpacingMs >= MIN_DELAY_BETWEEN_SENDS_MS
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
  };
}
