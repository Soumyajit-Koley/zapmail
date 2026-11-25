import { SenderStatus } from '@prisma/client';
import { logger } from '../../config/logger';
import { prisma, withTenantTransaction } from '../../database';
import { ApiError } from '../../utils/ApiError';
import { decryptSecret, encryptSecret } from '../../utils/crypto';
import { normalizeEmailAddress } from '../../utils/emailNormalize';
import {
  PUBLIC_SENDER_SELECT,
  type CreateDemoSenderInput,
  type CreateSenderInput,
  type DecryptedSmtpConfig,
  type PublicSenderAccount,
} from './sender.types';
import { senderTransportPool, verifySmtpConnection } from './senderTransportPool';
import { SmtpDeliveryError } from './smtpErrors';

export async function listTenantSenders(
  tenantId: string,
  status?: SenderStatus,
): Promise<PublicSenderAccount[]> {
  return prisma.senderAccount.findMany({
    where: {
      tenantId,
      ...(status ? { status } : {}),
    },
    select: PUBLIC_SENDER_SELECT,
    orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
  });
}

export async function getTenantSenderById(
  tenantId: string,
  senderId: string,
): Promise<PublicSenderAccount> {
  const sender = await prisma.senderAccount.findUnique({
    where: {
      tenantId_id: { tenantId, id: senderId },
    },
    select: PUBLIC_SENDER_SELECT,
  });

  if (!sender) {
    throw ApiError.notFound('Sender account not found');
  }

  return sender;
}

export async function createTenantSender(
  tenantId: string,
  input: CreateSenderInput,
): Promise<PublicSenderAccount> {
  const normalizedEmail = normalizeEmailAddress(input.email);

  try {
    await verifySmtpConnection({
      smtpHost: input.smtpHost,
      smtpPort: input.smtpPort,
      smtpSecure: input.smtpSecure,
      smtpUsername: input.smtpUsername,
      smtpPassword: input.smtpPassword,
    });
  } catch (error) {
    if (error instanceof SmtpDeliveryError && error.isAuthError) {
      throw ApiError.badRequest(error.message, { code: 'SMTP_AUTH_FAILED' });
    }
    throw ApiError.badRequest(
      error instanceof Error ? error.message : 'Unable to connect to SMTP server',
      { code: 'SMTP_CONNECTION_FAILED' },
    );
  }

  const smtpUsernameEncrypted = encryptSecret(input.smtpUsername);
  const smtpPasswordEncrypted = encryptSecret(input.smtpPassword);

  return withTenantTransaction(tenantId, async (tx) => {
    const existing = await tx.senderAccount.findFirst({
      where: { tenantId, email: normalizedEmail },
      select: { id: true, isDemo: true, isDefault: true },
    });
    if (existing && !existing.isDemo) {
      throw ApiError.conflict('A sender account with this email already exists');
    }

    const activeRealSenderCount = await tx.senderAccount.count({
      where: {
        tenantId,
        status: SenderStatus.ACTIVE,
        isDemo: false,
        ...(existing ? { id: { not: existing.id } } : {}),
      },
    });
    const shouldBeDefault = input.isDefault || activeRealSenderCount === 0;

    if (shouldBeDefault) {
      await tx.senderAccount.updateMany({
        where: { tenantId, isDefault: true },
        data: { isDefault: false },
      });
    }

    const senderData = {
      email: normalizedEmail,
      displayName: input.displayName.trim(),
      smtpHost: input.smtpHost.trim(),
      smtpPort: input.smtpPort,
      smtpSecure: input.smtpSecure,
      smtpUsernameEncrypted,
      smtpPasswordEncrypted,
      encryptionKeyVersion: 1,
      status: SenderStatus.ACTIVE,
      hourlyLimit: input.hourlyLimit,
      minDelayMs: input.minDelayMs,
      isDefault: shouldBeDefault,
      isDemo: false,
    };

    if (existing) {
      senderTransportPool.evict(existing.id);
      return tx.senderAccount.update({
        where: { tenantId_id: { tenantId, id: existing.id } },
        data: senderData,
        select: PUBLIC_SENDER_SELECT,
      });
    }

    return tx.senderAccount.create({
      data: {
        tenantId,
        ...senderData,
      },
      select: PUBLIC_SENDER_SELECT,
    });
  });
}

