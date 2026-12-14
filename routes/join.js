/**
 * Join form on the public site (securevendor.org/join or securebroker.org/join) -> member onboarding.
 *
 * The site's form posts multipart/form-data here with fetch(). Fields:
 *   company_name, first_name, last_name, email, website, message (optional), logo (file)
 *   fax  - honeypot, must be empty (hidden from people)
 *   t    - when the form was loaded (ms since epoch); submissions faster than 3 seconds are bots
 *   cf-turnstile-response - only checked when TURNSTILE_SECRET_KEY is set
 *
 * On success it answers { ok: true } right away and runs the onboarding in lib/onboarding.js:
 *   portal user, logo, directory, welcome email, summary to admin.
 *
 * Spam protection and allowed origins: lib/form-guard.js.
 */
const express = require('express');
const multer = require('multer');
const { onboard, normalizeUrl } = require('../lib/onboarding');
const guard = require('../lib/form-guard');

const router = express.Router();

const MAX_LOGO_BYTES = 5 * 1024 * 1024;
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_LOGO_BYTES, files: 1, fields: 20 } });

// ---------- helpers ----------

// Identify the logo by its bytes, not the browser's claim. SVG is not accepted: it can carry scripts,
// and logos are published on the site.
function logoType(buf) {
  if (buf.length > 8 && buf.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { ext: 'png', contentType: 'image/png' };
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { ext: 'jpg', contentType: 'image/jpeg' };
  if (buf.length > 12 && buf.slice(0, 4).toString('ascii') === 'RIFF' && buf.slice(8, 12).toString('ascii') === 'WEBP') return { ext: 'webp', contentType: 'image/webp' };
  return null;
}

const str = (v, max) => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').slice(0, max) : '');

// At most 5 join submissions per IP per hour.
const rateLimited = guard.rateLimiter(5, 60 * 60 * 1000);

// ---------- route ----------

router.options('/', (req, res) => guard.preflight(req, res));

router.post('/', (req, res) => {
  guard.cors(req, res);
  const fail = (status, error) => res.status(status).json({ ok: false, error });
  if (!guard.originOk(req)) return fail(403, 'Submissions are only accepted from the join page.');

  upload.single('logo')(req, res, async (upErr) => {
    if (upErr) {
      if (upErr.code === 'LIMIT_FILE_SIZE') return fail(400, 'Your logo must be 5 MB or smaller.');
      return fail(400, 'We couldn’t read that upload. Please try again.');
    }
    try {
      const b = req.body || {};

      // Bots: answer as if it worked and do nothing.
      if (guard.looksLikeBot(b)) return res.json({ ok: true });

      if (rateLimited(req.ip)) return fail(429, 'Too many submissions. Please try again later.');
      if (!(await guard.turnstileOk(b['cf-turnstile-response'], req.ip))) return fail(400, 'Please complete the verification and try again.');

      const sub = {
        companyName: str(b.company_name, 200),
        firstName: str(b.first_name, 100),
        lastName: str(b.last_name, 100),
        email: str(b.email, 254).toLowerCase(),
        website: normalizeUrl(str(b.website, 300)),
        message: typeof b.message === 'string' ? b.message.trim().slice(0, 2000) : '',
        programPartnerRaw: null,
        logo: null,
      };

      const missing = [];
      if (!sub.companyName) missing.push('company name');
      if (!sub.firstName) missing.push('first name');
      if (!sub.lastName) missing.push('last name');
      if (!sub.email) missing.push('email');
      if (!str(b.website, 300)) missing.push('website');
      if (!req.file) missing.push('logo');
      if (missing.length) return fail(400, `Please add your ${missing.join(', ')}.`);
      if (!guard.EMAIL_RE.test(sub.email)) return fail(400, 'Please enter a valid email address.');
      if (!sub.website) return fail(400, 'Please enter a valid website, like yourcompany.com.');

      const type = logoType(req.file.buffer);
      if (!type) return fail(400, 'Your logo must be a PNG, JPG or WebP image.');
      const logoFile = { buffer: req.file.buffer, ...type };

      res.json({ ok: true });
      onboard(sub, { logoFile }).catch(e => console.error('Join onboarding crashed:', e));
    } catch (e) {
      console.error('Join form failed:', e);
      if (!res.headersSent) fail(500, 'Something went wrong. Please try again, or email us if it keeps happening.');
    }
  });
});

module.exports = router;
module.exports._test = { logoType };
