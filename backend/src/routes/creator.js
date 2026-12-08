import { Router } from 'express';
import { collection, getDb } from '../lib/db.js';
import { authRequired, optionalAuth } from '../lib/auth.js';

const router = Router();
const users = () => collection('users');
const apps = () => collection('creatorApplications');
const earnings = () => collection('creatorEarnings');
const withdrawals = () => collection('withdrawalRequests');
const ledger = () => collection('walletLedger');
const txs = () => collection('transactions');

const MIN_WITHDRAW_COINS = 50;
const WITHDRAW_METHODS = ['bkash','nagad','rocket'];
const MAX_PRICE = 1000000;
const MAX_MEDIA_CHARS = 8 * 1024 * 1024;
const PHOTO_DATA_URL_RE = /^data:(image\/(png|jpeg|jpg|webp));base64,[A-Za-z0-9+/=]+$/;
const VOICE_DATA_URL_RE = /^data:(audio\/(webm|ogg|mpeg|wav|mp4));base64,[A-Za-z0-9+/=]+$/;

function normalizeMoney(v, fallback = 0) {
  if (v === null || v === undefined || v === '') return fallback;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) return fallback;
  const rounded = Math.round(n * 100) / 100;
  if (!Number.isFinite(rounded) || rounded > MAX_PRICE) return fallback;
  return rounded;
}

function safeRate(v, fallback) {
  const safeFallback = (fallback === null || fallback === undefined || fallback === '') ? null : normalizeMoney(fallback, null);
  return normalizeMoney(v, safeFallback);
}

function toBool(v, fallback) {
  if (v === true || v === 'true') return true;
  if (v === false || v === 'false') return false;
  if (v == null) return fallback;
  return undefined;
}

function isFemaleGender(gender) {
  const g = String(gender || '').trim().toLowerCase();
  return ['female', 'woman', 'f'].includes(g);
}

function isValidDataUrl(v, regex) {
  return typeof v === 'string' && v.length > 0 && v.length <= MAX_MEDIA_CHARS && regex.test(v);
}

function normalizePricingFields(source = {}, existing = {}) {
  const hasCallRate = Object.prototype.hasOwnProperty.call(source, 'callRatePerMinute');
  const hasChatPrice = Object.prototype.hasOwnProperty.call(source, 'chatPrice');
  const hasChatEnabled = Object.prototype.hasOwnProperty.call(source, 'chatPricingEnabled');
  const hasImagePrice = Object.prototype.hasOwnProperty.call(source, 'imagePrice');

  const callRatePerMinute = hasCallRate
    ? ((source.callRatePerMinute === null || source.callRatePerMinute === '') ? null : safeRate(source.callRatePerMinute, existing.callRatePerMinute ?? null))
    : safeRate(existing.callRatePerMinute ?? null, null);
  const chatPrice = hasChatPrice
    ? normalizeMoney(source.chatPrice, 0)
    : normalizeMoney(existing.chatPrice ?? 0, 0);
  const chatPricingEnabled = hasChatEnabled
    ? (toBool(source.chatPricingEnabled, undefined) ?? false)
    : (toBool(existing.chatPricingEnabled, chatPrice > 0) ?? (chatPrice > 0));
  const imagePriceRaw = hasImagePrice
    ? source.imagePrice
    : (existing.imagePrice ?? 0);
  let imagePrice = 0;
  if (imagePriceRaw !== '' && imagePriceRaw !== null && imagePriceRaw !== undefined) {
    const rawNumber = Number(imagePriceRaw);
    if (Number.isFinite(rawNumber) && rawNumber > 0) {
      // Positive out-of-range values clamp to MAX_PRICE; invalid/negative values become free.
      imagePrice = Math.min(MAX_PRICE, Math.floor(rawNumber));
    }
  }

  return { callRatePerMinute, chatPrice, chatPricingEnabled, imagePrice };
}

function pubCreatorApp(a) {
  if (!a) return null;
  return a;
}

