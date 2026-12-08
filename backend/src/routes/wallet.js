import { Router } from 'express';
import { collection } from '../lib/db.js';
import { authRequired } from '../lib/auth.js';

const router = Router();
const users = () => collection('users');
const tx = () => collection('transactions');

router.get('/', authRequired, (req, res) => {
  const user = users().find((u) => u.id === req.user.id);
  if (!user) return res.status(404).json({ ok: false, error: 'User not found' });
  res.json({ ok: true, data: { tokens: user.tokens || 0, currency: 'TOKENS' } });
});

router.get('/transactions', authRequired, (req, res) => {
  const list = tx().filter((t) => t.userId === req.user.id).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  res.json({ ok: true, data: list });
});

export default router;
