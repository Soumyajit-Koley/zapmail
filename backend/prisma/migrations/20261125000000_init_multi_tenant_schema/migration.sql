-- CreateEnum
CREATE TYPE "tenant_role" AS ENUM ('owner', 'admin', 'member');

CREATE TYPE "sender_status" AS ENUM ('active', 'disabled', 'error');

CREATE TYPE "campaign_status" AS ENUM (
  'scheduled',
  'in_progress',
  'completed',
  'partially_failed',
  'failed',
  'cancelled'
);

CREATE TYPE "email_status" AS ENUM (
  'scheduled',
  'queued',
  'sending',
  'sent',
  'failed',
  'delivery_unknown',
  'cancelled'
);

CREATE TYPE "email_attempt_status" AS ENUM ('started', 'succeeded', 'failed', 'unknown');

CREATE TYPE "attachment_resource_type" AS ENUM ('image', 'video', 'raw');

CREATE TYPE "idempotency_status" AS ENUM ('in_progress', 'completed', 'failed');

CREATE TYPE "outbox_event_status" AS ENUM ('pending', 'processing', 'published', 'failed');

CREATE TYPE "slack_connection_status" AS ENUM ('active', 'revoked', 'error');

CREATE TYPE "rate_limit_type" AS ENUM (
  'sender_hourly_limit',
  'campaign_hourly_limit',
  'min_delay_spacing',
  'smtp_provider_throttle'
);

-- CreateTable: users
CREATE TABLE "users" (
  "id" UUID NOT NULL,
  "name" VARCHAR(255) NOT NULL,
  "email" VARCHAR(320) NOT NULL,
  "avatar" TEXT,
  "google_id" VARCHAR(255),
  "password_hash" TEXT,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL,

  CONSTRAINT "users_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "users_email_lowercase_check" CHECK ("email" = lower(btrim("email")))
);

-- CreateTable: tenants
CREATE TABLE "tenants" (
  "id" UUID NOT NULL,
  "name" VARCHAR(255) NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL,

  CONSTRAINT "tenants_pkey" PRIMARY KEY ("id")
);

-- CreateTable: tenant_memberships
CREATE TABLE "tenant_memberships" (
  "id" UUID NOT NULL,
  "tenant_id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "role" "tenant_role" NOT NULL DEFAULT 'member',
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL,

  CONSTRAINT "tenant_memberships_pkey" PRIMARY KEY ("id")
);

-- CreateTable: sender_accounts
CREATE TABLE "sender_accounts" (
  "id" UUID NOT NULL,
  "tenant_id" UUID NOT NULL,
  "email" VARCHAR(320) NOT NULL,
  "display_name" VARCHAR(255) NOT NULL,
  "smtp_host" VARCHAR(255) NOT NULL DEFAULT 'smtp.ethereal.email',
  "smtp_port" INTEGER NOT NULL DEFAULT 587,
  "smtp_secure" BOOLEAN NOT NULL DEFAULT false,
  "smtp_username" VARCHAR(320) NOT NULL,
  "smtp_password_encrypted" TEXT NOT NULL,
  "encryption_key_version" INTEGER NOT NULL DEFAULT 1,
  "status" "sender_status" NOT NULL DEFAULT 'active',
  "hourly_limit" INTEGER NOT NULL DEFAULT 200,
  "min_delay_ms" INTEGER NOT NULL DEFAULT 2000,
  "is_default" BOOLEAN NOT NULL DEFAULT false,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL,

  CONSTRAINT "sender_accounts_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "sender_accounts_email_lowercase_check" CHECK ("email" = lower(btrim("email"))),
  CONSTRAINT "sender_accounts_smtp_port_check" CHECK ("smtp_port" BETWEEN 1 AND 65535),
  CONSTRAINT "sender_accounts_hourly_limit_check" CHECK ("hourly_limit" > 0),
  CONSTRAINT "sender_accounts_min_delay_check" CHECK ("min_delay_ms" >= 0)
);

