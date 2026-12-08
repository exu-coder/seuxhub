import { Router } from 'express';
import { getDb, collection, saveDb } from '../lib/db.js';
import { optionalAuth } from '../lib/auth.js';
import { getAdminEmail, mailConfigured, sendAdminOtp } from '../lib/mailer.js';
import { createOtpForEmail, verifyOtpForEmail, verifyAdminSessionToken } from '../lib/adminOtp.js';

const router = Router();

function getBearer(req) {
  const header = req.headers.authorization || '';
  return header.startsWith('Bearer ') ? header.slice(7) : null;
}

function requireAdmin(req, res, next) {
  // 1) Admin OTP session token
  const token = getBearer(req);
  if (token) {
    const payload = verifyAdminSessionToken(token);
    if (payload && payload.email === getAdminEmail()) {
      req.admin = { via: 'otp', email: payload.email };
      return next();
    }
  }

  // 2) Optional legacy key (only if explicitly configured)
  const adminKey = process.env.ADMIN_KEY;
  const headerKey = req.headers['x-admin-key'];
  if (adminKey && headerKey && headerKey === adminKey) {
    req.admin = { via: 'key' };
    return next();
  }

  // 3) Supabase/local authenticated user with admin role
  const u = req.user;
  const isAdmin = u && (u.role === 'admin' || u?.supabase?.app_metadata?.role === 'admin');
  if (isAdmin) {
    req.admin = { via: 'token', userId: u.id };
    return next();
  }

  return res.status(401).json({ ok: false, error: 'ADMIN_AUTH_REQUIRED', message: 'Admin authentication required.' });
}

// ---------- Public admin auth endpoints ----------
router.post('/auth/request-otp', async (req, res, next) => {
  try {
    const adminEmail = getAdminEmail();
    // Only the fixed admin email is allowed. We ignore any email the client sends.
    if (!mailConfigured()) {
      return res.status(503).json({
        ok: false,
        error: 'MAIL_NOT_CONFIGURED',
        message: 'Email sending is not configured. Set GMAIL_USER and GMAIL_APP_PASSWORD in backend/.env.'
      });
    }
    const created = createOtpForEmail(adminEmail);
    if (!created.ok) {
      return res.status(429).json({ ok: false, error: created.error, message: created.message, waitSec: created.waitSec });
    }
    await sendAdminOtp({ to: adminEmail, code: created.code, expiresMinutes: created.expiresMinutes });
    // Mask email for UI
    const [name, domain] = adminEmail.split('@');
    const masked = (name.length <= 2 ? name[0] + '*' : name.slice(0, 2) + '*'.repeat(Math.min(name.length - 2, 5))) + '@' + domain;
    return res.json({ ok: true, data: { sent: true, email: masked, expiresMinutes: created.expiresMinutes } });
  } catch (err) {
    next(err);
  }
});

router.post('/auth/verify-otp', async (req, res, next) => {
  try {
    const adminEmail = getAdminEmail();
    const code = String(req.body?.code || '').trim();
    if (!code) return res.status(400).json({ ok: false, error: 'CODE_REQUIRED', message: 'Enter the OTP code.' });
    const result = verifyOtpForEmail(adminEmail, code);
    if (!result.ok) {
      return res.status(401).json({ ok: false, error: result.error, message: result.message });
    }
    return res.json({ ok: true, data: { token: result.token, email: result.email, role: 'admin' } });
  } catch (err) {
    next(err);
  }
});

router.get('/auth/me', optionalAuth, (req, res) => {
  const token = getBearer(req);
  if (token) {
    const payload = verifyAdminSessionToken(token);
    if (payload && payload.email === getAdminEmail()) {
      return res.json({ ok: true, data: { email: payload.email, role: 'admin', provider: 'admin-otp' } });
    }
  }
  return res.status(401).json({ ok: false, error: 'NOT_AUTHENTICATED' });
});

// ---------- Protected admin routes ----------
router.use(optionalAuth);
router.use(requireAdmin);

const SECRET_MASK = '__SECRET_REDACTED__';

function isMaskedSecret(v) {
  return v === SECRET_MASK;
}

function redactSecret(v) {
  return v ? SECRET_MASK : '';
}

