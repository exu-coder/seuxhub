import { Router } from 'express';
import { v4 as uuid } from 'uuid';
import { collection, getDb, updateDb } from '../lib/db.js';
import { authRequired } from '../lib/auth.js';

const router = Router();
const messages = () => collection('messages');
const users = () => collection('users');
const creatorApps = () => collection('creatorApplications');
const txs = () => collection('transactions');
const ledger = () => collection('walletLedger');
const creatorEarnings = () => collection('creatorEarnings');

function convoId(a, b) {
  return [String(a), String(b)].sort().join('__');
}

function toBool(v, fallback) {
  if (v === true || v === 'true') return true;
  if (v === false || v === 'false') return false;
  if (v == null) return fallback;
  return undefined;
}

function getCreatorShareRate() {
  const pct = Number(getDb().config?.creatorProgram?.creatorSharePercent);
  return (Number.isFinite(pct) && pct >= 0 && pct <= 100 ? pct : 70) / 100;
}

function creatorShareRateFromDb(db) {
  const pct = Number(db?.config?.creatorProgram?.creatorSharePercent);
  return (Number.isFinite(pct) && pct >= 0 && pct <= 100 ? pct : 70) / 100;
}

const MAX_TEXT_CHARS = 1000;
const MAX_MEDIA_CHARS = 3500000;
const MAX_IMAGE_PRICE = 1000000;
const ALLOWED_TYPES = new Set(['text', 'image', 'voice']);
const IMAGE_DATA_PREFIX_RE = /^data:image\/(png|jpe?g|webp|gif);base64,/i;
const VOICE_DATA_PREFIX_RE = /^data:audio\/(webm|ogg|mp3|mpeg|wav|mp4|x-m4a|x-wav);base64,/i;
const REMOTE_MEDIA_RE = /^https?:\/\//i;

function normalizeImagePrice(value, fallback = 0) {
  if (value === null || value === undefined || value === '') return fallback;
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n) || n < 0) return fallback;
  return Math.min(MAX_IMAGE_PRICE, n);
}

function imagePriceOf(message) {
  return message && message.type === 'image' ? normalizeImagePrice(message.imagePrice, 0) : 0;
}

function unlockedByList(message) {
  return Array.isArray(message?.unlockedBy) ? message.unlockedBy.map(String) : [];
}

function canSeeImage(message, viewerId) {
  if (!message || message.type !== 'image') return true;
  if (imagePriceOf(message) === 0) return true;
  const myId = String(viewerId || '');
  if (String(message.from || '') === myId) return true;
  return unlockedByList(message).includes(myId);
}

function sanitizeMessage(message, viewerId) {
  if (!message) return message;
  const out = { ...message };
  delete out.unlockedBy;
  if (message.type === 'image') {
    const locked = !canSeeImage(message, viewerId);
    out.locked = locked;
    out.unlocked = !locked;
    out.imagePrice = imagePriceOf(message);
    if (locked) out.text = '';
  } else {
    out.locked = false;
    out.unlocked = true;
    out.imagePrice = 0;
  }
  return out;
}

function validateMediaText(type, rawText) {
  const value = String(rawText == null ? '' : rawText).trim();
  if (!value) return { error: 'to and text required' };
  if (value.length > MAX_MEDIA_CHARS) return { error: 'Media payload too large', status: 413 };
  const localOrRemote = value.startsWith('/') || REMOTE_MEDIA_RE.test(value);
  if (type === 'image') {
    if (!(IMAGE_DATA_PREFIX_RE.test(value) || localOrRemote)) {
      return { error: 'Image must be a PNG/JPEG/WebP/GIF data URL or safe media URL' };
    }
  } else if (type === 'voice') {
    if (!(VOICE_DATA_PREFIX_RE.test(value) || localOrRemote)) {
      return { error: 'Voice note must be an audio data URL or safe media URL' };
    }
  }
  return { value };
}

function senderCanSellImages(userId) {
  return !!creatorApps().find((a) => String(a.userId) === String(userId) && a.status === 'approved');
}

router.get('/conversations', authRequired, (req, res) => {
  const myId = req.user.id;
  const all = messages().all().filter((m) => m.from === myId || m.to === myId);
  const map = new Map();
  for (const m of all) {
    const peer = m.from === myId ? m.to : m.from;
    const prev = map.get(peer);
    if (!prev || prev.createdAt < m.createdAt) map.set(peer, { peerId: peer, lastMessage: sanitizeMessage(m, myId) });
  }
  const data = Array.from(map.values()).sort((a, b) => (a.lastMessage.createdAt < b.lastMessage.createdAt ? 1 : -1));
  res.json({ ok: true, data });
});

router.get('/messages/:peerId', authRequired, (req, res) => {
  const myId = req.user.id;
  const peerId = req.params.peerId;
  const cid = convoId(myId, peerId);
  const list = messages().filter((m) => m.conversationId === cid).sort((a, b) => (a.createdAt > b.createdAt ? 1 : -1));
  res.json({ ok: true, data: list.map((m) => sanitizeMessage(m, myId)) });
});

