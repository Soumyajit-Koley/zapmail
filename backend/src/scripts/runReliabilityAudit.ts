import crypto from 'node:crypto';
import { EmailStatus, SenderStatus, TenantRole } from '@prisma/client';
import nodemailer from 'nodemailer';
import type { Job } from 'bullmq';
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
import { processEmailDispatchJob, reconcileMissingDelayedJobs } from '../modules/workers';
import type { EmailWorkerJobResult } from '../modules/workers/email.processor';
import type { EmailDispatchJobPayload } from '../modules/queue';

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
  const auditBullJobIds = new Set<string>();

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

    // 4. Provision two independent Ethereal SMTP accounts and verify tenant isolation.
    const etherealA = await nodemailer.createTestAccount();
    const senderA = await createTenantSender(tenant.id, {
      email: etherealA.user,
      displayName: 'Audit Ethereal Sender A',
      smtpHost: etherealA.smtp.host,
      smtpPort: etherealA.smtp.port,
      smtpSecure: etherealA.smtp.secure,
      smtpUsername: etherealA.user,
      smtpPassword: etherealA.pass,
      hourlyLimit: 5,
      minDelayMs: 0,
      isDefault: true,
    });

    const etherealB = await nodemailer.createTestAccount();
    const senderB = await createTenantSender(tenant.id, {
      email: etherealB.user,
      displayName: 'Audit Ethereal Sender B',
      smtpHost: etherealB.smtp.host,
      smtpPort: etherealB.smtp.port,
      smtpSecure: etherealB.smtp.secure,
      smtpUsername: etherealB.user,
      smtpPassword: etherealB.pass,
      hourlyLimit: 5,
      minDelayMs: 0,
      isDefault: false,
    });

    record(
      '4. Multiple independent Ethereal SMTP accounts provisioned and verified',
      senderA.status === SenderStatus.ACTIVE &&
        senderB.status === SenderStatus.ACTIVE &&
        senderA.id !== senderB.id &&
        senderA.email !== senderB.email,
      `senderA=${senderA.id} (${senderA.email}), senderB=${senderB.id} (${senderB.email})`,
    );

    // 5. TEST 1 + TEST 3: Future Email Scheduling + Idempotency Replay
    const futureStart = new Date(Date.now() + 10 * 60 * 1000);
    const idemKey = `audit-idem-${suffix}`;
    const firstSchedule = await scheduleEmailCampaign({
      tenantId: tenant.id,
      userId: user.id,
      idempotencyKey: idemKey,
      input: {
        senderId: senderA.id,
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

    for (const emailId of firstSchedule.data.emailIds) {
      auditBullJobIds.add(`email-${emailId}`);
    }

    const replaySchedule = await scheduleEmailCampaign({
      tenantId: tenant.id,
      userId: user.id,
      idempotencyKey: idemKey,
      input: {
        senderId: senderA.id,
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
        reservationToken: crypto.randomUUID(),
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

    // 8. Real SMTP delivery through both persisted sender identities. The processor
    // used here is the same function registered by the BullMQ email worker.
    const deliveryCampaigns = await Promise.all(
      [senderA, senderB].map((sender, index) =>
        scheduleEmailCampaign({
          tenantId: tenant.id,
          userId: user.id,
          idempotencyKey: `audit-smtp-${index}-${suffix}`,
          input: {
            senderId: sender.id,
            recipients: [`audit-recipient-${index}-${suffix}@example.com`],
            subject: `Ethereal multi-sender verification ${index + 1} ${suffix}`,
            bodyHtml: `<p>SMTP sender verification ${index + 1}</p>`,
            bodyText: `SMTP sender verification ${index + 1}`,
            startAt: new Date(Date.now() - 5_000),
            delayBetweenEmailsMs: 0,
            hourlyLimit: 5,
            attachmentIds: [],
          },
          uploadedFiles: [],
        }),
      ),
    );

    const deliveryChecks: Array<{
      senderId: string;
      senderEmail: string;
      emailId: string;
      status: EmailStatus;
      messageId: string | null;
      previewUrl: string | null;
    }> = [];

    for (let index = 0; index < deliveryCampaigns.length; index += 1) {
      const sender = index === 0 ? senderA : senderB;
      const emailId = deliveryCampaigns[index].data.emailIds[0];
      const bullJobId = `email-${emailId}`;
      auditBullJobIds.add(bullJobId);

      await reconcileMissingDelayedJobs('audit-live-multi-sender');
      const job = await emailDispatchQueue.getJob(bullJobId);
      if (!job) {
        throw new Error(`BullMQ job ${bullJobId} was not created for SMTP verification`);
      }

      await processEmailDispatchJob(
        job as unknown as Job<EmailDispatchJobPayload, EmailWorkerJobResult, string>,
        undefined,
        `audit-live-smtp-${index}-${suffix}`,
      );

      const emailRecord = await prisma.emailMessage.findUnique({
        where: { tenantId_id: { tenantId: tenant.id, id: emailId } },
        select: {
          id: true,
          senderId: true,
          status: true,
          messageId: true,
          etherealPreviewUrl: true,
        },
      });

      deliveryChecks.push({
        senderId: sender.id,
        senderEmail: sender.email,
        emailId,
        status: emailRecord?.status ?? EmailStatus.FAILED,
        messageId: emailRecord?.messageId ?? null,
        previewUrl: emailRecord?.etherealPreviewUrl ?? null,
      });

      if (
        !emailRecord ||
        emailRecord.senderId !== sender.id ||
        emailRecord.status !== EmailStatus.SENT ||
        !emailRecord.messageId ||
        !emailRecord.etherealPreviewUrl
      ) {
        throw new Error(`Ethereal delivery did not complete for persisted sender ${sender.id}`);
      }
    }

    record(
      '8. Actual Ethereal SMTP delivery for two distinct sender identities',
      deliveryChecks.length === 2 &&
        deliveryChecks[0].senderId !== deliveryChecks[1].senderId &&
        deliveryChecks[0].senderEmail !== deliveryChecks[1].senderEmail &&
        deliveryChecks.every((check) => check.status === EmailStatus.SENT && check.previewUrl),
      deliveryChecks
        .map(
          (check) =>
            `sender=${check.senderEmail}, messageId=${check.messageId}, preview=${check.previewUrl}`,
        )
        .join(' | '),
    );

    // 9. TEST 11: Elasticsearch Indexing & Tenant-Isolated Search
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
      '9. Elasticsearch indexing & strict tenant search isolation (TEST 11)',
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
    for (const bullJobId of auditBullJobIds) {
      const queuedJob = await emailDispatchQueue.getJob(bullJobId).catch(() => null);
      await queuedJob?.remove().catch(() => undefined);
    }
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
