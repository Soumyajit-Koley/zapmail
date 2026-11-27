import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockFindUnique } = vi.hoisted(() => ({
  mockFindUnique: vi.fn(),
}));

vi.mock('../src/database', () => ({
  prisma: {
    idempotencyRecord: {
      findUnique: (...args: unknown[]) => mockFindUnique(...args),
    },
  },
  withTenantTransaction: vi.fn(),
}));

import { resolveExistingIdempotencyRecord } from '../src/modules/campaigns/campaign.service';

const tenantId = '33333333-3333-4333-8333-333333333333';
const key = 'request-idempotency-key-001';
const requestHash = 'a'.repeat(64);
const now = new Date('2026-11-26T10:00:00.000Z');

function buildRecord(overrides: Record<string, unknown> = {}) {
  return {
    id: '88888888-8888-4888-8888-888888888888',
    tenantId,
    idempotencyKey: key,
    method: 'POST',
    endpoint: '/api/v1/campaigns/schedule',
    requestHash,
    status: 'COMPLETED',
    responseStatus: 202,
    responseBody: {
      campaignId: '55555555-5555-4555-8555-555555555555',
      totalRecipients: 1,
      scheduledCount: 1,
      emailIds: ['66666666-6666-4666-8666-666666666661'],
      campaignStatus: 'SCHEDULED',
    },
    expiresAt: new Date('2026-11-27T10:00:00.000Z'),
    createdAt: new Date('2026-11-26T09:00:00.000Z'),
    updatedAt: new Date('2026-11-26T09:00:00.000Z'),
    ...overrides,
  };
}

describe('Scheduling request idempotency', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('replays the original result for the same tenant key and identical request hash', async () => {
    mockFindUnique.mockResolvedValueOnce(buildRecord());

    const result = await resolveExistingIdempotencyRecord(tenantId, key, requestHash, now);

    expect(result).toEqual({
      statusCode: 202,
      replayed: true,
      data: buildRecord().responseBody,
    });
    expect(mockFindUnique).toHaveBeenCalledWith({
      where: { tenantId_idempotencyKey: { tenantId, idempotencyKey: key } },
    });
  });

  it('rejects reuse of an active key with a materially different payload', async () => {
    mockFindUnique.mockResolvedValueOnce(buildRecord());

    await expect(
      resolveExistingIdempotencyRecord(tenantId, key, 'b'.repeat(64), now),
    ).rejects.toMatchObject({ statusCode: 409, message: expect.stringContaining('different') });
  });

  it('treats an expired record as absent so it can be replaced inside the scheduling transaction', async () => {
    mockFindUnique.mockResolvedValueOnce(
      buildRecord({ expiresAt: new Date('2026-11-26T09:59:59.999Z') }),
    );

    await expect(
      resolveExistingIdempotencyRecord(tenantId, key, requestHash, now),
    ).resolves.toBeNull();
  });

  it('does not replay a key stored for another method or endpoint', async () => {
    mockFindUnique.mockResolvedValueOnce(buildRecord({ endpoint: '/api/v1/emails/send' }));

    await expect(
      resolveExistingIdempotencyRecord(tenantId, key, requestHash, now),
    ).rejects.toMatchObject({ statusCode: 409, message: expect.stringContaining('different API operation') });
  });

  it('returns an in-progress conflict rather than creating a second operation', async () => {
    mockFindUnique.mockResolvedValueOnce(
      buildRecord({ status: 'IN_PROGRESS', responseStatus: null, responseBody: null }),
    );

    await expect(
      resolveExistingIdempotencyRecord(tenantId, key, requestHash, now),
    ).rejects.toMatchObject({ statusCode: 409, message: expect.stringContaining('currently being processed') });
  });
});
