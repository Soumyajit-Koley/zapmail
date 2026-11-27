import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockAddBulk } = vi.hoisted(() => ({ mockAddBulk: vi.fn() }));

vi.mock('bullmq', () => ({
  Queue: class MockQueue {
    on() {
      return this;
    }

    addBulk(jobs: unknown[]) {
      return mockAddBulk(jobs);
    }

    close() {
      return Promise.resolve();
    }
  },
}));

import {
  buildEmailBullJobId,
  calculateEmailJobDelayMs,
  enqueueEmailJobsBulk,
} from '../src/modules/queue/email.queue';

describe('BullMQ email dispatch queue', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAddBulk.mockResolvedValue([]);
  });

  it('uses deterministic job IDs and calculates delay from the persisted scheduledAt timestamp', async () => {
    const now = Date.now();
    const emailId = '66666666-6666-4666-8666-666666666661';

    expect(buildEmailBullJobId(emailId)).toBe(`email-${emailId}`);
    await enqueueEmailJobsBulk([
      {
        bullJobId: buildEmailBullJobId(emailId),
        scheduledAtMs: now + 60_000,
        payload: {
          emailId,
          campaignId: '55555555-5555-4555-8555-555555555555',
          tenantId: '33333333-3333-4333-8333-333333333333',
          senderId: '44444444-4444-4444-8444-444444444444',
          scheduledAt: new Date(now + 60_000).toISOString(),
        },
      },
    ]);

    const jobs = mockAddBulk.mock.calls[0]?.[0] as Array<{
      data: Record<string, unknown>;
      opts: { jobId: string; delay: number };
    }>;
    expect(jobs).toHaveLength(1);
    expect(jobs[0].opts.jobId).toBe(`email-${emailId}`);
    expect(jobs[0].opts.delay).toBeGreaterThan(0);
    expect(jobs[0].data).toEqual({
      emailId,
      campaignId: '55555555-5555-4555-8555-555555555555',
      tenantId: '33333333-3333-4333-8333-333333333333',
      senderId: '44444444-4444-4444-8444-444444444444',
      scheduledAt: new Date(now + 60_000).toISOString(),
    });
    expect(JSON.stringify(jobs[0].data)).not.toContain('bodyHtml');
  });

  it('publishes 1,001 email jobs in bounded batches and safely supports overdue timestamps', async () => {
    const now = Date.now();
    const entries = Array.from({ length: 1_001 }, (_, index) => {
      const emailId = `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`;
      const scheduledAtMs = index === 0 ? now - 10_000 : now + 300_000;
      return {
        bullJobId: buildEmailBullJobId(emailId),
        scheduledAtMs,
        payload: {
          emailId,
          campaignId: '55555555-5555-4555-8555-555555555555',
          tenantId: '33333333-3333-4333-8333-333333333333',
          senderId: '44444444-4444-4444-8444-444444444444',
          scheduledAt: new Date(scheduledAtMs).toISOString(),
        },
      };
    });

    await enqueueEmailJobsBulk(entries);

    expect(mockAddBulk).toHaveBeenCalledTimes(3);
    expect(mockAddBulk.mock.calls.map((call) => (call[0] as unknown[]).length)).toEqual([
      500,
      500,
      1,
    ]);
    const firstBatch = mockAddBulk.mock.calls[0]?.[0] as Array<{
      opts: { delay: number };
    }>;
    expect(firstBatch[0].opts.delay).toBe(0);
  });

  it('rejects an invalid persisted timestamp instead of silently scheduling at an arbitrary time', () => {
    expect(() => calculateEmailJobDelayMs(Number.NaN, Date.now())).toThrow(
      'Email scheduledAt must be a valid timestamp',
    );
  });
});
