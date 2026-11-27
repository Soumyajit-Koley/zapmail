import { Queue, type JobsOptions } from 'bullmq';
import { env } from '../../config/env';
import { logger } from '../../config/logger';
import { QUEUE_NAMES, bullmqConnectionOptions } from './bullmq.connection';

export const EMAIL_DISPATCH_JOB_NAME = 'dispatch-email';
const EMAIL_QUEUE_BULK_BATCH_SIZE = 500;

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

/**
 * BullMQ expects a relative delay. The database timestamp is authoritative:
 * overdue emails are immediately eligible, while future emails retain their
 * exact scheduled time across publisher retries and worker restarts.
 */
export function calculateEmailJobDelayMs(
  scheduledAtMs: number,
  nowMs = Date.now(),
): number {
  if (!Number.isFinite(scheduledAtMs)) {
    throw new Error('Email scheduledAt must be a valid timestamp');
  }
  return Math.max(0, scheduledAtMs - nowMs);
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

  // Keep Redis commands bounded for large campaigns (the API allows up to
  // MAX_RECIPIENTS_PER_CAMPAIGN records). If a later batch fails, the outbox
  // retries the full operation and deterministic job IDs deduplicate earlier
  // batches that Redis already accepted.
  for (let offset = 0; offset < entries.length; offset += EMAIL_QUEUE_BULK_BATCH_SIZE) {
    const batch = entries.slice(offset, offset + EMAIL_QUEUE_BULK_BATCH_SIZE);
    const nowMs = Date.now();
    const bulkJobs = batch.map((entry) => ({
      name: EMAIL_DISPATCH_JOB_NAME,
      data: entry.payload,
      opts: {
        ...DEFAULT_EMAIL_JOB_OPTIONS,
        jobId: entry.bullJobId,
        delay: calculateEmailJobDelayMs(entry.scheduledAtMs, nowMs),
      },
    }));

    await emailDispatchQueue.addBulk(bulkJobs);
  }
}

export async function closeEmailDispatchQueue(): Promise<void> {
  await emailDispatchQueue.close();
  logger.info({ queue: QUEUE_NAMES.EMAIL_DISPATCH }, 'BullMQ email queue closed');
}
