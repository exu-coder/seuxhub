import { Router } from 'express';
import { getDb } from '../lib/db.js';

const router = Router();

function publicConfig(db) {
  const cfg = db.config || {};
  const pay = cfg.payment || {};
  return {
    appName: cfg.appName,
    version: cfg.version,
    features: cfg.features || {},
    payment: {
      enabled: !!pay.enabled,
      provider: pay.provider || null,
      mode: pay.mode || 'sandbox',
      currency: pay.currency || 'BDT',
      note: pay.note || '',
      // never expose provider secrets
      providers: {
        nagorikpay: { configured: Boolean(pay?.nagorikpay?.apiKey) },
        aamarpay: { configured: Boolean(pay?.aamarpay?.storeId && pay?.aamarpay?.signatureKey) },
        manual: { configured: Boolean(pay?.manual?.paymentUrl || pay?.manual?.instructions) }
      }
    },
    billing: cfg.billing || {},
    vipPass: cfg.vipPass || {},
    creatorProgram: {
      enabled: !!cfg.creatorProgram?.enabled,
      onlyFemaleCreators: !!cfg.creatorProgram?.onlyFemaleCreators,
      maleCallsFemaleOnly: !!cfg.creatorProgram?.maleCallsFemaleOnly,
      creatorSharePercent: Number(cfg.creatorProgram?.creatorSharePercent ?? 70),
      platformSharePercent: Number(cfg.creatorProgram?.platformSharePercent ?? 30),
      requirePhoto: !!cfg.creatorProgram?.requirePhoto,
      requireVoice: !!cfg.creatorProgram?.requireVoice,
    },
    topupPackages: (db.topupPackages || []).filter(p => p.active !== false)
  };
}

router.get('/', (_req, res) => {
  const db = getDb();
  res.json({ ok: true, data: publicConfig(db) });
});

// Public stats (real data) for landing/app counters.
router.get('/stats', (_req, res) => {
  const db = getDb();
  const users = Array.isArray(db.users) ? db.users : [];
  const creators = users.filter(u => u.role === 'creator' && (u.creatorStatus === 'approved' || u.creatorVerified === true));
  const applications = Array.isArray(db.creatorApplications) ? db.creatorApplications : [];
  const approvedApps = applications.filter(a => a.status === 'approved');
  const approvedCount = Math.max(creators.length, approvedApps.length);
  // "online now" = approved creators currently available (real count; no fake jitter)
  const onlineNow = approvedCount;
  res.json({
    ok: true,
    data: {
      onlineNow,
      creatorsApproved: approvedCount,
      usersTotal: users.length,
      updatedAt: new Date().toISOString(),
    }
  });
});

// Compatibility with the front-end style: /api/v1?action=config
router.get('/v1', (req, res) => {
  const action = req.query.action;
  const db = getDb();
  if (action === 'config' || !action) {
    return res.json({ ok: true, code: 0, data: publicConfig(db) });
  }
  if (action === 'check_update') {
    return res.json({ ok: true, code: 0, data: { update: false, force: false, version: db.config.version } });
  }
  return res.json({ ok: true, code: 0, data: { action, supported: false } });
});

export default router;