export async function createTenantDemoSender(
  tenantId: string,
  input: CreateDemoSenderInput,
): Promise<PublicSenderAccount> {
  const normalizedEmail = normalizeEmailAddress(input.email);

  return withTenantTransaction(tenantId, async (tx) => {
    const existing = await tx.senderAccount.findFirst({
      where: { tenantId, email: normalizedEmail },
      select: PUBLIC_SENDER_SELECT,
    });
    if (existing) {
      if (!existing.isDemo) {
        throw ApiError.conflict('A real sender account with this email already exists');
      }
      return existing;
    }

    const existingCount = await tx.senderAccount.count({ where: { tenantId } });
    return tx.senderAccount.create({
      data: {
        tenantId,
        email: normalizedEmail,
        displayName: `${input.displayName.trim()} (Demo)`,
        smtpHost: 'demo.invalid',
        smtpPort: 465,
        smtpSecure: true,
        smtpUsernameEncrypted: encryptSecret('DEMO_ONLY'),
        smtpPasswordEncrypted: encryptSecret('DEMO_ONLY'),
        encryptionKeyVersion: 1,
        status: SenderStatus.ACTIVE,
        hourlyLimit: 1,
        minDelayMs: 0,
        isDefault: existingCount === 0,
        isDemo: true,
      },
      select: PUBLIC_SENDER_SELECT,
    });
  });
}

export async function getDecryptedSenderSmtpConfig(
  tenantId: string,
  senderId: string,
): Promise<DecryptedSmtpConfig> {
  const record = await prisma.senderAccount.findUnique({
    where: {
      tenantId_id: { tenantId, id: senderId },
    },
  });

  if (!record) {
    throw ApiError.notFound('Sender account not found');
  }
  if (record.isDemo) {
    throw ApiError.conflict(
      'Demo sender accounts cannot send email',
      { code: 'DEMO_SENDER_NOT_SENDABLE' },
    );
  }

  return {
    senderId: record.id,
    tenantId: record.tenantId,
    email: record.email,
    displayName: record.displayName,
    smtpHost: record.smtpHost,
    smtpPort: record.smtpPort,
    smtpSecure: record.smtpSecure,
    smtpUsername: decryptSecret(record.smtpUsernameEncrypted),
    smtpPassword: decryptSecret(record.smtpPasswordEncrypted),
    status: record.status,
    hourlyLimit: record.hourlyLimit,
    minDelayMs: record.minDelayMs,
    updatedAt: record.updatedAt,
  };
}

export async function markSenderAuthError(
  tenantId: string,
  senderId: string,
): Promise<void> {
  senderTransportPool.evict(senderId);

  await prisma.senderAccount.updateMany({
    where: { id: senderId, tenantId },
    data: { status: SenderStatus.ERROR },
  });

  logger.warn(
    { tenantId, senderId },
    'Marked sender account status as ERROR after SMTP authentication failure',
  );
}

export async function verifyExistingSenderConnection(
  tenantId: string,
  senderId: string,
): Promise<{ verified: true; sender: PublicSenderAccount }> {
  const config = await getDecryptedSenderSmtpConfig(tenantId, senderId);

  try {
    await verifySmtpConnection({
      smtpHost: config.smtpHost,
      smtpPort: config.smtpPort,
      smtpSecure: config.smtpSecure,
      smtpUsername: config.smtpUsername,
      smtpPassword: config.smtpPassword,
    });
  } catch (error) {
    if (error instanceof SmtpDeliveryError && error.isAuthError) {
      await markSenderAuthError(tenantId, senderId);
      throw ApiError.badRequest(error.message, { code: 'SMTP_AUTH_FAILED' });
    }
    throw ApiError.serviceUnavailable(
      error instanceof Error ? error.message : 'SMTP verification failed',
    );
  }

  const sender = await getTenantSenderById(tenantId, senderId);
  return { verified: true, sender };
}

