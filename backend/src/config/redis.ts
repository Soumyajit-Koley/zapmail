import Redis, { type RedisOptions } from 'ioredis';
import { env } from './env';
import { logger } from './logger';
import type { DependencyHealth } from '../types/common';

export function buildRedisOptions(overrides?: Partial<RedisOptions>): RedisOptions {
  return {
    lazyConnect: true,
    enableReadyCheck: true,
    maxRetriesPerRequest: 3,
    retryStrategy: (times: number) => {
      if (times > 10) {
        return Math.min(times * 500, 10_000);
      }
      return Math.min(times * 200, 3_000);
    },
    ...overrides,
  };
}

export function createRedisClient(name: string, overrides?: Partial<RedisOptions>): Redis {
  const client = new Redis(env.REDIS_URL, buildRedisOptions(overrides));

  client.on('connect', () => {
    logger.info({ redisClient: name }, 'Redis TCP connection established');
  });

  client.on('ready', () => {
    logger.info({ redisClient: name }, 'Redis client ready');
  });

  client.on('error', (error: Error) => {
    logger.error({ err: error, redisClient: name }, 'Redis client error');
  });

  client.on('close', () => {
    logger.warn({ redisClient: name }, 'Redis connection closed');
  });

  return client;
}

export const redisClient = createRedisClient('primary');

export async function connectRedis(): Promise<void> {
  if (redisClient.status === 'wait') {
    await redisClient.connect();
  }
  await redisClient.ping();
}

export async function disconnectRedis(): Promise<void> {
  if (redisClient.status !== 'end') {
    await redisClient.quit();
  }
}

export async function checkRedisHealth(): Promise<DependencyHealth> {
  const start = Date.now();
  try {
    if (redisClient.status === 'wait') {
      await redisClient.connect();
    }
    const pong = await redisClient.ping();
    return {
      status: pong === 'PONG' ? 'up' : 'degraded',
      latencyMs: Date.now() - start,
    };
  } catch (error) {
    return {
      status: 'down',
      latencyMs: Date.now() - start,
      message: error instanceof Error ? error.message : 'Redis health check failed',
    };
  }
}