function redactConfig(config = {}) {
  const cfg = JSON.parse(JSON.stringify(config || {}));
  if (cfg.payment?.nagorikpay) {
    cfg.payment.nagorikpay.apiKey = redactSecret(cfg.payment.nagorikpay.apiKey);
  }
  if (cfg.payment?.aamarpay) {
    cfg.payment.aamarpay.signatureKey = redactSecret(cfg.payment.aamarpay.signatureKey);
  }
  // Redact any other serviceRole-like secret if ever stored in config
  if (cfg.supabase) {
    if ('serviceRoleKey' in cfg.supabase) cfg.supabase.serviceRoleKey = redactSecret(cfg.supabase.serviceRoleKey);
    if ('service_role_key' in cfg.supabase) cfg.supabase.service_role_key = redactSecret(cfg.supabase.service_role_key);
  }
  return cfg;
}

function pickString(v, max = 200) {
  if (typeof v !== 'string') return undefined;
  return v.trim().slice(0, max);
}

function pickBool(v) {
  if (typeof v === 'boolean') return v;
  return undefined;
}

function pickNumber(v) {
  const n = Number(v);
  if (Number.isFinite(n)) return n;
  return undefined;
}

function mergeSecret(existingValue, incomingValue) {
  // Only update a secret field when a non-empty new value is provided and not a mask placeholder.
  if (typeof incomingValue !== 'string') return existingValue || '';
  const v = incomingValue.trim();
  if (!v || isMaskedSecret(v)) return existingValue || '';
  return v;
}

