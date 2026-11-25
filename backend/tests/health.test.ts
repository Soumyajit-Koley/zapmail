import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/database/prisma', () => ({
  checkDatabaseHealth: vi.fn().mockResolvedValue({ status: 'up', latencyMs: 2 }),
}));

vi.mock('../src/config/redis', () => ({
  checkRedisHealth: vi.fn().mockResolvedValue({ status: 'up', latencyMs: 1 }),
}));

vi.mock('../src/services/cloudinary.service', () => ({
  checkCloudinaryHealth: vi.fn().mockResolvedValue({ status: 'up', latencyMs: 12 }),
}));

import { createApp } from '../src/app';

describe('Health & Foundation Endpoints', () => {
  const app = createApp();

  beforeEach(() => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ status: 'green' }),
      }),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('GET /health/live returns 200 and attaches X-Request-Id', async () => {
    const res = await request(app).get('/health/live');

    expect(res.status).toBe(200);
    expect(res.headers['x-request-id']).toBeDefined();
    expect(res.body.success).toBe(true);
    expect(res.body.data.status).toBe('ok');
  });

  it('GET /api/v1/health returns readiness status across dependencies', async () => {
    const res = await request(app).get('/api/v1/health');

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.dependencies.postgres.status).toBe('up');
    expect(res.body.data.dependencies.redis.status).toBe('up');
    expect(res.body.data.dependencies.elasticsearch.status).toBe('up');
    expect(res.body.data.dependencies.cloudinary.status).toBe('up');
  });

  it('returns standardized 404 JSON for unknown routes', async () => {
    const res = await request(app).get('/api/v1/does-not-exist');

    expect(res.status).toBe(404);
    expect(res.body.success).toBe(false);
    expect(res.body.error.code).toBe('NOT_FOUND');
  });
});
