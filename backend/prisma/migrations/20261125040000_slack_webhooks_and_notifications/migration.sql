-- CreateEnum
CREATE TYPE "slack_notification_status" AS ENUM ('pending', 'sent', 'skipped', 'failed');

-- AlterTable: slack_connections
ALTER TABLE "slack_connections"
  ALTER COLUMN "bot_user_id" DROP NOT NULL,
  ALTER COLUMN "access_token_encrypted" DROP NOT NULL,
  ADD COLUMN "webhook_url_encrypted" TEXT,
  ADD COLUMN "webhook_configuration_url" TEXT,
  ADD COLUMN "last_error" TEXT,
  ADD COLUMN "disconnected_at" TIMESTAMPTZ(3);

-- Enforce at most one ACTIVE Slack workspace connection per tenant
CREATE UNIQUE INDEX "slack_connections_one_active_per_tenant_idx"
  ON "slack_connections"("tenant_id")
  WHERE ("status" = 'active'::"slack_connection_status");

-- AlterTable: rate_limit_events
ALTER TABLE "rate_limit_events"
  ADD COLUMN "slack_notification_status" "slack_notification_status",
  ADD COLUMN "slack_notified_at" TIMESTAMPTZ(3),
  ADD COLUMN "slack_notification_error" TEXT;
