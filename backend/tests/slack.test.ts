import { SlackConnectionStatus, SlackNotificationStatus } from '@prisma/client';
import { DelayedError, UnrecoverableError, type Job } from 'bullmq';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { encryptSecret, sha256Hex } from '../src/utils/crypto';

const mockResolveSessionContext = vi.fn();
vi.mock('../src/modules/auth/session.service', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/modules/auth/session.service')>();
  return {
    ...actual,
    resolveSessionContext: (...args: unknown[]) => mockResolveSessionContext(...args),
  };
});

const mockRedisSet = vi.fn();
const mockRedisGetdel = vi.fn();
vi.mock('../src/config/redis', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/config/redis')>();
  return {
    ...actual,
    redisClient: {
      status: 'ready',
      connect: vi.fn().mockResolvedValue(undefined),
      set: (...args: unknown[]) => mockRedisSet(...args),
      getdel: (...args: unknown[]) => mockRedisGetdel(...args),
    },
  };
});

const prismaMock = {
  slackConnection: {
    findFirst: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
    upsert: vi.fn(),
  },
  rateLimitEvent: {
    updateMany: vi.fn(),
  },
};

vi.mock('../src/database', () => ({
  prisma: prismaMock,
  withTenantTransaction: vi.fn(
    async (_tenantId: string, cb: (tx: typeof prismaMock) => Promise<unknown>) => cb(prismaMock),
  ),
}));

import { createApp } from '../src/app';
import {
  deliverSlackRateLimitNotification,
  type SlackRateLimitNotificationJobPayload,
  type SlackWebhookDeliveryResult,
} from '../src/modules/slack';
import { processSlackNotificationJob } from '../src/modules/workers/slack.worker';

