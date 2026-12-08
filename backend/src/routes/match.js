import { Router } from 'express';
import { collection, getDb } from '../lib/db.js';
import { optionalAuth } from '../lib/auth.js';

const router = Router();
const users = () => collection('users');
const creatorApps = () => collection('creatorApplications');

function pub(u) {
  if (!u) return null;
  // Positive public projection. Never spread stored users into match responses:
  // legacy/fallback records may contain tokens, balances, private profile data, etc.
  return {
    id: u.id,
    name: u.name || u.creatorName || 'Creator',
    avatar: u.avatar || u.photoDataUrl || null,
    bio: u.bio || null,
    country: u.country || null,
    role: u.role || null,
    creatorVerified: Boolean(u.creatorVerified),
    creatorStatus: u.creatorStatus || null,
    callRatePerMinute: Number.isFinite(Number(u.callRatePerMinute)) ? Math.max(0, Number(u.callRatePerMinute)) : 0,
    chatPrice: Number.isFinite(Number(u.chatPrice)) ? Math.max(0, Number(u.chatPrice)) : 0,
    chatPricingEnabled: u.chatPricingEnabled === true || u.chatPricingEnabled === 'true',
    imagePrice: Number.isFinite(Number(u.imagePrice)) ? Math.max(0, Math.floor(Number(u.imagePrice))) : 0,
  };
}

function isVerifiedCreatorUserId(userId) {
  return !!creatorApps().find((a) => a.userId === userId && a.status === 'approved');
}

function isFemaleGender(gender) {
  return ['female', 'woman', 'f'].includes(String(gender || '').trim().toLowerCase());
}

function toBool(v, fallback) {
  if (v === true || v === 'true') return true;
  if (v === false || v === 'false') return false;
  if (v == null) return fallback;
  return undefined;
}

function verifiedCreators(excludeId = null) {
  const approved = creatorApps().all().filter((a) => a.status === 'approved');
  const billingRate = Number(getDb().config?.billing?.ratePerMinute);
  const effectiveFallbackRate = Number.isFinite(billingRate) && billingRate >= 0 ? billingRate : 1;
  return approved
    .filter((a) => a.userId !== excludeId)
    .map((a) => {
      const u = users().find((x) => x.id === a.userId) || {};
      const rawRate = a.callRatePerMinute;
      const hasRate = rawRate !== null && rawRate !== undefined && rawRate !== '';
      const parsedRate = hasRate ? Number(rawRate) : NaN;
      return {
        id: a.userId,
        name: a.name || u.name || 'Creator',
        avatar: a.photoDataUrl || u.avatar || null,
        bio: a.bio || u.bio || '',
        country: a.country || u.country || null,
        gender: 'female',
        role: 'creator',
        creatorVerified: true,
        creatorStatus: 'approved',
        callRatePerMinute: (hasRate && Number.isFinite(parsedRate) && parsedRate >= 0) ? parsedRate : effectiveFallbackRate,
        chatPrice: Number(a.chatPrice ?? 0),
        chatPricingEnabled: toBool(a.chatPricingEnabled, Number(a.chatPrice ?? 0) > 0) ?? false,
        imagePrice: Math.max(0, Math.floor(Number(a.imagePrice ?? 0))) || 0,
      };
    });
}

// GET /api/match/list - verified female creators only (male callers browse/call)
router.get('/list', optionalAuth, (req, res) => {
  const limit = Math.min(Number(req.query.limit) || 20, 100);
  const db = getDb();
  const program = db.config?.creatorProgram || {};
  const requesterId = req.user?.id || null;
  const requester = requesterId ? users().find((u) => u.id === requesterId) : null;

  // Female creators do not call males
  if (requester && (isFemaleGender(requester.gender) || isVerifiedCreatorUserId(requester.id))) {
    return res.json({ ok: true, data: [], total: 0, message: 'Creators receive calls from male users. Waiting mode only.' });
  }

  const list = verifiedCreators(requesterId);
  // If creator program disabled, fall back to old behavior
  if (!program.enabled) {
    const fallback = users().all().filter((u) => u.role === 'anchor' || u.role === 'host').slice(0, limit).map(pub);
    return res.json({ ok: true, data: fallback, total: fallback.length, mode: 'fallback' });
  }

  res.json({ ok: true, data: list.slice(0, limit), total: list.length, mode: 'creator-program' });
});

// GET /api/match/random - random verified female creator
router.get('/random', optionalAuth, (req, res) => {
  const db = getDb();
  const program = db.config?.creatorProgram || {};
  const requesterId = req.user?.id || null;
  const requester = requesterId ? users().find((u) => u.id === requesterId) : null;

  if (requester && (isFemaleGender(requester.gender) || isVerifiedCreatorUserId(requester.id))) {
    return res.json({ ok: true, data: null, message: 'Creators cannot start random calls to males. Please wait for incoming calls.' });
  }

  let pool = verifiedCreators(requesterId);
  if (!program.enabled) {
    pool = users().all().filter((u) => u.id !== requesterId).map(pub);
  }
  if (pool.length === 0) return res.json({ ok: true, data: null, message: 'No verified female creators available right now.' });
  const pick = pool[Math.floor(Math.random() * pool.length)];
  res.json({ ok: true, data: pick, mode: program.enabled ? 'creator-program' : 'fallback' });
});

export default router;