router.post('/messages', authRequired, (req, res) => {
  const myId = String(req.user.id);
  const { to, text, type: rawType = 'text' } = req.body || {};
  if (!to) return res.status(400).json({ ok: false, error: 'to and text required' });
  const type = String(rawType || 'text').toLowerCase();
  if (!ALLOWED_TYPES.has(type)) return res.status(400).json({ ok: false, error: 'Invalid message type' });
  const toId = String(to);
  if (toId === myId) return res.status(400).json({ ok: false, error: 'Cannot message yourself' });

  let messageText;
  let imagePrice = 0;
  if (type === 'text') {
    messageText = String(text == null ? '' : text).trim();
    if (!messageText) return res.status(400).json({ ok: false, error: 'to and text required' });
    if (messageText.length > MAX_TEXT_CHARS) {
      return res.status(400).json({ ok: false, error: 'Text message is too long', message: 'Messages are limited to 1000 characters.' });
    }
  } else {
    const checked = validateMediaText(type, text);
    if (checked.error) {
      return res.status(checked.status || 400).json({ ok: false, error: checked.error, message: checked.error });
    }
    messageText = checked.value;
  }

  if (type === 'image') {
    const body = req.body || {};
    const approvedCreator = creatorApps().find((a) => String(a.userId) === myId && a.status === 'approved');
    if (approvedCreator) {
      // Per-message price wins. Omitted price falls back to creator default;
      // explicit `0` means free for this photo and is not replaced by `??`.
      const explicitPrice = body.imagePrice ?? body.imageUnlockPrice;
      imagePrice = normalizeImagePrice(explicitPrice ?? approvedCreator.imagePrice ?? 0, 0);
    }
  }

  const cid = convoId(myId, toId);
  const existing = messages().find((m) => m.conversationId === cid);

  // Start-chat pricing: charge sender once when starting a new conversation with an approved creator.
  if (!existing) {
    const creatorApp = creatorApps().find((a) => String(a.userId) === toId && a.status === 'approved');
    if (creatorApp && String(creatorApp.userId) !== myId) {
      const chatEnabled = toBool(creatorApp.chatPricingEnabled, Number(creatorApp.chatPrice ?? 0) > 0) ?? false;
      const chatPrice = Math.max(0, Number(creatorApp.chatPrice ?? 0));
      if (chatEnabled && chatPrice > 0) {
        const sender = users().find((u) => String(u.id) === myId);
        if (!sender) return res.status(404).json({ ok: false, error: 'User not found' });
        const senderBalance = Number(sender.tokens || 0);
        if (senderBalance < chatPrice) {
          return res.status(402).json({ ok: false, error: 'INSUFFICIENT_TOKENS', message: 'Not enough tokens to start this chat.' });
        }
        const creator = users().find((u) => String(u.id) === toId);
        if (!creator) return res.status(404).json({ ok: false, error: 'Recipient not found' });

        const creatorTokens = Math.floor(chatPrice * getCreatorShareRate());
        const platformTokens = chatPrice - creatorTokens;
        const now = new Date().toISOString();
        const creatorBalance = Number(creator.tokens || 0) + creatorTokens;

        users().update((u) => String(u.id) === myId, { tokens: senderBalance - chatPrice });
        users().update((u) => String(u.id) === toId, {
          tokens: creatorBalance,
          creatorEarningsTokens: Number(creator.creatorEarningsTokens || 0) + creatorTokens,
        });

        txs().insert({
          id: uuid(),
          userId: myId,
          type: 'chat_start_fee',
          amount: -chatPrice,
          currency: 'TOKENS',
          status: 'completed',
          createdAt: now,
          meta: { creatorId: toId, conversationId: cid, grossTokens: chatPrice },
        });
        txs().insert({
          id: uuid(),
          userId: toId,
          type: 'creator_chat_earning',
          amount: creatorTokens,
          currency: 'TOKENS',
          status: 'completed',
          createdAt: now,
          meta: { fromUserId: myId, conversationId: cid, grossTokens: chatPrice, platformTokens },
        });
        ledger().insert({
          id: uuid(),
          userId: myId,
          amount: -chatPrice,
          balanceAfter: senderBalance - chatPrice,
          reason: 'chat_start_fee',
          createdAt: now,
        });
        ledger().insert({
          id: uuid(),
          userId: toId,
          amount: creatorTokens,
          balanceAfter: creatorBalance,
          reason: 'creator_chat_earning_70pct',
          createdAt: now,
        });
        creatorEarnings().insert({
          id: uuid(),
          sessionId: null,
          conversationId: cid,
          type: 'chat_start_fee',
          creatorUserId: toId,
          callerUserId: myId,
          billedMinutes: 0,
          tokensSpent: chatPrice,
          creatorTokens,
          platformTokens,
          createdAt: now,
        });
      }
    }
  }

  const msg = {
    id: uuid(),
    conversationId: cid,
    from: myId,
    to: toId,
    type,
    text: messageText,
    imagePrice,
    unlockedBy: type === 'image' ? [myId] : [],
    createdAt: new Date().toISOString()
  };
  messages().insert(msg);
  res.status(201).json({ ok: true, data: sanitizeMessage(msg, myId) });
});


