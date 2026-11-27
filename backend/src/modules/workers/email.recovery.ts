import { EmailAttemptStatus, EmailStatus } from '@prisma/client';
import { env } from '../../config/env';
import { logger } from '../../config/logger';
import { withTransactionAdvisoryLock } from '../../database';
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
const RECOVERY_BATCH_SIZE = 500;
const QUEUE_LOOKUP_CONCURRENCY = 25;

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
 * Reconciles emails left orphaned in SENDING state by a hard-crashed worker process.
 * Attempts without smtp_started_at are safe to retry; attempts with the marker are
 * moved to DELIVERY_UNKNOWN because SMTP may already have accepted the message.
 */
export async function reconcileStaleSendingEmails(
  reason: string,
): Promise<StaleSendingReconciliationResult> {
  const staleBefore = new Date(Date.now() - env.STALE_SENDING_THRESHOLD_MS);
  let cursorId: string | undefined;
  let lockAcquired = false;
  let reconciledCount = 0;
  let retryableBeforeSmtpCount = 0;
  let deliveryUnknownCount = 0;

  // Commit each bounded page independently so a large recovery does not keep one
  // PostgreSQL transaction open for an unbounded number of rows. The transaction-
  // scoped advisory lock serializes each page; compare-and-set updates make pages
  // safe if another recovery invocation runs between batches.
  while (true) {
    const lockResult = await withTransactionAdvisoryLock(
      RECOVERY_ADVISORY_LOCK_NS,
      STALE_SENDING_LOCK_KEY,
      async (tx) => {
        const orphaned = await tx.emailMessage.findMany({
          where: {
            status: EmailStatus.SENDING,
            OR: [{ lockedAt: { lt: staleBefore } }, { lockedAt: null }],
            ...(cursorId ? { id: { gt: cursorId } } : {}),
          },
          select: {
            id: true,
            tenantId: true,
            campaignId: true,
            lockedByWorkerId: true,
            lockedAt: true,
            attemptCount: true,
            maxAttempts: true,
          },
          orderBy: { id: 'asc' },
          take: RECOVERY_BATCH_SIZE,
        });

        if (orphaned.length === 0) {
          return {
            lastId: cursorId,
            pageCount: 0,
            reconciledCount: 0,
            retryableBeforeSmtpCount: 0,
            deliveryUnknownCount: 0,
          };
        }

        const now = new Date();
        const touchedCampaigns = new Map<string, { tenantId: string; campaignId: string }>();
        let pageReconciledCount = 0;
        let retryableBeforeSmtpCount = 0;
        let deliveryUnknownCount = 0;

        for (const email of orphaned) {
          // Take the same email-row lease lock used by markSmtpDispatchStarted.
          // If the live worker has refreshed its lease, this compare-and-set fails.
          // If recovery wins, the worker's marker transaction will fail before SMTP.
          const leaseLock = await tx.emailMessage.updateMany({
            where: {
              id: email.id,
              tenantId: email.tenantId,
              status: EmailStatus.SENDING,
              lockedAt: email.lockedAt,
              lockedByWorkerId: email.lockedByWorkerId,
            },
            data: { lockedAt: email.lockedAt },
          });
          if (leaseLock.count !== 1) continue;

          const startedAttempt = await tx.emailAttempt.findFirst({
            where: {
              tenantId: email.tenantId,
              emailId: email.id,
              status: EmailAttemptStatus.STARTED,
            },
            orderBy: { attemptNumber: 'desc' },
            select: { id: true, smtpStartedAt: true },
          });
          const smtpMayHaveStarted = Boolean(startedAttempt?.smtpStartedAt);
          const attemptsExhausted = email.attemptCount >= email.maxAttempts;
          const safeRetryExhausted = !smtpMayHaveStarted && attemptsExhausted;
          const nextStatus = smtpMayHaveStarted
            ? EmailStatus.DELIVERY_UNKNOWN
            : safeRetryExhausted
              ? EmailStatus.FAILED
              : EmailStatus.QUEUED;
          const traceMessage = smtpMayHaveStarted
            ? `Orphaned SENDING email reconciled on ${reason}; SMTP dispatch had started and delivery cannot be verified`
            : safeRetryExhausted
              ? `Orphaned SENDING email reconciled on ${reason}; SMTP dispatch had not started but the configured attempt limit is exhausted`
              : `Orphaned SENDING email reconciled on ${reason}; SMTP dispatch had not started and the email is safe to retry`;
          const detailedMessage =
            `${traceMessage} (previousWorker=${email.lockedByWorkerId ?? 'unknown'}, lockedAt=${email.lockedAt?.toISOString() ?? 'unknown'})`;

          // The email-row lock serializes this transition with the SMTP marker write.
          const emailUpdate = await tx.emailMessage.updateMany({
            where: {
              id: email.id,
              tenantId: email.tenantId,
              status: EmailStatus.SENDING,
              lockedAt: email.lockedAt,
              lockedByWorkerId: email.lockedByWorkerId,
            },
            data: {
              status: nextStatus,
              errorMessage: detailedMessage,
              lockedAt: null,
              lockedByWorkerId: null,
              esVersion: { increment: 1 },
            },
          });

          if (emailUpdate.count === 0) continue;

          if (startedAttempt) {
            await tx.emailAttempt.updateMany({
              where: {
                id: startedAttempt.id,
                tenantId: email.tenantId,
                emailId: email.id,
                status: EmailAttemptStatus.STARTED,
                smtpStartedAt: smtpMayHaveStarted ? { not: null } : null,
              },
              data: {
                status: smtpMayHaveStarted
                  ? EmailAttemptStatus.UNKNOWN
                  : EmailAttemptStatus.FAILED,
                completedAt: now,
                errorMessage: detailedMessage,
              },
            });
          }

          await emitEmailSearchIndexOutboxInTx(tx, {
            tenantId: email.tenantId,
            aggregateId: email.id,
            emailIds: [email.id],
          });

          if (smtpMayHaveStarted) {
            deliveryUnknownCount += 1;
          } else if (safeRetryExhausted) {
            // Counted as reconciled, but do not requeue an email after its attempt limit.
          } else {
            retryableBeforeSmtpCount += 1;
          }
          touchedCampaigns.set(`${email.tenantId}:${email.campaignId}`, {
            tenantId: email.tenantId,
            campaignId: email.campaignId,
          });
          pageReconciledCount += 1;
        }

        for (const { tenantId, campaignId } of touchedCampaigns.values()) {
          await syncCampaignStatusInTx(tx, tenantId, campaignId);
        }

        return {
          lastId: orphaned[orphaned.length - 1].id,
          pageCount: orphaned.length,
          reconciledCount: pageReconciledCount,
          retryableBeforeSmtpCount,
          deliveryUnknownCount,
        };
      },
    );

    if (!lockResult.acquired) {
      if (!lockAcquired) {
        logger.debug({ reason }, 'Skipped stale SENDING reconciliation; another worker holds the lock');
        return { lockAcquired: false, reconciledCount: 0 };
      }

      logger.warn(
        { reason, reconciledCount, cursorId },
        'Paused stale SENDING reconciliation because another worker acquired the recovery lock',
      );
      break;
    }

    lockAcquired = true;
    reconciledCount += lockResult.result.reconciledCount;
    retryableBeforeSmtpCount += lockResult.result.retryableBeforeSmtpCount;
    deliveryUnknownCount += lockResult.result.deliveryUnknownCount;

    if (lockResult.result.pageCount === 0 || lockResult.result.pageCount < RECOVERY_BATCH_SIZE) {
      break;
    }

    cursorId = lockResult.result.lastId;
  }

  if (reconciledCount > 0) {
    logger.warn(
      {
        reason,
        reconciledCount,
        retryableBeforeSmtpCount,
        deliveryUnknownCount,
        staleBefore: staleBefore.toISOString(),
      },
      'Reconciled orphaned SENDING emails using smtp_started_at delivery boundary',
    );
  }

  return { lockAcquired, reconciledCount };
}

