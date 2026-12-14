/**
 * "Send us a message" form on the program site's Contact page -> email to the admin (Postmark), Reply-To the sender.
 * Nothing is stored.
 *
 * Fields: name (optional), email, message, plus the shared spam fields (fax honeypot, t) - see lib/form-guard.js.
 */
const express = require('express');
const multer = require('multer');
const guard = require('../lib/form-guard');
const emailLayout = require('../lib/email-layout');
const PROGRAM = require('../lib/program');
const postmark = require('../lib/postmark');

const router = express.Router();
const fieldsOnly = multer().none();

// Other program sites whose contact form posts here: origin -> program name shown in the email.
const OTHER_SITES = {};
const EXTRA_ORIGINS = Object.keys(OTHER_SITES);

// At most 5 messages per IP per hour.
const rateLimited = guard.rateLimiter(5, 60 * 60 * 1000);

function messageEmail({ name, email, message }, programName) {
  const L = emailLayout(PROGRAM);
  const program = programName || L.brand.name;
  const when = new Date().toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'America/Los_Angeles' }) + ' PT';
  const who = name ? `${name} <${email}>` : email;
  const intro = `New message from the ${program} contact page. Reply to this email to answer ${name || email}.`;
  return {
    Subject: `${program}: Message from ${name || email}`,
    ReplyTo: email,
    TextBody: [intro, '', `From: ${who}`, `When: ${when}`, '', message].join('\n'),
    HtmlBody: L.layout({
      preheader: message.slice(0, 120),
      heading: `${program} contact message`,
      bodyHtml: L.p(L.esc(intro)) + L.details([['From', L.esc(who)], ['When', L.esc(when)]])
        + `<p style="margin:0 0 16px; font-family:Helvetica, Arial, sans-serif; font-size:15px; line-height:23px; color:#1F2937; white-space:pre-wrap;">${L.esc(message)}</p>`,
    }),
  };
}

router.options('/', (req, res) => guard.preflight(req, res, EXTRA_ORIGINS));

router.post('/', (req, res) => {
  guard.cors(req, res, EXTRA_ORIGINS);
  const fail = (status, error) => res.status(status).json({ ok: false, error });
  if (!guard.originOk(req, EXTRA_ORIGINS)) return fail(403, 'Messages are only accepted from the contact page.');

  fieldsOnly(req, res, async (err) => {
    if (err) return fail(400, 'We couldn’t read that. Please try again.');
    try {
      const b = req.body || {};
      if (guard.looksLikeBot(b)) return res.json({ ok: true });
      if (rateLimited(req.ip)) return fail(429, 'Too many messages. Please try again later, or call us.');
      if (!(await guard.turnstileOk(b['cf-turnstile-response'], req.ip))) return fail(400, 'Please complete the verification and try again.');

      const name = typeof b.name === 'string' ? b.name.trim().replace(/\s+/g, ' ').slice(0, 120) : '';
      const email = (typeof b.email === 'string' ? b.email.trim() : '').toLowerCase().slice(0, 254);
      const message = typeof b.message === 'string' ? b.message.trim().slice(0, 5000) : '';
      if (!guard.EMAIL_RE.test(email)) return fail(400, 'Please enter a valid email address.');
      if (!message) return fail(400, 'Please write a message.');
      if (!process.env.ONBOARDING_NOTIFY_EMAIL) throw new Error('ONBOARDING_NOTIFY_EMAIL not set');

      const other = OTHER_SITES[req.get('origin')];
      await postmark({ To: process.env.ONBOARDING_NOTIFY_EMAIL, Tag: `site-message${other ? '-other' : ''}`, ...messageEmail({ name, email, message }, other) });
      res.json({ ok: true });
    } catch (e) {
      console.error('Site contact message failed:', e.message);
      if (!res.headersSent) fail(500, 'Something went wrong. Please try again, or email info@aquamark.io.');
    }
  });
});

module.exports = router;
module.exports._test = { messageEmail };
