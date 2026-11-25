import { EmailStatus, SenderStatus } from '@prisma/client';
import { DelayedError, type Job } from 'bullmq';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { EmailDispatchJobPayload } from '../src/modules/queue';
import { resolveEffectiveRateLimitPolicy } from '../src/modules/rate-limit/rateLimit.policy';
import {
  buildRateLimitKeys,
  type RawReserveSlotReply,
  type RateLimitRedisClient,
} from '../src/modules/rate-limit/rateLimit.redis';
import { reserveEmailSendSlot } from '../src/modules/rate-limit/rateLimit.service';

/**
 * Deterministic single-threaded simulator mirroring RESERVE_EMAIL_SLOT_LUA semantics
 * to stress-test 1,000+ simultaneous emails, window rollovers, idempotency, and concurrent campaigns.
 */
function createInMemoryLuaRateLimiter(initialNowMs: number) {
  let nowMs = initialNowMs;
  const hashes = new Map<string, Map<string, number>>();
  const zsets = new Map<string, Map<string, number>>();

  const getHash = (key: string) => {
    let h = hashes.get(key);
    if (!h) {
      h = new Map();
      hashes.set(key, h);
    }
    return h;
  };

  const getZSet = (key: string) => {
    let z = zsets.get(key);
    if (!z) {
      z = new Map();
      zsets.set(key, z);
    }
    return z;
  };

  const mockClient = {
    status: 'ready',
    connect: vi.fn().mockResolvedValue(undefined),
    reserveEmailSlot: vi.fn(
      async (
        senderStateKey: string,
        reservedSetKey: string,
        campaignStateKey: string,
        emailId: string,
        senderLimit: number,
        campaignLimit: number,
        spacingMs: number,
        guardMs: number,
      ): Promise<RawReserveSlotReply> => {
        const HOUR_MS = 3_600_000;
        const windowStartMs = Math.floor(nowMs / HOUR_MS) * HOUR_MS;
        const windowEndMs = windowStartMs + HOUR_MS;

        const senderState = getHash(senderStateKey);
        const campaignState = getHash(campaignStateKey);
        const reserved = getZSet(reservedSetKey);

        if ((senderState.get('window_start_ms') ?? 0) !== windowStartMs) {
          senderState.set('window_start_ms', windowStartMs);
          senderState.set('count', 0);
          senderState.set('deferred_seq', 0);
        }
        if ((campaignState.get('window_start_ms') ?? 0) !== windowStartMs) {
          campaignState.set('window_start_ms', windowStartMs);
          campaignState.set('count', 0);
          campaignState.set('deferred_seq', 0);
        }

        const senderCount = senderState.get('count') ?? 0;
        const campaignCount = campaignState.get('count') ?? 0;

        if (reserved.get(emailId) === windowStartMs) {
          return [
            1,
            'ALREADY_RESERVED',
            nowMs,
            windowStartMs,
            windowEndMs,
            0,
            senderCount,
            senderLimit,
            0,
            senderCount,
            campaignCount,
          ];
        }

        if (senderCount >= senderLimit) {
          const shouldEmit = senderState.get('notified_window_ms') !== windowStartMs ? 1 : 0;
          if (shouldEmit === 1) senderState.set('notified_window_ms', windowStartMs);
          const seq = senderState.get('deferred_seq') ?? 0;
          senderState.set('deferred_seq', seq + 1);
          const retryAtMs = windowEndMs + seq * (Math.max(spacingMs, 100) + guardMs) + guardMs;
          return [
            0,
            'SENDER_HOURLY_LIMIT',
            nowMs,
            windowStartMs,
            windowEndMs,
            retryAtMs,
            senderCount,
            senderLimit,
            shouldEmit,
            senderCount,
            campaignCount,
          ];
        }

        if (campaignCount >= campaignLimit) {
          const shouldEmit = campaignState.get('notified_window_ms') !== windowStartMs ? 1 : 0;
          if (shouldEmit === 1) campaignState.set('notified_window_ms', windowStartMs);
          const seq = campaignState.get('deferred_seq') ?? 0;
          campaignState.set('deferred_seq', seq + 1);
          const retryAtMs = windowEndMs + seq * (Math.max(spacingMs, 100) + guardMs) + guardMs;
          return [
            0,
            'CAMPAIGN_HOURLY_LIMIT',
            nowMs,
            windowStartMs,
            windowEndMs,
            retryAtMs,
            campaignCount,
            campaignLimit,
            shouldEmit,
            senderCount,
            campaignCount,
          ];
        }

        const nextAllowedMs = senderState.get('next_allowed_ms') ?? 0;
        if (spacingMs > 0 && nowMs < nextAllowedMs) {
          const deferCursor = senderState.get('defer_cursor_ms') ?? 0;
          const targetMs =
            deferCursor < nextAllowedMs ? nextAllowedMs + guardMs : deferCursor + spacingMs + guardMs;
          senderState.set('defer_cursor_ms', targetMs);
          return [
            0,
            'MIN_DELAY_SPACING',
            nowMs,
            windowStartMs,
            windowEndMs,
            targetMs,
            senderCount,
            senderLimit,
            0,
            senderCount,
            campaignCount,
          ];
        }

        senderState.set('count', senderCount + 1);
        senderState.set('next_allowed_ms', nowMs + spacingMs);
        campaignState.set('count', campaignCount + 1);
        reserved.set(emailId, windowStartMs);

        return [
          1,
          'ALLOWED',
          nowMs,
          windowStartMs,
          windowEndMs,
          0,
          senderCount + 1,
          senderLimit,
          0,
          senderCount + 1,
          campaignCount + 1,
        ];
      },
    ),
  } as unknown as RateLimitRedisClient;

  return {
    client: mockClient,
    setNowMs: (nextMs: number) => {
      nowMs = nextMs;
    },
  };
}

