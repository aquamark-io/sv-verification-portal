/**
 * Admin sign-in with an emailed code (mounted on /admin before requireAdmin). Same file in both portals.
 *
 *   GET/POST /admin/login          enter email
 *   GET/POST /admin/login/verify   enter the 6-digit code
 *   POST     /admin/login/resend   send a fresh code
 *   GET      /admin/logout
 *
 * Codes: 6 digits, 10-minute expiry, single use, stored as an HMAC, 5 attempts, a new code cancels older ones,
 * at most 3 codes per admin per 15 minutes, plus a per-IP limit. The screen never says whether an email
 * belongs to an admin; only active admins (and ADMIN_OWNER_EMAIL) are emailed.
 */
const crypto = require('crypto');
const express = require('express');
const supabase = require('../lib/supabase');
const PROGRAM = require('../lib/program');
const admin = require('../middleware/admin');
const sendEmail = require('../lib/postmark');
const { logAdmin } = require('../lib/audit');

const router = express.Router();
const NAME = 'Secure Vendor';

const CODE_TTL_MS = 10 * 60 * 1000;
const MAX_ATTEMPTS = 5;
const MAX_CODES_PER_WINDOW = 3;
const WINDOW_MS = 15 * 60 * 1000;
const MAX_PER_IP = 20;
const GENERIC = 'That code is incorrect or has expired. Check the code, or request a new one.';

const normEmail = v => (typeof v === 'string' ? v.trim().toLowerCase() : '');
const validEmail = v => v.length <= 254 && /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/.test(v);
const hashFor = (adminId, code) => crypto.createHmac('sha256', String(process.env.JWT_SECRET)).update(`admin-code:${adminId}:${code}`).digest('hex');

// Per-IP limit on requests and code attempts (in memory; a restart clears it).
const hits = new Map();
function limited(ip) {
  const now = Date.now();
  const list = (hits.get(ip) || []).filter(t => now - t < WINDOW_MS);
  list.push(now);
  hits.set(ip, list);
  return list.length > MAX_PER_IP;
}

const page = (res, view, status, data) => res.status(status).render(view, { pageTitle: 'Admin sign in', hideLogout: true, error: null, email: '', resent: false, ...data });

async function adminForSignIn(email, { create = false } = {}) {
  const { data, error } = await supabase.from('portal_admins').select('*').eq('email', email).maybeSingle();
  if (error) throw new Error(`Admin lookup: ${error.message}`);
  if (data) return data.status === 'active' || email === admin.ownerEmail() ? data : null;
  if (!create || email !== admin.ownerEmail()) return null;
  const { data: made, error: insErr } = await supabase.from('portal_admins').insert({ email, name: email.split('@')[0] }).select('*').single();
  if (insErr) throw new Error(`Create owner admin: ${insErr.message}`);
  return made;
}

// Runs after the response is sent, so timing doesn't reveal whether the email belongs to an admin.
async function issueCode(email, ip) {
  try {
    const a = await adminForSignIn(email, { create: true });
    if (!a) return;
    const since = new Date(Date.now() - WINDOW_MS).toISOString();
    const { count } = await supabase.from('portal_admin_login_codes').select('id', { count: 'exact', head: true }).eq('admin_id', a.id).gte('created_at', since);
    if ((count || 0) >= MAX_CODES_PER_WINDOW) return;
    await supabase.from('portal_admin_login_codes').update({ used_at: new Date().toISOString() }).eq('admin_id', a.id).is('used_at', null);
    const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
    const { error } = await supabase.from('portal_admin_login_codes').insert({
      admin_id: a.id, code_hash: hashFor(a.id, code), expires_at: new Date(Date.now() + CODE_TTL_MS).toISOString(), ip,
    });
    if (error) throw new Error(`Admin code insert: ${error.message}`);
    await sendEmail({
      _internal: true, To: a.email, Tag: 'admin-sign-in-code',
      Subject: `${code} is your ${NAME} admin code`,
      TextBody: `Your ${NAME} admin sign-in code is ${code}.\n\nIt expires in 10 minutes. If you didn't ask for it, you can ignore this email.`,
      HtmlBody: `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;color:#1F2937;line-height:1.6"><p>Your ${NAME} admin sign-in code:</p><p style="font-size:28px;font-weight:700;letter-spacing:4px;margin:12px 0">${code}</p><p style="color:#6B7280">It expires in 10 minutes. If you didn't ask for it, you can ignore this email.</p></div>`,
    });
  } catch (err) {
    console.error('Issuing admin sign-in code failed:', err.message);
  }
}

