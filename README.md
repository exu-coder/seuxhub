# Seuxhub

Seuxhub web project (frontend + admin panel + Node/Express backend).

## Structure

```text
.
├── frontend/          # Static frontend site (cloned/renamed Seuxhub pages, robots/sitemap/llms)
├── admin/             # Admin panel UI (static)
├── backend/           # Express API + serves frontend/admin
│   ├── src/
│   ├── .env.example
│   └── package.json
├── screenshots/       # Project screenshots
└── Dockerfile         # Fast container deploy
```

## Run locally

```bash
cd backend
cp .env.example .env
npm install --no-bin-links
npm start
```

- App: `http://localhost:3001/`
- Admin: `http://localhost:3001/admin`
- Health: `http://localhost:3001/api/health`

## Fast host (Docker)

```bash
docker build -t seuxhub .
docker run -p 3001:3001 --env-file backend/.env seuxhub
```

## Fast host (Node platform)

Use this as the start command on Render/Railway/VPS:

```bash
cd backend && npm install --no-bin-links && npm start
```

Set env vars from `backend/.env.example` (`JWT_SECRET`, `ADMIN_EMAIL`, Gmail OTP vars, Supabase/payment vars as needed).
