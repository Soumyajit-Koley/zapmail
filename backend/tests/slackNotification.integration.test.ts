import { randomUUID } from 'node:crypto';
import { SenderStatus } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { prisma } from '../src/database';
import { scheduleEmailCampaign } from '../src/modules/campaigns/campaign.service';
import { recordRateLimitQuotaReachedEvent } from '../src/modules/rate-limit/rateLimitEvent.service';
import type { ReserveSendSlotDecision } from '../src/modules/rate-limit/rateLimit.types';

const runDatabaseIntegrationTests = process.env.RUN_DATABASE_INTEGRATION_TESTS === 'true';
const integrationDescribe = runDatabaseIntegrationTests ? describe : describe.skip;

const tenantId = randomUUID();
const userId = randomUUID();
const senderId = randomUUID();
const senderEmail = `slack-alert-${senderId}@example.test`;

integrationDescribe('Slack notification deduplication integration (PostgreSQL)', () => {
  beforeAll(async () => {
    await prisma.$connect();
    await prisma.user.create({
      data: {
        id: userId,
        name: 'Slack Notification Integration Test',
        email: `slack-integration-${userId}@example.test`,
      },
    });
    await prisma.tenant.create({
      data: {
        id: tenantId,
        name: `Slack notification integration ${tenantId}`,
      },
    });
    await prisma.senderAccount.create({
      data: {
        id: senderId,
        tenantId,
        email: senderEmail,
        displayName: 'Slack Notification Sender',
        smtpUsernameEncrypted: 'integration-encrypted-user',
        smtpPasswordEncrypted: 'integration-encrypted-password',
        status: SenderStatus.ACTIVE,
        hourlyLimit: 200,
        minDelayMs: 2_000,
      },
    });
  }, 30_000);

  afterAll(async () => {
    if (!runDatabaseIntegrationTests) return;
    await prisma.tenant.deleteMany({ where: { id: tenantId } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.$disconnect();
  }, 30_000);

  it('creates one sender/window RateLimitEvent and one Slack outbox event under concurrent workers', async () => {
    const scheduled = await scheduleEmailCampaign({
      tenantId,
      userId,
      idempotencyKey: `slack-event-${randomUUID()}`,
      input: {
        senderId,
        recipients: [`recipient-${randomUUID()}@example.test`],
        subject: 'Slack rate-limit integration test',
        bodyHtml: '<p>Integration test</p>',
        bodyText: 'Integration test',
        startAt: new Date(Date.now() + 5 * 60 * 1000),
        delayBetweenEmailsMs: 2_000,
        hourlyLimit: 200,
        attachmentIds: [],
      },
      uploadedFiles: [],
    });

    const email = await prisma.emailMessage.findFirstOrThrow({
      where: { tenantId, campaignId: scheduled.data.campaignId },
      select: { id: true },
    });

    const windowMs = 60 * 60 * 1000;
    const windowStartMs = Math.floor(Date.now() / windowMs) * windowMs;
    const windowEndMs = windowStartMs + windowMs;
    const decision: ReserveSendSlotDecision = {
      allowed: false,
      alreadyReserved: false,
      reason: 'SENDER_HOURLY_LIMIT',
      redisNowMs: Date.now(),
      windowStartMs,
      windowEndMs,
      retryAtMs: windowEndMs,
      currentCount: 200,
      limitValue: 200,
      shouldEmitEvent: true,
      senderCount: 200,
      campaignCount: 1,
      policy: {
        effectiveSenderHourlyLimit: 200,
        effectiveCampaignHourlyLimit: 200,
        effectiveSpacingMs: 2_000,
        rateLimitWindowMs: windowMs,
      },
    };

    const params = {
      tenantId,
      senderId,
      senderEmail,
      campaignId: scheduled.data.campaignId,
      emailId: email.id,
      workerId: `integration-${randomUUID()}`,
      decision,
    };

    const results = await Promise.all([
      recordRateLimitQuotaReachedEvent(params),
      recordRateLimitQuotaReachedEvent(params),
    ]);

    expect(results.filter((result) => result.recorded)).toHaveLength(1);

    const events = await prisma.rateLimitEvent.findMany({
      where: {
        tenantId,
        senderId,
        limitType: 'SENDER_HOURLY_LIMIT',
        windowStart: new Date(windowStartMs),
      },
      select: { id: true, pendingEmailCount: true },
    });
    expect(events).toHaveLength(1);
    expect(events[0]?.pendingEmailCount).toBeGreaterThanOrEqual(1);

    const slackOutboxEvents = await prisma.outboxEvent.count({
      where: {
        tenantId,
        aggregateType: 'RATE_LIMIT_EVENT',
        aggregateId: events[0]!.id,
        eventType: 'SLACK_RATE_LIMIT_NOTIFICATION',
      },
    });
    expect(slackOutboxEvents).toBe(1);
  }, 30_000);
});
