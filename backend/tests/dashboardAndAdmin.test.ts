import { CampaignStatus, EmailStatus, SenderStatus, TenantRole } from '@prisma/client';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { sha256Hex } from '../src/utils/crypto';

const mockResolveSessionContext = vi.hoisted(() => vi.fn());
vi.mock('../src/modules/auth/session.service', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/modules/auth/session.service')>();
  return {
    ...actual,
    resolveSessionContext: (...args: unknown[]) => mockResolveSessionContext(...args),
  };
});

const prismaMock = vi.hoisted(() => ({
  emailMessage: {
    count: vi.fn(),
    findMany: vi.fn(),
    findUnique: vi.fn(),
    groupBy: vi.fn(),
  },
  emailCampaign: {
    count: vi.fn(),
    findMany: vi.fn(),
    findUnique: vi.fn(),
  },
}));

vi.mock('../src/database', () => ({
  prisma: prismaMock,
  withTenantTransaction: vi.fn(),
}));

const mockSearchTenantEmails = vi.hoisted(() => vi.fn());
vi.mock('../src/modules/search', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/modules/search')>();
  return {
    ...actual,
    searchTenantEmails: (...args: unknown[]) => mockSearchTenantEmails(...args),
  };
});

import { createApp } from '../src/app';
import { sanitizeBullBoardData } from '../src/modules/queue/bullBoard';

