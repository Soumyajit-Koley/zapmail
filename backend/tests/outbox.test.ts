import { EmailStatus, OutboxEventStatus } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockEnqueueEmailJobsBulk = vi.fn();
const mockEnqueueSlackNotificationJob = vi.fn();
const mockEnqueueSearchIndexSyncJob = vi.fn();
vi.mock('../src/modules/queue', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/modules/queue')>();
  return {
    ...actual,
    enqueueEmailJobsBulk: (...args: unknown[]) => mockEnqueueEmailJobsBulk(...args),
    enqueueSlackRateLimitNotificationJob: (...args: unknown[]) =>
      mockEnqueueSlackNotificationJob(...args),
    enqueueSearchIndexSyncJob: (...args: unknown[]) =>
      mockEnqueueSearchIndexSyncJob(...args),
  };
});

const mockOutboxUpdate = vi.fn();
const mockOutboxCreate = vi.fn();
const mockEmailUpdateMany = vi.fn();
const mockExecuteRaw = vi.fn();
const mockPrismaExecuteRaw = vi.fn();

vi.mock('../src/database', () => ({
  prisma: {
    outboxEvent: {
      update: (...args: unknown[]) => mockOutboxUpdate(...args),
    },
    $executeRaw: (...args: unknown[]) => mockPrismaExecuteRaw(...args),
  },
  withTransaction: vi.fn(async (cb: (tx: unknown) => Promise<unknown>) =>
    cb({
      outboxEvent: { update: mockOutboxUpdate, create: mockOutboxCreate },
      emailMessage: { updateMany: mockEmailUpdateMany },
      $executeRaw: mockExecuteRaw,
    }),
  ),
}));

import { OUTBOX_EVENT_TYPES } from '../src/modules/outbox/outbox.constants';
import {
  processClaimedOutboxEvent,
  requeuePreviouslyFailedTransientEvents,
} from '../src/modules/outbox/outbox.publisher';

