import crypto from 'node:crypto';
import {
  CampaignStatus,
  EmailStatus,
  IdempotencyStatus,
  OutboxEventStatus,
  Prisma,
  SenderStatus,
} from '@prisma/client';
import { env } from '../../config/env';
import { logger } from '../../config/logger';
import { prisma, withTenantTransaction } from '../../database';
import type { UploadedAssetResult } from '../../services/cloudinary.service';
import { ApiError } from '../../utils/ApiError';
import { sha256Hex } from '../../utils/crypto';
import { normalizeEmailAddress } from '../../utils/emailNormalize';
import {
  mapCloudinaryToPrismaResourceType,
  rollbackCloudinaryUploads,
  uploadFilesToCloudinaryWithRollback,
} from '../attachments';
import {
  OUTBOX_AGGREGATE_TYPES,
  OUTBOX_EVENT_TYPES,
  OUTBOX_NOTIFY_CHANNEL,
  emitEmailSearchIndexOutboxInTx,
  type CampaignEmailsScheduledOutboxPayload,
} from '../outbox';
import { buildEmailBullJobId } from '../queue';
import type {
  ScheduleCampaignExecutionResult,
  ScheduleCampaignInput,
  ScheduleCampaignResponseData,
} from './campaign.types';

const SCHEDULE_ENDPOINT = '/api/v1/campaigns/schedule';

export interface NormalizedRecipient {
  original: string;
  normalized: string;
}

/**
 * Normalizes email addresses (trim + lowercase) and removes duplicates
 * while preserving first-seen deterministic ordering.
 */
export function normalizeAndDeduplicateRecipients(recipients: string[]): NormalizedRecipient[] {
  const seen = new Set<string>();
  const unique: NormalizedRecipient[] = [];

  for (const raw of recipients) {
    const trimmed = raw.trim();
    const normalized = normalizeEmailAddress(trimmed);
    if (!seen.has(normalized)) {
      seen.add(normalized);
      unique.push({ original: trimmed, normalized });
    }
  }

  return unique;
}

/**
 * Enforces configurable environment-level minimum delay floor:
 * effectiveDelay = max(campaignDelay, MIN_DELAY_BETWEEN_SENDS_MS)
 */
export function computeEffectiveDelayMs(campaignDelayMs: number): number {
  return Math.max(campaignDelayMs, env.MIN_DELAY_BETWEEN_SENDS_MS);
}

/**
 * Computes individual recipient scheduled timestamp:
 * scheduledAt = startAt + (recipientIndex * effectiveDelay)
 */
export function computeRecipientScheduledAt(
  startAt: Date,
  recipientIndex: number,
  effectiveDelayMs: number,
): Date {
  return new Date(startAt.getTime() + recipientIndex * effectiveDelayMs);
}

function buildCanonicalRequestHash(
  input: ScheduleCampaignInput,
  uniqueRecipients: NormalizedRecipient[],
  uploadedFiles: Express.Multer.File[],
): string {
  const fileDigests = uploadedFiles.map((file) => ({
    name: file.originalname,
    mime: file.mimetype,
    size: file.size,
    sha256: crypto.createHash('sha256').update(file.buffer).digest('hex'),
  }));

  return sha256Hex(
    JSON.stringify({
      senderId: input.senderId,
      recipients: uniqueRecipients.map((r) => r.normalized),
      subject: input.subject,
      bodyHtml: input.bodyHtml,
      bodyText: input.bodyText,
      startAt: input.startAt.toISOString(),
      delayBetweenEmailsMs: input.delayBetweenEmailsMs,
      hourlyLimit: input.hourlyLimit,
      attachmentIds: [...input.attachmentIds].sort(),
      uploadedFiles: fileDigests,
    }),
  );
}

