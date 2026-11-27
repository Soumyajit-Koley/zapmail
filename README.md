# ZapMail — Setup Guide
This will guide you how to setup and run the application.

## Table of contents

1. [Architecture](#1-architecture)
   - [Local service map](#local-service-map)
   - [Tech Stack](#tech-stack)
   - [Features Implemented](#features-implemented)
2. [Prerequisites](#2-prerequisites)
3. [Start PostgreSQL, Redis, and Elasticsearch](#3-start-postgresql-redis-and-elasticsearch)
4. [Configure the backend environment](#4-configure-the-backend-environment)
5. [Install backend dependencies](#5-install-backend-dependencies)
6. [Generate Prisma Client and apply migrations](#6-generate-prisma-client-and-apply-migrations)
7. [Start the backend API](#7-start-the-backend-api)
8. [Start the BullMQ worker](#8-start-the-bullmq-worker)
9. [Configure and start the frontend](#9-configure-and-start-the-frontend)
10. [Sign in and obtain the tenant ID](#10-sign-in-and-obtain-the-tenant-id)
11. [Add an SMTP sender](#11-add-an-smtp-sender)
12. [Open the BullMQ dashboard](#12-open-the-bullmq-dashboard)

---
## 1. Architecture

### Local service map

| Component | Local address / port | Purpose |
|---|---|---|
| Frontend (Vite) | `http://localhost:5173` | Browser application |
| Backend API | `http://localhost:4000` | REST API |
| PostgreSQL | `localhost:5432` | Relational database |
| Redis | `localhost:6379` | BullMQ and distributed rate limits |
| Elasticsearch | `http://localhost:9200` | Email search index |
| Bull Board | `http://localhost:4000/admin/queues` | Queue administration |

### Tech Stack

- **Frontend:** React, Vite
- **Backend:** Node.js, Express
- **Database:** PostgreSQL, Prisma
- **Queue:** Redis, BullMQ
- **Search:** Elasticsearch
- **Email:** Ethereal Email & Gmail SMTP
- **File Storage:** Cloudinary

### Features Implemented

#### Backend

- **Scheduler:** accepts email requests and creates delayed BullMQ jobs.
- **Persistence:** stores email/application data in PostgreSQL and queue data in Redis.
- **Rate limiting:** uses Redis for distributed rate limiting. Added an hourly limit and minimum delay between emails.
- **Concurrency:** a separate BullMQ worker processes jobs. Its controls how many jobs it can process in parallel.
- **Search and monitoring:** Elasticsearch supports email search; Bull Board shows queue job status.

#### Frontend

- Google login
- Email dashboard
- Compose and schedule emails
- Choose an email sender
- View email records and their statuses in tables
- Search email records

## 2. Prerequisites

Install:

- Node.js 20 or newer.
- npm 10 or newer.
- Docker Desktop or Docker Engine.
- Docker Compose v2.
- OpenSSL (for generating secrets).

Verify the tools:

```bash
node -v
npm -v
docker --version
docker compose version
openssl version
```


## 3. Start PostgreSQL, Redis, and Elasticsearch

Open a terminal in the backend directory:

```bash
cd backend/
```

Start the infrastructure services defined by the existing Compose file:

```bash
docker compose up -d
```

### Check status (Optional):
 Check Docker:
```bash
docker compose ps
```

Check PostgreSQL:

```bash
docker exec zapmail-postgres pg_isready -U zapmail -d zapmail
```

Expected output:

```text
accepting connections
```

Check Redis:

```bash
docker exec zapmail-redis redis-cli ping
```

Expected output:

```text
PONG
```

Check Elasticsearch:

```bash
curl -fsS "http://localhost:9200/_cluster/health?pretty"
```


## 4. Configure the backend environment

From `backend/`, create the environment file:

```bash
cp .env.example .env
```

Open it in your editor:

```bash
code .env
```

### Generate application secrets

Generate independent secrets. Run the command three times and use a different result for each variable:

```bash
openssl rand -hex 32
```

Set the generated values for:

```dotenv
JWT_ACCESS_SECRET=<first-generated-secret>
JWT_REFRESH_SECRET=<second-generated-secret>
CREDENTIALS_ENCRYPTION_KEY=<third-generated-secret>
```

### Cloudinary configuration

Create a Cloudinary account at <https://cloudinary.com/> and obtain the account credentials. Configure:

```dotenv
CLOUDINARY_CLOUD_NAME=<cloud-name>
CLOUDINARY_API_KEY=<api-key>
CLOUDINARY_API_SECRET=<api-secret>
CLOUDINARY_BASE_FOLDER=zapmail/attachments
MAX_ATTACHMENT_SIZE_MB=25
```

### Google OAuth configuration

1. Open <https://console.cloud.google.com/>.
2. Create or select a Google Cloud project.
3. Configure an OAuth Client ID for a Web application.
4. Add this authorized JavaScript origin:

   ```text
   http://localhost:5173
   ```

5. Add this authorized redirect URI:

   ```text
   http://localhost:5173/api/v1/auth/google/callback
   ```

6. Put the client credentials in the backend `.env`:

   ```dotenv
   GOOGLE_CLIENT_ID=<google-client-id>
   GOOGLE_CLIENT_SECRET=<google-client-secret>
   GOOGLE_CALLBACK_URL=http://localhost:5173/api/v1/auth/google/callback
   ```


### Slack OAuth configuration


1. Open <https://api.slack.com/apps>.
2. Create a Slack app or select an existing app.
3. Under **OAuth & Permissions**, add the local redirect URL:

   ```text
   http://localhost:4000/api/v1/integrations/slack/callback
   ```

4. Add the bot OAuth scope:

   ```text
   incoming-webhook
   ```

5. Install or reinstall the app to the test workspace so the requested scope is granted.
6. Copy the Slack Client ID and Client Secret into backend `.env`:

   ```dotenv
   SLACK_CLIENT_ID=<slack-client-id>
   SLACK_CLIENT_SECRET=<slack-client-secret>
   SLACK_REDIRECT_URI=http://localhost:4000/api/v1/integrations/slack/callback
   SLACK_OAUTH_SCOPES=incoming-webhook
   SLACK_OAUTH_TX_COOKIE_NAME=zapmail_slack_oauth_tx
   ```

7. After sign in to ZapMail, open **Integrations → Slack**.
8. Click **Connect Slack**, authorize the workspace, and confirm the connected status.


## 5. Install backend dependencies

From `backend/`:

```bash
npm install package.json
```
Or
```bash
npm ci
```
Use `npm ci` to install the versions pinned in `package-lock.json`.

## 6. Generate Prisma Client and apply migrations

Generate Prisma Client:

```bash
npm run prisma:generate
```

Apply the committed migration history:

```bash
npm run migrate:deploy
```

Check migration status:

```bash
npm run migrate:status
```

## 7. Start the backend API

```bash
npm run typecheck
npm run build
npm run dev
```

The API should listen on port 4000:

```text
http://localhost:4000
```

Keep this terminal running.

## 8. Start the BullMQ worker

Open a **second terminal** in `backend/`:

```bash
npm run dev:worker
```

Keep this process running separately from the API. 

## 9. Configure and start the frontend

Open a **third application terminal** from the project root:

```bash
cd frontend/
```

Create the frontend environment file:

```bash
cp .env.example .env
```

For local development, the API base URL should be:

```dotenv
VITE_API_BASE_URL=http://localhost:4000
```

Install frontend dependencies from `frontend/`:

```bash
npm install package.json
```
Or
```bash
npm ci
```
Use `npm ci` to install the versions pinned in `package-lock.json`.


Start Vite:

```bash
npm run typecheck
npm run build
npm run dev
```

Open:

<http://localhost:5173>

## 10. Sign in and obtain the tenant ID

1. Open <http://localhost:5173>.
2. Choose **Login with Google**.
3. Complete Google OAuth.

## 11. Add an SMTP sender

### Option A — Provision an Ethereal test sender

Open another terminal and from `backend/` run:

```bash
docker exec -it zapmail-postgres psql -U zapmail -d zapmail \
  -c "SELECT id, name FROM tenants;"
```

Copy the tenant UUID for the sender-provisioning command below. And replace `<YOUR_TENANT_UUID>` with the code

```bash
npm run sender:provision-ethereal -- \
  --tenant-id="<YOUR_TENANT_UUID>" \
  --display-name="Sales Outreach" \
  --hourly-limit=200 \
  --min-delay-ms=2000 \
  --default
```

### Option B — Add a Real Gmail SMTP Sender

You can connect your personal Gmail account to ZapMail using Google's **App Password**. 

#### Step 1 — Enable Google 2-Step Verification

#### Step 2 — Generate a Gmail App Password

After enabling 2-Step Verification:

1. Open the [Google App Passwords page](https://myaccount.google.com/apppasswords).
2. Sign in again if Google asks you to verify your identity.
3. Find the option to create a new App Password.
4. Enter the application name:
   ```text
   ZapMail SMTP
   ```
5. Click **Create** (or the displayed generation button).
6. Google will generate a 16-character App Password.
7. Copy the generated password immediately and store it securely.

#### Step 3 — Enter Gmail SMTP Configuration

Click on add sender account and fill it:

| Field               | Value                                               |
| ------------------- | --------------------------------------------------- |
| Display Name        | Your preferred sender name                          |
| Sender Email        | [your-email@gmail.com](mailto:your-email@gmail.com) |
| SMTP Username       | [your-email@gmail.com](mailto:your-email@gmail.com) |
| SMTP Password       | Your generated Google App Password                  |


#### Step 5 — Save and Use the Gmail Sender


## 12. Open the BullMQ dashboard

Open:

<http://localhost:4000/admin/queues>

