import { OutboxEventStatus } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockFindUnique = vi.fn();
const mockUpdateMany = vi.fn();
const mockExecuteRaw = vi.fn();
const mockGetFailed = vi.fn();

const tx = {
  outboxEvent: {
    findUnique: (...args: unknown[]) => mockFindUnique(...args),
    updateMany: (...args: unknown[]) => mockUpdateMany(...args),
  },
  $executeRaw: (...args: unknown[]) => mockExecuteRaw(...args),
};

vi.mock('../src/database', () => ({
  prisma: {
    outboxEvent: {
      updateMany: (...args: unknown[]) => mockUpdateMany(...args),
    },
  },
  withTransaction: async (callback: (client: unknown) => Promise<unknown>) => callback(tx),
}));

vi.mock('../src/modules/queue/search.queue', () => ({
  searchIndexingQueue: {
    getFailed: (...args: unknown[]) => mockGetFailed(...args),
  },
}));

import {
  markSearchIndexEventPermanentlyFailed,
  reconcileFailedSearchIndexJobs,
  rescheduleExhaustedSearchIndexEvent,
  resolveSearchOutboxEventId,
} from '../src/modules/workers/search.recovery';

describe('Elasticsearch outbox retry and recovery', () => {
  const outboxEventId = '77777777-7777-4777-8777-777777777779';

  beforeEach(() => {
    vi.clearAllMocks();
    mockFindUnique.mockResolvedValue({
      id: outboxEventId,
      eventType: 'EMAIL_SEARCH_INDEX_SYNC',
      status: OutboxEventStatus.PUBLISHED,
      processingAttempts: 0,
      maxAttempts: 10,
    });
    mockUpdateMany.mockResolvedValue({ count: 1 });
    mockExecuteRaw.mockResolvedValue(1);
    mockGetFailed.mockResolvedValue([]);
  });

  it('resolves the outbox event ID from legacy deterministic job IDs', () => {
    expect(resolveSearchOutboxEventId({ id: `es-sync-${outboxEventId}`, data: { tenantId: 'tenant', emailIds: [] } })).toBe(outboxEventId);
    expect(resolveSearchOutboxEventId({ id: 'unrelated-job', data: { tenantId: 'tenant', emailIds: [] } })).toBeUndefined();
  });

  it('returns an exhausted indexing event to PENDING and notifies the outbox publisher', async () => {
    await expect(
      rescheduleExhaustedSearchIndexEvent(outboxEventId, 'Elasticsearch temporarily unavailable'),
    ).resolves.toBe(true);

    expect(mockUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: outboxEventId,
          status: OutboxEventStatus.PUBLISHED,
          processingAttempts: 0,
        }),
        data: expect.objectContaining({
          status: OutboxEventStatus.PENDING,
          processingAttempts: { increment: 1 },
          lastError: 'Elasticsearch temporarily unavailable',
        }),
      }),
    );
    expect(mockExecuteRaw).toHaveBeenCalledTimes(1);
  });

  it('marks the event FAILED after the durable indexing retry budget is exhausted', async () => {
    mockFindUnique.mockResolvedValueOnce({
      id: outboxEventId,
      eventType: 'EMAIL_SEARCH_INDEX_SYNC',
      status: OutboxEventStatus.PUBLISHED,
      processingAttempts: 9,
      maxAttempts: 10,
    });

    await expect(
      rescheduleExhaustedSearchIndexEvent(outboxEventId, 'retry budget exhausted'),
    ).resolves.toBe(true);

    expect(mockUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: OutboxEventStatus.FAILED }),
      }),
    );
    expect(mockExecuteRaw).not.toHaveBeenCalled();
  });

  it('does not requeue an outbox event which is no longer PUBLISHED', async () => {
    mockFindUnique.mockResolvedValueOnce({
      id: outboxEventId,
      eventType: 'EMAIL_SEARCH_INDEX_SYNC',
      status: OutboxEventStatus.PENDING,
      processingAttempts: 0,
      maxAttempts: 10,
    });

    await expect(
      rescheduleExhaustedSearchIndexEvent(outboxEventId, 'stale failed job'),
    ).resolves.toBe(false);
    expect(mockUpdateMany).not.toHaveBeenCalled();
  });

  it('reconciles failed BullMQ jobs left behind by a worker crash', async () => {
    mockGetFailed.mockResolvedValueOnce([
      {
        id: `es-sync-${outboxEventId}`,
        data: { outboxEventId },
        failedReason: 'worker stopped unexpectedly',
      },
    ]);

    await expect(reconcileFailedSearchIndexJobs('worker-startup')).resolves.toBe(1);
    expect(mockGetFailed).toHaveBeenCalledWith(0, 499);
    expect(mockFindUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: outboxEventId } }),
    );
  });

  it('marks permanent indexing errors terminal without queue retry', async () => {
    await markSearchIndexEventPermanentlyFailed(outboxEventId, 'mapper_parsing_exception');
    expect(mockUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: outboxEventId,
          status: OutboxEventStatus.PUBLISHED,
        }),
        data: expect.objectContaining({
          status: OutboxEventStatus.FAILED,
          lastError: 'mapper_parsing_exception',
        }),
      }),
    );
  });
});
