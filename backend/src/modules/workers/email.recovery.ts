import { EmailAttemptStatus, EmailStatus } from '@prisma/client';
import { env } from '../../config/env';
import { logger } from '../../config/logger';
import { prisma, withTransaction, withTransactionAdvisoryLock } from '../../database';
import { emitEmailSearchIndexOutboxInTx } from '../outbox';
import {
  buildEmailBullJobId,
  emailDispatchQueue,
  enqueueEmailJobsBulk,
} from '../queue';
import { syncCampaignStatusInTx } from './email.processor';

const RECOVERY_ADVISORY_LOCK_NS = 7421;
const STALE_SENDING_LOCK_KEY = 1001;
const MISSING_JOBS_LOCK_KEY = 1002;
const SCHEDULED_GRACE_PERIOD_MS = 30_000;
const RECOVERY_BATCH_SIZE = 500;

export interface StaleSendingReconciliationResult {
  lockAcquired: boolean;
  reconciledCount: number;
}

export interface MissingDelayedJobsRecoveryResult {
  lockAcquired: boolean;
  scannedCount: number;
  requeuedCount: number;
}

/**
 * Runs once on worker boot / Redis reconnect (zero cron).
 * Reconciles emails left orphaned in SENDING state by a hard-crashed worker process
 * into DELIVERY_UNKNOWN so delivery ambiguity is preserved and never blindly resent.
 */
