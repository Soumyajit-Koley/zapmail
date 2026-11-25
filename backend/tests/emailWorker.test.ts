import { EmailAttemptStatus, EmailStatus, SenderStatus } from '@prisma/client';
import { DelayedError, UnrecoverableError, type Job } from 'bullmq';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { EmailDispatchJobPayload } from '../src/modules/queue';

const mockSendMail = vi.fn();
const mockGetTestMessageUrl = vi.fn();
const mockGetDecryptedSender = vi.fn();
const mockMarkSenderAuthError = vi.fn();
const mockReserveEmailSendSlot = vi.fn();
const mockReleaseEmailSendSlot = vi.fn();
const mockRecordRateLimitEvent = vi.fn();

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
      getOrCreate: vi.fn(() => ({ sendMail: mockSendMail })),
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
    releaseEmailSendSlot: (...args: unknown[]) => mockReleaseEmailSendSlot(...args),
    recordRateLimitQuotaReachedEvent: (...args: unknown[]) => mockRecordRateLimitEvent(...args),
  };
});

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

vi.mock('../src/database', () => ({
  prisma: { emailMessage: prismaEmailMock },
  withTenantTransaction: vi.fn(
    async (_tenantId: string, cb: (tx: typeof txMock) => Promise<unknown>) => cb(txMock),
  ),
}));

import { SmtpDeliveryError } from '../src/modules/senders';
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
    },
  };

  beforeEach(() => {
    vi.clearAllMocks();
    prismaEmailMock.findUnique.mockResolvedValue(basePreflight);
    prismaEmailMock.updateMany.mockResolvedValue({ count: 1 });
    mockReserveEmailSendSlot.mockResolvedValue(allowedReservation);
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

  it('transitions QUEUED -> SENDING -> SENT and persists SMTP messageId + Ethereal preview URL', async () => {
    txMock.emailMessage.findUnique.mockResolvedValueOnce(baseEmail);
    mockSendMail.mockResolvedValueOnce({
      messageId: '<msg-123@ethereal.email>',
      accepted: ['recipient@example.com'],
      rejected: [],
    });
    mockGetTestMessageUrl.mockReturnValueOnce('https://ethereal.email/message/abc123');

    const result = await processEmailDispatchJob(buildFakeJob(), 'lock-token-1', 'worker-1');

    expect(result).toEqual({
      outcome: 'sent',
      emailId: baseEmail.id,
      smtpMessageId: '<msg-123@ethereal.email>',
      etherealPreviewUrl: 'https://ethereal.email/message/abc123',
    });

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
    });
    txMock.emailMessage.findUnique.mockResolvedValueOnce({
      ...baseEmail,
      status: EmailStatus.SENDING,
      lockedAt: new Date(Date.now() - 5 * 60 * 1000),
      lockedByWorkerId: 'crashed-worker-9',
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
});
