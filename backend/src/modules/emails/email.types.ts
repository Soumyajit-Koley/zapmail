import type { EmailStatus } from '@prisma/client';

export interface EmailListSenderSummary {
  id: string;
  name: string;
  displayName: string;
  email: string;
  status: string;
}

export interface EmailAttachmentMetadata {
  id: string;
  name: string;
  originalFilename: string;
  size: number;
  sizeBytes: number;
  type: string;
  mimeType: string;
  extension: string;
  resourceType: string;
  url: string;
  thumbnailUrl: string | null;
  createdAt: string;
}

export interface EmailListItem {
  id: string;
  campaignId: string;
  sender: EmailListSenderSummary;
  recipientEmail: string;
  subject: string;
  bodyPreview: string;
  status: string;
  scheduledAt: string;
  sentAt: string | null;
  messageId: string | null;
  etherealPreviewUrl: string | null;
  errorMessage: string | null;
  attemptCount: number;
  attachmentCount: number;
  attachments: EmailAttachmentMetadata[];
  createdAt: string;
  updatedAt: string;
}

export interface EmailDetailResponse {
  id: string;
  campaignId: string;
  sender: EmailListSenderSummary;
  recipientEmail: string;
  recipients: Array<{
    email: string;
    type: 'to';
  }>;
  subject: string;
  bodyHtml: string;
  bodyText: string;
  bodyPreview: string;
  status: string;
  scheduledAt: string;
  sentAt: string | null;
  bullJobId: string | null;
  messageId: string | null;
  etherealPreviewUrl: string | null;
  errorMessage: string | null;
  attemptCount: number;
  maxAttempts: number;
  attachments: EmailAttachmentMetadata[];
  attempts: Array<{
    id: string;
    attemptNumber: number;
    status: string;
    attemptedAt: string;
    completedAt: string | null;
    errorMessage: string | null;
    smtpMessageId: string | null;
    smtpResponseCode: string | null;
  }>;
  campaign: {
    id: string;
    subject: string;
    startAt: string;
    delayBetweenEmailsMs: number;
    hourlyLimit: number;
    totalRecipients: number;
    status: string;
  };
  createdAt: string;
  updatedAt: string;
}

export interface PaginatedEmailsResult {
  engine: 'postgres' | 'elasticsearch' | 'postgres-fallback';
  items: EmailListItem[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}

export interface ListEmailsFilterInput {
  q?: string;
  senderId?: string;
  campaignId?: string;
  statuses: EmailStatus[];
  dateField: 'scheduledAt' | 'sentAt' | 'createdAt';
  dateFrom?: Date;
  dateTo?: Date;
  page: number;
  limit: number;
  sortBy: 'scheduledAt' | 'sentAt' | 'createdAt' | 'subject' | 'recipientEmail' | 'status';
  sortOrder: 'asc' | 'desc';
}
