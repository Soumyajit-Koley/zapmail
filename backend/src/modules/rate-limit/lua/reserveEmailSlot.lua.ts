/**
 * Atomic Redis Lua reservation script for distributed per-sender & per-campaign rate limiting.
 *
 * KEYS[1]: sender state hash         {prefix}:rl:{senderId}:state
 * KEYS[2]: sender reserved ZSET      {prefix}:rl:{senderId}:reserved
 * KEYS[3]: campaign state hash       {prefix}:rl:{senderId}:campaign:{campaignId}:state
 *
 * ARGV[1]: emailId
 * ARGV[2]: effectiveSenderHourlyLimit
 * ARGV[3]: effectiveCampaignHourlyLimit
 * ARGV[4]: effectiveSpacingMs
 * ARGV[5]: spacingGuardMs
 *
 * Returns 11-element tuple:
 *  [1]  allowed (1 | 0)
 *  [2]  reason ('ALLOWED' | 'ALREADY_RESERVED' | 'SENDER_HOURLY_LIMIT' | 'CAMPAIGN_HOURLY_LIMIT' | 'MIN_DELAY_SPACING')
 *  [3]  nowMs (authoritative Redis server epoch ms)
 *  [4]  windowStartMs (UTC hour start ms)
 *  [5]  windowEndMs (UTC hour end ms)
 *  [6]  retryAtMs (0 when allowed; deterministic next slot ms when deferred)
 *  [7]  currentCount (count for the governing counter)
 *  [8]  limitValue (limit for the governing counter)
 *  [9]  shouldEmitEvent (1 only on FIRST exhaustion per window, else 0)
 *  [10] senderCount (sender counter in current window)
 *  [11] campaignCount (campaign counter in current window)
 */
