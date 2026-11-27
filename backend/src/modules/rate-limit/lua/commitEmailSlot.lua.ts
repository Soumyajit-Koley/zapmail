/**
 * Commits a pre-claim quota reservation immediately before SMTP dispatch.
 *
 * In addition to confirming reservation ownership, this is the final shared
 * pacing gate. It accounts for worker-side latency between initial reservation
 * and the SMTP side-effect boundary, so two workers cannot authorize sender
 * dispatches closer than the configured interval.
 *
 * KEYS[1] sender state hash
 * KEYS[2] sender reservation ZSET
 * KEYS[3] reservation owner hash
 * KEYS[4] reservation lease hash
 * KEYS[5] reservation status hash
 * KEYS[6] per-email deferred-until hash
 * KEYS[7] per-email deferred-reason hash
 * ARGV[1] emailId
 * ARGV[2] reservation owner token
 * ARGV[3] dispatch execution token (stable across command retries)
 * ARGV[4] expected window start ms
 * ARGV[5] effective spacing ms
 * ARGV[6] spacing guard ms
 * ARGV[7] rate-limit window ms
 *
 * Returns {1, 0} when committed, {0, retryAtMs} when pacing requires deferral,
 * or {0, 0} when this execution no longer owns a valid reservation.
 */
export const COMMIT_EMAIL_SLOT_LUA = `
if redis.replicate_commands then
  redis.replicate_commands()
end

local senderStateKey = KEYS[1]
local reservedSetKey = KEYS[2]
local reservationOwnerKey = KEYS[3]
local reservationLeaseKey = KEYS[4]
local reservationStatusKey = KEYS[5]
local deferredUntilKey = KEYS[6]
local deferredReasonKey = KEYS[7]

local emailId = ARGV[1]
local reservationToken = ARGV[2]
local dispatchToken = ARGV[3]
local expectedWindowMs = tonumber(ARGV[4])
local spacingMs = tonumber(ARGV[5]) or 0
local guardMs = tonumber(ARGV[6]) or 0
local windowMs = tonumber(ARGV[7]) or 3600000

local existingWindow = redis.call('ZSCORE', reservedSetKey, emailId)
if not existingWindow or tonumber(existingWindow) ~= expectedWindowMs then
  return { 0, 0 }
end

local status = redis.call('HGET', reservationStatusKey, emailId)
local owner = redis.call('HGET', reservationOwnerKey, emailId)
if owner ~= reservationToken then
  return { 0, 0 }
end

local timeArr = redis.call('TIME')
local nowMs = (tonumber(timeArr[1]) * 1000) + math.floor(tonumber(timeArr[2]) / 1000)
local currentWindowStartMs = math.floor(nowMs / windowMs) * windowMs

-- A reservation made in the previous fixed window must not authorize an SMTP
-- dispatch in the current one. Release and reacquire it against the new window
-- so the hourly quota is charged to the window in which dispatch is authorized.
if currentWindowStartMs ~= expectedWindowMs then
  local retryAtMs = nowMs + guardMs
  redis.call('HSET', deferredUntilKey, emailId, retryAtMs)
  redis.call('HSET', deferredReasonKey, emailId, 'RATE_LIMIT_WINDOW_ROLLOVER')
  local currentCursor = tonumber(redis.call('HGET', senderStateKey, 'defer_cursor_ms')) or 0
  if retryAtMs > currentCursor then
    redis.call('HSET', senderStateKey, 'defer_cursor_ms', retryAtMs)
  end
  local ttlMs = math.max(windowMs * 3, 86400000, retryAtMs - nowMs + windowMs)
  redis.call('PEXPIRE', deferredUntilKey, ttlMs)
  redis.call('PEXPIRE', deferredReasonKey, ttlMs)
  return { 0, retryAtMs }
end

-- A retry of the same successful Redis command is idempotent. If a different
-- sender dispatch has since occurred, the shared last-dispatch fields no longer
-- match and the spacing gate below is applied again.
if status == 'COMMITTED' then
  local lastEmailId = redis.call('HGET', senderStateKey, 'last_dispatch_email_id')
  local lastToken = redis.call('HGET', senderStateKey, 'last_dispatch_token')
  if lastEmailId == emailId and lastToken == dispatchToken then
    return { 1, 0 }
  end
elseif status == 'LEASED' then
  local leaseUntil = tonumber(redis.call('HGET', reservationLeaseKey, emailId)) or 0
  if leaseUntil < nowMs then
    return { 0, 0 }
  end
else
  return { 0, 0 }
end

local lastDispatchMs = tonumber(redis.call('HGET', senderStateKey, 'last_dispatch_started_ms')) or 0
local minimumNextDispatchMs = lastDispatchMs + spacingMs + guardMs
if spacingMs > 0 and lastDispatchMs > 0 and nowMs < minimumNextDispatchMs then
  local retryAtMs = minimumNextDispatchMs
  redis.call('HSET', deferredUntilKey, emailId, retryAtMs)
  redis.call('HSET', deferredReasonKey, emailId, 'MIN_DELAY_SPACING')
  local currentCursor = tonumber(redis.call('HGET', senderStateKey, 'defer_cursor_ms')) or 0
  if retryAtMs > currentCursor then
    redis.call('HSET', senderStateKey, 'defer_cursor_ms', retryAtMs)
  end
  local ttlMs = math.max(windowMs * 3, 86400000, retryAtMs - nowMs + windowMs)
  redis.call('PEXPIRE', deferredUntilKey, ttlMs)
  redis.call('PEXPIRE', deferredReasonKey, ttlMs)
  return { 0, retryAtMs }
end

if status == 'LEASED' then
  redis.call('HSET', reservationStatusKey, emailId, 'COMMITTED')
  redis.call('HDEL', reservationLeaseKey, emailId)
end

-- This timestamp represents shared dispatch authorization and is written from
-- Redis TIME. The worker persists smtp_started_at immediately after this call,
-- then invokes Nodemailer. The guard margin absorbs ordinary DB/worker jitter.
redis.call('HSET', senderStateKey,
  'last_dispatch_started_ms', nowMs,
  'last_dispatch_email_id', emailId,
  'last_dispatch_token', dispatchToken
)
local nextAllowedMs = tonumber(redis.call('HGET', senderStateKey, 'next_allowed_ms')) or 0
local reservationNextAllowedMs = nowMs + spacingMs
if reservationNextAllowedMs > nextAllowedMs then
  redis.call('HSET', senderStateKey, 'next_allowed_ms', reservationNextAllowedMs)
end

return { 1, 0 }
`;
