import { EmailStatus } from '@prisma/client';
import { z } from 'zod';

const STATUS_MAP: Record<string, EmailStatus> = {
  scheduled: EmailStatus.SCHEDULED,
  queued: EmailStatus.QUEUED,
  sending: EmailStatus.SENDING,
  sent: EmailStatus.SENT,
  failed: EmailStatus.FAILED,
  delivery_unknown: EmailStatus.DELIVERY_UNKNOWN,
  cancelled: EmailStatus.CANCELLED,
};

const optionalTrimmedString = z
  .string()
  .trim()
  .transform((v) => (v.length > 0 ? v : undefined))
  .optional();

export const searchEmailsQuerySchema = z
  .object({
    q: optionalTrimmedString,
    recipient: optionalTrimmedString,
    subject: optionalTrimmedString,
    body: optionalTrimmedString,
    senderId: z.string().uuid('senderId must be a valid UUID').optional(),
    senderEmail: z.string().trim().email('senderEmail must be a valid email').optional(),
    status: z
      .union([z.string(), z.array(z.string())])
      .optional()
      .transform((raw, ctx) => {
        if (!raw) return undefined;
        const parts = (Array.isArray(raw) ? raw : raw.split(','))
          .map((s) => s.trim().toLowerCase())
          .filter(Boolean);
        if (parts.length === 0) return undefined;

        const mapped: EmailStatus[] = [];
        for (const p of parts) {
          const val = STATUS_MAP[p];
          if (!val) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              message: `Invalid email status filter: ${p}`,
            });
            return z.NEVER;
          }
          mapped.push(val);
        }
        return Array.from(new Set(mapped));
      }),
    dateField: z.enum(['scheduledAt', 'sentAt', 'createdAt']).default('scheduledAt'),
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
      .enum([
        'relevance',
        'scheduledAt',
        'sentAt',
        'createdAt',
        'subject',
        'recipientEmail',
        'status',
      ])
      .optional(),
    sortOrder: z.enum(['asc', 'desc']).default('desc'),
  })
  .refine((data) => !(data.dateFrom && data.dateTo && data.dateFrom > data.dateTo), {
    message: 'dateFrom must be earlier than or equal to dateTo',
    path: ['dateFrom'],
  })
  .transform((data) => ({
    q: data.q,
    recipient: data.recipient,
    subject: data.subject,
    body: data.body,
    senderId: data.senderId,
    senderEmail: data.senderEmail?.toLowerCase(),
    statuses: data.status,
    dateField: data.dateField,
    dateFrom: data.dateFrom,
    dateTo: data.dateTo,
    page: data.page,
    limit: data.limit,
    sortBy: data.sortBy ?? (data.q ? 'relevance' : 'scheduledAt'),
    sortOrder: data.sortOrder,
  }));

export type ValidatedSearchEmailsQuery = z.infer<typeof searchEmailsQuerySchema>;
