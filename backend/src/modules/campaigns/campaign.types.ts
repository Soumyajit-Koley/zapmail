import type { CampaignStatus } from '@prisma/client';

export interface ScheduleCampaignInput {
  senderId: string;
  recipients: string[];
  subject: string;
  bodyHtml: string;
  bodyText: string;
  startAt: Date;
  delayBetweenEmailsMs: number;
  hourlyLimit: number;
  attachmentIds: string[];
}

export interface ScheduleCampaignResponseData {
  campaignId: string;
  totalRecipients: number;
  scheduledCount: number;
  emailIds: string[];
  campaignStatus: CampaignStatus;
}

export interface ScheduleCampaignExecutionResult {
  statusCode: number;
  replayed: boolean;
  data: ScheduleCampaignResponseData;
}
