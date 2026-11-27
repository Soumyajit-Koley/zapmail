export type RateLimitDecisionReason =
  | 'ALLOWED'
  | 'ALREADY_RESERVED'
  | 'RESERVATION_HELD'
  | 'SENDER_HOURLY_LIMIT'
  | 'CAMPAIGN_HOURLY_LIMIT'
  | 'MIN_DELAY_SPACING';

export interface EffectiveRateLimitPolicy {
  effectiveSenderHourlyLimit: number;
  effectiveCampaignHourlyLimit: number;
  effectiveSpacingMs: number;
  rateLimitWindowMs: number;
}

export interface ReserveSendSlotInput {
  tenantId: string;
  senderId: string;
  campaignId: string;
  emailId: string;
  reservationToken: string;
  senderHourlyLimit: number;
  senderMinDelayMs: number;
  campaignHourlyLimit: number;
  campaignDelayBetweenEmailsMs: number;
}

export interface ReserveSendSlotDecision {
  allowed: boolean;
  alreadyReserved: boolean;
  reservationToken?: string;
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

export interface CommitSendSlotInput {
  senderId: string;
  campaignId: string;
  emailId: string;
  reservationToken: string;
  dispatchToken: string;
  windowStartMs: number;
  spacingMs: number;
  guardMs: number;
  rateLimitWindowMs: number;
}

export interface ReleaseSendSlotInput {
  senderId: string;
  campaignId: string;
  emailId: string;
  reservationToken: string;
  windowStartMs: number;
  /** Set only when SMTP definitively did not accept the message. */
  allowCommitted?: boolean;
  /** Preserve a FIFO deferral assignment when releasing a pre-SMTP reservation. */
  preserveDeferral?: boolean;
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
  pendingEmailCount: number;
  deferredUntil: Date;
  workerId: string;
}

export type RateLimitNotificationListener = (
  payload: RateLimitNotificationPayload,
) => void | Promise<void>;