describe('Slack OAuth Integration & Rate-Limit Notifications', () => {
  const app = createApp();
  const rawCsrf = 'slack-test-csrf-token';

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

  const sampleNotification: SlackRateLimitNotificationJobPayload = {
    rateLimitEventId: '88888888-8888-4888-8888-888888888888',
    tenantId: ownerAuth.tenant.id,
    senderId: '44444444-4444-4444-8444-444444444444',
    senderEmail: 'outreach@ethereal.email',
    campaignId: '55555555-5555-4555-8555-555555555555',
    emailId: '66666666-6666-4666-8666-666666666661',
    limitType: 'SENDER_HOURLY_LIMIT',
    currentCount: 200,
    limitValue: 200,
    windowStart: '2026-12-01T10:00:00.000Z',
    windowEnd: '2026-12-01T11:00:00.000Z',
    deferredUntil: '2026-12-01T11:00:00.050Z',
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockResolveSessionContext.mockResolvedValue(ownerAuth);
    mockRedisSet.mockResolvedValue('OK');
    prismaMock.rateLimitEvent.updateMany.mockResolvedValue({ count: 1 });
    prismaMock.slackConnection.update.mockResolvedValue({});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('GET /api/v1/integrations/slack/connect redirects to Slack OAuth with incoming-webhook scope and sets binding cookie', async () => {
    const res = await request(app)
      .get('/api/v1/integrations/slack/connect')
      .set('Cookie', ['zapmail_session=valid-token']);

    expect(res.status).toBe(302);
    const location = new URL(res.headers.location);
    expect(location.origin).toBe('https://slack.com');
    expect(location.pathname).toBe('/oauth/v2/authorize');
    expect(location.searchParams.get('scope')).toBe('incoming-webhook');
    expect(location.searchParams.get('state')).toBeTruthy();
    expect(mockRedisSet).toHaveBeenCalledTimes(1);
    expect(res.headers['set-cookie']?.[0]).toContain('zapmail_slack_oauth_tx=');
  });

  it('GET /api/v1/integrations/slack/status returns safe metadata without exposing webhook URLs or tokens', async () => {
    prismaMock.slackConnection.findFirst.mockResolvedValueOnce({
      id: '99999999-9999-4999-8999-999999999999',
      workspaceId: 'T12345',
      workspaceName: 'Acme Slack',
      defaultChannelId: 'C12345',
      defaultChannelName: '#email-alerts',
      webhookConfigurationUrl: 'https://acme.slack.com/services/B123',
      scopes: 'incoming-webhook',
      status: SlackConnectionStatus.ACTIVE,
      lastError: null,
      disconnectedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const res = await request(app)
      .get('/api/v1/integrations/slack/status')
      .set('Cookie', ['zapmail_session=valid-token']);

    expect(res.status).toBe(200);
    expect(res.body.data.connected).toBe(true);
    expect(res.body.data.connection.workspaceName).toBe('Acme Slack');
    expect(res.body.data.connection.webhookUrl).toBeUndefined();
    expect(res.body.data.connection.webhookUrlEncrypted).toBeUndefined();
    expect(res.body.data.connection.accessTokenEncrypted).toBeUndefined();
  });

  it('DELETE /api/v1/integrations/slack/disconnect requires CSRF and scrubs encrypted credentials', async () => {
    prismaMock.slackConnection.findFirst.mockResolvedValueOnce({
      id: '99999999-9999-4999-8999-999999999999',
      workspaceId: 'T12345',
      accessTokenEncrypted: encryptSecret('xoxb-secret-token'),
    });

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ ok: true }) }),
    );

    const res = await request(app)
      .delete('/api/v1/integrations/slack/disconnect')
      .set('Cookie', ['zapmail_session=valid-token', `zapmail_csrf=${rawCsrf}`])
      .set('X-CSRF-Token', rawCsrf);

    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ disconnected: true, workspaceId: 'T12345' });
    expect(prismaMock.slackConnection.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: SlackConnectionStatus.REVOKED,
          webhookUrlEncrypted: null,
          accessTokenEncrypted: null,
        }),
      }),
    );
  });

  it('skips rate-limit notification safely when Slack is disconnected', async () => {
    prismaMock.slackConnection.findFirst.mockResolvedValueOnce(null);

    const result = await deliverSlackRateLimitNotification(sampleNotification);

    expect(result.outcome).toBe('skipped_not_connected');
    expect(prismaMock.rateLimitEvent.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          slackNotificationStatus: SlackNotificationStatus.SKIPPED,
        }),
      }),
    );
  });

  it('delivers verified Slack webhook message with all required rate-limit fields', async () => {
    const encryptedUrl = encryptSecret('https://hooks.slack.com/services/T00/B00/XXXX');
    prismaMock.slackConnection.findFirst.mockResolvedValueOnce({
      id: '99999999-9999-4999-8999-999999999999',
      workspaceId: 'T00',
      workspaceName: 'Acme Slack',
      defaultChannelName: '#alerts',
      webhookUrlEncrypted: encryptedUrl,
    });

    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => 'ok',
      headers: new Headers(),
    });
    vi.stubGlobal('fetch', fetchMock);

    const result = await deliverSlackRateLimitNotification(sampleNotification);

    expect(result.outcome).toBe('sent');
    expect(fetchMock).toHaveBeenCalledWith(
      'https://hooks.slack.com/services/T00/B00/XXXX',
      expect.objectContaining({ method: 'POST' }),
    );

    const sentBody = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    expect(sentBody.text).toContain(sampleNotification.senderEmail);
    expect(sentBody.text).toContain(sampleNotification.senderId);
    expect(sentBody.text).toContain('200/200');
    expect(sentBody.text).toContain(sampleNotification.windowStart);
    expect(sentBody.text).toContain(sampleNotification.windowEnd);
  });

  it('marks Slack connection REVOKED and throws UnrecoverableError on revoked webhook (HTTP 403)', async () => {
    prismaMock.slackConnection.findFirst.mockResolvedValueOnce({
      id: '99999999-9999-4999-8999-999999999999',
      workspaceId: 'T00',
      workspaceName: 'Acme Slack',
      defaultChannelName: '#alerts',
      webhookUrlEncrypted: encryptSecret('https://hooks.slack.com/services/T00/B00/REVOKED'),
    });

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: false,
        status: 403,
        text: async () => 'invalid_token',
        headers: new Headers(),
      }),
    );

    const fakeJob = {
      id: 'slack-rl-888',
      data: sampleNotification,
      moveToDelayed: vi.fn(),
    } as unknown as Job<SlackRateLimitNotificationJobPayload, SlackWebhookDeliveryResult, string>;

    await expect(processSlackNotificationJob(fakeJob, 'tok-1')).rejects.toBeInstanceOf(
      UnrecoverableError,
    );

    expect(prismaMock.slackConnection.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: SlackConnectionStatus.REVOKED,
          webhookUrlEncrypted: null,
        }),
      }),
    );
  });

  it('defers via BullMQ moveToDelayed + DelayedError when Slack responds with HTTP 429 Retry-After', async () => {
    prismaMock.slackConnection.findFirst.mockResolvedValueOnce({
      id: '99999999-9999-4999-8999-999999999999',
      workspaceId: 'T00',
      workspaceName: 'Acme Slack',
      defaultChannelName: '#alerts',
      webhookUrlEncrypted: encryptSecret('https://hooks.slack.com/services/T00/B00/LIVE'),
    });

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: false,
        status: 429,
        text: async () => 'rate_limited',
        headers: new Headers({ 'retry-after': '15' }),
      }),
    );

    const moveToDelayed = vi.fn().mockResolvedValue(undefined);
    const fakeJob = {
      id: 'slack-rl-888',
      data: sampleNotification,
      moveToDelayed,
    } as unknown as Job<SlackRateLimitNotificationJobPayload, SlackWebhookDeliveryResult, string>;

    await expect(processSlackNotificationJob(fakeJob, 'tok-429')).rejects.toBeInstanceOf(
      DelayedError,
    );
    expect(moveToDelayed).toHaveBeenCalledWith(expect.any(Number), 'tok-429');
  });
});
