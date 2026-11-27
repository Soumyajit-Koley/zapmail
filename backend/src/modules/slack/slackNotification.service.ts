import crypto from 'node:crypto';
import { Prisma, SlackConnectionStatus, SlackNotificationStatus } from '@prisma/client';
import { env } from '../../config/env';
import { logger } from '../../config/logger';
import { prisma, withTenantTransaction } from '../../database';
import { decryptSecret } from '../../utils/crypto';
import type {
  SlackRateLimitNotificationJobPayload,
  SlackWebhookDeliveryResult,
} from './slack.types';
import {
  SlackDeliveryError,
  classifySlackNetworkError,
  classifySlackWebhookHttpFailure,
} from './slackErrors';

interface SlackDeliveryClaim {
  token: string;
  leaseUntil: Date;
}

type ClaimResult =
  | { kind: 'claimed'; claim: SlackDeliveryClaim }
  | { kind: 'in_progress'; retryAfterMs: number }
  | { kind: 'unknown' }
  | { kind: 'already_processed' }
  | { kind: 'missing' };

function slackSafeInline(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/`/g, "'");
}

export function buildRateLimitSlackMessagePayload(
  payload: SlackRateLimitNotificationJobPayload,
  workspaceName?: string,
): Record<string, unknown> {
  const limitLabel =
    payload.limitType === 'SENDER_HOURLY_LIMIT'
      ? 'Sender Hourly Limit Reached'
      : 'Campaign Hourly Limit Reached';
  const senderEmail = slackSafeInline(payload.senderEmail);
  const workspaceLabel = workspaceName ? slackSafeInline(workspaceName) : 'Connected workspace';
  const pendingEmailCount = Math.max(0, payload.pendingEmailCount ?? 0);

  const fallbackText =
    `ZapMail Alert: ${limitLabel} for ${senderEmail} (${slackSafeInline(payload.senderId)}). ` +
    `Usage: ${payload.currentCount}/${payload.limitValue}. ` +
    `Pending emails: ${pendingEmailCount}. ` +
    `Current window: ${payload.windowStart} to ${payload.windowEnd}. ` +
    `Next available sending window: ${payload.windowEnd} (deferred until ${payload.deferredUntil}).`;

  return {
    text: fallbackText,
    blocks: [
      {
        type: 'header',
        text: {
          type: 'plain_text',
          text: `ZapMail: ${limitLabel}`,
          emoji: false,
        },
      },
      {
        type: 'section',
        fields: [
          { type: 'mrkdwn', text: `*Workspace:*\n${workspaceLabel}` },
          { type: 'mrkdwn', text: `*Sender Email:*\n\`${senderEmail}\`` },
          { type: 'mrkdwn', text: `*Sender ID:*\n\`${payload.senderId}\`` },
          { type: 'mrkdwn', text: `*Hourly Limit:*\n${payload.limitValue} emails/hour` },
          {
            type: 'mrkdwn',
            text: `*Reserved / Sent in Window:*\n${payload.currentCount} / ${payload.limitValue}`,
          },
          { type: 'mrkdwn', text: `*Pending Emails:*\n${pendingEmailCount}` },
          {
            type: 'mrkdwn',
            text: `*Current Rate-Limit Window (UTC):*\n${payload.windowStart} -> ${payload.windowEnd}`,
          },
          {
            type: 'mrkdwn',
            text: `*Next Eligible Window (UTC):*\n${payload.windowEnd} (next slot: ${payload.deferredUntil})`,
          },
        ],
      },
      {
        type: 'context',
        elements: [
          {
            type: 'mrkdwn',
            text: `Event ID: \`${payload.rateLimitEventId}\` | Pending messages remain scheduled in BullMQ. No recipient addresses or message bodies are included.`,
          },
        ],
      },
    ],
  };
}

