import { EmailStatus, OutboxEventStatus, Prisma } from '@prisma/client';
import { Client as PgClient } from 'pg';
import { z } from 'zod';
import { env } from '../../config/env';
import { logger } from '../../config/logger';
import { prisma, withTransaction } from '../../database';
import {
  enqueueEmailJobsBulk,
  enqueueSearchIndexSyncJob,
  enqueueSlackRateLimitNotificationJob,
} from '../queue';
import {
  OUTBOX_AGGREGATE_TYPES,
  OUTBOX_EVENT_TYPES,
  OUTBOX_NOTIFY_CHANNEL,
  type CampaignEmailsScheduledOutboxPayload,
} from './outbox.constants';
import { emitEmailSearchIndexOutboxInTx } from './outbox.helpers';

interface ClaimedOutboxRow {
  id: string;
  tenant_id: string;
  aggregate_type: string;
  aggregate_id: string;
  event_type: string;
  payload: unknown;
  attempts: number;
  max_attempts: number;
}

const campaignScheduledPayloadSchema = z.object({
  campaignId: z.string().uuid(),
  tenantId: z.string().uuid(),
  senderId: z.string().uuid(),
  jobs: z
    .array(
      z.object({
        emailId: z.string().uuid(),
        bullJobId: z.string().min(1),
        scheduledAt: z.string().datetime({ offset: true }),
      }),
    )
    .min(1),
});

const slackRateLimitPayloadSchema = z.object({
  rateLimitEventId: z.string().uuid(),
  tenantId: z.string().uuid(),
  senderId: z.string().uuid(),
  senderEmail: z.string().email(),
  campaignId: z.string().uuid().nullable(),
  emailId: z.string().uuid().nullable(),
  limitType: z.enum(['SENDER_HOURLY_LIMIT', 'CAMPAIGN_HOURLY_LIMIT']),
  currentCount: z.number().int().min(0),
  limitValue: z.number().int().min(1),
  pendingEmailCount: z.number().int().min(0).default(0),
  windowStart: z.string().datetime({ offset: true }),
  windowEnd: z.string().datetime({ offset: true }),
  deferredUntil: z.string().datetime({ offset: true }),
});

const emailSearchIndexPayloadSchema = z.object({
  tenantId: z.string().uuid(),
  emailIds: z.array(z.string().uuid()).min(1),
});

const RETRYABLE_OUTBOX_ERROR_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EPIPE',
  'EAI_AGAIN',
  'ENOTFOUND',
  'ECONNABORTED',
  'P1001', // Prisma: database server unreachable
  'P1002', // Prisma: database server timeout
  'P1008', // Prisma: operation timeout
  'P1017', // Prisma: server closed the connection
  'P2024', // Prisma: connection pool timeout
  'P2034', // Prisma: transaction conflict/deadlock
  '40001', // PostgreSQL serialization failure
  '40P01', // PostgreSQL deadlock detected
  '57P01', // PostgreSQL administrator shutdown
  '57P02', // PostgreSQL crash shutdown
  '57P03', // PostgreSQL cannot connect now
]);

/**
 * Infrastructure failures must remain retryable beyond maxAttempts. Otherwise
 * a temporary Redis outage can permanently strand a committed scheduling event.
 * Payload/schema errors remain bounded and eventually become FAILED for review.
 */
export function isTransientOutboxPublicationError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) {
    return false;
  }

  const candidate = error as {
    code?: unknown;
    message?: unknown;
    meta?: { code?: unknown };
  };
  const code =
    typeof candidate.code === 'string'
      ? candidate.code
      : typeof candidate.meta?.code === 'string'
        ? candidate.meta.code
        : undefined;

  if (code && RETRYABLE_OUTBOX_ERROR_CODES.has(code)) {
    return true;
  }

  const message = typeof candidate.message === 'string' ? candidate.message : '';
  return /ECONNREFUSED|ECONNRESET|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|EPIPE|EAI_AGAIN|ENOTFOUND|ECONNABORTED|connection (?:is )?closed|connection lost|socket (?:is )?closed|redis.*(?:unavailable|timeout|connection)|database server.*(?:unreachable|timeout)|connection pool timeout|deadlock detected|could not serialize|maxRetriesPerRequest|read only replica|LOADING|TRYAGAIN/i.test(
    message,
  );
}

export function computeOutboxRetryDelayMs(nextAttempt: number): number {
  const exponential = env.OUTBOX_BASE_RETRY_DELAY_MS * 2 ** Math.max(0, nextAttempt - 1);
  const jitter = Math.floor(Math.random() * 500);
  return Math.min(exponential + jitter, env.OUTBOX_MAX_RETRY_DELAY_MS);
}

