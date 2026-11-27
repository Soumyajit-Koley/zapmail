import { randomBytes, randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { prisma } from '../src/database';
import { sha256Hex } from '../src/utils/crypto';

const runDatabaseIntegrationTests = process.env.RUN_DATABASE_INTEGRATION_TESTS === 'true';
const integrationDescribe = runDatabaseIntegrationTests ? describe : describe.skip;

const tenantId = randomUUID();
const userId = randomUUID();
const senderId = randomUUID();
const senderEmail = `sender-${senderId}@example.test`;
const rawSessionToken = randomBytes(32).toString('base64url');
const rawCsrfToken = randomBytes(32).toString('base64url');
const app = createApp();

integrationDescribe('Scheduling API idempotency integration (PostgreSQL)', () => {
  beforeAll(async () => {
    await prisma.$connect();
    await prisma.user.create({
      data: {
        id: userId,
        name: 'ZapMail API Integration Test',
        email: `integration-api-${userId}@example.test`,
      },
    });
    await prisma.tenant.create({
      data: { id: tenantId, name: `API integration tenant ${tenantId}` },
    });
    await prisma.tenantMembership.create({
      data: { tenantId, userId, role: 'OWNER' },
    });
    await prisma.userSession.create({
      data: {
        userId,
        activeTenantId: tenantId,
        tokenHash: sha256Hex(rawSessionToken),
        csrfTokenHash: sha256Hex(rawCsrfToken),
        expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      },
    });
    await prisma.senderAccount.create({
      data: {
        id: senderId,
        tenantId,
        email: senderEmail,
        displayName: 'API Integration Sender',
        smtpUsernameEncrypted: 'integration-encrypted-user',
        smtpPasswordEncrypted: 'integration-encrypted-password',
        status: 'ACTIVE',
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

  it('replays repeated and simultaneous scheduling API requests with one persisted operation', async () => {
    const idempotencyKey = `api-same-key-${randomUUID()}`;
    const body = {
      senderId,
      recipients: [`recipient-${randomUUID()}@example.test`],
      subject: 'API idempotency integration test',
      bodyHtml: '<p>API idempotency integration test</p>',
      bodyText: 'API idempotency integration test',
      startAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      delayBetweenEmailsMs: 2_000,
      hourlyLimit: 200,
      attachments: [],
    };

    const sendRequest = (requestBody = body) =>
      request(app)
        .post('/api/v1/campaigns/schedule')
        .set('Cookie', [
          `zapmail_session=${rawSessionToken}`,
          `zapmail_csrf=${rawCsrfToken}`,
        ])
        .set('X-CSRF-Token', rawCsrfToken)
        .set('Idempotency-Key', idempotencyKey)
        .send(requestBody);

    const [first, second] = await Promise.all([sendRequest(), sendRequest()]);

    expect(first.status).toBe(202);
    expect(second.status).toBe(202);
    expect(first.body.data.campaignId).toBe(second.body.data.campaignId);
    expect(
      [first, second].filter(
        (response) => response.headers['x-idempotent-replayed'] === 'true',
      ),
    ).toHaveLength(1);

    const campaignId = first.body.data.campaignId as string;
    expect(await prisma.emailCampaign.count({ where: { tenantId, id: campaignId } })).toBe(1);
    expect(await prisma.emailMessage.count({ where: { tenantId, campaignId } })).toBe(1);
    const persistedEmails = await prisma.emailMessage.findMany({
      where: { tenantId, campaignId },
      select: { id: true, bullJobId: true },
    });
    expect(persistedEmails).toHaveLength(1);
    expect(persistedEmails[0]?.bullJobId).toBe(`email-${persistedEmails[0]?.id}`);
    expect(
      await prisma.outboxEvent.count({
        where: { tenantId, aggregateId: campaignId, eventType: 'CAMPAIGN_EMAILS_SCHEDULED' },
      }),
    ).toBe(1);

    const replay = await sendRequest();
    expect(replay.status).toBe(202);
    expect(replay.headers['x-idempotent-replayed']).toBe('true');
    expect(replay.body.data.campaignId).toBe(campaignId);

    const mismatchedReplay = await sendRequest({ ...body, subject: 'Different request payload' });
    expect(mismatchedReplay.status).toBe(409);
  }, 30_000);
});
