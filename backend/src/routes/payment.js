import { Router } from 'express';
import { v4 as uuid } from 'uuid';
import { getDb, collection } from '../lib/db.js';
import { authRequired, optionalAuth } from '../lib/auth.js';

const router = Router();
const orders = () => collection('paymentOrders');

function getPaymentConfig() {
  const db = getDb();
  return db.config?.payment || {};
}

function publicPaymentConfig(cfg) {
  return {
    enabled: !!cfg.enabled,
    provider: cfg.provider || null,
    mode: cfg.mode || 'sandbox',
    currency: cfg.currency || 'BDT',
    note: cfg.note || '',
    providers: {
      nagorikpay: { configured: Boolean(cfg?.nagorikpay?.apiKey), baseUrl: cfg?.nagorikpay?.baseUrl || '' },
      aamarpay: { configured: Boolean(cfg?.aamarpay?.storeId && cfg?.aamarpay?.signatureKey), mode: cfg?.mode || 'sandbox' },
      manual: { configured: Boolean(cfg?.manual?.paymentUrl || cfg?.manual?.instructions) }
    }
  };
}

function baseUrlFromReq(req) {
  const proto = req.headers['x-forwarded-proto'] || req.protocol;
  const host = req.headers['x-forwarded-host'] || req.get('host');
  return `${proto}://${host}`;
}

