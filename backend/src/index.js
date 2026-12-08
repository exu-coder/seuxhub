import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';

import configRouter from './routes/config.js';
import authRouter from './routes/auth.js';
import usersRouter from './routes/users.js';
import matchRouter from './routes/match.js';
import chatRouter from './routes/chat.js';
import walletRouter from './routes/wallet.js';
import paymentRouter from './routes/payment.js';
import reportRouter from './routes/report.js';
import adminRouter from './routes/admin.js';
import creatorRouter from './routes/creator.js';
import callRouter from './routes/call.js';
import signalingRouter from './routes/signaling.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = Number(process.env.PORT || 3001);
const CORS_ORIGIN = process.env.CORS_ORIGIN || '*';

function buildCorsOptions(originSetting) {
  if (!originSetting || originSetting === '*') {
    // Safe default: do not reflect arbitrary origins with credentials.
    return { origin: '*', credentials: false };
  }
  const origins = originSetting.split(',').map((s) => s.trim()).filter(Boolean);
  if (origins.length === 0) return { origin: '*', credentials: false };
  // Explicit origins configured: allow credentials only for those origins.
  return { origin: origins.length === 1 ? origins[0] : origins, credentials: true };
}

app.use(cors(buildCorsOptions(CORS_ORIGIN)));
app.use(express.json({ limit: '9mb' }));

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, service: 'seuxhub-backend', ts: new Date().toISOString() });
});

// Action-style compatibility endpoint used by the cloned frontend bundle
app.use('/api', configRouter); // exposes /api/v1?action=...

// REST API
app.use('/api/config', configRouter);
app.use('/api/auth', authRouter);
app.use('/api/users', usersRouter);
app.use('/api/match', matchRouter);
app.use('/api/chat', chatRouter);
app.use('/api/wallet', walletRouter);
app.use('/api/payment', paymentRouter);
app.use('/api', reportRouter); // /api/reports, /api/blocks
app.use('/api/admin', adminRouter);
app.use('/api/creator', creatorRouter);
app.use('/api/call', callRouter);
app.use('/api/signaling', signalingRouter);

// Payment/webRTC stubs for known frontend paths (payment deferred)
app.all('/api/v2/transpond/webrtc', (_req, res) => {
  res.status(501).json({ ok: false, error: 'NOT_IMPLEMENTED', message: 'WebRTC transpond not implemented in this backend yet.' });
});
app.all('/api/v3/transpond/webrtc', (_req, res) => {
  res.status(501).json({ ok: false, error: 'NOT_IMPLEMENTED', message: 'WebRTC transpond not implemented in this backend yet.' });
});

// Serve admin panel
const adminDir = path.resolve(__dirname, '../../admin');
if (fs.existsSync(adminDir)) {
  app.use('/admin', express.static(adminDir));
  app.get('/admin/*', (_req, res) => res.sendFile(path.join(adminDir, 'index.html')));
}

// Serve frontend (static site)
const frontendDir = path.resolve(__dirname, '../../frontend');
if (fs.existsSync(frontendDir)) {
  app.use(express.static(frontendDir));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api') || req.path.startsWith('/admin')) return next();
    const indexPath = path.join(frontendDir, 'index.html');
    if (fs.existsSync(indexPath)) return res.sendFile(indexPath);
    return next();
  });
}

app.use((req, res) => {
  res.status(404).json({ ok: false, error: 'NOT_FOUND', path: req.path });
});

app.use((err, _req, res, _next) => {
  // Body-parser failures are client errors, not server faults.
  if (err && err.type === 'entity.too.large') {
    return res.status(413).json({ ok: false, error: 'PAYLOAD_TOO_LARGE', message: 'Request body is too large.' });
  }
  if (err && err.type === 'entity.parse.failed') {
    return res.status(400).json({ ok: false, error: 'INVALID_JSON', message: 'Request body contains invalid JSON.' });
  }
  if (err && err.type === 'request.size.invalid') {
    return res.status(400).json({ ok: false, error: 'INVALID_CONTENT_LENGTH', message: 'Invalid request body size.' });
  }
  console.error(err);
  res.status(500).json({ ok: false, error: 'INTERNAL_ERROR', message: err.message });
});

if (!process.env.VERCEL) {
  app.listen(PORT, () => {
    console.log(`seuxhub-backend listening on http://localhost:${PORT}`);
    if (fs.existsSync(adminDir)) console.log(`Admin panel: http://localhost:${PORT}/admin`);
    if (fs.existsSync(frontendDir)) console.log(`Serving frontend from ${frontendDir}`);
  });
}

export default app;
