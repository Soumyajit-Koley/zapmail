import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { env } from '../src/config/env';
import { sha256Hex } from '../src/utils/crypto';

const mockResolveSessionContext = vi.fn();
const mockRevokeSession = vi.fn();
const mockCreateGoogleAuthorizationRequest = vi.fn();

vi.mock('../src/modules/auth/session.service', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/modules/auth/session.service')>();
  return {
    ...actual,
    resolveSessionContext: (...args: unknown[]) => mockResolveSessionContext(...args),
    revokeSession: (...args: unknown[]) => mockRevokeSession(...args),
  };
});

vi.mock('../src/modules/auth/googleOAuth.service', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/modules/auth/googleOAuth.service')>();
  return {
    ...actual,
    createGoogleAuthorizationRequest: (...args: unknown[]) =>
      mockCreateGoogleAuthorizationRequest(...args),
  };
});

import { createApp } from '../src/app';

describe('Google OAuth & Tenant Authorization Security', () => {
  const app = createApp();
  const rawCsrf = 'csrf-token-value-for-unit-test';

  const validAuthContext = {
    sessionId: '11111111-1111-4111-8111-111111111111',
    csrfTokenHash: sha256Hex(rawCsrf),
    sessionExpiresAt: new Date(Date.now() + 60_000),
    user: {
      id: '22222222-2222-4222-8222-222222222222',
      email: 'alice@example.com',
      name: 'Alice',
      avatar: null,
    },
    tenant: {
      id: '33333333-3333-4333-8333-333333333333',
      name: "Alice's Workspace",
      role: 'OWNER',
    },
    memberships: [
      {
        id: '33333333-3333-4333-8333-333333333333',
        name: "Alice's Workspace",
        role: 'OWNER',
      },
    ],
  };

  it('GET /api/v1/auth/me rejects unauthenticated requests with 401', async () => {
    const res = await request(app).get('/api/v1/auth/me');
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHORIZED');
  });

  it('GET /api/v1/auth/me returns server-derived user and tenant for valid session cookie', async () => {
    mockResolveSessionContext.mockResolvedValueOnce(validAuthContext);

    const res = await request(app)
      .get('/api/v1/auth/me')
      .set('Cookie', ['zapmail_session=valid-opaque-session-token']);

    expect(res.status).toBe(200);
    expect(res.body.data.user.email).toBe('alice@example.com');
    expect(res.body.data.tenant.id).toBe(validAuthContext.tenant.id);
  });

  it('GET /api/auth/google/url returns the OAuth URL and scopes its binding cookie to the callback', async () => {
    mockCreateGoogleAuthorizationRequest.mockResolvedValueOnce({
      authorizationUrl: 'https://accounts.google.com/o/oauth2/v2/auth?state=test',
      txBindingToken: 'transaction-binding-token',
      ttlSeconds: 600,
    });

    const originalSameSite = env.SESSION_COOKIE_SAME_SITE;
    env.SESSION_COOKIE_SAME_SITE = 'strict';
    try {
      const res = await request(app).get('/api/auth/google/url?returnTo=%2Fdashboard');

      expect(res.status).toBe(200);
      expect(res.body.data.authorizationUrl).toContain('https://accounts.google.com/');
      expect(res.headers['set-cookie'][0]).toContain(
        'Path=/api/v1/auth/google/callback',
      );
      expect(res.headers['set-cookie'][0]).toContain('SameSite=Lax');
      expect(mockCreateGoogleAuthorizationRequest).toHaveBeenCalledWith('/dashboard');
    } finally {
      env.SESSION_COOKIE_SAME_SITE = originalSameSite;
    }
  });

  it('GET /api/auth/me returns a frontend-compatible user and CSRF token', async () => {
    mockResolveSessionContext.mockResolvedValueOnce(validAuthContext);

    const res = await request(app)
      .get('/api/auth/me')
      .set('Cookie', [
        'zapmail_session=valid-opaque-session-token',
        `zapmail_csrf=${rawCsrf}`,
      ]);

    expect(res.status).toBe(200);
    expect(res.body.data.user).toEqual(validAuthContext.user);
    expect(res.body.data.csrfToken).toBe(rawCsrf);
  });

  it('rejects client-supplied tenantId spoofing in query with 403', async () => {
    mockResolveSessionContext.mockResolvedValueOnce(validAuthContext);

    const res = await request(app)
      .get('/api/v1/auth/me?tenantId=99999999-9999-4999-8999-999999999999')
      .set('Cookie', ['zapmail_session=valid-opaque-session-token']);

    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('FORBIDDEN');
  });

  it('POST /api/v1/auth/logout enforces CSRF token match and revokes session', async () => {
    mockResolveSessionContext.mockResolvedValueOnce(validAuthContext);

    const missingCsrf = await request(app)
      .post('/api/v1/auth/logout')
      .set('Cookie', ['zapmail_session=valid-opaque-session-token']);
    expect(missingCsrf.status).toBe(403);

    mockResolveSessionContext.mockResolvedValueOnce(validAuthContext);
    mockRevokeSession.mockResolvedValueOnce(undefined);

    const validLogout = await request(app)
      .post('/api/v1/auth/logout')
      .set('Cookie', [
        'zapmail_session=valid-opaque-session-token',
        `zapmail_csrf=${rawCsrf}`,
      ])
      .set('X-CSRF-Token', rawCsrf);

    expect(validLogout.status).toBe(200);
    expect(validLogout.body.data.loggedOut).toBe(true);
    expect(mockRevokeSession).toHaveBeenCalledWith(validAuthContext.sessionId);
  });

  it('GET /api/v1/auth/google/callback rejects missing code/state with 400', async () => {
    const res = await request(app).get('/api/v1/auth/google/callback');
    expect(res.status).toBe(400);
  });
});
