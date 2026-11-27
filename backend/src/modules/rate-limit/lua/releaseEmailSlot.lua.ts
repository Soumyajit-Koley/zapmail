/**
 * Releases a reservation only when the caller still owns it.
 * Committed slots may be released only when SMTP definitively did not accept
 * the recipient (never for an ambiguous delivery outcome). A pre-SMTP pacing
 * deferral can preserve its previously assigned FIFO timestamp while releasing
 * the temporary quota reservation.
 *
 * KEYS[1] sender state hash
 * KEYS[2] sender reservation ZSET
 * KEYS[3] campaign state hash
 * KEYS[4] reservation owner hash
 * KEYS[5] reservation lease hash
 * KEYS[6] reservation status hash
 * KEYS[7] per-email deferred-until hash
 * KEYS[8] per-email deferred-reason hash
 * ARGV[1] emailId
 * ARGV[2] expectedWindowStartMs
 * ARGV[3] reservationToken
 * ARGV[4] allowCommitted (1 only for a known-not-accepted SMTP outcome)
 * ARGV[5] preserveDeferral (1 when a pre-SMTP pacing retry keeps its FIFO slot)
 */
export const RELEASE_EMAIL_SLOT_LUA = `
local emailId = ARGV[1]
local expectedWindowMs = tonumber(ARGV[2])
local token = ARGV[3]
local allowCommitted = tonumber(ARGV[4]) == 1
local preserveDeferral = tonumber(ARGV[5]) == 1

local existingScore = redis.call('ZSCORE', KEYS[2], emailId)
if not existingScore or tonumber(existingScore) ~= expectedWindowMs then
  return 0
end

local owner = redis.call('HGET', KEYS[4], emailId)
if owner ~= token then
  return 0
end

local status = redis.call('HGET', KEYS[6], emailId)
if status == 'COMMITTED' and not allowCommitted then
  return 0
end
if status ~= 'LEASED' and status ~= 'COMMITTED' then
  return 0
end

redis.call('ZREM', KEYS[2], emailId)
redis.call('HDEL', KEYS[4], emailId)
redis.call('HDEL', KEYS[5], emailId)
redis.call('HDEL', KEYS[6], emailId)
if not preserveDeferral then
  redis.call('HDEL', KEYS[7], emailId)
  redis.call('HDEL', KEYS[8], emailId)
end

local timeArr = redis.call('TIME')
local nowMs = (tonumber(timeArr[1]) * 1000) + math.floor(tonumber(timeArr[2]) / 1000)
local senderWindow = tonumber(redis.call('HGET', KEYS[1], 'window_start_ms')) or 0
if senderWindow == expectedWindowMs then
  local count = tonumber(redis.call('HGET', KEYS[1], 'count')) or 0
  if count > 0 then redis.call('HSET', KEYS[1], 'count', count - 1) end
end

local campaignWindow = tonumber(redis.call('HGET', KEYS[3], 'window_start_ms')) or 0
if campaignWindow == expectedWindowMs then
  local count = tonumber(redis.call('HGET', KEYS[3], 'count')) or 0
  if count > 0 then redis.call('HSET', KEYS[3], 'count', count - 1) end
end

return 1
`;