/**
 * Publishes one claimed outbox event to BullMQ and transitions PostgreSQL state
 * ONLY after BullMQ confirms queue insertion.
 */
export async function processClaimedOutboxEvent(row: ClaimedOutboxRow): Promise<void> {
  try {
    if (row.event_type === OUTBOX_EVENT_TYPES.EMAIL_SEARCH_INDEX_SYNC) {
      const parsed = emailSearchIndexPayloadSchema.parse(row.payload);
      await enqueueSearchIndexSyncJob(row.id, {
        ...parsed,
        outboxEventId: row.id,
      });

      await prisma.outboxEvent.update({
        where: { id: row.id },
        data: {
          status: OutboxEventStatus.PUBLISHED,
          publishedAt: new Date(),
          lastError: null,
        },
      });

      logger.debug(
        {
          outboxEventId: row.id,
          tenantId: parsed.tenantId,
          emailCount: parsed.emailIds.length,
        },
        'Published Elasticsearch index sync event to BullMQ queue',
      );
      return;
    }

    if (row.event_type === OUTBOX_EVENT_TYPES.SLACK_RATE_LIMIT_NOTIFICATION) {
      const parsed = slackRateLimitPayloadSchema.parse(row.payload);
      await enqueueSlackRateLimitNotificationJob(parsed);

      await prisma.outboxEvent.update({
        where: { id: row.id },
        data: {
          status: OutboxEventStatus.PUBLISHED,
          publishedAt: new Date(),
          lastError: null,
        },
      });

      logger.info(
        {
          outboxEventId: row.id,
          tenantId: parsed.tenantId,
          rateLimitEventId: parsed.rateLimitEventId,
          senderId: parsed.senderId,
        },
        'Published Slack rate-limit notification event to BullMQ queue',
      );
      return;
    }

    if (row.event_type !== OUTBOX_EVENT_TYPES.CAMPAIGN_EMAILS_SCHEDULED) {
      throw new Error(`Unsupported outbox event type: ${row.event_type}`);
    }

    const parsed: CampaignEmailsScheduledOutboxPayload =
      campaignScheduledPayloadSchema.parse(row.payload);

    await enqueueEmailJobsBulk(
      parsed.jobs.map((job) => ({
        bullJobId: job.bullJobId,
        scheduledAtMs: new Date(job.scheduledAt).getTime(),
        payload: {
          emailId: job.emailId,
          campaignId: parsed.campaignId,
          tenantId: parsed.tenantId,
          senderId: parsed.senderId,
          scheduledAt: job.scheduledAt,
        },
      })),
    );

    const emailIds = parsed.jobs.map((j) => j.emailId);
    const publishedAt = new Date();

    await withTransaction(async (tx) => {
      await tx.outboxEvent.update({
        where: { id: row.id },
        data: {
          status: OutboxEventStatus.PUBLISHED,
          publishedAt,
          lastError: null,
        },
      });

      const updated = await tx.emailMessage.updateMany({
        where: {
          tenantId: parsed.tenantId,
          campaignId: parsed.campaignId,
          id: { in: emailIds },
          status: EmailStatus.SCHEDULED,
        },
        data: {
          status: EmailStatus.QUEUED,
          esVersion: { increment: 1 },
        },
      });

      if (updated && updated.count > 0) {
        await emitEmailSearchIndexOutboxInTx(tx, {
          tenantId: parsed.tenantId,
          aggregateType: OUTBOX_AGGREGATE_TYPES.EMAIL_CAMPAIGN,
          aggregateId: parsed.campaignId,
          emailIds,
        });
      }
    });

    logger.info(
      {
        outboxEventId: row.id,
        tenantId: parsed.tenantId,
        campaignId: parsed.campaignId,
        queuedCount: emailIds.length,
      },
      'Published outbox event to BullMQ delayed queue',
    );
  } catch (error) {
    const nextAttempt = row.attempts + 1;
    const errorMessage =
      error instanceof Error ? error.message.slice(0, 1000) : 'Outbox publish failed';
    const retryableInfrastructureFailure = isTransientOutboxPublicationError(error);
    const exhausted = !retryableInfrastructureFailure && nextAttempt >= row.max_attempts;
    const retryDelayMs = computeOutboxRetryDelayMs(nextAttempt);
    const nextAvailableAt = new Date(Date.now() + retryDelayMs);

    await prisma.outboxEvent.update({
      where: { id: row.id },
      data: {
        status: exhausted ? OutboxEventStatus.FAILED : OutboxEventStatus.PENDING,
        attempts: nextAttempt,
        availableAt: exhausted ? new Date() : nextAvailableAt,
        lastError: errorMessage,
      },
    });

    logger.error(
      {
        err: error,
        outboxEventId: row.id,
        tenantId: row.tenant_id,
        attempt: nextAttempt,
        maxAttempts: row.max_attempts,
        exhausted,
        nextAvailableAt: exhausted ? undefined : nextAvailableAt.toISOString(),
      },
      exhausted
        ? 'Outbox event permanently failed after max publish attempts'
        : 'Outbox publish failed; scheduled retry with exponential backoff',
    );
  }
}

