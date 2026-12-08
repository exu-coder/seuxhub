import { Router } from 'express';
import { collection } from '../lib/db.js';
import { authRequired } from '../lib/auth.js';
import { reconcileSessions } from './call.js';

const router = Router();
const users = () => collection('users');
const calls = () => collection('callSessions');

const MAX_MESSAGES_PER_USER = 200;
const MAX_POLL_MESSAGES = 100;
const SIGNAL_TYPES = ['invite', 'invite_accepted', 'invite_declined', 'offer', 'answer', 'ice', 'hangup', 'chat'];

// In-memory signaling inboxes: recipientId -> ordered array of messages.
// Single-process only; messages are transient and intentionally not persisted.
const inboxes = new Map();

function newId() {
  return (globalThis.crypto?.randomUUID?.() || String(Date.now()) + Math.random().toString(16).slice(2));
}

function pushMessage(recipientId, message) {
  const key = String(recipientId);
  const list = inboxes.get(key) || [];
  list.push(message);
  if (list.length > MAX_MESSAGES_PER_USER) list.splice(0, list.length - MAX_MESSAGES_PER_USER);
  inboxes.set(key, list);
}

router.post('/send', authRequired, (req, res) => {
  reconcileSessions();
  const { to, sessionId, type, payload } = req.body || {};
  if (typeof to !== 'string' || !to.trim()) return res.status(400).json({ ok: false, error: 'to is required' });
  if (typeof sessionId !== 'string' || !sessionId.trim()) return res.status(400).json({ ok: false, error: 'sessionId is required' });
  if (!SIGNAL_TYPES.includes(type)) {
    return res.status(400).json({ ok: false, error: 'INVALID_TYPE', message: `type must be one of: ${SIGNAL_TYPES.join(', ')}` });
  }

  const toId = to.trim();
  const sid = sessionId.trim();
  const message = {
    id: newId(),
    from: req.user.id,
    to: toId,
    sessionId: sid,
    type,
    payload: payload ?? null,
    createdAt: new Date().toISOString(),
  };
  pushMessage(toId, message);
  res.json({ ok: true, data: { id: message.id } });
});

router.get('/poll', authRequired, (req, res) => {
  reconcileSessions();
  const sinceRaw = Number(req.query.since);
  const since = Number.isFinite(sinceRaw) && sinceRaw > 0 ? sinceRaw : 0;
  const sessionId = typeof req.query.sessionId === 'string' && req.query.sessionId.trim()
    ? req.query.sessionId
    : null;

  const myId = String(req.user.id);
  const all = inboxes.get(myId) || [];
  const messages = all
    .filter((m) => {
      const createdMs = new Date(m.createdAt).getTime();
      if (!Number.isFinite(createdMs) || createdMs <= since) return false;
      return sessionId ? m.sessionId === sessionId : true;
    })
    .slice(0, MAX_POLL_MESSAGES);

  res.json({ ok: true, data: { messages, now: Date.now() } });
});

router.get('/pending', authRequired, (req, res) => {
  reconcileSessions();
  const myId = String(req.user.id);
  const pending = calls()
    .filter((s) => s.status === 'ringing' && String(s.creatorId) === myId)
    .sort((a, b) => ((a.createdAt || '') < (b.createdAt || '') ? 1 : -1))
    .map((s) => {
      const caller = users().find((u) => u.id === s.callerId);
      const callerName = s.callerName || caller?.name || caller?.creatorName || null;
      const callerAvatar = s.callerAvatar || caller?.avatar || null;
      return {
        ...s,
        callerName,
        callerAvatar,
        caller: caller ? { id: caller.id, name: callerName, avatar: callerAvatar } : null,
      };
    });

  res.json({ ok: true, data: pending });
});

export default router;
