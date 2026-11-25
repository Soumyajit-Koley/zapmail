# ZapMail / ReachInbox Backend — Production Email Scheduler

A production-oriented, multi-tenant email scheduling backend built with **Node.js, TypeScript, Express.js, PostgreSQL (Prisma), Redis, BullMQ, Nodemailer (Ethereal SMTP), Slack OAuth 2.0, Elasticsearch, Cloudinary, and Bull Board**.

PostgreSQL is the single source of truth; BullMQ delayed jobs manage all future scheduling and retries with **zero cron jobs**.

---

## 1. Project Architecture

The backend runs as two isolated Node.js processes sharing a single TypeScript codebase:

1. **API Process (`src/server.ts`)**: Stateless Express HTTP server handling Google OAuth 2.0/OIDC, tenant authorization, CSRF protection, multi-sender management, Cloudinary attachment ingestion, idempotent campaign scheduling, email/campaign/search queries, Slack OAuth 2.0, and the secured Bull Board admin UI (`/admin/queues`).
2. **Worker Process (`src/worker.ts`)**: Runs startup/reconnect PostgreSQL-to-BullMQ reconciliation, the event-driven PostgreSQL Transactional Outbox Publisher (`LISTEN/NOTIFY`), and three dedicated BullMQ workers (`email-dispatch`, `slack-notifications`, `search-indexing`).

```text
Frontend (React/Vite)
        │ HTTPS (HttpOnly Session Cookie + X-CSRF-Token)
        ▼
┌──────────────────────────────────────────────────────────────────────┐
│                      API PROCESS (src/server.ts)                     │
│  Auth (Google OIDC) · Tenant Guard · Senders · Cloudinary Uploads    │
│  Idempotent Scheduling · Emails/Campaigns/Search · Slack OAuth       │
│  Bull Board Admin Monitor (/admin/queues)                            │
└───────┬──────────────────────┬───────────────────────┬───────────────┘
        │ Prisma (ACID SQL)    │ Upload/Stream         │ Full-Text Search
        ▼                      ▼                       ▼
┌───────────────┐      ┌───────────────┐       ┌───────────────┐
│  PostgreSQL   │      │  Cloudinary   │       │ Elasticsearch │
│ (Primary DB & │      │ (Photos/Video │       │  (Search      │
│  Outbox Table)│      │  PDF/Raw)     │       │   Index)      │
└───────┬───────┘      └───────▲───────┘       └───────▲───────┘
        │ LISTEN/NOTIFY +      │ Stream URLs           │ Bulk Upsert
        │ Boot Reconciliation  │                       │ (external_gte)
        ▼                      │                       │
┌──────────────────────────────────────────────────────────────────────┐
│                    WORKER PROCESS (src/worker.ts)                    │
│  1. Startup/Reconnect Recovery (Stale SENDING + Missing Delayed Jobs)│
│  2. Transactional Outbox Publisher -> BullMQ Queues                  │
│  3. EmailDispatchWorker + Atomic Redis Lua Rate Limiter + Ethereal   │
│  4. SlackNotificationWorker (Verified Incoming Webhooks)             │
│  5. SearchIndexWorker (Async ES Sync)                                │
└──────────────────┬────────────────────────┬──────────────────────────┘
                   │ BullMQ Queues +        │ SMTP (Pooled per Sender)
                   │ Atomic Lua Counters    │ & Slack Webhook HTTPS
                   ▼                        ▼
           ┌───────────────┐      ┌───────────────────────┐
           │     Redis     │      │ Ethereal SMTP & Slack │
           │ (AOF + noevict│      └───────────────────────┘
           └───────────────┘
```

---

## 2. Installation Instructions

### Prerequisites
- **Node.js** `>= 20.0.0`
- **npm** `>= 10.0.0`
- **Docker** and **Docker Compose** (v2)

### Steps
```bash
cd backend
npm install
cp .env.example .env
```

Fill in `.env` with your real Google OAuth, Cloudinary, Slack OAuth, and 64-character hex encryption key (`openssl rand -hex 32`).

