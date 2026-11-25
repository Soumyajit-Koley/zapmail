import {
  CampaignStatus,
  EmailAttemptStatus,
  EmailStatus,
  SenderStatus,
} from '@prisma/client';
import { DelayedError, UnrecoverableError, type Job } from 'bullmq';
import nodemailer from 'nodemailer';
import { env } from '../../config/env';
import { logger } from '../../config/logger';
import { prisma, withTenantTransaction, type PrismaTransactionClient } from '../../database';
import { emitEmailSearchIndexOutboxInTx } from '../outbox';
import type { EmailDispatchJobPayload } from '../queue';
import {
  recordRateLimitQuotaReachedEvent,
  releaseEmailSendSlot,
  reserveEmailSendSlot,
  type ReserveSendSlotDecision,
} from '../rate-limit';
import {
  classifySmtpError,
  getDecryptedSenderSmtpConfig,
  markSenderAuthError,
  senderTransportPool,
  SmtpDeliveryError,
} from '../senders';

export interface EmailWorkerJobResult {
  outcome:
    | 'sent'
    | 'skipped_already_sent'
    | 'skipped_terminal'
    | 'skipped_locked'
    | 'delivery_unknown';
  emailId: string;
  smtpMessageId?: string;
  etherealPreviewUrl?: string | null;
}

interface ClaimedEmailExecution {
  emailId: string;
  tenantId: string;
  campaignId: string;
  senderId: string;
  recipientEmail: string;
  subject: string;
  bodyHtml: string;
  bodyText: string;
  attemptId: string;
  attemptNumber: number;
  maxAttempts: number;
  attachments: Array<{
    filename: string;
    path: string;
    contentType: string;
  }>;
}

type ClaimOutcome =
  | { kind: 'claimed'; execution: ClaimedEmailExecution }
  | { kind: 'skip'; result: EmailWorkerJobResult };

const TERMINAL_SKIP_STATUSES = new Set<EmailStatus>([
  EmailStatus.FAILED,
  EmailStatus.CANCELLED,
  EmailStatus.DELIVERY_UNKNOWN,
]);

/**
 * Lightweight read-only pre-flight check before touching Redis rate limits.
 * Prevents already-sent, cancelled, failed, or disabled-sender jobs from consuming
 * hourly quota slots or emitting false rate-limit notifications.
 */
async function loadPreflightQuotaContext(tenantId: string, emailId: string) {
  return prisma.emailMessage.findUnique({
    where: { tenantId_id: { tenantId, id: emailId } },
    select: {
      id: true,
      status: true,
      messageId: true,
      etherealPreviewUrl: true,
      campaignId: true,
      senderId: true,
      sender: {
        select: {
          email: true,
          status: true,
          hourlyLimit: true,
          minDelayMs: true,
        },
      },
      campaign: {
        select: {
          hourlyLimit: true,
          delayBetweenEmailsMs: true,
        },
      },
    },
  });
}

/**
 * Recomputes parent campaign status inside the same transaction as email state transitions.
 */
export async function syncCampaignStatusInTx(
  tx: PrismaTransactionClient,
  tenantId: string,
  campaignId: string,
): Promise<void> {
  const counts = await tx.emailMessage.groupBy({
    by: ['status'],
    where: { tenantId, campaignId },
    _count: { _all: true },
  });

  if (counts.length === 0) return;

  const byStatus = new Map<EmailStatus, number>();
  for (const row of counts) {
    byStatus.set(row.status, row._count._all);
  }

  const inFlightCount =
    (byStatus.get(EmailStatus.SCHEDULED) ?? 0) +
    (byStatus.get(EmailStatus.QUEUED) ?? 0) +
    (byStatus.get(EmailStatus.SENDING) ?? 0);

  let nextStatus: CampaignStatus;

  if (inFlightCount > 0) {
    nextStatus = CampaignStatus.IN_PROGRESS;
  } else {
    const sentCount = byStatus.get(EmailStatus.SENT) ?? 0;
    const failedCount =
      (byStatus.get(EmailStatus.FAILED) ?? 0) +
      (byStatus.get(EmailStatus.DELIVERY_UNKNOWN) ?? 0);
    const cancelledCount = byStatus.get(EmailStatus.CANCELLED) ?? 0;
    const total = sentCount + failedCount + cancelledCount;

    if (cancelledCount === total) {
      nextStatus = CampaignStatus.CANCELLED;
    } else if (sentCount === total) {
      nextStatus = CampaignStatus.COMPLETED;
    } else if (sentCount === 0 && failedCount > 0) {
      nextStatus = CampaignStatus.FAILED;
    } else {
      nextStatus = CampaignStatus.PARTIALLY_FAILED;
    }
  }

  await tx.emailCampaign.updateMany({
    where: {
      id: campaignId,
      tenantId,
      status: { not: nextStatus },
    },
    data: { status: nextStatus },
  });
}

