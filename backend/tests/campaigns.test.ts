import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { sha256Hex } from '../src/utils/crypto';

const mockResolveSessionContext = vi.fn();
vi.mock('../src/modules/auth/session.service', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/modules/auth/session.service')>();
  return {
    ...actual,
    resolveSessionContext: (...args: unknown[]) => mockResolveSessionContext(...args),
  };
});

const mockScheduleEmailCampaign = vi.fn();
vi.mock('../src/modules/campaigns/campaign.service', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/modules/campaigns/campaign.service')>();
  return {
    ...actual,
    scheduleEmailCampaign: (...args: unknown[]) => mockScheduleEmailCampaign(...args),
  };
});

import { createApp } from '../src/app';
import {
  computeEffectiveDelayMs,
  computeRecipientScheduledAt,
  normalizeAndDeduplicateRecipients,
} from '../src/modules/campaigns/campaign.service';

describe('Email Scheduling Logic & POST /api/v1/campaigns/schedule', () => {
  const app = createApp();
  const rawCsrf = 'campaign-test-csrf-token';
  const senderId = '44444444-4444-4444-8444-444444444444';

  const ownerAuth = {
    sessionId: '11111111-1111-4111-8111-111111111111',
    csrfTokenHash: sha256Hex(rawCsrf),
    sessionExpiresAt: new Date(Date.now() + 60_000),
    user: {
      id: '22222222-2222-4222-8222-222222222222',
      email: 'owner@example.com',
      name: 'Owner',
      avatar: null,
    },
    tenant: {
      id: '33333333-3333-4333-8333-333333333333',
      name: 'Acme Workspace',
      role: 'OWNER',
    },
    memberships: [
      {
        id: '33333333-3333-4333-8333-333333333333',
        name: 'Acme Workspace',
        role: 'OWNER',
      },
    ],
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockResolveSessionContext.mockResolvedValue(ownerAuth);
  });

  it('normalizes and deduplicates recipients preserving first-seen order', () => {
    const result = normalizeAndDeduplicateRecipients([
      ' Alice@Example.com ',
      'bob@example.com',
      'alice@example.com',
      'BOB@EXAMPLE.COM ',
    ]);

    expect(result).toEqual([
      { original: 'Alice@Example.com', normalized: 'alice@example.com' },
      { original: 'bob@example.com', normalized: 'bob@example.com' },
    ]);
  });

  it('enforces effectiveDelay = max(campaignDelay, MIN_DELAY_BETWEEN_SENDS_MS)', () => {
    // Default MIN_DELAY_BETWEEN_SENDS_MS = 2000
    expect(computeEffectiveDelayMs(500)).toBe(2000);
    expect(computeEffectiveDelayMs(5000)).toBe(5000);

    const start = new Date('2026-12-01T10:00:00.000Z');
    expect(computeRecipientScheduledAt(start, 0, 5000).toISOString()).toBe(
      '2026-12-01T10:00:00.000Z',
    );
    expect(computeRecipientScheduledAt(start, 2, 5000).toISOString()).toBe(
      '2026-12-01T10:00:10.000Z',
    );
  });

  it('rejects scheduling request when Idempotency-Key header is missing', async () => {
    const res = await request(app)
      .post('/api/v1/campaigns/schedule')
      .set('Cookie', ['zapmail_session=valid-token', `zapmail_csrf=${rawCsrf}`])
      .set('X-CSRF-Token', rawCsrf)
      .send({
        senderId,
        recipients: ['a@example.com'],
        subject: 'Hello',
        bodyHtml: '<p>Hello</p>',
        bodyText: 'Hello',
        startAt: '2026-12-01T10:00:00.000Z',
        delayBetweenEmailsMs: 3000,
        hourlyLimit: 100,
      });

    expect(res.status).toBe(400);
    expect(mockScheduleEmailCampaign).not.toHaveBeenCalled();
  });

  it('returns HTTP 202 with required campaign and email identifiers', async () => {
    const expected = {
      campaignId: '55555555-5555-4555-8555-555555555555',
      totalRecipients: 2,
      scheduledCount: 2,
      emailIds: [
        '66666666-6666-4666-8666-666666666661',
        '66666666-6666-4666-8666-666666666662',
      ],
      campaignStatus: 'SCHEDULED',
    };

    mockScheduleEmailCampaign.mockResolvedValueOnce({
      statusCode: 202,
      replayed: false,
      data: expected,
    });

    const res = await request(app)
      .post('/api/v1/campaigns/schedule')
      .set('Cookie', ['zapmail_session=valid-token', `zapmail_csrf=${rawCsrf}`])
      .set('X-CSRF-Token', rawCsrf)
      .set('Idempotency-Key', 'idem-key-12345678')
      .send({
        senderId,
        recipients: ['alice@example.com', 'bob@example.com'],
        subject: 'Launch Update',
        bodyHtml: '<p>Launch Update</p>',
        bodyText: 'Launch Update',
        startAt: '2026-12-01T10:00:00.000Z',
        delayBetweenEmailsMs: 5000,
        hourlyLimit: 150,
      });

    expect(res.status).toBe(202);
    expect(res.body.success).toBe(true);
    expect(res.body.data).toEqual(expected);
  });

  it('sets X-Idempotent-Replayed header when replaying an existing Idempotency-Key', async () => {
    mockScheduleEmailCampaign.mockResolvedValueOnce({
      statusCode: 202,
      replayed: true,
      data: {
        campaignId: '55555555-5555-4555-8555-555555555555',
        totalRecipients: 1,
        scheduledCount: 1,
        emailIds: ['66666666-6666-4666-8666-666666666661'],
        campaignStatus: 'SCHEDULED',
      },
    });

    const res = await request(app)
      .post('/api/v1/campaigns/schedule')
      .set('Cookie', ['zapmail_session=valid-token', `zapmail_csrf=${rawCsrf}`])
      .set('X-CSRF-Token', rawCsrf)
      .set('Idempotency-Key', 'idem-key-12345678')
      .send({
        senderId,
        recipients: ['alice@example.com'],
        subject: 'Launch Update',
        bodyHtml: '<p>Launch Update</p>',
        bodyText: 'Launch Update',
        startAt: '2026-12-01T10:00:00.000Z',
        delayBetweenEmailsMs: 5000,
        hourlyLimit: 150,
      });

    expect(res.status).toBe(202);
    expect(res.headers['x-idempotent-replayed']).toBe('true');
  });
});
