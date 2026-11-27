import { SlackConnectionStatus, SlackNotificationStatus } from '@prisma/client';
import { DelayedError, UnrecoverableError, type Job } from 'bullmq';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { encryptSecret, sha256Hex } from '../src/utils/crypto';

const mockResolveSessionContext = vi.hoisted(() => vi.fn());
vi.mock('../src/modules/auth/session.service', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/modules/auth/session.service')>();
  return {
    ...actual,
    resolveSessionContext: (...args: unknown[]) => mockResolveSessionContext(...args),
  };
});

const mockRedisSet = vi.hoisted(() => vi.fn());
const mockRedisGetdel = vi.hoisted(() => vi.fn());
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

const prismaMock = vi.hoisted(() => ({
  slackConnection: {
    findFirst: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
    upsert: vi.fn(),
  },
  rateLimitEvent: {
    findFirst: vi.fn(),
    updateMany: vi.fn(),
  },
}));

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
    pendingEmailCount: 37,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockResolveSessionContext.mockResolvedValue(ownerAuth);
    mockRedisSet.mockResolvedValue('OK');
    prismaMock.rateLimitEvent.findFirst.mockResolvedValue({
      slackNotificationStatus: SlackNotificationStatus.PENDING,
      slackDeliveryClaimToken: null,
      slackDeliveryLeaseUntil: null,
      slackDeliveryStartedAt: null,
    });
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

  it('GET /api/v1/integrations/slack/callback validates state and stores encrypted workspace credentials', async () => {
    const connectResponse = await request(app)
      .get('/api/v1/integrations/slack/connect?returnTo=%2Fdashboard%2Fsettings%2Fintegrations')
      .set('Cookie', ['zapmail_session=valid-token']);
    expect(connectResponse.status).toBe(302);

    const authorizationUrl = new URL(connectResponse.headers.location);
    const state = authorizationUrl.searchParams.get('state');
    const cookiePair = (connectResponse.headers['set-cookie']?.[0] ?? '').split(';')[0];
    expect(state).toBeTruthy();
    expect(cookiePair).toContain('zapmail_slack_oauth_tx=');

    const rawTxCookie = decodeURIComponent(cookiePair.split('=').slice(1).join('='));
    const storedState = mockRedisSet.mock.calls[0][1] as string;
    mockRedisGetdel.mockResolvedValueOnce(storedState);

    const publicConnection = {
      id: '99999999-9999-4999-8999-999999999999',
      workspaceId: 'T-OAUTH',
      workspaceName: 'Connected Workspace',
      defaultChannelId: 'C-ALERTS',
      defaultChannelName: '#zapmail-alerts',
      webhookConfigurationUrl: 'https://api.slack.com/apps/A123/incoming-webhooks',
      scopes: 'incoming-webhook',
      status: SlackConnectionStatus.ACTIVE,
      lastError: null,
      disconnectedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    prismaMock.slackConnection.updateMany.mockResolvedValue({ count: 0 });
    prismaMock.slackConnection.upsert.mockResolvedValue(publicConnection);

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          access_token: 'xoxb-test-access-token',
          refresh_token: 'xoxe-test-refresh-token',
          expires_in: 3600,
          scope: 'incoming-webhook',
          bot_user_id: 'U-BOT',
          team: { id: 'T-OAUTH', name: 'Connected Workspace' },
          incoming_webhook: {
            channel: '#zapmail-alerts',
            channel_id: 'C-ALERTS',
            configuration_url: 'https://api.slack.com/apps/A123/incoming-webhooks',
            url: 'https://hooks.slack.com/services/T-OAUTH/B-ALERTS/SECRET',
          },
        }),
      }),
    );

    const callback = await request(app)
      .get(`/api/v1/integrations/slack/callback?code=oauth-code&state=${encodeURIComponent(state!)}`)
      .set('Cookie', [cookiePair]);

    expect(callback.status).toBe(302);
    const redirect = new URL(callback.headers.location);
    expect(redirect.pathname).toBe('/dashboard/settings/integrations');
    expect(redirect.searchParams.get('slack')).toBe('connected');
    expect(redirect.searchParams.get('workspace')).toBe('Connected Workspace');
    expect(mockRedisGetdel).toHaveBeenCalledTimes(1);

    const upsertArgs = prismaMock.slackConnection.upsert.mock.calls[0][0];
    expect(upsertArgs.create.accessTokenEncrypted).not.toBe('xoxb-test-access-token');
    expect(upsertArgs.create.refreshTokenEncrypted).not.toBe('xoxe-test-refresh-token');
    expect(upsertArgs.create.webhookUrlEncrypted).not.toBe(
      'https://hooks.slack.com/services/T-OAUTH/B-ALERTS/SECRET',
    );
    expect(upsertArgs.create.defaultChannelName).toBe('#zapmail-alerts');
    expect(rawTxCookie).toBeTruthy();
  });

  it('validates OAuth state and browser binding when Slack authorization is denied', async () => {
    const connectResponse = await request(app)
      .get('/api/v1/integrations/slack/connect')
      .set('Cookie', ['zapmail_session=valid-token']);
    const authorizationUrl = new URL(connectResponse.headers.location);
    const state = authorizationUrl.searchParams.get('state');
    const cookiePair = (connectResponse.headers['set-cookie']?.[0] ?? '').split(';')[0];
    mockRedisGetdel.mockResolvedValueOnce(mockRedisSet.mock.calls[0][1] as string);
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const callback = await request(app)
      .get(`/api/v1/integrations/slack/callback?error=access_denied&state=${encodeURIComponent(state!)}`)
      .set('Cookie', [cookiePair]);

    expect(callback.status).toBe(302);
    const redirect = new URL(callback.headers.location);
    expect(redirect.pathname).toBe('/dashboard/settings/integrations');
    expect(redirect.searchParams.get('slack')).toBe('error');
    expect(redirect.searchParams.get('reason')).toBe('access_denied');
    expect(mockRedisGetdel).toHaveBeenCalledTimes(1);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(prismaMock.slackConnection.upsert).not.toHaveBeenCalled();
  });

  it('redirects token-exchange failures to the integration page without exposing provider details', async () => {
    const connectResponse = await request(app)
      .get('/api/v1/integrations/slack/connect')
      .set('Cookie', ['zapmail_session=valid-token']);
    const authorizationUrl = new URL(connectResponse.headers.location);
    const state = authorizationUrl.searchParams.get('state');
    const cookiePair = (connectResponse.headers['set-cookie']?.[0] ?? '').split(';')[0];
    mockRedisGetdel.mockResolvedValueOnce(mockRedisSet.mock.calls[0][1] as string);
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('provider internal detail')));

    const callback = await request(app)
      .get(`/api/v1/integrations/slack/callback?code=oauth-code&state=${encodeURIComponent(state!)}`)
      .set('Cookie', [cookiePair]);

    expect(callback.status).toBe(302);
    const redirect = new URL(callback.headers.location);
    expect(redirect.pathname).toBe('/dashboard/settings/integrations');
    expect(redirect.searchParams.get('slack')).toBe('error');
    expect(redirect.searchParams.get('reason')).toBe('oauth_failed');
    expect(callback.headers.location).not.toContain('provider internal detail');
  });

  it('restricts Slack connect to tenant owners and admins', async () => {
    mockResolveSessionContext.mockResolvedValueOnce({
      ...ownerAuth,
      tenant: { ...ownerAuth.tenant, role: 'MEMBER' },
    });

    const res = await request(app)
      .get('/api/v1/integrations/slack/connect')
      .set('Cookie', ['zapmail_session=valid-token']);

    expect(res.status).toBe(403);
    expect(mockRedisSet).not.toHaveBeenCalled();
  });

  it('does not treat a Slack access-denied callback without a valid state cookie as a validated denial', async () => {
    const res = await request(app).get(
      '/api/v1/integrations/slack/callback?error=access_denied&state=untrusted-state',
    );

    expect(res.status).toBe(302);
    const redirect = new URL(res.headers.location);
    expect(redirect.searchParams.get('slack')).toBe('error');
    expect(redirect.searchParams.get('reason')).toBe('invalid_state');
    expect(prismaMock.slackConnection.upsert).not.toHaveBeenCalled();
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
    expect(sentBody.text).toContain('Pending emails: 37');
    expect(JSON.stringify(sentBody)).not.toContain('recipient@example.com');
  });

  it('uses a newly connected tenant workspace for later events without restarting the worker', async () => {
    prismaMock.slackConnection.findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        id: '99999999-9999-4999-8999-999999999999',
        workspaceId: 'T-RECONNECTED',
        workspaceName: 'Reconnected Workspace',
        defaultChannelName: '#alerts',
        webhookUrlEncrypted: encryptSecret('https://hooks.slack.com/services/T-NEW/B-NEW/SECRET'),
      });
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => 'ok',
      headers: new Headers(),
    });
    vi.stubGlobal('fetch', fetchMock);

    const first = await deliverSlackRateLimitNotification(sampleNotification);
    const second = await deliverSlackRateLimitNotification({
      ...sampleNotification,
      rateLimitEventId: '88888888-8888-4888-8888-888888888887',
    });

    expect(first.outcome).toBe('skipped_not_connected');
    expect(second.outcome).toBe('sent');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      'https://hooks.slack.com/services/T-NEW/B-NEW/SECRET',
      expect.objectContaining({ method: 'POST' }),
    );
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

  it('marks ambiguous webhook network failures UNKNOWN and does not ask BullMQ to retry', async () => {
    prismaMock.slackConnection.findFirst.mockResolvedValueOnce({
      id: '99999999-9999-4999-8999-999999999999',
      workspaceId: 'T00',
      workspaceName: 'Acme Slack',
      defaultChannelName: '#alerts',
      webhookUrlEncrypted: encryptSecret('https://hooks.slack.com/services/T00/B00/AMBIGUOUS'),
    });
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('fetch failed')));

    const result = await deliverSlackRateLimitNotification(sampleNotification);

    expect(result.outcome).toBe('unknown');
    const unknownUpdate = prismaMock.rateLimitEvent.updateMany.mock.calls.find((call) =>
      call[0]?.data?.slackNotificationStatus === SlackNotificationStatus.UNKNOWN,
    );
    expect(unknownUpdate).toBeTruthy();
    expect(JSON.stringify(unknownUpdate)).not.toContain(
      'https://hooks.slack.com/services/T00/B00/AMBIGUOUS',
    );
  });

  it('does not post again when a PENDING event has a prior webhook-start marker', async () => {
    prismaMock.rateLimitEvent.findFirst.mockResolvedValueOnce({
      slackNotificationStatus: SlackNotificationStatus.PENDING,
      slackDeliveryClaimToken: null,
      slackDeliveryLeaseUntil: null,
      slackDeliveryStartedAt: new Date(),
    });
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const result = await deliverSlackRateLimitNotification(sampleNotification);

    expect(result.outcome).toBe('unknown');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(prismaMock.rateLimitEvent.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          slackNotificationStatus: SlackNotificationStatus.UNKNOWN,
        }),
      }),
    );
  });

  it('does not post again when the durable notification event is already SENT', async () => {
    prismaMock.rateLimitEvent.findFirst.mockResolvedValueOnce({
      slackNotificationStatus: SlackNotificationStatus.SENT,
      slackDeliveryClaimToken: null,
      slackDeliveryLeaseUntil: null,
      slackDeliveryStartedAt: new Date(),
    });
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const result = await deliverSlackRateLimitNotification(sampleNotification);

    expect(result.outcome).toBe('already_processed');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('delays a duplicate worker while another worker owns an active notification lease', async () => {
    const leaseUntil = new Date(Date.now() + 20_000);
    prismaMock.rateLimitEvent.findFirst.mockResolvedValueOnce({
      slackNotificationStatus: SlackNotificationStatus.SENDING,
      slackDeliveryClaimToken: 'active-worker-token',
      slackDeliveryLeaseUntil: leaseUntil,
      slackDeliveryStartedAt: null,
    });
    const moveToDelayed = vi.fn().mockResolvedValue(undefined);
    const fakeJob = {
      id: 'slack-rl-888',
      data: sampleNotification,
      moveToDelayed,
    } as unknown as Job<SlackRateLimitNotificationJobPayload, SlackWebhookDeliveryResult, string>;

    await expect(processSlackNotificationJob(fakeJob, 'duplicate-worker-token')).rejects.toBeInstanceOf(
      DelayedError,
    );
    expect(moveToDelayed).toHaveBeenCalledWith(expect.any(Number), 'duplicate-worker-token');
  });

});