router.get('/login', async (req, res, next) => {
  try {
    if (await admin.currentAdmin(req)) return res.redirect('/admin');
    page(res, 'admin/login', 200, {});
  } catch (err) { next(err); }
});

router.post('/login', (req, res) => {
  const email = normEmail(req.body.email);
  if (limited(req.ip)) return page(res, 'admin/login', 429, { error: 'Too many sign-in requests. Please wait 15 minutes and try again.', email });
  if (!validEmail(email)) return page(res, 'admin/login', 422, { error: 'Please enter a valid email address.', email });
  admin.setLoginEmail(res, email);
  res.redirect(303, '/admin/login/verify');
  setImmediate(() => issueCode(email, req.ip));
});

router.get('/login/verify', (req, res) => {
  const email = admin.readLoginEmail(req);
  if (!email) return res.redirect('/admin/login');
  page(res, 'admin/verify', 200, { email, resent: req.query.resent === '1' });
});

router.post('/login/resend', (req, res) => {
  const email = admin.readLoginEmail(req);
  if (!email) return res.redirect(303, '/admin/login');
  if (limited(req.ip)) return page(res, 'admin/verify', 429, { error: 'Too many requests. Please wait 15 minutes and try again.', email });
  admin.setLoginEmail(res, email);
  res.redirect(303, '/admin/login/verify?resent=1');
  setImmediate(() => issueCode(email, req.ip));
});

router.post('/login/verify', async (req, res, next) => {
  const email = admin.readLoginEmail(req);
  if (!email) return res.redirect(303, '/admin/login');
  const code = typeof req.body.code === 'string' ? req.body.code.replace(/\D/g, '') : '';
  const fail = (message, status = 401) => page(res, 'admin/verify', status, { error: message, email });
  try {
    if (limited(req.ip)) return fail('Too many attempts. Please wait 15 minutes and try again.', 429);
    if (code.length !== 6) return fail('Please enter the 6-digit code from your email.', 422);
    const a = await adminForSignIn(email);
    if (!a) return fail(GENERIC);
    const { data: row, error } = await supabase.from('portal_admin_login_codes').select('id, code_hash, attempts')
      .eq('admin_id', a.id).is('used_at', null).gt('expires_at', new Date().toISOString())
      .order('created_at', { ascending: false }).limit(1).maybeSingle();
    if (error) throw new Error(`Admin code lookup: ${error.message}`);
    if (!row) return fail(GENERIC);
    if (row.attempts >= MAX_ATTEMPTS) return fail('Too many incorrect attempts. Please request a new code.', 429);

    const given = Buffer.from(hashFor(a.id, code), 'hex');
    const want = Buffer.from(row.code_hash, 'hex');
    if (given.length !== want.length || !crypto.timingSafeEqual(given, want)) {
      const attempts = row.attempts + 1;
      await supabase.from('portal_admin_login_codes')
        .update({ attempts, ...(attempts >= MAX_ATTEMPTS ? { used_at: new Date().toISOString() } : {}) }).eq('id', row.id).eq('attempts', row.attempts);
      await logAdmin(req, 'admin_login_failed', { detail: { attempts } }, a);
      return fail(attempts >= MAX_ATTEMPTS ? 'Too many incorrect attempts. Please request a new code.' : GENERIC);
    }
    const { data: used } = await supabase.from('portal_admin_login_codes').update({ used_at: new Date().toISOString() })
      .eq('id', row.id).is('used_at', null).select('id').maybeSingle();
    if (!used) return fail(GENERIC);

    // The owner is always active (signing in switches a disabled owner row back on).
    await supabase.from('portal_admins').update({ last_login_at: new Date().toISOString(), ...(a.status !== 'active' ? { status: 'active' } : {}) }).eq('id', a.id);
    await logAdmin(req, 'admin_login', {}, a);
    admin.clearLoginEmail(res);
    admin.setSession(res, a);
    return res.redirect(303, '/admin');
  } catch (err) { return next(err); }
});

router.get('/logout', async (req, res, next) => {
  try {
    const a = await admin.currentAdmin(req);
    admin.clearSession(res);
    if (a) await logAdmin(req, 'admin_logout', {}, a);
    res.redirect('/admin/login');
  } catch (err) { next(err); }
});

module.exports = router;
