import { SlackConnectionStatus, SlackNotificationStatus } from '@prisma/client';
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

export function buildRateLimitSlackMessagePayload(
  payload: SlackRateLimitNotificationJobPayload,
): Record<string, unknown> {
  const limitLabel =
    payload.limitType === 'SENDER_HOURLY_LIMIT'
      ? 'Sender Hourly Limit Reached'
      : 'Campaign Hourly Limit Reached';

  const fallbackText =
    `ZapMail Alert: ${limitLabel} for ${payload.senderEmail} (${payload.senderId}). ` +
    `Usage: ${payload.currentCount}/${payload.limitValue}. ` +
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
          {
            type: 'mrkdwn',
            text: `*Sender Email:*\n\`${payload.senderEmail}\``,
          },
          {
            type: 'mrkdwn',
            text: `*Sender ID:*\n\`${payload.senderId}\``,
          },
          {
            type: 'mrkdwn',
            text: `*Hourly Limit Reached:*\n${payload.limitValue} emails/hour`,
          },
          {
            type: 'mrkdwn',
            text: `*Reserved / Sent in Window:*\n${payload.currentCount} / ${payload.limitValue}`,
          },
          {
            type: 'mrkdwn',
            text: `*Current Rate-Limit Window (UTC):*\n${payload.windowStart} -> ${payload.windowEnd}`,
          },
          {
            type: 'mrkdwn',
            text: `*Next Available Sending Window (UTC):*\n${payload.windowEnd} (next slot: ${payload.deferredUntil})`,
          },
        ],
      },
      {
        type: 'context',
        elements: [
          {
            type: 'mrkdwn',
            text: `Event ID: \`${payload.rateLimitEventId}\` | Remaining emails are automatically rescheduled in BullMQ and will resume when the next window opens.`,
          },
        ],
      },
    ],
  };
}

export async function deliverSlackRateLimitNotification(
  payload: SlackRateLimitNotificationJobPayload,
): Promise<SlackWebhookDeliveryResult> {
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

  if (!connection || !connection.webhookUrlEncrypted) {
    await prisma.rateLimitEvent.updateMany({
      where: { id: payload.rateLimitEventId, tenantId: payload.tenantId },
      data: {
        slackNotificationStatus: SlackNotificationStatus.SKIPPED,
        slackNotificationError: 'No active Slack workspace connection configured for tenant',
      },
    });

    logger.info(
      {
        tenantId: payload.tenantId,
        rateLimitEventId: payload.rateLimitEventId,
        senderId: payload.senderId,
      },
      'Skipped Slack rate-limit notification because Slack is not connected',
    );

    return {
      outcome: 'skipped_not_connected',
      rateLimitEventId: payload.rateLimitEventId,
    };
  }

  let webhookUrl: string;
  try {
    webhookUrl = decryptSecret(connection.webhookUrlEncrypted);
  } catch (error) {
    const safeMsg = 'Failed to decrypt stored Slack webhook credentials; reconnect Slack workspace';
    await withTenantTransaction(payload.tenantId, async (tx) => {
      await tx.slackConnection.update({
        where: { id: connection.id },
        data: {
          status: SlackConnectionStatus.ERROR,
          lastError: safeMsg,
        },
      });
      await tx.rateLimitEvent.updateMany({
        where: { id: payload.rateLimitEventId, tenantId: payload.tenantId },
        data: {
          slackNotificationStatus: SlackNotificationStatus.FAILED,
          slackNotificationError: safeMsg,
        },
      });
    });

    throw new SlackDeliveryError(
      {
        isRevokedOrExpired: true,
        isPermanentConfigError: false,
        isTransient: false,
        httpStatus: null,
        retryAfterMs: null,
        safeMessage: safeMsg,
      },
      error,
    );
  }

  const messageBody = buildRateLimitSlackMessagePayload(payload);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), env.SLACK_WEBHOOK_TIMEOUT_MS);

  let response: Response;
  let responseText: string;
  try {
    response = await fetch(webhookUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
      },
      body: JSON.stringify(messageBody),
      signal: controller.signal,
    });
    responseText = await response.text();
  } catch (error) {
    const classified = classifySlackNetworkError(error);
    await prisma.rateLimitEvent.updateMany({
      where: { id: payload.rateLimitEventId, tenantId: payload.tenantId },
      data: {
        slackNotificationStatus: SlackNotificationStatus.FAILED,
        slackNotificationError: classified.safeMessage,
      },
    });
    throw new SlackDeliveryError(classified, error);
  } finally {
    clearTimeout(timeout);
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
          where: { id: payload.rateLimitEventId, tenantId: payload.tenantId },
          data: {
            slackNotificationStatus: SlackNotificationStatus.FAILED,
            slackNotificationError: classified.safeMessage,
          },
        });
      });

      logger.warn(
        {
          tenantId: payload.tenantId,
          connectionId: connection.id,
          workspaceId: connection.workspaceId,
          httpStatus: classified.httpStatus,
          isRevokedOrExpired: classified.isRevokedOrExpired,
        },
        'Slack webhook credentials revoked or permanently invalid; updated connection status',
      );
    } else {
      await prisma.rateLimitEvent.updateMany({
        where: { id: payload.rateLimitEventId, tenantId: payload.tenantId },
        data: {
          slackNotificationStatus: SlackNotificationStatus.FAILED,
          slackNotificationError: classified.safeMessage,
        },
      });
    }

    throw new SlackDeliveryError(classified);
  }

  const notifiedAt = new Date();
  await prisma.rateLimitEvent.updateMany({
    where: { id: payload.rateLimitEventId, tenantId: payload.tenantId },
    data: {
      slackNotificationStatus: SlackNotificationStatus.SENT,
      slackNotifiedAt: notifiedAt,
      slackNotificationError: null,
    },
  });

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
