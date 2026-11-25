import type { ConnectionOptions } from 'bullmq';
import { env } from '../../config/env';
import { createRedisClient } from '../../config/redis';

export function buildBullMQConnectionOptions(): ConnectionOptions {
  const parsed = new URL(env.REDIS_URL);
  const dbSegment = parsed.pathname.replace('/', '');

  return {
    host: parsed.hostname,
    port: parsed.port ? Number(parsed.port) : 6379,
    username: parsed.username || undefined,
    password: parsed.password || undefined,
    db: dbSegment ? Number(dbSegment) : 0,
    tls: parsed.protocol === 'rediss:' ? {} : undefined,
    maxRetriesPerRequest: null,
    enableReadyCheck: false,
  };
}

export const bullmqConnectionOptions: ConnectionOptions = buildBullMQConnectionOptions();

export const QUEUE_NAMES = {
  EMAIL_DISPATCH: 'email-dispatch',
  SEARCH_INDEXING: 'search-indexing',
  SLACK_NOTIFICATIONS: 'slack-notifications',
  ATTACHMENT_CLEANUP: 'attachment-cleanup',
} as const;

export type QueueName = (typeof QUEUE_NAMES)[keyof typeof QUEUE_NAMES];

export function createBullMQHealthClient() {
  return createRedisClient('bullmq-worker', {
    maxRetriesPerRequest: null,
    enableReadyCheck: false,
  });
}
