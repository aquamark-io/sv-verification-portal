/**
 * Member sign-in with an emailed code (no passwords). Same file in both portals.
 *
 *   GET/POST /login          enter email
 *   GET/POST /login/verify   enter the 6-digit code
 *   POST     /login/resend   send a fresh code
 *   GET      /logout
 *
 * Codes: 6 digits, 15-minute expiry, single use, stored as an HMAC, 5 attempts, a new code cancels older ones,
 * at most 3 codes per member per 15 minutes, plus a per-IP limit. The screen never says whether an email has an
 * account. Sign-in codes are sent even while "Customer emails" is off: the member asked for it just now.
 */
const crypto = require('crypto');
const express = require('express');
const supabase = require('../lib/supabase');
const PROGRAM = require('../lib/program');
const session = require('../middleware/auth');
const sendEmail = require('../lib/postmark');
const emailLayout = require('../lib/email-layout');

const router = express.Router();
const P = 'sv';
const USERS = `${P}_users`;
const NAME = 'Secure Vendor';

const CODE_TTL_MS = 15 * 60 * 1000;
const MAX_ATTEMPTS = 5;
const MAX_CODES_PER_WINDOW = 3;
const WINDOW_MS = 15 * 60 * 1000;
const MAX_PER_IP = 30;
const GENERIC = 'That code is incorrect or has expired. Check the code, or request a new one.';

const normEmail = v => (typeof v === 'string' ? v.trim().toLowerCase() : '');
const validEmail = v => v.length <= 254 && /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/.test(v);
const hashFor = (userId, code) => crypto.createHmac('sha256', String(process.env.JWT_SECRET)).update(`member-code:${PROGRAM}:${userId}:${code}`).digest('hex');

const hits = new Map();
function limited(ip) {
  const now = Date.now();
  const list = (hits.get(ip) || []).filter(t => now - t < WINDOW_MS);
  list.push(now);
  hits.set(ip, list);
  return list.length > MAX_PER_IP;
}

const page = (res, status, data) => res.status(status).render('login', { step: 'email', error: null, email: '', resent: false, ...data });

async function memberByEmail(email) {
  const { data, error } = await supabase.from(USERS).select('*').eq('email', email).limit(1);
  if (error) throw new Error(`Member lookup: ${error.message}`);
  return data && data[0] ? data[0] : null;
}

function codeEmail(code) {
  const L = emailLayout(PROGRAM);
  const html = L.layout({
    preheader: `Your sign-in code is ${code}.`,
    heading: 'Your sign-in code',
    bodyHtml: L.p(`Enter this code to sign in to the ${NAME} portal:`)
      + `<p style="font-size:30px;font-weight:700;letter-spacing:6px;margin:8px 0 18px;color:#111827;">${code}</p>`
      + L.p('It expires in 15 minutes. If you didn&rsquo;t ask for it, you can ignore this email.'),
  });
  return {
    Subject: `${code} is your ${NAME} sign-in code`,
    HtmlBody: html,
    TextBody: `Your ${NAME} sign-in code is ${code}.\n\nIt expires in 15 minutes. If you didn't ask for it, you can ignore this email.`,
  };
}

// Runs after the response is sent, so timing doesn't reveal whether the email has an account.
async function issueCode(email, ip) {
  try {
    const user = await memberByEmail(email);
    if (!user) return;
    const since = new Date(Date.now() - WINDOW_MS).toISOString();
    const { count } = await supabase.from('portal_member_login_codes').select('id', { count: 'exact', head: true })
      .eq('program', PROGRAM).eq('user_id', user.id).gte('created_at', since);
    if ((count || 0) >= MAX_CODES_PER_WINDOW) return;
    await supabase.from('portal_member_login_codes').update({ used_at: new Date().toISOString() })
      .eq('program', PROGRAM).eq('user_id', user.id).is('used_at', null);
    const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
    const { error } = await supabase.from('portal_member_login_codes').insert({
      program: PROGRAM, user_id: user.id, code_hash: hashFor(user.id, code), expires_at: new Date(Date.now() + CODE_TTL_MS).toISOString(), ip,
    });
    if (error) throw new Error(`Code insert: ${error.message}`);
    await sendEmail({ _internal: true, To: user.email, Tag: 'member-sign-in-code', ...codeEmail(code) });
  } catch (err) {
    console.error('Issuing member sign-in code failed:', err.message);
  }
}

