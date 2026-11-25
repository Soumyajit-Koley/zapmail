import crypto from 'node:crypto';
import { EmailStatus, SenderStatus, TenantRole } from '@prisma/client';
import nodemailer from 'nodemailer';
import { closeElasticsearchClient, getElasticsearchClient } from '../config/elasticsearch';
import { env } from '../config/env';
import { checkRedisHealth, connectRedis, disconnectRedis } from '../config/redis';
import { checkDatabaseHealth, connectDatabase, disconnectDatabase, prisma } from '../database';
import { scheduleEmailCampaign } from '../modules/campaigns';
import {
  closeEmailDispatchQueue,
  closeSearchIndexingQueue,
  closeSlackNotificationsQueue,
  emailDispatchQueue,
} from '../modules/queue';
import {
  connectRateLimitRedis,
  disconnectRateLimitRedis,
  reserveEmailSendSlot,
} from '../modules/rate-limit';
import {
  ensureEmailIndexExists,
  searchTenantEmails,
  syncEmailsToElasticsearch,
} from '../modules/search';
import { createTenantSender, senderTransportPool } from '../modules/senders';
import { reconcileMissingDelayedJobs } from '../modules/workers';

interface CheckResult {
  name: string;
  passed: boolean;
  details: string;
}

/**
 * Live Infrastructure Reliability Audit Runner (`npm run audit:live`).
 * Executes real end-to-end checks against Docker PostgreSQL, Redis, Elasticsearch,
 * BullMQ, and Ethereal SMTP, then cleans up its isolated audit tenant completely
 * so zero demo/test rows remain in the database.
 */