/**
 * Resolves an ambiguous mid-flight SENDING state (typically after a worker crash or stalled
 * job redelivery) into DELIVERY_UNKNOWN without blindly resending the email.
 */
async function resolveAmbiguousSendingStateInTx(
  tx: PrismaTransactionClient,
  params: {
    tenantId: string;
    emailId: string;
    campaignId: string;
    previousWorkerId: string | null;
    previousLockedAt: Date | null;
    reason: string;
  },
): Promise<void> {
  const now = new Date();
  const traceMessage = `${params.reason} (previousWorker=${params.previousWorkerId ?? 'unknown'}, lockedAt=${params.previousLockedAt?.toISOString() ?? 'unknown'})`;

  await tx.emailAttempt.updateMany({
    where: {
      tenantId: params.tenantId,
      emailId: params.emailId,
      status: EmailAttemptStatus.STARTED,
    },
    data: {
      status: EmailAttemptStatus.UNKNOWN,
      completedAt: now,
      errorMessage: traceMessage,
    },
  });

  await tx.emailMessage.updateMany({
    where: {
      id: params.emailId,
      tenantId: params.tenantId,
      status: EmailStatus.SENDING,
    },
    data: {
      status: EmailStatus.DELIVERY_UNKNOWN,
      errorMessage: traceMessage,
      lockedAt: null,
      lockedByWorkerId: null,
      esVersion: { increment: 1 },
    },
  });

  await emitEmailSearchIndexOutboxInTx(tx, {
    tenantId: params.tenantId,
    aggregateId: params.emailId,
    emailIds: [params.emailId],
  });

  await syncCampaignStatusInTx(tx, params.tenantId, params.campaignId);
}

/**
 * Atomically verifies email state and claims SCHEDULED/QUEUED -> SENDING along with
 * inserting the EmailAttempt(STARTED) record inside a single PostgreSQL transaction.
 */