function mergeConfig(existing = {}, incoming = {}) {
  const out = { ...existing };
  const src = (incoming && typeof incoming === 'object' && !Array.isArray(incoming)) ? incoming : {};

  if ('appName' in src) { const v = pickString(src.appName, 100); if (v !== undefined) out.appName = v; }
  if ('version' in src) { const v = pickString(src.version, 50); if (v !== undefined) out.version = v; }

  if ('features' in src && src.features && typeof src.features === 'object' && !Array.isArray(src.features)) {
    const prev = (out.features && typeof out.features === 'object') ? out.features : {};
    const feat = { ...prev };
    for (const k of ['videoChat', 'randomMatch', 'gifts', 'payment']) {
      const b = pickBool(src.features[k]);
      if (b !== undefined) feat[k] = b;
    }
    out.features = feat;
  }

  if ('payment' in src && src.payment && typeof src.payment === 'object' && !Array.isArray(src.payment)) {
    const prev = (out.payment && typeof out.payment === 'object') ? out.payment : {};
    const p = { ...prev };
    const sp = src.payment;
    const enabled = pickBool(sp.enabled); if (enabled !== undefined) p.enabled = enabled;
    const provider = pickString(sp.provider, 50); if (provider !== undefined) p.provider = provider;
    const mode = pickString(sp.mode, 20); if (mode !== undefined && ['sandbox', 'live'].includes(mode)) p.mode = mode;
    const currency = pickString(sp.currency, 10); if (currency !== undefined) p.currency = currency.toUpperCase();
    const note = pickString(sp.note, 500); if (note !== undefined) p.note = note;

    if ('nagorikpay' in sp && sp.nagorikpay && typeof sp.nagorikpay === 'object' && !Array.isArray(sp.nagorikpay)) {
      const prevN = (p.nagorikpay && typeof p.nagorikpay === 'object') ? p.nagorikpay : {};
      const n = { ...prevN };
      const baseUrl = pickString(sp.nagorikpay.baseUrl, 500); if (baseUrl !== undefined) n.baseUrl = baseUrl;
      if ('apiKey' in sp.nagorikpay) n.apiKey = mergeSecret(prevN.apiKey, sp.nagorikpay.apiKey);
      p.nagorikpay = n;
    }

    if ('aamarpay' in sp && sp.aamarpay && typeof sp.aamarpay === 'object' && !Array.isArray(sp.aamarpay)) {
      const prevA = (p.aamarpay && typeof p.aamarpay === 'object') ? p.aamarpay : {};
      const a = { ...prevA };
      const storeId = pickString(sp.aamarpay.storeId, 200); if (storeId !== undefined) a.storeId = storeId;
      const sandboxUrl = pickString(sp.aamarpay.sandboxUrl, 500); if (sandboxUrl !== undefined) a.sandboxUrl = sandboxUrl;
      const liveUrl = pickString(sp.aamarpay.liveUrl, 500); if (liveUrl !== undefined) a.liveUrl = liveUrl;
      if ('signatureKey' in sp.aamarpay) a.signatureKey = mergeSecret(prevA.signatureKey, sp.aamarpay.signatureKey);
      p.aamarpay = a;
    }

    if ('manual' in sp && sp.manual && typeof sp.manual === 'object' && !Array.isArray(sp.manual)) {
      const prevM = (p.manual && typeof p.manual === 'object') ? p.manual : {};
      const m = { ...prevM };
      const paymentUrl = pickString(sp.manual.paymentUrl, 1000); if (paymentUrl !== undefined) m.paymentUrl = paymentUrl;
      const instructions = pickString(sp.manual.instructions, 2000); if (instructions !== undefined) m.instructions = instructions;
      p.manual = m;
    }

    out.payment = p;
  }

  if ('billing' in src && src.billing && typeof src.billing === 'object' && !Array.isArray(src.billing)) {
    const prev = (out.billing && typeof out.billing === 'object') ? out.billing : {};
    const b = { ...prev };
    const sb = src.billing;
    const ratePerMinute = pickNumber(sb.ratePerMinute); if (ratePerMinute !== undefined && ratePerMinute >= 0) b.ratePerMinute = ratePerMinute;
    const ratePerSecond = pickNumber(sb.ratePerSecond); if (ratePerSecond !== undefined && ratePerSecond >= 0) b.ratePerSecond = ratePerSecond;
    const unit = pickString(sb.unit, 100); if (unit !== undefined) b.unit = unit;
    const note = pickString(sb.note, 500); if (note !== undefined) b.note = note;
    out.billing = b;
  }

  if ('vipPass' in src && src.vipPass && typeof src.vipPass === 'object' && !Array.isArray(src.vipPass)) {
    const prev = (out.vipPass && typeof out.vipPass === 'object') ? out.vipPass : {};
    const v = { ...prev };
    const sv = src.vipPass;
    const name = pickString(sv.name, 100); if (name !== undefined) v.name = name;
    const price = pickNumber(sv.price); if (price !== undefined && price >= 0) v.price = price;
    const currency = pickString(sv.currency, 10); if (currency !== undefined) v.currency = currency.toUpperCase();
    const durationDays = pickNumber(sv.durationDays); if (durationDays !== undefined && durationDays > 0) v.durationDays = Math.floor(durationDays);
    const enabled = pickBool(sv.enabled); if (enabled !== undefined) v.enabled = enabled;
    if ('benefits' in sv) {
      if (Array.isArray(sv.benefits)) {
        v.benefits = sv.benefits.filter(x => typeof x === 'string').map(x => x.trim().slice(0, 200)).filter(Boolean).slice(0, 50);
      } else if (typeof sv.benefits === 'string') {
        v.benefits = sv.benefits.split('\n').map(x => x.trim().slice(0, 200)).filter(Boolean).slice(0, 50);
      }
    }
    out.vipPass = v;
  }

  if ('creatorProgram' in src && src.creatorProgram && typeof src.creatorProgram === 'object' && !Array.isArray(src.creatorProgram)) {
    const prev = (out.creatorProgram && typeof out.creatorProgram === 'object') ? out.creatorProgram : {};
    const c = { ...prev };
    const sc = src.creatorProgram;
    const enabled = pickBool(sc.enabled); if (enabled !== undefined) c.enabled = enabled;
    const onlyFemaleCreators = pickBool(sc.onlyFemaleCreators); if (onlyFemaleCreators !== undefined) c.onlyFemaleCreators = onlyFemaleCreators;
    const maleCallsFemaleOnly = pickBool(sc.maleCallsFemaleOnly); if (maleCallsFemaleOnly !== undefined) c.maleCallsFemaleOnly = maleCallsFemaleOnly;
    const creatorSharePercent = pickNumber(sc.creatorSharePercent); if (creatorSharePercent !== undefined && creatorSharePercent >= 0 && creatorSharePercent <= 100) c.creatorSharePercent = creatorSharePercent;
    const platformSharePercent = pickNumber(sc.platformSharePercent); if (platformSharePercent !== undefined && platformSharePercent >= 0 && platformSharePercent <= 100) c.platformSharePercent = platformSharePercent;
    const requirePhoto = pickBool(sc.requirePhoto); if (requirePhoto !== undefined) c.requirePhoto = requirePhoto;
    const requireVoice = pickBool(sc.requireVoice); if (requireVoice !== undefined) c.requireVoice = requireVoice;
    const note = pickString(sc.note, 500); if (note !== undefined) c.note = note;
    out.creatorProgram = c;
  }

  return out;
}

