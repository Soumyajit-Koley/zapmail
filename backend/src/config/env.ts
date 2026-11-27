import 'dotenv/config';
import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  LOG_LEVEL: z
    .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
    .default('info'),
  APP_NAME: z.string().min(1).default('zapmail-backend'),
  FRONTEND_URL: z.string().url().default('http://localhost:5173'),
  CORS_ORIGINS: z.string().default('http://localhost:5173'),

  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),

  REDIS_URL: z.string().min(1, 'REDIS_URL is required'),
  REDIS_KEY_PREFIX: z.string().min(1).default('zapmail'),

  BULLMQ_PREFIX: z.string().min(1).default('zapmail'),
  WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(100).default(5),
  WORKER_ID: z.string().min(1).default(`worker-${process.pid}`),
  MAX_EMAIL_ATTEMPTS: z.coerce.number().int().min(1).max(20).default(5),
  EMAIL_RETRY_DELAY_MS: z.coerce.number().int().min(1_000).max(3_600_000).default(15_000),
  WORKER_LOCK_DURATION_MS: z.coerce.number().int().min(10_000).max(600_000).default(60_000),
  WORKER_STALLED_INTERVAL_MS: z.coerce.number().int().min(5_000).max(300_000).default(30_000),
  WORKER_MAX_STALLED_COUNT: z.coerce.number().int().min(1).max(5).default(1),
  STALE_SENDING_THRESHOLD_MS: z.coerce.number().int().min(30_000).max(3_600_000).default(120_000),
  SMTP_POOL_MAX_CONNECTIONS: z.coerce.number().int().min(1).max(20).default(3),
  SMTP_POOL_MAX_MESSAGES: z.coerce.number().int().min(1).max(10_000).default(100),
  SMTP_CONNECTION_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(120_000).default(15_000),
  SMTP_GREETING_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(120_000).default(10_000),
  SMTP_SOCKET_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(300_000).default(20_000),

  ELASTICSEARCH_NODE: z.string().url().default('http://localhost:9200'),
  ELASTICSEARCH_INDEX_EMAILS: z.string().min(1).default('zapmail_emails_v1'),
  ELASTICSEARCH_API_KEY: z.string().optional(),
  ELASTICSEARCH_REQUEST_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(60_000).default(10_000),
  SEARCH_INDEX_CONCURRENCY: z.coerce.number().int().min(1).max(50).default(5),
  SEARCH_INDEX_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(20).default(8),
  SEARCH_INDEX_RETRY_DELAY_MS: z.coerce.number().int().min(1_000).max(300_000).default(5_000),
  SEARCH_REINDEX_BATCH_SIZE: z.coerce.number().int().min(50).max(5_000).default(500),

  CLOUDINARY_CLOUD_NAME: z.string().min(1, 'CLOUDINARY_CLOUD_NAME is required'),
  CLOUDINARY_API_KEY: z.string().min(1, 'CLOUDINARY_API_KEY is required'),
  CLOUDINARY_API_SECRET: z.string().min(1, 'CLOUDINARY_API_SECRET is required'),
  CLOUDINARY_BASE_FOLDER: z.string().min(1).default('zapmail/attachments'),
  MAX_ATTACHMENT_SIZE_MB: z.coerce.number().int().min(1).max(100).default(25),

  API_RATE_LIMIT_WINDOW_MS: z.coerce.number().int().min(1000).default(15 * 60 * 1000),
  API_RATE_LIMIT_MAX_REQUESTS: z.coerce.number().int().min(1).default(300),
  BODY_SIZE_LIMIT: z.string().min(1).default('2mb'),

  JWT_ACCESS_SECRET: z.string().min(32, 'JWT_ACCESS_SECRET must be at least 32 characters'),
  JWT_REFRESH_SECRET: z.string().min(32, 'JWT_REFRESH_SECRET must be at least 32 characters'),
  CREDENTIALS_ENCRYPTION_KEY: z
    .string()
    .regex(/^[a-fA-F0-9]{64}$/, 'CREDENTIALS_ENCRYPTION_KEY must be a 64-char hex string'),

  GOOGLE_CLIENT_ID: z.string().min(1, 'GOOGLE_CLIENT_ID is required'),
  GOOGLE_CLIENT_SECRET: z.string().min(1, 'GOOGLE_CLIENT_SECRET is required'),
  GOOGLE_CALLBACK_URL: z.string().url('GOOGLE_CALLBACK_URL must be a valid URL'),

  SESSION_COOKIE_NAME: z.string().min(1).default('zapmail_session'),
  CSRF_COOKIE_NAME: z.string().min(1).default('zapmail_csrf'),
  OAUTH_TX_COOKIE_NAME: z.string().min(1).default('zapmail_oauth_tx'),
  SESSION_TTL_HOURS: z.coerce.number().int().min(1).max(720).default(168),
  SESSION_COOKIE_SAME_SITE: z.enum(['lax', 'strict', 'none']).default('lax'),
  SESSION_COOKIE_DOMAIN: z
    .string()
    .optional()
    .transform((v) => (v && v.trim().length > 0 ? v.trim() : undefined)),

  // MIN_SEND_INTERVAL_MS is the preferred public name. The older
  // MIN_DELAY_BETWEEN_SENDS_MS remains supported for existing deployments.
  MIN_SEND_INTERVAL_MS: z.coerce.number().int().min(0).max(3_600_000).optional(),
  MIN_DELAY_BETWEEN_SENDS_MS: z.coerce.number().int().min(0).max(3_600_000).default(2000),
  RATE_LIMIT_WINDOW_MS: z.coerce.number().int().min(60_000).max(86_400_000).default(3_600_000),
  RATE_LIMIT_RESERVATION_LEASE_MS: z.coerce.number().int().min(10_000).max(900_000).default(180_000),
  DEFAULT_MAX_EMAILS_PER_HOUR_PER_SENDER: z.coerce.number().int().min(1).max(1_000_000).default(200),
  MAX_EMAILS_PER_HOUR_PER_SENDER: z.coerce.number().int().min(1).max(1_000_000).default(1000),
  RATE_LIMIT_SPACING_GUARD_MS: z.coerce.number().int().min(0).max(5_000).default(50),
  MAX_RECIPIENTS_PER_CAMPAIGN: z.coerce.number().int().min(1).max(100_000).default(10_000),
  MAX_ATTACHMENTS_PER_CAMPAIGN: z.coerce.number().int().min(1).max(50).default(10),
  IDEMPOTENCY_TTL_HOURS: z.coerce.number().int().min(1).max(168).default(24),

  OUTBOX_BATCH_SIZE: z.coerce.number().int().min(1).max(500).default(50),
  OUTBOX_STALE_LOCK_MS: z.coerce.number().int().min(5_000).max(600_000).default(60_000),
  OUTBOX_BASE_RETRY_DELAY_MS: z.coerce.number().int().min(500).max(60_000).default(2_000),
  OUTBOX_MAX_RETRY_DELAY_MS: z.coerce.number().int().min(2_000).max(300_000).default(60_000),

  SLACK_CLIENT_ID: z.string().min(1, 'SLACK_CLIENT_ID is required'),
  SLACK_CLIENT_SECRET: z.string().min(1, 'SLACK_CLIENT_SECRET is required'),
  SLACK_REDIRECT_URI: z.string().url('SLACK_REDIRECT_URI must be a valid URL'),
  SLACK_OAUTH_SCOPES: z
    .string()
    .min(1)
    .default('incoming-webhook')
    .refine(
      (scopes) => scopes.split(/[ ,]+/).includes('incoming-webhook'),
      'SLACK_OAUTH_SCOPES must include incoming-webhook for Slack rate-limit alerts',
    ),
  SLACK_OAUTH_TX_COOKIE_NAME: z.string().min(1).default('zapmail_slack_oauth_tx'),

  SLACK_NOTIFICATION_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(20).default(5),
  SLACK_NOTIFICATION_RETRY_DELAY_MS: z.coerce.number().int().min(1_000).max(300_000).default(10_000),
  SLACK_WEBHOOK_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(60_000).default(10_000),
  SLACK_NOTIFICATION_CLAIM_LEASE_MS: z.coerce.number().int().min(15_000).max(600_000).default(60_000),

  BULL_BOARD_ENABLED: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
  BULL_BOARD_READ_ONLY: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  ADMIN_ALLOWED_EMAILS: z.string().optional().default(''),
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  const formatted = parsed.error.issues
    .map((issue) => `  - ${issue.path.join('.')}: ${issue.message}`)
    .join('\n');

  console.error(`Invalid environment configuration:\n${formatted}`);
  process.exit(1);
}

