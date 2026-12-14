/**
 * Admin session for /admin. Named admins (table portal_admins, shared by both portals) sign in with an
 * emailed one-time code (routes/admin-auth.js). Same file in both portals.
 *
 * ADMIN_OWNER_EMAIL (Render) is the way in for the first admin: that address can always request a code, its
 * row is created on first sign-in, and it can't be disabled from the app. If it isn't set, CHECKIN_CC is used.
 *
 * Separate cookie from members (path /admin, SameSite=Strict) with its own token audience, so a member session
 * can never pass as admin. The admin row is re-checked on every request, so disabling an admin ends their access.
 */
const jwt = require('jsonwebtoken');
const supabase = require('../lib/supabase');
const PROGRAM = require('../lib/program');

const P = 'sv';
const COOKIE = `${P}_admin`;
const LOGIN_COOKIE = `${P}_admin_login`;
const AUD = `${P}-admin`;
const MAX_AGE = 12 * 60 * 60 * 1000; // 12 hours

const secure = () => process.env.NODE_ENV === 'production';
const cookieOpts = maxAge => ({ httpOnly: true, secure: secure(), sameSite: 'strict', path: '/admin', maxAge });

const ownerEmail = () => String(process.env.ADMIN_OWNER_EMAIL || process.env.CHECKIN_CC || 'christina@aquamark.io').trim().toLowerCase();
const isOwner = admin => Boolean(admin && admin.email && admin.email === ownerEmail());

function setSession(res, admin) {
  res.cookie(COOKIE, jwt.sign({ scope: 'admin', sub: admin.id }, process.env.JWT_SECRET, { expiresIn: '12h', audience: AUD }), cookieOpts(MAX_AGE));
}
const clearSession = res => res.clearCookie(COOKIE, { path: '/admin' });

function readSession(req) {
  const token = req.cookies[COOKIE];
  if (!token) return null;
  try {
    const s = jwt.verify(token, process.env.JWT_SECRET, { audience: AUD });
    return s.scope === 'admin' && typeof s.sub === 'string' ? s : null;
  } catch { return null; }
}

function setLoginEmail(res, email) {
  res.cookie(LOGIN_COOKIE, jwt.sign({ email }, process.env.JWT_SECRET, { expiresIn: '15m', audience: `${AUD}-login` }), cookieOpts(15 * 60 * 1000));
}
function readLoginEmail(req) {
  const token = req.cookies[LOGIN_COOKIE];
  if (!token) return null;
  try { return jwt.verify(token, process.env.JWT_SECRET, { audience: `${AUD}-login` }).email; } catch { return null; }
}
const clearLoginEmail = res => res.clearCookie(LOGIN_COOKIE, { path: '/admin' });

async function currentAdmin(req) {
  const s = readSession(req);
  if (!s || !/^[0-9a-f-]{36}$/i.test(s.sub)) return null;
  const { data, error } = await supabase.from('portal_admins').select('*').eq('id', s.sub).maybeSingle();
  if (error) throw new Error(`Admin lookup: ${error.message}`);
  return data && data.status === 'active' ? data : null;
}

async function requireAdmin(req, res, next) {
  try {
    const admin = await currentAdmin(req);
    if (!admin) {
      clearSession(res);
      return res.redirect('/admin/login');
    }
    req.admin = admin;
    res.locals.admin = admin;
    res.locals.isOwner = isOwner(admin);
    return next();
  } catch (err) {
    return next(err);
  }
}

module.exports = { requireAdmin, currentAdmin, setSession, clearSession, setLoginEmail, readLoginEmail, clearLoginEmail, ownerEmail, isOwner };
