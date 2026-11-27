import { randomUUID } from 'node:crypto';
import Redis from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { COMMIT_EMAIL_SLOT_LUA } from '../src/modules/rate-limit/lua/commitEmailSlot.lua';
import { RELEASE_EMAIL_SLOT_LUA } from '../src/modules/rate-limit/lua/releaseEmailSlot.lua';
import { ROLLBACK_RATE_LIMIT_NOTIFICATION_LUA } from '../src/modules/rate-limit/lua/rollbackRateLimitNotification.lua';
import { RESERVE_EMAIL_SLOT_LUA } from '../src/modules/rate-limit/lua/reserveEmailSlot.lua';

interface RedisRateLimitCommands {
  reserveEmailSlot: (...args: Array<string | number>) => Promise<Array<string | number>>;
  commitEmailSlot: (...args: Array<string | number>) => Promise<Array<string | number>>;
  releaseEmailSlot: (...args: Array<string | number>) => Promise<number>;
  rollbackRateLimitNotificationClaim: (...args: Array<string | number>) => Promise<number>;
}

const enabled = process.env.RUN_REDIS_RATE_LIMIT_INTEGRATION_TESTS === 'true';
const redisDescribe = enabled ? describe : describe.skip;

function defineRateLimitCommands(client: Redis): Redis & RedisRateLimitCommands {
  client.defineCommand('reserveEmailSlot', { numberOfKeys: 8, lua: RESERVE_EMAIL_SLOT_LUA });
  client.defineCommand('commitEmailSlot', { numberOfKeys: 7, lua: COMMIT_EMAIL_SLOT_LUA });
  client.defineCommand('releaseEmailSlot', { numberOfKeys: 8, lua: RELEASE_EMAIL_SLOT_LUA });
  client.defineCommand('rollbackRateLimitNotificationClaim', {
    numberOfKeys: 3, lua: ROLLBACK_RATE_LIMIT_NOTIFICATION_LUA,
  });
  return client as Redis & RedisRateLimitCommands;
}

