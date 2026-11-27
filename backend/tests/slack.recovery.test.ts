import { SlackNotificationStatus } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockRateLimitFindMany = vi.fn();
const mockRateLimitUpdateMany = vi.fn();
const mockOutboxFindFirst = vi.fn();
const mockQueueGetJob = vi.fn();
const mockEnqueueSlackNotification = vi.fn();

vi.mock('../src/database', () => ({
  prisma: {
    rateLimitEvent: {
      findMany: (...args: unknown[]) => mockRateLimitFindMany(...args),
      updateMany: (...args: unknown[]) => mockRateLimitUpdateMany(...args),
    },
    outboxEvent: {
      findFirst: (...args: unknown[]) => mockOutboxFindFirst(...args),
    },
  },
}));

vi.mock('../src/modules/queue', () => ({
  buildSlackRateLimitBullJobId: (id: string) => `slack-rl-${id}`,
  enqueueSlackRateLimitNotificationJob: (...args: unknown[]) =>
    mockEnqueueSlackNotification(...args),
  slackNotificationsQueue: {
    getJob: (...args: unknown[]) => mockQueueGetJob(...args),
  },
}));

import { reconcileSlackNotificationJobs } from '../src/modules/workers/slack.recovery';

const rateLimitEventId = '88888888-8888-4888-8888-888888888888';
const tenantId = '33333333-3333-4333-8333-333333333333';
const payload = {
  rateLimitEventId,
  tenantId,
  senderId: '44444444-4444-4444-8444-444444444444',
  senderEmail: 'sender@example.com',
  campaignId: '55555555-5555-4555-8555-555555555555',
  emailId: '66666666-6666-4666-8666-666666666661',
  limitType: 'SENDER_HOURLY_LIMIT',
  currentCount: 200,
  limitValue: 200,
  pendingEmailCount: 37,
  windowStart: '2026-12-01T10:00:00.000Z',
  windowEnd: '2026-12-01T11:00:00.000Z',
  deferredUntil: '2026-12-01T11:00:00.000Z',
};

