export type RateLimitDecisionReason =
  | 'ALLOWED'
  | 'ALREADY_RESERVED'
  | 'SENDER_HOURLY_LIMIT'
  | 'CAMPAIGN_HOURLY_LIMIT'
  | 'MIN_DELAY_SPACING';

export interface EffectiveRateLimitPolicy {
  effectiveSenderHourlyLimit: number;
  effectiveCampaignHourlyLimit: number;
  effectiveSpacingMs: number;
}

export interface ReserveSendSlotInput {
  tenantId: string;
  senderId: string;
  campaignId: string;
  emailId: string;
  senderHourlyLimit: number;
  senderMinDelayMs: number;
  campaignHourlyLimit: number;
  campaignDelayBetweenEmailsMs: number;
}

export interface ReserveSendSlotDecision {
  allowed: boolean;
  alreadyReserved: boolean;
  reason: RateLimitDecisionReason;
  redisNowMs: number;
  windowStartMs: number;
  windowEndMs: number;
  retryAtMs: number;
  currentCount: number;
  limitValue: number;
  shouldEmitEvent: boolean;
  senderCount: number;
  campaignCount: number;
  policy: EffectiveRateLimitPolicy;
}

export interface ReleaseSendSlotInput {
  senderId: string;
  campaignId: string;
  emailId: string;
  windowStartMs: number;
}

export interface RateLimitNotificationPayload {
  eventId: string;
  tenantId: string;
  senderId: string;
  senderEmail: string;
  campaignId: string;
  emailId: string;
  limitType: 'SENDER_HOURLY_LIMIT' | 'CAMPAIGN_HOURLY_LIMIT';
  windowStart: Date;
  windowEnd: Date;
  currentCount: number;
  limitValue: number;
  deferredUntil: Date;
  workerId: string;
}

export type RateLimitNotificationListener = (
  payload: RateLimitNotificationPayload,
) => void | Promise<void>;
