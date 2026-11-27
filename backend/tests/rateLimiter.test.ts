import { beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveEffectiveRateLimitPolicy } from '../src/modules/rate-limit/rateLimit.policy';
import {
  buildRateLimitKeys,
  type RawReserveSlotReply,
  type RateLimitRedisClient,
} from '../src/modules/rate-limit/rateLimit.redis';
import {
  commitEmailSendSlot,
  releaseEmailSendSlot,
  reserveEmailSendSlot,
} from '../src/modules/rate-limit/rateLimit.service';

vi.mock('../src/config/env', () => ({
  env: {
    isTest: true,
    REDIS_KEY_PREFIX: 'zapmail-test',
    MIN_DELAY_BETWEEN_SENDS_MS: 0,
    MIN_SEND_INTERVAL_MS: 0,
    DEFAULT_MAX_EMAILS_PER_HOUR_PER_SENDER: 200,
    MAX_EMAILS_PER_HOUR_PER_SENDER: 1000,
    RATE_LIMIT_WINDOW_MS: 3_600_000,
    RATE_LIMIT_RESERVATION_LEASE_MS: 180_000,
    RATE_LIMIT_SPACING_GUARD_MS: 50,
  },
}));

/**
 * Deterministic atomic model of the Redis Lua scripts. Each mock command mutates
 * its state synchronously before resolving, so Promise.all models a single shared
 * atomic Redis command stream rather than per-worker in-memory counters.
 * The opt-in Redis integration suite executes the actual Lua scripts.
 */
