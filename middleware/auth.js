/**
 * Member session (sign-in by emailed code, routes/auth.js). Same file in both portals.
 * Signed token in an httpOnly cookie with its own audience, so an admin token can never pass as a member.
 */
const jwt = require('jsonwebtoken');
const supabase = require('../lib/supabase');
const PROGRAM = require('../lib/program');

const P = 'sv';
const COOKIE = `${P}_session`;
const LOGIN_COOKIE = `${P}_login`;
const AUD = `${P}-member`;
const DAYS = 7;
const secure = () => process.env.NODE_ENV === 'production';

function setSession(res, user) {
  const token = jwt.sign({ id: user.id, email: user.email, company_name: user.company_name }, process.env.JWT_SECRET, { expiresIn: `${DAYS}d`, audience: AUD });
  res.cookie(COOKIE, token, { httpOnly: true, secure: secure(), sameSite: 'lax', maxAge: DAYS * 24 * 60 * 60 * 1000 });
}
const clearSession = res => res.clearCookie(COOKIE);

function readSession(req) {
  const token = req.cookies[COOKIE];
  if (!token) return null;
  try {
    const s = jwt.verify(token, process.env.JWT_SECRET, { audience: AUD });
    return typeof s.id === 'string' ? s : null;
  } catch { return null; }
}

function setLoginEmail(res, email) {
  res.cookie(LOGIN_COOKIE, jwt.sign({ email }, process.env.JWT_SECRET, { expiresIn: '20m', audience: `${AUD}-login` }),
    { httpOnly: true, secure: secure(), sameSite: 'lax', path: '/login', maxAge: 20 * 60 * 1000 });
}
function readLoginEmail(req) {
  const token = req.cookies[LOGIN_COOKIE];
  if (!token) return null;
  try { return jwt.verify(token, process.env.JWT_SECRET, { audience: `${AUD}-login` }).email; } catch { return null; }
}
const clearLoginEmail = res => res.clearCookie(LOGIN_COOKIE, { path: '/login' });

function requireAuth(req, res, next) {
  const s = readSession(req);
  if (!s) {
    clearSession(res);
    return res.redirect('/login');
  }
  req.user = s;
  const userId = s.id;

  // Sidebar: is the member's renewal open (lib/renewals.js)? Fetched alongside the unread count.
  // The same lookup confirms the member still exists: a session left over from a deleted member is signed out.
  let gone = false;
  const renewalReady = supabase.from(`${P}_users`).select('renewal_cycle_date, renewal_processed_for, closed_at').eq('id', userId).maybeSingle()
    .then(({ data, error }) => {
      if (!error && !data) gone = true;
      res.locals.renewalOpen = !!(data && data.renewal_cycle_date && data.renewal_processed_for !== data.renewal_cycle_date && !data.closed_at);
    }, () => { res.locals.renewalOpen = false; });
  const done = () => renewalReady.then(() => {
    if (!gone) return next();
    clearSession(res);
    res.redirect('/login');
  });

  // Unread message count for the sidebar badge.
  supabase.from('conversations').select('id')
    .or(`and(participant_1_id.eq.${userId},participant_1_program.eq.${PROGRAM}),and(participant_2_id.eq.${userId},participant_2_program.eq.${PROGRAM})`)
    .then(async ({ data: convs }) => {
      if (!convs || convs.length === 0) { res.locals.unreadCount = 0; return done(); }
      const { count } = await supabase.from('messages').select('*', { count: 'exact', head: true })
        .in('conversation_id', convs.map(c => c.id)).eq('read', false).neq('sender_id', userId);
      res.locals.unreadCount = count || 0;
      done();
    })
    .catch(() => { res.locals.unreadCount = 0; done(); });
}

module.exports = { requireAuth, setSession, clearSession, readSession, setLoginEmail, readLoginEmail, clearLoginEmail };
