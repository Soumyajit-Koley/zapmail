import nodemailer from 'nodemailer';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { sha256Hex } from '../src/utils/crypto';

const mockVerify = vi.fn();
const mockSendMail = vi.fn();
const mockClose = vi.fn();

vi.mock('nodemailer', () => ({
  default: {
    createTransport: vi.fn(() => ({
      verify: mockVerify,
      sendMail: mockSendMail,
      close: mockClose,
    })),
    getTestMessageUrl: vi.fn((info: { messageId?: string }) =>
      info.messageId ? `https://ethereal.email/message/${info.messageId}` : false,
    ),
  },
}));

const mockResolveSessionContext = vi.fn();
vi.mock('../src/modules/auth/session.service', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/modules/auth/session.service')>();
  return {
    ...actual,
    resolveSessionContext: (...args: unknown[]) => mockResolveSessionContext(...args),
  };
});

const mockListTenantSenders = vi.fn();
const mockCreateTenantSender = vi.fn();
const mockCreateTenantDemoSender = vi.fn();
const mockGetTenantSenderById = vi.fn();
const mockDeleteOrDisconnectTenantSender = vi.fn();

vi.mock('../src/modules/senders/sender.service', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/modules/senders/sender.service')>();
  return {
    ...actual,
    listTenantSenders: (...args: unknown[]) => mockListTenantSenders(...args),
    createTenantSender: (...args: unknown[]) => mockCreateTenantSender(...args),
    createTenantDemoSender: (...args: unknown[]) => mockCreateTenantDemoSender(...args),
    getTenantSenderById: (...args: unknown[]) => mockGetTenantSenderById(...args),
    deleteOrDisconnectTenantSender: (...args: unknown[]) =>
      mockDeleteOrDisconnectTenantSender(...args),
  };
});

vi.mock('../src/database', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/database')>();
  return {
    ...actual,
    prisma: {
      ...actual.prisma,
      senderAccount: {
        findUnique: vi.fn().mockResolvedValue({ id: '44444444-4444-4444-8444-444444444444' }),
      },
    },
  };
});

import { createApp } from '../src/app';
import { SenderTransportPool } from '../src/modules/senders/senderTransportPool';