describe('Slack notification queue recovery', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRateLimitFindMany.mockResolvedValue([]);
    mockRateLimitUpdateMany.mockResolvedValue({ count: 1 });
    mockOutboxFindFirst.mockResolvedValue({ payload });
    mockQueueGetJob.mockResolvedValue(null);
    mockEnqueueSlackNotification.mockResolvedValue(`slack-rl-${rateLimitEventId}`);
  });

  it('reconstructs a missing published Slack job from its transactional outbox payload', async () => {
    mockRateLimitFindMany.mockResolvedValueOnce([
      {
        id: rateLimitEventId,
        tenantId,
        slackNotificationStatus: SlackNotificationStatus.PENDING,
        slackDeliveryClaimToken: null,
        slackDeliveryLeaseUntil: null,
        slackDeliveryStartedAt: null,
      },
    ]);

    const result = await reconcileSlackNotificationJobs('test-redis-reset');

    expect(result.enqueued).toBe(1);
    expect(mockOutboxFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ aggregateId: rateLimitEventId }),
      }),
    );
    expect(mockEnqueueSlackNotification).toHaveBeenCalledWith(
      expect.objectContaining({ pendingEmailCount: 37, rateLimitEventId }),
    );
  });

  it('defaults pendingEmailCount for older outbox payloads', async () => {
    const { pendingEmailCount: _ignored, ...legacyPayload } = payload;
    mockOutboxFindFirst.mockResolvedValueOnce({ payload: legacyPayload });
    mockRateLimitFindMany.mockResolvedValueOnce([
      {
        id: rateLimitEventId,
        tenantId,
        slackNotificationStatus: SlackNotificationStatus.PENDING,
        slackDeliveryClaimToken: null,
        slackDeliveryLeaseUntil: null,
        slackDeliveryStartedAt: null,
      },
    ]);

    await reconcileSlackNotificationJobs('legacy-outbox');

    expect(mockEnqueueSlackNotification).toHaveBeenCalledWith(
      expect.objectContaining({ pendingEmailCount: 0 }),
    );
  });

  it('marks a PENDING event with a prior webhook-start marker UNKNOWN instead of re-enqueueing', async () => {
    mockRateLimitFindMany.mockResolvedValueOnce([
      {
        id: rateLimitEventId,
        tenantId,
        slackNotificationStatus: SlackNotificationStatus.PENDING,
        slackDeliveryClaimToken: null,
        slackDeliveryLeaseUntil: null,
        slackDeliveryStartedAt: new Date(),
      },
    ]);

    const result = await reconcileSlackNotificationJobs('stale-pending-dispatch-marker');

    expect(result.markedUnknown).toBe(1);
    expect(mockOutboxFindFirst).not.toHaveBeenCalled();
    expect(mockEnqueueSlackNotification).not.toHaveBeenCalled();
  });

  it('marks an expired post-dispatch claim UNKNOWN instead of recreating its job', async () => {
    mockRateLimitFindMany.mockResolvedValueOnce([
      {
        id: rateLimitEventId,
        tenantId,
        slackNotificationStatus: SlackNotificationStatus.SENDING,
        slackDeliveryClaimToken: 'expired-claim',
        slackDeliveryLeaseUntil: new Date(Date.now() - 60_000),
        slackDeliveryStartedAt: new Date(Date.now() - 70_000),
      },
    ]);

    const result = await reconcileSlackNotificationJobs('worker-restart');

    expect(result.markedUnknown).toBe(1);
    expect(mockRateLimitUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          slackNotificationStatus: SlackNotificationStatus.UNKNOWN,
        }),
      }),
    );
    expect(mockOutboxFindFirst).not.toHaveBeenCalled();
    expect(mockEnqueueSlackNotification).not.toHaveBeenCalled();
  });

  it('marks a post-dispatch claim UNKNOWN when Redis lost the job even before the lease expires', async () => {
    mockRateLimitFindMany.mockResolvedValueOnce([
      {
        id: rateLimitEventId,
        tenantId,
        slackNotificationStatus: SlackNotificationStatus.SENDING,
        slackDeliveryClaimToken: 'dispatching-claim',
        slackDeliveryLeaseUntil: new Date(Date.now() + 60_000),
        slackDeliveryStartedAt: new Date(),
      },
    ]);
    mockQueueGetJob.mockResolvedValueOnce(null);

    const result = await reconcileSlackNotificationJobs('redis-data-loss');

    expect(result.markedUnknown).toBe(1);
    expect(mockRateLimitUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ slackNotificationStatus: SlackNotificationStatus.UNKNOWN }),
      }),
    );
    expect(mockEnqueueSlackNotification).not.toHaveBeenCalled();
  });

  it('reclaims an expired pre-dispatch claim and replaces a failed BullMQ job', async () => {
    mockRateLimitFindMany.mockResolvedValueOnce([
      {
        id: rateLimitEventId,
        tenantId,
        slackNotificationStatus: SlackNotificationStatus.SENDING,
        slackDeliveryClaimToken: 'expired-claim',
        slackDeliveryLeaseUntil: new Date(Date.now() - 60_000),
        slackDeliveryStartedAt: null,
      },
    ]);
    const remove = vi.fn().mockResolvedValue(undefined);
    mockQueueGetJob.mockResolvedValueOnce({
      getState: vi.fn().mockResolvedValue('failed'),
      remove,
    });

    const result = await reconcileSlackNotificationJobs('worker-restart');

    expect(result.enqueued).toBe(1);
    expect(remove).toHaveBeenCalledTimes(1);
    expect(mockRateLimitUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          slackNotificationStatus: SlackNotificationStatus.PENDING,
          slackDeliveryClaimToken: null,
        }),
      }),
    );
    expect(mockEnqueueSlackNotification).toHaveBeenCalledTimes(1);
  });

  it('preserves an active BullMQ job and never creates a duplicate', async () => {
    mockRateLimitFindMany.mockResolvedValueOnce([
      {
        id: rateLimitEventId,
        tenantId,
        slackNotificationStatus: SlackNotificationStatus.PENDING,
        slackDeliveryClaimToken: null,
        slackDeliveryLeaseUntil: null,
        slackDeliveryStartedAt: null,
      },
    ]);
    mockQueueGetJob.mockResolvedValueOnce({ getState: vi.fn().mockResolvedValue('active') });

    const result = await reconcileSlackNotificationJobs('worker-startup');

    expect(result.preserved).toBe(1);
    expect(mockEnqueueSlackNotification).not.toHaveBeenCalled();
  });

  it('marks an already-completed queue job UNKNOWN when the database still says PENDING', async () => {
    mockRateLimitFindMany.mockResolvedValueOnce([
      {
        id: rateLimitEventId,
        tenantId,
        slackNotificationStatus: SlackNotificationStatus.PENDING,
        slackDeliveryClaimToken: null,
        slackDeliveryLeaseUntil: null,
        slackDeliveryStartedAt: null,
      },
    ]);
    mockQueueGetJob.mockResolvedValueOnce({ getState: vi.fn().mockResolvedValue('completed') });

    const result = await reconcileSlackNotificationJobs('worker-startup');

    expect(result.markedUnknown).toBe(1);
    expect(mockEnqueueSlackNotification).not.toHaveBeenCalled();
    expect(mockRateLimitUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ slackNotificationStatus: SlackNotificationStatus.UNKNOWN }),
      }),
    );
  });
});
