/**
 * Send one email through Postmark from ONBOARDING_FROM_EMAIL (outbound stream).
 * msg: Postmark fields, e.g. { To, Subject, TextBody, HtmlBody, ReplyTo, Tag }. Throws on failure.
 */
async function postmark(msg) {
  msg = await require('./email-guard').guard(msg);
  if (!msg) return;
  const res = await fetch('https://api.postmarkapp.com/email', {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'X-Postmark-Server-Token': process.env.POSTMARK_SERVER_TOKEN },
    body: JSON.stringify({ From: process.env.ONBOARDING_FROM_EMAIL, MessageStream: 'outbound', ...msg }),
  });
  if (!res.ok) throw new Error(`Postmark: ${res.status} ${await res.text()}`);
}

module.exports = postmark;