-- CreateTable: email_campaigns
CREATE TABLE "email_campaigns" (
  "id" UUID NOT NULL,
  "tenant_id" UUID NOT NULL,
  "sender_id" UUID NOT NULL,
  "created_by_user_id" UUID,
  "subject" VARCHAR(998) NOT NULL,
  "body_html" TEXT NOT NULL,
  "body_text" TEXT NOT NULL,
  "start_at" TIMESTAMPTZ(3) NOT NULL,
  "delay_between_emails_ms" INTEGER NOT NULL DEFAULT 2000,
  "hourly_limit" INTEGER NOT NULL DEFAULT 200,
  "total_recipients" INTEGER NOT NULL,
  "status" "campaign_status" NOT NULL DEFAULT 'scheduled',
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL,

  CONSTRAINT "email_campaigns_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "email_campaigns_delay_check" CHECK ("delay_between_emails_ms" >= 0),
  CONSTRAINT "email_campaigns_hourly_limit_check" CHECK ("hourly_limit" > 0),
  CONSTRAINT "email_campaigns_total_recipients_check" CHECK ("total_recipients" > 0)
);

-- CreateTable: email_messages
CREATE TABLE "email_messages" (
  "id" UUID NOT NULL,
  "campaign_id" UUID NOT NULL,
  "tenant_id" UUID NOT NULL,
  "sender_id" UUID NOT NULL,
  "recipient_email" VARCHAR(320) NOT NULL,
  "recipient_email_normalized" VARCHAR(320) NOT NULL,
  "subject" VARCHAR(998) NOT NULL,
  "body_html" TEXT NOT NULL,
  "body_text" TEXT NOT NULL,
  "scheduled_at" TIMESTAMPTZ(3) NOT NULL,
  "sent_at" TIMESTAMPTZ(3),
  "status" "email_status" NOT NULL DEFAULT 'scheduled',
  "bull_job_id" VARCHAR(255),
  "message_id" VARCHAR(512),
  "ethereal_preview_url" TEXT,
  "error_message" TEXT,
  "attempt_count" INTEGER NOT NULL DEFAULT 0,
  "max_attempts" INTEGER NOT NULL DEFAULT 5,
  "locked_at" TIMESTAMPTZ(3),
  "locked_by_worker_id" VARCHAR(128),
  "es_version" INTEGER NOT NULL DEFAULT 1,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL,

  CONSTRAINT "email_messages_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "email_messages_recipient_norm_check"
    CHECK ("recipient_email_normalized" = lower(btrim("recipient_email"))),
  CONSTRAINT "email_messages_attempt_count_check" CHECK ("attempt_count" >= 0),
  CONSTRAINT "email_messages_max_attempts_check" CHECK ("max_attempts" >= 1)
);

-- CreateTable: email_attempts
CREATE TABLE "email_attempts" (
  "id" UUID NOT NULL,
  "tenant_id" UUID NOT NULL,
  "email_id" UUID NOT NULL,
  "attempt_number" INTEGER NOT NULL,
  "status" "email_attempt_status" NOT NULL DEFAULT 'started',
  "attempted_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "completed_at" TIMESTAMPTZ(3),
  "error_message" TEXT,
  "smtp_message_id" VARCHAR(512),
  "smtp_response_code" VARCHAR(32),
  "worker_id" VARCHAR(128),

  CONSTRAINT "email_attempts_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "email_attempts_attempt_number_check" CHECK ("attempt_number" >= 1)
);

-- CreateTable: email_attachments
CREATE TABLE "email_attachments" (
  "id" UUID NOT NULL,
  "tenant_id" UUID NOT NULL,
  "campaign_id" UUID,
  "email_id" UUID,
  "uploaded_by_user_id" UUID,
  "original_filename" VARCHAR(512) NOT NULL,
  "mime_type" VARCHAR(255) NOT NULL,
  "extension" VARCHAR(32) NOT NULL,
  "size_bytes" INTEGER NOT NULL,
  "cloudinary_public_id" VARCHAR(512) NOT NULL,
  "cloudinary_secure_url" TEXT NOT NULL,
  "cloudinary_resource_type" "attachment_resource_type" NOT NULL,
  "thumbnail_url" TEXT,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "email_attachments_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "email_attachments_size_bytes_check" CHECK ("size_bytes" >= 0)
);

