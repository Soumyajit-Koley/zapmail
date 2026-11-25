export {
  RATE_LIMIT_KEY_PREFIX,
  buildRateLimitKeys,
  connectRateLimitRedis,
  disconnectRateLimitRedis,
  getRateLimitRedisClient,
  type RateLimitRedisClient,
} from './rateLimit.redis';

export { resolveEffectiveRateLimitPolicy } from './rateLimit.policy';

export {
  getSenderHourlyQuotaUsage,
  releaseEmailSendSlot,
  reserveEmailSendSlot,
} from './rateLimit.service';

export {
  recordRateLimitQuotaReachedEvent,
  registerRateLimitNotificationListener,
} from './rateLimitEvent.service';

export { RESERVE_EMAIL_SLOT_LUA } from './lua/reserveEmailSlot.lua';
export { RELEASE_EMAIL_SLOT_LUA } from './lua/releaseEmailSlot.lua';

export type {
  EffectiveRateLimitPolicy,
  RateLimitDecisionReason,
  RateLimitNotificationListener,
  RateLimitNotificationPayload,
  ReleaseSendSlotInput,
  ReserveSendSlotDecision,
  ReserveSendSlotInput,
} from './rateLimit.types';