async function main(): Promise<void> {
  if (env.isProduction) {
    throw new Error('Refusing to run live reliability audit in production environment');
  }

  const results: CheckResult[] = [];
  let auditTenantId: string | null = null;
  let auditUserId: string | null = null;

  const record = (name: string, passed: boolean, details: string) => {
    results.push({ name, passed, details });
  };

  try {
    await connectDatabase();
    await connectRedis();
    await connectRateLimitRedis();

    // 1. Database Connectivity
    const dbHealth = await checkDatabaseHealth();
    record('1. PostgreSQL connectivity', dbHealth.status === 'up', JSON.stringify(dbHealth));

    // 2. Redis Connectivity
    const redisHealth = await checkRedisHealth();
    record('2. Redis connectivity', redisHealth.status === 'up', JSON.stringify(redisHealth));

    // 3. Elasticsearch Connectivity & Index Mapping
    const esClient = getElasticsearchClient();
    await esClient.ping();
    await ensureEmailIndexExists();
    record('3. Elasticsearch connectivity & index mapping', true, env.ELASTICSEARCH_INDEX_EMAILS);

    // Provision isolated temporary audit tenant + user (deleted in finally)
    const suffix = crypto.randomBytes(6).toString('hex');
    const user = await prisma.user.create({
      data: {
        email: `audit-${suffix}@zapmail.local`,
        name: 'Audit Runner',
      },
    });
    auditUserId = user.id;

    const tenant = await prisma.tenant.create({
      data: { name: `Audit Tenant ${suffix}` },
    });
    auditTenantId = tenant.id;

    await prisma.tenantMembership.create({
      data: { tenantId: tenant.id, userId: user.id, role: TenantRole.OWNER },
    });

    // 4. Real Ethereal SMTP Provisioning & Verification
    const ethereal = await nodemailer.createTestAccount();
    const sender = await createTenantSender(tenant.id, {
      email: ethereal.user,
      displayName: 'Audit Ethereal Sender',
      smtpHost: ethereal.smtp.host,
      smtpPort: ethereal.smtp.port,
      smtpSecure: ethereal.smtp.secure,
      smtpUsername: ethereal.user,
      smtpPassword: ethereal.pass,
      hourlyLimit: 5,
      minDelayMs: 2000,
      isDefault: true,
    });
    record(
      '4. Multi-sender Ethereal SMTP provisioning & verification',
      sender.status === SenderStatus.ACTIVE,
      `senderId=${sender.id}`,
    );

    // 5. TEST 1 + TEST 3: Future Email Scheduling + Idempotency Replay
    const futureStart = new Date(Date.now() + 10 * 60 * 1000);
    const idemKey = `audit-idem-${suffix}`;
    const firstSchedule = await scheduleEmailCampaign({
      tenantId: tenant.id,
      userId: user.id,
      idempotencyKey: idemKey,
      input: {
        senderId: sender.id,
        recipients: ['Recipient1@Example.com', 'recipient1@example.com', 'recipient2@example.com'],
        subject: `Audit Future Email ${suffix}`,
        bodyHtml: '<p>Audit future body</p>',
        bodyText: 'Audit future body',
        startAt: futureStart,
        delayBetweenEmailsMs: 500,
        hourlyLimit: 5,
        attachmentIds: [],
      },
      uploadedFiles: [],
    });

    const replaySchedule = await scheduleEmailCampaign({
      tenantId: tenant.id,
      userId: user.id,
      idempotencyKey: idemKey,
      input: {
        senderId: sender.id,
        recipients: ['Recipient1@Example.com', 'recipient1@example.com', 'recipient2@example.com'],
        subject: `Audit Future Email ${suffix}`,
        bodyHtml: '<p>Audit future body</p>',
        bodyText: 'Audit future body',
        startAt: futureStart,
        delayBetweenEmailsMs: 500,
        hourlyLimit: 5,
        attachmentIds: [],
      },
      uploadedFiles: [],
    });

    record(
      '5. Future scheduling, deduplication & API idempotency (TEST 1 & TEST 3)',
      firstSchedule.data.totalRecipients === 2 &&
        replaySchedule.replayed === true &&
        replaySchedule.data.campaignId === firstSchedule.data.campaignId,
      `campaignId=${firstSchedule.data.campaignId}, recipients=${firstSchedule.data.totalRecipients}, replayed=${replaySchedule.replayed}`,
    );

    // 6. TEST 2: Missing Delayed Job Recovery (simulates Redis job loss / restart)
    await prisma.emailMessage.updateMany({
      where: { tenantId: tenant.id, campaignId: firstSchedule.data.campaignId },
      data: { status: EmailStatus.QUEUED },
    });
    const recResult = await reconcileMissingDelayedJobs('audit-live');
    const recoveredJob = await emailDispatchQueue.getJob(
      `email-${firstSchedule.data.emailIds[0]}`,
    );
    const jobState = recoveredJob ? await recoveredJob.getState() : 'missing';
    record(
      '6. Persistent delayed-job recovery after restart (TEST 2)',
      recResult.requeuedCount >= 2 && jobState === 'delayed',
      `requeued=${recResult.requeuedCount}, bullmqState=${jobState}`,
    );

    // Remove the audit BullMQ jobs so they never fire later
    for (const eid of firstSchedule.data.emailIds) {
      const j = await emailDispatchQueue.getJob(`email-${eid}`);
      await j?.remove();
    }

    // 7. TEST 5 & TEST 6: Atomic Redis Lua Rate Limiter (1,000+ burst simulation without sending 1,000 Ethereal emails)
    const burstSenderId = crypto.randomUUID();
    const burstCampaignId = crypto.randomUUID();
    let allowedCount = 0;
    let deferredCount = 0;
    let firstEventEmitted = 0;
    for (let i = 0; i < 1005; i += 1) {
      const decision = await reserveEmailSendSlot({
        tenantId: tenant.id,
        senderId: burstSenderId,
        campaignId: burstCampaignId,
        emailId: crypto.randomUUID(),
        senderHourlyLimit: 5,
        senderMinDelayMs: 0,
        campaignHourlyLimit: 5,
        campaignDelayBetweenEmailsMs: 0,
      });
      if (decision.allowed) {
        allowedCount += 1;
      } else {
        deferredCount += 1;
        if (decision.shouldEmitEvent) firstEventEmitted += 1;
      }
    }
    record(
      '7. Atomic Redis Lua 1000+ burst & hourly cap enforcement (TEST 5 & TEST 6)',
      allowedCount <= 5 && allowedCount + deferredCount === 1005 && firstEventEmitted <= 1,
      `allowed=${allowedCount}, deferred=${deferredCount}, quotaEventsEmitted=${firstEventEmitted}`,
    );

    // 8. TEST 11: Elasticsearch Indexing & Tenant-Isolated Search
    await syncEmailsToElasticsearch({
      tenantId: tenant.id,
      emailIds: firstSchedule.data.emailIds,
    });
    await esClient.indices.refresh({ index: env.ELASTICSEARCH_INDEX_EMAILS });
    const searchRes = await searchTenantEmails(tenant.id, {
      q: suffix,
      dateField: 'scheduledAt',
      page: 1,
      limit: 10,
      sortBy: 'relevance',
      sortOrder: 'desc',
    });
    const crossTenantRes = await searchTenantEmails(crypto.randomUUID(), {
      q: suffix,
      dateField: 'scheduledAt',
      page: 1,
      limit: 10,
      sortBy: 'relevance',
      sortOrder: 'desc',
    });
    record(
      '8. Elasticsearch indexing & strict tenant search isolation (TEST 11)',
      searchRes.engine === 'elasticsearch' &&
        searchRes.items.length === 2 &&
        crossTenantRes.items.length === 0,
      `engine=${searchRes.engine}, ownHits=${searchRes.items.length}, crossTenantHits=${crossTenantRes.items.length}`,
    );

    // Clean up indexed audit docs from ES
    for (const eid of firstSchedule.data.emailIds) {
      await esClient
        .delete({ index: env.ELASTICSEARCH_INDEX_EMAILS, id: eid })
        .catch(() => undefined);
    }
  } finally {
    if (auditTenantId) {
      await prisma.tenant.delete({ where: { id: auditTenantId } }).catch(() => undefined);
    }
    if (auditUserId) {
      await prisma.user.delete({ where: { id: auditUserId } }).catch(() => undefined);
    }
    senderTransportPool.closeAll();
    await Promise.allSettled([
      closeEmailDispatchQueue(),
      closeSlackNotificationsQueue(),
      closeSearchIndexingQueue(),
      closeElasticsearchClient(),
      disconnectRateLimitRedis(),
      disconnectRedis(),
      disconnectDatabase(),
    ]);
  }

  const allPassed = results.every((r) => r.passed);
  console.log(JSON.stringify({ allPassed, checks: results }, null, 2));
  if (!allPassed) {
    process.exitCode = 1;
  }
}

void main().catch((error) => {
  console.error('Live reliability audit failed:', error);
  process.exit(1);
});
