import type { Request, Response } from 'express';
import { env } from '../../config/env';
import { checkRedisHealth } from '../../config/redis';
import { checkDatabaseHealth } from '../../database/prisma';
import { checkCloudinaryHealth } from '../../services/cloudinary.service';
import type { DependencyHealth } from '../../types/common';
import { sendSuccess } from '../../utils/response';

async function checkElasticsearchHealth(): Promise<DependencyHealth> {
  const start = Date.now();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 3000);

  try {
    const headers: Record<string, string> = {};
    if (env.ELASTICSEARCH_API_KEY) {
      headers.Authorization = `ApiKey ${env.ELASTICSEARCH_API_KEY}`;
    }

    const response = await fetch(`${env.ELASTICSEARCH_NODE}/_cluster/health`, {
      method: 'GET',
      headers,
      signal: controller.signal,
    });

    if (!response.ok) {
      return {
        status: 'degraded',
        latencyMs: Date.now() - start,
        message: `HTTP ${response.status}`,
      };
    }

    const body = (await response.json()) as { status?: string };
    return {
      status: body.status === 'red' ? 'degraded' : 'up',
      latencyMs: Date.now() - start,
    };
  } catch (error) {
    return {
      status: 'degraded',
      latencyMs: Date.now() - start,
      message: error instanceof Error ? error.message : 'Elasticsearch unreachable',
    };
  } finally {
    clearTimeout(timeout);
  }
}

export function getLiveness(req: Request, res: Response): void {
  sendSuccess(req, res, {
    status: 'ok',
    service: env.APP_NAME,
    uptimeSeconds: Math.floor(process.uptime()),
    timestamp: new Date().toISOString(),
  });
}

export async function getReadiness(req: Request, res: Response): Promise<void> {
  const [postgres, redis, elasticsearch, cloudinary] = await Promise.all([
    checkDatabaseHealth(),
    checkRedisHealth(),
    checkElasticsearchHealth(),
    checkCloudinaryHealth(),
  ]);

  const coreHealthy = postgres.status === 'up' && redis.status === 'up';
  const statusCode = coreHealthy ? 200 : 503;

  res.status(statusCode).json({
    success: coreHealthy,
    data: {
      status: coreHealthy ? 'ready' : 'unavailable',
      service: env.APP_NAME,
      timestamp: new Date().toISOString(),
      dependencies: {
        postgres,
        redis,
        elasticsearch,
        cloudinary,
      },
    },
    requestId: req.requestId,
  });
}
