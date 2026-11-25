import { EmailStatus } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockGetJob = vi.fn();
const mockEnqueueEmailJobsBulk = vi.fn();

vi.mock('../src/modules/queue', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/modules/queue')>();
  return {
    ...actual,
    emailDispatchQueue: {
      getJob: (...args: unknown[]) => mockGetJob(...args),
    },
    enqueueEmailJobsBulk: (...args: unknown[]) => mockEnqueueEmailJobsBulk(...args),
  };
});

const prismaEmailMock = {
  findMany: vi.fn(),
  updateMany: vi.fn(),
};

const txMock = {
  emailMessage: {
    findMany: vi.fn(),
    updateMany: vi.fn(),
    groupBy: vi.fn().mockResolvedValue([]),
  },
  emailAttempt: {
    updateMany: vi.fn(),
  },
  emailCampaign: {
    updateMany: vi.fn(),
  },
  outboxEvent: {
    create: vi.fn().mockResolvedValue({ id: 'outbox-rec-1' }),
  },
  $executeRaw: vi.fn().mockResolvedValue(1),
};

vi.mock('../src/database', () => ({
  prisma: { emailMessage: prismaEmailMock },
  withTransaction: vi.fn(async (cb: (tx: typeof txMock) => Promise<unknown>) => cb(txMock)),
  withTransactionAdvisoryLock: vi.fn(
    async (_ns: number, _key: number, cb: (tx: typeof txMock) => Promise<unknown>) => ({
      acquired: true,
      result: await cb(txMock),
    }),
  ),
}));

import {
  computeEffectiveDelayMs,
  computeRecipientScheduledAt,
} from '../src/modules/campaigns/campaign.service';
import {
  reconcileMissingDelayedJobs,
  reconcileStaleSendingEmails,
} from '../src/modules/workers/email.recovery';

describe('Reliability Audit — Restart Recovery & Future Scheduling Contracts', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('TEST 1 (Future Email): computes strictly future delayed timestamps respecting MIN_DELAY_BETWEEN_SENDS_MS', () => {
    const futureStart = new Date(Date.now() + 10 * 60 * 1000);
    const effectiveDelay = computeEffectiveDelayMs(500);
    expect(effectiveDelay).toBeGreaterThanOrEqual(2000);

    const t0 = computeRecipientScheduledAt(futureStart, 0, effectiveDelay);
    const t1 = computeRecipientScheduledAt(futureStart, 1, effectiveDelay);
    expect(t0.getTime()).toBeGreaterThan(Date.now());
    expect(t1.getTime() - t0.getTime()).toBe(effectiveDelay);
  });

  it('TEST 2 (Server/Redis Restart Recovery): re-enqueues missing BullMQ delayed jobs from PostgreSQL without duplicating existing jobs', async () => {
    const futureDate = new Date(Date.now() + 300_000);

    prismaEmailMock.findMany.mockResolvedValueOnce([
      {
        id: '66666666-6666-4666-8666-666666666661',
        tenantId: '33333333-3333-4333-8333-333333333333',
        campaignId: '55555555-5555-4555-8555-555555555555',
        senderId: '44444444-4444-4444-8444-444444444444',
        status: EmailStatus.QUEUED,
        scheduledAt: futureDate,
        bullJobId: 'email-66666666-6666-4666-8666-666666666661',
      },
      {
        id: '66666666-6666-4666-8666-666666666662',
        tenantId: '33333333-3333-4333-8333-333333333333',
        campaignId: '55555555-5555-4555-8555-555555555555',
        senderId: '44444444-4444-4444-8444-444444444444',
        status: EmailStatus.QUEUED,
        scheduledAt: futureDate,
        bullJobId: 'email-66666666-6666-4666-8666-666666666662',
      },
    ]);

    // Job 1 survived in Redis; Job 2 is missing and must be recovered from PostgreSQL
    mockGetJob
      .mockResolvedValueOnce({ id: 'email-66666666-6666-4666-8666-666666666661' })
      .mockResolvedValueOnce(null);
    mockEnqueueEmailJobsBulk.mockResolvedValueOnce(undefined);

    const res = await reconcileMissingDelayedJobs('worker-startup');

    expect(res).toEqual({
      lockAcquired: true,
      scannedCount: 2,
      requeuedCount: 1,
    });

    expect(mockEnqueueEmailJobsBulk).toHaveBeenCalledWith([
      expect.objectContaining({
        bullJobId: 'email-66666666-6666-4666-8666-666666666662',
        scheduledAtMs: futureDate.getTime(),
      }),
    ]);
  });

  it('TEST 10 (Worker Crash Ambiguity Recovery): reconciles stale SENDING records to DELIVERY_UNKNOWN without resending', async () => {
    txMock.emailMessage.findMany.mockResolvedValueOnce([
      {
        id: '66666666-6666-4666-8666-666666666669',
        tenantId: '33333333-3333-4333-8333-333333333333',
        campaignId: '55555555-5555-4555-8555-555555555555',
        lockedByWorkerId: 'crashed-worker-1',
        lockedAt: new Date(Date.now() - 10 * 60 * 1000),
      },
    ]);

    const res = await reconcileStaleSendingEmails('worker-startup');

    expect(res).toEqual({ lockAcquired: true, reconciledCount: 1 });
    expect(mockEnqueueEmailJobsBulk).not.toHaveBeenCalled();
    expect(txMock.emailMessage.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: EmailStatus.DELIVERY_UNKNOWN }),
      }),
    );
  });
});
