import { DelayedError, UnrecoverableError, Worker, type Job } from 'bullmq';
import { env } from '../../config/env';
import { logger } from '../../config/logger';
import { QUEUE_NAMES, bullmqConnectionOptions } from '../queue';
import {
  SlackDeliveryError,
  deliverSlackRateLimitNotification,
  type SlackRateLimitNotificationJobPayload,
  type SlackWebhookDeliveryResult,
} from '../slack';

export type SlackNotificationWorker = Worker<
  SlackRateLimitNotificationJobPayload,
  SlackWebhookDeliveryResult,
  string
>;

export async function processSlackNotificationJob(
  job: Job<SlackRateLimitNotificationJobPayload, SlackWebhookDeliveryResult, string>,
  token?: string,
): Promise<SlackWebhookDeliveryResult> {
  try {
    return await deliverSlackRateLimitNotification(job.data);
  } catch (error) {
    if (error instanceof SlackDeliveryError) {
      if (error.isRevokedOrExpired || error.isPermanentConfigError) {
        throw new UnrecoverableError(error.message);
      }

      if (error.httpStatus === 429 && error.retryAfterMs && token) {
        const retryAtMs = Date.now() + error.retryAfterMs;
        await job.moveToDelayed(retryAtMs, token);
        throw new DelayedError();
      }

      if (error.isTransient) {
        throw error;
      }
    }

    throw error;
  }
}

export function createSlackNotificationWorker(): SlackNotificationWorker {
  const worker = new Worker<
    SlackRateLimitNotificationJobPayload,
    SlackWebhookDeliveryResult,
    string
  >(
    QUEUE_NAMES.SLACK_NOTIFICATIONS,
    async (job, token) => processSlackNotificationJob(job, token),
    {
      connection: bullmqConnectionOptions,
      prefix: env.BULLMQ_PREFIX,
      concurrency: Math.min(env.WORKER_CONCURRENCY, 5),
      lockDuration: 30_000,
      autorun: true,
    },
  );

  worker.on('ready', () => {
    logger.info(
      { queue: QUEUE_NAMES.SLACK_NOTIFICATIONS, workerId: env.WORKER_ID },
      'BullMQ Slack notification worker ready',
    );
  });

  worker.on('completed', (job, result) => {
    logger.info(
      {
        jobId: job.id,
        rateLimitEventId: job.data.rateLimitEventId,
        outcome: result.outcome,
        workspaceId: result.workspaceId,
      },
      'Slack notification job completed',
    );
  });

  worker.on('failed', (job, error) => {
    logger.error(
      {
        err: error,
        jobId: job?.id,
        rateLimitEventId: job?.data?.rateLimitEventId,
        attemptsMade: job?.attemptsMade,
      },
      'Slack notification job failed',
    );
  });

  worker.on('error', (error) => {
    logger.error(
      { err: error, queue: QUEUE_NAMES.SLACK_NOTIFICATIONS, workerId: env.WORKER_ID },
      'BullMQ Slack notification worker error',
    );
  });

  return worker;
}
