import { Worker } from 'bullmq';
import { env } from '../../config/env';
import { logger } from '../../config/logger';
import {
  QUEUE_NAMES,
  bullmqConnectionOptions,
  type EmailDispatchJobPayload,
} from '../queue';
import {
  processEmailDispatchJob,
  type EmailWorkerJobResult,
} from './email.processor';

export type EmailDispatchWorker = Worker<
  EmailDispatchJobPayload,
  EmailWorkerJobResult,
  string
>;

export function createEmailDispatchWorker(): EmailDispatchWorker {
  const worker = new Worker<EmailDispatchJobPayload, EmailWorkerJobResult, string>(
    QUEUE_NAMES.EMAIL_DISPATCH,
    async (job, token) => processEmailDispatchJob(job, token, env.WORKER_ID),
    {
      connection: bullmqConnectionOptions,
      prefix: env.BULLMQ_PREFIX,
      concurrency: env.WORKER_CONCURRENCY,
      lockDuration: env.WORKER_LOCK_DURATION_MS,
      stalledInterval: env.WORKER_STALLED_INTERVAL_MS,
      maxStalledCount: env.WORKER_MAX_STALLED_COUNT,
      autorun: true,
    },
  );

  worker.on('ready', () => {
    logger.info(
      {
        queue: QUEUE_NAMES.EMAIL_DISPATCH,
        workerId: env.WORKER_ID,
        concurrency: env.WORKER_CONCURRENCY,
        lockDurationMs: env.WORKER_LOCK_DURATION_MS,
        stalledIntervalMs: env.WORKER_STALLED_INTERVAL_MS,
        maxStalledCount: env.WORKER_MAX_STALLED_COUNT,
      },
      'BullMQ email worker ready and consuming jobs',
    );
  });

  worker.on('active', (job) => {
    logger.debug(
      {
        jobId: job.id,
        emailId: job.data.emailId,
        campaignId: job.data.campaignId,
        attemptsMade: job.attemptsMade,
        workerId: env.WORKER_ID,
      },
      'Email job active',
    );
  });

  worker.on('completed', (job, result) => {
    logger.info(
      {
        jobId: job.id,
        emailId: job.data.emailId,
        outcome: result.outcome,
        smtpMessageId: result.smtpMessageId,
        workerId: env.WORKER_ID,
      },
      'Email job completed',
    );
  });

  worker.on('failed', (job, error) => {
    logger.error(
      {
        err: error,
        jobId: job?.id,
        emailId: job?.data?.emailId,
        attemptsMade: job?.attemptsMade,
        maxAttempts: job?.opts?.attempts,
        workerId: env.WORKER_ID,
      },
      'Email job failed',
    );
  });

  worker.on('stalled', (jobId, prev) => {
    logger.warn(
      { jobId, previousState: prev, workerId: env.WORKER_ID },
      'BullMQ detected stalled email job; triggering stalled-job recovery',
    );
  });

  worker.on('error', (error) => {
    logger.error(
      { err: error, queue: QUEUE_NAMES.EMAIL_DISPATCH, workerId: env.WORKER_ID },
      'BullMQ email worker error',
    );
  });

  worker.on('ioredis:close', () => {
    logger.warn(
      { queue: QUEUE_NAMES.EMAIL_DISPATCH, workerId: env.WORKER_ID },
      'BullMQ email worker Redis connection closed; waiting for automatic reconnect',
    );
  });

  worker.on('closing', (msg) => {
    logger.info(
      { msg, queue: QUEUE_NAMES.EMAIL_DISPATCH, workerId: env.WORKER_ID },
      'BullMQ email worker draining in-flight jobs before shutdown',
    );
  });

  worker.on('closed', () => {
    logger.info(
      { queue: QUEUE_NAMES.EMAIL_DISPATCH, workerId: env.WORKER_ID },
      'BullMQ email worker closed cleanly',
    );
  });

  return worker;
}