export async function resolveExistingIdempotencyRecord(
  tenantId: string,
  idempotencyKey: string,
  requestHash: string,
  now = new Date(),
): Promise<ScheduleCampaignExecutionResult | null> {
  const existing = await prisma.idempotencyRecord.findUnique({
    where: {
      tenantId_idempotencyKey: { tenantId, idempotencyKey },
    },
  });

  if (!existing || existing.expiresAt.getTime() <= now.getTime()) {
    return null;
  }

  // Keys are tenant-scoped, but the original method and route are also part of
  // the stored request identity. Do not replay a result across API operations.
  if (existing.method !== 'POST' || existing.endpoint !== SCHEDULE_ENDPOINT) {
    throw ApiError.conflict(
      'Idempotency-Key was already used for a different API operation',
      { code: 'IDEMPOTENCY_KEY_REUSE_MISMATCH' },
    );
  }

  if (existing.requestHash !== requestHash) {
    throw ApiError.conflict(
      'Idempotency-Key was already used with a different scheduling request payload',
      { code: 'IDEMPOTENCY_KEY_REUSE_MISMATCH' },
    );
  }

  if (
    existing.status === IdempotencyStatus.COMPLETED &&
    existing.responseStatus !== null &&
    existing.responseBody !== null
  ) {
    return {
      statusCode: existing.responseStatus,
      replayed: true,
      data: existing.responseBody as unknown as ScheduleCampaignResponseData,
    };
  }

  if (existing.status === IdempotencyStatus.FAILED) {
    throw ApiError.conflict(
      'The original scheduling operation failed; submit a new request with a new Idempotency-Key',
      { code: 'IDEMPOTENCY_REQUEST_FAILED' },
    );
  }

  throw ApiError.conflict(
    'A scheduling request with this Idempotency-Key is currently being processed',
    { code: 'IDEMPOTENCY_REQUEST_IN_PROGRESS' },
  );
}