export async function requeuePreviouslyFailedTransientEvents(): Promise<number> {
  // Older deployments could mark an event FAILED after maxAttempts even when
  // Redis was temporarily unavailable. Requeue only recognizable infrastructure
  // failures; malformed payloads and unsupported event types remain terminal.
  const requeued = await prisma.$executeRaw`
    UPDATE outbox_events
    SET status = 'pending'::outbox_event_status,
        available_at = NOW(),
        updated_at = NOW()
    WHERE status = 'failed'::outbox_event_status
      AND last_error ~* '(ECONNREFUSED|ECONNRESET|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|EPIPE|EAI_AGAIN|ENOTFOUND|ECONNABORTED|57P01|57P02|57P03|redis|connection (is )?closed|connection lost|socket (is )?closed|timeout|database server|connection pool|deadlock|could not serialize|LOADING|TRYAGAIN)'
  `;

  if (requeued > 0) {
    logger.warn(
      { requeuedCount: requeued },
      'Requeued previously failed outbox events caused by transient infrastructure errors',
    );
  }

  return requeued;
}

export class OutboxPublisher {
  private pgListener: PgClient | null = null;
  private retryTimer: NodeJS.Timeout | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private isRunning = false;
  private isDraining = false;
  private drainRequested = false;

  public async start(): Promise<void> {
    if (this.isRunning) return;
    this.isRunning = true;

    // LISTEN/NOTIFY is an acceleration mechanism, not the durable source of
    // pending work. A transient listener connection failure must not prevent
    // the publisher from starting its database-backed drain/retry loop.
    try {
      await this.connectPgListener();
    } catch (error) {
      logger.warn(
        { err: error },
        'Initial PostgreSQL outbox listener connection failed; publisher will drain and reconnect with one-shot retries',
      );
      this.schedulePgReconnect();
    }

    await this.triggerDrain('startup-reconciliation');
  }

  public async stop(): Promise<void> {
    this.isRunning = false;

    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    if (this.pgListener) {
      const client = this.pgListener;
      this.pgListener = null;
      await client.end().catch(() => undefined);
    }

    logger.info('Transactional outbox publisher stopped');
  }

  public async triggerDrain(reason: string): Promise<void> {
    if (!this.isRunning) return;

    if (this.isDraining) {
      this.drainRequested = true;
      return;
    }

    this.isDraining = true;
    try {
      do {
        this.drainRequested = false;
        await this.drainUntilEmpty(reason);
      } while (this.drainRequested && this.isRunning);

      await this.scheduleNextRetryTimerIfNeeded();
    } catch (error) {
      logger.error({ err: error, reason }, 'Outbox drain cycle failed');
      this.scheduleOneShotTimer(env.OUTBOX_BASE_RETRY_DELAY_MS, 'drain-error-recovery');
    } finally {
      this.isDraining = false;
    }
  }

  private async connectPgListener(): Promise<void> {
    if (!this.isRunning) return;

    const client = new PgClient({ connectionString: env.DATABASE_URL });
    this.pgListener = client;

    client.on('notification', (msg) => {
      if (msg.channel === OUTBOX_NOTIFY_CHANNEL) {
        void this.triggerDrain('pg-notify');
      }
    });

    client.on('error', (error) => {
      logger.error({ err: error }, 'PostgreSQL outbox LISTEN client error');
      this.schedulePgReconnect();
    });

    client.on('end', () => {
      if (this.isRunning) {
        logger.warn('PostgreSQL outbox LISTEN connection ended; scheduling reconnect');
        this.schedulePgReconnect();
      }
    });

    try {
      await client.connect();
      await client.query(`LISTEN ${OUTBOX_NOTIFY_CHANNEL}`);
      logger.info(
        { channel: OUTBOX_NOTIFY_CHANNEL },
        'Outbox publisher listening for PostgreSQL notifications',
      );
    } catch (error) {
      if (this.pgListener === client) {
        this.pgListener = null;
      }
      await client.end().catch(() => undefined);
      throw error;
    }
  }

