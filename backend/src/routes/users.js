import { Router } from 'express';
import { collection } from '../lib/db.js';
import { authRequired, optionalAuth } from '../lib/auth.js';

const router = Router();
const users = () => collection('users');

function pub(u, authenticated = false) {
  if (!u) return null;
  const { passwordHash, email, ...rest } = u;
  if (!authenticated) {
    delete rest.tokens;
    delete rest.creatorEarningsTokens;
    delete rest.gender;
  }
  return rest;
}

router.get('/', optionalAuth, (req, res) => {
  const limit = Math.min(Number(req.query.limit) || 20, 100);
  const role = req.query.role;
  let list = users().all();
  if (role) list = list.filter((u) => u.role === role);
  // return anchors/public profiles
  const data = list.slice(0, limit).map((u) => pub(u, Boolean(req.user)));
  res.json({ ok: true, data, total: list.length });
});

router.get('/me', authRequired, (req, res) => {
  const user = users().find((u) => u.id === req.user.id);
  if (!user) return res.status(404).json({ ok: false, error: 'User not found' });
  const { passwordHash, ...rest } = user;
  res.json({ ok: true, data: rest });
});

router.patch('/me', authRequired, (req, res) => {
  const allowed = ['name', 'avatar', 'bio', 'gender', 'country', 'language'];
  const patch = {};
  for (const k of allowed) if (req.body?.[k] !== undefined) patch[k] = req.body[k];
  const updated = users().update((u) => u.id === req.user.id, patch);
  if (!updated) return res.status(404).json({ ok: false, error: 'User not found' });
  const { passwordHash, ...rest } = updated;
  res.json({ ok: true, data: rest });
});

router.get('/:id', optionalAuth, (req, res) => {
  const user = users().find((u) => u.id === req.params.id);
  if (!user) return res.status(404).json({ ok: false, error: 'User not found' });
  res.json({ ok: true, data: pub(user, Boolean(req.user)) });
});

export default router;
