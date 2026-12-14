/**
 * Shared protection for the public forms on the program's site (join, newsletter), which post here with fetch().
 *   - Only the program's own site may submit (browsers always send Origin on a cross-site post)
 *   - Honeypot field "fax" must be empty; "t" (when the form loaded) must be at least 3 seconds ago
 *   - Per-IP rate limit (in memory; resets on restart, which is fine at this volume)
 *   - Cloudflare Turnstile, only when TURNSTILE_SECRET_KEY is set
 *
 * Env vars (optional):
 *   JOIN_ALLOWED_ORIGINS   comma-separated site origins allowed to post (defaults to the program's site)
 *   TURNSTILE_SECRET_KEY   Cloudflare Turnstile secret; when set, forms must pass the check
 */
const PROGRAM = require('./program');

const SITE = 'securevendor.org';
const ALLOWED_ORIGINS = (process.env.JOIN_ALLOWED_ORIGINS || `https://${SITE},https://www.${SITE}`)
  .split(',').map(s => s.trim()).filter(Boolean);

// extra: more origins one form accepts (e.g. the Secure Vendor site posting to the newsletter).
function cors(req, res, extra = []) {
  const origin = req.get('origin');
  if (origin && (ALLOWED_ORIGINS.includes(origin) || extra.includes(origin))) {
    res.set('Access-Control-Allow-Origin', origin);
    res.set('Vary', 'Origin');
  }
}

// False when a browser on another website posts the form.
function originOk(req, extra = []) {
  const origin = req.get('origin');
  return !origin || ALLOWED_ORIGINS.includes(origin) || extra.includes(origin);
}

// Bots fill the hidden field or submit instantly.
function looksLikeBot(body) {
  const b = body || {};
  const loadedAt = Number(b.t);
  return (typeof b.fax === 'string' && b.fax.trim() !== '') || (loadedAt > 0 && Date.now() - loadedAt < 3000);
}

// rateLimiter(5, 60 * 60 * 1000) -> (ip) => true once that IP goes over 5 in the window
function rateLimiter(max, windowMs) {
  const hits = new Map();
  return function limited(ip) {
    const now = Date.now();
    const recent = (hits.get(ip) || []).filter(t => now - t < windowMs);
    recent.push(now);
    hits.set(ip, recent);
    if (hits.size > 5000) for (const [k, v] of hits) if (!v.some(t => now - t < windowMs)) hits.delete(k);
    return recent.length > max;
  };
}

async function turnstileOk(token, ip) {
  const secret = process.env.TURNSTILE_SECRET_KEY;
  if (!secret) return true;
  if (!token) return false;
  try {
    const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ secret, response: token, remoteip: ip || '' }),
    });
    const data = await res.json();
    return data.success === true;
  } catch (e) {
    console.error('Turnstile check failed:', e.message);
    return false;
  }
}

// OPTIONS handler for a form route.
function preflight(req, res, extra = []) {
  cors(req, res, extra);
  res.set('Access-Control-Allow-Methods', 'POST');
  res.sendStatus(204);
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i;

module.exports = { ALLOWED_ORIGINS, cors, originOk, looksLikeBot, rateLimiter, turnstileOk, preflight, EMAIL_RE };
