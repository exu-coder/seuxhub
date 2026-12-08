import { Router } from 'express';
import { collection, getDb } from '../lib/db.js';
import { authRequired } from '../lib/auth.js';

const router = Router();
const users = () => collection('users');
const calls = () => collection('callSessions');
const earnings = () => collection('creatorEarnings');
const txs = () => collection('transactions');
const ledger = () => collection('walletLedger');
const creatorApps = () => collection('creatorApplications');

const OPEN_STATUSES = ['ringing', 'active'];
const TERMINAL_STATUSES = ['ended', 'declined', 'cancelled'];

function newId() {
  return (globalThis.crypto?.randomUUID?.() || String(Date.now()) + Math.random().toString(16).slice(2));
}

function isApprovedCreator(userId) {
  return !!creatorApps().find((a) => a.userId === userId && a.status === 'approved');
}

function isFemaleGender(gender) {
  return ['female', 'woman', 'f'].includes(String(gender || '').trim().toLowerCase());
}

function getCreatorShareRate() {
  const pct = Number(getDb().config?.creatorProgram?.creatorSharePercent);
  return (Number.isFinite(pct) && pct >= 0 && pct <= 100 ? pct : 70) / 100;
}

function resolveRate(creatorApp, fallback) {
  const db = getDb();
  const rawRate = fallback ?? creatorApp?.callRatePerMinute ?? db.config?.billing?.ratePerMinute ?? 1;
  const fallbackRate = Number(db.config?.billing?.ratePerMinute ?? 1);
  return Number.isFinite(Number(rawRate)) && Number(rawRate) >= 0 ? Number(rawRate) : fallbackRate;
}

// Shared validation used by both /start (immediate call) and /invite (ringing call).
function validateCallRequest(req, creatorId) {
  if (!creatorId || typeof creatorId !== 'string') {
    return { error: { status: 400, body: { ok: false, error: 'creatorId required' } } };
  }
  const caller = users().find((u) => u.id === req.user.id);
  const creator = users().find((u) => u.id === creatorId);
  if (!caller || !creator) return { error: { status: 404, body: { ok: false, error: 'User not found' } } };
  if (caller.id === creatorId) return { error: { status: 400, body: { ok: false, error: 'Cannot call yourself' } } };

  const db = getDb();
  const program = db.config?.creatorProgram || {};
  const maleCallsFemaleOnly = program.maleCallsFemaleOnly !== false;

  // male calls female only (when enabled by config)
  if (maleCallsFemaleOnly && (isFemaleGender(caller.gender) || isApprovedCreator(caller.id))) {
    return {
      error: {
        status: 403,
        body: { ok: false, error: 'CALL_DIRECTION_NOT_ALLOWED', message: 'Creators/female users cannot call males. Wait for incoming calls.' },
      },
    };
  }
  const creatorApp = creatorApps().find((a) => a.userId === creatorId && a.status === 'approved');
  if (!creatorApp) {
    return { error: { status: 403, body: { ok: false, error: 'CREATOR_NOT_VERIFIED', message: 'Creator is not verified.' } } };
  }

  const rate = resolveRate(creatorApp);
  if (Number(caller.tokens || 0) < rate) {
    return { error: { status: 402, body: { ok: false, error: 'INSUFFICIENT_TOKENS', message: 'Not enough tokens to start call.' } } };
  }

  return { caller, creator, creatorApp, rate };
}

function findOpenSession(userId) {
  return calls()
    .filter((s) => OPEN_STATUSES.includes(s.status) && (s.callerId === userId || s.creatorId === userId))
    .sort((a, b) => ((a.createdAt || a.startedAt || '') < (b.createdAt || b.startedAt || '') ? 1 : -1))[0] || null;
}

/**
 * End an active session and bill it. Elapsed time is always derived from the
 * server-side startedAt, never from a client-supplied duration.
 * Only sessions currently in 'active' status are billed, which prevents
 * double-billing after the session has already been ended.
 */
