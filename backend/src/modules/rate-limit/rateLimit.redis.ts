import type Redis from 'ioredis';
import { env } from '../../config/env';
import { createRedisClient } from '../../config/redis';
import { COMMIT_EMAIL_SLOT_LUA } from './lua/commitEmailSlot.lua';
import { RELEASE_EMAIL_SLOT_LUA } from './lua/releaseEmailSlot.lua';
import { ROLLBACK_RATE_LIMIT_NOTIFICATION_LUA } from './lua/rollbackRateLimitNotification.lua';
import { RESERVE_EMAIL_SLOT_LUA } from './lua/reserveEmailSlot.lua';

export type RawReserveSlotReply = [
  number, // allowed
  string, // reason
  number, // redis now
  number, // window start
  number, // window end
  number, // retry at
  number, // current count
  number, // limit value
  number, // should emit event
  number, // sender count
  number, // campaign count
  number, // already reserved
  string, // reservation owner token
];

export interface RateLimitRedisClient extends Redis {
  reserveEmailSlot(
    senderStateKey: string,
    reservedSetKey: string,
    campaignStateKey: string,
    reservationOwnerKey: string,
    reservationLeaseKey: string,
    reservationStatusKey: string,
    deferredUntilKey: string,
    deferredReasonKey: string,
    emailId: string,
    reservationToken: string,
    senderLimit: number,
    campaignLimit: number,
    spacingMs: number,
    guardMs: number,
    windowMs: number,
    reservationLeaseMs: number,
  ): Promise<RawReserveSlotReply>;

  commitEmailSlot(
    senderStateKey: string,
    reservedSetKey: string,
    reservationOwnerKey: string,
    reservationLeaseKey: string,
    reservationStatusKey: string,
    deferredUntilKey: string,
    deferredReasonKey: string,
    emailId: string,
    reservationToken: string,
    dispatchToken: string,
    expectedWindowStartMs: number,
    spacingMs: number,
    guardMs: number,
    windowMs: number,
  ): Promise<[number, number]>;

  rollbackRateLimitNotificationClaim(
    stateKey: string,
    deferredUntilKey: string,
    deferredReasonKey: string,
    windowStartMs: number,
    ownerToken: string,
    emailId: string,
    expectedReason: string,
  ): Promise<number>;

  releaseEmailSlot(
    senderStateKey: string,
    reservedSetKey: string,
    campaignStateKey: string,
    reservationOwnerKey: string,
    reservationLeaseKey: string,
    reservationStatusKey: string,
    deferredUntilKey: string,
    deferredReasonKey: string,
    emailId: string,
    expectedWindowStartMs: number,
    reservationToken: string,
    allowCommitted: number,
    preserveDeferral: number,
  ): Promise<number>;
}

export const RATE_LIMIT_KEY_PREFIX = `${env.REDIS_KEY_PREFIX}:rl`;

/**
 * Every key uses the same senderId hash tag. This is required for Redis Cluster,
 * where a Lua script may atomically access only keys in one hash slot.
 */
export function buildRateLimitKeys(senderId: string, campaignId: string) {
  const senderTag = `{${senderId}}`;
  const base = `${RATE_LIMIT_KEY_PREFIX}:${senderTag}`;
  return {
    senderStateKey: `${base}:state`,
    reservedSetKey: `${base}:reserved`,
    campaignStateKey: `${base}:campaign:${campaignId}:state`,
    reservationOwnerKey: `${base}:reservation-owner`,
    reservationLeaseKey: `${base}:reservation-lease`,
    reservationStatusKey: `${base}:reservation-status`,
    deferredUntilKey: `${base}:deferred-until`,
    deferredReasonKey: `${base}:deferred-reason`,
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
    numberOfKeys: 8,
    lua: RESERVE_EMAIL_SLOT_LUA,
  });
  client.defineCommand('commitEmailSlot', {
    numberOfKeys: 7,
    lua: COMMIT_EMAIL_SLOT_LUA,
  });
  client.defineCommand('releaseEmailSlot', {
    numberOfKeys: 8,
    lua: RELEASE_EMAIL_SLOT_LUA,
  });
  client.defineCommand('rollbackRateLimitNotificationClaim', {
    numberOfKeys: 3,
    lua: ROLLBACK_RATE_LIMIT_NOTIFICATION_LUA,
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