describe('Bull Board Access Control & Email/Campaign Dashboard APIs', () => {
  const app = createApp();
  const rawCsrf = 'dashboard-test-csrf-token';
  const tenantId = '33333333-3333-4333-8333-333333333333';
  const senderId = '44444444-4444-4444-8444-444444444444';
  const campaignId = '55555555-5555-4555-8555-555555555555';
  const emailId = '66666666-6666-4666-8666-666666666661';

  const makeAuth = (role: TenantRole) => ({
    sessionId: '11111111-1111-4111-8111-111111111111',
    csrfTokenHash: sha256Hex(rawCsrf),
    sessionExpiresAt: new Date(Date.now() + 60_000),
    user: {
      id: '22222222-2222-4222-8222-222222222222',
      email: 'admin@example.com',
      name: 'Admin User',
      avatar: null,
    },
    tenant: {
      id: tenantId,
      name: 'Acme Workspace',
      role,
    },
    memberships: [{ id: tenantId, name: 'Acme Workspace', role }],
  });

  const sampleDbEmailRow = {
    id: emailId,
    campaignId,
    recipientEmail: 'lead@example.com',
    subject: 'Product Launch',
    bodyHtml: '<p>Welcome aboard!</p>',
    bodyText: 'Welcome aboard!',
    status: EmailStatus.QUEUED,
    scheduledAt: new Date('2026-12-01T10:00:00.000Z'),
    sentAt: null,
    bullJobId: `email-${emailId}`,
    messageId: null,
    etherealPreviewUrl: null,
    errorMessage: null,
    attemptCount: 0,
    maxAttempts: 5,
    createdAt: new Date('2026-12-01T09:00:00.000Z'),
    updatedAt: new Date('2026-12-01T09:00:00.000Z'),
    sender: {
      id: senderId,
      displayName: 'Sales Team',
      email: 'sales@ethereal.email',
      status: SenderStatus.ACTIVE,
    },
    attachments: [],
    campaign: {
      id: campaignId,
      subject: 'Product Launch',
      startAt: new Date('2026-12-01T10:00:00.000Z'),
      delayBetweenEmailsMs: 2000,
      hourlyLimit: 200,
      totalRecipients: 1,
      status: CampaignStatus.SCHEDULED,
      attachments: [
        {
          id: '77777777-7777-4777-8777-777777777771',
          originalFilename: 'brochure.pdf',
          mimeType: 'application/pdf',
          extension: 'pdf',
          sizeBytes: 120400,
          cloudinarySecureUrl: 'https://res.cloudinary.com/demo/raw/upload/brochure.pdf',
          cloudinaryResourceType: 'RAW',
          thumbnailUrl: null,
          createdAt: new Date('2026-12-01T09:00:00.000Z'),
        },
      ],
    },
    attempts: [],
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('rejects unauthenticated access to /admin/queues with 401', async () => {
    const res = await request(app).get('/admin/queues');
    expect(res.status).toBe(401);
  });

  it('rejects non-admin MEMBER role access to /admin/queues with 403', async () => {
    mockResolveSessionContext.mockResolvedValueOnce(makeAuth(TenantRole.MEMBER));

    const res = await request(app)
      .get('/admin/queues')
      .set('Cookie', ['zapmail_session=member-token']);
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('FORBIDDEN');
  });

  it('redacts sensitive fields in sanitizeBullBoardData', () => {
    const sanitized = sanitizeBullBoardData({
      emailId,
      tenantId,
      smtpPassword: 'super-secret-password',
      webhookUrl: 'https://hooks.slack.com/services/T0/B0/SECRET',
      bodyHtml: '<p>Confidential body</p>',
      nested: { accessToken: 'xoxb-secret', safeCount: 5 },
    }) as Record<string, unknown>;

    expect(sanitized.emailId).toBe(emailId);
    expect(sanitized.smtpPassword).toBe('[REDACTED]');
    expect(sanitized.webhookUrl).toBe('[REDACTED]');
    expect(sanitized.bodyHtml).toBe('[REDACTED]');
    expect((sanitized.nested as Record<string, unknown>).accessToken).toBe('[REDACTED]');
    expect((sanitized.nested as Record<string, unknown>).safeCount).toBe(5);
  });

  it('GET /api/v1/emails/scheduled returns paginated scheduled emails with sender & attachments', async () => {
    mockResolveSessionContext.mockResolvedValueOnce(makeAuth(TenantRole.OWNER));
    prismaMock.emailMessage.count.mockResolvedValueOnce(1);
    prismaMock.emailMessage.findMany.mockResolvedValueOnce([sampleDbEmailRow]);

    const res = await request(app)
      .get('/api/v1/emails/scheduled?page=1&limit=20')
      .set('Cookie', ['zapmail_session=valid-token']);

    expect(res.status).toBe(200);
    expect(res.body.data.items).toHaveLength(1);
    expect(res.body.data.items[0].sender.email).toBe('sales@ethereal.email');
    expect(res.body.data.items[0].attachmentCount).toBe(1);
    expect(res.body.data.items[0].attachments[0].name).toBe('brochure.pdf');
    expect(prismaMock.emailMessage.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          AND: expect.arrayContaining([
            {
              status: {
                in: [EmailStatus.SCHEDULED, EmailStatus.QUEUED],
              },
            },
          ]),
        },
      }),
    );
  });

  it('GET /api/v1/emails/sent delegates search query to Elasticsearch and hydrates from PostgreSQL', async () => {
    mockResolveSessionContext.mockResolvedValueOnce(makeAuth(TenantRole.OWNER));
    mockSearchTenantEmails.mockResolvedValueOnce({
      engine: 'elasticsearch',
      items: [{ emailId }],
      pagination: { page: 1, limit: 20, total: 1, totalPages: 1 },
    });
    prismaMock.emailMessage.findMany.mockResolvedValueOnce([
      {
        ...sampleDbEmailRow,
        status: EmailStatus.SENT,
        sentAt: new Date('2026-12-01T10:00:05.000Z'),
      },
    ]);

    const res = await request(app)
      .get('/api/v1/emails/sent?q=Launch')
      .set('Cookie', ['zapmail_session=valid-token']);

    expect(res.status).toBe(200);
    expect(res.headers['x-query-engine']).toBe('elasticsearch');
    expect(mockSearchTenantEmails).toHaveBeenCalledTimes(1);
    expect(mockSearchTenantEmails).toHaveBeenCalledWith(
      tenantId,
      expect.objectContaining({
        statuses: expect.arrayContaining([EmailStatus.SENDING]),
      }),
    );
    expect(res.body.data.items[0].status).toBe('sent');
  });

  it('GET /api/v1/emails/:id returns full authoritative email detail with body, attachments & attempts', async () => {
    mockResolveSessionContext.mockResolvedValueOnce(makeAuth(TenantRole.OWNER));
    // First findUnique is requireResourceOwnership('email'), second is getTenantEmailDetailById
    prismaMock.emailMessage.findUnique
      .mockResolvedValueOnce({ id: emailId, campaign: { createdByUserId: '22222222-2222-4222-8222-222222222222' } })
      .mockResolvedValueOnce(sampleDbEmailRow);

    const res = await request(app)
      .get(`/api/v1/emails/${emailId}`)
      .set('Cookie', ['zapmail_session=valid-token']);

    expect(res.status).toBe(200);
    expect(res.body.data.id).toBe(emailId);
    expect(res.body.data.bodyHtml).toBe('<p>Welcome aboard!</p>');
    expect(res.body.data.attachments).toHaveLength(1);
  });

  it('GET /api/v1/campaigns and GET /api/v1/campaigns/:id enforce tenant scoping and return status counts', async () => {
    mockResolveSessionContext.mockResolvedValueOnce(makeAuth(TenantRole.OWNER));
    prismaMock.emailCampaign.count.mockResolvedValueOnce(1);
    prismaMock.emailCampaign.findMany.mockResolvedValueOnce([
      {
        id: campaignId,
        subject: 'Product Launch',
        bodyText: 'Welcome aboard!',
        startAt: new Date('2026-12-01T10:00:00.000Z'),
        delayBetweenEmailsMs: 2000,
        hourlyLimit: 200,
        totalRecipients: 1,
        status: CampaignStatus.SCHEDULED,
        createdAt: new Date('2026-12-01T09:00:00.000Z'),
        updatedAt: new Date('2026-12-01T09:00:00.000Z'),
        sender: sampleDbEmailRow.sender,
        _count: { attachments: 1 },
      },
    ]);
    prismaMock.emailMessage.groupBy.mockResolvedValueOnce([
      { campaignId, status: EmailStatus.QUEUED, _count: { _all: 1 } },
    ]);

    const listRes = await request(app)
      .get('/api/v1/campaigns')
      .set('Cookie', ['zapmail_session=valid-token']);

    expect(listRes.status).toBe(200);
    expect(listRes.body.data.items).toHaveLength(1);
    expect(listRes.body.data.items[0].counts.queued).toBe(1);

    mockResolveSessionContext.mockResolvedValueOnce(makeAuth(TenantRole.OWNER));
    prismaMock.emailCampaign.findUnique
      .mockResolvedValueOnce({ id: campaignId, createdByUserId: '22222222-2222-4222-8222-222222222222' })
      .mockResolvedValueOnce({
        id: campaignId,
        subject: sampleDbEmailRow.campaign.subject,
        bodyHtml: sampleDbEmailRow.bodyHtml,
        bodyText: sampleDbEmailRow.bodyText,
        startAt: sampleDbEmailRow.campaign.startAt,
        delayBetweenEmailsMs: sampleDbEmailRow.campaign.delayBetweenEmailsMs,
        hourlyLimit: sampleDbEmailRow.campaign.hourlyLimit,
        totalRecipients: sampleDbEmailRow.campaign.totalRecipients,
        status: sampleDbEmailRow.campaign.status,
        createdAt: sampleDbEmailRow.createdAt,
        updatedAt: sampleDbEmailRow.updatedAt,
        sender: sampleDbEmailRow.sender,
        attachments: sampleDbEmailRow.campaign.attachments,
      });
    prismaMock.emailMessage.groupBy.mockResolvedValueOnce([
      { campaignId, status: EmailStatus.QUEUED, _count: { _all: 1 } },
    ]);
    prismaMock.emailMessage.count.mockResolvedValueOnce(1);
    prismaMock.emailMessage.findMany.mockResolvedValueOnce([sampleDbEmailRow]);

    const detailRes = await request(app)
      .get(`/api/v1/campaigns/${campaignId}`)
      .set('Cookie', ['zapmail_session=valid-token']);

    expect(detailRes.status).toBe(200);
    expect(detailRes.body.data.id).toBe(campaignId);
    expect(detailRes.body.data.recipients.items).toHaveLength(1);
  });
});
