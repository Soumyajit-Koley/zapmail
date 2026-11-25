import { SenderStatus } from '@prisma/client';
import { z } from 'zod';
import { env } from '../../config/env';

export const senderIdParamsSchema = z.object({
  id: z.string().uuid('Invalid sender account ID'),
});

export const createSenderBodySchema = z.object({
  email: z.string().trim().email('Valid sender email address is required').max(320),
  displayName: z.string().trim().min(1, 'Display name is required').max(255),
  smtpHost: z.string().trim().min(1).max(255).default('smtp.ethereal.email'),
  smtpPort: z.coerce.number().int().min(1).max(65535).default(587),
  smtpSecure: z.boolean().default(false),
  smtpUsername: z.string().trim().min(1, 'SMTP username is required').max(320),
  smtpPassword: z.string().min(1, 'SMTP password is required').max(512),
  hourlyLimit: z.coerce
    .number()
    .int()
    .min(1)
    .max(
      env.MAX_EMAILS_PER_HOUR_PER_SENDER,
      `hourlyLimit cannot exceed platform limit of ${env.MAX_EMAILS_PER_HOUR_PER_SENDER}`,
    )
    .default(env.DEFAULT_MAX_EMAILS_PER_HOUR_PER_SENDER),
  minDelayMs: z.coerce
    .number()
    .int()
    .min(0)
    .max(3_600_000)
    .default(env.MIN_DELAY_BETWEEN_SENDS_MS),
  isDefault: z.boolean().default(false),
});

export const createDemoSenderBodySchema = z
  .object({
    email: z.string().trim().email('Valid sender email address is required').max(320),
    displayName: z.string().trim().min(1, 'Display name is required').max(255),
  })
  .strict();

export const updateSenderStatusBodySchema = z.object({
  status: z.enum([SenderStatus.ACTIVE, SenderStatus.DISABLED]),
});

export const listSendersQuerySchema = z.object({
  status: z.nativeEnum(SenderStatus).optional(),
});