// Unlock a paid image sent by a creator. Charges once per viewer.
router.post('/unlock-image/:id', authRequired, (req, res) => {
  const myId = String(req.user.id);
  const messageId = String(req.params.id || '');

  const result = updateDb((db) => {
    if (!Array.isArray(db.messages)) db.messages = [];
    if (!Array.isArray(db.users)) db.users = [];
    if (!Array.isArray(db.transactions)) db.transactions = [];
    if (!Array.isArray(db.walletLedger)) db.walletLedger = [];
    if (!Array.isArray(db.creatorEarnings)) db.creatorEarnings = [];

    const message = db.messages.find((m) => String(m.id) === messageId);
    if (!message) return { code: 404, error: 'Message not found', message: 'Message not found' };
    if (message.type !== 'image') return { code: 400, error: 'NOT_IMAGE', message: 'This message is not a photo.' };

    const price = normalizeImagePrice(message.imagePrice, 0);
    const senderId = String(message.from || '');
    const recipientId = String(message.to || '');
    const conversationId = String(message.conversationId || '');
    const alreadyUnlocked = unlockedByList(message).includes(myId);

    // Participation is checked before any content shortcut, including free images.
    if (myId !== senderId && myId !== recipientId) {
      return { code: 403, error: 'FORBIDDEN', message: 'Only people in this conversation can view this photo.' };
    }
    if (canSeeImage(message, myId)) return { code: 200, data: sanitizeMessage(message, myId) };
    if (myId === senderId) return { code: 200, data: sanitizeMessage(message, myId) };
    if (myId !== recipientId) return { code: 403, error: 'FORBIDDEN', message: 'Only the recipient can unlock this photo.' };
    if (alreadyUnlocked || price === 0) return { code: 200, data: sanitizeMessage(message, myId) };

    const payer = db.users.find((u) => String(u.id) === myId);
    if (!payer) return { code: 404, error: 'User not found', message: 'User not found' };
    const creator = db.users.find((u) => String(u.id) === senderId);
    if (!creator) return { code: 404, error: 'Recipient not found', message: 'Creator not found' };

    const payerBalance = Number(payer.tokens || 0);
    if (payerBalance < price) {
      return {
        code: 402,
        error: 'INSUFFICIENT_TOKENS',
        message: 'Not enough tokens to view this photo. Need ' + price + ' tokens.',
      };
    }

    const creatorTokens = Math.floor(price * creatorShareRateFromDb(db));
    const platformTokens = price - creatorTokens;
    const now = new Date().toISOString();
    const payerBalanceAfter = payerBalance - price;
    const creatorBalanceBefore = Number(creator.tokens || 0);
    const creatorBalanceAfter = creatorBalanceBefore + creatorTokens;

    payer.tokens = payerBalanceAfter;
    creator.tokens = creatorBalanceAfter;
    creator.creatorEarningsTokens = Number(creator.creatorEarningsTokens || 0) + creatorTokens;

    message.unlockedBy = [...unlockedByList(message), myId];

    db.transactions.push({
      id: uuid(),
      userId: myId,
      type: 'image_unlock_fee',
      amount: -price,
      currency: 'TOKENS',
      status: 'completed',
      createdAt: now,
      meta: { creatorId: senderId, messageId, conversationId, grossTokens: price },
    });
    db.transactions.push({
      id: uuid(),
      userId: senderId,
      type: 'creator_image_earning',
      amount: creatorTokens,
      currency: 'TOKENS',
      status: 'completed',
      createdAt: now,
      meta: { fromUserId: myId, messageId, conversationId, grossTokens: price, platformTokens },
    });
    db.walletLedger.push({
      id: uuid(),
      userId: myId,
      amount: -price,
      balanceAfter: payerBalanceAfter,
      reason: 'image_unlock_fee',
      createdAt: now,
    });
    db.walletLedger.push({
      id: uuid(),
      userId: senderId,
      amount: creatorTokens,
      balanceAfter: creatorBalanceAfter,
      reason: 'creator_image_earning',
      createdAt: now,
    });
    db.creatorEarnings.push({
      id: uuid(),
      sessionId: null,
      conversationId,
      type: 'image_unlock_fee',
      creatorUserId: senderId,
      callerUserId: myId,
      billedMinutes: 0,
      tokensSpent: price,
      creatorTokens,
      platformTokens,
      createdAt: now,
    });

    return { code: 200, data: sanitizeMessage(message, myId) };
  });

  if (result.code !== 200) {
    return res.status(result.code || 400).json({ ok: false, error: result.error || 'ERROR', message: result.message || 'Could not unlock image' });
  }
  res.json({ ok: true, data: result.data });
});

export default router;