export const RESERVE_EMAIL_SLOT_LUA = `
if redis.replicate_commands then
  redis.replicate_commands()
end

local senderStateKey = KEYS[1]
local reservedSetKey = KEYS[2]
local campaignStateKey = KEYS[3]

local emailId = ARGV[1]
local senderLimit = tonumber(ARGV[2])
local campaignLimit = tonumber(ARGV[3])
local spacingMs = tonumber(ARGV[4])
local guardMs = tonumber(ARGV[5]) or 50

local HOUR_MS = 3600000
local STATE_TTL_MS = 7200000
local RESERVED_TTL_MS = 86400000

-- 1. Authoritative Redis server time (zero multi-worker clock skew)
local timeArr = redis.call('TIME')
local nowMs = (tonumber(timeArr[1]) * 1000) + math.floor(tonumber(timeArr[2]) / 1000)
local windowStartMs = math.floor(nowMs / HOUR_MS) * HOUR_MS
local windowEndMs = windowStartMs + HOUR_MS

-- 2. Roll over sender hourly window when UTC hour advances
--    (preserves next_allowed_ms across hour boundaries so spacing still holds)
local storedSenderWindow = tonumber(redis.call('HGET', senderStateKey, 'window_start_ms')) or 0
local senderCount = 0
local senderDeferredSeq = 0
if storedSenderWindow == windowStartMs then
  senderCount = tonumber(redis.call('HGET', senderStateKey, 'count')) or 0
  senderDeferredSeq = tonumber(redis.call('HGET', senderStateKey, 'deferred_seq')) or 0
else
  redis.call('HSET', senderStateKey,
    'window_start_ms', windowStartMs,
    'count', 0,
    'deferred_seq', 0
  )
end

-- 3. Roll over campaign hourly window when UTC hour advances
local storedCampaignWindow = tonumber(redis.call('HGET', campaignStateKey, 'window_start_ms')) or 0
local campaignCount = 0
local campaignDeferredSeq = 0
if storedCampaignWindow == windowStartMs then
  campaignCount = tonumber(redis.call('HGET', campaignStateKey, 'count')) or 0
  campaignDeferredSeq = tonumber(redis.call('HGET', campaignStateKey, 'deferred_seq')) or 0
else
  redis.call('HSET', campaignStateKey,
    'window_start_ms', windowStartMs,
    'count', 0,
    'deferred_seq', 0
  )
end

-- 4. Idempotency check: prevent duplicate rate-limit reservations for the same emailId
local existingWindowScore = redis.call('ZSCORE', reservedSetKey, emailId)
if existingWindowScore and tonumber(existingWindowScore) == windowStartMs then
  return {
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
    campaignCount
  }
end

-- 5. Enforce shared per-sender hourly quota across ALL concurrent campaigns
if senderCount >= senderLimit then
  local notifiedWindow = tonumber(redis.call('HGET', senderStateKey, 'notified_window_ms')) or 0
  local shouldEmit = 0
  if notifiedWindow ~= windowStartMs then
    redis.call('HSET', senderStateKey, 'notified_window_ms', windowStartMs)
    shouldEmit = 1
  end

  local stepMs = math.max(spacingMs, 100) + guardMs
  local retryAtMs = windowEndMs + (senderDeferredSeq * stepMs) + guardMs
  redis.call('HSET', senderStateKey, 'deferred_seq', senderDeferredSeq + 1)
  redis.call('PEXPIRE', senderStateKey, STATE_TTL_MS)

  return {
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
    campaignCount
  }
end

-- 6. Enforce per-campaign hourly quota (capped by effectiveSenderHourlyLimit)
if campaignCount >= campaignLimit then
  local notifiedCampaignWindow = tonumber(redis.call('HGET', campaignStateKey, 'notified_window_ms')) or 0
  local shouldEmit = 0
  if notifiedCampaignWindow ~= windowStartMs then
    redis.call('HSET', campaignStateKey, 'notified_window_ms', windowStartMs)
    shouldEmit = 1
  end

  local stepMs = math.max(spacingMs, 100) + guardMs
  local retryAtMs = windowEndMs + (campaignDeferredSeq * stepMs) + guardMs
  redis.call('HSET', campaignStateKey, 'deferred_seq', campaignDeferredSeq + 1)
  redis.call('PEXPIRE', campaignStateKey, STATE_TTL_MS)

  return {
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
    campaignCount
  }
end

-- 7. Enforce minimum inter-send spacing per sender using an order-preserving pacing cursor
local nextAllowedMs = tonumber(redis.call('HGET', senderStateKey, 'next_allowed_ms')) or 0
if spacingMs > 0 and nowMs < nextAllowedMs then
  local deferCursorMs = tonumber(redis.call('HGET', senderStateKey, 'defer_cursor_ms')) or 0
  local targetMs
  if deferCursorMs < nextAllowedMs then
    targetMs = nextAllowedMs + guardMs
  else
    targetMs = deferCursorMs + spacingMs + guardMs
  end

  redis.call('HSET', senderStateKey, 'defer_cursor_ms', targetMs)
  redis.call('PEXPIRE', senderStateKey, STATE_TTL_MS)

  return {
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
    campaignCount
  }
end

-- 8. Atomically reserve the slot across sender + campaign + idempotency set
local nextSenderCount = senderCount + 1
local nextCampaignCount = campaignCount + 1
local newNextAllowedMs = nowMs + spacingMs

redis.call('HSET', senderStateKey,
  'window_start_ms', windowStartMs,
  'count', nextSenderCount,
  'next_allowed_ms', newNextAllowedMs
)
redis.call('PEXPIRE', senderStateKey, STATE_TTL_MS)

redis.call('HSET', campaignStateKey,
  'window_start_ms', windowStartMs,
  'count', nextCampaignCount
)
redis.call('PEXPIRE', campaignStateKey, STATE_TTL_MS)

redis.call('ZADD', reservedSetKey, windowStartMs, emailId)
redis.call('ZREMRANGEBYSCORE', reservedSetKey, '-inf', windowStartMs - RESERVED_TTL_MS)
redis.call('PEXPIRE', reservedSetKey, RESERVED_TTL_MS)

return {
  1,
  'ALLOWED',
  nowMs,
  windowStartMs,
  windowEndMs,
  0,
  nextSenderCount,
  senderLimit,
  0,
  nextSenderCount,
  nextCampaignCount
}
`;