export function billSession(session, { endedAt, reason = null } = {}) {
  if (!session) return null;
  // Re-read to make sure the session has not already been ended/billed.
  const current = calls().find((s) => s.id === session.id) || session;
  if (current.status !== 'active') return current;

  const now = endedAt || new Date().toISOString();
  const startedMs = new Date(current.startedAt).getTime();
  const endMs = new Date(now).getTime();
  const elapsed = Number.isFinite(startedMs) && Number.isFinite(endMs)
    ? Math.max(0, Math.floor((endMs - startedMs) / 1000))
    : 0;
  const billedMinutes = elapsed > 0 ? Math.ceil(elapsed / 60) : 0;

  const creatorApp = creatorApps().find((a) => a.userId === current.creatorId && a.status === 'approved');
  const rate = resolveRate(creatorApp, current.ratePerMinute);
  const shareRate = getCreatorShareRate();
  const tokensSpent = billedMinutes * rate;
  const creatorTokens = Math.floor(tokensSpent * shareRate);
  const platformTokens = tokensSpent - creatorTokens; // owner/platform gets remainder

  const caller = users().find((u) => u.id === current.callerId);
  const callerBalance = Number(caller?.tokens || 0);
  const actualSpent = Math.min(Math.max(0, callerBalance), tokensSpent); // don't go negative
  const actualCreatorTokens = Math.floor(actualSpent * shareRate);
  const actualPlatformTokens = actualSpent - actualCreatorTokens;

  if (caller && actualSpent > 0) {
    // Deduct caller
    users().update((u) => u.id === current.callerId, { tokens: callerBalance - actualSpent });
  }
  const creator = users().find((u) => u.id === current.creatorId);
  const creatorBalance = Number(creator?.tokens || 0) + actualCreatorTokens;
  if (creator && actualCreatorTokens > 0) {
    users().update((u) => u.id === current.creatorId, {
      tokens: creatorBalance,
      creatorEarningsTokens: Number(creator.creatorEarningsTokens || 0) + actualCreatorTokens,
    });
  }

  const ended = calls().update((s) => s.id === current.id, {
    status: 'ended',
    endedAt: now,
    durationSeconds: elapsed,
    billedMinutes,
    tokensSpent: actualSpent,
    creatorTokens: actualCreatorTokens,
    platformTokens: actualPlatformTokens,
    ...(reason ? { endReason: reason } : {}),
  });

  if (actualSpent > 0) {
    txs().insert({
      id: newId(), userId: current.callerId, type: 'call_charge', amount: -actualSpent, currency: 'TOKENS',
      status: 'completed', createdAt: now,
      meta: { sessionId: current.id, creatorId: current.creatorId, billedMinutes },
    });
    txs().insert({
      id: newId(), userId: current.creatorId, type: 'creator_earning', amount: actualCreatorTokens, currency: 'TOKENS',
      status: 'completed', createdAt: now,
      meta: { sessionId: current.id, callerId: current.callerId, billedMinutes, platformTokens: actualPlatformTokens },
    });
    ledger().insert({
      id: newId(), userId: current.callerId, amount: -actualSpent, balanceAfter: callerBalance - actualSpent,
      reason: 'call_charge', createdAt: now,
    });
    ledger().insert({
      id: newId(), userId: current.creatorId, amount: actualCreatorTokens, balanceAfter: creatorBalance,
      reason: `creator_earning_${Math.round(shareRate * 100)}pct`, createdAt: now,
    });
    earnings().insert({
      id: newId(), sessionId: current.id, creatorUserId: current.creatorId, callerUserId: current.callerId,
      billedMinutes, tokensSpent: actualSpent, creatorTokens: actualCreatorTokens, platformTokens: actualPlatformTokens,
      createdAt: now,
    });
  }

  return {
    ...(ended || current),
    durationSeconds: elapsed,
    billedMinutes,
    tokensSpent: actualSpent,
    creatorTokens: actualCreatorTokens,
    platformTokens: actualPlatformTokens,
  };
}

/**
 * Auto-end active calls whose caller can no longer pay for another minute.
 * Runs before every call/signaling request. billSession() is idempotent and
 * only bills sessions that are still 'active', so no double-billing occurs.
 */
