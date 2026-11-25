import { Queue, type JobsOptions } from 'bullmq';
import { env } from '../../config/env';
import { logger } from '../../config/logger';
import { QUEUE_NAMES, bullmqConnectionOptions } from './bullmq.connection';

export const EMAIL_DISPATCH_JOB_NAME = 'dispatch-email';

/**
 * Minimal Redis job payload.
 * Never store SMTP credentials, email HTML/text bodies, subjects, or attachments in BullMQ.
 */
export interface EmailDispatchJobPayload {
  emailId: string;
  campaignId: string;
  tenantId: string;
  senderId: string;
  scheduledAt: string; // ISO-8601 UTC timestamp
}

export interface EmailDispatchBulkEntry {
  bullJobId: string;
  payload: EmailDispatchJobPayload;
  scheduledAtMs: number;
}

/**
 * Deterministic, collision-free BullMQ v5 job ID (no ':' delimiter).
 */
export function buildEmailBullJobId(emailId: string): string {
  return `email-${emailId}`;
}

const DEFAULT_EMAIL_JOB_OPTIONS: JobsOptions = {
  attempts: env.MAX_EMAIL_ATTEMPTS,
  backoff: {
    type: 'exponential',
    delay: env.EMAIL_RETRY_DELAY_MS,
  },
  removeOnComplete: {
    age: 24 * 60 * 60, // Retain completed job metadata for 24h
    count: 5_000,
  },
  removeOnFail: false, // Keep failed jobs inspectable as DLQ
};

export const emailDispatchQueue = new Queue<EmailDispatchJobPayload, void, string>(
  QUEUE_NAMES.EMAIL_DISPATCH,
  {
    connection: bullmqConnectionOptions,
    prefix: env.BULLMQ_PREFIX,
    defaultJobOptions: DEFAULT_EMAIL_JOB_OPTIONS,
  },
);

emailDispatchQueue.on('error', (error) => {
  logger.error({ err: error, queue: QUEUE_NAMES.EMAIL_DISPATCH }, 'BullMQ email queue error');
});

/**
 * Bulk-enqueues delayed email jobs into BullMQ using stable job IDs.
 * Re-submitting an existing jobId is safely deduplicated by BullMQ.
 */
export async function enqueueEmailJobsBulk(
  entries: EmailDispatchBulkEntry[],
): Promise<void> {
  if (entries.length === 0) return;

  const nowMs = Date.now();
  const bulkJobs = entries.map((entry) => ({
    name: EMAIL_DISPATCH_JOB_NAME,
    data: entry.payload,
    opts: {
      ...DEFAULT_EMAIL_JOB_OPTIONS,
      jobId: entry.bullJobId,
      delay: Math.max(0, entry.scheduledAtMs - nowMs),
    },
  }));

  await emailDispatchQueue.addBulk(bulkJobs);
}

export async function closeEmailDispatchQueue(): Promise<void> {
  await emailDispatchQueue.close();
  logger.info({ queue: QUEUE_NAMES.EMAIL_DISPATCH }, 'BullMQ email queue closed');
}