function ensureFemale(user) {
  return isFemaleGender(user?.gender);
}

// Apply / update creator application (female only)
router.post('/apply', authRequired, (req, res) => {
  const user = users().find((u) => u.id === req.user.id);
  if (!user) return res.status(404).json({ ok: false, error: 'User not found' });

  const { displayName, age, country, bio, photoDataUrl, voiceDataUrl } = req.body || {};
  let normalizedAge = null;
  if (age !== undefined && age !== null && age !== '') {
    normalizedAge = Number(age);
    if (!Number.isFinite(normalizedAge)) {
      return res.status(400).json({ ok: false, error: 'INVALID_AGE', message: 'Age must be a valid number.' });
    }
  }
  const program = getDb().config?.creatorProgram || {};
  const onlyFemaleCreators = program.onlyFemaleCreators !== false;
  // Authorization must use the stored account gender, never the request body.
  if (onlyFemaleCreators && !isFemaleGender(user.gender)) {
    return res.status(403).json({ ok: false, error: 'ONLY_FEMALE_CREATORS', message: 'Only female users can apply for creator program.' });
  }
  const userGender = String(user.gender || '').trim().toLowerCase();
  const storedGender = isFemaleGender(userGender) ? 'female' : (userGender || null);

  const existing = apps().find((a) => a.userId === user.id && ['pending', 'approved'].includes(a.status));

  if (program.requirePhoto !== false && (!photoDataUrl || typeof photoDataUrl !== 'string')) {
    return res.status(400).json({ ok: false, error: 'PHOTO_REQUIRED', message: 'Photo is required for verification.' });
  }
  if (photoDataUrl && !isValidDataUrl(photoDataUrl, PHOTO_DATA_URL_RE)) {
    return res.status(400).json({ ok: false, error: 'INVALID_PHOTO', message: 'Photo must be a base64 data URL (png/jpeg/webp) under 8MB.' });
  }
  if (program.requireVoice !== false && (!voiceDataUrl || typeof voiceDataUrl !== 'string')) {
    return res.status(400).json({ ok: false, error: 'VOICE_REQUIRED', message: 'Voice recording is required for verification.' });
  }
  if (voiceDataUrl && !isValidDataUrl(voiceDataUrl, VOICE_DATA_URL_RE)) {
    return res.status(400).json({ ok: false, error: 'INVALID_VOICE', message: 'Voice must be a base64 data URL (webm/ogg/mpeg/wav/mp4) under 8MB.' });
  }

  const nextPhoto = (photoDataUrl && String(photoDataUrl)) || existing?.photoDataUrl || null;
  const nextVoice = (voiceDataUrl && String(voiceDataUrl)) || existing?.voiceDataUrl || null;

  // store gender on user
  users().update((u) => u.id === user.id, { gender: storedGender, role: user.role === 'admin' ? 'admin' : (user.role || 'user') });

  const pricing = normalizePricingFields(req.body || {}, existing || {});
  const payload = {
    userId: user.id,
    email: user.email || null,
    name: String(displayName || user.name || '').trim() || 'Creator',
    age: normalizedAge,
    country: String(country || user.country || '').trim() || null,
    bio: String(bio || user.bio || '').trim().slice(0, 500) || null,
    gender: storedGender,
    photoDataUrl: nextPhoto,
    voiceDataUrl: nextVoice,
    callRatePerMinute: pricing.callRatePerMinute,
    chatPrice: pricing.chatPrice,
    chatPricingEnabled: pricing.chatPricingEnabled,
    imagePrice: pricing.imagePrice,
    status: existing?.status === 'approved' ? 'approved' : 'pending',
    reviewNote: existing?.status === 'approved' ? (existing.reviewNote || null) : null,
    reviewedBy: existing?.status === 'approved' ? (existing.reviewedBy || null) : null,
    reviewedAt: existing?.status === 'approved' ? (existing.reviewedAt || null) : null,
    updatedAt: new Date().toISOString(),
  };

  let saved;
  if (existing) {
    // if already approved keep approved but update profile media; if pending update pending
    if (existing.status === 'approved') {
      saved = apps().update((a) => a.id === existing.id, { ...payload, status: 'approved' });
    } else {
      saved = apps().update((a) => a.id === existing.id, { ...payload, status: 'pending', reviewNote: null, reviewedBy: null, reviewedAt: null });
    }
  } else {
    saved = apps().insert({
      id: (globalThis.crypto?.randomUUID?.() || String(Date.now()) + Math.random().toString(16).slice(2)),
      createdAt: new Date().toISOString(),
      ...payload,
      status: 'pending',
    });
  }

  // mark user as creator applicant
  users().update((u) => u.id === user.id, {
    creatorStatus: saved.status,
    creatorAppliedAt: existing?.createdAt || saved.createdAt,
    creatorName: payload.name,
    avatar: payload.photoDataUrl || user.avatar || null,
    bio: payload.bio,
    country: payload.country,
  });

  res.status(existing ? 200 : 201).json({ ok: true, data: saved, message: saved.status === 'approved' ? 'Creator profile updated.' : 'Application submitted. Waiting for admin verification.' });
});

