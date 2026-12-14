/**
 * Customer email switch. While "Customer emails" is off on /admin/settings, no email reaches a member or
 * applicant, whatever their stage or status. Only internal addresses get through: ONBOARDING_NOTIFY_EMAIL,
 * CHECKIN_CC, anything in INTERNAL_EMAILS (comma-separated) and any @aquamark.io address. Customer
 * recipients are dropped from To, Cc and Bcc; if nobody is left, the email is skipped and logged.
 *
 * Admin sign-in codes are sent with _internal: true, so they always go out (they only ever go to admins).
 *
 * guard(msg) takes Postmark fields and resolves to them with only allowed recipients, or null to skip.
 */
const settings = require('./settings');

function internalAddresses() {
  return [process.env.ONBOARDING_NOTIFY_EMAIL, process.env.CHECKIN_CC || 'christina@aquamark.io',
    ...(process.env.INTERNAL_EMAILS || '').split(',')]
    .map(s => String(s || '').trim().toLowerCase()).filter(Boolean);
}

function isInternal(addr) {
  const m = String(addr).match(/<([^>]+)>/);
  const email = (m ? m[1] : String(addr)).trim().toLowerCase();
  return email.endsWith('@aquamark.io') || internalAddresses().includes(email);
}

function keep(list) {
  if (!list) return '';
  return String(list).split(',').map(s => s.trim()).filter(Boolean).filter(isInternal).join(', ');
}

async function guard(msg) {
  const { _internal, ...rest } = msg;
  if (_internal) return rest;
  if (await settings.get('customer_emails')) return rest;
  const out = { ...rest, To: keep(rest.To), Cc: keep(rest.Cc), Bcc: keep(rest.Bcc) };
  if (!out.Cc) delete out.Cc;
  if (!out.Bcc) delete out.Bcc;
  if (!out.To) {
    console.log(`[email-guard] skipped customer email "${rest.Subject}" (customer emails are off)`);
    return null;
  }
  return out;
}

module.exports = { guard, isInternal };