export async function updateSenderActivationStatus(
  tenantId: string,
  senderId: string,
  targetStatus: 'ACTIVE' | 'DISABLED',
): Promise<PublicSenderAccount> {
  if (targetStatus === SenderStatus.ACTIVE) {
    const config = await getDecryptedSenderSmtpConfig(tenantId, senderId);
    try {
      await verifySmtpConnection({
        smtpHost: config.smtpHost,
        smtpPort: config.smtpPort,
        smtpSecure: config.smtpSecure,
        smtpUsername: config.smtpUsername,
        smtpPassword: config.smtpPassword,
      });
    } catch (error) {
      if (error instanceof SmtpDeliveryError && error.isAuthError) {
        await markSenderAuthError(tenantId, senderId);
        throw ApiError.badRequest(error.message, { code: 'SMTP_AUTH_FAILED' });
      }
      throw ApiError.badRequest(
        error instanceof Error ? error.message : 'Unable to verify SMTP connection',
      );
    }

    return prisma.senderAccount.update({
      where: { tenantId_id: { tenantId, id: senderId } },
      data: { status: SenderStatus.ACTIVE },
      select: PUBLIC_SENDER_SELECT,
    });
  }

  senderTransportPool.evict(senderId);

  return withTenantTransaction(tenantId, async (tx) => {
    const updated = await tx.senderAccount.update({
      where: { tenantId_id: { tenantId, id: senderId } },
      data: {
        status: SenderStatus.DISABLED,
        isDefault: false,
      },
      select: PUBLIC_SENDER_SELECT,
    });

    const hasDefault = await tx.senderAccount.findFirst({
      where: { tenantId, isDefault: true, status: SenderStatus.ACTIVE },
      select: { id: true },
    });

    if (!hasDefault) {
      const fallback = await tx.senderAccount.findFirst({
        where: { tenantId, status: SenderStatus.ACTIVE, id: { not: senderId } },
        orderBy: { createdAt: 'asc' },
        select: { id: true },
      });

      if (fallback) {
        await tx.senderAccount.update({
          where: { id: fallback.id },
          data: { isDefault: true },
        });
      }
    }

    return updated;
  });
}

export async function deleteOrDisconnectTenantSender(
  tenantId: string,
  senderId: string,
): Promise<
  | { action: 'deleted'; senderId: string }
  | { action: 'disconnected'; sender: PublicSenderAccount }
> {
  senderTransportPool.evict(senderId);

  return withTenantTransaction(tenantId, async (tx) => {
    const sender = await tx.senderAccount.findUnique({
      where: { tenantId_id: { tenantId, id: senderId } },
      select: { id: true, isDefault: true },
    });

    if (!sender) {
      throw ApiError.notFound('Sender account not found');
    }

    const [campaignRefs, messageRefs] = await Promise.all([
      tx.emailCampaign.count({ where: { tenantId, senderId } }),
      tx.emailMessage.count({ where: { tenantId, senderId } }),
    ]);

    if (campaignRefs > 0 || messageRefs > 0) {
      const disconnected = await tx.senderAccount.update({
        where: { tenantId_id: { tenantId, id: senderId } },
        data: {
          status: SenderStatus.DISABLED,
          isDefault: false,
        },
        select: PUBLIC_SENDER_SELECT,
      });

      if (sender.isDefault) {
        const nextActive = await tx.senderAccount.findFirst({
          where: { tenantId, status: SenderStatus.ACTIVE, id: { not: senderId } },
          orderBy: { createdAt: 'asc' },
          select: { id: true },
        });
        if (nextActive) {
          await tx.senderAccount.update({
            where: { id: nextActive.id },
            data: { isDefault: true },
          });
        }
      }

      return { action: 'disconnected', sender: disconnected } as const;
    }

    await tx.senderAccount.delete({
      where: { tenantId_id: { tenantId, id: senderId } },
    });

    if (sender.isDefault) {
      const nextActive = await tx.senderAccount.findFirst({
        where: { tenantId, status: SenderStatus.ACTIVE },
        orderBy: { createdAt: 'asc' },
        select: { id: true },
      });
      if (nextActive) {
        await tx.senderAccount.update({
          where: { id: nextActive.id },
          data: { isDefault: true },
        });
      }
    }

    return { action: 'deleted', senderId } as const;
  });
}