function createInMemoryLuaRateLimiter(initialNowMs: number) {
  let nowMs = initialNowMs;
  const hashes = new Map<string, Map<string, string>>();
  const zsets = new Map<string, Map<string, number>>();

  const getHash = (key: string) => {
    let hash = hashes.get(key);
    if (!hash) {
      hash = new Map();
      hashes.set(key, hash);
    }
    return hash;
  };
  const getZSet = (key: string) => {
    let zset = zsets.get(key);
    if (!zset) {
      zset = new Map();
      zsets.set(key, zset);
    }
    return zset;
  };
  const number = (hash: Map<string, string>, field: string) => Number(hash.get(field) ?? 0);

  const mockClient = {
    status: 'ready',
    connect: vi.fn().mockResolvedValue(undefined),
    time: vi.fn(async () => [String(Math.floor(nowMs / 1000)), String((nowMs % 1000) * 1000)]),
    hgetall: vi.fn(async (key: string) => Object.fromEntries(getHash(key))),
    reserveEmailSlot: vi.fn(
      async (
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
      ): Promise<RawReserveSlotReply> => {
        const windowStartMs = Math.floor(nowMs / windowMs) * windowMs;
        const windowEndMs = windowStartMs + windowMs;
        const sender = getHash(senderStateKey);
        const campaign = getHash(campaignStateKey);
        const owners = getHash(reservationOwnerKey);
        const leases = getHash(reservationLeaseKey);
        const statuses = getHash(reservationStatusKey);
        const deferred = getHash(deferredUntilKey);
        const deferredReasons = getHash(deferredReasonKey);
        const reserved = getZSet(reservedSetKey);

        if (number(sender, 'window_start_ms') !== windowStartMs) {
          sender.set('window_start_ms', String(windowStartMs));
          sender.set('count', '0');
          sender.set('deferred_seq', '0');
        }
        if (number(campaign, 'window_start_ms') !== windowStartMs) {
          campaign.set('window_start_ms', String(windowStartMs));
          campaign.set('count', '0');
          campaign.set('deferred_seq', '0');
        }

        let senderCount = number(sender, 'count');
        let campaignCount = number(campaign, 'count');

        const existingWindow = reserved.get(emailId);
        if (existingWindow !== undefined) {
          if (existingWindow === windowStartMs) {
            const status = statuses.get(emailId);
            const owner = owners.get(emailId);
            const leaseUntil = number(leases, emailId);
            if (status === 'COMMITTED' || !status) {
              statuses.set(emailId, 'COMMITTED');
              const committedOwner = owner ?? reservationToken;
              owners.set(emailId, committedOwner);
              leases.delete(emailId);
              return [1, 'ALREADY_RESERVED', nowMs, windowStartMs, windowEndMs, 0, senderCount, senderLimit, 0, senderCount, campaignCount, 1, committedOwner];
            }
            if (owner === reservationToken) {
              leases.set(emailId, String(nowMs + reservationLeaseMs));
              return [1, 'ALREADY_RESERVED', nowMs, windowStartMs, windowEndMs, 0, senderCount, senderLimit, 0, senderCount, campaignCount, 1, reservationToken];
            }
            if (status === 'LEASED' && leaseUntil > nowMs) {
              return [0, 'RESERVATION_HELD', nowMs, windowStartMs, windowEndMs, leaseUntil + guardMs, senderCount, senderLimit, 0, senderCount, campaignCount, 0, ''];
            }
            owners.set(emailId, reservationToken);
            leases.set(emailId, String(nowMs + reservationLeaseMs));
            statuses.set(emailId, 'LEASED');
            return [1, 'ALREADY_RESERVED', nowMs, windowStartMs, windowEndMs, 0, senderCount, senderLimit, 0, senderCount, campaignCount, 1, reservationToken];
          }
          reserved.delete(emailId);
          owners.delete(emailId);
          leases.delete(emailId);
          statuses.delete(emailId);
        }

        const existingDeferredAt = Number(deferred.get(emailId) ?? 0);
        let assignedDeferredSlot = false;
        if (existingDeferredAt) {
          if (existingDeferredAt > nowMs) {
            const reason = deferredReasons.get(emailId) ?? 'MIN_DELAY_SPACING';
            const current = reason === 'CAMPAIGN_HOURLY_LIMIT' ? campaignCount : senderCount;
            const limit = reason === 'CAMPAIGN_HOURLY_LIMIT' ? campaignLimit : senderLimit;
            return [0, reason, nowMs, windowStartMs, windowEndMs, existingDeferredAt, current, limit, 0, senderCount, campaignCount, 0, ''];
          }
          assignedDeferredSlot = true;
          deferred.delete(emailId);
          deferredReasons.delete(emailId);
        }

        const stepMs = Math.max(spacingMs, 100) + guardMs;
        if (senderCount >= senderLimit) {
          const shouldEmit = number(sender, 'notified_window_ms') !== windowStartMs ? 1 : 0;
          if (shouldEmit) sender.set('notified_window_ms', String(windowStartMs));
          const seq = number(sender, 'deferred_seq');
          const base = windowEndMs + seq * stepMs + guardMs;
          const retryAt = Math.max(base, number(sender, 'defer_cursor_ms') + stepMs);
          sender.set('deferred_seq', String(seq + 1));
          sender.set('defer_cursor_ms', String(retryAt));
          deferred.set(emailId, String(retryAt));
          deferredReasons.set(emailId, 'SENDER_HOURLY_LIMIT');
          return [0, 'SENDER_HOURLY_LIMIT', nowMs, windowStartMs, windowEndMs, retryAt, senderCount, senderLimit, shouldEmit, senderCount, campaignCount, 0, ''];
        }

        if (campaignCount >= campaignLimit) {
          const shouldEmit = number(campaign, 'notified_window_ms') !== windowStartMs ? 1 : 0;
          if (shouldEmit) campaign.set('notified_window_ms', String(windowStartMs));
          const seq = number(campaign, 'deferred_seq');
          const base = windowEndMs + seq * stepMs + guardMs;
          const retryAt = Math.max(base, number(sender, 'defer_cursor_ms') + stepMs);
          campaign.set('deferred_seq', String(seq + 1));
          sender.set('defer_cursor_ms', String(retryAt));
          deferred.set(emailId, String(retryAt));
          deferredReasons.set(emailId, 'CAMPAIGN_HOURLY_LIMIT');
          return [0, 'CAMPAIGN_HOURLY_LIMIT', nowMs, windowStartMs, windowEndMs, retryAt, campaignCount, campaignLimit, shouldEmit, senderCount, campaignCount, 0, ''];
        }

        const nextAllowed = number(sender, 'next_allowed_ms');
        const deferCursor = number(sender, 'defer_cursor_ms');
        if (spacingMs > 0) {
          if (assignedDeferredSlot) {
            if (nowMs < nextAllowed) {
              const retryAt = nextAllowed + guardMs;
              deferred.set(emailId, String(retryAt));
              deferredReasons.set(emailId, 'MIN_DELAY_SPACING');
              sender.set('defer_cursor_ms', String(Math.max(deferCursor, retryAt)));
              return [0, 'MIN_DELAY_SPACING', nowMs, windowStartMs, windowEndMs, retryAt, senderCount, senderLimit, 0, senderCount, campaignCount, 0, ''];
            }
          } else if (nowMs < Math.max(nextAllowed, deferCursor)) {
            const retryAt = deferCursor > nextAllowed
              ? deferCursor + spacingMs + guardMs
              : nextAllowed + guardMs;
            sender.set('defer_cursor_ms', String(retryAt));
            deferred.set(emailId, String(retryAt));
            deferredReasons.set(emailId, 'MIN_DELAY_SPACING');
            return [0, 'MIN_DELAY_SPACING', nowMs, windowStartMs, windowEndMs, retryAt, senderCount, senderLimit, 0, senderCount, campaignCount, 0, ''];
          }
        }

        senderCount += 1;
        campaignCount += 1;
        sender.set('count', String(senderCount));
        sender.set('next_allowed_ms', String(nowMs + spacingMs));
        if (deferCursor <= nowMs) sender.delete('defer_cursor_ms');
        campaign.set('count', String(campaignCount));
        reserved.set(emailId, windowStartMs);
        owners.set(emailId, reservationToken);
        leases.set(emailId, String(nowMs + reservationLeaseMs));
        statuses.set(emailId, 'LEASED');
        deferred.delete(emailId);
        deferredReasons.delete(emailId);
        return [1, assignedDeferredSlot ? 'ALREADY_RESERVED' : 'ALLOWED', nowMs, windowStartMs, windowEndMs, 0, senderCount, senderLimit, 0, senderCount, campaignCount, assignedDeferredSlot ? 1 : 0, reservationToken];
      },
    ),
    commitEmailSlot: vi.fn(async (
      senderStateKey: string,
      reservedSetKey: string,
      reservationOwnerKey: string,
      reservationLeaseKey: string,
      reservationStatusKey: string,
      deferredUntilKey: string,
      deferredReasonKey: string,
      emailId: string,
      token: string,
      dispatchToken: string,
      expectedWindow: number,
      spacingMs: number,
      guardMs: number,
      windowMs: number,
    ) => {
      const sender = getHash(senderStateKey);
      const reserved = getZSet(reservedSetKey);
      const owners = getHash(reservationOwnerKey);
      const leases = getHash(reservationLeaseKey);
      const statuses = getHash(reservationStatusKey);
      if (reserved.get(emailId) !== expectedWindow || owners.get(emailId) !== token) return [0, 0];
      const currentWindowStart = Math.floor(nowMs / windowMs) * windowMs;
      if (currentWindowStart !== expectedWindow) {
        const retryAt = nowMs + guardMs;
        getHash(deferredUntilKey).set(emailId, String(retryAt));
        getHash(deferredReasonKey).set(emailId, 'RATE_LIMIT_WINDOW_ROLLOVER');
        sender.set('defer_cursor_ms', String(Math.max(number(sender, 'defer_cursor_ms'), retryAt)));
        return [0, retryAt];
      }
      const status = statuses.get(emailId);
      if (status === 'COMMITTED') {
        if (sender.get('last_dispatch_email_id') === emailId && sender.get('last_dispatch_token') === dispatchToken) {
          return [1, 0];
        }
      } else if (status === 'LEASED') {
        if (number(leases, emailId) < nowMs) return [0, 0];
      } else {
        return [0, 0];
      }

      const lastDispatch = number(sender, 'last_dispatch_started_ms');
      const retryAt = lastDispatch + spacingMs + guardMs;
      if (spacingMs > 0 && lastDispatch > 0 && nowMs < retryAt) {
        getHash(deferredUntilKey).set(emailId, String(retryAt));
        getHash(deferredReasonKey).set(emailId, 'MIN_DELAY_SPACING');
        sender.set('defer_cursor_ms', String(Math.max(number(sender, 'defer_cursor_ms'), retryAt)));
        return [0, retryAt];
      }

      statuses.set(emailId, 'COMMITTED');
      leases.delete(emailId);
      sender.set('last_dispatch_started_ms', String(nowMs));
      sender.set('last_dispatch_email_id', emailId);
      sender.set('last_dispatch_token', dispatchToken);
      sender.set('next_allowed_ms', String(Math.max(number(sender, 'next_allowed_ms'), nowMs + spacingMs)));
      return [1, 0];
    }),
    releaseEmailSlot: vi.fn(async (
      senderStateKey: string,
      reservedSetKey: string,
      campaignStateKey: string,
      reservationOwnerKey: string,
      reservationLeaseKey: string,
      reservationStatusKey: string,
      deferredUntilKey: string,
      deferredReasonKey: string,
      emailId: string,
      expectedWindow: number,
      token: string,
      allowCommitted: number,
      preserveDeferral: number,
    ) => {
      const sender = getHash(senderStateKey);
      const campaign = getHash(campaignStateKey);
      const reserved = getZSet(reservedSetKey);
      const owners = getHash(reservationOwnerKey);
      const leases = getHash(reservationLeaseKey);
      const statuses = getHash(reservationStatusKey);
      if (reserved.get(emailId) !== expectedWindow || owners.get(emailId) !== token) return 0;
      const status = statuses.get(emailId);
      if (status === 'COMMITTED' && allowCommitted !== 1) return 0;
      if (status !== 'LEASED' && status !== 'COMMITTED') return 0;
      reserved.delete(emailId);
      owners.delete(emailId);
      leases.delete(emailId);
      statuses.delete(emailId);
      const currentWindow = number(sender, 'window_start_ms');
      if (currentWindow === expectedWindow) sender.set('count', String(Math.max(0, number(sender, 'count') - 1)));
      if (number(campaign, 'window_start_ms') === expectedWindow) {
        campaign.set('count', String(Math.max(0, number(campaign, 'count') - 1)));
      }
      if (preserveDeferral !== 1) {
        getHash(deferredUntilKey).delete(emailId);
        getHash(deferredReasonKey).delete(emailId);
      }
      return 1;
    }),
  } as unknown as RateLimitRedisClient;

  return {
    client: mockClient,
    setNowMs: (nextMs: number) => { nowMs = nextMs; },
    getHash,
    getZSet,
  };
}

