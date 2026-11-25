import type Redis from 'ioredis';
import { env } from '../../config/env';
import { createRedisClient } from '../../config/redis';
import { RELEASE_EMAIL_SLOT_LUA } from './lua/releaseEmailSlot.lua';
import { RESERVE_EMAIL_SLOT_LUA } from './lua/reserveEmailSlot.lua';

export type RawReserveSlotReply = [
  number,
  string,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
];

export interface RateLimitRedisClient extends Redis {
  reserveEmailSlot(
    senderStateKey: string,
    reservedSetKey: string,
    campaignStateKey: string,
    emailId: string,
    senderLimit: number,
    campaignLimit: number,
    spacingMs: number,
    guardMs: number,
  ): Promise<RawReserveSlotReply>;

  releaseEmailSlot(
    senderStateKey: string,
    reservedSetKey: string,
    campaignStateKey: string,
    emailId: string,
    expectedWindowStartMs: number,
  ): Promise<number>;
}

export const RATE_LIMIT_KEY_PREFIX = `${env.REDIS_KEY_PREFIX}:rl`;

/**
 * All three keys share the {senderId} Redis Cluster hash tag so multi-key Lua
 * execution is atomic on both standalone Redis and Redis Cluster.
 */
export function buildRateLimitKeys(senderId: string, campaignId: string) {
  const senderTag = `{${senderId}}`;
  return {
    senderStateKey: `${RATE_LIMIT_KEY_PREFIX}:${senderTag}:state`,
    reservedSetKey: `${RATE_LIMIT_KEY_PREFIX}:${senderTag}:reserved`,
    campaignStateKey: `${RATE_LIMIT_KEY_PREFIX}:${senderTag}:campaign:${campaignId}:state`,
  };
}

let rateLimitClientInstance: RateLimitRedisClient | null = null;

export function getRateLimitRedisClient(): RateLimitRedisClient {
  if (rateLimitClientInstance) {
    return rateLimitClientInstance;
  }

  const client = createRedisClient('rate-limiter', {
    maxRetriesPerRequest: 3,
    enableReadyCheck: true,
  }) as RateLimitRedisClient;

  client.defineCommand('reserveEmailSlot', {
    numberOfKeys: 3,
    lua: RESERVE_EMAIL_SLOT_LUA,
  });

  client.defineCommand('releaseEmailSlot', {
    numberOfKeys: 3,
    lua: RELEASE_EMAIL_SLOT_LUA,
  });

  rateLimitClientInstance = client;
  return client;
}

export async function connectRateLimitRedis(): Promise<void> {
  const client = getRateLimitRedisClient();
  if (client.status === 'wait') {
    await client.connect();
  }
  await client.ping();
}

export async function disconnectRateLimitRedis(): Promise<void> {
  if (!rateLimitClientInstance) return;
  const client = rateLimitClientInstance;
  rateLimitClientInstance = null;
  if (client.status !== 'end') {
    await client.quit();
  }
}