// Update creator profile/pricing without forcing re-verification
router.patch('/profile', authRequired, (req, res) => {
  const user = users().find((u) => u.id === req.user.id);
  if (!user) return res.status(404).json({ ok: false, error: 'User not found' });

  const existing = apps().filter((a) => a.userId === req.user.id).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))[0] || null;
  if (!existing) {
    return res.status(404).json({ ok: false, error: 'CREATOR_APPLICATION_NOT_FOUND', message: 'No creator application found. Apply first.' });
  }

  const body = req.body || {};
  const hasAge = Object.prototype.hasOwnProperty.call(body, 'age');
  let nextAge = existing.age ?? null;
  if (hasAge) {
    if (body.age === '' || body.age === null || body.age === undefined) {
      nextAge = null;
    } else {
      const parsedAge = Number(body.age);
      if (!Number.isFinite(parsedAge)) {
        return res.status(400).json({ ok: false, error: 'INVALID_AGE', message: 'Age must be a valid number.' });
      }
      nextAge = parsedAge;
    }
  }
  const pricing = normalizePricingFields(body, existing);
  const nextName = Object.prototype.hasOwnProperty.call(body, 'displayName') ? String(body.displayName || '').trim() : (existing.name || user.name || 'Creator');
  const nextBio = Object.prototype.hasOwnProperty.call(body, 'bio') ? (String(body.bio || '').trim().slice(0, 500) || null) : (existing.bio ?? null);
  const nextCountry = Object.prototype.hasOwnProperty.call(body, 'country') ? (String(body.country || '').trim() || null) : (existing.country ?? null);
  if (Object.prototype.hasOwnProperty.call(body, 'photoDataUrl') && body.photoDataUrl && !isValidDataUrl(body.photoDataUrl, PHOTO_DATA_URL_RE)) {
    return res.status(400).json({ ok: false, error: 'INVALID_PHOTO', message: 'Photo must be a base64 data URL (png/jpeg/webp) under 8MB.' });
  }
  if (Object.prototype.hasOwnProperty.call(body, 'voiceDataUrl') && body.voiceDataUrl && !isValidDataUrl(body.voiceDataUrl, VOICE_DATA_URL_RE)) {
    return res.status(400).json({ ok: false, error: 'INVALID_VOICE', message: 'Voice must be a base64 data URL (webm/ogg/mpeg/wav/mp4) under 8MB.' });
  }
  const nextAvatar = Object.prototype.hasOwnProperty.call(body, 'photoDataUrl') && typeof body.photoDataUrl === 'string' && body.photoDataUrl
    ? String(body.photoDataUrl)
    : (existing.photoDataUrl || null);
  const nextVoice = Object.prototype.hasOwnProperty.call(body, 'voiceDataUrl') && typeof body.voiceDataUrl === 'string' && body.voiceDataUrl
    ? String(body.voiceDataUrl)
    : (existing.voiceDataUrl || null);

  const patch = {
    name: nextName || 'Creator',
    age: nextAge,
    bio: nextBio,
    country: nextCountry,
    photoDataUrl: nextAvatar,
    voiceDataUrl: nextVoice,
    callRatePerMinute: pricing.callRatePerMinute,
    chatPrice: pricing.chatPrice,
    chatPricingEnabled: pricing.chatPricingEnabled,
    imagePrice: pricing.imagePrice,
    updatedAt: new Date().toISOString(),
  };

  // Keep status as-is (do not force back to pending). If previously rejected, keep rejected.
  const saved = apps().update((a) => a.id === existing.id, patch);

  users().update((u) => u.id === user.id, {
    name: patch.name || user.name,
    creatorName: patch.name || user.creatorName,
    bio: patch.bio,
    country: patch.country,
    avatar: patch.photoDataUrl || user.avatar || null,
    creatorStatus: saved?.status || existing.status,
  });

  res.json({ ok: true, data: saved, message: 'Creator profile/pricing updated.' });
});