function buildInput(overrides: Partial<Parameters<typeof reserveEmailSendSlot>[0]> = {}) {
  return {
    tenantId: 'tenant-1',
    senderId: 'sender-1',
    campaignId: 'campaign-1',
    emailId: 'email-1',
    reservationToken: 'execution-1',
    senderHourlyLimit: 200,
    senderMinDelayMs: 0,
    campaignHourlyLimit: 200,
    campaignDelayBetweenEmailsMs: 0,
    ...overrides,
  };
}

describe('Distributed rate-limiting policy and atomic reservation semantics', () => {
  beforeEach(() => vi.clearAllMocks());

  it('enforces campaign <= sender <= platform hourly limit and the platform spacing floor', () => {
    const policy = resolveEffectiveRateLimitPolicy({
      senderHourlyLimit: 150,
      senderMinDelayMs: 1000,
      campaignHourlyLimit: 500,
      campaignDelayBetweenEmailsMs: 500,
    });
    expect(policy.effectiveSenderHourlyLimit).toBe(150);
    expect(policy.effectiveCampaignHourlyLimit).toBe(150);
    expect(policy.effectiveSpacingMs).toBe(1000);
    expect(policy.rateLimitWindowMs).toBe(3_600_000);
  });

  it('uses one Redis Cluster hash tag for every key used by the Lua scripts', () => {
    const keys = buildRateLimitKeys('sender-123', 'campaign-456');
    const tags = Object.values(keys).map((key) => key.match(/\{[^}]+\}/)?.[0]);
    expect(new Set(tags).size).toBe(1);
    expect(tags[0]).toBe('{sender-123}');
  });

  it('does not allow a different execution to borrow or release a leased reservation', async () => {
    const sim = createInMemoryLuaRateLimiter(Date.UTC(2026, 10, 26, 10, 0, 0));
    const first = await reserveEmailSendSlot(buildInput(), sim.client);
    const contender = await reserveEmailSendSlot(
      buildInput({ reservationToken: 'execution-2' }),
      sim.client,
    );

    expect(first.allowed).toBe(true);
    expect(contender.allowed).toBe(false);
    expect(contender.reason).toBe('RESERVATION_HELD');
    expect(contender.retryAtMs).toBeGreaterThan(contender.redisNowMs);

    const wrongOwnerRelease = await releaseEmailSendSlot({
      senderId: 'sender-1',
      campaignId: 'campaign-1',
      emailId: 'email-1',
      reservationToken: 'execution-2',
      windowStartMs: first.windowStartMs,
    }, sim.client);
    expect(wrongOwnerRelease).toBe(false);
  });

  it('is idempotent for the same execution and does not increment quota twice', async () => {
    const sim = createInMemoryLuaRateLimiter(Date.UTC(2026, 10, 26, 10, 0, 0));
    const first = await reserveEmailSendSlot(buildInput(), sim.client);
    const second = await reserveEmailSendSlot(buildInput(), sim.client);
    expect(first.allowed).toBe(true);
    expect(second.allowed).toBe(true);
    expect(second.alreadyReserved).toBe(true);
    expect(second.senderCount).toBe(1);

    const committed = await commitEmailSendSlot({
      senderId: 'sender-1',
      campaignId: 'campaign-1',
      emailId: 'email-1',
      reservationToken: 'execution-1',
      dispatchToken: 'execution-1',
      windowStartMs: first.windowStartMs, spacingMs: 0, guardMs: 50, rateLimitWindowMs: 3_600_000,
    }, sim.client);
    expect(committed.committed).toBe(true);

    const retry = await reserveEmailSendSlot(
      buildInput({ reservationToken: 'execution-after-retry' }),
      sim.client,
    );
    expect(retry.allowed).toBe(true);
    expect(retry.alreadyReserved).toBe(true);
    expect(retry.senderCount).toBe(1);
  });

  it('allows only the owner to release a lease and retains committed slots unless SMTP definitely rejected', async () => {
    const sim = createInMemoryLuaRateLimiter(Date.UTC(2026, 10, 26, 10, 0, 0));
    const decision = await reserveEmailSendSlot(buildInput(), sim.client);
    expect(await commitEmailSendSlot({
      senderId: 'sender-1', campaignId: 'campaign-1', emailId: 'email-1',
      reservationToken: 'execution-1', dispatchToken: 'execution-1', windowStartMs: decision.windowStartMs, spacingMs: 0, guardMs: 50, rateLimitWindowMs: 3_600_000,
    }, sim.client)).toMatchObject({ committed: true, retryAtMs: 0 });

    expect(await releaseEmailSendSlot({
      senderId: 'sender-1', campaignId: 'campaign-1', emailId: 'email-1',
      reservationToken: 'execution-1', windowStartMs: decision.windowStartMs,
    }, sim.client)).toBe(false);
    expect(await releaseEmailSendSlot({
      senderId: 'sender-1', campaignId: 'campaign-1', emailId: 'email-1',
      reservationToken: 'execution-1', windowStartMs: decision.windowStartMs,
      allowCommitted: true,
    }, sim.client)).toBe(true);
    expect(sim.getHash(buildRateLimitKeys('sender-1', 'campaign-1').senderStateKey).get('count')).toBe('0');
  });

  it('reclaims an expired pre-claim lease without incrementing the same email slot', async () => {
    const sim = createInMemoryLuaRateLimiter(Date.UTC(2026, 10, 26, 10, 0, 0));
    const first = await reserveEmailSendSlot(buildInput(), sim.client);
    sim.setNowMs(first.redisNowMs + 181_000);
    const recovered = await reserveEmailSendSlot(
      buildInput({ reservationToken: 'execution-recovered' }),
      sim.client,
    );
    expect(recovered.allowed).toBe(true);
    expect(recovered.alreadyReserved).toBe(true);
    expect(recovered.senderCount).toBe(1);
  });

  it('shares a sender hourly quota across campaigns', async () => {
    const sim = createInMemoryLuaRateLimiter(Date.UTC(2026, 10, 26, 10, 0, 0));
    for (let i = 0; i < 3; i += 1) {
      const r = await reserveEmailSendSlot(buildInput({
        campaignId: 'campaign-a', emailId: `a-${i}`, reservationToken: `token-a-${i}`,
        senderHourlyLimit: 3, campaignHourlyLimit: 3,
      }), sim.client);
      expect(r.allowed).toBe(true);
      await commitEmailSendSlot({
        senderId: 'sender-1', campaignId: 'campaign-a', emailId: `a-${i}`,
        reservationToken: `token-a-${i}`, dispatchToken: `token-a-${i}`, windowStartMs: r.windowStartMs, spacingMs: 0, guardMs: 50, rateLimitWindowMs: 3_600_000,
      }, sim.client);
    }
    const otherCampaign = await reserveEmailSendSlot(buildInput({
      campaignId: 'campaign-b', emailId: 'b-1', reservationToken: 'token-b-1',
      senderHourlyLimit: 3, campaignHourlyLimit: 3,
    }), sim.client);
    expect(otherCampaign.allowed).toBe(false);
    expect(otherCampaign.reason).toBe('SENDER_HOURLY_LIMIT');
  });

  it('handles 1,000 simultaneous reservations without exceeding the sender quota or duplicating slots', async () => {
    const startMs = Date.UTC(2026, 10, 26, 10, 0, 0);
    const sim = createInMemoryLuaRateLimiter(startMs);
    const total = 1000;
    const decisions = await Promise.all(Array.from({ length: total }, (_, index) =>
      reserveEmailSendSlot(buildInput({
        senderId: 'sender-burst',
        campaignId: 'campaign-burst',
        emailId: `burst-${index}`,
        reservationToken: `execution-${index}`,
        senderHourlyLimit: 200,
        campaignHourlyLimit: 1000,
      }), sim.client),
    ));

    const allowed = decisions.filter((decision) => decision.allowed);
    const deferred = decisions.filter((decision) => !decision.allowed);
    expect(allowed).toHaveLength(200);
    expect(deferred).toHaveLength(800);
    expect(allowed.every((decision) => decision.senderCount <= 200)).toBe(true);
    expect(new Set(decisions.map((decision) => decision.retryAtMs).filter(Boolean)).size).toBe(800);
    expect(deferred.filter((decision) => decision.shouldEmitEvent)).toHaveLength(1);
  });

  it('preserves a deferred email target on repeated execution instead of pushing it later', async () => {
    const sim = createInMemoryLuaRateLimiter(Date.UTC(2026, 10, 26, 10, 0, 0));
    const first = await reserveEmailSendSlot(buildInput({
      senderHourlyLimit: 1, campaignHourlyLimit: 1,
    }), sim.client);
    expect(first.allowed).toBe(true);
    const blocked = await reserveEmailSendSlot(buildInput({
      emailId: 'email-2', reservationToken: 'execution-2',
      senderHourlyLimit: 1, campaignHourlyLimit: 1,
    }), sim.client);
    const repeat = await reserveEmailSendSlot(buildInput({
      emailId: 'email-2', reservationToken: 'execution-3',
      senderHourlyLimit: 1, campaignHourlyLimit: 1,
    }), sim.client);
    expect(blocked.allowed).toBe(false);
    expect(repeat.retryAtMs).toBe(blocked.retryAtMs);
    expect(repeat.reason).toBe(blocked.reason);
  });



  it('does not let a previous-window reservation authorize a send in the next quota window', async () => {
    const windowMs = 3_600_000;
    const startMs = Date.UTC(2026, 10, 26, 10, 59, 59);
    const sim = createInMemoryLuaRateLimiter(startMs);
    const reservation = await reserveEmailSendSlot(buildInput({
      emailId: 'window-boundary-email', reservationToken: 'window-old-owner',
      senderHourlyLimit: 200, campaignHourlyLimit: 200,
    }), sim.client);
    expect(reservation.allowed).toBe(true);

    sim.setNowMs(startMs + 2_000);
    const rollover = await commitEmailSendSlot({
      senderId: 'sender-1', campaignId: 'campaign-1', emailId: 'window-boundary-email',
      reservationToken: 'window-old-owner', dispatchToken: 'window-dispatch-old',
      windowStartMs: reservation.windowStartMs, spacingMs: 0, guardMs: 50,
      rateLimitWindowMs: windowMs,
    }, sim.client);
    expect(rollover.committed).toBe(false);
    expect(rollover.retryAtMs).toBe(startMs + 2_050);

    expect(await releaseEmailSendSlot({
      senderId: 'sender-1', campaignId: 'campaign-1', emailId: 'window-boundary-email',
      reservationToken: 'window-old-owner', windowStartMs: reservation.windowStartMs,
      allowCommitted: true, preserveDeferral: true,
    }, sim.client)).toBe(true);

    sim.setNowMs(rollover.retryAtMs);
    const currentWindowReservation = await reserveEmailSendSlot(buildInput({
      emailId: 'window-boundary-email', reservationToken: 'window-new-owner',
      senderHourlyLimit: 200, campaignHourlyLimit: 200,
    }), sim.client);
    expect(currentWindowReservation.allowed).toBe(true);
    expect(currentWindowReservation.windowStartMs).toBeGreaterThan(reservation.windowStartMs);
    expect(currentWindowReservation.alreadyReserved).toBe(true);
  });

  it('rechecks minimum spacing at the final dispatch commit boundary when workers prepare out of order', async () => {
    const startMs = Date.UTC(2026, 10, 26, 10, 0, 0);
    const sim = createInMemoryLuaRateLimiter(startMs);
    const spacing = 2000;
    const firstReservation = await reserveEmailSendSlot(buildInput({
      emailId: 'dispatch-a', reservationToken: 'dispatch-token-a',
      senderMinDelayMs: spacing, campaignDelayBetweenEmailsMs: spacing,
    }), sim.client);
    expect(firstReservation.allowed).toBe(true);

    // Worker A is slow after reservation. Worker B obtains its later pacing slot
    // and reaches the final dispatch gate first.
    sim.setNowMs(startMs + spacing + 100);
    const secondReservation = await reserveEmailSendSlot(buildInput({
      emailId: 'dispatch-b', reservationToken: 'dispatch-token-b',
      senderMinDelayMs: spacing, campaignDelayBetweenEmailsMs: spacing,
    }), sim.client);
    expect(secondReservation.allowed).toBe(true);

    const secondCommit = await commitEmailSendSlot({
      senderId: 'sender-1', campaignId: 'campaign-1', emailId: 'dispatch-b',
      reservationToken: 'dispatch-token-b', dispatchToken: 'dispatch-dispatch-b', windowStartMs: secondReservation.windowStartMs,
      spacingMs: spacing, guardMs: 50, rateLimitWindowMs: 3_600_000,
    }, sim.client);
    expect(secondCommit).toEqual({ committed: true, retryAtMs: 0 });

    sim.setNowMs(startMs + spacing + 600);
    const delayedFirstCommit = await commitEmailSendSlot({
      senderId: 'sender-1', campaignId: 'campaign-1', emailId: 'dispatch-a',
      reservationToken: 'dispatch-token-a', dispatchToken: 'dispatch-dispatch-a', windowStartMs: firstReservation.windowStartMs,
      spacingMs: spacing, guardMs: 50, rateLimitWindowMs: 3_600_000,
    }, sim.client);
    expect(delayedFirstCommit.committed).toBe(false);
    expect(delayedFirstCommit.retryAtMs).toBe(startMs + spacing * 2 + 150);

    const released = await releaseEmailSendSlot({
      senderId: 'sender-1', campaignId: 'campaign-1', emailId: 'dispatch-a',
      reservationToken: 'dispatch-token-a', windowStartMs: firstReservation.windowStartMs,
      allowCommitted: true, preserveDeferral: true,
    }, sim.client);
    expect(released).toBe(true);

    sim.setNowMs(delayedFirstCommit.retryAtMs);
    const retryReservation = await reserveEmailSendSlot(buildInput({
      emailId: 'dispatch-a', reservationToken: 'dispatch-a-retry',
      senderMinDelayMs: spacing, campaignDelayBetweenEmailsMs: spacing,
    }), sim.client);
    expect(retryReservation.allowed).toBe(true);
    expect(retryReservation.alreadyReserved).toBe(true);

    const retriedCommit = await commitEmailSendSlot({
      senderId: 'sender-1', campaignId: 'campaign-1', emailId: 'dispatch-a',
      reservationToken: 'dispatch-a-retry', dispatchToken: 'dispatch-dispatch-a-retry', windowStartMs: firstReservation.windowStartMs,
      spacingMs: spacing, guardMs: 50, rateLimitWindowMs: 3_600_000,
    }, sim.client);
    expect(retriedCommit).toEqual({ committed: true, retryAtMs: 0 });
  });

  it('allocates increasing per-sender minimum-delay slots under concurrent load', async () => {
    const startMs = Date.UTC(2026, 10, 26, 10, 0, 0);
    const sim = createInMemoryLuaRateLimiter(startMs);
    const decisions = await Promise.all(Array.from({ length: 10 }, (_, index) =>
      reserveEmailSendSlot(buildInput({
        emailId: `spaced-${index}`,
        reservationToken: `spaced-token-${index}`,
        senderMinDelayMs: 2000,
        campaignDelayBetweenEmailsMs: 2000,
      }), sim.client),
    ));
    const allowed = decisions.filter((item) => item.allowed);
    const deferred = decisions.filter((item) => !item.allowed);
    expect(allowed).toHaveLength(1);
    expect(deferred.every((item) => item.reason === 'MIN_DELAY_SPACING')).toBe(true);
    const times = deferred.map((item) => item.retryAtMs).sort((a, b) => a - b);
    expect(new Set(times).size).toBe(times.length);
    for (let i = 1; i < times.length; i += 1) {
      expect(times[i] - times[i - 1]).toBeGreaterThanOrEqual(2050);
    }

    // Repeating one of the scheduled jobs before its assigned time returns the
    // same time, not a fresh slot at the end of the queue.
    const selected = deferred[0];
    const selectedId = decisions.findIndex((item) => item === selected);
    const repeated = await reserveEmailSendSlot(buildInput({
      emailId: `spaced-${selectedId}`,
      reservationToken: `spaced-retry-${selectedId}`,
      senderMinDelayMs: 2000,
      campaignDelayBetweenEmailsMs: 2000,
    }), sim.client);
    expect(repeated.retryAtMs).toBe(selected.retryAtMs);
  });
});