/**
 * Bounded concurrent mapper. Queue recovery can involve thousands of rows, so
 * Redis lookups are parallelized without flooding Redis with an unbounded burst.
 */
async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  mapper: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  const workerCount = Math.min(Math.max(1, concurrency), items.length);

  const workers = Array.from({ length: workerCount }, async () => {
    while (true) {
      const index = nextIndex;
      nextIndex += 1;
      if (index >= items.length) return;
      results[index] = await mapper(items[index], index);
    }
  });

  // Wait for every in-flight Redis operation to settle before the advisory-lock
  // transaction exits. Promise.all rejects early and could release the lock while
  // sibling workers are still removing/reconstructing queue jobs.
  const settled = await Promise.allSettled(workers);
  const rejected = settled.find(
    (result): result is PromiseRejectedResult => result.status === 'rejected',
  );
  if (rejected) throw rejected.reason;

  return results;
}

interface RecoverableEmailCandidate {
  id: string;
  tenantId: string;
  campaignId: string;
  senderId: string;
  status: EmailStatus;
  scheduledAt: Date;
  rateLimitDeferredUntil: Date | null;
  bullJobId: string | null;
}

interface QueueRecoveryInspection {
  candidate: RecoverableEmailCandidate;
  bullJobId: string;
  state: string;
  mustEnqueue: boolean;
}

