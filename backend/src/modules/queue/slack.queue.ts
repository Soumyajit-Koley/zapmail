import { Queue, type JobsOptions } from 'bullmq';
import { env } from '../../config/env';
import { logger } from '../../config/logger';
import type { SlackRateLimitNotificationJobPayload } from '../slack/slack.types';
import { QUEUE_NAMES, bullmqConnectionOptions } from './bullmq.connection';

export const SLACK_RATE_LIMIT_JOB_NAME = 'slack-rate-limit-notification';

export function buildSlackRateLimitBullJobId(rateLimitEventId: string): string {
  return `slack-rl-${rateLimitEventId}`;
}

const DEFAULT_SLACK_JOB_OPTIONS: JobsOptions = {
  attempts: env.SLACK_NOTIFICATION_MAX_ATTEMPTS,
  backoff: {
    type: 'exponential',
    delay: env.SLACK_NOTIFICATION_RETRY_DELAY_MS,
  },
  removeOnComplete: {
    age: 24 * 60 * 60,
    count: 2_000,
  },
  removeOnFail: false,
};

export const slackNotificationsQueue = new Queue<
  SlackRateLimitNotificationJobPayload,
  void,
  string
>(QUEUE_NAMES.SLACK_NOTIFICATIONS, {
  connection: bullmqConnectionOptions,
  prefix: env.BULLMQ_PREFIX,
  defaultJobOptions: DEFAULT_SLACK_JOB_OPTIONS,
});

slackNotificationsQueue.on('error', (error) => {
  logger.error(
    { err: error, queue: QUEUE_NAMES.SLACK_NOTIFICATIONS },
    'BullMQ Slack notifications queue error',
  );
});

export async function enqueueSlackRateLimitNotificationJob(
  payload: SlackRateLimitNotificationJobPayload,
): Promise<string> {
  const jobId = buildSlackRateLimitBullJobId(payload.rateLimitEventId);
  await slackNotificationsQueue.add(SLACK_RATE_LIMIT_JOB_NAME, payload, {
    ...DEFAULT_SLACK_JOB_OPTIONS,
    jobId,
  });
  return jobId;
}

export async function closeSlackNotificationsQueue(): Promise<void> {
  await slackNotificationsQueue.close();
  logger.info(
    { queue: QUEUE_NAMES.SLACK_NOTIFICATIONS },
    'BullMQ Slack notifications queue closed',
  );
}
