/**
 * Atomic distributed reservation for a sender and campaign.
 *
 * All keys use the senderId Redis Cluster hash tag, so the multi-key script is
 * atomic on both standalone Redis and Redis Cluster.
 *
 * KEYS[1] sender state hash
 * KEYS[2] sender reservation ZSET (emailId -> windowStartMs)
 * KEYS[3] campaign state hash
 * KEYS[4] reservation owner hash (emailId -> execution token)
 * KEYS[5] reservation lease hash (emailId -> lease expiry epoch ms)
 * KEYS[6] reservation status hash (emailId -> LEASED | COMMITTED)
 * KEYS[7] per-email deferred-until hash
 * KEYS[8] per-email deferred-reason hash
 *
 * ARGV[1] emailId
 * ARGV[2] reservationToken
 * ARGV[3] sender hourly limit
 * ARGV[4] campaign hourly limit
 * ARGV[5] effective sender spacing ms
 * ARGV[6] spacing guard ms
 * ARGV[7] rate-limit window ms (fixed UTC epoch-aligned window)
 * ARGV[8] reservation lease ms
 *
 * Returns 13 values:
 * allowed, reason, now, windowStart, windowEnd, retryAt, currentCount,
 * limitValue, shouldEmitEvent, senderCount, campaignCount, alreadyReserved, reservationOwnerToken
 */
