# seuxhub-backend

Minimal Node/Express backend for the frontendd Seuxhub frontend.

## What’s included
- Auth (Supabase Auth integrated, with local fallback): register/login/guest/logout/me (`/api/auth/*`)
- Users/profile (`/api/users/*`)
- Match/list (`/api/match/*`)
- Chat messages (`/api/chat/*`)
- Wallet/tokens balance + history (`/api/wallet/*`) — no real payments
- Reports/blocks (`/api/reports`, `/api/blocks`)
- Config/health (`/api/health`, `/api/v1?action=config`)
- Serves the frontendd static frontend from `../frontend` (SPA fallback)

## Supabase Auth
This backend supports Supabase Auth.

Set these in `.env`:
- `SUPABASE_URL`
- `SUPABASE_ANON_KEY` (publishable/anon key)
- `SUPABASE_SERVICE_ROLE_KEY` (server-only, optional; needed for admin endpoints)

Behavior:
- When Supabase env vars are set, `/api/auth/register`, `/api/auth/login`, `/api/auth/guest` use Supabase Auth.
- `POST /api/auth/guest` uses Supabase anonymous sign-in (enable it in Supabase Auth settings if you want guest auth via Supabase).
- Protected routes accept a Supabase access token via `Authorization: Bearer <token>` (validated with `supabase.auth.getUser()`), and fall back to local JWTs if Supabase is not configured.
- `GET /api/auth/config` reports the active auth provider.

**Security notes:** never expose `SUPABASE_SERVICE_ROLE_KEY` to browsers/client code. Use only on the server.

## Payment gateways
Admin can configure payment provider from the admin panel (Config → Payment gateway).

Supported providers:
- **NagorikPay** (`apiKey`, `baseUrl`) – creates payment via `POST /api/payment/create` (API-KEY header). Docs: https://nagorikpay.com/developers/docs
- **aamarPay** (`storeId`, `signatureKey`, sandbox/live URLs, mode) – creates payment via JSON checkout request. Docs: https://aamarpay.readme.io/reference/overview
- **Manual / External link** (`paymentUrl`, `instructions`)

Endpoints:
- `GET /api/payment/status` – public payment status/config (no secrets)
- `GET /api/payment/providers` – supported providers/fields
- `POST /api/payment/create` – create order + initiate gateway payment (auth required)
- `GET|POST /api/payment/callback/:provider` – gateway return callback
- `POST /api/payment/webhook/:provider` – webhook receiver
- `GET /api/payment/orders` – current user's orders (auth required)

Set `PUBLIC_BASE_URL` in `.env` when using real gateway callbacks/webhooks (public URL of your backend).

## Admin panel
- Web UI: `http://localhost:3001/admin` (served from `/admin`)
- API: `/api/admin/*` (protected)
- Auth: set `ADMIN_KEY` in `.env` and sign in with that key in the panel (sent as `x-admin-key` header).  
  Alternatively, an authenticated user with admin role (`role=admin` local, or Supabase `app_metadata.role=admin`) can access admin endpoints.

## Run
```bash
cd backend
cp .env.example .env
npm install --no-bin-links   # --no-bin-links needed on sdcard/FUSE filesystems
npm run dev   # or: npm start
```

Server defaults to `http://localhost:3001`. Admin panel: `http://localhost:3001/admin`.
