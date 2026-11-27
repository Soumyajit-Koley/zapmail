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
import {
  createEmailDispatchWorker,
  type EmailDispatchWorker,
} from './email.worker';
import { createSearchIndexWorker, type SearchIndexWorker } from './search.worker';
import { reconcileFailedSearchIndexJobs } from './search.recovery';
import { reconcileSlackNotificationJobs } from './slack.recovery';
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
  await reconcileFailedSearchIndexJobs('worker-startup').catch((error) => {
    logger.error({ err: error }, 'Elasticsearch failed-job reconciliation failed during startup');
  });
  await outboxPublisher.triggerDrain('search-index-startup-recovery');
  await reconcileSlackNotificationJobs('worker-startup').catch((error) => {
    logger.error({ err: error }, 'Slack notification queue reconciliation failed during startup');
  });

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
      // Run the two recovery passes sequentially: stale SENDING emails without an
      // SMTP-start marker become QUEUED and must be visible to the queue reconstruction
      // pass in this same reconnect cycle.
      void (async () => {
        await reconcileStaleSendingEmails('redis-reconnected');
        await reconcileMissingDelayedJobs('redis-reconnected');
        await reconcileFailedSearchIndexJobs('redis-reconnected');
        await outboxPublisher.triggerDrain('redis-reconnected');
        await reconcileSlackNotificationJobs('redis-reconnected');
      })().catch((error) => {
        logger.error(
          { err: error },
          'Failed sequential email/outbox recovery after Redis reconnect',
        );
      });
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
export {
  createEmailDispatchWorker,
  EMAIL_WORKER_INSTANCE_ID,
  buildEmailWorkerInstanceId,
  type EmailDispatchWorker,
} from './email.worker';
export { reconcileSlackNotificationJobs } from './slack.recovery';
export { reconcileFailedSearchIndexJobs } from './search.recovery';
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