async function claimEmailForSending(
  payload: EmailDispatchJobPayload,
  workerId: string,
  jobAttemptsMade: number,
): Promise<ClaimOutcome> {
  const { tenantId, emailId } = payload;

  return withTenantTransaction(tenantId, async (tx) => {
    const existing = await tx.emailMessage.findUnique({
      where: { tenantId_id: { tenantId, id: emailId } },
      select: {
        id: true,
        tenantId: true,
        campaignId: true,
        senderId: true,
        recipientEmail: true,
        subject: true,
        bodyHtml: true,
        bodyText: true,
        status: true,
        attemptCount: true,
        maxAttempts: true,
        lockedAt: true,
        lockedByWorkerId: true,
        messageId: true,
        etherealPreviewUrl: true,
      },
    });

    if (!existing) {
      logger.warn({ tenantId, emailId }, 'Email record not found in PostgreSQL; skipping job');
      return {
        kind: 'skip',
        result: { outcome: 'skipped_terminal', emailId },
      };
    }

    if (existing.status === EmailStatus.SENT) {
      logger.info(
        { tenantId, emailId, smtpMessageId: existing.messageId },
        'Skipping BullMQ job because email is already marked SENT',
      );
      return {
        kind: 'skip',
        result: {
          outcome: 'skipped_already_sent',
          emailId,
          smtpMessageId: existing.messageId ?? undefined,
          etherealPreviewUrl: existing.etherealPreviewUrl,
        },
      };
    }

    if (TERMINAL_SKIP_STATUSES.has(existing.status)) {
      logger.info(
        { tenantId, emailId, status: existing.status },
        'Skipping BullMQ job because email is in terminal/non-sendable state',
      );
      return {
        kind: 'skip',
        result: { outcome: 'skipped_terminal', emailId },
      };
    }

    if (existing.status === EmailStatus.SENDING) {
      const lockAgeMs = existing.lockedAt ? Date.now() - existing.lockedAt.getTime() : Infinity;
      const ambiguityThresholdMs = Math.min(
        env.STALE_SENDING_THRESHOLD_MS,
        env.WORKER_LOCK_DURATION_MS,
      );
      const isStaleOrStalled =
        jobAttemptsMade > 0 ||
        existing.lockedByWorkerId === workerId ||
        lockAgeMs >= ambiguityThresholdMs;

      if (!isStaleOrStalled) {
        logger.warn(
          {
            tenantId,
            emailId,
            lockedByWorkerId: existing.lockedByWorkerId,
            lockAgeMs,
          },
          'Email is actively locked in SENDING state by another worker; aborting duplicate run',
        );
        return {
          kind: 'skip',
          result: { outcome: 'skipped_locked', emailId },
        };
      }

      await resolveAmbiguousSendingStateInTx(tx, {
        tenantId,
        emailId: existing.id,
        campaignId: existing.campaignId,
        previousWorkerId: existing.lockedByWorkerId,
        previousLockedAt: existing.lockedAt,
        reason:
          'Worker restarted or stalled while email was in SENDING state; delivery outcome unknown, refusing blind resend',
      });

      logger.error(
        {
          tenantId,
          emailId,
          previousWorkerId: existing.lockedByWorkerId,
          previousLockedAt: existing.lockedAt,
        },
        'Marked email as DELIVERY_UNKNOWN after mid-flight crash/stall ambiguity',
      );

      return {
        kind: 'skip',
        result: { outcome: 'delivery_unknown', emailId },
      };
    }

    const now = new Date();
    const claimResult = await tx.emailMessage.updateMany({
      where: {
        id: existing.id,
        tenantId,
        status: { in: [EmailStatus.SCHEDULED, EmailStatus.QUEUED] },
      },
      data: {
        status: EmailStatus.SENDING,
        attemptCount: { increment: 1 },
        lockedAt: now,
        lockedByWorkerId: workerId,
        errorMessage: null,
        esVersion: { increment: 1 },
      },
    });

    if (claimResult.count === 0) {
      logger.warn(
        { tenantId, emailId, workerId },
        'Conditional claim lost race to another worker; aborting safely',
      );
      return {
        kind: 'skip',
        result: { outcome: 'skipped_locked', emailId },
      };
    }

    const latestAttempt = await tx.emailAttempt.findFirst({
      where: { tenantId, emailId: existing.id },
      orderBy: { attemptNumber: 'desc' },
      select: { attemptNumber: true },
    });
    const attemptNumber = (latestAttempt?.attemptNumber ?? 0) + 1;

    const attempt = await tx.emailAttempt.create({
      data: {
        tenantId,
        emailId: existing.id,
        attemptNumber,
        status: EmailAttemptStatus.STARTED,
        attemptedAt: now,
        workerId,
      },
      select: { id: true },
    });

    await tx.emailCampaign.updateMany({
      where: {
        id: existing.campaignId,
        tenantId,
        status: CampaignStatus.SCHEDULED,
      },
      data: { status: CampaignStatus.IN_PROGRESS },
    });

    await emitEmailSearchIndexOutboxInTx(tx, {
      tenantId,
      aggregateId: existing.id,
      emailIds: [existing.id],
    });

    const attachmentRows = await tx.emailAttachment.findMany({
      where: {
        tenantId,
        OR: [{ campaignId: existing.campaignId }, { emailId: existing.id }],
      },
      select: {
        originalFilename: true,
        cloudinarySecureUrl: true,
        mimeType: true,
      },
      orderBy: { createdAt: 'asc' },
    });

    return {
      kind: 'claimed',
      execution: {
        emailId: existing.id,
        tenantId,
        campaignId: existing.campaignId,
        senderId: existing.senderId,
        recipientEmail: existing.recipientEmail,
        subject: existing.subject,
        bodyHtml: existing.bodyHtml,
        bodyText: existing.bodyText,
        attemptId: attempt.id,
        attemptNumber,
        maxAttempts: existing.maxAttempts,
        attachments: attachmentRows.map((att) => ({
          filename: att.originalFilename,
          path: att.cloudinarySecureUrl,
          contentType: att.mimeType,
        })),
      },
    };
  });
}