---

## 3. Docker Setup

`docker-compose.yml` provisions persistent, health-checked containers for **PostgreSQL 16**, **Redis 7**, and **Elasticsearch 8.15.3**:

```bash
cd backend
docker compose up -d
docker compose ps
```

Named persistent volumes (`zapmail_postgres_data`, `zapmail_redis_data`, `zapmail_elasticsearch_data`) preserve all database tables, Redis AOF logs, and search indices across container restarts.

To tear down containers while keeping data:
```bash
docker compose down
```

---

## 4. PostgreSQL Configuration

- **Image**: `postgres:16-alpine` (port `5432`)
- **Primary Source of Truth**: Stores all 13 relational tables (`users`, `tenants`, `tenant_memberships`, `user_sessions`, `sender_accounts`, `email_campaigns`, `email_messages`, `email_attempts`, `email_attachments`, `idempotency_records`, `outbox_events`, `slack_connections`, `rate_limit_events`).
- **UTC Enforcement**: Every timestamp column uses `TIMESTAMPTZ(3)`, and `withTransaction()` executes `SET LOCAL TIME ZONE 'UTC'` on every transaction.
- **Tenant Isolation**: Composite unique constraints `(tenant_id, id)` and composite foreign keys prevent cross-tenant references directly at the SQL level.
- **Zero Plaintext Secrets**: SMTP usernames/passwords and Slack OAuth tokens/webhook URLs are encrypted with **AES-256-GCM** (`src/utils/crypto.ts`) using `CREDENTIALS_ENCRYPTION_KEY`.

---

## 5. Redis Configuration

Redis is mounted with a custom configuration (`docker/redis/redis.conf`):
- `appendonly yes` and `appendfsync everysec` (AOF durability across restarts)
- Secondary RDB snapshots (`save 900 1`, `save 300 10`, `save 60 10000`)
- `maxmemory-policy noeviction` — **mandatory for BullMQ** so delayed jobs, locks, and rate-limit state are never silently evicted under memory pressure.
- Separate `ioredis` connections are used for API/OAuth state, BullMQ (`maxRetriesPerRequest: null`), and the atomic Lua rate limiter.

---

## 6. Elasticsearch Configuration

- **Image**: `docker.elastic.co/elasticsearch/elasticsearch:8.15.3` (port `9200`, single-node dev mode)
- **Index**: Configured via `ELASTICSEARCH_INDEX_EMAILS` (default `zapmail_emails_v1`), `dynamic: 'strict'`.
- **Indexed Fields (12)**: `emailId`, `tenantId`, `campaignId`, `senderId`, `senderEmail` (text + `.keyword` + `.parts`), `recipientEmail` (text + `.keyword` + `.parts`), `subject` (text + `.keyword`), `bodyText` (text), `status` (keyword), `scheduledAt` (date), `sentAt` (date), `createdAt` (date).
- **Document Identity & Ordering**: Every document uses `_id = emailId` and `version_type: 'external_gte'` bound to `email_messages.es_version`, eliminating duplicate documents and out-of-order overwrites.
- **Reindexing**:
  ```bash
  npm run search:reindex -- --recreate
  # Or single-tenant:
  npm run search:reindex -- --tenant-id="<tenant-uuid>"
  ```
- **Fallback**: If Elasticsearch is temporarily unreachable, search endpoints automatically fall back to tenant-scoped PostgreSQL queries and return `X-Search-Engine: postgres-fallback`.

---

## 7. Google OAuth Setup

