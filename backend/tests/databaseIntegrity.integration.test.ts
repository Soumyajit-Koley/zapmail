import { randomUUID } from 'node:crypto';
import { CampaignStatus, EmailStatus, SenderStatus } from '@prisma/client';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Job } from 'bullmq';
import type { EmailDispatchJobPayload } from '../src/modules/queue';

const mocks = vi.hoisted(() => ({
  sendMail: vi.fn(),
  getTestMessageUrl: vi.fn(),
  getDecryptedSender: vi.fn(),
  reserveSlot: vi.fn(),
  commitSlot: vi.fn().mockResolvedValue({ committed: true, retryAtMs: 0 }),
  releaseSlot: vi.fn(),
  recordRateLimitEvent: vi.fn(),
  markSenderAuthError: vi.fn(),
}));

vi.mock('nodemailer', () => ({
  default: {
    getTestMessageUrl: (...args: unknown[]) => mocks.getTestMessageUrl(...args),
  },
}));

vi.mock('../src/modules/rate-limit', () => ({
  reserveEmailSendSlot: (...args: unknown[]) => mocks.reserveSlot(...args),
  commitEmailSendSlot: (...args: unknown[]) => mocks.commitSlot(...args),
  releaseEmailSendSlot: (...args: unknown[]) => mocks.releaseSlot(...args),
  recordRateLimitQuotaReachedEvent: (...args: unknown[]) => mocks.recordRateLimitEvent(...args),
}));

vi.mock('../src/modules/senders', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/modules/senders')>();
  return {
    ...actual,
    getDecryptedSenderSmtpConfig: (...args: unknown[]) => mocks.getDecryptedSender(...args),
    markSenderAuthError: (...args: unknown[]) => mocks.markSenderAuthError(...args),
    senderTransportPool: {
      getOrCreate: vi.fn(() => ({ sendMail: (...args: unknown[]) => mocks.sendMail(...args) })),
      evict: vi.fn(),
      closeAll: vi.fn(),
    },
  };
});

import { prisma } from '../src/database';
import { scheduleEmailCampaign } from '../src/modules/campaigns/campaign.service';
import { processEmailDispatchJob } from '../src/modules/workers/email.processor';

const runDatabaseIntegrationTests = process.env.RUN_DATABASE_INTEGRATION_TESTS === 'true';
const integrationDescribe = runDatabaseIntegrationTests ? describe : describe.skip;

const tenantId = randomUUID();
const userId = randomUUID();
const senderId = randomUUID();
const senderEmail = `sender-${senderId}@example.test`;

interface IntegrationScheduleInput {
  senderId: string;
  recipients: string[];
  subject: string;
  bodyHtml: string;
  bodyText: string;
  startAt: Date;
  delayBetweenEmailsMs: number;
  hourlyLimit: number;
  attachmentIds: string[];
}

function scheduleInput(overrides: Partial<IntegrationScheduleInput> = {}): IntegrationScheduleInput {
  return {
    senderId,
    recipients: [`recipient-${randomUUID()}@example.test`],
    subject: `Integration test ${randomUUID()}`,
    bodyHtml: '<p>Integration test</p>',
    bodyText: 'Integration test',
    startAt: new Date(Date.now() + 60 * 60 * 1000),
    delayBetweenEmailsMs: 2_000,
    hourlyLimit: 200,
    attachmentIds: [] as string[],
    ...overrides,
  };
}

function scheduleParams(idempotencyKey: string, input: ReturnType<typeof scheduleInput>) {
  return {
    tenantId,
    userId,
    idempotencyKey,
    input,
    uploadedFiles: [] as Express.Multer.File[],
  };
}