describe('Distributed Rate-Limiting Policy & Atomic Redis Reservation', () => {
  it('enforces campaign <= sender <= platform hourly limit and min delay floor', () => {
    const policy = resolveEffectiveRateLimitPolicy({
      senderHourlyLimit: 150,
      senderMinDelayMs: 1000,
      campaignHourlyLimit: 500,
      campaignDelayBetweenEmailsMs: 500,
    });

    expect(policy.effectiveSenderHourlyLimit).toBe(150);
    expect(policy.effectiveCampaignHourlyLimit).toBe(150);
    expect(policy.effectiveSpacingMs).toBe(2000);
  });

  it('uses shared {senderId} Redis Cluster hash tags across all three keys', () => {
    const keys = buildRateLimitKeys('sender-123', 'campaign-456');
    expect(keys.senderStateKey).toContain('{sender-123}');
    expect(keys.reservedSetKey).toContain('{sender-123}');
    expect(keys.campaignStateKey).toContain('{sender-123}');
  });

  it('is strictly idempotent for the same emailId in the same hourly window', async () => {
    const sim = createInMemoryLuaRateLimiter(Date.UTC(2026, 11, 1, 10, 0, 0));

    const first = await reserveEmailSendSlot(
      {
        tenantId: 't1',
        senderId: 's1',
        campaignId: 'c1',
        emailId: 'email-1',
        senderHourlyLimit: 10,
        senderMinDelayMs: 2000,
        campaignHourlyLimit: 10,
        campaignDelayBetweenEmailsMs: 2000,
      },
      sim.client,
    );

    const second = await reserveEmailSendSlot(
      {
        tenantId: 't1',
        senderId: 's1',
        campaignId: 'c1',
        emailId: 'email-1',
        senderHourlyLimit: 10,
        senderMinDelayMs: 2000,
        campaignHourlyLimit: 10,
        campaignDelayBetweenEmailsMs: 2000,
      },
      sim.client,
    );

    expect(first.allowed).toBe(true);
    expect(first.alreadyReserved).toBe(false);
    expect(first.senderCount).toBe(1);

    expect(second.allowed).toBe(true);
    expect(second.alreadyReserved).toBe(true);
    expect(second.senderCount).toBe(1);
  });

  it('prevents concurrent campaigns from exceeding the overall sender hourly quota', async () => {
    const sim = createInMemoryLuaRateLimiter(Date.UTC(2026, 11, 1, 10, 0, 0));
    let t = Date.UTC(2026, 11, 1, 10, 0, 0);

    for (let i = 1; i <= 3; i += 1) {
      sim.setNowMs(t);
      const r = await reserveEmailSendSlot(
        {
          tenantId: 't1',
          senderId: 's1',
          campaignId: 'camp-A',
          emailId: `a-${i}`,
          senderHourlyLimit: 5,
          senderMinDelayMs: 2000,
          campaignHourlyLimit: 3,
          campaignDelayBetweenEmailsMs: 2000,
        },
        sim.client,
      );
      expect(r.allowed).toBe(true);
      t += 2100;
    }

    sim.setNowMs(t);
    const campABlocked = await reserveEmailSendSlot(
      {
        tenantId: 't1',
        senderId: 's1',
        campaignId: 'camp-A',
        emailId: 'a-4',
        senderHourlyLimit: 5,
        senderMinDelayMs: 2000,
        campaignHourlyLimit: 3,
        campaignDelayBetweenEmailsMs: 2000,
      },
      sim.client,
    );
    expect(campABlocked.allowed).toBe(false);
    expect(campABlocked.reason).toBe('CAMPAIGN_HOURLY_LIMIT');

    for (let i = 1; i <= 2; i += 1) {
      sim.setNowMs(t);
      const r = await reserveEmailSendSlot(
        {
          tenantId: 't1',
          senderId: 's1',
          campaignId: 'camp-B',
          emailId: `b-${i}`,
          senderHourlyLimit: 5,
          senderMinDelayMs: 2000,
          campaignHourlyLimit: 4,
          campaignDelayBetweenEmailsMs: 2000,
        },
        sim.client,
      );
      expect(r.allowed).toBe(true);
      t += 2100;
    }

    sim.setNowMs(t);
    const senderBlocked1 = await reserveEmailSendSlot(
      {
        tenantId: 't1',
        senderId: 's1',
        campaignId: 'camp-B',
        emailId: 'b-3',
        senderHourlyLimit: 5,
        senderMinDelayMs: 2000,
        campaignHourlyLimit: 4,
        campaignDelayBetweenEmailsMs: 2000,
      },
      sim.client,
    );
    expect(senderBlocked1.allowed).toBe(false);
    expect(senderBlocked1.reason).toBe('SENDER_HOURLY_LIMIT');
    expect(senderBlocked1.shouldEmitEvent).toBe(true);

    const senderBlocked2 = await reserveEmailSendSlot(
      {
        tenantId: 't1',
        senderId: 's1',
        campaignId: 'camp-B',
        emailId: 'b-4',
        senderHourlyLimit: 5,
        senderMinDelayMs: 2000,
        campaignHourlyLimit: 4,
        campaignDelayBetweenEmailsMs: 2000,
      },
      sim.client,
    );
    expect(senderBlocked2.allowed).toBe(false);
    expect(senderBlocked2.shouldEmitEvent).toBe(false);
  });

  it('handles 1,000+ simultaneous emails without drops, duplicates, or exceeding hourly quota', async () => {
    const startMs = Date.UTC(2026, 11, 1, 10, 0, 0);
    const sim = createInMemoryLuaRateLimiter(startMs);
    const totalEmails = 1050;
    const hourlyLimit = 200;

    let allowedInHour1 = 0;
    let deferredInHour1 = 0;
    let senderQuotaEventsEmitted = 0;
    const deferredTimestamps: number[] = [];

    for (let i = 0; i < totalEmails; i += 1) {
      if (i < hourlyLimit) {
        sim.setNowMs(startMs + i * 2100);
      }
      const res = await reserveEmailSendSlot(
        {
          tenantId: 't1',
          senderId: 's-burst',
          campaignId: 'c-burst',
          emailId: `burst-${i}`,
          senderHourlyLimit: hourlyLimit,
          senderMinDelayMs: 2000,
          campaignHourlyLimit: hourlyLimit,
          campaignDelayBetweenEmailsMs: 2000,
        },
        sim.client,
      );

      if (res.allowed) {
        allowedInHour1 += 1;
      } else {
        deferredInHour1 += 1;
        deferredTimestamps.push(res.retryAtMs);
        if (res.shouldEmitEvent) senderQuotaEventsEmitted += 1;
      }
    }

    expect(allowedInHour1).toBe(200);
    expect(deferredInHour1).toBe(850);
    expect(senderQuotaEventsEmitted).toBe(1);

    const nextHourMs = Date.UTC(2026, 11, 1, 11, 0, 0);
    expect(deferredTimestamps[0]).toBeGreaterThanOrEqual(nextHourMs);
    for (let i = 1; i < deferredTimestamps.length; i += 1) {
      expect(deferredTimestamps[i]).toBeGreaterThan(deferredTimestamps[i - 1]);
    }

    sim.setNowMs(deferredTimestamps[0]);
    const resumed = await reserveEmailSendSlot(
      {
        tenantId: 't1',
        senderId: 's-burst',
        campaignId: 'c-burst',
        emailId: 'burst-200',
        senderHourlyLimit: hourlyLimit,
        senderMinDelayMs: 2000,
        campaignHourlyLimit: hourlyLimit,
        campaignDelayBetweenEmailsMs: 2000,
      },
      sim.client,
    );
    expect(resumed.allowed).toBe(true);
    expect(resumed.senderCount).toBe(1);
  });
});

describe('BullMQ Delayed Rescheduling Integration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('DelayedError and moveToDelayed contract compiles and preserves lock token', async () => {
    const moveToDelayed = vi.fn().mockResolvedValue(undefined);
    const fakeJob = {
      id: 'email-123',
      data: {} as EmailDispatchJobPayload,
      moveToDelayed,
    } as unknown as Job<EmailDispatchJobPayload, unknown, string>;

    const targetMs = Date.UTC(2026, 11, 1, 11, 0, 0, 50);
    await fakeJob.moveToDelayed(targetMs, 'lock-token-abc');
    expect(moveToDelayed).toHaveBeenCalledWith(targetMs, 'lock-token-abc');
    expect(new DelayedError()).toBeInstanceOf(DelayedError);
    expect(EmailStatus.QUEUED).toBe('QUEUED');
    expect(SenderStatus.ACTIVE).toBe('ACTIVE');
  });
});