async function persistSuccessWithRetry(params: {
  execution: ClaimedEmailExecution;
  smtpMessageId: string;
  etherealPreviewUrl: string | null;
  sentAt: Date;
}): Promise<void> {
  const maxDbRetries = 3;
  let lastError: unknown;

  for (let attempt = 1; attempt <= maxDbRetries; attempt += 1) {
    try {
      await withTenantTransaction(params.execution.tenantId, async (tx) => {
        await tx.emailAttempt.update({
          where: { id: params.execution.attemptId },
          data: {
            status: EmailAttemptStatus.SUCCEEDED,
            completedAt: params.sentAt,
            smtpMessageId: params.smtpMessageId,
            smtpResponseCode: '250',
          },
        });

        await tx.emailMessage.update({
          where: {
            tenantId_id: {
              tenantId: params.execution.tenantId,
              id: params.execution.emailId,
            },
          },
          data: {
            status: EmailStatus.SENT,
            sentAt: params.sentAt,
            messageId: params.smtpMessageId,
            etherealPreviewUrl: params.etherealPreviewUrl,
            errorMessage: null,
            lockedAt: null,
            lockedByWorkerId: null,
            esVersion: { increment: 1 },
          },
        });

        await emitEmailSearchIndexOutboxInTx(tx, {
          tenantId: params.execution.tenantId,
          aggregateId: params.execution.emailId,
          emailIds: [params.execution.emailId],
        });

        await syncCampaignStatusInTx(
          tx,
          params.execution.tenantId,
          params.execution.campaignId,
        );
      });
      return;
    } catch (error) {
      lastError = error;
      logger.error(
        {
          err: error,
          dbRetryAttempt: attempt,
          emailId: params.execution.emailId,
          smtpMessageId: params.smtpMessageId,
        },
        'Failed to commit SENT state after SMTP acceptance; retrying DB commit',
      );
      if (attempt < maxDbRetries) {
        await new Promise((resolve) => setTimeout(resolve, 250 * attempt));
      }
    }
  }

  logger.fatal(
    {
      err: lastError,
      tenantId: params.execution.tenantId,
      emailId: params.execution.emailId,
      attemptId: params.execution.attemptId,
      smtpMessageId: params.smtpMessageId,
      etherealPreviewUrl: params.etherealPreviewUrl,
    },
    'CRITICAL: SMTP accepted email but PostgreSQL SENT commit failed; suppressing resend',
  );
  throw new UnrecoverableError(
    `SMTP accepted email (${params.smtpMessageId}) but DB persistence failed; resend suppressed`,
  );
}

/**
 * Main BullMQ processor for a single email-dispatch job with distributed Redis rate limiting.
 */