router.get('/stats', (_req, res) => {
  const db = getDb();
  const users = db.users || [];
  const messages = db.messages || [];
  const reports = db.reports || [];
  const transactions = db.transactions || [];
  const now = new Date();
  const dayAgo = new Date(now.getTime() - 24*60*60*1000).toISOString();
  res.json({
    ok: true,
    data: {
      totals: {
        users: users.length,
        messages: messages.length,
        reports: reports.length,
        openReports: reports.filter(r => r.status === 'open').length,
        transactions: transactions.length,
        orders: (db.paymentOrders || []).length,
        blockedPairs: (db.blocks || []).length,
        creatorApplications: (db.creatorApplications || []).length,
        creatorsPending: (db.creatorApplications || []).filter(a => a.status === 'pending').length,
        creatorsApproved: (db.creatorApplications || []).filter(a => a.status === 'approved').length,
        callSessions: (db.callSessions || []).length
      },
      recent: {
        newUsers24h: users.filter(u => u.createdAt >= dayAgo).length,
        messages24h: messages.filter(m => m.createdAt >= dayAgo).length
      },
      config: redactConfig(db.config)
    }
  });
});

router.get('/users', (req, res) => {
  const q = String(req.query.q || '').toLowerCase();
  const limit = Math.min(Number(req.query.limit) || 50, 200);
  let list = (collection('users').all() || []).map(({ passwordHash, ...u }) => u);
  if (q) list = list.filter(u => (u.name||'').toLowerCase().includes(q) || (u.email||'').toLowerCase().includes(q) || (u.id||'').toLowerCase().includes(q));
  list.sort((a,b) => (a.createdAt < b.createdAt ? 1 : -1));
  res.json({ ok: true, data: list.slice(0, limit), total: list.length });
});

router.patch('/users/:id', (req, res) => {
  const allowed = ['name','role','avatar','bio','tokens','banned'];
  const patch = {};
  for (const k of allowed) if (req.body?.[k] !== undefined) patch[k] = req.body[k];
  const updated = collection('users').update(u => u.id === req.params.id, patch);
  if (!updated) return res.status(404).json({ ok: false, error: 'User not found' });
  const { passwordHash, ...rest } = updated;
  res.json({ ok: true, data: rest });
});

router.delete('/users/:id', (req, res) => {
  const removed = collection('users').remove(u => u.id === req.params.id);
  res.json({ ok: true, data: { removed } });
});

router.get('/reports', (_req, res) => {
  const list = (collection('reports').all() || []).slice().sort((a,b)=> (a.createdAt < b.createdAt ? 1 : -1));
  res.json({ ok: true, data: list });
});

router.patch('/reports/:id', (req, res) => {
  const patch = {};
  if (req.body?.status) patch.status = req.body.status;
  if (req.body?.notes !== undefined) patch.notes = req.body.notes;
  const updated = collection('reports').update(r => r.id === req.params.id, patch);
  if (!updated) return res.status(404).json({ ok: false, error: 'Report not found' });
  res.json({ ok: true, data: updated });
});

router.get('/messages', (req, res) => {
  const limit = Math.min(Number(req.query.limit) || 100, 500);
  const list = (collection('messages').all() || []).slice().sort((a,b)=> (a.createdAt < b.createdAt ? 1 : -1)).slice(0, limit);
  res.json({ ok: true, data: list });
});

router.get('/transactions', (_req, res) => {
  const list = (collection('transactions').all() || []).slice().sort((a,b)=> (a.createdAt < b.createdAt ? 1 : -1));
  res.json({ ok: true, data: list });
});

