-- Make Slack notification delivery claimable and recoverable without duplicate posts.
ALTER TYPE "slack_notification_status" ADD VALUE IF NOT EXISTS 'sending';
ALTER TYPE "slack_notification_status" ADD VALUE IF NOT EXISTS 'unknown';

ALTER TABLE "rate_limit_events"
  ADD COLUMN "pending_email_count" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "slack_delivery_claim_token" VARCHAR(128),
  ADD COLUMN "slack_delivery_lease_until" TIMESTAMPTZ(3),
  ADD COLUMN "slack_delivery_started_at" TIMESTAMPTZ(3);

CREATE INDEX "rate_limit_events_slack_delivery_lease_until_idx"
  ON "rate_limit_events"("slack_delivery_lease_until");
