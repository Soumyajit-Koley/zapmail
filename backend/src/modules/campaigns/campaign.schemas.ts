import { CampaignStatus, EmailStatus } from '@prisma/client';
import { z } from 'zod';
import { env } from '../../config/env';

function parsePossiblyJsonArray(val: unknown): unknown {
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (trimmed.length === 0) return [];
    if (trimmed.startsWith('[')) {
      try {
        return JSON.parse(trimmed);
      } catch {
        return val;
      }
    }
    return trimmed
      .split(/[\n,;]+/)
      .map((entry) => entry.trim())
      .filter(Boolean);
  }
  return val;
}

export const idempotencyKeySchema = z
  .string({ required_error: 'Idempotency-Key header is required' })
  .trim()
  .min(8, 'Idempotency-Key must be at least 8 characters')
  .max(255, 'Idempotency-Key must be at most 255 characters');

export const scheduleCampaignBodySchema = z.object({
  senderId: z.string().uuid('senderId must be a valid UUID'),
  recipients: z.preprocess(
    parsePossiblyJsonArray,
    z
      .array(z.string().trim().email('Invalid recipient email address').max(320))
      .min(1, 'At least one recipient email is required')
      .max(
        env.MAX_RECIPIENTS_PER_CAMPAIGN,
        `Maximum of ${env.MAX_RECIPIENTS_PER_CAMPAIGN} recipients allowed per campaign`,
      ),
  ),
  subject: z.string().trim().min(1, 'Subject is required').max(998),
  bodyHtml: z.string().trim().min(1, 'bodyHtml is required').max(2_000_000),
  bodyText: z.string().trim().min(1, 'bodyText is required').max(1_000_000),
  startAt: z
    .string()
    .datetime({ offset: true, message: 'startAt must be a valid ISO-8601 UTC timestamp' })
    .transform((iso) => new Date(iso)),
  delayBetweenEmailsMs: z.coerce
    .number()
    .int('delayBetweenEmailsMs must be an integer')
    .min(0, 'delayBetweenEmailsMs cannot be negative')
    .max(86_400_000, 'delayBetweenEmailsMs cannot exceed 24 hours')
    .default(env.MIN_DELAY_BETWEEN_SENDS_MS),
  hourlyLimit: z.coerce
    .number()
    .int('hourlyLimit must be an integer')
    .min(1, 'hourlyLimit must be at least 1')
    .max(
      env.MAX_EMAILS_PER_HOUR_PER_SENDER,
      `hourlyLimit cannot exceed platform limit of ${env.MAX_EMAILS_PER_HOUR_PER_SENDER}`,
    )
    .default(env.DEFAULT_MAX_EMAILS_PER_HOUR_PER_SENDER),
  attachments: z
    .preprocess(
      (val) => (val === undefined || val === '' ? [] : parsePossiblyJsonArray(val)),
      z
        .array(z.string().uuid('Each attachment ID must be a valid UUID'))
        .max(env.MAX_ATTACHMENTS_PER_CAMPAIGN),
    )
    .optional()
    .default([]),
});

export type ValidatedScheduleCampaignBody = z.infer<typeof scheduleCampaignBodySchema>;


const CAMPAIGN_STATUS_MAP: Record<string, CampaignStatus> = {
  scheduled: CampaignStatus.SCHEDULED,
  in_progress: CampaignStatus.IN_PROGRESS,
  completed: CampaignStatus.COMPLETED,
  partially_failed: CampaignStatus.PARTIALLY_FAILED,
  failed: CampaignStatus.FAILED,
  cancelled: CampaignStatus.CANCELLED,
};

const EMAIL_STATUS_MAP: Record<string, EmailStatus> = {
  scheduled: EmailStatus.SCHEDULED,
  queued: EmailStatus.QUEUED,
  sending: EmailStatus.SENDING,
  sent: EmailStatus.SENT,
  failed: EmailStatus.FAILED,
  delivery_unknown: EmailStatus.DELIVERY_UNKNOWN,
  cancelled: EmailStatus.CANCELLED,
};

export const campaignIdParamsSchema = z.object({
  id: z.string().uuid('Invalid campaign ID'),
});

export const listCampaignsQuerySchema = z
  .object({
    q: z
      .string()
      .trim()
      .transform((v) => (v.length > 0 ? v : undefined))
      .optional(),
    senderId: z.string().uuid('senderId must be a valid UUID').optional(),
    status: z
      .union([z.string(), z.array(z.string())])
      .optional()
      .transform((raw, ctx) => {
        if (!raw) return undefined;
        const parts = (Array.isArray(raw) ? raw : raw.split(','))
          .map((s) => s.trim().toLowerCase())
          .filter(Boolean);
        if (parts.length === 0) return undefined;
        const mapped: CampaignStatus[] = [];
        for (const p of parts) {
          const val = CAMPAIGN_STATUS_MAP[p];
          if (!val) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              message: `Invalid campaign status filter: ${p}`,
            });
            return z.NEVER;
          }
          mapped.push(val);
        }
        return Array.from(new Set(mapped));
      }),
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
    sortBy: z.enum(['createdAt', 'startAt', 'subject', 'status']).default('createdAt'),
    sortOrder: z.enum(['asc', 'desc']).default('desc'),
  })
  .refine((data) => !(data.dateFrom && data.dateTo && data.dateFrom > data.dateTo), {
    message: 'dateFrom must be earlier than or equal to dateTo',
    path: ['dateFrom'],
  })
  .transform((data) => ({
    q: data.q,
    senderId: data.senderId,
    statuses: data.status,
    dateFrom: data.dateFrom,
    dateTo: data.dateTo,
    page: data.page,
    limit: data.limit,
    sortBy: data.sortBy,
    sortOrder: data.sortOrder,
  }));

export const campaignDetailQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(1_000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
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
        const val = EMAIL_STATUS_MAP[p];
        if (!val) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: `Invalid recipient email status filter: ${p}`,
          });
          return z.NEVER;
        }
        mapped.push(val);
      }
      return Array.from(new Set(mapped));
    }),
});
