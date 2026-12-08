import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import { supabase, supabaseConfigured } from './supabase.js';

function resolveJwtSecret() {
  const envSecret = process.env.JWT_SECRET;
  if (envSecret && String(envSecret).trim()) return String(envSecret);
  // Do NOT fall back to a known public default. Use a per-process random secret so
  // tokens are not forgeable with a published default. Set JWT_SECRET in env for stable tokens.
  console.warn('[SECURITY] JWT_SECRET is not set. Using a per-process random secret; tokens will be invalidated on restart. Set JWT_SECRET in backend/.env.');
  return crypto.randomBytes(48).toString('hex');
}

const JWT_SECRET = resolveJwtSecret();

export function getJwtSecret() {
  return JWT_SECRET;
}

export function hashPassword(password) {
  return bcrypt.hashSync(password, 10);
}

export function verifyPassword(password, hash) {
  return bcrypt.compareSync(password, hash);
}

export function signToken(payload) {
  return jwt.sign(payload, JWT_SECRET, { expiresIn: '30d' });
}

export function verifyToken(token) {
  try {
    return jwt.verify(token, JWT_SECRET);
  } catch {
    return null;
  }
}

function getBearer(req) {
  const header = req.headers.authorization || '';
  return header.startsWith('Bearer ') ? header.slice(7) : null;
}

async function resolveUserFromSupabase(token) {
  if (!supabaseConfigured || !supabase) return null;
  const { data, error } = await supabase.auth.getUser(token);
  if (error || !data?.user) return null;
  const u = data.user;
  return {
    id: u.id,
    email: u.email || null,
    phone: u.phone || null,
    role: u.role || 'authenticated',
    provider: 'supabase',
    supabase: {
      aud: u.aud,
      app_metadata: u.app_metadata,
      user_metadata: u.user_metadata
    }
  };
}

async function resolveUser(req) {
  const token = getBearer(req);
  if (!token) return null;

  // Prefer Supabase auth when configured
  const supaUser = await resolveUserFromSupabase(token);
  if (supaUser) return supaUser;

  // Fallback: local JWT (legacy/local mode)
  const payload = verifyToken(token);
  if (payload) return { ...payload, provider: payload.provider || 'local' };
  return null;
}

export async function authRequired(req, res, next) {
  try {
    const user = await resolveUser(req);
    if (!user) return res.status(401).json({ ok: false, error: 'Invalid or missing token' });
    req.user = user;
    next();
  } catch (err) {
    next(err);
  }
}

export async function optionalAuth(req, _res, next) {
  try {
    const user = await resolveUser(req);
    if (user) req.user = user;
    next();
  } catch {
    next();
  }
}
