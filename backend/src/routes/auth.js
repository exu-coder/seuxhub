import { Router } from 'express';
import { v4 as uuid } from 'uuid';
import { collection } from '../lib/db.js';
import { hashPassword, verifyPassword, signToken, authRequired } from '../lib/auth.js';
import { supabase, supabaseConfigured } from '../lib/supabase.js';

const router = Router();
const users = () => collection('users');

function publicLocalUser(u) {
  if (!u) return null;
  const { passwordHash, ...rest } = u;
  return rest;
}

function ensureSupabase(res) {
  if (!supabaseConfigured || !supabase) {
    res.status(503).json({
      ok: false,
      error: 'SUPABASE_NOT_CONFIGURED',
      message: 'Set SUPABASE_URL and SUPABASE_ANON_KEY in backend/.env'
    });
    return false;
  }
  return true;
}

// POST /api/auth/register
// Supabase mode: creates a Supabase Auth user (email+password). 
// Local fallback (when Supabase not configured): creates a local JSON-store user.
router.post('/register', async (req, res, next) => {
  try {
    const { email, password, name, gender } = req.body || {};
    if (!email || !password) return res.status(400).json({ ok: false, error: 'email and password required' });

    let normalizedGender;
    if (gender !== undefined && gender !== null && gender !== '') {
      normalizedGender = String(gender).trim().toLowerCase();
      if (!['male', 'female', 'other'].includes(normalizedGender)) {
        return res.status(400).json({ ok: false, error: 'INVALID_GENDER', message: 'gender must be male, female, or other.' });
      }
    }

    if (supabaseConfigured && supabase) {
      const { data, error } = await supabase.auth.signUp({
        email: String(email).toLowerCase(),
        password,
        options: { data: { name: name || String(email).split('@')[0], ...(normalizedGender ? { gender: normalizedGender } : {}) } }
      });
      if (error) return res.status(400).json({ ok: false, error: error.message, code: error.code });
      return res.status(201).json({
        ok: true,
        provider: 'supabase',
        data: {
          user: data.user,
          session: data.session, // null if email confirmation is enabled
          token: data.session?.access_token || null
        }
      });
    }

    // Local fallback
    const existing = users().find((u) => u.email === String(email).toLowerCase());
    if (existing) return res.status(409).json({ ok: false, error: 'Email already registered' });
    const user = {
      id: uuid(),
      email: String(email).toLowerCase(),
      name: name || String(email).split('@')[0],
      passwordHash: hashPassword(password),
      role: 'user',
      avatar: null,
      bio: '',
      gender: normalizedGender || null,
      tokens: 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    users().insert(user);
    const token = signToken({ id: user.id, email: user.email, role: user.role });
    return res.status(201).json({ ok: true, provider: 'local', data: { token, user: publicLocalUser(user) } });
  } catch (err) {
    next(err);
  }
});

// POST /api/auth/login
router.post('/login', async (req, res, next) => {
  try {
    const { email, password } = req.body || {};
    if (!email || !password) return res.status(400).json({ ok: false, error: 'email and password required' });

    if (supabaseConfigured && supabase) {
      const { data, error } = await supabase.auth.signInWithPassword({
        email: String(email).toLowerCase(),
        password
      });
      if (error) return res.status(401).json({ ok: false, error: error.message, code: error.code });
      return res.json({
        ok: true,
        provider: 'supabase',
        data: {
          user: data.user,
          session: data.session,
          token: data.session?.access_token || null
        }
      });
    }

    const user = users().find((u) => u.email === String(email).toLowerCase());
    if (!user || !user.passwordHash || !verifyPassword(password, user.passwordHash)) {
      return res.status(401).json({ ok: false, error: 'Invalid credentials' });
    }
    const token = signToken({ id: user.id, email: user.email, role: user.role });
    return res.json({ ok: true, provider: 'local', data: { token, user: publicLocalUser(user) } });
  } catch (err) {
    next(err);
  }
});

// POST /api/auth/guest
// Supabase mode: uses anonymous sign-in (must be enabled in Supabase Auth settings).
// Local fallback: creates a local guest user.
router.post('/guest', async (req, res, next) => {
  try {
    if (supabaseConfigured && supabase) {
      const { data, error } = await supabase.auth.signInAnonymously();
      if (error) {
        return res.status(400).json({
          ok: false,
          error: error.message,
          code: error.code,
          hint: 'Enable Anonymous sign-ins in Supabase Auth settings if you want guest auth via Supabase.'
        });
      }
      return res.status(201).json({
        ok: true,
        provider: 'supabase',
        data: { user: data.user, session: data.session, token: data.session?.access_token || null }
      });
    }

    const id = uuid();
    const user = {
      id,
      email: null,
      name: `Guest_${id.slice(0, 6)}`,
      passwordHash: null,
      role: 'guest',
      avatar: null,
      bio: '',
      tokens: 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    users().insert(user);
    const token = signToken({ id: user.id, role: user.role });
    return res.status(201).json({ ok: true, provider: 'local', data: { token, user: publicLocalUser(user) } });
  } catch (err) {
    next(err);
  }
});

// GET /api/auth/me
router.get('/me', authRequired, async (req, res, next) => {
  try {
    // If authenticated via Supabase, req.user already contains the Supabase user identity.
    if (req.user?.provider === 'supabase') {
      return res.json({ ok: true, provider: 'supabase', data: req.user });
    }
    const user = users().find((u) => u.id === req.user.id);
    if (!user) return res.status(404).json({ ok: false, error: 'User not found' });
    return res.json({ ok: true, provider: 'local', data: publicLocalUser(user) });
  } catch (err) {
    next(err);
  }
});

// POST /api/auth/logout
router.post('/logout', authRequired, async (req, res, next) => {
  try {
    if (req.user?.provider === 'supabase' && supabaseConfigured && supabase) {
      // Sign out the current session (scope: local for this token)
      const { error } = await supabase.auth.signOut({ scope: 'local' });
      if (error) return res.status(400).json({ ok: false, error: error.message });
      return res.json({ ok: true, provider: 'supabase', data: { signedOut: true } });
    }
    // Local JWT is stateless; client should discard token.
    return res.json({ ok: true, provider: 'local', data: { signedOut: true } });
  } catch (err) {
    next(err);
  }
});

// GET /api/auth/config - tells frontend which auth provider is active
router.get('/config', (_req, res) => {
  res.json({
    ok: true,
    data: {
      provider: supabaseConfigured ? 'supabase' : 'local',
      supabase: {
        enabled: supabaseConfigured,
        url: process.env.SUPABASE_URL || null,
        anonKeyConfigured: Boolean(process.env.SUPABASE_ANON_KEY)
      }
    }
  });
});

// (Removed) /admin/user/:id - was an authz bypass (any authenticated user could fetch arbitrary Supabase users).

export default router;
