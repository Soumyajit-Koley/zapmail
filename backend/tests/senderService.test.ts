import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  senderAccount: {
    findFirst: vi.fn(),
    count: vi.fn(),
    updateMany: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    findUnique: vi.fn(),
  },
  verifySmtpConnection: vi.fn(),
  evict: vi.fn(),
}));

vi.mock('../src/database', () => ({
  prisma: { senderAccount: mocks.senderAccount },
  withTenantTransaction: async (
    _tenantId: string,
    operation: (tx: { senderAccount: typeof mocks.senderAccount }) => Promise<unknown>,
  ) => operation({ senderAccount: mocks.senderAccount }),
}));

vi.mock('../src/modules/senders/senderTransportPool', () => ({
  senderTransportPool: { evict: mocks.evict },
  verifySmtpConnection: mocks.verifySmtpConnection,
}));

import { SenderStatus } from '@prisma/client';
import { createTenantSender, getDecryptedSenderSmtpConfig } from '../src/modules/senders/sender.service';
import { decryptSecret, encryptSecret } from '../src/utils/crypto';

const tenantId = '33333333-3333-4333-8333-333333333333';
const senderId = '44444444-4444-4444-8444-444444444444';

const input = {
  email: 'sales@ethereal.email',
  displayName: 'Sales Sender',
  smtpHost: 'smtp.ethereal.email',
  smtpPort: 587,
  smtpSecure: false,
  smtpUsername: 'ethereal-user-secret',
  smtpPassword: 'ethereal-password-secret',
  hourlyLimit: 200,
  minDelayMs: 2000,
  isDefault: false,
};

describe('sender SMTP credential persistence', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.senderAccount.findFirst.mockResolvedValue(null);
    mocks.senderAccount.count.mockResolvedValue(0);
    mocks.senderAccount.updateMany.mockResolvedValue({ count: 0 });
    mocks.verifySmtpConnection.mockResolvedValue(undefined);
    mocks.senderAccount.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
      id: senderId,
      tenantId,
      ...data,
    }));
  });

  it('verifies and encrypts credentials before persisting a tenant-owned sender', async () => {
    await createTenantSender(tenantId, input);

    expect(mocks.verifySmtpConnection).toHaveBeenCalledWith({
      smtpHost: input.smtpHost,
      smtpPort: input.smtpPort,
      smtpSecure: input.smtpSecure,
      smtpUsername: input.smtpUsername,
      smtpPassword: input.smtpPassword,
    });

    const createArgs = mocks.senderAccount.create.mock.calls[0][0] as {
      data: Record<string, unknown>;
    };
    expect(createArgs.data.tenantId).toBe(tenantId);
    expect(createArgs.data.smtpUsernameEncrypted).not.toBe(input.smtpUsername);
    expect(createArgs.data.smtpPasswordEncrypted).not.toBe(input.smtpPassword);
    expect(decryptSecret(String(createArgs.data.smtpUsernameEncrypted))).toBe(input.smtpUsername);
    expect(decryptSecret(String(createArgs.data.smtpPasswordEncrypted))).toBe(input.smtpPassword);
    expect(createArgs.data.status).toBe(SenderStatus.ACTIVE);
  });

  it('loads SMTP credentials only through the tenant-scoped sender identifier', async () => {
    mocks.senderAccount.findUnique.mockResolvedValueOnce({
      id: senderId,
      tenantId,
      email: input.email,
      displayName: input.displayName,
      smtpHost: input.smtpHost,
      smtpPort: input.smtpPort,
      smtpSecure: input.smtpSecure,
      smtpUsernameEncrypted: encryptSecret(input.smtpUsername),
      smtpPasswordEncrypted: encryptSecret(input.smtpPassword),
      status: SenderStatus.ACTIVE,
      hourlyLimit: 200,
      minDelayMs: 2000,
      isDemo: false,
      updatedAt: new Date(),
    });

    const config = await getDecryptedSenderSmtpConfig(tenantId, senderId);

    expect(mocks.senderAccount.findUnique).toHaveBeenCalledWith({
      where: { tenantId_id: { tenantId, id: senderId } },
    });
    expect(config.smtpUsername).toBe(input.smtpUsername);
    expect(config.smtpPassword).toBe(input.smtpPassword);
  });
});
