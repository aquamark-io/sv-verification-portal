/**
 * Emails to members when a final review is sent.
 * All use the branded layout (lib/email-layout.js): pending notice, certified congratulations,
 * and the section-cleared email.
 */
const PORTAL_LOGIN = 'https://portal.securevendor.org/login';

const emailLayout = require('../email-layout');
const PROGRAM = require('../program');

const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function pendingEmail(user, openCount) {
  const L = emailLayout(PROGRAM);
  const items = `${openCount} item${openCount === 1 ? ' is' : 's are'} pending`;
  const html = L.layout({
    preheader: `Your final review is ready. ${items}.`,
    heading: 'Your final review is ready',
    bodyHtml: L.p(`Hi ${esc(user.company_name)} team,`)
      + L.p(`Your ${L.brand.name} final review is ready. <strong style="color:#1F2937;">${items}.</strong>`)
      + L.p('Go to <strong style="color:#1F2937;">&ldquo;Uploads&rdquo;</strong> to review your report.')
      + L.button(PORTAL_LOGIN, 'Open Portal')
      + L.p('Questions? Reply to this email.')
      + L.signoff([L.brand.name]),
  });
  return {
    Subject: `Your ${L.brand.name} final review is ready`,
    HtmlBody: html,
    TextBody: [
      `Hi ${user.company_name} team,`,
      '',
      `Your ${L.brand.name} final review is ready. ${items}.`,
      '',
      `Go to "Uploads" to review your report: ${PORTAL_LOGIN}`,
      '',
      'Questions? Reply to this email.',
      '',
      L.brand.name,
    ].join('\n'),
  };
}

// directoryListed: the member's directory listing shows Certified (so the email can say so).
function certifiedEmail(user, { directoryListed }) {
  const L = emailLayout(PROGRAM);
  const program = L.brand.name;
  const items = [
    'Your digital badge, media kit and final review summary are available in your portal under <strong style="color:#1F2937;">All Uploads</strong>.',
    directoryListed ? 'Your directory listing has been updated to reflect your certified status.' : null,
  ].filter(Boolean);
  const sharing = user.charter
    ? 'As a charter member, you&rsquo;ll be included in our launch press release, and we&rsquo;ll be sharing the milestone with the program&rsquo;s social media and newsletter channels.'
    : 'We&rsquo;ll soon be sharing the milestone with the program&rsquo;s social media and newsletter channels.';

  const html = L.layout({
    preheader: 'Congratulations, your badge, media kit and final review summary are ready in the portal.',
    heading: `Congratulations, you\u2019re ${program} Certified!`,
    bodyHtml: L.p(`Hi ${esc(user.company_name)} team,`)
      + L.p(`You&rsquo;ve officially completed the ${program}&trade; verification process and are now certified.`)
      + L.list(items)
      + L.p(sharing)
      + L.button(PORTAL_LOGIN, 'Open Portal')
      + L.p('Congratulations again on this achievement.')
      + L.signoff([`${program} Team`]),
  });

  const text = [
    `Hi ${user.company_name} team,`,
    '',
    `You've officially completed the ${program} verification process and are now certified.`,
    '',
    ...items.map(t => '- ' + t.replace(/<[^>]+>/g, '').replace(/&rsquo;/g, '\'')),
    '',
    sharing.replace(/&rsquo;/g, '\''),
    '',
    `Open Portal: ${PORTAL_LOGIN}`,
    '',
    'Congratulations again on this achievement.',
    '',
    `${program} Team`,
  ].join('\n');

  return { Subject: `Congratulations, You're ${program} Certified`, HtmlBody: html, TextBody: text };
}

// When the admin clears a requirement before final review. progress: [{ name, state }] for every
// requirement, state 'cleared' | 'done' (marked complete, under review) | 'open' | 'na' (not required).
// Not-required items are left out of the email.
function sectionClearedEmail(user, sectionName, sectionProgress) {
  const L = emailLayout(PROGRAM);
  const paid = user.payment_status === 'paid';
  const required = sectionProgress.filter(s => s.state !== 'na');
  const allCleared = required.every(s => s.state === 'cleared');
  // Member Fee is the step after Company (required before final review).
  const progress = [...required];
  progress.splice(Math.min(1, progress.length), 0, { name: 'Member Fee', state: paid ? 'paid' : 'open' });
  const open = progress.filter(s => s.state === 'open').map(s => s.name);
  const LABEL = { cleared: 'Cleared', done: 'Under Review', open: 'Open', paid: 'Paid' };
  const COLOR = { cleared: '#1F7A44', done: '#8A6500', open: '#B83A33', paid: '#1F7A44' };
  const ok = st => st === 'cleared' || st === 'paid';
  const row = s => [s.name, `<span style="color:${COLOR[s.state]};${ok(s.state) ? ' font-weight:600;' : ''}">${ok(s.state) ? '&#10003; ' : ''}${LABEL[s.state]}</span>`];
  const next = allCleared
    ? (paid
      ? 'Every requirement is cleared. Use <strong style="color:#1F2937;">Submit for Final Review</strong> on your dashboard.'
      : 'Every requirement is cleared. Once your member fee is on file, use <strong style="color:#1F2937;">Submit for Final Review</strong> on your dashboard.')
    : open.length
      ? `Next up: <strong style="color:#1F2937;">${open.map(esc).join(', ')}</strong>.`
      : 'Your other requirements are with our team, and we&rsquo;ll let you know as each one is cleared.';

  const html = L.layout({
    preheader: `Our team reviewed ${sectionName} and it's cleared. Nothing more is needed there.`,
    heading: `${sectionName} is cleared`,
    bodyHtml: L.p(`Hi ${esc(user.company_name)} team,`)
      + L.p(`Good news: our team reviewed your <strong style="color:#1F2937;">${esc(sectionName)}</strong> evidence and it&rsquo;s cleared. Nothing more is needed there.`)
      + L.details(progress.map(row), 'Your progress')
      + L.p(next)
      + L.button(PORTAL_LOGIN, 'Open Portal')
      + L.p('Questions? Reply to this email.')
      + L.signoff([`${L.brand.name} Team`]),
  });
  const text = [
    `Hi ${user.company_name} team,`,
    '',
    `Good news: our team reviewed your ${sectionName} evidence and it's cleared. Nothing more is needed there.`,
    '',
    'Your progress:',
    ...progress.map(s => `- ${s.name}: ${LABEL[s.state]}`),
    '',
    next.replace(/<[^>]+>/g, '').replace(/&rsquo;/g, '\''),
    '',
    `Open Portal: ${PORTAL_LOGIN}`,
    '',
    'Questions? Reply to this email.',
    '',
    `${L.brand.name} Team`,
  ].join('\n');
  return { Subject: `${sectionName} is cleared`, HtmlBody: html, TextBody: text };
}

module.exports = { pendingEmail, certifiedEmail, sectionClearedEmail, PORTAL_LOGIN };
