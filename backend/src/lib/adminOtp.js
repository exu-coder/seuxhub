import crypto from 'crypto';
import { collection } from './db.js';
import { signToken, verifyToken, getJwtSecret } from './auth.js';

const OTP_TTL_MS = 10 * 60 * 1000;
const RESEND_COOLDOWN_MS = 60 * 1000;
const MAX_ATTEMPTS = 5;

function hashCode(email, code) {
  const secret = getJwtSecret();
  return crypto.createHmac('sha256', secret).update(`${email}:${code}`).digest('hex');
}

function randomCode() {
  return String(crypto.randomInt(100000, 1000000));
}

export function createOtpForEmail(email) {
  const now = Date.now();
  const normalized = String(email).toLowerCase().trim();
  const existing = collection('adminOtps').find(o => o.email === normalized && !o.used && o.expiresAt > now);
  if (existing && (now - new Date(existing.createdAt).getTime()) < RESEND_COOLDOWN_MS) {
    const waitSec = Math.ceil((RESEND_COOLDOWN_MS - (now - new Date(existing.createdAt).getTime())) / 1000);
    return { ok: false, error: 'COOLDOWN', message: `Please wait ${waitSec}s before requesting another code.`, waitSec };
  }

  const code = randomCode();
  const record = {
    id: crypto.randomUUID(),
    email: normalized,
    codeHash: hashCode(normalized, code),
    createdAt: new Date(now).toISOString(),
    expiresAt: now + OTP_TTL_MS,
    attempts: 0,
    used: false
  };
  collection('adminOtps').insert(record);
  return { ok: true, code, expiresMinutes: OTP_TTL_MS / 60000 };
}

export function verifyOtpForEmail(email, code) {
  const now = Date.now();
  const normalized = String(email).toLowerCase().trim();
  const otp = collection('adminOtps').find(o => o.email === normalized && !o.used && o.expiresAt > now);
  if (!otp) return { ok: false, error: 'INVALID_OR_EXPIRED', message: 'Code is invalid or expired. Request a new one.' };

  if ((otp.attempts || 0) >= MAX_ATTEMPTS) {
    collection('adminOtps').update(o => o.id === otp.id, { used: true, usedAt: new Date().toISOString(), reason: 'max_attempts' });
    return { ok: false, error: 'TOO_MANY_ATTEMPTS', message: 'Too many attempts. Request a new code.' };
  }

  const expected = otp.codeHash;
  const got = hashCode(normalized, String(code).trim());
  if (got !== expected) {
    collection('adminOtps').update(o => o.id === otp.id, { attempts: (otp.attempts || 0) + 1 });
    return { ok: false, error: 'INVALID_CODE', message: 'Incorrect code.' };
  }

  collection('adminOtps').update(o => o.id === otp.id, { used: true, usedAt: new Date().toISOString() });
  const token = signToken({ sub: normalized, email: normalized, role: 'admin', provider: 'admin-otp' });
  return { ok: true, token, email: normalized };
}

export function verifyAdminSessionToken(token) {
  const payload = verifyToken(token);
  if (!payload) return null;
  if (payload.role !== 'admin') return null;
  if (payload.provider !== 'admin-otp') return null;
  return payload;
}
