import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  add: vi.fn(),
  close: vi.fn(),
  getJob: vi.fn(),
  on: vi.fn(),
}));

vi.mock('bullmq', () => ({
  Queue: class MockQueue {
    add = mocks.add;
    close = mocks.close;
    getJob = mocks.getJob;
    on = mocks.on;
  },
}));

import {
  buildSearchIndexBullJobId,
  enqueueSearchIndexSyncJob,
} from '../src/modules/queue/search.queue';

describe('Elasticsearch indexing BullMQ queue', () => {
  const eventId = '77777777-7777-4777-8777-777777777779';
  const payload = {
    tenantId: '33333333-3333-4333-8333-333333333333',
    emailIds: ['66666666-6666-4666-8666-666666666661'],
    outboxEventId: eventId,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getJob.mockResolvedValue(null);
    mocks.add.mockResolvedValue({ id: `es-sync-${eventId}` });
  });

  it('uses a deterministic job ID based on the outbox event', async () => {
    expect(buildSearchIndexBullJobId(eventId)).toBe(`es-sync-${eventId}`);
    await enqueueSearchIndexSyncJob(eventId, payload);
    expect(mocks.add).toHaveBeenCalledWith(
      'sync-emails-to-elasticsearch',
      payload,
      expect.objectContaining({ jobId: `es-sync-${eventId}` }),
    );
  });

  it('removes a retained failed job before re-enqueueing the same event ID', async () => {
    const remove = vi.fn().mockResolvedValue(undefined);
    mocks.getJob.mockResolvedValueOnce({
      getState: vi.fn().mockResolvedValue('failed'),
      remove,
    });

    await enqueueSearchIndexSyncJob(eventId, payload);

    expect(remove).toHaveBeenCalledTimes(1);
    expect(mocks.add).toHaveBeenCalledTimes(1);
    expect(mocks.add.mock.calls[0]?.[2]).toEqual(expect.objectContaining({ jobId: `es-sync-${eventId}` }));
  });

  it('does not create a duplicate when the deterministic job is already delayed', async () => {
    mocks.getJob.mockResolvedValueOnce({
      getState: vi.fn().mockResolvedValue('delayed'),
      remove: vi.fn(),
    });

    await expect(enqueueSearchIndexSyncJob(eventId, payload)).resolves.toBe(`es-sync-${eventId}`);
    expect(mocks.add).not.toHaveBeenCalled();
  });
});
