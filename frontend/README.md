# Zapmail Frontend

## Run the frontend with the Express backend

Use Node.js 20 or newer. Keep the frontend and backend environment files local;
do not commit credentials or overwrite an existing `.env`.

### 1. Start the supporting services

From the backend directory, start PostgreSQL, Redis, and Elasticsearch:

```bash
cd backend
docker compose up -d
docker compose ps
```

### 2. Configure backend and frontend URLs

Create `backend/.env` from `backend/.env.example` only if it does not already
exist. Set these values to the browser-visible origins used in your environment:

- `FRONTEND_URL`: frontend origin, such as `http://localhost:5173`.
- `CORS_ORIGINS`: comma-separated frontend origins, including the exact
  `FRONTEND_URL`.
- `GOOGLE_CALLBACK_URL`: backend origin plus
  `/api/v1/auth/google/callback`.
- `DATABASE_URL` and `REDIS_URL`: local PostgreSQL and Redis URLs.
- `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`: credentials for a Google OAuth
  Web application.

Set `frontend/.env` from `frontend/.env.example` if it is missing. In
development, the Vite server proxies `/api` requests to `http://127.0.0.1:4000`,
so the browser does not need to access the backend port directly. For
production, set `VITE_API_BASE_URL` to the backend origin without a trailing
slash.

Set `GOOGLE_CALLBACK_URL` to the frontend origin plus
`/api/v1/auth/google/callback` (for example,
`http://localhost:5173/api/v1/auth/google/callback`). This makes the OAuth
transaction and session cookies share the frontend host while Vite proxies the
callback to Express.

In Google Cloud Console, add the exact frontend origin as an authorized
JavaScript origin and the exact `GOOGLE_CALLBACK_URL` as an authorized redirect
URI. Restart the backend after changing its `.env`; restart Vite after changing
its `.env` because Vite reads these values at startup.

### 3. Install dependencies and apply database migrations

```bash
cd backend
npm ci
npm run migrate:deploy

cd ../frontend
npm ci
```

### 4. Run both applications

Open separate terminals:

```bash
# Terminal 1: from backend/
npm run dev
```

```bash
# Terminal 2: from frontend/
npm run dev
```

In Codespaces, forward port 5173 and open the frontend there. Port 4000 can stay
private because Vite proxies API requests from inside the Codespace. The backend
health check is available at `/health`.

The worker is not needed to sign in. To process scheduled email and background
jobs, start another backend terminal and run `npm run dev:worker`.

### 5. Verify Google sign-in

Click **Login with Google**. The frontend calls `GET /api/auth/google/url` on the
backend, then redirects to Google. Google returns to the configured callback,
which creates the session and redirects to `/dashboard`. The frontend checks
the session through `GET /api/auth/me`.

If sign-in fails, verify that the browser-visible frontend origin is included
exactly in `CORS_ORIGINS`, that `VITE_API_BASE_URL` points to the reachable
backend, and that Google Cloud's redirect URI exactly matches
`GOOGLE_CALLBACK_URL`. Email/password login is not implemented by the backend.

### 6. Add the Google account as an SMTP sender

Google sign-in identifies the user but does not grant Gmail sending access. In
the compose screen, choose **Add sender account**, then verify the signed-in
address with its Gmail app password. Enable 2-Step Verification and create an
app password in Google Account settings; do not enter the regular Google
password. Zapmail verifies the Gmail SMTP connection before adding the account,
and the backend stores the SMTP credentials encrypted.

In development, **Add demo sender** creates a clearly marked, non-sendable
account for UI testing. The demo endpoint still requires the signed-in tenant
session and CSRF token; the entered app password is not sent or stored.
