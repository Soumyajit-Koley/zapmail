import { Worker, type Job } from 'bullmq';
import { env } from '../../config/env';
import { logger } from '../../config/logger';
import { QUEUE_NAMES, bullmqConnectionOptions } from '../queue';
import {
  syncEmailsToElasticsearch,
  type SearchIndexJobPayload,
} from '../search';

export interface SearchIndexWorkerResult {
  indexedCount: number;
  skippedVersionConflicts: number;
  missingInDbCount: number;
}

export type SearchIndexWorker = Worker<
  SearchIndexJobPayload,
  SearchIndexWorkerResult,
  string
>;

export async function processSearchIndexJob(
  job: Job<SearchIndexJobPayload, SearchIndexWorkerResult, string>,
): Promise<SearchIndexWorkerResult> {
  const result = await syncEmailsToElasticsearch({
    tenantId: job.data.tenantId,
    emailIds: job.data.emailIds,
  });

  logger.debug(
    {
      jobId: job.id,
      tenantId: job.data.tenantId,
      requestedCount: job.data.emailIds.length,
      ...result,
    },
    'Synchronized email records to Elasticsearch',
  );

  return result;
}

export function createSearchIndexWorker(): SearchIndexWorker {
  const worker = new Worker<SearchIndexJobPayload, SearchIndexWorkerResult, string>(
    QUEUE_NAMES.SEARCH_INDEXING,
    async (job) => processSearchIndexJob(job),
    {
      connection: bullmqConnectionOptions,
      prefix: env.BULLMQ_PREFIX,
      concurrency: env.SEARCH_INDEX_CONCURRENCY,
      lockDuration: 30_000,
      autorun: true,
    },
  );

  worker.on('ready', () => {
    logger.info(
      {
        queue: QUEUE_NAMES.SEARCH_INDEXING,
        concurrency: env.SEARCH_INDEX_CONCURRENCY,
        workerId: env.WORKER_ID,
      },
      'BullMQ Elasticsearch indexing worker ready',
    );
  });

  worker.on('failed', (job, error) => {
    logger.error(
      {
        err: error,
        jobId: job?.id,
        tenantId: job?.data?.tenantId,
        emailCount: job?.data?.emailIds?.length,
        attemptsMade: job?.attemptsMade,
      },
      'Elasticsearch indexing job failed; BullMQ will retry if attempts remain',
    );
  });

  worker.on('error', (error) => {
    logger.error(
      { err: error, queue: QUEUE_NAMES.SEARCH_INDEXING, workerId: env.WORKER_ID },
      'BullMQ search indexing worker error',
    );
  });

  return worker;
}
