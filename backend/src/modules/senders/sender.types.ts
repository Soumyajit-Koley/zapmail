import type { Prisma, SenderStatus } from '@prisma/client';

export const PUBLIC_SENDER_SELECT = {
  id: true,
  email: true,
  displayName: true,
  smtpHost: true,
  smtpPort: true,
  smtpSecure: true,
  status: true,
  hourlyLimit: true,
  minDelayMs: true,
  isDefault: true,
  isDemo: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.SenderAccountSelect;

export type PublicSenderAccount = Prisma.SenderAccountGetPayload<{
  select: typeof PUBLIC_SENDER_SELECT;
}>;

export interface DecryptedSmtpConfig {
  senderId: string;
  tenantId: string;
  email: string;
  displayName: string;
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
  smtpUsername: string;
  smtpPassword: string;
  status: SenderStatus;
  hourlyLimit: number;
  minDelayMs: number;
  updatedAt: Date;
}

export interface CreateSenderInput {
  email: string;
  displayName: string;
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
  smtpUsername: string;
  smtpPassword: string;
  hourlyLimit: number;
  minDelayMs: number;
  isDefault: boolean;
}

export interface CreateDemoSenderInput {
  email: string;
  displayName: string;
}

export interface DispatchEmailPayload {
  tenantId: string;
  senderId: string;
  emailId: string;
  attemptNumber: number;
  workerId?: string;
  recipientEmail: string;
  subject: string;
  bodyHtml: string;
  bodyText: string;
  attachments?: Array<{
    filename: string;
    path: string;
    contentType?: string;
  }>;
  headers?: Record<string, string>;
}

export interface DispatchEmailResult {
  smtpMessageId: string;
  etherealPreviewUrl: string | null;
  accepted: string[];
  rejected: string[];
  sentAt: Date;
}
