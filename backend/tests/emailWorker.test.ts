import { EmailAttemptStatus, EmailStatus, SenderStatus } from '@prisma/client';
import { DelayedError, UnrecoverableError, type Job } from 'bullmq';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { EmailDispatchJobPayload } from '../src/modules/queue';

const {
  mockSendMail,
  mockGetTestMessageUrl,
  mockGetDecryptedSender,
  mockGetOrCreateTransport,
  mockMarkSenderAuthError,
  mockReserveEmailSendSlot,
  mockCommitEmailSendSlot,
  mockReleaseEmailSendSlot,
  mockRecordRateLimitEvent,
  mockRollbackRateLimitNotification,
  prismaEmailMock,
  txMock,
} = vi.hoisted(() => {
  const mockSendMail = vi.fn();
  const prismaEmailMock = {
    findUnique: vi.fn(),
    updateMany: vi.fn(),
  };
  const txMock = {
    emailMessage: {
      findUnique: vi.fn(),
      updateMany: vi.fn(),
      update: vi.fn(),
      groupBy: vi.fn(),
    },
    emailAttempt: {
      findFirst: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    emailCampaign: {
      updateMany: vi.fn(),
    },
    emailAttachment: {
      findMany: vi.fn(),
    },
    outboxEvent: {
      create: vi.fn().mockResolvedValue({ id: 'outbox-es-1' }),
    },
    $executeRaw: vi.fn().mockResolvedValue(1),
  };

  return {
    mockSendMail,
    mockGetTestMessageUrl: vi.fn(),
    mockGetDecryptedSender: vi.fn(),
    mockGetOrCreateTransport: vi.fn((_config?: unknown) => ({ sendMail: mockSendMail })),
    mockMarkSenderAuthError: vi.fn(),
    mockReserveEmailSendSlot: vi.fn(),
    mockCommitEmailSendSlot: vi.fn(),
    mockReleaseEmailSendSlot: vi.fn(),
    mockRecordRateLimitEvent: vi.fn(),
    mockRollbackRateLimitNotification: vi.fn(),
    prismaEmailMock,
    txMock,
  };
});

vi.mock('nodemailer', () => ({
  default: {
    getTestMessageUrl: (...args: unknown[]) => mockGetTestMessageUrl(...args),
  },
}));

vi.mock('../src/modules/senders', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/modules/senders')>();
  return {
    ...actual,
    getDecryptedSenderSmtpConfig: (...args: unknown[]) => mockGetDecryptedSender(...args),
    markSenderAuthError: (...args: unknown[]) => mockMarkSenderAuthError(...args),
    senderTransportPool: {
      getOrCreate: (...args: unknown[]) => mockGetOrCreateTransport(...args),
      evict: vi.fn(),
      closeAll: vi.fn(),
    },
  };
});

vi.mock('../src/modules/rate-limit', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/modules/rate-limit')>();
  return {
    ...actual,
    reserveEmailSendSlot: (...args: unknown[]) => mockReserveEmailSendSlot(...args),
    commitEmailSendSlot: (...args: unknown[]) => mockCommitEmailSendSlot(...args),
    releaseEmailSendSlot: (...args: unknown[]) => mockReleaseEmailSendSlot(...args),
    recordRateLimitQuotaReachedEvent: (...args: unknown[]) => mockRecordRateLimitEvent(...args),
    rollbackRateLimitNotificationClaim: (...args: unknown[]) => mockRollbackRateLimitNotification(...args),
  };
});

vi.mock('../src/database', () => ({
  prisma: { emailMessage: prismaEmailMock },
  withTenantTransaction: vi.fn(
    async (_tenantId: string, cb: (tx: typeof txMock) => Promise<unknown>) => cb(txMock),
  ),
}));

import { SmtpDeliveryError } from '../src/modules/senders';
import { buildEmailWorkerInstanceId } from '../src/modules/workers/email.worker';
import {
  processEmailDispatchJob,
  type EmailWorkerJobResult,
} from '../src/modules/workers/email.processor';

