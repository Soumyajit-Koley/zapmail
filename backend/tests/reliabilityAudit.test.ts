import { EmailAttemptStatus, EmailStatus } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockGetJob = vi.hoisted(() => vi.fn());
const mockEnqueueEmailJobsBulk = vi.hoisted(() => vi.fn());

function makeQueueJob(state: string, id: string) {
  return {
    id,
    failedReason: state === 'failed' ? 'simulated worker infrastructure failure' : undefined,
    getState: vi.fn().mockResolvedValue(state),
    remove: vi.fn().mockResolvedValue(undefined),
  };
}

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

const prismaEmailMock = vi.hoisted(() => ({
  findMany: vi.fn(),
  updateMany: vi.fn(),
}));

const txMock = vi.hoisted(() => ({
  emailMessage: {
    findMany: vi.fn(),
    updateMany: vi.fn(),
    groupBy: vi.fn().mockResolvedValue([]),
  },
  emailAttempt: {
    findFirst: vi.fn(),
    updateMany: vi.fn(),
  },
  emailCampaign: {
    updateMany: vi.fn(),
  },
  outboxEvent: {
    create: vi.fn().mockResolvedValue({ id: 'outbox-rec-1' }),
  },
  $executeRaw: vi.fn().mockResolvedValue(1),
}));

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
import { calculateEmailJobDelayMs } from '../src/modules/queue';
import {
  reconcileMissingDelayedJobs,
  reconcileStaleSendingEmails,
} from '../src/modules/workers/email.recovery';

