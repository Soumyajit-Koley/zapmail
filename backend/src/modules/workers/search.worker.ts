import { UnrecoverableError, Worker, type Job } from 'bullmq';
import { env } from '../../config/env';
import { logger } from '../../config/logger';
import { QUEUE_NAMES, bullmqConnectionOptions } from '../queue';
import {
  markSearchIndexEventPermanentlyFailed,
  rescheduleExhaustedSearchIndexEvent,
  resolveSearchOutboxEventId,
} from './search.recovery';
import {
  ElasticsearchBulkIndexError,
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

function isPermanentElasticsearchError(error: unknown): boolean {
  if (error instanceof ElasticsearchBulkIndexError) {
    return !error.retryable;
  }

  if (typeof error !== 'object' || error === null) return false;
  const candidate = error as { statusCode?: unknown; meta?: { statusCode?: unknown } };
  const status =
    typeof candidate.statusCode === 'number'
      ? candidate.statusCode
      : typeof candidate.meta?.statusCode === 'number'
        ? candidate.meta.statusCode
        : undefined;

  return Boolean(
    status !== undefined &&
      status >= 400 &&
      status < 500 &&
      ![408, 409, 429].includes(status),
  );
}

export async function processSearchIndexJob(
  job: Job<SearchIndexJobPayload, SearchIndexWorkerResult, string>,
): Promise<SearchIndexWorkerResult> {
  try {
    const result = await syncEmailsToElasticsearch({
      tenantId: job.data.tenantId,
      emailIds: job.data.emailIds,
    });

    logger.debug(
      {
        jobId: job.id,
        outboxEventId: job.data.outboxEventId,
        tenantId: job.data.tenantId,
        requestedCount: job.data.emailIds.length,
        ...result,
      },
      'Synchronized email records to Elasticsearch',
    );

    return result;
  } catch (error) {
    const outboxEventId = resolveSearchOutboxEventId(job);
    if (outboxEventId && isPermanentElasticsearchError(error)) {
      const reason = error instanceof Error ? error.message : 'Permanent Elasticsearch indexing error';
      await markSearchIndexEventPermanentlyFailed(outboxEventId, reason);
      throw new UnrecoverableError(reason);
    }
    throw error;
  }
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
        outboxEventId: job?.data?.outboxEventId,
        tenantId: job?.data?.tenantId,
        emailCount: job?.data?.emailIds?.length,
        attemptsMade: job?.attemptsMade,
      },
      'Elasticsearch indexing job failed; BullMQ will retry if attempts remain',
    );

    if (!job) return;
    const outboxEventId = resolveSearchOutboxEventId(job);
    if (!outboxEventId) return;
    const maxAttempts = job.opts.attempts ?? env.SEARCH_INDEX_MAX_ATTEMPTS;
    if (job.attemptsMade < maxAttempts) return;

    void rescheduleExhaustedSearchIndexEvent(
      outboxEventId,
      `BullMQ search job ${job.id ?? 'unknown'} exhausted ${maxAttempts} attempts: ${error.message}`,
    ).catch((recoveryError) => {
      logger.error(
        { err: recoveryError, outboxEventId, jobId: job.id },
        'Failed to return exhausted Elasticsearch job to the durable outbox',
      );
    });
  });

  worker.on('error', (error) => {
    logger.error(
      { err: error, queue: QUEUE_NAMES.SEARCH_INDEXING, workerId: env.WORKER_ID },
      'BullMQ search indexing worker error',
    );
  });

  return worker;
}
