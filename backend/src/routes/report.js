import { Router } from 'express';
import { v4 as uuid } from 'uuid';
import { collection } from '../lib/db.js';
import { authRequired, optionalAuth } from '../lib/auth.js';

const router = Router();
const reports = () => collection('reports');
const blocks = () => collection('blocks');

router.post('/reports', optionalAuth, (req, res) => {
  const { targetUserId, reason, details } = req.body || {};
  if (!targetUserId || !reason) return res.status(400).json({ ok: false, error: 'targetUserId and reason required' });
  const report = {
    id: uuid(),
    reporterId: req.user?.id || null,
    targetUserId,
    reason,
    details: details || '',
    createdAt: new Date().toISOString(),
    status: 'open'
  };
  reports().insert(report);
  res.status(201).json({ ok: true, data: report });
});

router.post('/blocks', authRequired, (req, res) => {
  const { targetUserId } = req.body || {};
  if (!targetUserId) return res.status(400).json({ ok: false, error: 'targetUserId required' });
  const existing = blocks().find((b) => b.userId === req.user.id && b.targetUserId === targetUserId);
  if (existing) return res.json({ ok: true, data: existing });
  const block = { id: uuid(), userId: req.user.id, targetUserId, createdAt: new Date().toISOString() };
  blocks().insert(block);
  res.status(201).json({ ok: true, data: block });
});

router.get('/blocks', authRequired, (req, res) => {
  const list = blocks().filter((b) => b.userId === req.user.id);
  res.json({ ok: true, data: list });
});

router.delete('/blocks/:targetUserId', authRequired, (req, res) => {
  const removed = blocks().remove((b) => b.userId === req.user.id && b.targetUserId === req.params.targetUserId);
  res.json({ ok: true, data: { removed } });
});

export default router;