export async function reconcileStaleSendingEmails(
  reason: string,
): Promise<StaleSendingReconciliationResult> {
  const staleBefore = new Date(Date.now() - env.STALE_SENDING_THRESHOLD_MS);

  const lockResult = await withTransactionAdvisoryLock(
    RECOVERY_ADVISORY_LOCK_NS,
    STALE_SENDING_LOCK_KEY,
    async (tx) => {
      const orphaned = await tx.emailMessage.findMany({
        where: {
          status: EmailStatus.SENDING,
          OR: [{ lockedAt: { lt: staleBefore } }, { lockedAt: null }],
        },
        select: {
          id: true,
          tenantId: true,
          campaignId: true,
          lockedByWorkerId: true,
          lockedAt: true,
        },
        take: RECOVERY_BATCH_SIZE,
      });

      if (orphaned.length === 0) {
        return 0;
      }

      const now = new Date();
      const touchedCampaigns = new Map<string, { tenantId: string; campaignId: string }>();

      for (const email of orphaned) {
        const traceMessage =
          `Orphaned SENDING email reconciled on ${reason}; delivery status cannot be verified ` +
          `(previousWorker=${email.lockedByWorkerId ?? 'unknown'}, lockedAt=${email.lockedAt?.toISOString() ?? 'unknown'})`;

        await tx.emailAttempt.updateMany({
          where: {
            tenantId: email.tenantId,
            emailId: email.id,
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
            id: email.id,
            tenantId: email.tenantId,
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
          tenantId: email.tenantId,
          aggregateId: email.id,
          emailIds: [email.id],
        });

        touchedCampaigns.set(`${email.tenantId}:${email.campaignId}`, {
          tenantId: email.tenantId,
          campaignId: email.campaignId,
        });
      }

      for (const { tenantId, campaignId } of touchedCampaigns.values()) {
        await syncCampaignStatusInTx(tx, tenantId, campaignId);
      }

      logger.warn(
        {
          reason,
          reconciledCount: orphaned.length,
          staleBefore: staleBefore.toISOString(),
        },
        'Reconciled orphaned SENDING emails into DELIVERY_UNKNOWN',
      );

      return orphaned.length;
    },
  );

  if (!lockResult.acquired) {
    logger.debug({ reason }, 'Skipped stale SENDING reconciliation; another worker holds the lock');
    return { lockAcquired: false, reconciledCount: 0 };
  }

  return { lockAcquired: true, reconciledCount: lockResult.result };
}

/**
 * Runs once on worker boot / Redis reconnect (zero cron).
 * Verifies that every QUEUED (or stale SCHEDULED) EmailMessage in PostgreSQL has its
 * corresponding BullMQ delayed job present in Redis, and re-enqueues any missing jobs
 * using their deterministic bullJobId without duplicating existing jobs.
 */
export async function reconcileMissingDelayedJobs(
  reason: string,
): Promise<MissingDelayedJobsRecoveryResult> {
  const scheduledCutoff = new Date(Date.now() - SCHEDULED_GRACE_PERIOD_MS);

  const lockResult = await withTransactionAdvisoryLock(
    RECOVERY_ADVISORY_LOCK_NS,
    MISSING_JOBS_LOCK_KEY,
    async () => {
      let cursorId: string | undefined;
      let scannedCount = 0;
      let requeuedCount = 0;

      while (true) {
        const candidates = await prisma.emailMessage.findMany({
          where: {
            OR: [
              { status: EmailStatus.QUEUED },
              {
                status: EmailStatus.SCHEDULED,
                createdAt: { lt: scheduledCutoff },
              },
            ],
          },
          select: {
            id: true,
            tenantId: true,
            campaignId: true,
            senderId: true,
            status: true,
            scheduledAt: true,
            bullJobId: true,
          },
          orderBy: { id: 'asc' },
          take: RECOVERY_BATCH_SIZE,
          ...(cursorId ? { cursor: { id: cursorId }, skip: 1 } : {}),
        });

        if (candidates.length === 0) break;

        scannedCount += candidates.length;
        cursorId = candidates[candidates.length - 1].id;

        const missingEntries: Array<{
          emailId: string;
          tenantId: string;
          campaignId: string;
          senderId: string;
          status: EmailStatus;
          bullJobId: string;
          scheduledAt: Date;
        }> = [];

        for (const email of candidates) {
          const bullJobId = email.bullJobId ?? buildEmailBullJobId(email.id);
          const existingJob = await emailDispatchQueue.getJob(bullJobId);
          if (!existingJob) {
            missingEntries.push({
              emailId: email.id,
              tenantId: email.tenantId,
              campaignId: email.campaignId,
              senderId: email.senderId,
              status: email.status,
              bullJobId,
              scheduledAt: email.scheduledAt,
            });
          }
        }

        if (missingEntries.length > 0) {
          await enqueueEmailJobsBulk(
            missingEntries.map((entry) => ({
              bullJobId: entry.bullJobId,
              scheduledAtMs: entry.scheduledAt.getTime(),
              payload: {
                emailId: entry.emailId,
                campaignId: entry.campaignId,
                tenantId: entry.tenantId,
                senderId: entry.senderId,
                scheduledAt: entry.scheduledAt.toISOString(),
              },
            })),
          );

          const scheduledIdsByTenant = new Map<string, string[]>();
          for (const entry of missingEntries) {
            if (entry.status === EmailStatus.SCHEDULED) {
              const list = scheduledIdsByTenant.get(entry.tenantId) ?? [];
              list.push(entry.emailId);
              scheduledIdsByTenant.set(entry.tenantId, list);
            }
          }

          for (const [tenantId, ids] of scheduledIdsByTenant.entries()) {
            await withTransaction(async (tx) => {
              await tx.emailMessage.updateMany({
                where: {
                  tenantId,
                  id: { in: ids },
                  status: EmailStatus.SCHEDULED,
                },
                data: {
                  status: EmailStatus.QUEUED,
                  esVersion: { increment: 1 },
                },
              });
              await emitEmailSearchIndexOutboxInTx(tx, {
                tenantId,
                aggregateId: ids[0],
                emailIds: ids,
              });
            });
          }

          requeuedCount += missingEntries.length;
        }

        if (candidates.length < RECOVERY_BATCH_SIZE) break;
      }

      if (requeuedCount > 0) {
        logger.warn(
          { reason, scannedCount, requeuedCount },
          'Recovered missing BullMQ delayed email jobs from PostgreSQL source of truth',
        );
      } else {
        logger.debug(
          { reason, scannedCount },
          'Verified all pending PostgreSQL email jobs exist in BullMQ',
        );
      }

      return { scannedCount, requeuedCount };
    },
  );

  if (!lockResult.acquired) {
    logger.debug(
      { reason },
      'Skipped missing delayed-job reconciliation; another worker holds the lock',
    );
    return { lockAcquired: false, scannedCount: 0, requeuedCount: 0 };
  }

  return {
    lockAcquired: true,
    scannedCount: lockResult.result.scannedCount,
    requeuedCount: lockResult.result.requeuedCount,
  };
}