// Earnings summary
router.get('/earnings', authRequired, (req, res) => {
  const user = users().find((u) => u.id === req.user.id);
  if (!user) return res.status(404).json({ ok: false, error: 'User not found' });
  const myEarnings = earnings().filter((e) => e.creatorUserId === req.user.id);
  const totalEarned = myEarnings.reduce((s, e) => s + Number(e.creatorTokens || 0), 0);
  const myWithdrawals = withdrawals().filter((w) => w.userId === req.user.id);
  const withdrawn = myWithdrawals.filter((w) => ['approved','paid'].includes(w.status)).reduce((s,w)=>s+Number(w.coins||0),0);
  const pending = myWithdrawals.filter((w) => w.status === 'pending').reduce((s,w)=>s+Number(w.coins||0),0);
  res.json({ ok:true, data:{
    balance: Number(user.tokens || 0),
    totalEarned,
    withdrawn,
    pending,
    available: Number(user.tokens || 0),
    minWithdrawCoins: MIN_WITHDRAW_COINS,
    methods: WITHDRAW_METHODS,
    currency: 'BDT',
  }});
});

// Withdrawal requests (my)
router.get('/withdrawals', authRequired, (req, res) => {
  const list = withdrawals().filter((w) => w.userId === req.user.id).sort((a,b)=> (a.createdAt < b.createdAt ? 1 : -1));
  res.json({ ok:true, data:list });
});