describe('Multi-Sender Accounts API & Reusable Transport Pool', () => {
  const app = createApp();
  const rawCsrf = 'sender-test-csrf-token';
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

  const publicSender = {
    id: senderId,
    email: 'sender1@ethereal.email',
    displayName: 'Outreach One',
    smtpHost: 'smtp.ethereal.email',
    smtpPort: 587,
    smtpSecure: false,
    status: 'ACTIVE',
    hourlyLimit: 200,
    minDelayMs: 2000,
    isDefault: true,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  const publicDemoSender = {
    ...publicSender,
    email: ownerAuth.user.email,
    displayName: `${ownerAuth.user.name} (Demo)`,
    smtpHost: 'demo.invalid',
    isDefault: false,
    isDemo: true,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockResolveSessionContext.mockResolvedValue(ownerAuth);
  });

  it('GET /api/v1/senders lists tenant senders without exposing SMTP credentials', async () => {
    mockListTenantSenders.mockResolvedValueOnce([publicSender]);

    const res = await request(app)
      .get('/api/v1/senders')
      .set('Cookie', ['zapmail_session=valid-token']);

    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(1);
    expect(res.body.data[0].email).toBe('sender1@ethereal.email');
    expect(res.body.data[0].smtpUsername).toBeUndefined();
    expect(res.body.data[0].smtpUsernameEncrypted).toBeUndefined();
    expect(res.body.data[0].smtpPassword).toBeUndefined();
    expect(res.body.data[0].smtpPasswordEncrypted).toBeUndefined();
  });

  it('POST /api/v1/senders creates a sender using authenticated tenantId only', async () => {
    mockCreateTenantSender.mockResolvedValueOnce(publicSender);

    const res = await request(app)
      .post('/api/v1/senders')
      .set('Cookie', ['zapmail_session=valid-token', `zapmail_csrf=${rawCsrf}`])
      .set('X-CSRF-Token', rawCsrf)
      .send({
        email: 'sender1@ethereal.email',
        displayName: 'Outreach One',
        smtpHost: 'smtp.ethereal.email',
        smtpPort: 587,
        smtpSecure: false,
        smtpUsername: 'sender1@ethereal.email',
        smtpPassword: 'super-secret-ethereal-password',
        hourlyLimit: 200,
        minDelayMs: 2000,
        isDefault: true,
      });

    expect(res.status).toBe(201);
    expect(mockCreateTenantSender).toHaveBeenCalledWith(
      ownerAuth.tenant.id,
      expect.objectContaining({ email: 'sender1@ethereal.email' }),
    );
    expect(res.body.data.smtpPassword).toBeUndefined();
    expect(res.body.data.smtpUsername).toBeUndefined();
  });

  it('POST /api/v1/senders/demo creates a protected, non-sendable demo sender', async () => {
    mockCreateTenantDemoSender.mockResolvedValueOnce(publicDemoSender);

    const res = await request(app)
      .post('/api/v1/senders/demo')
      .set('Cookie', ['zapmail_session=valid-token', `zapmail_csrf=${rawCsrf}`])
      .set('X-CSRF-Token', rawCsrf)
      .send({
        email: ownerAuth.user.email,
        displayName: ownerAuth.user.name,
      });

    expect(res.status).toBe(201);
    expect(mockCreateTenantDemoSender).toHaveBeenCalledWith(
      ownerAuth.tenant.id,
      { email: ownerAuth.user.email, displayName: ownerAuth.user.name },
    );
    expect(res.body.data.isDemo).toBe(true);
    expect(res.body.data.smtpPasswordEncrypted).toBeUndefined();
  });

  it('POST /api/v1/senders/demo still requires CSRF protection', async () => {
    const res = await request(app)
      .post('/api/v1/senders/demo')
      .set('Cookie', ['zapmail_session=valid-token'])
      .send({
        email: ownerAuth.user.email,
        displayName: ownerAuth.user.name,
      });

    expect(res.status).toBe(403);
    expect(mockCreateTenantDemoSender).not.toHaveBeenCalled();
  });

  it('POST /api/v1/senders/demo still requires an authenticated session', async () => {
    const res = await request(app)
      .post('/api/v1/senders/demo')
      .send({
        email: ownerAuth.user.email,
        displayName: ownerAuth.user.name,
      });

    expect(res.status).toBe(401);
    expect(mockCreateTenantDemoSender).not.toHaveBeenCalled();
  });

  it('GET /api/v1/senders/:id returns single sender without credentials', async () => {
    mockGetTenantSenderById.mockResolvedValueOnce(publicSender);

    const res = await request(app)
      .get(`/api/v1/senders/${senderId}`)
      .set('Cookie', ['zapmail_session=valid-token']);

    expect(res.status).toBe(200);
    expect(res.body.data.id).toBe(senderId);
    expect(res.body.data.smtpPasswordEncrypted).toBeUndefined();
  });

  it('DELETE /api/v1/senders/:id removes or disconnects sender for tenant OWNER/ADMIN', async () => {
    mockDeleteOrDisconnectTenantSender.mockResolvedValueOnce({
      action: 'deleted',
      senderId,
    });

    const res = await request(app)
      .delete(`/api/v1/senders/${senderId}`)
      .set('Cookie', ['zapmail_session=valid-token', `zapmail_csrf=${rawCsrf}`])
      .set('X-CSRF-Token', rawCsrf);

    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ action: 'deleted', senderId });
  });

  it('SenderTransportPool reuses pooled transports per sender and isolates different senders', () => {
    const pool = new SenderTransportPool();
    const updatedAt = new Date('2026-11-25T00:00:00.000Z');

    const senderA = {
      senderId: 'sender-a',
      tenantId: ownerAuth.tenant.id,
      email: 'a@ethereal.email',
      displayName: 'Sender A',
      smtpHost: 'smtp.ethereal.email',
      smtpPort: 587,
      smtpSecure: false,
      smtpUsername: 'a@ethereal.email',
      smtpPassword: 'pass-a',
      status: 'ACTIVE' as const,
      hourlyLimit: 200,
      minDelayMs: 2000,
      updatedAt,
    };

    const senderB = {
      ...senderA,
      senderId: 'sender-b',
      email: 'b@ethereal.email',
      smtpUsername: 'b@ethereal.email',
      smtpPassword: 'pass-b',
    };

    const tA1 = pool.getOrCreate(senderA);
    const tA2 = pool.getOrCreate(senderA);
    const tB = pool.getOrCreate(senderB);

    expect(tA1).toBe(tA2);
    expect(tA1).not.toBe(tB);
    expect(pool.size()).toBe(2);
    expect(nodemailer.createTransport).toHaveBeenCalledTimes(2);
    expect(nodemailer.createTransport).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        pool: true,
        host: 'smtp.ethereal.email',
        auth: { user: 'a@ethereal.email', pass: 'pass-a' },
        maxConnections: expect.any(Number),
        maxMessages: expect.any(Number),
        connectionTimeout: expect.any(Number),
        greetingTimeout: expect.any(Number),
        socketTimeout: expect.any(Number),
      }),
    );

    pool.evict('sender-a');
    expect(pool.size()).toBe(1);
    expect(mockClose).toHaveBeenCalledTimes(1);

    pool.closeAll();
    expect(pool.size()).toBe(0);
  });
});
