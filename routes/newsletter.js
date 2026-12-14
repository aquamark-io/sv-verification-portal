/**
 * "Stay informed" newsletter box on the site's home page -> email to the admin (Postmark).
 * The admin adds the address to Outseta by hand, so nothing is stored here.
 *
 * Fields: email, list ("newsletter" or "waitlist", default newsletter), plus the shared spam fields
 * (fax honeypot, t) - see lib/form-guard.js. "waitlist" is the Secure Vendor Join page while enrollment is closed.
 */
const express = require('express');
const multer = require('multer');
const guard = require('../lib/form-guard');
const emailLayout = require('../lib/email-layout');
const PROGRAM = require('../lib/program');
const postmark = require('../lib/postmark');

const router = express.Router();
const fieldsOnly = multer().none();

// Other program sites whose newsletter box posts here: origin -> program name shown in the email.
const OTHER_SITES = {};
const EXTRA_ORIGINS = Object.keys(OTHER_SITES);

// At most 5 signups per IP per hour.
const rateLimited = guard.rateLimiter(5, 60 * 60 * 1000);

const LISTS = {
  newsletter: { label: 'Newsletter signup', intro: 'Someone signed up for the newsletter on the website. Add them to Outseta.' },
  waitlist: { label: 'Waitlist signup', intro: 'Someone joined the waitlist on the Join page. Let them know when enrollment opens.' },
};

function signupEmail(email, programName, list = 'newsletter') {
  const L = emailLayout(PROGRAM);
  const name = programName || L.brand.name;
  const kind = LISTS[list] || LISTS.newsletter;
  const when = new Date().toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'America/Los_Angeles' }) + ' PT';
  const intro = kind.intro;
  return {
    Subject: `${name}: ${kind.label}, ${email}`,
    TextBody: [intro, '', `Email: ${email}`, `When: ${when}`].join('\n'),
    HtmlBody: L.layout({
      preheader: `${kind.label}: ${email}`,
      heading: `${name} ${kind.label.toLowerCase()}`,
      bodyHtml: L.p(L.esc(intro)) + L.details([['Email', L.esc(email)], ['When', L.esc(when)]]),
    }),
  };
}


router.options('/', (req, res) => guard.preflight(req, res, EXTRA_ORIGINS));

router.post('/', (req, res) => {
  guard.cors(req, res, EXTRA_ORIGINS);
  const fail = (status, error) => res.status(status).json({ ok: false, error });
  if (!guard.originOk(req, EXTRA_ORIGINS)) return fail(403, 'Signups are only accepted from the website.');

  fieldsOnly(req, res, async (err) => {
    if (err) return fail(400, 'We couldn’t read that. Please try again.');
    try {
      const b = req.body || {};
      if (guard.looksLikeBot(b)) return res.json({ ok: true });
      if (rateLimited(req.ip)) return fail(429, 'Too many signups. Please try again later.');
      if (!(await guard.turnstileOk(b['cf-turnstile-response'], req.ip))) return fail(400, 'Please complete the verification and try again.');

      const email = (typeof b.email === 'string' ? b.email.trim() : '').toLowerCase().slice(0, 254);
      if (!guard.EMAIL_RE.test(email)) return fail(400, 'Please enter a valid email address.');
      if (!process.env.ONBOARDING_NOTIFY_EMAIL) throw new Error('ONBOARDING_NOTIFY_EMAIL not set');

      // Sent before answering, so the person only sees "subscribed" if the email to the admin went out.
      const otherProgram = OTHER_SITES[req.get('origin')];
      const list = b.list === 'waitlist' ? 'waitlist' : 'newsletter';
      await postmark({ To: process.env.ONBOARDING_NOTIFY_EMAIL, Tag: `${list}-signup${otherProgram ? '-other' : ''}`, ...signupEmail(email, otherProgram, list) });
      res.json({ ok: true });
    } catch (e) {
      console.error('Newsletter signup failed:', e.message);
      if (!res.headersSent) fail(500, 'Something went wrong. Please try again.');
    }
  });
});

module.exports = router;
module.exports._test = { signupEmail };
