import { EmailAttemptStatus, EmailStatus, SenderStatus } from '@prisma/client';
import nodemailer from 'nodemailer';
import { logger } from '../../config/logger';
import { withTenantTransaction } from '../../database';
import { ApiError } from '../../utils/ApiError';
import { getDecryptedSenderSmtpConfig, markSenderAuthError } from './sender.service';
import type { DispatchEmailPayload, DispatchEmailResult } from './sender.types';
import { senderTransportPool } from './senderTransportPool';
import {
  classifySmtpError,
  classifySmtpRecipientResult,
  extractSmtpResponseCode,
  SmtpDeliveryError,
} from './smtpErrors';

export async function dispatchEmailViaSender(
  payload: DispatchEmailPayload,
): Promise<DispatchEmailResult> {
  const smtpConfig = await getDecryptedSenderSmtpConfig(payload.tenantId, payload.senderId);

  if (smtpConfig.status !== SenderStatus.ACTIVE) {
    throw ApiError.conflict(
      `Sender account ${smtpConfig.email} is currently ${smtpConfig.status.toLowerCase()}`,
      { code: 'SENDER_NOT_ACTIVE', senderId: smtpConfig.senderId },
    );
  }

  const transporter = senderTransportPool.getOrCreate(smtpConfig);
  const attemptedAt = new Date();

  const attemptRecord = await withTenantTransaction(payload.tenantId, async (tx) =>
    tx.emailAttempt.create({
      data: {
        tenantId: payload.tenantId,
        emailId: payload.emailId,
        attemptNumber: payload.attemptNumber,
        status: EmailAttemptStatus.STARTED,
        attemptedAt,
        smtpStartedAt: attemptedAt,
        workerId: payload.workerId ?? null,
      },
      select: { id: true },
    }),
  );

  try {
    const info = await transporter.sendMail({
      from: {
        name: smtpConfig.displayName,
        address: smtpConfig.email,
      },
      to: payload.recipientEmail,
      subject: payload.subject,
      html: payload.bodyHtml,
      text: payload.bodyText,
      attachments: payload.attachments,
      headers: payload.headers,
    });

    const recipientFailure = classifySmtpRecipientResult({
      recipient: payload.recipientEmail,
      accepted: info.accepted,
      rejected: info.rejected,
      response: info.response,
    });
    if (recipientFailure) {
      throw new SmtpDeliveryError(recipientFailure);
    }

    const smtpMessageId = info.messageId;
    const rawPreviewUrl = nodemailer.getTestMessageUrl({ ...info, pending: [] });
    const etherealPreviewUrl = typeof rawPreviewUrl === 'string' ? rawPreviewUrl : null;
    const sentAt = new Date();

    await withTenantTransaction(payload.tenantId, async (tx) => {
      await tx.emailAttempt.update({
        where: { id: attemptRecord.id },
        data: {
          status: EmailAttemptStatus.SUCCEEDED,
          completedAt: sentAt,
          smtpMessageId,
          smtpResponseCode: extractSmtpResponseCode(info.response)?.toString() ?? null,
        },
      });

      await tx.emailMessage.update({
        where: {
          tenantId_id: {
            tenantId: payload.tenantId,
            id: payload.emailId,
          },
        },
        data: {
          status: EmailStatus.SENT,
          sentAt,
          messageId: smtpMessageId,
          etherealPreviewUrl,
          errorMessage: null,
          lockedAt: null,
          lockedByWorkerId: null,
          esVersion: { increment: 1 },
        },
      });
    });

    logger.info(
      {
        tenantId: payload.tenantId,
        senderId: payload.senderId,
        emailId: payload.emailId,
        smtpMessageId,
        hasEtherealPreviewUrl: Boolean(etherealPreviewUrl),
      },
      'Email dispatched via sender SMTP transport',
    );

    return {
      smtpMessageId,
      etherealPreviewUrl,
      accepted: info.accepted.map(String),
      rejected: info.rejected.map(String),
      sentAt,
    };
  } catch (error) {
    const classified = classifySmtpError(error);
    const completedAt = new Date();

    if (classified.isAuthError) {
      await markSenderAuthError(payload.tenantId, payload.senderId);
    }

    await withTenantTransaction(payload.tenantId, async (tx) => {
      await tx.emailAttempt.update({
        where: { id: attemptRecord.id },
        data: {
          status: classified.isAmbiguousDelivery
            ? EmailAttemptStatus.UNKNOWN
            : EmailAttemptStatus.FAILED,
          completedAt,
          errorMessage: classified.safeMessage,
          smtpResponseCode: classified.smtpResponseCode
            ? String(classified.smtpResponseCode)
            : classified.smtpCode,
        },
      });

      await tx.emailMessage.update({
        where: {
          tenantId_id: {
            tenantId: payload.tenantId,
            id: payload.emailId,
          },
        },
        data: {
          errorMessage: classified.safeMessage,
          ...(classified.isAmbiguousDelivery
            ? {
                status: EmailStatus.DELIVERY_UNKNOWN,
                lockedAt: null,
                lockedByWorkerId: null,
                esVersion: { increment: 1 },
              }
            : classified.isTransient
              ? {}
              : {
                  status: EmailStatus.FAILED,
                  lockedAt: null,
                  lockedByWorkerId: null,
                  esVersion: { increment: 1 },
                }),
        },
      });
    });

    throw new SmtpDeliveryError(classified, error);
  }
}