async function claimSlackNotification(
  payload: SlackRateLimitNotificationJobPayload,
): Promise<ClaimResult> {
  const now = new Date();
  const token = crypto.randomUUID();
  const leaseUntil = new Date(now.getTime() + env.SLACK_NOTIFICATION_CLAIM_LEASE_MS);

  return withTenantTransaction(payload.tenantId, async (tx): Promise<ClaimResult> => {
    const event = await tx.rateLimitEvent.findFirst({
      where: { id: payload.rateLimitEventId, tenantId: payload.tenantId },
      select: {
        slackNotificationStatus: true,
        slackDeliveryClaimToken: true,
        slackDeliveryLeaseUntil: true,
        slackDeliveryStartedAt: true,
      },
    });

    if (!event) return { kind: 'missing' };

    if (event.slackNotificationStatus === SlackNotificationStatus.PENDING) {
      // PENDING is retryable only when the webhook side-effect boundary has
      // never been crossed. A stale/manual PENDING reset with a dispatch marker
      // is ambiguous and must not trigger another external POST.
      if (event.slackDeliveryStartedAt) {
        await tx.rateLimitEvent.updateMany({
          where: {
            id: payload.rateLimitEventId,
            tenantId: payload.tenantId,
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
        return { kind: 'unknown' };
      }

      const claimed = await tx.rateLimitEvent.updateMany({
        where: {
          id: payload.rateLimitEventId,
          tenantId: payload.tenantId,
          slackNotificationStatus: SlackNotificationStatus.PENDING,
        },
        data: {
          slackNotificationStatus: SlackNotificationStatus.SENDING,
          slackDeliveryClaimToken: token,
          slackDeliveryLeaseUntil: leaseUntil,
          slackDeliveryStartedAt: null,
          slackNotificationError: null,
        },
      });
      return claimed.count === 1
        ? { kind: 'claimed', claim: { token, leaseUntil } }
        : { kind: 'in_progress', retryAfterMs: 1_000 };
    }

    if (event.slackNotificationStatus !== SlackNotificationStatus.SENDING) {
      return event.slackNotificationStatus === SlackNotificationStatus.UNKNOWN
        ? { kind: 'unknown' }
        : { kind: 'already_processed' };
    }

    const currentLease = event.slackDeliveryLeaseUntil?.getTime() ?? 0;
    if (currentLease > now.getTime()) {
      return { kind: 'in_progress', retryAfterMs: Math.max(1_000, currentLease - now.getTime()) };
    }

    if (event.slackDeliveryStartedAt) {
      await tx.rateLimitEvent.updateMany({
        where: {
          id: payload.rateLimitEventId,
          tenantId: payload.tenantId,
          slackNotificationStatus: SlackNotificationStatus.SENDING,
          slackDeliveryClaimToken: event.slackDeliveryClaimToken,
          slackDeliveryStartedAt: { not: null },
          OR: [
            { slackDeliveryLeaseUntil: null },
            { slackDeliveryLeaseUntil: { lte: now } },
          ],
        },
        data: {
          slackNotificationStatus: SlackNotificationStatus.UNKNOWN,
          slackDeliveryClaimToken: null,
          slackDeliveryLeaseUntil: null,
          slackNotificationError:
            'Worker lease expired after Slack delivery started; message outcome is unknown and was not retried.',
        },
      });
      return { kind: 'unknown' };
    }

    const reclaimed = await tx.rateLimitEvent.updateMany({
      where: {
        id: payload.rateLimitEventId,
        tenantId: payload.tenantId,
        slackNotificationStatus: SlackNotificationStatus.SENDING,
        slackDeliveryClaimToken: event.slackDeliveryClaimToken,
        slackDeliveryStartedAt: null,
        OR: [
          { slackDeliveryLeaseUntil: null },
          { slackDeliveryLeaseUntil: { lte: now } },
        ],
      },
      data: {
        slackDeliveryClaimToken: token,
        slackDeliveryLeaseUntil: leaseUntil,
        slackNotificationError: null,
      },
    });

    return reclaimed.count === 1
      ? { kind: 'claimed', claim: { token, leaseUntil } }
      : { kind: 'in_progress', retryAfterMs: 1_000 };
  });
}

async function updateClaimedNotification(
  payload: SlackRateLimitNotificationJobPayload,
  claim: SlackDeliveryClaim,
  data: Prisma.RateLimitEventUpdateManyMutationInput,
): Promise<boolean> {
  const result = await prisma.rateLimitEvent.updateMany({
    where: {
      id: payload.rateLimitEventId,
      tenantId: payload.tenantId,
      slackNotificationStatus: SlackNotificationStatus.SENDING,
      slackDeliveryClaimToken: claim.token,
    },
    data,
  });
  return result.count === 1;
}

async function markUnknown(
  payload: SlackRateLimitNotificationJobPayload,
  claim: SlackDeliveryClaim,
  safeMessage: string,
): Promise<void> {
  await updateClaimedNotification(payload, claim, {
    slackNotificationStatus: SlackNotificationStatus.UNKNOWN,
    slackDeliveryClaimToken: null,
    slackDeliveryLeaseUntil: null,
    slackNotificationError: safeMessage,
  });
  logger.error(
    { tenantId: payload.tenantId, rateLimitEventId: payload.rateLimitEventId },
    'Slack delivery outcome is unknown; automatic retry suppressed to prevent duplicate messages',
  );
}

async function markFailed(
  payload: SlackRateLimitNotificationJobPayload,
  claim: SlackDeliveryClaim,
  safeMessage: string,
): Promise<void> {
  await updateClaimedNotification(payload, claim, {
    slackNotificationStatus: SlackNotificationStatus.FAILED,
    slackDeliveryClaimToken: null,
    slackDeliveryLeaseUntil: null,
    slackNotificationError: safeMessage,
  });
}

export async function deliverSlackRateLimitNotification(
  payload: SlackRateLimitNotificationJobPayload,
): Promise<SlackWebhookDeliveryResult> {
  const claimResult = await claimSlackNotification(payload);
  if (claimResult.kind === 'missing') {
    return { outcome: 'already_processed', rateLimitEventId: payload.rateLimitEventId };
  }
  if (claimResult.kind === 'already_processed') {
    return { outcome: 'already_processed', rateLimitEventId: payload.rateLimitEventId };
  }
  if (claimResult.kind === 'unknown') {
    return { outcome: 'unknown', rateLimitEventId: payload.rateLimitEventId };
  }
  if (claimResult.kind === 'in_progress') {
    return {
      outcome: 'in_progress',
      rateLimitEventId: payload.rateLimitEventId,
      retryAfterMs: claimResult.retryAfterMs,
    };
  }

  const claim = claimResult.claim;
  const connection = await prisma.slackConnection.findFirst({
    where: {
      tenantId: payload.tenantId,
      status: SlackConnectionStatus.ACTIVE,
    },
    select: {
      id: true,
      workspaceId: true,
      workspaceName: true,
      defaultChannelName: true,
      webhookUrlEncrypted: true,
    },
    orderBy: { updatedAt: 'desc' },
  });

  if (!connection) {
    await updateClaimedNotification(payload, claim, {
      slackNotificationStatus: SlackNotificationStatus.SKIPPED,
      slackDeliveryClaimToken: null,
      slackDeliveryLeaseUntil: null,
      slackNotificationError: 'No active Slack workspace connection configured for tenant',
    });
    logger.info(
      { tenantId: payload.tenantId, rateLimitEventId: payload.rateLimitEventId },
      'Skipped Slack notification because the tenant has no active connection',
    );
    return { outcome: 'skipped_not_connected', rateLimitEventId: payload.rateLimitEventId };
  }

  if (!connection.webhookUrlEncrypted) {
    const safeMessage = 'Active Slack connection is missing its encrypted webhook; reconnect Slack.';
    await withTenantTransaction(payload.tenantId, async (tx) => {
      await tx.slackConnection.update({
        where: { id: connection.id },
        data: { status: SlackConnectionStatus.ERROR, lastError: safeMessage },
      });
      await tx.rateLimitEvent.updateMany({
        where: {
          id: payload.rateLimitEventId,
          tenantId: payload.tenantId,
          slackNotificationStatus: SlackNotificationStatus.SENDING,
          slackDeliveryClaimToken: claim.token,
        },
        data: {
          slackNotificationStatus: SlackNotificationStatus.FAILED,
          slackDeliveryClaimToken: null,
          slackDeliveryLeaseUntil: null,
          slackNotificationError: safeMessage,
        },
      });
    });
    throw new SlackDeliveryError({
      isRevokedOrExpired: false,
      isPermanentConfigError: true,
      isTransient: false,
      httpStatus: null,
      retryAfterMs: null,
      safeMessage,
    });
  }

  let webhookUrl: string;
  try {
    webhookUrl = decryptSecret(connection.webhookUrlEncrypted);
  } catch (error) {
    const safeMessage = 'Failed to decrypt stored Slack webhook credentials; reconnect Slack workspace.';
    await withTenantTransaction(payload.tenantId, async (tx) => {
      await tx.slackConnection.update({
        where: { id: connection.id },
        data: { status: SlackConnectionStatus.ERROR, lastError: safeMessage },
      });
      await tx.rateLimitEvent.updateMany({
        where: {
          id: payload.rateLimitEventId,
          tenantId: payload.tenantId,
          slackNotificationStatus: SlackNotificationStatus.SENDING,
          slackDeliveryClaimToken: claim.token,
        },
        data: {
          slackNotificationStatus: SlackNotificationStatus.FAILED,
          slackDeliveryClaimToken: null,
          slackDeliveryLeaseUntil: null,
          slackNotificationError: safeMessage,
        },
      });
    });
    throw new SlackDeliveryError(
      {
        isRevokedOrExpired: false,
        isPermanentConfigError: true,
        isTransient: false,
        httpStatus: null,
        retryAfterMs: null,
        safeMessage,
      },
      error,
    );
  }

  const startedAt = new Date();
  const started = await updateClaimedNotification(payload, claim, {
    slackDeliveryStartedAt: startedAt,
    slackDeliveryLeaseUntil: new Date(startedAt.getTime() + env.SLACK_NOTIFICATION_CLAIM_LEASE_MS),
  });
  if (!started) {
    return {
      outcome: 'in_progress',
      rateLimitEventId: payload.rateLimitEventId,
      retryAfterMs: 2_000,
    };
  }

  const messageBody = buildRateLimitSlackMessagePayload(payload, connection.workspaceName);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), env.SLACK_WEBHOOK_TIMEOUT_MS);

  let response: Response;
  let responseText: string;
  try {
    response = await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify(messageBody),
      signal: controller.signal,
    });
    responseText = await response.text();
  } catch (error) {
    const classified = classifySlackNetworkError(error);
    await markUnknown(
      payload,
      claim,
      `${classified.safeMessage}. The webhook may have accepted the message; automatic retry suppressed.`,
    );
    return { outcome: 'unknown', rateLimitEventId: payload.rateLimitEventId };
  } finally {
    clearTimeout(timeout);
  }

  if (response.status === 429) {
    const classified = classifySlackWebhookHttpFailure({
      status: response.status,
      bodyText: responseText,
      retryAfterHeader: response.headers.get('retry-after'),
    });
    const retryReleased = await updateClaimedNotification(payload, claim, {
      slackNotificationStatus: SlackNotificationStatus.PENDING,
      slackDeliveryClaimToken: null,
      slackDeliveryLeaseUntil: null,
      slackDeliveryStartedAt: null,
      slackNotificationError: classified.safeMessage,
    });
    if (!retryReleased) {
      return { outcome: 'unknown', rateLimitEventId: payload.rateLimitEventId };
    }
    throw new SlackDeliveryError({
      ...classified,
      isTransient: true,
      retryAfterMs: classified.retryAfterMs ?? env.SLACK_NOTIFICATION_RETRY_DELAY_MS,
    });
  }

  if (response.status >= 500) {
    await markUnknown(
      payload,
      claim,
      `Slack returned HTTP ${response.status}; provider-side delivery outcome may be ambiguous. Automatic retry suppressed.`,
    );
    return { outcome: 'unknown', rateLimitEventId: payload.rateLimitEventId };
  }

  if (!response.ok || responseText.trim().toLowerCase() !== 'ok') {
    const classified = classifySlackWebhookHttpFailure({
      status: response.status,
      bodyText: responseText,
      retryAfterHeader: response.headers.get('retry-after'),
    });

    if (classified.isRevokedOrExpired || classified.isPermanentConfigError) {
      await withTenantTransaction(payload.tenantId, async (tx) => {
        await tx.slackConnection.update({
          where: { id: connection.id },
          data: {
            status: classified.isRevokedOrExpired
              ? SlackConnectionStatus.REVOKED
              : SlackConnectionStatus.ERROR,
            lastError: classified.safeMessage,
            ...(classified.isRevokedOrExpired
              ? {
                  accessTokenEncrypted: null,
                  refreshTokenEncrypted: null,
                  webhookUrlEncrypted: null,
                  disconnectedAt: new Date(),
                }
              : {}),
          },
        });
        await tx.rateLimitEvent.updateMany({
          where: {
            id: payload.rateLimitEventId,
            tenantId: payload.tenantId,
            slackNotificationStatus: SlackNotificationStatus.SENDING,
            slackDeliveryClaimToken: claim.token,
          },
          data: {
            slackNotificationStatus: SlackNotificationStatus.FAILED,
            slackDeliveryClaimToken: null,
            slackDeliveryLeaseUntil: null,
            slackNotificationError: classified.safeMessage,
          },
        });
      });
    } else {
      await markFailed(payload, claim, classified.safeMessage);
    }

    throw new SlackDeliveryError({ ...classified, isTransient: false });
  }

  const notifiedAt = new Date();
  const sent = await updateClaimedNotification(payload, claim, {
    slackNotificationStatus: SlackNotificationStatus.SENT,
    slackNotifiedAt: notifiedAt,
    slackDeliveryClaimToken: null,
    slackDeliveryLeaseUntil: null,
    slackNotificationError: null,
  });

  if (!sent) {
    await markUnknown(
      payload,
      claim,
      'Slack accepted the webhook request but the database acknowledgement could not be committed; automatic retry suppressed.',
    );
    return { outcome: 'unknown', rateLimitEventId: payload.rateLimitEventId };
  }

  logger.info(
    {
      tenantId: payload.tenantId,
      rateLimitEventId: payload.rateLimitEventId,
      senderId: payload.senderId,
      workspaceId: connection.workspaceId,
      channelName: connection.defaultChannelName,
      httpStatus: response.status,
    },
    'Verified Slack rate-limit notification delivered to workspace',
  );

  return {
    outcome: 'sent',
    rateLimitEventId: payload.rateLimitEventId,
    workspaceId: connection.workspaceId,
    channelName: connection.defaultChannelName,
    httpStatus: response.status,
  };
}