1. Open [Google Cloud Console](https://console.cloud.google.com/) → **APIs & Services → Credentials → Create Credentials → OAuth client ID (Web application)**.
2. Add the frontend's browser-visible origin to **Authorized JavaScript origins** (for example, `http://localhost:5173`).
3. During local development, add **Authorized redirect URIs** using the frontend origin and callback path (for example, `http://localhost:5173/api/v1/auth/google/callback`). Vite proxies `/api` requests to the backend on port 4000.
4. Copy the Client ID and Client Secret into `.env`:
   ```env
   GOOGLE_CLIENT_ID=...
   GOOGLE_CLIENT_SECRET=...
   GOOGLE_CALLBACK_URL=http://localhost:5173/api/v1/auth/google/callback
   ```
5. The flow enforces **PKCE (`S256`)**, single-use Redis **`state`**, OpenID Connect **`nonce`**, browser-bound Login CSRF cookie, verified Google email check, and PostgreSQL-backed revocable HttpOnly sessions.

---

## 8. Ethereal SMTP Setup

ZapMail never creates an Ethereal account per email and never uses a hardcoded global transporter. Each tenant can register multiple sender accounts.

### Provision an Ethereal Sender (Development CLI)
```bash
npm run sender:provision-ethereal --   --tenant-id="<tenant-uuid>"   --display-name="Sales Outreach"   --hourly-limit=200   --min-delay-ms=2000   --default
```

This creates an Ethereal test mailbox via `nodemailer.createTestAccount()`, verifies SMTP connectivity, encrypts both SMTP username and password with AES-256-GCM, and registers it to the specified tenant. After each email is sent, the worker captures `info.messageId` and `nodemailer.getTestMessageUrl(info)` and saves both on `email_messages`.

---

## 9. Slack OAuth Setup

1. Create an app at [Slack API Apps](https://api.slack.com/apps).
2. Enable **Incoming Webhooks** (`incoming-webhook` OAuth scope).
3. Under **OAuth & Permissions → Redirect URLs**, add your `SLACK_REDIRECT_URI` (e.g., `http://localhost:4000/api/v1/integrations/slack/callback` or an HTTPS tunnel URL if required by Slack).
4. Set `.env`:
   ```env
   SLACK_CLIENT_ID=...
   SLACK_CLIENT_SECRET=...
   SLACK_REDIRECT_URI=http://localhost:4000/api/v1/integrations/slack/callback
   SLACK_OAUTH_SCOPES=incoming-webhook
   ```
5. Signed-in users connect via `GET /api/v1/integrations/slack/connect`, pick a workspace channel, and receive real webhook alerts whenever a sender first reaches its hourly limit. Disconnect via `DELETE /api/v1/integrations/slack/disconnect` (revokes token and scrubs encrypted credentials) and reconnect anytime without redeployment.

---

## 10. Environment Variables

All environment variables are validated at boot via Zod (`src/config/env.ts`). See `.env.example` for defaults:

| Group | Variables |
| :--- | :--- |
| **Runtime & CORS** | `NODE_ENV`, `PORT`, `LOG_LEVEL`, `APP_NAME`, `FRONTEND_URL`, `CORS_ORIGINS` |
| **PostgreSQL & Redis** | `DATABASE_URL`, `REDIS_URL`, `REDIS_KEY_PREFIX`, `BULLMQ_PREFIX` |
| **Worker & Retries** | `WORKER_CONCURRENCY`, `WORKER_ID`, `MAX_EMAIL_ATTEMPTS`, `EMAIL_RETRY_DELAY_MS`, `WORKER_LOCK_DURATION_MS`, `WORKER_STALLED_INTERVAL_MS`, `WORKER_MAX_STALLED_COUNT`, `STALE_SENDING_THRESHOLD_MS` |
| **Rate Limiting** | `MIN_DELAY_BETWEEN_SENDS_MS`, `DEFAULT_MAX_EMAILS_PER_HOUR_PER_SENDER`, `MAX_EMAILS_PER_HOUR_PER_SENDER`, `RATE_LIMIT_SPACING_GUARD_MS` |
| **Campaigns & Outbox** | `MAX_RECIPIENTS_PER_CAMPAIGN`, `MAX_ATTACHMENTS_PER_CAMPAIGN`, `IDEMPOTENCY_TTL_HOURS`, `OUTBOX_BATCH_SIZE`, `OUTBOX_STALE_LOCK_MS`, `OUTBOX_BASE_RETRY_DELAY_MS`, `OUTBOX_MAX_RETRY_DELAY_MS` |
| **Elasticsearch** | `ELASTICSEARCH_NODE`, `ELASTICSEARCH_INDEX_EMAILS`, `ELASTICSEARCH_API_KEY`, `ELASTICSEARCH_REQUEST_TIMEOUT_MS`, `SEARCH_INDEX_CONCURRENCY`, `SEARCH_INDEX_MAX_ATTEMPTS`, `SEARCH_INDEX_RETRY_DELAY_MS`, `SEARCH_REINDEX_BATCH_SIZE` |
| **Cloudinary** | `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`, `CLOUDINARY_BASE_FOLDER`, `MAX_ATTACHMENT_SIZE_MB` |
| **Security & Sessions** | `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `CREDENTIALS_ENCRYPTION_KEY`, `SESSION_COOKIE_NAME`, `CSRF_COOKIE_NAME`, `OAUTH_TX_COOKIE_NAME`, `SESSION_TTL_HOURS`, `SESSION_COOKIE_SAME_SITE`, `SESSION_COOKIE_DOMAIN`, `API_RATE_LIMIT_WINDOW_MS`, `API_RATE_LIMIT_MAX_REQUESTS`, `BODY_SIZE_LIMIT` |
| **Google OAuth** | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_CALLBACK_URL` |
| **Slack OAuth & Alerts** | `SLACK_CLIENT_ID`, `SLACK_CLIENT_SECRET`, `SLACK_REDIRECT_URI`, `SLACK_OAUTH_SCOPES`, `SLACK_OAUTH_TX_COOKIE_NAME`, `SLACK_NOTIFICATION_MAX_ATTEMPTS`, `SLACK_NOTIFICATION_RETRY_DELAY_MS`, `SLACK_WEBHOOK_TIMEOUT_MS` |
| **Bull Board Admin** | `BULL_BOARD_ENABLED`, `BULL_BOARD_READ_ONLY`, `ADMIN_ALLOWED_EMAILS` |

---

## 11. Database Migrations

Always use Prisma versioned migrations (`prisma/migrations/`)—never `prisma db push` in production.

```bash
# Generate Prisma Client
npm run prisma:generate

# Apply all migrations (dev & production)
npm run migrate:deploy

# Verify migration status
npm run migrate:status

# Create a new migration during schema development
npm run migrate:dev -- --name <migration_name>
```

Included migrations:
1. `20261125000000_init_multi_tenant_schema` — Core 12-entity multi-tenant schema, UTC timestamps, CHECK constraints, composite FKs, and indexes.
2. `20261125010000_add_user_sessions` — Revocable PostgreSQL user sessions.
3. `20261125020000_encrypt_sender_smtp_username` — Encrypts SMTP usernames alongside passwords.
4. `20261125030000_deduplicate_rate_limit_events` — Partial unique indexes guaranteeing at-most-once hourly quota events.
5. `20261125040000_slack_webhooks_and_notifications` — Encrypted Slack webhook storage & delivery status tracking on `rate_limit_events`.

---

## 12. API Documentation

All protected endpoints authenticate via the HttpOnly `zapmail_session` cookie, derive `tenantId` strictly from the server-side session (rejecting any client-supplied `tenantId` with `403`), and require `X-CSRF-Token` matching `zapmail_csrf` on `POST`/`PUT`/`PATCH`/`DELETE`.

| Category | Method & Path | Description |
| :--- | :--- | :--- |
| **Health** | `GET /health/live` | Process liveness probe |
| **Health** | `GET /health/ready`, `GET /api/v1/health` | Dependency readiness (PostgreSQL, Redis, Elasticsearch, Cloudinary) |
| **Auth** | `GET /api/v1/auth/google` | Start Google OAuth 2.0 / OIDC login |
| **Auth** | `GET /api/v1/auth/google/callback` | Verify state/nonce/PKCE, upsert User/Tenant/Membership, set HttpOnly cookies |
| **Auth** | `GET /api/v1/auth/me` | Current user, active tenant, memberships, and session expiry |
| **Auth** | `POST /api/v1/auth/logout` | Revoke session and clear cookies (CSRF-protected) |
| **Users** | `GET /api/v1/users/me` | Authoritative user profile & tenant memberships |
| **Senders** | `GET /api/v1/senders` | List tenant sender accounts (credentials never exposed) |
| **Senders** | `POST /api/v1/senders` | Validate SMTP, encrypt credentials, create sender (`OWNER`/`ADMIN`) |
| **Senders** | `GET /api/v1/senders/:id` | Get single sender account (`OWNER`/`ADMIN`/`MEMBER`) |
| **Senders** | `POST /api/v1/senders/:id/verify` | Re-validate SMTP connectivity (`OWNER`/`ADMIN`) |
| **Senders** | `PATCH /api/v1/senders/:id/status` | Activate (`ACTIVE`) or disconnect (`DISABLED`) sender (`OWNER`/`ADMIN`) |
| **Senders** | `DELETE /api/v1/senders/:id` | Delete unreferenced sender or safely disconnect referenced sender (`OWNER`/`ADMIN`) |
| **Attachments** | `POST /api/v1/attachments/upload` | Upload local files (photos/videos/PDFs/documents) to Cloudinary |
| **Attachments** | `DELETE /api/v1/attachments/:id` | Delete unattached Cloudinary asset |
| **Campaigns** | `POST /api/v1/campaigns/schedule` | Schedule multi-recipient campaign (`Idempotency-Key` required, HTTP `202`, supports JSON or `multipart/form-data`) |
| **Campaigns** | `GET /api/v1/campaigns` | Paginated tenant campaigns with live status counts |
| **Campaigns** | `GET /api/v1/campaigns/:id` | Campaign detail with attachments and paginated recipient statuses |
| **Emails** | `GET /api/v1/emails/scheduled` | Paginated scheduled/queued/sending emails (uses ES when `q`/`search` is provided) |
| **Emails** | `GET /api/v1/emails/sent` | Paginated sent/failed/delivery_unknown/cancelled emails |
| **Emails** | `GET /api/v1/emails/search?q=` | Tenant-isolated Elasticsearch search (recipient, subject, body, sender, status, date range, pagination, sorting) |
| **Emails** | `GET /api/v1/emails/:id` | Full authoritative email detail (sender, recipients, bodyHtml/bodyText, attachments, delivery attempts, Ethereal preview URL) |
| **Search** | `GET /api/v1/search/emails`, `POST /api/v1/search/reindex` | Search alias and tenant reindex trigger (`OWNER`/`ADMIN`) |
| **Slack** | `GET /api/v1/integrations/slack/connect` | Start Slack OAuth 2.0 (`incoming-webhook`) |
| **Slack** | `GET /api/v1/integrations/slack/callback` | Verify state, exchange code, encrypt webhook URL & tokens |
| **Slack** | `GET /api/v1/integrations/slack/status` | Connection status (never exposes webhook URL or tokens) |
| **Slack** | `DELETE /api/v1/integrations/slack/disconnect` | Revoke Slack token and scrub encrypted credentials |
| **Admin** | `GET /admin/queues` | Secured Bull Board live queue monitoring dashboard (`OWNER`/`ADMIN`) |

---

## 13. Worker Startup Instructions

Run the API and Worker processes separately:

```bash
# Development
npm run dev         # Terminal 1: Express API server (src/server.ts)
npm run dev:worker  # Terminal 2: OutboxPublisher + BullMQ Workers (src/worker.ts)

# Production
npm run build
npm run start       # API runtime (dist/server.js)
npm run worker      # Worker runtime (dist/worker.js)
```

Scale worker processes horizontally by starting additional `npm run worker` instances with distinct `WORKER_ID` values. Both `SIGINT` and `SIGTERM` trigger graceful shutdown, draining active SMTP/Slack/ES jobs before closing Redis and PostgreSQL connections.

---

## 14. Queue Dashboard Access

Bull Board is mounted at **`/admin/queues`** when `BULL_BOARD_ENABLED=true`:
- Displays waiting, active, delayed, completed, and failed jobs across `email-dispatch`, `slack-notifications`, and `search-indexing`.
- **Access Control**: Enforces `requireAuth` → `requireTenantAccess` → `requireAdminAccess` (`OWNER`/`ADMIN` role + optional `ADMIN_ALLOWED_EMAILS` allowlist). Unauthenticated requests receive `401`; `MEMBER` users receive `403`.
- **Payload Protection**: Job payloads contain IDs/timestamps only, and `sanitizeBullBoardData()` recursively redacts any sensitive key patterns before UI serialization.
- **Mutation Protection**: Administrative actions enforce same-origin validation, `BULL_BOARD_READ_ONLY` mode support, and structured audit logging.

---

## 15. Rate-Limiting Strategy

Rate limiting is enforced atomically across all workers via a Redis Lua script (`src/modules/rate-limit/lua/reserveEmailSlot.lua.ts`):
- **Quota Hierarchy**:
  - `effectiveSenderHourlyLimit = min(sender.hourlyLimit, MAX_EMAILS_PER_HOUR_PER_SENDER)`
  - `effectiveCampaignHourlyLimit = min(campaign.hourlyLimit, effectiveSenderHourlyLimit)`
  - `effectiveSpacingMs = max(MIN_DELAY_BETWEEN_SENDS_MS, sender.minDelayMs, campaign.delayBetweenEmailsMs)`
- **Concurrent Campaigns**: Multiple campaigns using the same sender share a single Redis sender counter, ensuring combined volume never exceeds the sender's overall hourly quota.
- **Server Time & Idempotency**: Uses authoritative Redis server `TIME` (immune to worker clock skew) and a per-sender `ZSET` keyed by `emailId` so retries never double-count quota.
- **Automatic Rescheduling**: When either spacing or hourly limits are reached, the worker never sleeps or fails the job—it updates `email_messages.scheduled_at` and calls BullMQ v5's `await job.moveToDelayed(retryAtMs, token)` followed by `throw new DelayedError()`, preserving order via monotonic pacing cursors (`defer_cursor_ms` / `deferred_seq`).
- **Deduplicated Alerts**: On the *first* hourly quota hit per sender per UTC hour, Lua sets `notified_window_ms` (backed by a PostgreSQL partial unique index) and writes one `RateLimitEvent` + durable Slack `OutboxEvent`.

---

## 16. Worker Concurrency Configuration

- `WORKER_CONCURRENCY`: Controls concurrent active email jobs per worker process (default `5`).
- `SEARCH_INDEX_CONCURRENCY`: Controls concurrent Elasticsearch bulk sync jobs (default `5`).
- `SenderTransportPool` caps pooled Nodemailer SMTP connections per sender (`maxConnections: 3`, `maxMessages: 100`) so high worker concurrency never floods Ethereal SMTP.
- Under 1,000+ simultaneous emails, concurrency remains strictly bounded while excess jobs are atomically deferred in `< 2ms` via Redis Lua + BullMQ delayed sets.

---

## 17. Restart Recovery Mechanism

Zero cron jobs are used. Recovery relies on three durable mechanisms:
1. **Transactional Outbox (`OutboxPublisher`)**: On startup and PostgreSQL/Redis reconnect, reclaims stale `PROCESSING` outbox events and drains all `PENDING` events (`CAMPAIGN_EMAILS_SCHEDULED`, `SLACK_RATE_LIMIT_NOTIFICATION`, `EMAIL_SEARCH_INDEX_SYNC`) using `FOR UPDATE SKIP LOCKED`.
2. **Missing Delayed-Job Reconciler (`reconcileMissingDelayedJobs`)**: Acquires a non-blocking PostgreSQL transaction advisory lock on worker boot and Redis reconnect, scans PostgreSQL `QUEUED` / stale `SCHEDULED` emails, verifies existence via `emailDispatchQueue.getJob(bullJobId)`, and re-enqueues any missing delayed job with its deterministic `bullJobId` and remaining delay.
3. **Stale `SENDING` Crash Reconciler (`reconcileStaleSendingEmails`)**: Transitions orphaned `SENDING` rows left by hard-killed workers into `DELIVERY_UNKNOWN` (and open `STARTED` attempts into `UNKNOWN`) so ambiguous sends are never blindly duplicated.

---

## 18. Idempotency Mechanism

1. **HTTP Scheduling (`POST /api/v1/campaigns/schedule`)**: Requires an `Idempotency-Key` header persisted in `idempotency_records` with a unique `(tenant_id, idempotency_key)` constraint and SHA-256 request hash verification. Replays return the original HTTP `202` payload with `X-Idempotent-Replayed: true`; mismatched payloads with the same key return `409 Conflict`.
2. **Recipient Deduplication**: `email_messages` enforces `UNIQUE (campaign_id, recipient_email_normalized)` plus a PostgreSQL `CHECK` constraint.
3. **Queue & Worker Idempotency**: Deterministic BullMQ IDs (`email-<uuid>`), atomic PostgreSQL CAS claim updates (`WHERE status IN ('scheduled', 'queued')`), strict `SENT`-skip checks, and Redis Lua per-`emailId` reservation deduplication prevent duplicate sends across retries and multiple workers.

---

## 19. Known SMTP Delivery Limitations

SMTP is not a two-phase commit protocol:
- If a network timeout or TCP reset occurs **during the SMTP `DATA` phase** without an explicit reply code, or if a worker process is hard-killed (`SIGKILL`/OOM) **after** the remote SMTP server accepts the message (`250 OK`) **before** PostgreSQL commits `status = 'sent'`, delivery cannot be proven or disproven automatically.
- To prevent duplicate emails to end recipients, ZapMail explicitly records these cases as **`delivery_unknown`** (with the open `email_attempts` row marked **`unknown`** and traceable `workerId`/`lockedAt`/error details) instead of blindly retrying. Operators can inspect the attempt log and Ethereal inbox before deciding whether to schedule a manual retry.

---

## 20. Testing Instructions

### Type Check, Production Build & Automated Unit/Contract Suite
```bash
cd backend
npm run typecheck
npm run build
npm test
```

Vitest test suites included under `tests/`:
- `health.test.ts` — Liveness, readiness, and 404 error contract
- `auth.test.ts` — Google OAuth callback validation, session auth, tenant spoofing rejection, CSRF logout
- `senders.test.ts` — Multi-sender CRUD, credential non-exposure, isolated `SenderTransportPool`
- `campaigns.test.ts` — Recipient normalization/deduplication, delay floor, `Idempotency-Key` enforcement & replay
- `outbox.test.ts` — Campaign, Slack, and Elasticsearch outbox publication & failure backoff
- `emailWorker.test.ts` — `queued -> sending -> sent`, idempotency, rate-limit `moveToDelayed`, transient 4xx retry, permanent `EAUTH`, `DATA` ambiguity & stalled crash `delivery_unknown`
- `rateLimiter.test.ts` — Quota hierarchy, concurrent campaign caps, idempotent reservations, 1,000+ simultaneous email burst & window rollover
- `slack.test.ts` — Slack OAuth connect/status/disconnect, verified webhook delivery, disconnected skip, revoked `403`, and `429 Retry-After`
- `search.test.ts` — ES tenant isolation, `_id = emailId` + `external_gte` versioning, and PostgreSQL fallback
- `dashboardAndAdmin.test.ts` — `/admin/queues` RBAC, Bull Board redaction, scheduled/sent/detail/campaign endpoints
- `reliabilityAudit.test.ts` — Future delay scheduling, restart missing-job reconciliation, and crash `delivery_unknown` recovery

### Live End-to-End Reliability Audit (Against Real Docker PostgreSQL, Redis, Elasticsearch & Ethereal)
Ensure Docker services are running (`docker compose up -d`) and migrations are applied (`npm run migrate:deploy`), then run:

```bash
npm run audit:live
```

This executes live checks against PostgreSQL, Redis, Elasticsearch, BullMQ, and Ethereal SMTP inside an isolated temporary tenant and cleans up all audit data on exit.