  private schedulePgReconnect(): void {
    if (!this.isRunning || this.reconnectTimer) return;

    if (this.pgListener) {
      const stale = this.pgListener;
      this.pgListener = null;
      void stale.end().catch(() => undefined);
    }

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.connectPgListener()
        .then(() => this.triggerDrain('pg-reconnected'))
        .catch((error) => {
          logger.error({ err: error }, 'Outbox LISTEN reconnect attempt failed');
          this.schedulePgReconnect();
        });
    }, 3_000);
    this.reconnectTimer.unref();
  }

  private async reclaimStaleProcessingEvents(): Promise<number> {
    const staleBefore = new Date(Date.now() - env.OUTBOX_STALE_LOCK_MS);
    const result = await prisma.outboxEvent.updateMany({
      where: {
        status: OutboxEventStatus.PROCESSING,
        updatedAt: { lt: staleBefore },
      },
      data: {
        status: OutboxEventStatus.PENDING,
        availableAt: new Date(),
      },
    });

    if (result.count > 0) {
      logger.warn(
        { reclaimedCount: result.count },
        'Reclaimed stale PROCESSING outbox events after worker restart/crash',
      );
    }

    return result.count;
  }

  private async claimPendingBatch(): Promise<ClaimedOutboxRow[]> {
    return withTransaction(async (tx) =>
      tx.$queryRaw<ClaimedOutboxRow[]>(Prisma.sql`
        WITH next_batch AS (
          SELECT id
          FROM outbox_events
          WHERE status = 'pending'::outbox_event_status
            AND available_at <= NOW()
          ORDER BY created_at ASC
          FOR UPDATE SKIP LOCKED
          LIMIT ${env.OUTBOX_BATCH_SIZE}
        )
        UPDATE outbox_events o
        SET status = 'processing'::outbox_event_status,
            updated_at = NOW()
        FROM next_batch
        WHERE o.id = next_batch.id
        RETURNING
          o.id,
          o.tenant_id,
          o.aggregate_type,
          o.aggregate_id,
          o.event_type,
          o.payload,
          o.attempts,
          o.max_attempts
      `),
    );
  }

  private async drainUntilEmpty(reason: string): Promise<void> {
    await requeuePreviouslyFailedTransientEvents();
    await this.reclaimStaleProcessingEvents();

    while (this.isRunning) {
      const batch = await this.claimPendingBatch();
      if (batch.length === 0) break;

      logger.debug({ batchSize: batch.length, reason }, 'Claimed outbox batch for publication');

      for (const row of batch) {
        if (!this.isRunning) break;
        await processClaimedOutboxEvent(row);
      }
    }
  }

  private async scheduleNextRetryTimerIfNeeded(): Promise<void> {
    if (!this.isRunning) return;

    const [nextPending, oldestProcessing] = await Promise.all([
      prisma.outboxEvent.findFirst({
        where: { status: OutboxEventStatus.PENDING },
        orderBy: { availableAt: 'asc' },
        select: { availableAt: true },
      }),
      prisma.outboxEvent.findFirst({
        where: { status: OutboxEventStatus.PROCESSING },
        orderBy: { updatedAt: 'asc' },
        select: { updatedAt: true },
      }),
    ]);

    const wakeAtCandidates: Array<{ at: number; reason: string }> = [];
    if (nextPending) {
      wakeAtCandidates.push({
        at: nextPending.availableAt.getTime(),
        reason: 'outbox-backoff-retry',
      });
    }
    if (oldestProcessing) {
      wakeAtCandidates.push({
        at: oldestProcessing.updatedAt.getTime() + env.OUTBOX_STALE_LOCK_MS,
        reason: 'outbox-stale-processing-recovery',
      });
    }

    if (wakeAtCandidates.length === 0) return;

    const nextWake = wakeAtCandidates.sort((a, b) => a.at - b.at)[0];
    const delayMs = Math.max(100, nextWake.at - Date.now());
    this.scheduleOneShotTimer(delayMs, nextWake.reason);
  }

  private scheduleOneShotTimer(delayMs: number, reason: string): void {
    if (!this.isRunning) return;
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
    }

    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.triggerDrain(reason);
    }, delayMs);
    this.retryTimer.unref();
  }
}

export const outboxPublisher = new OutboxPublisher();
