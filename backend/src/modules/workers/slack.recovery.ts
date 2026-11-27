import { SlackNotificationStatus } from '@prisma/client';
import { z } from 'zod';
import { logger } from '../../config/logger';
import { prisma } from '../../database';
import {
  OUTBOX_AGGREGATE_TYPES,
  OUTBOX_EVENT_TYPES,
} from '../outbox/outbox.constants';
import {
  buildSlackRateLimitBullJobId,
  enqueueSlackRateLimitNotificationJob,
  slackNotificationsQueue,
} from '../queue';
import type { SlackRateLimitNotificationJobPayload } from '../slack/slack.types';

const RECOVERY_BATCH_SIZE = 500;

const slackNotificationPayloadSchema = z.object({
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

const IN_FLIGHT_JOB_STATES = new Set([
  'active',
  'waiting',
  'waiting-children',
  'delayed',
  'prioritized',
  'paused',
]);

/**
 * Reconstructs Slack jobs from the durable RateLimitEvent + transactional
 * outbox payload when Redis loses a published job or BullMQ exhausts attempts
 * before the webhook side-effect boundary. A pre-dispatch claim can be safely
 * relinquished on startup/reconnect even if its lease has not expired: a worker
 * whose token is fenced by that update cannot pass the webhook-start marker. Once
 * delivery may have started, an expired claim is moved to UNKNOWN and is never
 * re-enqueued.
 */
export async function reconcileSlackNotificationJobs(reason: string): Promise<{
  enqueued: number;
  markedUnknown: number;
  preserved: number;
}> {
  let cursorId: string | undefined;
  let enqueued = 0;
  let markedUnknown = 0;
  let preserved = 0;

  while (true) {
    const now = new Date();
    const events = await prisma.rateLimitEvent.findMany({
      where: {
        ...(cursorId ? { id: { gt: cursorId } } : {}),
        OR: [
          { slackNotificationStatus: SlackNotificationStatus.PENDING },
          {
            slackNotificationStatus: SlackNotificationStatus.SENDING,
            slackDeliveryStartedAt: null,
          },
          {
            slackNotificationStatus: SlackNotificationStatus.SENDING,
            slackDeliveryStartedAt: { not: null },
            OR: [
              { slackDeliveryLeaseUntil: null },
              { slackDeliveryLeaseUntil: { lte: now } },
            ],
          },
        ],
      },
      orderBy: { id: 'asc' },
      take: RECOVERY_BATCH_SIZE,
      select: {
        id: true,
        tenantId: true,
        slackNotificationStatus: true,
        slackDeliveryClaimToken: true,
        slackDeliveryLeaseUntil: true,
        slackDeliveryStartedAt: true,
      },
    });

    if (events.length === 0) break;

    for (const event of events) {
      cursorId = event.id;
      let eligibleForQueueRecovery = event.slackNotificationStatus === SlackNotificationStatus.PENDING;

      if (
        event.slackNotificationStatus === SlackNotificationStatus.PENDING &&
        event.slackDeliveryStartedAt
      ) {
        const changed = await prisma.rateLimitEvent.updateMany({
          where: {
            id: event.id,
            tenantId: event.tenantId,
            slackNotificationStatus: SlackNotificationStatus.PENDING,
            slackDeliveryStartedAt: { not: null },
          },
          data: {
            slackNotificationStatus: SlackNotificationStatus.UNKNOWN,
            slackDeliveryClaimToken: null,
            slackDeliveryLeaseUntil: null,
            slackNotificationError:
              'Slack event was pending despite a previous webhook dispatch marker; delivery outcome is unknown and automatic resend was suppressed.',
          },
        });
        if (changed.count === 1) markedUnknown += 1;
        continue;
      }

      if (event.slackNotificationStatus === SlackNotificationStatus.SENDING) {
        if (event.slackDeliveryStartedAt) {
          const jobId = buildSlackRateLimitBullJobId(event.id);
          const existingJob = await slackNotificationsQueue.getJob(jobId);
          const state = existingJob ? await existingJob.getState() : 'missing';
          const leaseIsActive = (event.slackDeliveryLeaseUntil?.getTime() ?? 0) > now.getTime();
          if (leaseIsActive && IN_FLIGHT_JOB_STATES.has(state)) {
            preserved += 1;
            continue;
          }

          const changed = await prisma.rateLimitEvent.updateMany({
            where: {
              id: event.id,
              tenantId: event.tenantId,
              slackNotificationStatus: SlackNotificationStatus.SENDING,
              slackDeliveryClaimToken: event.slackDeliveryClaimToken,
              slackDeliveryStartedAt: { not: null },
            },
            data: {
              slackNotificationStatus: SlackNotificationStatus.UNKNOWN,
              slackDeliveryClaimToken: null,
              slackDeliveryLeaseUntil: null,
              slackNotificationError:
                'Slack webhook dispatch may have started but no live queue execution can safely complete it; outcome is unknown and automatic resend was suppressed.',
            },
          });
          if (changed.count === 1) {
            markedUnknown += 1;
            logger.error(
              { tenantId: event.tenantId, rateLimitEventId: event.id, reason, queueJobState: state },
              'Reconciled ambiguous Slack notification as UNKNOWN; no duplicate webhook will be sent',
            );
          }
          continue;
        }

        const reclaimed = await prisma.rateLimitEvent.updateMany({
          where: {
            id: event.id,
            tenantId: event.tenantId,
            slackNotificationStatus: SlackNotificationStatus.SENDING,
            slackDeliveryClaimToken: event.slackDeliveryClaimToken,
            slackDeliveryStartedAt: null,
          },
          data: {
            slackNotificationStatus: SlackNotificationStatus.PENDING,
            slackDeliveryClaimToken: null,
            slackDeliveryLeaseUntil: null,
          },
        });
        eligibleForQueueRecovery = reclaimed.count === 1;
      }

      if (!eligibleForQueueRecovery) continue;

      const outboxEvent = await prisma.outboxEvent.findFirst({
        where: {
          tenantId: event.tenantId,
          aggregateType: OUTBOX_AGGREGATE_TYPES.RATE_LIMIT_EVENT,
          aggregateId: event.id,
          eventType: OUTBOX_EVENT_TYPES.SLACK_RATE_LIMIT_NOTIFICATION,
        },
        select: { payload: true },
      });

      if (!outboxEvent) {
        await prisma.rateLimitEvent.updateMany({
          where: {
            id: event.id,
            tenantId: event.tenantId,
            slackNotificationStatus: SlackNotificationStatus.PENDING,
          },
          data: {
            slackNotificationStatus: SlackNotificationStatus.FAILED,
            slackNotificationError: 'Transactional Slack notification outbox payload is missing; operator review required.',
          },
        });
        logger.error(
          { tenantId: event.tenantId, rateLimitEventId: event.id, reason },
          'Cannot reconstruct Slack notification because its transactional outbox event is missing',
        );
        continue;
      }

      const parsed = slackNotificationPayloadSchema.safeParse(outboxEvent.payload);
      if (!parsed.success) {
        await prisma.rateLimitEvent.updateMany({
          where: {
            id: event.id,
            tenantId: event.tenantId,
            slackNotificationStatus: SlackNotificationStatus.PENDING,
          },
          data: {
            slackNotificationStatus: SlackNotificationStatus.FAILED,
            slackNotificationError: 'Transactional Slack notification outbox payload is invalid; operator review required.',
          },
        });
        logger.error(
          { tenantId: event.tenantId, rateLimitEventId: event.id, reason, issues: parsed.error.issues },
          'Cannot reconstruct Slack notification because its outbox payload is invalid',
        );
        continue;
      }

      const payload = parsed.data as SlackRateLimitNotificationJobPayload;
      const jobId = buildSlackRateLimitBullJobId(event.id);
      const existingJob = await slackNotificationsQueue.getJob(jobId);
      if (existingJob) {
        const state = await existingJob.getState();
        if (IN_FLIGHT_JOB_STATES.has(state)) {
          preserved += 1;
          continue;
        }
        if (state === 'completed') {
          // A completed job with a still-PENDING database notification is an
          // inconsistent/ambiguous acknowledgement; never risk a second post.
          const changed = await prisma.rateLimitEvent.updateMany({
            where: {
              id: event.id,
              tenantId: event.tenantId,
              slackNotificationStatus: SlackNotificationStatus.PENDING,
            },
            data: {
              slackNotificationStatus: SlackNotificationStatus.UNKNOWN,
              slackNotificationError:
                'BullMQ job is completed while the durable Slack event is still pending; delivery outcome requires manual review.',
            },
          });
          if (changed.count === 1) markedUnknown += 1;
          continue;
        }
        if (state === 'failed') {
          await existingJob.remove();
        } else {
          // Unknown/terminal queue metadata may be removed only because the
          // database says the webhook start boundary has not been crossed.
          await existingJob.remove().catch(() => undefined);
        }
      }

      await enqueueSlackRateLimitNotificationJob(payload);
      enqueued += 1;
    }

    if (events.length < RECOVERY_BATCH_SIZE) break;
  }

  if (enqueued > 0 || markedUnknown > 0) {
    logger.warn(
      { reason, enqueued, markedUnknown, preserved },
      'Completed Slack notification queue reconciliation',
    );
  }

  return { enqueued, markedUnknown, preserved };
}