router.get('/wallets', (_req, res) => {
  const users = (collection('users').all() || []).map(({ passwordHash, ...u }) => ({
    userId: u.id, name: u.name, email: u.email || null, tokens: Number(u.tokens || 0), role: u.role || 'user', updatedAt: u.updatedAt || u.createdAt || null
  })).sort((a,b)=> (Number(b.tokens)-Number(a.tokens)));
  const ledger = (collection('walletLedger').all() || []).slice().sort((a,b)=> (a.createdAt < b.createdAt ? 1 : -1)).slice(0, 200);
  res.json({ ok: true, data: { wallets: users, ledger } });
});

router.post('/wallets/adjust', (req, res) => {
  const { userId, amount, reason='admin_adjustment' } = req.body || {};
  const delta = Number(amount);
  if (!userId || !Number.isFinite(delta) || delta === 0) return res.status(400).json({ ok:false, error:'userId and non-zero amount required' });
  const user = collection('users').find(u => u.id === userId);
  if (!user) return res.status(404).json({ ok:false, error:'User not found' });
  const nextTokens = Number(user.tokens || 0) + delta;
  collection('users').update(u => u.id === userId, { tokens: nextTokens });
  const entry = {
    id: (globalThis.crypto?.randomUUID?.() || String(Date.now()) + Math.random().toString(16).slice(2)),
    userId, amount: delta, balanceAfter: nextTokens, reason: String(reason), createdAt: new Date().toISOString()
  };
  collection('walletLedger').insert(entry);
  collection('transactions').insert({ id: entry.id, userId, type: 'wallet_adjustment', amount: delta, currency: 'TOKENS', status: 'completed', createdAt: entry.createdAt, reason });
  res.json({ ok:true, data: entry });
});

router.get('/creators/applications', (req, res) => {
  const status = req.query.status;
  let list = collection('creatorApplications').all().slice().sort((a,b)=> (a.createdAt < b.createdAt ? 1 : -1));
  if (status) list = list.filter((a) => a.status === status);
  res.json({ ok: true, data: list });
});

router.get('/creators/applications/:id', (req, res) => {
  const item = collection('creatorApplications').find((a) => a.id === req.params.id);
  if (!item) return res.status(404).json({ ok: false, error: 'Application not found' });
  res.json({ ok: true, data: item });
});

router.post('/creators/applications/:id/review', (req, res) => {
  const { status, note } = req.body || {};
  if (!['approved', 'rejected', 'pending'].includes(status)) return res.status(400).json({ ok: false, error: 'status must be approved|rejected|pending' });
  const app = collection('creatorApplications').find((a) => a.id === req.params.id);
  if (!app) return res.status(404).json({ ok: false, error: 'Application not found' });
  const updated = collection('creatorApplications').update((a) => a.id === req.params.id, {
    status,
    reviewNote: note ? String(note).slice(0, 500) : null,
    reviewedBy: 'admin',
    reviewedAt: new Date().toISOString(),
  });
  // sync user flags
  if (updated?.userId) {
    const existingUser = collection('users').find((u)=>u.id===updated.userId);
    const patch = {
      creatorStatus: status,
      creatorVerified: status === 'approved',
      gender: 'female',
    };
    if (status === 'approved') patch.role = 'creator';
    else if (existingUser?.role === 'creator') patch.role = 'user';
    collection('users').update((u) => u.id === updated.userId, patch);
  }
  res.json({ ok: true, data: updated });
});

router.get('/creators/earnings', (_req, res) => {
  const list = collection('creatorEarnings').all().slice().sort((a,b)=> (a.createdAt < b.createdAt ? 1 : -1));
  const totals = list.reduce((acc, e) => {
    acc.tokensSpent += Number(e.tokensSpent || 0);
    acc.creatorTokens += Number(e.creatorTokens || 0);
    acc.platformTokens += Number(e.platformTokens || 0);
    return acc;
  }, { tokensSpent: 0, creatorTokens: 0, platformTokens: 0, count: list.length });
  res.json({ ok: true, data: { totals, items: list } });
});

router.get('/calls', (_req, res) => {
  const list = collection('callSessions').all().slice().sort((a,b)=> (a.startedAt < b.startedAt ? 1 : -1));
  res.json({ ok: true, data: list });
});

