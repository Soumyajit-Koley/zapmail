-- Guarantee at most one SENDER_HOURLY_LIMIT notification event per sender per UTC hourly window
CREATE UNIQUE INDEX "rate_limit_events_unique_sender_hourly_window_idx"
  ON "rate_limit_events"("tenant_id", "sender_id", "window_start")
  WHERE ("limit_type" = 'sender_hourly_limit'::"rate_limit_type");

-- Guarantee at most one CAMPAIGN_HOURLY_LIMIT notification event per campaign per UTC hourly window
CREATE UNIQUE INDEX "rate_limit_events_unique_campaign_hourly_window_idx"
  ON "rate_limit_events"("tenant_id", "sender_id", "campaign_id", "window_start")
  WHERE ("limit_type" = 'campaign_hourly_limit'::"rate_limit_type" AND "campaign_id" IS NOT NULL);
