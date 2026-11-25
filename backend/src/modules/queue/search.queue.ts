import { Queue, type JobsOptions } from 'bullmq';
import { env } from '../../config/env';
import { logger } from '../../config/logger';
import type { SearchIndexJobPayload } from '../search/search.types';
import { QUEUE_NAMES, bullmqConnectionOptions } from './bullmq.connection';

export const SEARCH_INDEX_SYNC_JOB_NAME = 'sync-emails-to-elasticsearch';

export function buildSearchIndexBullJobId(outboxEventId: string): string {
  return `es-sync-${outboxEventId}`;
}

const DEFAULT_SEARCH_JOB_OPTIONS: JobsOptions = {
  attempts: env.SEARCH_INDEX_MAX_ATTEMPTS,
  backoff: {
    type: 'exponential',
    delay: env.SEARCH_INDEX_RETRY_DELAY_MS,
  },
  removeOnComplete: {
    age: 24 * 60 * 60,
    count: 5_000,
  },
  removeOnFail: false,
};

export const searchIndexingQueue = new Queue<SearchIndexJobPayload, void, string>(
  QUEUE_NAMES.SEARCH_INDEXING,
  {
    connection: bullmqConnectionOptions,
    prefix: env.BULLMQ_PREFIX,
    defaultJobOptions: DEFAULT_SEARCH_JOB_OPTIONS,
  },
);

searchIndexingQueue.on('error', (error) => {
  logger.error(
    { err: error, queue: QUEUE_NAMES.SEARCH_INDEXING },
    'BullMQ search indexing queue error',
  );
});

export async function enqueueSearchIndexSyncJob(
  outboxEventId: string,
  payload: SearchIndexJobPayload,
): Promise<string> {
  const jobId = buildSearchIndexBullJobId(outboxEventId);
  await searchIndexingQueue.add(SEARCH_INDEX_SYNC_JOB_NAME, payload, {
    ...DEFAULT_SEARCH_JOB_OPTIONS,
    jobId,
  });
  return jobId;
}

export async function closeSearchIndexingQueue(): Promise<void> {
  await searchIndexingQueue.close();
  logger.info(
    { queue: QUEUE_NAMES.SEARCH_INDEXING },
    'BullMQ search indexing queue closed',
  );
}