function keysFor(senderId: string, campaignId: string) {
  const base = `zapmail:rate-limit-integration:{${senderId}}`;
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

redisDescribe('Redis Lua rate limiter across independent worker clients', () => {
  let clientA!: Redis & RedisRateLimitCommands;
  let clientB!: Redis & RedisRateLimitCommands;
  const cleanupKeys: string[] = [];

  beforeAll(async () => {
    const redisUrl = process.env.RATE_LIMIT_TEST_REDIS_URL ?? process.env.REDIS_URL;
    if (!redisUrl) {
      throw new Error('Set RATE_LIMIT_TEST_REDIS_URL or REDIS_URL for Redis integration tests');
    }
    clientA = defineRateLimitCommands(new Redis(redisUrl, { lazyConnect: true, maxRetriesPerRequest: 2 }));
    clientB = defineRateLimitCommands(new Redis(redisUrl, { lazyConnect: true, maxRetriesPerRequest: 2 }));
    await Promise.all([clientA.connect(), clientB.connect()]);
  }, 20_000);

  afterAll(async () => {
    if (clientA && clientA.status !== 'end') {
      if (cleanupKeys.length) await clientA.del(...cleanupKeys);
      await clientA.quit();
    }
    if (clientB && clientB.status !== 'end') await clientB.quit();
  });

  function newKeySet() {
    const senderId = randomUUID();
    const campaignId = randomUUID();
    const keys = keysFor(senderId, campaignId);
    cleanupKeys.push(...Object.values(keys));
    return { senderId, campaignId, keys };
  }

  function reserve(
    client: Redis & RedisRateLimitCommands,
    params: {
      keys: ReturnType<typeof keysFor>;
      emailId: string;
      token: string;
      senderLimit: number;
      campaignLimit: number;
      spacingMs: number;
      guardMs?: number;
    },
  ) {
    const { keys } = params;
    return client.reserveEmailSlot(
      keys.senderStateKey,
      keys.reservedSetKey,
      keys.campaignStateKey,
      keys.reservationOwnerKey,
      keys.reservationLeaseKey,
      keys.reservationStatusKey,
      keys.deferredUntilKey,
      keys.deferredReasonKey,
      params.emailId,
      params.token,
      params.senderLimit,
      params.campaignLimit,
      params.spacingMs,
      params.guardMs ?? 50,
      3_600_000,
      180_000,
    );
  }

  it('enforces a shared per-sender hourly quota across 1,000 concurrent requests from two clients', async () => {
    const { keys } = newKeySet();
    const total = 1000;
    const replies = await Promise.all(Array.from({ length: total }, (_, index) =>
      reserve(index % 2 === 0 ? clientA : clientB, {
        keys,
        emailId: `burst-${index}`,
        token: `worker-${index}`,
        senderLimit: 200,
        campaignLimit: 1000,
        spacingMs: 0,
        guardMs: 0,
      }),
    ));

    const allowed = replies.filter((reply) => Number(reply[0]) === 1);
    const deferred = replies.filter((reply) => Number(reply[0]) === 0);
    expect(allowed).toHaveLength(200);
    expect(deferred).toHaveLength(800);
    expect(Number(await clientA.hget(keys.senderStateKey, 'count'))).toBe(200);
    expect(replies.reduce((count, reply) => count + Number(reply[8]), 0)).toBe(1);
    expect(new Set(deferred.map((reply) => Number(reply[5]))).size).toBe(800);
  }, 30_000);

  it('rolls back a notification marker only for its owning reservation token', async () => {
    const { keys } = newKeySet();
    const emailId = 'notification-marker-email';
    const ownerToken = 'notification-owner-A';
    const marker = await reserve(clientA, {
      keys, emailId, token: ownerToken, senderLimit: 1, campaignLimit: 10, spacingMs: 0, guardMs: 0,
    });
    expect(Number(marker[0])).toBe(1);

    // The second request hits the sender quota and claims the notification marker.
    const blocked = await reserve(clientB, {
      keys, emailId: 'notification-trigger', token: 'notification-trigger-owner',
      senderLimit: 1, campaignLimit: 10, spacingMs: 0, guardMs: 0,
    });
    expect(String(blocked[1])).toBe('SENDER_HOURLY_LIMIT');
    expect(Number(blocked[8])).toBe(1);
    await clientA.hset(keys.deferredReasonKey, 'notification-trigger', 'SENDER_HOURLY_LIMIT');
    await clientA.hset(keys.deferredUntilKey, 'notification-trigger', Number(blocked[5]));

    const wrongOwner = await clientB.rollbackRateLimitNotificationClaim(
      keys.senderStateKey, keys.deferredUntilKey, keys.deferredReasonKey,
      Number(blocked[3]), 'not-the-owner', 'notification-trigger', 'SENDER_HOURLY_LIMIT',
    );
    expect(Number(wrongOwner)).toBe(0);
    expect(await clientA.hget(keys.senderStateKey, 'notified_window_ms')).toBe(String(Number(blocked[3])));

    // The real marker owner can roll it back after durable PostgreSQL event creation fails.
    const owner = await clientA.hget(keys.senderStateKey, 'notification_owner_token');
    expect(owner).toBe('notification-trigger-owner');
    const rolledBack = await clientA.rollbackRateLimitNotificationClaim(
      keys.senderStateKey, keys.deferredUntilKey, keys.deferredReasonKey,
      Number(blocked[3]), 'notification-trigger-owner', 'notification-trigger', 'SENDER_HOURLY_LIMIT',
    );
    expect(Number(rolledBack)).toBe(1);
    expect(await clientA.hget(keys.senderStateKey, 'notified_window_ms')).toBeNull();
    expect(await clientA.hget(keys.senderStateKey, 'notification_owner_token')).toBeNull();
    expect(await clientA.hget(keys.deferredUntilKey, 'notification-trigger')).toBeNull();
    expect(await clientA.hget(keys.deferredReasonKey, 'notification-trigger')).toBeNull();
  }, 15_000);

  it('reuses the same deferred timestamp when one job is picked up repeatedly', async () => {
    const { keys } = newKeySet();
    const first = await reserve(clientA, {
      keys, emailId: 'quota-owner', token: 'quota-owner-token',
      senderLimit: 1, campaignLimit: 10, spacingMs: 0, guardMs: 0,
    });
    expect(Number(first[0])).toBe(1);

    const blocked = await reserve(clientA, {
      keys, emailId: 'same-deferred-email', token: 'defer-token-1',
      senderLimit: 1, campaignLimit: 10, spacingMs: 0, guardMs: 0,
    });
    const retry = await reserve(clientB, {
      keys, emailId: 'same-deferred-email', token: 'defer-token-2',
      senderLimit: 1, campaignLimit: 10, spacingMs: 0, guardMs: 0,
    });

    expect(String(blocked[1])).toBe('SENDER_HOURLY_LIMIT');
    expect(Number(retry[0])).toBe(0);
    expect(Number(retry[5])).toBe(Number(blocked[5]));
    expect(Number(await clientA.hget(keys.senderStateKey, 'deferred_seq'))).toBe(1);
    expect(Number(await clientA.hget(keys.senderStateKey, 'count'))).toBe(1);
  }, 15_000);

  it('assigns unique sender-wide minimum-interval slots across two clients', async () => {
    const { keys } = newKeySet();
    const replies = await Promise.all(Array.from({ length: 16 }, (_, index) =>
      reserve(index % 2 === 0 ? clientA : clientB, {
        keys,
        emailId: `spaced-${index}`,
        token: `spaced-worker-${index}`,
        senderLimit: 100,
        campaignLimit: 100,
        spacingMs: 2000,
        guardMs: 50,
      }),
    ));

    expect(replies.filter((reply) => Number(reply[0]) === 1)).toHaveLength(1);
    const deferredTimes = replies
      .filter((reply) => Number(reply[0]) === 0)
      .map((reply) => Number(reply[5]))
      .sort((a, b) => a - b);
    expect(deferredTimes).toHaveLength(15);
    expect(new Set(deferredTimes).size).toBe(15);
    for (let index = 1; index < deferredTimes.length; index += 1) {
      expect(deferredTimes[index] - deferredTimes[index - 1]).toBeGreaterThanOrEqual(2050);
    }
    expect(Number(await clientA.hget(keys.senderStateKey, 'count'))).toBe(1);
  }, 20_000);

  it('keeps reservation ownership and counters consistent across clients', async () => {
    const { keys } = newKeySet();
    const emailId = 'same-email';
    const first = await reserve(clientA, {
      keys, emailId, token: 'worker-A', senderLimit: 10, campaignLimit: 10, spacingMs: 0,
    });
    const contender = await reserve(clientB, {
      keys, emailId, token: 'worker-B', senderLimit: 10, campaignLimit: 10, spacingMs: 0,
    });

    expect(Number(first[0])).toBe(1);
    expect(String(first[1])).toBe('ALLOWED');
    expect(Number(contender[0])).toBe(0);
    expect(String(contender[1])).toBe('RESERVATION_HELD');
    expect(Number(await clientA.hget(keys.senderStateKey, 'count'))).toBe(1);

    const wrongOwnerRelease = await clientB.releaseEmailSlot(
      keys.senderStateKey, keys.reservedSetKey, keys.campaignStateKey,
      keys.reservationOwnerKey, keys.reservationLeaseKey, keys.reservationStatusKey,
      keys.deferredUntilKey, keys.deferredReasonKey,
      emailId, Number(first[3]), 'worker-B', 0, 0,
    );
    expect(Number(wrongOwnerRelease)).toBe(0);

    const sameExecutionRetry = await reserve(clientB, {
      keys, emailId, token: 'worker-A', senderLimit: 10, campaignLimit: 10, spacingMs: 0,
    });
    expect(Number(sameExecutionRetry[0])).toBe(1);
    expect(String(sameExecutionRetry[1])).toBe('ALREADY_RESERVED');
    expect(String(sameExecutionRetry[12])).toBe('worker-A');
    expect(Number(await clientB.hget(keys.senderStateKey, 'count'))).toBe(1);

    const released = await clientA.releaseEmailSlot(
      keys.senderStateKey, keys.reservedSetKey, keys.campaignStateKey,
      keys.reservationOwnerKey, keys.reservationLeaseKey, keys.reservationStatusKey,
      keys.deferredUntilKey, keys.deferredReasonKey,
      emailId, Number(first[3]), 'worker-A', 0, 0,
    );
    expect(Number(released)).toBe(1);
    expect(Number(await clientB.hget(keys.senderStateKey, 'count'))).toBe(0);
  }, 15_000);

  it('rejects a reservation from a previous rate-limit window at dispatch commit', async () => {
    const { keys } = newKeySet();
    const windowMs = 60_000;
    const nowParts = await clientA.time();
    const nowMs = Number(nowParts[0]) * 1000 + Math.floor(Number(nowParts[1]) / 1000);
    const currentWindowStart = Math.floor(nowMs / windowMs) * windowMs;
    const previousWindowStart = currentWindowStart - windowMs;
    await clientA.zadd(keys.reservedSetKey, previousWindowStart, 'previous-window-email');
    await clientA.hset(keys.reservationOwnerKey, 'previous-window-email', 'previous-window-owner');
    await clientA.hset(keys.reservationStatusKey, 'previous-window-email', 'LEASED');
    await clientA.hset(keys.reservationLeaseKey, 'previous-window-email', nowMs + 60_000);
    await clientA.hset(keys.senderStateKey, 'window_start_ms', previousWindowStart, 'count', 1);

    const decision = await clientA.commitEmailSlot(
      keys.senderStateKey, keys.reservedSetKey, keys.reservationOwnerKey,
      keys.reservationLeaseKey, keys.reservationStatusKey,
      keys.deferredUntilKey, keys.deferredReasonKey,
      'previous-window-email', 'previous-window-owner', 'previous-window-dispatch',
      previousWindowStart, 0, 50, windowMs,
    );
    expect(Number(decision[0])).toBe(0);
    expect(Number(decision[1])).toBeGreaterThanOrEqual(nowMs);
    expect(await clientA.hget(keys.deferredReasonKey, 'previous-window-email')).toBe('RATE_LIMIT_WINDOW_ROLLOVER');
  }, 15_000);

  it('preserves an assigned FIFO deferral when a pre-SMTP reservation is released', async () => {
    const { keys } = newKeySet();
    const spacingMs = 250;
    const first = await reserve(clientA, {
      keys, emailId: 'fifo-first', token: 'fifo-first-owner',
      senderLimit: 20, campaignLimit: 20, spacingMs, guardMs: 25,
    });
    expect(Number(first[0])).toBe(1);

    await new Promise((resolve) => setTimeout(resolve, spacingMs + 50));
    const second = await reserve(clientB, {
      keys, emailId: 'fifo-second', token: 'fifo-second-owner',
      senderLimit: 20, campaignLimit: 20, spacingMs, guardMs: 25,
    });
    expect(Number(second[0])).toBe(1);
    const committedSecond = await clientB.commitEmailSlot(
      keys.senderStateKey, keys.reservedSetKey, keys.reservationOwnerKey,
      keys.reservationLeaseKey, keys.reservationStatusKey,
      keys.deferredUntilKey, keys.deferredReasonKey,
      'fifo-second', 'fifo-second-owner', 'fifo-second-dispatch',
      Number(second[3]), spacingMs, 25, 3_600_000,
    );
    expect(Number(committedSecond[0])).toBe(1);

    const delayedFirst = await clientA.commitEmailSlot(
      keys.senderStateKey, keys.reservedSetKey, keys.reservationOwnerKey,
      keys.reservationLeaseKey, keys.reservationStatusKey,
      keys.deferredUntilKey, keys.deferredReasonKey,
      'fifo-first', 'fifo-first-owner', 'fifo-first-dispatch',
      Number(first[3]), spacingMs, 25, 3_600_000,
    );
    expect(Number(delayedFirst[0])).toBe(0);
    expect(Number(delayedFirst[1])).toBeGreaterThan(0);

    const released = await clientA.releaseEmailSlot(
      keys.senderStateKey, keys.reservedSetKey, keys.campaignStateKey,
      keys.reservationOwnerKey, keys.reservationLeaseKey, keys.reservationStatusKey,
      keys.deferredUntilKey, keys.deferredReasonKey,
      'fifo-first', Number(first[3]), 'fifo-first-owner', 1, 1,
    );
    expect(Number(released)).toBe(1);
    expect(await clientA.hget(keys.deferredUntilKey, 'fifo-first')).toBe(String(Number(delayedFirst[1])));

    const waitMs = Math.max(0, Number(delayedFirst[1]) - Date.now());
    if (waitMs > 0) await new Promise((resolve) => setTimeout(resolve, waitMs + 20));
    const resumed = await reserve(clientB, {
      keys, emailId: 'fifo-first', token: 'fifo-first-retry',
      senderLimit: 20, campaignLimit: 20, spacingMs, guardMs: 25,
    });
    expect(Number(resumed[0])).toBe(1);
    expect(Number(resumed[11])).toBe(1);
    expect(String(resumed[1])).toBe('ALREADY_RESERVED');
  }, 15_000);

  it('rechecks spacing at dispatch commit when worker preparation completes out of order', async () => {
    const { keys } = newKeySet();
    const now = Number((await clientA.time())[0]) * 1000;
    const first = await reserve(clientA, {
      keys, emailId: 'early-reservation', token: 'slow-worker',
      senderLimit: 100, campaignLimit: 100, spacingMs: 250, guardMs: 25,
    });
    expect(Number(first[0])).toBe(1);

    // Let the second reservation become eligible and commit it before the first.
    await new Promise((resolve) => setTimeout(resolve, 300));
    const second = await reserve(clientB, {
      keys, emailId: 'later-reservation', token: 'fast-worker',
      senderLimit: 100, campaignLimit: 100, spacingMs: 250, guardMs: 25,
    });
    expect(Number(second[0])).toBe(1);

    const commitSecond = await clientB.commitEmailSlot(
      keys.senderStateKey, keys.reservedSetKey, keys.reservationOwnerKey,
      keys.reservationLeaseKey, keys.reservationStatusKey,
      keys.deferredUntilKey, keys.deferredReasonKey,
      'later-reservation', 'fast-worker', 'fast-dispatch', Number(second[3]), 250, 25, 3_600_000,
    );
    expect(Number(commitSecond[0])).toBe(1);

    const commitFirstTooSoon = await clientA.commitEmailSlot(
      keys.senderStateKey, keys.reservedSetKey, keys.reservationOwnerKey,
      keys.reservationLeaseKey, keys.reservationStatusKey,
      keys.deferredUntilKey, keys.deferredReasonKey,
      'early-reservation', 'slow-worker', 'slow-dispatch', Number(first[3]), 250, 25, 3_600_000,
    );
    expect(Number(commitFirstTooSoon[0])).toBe(0);
    expect(Number(commitFirstTooSoon[1])).toBeGreaterThan(now + 500);
  }, 15_000);
});