describe('Transactional Outbox Publisher', () => {
  const baseRow = {
    id: '77777777-7777-4777-8777-777777777777',
    tenant_id: '33333333-3333-4333-8333-333333333333',
    aggregate_type: 'EMAIL_CAMPAIGN',
    aggregate_id: '55555555-5555-4555-8555-555555555555',
    event_type: OUTBOX_EVENT_TYPES.CAMPAIGN_EMAILS_SCHEDULED,
    attempts: 0,
    max_attempts: 10,
    payload: {
      campaignId: '55555555-5555-4555-8555-555555555555',
      tenantId: '33333333-3333-4333-8333-333333333333',
      senderId: '44444444-4444-4444-8444-444444444444',
      jobs: [
        {
          emailId: '66666666-6666-4666-8666-666666666661',
          bullJobId: 'email-66666666-6666-4666-8666-666666666661',
          scheduledAt: '2026-12-01T10:00:00.000Z',
        },
      ],
    },
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockEmailUpdateMany.mockResolvedValue({ count: 1 });
    mockOutboxCreate.mockResolvedValue({ id: 'outbox-es-sync-1' });
    mockExecuteRaw.mockResolvedValue(1);
    mockPrismaExecuteRaw.mockResolvedValue(0);
  });

  it('publishes minimal delayed jobs to BullMQ and marks outbox PUBLISHED + emails QUEUED', async () => {
    mockEnqueueEmailJobsBulk.mockResolvedValueOnce(undefined);

    await processClaimedOutboxEvent(baseRow);

    expect(mockEnqueueEmailJobsBulk).toHaveBeenCalledWith([
      expect.objectContaining({
        bullJobId: 'email-66666666-6666-4666-8666-666666666661',
        payload: {
          emailId: '66666666-6666-4666-8666-666666666661',
          campaignId: baseRow.payload.campaignId,
          tenantId: baseRow.payload.tenantId,
          senderId: baseRow.payload.senderId,
          scheduledAt: '2026-12-01T10:00:00.000Z',
        },
      }),
    ]);

    expect(mockOutboxUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: baseRow.id },
        data: expect.objectContaining({ status: OutboxEventStatus.PUBLISHED }),
      }),
    );

    expect(mockEmailUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: EmailStatus.QUEUED }),
      }),
    );
  });

  it('publishes SLACK_RATE_LIMIT_NOTIFICATION outbox events to slack-notifications queue', async () => {
    mockEnqueueSlackNotificationJob.mockResolvedValueOnce('slack-rl-888');

    const slackOutboxRow = {
      id: '77777777-7777-4777-8777-777777777778',
      tenant_id: '33333333-3333-4333-8333-333333333333',
      aggregate_type: 'RATE_LIMIT_EVENT',
      aggregate_id: '88888888-8888-4888-8888-888888888888',
      event_type: OUTBOX_EVENT_TYPES.SLACK_RATE_LIMIT_NOTIFICATION,
      attempts: 0,
      max_attempts: 10,
      payload: {
        rateLimitEventId: '88888888-8888-4888-8888-888888888888',
        tenantId: '33333333-3333-4333-8333-333333333333',
        senderId: '44444444-4444-4444-8444-444444444444',
        senderEmail: 'sender@ethereal.email',
        campaignId: '55555555-5555-4555-8555-555555555555',
        emailId: '66666666-6666-4666-8666-666666666661',
        limitType: 'SENDER_HOURLY_LIMIT',
        currentCount: 200,
        limitValue: 200,
        pendingEmailCount: 37,
        windowStart: '2026-12-01T10:00:00.000Z',
        windowEnd: '2026-12-01T11:00:00.000Z',
        deferredUntil: '2026-12-01T11:00:00.050Z',
      },
    };

    await processClaimedOutboxEvent(slackOutboxRow);

    expect(mockEnqueueSlackNotificationJob).toHaveBeenCalledWith(
      expect.objectContaining({ ...slackOutboxRow.payload, pendingEmailCount: 37 }),
    );
    expect(mockOutboxUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: slackOutboxRow.id },
        data: expect.objectContaining({ status: OutboxEventStatus.PUBLISHED }),
      }),
    );
  });

  it('publishes EMAIL_SEARCH_INDEX_SYNC outbox events to search-indexing queue', async () => {
    mockEnqueueSearchIndexSyncJob.mockResolvedValueOnce('es-sync-777');

    const esOutboxRow = {
      id: '77777777-7777-4777-8777-777777777779',
      tenant_id: '33333333-3333-4333-8333-333333333333',
      aggregate_type: 'EMAIL_MESSAGE',
      aggregate_id: '66666666-6666-4666-8666-666666666661',
      event_type: OUTBOX_EVENT_TYPES.EMAIL_SEARCH_INDEX_SYNC,
      attempts: 0,
      max_attempts: 10,
      payload: {
        tenantId: '33333333-3333-4333-8333-333333333333',
        emailIds: ['66666666-6666-4666-8666-666666666661'],
      },
    };

    await processClaimedOutboxEvent(esOutboxRow);

    expect(mockEnqueueSearchIndexSyncJob).toHaveBeenCalledWith(
      esOutboxRow.id,
      { ...esOutboxRow.payload, outboxEventId: esOutboxRow.id },
    );
    expect(mockOutboxUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: esOutboxRow.id },
        data: expect.objectContaining({ status: OutboxEventStatus.PUBLISHED }),
      }),
    );
  });

  it('does not mark PUBLISHED on BullMQ failure and schedules exponential backoff retry', async () => {
    mockEnqueueEmailJobsBulk.mockRejectedValueOnce(new Error('Redis ECONNREFUSED'));

    await processClaimedOutboxEvent(baseRow);

    expect(mockEmailUpdateMany).not.toHaveBeenCalled();
    expect(mockOutboxUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: baseRow.id },
        data: expect.objectContaining({
          status: OutboxEventStatus.PENDING,
          attempts: 1,
          lastError: 'Redis ECONNREFUSED',
        }),
      }),
    );
  });

  it('keeps transient Redis publishing failures retryable beyond maxAttempts', async () => {
    mockEnqueueEmailJobsBulk.mockRejectedValueOnce(
      Object.assign(new Error('Redis ECONNREFUSED'), { code: 'ECONNREFUSED' }),
    );

    await processClaimedOutboxEvent({ ...baseRow, attempts: 9, max_attempts: 10 });

    expect(mockOutboxUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: baseRow.id },
        data: expect.objectContaining({
          status: OutboxEventStatus.PENDING,
          attempts: 10,
          lastError: 'Redis ECONNREFUSED',
        }),
      }),
    );
  });

  it('keeps the same outbox event retryable through Redis outage and publishes it after recovery', async () => {
    mockEnqueueEmailJobsBulk
      .mockRejectedValueOnce(new Error('Redis ECONNREFUSED'))
      .mockResolvedValueOnce(undefined);

    await processClaimedOutboxEvent({ ...baseRow, attempts: 9, max_attempts: 10 });

    expect(mockOutboxUpdate).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: { id: baseRow.id },
        data: expect.objectContaining({
          status: OutboxEventStatus.PENDING,
          attempts: 10,
          lastError: 'Redis ECONNREFUSED',
        }),
      }),
    );

    await processClaimedOutboxEvent({ ...baseRow, attempts: 10, max_attempts: 10 });

    expect(mockEnqueueEmailJobsBulk).toHaveBeenCalledTimes(2);
    const firstPublishedEntries = mockEnqueueEmailJobsBulk.mock.calls[0]?.[0];
    const retriedEntries = mockEnqueueEmailJobsBulk.mock.calls[1]?.[0];
    expect(retriedEntries).toEqual(firstPublishedEntries);
    expect(mockOutboxUpdate).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: { id: baseRow.id },
        data: expect.objectContaining({ status: OutboxEventStatus.PUBLISHED }),
      }),
    );
  });

  it('requeues legacy FAILED outbox events whose last error indicates transient infrastructure failure', async () => {
    mockPrismaExecuteRaw.mockResolvedValueOnce(2);

    await expect(requeuePreviouslyFailedTransientEvents()).resolves.toBe(2);
    expect(mockPrismaExecuteRaw).toHaveBeenCalledTimes(1);
  });

});
