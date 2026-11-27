import type { EmailStatus } from '@prisma/client';

export interface IndexedEmailDocument {
  emailId: string;
  tenantId: string;
  campaignId: string;
  senderId: string;
  senderEmail: string;
  recipientEmail: string;
  subject: string;
  bodyText: string;
  status: string;
  scheduledAt: string;
  sentAt: string | null;
  createdAt: string;
}

export interface SearchIndexJobPayload {
  tenantId: string;
  emailIds: string[];
  /** Durable PostgreSQL outbox identity used to recover exhausted BullMQ jobs. */
  outboxEventId?: string;
}

export type EmailSearchDateField = 'scheduledAt' | 'sentAt' | 'createdAt';

export type EmailSearchSortBy =
  | 'relevance'
  | 'scheduledAt'
  | 'sentAt'
  | 'createdAt'
  | 'subject'
  | 'recipientEmail'
  | 'status';

export interface SearchEmailsQuery {
  q?: string;
  recipient?: string;
  subject?: string;
  body?: string;
  senderId?: string;
  senderEmail?: string;
  statuses?: EmailStatus[];
  dateField: EmailSearchDateField;
  dateFrom?: Date;
  dateTo?: Date;
  scheduledFrom?: Date;
  scheduledTo?: Date;
  sentFrom?: Date;
  sentTo?: Date;
  createdFrom?: Date;
  createdTo?: Date;
  page: number;
  limit: number;
  sortBy: EmailSearchSortBy;
  sortOrder: 'asc' | 'desc';
}

export interface SearchEmailsResult {
  engine: 'elasticsearch' | 'postgres-fallback';
  items: IndexedEmailDocument[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}