export const RESERVE_EMAIL_SLOT_LUA = `
if redis.replicate_commands then
  redis.replicate_commands()
end

local senderStateKey = KEYS[1]
local reservedSetKey = KEYS[2]
local campaignStateKey = KEYS[3]
local reservationOwnerKey = KEYS[4]
local reservationLeaseKey = KEYS[5]
local reservationStatusKey = KEYS[6]
local deferredUntilKey = KEYS[7]
local deferredReasonKey = KEYS[8]

local emailId = ARGV[1]
local reservationToken = ARGV[2]
local senderLimit = tonumber(ARGV[3])
local campaignLimit = tonumber(ARGV[4])
local spacingMs = tonumber(ARGV[5])
local guardMs = tonumber(ARGV[6]) or 50
local windowMs = tonumber(ARGV[7]) or 3600000
local reservationLeaseMs = tonumber(ARGV[8]) or 180000

local STATE_TTL_MS = math.max(windowMs * 3, 86400000)

local timeArr = redis.call('TIME')
local nowMs = (tonumber(timeArr[1]) * 1000) + math.floor(tonumber(timeArr[2]) / 1000)
local windowStartMs = math.floor(nowMs / windowMs) * windowMs
local windowEndMs = windowStartMs + windowMs

local function extendTtl(key, horizonMs)
  local desiredTtl = math.max(STATE_TTL_MS, (tonumber(horizonMs) or nowMs) - nowMs + windowMs)
  local currentTtl = redis.call('PTTL', key)
  if currentTtl < desiredTtl then
    redis.call('PEXPIRE', key, desiredTtl)
  end
end

local function response(allowed, reason, retryAtMs, currentCount, limitValue, shouldEmit, senderCount, campaignCount, alreadyReserved, reservationOwnerToken)
  return {
    allowed,
    reason,
    nowMs,
    windowStartMs,
    windowEndMs,
    retryAtMs or 0,
    currentCount or 0,
    limitValue or 0,
    shouldEmit or 0,
    senderCount or 0,
    campaignCount or 0,
    alreadyReserved or 0,
    reservationOwnerToken or ''
  }
end

-- Align each counter to the configured fixed UTC window. Pacing cursors are
-- deliberately retained across window boundaries so a rollover cannot violate
-- the sender's minimum spacing.
local storedSenderWindow = tonumber(redis.call('HGET', senderStateKey, 'window_start_ms')) or 0
if storedSenderWindow ~= windowStartMs then
  redis.call('HSET', senderStateKey,
    'window_start_ms', windowStartMs,
    'count', 0,
    'deferred_seq', 0
  )
end

local storedCampaignWindow = tonumber(redis.call('HGET', campaignStateKey, 'window_start_ms')) or 0
if storedCampaignWindow ~= windowStartMs then
  redis.call('HSET', campaignStateKey,
    'window_start_ms', windowStartMs,
    'count', 0,
    'deferred_seq', 0
  )
end

local senderCount = tonumber(redis.call('HGET', senderStateKey, 'count')) or 0
local campaignCount = tonumber(redis.call('HGET', campaignStateKey, 'count')) or 0

-- Reuse a reservation for the same email instead of consuming another hourly
-- slot. A committed reservation represents the already-counted send attempt.
-- A leased reservation can only be taken over after its owner lease expires.
local existingWindowScore = redis.call('ZSCORE', reservedSetKey, emailId)
if existingWindowScore then
  local existingWindow = tonumber(existingWindowScore)
  if existingWindow == windowStartMs then
    local existingOwner = redis.call('HGET', reservationOwnerKey, emailId)
    local existingStatus = redis.call('HGET', reservationStatusKey, emailId)
    local existingLeaseUntil = tonumber(redis.call('HGET', reservationLeaseKey, emailId)) or 0

    if existingStatus == 'COMMITTED' or not existingStatus then
      -- A reservation created by an older version has no owner metadata; treat
      -- it as committed so an upgrade cannot accidentally release a used slot.
      redis.call('HSET', reservationStatusKey, emailId, 'COMMITTED')
      local committedOwner = existingOwner or reservationToken
      redis.call('HSET', reservationOwnerKey, emailId, committedOwner)
      redis.call('HDEL', reservationLeaseKey, emailId)
      extendTtl(reservedSetKey, nowMs + STATE_TTL_MS)
      extendTtl(reservationOwnerKey, nowMs + STATE_TTL_MS)
      extendTtl(reservationStatusKey, nowMs + STATE_TTL_MS)
      return response(1, 'ALREADY_RESERVED', 0, senderCount, senderLimit, 0, senderCount, campaignCount, 1, committedOwner)
    end

    if existingOwner == reservationToken then
      -- Idempotent retry after a client-side Redis timeout: the same execution
      -- gets the exact reservation without incrementing either counter.
      if existingStatus == 'LEASED' then
        redis.call('HSET', reservationLeaseKey, emailId, nowMs + reservationLeaseMs)
      end
      return response(1, 'ALREADY_RESERVED', 0, senderCount, senderLimit, 0, senderCount, campaignCount, 1, reservationToken)
    end

    if existingStatus == 'LEASED' and existingLeaseUntil > nowMs then
      return response(0, 'RESERVATION_HELD', existingLeaseUntil + guardMs, senderCount, senderLimit, 0, senderCount, campaignCount, 0)
    end

    -- The old pre-claim reservation lease expired. Transfer ownership without
    -- incrementing the slot count: the email still has one reserved slot.
    redis.call('HSET', reservationOwnerKey, emailId, reservationToken)
    redis.call('HSET', reservationLeaseKey, emailId, nowMs + reservationLeaseMs)
    redis.call('HSET', reservationStatusKey, emailId, 'LEASED')
    extendTtl(reservationLeaseKey, nowMs + reservationLeaseMs + windowMs)
    return response(1, 'ALREADY_RESERVED', 0, senderCount, senderLimit, 0, senderCount, campaignCount, 1, reservationToken)
  end

  -- A reservation from a previous window no longer consumes the current
  -- window's quota and must be replaced with a new reservation if retried.
  redis.call('ZREM', reservedSetKey, emailId)
  redis.call('HDEL', reservationOwnerKey, emailId)
  redis.call('HDEL', reservationLeaseKey, emailId)
  redis.call('HDEL', reservationStatusKey, emailId)
end

-- An email already deferred by this limiter reuses its assigned slot. It does
-- not keep extending its own deadline or consume another deferred sequence.
local existingDeferredAt = tonumber(redis.call('HGET', deferredUntilKey, emailId))
local assignedDeferredSlot = false
if existingDeferredAt then
  if existingDeferredAt > nowMs then
    local existingReason = redis.call('HGET', deferredReasonKey, emailId) or 'MIN_DELAY_SPACING'
    local currentCount = senderCount
    local limitValue = senderLimit
    if existingReason == 'CAMPAIGN_HOURLY_LIMIT' then
      currentCount = campaignCount
      limitValue = campaignLimit
    end
    return response(0, existingReason, existingDeferredAt, currentCount, limitValue, 0, senderCount, campaignCount, 0)
  end
  assignedDeferredSlot = true
  redis.call('HDEL', deferredUntilKey, emailId)
  redis.call('HDEL', deferredReasonKey, emailId)
end

local stepMs = math.max(spacingMs, 100) + guardMs

-- Per-sender quota is shared across all campaigns belonging to this sender.
if senderCount >= senderLimit then
  local notifiedWindow = tonumber(redis.call('HGET', senderStateKey, 'notified_window_ms')) or 0
  local shouldEmit = 0
  if notifiedWindow ~= windowStartMs then
    redis.call('HSET', senderStateKey,
      'notified_window_ms', windowStartMs,
      'notification_owner_token', reservationToken
    )
    shouldEmit = 1
  end

  local deferredSeq = tonumber(redis.call('HGET', senderStateKey, 'deferred_seq')) or 0
  local baseRetryAtMs = windowEndMs + (deferredSeq * stepMs) + guardMs
  local currentCursor = tonumber(redis.call('HGET', senderStateKey, 'defer_cursor_ms')) or 0
  local retryAtMs = math.max(baseRetryAtMs, currentCursor + stepMs)
  redis.call('HSET', senderStateKey, 'deferred_seq', deferredSeq + 1)
  redis.call('HSET', deferredUntilKey, emailId, retryAtMs)
  redis.call('HSET', deferredReasonKey, emailId, 'SENDER_HOURLY_LIMIT')
  redis.call('HSET', senderStateKey, 'defer_cursor_ms', retryAtMs)

  extendTtl(senderStateKey, retryAtMs + windowMs)
  extendTtl(deferredUntilKey, retryAtMs + windowMs)
  extendTtl(deferredReasonKey, retryAtMs + windowMs)
  return response(0, 'SENDER_HOURLY_LIMIT', retryAtMs, senderCount, senderLimit, shouldEmit, senderCount, campaignCount, 0)
end

-- Optional campaign quota remains bounded by the sender quota.
if campaignCount >= campaignLimit then
  local notifiedCampaignWindow = tonumber(redis.call('HGET', campaignStateKey, 'notified_window_ms')) or 0
  local shouldEmit = 0
  if notifiedCampaignWindow ~= windowStartMs then
    redis.call('HSET', campaignStateKey,
      'notified_window_ms', windowStartMs,
      'notification_owner_token', reservationToken
    )
    shouldEmit = 1
  end

  local deferredSeq = tonumber(redis.call('HGET', campaignStateKey, 'deferred_seq')) or 0
  local baseRetryAtMs = windowEndMs + (deferredSeq * stepMs) + guardMs
  local currentCursor = tonumber(redis.call('HGET', senderStateKey, 'defer_cursor_ms')) or 0
  local retryAtMs = math.max(baseRetryAtMs, currentCursor + stepMs)
  redis.call('HSET', campaignStateKey, 'deferred_seq', deferredSeq + 1)
  redis.call('HSET', deferredUntilKey, emailId, retryAtMs)
  redis.call('HSET', deferredReasonKey, emailId, 'CAMPAIGN_HOURLY_LIMIT')
  redis.call('HSET', senderStateKey, 'defer_cursor_ms', retryAtMs)

  extendTtl(campaignStateKey, retryAtMs + windowMs)
  extendTtl(senderStateKey, retryAtMs + windowMs)
  extendTtl(deferredUntilKey, retryAtMs + windowMs)
  extendTtl(deferredReasonKey, retryAtMs + windowMs)
  return response(0, 'CAMPAIGN_HOURLY_LIMIT', retryAtMs, campaignCount, campaignLimit, shouldEmit, senderCount, campaignCount, 0)
end

local nextAllowedMs = tonumber(redis.call('HGET', senderStateKey, 'next_allowed_ms')) or 0
local deferCursorMs = tonumber(redis.call('HGET', senderStateKey, 'defer_cursor_ms')) or 0

if spacingMs > 0 then
  if assignedDeferredSlot then
    -- This email already owns an earlier FIFO slot. Do not push it behind later
    -- queued slots merely because their cursor is further in the future.
    if nowMs < nextAllowedMs then
      local retryAtMs = nextAllowedMs + guardMs
      redis.call('HSET', deferredUntilKey, emailId, retryAtMs)
      redis.call('HSET', deferredReasonKey, emailId, 'MIN_DELAY_SPACING')
      redis.call('HSET', senderStateKey, 'defer_cursor_ms', math.max(deferCursorMs, retryAtMs))
      extendTtl(senderStateKey, retryAtMs + windowMs)
      extendTtl(deferredUntilKey, retryAtMs + windowMs)
      extendTtl(deferredReasonKey, retryAtMs + windowMs)
      return response(0, 'MIN_DELAY_SPACING', retryAtMs, senderCount, senderLimit, 0, senderCount, campaignCount, 0)
    end
  elseif nowMs < math.max(nextAllowedMs, deferCursorMs) then
    local retryAtMs
    if deferCursorMs > nextAllowedMs then
      retryAtMs = deferCursorMs + spacingMs + guardMs
    else
      retryAtMs = nextAllowedMs + guardMs
    end
    redis.call('HSET', senderStateKey, 'defer_cursor_ms', retryAtMs)
    redis.call('HSET', deferredUntilKey, emailId, retryAtMs)
    redis.call('HSET', deferredReasonKey, emailId, 'MIN_DELAY_SPACING')
    extendTtl(senderStateKey, retryAtMs + windowMs)
    extendTtl(deferredUntilKey, retryAtMs + windowMs)
    extendTtl(deferredReasonKey, retryAtMs + windowMs)
    return response(0, 'MIN_DELAY_SPACING', retryAtMs, senderCount, senderLimit, 0, senderCount, campaignCount, 0)
  end
end

-- A new slot is counted once. The short lease protects the gap between Redis
-- reservation and the PostgreSQL claim; the worker commits it after claiming.
local nextSenderCount = senderCount + 1
local nextCampaignCount = campaignCount + 1
local leaseUntilMs = nowMs + reservationLeaseMs
redis.call('HSET', senderStateKey,
  'window_start_ms', windowStartMs,
  'count', nextSenderCount,
  'next_allowed_ms', nowMs + spacingMs
)
if deferCursorMs <= nowMs then
  redis.call('HDEL', senderStateKey, 'defer_cursor_ms')
end
redis.call('HSET', campaignStateKey,
  'window_start_ms', windowStartMs,
  'count', nextCampaignCount
)
redis.call('ZADD', reservedSetKey, windowStartMs, emailId)
redis.call('HSET', reservationOwnerKey, emailId, reservationToken)
redis.call('HSET', reservationLeaseKey, emailId, leaseUntilMs)
redis.call('HSET', reservationStatusKey, emailId, 'LEASED')
redis.call('HDEL', deferredUntilKey, emailId)
redis.call('HDEL', deferredReasonKey, emailId)

extendTtl(senderStateKey, nowMs + STATE_TTL_MS)
extendTtl(campaignStateKey, nowMs + STATE_TTL_MS)
extendTtl(reservedSetKey, nowMs + STATE_TTL_MS)
extendTtl(reservationOwnerKey, nowMs + STATE_TTL_MS)
extendTtl(reservationLeaseKey, leaseUntilMs + windowMs)
extendTtl(reservationStatusKey, nowMs + STATE_TTL_MS)

return response(
  1,
  assignedDeferredSlot and 'ALREADY_RESERVED' or 'ALLOWED',
  0,
  nextSenderCount,
  senderLimit,
  0,
  nextSenderCount,
  nextCampaignCount,
  assignedDeferredSlot and 1 or 0,
  reservationToken
)
`;