function buildFakeJob(
  overrides?: Partial<Job<EmailDispatchJobPayload, EmailWorkerJobResult, string>>,
): Job<EmailDispatchJobPayload, EmailWorkerJobResult, string> {
  return {
    id: 'email-66666666-6666-4666-8666-666666666661',
    attemptsMade: 0,
    opts: { attempts: 5 },
    moveToDelayed: vi.fn().mockResolvedValue(undefined),
    data: {
      emailId: '66666666-6666-4666-8666-666666666661',
      campaignId: '55555555-5555-4555-8555-555555555555',
      tenantId: '33333333-3333-4333-8333-333333333333',
      senderId: '44444444-4444-4444-8444-444444444444',
      scheduledAt: '2026-12-01T10:00:00.000Z',
    },
    ...overrides,
  } as Job<EmailDispatchJobPayload, EmailWorkerJobResult, string>;
}

describe('BullMQ Email Worker Processor', () => {
  it('builds unique persisted worker identities for separate process instances', () => {
    expect(buildEmailWorkerInstanceId('worker-local', 'host-a', 101)).not.toBe(
      buildEmailWorkerInstanceId('worker-local', 'host-b', 101),
    );
    expect(buildEmailWorkerInstanceId('worker-local', 'host-a', 101, 'boot-a')).not.toBe(
      buildEmailWorkerInstanceId('worker-local', 'host-a', 101, 'boot-b'),
    );
    expect(buildEmailWorkerInstanceId('worker-local', 'host-a', 101, 'boot-a')).not.toBe(
      buildEmailWorkerInstanceId('worker-local', 'host-a', 102, 'boot-a'),
    );
  });

  const baseEmail = {
    id: '66666666-6666-4666-8666-666666666661',
    tenantId: '33333333-3333-4333-8333-333333333333',
    campaignId: '55555555-5555-4555-8555-555555555555',
    senderId: '44444444-4444-4444-8444-444444444444',
    recipientEmail: 'recipient@example.com',
    subject: 'Welcome to ZapMail',
    bodyHtml: '<p>Hello!</p>',
    bodyText: 'Hello!',
    status: EmailStatus.QUEUED,
    attemptCount: 0,
    maxAttempts: 5,
    lockedAt: null,
    lockedByWorkerId: null,
    messageId: null,
    etherealPreviewUrl: null,
  };

  const basePreflight = {
    id: baseEmail.id,
    status: EmailStatus.QUEUED,
    scheduledAt: new Date(Date.now() - 1_000),
    rateLimitDeferredUntil: null,
    lockedAt: null,
    lockedByWorkerId: null,
    attempts: [{ smtpStartedAt: null }],
    messageId: null,
    etherealPreviewUrl: null,
    campaignId: baseEmail.campaignId,
    senderId: baseEmail.senderId,
    sender: {
      email: 'sender@ethereal.email',
      status: SenderStatus.ACTIVE,
      hourlyLimit: 200,
      minDelayMs: 2000,
    },
    campaign: {
      hourlyLimit: 200,
      delayBetweenEmailsMs: 2000,
    },
  };

  const activeSender = {
    senderId: baseEmail.senderId,
    tenantId: baseEmail.tenantId,
    email: 'sender@ethereal.email',
    displayName: 'ZapMail Sender',
    smtpHost: 'smtp.ethereal.email',
    smtpPort: 587,
    smtpSecure: false,
    smtpUsername: 'sender@ethereal.email',
    smtpPassword: 'secret',
    status: SenderStatus.ACTIVE,
    hourlyLimit: 200,
    minDelayMs: 2000,
    updatedAt: new Date(),
  };

  const allowedReservation = {
    allowed: true,
    alreadyReserved: false,
    reason: 'ALLOWED' as const,
    redisNowMs: Date.UTC(2026, 11, 1, 10, 0, 0),
    windowStartMs: Date.UTC(2026, 11, 1, 10, 0, 0),
    windowEndMs: Date.UTC(2026, 11, 1, 11, 0, 0),
    retryAtMs: 0,
    currentCount: 1,
    limitValue: 200,
    shouldEmitEvent: false,
    senderCount: 1,
    campaignCount: 1,
    policy: {
      effectiveSenderHourlyLimit: 200,
      effectiveCampaignHourlyLimit: 200,
      effectiveSpacingMs: 2000,
      rateLimitWindowMs: 3_600_000,
    },
  };

  beforeEach(() => {
    vi.clearAllMocks();
    prismaEmailMock.findUnique.mockResolvedValue(basePreflight);
    prismaEmailMock.updateMany.mockResolvedValue({ count: 1 });
    mockReserveEmailSendSlot.mockResolvedValue(allowedReservation);
    mockCommitEmailSendSlot.mockResolvedValue({ committed: true, retryAtMs: 0 });
    mockReleaseEmailSendSlot.mockResolvedValue(true);
    mockRecordRateLimitEvent.mockResolvedValue({ recorded: true, eventId: 'evt-1' });

    txMock.emailMessage.updateMany.mockResolvedValue({ count: 1 });
    txMock.emailMessage.update.mockResolvedValue({});
    txMock.emailMessage.groupBy.mockResolvedValue([
      { status: EmailStatus.SENT, _count: { _all: 1 } },
    ]);
    txMock.emailAttempt.findFirst.mockResolvedValue(null);
    txMock.emailAttempt.create.mockResolvedValue({ id: 'attempt-1' });
    txMock.emailAttempt.update.mockResolvedValue({});
    txMock.emailAttempt.updateMany.mockResolvedValue({ count: 1 });
    txMock.emailCampaign.updateMany.mockResolvedValue({ count: 1 });
    txMock.emailAttachment.findMany.mockResolvedValue([]);
    txMock.outboxEvent.create.mockResolvedValue({ id: 'outbox-es-1' });
    txMock.$executeRaw.mockResolvedValue(1);
    mockGetDecryptedSender.mockResolvedValue(activeSender);
  });

  it('defers an early queue execution until the persisted scheduledAt timestamp', async () => {
    const futureAt = new Date(Date.now() + 120_000);
    prismaEmailMock.findUnique.mockResolvedValueOnce({
      ...basePreflight,
      scheduledAt: futureAt,
    });
    const job = buildFakeJob();

    await expect(processEmailDispatchJob(job, 'lock-token-early', 'worker-early')).rejects.toBeInstanceOf(
      DelayedError,
    );

    expect(job.moveToDelayed).toHaveBeenCalledWith(futureAt.getTime(), 'lock-token-early');
    expect(mockReserveEmailSendSlot).not.toHaveBeenCalled();
    expect(txMock.emailMessage.findUnique).not.toHaveBeenCalled();
    expect(mockSendMail).not.toHaveBeenCalled();
  });

  it('transitions QUEUED -> SENDING -> SENT and persists SMTP messageId + Ethereal preview URL', async () => {
    txMock.emailMessage.findUnique.mockResolvedValueOnce(baseEmail);
    mockSendMail.mockResolvedValueOnce({
      messageId: '<msg-123@ethereal.email>',
      accepted: ['recipient@example.com'],
      rejected: [],
      response: '250 2.0.0 queued as 12345',
    });
    mockGetTestMessageUrl.mockReturnValueOnce('https://ethereal.email/message/abc123');

    const result = await processEmailDispatchJob(buildFakeJob(), 'lock-token-1', 'worker-1');

    expect(result).toEqual({
      outcome: 'sent',
      emailId: baseEmail.id,
      smtpMessageId: '<msg-123@ethereal.email>',
      etherealPreviewUrl: 'https://ethereal.email/message/abc123',
    });

    expect(mockCommitEmailSendSlot).toHaveBeenCalledWith(expect.objectContaining({
      senderId: baseEmail.senderId,
      campaignId: baseEmail.campaignId,
      emailId: baseEmail.id,
      dispatchToken: expect.any(String),
      spacingMs: 2000,
      rateLimitWindowMs: 3_600_000,
    }));

    expect(txMock.emailAttempt.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          attemptNumber: 1,
          status: EmailAttemptStatus.STARTED,
          workerId: 'worker-1',
        }),
      }),
    );

    expect(txMock.emailMessage.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: EmailStatus.SENT,
          messageId: '<msg-123@ethereal.email>',
          etherealPreviewUrl: 'https://ethereal.email/message/abc123',
        }),
      }),
    );
    expect(txMock.emailAttempt.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: 'attempt-1',
          status: EmailAttemptStatus.STARTED,
          smtpStartedAt: null,
        }),
        data: expect.objectContaining({ smtpStartedAt: expect.any(Date) }),
      }),
    );
    expect(txMock.emailAttempt.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ smtpResponseCode: '250' }),
      }),
    );
    expect(txMock.outboxEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          eventType: 'EMAIL_SEARCH_INDEX_SYNC',
          payload: expect.objectContaining({
            tenantId: baseEmail.tenantId,
            emailIds: [baseEmail.id],
          }),
        }),
      }),
    );
  });

  it('reschedules job via moveToDelayed + DelayedError when hourly rate limit is reached without failing', async () => {
    const nextSlotMs = Date.UTC(2026, 11, 1, 11, 0, 0, 50);
    mockReserveEmailSendSlot.mockResolvedValueOnce({
      ...allowedReservation,
      allowed: false,
      reason: 'SENDER_HOURLY_LIMIT',
      retryAtMs: nextSlotMs,
      currentCount: 200,
      senderCount: 200,
      shouldEmitEvent: true,
    });

    const job = buildFakeJob();
    await expect(
      processEmailDispatchJob(job, 'lock-token-rl', 'worker-1'),
    ).rejects.toBeInstanceOf(DelayedError);

    expect(job.moveToDelayed).toHaveBeenCalledWith(nextSlotMs, 'lock-token-rl');
    expect(mockRecordRateLimitEvent).toHaveBeenCalledTimes(1);
    expect(mockSendMail).not.toHaveBeenCalled();
    expect(txMock.emailAttempt.create).not.toHaveBeenCalled();
  });

  it('rolls back the Redis Slack dedupe marker when durable rate-limit event persistence fails', async () => {
    const nextSlotMs = Date.now() + 60_000;
    mockReserveEmailSendSlot.mockResolvedValueOnce({
      ...allowedReservation,
      allowed: false,
      reason: 'SENDER_HOURLY_LIMIT',
      retryAtMs: nextSlotMs,
      shouldEmitEvent: true,
    });
    mockRecordRateLimitEvent.mockRejectedValueOnce(new Error('PostgreSQL unavailable'));

    const job = buildFakeJob();
    await expect(processEmailDispatchJob(job, 'lock-token-notify', 'worker-notify'))
      .rejects.toThrow('PostgreSQL unavailable');

    expect(mockRollbackRateLimitNotification).toHaveBeenCalledWith(expect.objectContaining({
      senderId: baseEmail.senderId,
      campaignId: baseEmail.campaignId,
      emailId: baseEmail.id,
      reservationToken: expect.any(String),
      reason: 'SENDER_HOURLY_LIMIT',
    }));
    expect(txMock.emailMessage.updateMany).not.toHaveBeenCalled();
    expect(job.moveToDelayed).not.toHaveBeenCalled();
    expect(mockSendMail).not.toHaveBeenCalled();
  });

  it('defers a claimed email at the final dispatch gate without consuming a delivery attempt', async () => {
    const retryAt = Date.now() + 3_000;
    mockCommitEmailSendSlot.mockResolvedValueOnce({ committed: false, retryAtMs: retryAt });
    txMock.emailMessage.findUnique.mockResolvedValueOnce(baseEmail);
    const job = buildFakeJob();

    await expect(
      processEmailDispatchJob(job, 'lock-token-spacing', 'worker-spacing'),
    ).rejects.toBeInstanceOf(DelayedError);

    expect(job.moveToDelayed).toHaveBeenCalledWith(retryAt, 'lock-token-spacing');
    expect(txMock.emailMessage.updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: EmailStatus.QUEUED,
          rateLimitDeferredUntil: new Date(retryAt),
          attemptCount: { decrement: 1 },
        }),
      }),
    );
    expect(txMock.emailAttempt.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: 'attempt-1',
          smtpStartedAt: null,
        }),
        data: expect.objectContaining({
          status: EmailAttemptStatus.FAILED,
          errorMessage: expect.stringContaining('Deferred before SMTP dispatch'),
        }),
      }),
    );
    expect(mockReleaseEmailSendSlot).toHaveBeenCalledWith(
      expect.objectContaining({ allowCommitted: true, preserveDeferral: true }),
    );
    expect(mockSendMail).not.toHaveBeenCalled();
  });

  it('does not notify Slack for a reservation held by another worker', async () => {
    const retryAt = Date.now() + 60_000;
    mockReserveEmailSendSlot.mockResolvedValueOnce({
      ...allowedReservation,
      allowed: false,
      reason: 'RESERVATION_HELD',
      retryAtMs: retryAt,
      shouldEmitEvent: false,
    });
    const job = buildFakeJob();

    await expect(
      processEmailDispatchJob(job, 'lock-token-held', 'worker-held'),
    ).rejects.toBeInstanceOf(DelayedError);

    expect(job.moveToDelayed).toHaveBeenCalledWith(retryAt, 'lock-token-held');
    expect(mockRecordRateLimitEvent).not.toHaveBeenCalled();
    expect(mockSendMail).not.toHaveBeenCalled();
  });

  it('skips already-SENT emails without consuming Redis quota or invoking Nodemailer', async () => {
    prismaEmailMock.findUnique.mockResolvedValueOnce({
      ...basePreflight,
      status: EmailStatus.SENT,
      messageId: '<already-sent@ethereal.email>',
      etherealPreviewUrl: 'https://ethereal.email/message/existing',
    });

    const result = await processEmailDispatchJob(buildFakeJob(), 'lock-token-2', 'worker-1');

    expect(result.outcome).toBe('skipped_already_sent');
    expect(mockReserveEmailSendSlot).not.toHaveBeenCalled();
    expect(mockSendMail).not.toHaveBeenCalled();
    expect(txMock.emailMessage.updateMany).not.toHaveBeenCalled();
  });

  it('retries temporary SMTP 4xx errors by returning email to QUEUED and throwing SmtpDeliveryError', async () => {
    txMock.emailMessage.findUnique.mockResolvedValueOnce(baseEmail);
    mockSendMail.mockRejectedValueOnce({
      responseCode: 421,
      command: 'RCPT TO',
      message: '421 Temporary service unavailable',
    });

    await expect(
      processEmailDispatchJob(buildFakeJob(), 'lock-token-3', 'worker-1'),
    ).rejects.toBeInstanceOf(SmtpDeliveryError);

    expect(txMock.emailAttempt.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: EmailAttemptStatus.FAILED }),
      }),
    );
    expect(txMock.emailMessage.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: EmailStatus.QUEUED }),
      }),
    );
  });

  it('does not retry permanent SMTP auth failures and marks sender ERROR + email FAILED', async () => {
    txMock.emailMessage.findUnique.mockResolvedValueOnce(baseEmail);
    mockSendMail.mockRejectedValueOnce({
      code: 'EAUTH',
      responseCode: 535,
      command: 'AUTH',
      message: 'Invalid login',
    });

    await expect(
      processEmailDispatchJob(buildFakeJob(), 'lock-token-4', 'worker-1'),
    ).rejects.toBeInstanceOf(UnrecoverableError);

    expect(mockMarkSenderAuthError).toHaveBeenCalledWith(baseEmail.tenantId, baseEmail.senderId);
    expect(txMock.emailMessage.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: EmailStatus.FAILED }),
      }),
    );
  });

  it('marks DELIVERY_UNKNOWN and suppresses retry on ambiguous SMTP DATA timeout', async () => {
    txMock.emailMessage.findUnique.mockResolvedValueOnce(baseEmail);
    mockSendMail.mockRejectedValueOnce({
      code: 'ETIMEDOUT',
      command: 'DATA',
      message: 'Socket timed out during DATA',
    });

    await expect(
      processEmailDispatchJob(buildFakeJob(), 'lock-token-5', 'worker-1'),
    ).rejects.toBeInstanceOf(UnrecoverableError);

    expect(txMock.emailAttempt.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: EmailAttemptStatus.UNKNOWN }),
      }),
    );
    expect(txMock.emailMessage.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: EmailStatus.DELIVERY_UNKNOWN }),
      }),
    );
  });

  it('resolves crashed/stalled SENDING job into DELIVERY_UNKNOWN without blindly resending', async () => {
    prismaEmailMock.findUnique.mockResolvedValueOnce({
      ...basePreflight,
      status: EmailStatus.SENDING,
      attempts: [{ smtpStartedAt: new Date(Date.now() - 5 * 60 * 1000) }],
    });
    txMock.emailMessage.findUnique.mockResolvedValueOnce({
      ...baseEmail,
      status: EmailStatus.SENDING,
      lockedAt: new Date(Date.now() - 5 * 60 * 1000),
      lockedByWorkerId: 'crashed-worker-9',
    });
    txMock.emailAttempt.findFirst.mockResolvedValueOnce({
      id: 'attempt-previous',
      smtpStartedAt: new Date(Date.now() - 5 * 60 * 1000),
    });

    const result = await processEmailDispatchJob(
      buildFakeJob({ attemptsMade: 1 }),
      'lock-token-6',
      'worker-2',
    );

    expect(result.outcome).toBe('delivery_unknown');
    expect(mockReserveEmailSendSlot).not.toHaveBeenCalled();
    expect(mockSendMail).not.toHaveBeenCalled();
    expect(txMock.emailAttempt.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: EmailAttemptStatus.UNKNOWN }),
      }),
    );
    expect(txMock.emailMessage.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: EmailStatus.DELIVERY_UNKNOWN }),
      }),
    );
  });

  it('allows only one worker to create an attempt when two workers race to claim the same email', async () => {
    txMock.emailMessage.findUnique.mockResolvedValue(baseEmail);
    txMock.emailMessage.updateMany
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });
    mockReserveEmailSendSlot
      .mockResolvedValueOnce({ ...allowedReservation, alreadyReserved: false })
      .mockResolvedValueOnce({ ...allowedReservation, alreadyReserved: true });
    mockSendMail.mockResolvedValueOnce({
      messageId: '<msg-concurrent@ethereal.email>',
      accepted: ['recipient@example.com'],
      rejected: [],
    });
    mockGetTestMessageUrl.mockReturnValueOnce('https://ethereal.email/message/concurrent');

    const [first, second] = await Promise.all([
      processEmailDispatchJob(buildFakeJob(), 'lock-token-a', 'worker-a'),
      processEmailDispatchJob(buildFakeJob(), 'lock-token-b', 'worker-b'),
    ]);

    expect([first.outcome, second.outcome].sort()).toEqual(
      ['sent', 'skipped_locked'].sort(),
    );
    expect(txMock.emailAttempt.create).toHaveBeenCalledTimes(1);
    expect(mockSendMail).toHaveBeenCalledTimes(1);
  });

  it('recovers a stale claim safely when SMTP dispatch had not started', async () => {
    txMock.emailMessage.findUnique.mockResolvedValueOnce({
      ...baseEmail,
      status: EmailStatus.SENDING,
      lockedAt: new Date(Date.now() - 5 * 60 * 1000),
      lockedByWorkerId: 'crashed-before-smtp',
    });
    txMock.emailAttempt.findFirst
      .mockResolvedValueOnce({ id: 'attempt-before-smtp', smtpStartedAt: null })
      .mockResolvedValueOnce({ attemptNumber: 1 });
    mockSendMail.mockResolvedValueOnce({
      messageId: '<recovered@ethereal.email>',
      accepted: ['recipient@example.com'],
      rejected: [],
      response: '250 2.0.0 accepted',
    });
    mockGetTestMessageUrl.mockReturnValueOnce(false);

    const result = await processEmailDispatchJob(
      buildFakeJob({ attemptsMade: 1 }),
      'lock-token-recover-pre-smtp',
      'worker-recovery',
    );

    expect(result.outcome).toBe('sent');
    expect(txMock.emailAttempt.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: 'attempt-before-smtp',
          smtpStartedAt: null,
        }),
        data: expect.objectContaining({ status: EmailAttemptStatus.FAILED }),
      }),
    );
    expect(mockSendMail).toHaveBeenCalledTimes(1);
  });

  it('aborts SMTP when the worker no longer owns the email lease', async () => {
    txMock.emailMessage.findUnique.mockResolvedValueOnce(baseEmail);
    txMock.emailMessage.updateMany
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });

    await expect(
      processEmailDispatchJob(buildFakeJob(), 'lock-token-lost-lease', 'worker-lost-lease'),
    ).rejects.toThrow('Email claim was lost before SMTP dispatch; send aborted');

    expect(mockSendMail).not.toHaveBeenCalled();
    expect(txMock.emailAttempt.updateMany).not.toHaveBeenCalled();
  });

  it('marks the email FAILED when Nodemailer resolves but explicitly rejects the recipient', async () => {
    txMock.emailMessage.findUnique.mockResolvedValueOnce(baseEmail);
    mockSendMail.mockResolvedValueOnce({
      messageId: '<rejected@ethereal.email>',
      accepted: [],
      rejected: ['recipient@example.com'],
      response: '550 5.1.1 User unknown',
    });

    await expect(
      processEmailDispatchJob(buildFakeJob(), 'lock-token-rejected', 'worker-1'),
    ).rejects.toBeInstanceOf(UnrecoverableError);

    expect(txMock.emailAttempt.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: EmailAttemptStatus.FAILED,
          smtpResponseCode: '550',
        }),
      }),
    );
    expect(txMock.emailMessage.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: EmailStatus.FAILED }),
      }),
    );
  });

  it('retries an explicitly rejected recipient only when the SMTP response is temporary', async () => {
    txMock.emailMessage.findUnique.mockResolvedValueOnce(baseEmail);
    mockSendMail.mockResolvedValueOnce({
      messageId: '<temporary-reject@ethereal.email>',
      accepted: [],
      rejected: ['recipient@example.com'],
      response: '450 4.2.0 Mailbox temporarily unavailable',
    });

    await expect(
      processEmailDispatchJob(buildFakeJob(), 'lock-token-rejected-4xx', 'worker-1'),
    ).rejects.toBeInstanceOf(SmtpDeliveryError);

    expect(txMock.emailAttempt.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ smtpResponseCode: '450' }),
      }),
    );
    expect(txMock.emailMessage.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: EmailStatus.QUEUED }),
      }),
    );
  });

  it('records DELIVERY_UNKNOWN when SMTP returns no reliable recipient acceptance outcome', async () => {
    txMock.emailMessage.findUnique.mockResolvedValueOnce(baseEmail);
    mockSendMail.mockResolvedValueOnce({
      messageId: '<unknown-acceptance@ethereal.email>',
      accepted: [],
      rejected: [],
      response: '',
    });

    await expect(
      processEmailDispatchJob(buildFakeJob(), 'lock-token-unknown', 'worker-1'),
    ).rejects.toBeInstanceOf(UnrecoverableError);

    expect(txMock.emailAttempt.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: EmailAttemptStatus.UNKNOWN }),
      }),
    );
    expect(txMock.emailMessage.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: EmailStatus.DELIVERY_UNKNOWN }),
      }),
    );
  });

  it('uses the sender configuration attached to the persisted email, not the queue payload', async () => {
    const senderBId = '77777777-7777-4777-8777-777777777777';
    const senderB = {
      ...activeSender,
      senderId: senderBId,
      email: 'sender-b@ethereal.email',
      displayName: 'Sender B',
      smtpUsername: 'sender-b-user',
      smtpPassword: 'sender-b-secret',
    };

    prismaEmailMock.findUnique.mockResolvedValueOnce({
      ...basePreflight,
      senderId: senderBId,
      sender: { ...basePreflight.sender, email: senderB.email },
    });
    txMock.emailMessage.findUnique.mockResolvedValueOnce({ ...baseEmail, senderId: senderBId });
    mockGetDecryptedSender.mockResolvedValueOnce(senderB);
    mockSendMail.mockResolvedValueOnce({
      messageId: '<sender-b@ethereal.email>',
      accepted: ['recipient@example.com'],
      rejected: [],
      response: '250 2.0.0 queued',
    });
    mockGetTestMessageUrl.mockReturnValueOnce('https://ethereal.email/message/sender-b');

    await processEmailDispatchJob(buildFakeJob(), 'lock-token-sender-b', 'worker-1');

    expect(mockGetDecryptedSender).toHaveBeenCalledWith(baseEmail.tenantId, senderBId);
    expect(mockGetOrCreateTransport).toHaveBeenCalledWith(senderB);
    expect(mockSendMail).toHaveBeenCalledWith(
      expect.objectContaining({
        from: { name: 'Sender B', address: 'sender-b@ethereal.email' },
      }),
    );
  });

});
