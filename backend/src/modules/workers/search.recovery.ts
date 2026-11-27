import { OutboxEventStatus } from '@prisma/client';
import { prisma, withTransaction } from '../../database';
import { env } from '../../config/env';
import { logger } from '../../config/logger';
import { OUTBOX_EVENT_TYPES, OUTBOX_NOTIFY_CHANNEL } from '../outbox/outbox.constants';
import { searchIndexingQueue } from '../queue/search.queue';

const SEARCH_RECOVERY_BATCH_SIZE = 500;

export function resolveSearchOutboxEventId(job: {
  id?: string;
  data?: { outboxEventId?: string };
}): string | undefined {
  if (job.data?.outboxEventId) return job.data.outboxEventId;
  const prefix = 'es-sync-';
  if (!job.id?.startsWith(prefix)) return undefined;
  const candidate = job.id.slice(prefix.length);
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    candidate,
  )
    ? candidate
    : undefined;
}

function computeSearchOutboxRetryDelayMs(nextAttempt: number): number {
  const exponential = env.SEARCH_INDEX_RETRY_DELAY_MS * 2 ** Math.max(0, nextAttempt - 1);
  return Math.min(exponential, env.OUTBOX_MAX_RETRY_DELAY_MS);
}

/**
 * Returns a published indexing outbox event to PENDING after its BullMQ job has
 * exhausted retries. The outbox publisher then reuses the same deterministic
 * BullMQ ID, removing only the retained failed job before enqueueing it again.
 * PostgreSQL remains the durable source of retry state.
 */
export async function rescheduleExhaustedSearchIndexEvent(
  outboxEventId: string,
  reason: string,
): Promise<boolean> {
  return withTransaction(async (tx) => {
    const event = await tx.outboxEvent.findUnique({
      where: { id: outboxEventId },
      select: {
        id: true,
        eventType: true,
        status: true,
        processingAttempts: true,
        maxAttempts: true,
      },
    });

    if (
      !event ||
      event.eventType !== OUTBOX_EVENT_TYPES.EMAIL_SEARCH_INDEX_SYNC ||
      event.status !== OutboxEventStatus.PUBLISHED
    ) {
      return false;
    }

    const nextAttempt = event.processingAttempts + 1;
    const exhausted = nextAttempt >= event.maxAttempts;
    const now = new Date();
    const availableAt = exhausted
      ? now
      : new Date(now.getTime() + computeSearchOutboxRetryDelayMs(nextAttempt));

    const updated = await tx.outboxEvent.updateMany({
      where: {
        id: event.id,
        status: OutboxEventStatus.PUBLISHED,
        processingAttempts: event.processingAttempts,
      },
      data: {
        processingAttempts: { increment: 1 },
        status: exhausted ? OutboxEventStatus.FAILED : OutboxEventStatus.PENDING,
        availableAt,
        publishedAt: exhausted ? undefined : null,
        lastError: reason.slice(0, 1000),
      },
    });

    if (updated.count !== 1) return false;

    if (!exhausted) {
      // The NOTIFY is committed with the durable PENDING transition. If no
      // listener is connected, startup reconciliation will still find it.
      await tx.$executeRaw`SELECT pg_notify(${OUTBOX_NOTIFY_CHANNEL}, ${event.id})`;
    }

    const logContext = {
      outboxEventId: event.id,
      processingAttempt: nextAttempt,
      maxAttempts: event.maxAttempts,
      availableAt: exhausted ? undefined : availableAt.toISOString(),
    };
    if (exhausted) {
      logger.error(logContext, 'Elasticsearch indexing event exhausted durable processing attempts');
    } else {
      logger.warn(logContext, 'Returned exhausted Elasticsearch indexing event to transactional outbox for retry');
    }

    return true;
  });
}

/**
 * Recovers the narrow crash window where the BullMQ job became terminally failed
 * but the worker process exited before it could return the outbox event to PENDING.
 */
export async function reconcileFailedSearchIndexJobs(reason: string): Promise<number> {
  let start = 0;
  let reconciled = 0;

  while (true) {
    const failedJobs = await searchIndexingQueue.getFailed(
      start,
      start + SEARCH_RECOVERY_BATCH_SIZE - 1,
    );

    for (const job of failedJobs) {
      const outboxEventId = resolveSearchOutboxEventId(job);
      if (!outboxEventId) continue;

      const recovered = await rescheduleExhaustedSearchIndexEvent(
        outboxEventId,
        `Search job ${job.id ?? 'unknown'} failed during ${reason}: ${job.failedReason || 'unknown error'}`,
      );
      if (recovered) reconciled += 1;
    }

    if (failedJobs.length < SEARCH_RECOVERY_BATCH_SIZE) break;
    start += failedJobs.length;
  }

  if (reconciled > 0) {
    logger.warn(
      { reconciled, reason },
      'Reconciled terminally failed Elasticsearch jobs into the transactional outbox',
    );
  }

  return reconciled;
}

export async function markSearchIndexEventPermanentlyFailed(
  outboxEventId: string,
  reason: string,
): Promise<void> {
  await prisma.outboxEvent.updateMany({
    where: {
      id: outboxEventId,
      eventType: OUTBOX_EVENT_TYPES.EMAIL_SEARCH_INDEX_SYNC,
      status: OutboxEventStatus.PUBLISHED,
    },
    data: {
      status: OutboxEventStatus.FAILED,
      processingAttempts: { increment: 1 },
      lastError: reason.slice(0, 1000),
    },
  });
}
