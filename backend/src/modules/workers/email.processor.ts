import { randomUUID } from 'node:crypto';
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
  rollbackRateLimitNotificationClaim,
  commitEmailSendSlot,
  releaseEmailSendSlot,
  reserveEmailSendSlot,
  type ReserveSendSlotDecision,
} from '../rate-limit';
import {
  classifySmtpError,
  classifySmtpRecipientResult,
  extractSmtpResponseCode,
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
      scheduledAt: true,
      rateLimitDeferredUntil: true,
      lockedAt: true,
      lockedByWorkerId: true,
      attempts: {
        take: 1,
        orderBy: { attemptNumber: 'desc' },
        select: { smtpStartedAt: true },
      },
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

      // Serialize stale-claim recovery with the SMTP-start marker transaction. The
      // exact lease snapshot prevents a worker that refreshed its lease from being
      // mistaken for the stale execution observed above.
      const staleClaimLock = await tx.emailMessage.updateMany({
        where: {
          id: existing.id,
          tenantId,
          status: EmailStatus.SENDING,
          lockedAt: existing.lockedAt,
          lockedByWorkerId: existing.lockedByWorkerId,
        },
        data: { lockedAt: existing.lockedAt },
      });
      if (staleClaimLock.count !== 1) {
        return {
          kind: 'skip',
          result: { outcome: 'skipped_locked', emailId },
        };
      }

      const startedAttempt = await tx.emailAttempt.findFirst({
        where: {
          tenantId,
          emailId: existing.id,
          status: EmailAttemptStatus.STARTED,
        },
        orderBy: { attemptNumber: 'desc' },
        select: { id: true, smtpStartedAt: true },
      });

      if (startedAttempt?.smtpStartedAt) {
        await resolveAmbiguousSendingStateInTx(tx, {
          tenantId,
          emailId: existing.id,
          campaignId: existing.campaignId,
          previousWorkerId: existing.lockedByWorkerId,
          previousLockedAt: existing.lockedAt,
          reason:
            'Worker restarted or stalled after SMTP dispatch began; delivery outcome unknown, refusing blind resend',
        });

        logger.error(
          {
            tenantId,
            emailId,
            previousWorkerId: existing.lockedByWorkerId,
            previousLockedAt: existing.lockedAt,
          },
          'Marked email as DELIVERY_UNKNOWN after SMTP dispatch may have started',
        );

        return {
          kind: 'skip',
          result: { outcome: 'delivery_unknown', emailId },
        };
      }

      if (existing.attemptCount >= existing.maxAttempts) {
        const recoveryReason =
          'Worker stopped before SMTP dispatch began, but the configured attempt limit is exhausted';
        if (startedAttempt) {
          await tx.emailAttempt.updateMany({
            where: {
              id: startedAttempt.id,
              tenantId,
              emailId: existing.id,
              status: EmailAttemptStatus.STARTED,
              smtpStartedAt: null,
            },
            data: {
              status: EmailAttemptStatus.FAILED,
              completedAt: new Date(),
              errorMessage: recoveryReason,
            },
          });
        }
        const failedUpdate = await tx.emailMessage.updateMany({
          where: {
            id: existing.id,
            tenantId,
            status: EmailStatus.SENDING,
            lockedAt: existing.lockedAt,
            lockedByWorkerId: existing.lockedByWorkerId,
          },
          data: {
            status: EmailStatus.FAILED,
            errorMessage: recoveryReason,
            lockedAt: null,
            lockedByWorkerId: null,
            esVersion: { increment: 1 },
          },
        });
        if (failedUpdate.count > 0) {
          await emitEmailSearchIndexOutboxInTx(tx, {
            tenantId,
            aggregateId: existing.id,
            emailIds: [existing.id],
          });
          await syncCampaignStatusInTx(tx, tenantId, existing.campaignId);
        }
        return {
          kind: 'skip',
          result: { outcome: 'skipped_terminal', emailId },
        };
      }

      // No SMTP-start marker means the worker had not crossed the external side-effect
      // boundary. The stale claim is safe to release and this job may claim a new attempt.
      const recoveryReason = 'Worker stopped before SMTP dispatch began; safe to retry';
      if (startedAttempt) {
        await tx.emailAttempt.updateMany({
          where: {
            id: startedAttempt.id,
            tenantId,
            emailId: existing.id,
            status: EmailAttemptStatus.STARTED,
            smtpStartedAt: null,
          },
          data: {
            status: EmailAttemptStatus.FAILED,
            completedAt: new Date(),
            errorMessage: recoveryReason,
          },
        });
      }

      const releasedClaim = await tx.emailMessage.updateMany({
        where: {
          id: existing.id,
          tenantId,
          status: EmailStatus.SENDING,
          lockedAt: existing.lockedAt,
          lockedByWorkerId: existing.lockedByWorkerId,
        },
        data: {
          status: EmailStatus.QUEUED,
          errorMessage: recoveryReason,
          lockedAt: null,
          lockedByWorkerId: null,
          esVersion: { increment: 1 },
        },
      });

      if (releasedClaim.count === 0) {
        return {
          kind: 'skip',
          result: { outcome: 'skipped_locked', emailId },
        };
      }

      logger.warn(
        { tenantId, emailId, previousWorkerId: existing.lockedByWorkerId },
        'Recovered a stale SENDING claim because SMTP dispatch had not started',
      );
    }

    const now = new Date();
    // PostgreSQL compare-and-set is the concurrency boundary: concurrent UPDATEs
    // serialize on this row, and only the transaction that still observes an
    // eligible state updates one row and is allowed to create an EmailAttempt.
    const claimResult = await tx.emailMessage.updateMany({
      where: {
        id: existing.id,
        tenantId,
        status: { in: [EmailStatus.SCHEDULED, EmailStatus.QUEUED] },
      },
      data: {
        status: EmailStatus.SENDING,
        rateLimitDeferredUntil: null,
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

async function markSmtpDispatchStarted(params: {
  tenantId: string;
  emailId: string;
  attemptId: string;
  workerId: string;
}): Promise<Date> {
  const smtpStartedAt = new Date();
  await withTenantTransaction(params.tenantId, async (tx) => {
    // Lock/refresh the email lease before writing smtp_started_at. Startup recovery
    // takes the same row first; whichever wins determines whether SMTP may begin.
    const lease = await tx.emailMessage.updateMany({
      where: {
        id: params.emailId,
        tenantId: params.tenantId,
        status: EmailStatus.SENDING,
        lockedByWorkerId: params.workerId,
      },
      data: { lockedAt: smtpStartedAt },
    });
    if (lease.count !== 1) {
      throw new Error('Email claim was lost before SMTP dispatch; send aborted');
    }

    const updated = await tx.emailAttempt.updateMany({
      where: {
        id: params.attemptId,
        tenantId: params.tenantId,
        emailId: params.emailId,
        status: EmailAttemptStatus.STARTED,
        smtpStartedAt: null,
      },
      data: { smtpStartedAt },
    });

    if (updated.count !== 1) {
      throw new Error('Unable to establish the SMTP dispatch boundary for this email attempt');
    }
  });
  return smtpStartedAt;
}

async function persistSuccessWithRetry(params: {
  execution: ClaimedEmailExecution;
  smtpMessageId: string | null;
  smtpResponseCode: string | null;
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
            smtpResponseCode: params.smtpResponseCode,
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
      hasEtherealPreviewUrl: Boolean(params.etherealPreviewUrl),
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

  // Preserve the original user-selected schedule. Rate-limit deferral is stored
  // separately so Redis loss/recovery can reconstruct the exact next eligible time.
  const scheduledAtMs = Math.max(
    preflight.scheduledAt.getTime(),
    preflight.rateLimitDeferredUntil?.getTime() ?? 0,
  );
  if (scheduledAtMs > Date.now()) {
    if (!token) {
      throw new Error('BullMQ lock token is required to defer an early email job');
    }
    await job.moveToDelayed(scheduledAtMs, token);
    logger.warn(
      {
        jobId: job.id,
        emailId: payload.emailId,
        scheduledAt: preflight.scheduledAt.toISOString(),
        rateLimitDeferredUntil: preflight.rateLimitDeferredUntil?.toISOString() ?? null,
        workerId,
      },
      'Email job became active before its persisted eligible time; returned to BullMQ delayed state',
    );
    throw new DelayedError();
  }

  // A SENDING row is rate-limited again only when the previous attempt had not
  // crossed the SMTP side-effect boundary and is stale/stalled. An attempt with
  // smtpStartedAt is ambiguous and is handled by claimEmailForSending as UNKNOWN.
  const sendingLockAgeMs = preflight.lockedAt
    ? Date.now() - preflight.lockedAt.getTime()
    : Infinity;
  const stalePreSmtpSending =
    preflight.status === EmailStatus.SENDING &&
    !preflight.attempts[0]?.smtpStartedAt &&
    (job.attemptsMade > 0 || sendingLockAgeMs >= Math.min(
      env.STALE_SENDING_THRESHOLD_MS,
      env.WORKER_LOCK_DURATION_MS,
    ));
  const shouldReserveCapacity =
    preflight.status === EmailStatus.SCHEDULED ||
    preflight.status === EmailStatus.QUEUED ||
    stalePreSmtpSending;

  // The reservation token identifies this single worker execution. Redis leases
  // prevent another process from borrowing/releasing its slot before the DB claim.
  const dispatchToken = randomUUID();
  let reservationToken: string = dispatchToken;
  let reservation: ReserveSendSlotDecision | null = null;
  if (shouldReserveCapacity && preflight.sender.status === SenderStatus.ACTIVE) {
    reservation = await reserveEmailSendSlot({
      tenantId: payload.tenantId,
      senderId: preflight.senderId,
      campaignId: preflight.campaignId,
      emailId: preflight.id,
      reservationToken,
      senderHourlyLimit: preflight.sender.hourlyLimit,
      senderMinDelayMs: preflight.sender.minDelayMs,
      campaignHourlyLimit: preflight.campaign.hourlyLimit,
      campaignDelayBetweenEmailsMs: preflight.campaign.delayBetweenEmailsMs,
    });

    if (reservation.allowed && reservation.reservationToken) {
      // A committed reservation retains its original owner across a safe stale-claim
      // recovery. Reusing that token prevents a losing duplicate worker from
      // transferring or releasing the database winner's counted slot.
      reservationToken = reservation.reservationToken;
    }

    if (!reservation.allowed) {
      const deferredUntil = new Date(reservation.retryAtMs);

      // Persist the durable notification event before committing the database
      // deferral. Redis owns the per-window marker; if PostgreSQL cannot persist
      // the event, release that marker so another worker can retry notification
      // creation instead of silently suppressing the alert for the whole window.
      if (reservation.shouldEmitEvent) {
        try {
          await recordRateLimitQuotaReachedEvent({
            tenantId: payload.tenantId,
            senderId: preflight.senderId,
            senderEmail: preflight.sender.email,
            campaignId: preflight.campaignId,
            emailId: preflight.id,
            workerId,
            decision: reservation,
          });
        } catch (notificationError) {
          try {
            await rollbackRateLimitNotificationClaim({
              senderId: preflight.senderId,
              campaignId: preflight.campaignId,
              emailId: preflight.id,
              windowStartMs: reservation.windowStartMs,
              reservationToken,
              reason: reservation.reason === 'CAMPAIGN_HOURLY_LIMIT'
                ? 'CAMPAIGN_HOURLY_LIMIT'
                : 'SENDER_HOURLY_LIMIT',
            });
          } catch (rollbackError) {
            logger.error(
              {
                err: rollbackError,
                notificationError,
                senderId: preflight.senderId,
                emailId: preflight.id,
                windowStartMs: reservation.windowStartMs,
              },
              'Failed to roll back the Redis rate-limit notification claim after PostgreSQL persistence failed',
            );
          }
          throw notificationError;
        }
      }

      await withTenantTransaction(payload.tenantId, async (tx) => {
        const deferredUpdate = await tx.emailMessage.updateMany({
          where: {
            id: preflight.id,
            tenantId: payload.tenantId,
            status: preflight.status,
            ...(preflight.status === EmailStatus.SENDING
              ? { lockedAt: preflight.lockedAt, lockedByWorkerId: preflight.lockedByWorkerId }
              : {}),
          },
          data: {
            ...(preflight.status === EmailStatus.SCHEDULED
              ? { status: EmailStatus.QUEUED }
              : {}),
            rateLimitDeferredUntil: deferredUntil,
          },
        });
        // The scheduling timestamp is intentionally not changed. The separate
        // deferral timestamp is operational state, not the user's original schedule.
        if (deferredUpdate.count > 0 && preflight.status !== EmailStatus.SENDING) {
          await emitEmailSearchIndexOutboxInTx(tx, {
            tenantId: payload.tenantId,
            aggregateId: preflight.id,
            emailIds: [preflight.id],
          });
        }
      });


      logger.info(
        {
          jobId: job.id,
          tenantId: payload.tenantId,
          senderId: preflight.senderId,
          campaignId: preflight.campaignId,
          emailId: preflight.id,
          reason: reservation.reason,
          deferredUntil: deferredUntil.toISOString(),
          originalScheduledAt: preflight.scheduledAt.toISOString(),
          senderCount: reservation.senderCount,
          effectiveSenderLimit: reservation.policy.effectiveSenderHourlyLimit,
          campaignCount: reservation.campaignCount,
          effectiveCampaignLimit: reservation.policy.effectiveCampaignHourlyLimit,
          workerId,
        },
        'Rate limit or reservation lease reached; rescheduling without failing or consuming another slot',
      );

      await job.moveToDelayed(reservation.retryAtMs, token);
      throw new DelayedError();
    }
  }

  // 1. Verify status & atomically claim email + create EmailAttempt(STARTED)
  const claim = await claimEmailForSending(payload, workerId, job.attemptsMade);
  if (claim.kind === 'skip') {
    if (reservation) {
      await releaseEmailSendSlot({
        senderId: preflight.senderId,
        campaignId: preflight.campaignId,
        emailId: preflight.id,
        reservationToken,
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
    if (reservation) {
      await releaseEmailSendSlot({
        senderId: execution.senderId,
        campaignId: execution.campaignId,
        emailId: execution.emailId,
        reservationToken,
        windowStartMs: reservation.windowStartMs,
      });
    }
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
    if (reservation) {
      await releaseEmailSendSlot({
        senderId: execution.senderId,
        campaignId: execution.campaignId,
        emailId: execution.emailId,
        reservationToken,
        windowStartMs: reservation.windowStartMs,
      });
    }
    throw new UnrecoverableError(reason);
  }

  // 3. Acquire reusable pooled Nodemailer transport for this sender.
  // The sender configuration is loaded by the persisted email.senderId, never by a
  // caller-supplied SMTP identity or a shared global transporter.
  const transporter = senderTransportPool.getOrCreate(smtpConfig);

  if (reservation) {
    const commitDecision = await commitEmailSendSlot({
      senderId: execution.senderId,
      campaignId: execution.campaignId,
      emailId: execution.emailId,
      reservationToken,
      dispatchToken,
      windowStartMs: reservation.windowStartMs,
      spacingMs: reservation.policy.effectiveSpacingMs,
      guardMs: env.RATE_LIMIT_SPACING_GUARD_MS,
      rateLimitWindowMs: reservation.policy.rateLimitWindowMs,
    });

    if (!commitDecision.committed && commitDecision.retryAtMs > 0) {
      // The reservation was valid, but another worker reached the SMTP dispatch
      // boundary first. Roll back this pre-SMTP claim without consuming an email
      // attempt, persist the exact retry time, release our own reservation, and
      // defer the existing BullMQ job. Original scheduledAt remains unchanged.
      const retryAt = new Date(commitDecision.retryAtMs);
      await withTenantTransaction(execution.tenantId, async (tx) => {
        const deferred = await tx.emailMessage.updateMany({
          where: {
            id: execution.emailId,
            tenantId: execution.tenantId,
            status: EmailStatus.SENDING,
            lockedByWorkerId: workerId,
          },
          data: {
            status: EmailStatus.QUEUED,
            rateLimitDeferredUntil: retryAt,
            attemptCount: { decrement: 1 },
            lockedAt: null,
            lockedByWorkerId: null,
            errorMessage: null,
            esVersion: { increment: 1 },
          },
        });
        if (deferred.count > 0) {
          await tx.emailAttempt.updateMany({
            where: {
              id: execution.attemptId,
              tenantId: execution.tenantId,
              emailId: execution.emailId,
              status: EmailAttemptStatus.STARTED,
              smtpStartedAt: null,
            },
            data: {
              status: EmailAttemptStatus.FAILED,
              completedAt: new Date(),
              errorMessage: 'Deferred before SMTP dispatch by sender minimum-interval gate',
            },
          });
          await emitEmailSearchIndexOutboxInTx(tx, {
            tenantId: execution.tenantId,
            aggregateId: execution.emailId,
            emailIds: [execution.emailId],
          });
        }
      });

      await releaseEmailSendSlot({
        senderId: execution.senderId,
        campaignId: execution.campaignId,
        emailId: execution.emailId,
        reservationToken,
        windowStartMs: reservation.windowStartMs,
        allowCommitted: true,
        preserveDeferral: true,
      });
      await job.moveToDelayed(retryAt.getTime(), token);
      throw new DelayedError();
    }

    if (!commitDecision.committed) {
      // Fail closed: the database claim exists, but this execution no longer owns
      // a valid Redis reservation. BullMQ retry/recovery must reacquire capacity
      // before any SMTP side effect occurs.
      throw new Error('Rate-limit reservation lease expired before SMTP dispatch');
    }
  }

  // Persist the external-side-effect boundary before calling SMTP. A stale SENDING
  // attempt without this marker is safe to retry; one with it is conservatively unknown.
  await markSmtpDispatchStarted({
    tenantId: execution.tenantId,
    emailId: execution.emailId,
    attemptId: execution.attemptId,
    workerId,
  });

  // 4. Transmit email via the selected sender's SMTP account.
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

    const recipientFailure = classifySmtpRecipientResult({
      recipient: execution.recipientEmail,
      accepted: info.accepted,
      rejected: info.rejected,
      response: info.response,
    });
    if (recipientFailure) {
      throw new SmtpDeliveryError(recipientFailure);
    }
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

    if (reservation) {
      await releaseEmailSendSlot({
        senderId: execution.senderId,
        campaignId: execution.campaignId,
        emailId: execution.emailId,
        reservationToken,
        windowStartMs: reservation.windowStartMs,
        // This branch is reached only for a classified, non-ambiguous SMTP
        // rejection/connection outcome. Ambiguous outcomes returned above and
        // deliberately retain the quota reservation.
        allowCommitted: true,
      });
    }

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
  const smtpMessageId =
    typeof info.messageId === 'string' && info.messageId.trim().length > 0
      ? info.messageId
      : null;
  const rawPreviewUrl = nodemailer.getTestMessageUrl({ ...info, pending: [] });
  const etherealPreviewUrl = typeof rawPreviewUrl === 'string' ? rawPreviewUrl : null;
  const smtpResponseCode = extractSmtpResponseCode(info.response);
  const sentAt = new Date();

  await persistSuccessWithRetry({
    execution,
    smtpMessageId,
    smtpResponseCode: smtpResponseCode === null ? null : String(smtpResponseCode),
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
      hasSmtpMessageId: Boolean(smtpMessageId),
      smtpResponseCode,
      hasEtherealPreviewUrl: Boolean(etherealPreviewUrl),
      workerId,
    },
    'Email accepted by selected sender SMTP account',
  );

  return {
    outcome: 'sent',
    emailId: execution.emailId,
    ...(smtpMessageId ? { smtpMessageId } : {}),
    etherealPreviewUrl,
  };
}

export async function getEmailStatusSnapshot(tenantId: string, emailId: string) {
  return prisma.emailMessage.findUnique({
    where: { tenantId_id: { tenantId, id: emailId } },
    include: { attempts: { orderBy: { attemptNumber: 'asc' } } },
  });
}