integrationDescribe('Database integrity integration tests (PostgreSQL)', () => {
  beforeAll(async () => {
    await prisma.$connect();
    await prisma.user.create({
      data: {
        id: userId,
        name: 'ZapMail Integration Test',
        email: `integration-${userId}@example.test`,
      },
    });
    await prisma.tenant.create({
      data: {
        id: tenantId,
        name: `Integration tenant ${tenantId}`,
      },
    });
    await prisma.senderAccount.create({
      data: {
        id: senderId,
        tenantId,
        email: senderEmail,
        displayName: 'Integration Sender',
        smtpUsernameEncrypted: 'integration-encrypted-user',
        smtpPasswordEncrypted: 'integration-encrypted-password',
        status: SenderStatus.ACTIVE,
        hourlyLimit: 200,
        minDelayMs: 2_000,
      },
    });
  }, 30_000);

  afterAll(async () => {
    if (runDatabaseIntegrationTests) {
      await prisma.tenant.deleteMany({ where: { id: tenantId } });
      await prisma.user.deleteMany({ where: { id: userId } });
      await prisma.$disconnect();
    }
  }, 30_000);

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.reserveSlot.mockResolvedValue({
      allowed: true,
      alreadyReserved: false,
      reason: 'ALLOWED',
      redisNowMs: Date.now(),
      windowStartMs: Date.now(),
      windowEndMs: Date.now() + 60 * 60 * 1000,
      retryAtMs: 0,
      currentCount: 1,
      limitValue: 200,
      shouldEmitEvent: false,
      senderCount: 1,
      campaignCount: 1,
      policy: {
        effectiveSenderHourlyLimit: 200,
        effectiveCampaignHourlyLimit: 200,
        effectiveSpacingMs: 2_000,
      },
    });
    mocks.getDecryptedSender.mockResolvedValue({
      senderId,
      tenantId,
      email: senderEmail,
      displayName: 'Integration Sender',
      smtpHost: 'smtp.ethereal.email',
      smtpPort: 587,
      smtpSecure: false,
      smtpUsername: 'integration-user',
      smtpPassword: 'integration-password',
      status: SenderStatus.ACTIVE,
      hourlyLimit: 200,
      minDelayMs: 2_000,
      updatedAt: new Date(),
    });
    mocks.sendMail.mockImplementation(async (message: { to: string }) => ({
      messageId: `<${randomUUID()}@example.test>`,
      accepted: [message.to],
      rejected: [],
    }));
    mocks.getTestMessageUrl.mockReturnValue('https://ethereal.email/message/integration-preview');
  });

  it('serializes simultaneous same-key scheduling requests into one campaign and one recipient set', async () => {
    const key = `same-key-${randomUUID()}`;
    const input = scheduleInput();

    const [first, second] = await Promise.all([
      scheduleEmailCampaign(scheduleParams(key, input)),
      scheduleEmailCampaign(scheduleParams(key, input)),
    ]);

    expect(first.data.campaignId).toBe(second.data.campaignId);
    expect([first, second].filter((result) => result.replayed)).toHaveLength(1);
    expect(
      await prisma.emailCampaign.count({
        where: { tenantId, id: first.data.campaignId },
      }),
    ).toBe(1);
    expect(
      await prisma.emailMessage.count({
        where: { tenantId, campaignId: first.data.campaignId },
      }),
    ).toBe(input.recipients.length);
    expect(
      await prisma.outboxEvent.count({
        where: {
          tenantId,
          aggregateId: first.data.campaignId,
          eventType: 'CAMPAIGN_EMAILS_SCHEDULED',
        },
      }),
    ).toBe(1);
  }, 30_000);

  it('atomically replaces an expired tenant-scoped idempotency key', async () => {
    const key = `expired-key-${randomUUID()}`;
    const input = scheduleInput();
    await prisma.idempotencyRecord.create({
      data: {
        tenantId,
        idempotencyKey: key,
        method: 'POST',
        endpoint: '/api/v1/campaigns/schedule',
        requestHash: 'expired-request-hash',
        status: 'COMPLETED',
        responseStatus: 202,
        responseBody: { campaignId: randomUUID() },
        expiresAt: new Date(Date.now() - 1_000),
      },
    });

    const result = await scheduleEmailCampaign(scheduleParams(key, input));

    expect(result.replayed).toBe(false);
    const currentRecord = await prisma.idempotencyRecord.findUnique({
      where: { tenantId_idempotencyKey: { tenantId, idempotencyKey: key } },
    });
    expect(currentRecord?.requestHash).not.toBe('expired-request-hash');
    expect(currentRecord?.expiresAt.getTime()).toBeGreaterThan(Date.now());
    expect(
      await prisma.emailCampaign.count({ where: { tenantId, id: result.data.campaignId } }),
    ).toBe(1);
  }, 30_000);

  it('rejects a materially different payload using an existing tenant idempotency key', async () => {
    const key = `mismatch-${randomUUID()}`;
    const input = scheduleInput();
    await scheduleEmailCampaign(scheduleParams(key, input));

    await expect(
      scheduleEmailCampaign(
        scheduleParams(key, { ...input, subject: `${input.subject} changed` }),
      ),
    ).rejects.toMatchObject({ statusCode: 409 });
  }, 30_000);

  it('rolls back idempotency, campaign, email, and outbox rows when the transaction fails', async () => {
    const key = `rollback-${randomUUID()}`;
    const input = scheduleInput({ attachmentIds: [randomUUID()] });
    const beforeCounts = {
      campaigns: await prisma.emailCampaign.count({ where: { tenantId, subject: input.subject } }),
      emails: await prisma.emailMessage.count({ where: { tenantId, subject: input.subject } }),
      scheduledEvents: await prisma.outboxEvent.count({
        where: { tenantId, eventType: 'CAMPAIGN_EMAILS_SCHEDULED' },
      }),
    };

    await expect(scheduleEmailCampaign(scheduleParams(key, input))).rejects.toMatchObject({
      statusCode: 400,
    });

    expect(
      await prisma.idempotencyRecord.findUnique({
        where: { tenantId_idempotencyKey: { tenantId, idempotencyKey: key } },
      }),
    ).toBeNull();
    expect(
      await prisma.emailCampaign.count({ where: { tenantId, subject: input.subject } }),
    ).toBe(beforeCounts.campaigns);
    expect(
      await prisma.emailMessage.count({ where: { tenantId, subject: input.subject } }),
    ).toBe(beforeCounts.emails);
    expect(
      await prisma.outboxEvent.count({
        where: { tenantId, eventType: 'CAMPAIGN_EMAILS_SCHEDULED' },
      }),
    ).toBe(beforeCounts.scheduledEvents);

    const retry = await scheduleEmailCampaign(
      scheduleParams(key, { ...input, attachmentIds: [] }),
    );
    expect(retry.replayed).toBe(false);
    expect(
      await prisma.emailCampaign.count({ where: { tenantId, id: retry.data.campaignId } }),
    ).toBe(1);
  }, 30_000);

  it('allows only one database worker claim and one SMTP send for the same email', async () => {
    const campaignId = randomUUID();
    const emailId = randomUUID();
    const recipientEmail = `claim-${emailId}@example.test`;

    await prisma.emailCampaign.create({
      data: {
        id: campaignId,
        tenantId,
        senderId,
        createdByUserId: userId,
        subject: 'Concurrent claim integration test',
        bodyHtml: '<p>Claim</p>',
        bodyText: 'Claim',
        startAt: new Date(Date.now() - 1_000),
        delayBetweenEmailsMs: 2_000,
        hourlyLimit: 200,
        totalRecipients: 1,
        status: CampaignStatus.SCHEDULED,
      },
    });
    await prisma.emailMessage.create({
      data: {
        id: emailId,
        tenantId,
        campaignId,
        senderId,
        recipientEmail,
        recipientEmailNormalized: recipientEmail.toLowerCase(),
        subject: 'Concurrent claim integration test',
        bodyHtml: '<p>Claim</p>',
        bodyText: 'Claim',
        scheduledAt: new Date(Date.now() - 1_000),
        status: EmailStatus.QUEUED,
        bullJobId: `email-${emailId}`,
        maxAttempts: 5,
      },
    });

    const payload: EmailDispatchJobPayload = {
      emailId,
      campaignId,
      tenantId,
      senderId,
      scheduledAt: new Date().toISOString(),
    };
    const makeJob = () =>
      ({
        id: `email-${emailId}`,
        data: payload,
        attemptsMade: 0,
        opts: { attempts: 5 },
        moveToDelayed: vi.fn().mockResolvedValue(undefined),
      }) as unknown as Parameters<typeof processEmailDispatchJob>[0];

    const results = await Promise.all([
      processEmailDispatchJob(makeJob(), 'integration-lock-a', 'integration-worker-a'),
      processEmailDispatchJob(makeJob(), 'integration-lock-b', 'integration-worker-b'),
    ]);

    expect(results.filter((result) => result.outcome === 'sent')).toHaveLength(1);
    expect(mocks.sendMail).toHaveBeenCalledTimes(1);
    expect(
      await prisma.emailAttempt.count({ where: { tenantId, emailId } }),
    ).toBe(1);
    expect(
      await prisma.emailMessage.findUnique({
        where: { tenantId_id: { tenantId, id: emailId } },
        select: { status: true },
      }),
    ).toEqual({ status: EmailStatus.SENT });
  }, 30_000);
});
