import { closeElasticsearchClient } from '../../config/elasticsearch';
import { logger } from '../../config/logger';
import { outboxPublisher } from '../outbox';
import {
  closeEmailDispatchQueue,
  closeSearchIndexingQueue,
  closeSlackNotificationsQueue,
} from '../queue';
import { connectRateLimitRedis, disconnectRateLimitRedis } from '../rate-limit';
import { ensureEmailIndexExists } from '../search';
import { reconcileMissingDelayedJobs, reconcileStaleSendingEmails } from './email.recovery';
import { createEmailDispatchWorker, type EmailDispatchWorker } from './email.worker';
import { createSearchIndexWorker, type SearchIndexWorker } from './search.worker';
import {
  createSlackNotificationWorker,
  type SlackNotificationWorker,
} from './slack.worker';

export interface WorkerRuntimeHandle {
  close: () => Promise<void>;
  onRedisReady: () => void;
  onRedisDisconnect: () => void;
}

export async function initializeWorkers(): Promise<WorkerRuntimeHandle> {
  // 1. Connect dedicated Redis client for atomic Lua rate limiting
  await connectRateLimitRedis();

  // 2. Best-effort Elasticsearch index bootstrap (worker still boots if ES is temporarily down)
  await ensureEmailIndexExists().catch((error) => {
    logger.warn(
      { err: error },
      'Elasticsearch unavailable on worker startup; indexing jobs will retry automatically',
    );
  });

  // 3. Reconcile any orphaned SENDING records left by a previously crashed worker
  await reconcileStaleSendingEmails('worker-startup');
  await reconcileMissingDelayedJobs('worker-startup');

  // 4. Start PostgreSQL transactional outbox -> BullMQ publisher
  await outboxPublisher.start();

  // 5. Start dedicated BullMQ email dispatch, Slack notification, and Elasticsearch indexing workers
  const emailWorker: EmailDispatchWorker = createEmailDispatchWorker();
  const slackWorker: SlackNotificationWorker = createSlackNotificationWorker();
  const searchWorker: SearchIndexWorker = createSearchIndexWorker();
  await Promise.all([
    emailWorker.waitUntilReady(),
    slackWorker.waitUntilReady(),
    searchWorker.waitUntilReady(),
  ]);

  logger.info(
    'Worker runtime initialized (RateLimiter + OutboxPublisher + EmailDispatchWorker + SlackNotificationWorker + SearchIndexWorker active)',
  );

  return {
    onRedisReady: () => {
      void reconcileStaleSendingEmails('redis-reconnected').catch((error) => {
        logger.error({ err: error }, 'Failed stale SENDING reconciliation after Redis reconnect');
      });
      void reconcileMissingDelayedJobs('redis-reconnected').catch((error) => {
        logger.error({ err: error }, 'Failed missing delayed-job reconciliation after Redis reconnect');
      });
      void outboxPublisher.triggerDrain('redis-reconnected');
    },
    onRedisDisconnect: () => {
      logger.warn('Worker Redis connection lost; BullMQ and OutboxPublisher awaiting recovery');
    },
    close: async () => {
      await Promise.allSettled([
        emailWorker.close(),
        slackWorker.close(),
        searchWorker.close(),
      ]);
      await outboxPublisher.stop();
      await disconnectRateLimitRedis();
      await Promise.allSettled([
        closeEmailDispatchQueue(),
        closeSlackNotificationsQueue(),
        closeSearchIndexingQueue(),
        closeElasticsearchClient(),
      ]);
      logger.info('Worker runtime shutdown complete');
    },
  };
}

export { processEmailDispatchJob, syncCampaignStatusInTx } from './email.processor';
export { reconcileMissingDelayedJobs, reconcileStaleSendingEmails } from './email.recovery';
export { createEmailDispatchWorker, type EmailDispatchWorker } from './email.worker';
export {
  createSlackNotificationWorker,
  processSlackNotificationJob,
  type SlackNotificationWorker,
} from './slack.worker';
export {
  createSearchIndexWorker,
  processSearchIndexJob,
  type SearchIndexWorker,
  type SearchIndexWorkerResult,
} from './search.worker';
