-- Preserve the user's original scheduled_at timestamp while persisting a
-- separate retry/defer time assigned by the distributed sender rate limiter.
ALTER TABLE "email_messages"
ADD COLUMN "rate_limit_deferred_until" TIMESTAMPTZ(3);

CREATE INDEX "email_messages_status_rate_limit_deferred_until_idx"
ON "email_messages"("status", "rate_limit_deferred_until");