/**
 * Reconstructs all eligible SCHEDULED/QUEUED jobs from PostgreSQL on worker
 * startup and Redis reconnect. No creation-time grace period is used: if the
 * outbox was already PUBLISHED before Redis lost its data, the relational row
 * is still sufficient to reconstruct the job immediately.
 *
 * Recovery runs in bounded pages. Each page has its own short advisory-lock
 * transaction; deterministic job IDs make overlapping recovery processes safe.
 * Queue payloads contain identifiers and the persisted scheduled timestamp only.
 */
export async function reconcileMissingDelayedJobs(
  reason: string,
): Promise<MissingDelayedJobsRecoveryResult> {
  let cursorId: string | undefined;
  let lockAcquired = false;
  let scannedCount = 0;
  let requeuedCount = 0;
  let transitionedCount = 0;

  while (true) {
    const pageLockResult = await withTransactionAdvisoryLock(
      RECOVERY_ADVISORY_LOCK_NS,
      MISSING_JOBS_LOCK_KEY,
      async (tx) => {
        const candidates = await tx.emailMessage.findMany({
          where: {
            status: { in: [EmailStatus.SCHEDULED, EmailStatus.QUEUED] },
            ...(cursorId ? { id: { gt: cursorId } } : {}),
          },
          select: {
            id: true,
            tenantId: true,
            campaignId: true,
            senderId: true,
            status: true,
            scheduledAt: true,
            rateLimitDeferredUntil: true,
            bullJobId: true,
          },
          orderBy: { id: 'asc' },
          take: RECOVERY_BATCH_SIZE,
        }) as RecoverableEmailCandidate[];

        if (candidates.length === 0) {
          return {
            lastId: cursorId,
            pageCount: 0,
            pageRequeuedCount: 0,
            pageTransitionedCount: 0,
          };
        }

        const inspections = await mapWithConcurrency(
          candidates,
          QUEUE_LOOKUP_CONCURRENCY,
          async (candidate): Promise<QueueRecoveryInspection> => {
            const bullJobId = candidate.bullJobId ?? buildEmailBullJobId(candidate.id);
            const existingJob = await emailDispatchQueue.getJob(bullJobId);

            if (!existingJob) {
              return {
                candidate,
                bullJobId,
                state: 'missing',
                mustEnqueue: true,
              };
            }

            const state = await existingJob.getState();
            if (state === 'failed' || state === 'unknown') {
              // Failed jobs retain their deterministic ID. Unknown means the job
              // hash exists without a recoverable queue state (e.g. partial Redis loss).
              await existingJob.remove();
              return {
                candidate,
                bullJobId,
                state,
                mustEnqueue: true,
              };
            }

            return {
              candidate,
              bullJobId,
              state,
              mustEnqueue: false,
            };
          },
        );

        const entriesToEnqueue = inspections.filter((item) => item.mustEnqueue);
        if (entriesToEnqueue.length > 0) {
          await enqueueEmailJobsBulk(
            entriesToEnqueue.map(({ candidate, bullJobId }) => ({
              bullJobId,
              scheduledAtMs: Math.max(
                candidate.scheduledAt.getTime(),
                candidate.rateLimitDeferredUntil?.getTime() ?? 0,
              ),
              payload: {
                emailId: candidate.id,
                campaignId: candidate.campaignId,
                tenantId: candidate.tenantId,
                senderId: candidate.senderId,
                scheduledAt: candidate.scheduledAt.toISOString(),
              },
            })),
          );
        }

        // A previous recovery may have successfully enqueued a job but crashed
        // before changing SCHEDULED -> QUEUED. Reconcile that database state even
        // when the deterministic BullMQ job already exists.
        const queueReady = inspections.filter(
          (item) => item.state !== 'completed' && item.state !== 'waiting-children',
        );
        const scheduledByTenant = new Map<string, string[]>();
        for (const item of queueReady) {
          if (item.candidate.status !== EmailStatus.SCHEDULED) continue;
          const ids = scheduledByTenant.get(item.candidate.tenantId) ?? [];
          ids.push(item.candidate.id);
          scheduledByTenant.set(item.candidate.tenantId, ids);
        }

        let pageTransitionedCount = 0;
        for (const [tenantId, ids] of scheduledByTenant.entries()) {
          const updated = await tx.emailMessage.updateMany({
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

          pageTransitionedCount += updated.count;
          if (updated.count > 0) {
            await emitEmailSearchIndexOutboxInTx(tx, {
              tenantId,
              aggregateId: ids[0],
              emailIds: ids,
            });
          }
        }

        const completedStillEligible = inspections.filter((item) => item.state === 'completed');
        if (completedStillEligible.length > 0) {
          logger.error(
            {
              reason,
              emailIds: completedStillEligible.map((item) => item.candidate.id),
              count: completedStillEligible.length,
            },
            'BullMQ job is completed while its database email remains eligible; not recreating completed jobs',
          );
        }

        return {
          lastId: candidates[candidates.length - 1].id,
          pageCount: candidates.length,
          pageRequeuedCount: entriesToEnqueue.length,
          pageTransitionedCount,
        };
      },
    );

    if (!pageLockResult.acquired) {
      if (!lockAcquired) {
        logger.debug(
          { reason },
          'Skipped missing delayed-job reconciliation; another worker holds the lock',
        );
        return { lockAcquired: false, scannedCount: 0, requeuedCount: 0 };
      }

      logger.warn(
        { reason, scannedCount, requeuedCount, cursorId },
        'Paused missing delayed-job reconciliation because another worker acquired the recovery lock',
      );
      break;
    }

    lockAcquired = true;
    scannedCount += pageLockResult.result.pageCount;
    requeuedCount += pageLockResult.result.pageRequeuedCount;
    transitionedCount += pageLockResult.result.pageTransitionedCount;

    if (
      pageLockResult.result.pageCount === 0 ||
      pageLockResult.result.pageCount < RECOVERY_BATCH_SIZE
    ) {
      break;
    }

    cursorId = pageLockResult.result.lastId;
  }

  if (requeuedCount > 0 || transitionedCount > 0) {
    logger.warn(
      { reason, scannedCount, requeuedCount, transitionedCount },
      'Reconciled eligible email records and restored missing BullMQ dispatch jobs from PostgreSQL',
    );
  } else {
    logger.debug(
      { reason, scannedCount },
      'Verified all eligible PostgreSQL email records have recoverable BullMQ jobs',
    );
  }

  return { lockAcquired, scannedCount, requeuedCount };
}