-- CreateTable: idempotency_records
CREATE TABLE "idempotency_records" (
  "id" UUID NOT NULL,
  "tenant_id" UUID NOT NULL,
  "idempotency_key" VARCHAR(255) NOT NULL,
  "method" VARCHAR(16) NOT NULL,
  "endpoint" VARCHAR(255) NOT NULL,
  "request_hash" VARCHAR(128) NOT NULL,
  "status" "idempotency_status" NOT NULL DEFAULT 'in_progress',
  "response_status" INTEGER,
  "response_body" JSONB,
  "expires_at" TIMESTAMPTZ(3) NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL,

  CONSTRAINT "idempotency_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable: outbox_events
CREATE TABLE "outbox_events" (
  "id" UUID NOT NULL,
  "tenant_id" UUID NOT NULL,
  "aggregate_type" VARCHAR(64) NOT NULL,
  "aggregate_id" UUID NOT NULL,
  "event_type" VARCHAR(128) NOT NULL,
  "payload" JSONB NOT NULL,
  "status" "outbox_event_status" NOT NULL DEFAULT 'pending',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "max_attempts" INTEGER NOT NULL DEFAULT 10,
  "available_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "published_at" TIMESTAMPTZ(3),
  "last_error" TEXT,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL,

  CONSTRAINT "outbox_events_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "outbox_events_attempts_check" CHECK ("attempts" >= 0)
);

-- CreateTable: slack_connections
CREATE TABLE "slack_connections" (
  "id" UUID NOT NULL,
  "tenant_id" UUID NOT NULL,
  "connected_by_user_id" UUID,
  "workspace_id" VARCHAR(128) NOT NULL,
  "workspace_name" VARCHAR(255) NOT NULL,
  "bot_user_id" VARCHAR(128) NOT NULL,
  "access_token_encrypted" TEXT NOT NULL,
  "refresh_token_encrypted" TEXT,
  "token_expires_at" TIMESTAMPTZ(3),
  "encryption_key_version" INTEGER NOT NULL DEFAULT 1,
  "scopes" TEXT NOT NULL,
  "default_channel_id" VARCHAR(128),
  "default_channel_name" VARCHAR(255),
  "status" "slack_connection_status" NOT NULL DEFAULT 'active',
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL,

  CONSTRAINT "slack_connections_pkey" PRIMARY KEY ("id")
);

-- CreateTable: rate_limit_events
CREATE TABLE "rate_limit_events" (
  "id" UUID NOT NULL,
  "tenant_id" UUID NOT NULL,
  "sender_id" UUID NOT NULL,
  "campaign_id" UUID,
  "email_id" UUID,
  "limit_type" "rate_limit_type" NOT NULL,
  "window_start" TIMESTAMPTZ(3) NOT NULL,
  "window_end" TIMESTAMPTZ(3) NOT NULL,
  "current_count" INTEGER NOT NULL,
  "limit_value" INTEGER NOT NULL,
  "deferred_until" TIMESTAMPTZ(3) NOT NULL,
  "worker_id" VARCHAR(128),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "rate_limit_events_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "rate_limit_events_counts_check" CHECK ("current_count" >= 0 AND "limit_value" > 0)
);

-- Unique Indexes
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");
CREATE UNIQUE INDEX "users_google_id_key" ON "users"("google_id");

CREATE UNIQUE INDEX "tenant_memberships_tenant_id_user_id_key"
  ON "tenant_memberships"("tenant_id", "user_id");

CREATE UNIQUE INDEX "sender_accounts_tenant_id_email_key"
  ON "sender_accounts"("tenant_id", "email");
CREATE UNIQUE INDEX "sender_accounts_tenant_id_id_key"
  ON "sender_accounts"("tenant_id", "id");
CREATE UNIQUE INDEX "sender_accounts_one_default_per_tenant_idx"
  ON "sender_accounts"("tenant_id") WHERE ("is_default" = true);

CREATE UNIQUE INDEX "email_campaigns_tenant_id_id_key"
  ON "email_campaigns"("tenant_id", "id");

CREATE UNIQUE INDEX "email_messages_bull_job_id_key"
  ON "email_messages"("bull_job_id");
CREATE UNIQUE INDEX "email_messages_campaign_id_recipient_email_normalized_key"
  ON "email_messages"("campaign_id", "recipient_email_normalized");
CREATE UNIQUE INDEX "email_messages_tenant_id_id_key"
  ON "email_messages"("tenant_id", "id");

CREATE UNIQUE INDEX "email_attempts_email_id_attempt_number_key"
  ON "email_attempts"("email_id", "attempt_number");

CREATE UNIQUE INDEX "email_attachments_cloudinary_public_id_key"
  ON "email_attachments"("cloudinary_public_id");

CREATE UNIQUE INDEX "idempotency_records_tenant_id_idempotency_key_key"
  ON "idempotency_records"("tenant_id", "idempotency_key");

CREATE UNIQUE INDEX "slack_connections_tenant_id_workspace_id_key"
  ON "slack_connections"("tenant_id", "workspace_id");

-- Secondary & Composite Query Indexes
CREATE INDEX "tenant_memberships_user_id_idx" ON "tenant_memberships"("user_id");
CREATE INDEX "tenant_memberships_tenant_id_role_idx" ON "tenant_memberships"("tenant_id", "role");

CREATE INDEX "sender_accounts_tenant_id_status_idx" ON "sender_accounts"("tenant_id", "status");

CREATE INDEX "email_campaigns_tenant_id_created_at_idx"
  ON "email_campaigns"("tenant_id", "created_at" DESC);
CREATE INDEX "email_campaigns_tenant_id_sender_id_idx"
  ON "email_campaigns"("tenant_id", "sender_id");
CREATE INDEX "email_campaigns_tenant_id_status_idx"
  ON "email_campaigns"("tenant_id", "status");

CREATE INDEX "email_messages_tenant_id_status_scheduled_at_idx"
  ON "email_messages"("tenant_id", "status", "scheduled_at");
CREATE INDEX "email_messages_tenant_id_status_sent_at_idx"
  ON "email_messages"("tenant_id", "status", "sent_at" DESC);
CREATE INDEX "email_messages_tenant_id_sender_id_status_idx"
  ON "email_messages"("tenant_id", "sender_id", "status");
CREATE INDEX "email_messages_tenant_id_recipient_email_normalized_idx"
  ON "email_messages"("tenant_id", "recipient_email_normalized");
CREATE INDEX "email_messages_status_scheduled_at_idx"
  ON "email_messages"("status", "scheduled_at");
CREATE INDEX "email_messages_status_locked_at_idx"
  ON "email_messages"("status", "locked_at");

CREATE INDEX "email_attempts_tenant_id_email_id_attempted_at_idx"
  ON "email_attempts"("tenant_id", "email_id", "attempted_at" DESC);
CREATE INDEX "email_attempts_tenant_id_status_idx"
  ON "email_attempts"("tenant_id", "status");

CREATE INDEX "email_attachments_tenant_id_campaign_id_idx"
  ON "email_attachments"("tenant_id", "campaign_id");
CREATE INDEX "email_attachments_tenant_id_email_id_idx"
  ON "email_attachments"("tenant_id", "email_id");
CREATE INDEX "email_attachments_tenant_id_created_at_idx"
  ON "email_attachments"("tenant_id", "created_at");

CREATE INDEX "idempotency_records_expires_at_idx" ON "idempotency_records"("expires_at");

CREATE INDEX "outbox_events_status_available_at_idx" ON "outbox_events"("status", "available_at");
CREATE INDEX "outbox_events_tenant_id_aggregate_type_aggregate_id_idx"
  ON "outbox_events"("tenant_id", "aggregate_type", "aggregate_id");
CREATE INDEX "outbox_events_tenant_id_created_at_idx"
  ON "outbox_events"("tenant_id", "created_at" DESC);

CREATE INDEX "slack_connections_tenant_id_status_idx" ON "slack_connections"("tenant_id", "status");

CREATE INDEX "rate_limit_events_tenant_id_sender_id_created_at_idx"
  ON "rate_limit_events"("tenant_id", "sender_id", "created_at" DESC);
CREATE INDEX "rate_limit_events_tenant_id_email_id_idx"
  ON "rate_limit_events"("tenant_id", "email_id");
CREATE INDEX "rate_limit_events_deferred_until_idx"
  ON "rate_limit_events"("deferred_until");

-- Foreign Key Constraints
ALTER TABLE "tenant_memberships"
  ADD CONSTRAINT "tenant_memberships_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "tenant_memberships"
  ADD CONSTRAINT "tenant_memberships_user_id_fkey"
  FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "sender_accounts"
  ADD CONSTRAINT "sender_accounts_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "email_campaigns"
  ADD CONSTRAINT "email_campaigns_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "email_campaigns"
  ADD CONSTRAINT "email_campaigns_tenant_id_sender_id_fkey"
  FOREIGN KEY ("tenant_id", "sender_id") REFERENCES "sender_accounts"("tenant_id", "id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "email_campaigns"
  ADD CONSTRAINT "email_campaigns_created_by_user_id_fkey"
  FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "email_messages"
  ADD CONSTRAINT "email_messages_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "email_messages"
  ADD CONSTRAINT "email_messages_tenant_id_campaign_id_fkey"
  FOREIGN KEY ("tenant_id", "campaign_id") REFERENCES "email_campaigns"("tenant_id", "id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "email_messages"
  ADD CONSTRAINT "email_messages_tenant_id_sender_id_fkey"
  FOREIGN KEY ("tenant_id", "sender_id") REFERENCES "sender_accounts"("tenant_id", "id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "email_attempts"
  ADD CONSTRAINT "email_attempts_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "email_attempts"
  ADD CONSTRAINT "email_attempts_tenant_id_email_id_fkey"
  FOREIGN KEY ("tenant_id", "email_id") REFERENCES "email_messages"("tenant_id", "id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "email_attachments"
  ADD CONSTRAINT "email_attachments_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "email_attachments"
  ADD CONSTRAINT "email_attachments_tenant_id_campaign_id_fkey"
  FOREIGN KEY ("tenant_id", "campaign_id") REFERENCES "email_campaigns"("tenant_id", "id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "email_attachments"
  ADD CONSTRAINT "email_attachments_tenant_id_email_id_fkey"
  FOREIGN KEY ("tenant_id", "email_id") REFERENCES "email_messages"("tenant_id", "id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "email_attachments"
  ADD CONSTRAINT "email_attachments_uploaded_by_user_id_fkey"
  FOREIGN KEY ("uploaded_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "idempotency_records"
  ADD CONSTRAINT "idempotency_records_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "outbox_events"
  ADD CONSTRAINT "outbox_events_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "slack_connections"
  ADD CONSTRAINT "slack_connections_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "slack_connections"
  ADD CONSTRAINT "slack_connections_connected_by_user_id_fkey"
  FOREIGN KEY ("connected_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "rate_limit_events"
  ADD CONSTRAINT "rate_limit_events_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "rate_limit_events"
  ADD CONSTRAINT "rate_limit_events_tenant_id_sender_id_fkey"
  FOREIGN KEY ("tenant_id", "sender_id") REFERENCES "sender_accounts"("tenant_id", "id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "rate_limit_events"
  ADD CONSTRAINT "rate_limit_events_tenant_id_campaign_id_fkey"
  FOREIGN KEY ("tenant_id", "campaign_id") REFERENCES "email_campaigns"("tenant_id", "id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "rate_limit_events"
  ADD CONSTRAINT "rate_limit_events_tenant_id_email_id_fkey"
  FOREIGN KEY ("tenant_id", "email_id") REFERENCES "email_messages"("tenant_id", "id")
  ON DELETE CASCADE ON UPDATE CASCADE;