export function reconcileSessions() {
  const now = new Date().toISOString();
  for (const session of calls().filter((s) => s.status === 'active')) {
    const rate = resolveRate(
      creatorApps().find((a) => a.userId === session.creatorId && a.status === 'approved'),
      session.ratePerMinute,
    );
    const caller = users().find((u) => u.id === session.callerId);
    const balance = Number(caller?.tokens || 0);
    // 0 balance, or not enough for one more minute of the current rate.
    if (!caller || balance <= 0 || balance < rate) {
      billSession(session, { endedAt: now, reason: 'insufficient_tokens' });
    }
  }
}

router.post('/start', authRequired, (req, res) => {
  reconcileSessions();
  const { creatorId } = req.body || {};
  const checked = validateCallRequest(req, creatorId);
  if (checked.error) return res.status(checked.error.status).json(checked.error.body);
  const { caller, creator, creatorApp, rate } = checked;

  const session = calls().insert({
    id: newId(),
    callerId: caller.id,
    creatorId,
    callerName: caller.name || caller.creatorName || null,
    creatorName: creator.creatorName || creatorApp?.name || creator.name || null,
    callerAvatar: caller.avatar || null,
    creatorAvatar: creator.avatar || creatorApp?.photoDataUrl || null,
    status: 'active',
    ratePerMinute: rate,
    createdAt: new Date().toISOString(),
    startedAt: new Date().toISOString(),
    endedAt: null,
    durationSeconds: 0,
    billedMinutes: 0,
    tokensSpent: 0,
    creatorTokens: 0,
    platformTokens: 0,
  });
  res.status(201).json({ ok: true, data: session });
});

// Create a ringing call session. The creator accepts/declines via /accept and /decline.
router.post('/invite', authRequired, (req, res) => {
  reconcileSessions();
  const { creatorId } = req.body || {};
  const checked = validateCallRequest(req, creatorId);
  if (checked.error) return res.status(checked.error.status).json(checked.error.body);
  const { caller, creator, creatorApp, rate } = checked;

  // A caller can only have one open session. End an active one (billing it) or
  // cancel a stale ringing one before creating the new invite.
  const existing = findOpenSession(req.user.id);
  if (existing) {
    const now = new Date().toISOString();
    if (existing.status === 'active' && existing.callerId === req.user.id) {
      billSession(existing, { endedAt: now });
    } else if (existing.status === 'ringing' && existing.callerId === req.user.id) {
      calls().update((s) => s.id === existing.id, { status: 'cancelled', endedAt: now });
    }
  }

  const now = new Date().toISOString();
  const session = calls().insert({
    id: newId(),
    callerId: caller.id,
    creatorId,
    callerName: caller.name || caller.creatorName || null,
    creatorName: creator.creatorName || creatorApp?.name || creator.name || null,
    callerAvatar: caller.avatar || null,
    creatorAvatar: creator.avatar || creatorApp?.photoDataUrl || null,
    status: 'ringing',
    ratePerMinute: rate,
    createdAt: now,
    startedAt: null,
    acceptedAt: null,
    endedAt: null,
    durationSeconds: 0,
    billedMinutes: 0,
    tokensSpent: 0,
    creatorTokens: 0,
    platformTokens: 0,
  });
  res.status(201).json({ ok: true, data: session });
});

router.post('/accept', authRequired, (req, res) => {
  reconcileSessions();
  const { sessionId } = req.body || {};
  if (!sessionId) return res.status(400).json({ ok: false, error: 'sessionId required' });
  const session = calls().find((s) => s.id === sessionId);
  if (!session) return res.status(404).json({ ok: false, error: 'Call session not found' });
  if (session.creatorId !== req.user.id) return res.status(403).json({ ok: false, error: 'Forbidden' });
  if (session.status !== 'ringing') {
    return res.status(409).json({ ok: false, error: 'SESSION_NOT_RINGING', message: `Session is ${session.status}.` });
  }
  const now = new Date().toISOString();
  const accepted = calls().update((s) => s.id === sessionId, {
    status: 'active', acceptedAt: now, startedAt: now,
  });
  res.json({ ok: true, data: accepted });
});

