/**
 * Rolls back the Redis notification dedupe marker only when it is still owned by
 * the worker that created it. This lets another worker retry durable PostgreSQL
 * event creation after a database outage without allowing stale workers to clear
 * a marker already claimed by a later hourly window.
 *
 * KEYS[1] sender or campaign state hash (same sender hash slot)
 * KEYS[2] per-email deferred-until hash
 * KEYS[3] per-email deferred-reason hash
 * ARGV[1] windowStartMs
 * ARGV[2] reservationToken / marker owner
 * ARGV[3] emailId
 * ARGV[4] expected deferral reason
 */
export const ROLLBACK_RATE_LIMIT_NOTIFICATION_LUA = `
local stateKey = KEYS[1]
local windowStartMs = ARGV[1]
local ownerToken = ARGV[2]
local emailId = ARGV[3]
local expectedReason = ARGV[4]

local currentWindow = redis.call('HGET', stateKey, 'notified_window_ms')
local currentOwner = redis.call('HGET', stateKey, 'notification_owner_token')
if currentWindow ~= windowStartMs or currentOwner ~= ownerToken then
  return 0
end

redis.call('HDEL', stateKey, 'notified_window_ms', 'notification_owner_token')
if redis.call('HGET', KEYS[3], emailId) == expectedReason then
  redis.call('HDEL', KEYS[2], emailId)
  redis.call('HDEL', KEYS[3], emailId)
end
return 1
`;