// Request withdrawal / redeem coins to money
router.post('/withdrawals', authRequired, (req, res) => {
  const user = users().find((u) => u.id === req.user.id);
  if (!user) return res.status(404).json({ ok: false, error: 'User not found' });
  const app = apps().find((a) => a.userId === req.user.id && a.status === 'approved');
  if (!app) return res.status(403).json({ ok:false, error:'CREATOR_NOT_VERIFIED', message:'Only verified creators can withdraw.' });

  const { coins, method, accountNumber, accountName } = req.body || {};
  const amountCoins = Math.floor(Number(coins));
  const m = String(method || '').toLowerCase().trim();
  if (!Number.isFinite(amountCoins) || amountCoins < MIN_WITHDRAW_COINS) {
    return res.status(400).json({ ok:false, error:'MIN_WITHDRAW', message:`Minimum withdraw is ${MIN_WITHDRAW_COINS} coins.` });
  }
  if (!WITHDRAW_METHODS.includes(m)) {
    return res.status(400).json({ ok:false, error:'INVALID_METHOD', message:'Method must be bkash, nagad, or rocket.' });
  }
  const acct = String(accountNumber || '').trim();
  if (!acct || acct.length < 8) return res.status(400).json({ ok:false, error:'INVALID_ACCOUNT', message:'Valid account number is required.' });

  const balance = Number(user.tokens || 0);
  if (balance < amountCoins) return res.status(400).json({ ok:false, error:'INSUFFICIENT_COINS', message:'Not enough coins.' });

  // deduct/reserve coins immediately
  const nextBalance = balance - amountCoins;
  users().update((u)=>u.id===user.id, { tokens: nextBalance });
  const now = new Date().toISOString();
  const reqItem = withdrawals().insert({
    id: (globalThis.crypto?.randomUUID?.() || String(Date.now()) + Math.random().toString(16).slice(2)),
    userId: user.id,
    creatorName: app.name || user.name || null,
    email: user.email || null,
    coins: amountCoins,
    moneyAmount: amountCoins, // 1 coin = 1 BDT by default (admin can adjust policy)
    currency: 'BDT',
    method: m,
    accountNumber: acct,
    accountName: String(accountName || '').trim() || null,
    status: 'pending', // pending|approved|paid|rejected
    note: null,
    createdAt: now,
    updatedAt: now,
  });
  ledger().insert({ id:(globalThis.crypto?.randomUUID?.() || String(Date.now()) + Math.random().toString(16).slice(2)), userId:user.id, amount:-amountCoins, balanceAfter: nextBalance, reason:'withdraw_request', createdAt: now });
  txs().insert({ id:(globalThis.crypto?.randomUUID?.() || String(Date.now()) + Math.random().toString(16).slice(2)), userId:user.id, type:'withdraw_request', amount:-amountCoins, currency:'TOKENS', status:'pending', createdAt: now, meta:{ method:m, accountNumber:acct, withdrawalId:reqItem.id } });
  res.status(201).json({ ok:true, data:reqItem, message:'Withdraw request submitted. Admin will send money after review.' });
});

// My creator status
router.get('/me', authRequired, (req, res) => {
  const user = users().find((u) => u.id === req.user.id);
  if (!user) return res.status(404).json({ ok: false, error: 'User not found' });
  const application = apps().filter((a) => a.userId === req.user.id).sort((a,b)=> (a.createdAt < b.createdAt ? 1 : -1))[0] || null;
  const myEarnings = earnings().filter((e) => e.creatorUserId === req.user.id);
  const totalTokens = myEarnings.reduce((s, e) => s + Number(e.creatorTokens || 0), 0);
  const pricing = {
    callRatePerMinute: application?.callRatePerMinute ?? null,
    chatPrice: Number(application?.chatPrice ?? 0),
    chatPricingEnabled: toBool(application?.chatPricingEnabled, Number(application?.chatPrice ?? 0) > 0) ?? false,
    imagePrice: Math.max(0, Math.floor(Number(application?.imagePrice ?? 0))) || 0,
  };
  res.json({
    ok: true,
    data: {
      user: { id: user.id, name: user.name, email: user.email || null, gender: user.gender || null, role: user.role || 'user' },
      creatorStatus: application?.status || user.creatorStatus || 'not_applied',
      isVerifiedCreator: application?.status === 'approved',
      pricing,
      application,
      earnings: { totalTokens, count: myEarnings.length }
    }
  });
});

// Public: list verified creators (for matching UI / debug)
router.get('/verified', optionalAuth, (_req, res) => {
  const list = apps().filter((a) => a.status === 'approved').map((a) => ({
    id: a.userId,
    name: a.name,
    country: a.country || null,
    bio: a.bio || null,
    avatar: a.photoDataUrl || null,
    gender: 'female',
    role: 'creator',
    creatorVerified: true,
    callRatePerMinute: a.callRatePerMinute ?? null,
    chatPrice: Number(a.chatPrice ?? 0),
    chatPricingEnabled: toBool(a.chatPricingEnabled, Number(a.chatPrice ?? 0) > 0) ?? false,
    imagePrice: Math.max(0, Math.floor(Number(a.imagePrice ?? 0))) || 0,
  }));
  res.json({ ok: true, data: list, total: list.length });
});

export default router;
