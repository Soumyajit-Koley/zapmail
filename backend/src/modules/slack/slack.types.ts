import type { Prisma } from '@prisma/client';

export const PUBLIC_SLACK_CONNECTION_SELECT = {
  id: true,
  workspaceId: true,
  workspaceName: true,
  defaultChannelId: true,
  defaultChannelName: true,
  webhookConfigurationUrl: true,
  scopes: true,
  status: true,
  lastError: true,
  disconnectedAt: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.SlackConnectionSelect;

export type PublicSlackConnection = Prisma.SlackConnectionGetPayload<{
  select: typeof PUBLIC_SLACK_CONNECTION_SELECT;
}>;

export interface SlackOAuthStatePayload {
  tenantId: string;
  userId: string;
  txBindingHash: string;
  returnTo: string;
  createdAt: number;
}

export interface SlackOAuthV2AccessResponse {
  ok: boolean;
  error?: string;
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
  bot_user_id?: string;
  team?: {
    id: string;
    name: string;
  };
  incoming_webhook?: {
    channel?: string;
    channel_id?: string;
    configuration_url?: string;
    url?: string;
  };
}

export interface SlackRateLimitNotificationJobPayload {
  rateLimitEventId: string;
  tenantId: string;
  senderId: string;
  senderEmail: string;
  campaignId: string | null;
  emailId: string | null;
  limitType: 'SENDER_HOURLY_LIMIT' | 'CAMPAIGN_HOURLY_LIMIT';
  currentCount: number;
  limitValue: number;
  windowStart: string;
  windowEnd: string;
  deferredUntil: string;
  pendingEmailCount: number;
}

export interface SlackWebhookDeliveryResult {
  outcome: 'sent' | 'skipped_not_connected' | 'revoked_credentials' | 'unknown' | 'already_processed' | 'in_progress';
  retryAfterMs?: number;
  rateLimitEventId: string;
  workspaceId?: string;
  channelName?: string | null;
  httpStatus?: number;
}
