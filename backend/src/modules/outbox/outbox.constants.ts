export const OUTBOX_NOTIFY_CHANNEL = 'zapmail_outbox_events';

export const OUTBOX_AGGREGATE_TYPES = {
  EMAIL_CAMPAIGN: 'EMAIL_CAMPAIGN',
  EMAIL_MESSAGE: 'EMAIL_MESSAGE',
  RATE_LIMIT_EVENT: 'RATE_LIMIT_EVENT',
} as const;

export const OUTBOX_EVENT_TYPES = {
  CAMPAIGN_EMAILS_SCHEDULED: 'CAMPAIGN_EMAILS_SCHEDULED',
  SLACK_RATE_LIMIT_NOTIFICATION: 'SLACK_RATE_LIMIT_NOTIFICATION',
  EMAIL_SEARCH_INDEX_SYNC: 'EMAIL_SEARCH_INDEX_SYNC',
} as const;

export interface CampaignEmailsScheduledOutboxPayload {
  campaignId: string;
  tenantId: string;
  senderId: string;
  jobs: Array<{
    emailId: string;
    bullJobId: string;
    scheduledAt: string; // ISO-8601 UTC
  }>;
}

export interface EmailSearchIndexOutboxPayload {
  tenantId: string;
  emailIds: string[];
}
