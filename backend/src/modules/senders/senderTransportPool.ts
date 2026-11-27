import nodemailer, { type Transporter } from 'nodemailer';
import type SMTPPool from 'nodemailer/lib/smtp-pool';
import { env } from '../../config/env';
import { logger } from '../../config/logger';
import { sha256Hex } from '../../utils/crypto';
import type { DecryptedSmtpConfig } from './sender.types';
import { classifySmtpError, SmtpDeliveryError } from './smtpErrors';

interface CachedTransportEntry {
  transporter: Transporter<SMTPPool.SentMessageInfo>;
  fingerprint: string;
  createdAt: number;
  lastUsedAt: number;
}

export interface SmtpConnectionParams {
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
  smtpUsername: string;
  smtpPassword: string;
}

function buildTransportFingerprint(config: DecryptedSmtpConfig): string {
  return sha256Hex(
    [
      config.senderId,
      config.smtpHost,
      String(config.smtpPort),
      String(config.smtpSecure),
      config.smtpUsername,
      config.smtpPassword,
      config.updatedAt.toISOString(),
    ].join('|'),
  );
}

function buildPooledTransporter(
  params: SmtpConnectionParams,
): Transporter<SMTPPool.SentMessageInfo> {
  return nodemailer.createTransport({
    pool: true,
    host: params.smtpHost,
    port: params.smtpPort,
    secure: params.smtpSecure,
    auth: {
      user: params.smtpUsername,
      pass: params.smtpPassword,
    },
    maxConnections: env.SMTP_POOL_MAX_CONNECTIONS,
    maxMessages: env.SMTP_POOL_MAX_MESSAGES,
    connectionTimeout: env.SMTP_CONNECTION_TIMEOUT_MS,
    greetingTimeout: env.SMTP_GREETING_TIMEOUT_MS,
    socketTimeout: env.SMTP_SOCKET_TIMEOUT_MS,
  });
}

export async function verifySmtpConnection(params: SmtpConnectionParams): Promise<void> {
  const probe = nodemailer.createTransport({
    host: params.smtpHost,
    port: params.smtpPort,
    secure: params.smtpSecure,
    auth: {
      user: params.smtpUsername,
      pass: params.smtpPassword,
    },
    connectionTimeout: env.SMTP_CONNECTION_TIMEOUT_MS,
    greetingTimeout: env.SMTP_GREETING_TIMEOUT_MS,
    socketTimeout: env.SMTP_SOCKET_TIMEOUT_MS,
  });

  try {
    await probe.verify();
  } catch (error) {
    throw new SmtpDeliveryError(classifySmtpError(error), error);
  } finally {
    probe.close();
  }
}

export class SenderTransportPool {
  private readonly pool = new Map<string, CachedTransportEntry>();

  public getOrCreate(config: DecryptedSmtpConfig): Transporter<SMTPPool.SentMessageInfo> {
    const fingerprint = buildTransportFingerprint(config);
    const existing = this.pool.get(config.senderId);

    if (existing && existing.fingerprint === fingerprint) {
      existing.lastUsedAt = Date.now();
      return existing.transporter;
    }

    if (existing) {
      logger.info(
        { senderId: config.senderId, tenantId: config.tenantId },
        'Closing stale SMTP transport after sender configuration update',
      );
      existing.transporter.close();
      this.pool.delete(config.senderId);
    }

    const transporter = buildPooledTransporter({
      smtpHost: config.smtpHost,
      smtpPort: config.smtpPort,
      smtpSecure: config.smtpSecure,
      smtpUsername: config.smtpUsername,
      smtpPassword: config.smtpPassword,
    });

    this.pool.set(config.senderId, {
      transporter,
      fingerprint,
      createdAt: Date.now(),
      lastUsedAt: Date.now(),
    });

    logger.info(
      {
        senderId: config.senderId,
        tenantId: config.tenantId,
        smtpHost: config.smtpHost,
        smtpPort: config.smtpPort,
      },
      'Created reusable pooled Nodemailer transport for sender account',
    );

    return transporter;
  }

  public evict(senderId: string): void {
    const existing = this.pool.get(senderId);
    if (!existing) return;

    existing.transporter.close();
    this.pool.delete(senderId);

    logger.info({ senderId }, 'Evicted cached Nodemailer transport for sender account');
  }

  public size(): number {
    return this.pool.size;
  }

  public closeAll(): void {
    for (const [senderId, entry] of this.pool.entries()) {
      entry.transporter.close();
      this.pool.delete(senderId);
    }
    logger.info('Closed all cached Nodemailer SMTP transports');
  }
}

export const senderTransportPool = new SenderTransportPool();