router.get('/withdrawals', (req, res) => {
  const status = req.query.status;
  let list = collection('withdrawalRequests').all().slice().sort((a,b)=> (a.createdAt < b.createdAt ? 1 : -1));
  if (status) list = list.filter(w => w.status === status);
  res.json({ ok:true, data:list });
});

router.post('/withdrawals/:id/review', (req, res) => {
  const { status, note } = req.body || {};
  if (!['approved','paid','rejected'].includes(status)) return res.status(400).json({ ok:false, error:'Invalid status' });
  const item = collection('withdrawalRequests').find(w => w.id === req.params.id);
  if (!item) return res.status(404).json({ ok:false, error:'Withdrawal not found' });

  const current = item.status || 'pending';
  const allowedTransitions = {
    pending: ['approved', 'paid', 'rejected'],
    approved: ['paid', 'rejected'],
    paid: [],
    rejected: [],
  };
  if (!(allowedTransitions[current] || []).includes(status)) {
    return res.status(400).json({
      ok: false,
      error: 'INVALID_TRANSITION',
      message: `Cannot change withdrawal from ${current} to ${status}.`
    });
  }

  // refund only on the single pending -> rejected transition (coins were reserved at request time)
  if (status === 'rejected' && current === 'pending' && !item.refunded) {
    const user = collection('users').find(u => u.id === item.userId);
    if (user) {
      const bal = Number(user.tokens || 0) + Number(item.coins || 0);
      collection('users').update(u=>u.id===user.id, { tokens: bal });
      collection('walletLedger').insert({ id:(globalThis.crypto?.randomUUID?.() || String(Date.now()) + Math.random().toString(16).slice(2)), userId:user.id, amount:Number(item.coins||0), balanceAfter: bal, reason:'withdraw_refund', createdAt:new Date().toISOString() });
      collection('transactions').insert({ id:(globalThis.crypto?.randomUUID?.() || String(Date.now()) + Math.random().toString(16).slice(2)), userId:user.id, type:'withdraw_refund', amount:Number(item.coins||0), currency:'TOKENS', status:'completed', createdAt:new Date().toISOString(), meta:{ withdrawalId:item.id } });
    }
  }

  const patch = { status, note: note ? String(note).slice(0,500) : null, reviewedAt: new Date().toISOString() };
  if (status === 'rejected' && current === 'pending') patch.refunded = true;
  const updated = collection('withdrawalRequests').update(w => w.id === req.params.id, patch);
  res.json({ ok:true, data:updated });
});

router.get('/vip-users', (_req, res) => {
  const now = Date.now();
  const subs = (collection('vipSubscriptions').all() || []).map(s => ({
    ...s,
    active: s.status === 'active' && (!s.expiresAt || new Date(s.expiresAt).getTime() > now)
  })).sort((a,b)=> (a.createdAt < b.createdAt ? 1 : -1));
  res.json({ ok:true, data: subs });
});

router.post('/vip-users', (req, res) => {
  const { userId, planName, price=0, currency='BDT', durationDays=30, status='active' } = req.body || {};
  if (!userId) return res.status(400).json({ ok:false, error:'userId required' });
  const user = collection('users').find(u => u.id === userId);
  if (!user) return res.status(404).json({ ok:false, error:'User not found' });
  const startedAt = new Date();
  const expiresAt = new Date(startedAt.getTime() + (Math.max(1, Number(durationDays)||30) * 24*60*60*1000));
  const sub = {
    id: (globalThis.crypto?.randomUUID?.() || String(Date.now()) + Math.random().toString(16).slice(2)),
    userId,
    userName: user.name || null,
    email: user.email || null,
    planName: planName || getDb().config?.vipPass?.name || 'VIP Pass',
    price: Number(price)||0,
    currency: String(currency||'BDT').toUpperCase(),
    durationDays: Math.max(1, Number(durationDays)||30),
    status: status === 'inactive' ? 'inactive' : 'active',
    startedAt: startedAt.toISOString(),
    expiresAt: expiresAt.toISOString(),
    createdAt: startedAt.toISOString()
  };
  collection('vipSubscriptions').insert(sub);
  res.status(201).json({ ok:true, data: sub });
});