if (
  parsed.data.DEFAULT_MAX_EMAILS_PER_HOUR_PER_SENDER >
  parsed.data.MAX_EMAILS_PER_HOUR_PER_SENDER
) {
  console.error(
    'Invalid environment configuration:\n  - DEFAULT_MAX_EMAILS_PER_HOUR_PER_SENDER cannot exceed MAX_EMAILS_PER_HOUR_PER_SENDER',
  );
  process.exit(1);
}

if (parsed.data.SLACK_NOTIFICATION_CLAIM_LEASE_MS <= parsed.data.SLACK_WEBHOOK_TIMEOUT_MS + 5_000) {
  console.error(
    'Invalid environment configuration:\n  - SLACK_NOTIFICATION_CLAIM_LEASE_MS must exceed SLACK_WEBHOOK_TIMEOUT_MS by at least 5 seconds',
  );
  process.exit(1);
}

if (parsed.data.SESSION_COOKIE_SAME_SITE === 'none' && parsed.data.NODE_ENV !== 'production') {
  console.warn(
    'SESSION_COOKIE_SAME_SITE=none requires HTTPS (Secure=true) in modern browsers.',
  );
}

const effectiveMinSendIntervalMs =
  parsed.data.MIN_SEND_INTERVAL_MS ?? parsed.data.MIN_DELAY_BETWEEN_SENDS_MS;

export const env = {
  ...parsed.data,
  MIN_SEND_INTERVAL_MS: effectiveMinSendIntervalMs,
  // Normalized compatibility property used by existing campaign/sender schemas.
  MIN_DELAY_BETWEEN_SENDS_MS: effectiveMinSendIntervalMs,
  isProduction: parsed.data.NODE_ENV === 'production',
  isDevelopment: parsed.data.NODE_ENV === 'development',
  isTest: parsed.data.NODE_ENV === 'test',
  corsOriginList: parsed.data.CORS_ORIGINS.split(',')
    .map((origin) => origin.trim())
    .filter(Boolean),
  adminAllowedEmailList: parsed.data.ADMIN_ALLOWED_EMAILS.split(',')
    .map((email) => email.trim().toLowerCase())
    .filter(Boolean),
};

export type Env = typeof env;
