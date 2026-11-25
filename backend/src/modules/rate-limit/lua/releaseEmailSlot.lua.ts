/**
 * Atomically releases an unused reservation if the email was cancelled or skipped
 * after reservation but before entering SENDING/SMTP dispatch.
 *
 * KEYS[1]: sender state hash         {prefix}:rl:{senderId}:state
 * KEYS[2]: sender reserved ZSET      {prefix}:rl:{senderId}:reserved
 * KEYS[3]: campaign state hash       {prefix}:rl:{senderId}:campaign:{campaignId}:state
 *
 * ARGV[1]: emailId
 * ARGV[2]: expectedWindowStartMs
 *
 * Returns: 1 if released, 0 if not present or from another window.
 */
export const RELEASE_EMAIL_SLOT_LUA = `
local senderStateKey = KEYS[1]
local reservedSetKey = KEYS[2]
local campaignStateKey = KEYS[3]

local emailId = ARGV[1]
local expectedWindowMs = tonumber(ARGV[2])

local existingScore = redis.call('ZSCORE', reservedSetKey, emailId)
if not existingScore or tonumber(existingScore) ~= expectedWindowMs then
  return 0
end

redis.call('ZREM', reservedSetKey, emailId)

local storedSenderWindow = tonumber(redis.call('HGET', senderStateKey, 'window_start_ms')) or 0
if storedSenderWindow == expectedWindowMs then
  local count = tonumber(redis.call('HGET', senderStateKey, 'count')) or 0
  if count > 0 then
    redis.call('HSET', senderStateKey, 'count', count - 1)
  end
end

local storedCampaignWindow = tonumber(redis.call('HGET', campaignStateKey, 'window_start_ms')) or 0
if storedCampaignWindow == expectedWindowMs then
  local cCount = tonumber(redis.call('HGET', campaignStateKey, 'count')) or 0
  if cCount > 0 then
    redis.call('HSET', campaignStateKey, 'count', cCount - 1)
  end
end

return 1
`;