export async function scheduleEmailCampaign(params: {
  tenantId: string;
  userId: string;
  idempotencyKey: string;
  input: ScheduleCampaignInput;
  uploadedFiles: Express.Multer.File[];
}): Promise<ScheduleCampaignExecutionResult> {
  const { tenantId, userId, idempotencyKey, input, uploadedFiles } = params;

  const uniqueRecipients = normalizeAndDeduplicateRecipients(input.recipients);
  if (uniqueRecipients.length === 0) {
    throw ApiError.badRequest('At least one valid recipient email address is required');
  }

  const totalAttachmentsCount = input.attachmentIds.length + uploadedFiles.length;
  if (totalAttachmentsCount > env.MAX_ATTACHMENTS_PER_CAMPAIGN) {
    throw ApiError.badRequest(
      `Total attachments cannot exceed ${env.MAX_ATTACHMENTS_PER_CAMPAIGN} per campaign`,
    );
  }

  const requestHash = buildCanonicalRequestHash(input, uniqueRecipients, uploadedFiles);

  // Fast-path idempotency check BEFORE uploading local files to Cloudinary
  const cachedResult = await resolveExistingIdempotencyRecord(
    tenantId,
    idempotencyKey,
    requestHash,
  );
  if (cachedResult) {
    return cachedResult;
  }

  // Verify sender belongs to authenticated tenant and is ACTIVE before external Cloudinary I/O
  const senderPreCheck = await prisma.senderAccount.findUnique({
    where: { tenantId_id: { tenantId, id: input.senderId } },
    select: { id: true, status: true, isDemo: true },
  });

  if (!senderPreCheck) {
    throw ApiError.notFound('Sender account not found for authenticated tenant');
  }
  if (senderPreCheck.isDemo) {
    throw ApiError.conflict(
      'Demo sender accounts cannot send email',
      { code: 'DEMO_SENDER_NOT_SENDABLE' },
    );
  }
  if (senderPreCheck.status !== SenderStatus.ACTIVE) {
    throw ApiError.conflict(
      `Sender account is currently ${senderPreCheck.status.toLowerCase()} and cannot schedule emails`,
      { code: 'SENDER_NOT_ACTIVE' },
    );
  }

  // Import local uploaded attachments to Cloudinary prior to opening the DB transaction
  let newlyUploadedCloudinaryAssets: UploadedAssetResult[] = [];
  if (uploadedFiles.length > 0) {
    newlyUploadedCloudinaryAssets = await uploadFilesToCloudinaryWithRollback(
      tenantId,
      uploadedFiles,
    );
  }

  const effectiveDelayMs = computeEffectiveDelayMs(input.delayBetweenEmailsMs);
  const campaignId = crypto.randomUUID();
  const idempotencyExpiresAt = new Date(
    Date.now() + env.IDEMPOTENCY_TTL_HOURS * 60 * 60 * 1000,
  );

  const plannedEmails = uniqueRecipients.map((recipient, index) => {
    const emailId = crypto.randomUUID();
    const bullJobId = buildEmailBullJobId(emailId);
    const scheduledAt = computeRecipientScheduledAt(input.startAt, index, effectiveDelayMs);

    return {
      emailId,
      bullJobId,
      recipientEmail: recipient.original,
      recipientEmailNormalized: recipient.normalized,
      scheduledAt,
    };
  });

  const responseData: ScheduleCampaignResponseData = {
    campaignId,
    totalRecipients: plannedEmails.length,
    scheduledCount: plannedEmails.length,
    emailIds: plannedEmails.map((e) => e.emailId),
    campaignStatus: CampaignStatus.SCHEDULED,
  };

  try {
    await withTenantTransaction(tenantId, async (tx) => {
      // 1. Re-verify sender inside transaction (prevents disable/delete race)
      const sender = await tx.senderAccount.findUnique({
        where: { tenantId_id: { tenantId, id: input.senderId } },
        select: { id: true, status: true },
      });

      if (!sender) {
        throw ApiError.notFound('Sender account not found for authenticated tenant');
      }
      if (sender.status !== SenderStatus.ACTIVE) {
        throw ApiError.conflict(
          `Sender account is currently ${sender.status.toLowerCase()} and cannot schedule emails`,
          { code: 'SENDER_NOT_ACTIVE' },
        );
      }

      // 2. Reclaim an expired key atomically. The delete and replacement create
      // happen in this same transaction, so a failed campaign cannot consume it.
      // The unique (tenant_id, idempotency_key) index serializes concurrent callers.
      await tx.idempotencyRecord.deleteMany({
        where: {
          tenantId,
          idempotencyKey,
          expiresAt: { lte: new Date() },
        },
      });

      // 3. Claim the unique tenant-scoped idempotency key inside the transaction.
      await tx.idempotencyRecord.create({
        data: {
          tenantId,
          idempotencyKey,
          method: 'POST',
          endpoint: SCHEDULE_ENDPOINT,
          requestHash,
          status: IdempotencyStatus.COMPLETED,
          responseStatus: 202,
          responseBody: responseData as unknown as Prisma.InputJsonValue,
          expiresAt: idempotencyExpiresAt,
        },
      });

      // 4. Create EmailCampaign
      await tx.emailCampaign.create({
        data: {
          id: campaignId,
          tenantId,
          senderId: sender.id,
          createdByUserId: userId,
          subject: input.subject,
          bodyHtml: input.bodyHtml,
          bodyText: input.bodyText,
          startAt: input.startAt,
          delayBetweenEmailsMs: effectiveDelayMs,
          hourlyLimit: input.hourlyLimit,
          totalRecipients: plannedEmails.length,
          status: CampaignStatus.SCHEDULED,
        },
      });

      // 5. Create one EmailMessage per unique normalized recipient
      await tx.emailMessage.createMany({
        data: plannedEmails.map((item) => ({
          id: item.emailId,
          campaignId,
          tenantId,
          senderId: sender.id,
          recipientEmail: item.recipientEmail,
          recipientEmailNormalized: item.recipientEmailNormalized,
          subject: input.subject,
          bodyHtml: input.bodyHtml,
          bodyText: input.bodyText,
          scheduledAt: item.scheduledAt,
          status: EmailStatus.SCHEDULED,
          bullJobId: item.bullJobId,
          maxAttempts: env.MAX_EMAIL_ATTEMPTS,
        })),
      });

      // 6. Link pre-uploaded tenant attachments (if attachment UUIDs were provided)
      if (input.attachmentIds.length > 0) {
        const uniqueAttachmentIds = Array.from(new Set(input.attachmentIds));
        const existingAttachments = await tx.emailAttachment.findMany({
          where: {
            tenantId,
            id: { in: uniqueAttachmentIds },
            campaignId: null,
            emailId: null,
          },
          select: { id: true },
        });

        if (existingAttachments.length !== uniqueAttachmentIds.length) {
          throw ApiError.badRequest(
            'One or more attachment IDs are invalid, do not belong to your tenant, or are already attached',
          );
        }

        await tx.emailAttachment.updateMany({
          where: {
            tenantId,
            id: { in: uniqueAttachmentIds },
          },
          data: { campaignId },
        });
      }

      // 7. Persist newly uploaded Cloudinary attachments linked to this campaign
      if (newlyUploadedCloudinaryAssets.length > 0) {
        await tx.emailAttachment.createMany({
          data: newlyUploadedCloudinaryAssets.map((asset) => ({
            tenantId,
            campaignId,
            uploadedByUserId: userId,
            originalFilename: asset.originalFilename,
            mimeType: asset.mimeType,
            extension: asset.extension,
            sizeBytes: asset.bytes,
            cloudinaryPublicId: asset.publicId,
            cloudinarySecureUrl: asset.secureUrl,
            cloudinaryResourceType: mapCloudinaryToPrismaResourceType(asset.resourceType),
            thumbnailUrl: asset.thumbnailUrl,
          })),
        });
      }

      // 8. Write transactional OutboxEvent in the SAME database transaction
      const outboxPayload: CampaignEmailsScheduledOutboxPayload = {
        campaignId,
        tenantId,
        senderId: sender.id,
        jobs: plannedEmails.map((item) => ({
          emailId: item.emailId,
          bullJobId: item.bullJobId,
          scheduledAt: item.scheduledAt.toISOString(),
        })),
      };

      const outboxEvent = await tx.outboxEvent.create({
        data: {
          tenantId,
          aggregateType: OUTBOX_AGGREGATE_TYPES.EMAIL_CAMPAIGN,
          aggregateId: campaignId,
          eventType: OUTBOX_EVENT_TYPES.CAMPAIGN_EMAILS_SCHEDULED,
          payload: outboxPayload as unknown as Prisma.InputJsonValue,
          status: OutboxEventStatus.PENDING,
          availableAt: new Date(),
        },
        select: { id: true },
      });

      // 9. Notify the Outbox Publisher on commit (PostgreSQL delivers NOTIFY only after COMMIT)
      await tx.$executeRaw`SELECT pg_notify(${OUTBOX_NOTIFY_CHANNEL}, ${outboxEvent.id})`;

      // 10. Emit transactional Elasticsearch indexing outbox events in chunks for newly scheduled emails
      const chunkSize = env.SEARCH_REINDEX_BATCH_SIZE;
      const scheduledEmailIds = plannedEmails.map((item) => item.emailId);
      for (let i = 0; i < scheduledEmailIds.length; i += chunkSize) {
        await emitEmailSearchIndexOutboxInTx(tx, {
          tenantId,
          aggregateType: OUTBOX_AGGREGATE_TYPES.EMAIL_CAMPAIGN,
          aggregateId: campaignId,
          emailIds: scheduledEmailIds.slice(i, i + chunkSize),
        });
      }
    });

    logger.info(
      {
        tenantId,
        userId,
        campaignId,
        senderId: input.senderId,
        totalRecipients: plannedEmails.length,
        effectiveDelayMs,
        attachmentsCount: totalAttachmentsCount,
      },
      'Campaign and email messages persisted with transactional outbox event',
    );

    return {
      statusCode: 202,
      replayed: false,
      data: responseData,
    };
  } catch (error) {
    // Clean up any files uploaded during this failed or racing request
    await rollbackCloudinaryUploads(newlyUploadedCloudinaryAssets);

    // Handle concurrent duplicate requests colliding on (tenant_id, idempotency_key)
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      const concurrentReplay = await resolveExistingIdempotencyRecord(
        tenantId,
        idempotencyKey,
        requestHash,
      );
      if (concurrentReplay) {
        return concurrentReplay;
      }
    }

    throw error;
  }
}