router.patch('/vip-users/:id', (req, res) => {
  const allowed = ['status','planName','expiresAt','price','currency'];
  const patch = {};
  for (const k of allowed) if (req.body?.[k] !== undefined) patch[k] = req.body[k];
  const updated = collection('vipSubscriptions').update(s => s.id === req.params.id, patch);
  if (!updated) return res.status(404).json({ ok:false, error:'VIP subscription not found' });
  res.json({ ok:true, data: updated });
});

router.get('/orders', (_req, res) => {
  const list = (collection('paymentOrders').all() || []).slice().sort((a,b)=> (a.createdAt < b.createdAt ? 1 : -1));
  res.json({ ok: true, data: list });
});

router.patch('/orders/:id', (req, res) => {
  const allowed = ['status','note'];
  const patch = {};
  for (const k of allowed) if (req.body?.[k] !== undefined) patch[k] = req.body[k];
  const updated = collection('paymentOrders').update(o => o.id === req.params.id, patch);
  if (!updated) return res.status(404).json({ ok: false, error: 'Order not found' });
  res.json({ ok: true, data: updated });
});

router.get('/blocks', (_req, res) => {
  const list = (collection('blocks').all() || []).slice().sort((a,b)=> (a.createdAt < b.createdAt ? 1 : -1));
  res.json({ ok: true, data: list });
});

router.delete('/blocks/:id', (req, res) => {
  const removed = collection('blocks').remove(b => b.id === req.params.id);
  res.json({ ok: true, data: { removed } });
});

router.post('/users', (req, res) => {
  const { name, email, role='user', tokens=0 } = req.body || {};
  if (!name) return res.status(400).json({ ok:false, error:'name required' });
  const id = (globalThis.crypto?.randomUUID?.() || String(Date.now()) + Math.random().toString(16).slice(2));
  const user = { id, name: String(name), email: email || null, role, avatar: null, bio:'', tokens: Number(tokens)||0, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
  collection('users').insert(user);
  res.status(201).json({ ok:true, data:user });
});

// Top-up packages
router.get('/topups', (_req, res) => {
  const list = (collection('topupPackages').all() || []).slice().sort((a,b)=> (Number(a.sortOrder||0) - Number(b.sortOrder||0)) || String(a.createdAt).localeCompare(String(b.createdAt)));
  res.json({ ok:true, data:list });
});

router.post('/topups', (req, res) => {
  const { name, tokens, price, currency='BDT', bonus=0, active=true, sortOrder=0 } = req.body || {};
  if (!name || Number(price) <= 0) return res.status(400).json({ ok:false, error:'name and valid price required' });
  const item = {
    id: (globalThis.crypto?.randomUUID?.() || String(Date.now()) + Math.random().toString(16).slice(2)),
    name: String(name),
    tokens: Number(tokens) || 0,
    price: Number(price),
    currency: String(currency || 'BDT').toUpperCase(),
    bonus: Number(bonus) || 0,
    active: Boolean(active),
    sortOrder: Number(sortOrder) || 0,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };
  collection('topupPackages').insert(item);
  res.status(201).json({ ok:true, data:item });
});

router.patch('/topups/:id', (req, res) => {
  const allowed = ['name','tokens','price','currency','bonus','active','sortOrder'];
  const patch = {};
  for (const k of allowed) if (req.body?.[k] !== undefined) patch[k] = req.body[k];
  if (patch.currency) patch.currency = String(patch.currency).toUpperCase();
  const updated = collection('topupPackages').update(t => t.id === req.params.id, patch);
  if (!updated) return res.status(404).json({ ok:false, error:'Topup package not found' });
  res.json({ ok:true, data:updated });
});

router.delete('/topups/:id', (req, res) => {
  const removed = collection('topupPackages').remove(t => t.id === req.params.id);
  res.json({ ok:true, data:{ removed } });
});

router.get('/config', (_req, res) => {
  const db = getDb();
  res.json({ ok: true, data: redactConfig(db.config) });
});

router.patch('/config', (req, res) => {
  const db = getDb();
  const merged = mergeConfig(db.config || {}, req.body || {});
  merged.updatedAt = new Date().toISOString();
  db.config = merged;
  saveDb(db);
  res.json({ ok: true, data: redactConfig(db.config) });
});

export default router;