router.get('/', (req, res) => res.redirect('/login'));

router.get('/login', (req, res) => {
  if (session.readSession(req)) return res.redirect('/portal');
  page(res, 200, {});
});

router.post('/login', (req, res) => {
  const email = normEmail(req.body.email);
  if (limited(req.ip)) return page(res, 429, { error: 'Too many sign-in requests. Please wait 15 minutes and try again.', email });
  if (!validEmail(email)) return page(res, 422, { error: 'Please enter a valid email address.', email });
  session.setLoginEmail(res, email);
  res.redirect(303, '/login/verify');
  setImmediate(() => issueCode(email, req.ip));
});

router.get('/login/verify', (req, res) => {
  const email = session.readLoginEmail(req);
  if (!email) return res.redirect('/login');
  page(res, 200, { step: 'code', email, resent: req.query.resent === '1' });
});

router.post('/login/resend', (req, res) => {
  const email = session.readLoginEmail(req);
  if (!email) return res.redirect(303, '/login');
  if (limited(req.ip)) return page(res, 429, { step: 'code', email, error: 'Too many requests. Please wait 15 minutes and try again.' });
  session.setLoginEmail(res, email);
  res.redirect(303, '/login/verify?resent=1');
  setImmediate(() => issueCode(email, req.ip));
});

router.post('/login/verify', async (req, res) => {
  const email = session.readLoginEmail(req);
  if (!email) return res.redirect(303, '/login');
  const code = typeof req.body.code === 'string' ? req.body.code.replace(/\D/g, '') : '';
  const fail = (message, status = 401) => page(res, status, { step: 'code', email, error: message });
  try {
    if (limited(req.ip)) return fail('Too many attempts. Please wait 15 minutes and try again.', 429);
    if (code.length !== 6) return fail('Please enter the 6-digit code from your email.', 422);
    const user = await memberByEmail(email);
    if (!user) return fail(GENERIC);
    const { data: row, error } = await supabase.from('portal_member_login_codes').select('id, code_hash, attempts')
      .eq('program', PROGRAM).eq('user_id', user.id).is('used_at', null).gt('expires_at', new Date().toISOString())
      .order('created_at', { ascending: false }).limit(1).maybeSingle();
    if (error) throw new Error(`Code lookup: ${error.message}`);
    if (!row) return fail(GENERIC);
    if (row.attempts >= MAX_ATTEMPTS) return fail('Too many incorrect attempts. Please request a new code.', 429);
    const given = Buffer.from(hashFor(user.id, code), 'hex');
    const want = Buffer.from(row.code_hash, 'hex');
    if (given.length !== want.length || !crypto.timingSafeEqual(given, want)) {
      const attempts = row.attempts + 1;
      await supabase.from('portal_member_login_codes')
        .update({ attempts, ...(attempts >= MAX_ATTEMPTS ? { used_at: new Date().toISOString() } : {}) }).eq('id', row.id).eq('attempts', row.attempts);
      return fail(attempts >= MAX_ATTEMPTS ? 'Too many incorrect attempts. Please request a new code.' : GENERIC);
    }
    const { data: used } = await supabase.from('portal_member_login_codes').update({ used_at: new Date().toISOString() })
      .eq('id', row.id).is('used_at', null).select('id').maybeSingle();
    if (!used) return fail(GENERIC);

    session.clearLoginEmail(res);
    session.setSession(res, user);
    res.redirect(303, '/portal');
  } catch (err) {
    console.error('Login error:', err);
    fail('Something went wrong. Please try again.', 500);
  }
});

router.get('/logout', (req, res) => {
  session.clearSession(res);
  res.redirect('/login');
});

module.exports = router;
