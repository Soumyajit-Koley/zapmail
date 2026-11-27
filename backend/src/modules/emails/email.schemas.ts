import { EmailStatus } from '@prisma/client';
import { z } from 'zod';

export const SCHEDULED_EMAIL_STATUSES: EmailStatus[] = [
  EmailStatus.SCHEDULED,
  EmailStatus.QUEUED,
];

export const SENT_EMAIL_STATUSES: EmailStatus[] = [
  EmailStatus.SENDING,
  EmailStatus.SENT,
  EmailStatus.FAILED,
  EmailStatus.DELIVERY_UNKNOWN,
  EmailStatus.CANCELLED,
];

const STATUS_LOOKUP: Record<string, EmailStatus> = {
  scheduled: EmailStatus.SCHEDULED,
  queued: EmailStatus.QUEUED,
  sending: EmailStatus.SENDING,
  sent: EmailStatus.SENT,
  failed: EmailStatus.FAILED,
  delivery_unknown: EmailStatus.DELIVERY_UNKNOWN,
  cancelled: EmailStatus.CANCELLED,
};

export const emailIdParamsSchema = z.object({
  id: z.string().uuid('Invalid email ID'),
});

const optionalTrimmed = z
  .string()
  .trim()
  .transform((v) => (v.length > 0 ? v : undefined))
  .optional();

function createEmailListQuerySchema(
  allowedStatuses: EmailStatus[],
  defaultDateField: 'scheduledAt' | 'sentAt',
  defaultSortBy: 'scheduledAt' | 'sentAt',
  defaultSortOrder: 'asc' | 'desc',
) {
  const allowedSet = new Set(allowedStatuses);

  return z
    .object({
      q: optionalTrimmed,
      search: optionalTrimmed,
      senderId: z.string().uuid('senderId must be a valid UUID').optional(),
      campaignId: z.string().uuid('campaignId must be a valid UUID').optional(),
      status: z
        .union([z.string(), z.array(z.string())])
        .optional()
        .transform((raw, ctx) => {
          if (!raw) return allowedStatuses;
          const parts = (Array.isArray(raw) ? raw : raw.split(','))
            .map((s) => s.trim().toLowerCase())
            .filter(Boolean);
          if (parts.length === 0) return allowedStatuses;

          const parsed: EmailStatus[] = [];
          for (const part of parts) {
            const mapped = STATUS_LOOKUP[part];
            if (!mapped || !allowedSet.has(mapped)) {
              ctx.addIssue({
                code: z.ZodIssueCode.custom,
                message: `Invalid status filter "${part}" for this endpoint`,
              });
              return z.NEVER;
            }
            parsed.push(mapped);
          }
          return Array.from(new Set(parsed));
        }),
      dateField: z.enum(['scheduledAt', 'sentAt', 'createdAt']).default(defaultDateField),
      dateFrom: z
        .string()
        .datetime({ offset: true, message: 'dateFrom must be an ISO-8601 UTC timestamp' })
        .transform((iso) => new Date(iso))
        .optional(),
      dateTo: z
        .string()
        .datetime({ offset: true, message: 'dateTo must be an ISO-8601 UTC timestamp' })
        .transform((iso) => new Date(iso))
        .optional(),
      page: z.coerce.number().int().min(1).max(1_000).default(1),
      limit: z.coerce.number().int().min(1).max(100).default(20),
      sortBy: z
        .enum(['scheduledAt', 'sentAt', 'createdAt', 'subject', 'recipientEmail', 'status'])
        .default(defaultSortBy),
      sortOrder: z.enum(['asc', 'desc']).default(defaultSortOrder),
    })
    .refine((data) => !(data.dateFrom && data.dateTo && data.dateFrom > data.dateTo), {
      message: 'dateFrom must be earlier than or equal to dateTo',
      path: ['dateFrom'],
    })
    .transform((data) => ({
      q: data.q ?? data.search,
      senderId: data.senderId,
      campaignId: data.campaignId,
      statuses: data.status ?? allowedStatuses,
      dateField: data.dateField,
      dateFrom: data.dateFrom,
      dateTo: data.dateTo,
      page: data.page,
      limit: data.limit,
      sortBy: data.sortBy,
      sortOrder: data.sortOrder,
    }));
}

export const listScheduledEmailsQuerySchema = createEmailListQuerySchema(
  SCHEDULED_EMAIL_STATUSES,
  'scheduledAt',
  'scheduledAt',
  'asc',
);

export const listSentEmailsQuerySchema = createEmailListQuerySchema(
  SENT_EMAIL_STATUSES,
  'sentAt',
  'sentAt',
  'desc',
);
