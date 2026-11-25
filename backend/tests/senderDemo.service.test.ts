import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  senderAccount: {
    findFirst: vi.fn(),
    count: vi.fn(),
    create: vi.fn(),
  },
  verifySmtpConnection: vi.fn(),
  evict: vi.fn(),
}));

vi.mock('../src/database', () => ({
  prisma: {},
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
import { createTenantDemoSender } from '../src/modules/senders/sender.service';

describe('createTenantDemoSender', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('stores a marked demo record without checking SMTP credentials', async () => {
    mocks.senderAccount.findFirst.mockResolvedValue(null);
    mocks.senderAccount.count.mockResolvedValue(0);
    mocks.senderAccount.create.mockImplementation(({ data }) => data);

    await createTenantDemoSender('tenant-id', {
      email: 'demo@example.com',
      displayName: 'Demo Account',
    });

    expect(mocks.senderAccount.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          email: 'demo@example.com',
          displayName: 'Demo Account (Demo)',
          smtpHost: 'demo.invalid',
          smtpUsernameEncrypted: expect.stringMatching(/^v1:/),
          smtpPasswordEncrypted: expect.stringMatching(/^v1:/),
          status: SenderStatus.ACTIVE,
          isDemo: true,
        }),
        select: expect.objectContaining({ isDemo: true }),
      }),
    );
    expect(mocks.verifySmtpConnection).not.toHaveBeenCalled();
  });
});
