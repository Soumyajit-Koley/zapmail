-- Distinguish a worker crash before SMTP dispatch from an ambiguous in-flight SMTP send.
ALTER TABLE "email_attempts"
  ADD COLUMN "smtp_started_at" TIMESTAMPTZ(3);

-- Existing STARTED attempts predate this marker. Backfill conservatively because
-- their SMTP dispatch may already have begun; do not make them automatically retryable.
UPDATE "email_attempts"
SET "smtp_started_at" = "attempted_at"
WHERE "status" = 'started'::"email_attempt_status"
  AND "smtp_started_at" IS NULL;
