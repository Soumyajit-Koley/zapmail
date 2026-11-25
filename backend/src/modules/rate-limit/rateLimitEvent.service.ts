import {
  OutboxEventStatus,
  Prisma,
  RateLimitType,
  SlackNotificationStatus,
} from '@prisma/client';
import { logger } from '../../config/logger';
import { withTenantTransaction } from '../../database';
import {
  OUTBOX_AGGREGATE_TYPES,
  OUTBOX_EVENT_TYPES,
  OUTBOX_NOTIFY_CHANNEL,
} from '../outbox/outbox.constants';
import type {
  RateLimitNotificationListener,
  RateLimitNotificationPayload,
  ReserveSendSlotDecision,
} from './rateLimit.types';

const notificationListeners = new Set<RateLimitNotificationListener>();

export function registerRateLimitNotificationListener(
  listener: RateLimitNotificationListener,
): () => void {
  notificationListeners.add(listener);
  return () => {
    notificationListeners.delete(listener);
  };
}

/**
 * Records a deduplicated RateLimitEvent when a sender (or campaign) first hits its
 * hourly quota in a UTC window and writes a durable OutboxEvent in the same
 * PostgreSQL transaction so Slack notifications survive crashes and restarts.
 */
export async function recordRateLimitQuotaReachedEvent(params: {
  tenantId: string;
  senderId: string;
  senderEmail: string;
  campaignId: string;
  emailId: string;
  workerId: string;
  decision: ReserveSendSlotDecision;
}): Promise<{ recorded: boolean; eventId?: string }> {
  const { decision } = params;

  if (
    !decision.shouldEmitEvent ||
    (decision.reason !== 'SENDER_HOURLY_LIMIT' &&
      decision.reason !== 'CAMPAIGN_HOURLY_LIMIT')
  ) {
    return { recorded: false };
  }

  const limitType =
    decision.reason === 'SENDER_HOURLY_LIMIT'
      ? RateLimitType.SENDER_HOURLY_LIMIT
      : RateLimitType.CAMPAIGN_HOURLY_LIMIT;

  const windowStart = new Date(decision.windowStartMs);
  const windowEnd = new Date(decision.windowEndMs);
  const deferredUntil = new Date(decision.retryAtMs);

  let createdId: string;
  try {
    const created = await withTenantTransaction(params.tenantId, async (tx) => {
      const rateLimitEvent = await tx.rateLimitEvent.create({
        data: {
          tenantId: params.tenantId,
          senderId: params.senderId,
          campaignId: params.campaignId,
          emailId: params.emailId,
          limitType,
          windowStart,
          windowEnd,
          currentCount: decision.currentCount,
          limitValue: decision.limitValue,
          deferredUntil,
          workerId: params.workerId,
          slackNotificationStatus:
            limitType === RateLimitType.SENDER_HOURLY_LIMIT
              ? SlackNotificationStatus.PENDING
              : null,
        },
        select: { id: true },
      });

      // Durable transactional outbox event guarantees Slack delivery survives restarts
      if (limitType === RateLimitType.SENDER_HOURLY_LIMIT) {
        const outboxEvent = await tx.outboxEvent.create({
          data: {
            tenantId: params.tenantId,
            aggregateType: OUTBOX_AGGREGATE_TYPES.RATE_LIMIT_EVENT,
            aggregateId: rateLimitEvent.id,
            eventType: OUTBOX_EVENT_TYPES.SLACK_RATE_LIMIT_NOTIFICATION,
            payload: {
              rateLimitEventId: rateLimitEvent.id,
              tenantId: params.tenantId,
              senderId: params.senderId,
              senderEmail: params.senderEmail,
              campaignId: params.campaignId,
              emailId: params.emailId,
              limitType: 'SENDER_HOURLY_LIMIT',
              currentCount: decision.currentCount,
              limitValue: decision.limitValue,
              windowStart: windowStart.toISOString(),
              windowEnd: windowEnd.toISOString(),
              deferredUntil: deferredUntil.toISOString(),
            } as unknown as Prisma.InputJsonValue,
            status: OutboxEventStatus.PENDING,
            availableAt: new Date(),
          },
          select: { id: true },
        });

        await tx.$executeRaw`SELECT pg_notify(${OUTBOX_NOTIFY_CHANNEL}, ${outboxEvent.id})`;
      }

      return rateLimitEvent;
    });
    createdId = created.id;
  } catch (error) {
    // PostgreSQL partial unique index prevents duplicates even if Redis restarted mid-window
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      logger.debug(
        {
          tenantId: params.tenantId,
          senderId: params.senderId,
          limitType,
          windowStart: windowStart.toISOString(),
        },
        'Suppressed duplicate rate-limit event for sender hourly window',
      );
      return { recorded: false };
    }
    throw error;
  }

  const payload: RateLimitNotificationPayload = {
    eventId: createdId,
    tenantId: params.tenantId,
    senderId: params.senderId,
    senderEmail: params.senderEmail,
    campaignId: params.campaignId,
    emailId: params.emailId,
    limitType:
      decision.reason === 'SENDER_HOURLY_LIMIT'
        ? 'SENDER_HOURLY_LIMIT'
        : 'CAMPAIGN_HOURLY_LIMIT',
    windowStart,
    windowEnd,
    currentCount: decision.currentCount,
    limitValue: decision.limitValue,
    deferredUntil,
    workerId: params.workerId,
  };

  logger.warn(
    {
      eventId: payload.eventId,
      tenantId: payload.tenantId,
      senderId: payload.senderId,
      senderEmail: payload.senderEmail,
      campaignId: payload.campaignId,
      limitType: payload.limitType,
      currentCount: payload.currentCount,
      limitValue: payload.limitValue,
      windowStart: windowStart.toISOString(),
      windowEnd: windowEnd.toISOString(),
      deferredUntil: deferredUntil.toISOString(),
      workerId: payload.workerId,
    },
    'Rate-limit quota reached for hourly window; subsequent sends deferred to next window',
  );

  for (const listener of notificationListeners) {
    try {
      await listener(payload);
    } catch (listenerError) {
      logger.error(
        { err: listenerError, eventId: createdId },
        'Rate-limit notification listener failed',
      );
    }
  }

  return { recorded: true, eventId: createdId };
}