export async function processEmailDispatchJob(
  job: Job<EmailDispatchJobPayload, EmailWorkerJobResult, string>,
  token?: string,
  workerId = env.WORKER_ID,
): Promise<EmailWorkerJobResult> {
  const payload = job.data;

  // 0. Pre-flight PostgreSQL check so non-sendable emails never consume Redis quota
  const preflight = await loadPreflightQuotaContext(payload.tenantId, payload.emailId);
  if (!preflight) {
    logger.warn(
      { tenantId: payload.tenantId, emailId: payload.emailId },
      'Email record not found in PostgreSQL; skipping job',
    );
    return { outcome: 'skipped_terminal', emailId: payload.emailId };
  }

  if (preflight.status === EmailStatus.SENT) {
    return {
      outcome: 'skipped_already_sent',
      emailId: payload.emailId,
      smtpMessageId: preflight.messageId ?? undefined,
      etherealPreviewUrl: preflight.etherealPreviewUrl,
    };
  }

  if (TERMINAL_SKIP_STATUSES.has(preflight.status)) {
    return { outcome: 'skipped_terminal', emailId: payload.emailId };
  }

  // Reserve a distributed rate-limit slot before claiming SENDING or touching SMTP
  let reservation: ReserveSendSlotDecision | null = null;
  if (
    (preflight.status === EmailStatus.SCHEDULED || preflight.status === EmailStatus.QUEUED) &&
    preflight.sender.status === SenderStatus.ACTIVE
  ) {
    reservation = await reserveEmailSendSlot({
      tenantId: payload.tenantId,
      senderId: preflight.senderId,
      campaignId: preflight.campaignId,
      emailId: preflight.id,
      senderHourlyLimit: preflight.sender.hourlyLimit,
      senderMinDelayMs: preflight.sender.minDelayMs,
      campaignHourlyLimit: preflight.campaign.hourlyLimit,
      campaignDelayBetweenEmailsMs: preflight.campaign.delayBetweenEmailsMs,
    });

    if (!reservation.allowed) {
      const deferredUntil = new Date(reservation.retryAtMs);

      await withTenantTransaction(payload.tenantId, async (tx) => {
        const deferredUpdate = await tx.emailMessage.updateMany({
          where: {
            id: preflight.id,
            tenantId: payload.tenantId,
            status: { in: [EmailStatus.SCHEDULED, EmailStatus.QUEUED] },
          },
          data: {
            status: EmailStatus.QUEUED,
            scheduledAt: deferredUntil,
            esVersion: { increment: 1 },
          },
        });
        if (deferredUpdate.count > 0) {
          await emitEmailSearchIndexOutboxInTx(tx, {
            tenantId: payload.tenantId,
            aggregateId: preflight.id,
            emailIds: [preflight.id],
          });
        }
      });

      if (reservation.shouldEmitEvent) {
        await recordRateLimitQuotaReachedEvent({
          tenantId: payload.tenantId,
          senderId: preflight.senderId,
          senderEmail: preflight.sender.email,
          campaignId: preflight.campaignId,
          emailId: preflight.id,
          workerId,
          decision: reservation,
        });
      }

      logger.info(
        {
          jobId: job.id,
          tenantId: payload.tenantId,
          senderId: preflight.senderId,
          campaignId: preflight.campaignId,
          emailId: preflight.id,
          reason: reservation.reason,
          deferredUntil: deferredUntil.toISOString(),
          senderCount: reservation.senderCount,
          effectiveSenderLimit: reservation.policy.effectiveSenderHourlyLimit,
          campaignCount: reservation.campaignCount,
          effectiveCampaignLimit: reservation.policy.effectiveCampaignHourlyLimit,
          workerId,
        },
        'Rate limit reached; rescheduling BullMQ job without failing',
      );

      await job.moveToDelayed(reservation.retryAtMs, token);
      throw new DelayedError();
    }
  }

  // 1. Verify status & atomically claim email + create EmailAttempt(STARTED)
  const claim = await claimEmailForSending(payload, workerId, job.attemptsMade);
  if (claim.kind === 'skip') {
    if (reservation && !reservation.alreadyReserved) {
      await releaseEmailSendSlot({
        senderId: preflight.senderId,
        campaignId: preflight.campaignId,
        emailId: preflight.id,
        windowStartMs: reservation.windowStartMs,
      });
    }
    return claim.result;
  }

  const { execution } = claim;

  // 2. Load decrypted sender SMTP configuration & verify sender is ACTIVE
  let smtpConfig;
  try {
    smtpConfig = await getDecryptedSenderSmtpConfig(execution.tenantId, execution.senderId);
  } catch (error) {
    const safeMessage =
      error instanceof Error ? error.message : 'Sender account unavailable for email dispatch';
    await withTenantTransaction(execution.tenantId, async (tx) => {
      await tx.emailAttempt.update({
        where: { id: execution.attemptId },
        data: {
          status: EmailAttemptStatus.FAILED,
          completedAt: new Date(),
          errorMessage: safeMessage,
        },
      });
      await tx.emailMessage.update({
        where: { tenantId_id: { tenantId: execution.tenantId, id: execution.emailId } },
        data: {
          status: EmailStatus.FAILED,
          errorMessage: safeMessage,
          lockedAt: null,
          lockedByWorkerId: null,
          esVersion: { increment: 1 },
        },
      });
      await emitEmailSearchIndexOutboxInTx(tx, {
        tenantId: execution.tenantId,
        aggregateId: execution.emailId,
        emailIds: [execution.emailId],
      });
      await syncCampaignStatusInTx(tx, execution.tenantId, execution.campaignId);
    });
    throw new UnrecoverableError(safeMessage);
  }

  if (smtpConfig.status !== SenderStatus.ACTIVE) {
    const reason = `Sender account ${smtpConfig.email} is ${smtpConfig.status.toLowerCase()} and cannot send`;
    await withTenantTransaction(execution.tenantId, async (tx) => {
      await tx.emailAttempt.update({
        where: { id: execution.attemptId },
        data: {
          status: EmailAttemptStatus.FAILED,
          completedAt: new Date(),
          errorMessage: reason,
        },
      });
      await tx.emailMessage.update({
        where: { tenantId_id: { tenantId: execution.tenantId, id: execution.emailId } },
        data: {
          status: EmailStatus.FAILED,
          errorMessage: reason,
          lockedAt: null,
          lockedByWorkerId: null,
          esVersion: { increment: 1 },
        },
      });
      await emitEmailSearchIndexOutboxInTx(tx, {
        tenantId: execution.tenantId,
        aggregateId: execution.emailId,
        emailIds: [execution.emailId],
      });
      await syncCampaignStatusInTx(tx, execution.tenantId, execution.campaignId);
    });
    throw new UnrecoverableError(reason);
  }

  // 3. Acquire reusable pooled Nodemailer transport for this sender
  const transporter = senderTransportPool.getOrCreate(smtpConfig);

  // 4. Transmit email via Ethereal/SMTP
  let info;
  try {
    info = await transporter.sendMail({
      from: {
        name: smtpConfig.displayName,
        address: smtpConfig.email,
      },
      to: execution.recipientEmail,
      subject: execution.subject,
      html: execution.bodyHtml,
      text: execution.bodyText,
      attachments: execution.attachments.length > 0 ? execution.attachments : undefined,
      headers: {
        'X-ZapMail-Email-Id': execution.emailId,
        'X-ZapMail-Campaign-Id': execution.campaignId,
      },
    });
  } catch (error) {
    const classified = classifySmtpError(error);
    const completedAt = new Date();
    const responseCodeStr = classified.smtpResponseCode
      ? String(classified.smtpResponseCode)
      : classified.smtpCode;

    if (classified.isAuthError) {
      await markSenderAuthError(execution.tenantId, execution.senderId);
    }

    if (classified.isAmbiguousDelivery) {
      await withTenantTransaction(execution.tenantId, async (tx) => {
        await tx.emailAttempt.update({
          where: { id: execution.attemptId },
          data: {
            status: EmailAttemptStatus.UNKNOWN,
            completedAt,
            errorMessage: classified.safeMessage,
            smtpResponseCode: responseCodeStr,
          },
        });
        await tx.emailMessage.update({
          where: { tenantId_id: { tenantId: execution.tenantId, id: execution.emailId } },
          data: {
            status: EmailStatus.DELIVERY_UNKNOWN,
            errorMessage: classified.safeMessage,
            lockedAt: null,
            lockedByWorkerId: null,
            esVersion: { increment: 1 },
          },
        });
        await emitEmailSearchIndexOutboxInTx(tx, {
          tenantId: execution.tenantId,
          aggregateId: execution.emailId,
          emailIds: [execution.emailId],
        });
        await syncCampaignStatusInTx(tx, execution.tenantId, execution.campaignId);
      });

      logger.error(
        {
          tenantId: execution.tenantId,
          emailId: execution.emailId,
          attemptId: execution.attemptId,
          attemptNumber: execution.attemptNumber,
          smtpCode: classified.smtpCode,
        },
        'Ambiguous SMTP DATA failure recorded as DELIVERY_UNKNOWN',
      );

      throw new UnrecoverableError(classified.safeMessage);
    }

    const configuredMaxAttempts = Math.min(
      execution.maxAttempts,
      job.opts.attempts ?? env.MAX_EMAIL_ATTEMPTS,
    );
    const shouldRetry =
      classified.isTransient && execution.attemptNumber < configuredMaxAttempts;

    await withTenantTransaction(execution.tenantId, async (tx) => {
      await tx.emailAttempt.update({
        where: { id: execution.attemptId },
        data: {
          status: EmailAttemptStatus.FAILED,
          completedAt,
          errorMessage: classified.safeMessage,
          smtpResponseCode: responseCodeStr,
        },
      });

      await tx.emailMessage.update({
        where: { tenantId_id: { tenantId: execution.tenantId, id: execution.emailId } },
        data: {
          status: shouldRetry ? EmailStatus.QUEUED : EmailStatus.FAILED,
          errorMessage: classified.safeMessage,
          lockedAt: null,
          lockedByWorkerId: null,
          esVersion: { increment: 1 },
        },
      });

      await emitEmailSearchIndexOutboxInTx(tx, {
        tenantId: execution.tenantId,
        aggregateId: execution.emailId,
        emailIds: [execution.emailId],
      });

      if (!shouldRetry) {
        await syncCampaignStatusInTx(tx, execution.tenantId, execution.campaignId);
      }
    });

    if (shouldRetry) {
      logger.warn(
        {
          tenantId: execution.tenantId,
          emailId: execution.emailId,
          attemptNumber: execution.attemptNumber,
          maxAttempts: configuredMaxAttempts,
          smtpCode: classified.smtpCode,
          smtpResponseCode: classified.smtpResponseCode,
        },
        'Temporary SMTP failure; returning job to BullMQ for exponential backoff retry',
      );
      throw new SmtpDeliveryError(classified, error);
    }

    logger.error(
      {
        tenantId: execution.tenantId,
        emailId: execution.emailId,
        attemptNumber: execution.attemptNumber,
        isAuthError: classified.isAuthError,
        smtpCode: classified.smtpCode,
        smtpResponseCode: classified.smtpResponseCode,
      },
      'Permanent SMTP failure or retry limit exhausted; marking email FAILED',
    );
    throw new UnrecoverableError(classified.safeMessage);
  }

  // 5. Capture SMTP message ID & Ethereal preview URL and persist SENT state
  const smtpMessageId = info.messageId;
  const rawPreviewUrl = nodemailer.getTestMessageUrl({ ...info, pending: [] });
  const etherealPreviewUrl = typeof rawPreviewUrl === 'string' ? rawPreviewUrl : null;
  const sentAt = new Date();

  await persistSuccessWithRetry({
    execution,
    smtpMessageId,
    etherealPreviewUrl,
    sentAt,
  });

  logger.info(
    {
      tenantId: execution.tenantId,
      campaignId: execution.campaignId,
      senderId: execution.senderId,
      emailId: execution.emailId,
      attemptNumber: execution.attemptNumber,
      smtpMessageId,
      etherealPreviewUrl,
      workerId,
    },
    'Email sent successfully via Ethereal SMTP',
  );

  return {
    outcome: 'sent',
    emailId: execution.emailId,
    smtpMessageId,
    etherealPreviewUrl,
  };
}

export async function getEmailStatusSnapshot(tenantId: string, emailId: string) {
  return prisma.emailMessage.findUnique({
    where: { tenantId_id: { tenantId, id: emailId } },
    include: { attempts: { orderBy: { attemptNumber: 'asc' } } },
  });
}