router.post('/decline', authRequired, (req, res) => {
  reconcileSessions();
  const { sessionId } = req.body || {};
  if (!sessionId) return res.status(400).json({ ok: false, error: 'sessionId required' });
  const session = calls().find((s) => s.id === sessionId);
  if (!session) return res.status(404).json({ ok: false, error: 'Call session not found' });
  if (session.creatorId !== req.user.id) return res.status(403).json({ ok: false, error: 'Forbidden' });
  if (session.status !== 'ringing') {
    return res.status(409).json({ ok: false, error: 'SESSION_NOT_RINGING', message: `Session is ${session.status}.` });
  }
  const now = new Date().toISOString();
  const declined = calls().update((s) => s.id === sessionId, { status: 'declined', endedAt: now });
  res.json({ ok: true, data: declined });
});

router.post('/cancel', authRequired, (req, res) => {
  reconcileSessions();
  const { sessionId } = req.body || {};
  if (!sessionId) return res.status(400).json({ ok: false, error: 'sessionId required' });
  const session = calls().find((s) => s.id === sessionId);
  if (!session) return res.status(404).json({ ok: false, error: 'Call session not found' });
  if (session.callerId !== req.user.id) return res.status(403).json({ ok: false, error: 'Forbidden' });
  if (session.status !== 'ringing') {
    return res.status(409).json({ ok: false, error: 'SESSION_NOT_RINGING', message: `Session is ${session.status}.` });
  }
  const now = new Date().toISOString();
  const cancelled = calls().update((s) => s.id === sessionId, { status: 'cancelled', endedAt: now });
  res.json({ ok: true, data: cancelled });
});

router.get('/active', authRequired, (req, res) => {
  reconcileSessions();
  const session = findOpenSession(req.user.id);
  res.json({ ok: true, data: session });
});

router.get('/session/:id', authRequired, (req, res) => {
  reconcileSessions();
  const session = calls().find((s) => s.id === req.params.id);
  if (!session) return res.status(404).json({ ok: false, error: 'Call session not found' });
  if (![session.callerId, session.creatorId].includes(req.user.id)) {
    return res.status(403).json({ ok: false, error: 'Forbidden' });
  }
  let elapsedSeconds = 0;
  if (session.status === 'active') {
    const startedMs = new Date(session.startedAt).getTime();
    if (Number.isFinite(startedMs)) elapsedSeconds = Math.max(0, Math.floor((Date.now() - startedMs) / 1000));
  }
  res.json({ ok: true, data: { ...session, elapsedSeconds } });
});

router.post('/end', authRequired, (req, res) => {
  reconcileSessions();
  const { sessionId } = req.body || {};
  if (!sessionId) return res.status(400).json({ ok: false, error: 'sessionId required' });
  const session = calls().find((s) => s.id === sessionId);
  if (!session) return res.status(404).json({ ok: false, error: 'Call session not found' });
  if (![session.callerId, session.creatorId].includes(req.user.id)) {
    return res.status(403).json({ ok: false, error: 'Forbidden' });
  }
  if (session.status === 'ended') return res.json({ ok: true, data: session, message: 'Session already ended' });
  if (TERMINAL_STATUSES.includes(session.status)) {
    return res.json({ ok: true, data: session, message: 'Session already closed' });
  }

  const now = new Date().toISOString();
  // A ringing invite that is ended before anyone accepts costs nothing.
  if (session.status === 'ringing') {
    const cancelled = calls().update((s) => s.id === sessionId, { status: 'cancelled', endedAt: now });
    return res.json({ ok: true, data: cancelled });
  }

  const billed = billSession(session, { endedAt: now });
  res.json({ ok: true, data: billed });
});

router.get('/history', authRequired, (req, res) => {
  reconcileSessions();
  const list = calls().all().filter((s) => s.callerId === req.user.id || s.creatorId === req.user.id).sort((a, b) => (a.startedAt < b.startedAt ? 1 : -1));
  res.json({ ok: true, data: list });
});

export default router;