async function createNagorikpayPayment({ cfg, order, req }) {
  const apiKey = cfg?.nagorikpay?.apiKey;
  const base = (cfg?.nagorikpay?.baseUrl || 'https://secure-pay.nagorikpay.com').replace(/\/$/, '');
  if (!apiKey) throw Object.assign(new Error('NagorikPay API key is not configured'), { status: 400 });
  const appBase = process.env.PUBLIC_BASE_URL || baseUrlFromReq(req);
  const payload = {
    amount: String(order.amount),
    success_url: `${appBase}/api/payment/callback/nagorikpay?status=success&orderId=${encodeURIComponent(order.id)}`,
    cancel_url: `${appBase}/api/payment/callback/nagorikpay?status=cancel&orderId=${encodeURIComponent(order.id)}`,
    webhook_url: `${appBase}/api/payment/webhook/nagorikpay`,
    metadata: { orderId: order.id, userId: order.userId || null }
  };
  const res = await fetch(`${base}/api/payment/create`, {
    method: 'POST',
    headers: { 'API-KEY': apiKey, 'Content-Type': 'application/json', 'Accept': 'application/json' },
    body: JSON.stringify(payload)
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw Object.assign(new Error(data?.message || data?.error || 'NagorikPay create payment failed'), { status: 502, data });
  }
  // Common fields: payment_url / checkout_url / url / data.payment_url
  const paymentUrl = data.payment_url || data.checkout_url || data.url || data?.data?.payment_url || data?.data?.url || null;
  return { raw: data, paymentUrl };
}

async function createAamarpayPayment({ cfg, order, req }) {
  const storeId = cfg?.aamarpay?.storeId;
  const signatureKey = cfg?.aamarpay?.signatureKey;
  if (!storeId || !signatureKey) throw Object.assign(new Error('aamarPay store_id/signature_key is not configured'), { status: 400 });
  const mode = cfg?.mode === 'live' ? 'live' : 'sandbox';
  const base = (mode === 'live' ? (cfg?.aamarpay?.liveUrl || 'https://secure.aamarpay.com') : (cfg?.aamarpay?.sandboxUrl || 'https://sandbox.aamarpay.com')).replace(/\/$/, '');
  const appBase = process.env.PUBLIC_BASE_URL || baseUrlFromReq(req);
  const payload = {
    store_id: storeId,
    signature_key: signatureKey,
    tran_id: order.id,
    amount: String(order.amount),
    currency: order.currency || cfg.currency || 'BDT',
    desc: order.description || 'Seuxhub payment',
    cus_name: order.customer?.name || 'Seuxhub User',
    cus_email: order.customer?.email || 'customer@example.com',
    cus_phone: order.customer?.phone || '01700000000',
    cus_add1: order.customer?.address || 'Dhaka',
    cus_city: order.customer?.city || 'Dhaka',
    cus_country: order.customer?.country || 'Bangladesh',
    success_url: `${appBase}/api/payment/callback/aamarpay?status=success&orderId=${encodeURIComponent(order.id)}`,
    fail_url: `${appBase}/api/payment/callback/aamarpay?status=fail&orderId=${encodeURIComponent(order.id)}`,
    cancel_url: `${appBase}/api/payment/callback/aamarpay?status=cancel&orderId=${encodeURIComponent(order.id)}`,
    type: 'json'
  };
  const res = await fetch(`${base}/jsonpost.php`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
    body: JSON.stringify(payload)
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw Object.assign(new Error(data?.message || data?.error || 'aamarPay create payment failed'), { status: 502, data });
  }
  // aamarPay commonly returns a payment url string or {payment_url:"..."} depending on integration
  const paymentUrl = typeof data === 'string'
    ? data
    : (data.payment_url || data.url || data?.data?.payment_url || null);
  return { raw: data, paymentUrl };
}

router.get('/status', (_req, res) => {
  const cfg = getPaymentConfig();
  res.json({ ok: true, data: publicPaymentConfig(cfg) });
});

router.get('/providers', (_req, res) => {
  res.json({
    ok: true,
    data: [
      {
        id: 'nagorikpay',
        name: 'NagorikPay',
        docs: 'https://nagorikpay.com/developers/docs',
        fields: ['apiKey', 'baseUrl'],
        modes: ['sandbox', 'live']
      },
      {
        id: 'aamarpay',
        name: 'aamarPay',
        docs: 'https://aamarpay.readme.io/reference/overview',
        fields: ['storeId', 'signatureKey', 'sandboxUrl', 'liveUrl'],
        modes: ['sandbox', 'live']
      },
      {
        id: 'manual',
        name: 'Manual / External Link',
        docs: null,
        fields: ['paymentUrl', 'instructions'],
        modes: ['live']
      }
    ]
  });
});

router.post('/create', authRequired, async (req, res, next) => {
  try {
    const cfg = getPaymentConfig();
    if (!cfg.enabled) {
      return res.status(400).json({ ok: false, error: 'PAYMENT_DISABLED', message: 'Payment is disabled. Enable it in admin panel.' });
    }
    const provider = cfg.provider;
    const amount = Number(req.body?.amount);
    if (!amount || amount <= 0) return res.status(400).json({ ok: false, error: 'INVALID_AMOUNT', message: 'amount must be > 0' });

    const order = {
      id: uuid(),
      userId: req.user?.id || null,
      provider,
      amount,
      currency: req.body?.currency || cfg.currency || 'BDT',
      description: req.body?.description || 'Seuxhub payment',
      customer: req.body?.customer || {},
      status: 'pending',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      meta: req.body?.meta || {}
    };

    let result;
    if (provider === 'nagorikpay') {
      result = await createNagorikpayPayment({ cfg, order, req });
    } else if (provider === 'aamarpay') {
      result = await createAamarpayPayment({ cfg, order, req });
    } else if (provider === 'manual') {
      result = { paymentUrl: cfg?.manual?.paymentUrl || null, raw: { instructions: cfg?.manual?.instructions || '' } };
    } else {
      return res.status(400).json({ ok: false, error: 'UNSUPPORTED_PROVIDER', message: `Unsupported provider: ${provider}` });
    }

    order.paymentUrl = result.paymentUrl;
    order.gatewayResponse = result.raw;
    orders().insert(order);
    // also mirror to transactions for admin visibility
    collection('transactions').insert({
      id: uuid(),
      userId: order.userId,
      type: 'payment_order',
      amount: order.amount,
      currency: order.currency,
      provider: order.provider,
      orderId: order.id,
      status: order.status,
      createdAt: order.createdAt
    });

    res.status(201).json({ ok: true, data: { orderId: order.id, paymentUrl: order.paymentUrl, provider, status: order.status } });
  } catch (err) {
    if (err?.status) return res.status(err.status).json({ ok: false, error: 'PAYMENT_CREATE_FAILED', message: err.message, data: err.data || null });
    next(err);
  }
});

function recordGatewayCallback(orderId, payload) {
  if (!orderId) return null;
  const existing = collection('paymentOrders').find(o => o.id === orderId);
  if (!existing) return null;
  // Do NOT trust gateway/client-supplied status to mark orders paid/failed.
  // Record payload for admin review; leave status unchanged if already admin-confirmed paid.
  const nextStatus = existing.status === 'paid' ? existing.status : 'pending_verification';
  return collection('paymentOrders').update(o => o.id === orderId, {
    status: nextStatus,
    gatewayCallback: payload,
    gatewayReportedStatus: payload?.reportedStatus || null,
    updatedAt: new Date().toISOString()
  });
}

router.all('/callback/:provider', async (req, res) => {
  const provider = req.params.provider;
  const payload = { query: req.query, body: req.body };
  const orderId = req.query.orderId || req.body?.orderId || req.body?.tran_id || req.body?.mer_txnid || null;
  const reportedStatus = String(req.query.status || req.body?.status || '').toLowerCase() || null;
  payload.reportedStatus = reportedStatus;
  // Security: never mark paid/failed from callback payload alone.
  const updated = recordGatewayCallback(orderId, payload);
  res.json({
    ok: true,
    data: {
      provider,
      orderId,
      status: updated?.status || 'pending_verification',
      received: true,
      verificationRequired: true,
      message: 'Callback recorded. Payment is NOT marked paid until verified server-side by an admin/verification process.'
    }
  });
});

router.post('/webhook/:provider', async (req, res) => {
  const provider = req.params.provider;
  const payload = req.body || {};
  const orderId = payload.orderId || payload.tran_id || payload.mer_txnid || payload?.metadata?.orderId || null;
  const reportedStatus = String(payload.status || payload.pay_status || '').toLowerCase() || null;
  const recorded = recordGatewayCallback(orderId, { provider, payload, reportedStatus });
  // Security: never mark paid/failed from webhook payload alone.
  res.json({
    ok: true,
    data: {
      received: true,
      provider,
      orderId,
      status: recorded?.status || 'pending_verification',
      found: Boolean(recorded),
      verificationRequired: true,
      message: 'Webhook recorded. Payment is NOT marked paid until verified server-side by an admin/verification process.'
    }
  });
});

router.get('/orders', authRequired, (req, res) => {
  const list = orders().filter(o => o.userId === req.user?.id).sort((a,b)=> (a.createdAt < b.createdAt ? 1 : -1));
  res.json({ ok: true, data: list });
});

export default router;
