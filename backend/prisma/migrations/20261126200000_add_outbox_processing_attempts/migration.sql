-- Track Elasticsearch consumer retries separately from outbox-to-queue publish retries.
ALTER TABLE "outbox_events"
  ADD COLUMN "processing_attempts" INTEGER NOT NULL DEFAULT 0;