describe('Reliability Audit — Restart Recovery & Future Scheduling Contracts', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    txMock.emailMessage.updateMany.mockResolvedValue({ count: 1 });
    txMock.emailAttempt.findFirst.mockResolvedValue(null);
    txMock.emailAttempt.updateMany.mockResolvedValue({ count: 1 });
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

  it('calculates delay from the persisted scheduled timestamp and makes overdue jobs immediately eligible', () => {
    expect(calculateEmailJobDelayMs(15_000, 10_000)).toBe(5_000);
    expect(calculateEmailJobDelayMs(9_000, 10_000)).toBe(0);
  });

  it('recovers a recently created SCHEDULED row immediately after Redis loses its published job', async () => {
    const futureDate = new Date(Date.now() + 300_000);
    txMock.emailMessage.findMany.mockResolvedValueOnce([
      {
        id: '66666666-6666-4666-8666-666666666671',
        tenantId: '33333333-3333-4333-8333-333333333333',
        campaignId: '55555555-5555-4555-8555-555555555555',
        senderId: '44444444-4444-4444-8444-444444444444',
        status: EmailStatus.SCHEDULED,
        scheduledAt: futureDate,
        bullJobId: 'email-66666666-6666-4666-8666-666666666671',
      },
    ]);
    mockGetJob.mockResolvedValueOnce(null);
    mockEnqueueEmailJobsBulk.mockResolvedValueOnce(undefined);

    const result = await reconcileMissingDelayedJobs('worker-startup');

    expect(txMock.emailMessage.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { status: { in: [EmailStatus.SCHEDULED, EmailStatus.QUEUED] } },
      }),
    );
    expect(mockEnqueueEmailJobsBulk).toHaveBeenCalledWith([
      expect.objectContaining({
        scheduledAtMs: futureDate.getTime(),
        bullJobId: 'email-66666666-6666-4666-8666-666666666671',
      }),
    ]);
    expect(txMock.emailMessage.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ status: EmailStatus.SCHEDULED }),
        data: expect.objectContaining({ status: EmailStatus.QUEUED }),
      }),
    );
    expect(result).toEqual({ lockAcquired: true, scannedCount: 1, requeuedCount: 1 });
  });

  it('does not recreate a completed BullMQ job for an eligible database row', async () => {
    txMock.emailMessage.findMany.mockResolvedValueOnce([
      {
        id: '66666666-6666-4666-8666-666666666672',
        tenantId: '33333333-3333-4333-8333-333333333333',
        campaignId: '55555555-5555-4555-8555-555555555555',
        senderId: '44444444-4444-4444-8444-444444444444',
        status: EmailStatus.QUEUED,
        scheduledAt: new Date(Date.now() - 10_000),
        bullJobId: 'email-66666666-6666-4666-8666-666666666672',
      },
    ]);
    mockGetJob.mockResolvedValueOnce(makeQueueJob('completed', 'email-66666666-6666-4666-8666-666666666672'));

    const result = await reconcileMissingDelayedJobs('worker-startup');

    expect(mockEnqueueEmailJobsBulk).not.toHaveBeenCalled();
    expect(txMock.emailMessage.updateMany).not.toHaveBeenCalled();
    expect(result).toEqual({ lockAcquired: true, scannedCount: 1, requeuedCount: 0 });
  });

  it('recovers more than 1,000 eligible emails in bounded queue batches', async () => {
    const candidates = Array.from({ length: 1_001 }, (_, index) => {
      const suffix = String(index + 1).padStart(12, '0');
      return {
        id: `00000000-0000-4000-8000-${suffix}`,
        tenantId: '33333333-3333-4333-8333-333333333333',
        campaignId: '55555555-5555-4555-8555-555555555555',
        senderId: '44444444-4444-4444-8444-444444444444',
        status: EmailStatus.SCHEDULED,
        scheduledAt: new Date(Date.now() + 600_000),
        bullJobId: `email-00000000-0000-4000-8000-${suffix}`,
      };
    });

    txMock.emailMessage.findMany.mockImplementation(async (args: { where?: { id?: { gt?: string } } }) => {
      const cursor = args.where?.id?.gt;
      const offset = cursor ? candidates.findIndex((item) => item.id === cursor) + 1 : 0;
      return candidates.slice(offset, offset + 500);
    });
    mockGetJob.mockResolvedValue(null);
    mockEnqueueEmailJobsBulk.mockResolvedValue(undefined);

    const result = await reconcileMissingDelayedJobs('worker-startup');

    expect(result).toEqual({ lockAcquired: true, scannedCount: 1_001, requeuedCount: 1_001 });
    expect(mockEnqueueEmailJobsBulk).toHaveBeenCalledTimes(3);
    expect(mockEnqueueEmailJobsBulk.mock.calls.map((call) => (call[0] as unknown[]).length)).toEqual([
      500,
      500,
      1,
    ]);
  });

  it('TEST 2 (Server/Redis Restart Recovery): re-enqueues missing BullMQ delayed jobs from PostgreSQL without duplicating existing jobs', async () => {
    const futureDate = new Date(Date.now() + 300_000);

    txMock.emailMessage.findMany.mockResolvedValueOnce([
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
      .mockResolvedValueOnce(makeQueueJob('delayed', 'email-66666666-6666-4666-8666-666666666661'))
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

  it('recovers an eligible email whose deterministic BullMQ job is retained in failed state', async () => {
    const futureDate = new Date(Date.now() + 300_000);
    const failedJob = makeQueueJob(
      'failed',
      'email-66666666-6666-4666-8666-666666666663',
    );

    txMock.emailMessage.findMany.mockResolvedValueOnce([
      {
        id: '66666666-6666-4666-8666-666666666663',
        tenantId: '33333333-3333-4333-8333-333333333333',
        campaignId: '55555555-5555-4555-8555-555555555555',
        senderId: '44444444-4444-4444-8444-444444444444',
        status: EmailStatus.QUEUED,
        scheduledAt: futureDate,
        bullJobId: 'email-66666666-6666-4666-8666-666666666663',
      },
    ]);
    mockGetJob.mockResolvedValueOnce(failedJob);
    mockEnqueueEmailJobsBulk.mockResolvedValueOnce(undefined);

    const result = await reconcileMissingDelayedJobs('worker-startup');

    expect(failedJob.getState).toHaveBeenCalledOnce();
    expect(failedJob.remove).toHaveBeenCalledOnce();
    expect(mockEnqueueEmailJobsBulk).toHaveBeenCalledWith([
      expect.objectContaining({
        bullJobId: 'email-66666666-6666-4666-8666-666666666663',
        scheduledAtMs: futureDate.getTime(),
      }),
    ]);
    expect(result).toEqual({ lockAcquired: true, scannedCount: 1, requeuedCount: 1 });
  });

  it('does not remove or re-enqueue a non-failed existing BullMQ job', async () => {
    const futureDate = new Date(Date.now() + 300_000);
    const delayedJob = makeQueueJob('delayed', 'email-66666666-6666-4666-8666-666666666664');

    txMock.emailMessage.findMany.mockResolvedValueOnce([
      {
        id: '66666666-6666-4666-8666-666666666664',
        tenantId: '33333333-3333-4333-8333-333333333333',
        campaignId: '55555555-5555-4555-8555-555555555555',
        senderId: '44444444-4444-4444-8444-444444444444',
        status: EmailStatus.QUEUED,
        scheduledAt: futureDate,
        bullJobId: 'email-66666666-6666-4666-8666-666666666664',
      },
    ]);
    mockGetJob.mockResolvedValueOnce(delayedJob);

    const result = await reconcileMissingDelayedJobs('worker-startup');

    expect(delayedJob.remove).not.toHaveBeenCalled();
    expect(mockEnqueueEmailJobsBulk).not.toHaveBeenCalled();
    expect(result).toEqual({ lockAcquired: true, scannedCount: 1, requeuedCount: 0 });
  });

  it('paginates stale SENDING reconciliation beyond the 500-record batch size', async () => {
    const staleEmail = (index: number) => ({
      id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
      tenantId: '33333333-3333-4333-8333-333333333333',
      campaignId: '55555555-5555-4555-8555-555555555555',
      lockedByWorkerId: 'crashed-worker-1',
      lockedAt: new Date(Date.now() - 10 * 60 * 1000),
      attemptCount: 1,
      maxAttempts: 5,
    });
    const firstPage = Array.from({ length: 500 }, (_, index) => staleEmail(index + 1));
    const secondPage = [staleEmail(501)];

    txMock.emailMessage.findMany
      .mockResolvedValueOnce(firstPage)
      .mockResolvedValueOnce(secondPage);

    const result = await reconcileStaleSendingEmails('worker-startup');

    expect(result).toEqual({ lockAcquired: true, reconciledCount: 501 });
    expect(txMock.emailMessage.findMany).toHaveBeenCalledTimes(2);
    expect(txMock.emailMessage.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: { gt: firstPage[firstPage.length - 1].id },
        }),
      }),
    );
  });

  it('does not mark an attempt UNKNOWN when its email changed state before reconciliation CAS', async () => {
    txMock.emailMessage.findMany.mockResolvedValueOnce([
      {
        id: '66666666-6666-4666-8666-666666666670',
        tenantId: '33333333-3333-4333-8333-333333333333',
        campaignId: '55555555-5555-4555-8555-555555555555',
        lockedByWorkerId: 'worker-1',
        lockedAt: new Date(Date.now() - 10 * 60 * 1000),
        attemptCount: 1,
        maxAttempts: 5,
      },
    ]);
    txMock.emailMessage.updateMany.mockResolvedValueOnce({ count: 0 });

    const result = await reconcileStaleSendingEmails('worker-startup');

    expect(result).toEqual({ lockAcquired: true, reconciledCount: 0 });
    expect(txMock.emailAttempt.updateMany).not.toHaveBeenCalled();
    expect(txMock.outboxEvent.create).not.toHaveBeenCalled();
  });

  it('requeues stale SENDING records when the SMTP-start marker is absent', async () => {
    txMock.emailMessage.findMany.mockResolvedValueOnce([
      {
        id: '66666666-6666-4666-8666-666666666668',
        tenantId: '33333333-3333-4333-8333-333333333333',
        campaignId: '55555555-5555-4555-8555-555555555555',
        lockedByWorkerId: 'crashed-before-smtp',
        lockedAt: new Date(Date.now() - 10 * 60 * 1000),
        attemptCount: 1,
        maxAttempts: 5,
      },
    ]);
    txMock.emailAttempt.findFirst.mockResolvedValueOnce({
      id: 'attempt-before-smtp',
      smtpStartedAt: null,
    });

    const result = await reconcileStaleSendingEmails('worker-startup');

    expect(result).toEqual({ lockAcquired: true, reconciledCount: 1 });
    expect(txMock.emailMessage.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: EmailStatus.QUEUED }),
      }),
    );
    expect(txMock.emailAttempt.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: 'attempt-before-smtp',
          smtpStartedAt: null,
        }),
        data: expect.objectContaining({ status: EmailAttemptStatus.FAILED }),
      }),
    );
  });

  it('marks a pre-SMTP stale email FAILED when its configured attempts are exhausted', async () => {
    txMock.emailMessage.findMany.mockResolvedValueOnce([
      {
        id: '66666666-6666-4666-8666-666666666667',
        tenantId: '33333333-3333-4333-8333-333333333333',
        campaignId: '55555555-5555-4555-8555-555555555555',
        lockedByWorkerId: 'crashed-before-smtp-limit',
        lockedAt: new Date(Date.now() - 10 * 60 * 1000),
        attemptCount: 5,
        maxAttempts: 5,
      },
    ]);
    txMock.emailAttempt.findFirst.mockResolvedValueOnce({
      id: 'attempt-limit-exhausted',
      smtpStartedAt: null,
    });

    const result = await reconcileStaleSendingEmails('worker-startup');

    expect(result).toEqual({ lockAcquired: true, reconciledCount: 1 });
    expect(txMock.emailMessage.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: EmailStatus.FAILED }),
      }),
    );
    expect(mockEnqueueEmailJobsBulk).not.toHaveBeenCalled();
  });

  it('TEST 10 (Worker Crash Ambiguity Recovery): reconciles stale SENDING records to DELIVERY_UNKNOWN without resending', async () => {
    txMock.emailMessage.findMany.mockResolvedValueOnce([
      {
        id: '66666666-6666-4666-8666-666666666669',
        tenantId: '33333333-3333-4333-8333-333333333333',
        campaignId: '55555555-5555-4555-8555-555555555555',
        lockedByWorkerId: 'crashed-worker-1',
        lockedAt: new Date(Date.now() - 10 * 60 * 1000),
        attemptCount: 1,
        maxAttempts: 5,
      },
    ]);
    txMock.emailAttempt.findFirst.mockResolvedValueOnce({
      id: 'attempt-after-smtp',
      smtpStartedAt: new Date(Date.now() - 10 * 60 * 1000),
    });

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
