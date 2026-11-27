import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  syncEmails: vi.fn(),
  markPermanentlyFailed: vi.fn(),
  rescheduleExhausted: vi.fn(),
}));

vi.mock('bullmq', () => ({
  UnrecoverableError: class UnrecoverableError extends Error {
    constructor(message: string) {
      super(message);
      this.name = 'UnrecoverableError';
    }
  },
  Worker: class Worker {
    on(): void { /* worker lifecycle is not under test */ }
  },
}));

vi.mock('../src/config/env', () => ({
  env: {
    BULLMQ_PREFIX: 'test',
    SEARCH_INDEX_CONCURRENCY: 2,
    SEARCH_INDEX_MAX_ATTEMPTS: 3,
    WORKER_ID: 'search-test-worker',
  },
}));

vi.mock('../src/config/logger', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock('../src/modules/queue', () => ({
  QUEUE_NAMES: { SEARCH_INDEXING: 'search-indexing' },
  bullmqConnectionOptions: {},
}));

vi.mock('../src/modules/search', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/modules/search')>();
  return {
    ...actual,
    syncEmailsToElasticsearch: mocks.syncEmails,
  };
});

vi.mock('../src/modules/workers/search.recovery', () => ({
  markSearchIndexEventPermanentlyFailed: mocks.markPermanentlyFailed,
  rescheduleExhaustedSearchIndexEvent: mocks.rescheduleExhausted,
  resolveSearchOutboxEventId: (job: { id?: string; data?: { outboxEventId?: string } }) =>
    job.data?.outboxEventId ?? job.id?.replace(/^es-sync-/, ''),
}));

import { UnrecoverableError, type Job } from 'bullmq';
import { ElasticsearchBulkIndexError } from '../src/modules/search';
import { processSearchIndexJob } from '../src/modules/workers/search.worker';
import type { SearchIndexJobPayload } from '../src/modules/search';

describe('Elasticsearch indexing worker reliability', () => {
  const outboxEventId = '77777777-7777-4777-8777-777777777779';
  const payload: SearchIndexJobPayload = {
    tenantId: '33333333-3333-4333-8333-333333333333',
    emailIds: ['66666666-6666-4666-8666-666666666661'],
    outboxEventId,
  };
  const job = { id: `es-sync-${outboxEventId}`, data: payload } as Job<
    SearchIndexJobPayload,
    { indexedCount: number; skippedVersionConflicts: number; missingInDbCount: number },
    string
  >;

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.syncEmails.mockResolvedValue({
      indexedCount: 1,
      skippedVersionConflicts: 0,
      missingInDbCount: 0,
    });
    mocks.markPermanentlyFailed.mockResolvedValue(undefined);
  });

  it('completes a search job after successful idempotent indexing', async () => {
    await expect(processSearchIndexJob(job)).resolves.toMatchObject({ indexedCount: 1 });
    expect(mocks.syncEmails).toHaveBeenCalledWith({
      tenantId: payload.tenantId,
      emailIds: payload.emailIds,
    });
    expect(mocks.markPermanentlyFailed).not.toHaveBeenCalled();
  });

  it('propagates transient Elasticsearch errors so BullMQ can retry', async () => {
    const transient = new ElasticsearchBulkIndexError([
      { id: payload.emailIds[0], status: 429, reason: 'temporarily overloaded' },
    ]);
    mocks.syncEmails.mockRejectedValueOnce(transient);

    await expect(processSearchIndexJob(job)).rejects.toBe(transient);
    expect(mocks.markPermanentlyFailed).not.toHaveBeenCalled();
  });

  it('marks permanently failing indexing events terminal and throws UnrecoverableError', async () => {
    mocks.syncEmails.mockRejectedValueOnce(
      new ElasticsearchBulkIndexError([
        { id: payload.emailIds[0], status: 400, reason: 'mapping rejected document' },
      ]),
    );

    await expect(processSearchIndexJob(job)).rejects.toBeInstanceOf(UnrecoverableError);
    expect(mocks.markPermanentlyFailed).toHaveBeenCalledWith(
      outboxEventId,
      expect.stringContaining('mapping rejected document'),
    );
  });
});
