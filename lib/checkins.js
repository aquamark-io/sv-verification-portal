/**
 * Member check-in emails (daily job, scripts/checkins.js). Same file in both portals.
 *
 * While a member is working on certification (target date not passed), every 14 days they get one short
 * email, counted from their last email from us (or from enrolling):
 *   checkin    progress: how many requirements are done, what's still open, and their target date
 *   ready      every requirement is done: pay the member fee (if needed) and submit for final review
 * Once the target date has passed:
 *   past_due   sent the day after the target date (once per target date): sign in to take the one 90-day
 *              extension, submit, or leave the program (lib/membership.js)
 *   closed     7 days after the past_due email, if they still haven't acted (taken the extension, submitted or
 *              left), the membership closes, the directory listing is removed (never a Certified one), and the
 *              closed email goes to the member with CHECKIN_CC (default christina@aquamark.io) copied.
 * Taking the extension moves the target date, so the member is no longer past due and nothing closes.
 *
 * Members with checkins_paused get none of this (and are never closed automatically), nor do members who
 * submitted, are under review, certified, declined or closed.
 *
 * member_checkins logs every send (touchpoint + date), so a re-run never sends twice.
 * TEMPLATES also holds the extension and closed emails the admin member page can send.
 *
 * Env: SUPABASE_URL, SUPABASE_SERVICE_KEY, POSTMARK_SERVER_TOKEN, ONBOARDING_FROM_EMAIL,
 *      ONBOARDING_NOTIFY_EMAIL (daily summary), GITHUB_TOKEN (site repo, for the directory)
 */
const supabase = require('./supabase');
const { norm } = require('./directory');
const emailLayout = require('./email-layout');

const PROGRAMS = {
  broker: {
    key: 'broker',
    name: 'Secure Broker',
    usersTable: 'sb_users',
    sectionsTable: 'sb_verification_sections',
    portalUrl: 'https://portal.securebroker.org/login',
    directoryUrl: 'https://securebroker.org/directory/',
    siteRepo: 'aquamark-io/secure-broker-site',
  },
  vendor: {
    key: 'vendor',
    name: 'Secure Vendor',
    usersTable: 'sv_users',
    sectionsTable: 'sv_verification_sections',
    portalUrl: 'https://portal.securevendor.org/login',
    directoryUrl: 'https://securevendor.org/directory/',
    siteRepo: 'aquamark-io/secure-vendor-site',
  },
  funder: {
    key: 'funder',
    name: 'Secure Funder',
    usersTable: 'sf_users',
    sectionsTable: 'sf_verification_sections',
    portalUrl: 'https://portal.securefunder.org/login',
    directoryUrl: 'https://securefunder.org/directory/',
    siteRepo: 'aquamark-io/secure-funder-site',
  },
};

const requirements = require('./requirements');
const membership = require('./membership');

// ---------- dates ----------

function todayPacific() {
  // en-CA formats as YYYY-MM-DD
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(new Date());
}

function daysBetween(fromYmd, toYmd) {
  return Math.round((Date.parse(toYmd + 'T00:00:00Z') - Date.parse(fromYmd + 'T00:00:00Z')) / 86400000);
}

function fmtDate(ymd) {
  return new Date(ymd + 'T00:00:00Z').toLocaleDateString('en-US', {
    year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC',
  });
}

// ---------- email templates ----------
// Blocks: string (paragraph, **bold** allowed), { list: [...] }, { link: url }

function esc(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// Inline **bold** inside an escaped string.
const bold = s => esc(s).replace(/\*\*(.+?)\*\*/g, '<strong style="color:#1F2937;">$1</strong>');

function render(blocks, { program, heading, preheader }) {
  const L = emailLayout(program);
  const html = blocks.map(b => {
    if (typeof b === 'string') return L.p(bold(b));
    if (b.list) return L.list(b.list.map(bold), { ordered: b.ordered });
    if (b.link) return L.p(`<a href="${esc(b.link)}" style="color:${L.brand.color};">${esc(b.link)}</a>`);
    if (b.login) {
      return L.details([
        ['Portal', `<a href="${esc(b.login.portal)}" style="color:${L.brand.color};">${esc(b.login.portal.replace(/^https:\/\//, ''))}</a>`],
        ['Email', esc(b.login.email)],
        ['Sign in', 'Enter your email and we&rsquo;ll send you a code'],
      ], 'Your portal login') + L.button(b.login.portal, 'Open Portal');
    }
    if (b.signoff) return L.signoff([b.signoff]);
    return '';
  }).join('\n');

  const text = blocks.map(b => {
    if (typeof b === 'string') return b.replace(/\*\*(.+?)\*\*/g, '$1');
    if (b.list) return b.list.map((i, n) => `${b.ordered ? `${n + 1}.` : '-'} ${i.replace(/\*\*(.+?)\*\*/g, '$1')}`).join('\n');
    if (b.link) return b.link;
    if (b.login) return `Portal: ${b.login.portal}\nEmail: ${b.login.email}\nSign in: enter your email and we'll send you a code`;
    if (b.signoff) return b.signoff;
    return '';
  }).join('\n\n');

  return { html: L.layout({ preheader, heading, bodyHtml: html }), text };
}

// d: { program, company, target, pending[], done, total, portal, email, extensionUsed, extensionDays }
const TEMPLATES = {
  checkin: d => ({
    subject: `${d.program} account update`,
    heading: 'Checking in',
    blocks: [
      `Hi ${d.company} team,`,
      `You have **${d.done} of ${d.total}** requirements done. Your target date is **${d.target}**.`,
      'Still open:',
      { list: d.pending },
      'Most take a few minutes and one screenshot. Questions? Reply to this email.',
      { login: true },
      { signoff: `${d.program} Team` },
    ],
  }),
  ready: d => ({
    subject: `You're ready for ${d.program} final review`,
    heading: 'Ready for final review',
    blocks: [
      `Hi ${d.company} team,`,
      d.pending.length
        ? 'Every requirement is done. Pay your member fee in the portal, then click **Submit** under Final Review on your dashboard.'
        : 'Every requirement is done. Click **Submit** under Final Review on your dashboard and we\'ll take it from there.',
      `Your target date is **${d.target}**.`,
      { login: true },
      { signoff: `${d.program} Team` },
    ],
  }),
  past_due: d => ({
    subject: `Your ${d.program} target date has passed`,
    heading: 'Your target date has passed',
    blocks: [
      `Hi ${d.company} team,`,
      `Your target date to complete verification was **${d.target}**. To keep our directory accurate, please sign in and choose one of the options noted below.`,
      d.extensionUsed
        ? "You've already used your one extension, so you can submit what you have for final review or leave the program. If you're close, reply to this email."
        : 'You can take a one-time **90-day extension**, or leave the program. You can rejoin any time.',
      { login: true },
      { signoff: `${d.program} Team` },
    ],
  }),
  extension: d => ({
    subject: `Your ${d.program} target date has been extended to ${d.target}`,
    blocks: [
      `Hi ${d.company} team,`,
      `We've extended your target date by **${d.extensionDays} days**. Your new target date is **${d.target}**.`,
      'Still open:',
      { list: d.pending },
      'Questions? Reply to this email.',
      { login: true },
      { signoff: `${d.program} Team` },
    ],
  }),
  closed: d => ({
    subject: `Your ${d.program} membership has closed`,
    blocks: [
      `Hi ${d.company} team,`,
      `Your ${d.program} membership has closed and your listing has been removed from the member directory.`,
      "You're welcome back any time: reply to this email and we'll reopen your membership.",
      { signoff: `${d.program} Team` },
    ],
  }),
};

function buildEmail(template, d) {
  const t = TEMPLATES[template](d);
  // A pending list can be empty; drop the empty list.
  const blocks = t.blocks
    .filter(b => !(b && b.list && !b.list.length))
    .map(b => (b && b.login ? { login: { portal: d.portal, email: d.email } } : b));
  // Preheader: the first sentence after the greeting.
  const preheader = String(blocks.find((b, i) => i > 0 && typeof b === 'string') || '').replace(/\*\*(.+?)\*\*/g, '$1');
  return { subject: t.subject, ...render(blocks, { program: d.program, heading: t.heading || t.subject, preheader }) };
}

// ---------- Postmark ----------

async function postmark(msg) {
  msg = await require('./email-guard').guard(msg);
  if (!msg) return;
  const res = await fetch('https://api.postmarkapp.com/email', {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'X-Postmark-Server-Token': process.env.POSTMARK_SERVER_TOKEN,
    },
    body: JSON.stringify({ From: process.env.ONBOARDING_FROM_EMAIL, MessageStream: 'outbound', ...msg }),
  });
  if (!res.ok) throw new Error(`Postmark: ${res.status} ${await res.text()}`);
}

// ---------- directory removal ----------

// Removes the member's MEMBERS line. Returns { html, result }: 'removed' | 'not_found' |
// 'ambiguous' | 'certified' (never removes a Certified listing). Exported for testing.
function removeFromHtml(html, names) {
  const start = html.indexOf('const MEMBERS = [');
  if (start === -1) throw new Error('MEMBERS array not found in directory page');
  const end = html.indexOf('];', start);
  const lines = html.slice(start, end).split('\n');
  const wanted = new Set(names.map(norm).filter(Boolean));
  const hits = [];
  lines.forEach((line, i) => {
    const m = line.match(/name:\s*"([^"]+)"/);
    if (m && wanted.has(norm(m[1]))) hits.push(i);
  });
  if (!hits.length) return { html, result: 'not_found' };
  if (hits.length > 1) return { html, result: 'ambiguous' };
  if (/status:\s*"Certified"/i.test(lines[hits[0]])) return { html, result: 'certified' };
  lines.splice(hits[0], 1);
  return { html: html.slice(0, start) + lines.join('\n') + html.slice(end), result: 'removed' };
}

async function removeFromDirectory(cfg, names, label) {
  if (!process.env.GITHUB_TOKEN) throw new Error('GITHUB_TOKEN not set');
  const api = `https://api.github.com/repos/${cfg.siteRepo}/contents/directory/index.html`;
  const headers = {
    Authorization: `Bearer ${process.env.GITHUB_TOKEN}`,
    Accept: 'application/vnd.github+json',
    'Content-Type': 'application/json',
  };
  const getRes = await fetch(`${api}?ref=main`, { headers });
  if (!getRes.ok) throw new Error(`GitHub GET directory: ${getRes.status}`);
  const file = await getRes.json();
  const { html, result } = removeFromHtml(Buffer.from(file.content, 'base64').toString('utf8'), names);
  if (result !== 'removed') return result;
  const putRes = await fetch(api, {
    method: 'PUT',
    headers,
    body: JSON.stringify({
      message: `Directory: remove ${label} (membership closed)`,
      content: Buffer.from(html, 'utf8').toString('base64'),
      sha: file.sha,
      branch: 'main',
    }),
  });
  if (!putRes.ok) throw new Error(`GitHub PUT directory: ${putRes.status} ${(await putRes.text()).slice(0, 200)}`);
  return 'removed';
}

// ---------- main ----------

const CADENCE_DAYS = 14;
const CLOSE_AFTER_DAYS = 7; // days after the past_due email before the membership closes
const SKIP_STATUSES = ['under_review', 'certified', 'declined'];

// The email data for one member: progress against the requirements, plus the fee.
function memberData(cfg, u, rows) {
  const progress = requirements.progress(rows).filter(p => p.state !== 'na');
  const pending = progress.filter(p => p.state === 'open').map(p => p.name);
  if (u.payment_status !== 'paid') pending.push('Member fee');
  return {
    program: cfg.name, company: u.company_name, target: fmtDate(u.deadline), pending,
    done: progress.filter(p => p.state !== 'open').length, total: progress.length,
    portal: cfg.portalUrl, email: u.email, extensionUsed: !!u.extension_granted_at,
    allRequirementsDone: progress.every(p => p.state !== 'open'),
  };
}

const pacificDate = ts => new Date(ts).toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' });
const DIRECTORY_NOTE = { removed: 'Directory listing removed.', not_found: 'No directory listing matched.',
  ambiguous: 'More than one directory listing matched, so nothing was removed: remove it by hand.',
  certified: 'The listing shows Certified, so it was left in place: check it by hand.' };

// One check-in email (checkin, ready or past_due), logged first so a crash or second run can't send twice.
async function send(cfg, u, template, d, today, opts) {
  const line = { company: u.company_name, email: u.email, template, target: u.deadline };
  if (opts.dryRun) return { ...line, result: 'would send' };
  const email = buildEmail(template, d);
  const { error: claimErr } = await supabase.from('member_checkins').insert({ program: cfg.key, user_id: u.id, touchpoint: template, target_date: today });
  if (claimErr) return { ...line, result: `skipped (log: ${claimErr.message})` };
  try {
    await postmark({ To: u.email, Subject: email.subject, HtmlBody: email.html, TextBody: email.text });
    return { ...line, result: 'sent' };
  } catch (e) {
    await supabase.from('member_checkins').delete().eq('program', cfg.key).eq('user_id', u.id).eq('touchpoint', template).eq('target_date', today);
    return { ...line, result: `error: ${e.message}` };
  }
}

// No response CLOSE_AFTER_DAYS after the past_due email: close the membership (and directory listing), then
// send the closed email with CHECKIN_CC copied.
async function close(cfg, u, d, today, opts, pastDueSent) {
  const line = { company: u.company_name, email: u.email, template: 'closed', target: u.deadline };
  if (opts.dryRun) return { ...line, result: 'would close', note: `Target date email sent ${pastDueSent}.` };
  const { error: claimErr } = await supabase.from('member_checkins').insert({ program: cfg.key, user_id: u.id, touchpoint: 'closed', target_date: today });
  if (claimErr) return { ...line, result: `skipped (log: ${claimErr.message})` };
  let result;
  try {
    result = await membership.closeMembership(u);
  } catch (e) {
    await supabase.from('member_checkins').delete().eq('program', cfg.key).eq('user_id', u.id).eq('touchpoint', 'closed').eq('target_date', today);
    return { ...line, result: `error: ${e.message}` };
  }
  if (!result.closed) return { ...line, result: 'skipped (already closed)' };
  const note = result.directory === 'error' ? `The directory couldn't be updated (${result.error}): remove the listing by hand.` : DIRECTORY_NOTE[result.directory];
  await require('./audit').logAdmin({}, 'membership_closed', { targetType: 'member', targetId: u.id, targetLabel: u.company_name,
    detail: { automatic: true, reason: `No response ${CLOSE_AFTER_DAYS} days after the target date email`, directory: result.directory, ...(result.error ? { directory_error: result.error } : {}) } },
  { name: 'Daily job' }).catch(e => console.error(e.message));
  try {
    const email = buildEmail('closed', d);
    await postmark({ To: u.email, Cc: process.env.CHECKIN_CC || 'christina@aquamark.io', Subject: email.subject, HtmlBody: email.html, TextBody: email.text });
    return { ...line, result: 'sent', note };
  } catch (e) {
    return { ...line, result: `error: closed, but the email failed: ${e.message}`, note };
  }
}

/**
 * opts.dryRun    plan only: no emails, no database changes
 * opts.previewTo send one sample of every template to this address (no other effects)
 */
async function run(programKey, opts = {}) {
  const cfg = PROGRAMS[programKey];
  if (!cfg) throw new Error(`Unknown program: ${programKey}`);
  const today = todayPacific();

  if (opts.previewTo) {
    const sample = { program: cfg.name, company: 'Sample Company', target: fmtDate(today), pending: ['Screen Lock', 'Offboarding', 'Member fee'],
      done: 4, total: 6, portal: cfg.portalUrl, email: 'member@example.com', extensionUsed: false, extensionDays: 90 };
    for (const name of Object.keys(TEMPLATES)) {
      const e = buildEmail(name, sample);
      await postmark({ _internal: true, To: opts.previewTo, Subject: `[Preview: ${name}] ${e.subject}`, HtmlBody: e.html, TextBody: e.text });
    }
    return { previewed: Object.keys(TEMPLATES).length };
  }

  const { data: users, error } = await supabase.from(cfg.usersTable)
    .select('id, email, company_name, certification_status, payment_status, submitted, deadline, enrolled_at, extension_granted_at, closed_at, checkins_paused')
    .is('closed_at', null).eq('checkins_paused', false);
  if (error) throw new Error(`Load members: ${error.message}`);
  const active = users.filter(u => !u.submitted && !SKIP_STATUSES.includes(u.certification_status) && u.deadline);
  const ids = active.map(u => u.id);

  const [{ data: sections, error: sErr }, { data: logs, error: lErr }] = await Promise.all([
    ids.length ? supabase.from(cfg.sectionsTable).select('user_id, section_key, status, cleared_at, responses').in('user_id', ids) : { data: [] },
    ids.length ? supabase.from('member_checkins').select('user_id, touchpoint, sent_at').eq('program', cfg.key).in('user_id', ids) : { data: [] },
  ]);
  if (sErr) throw new Error(`Load sections: ${sErr.message}`);
  if (lErr) throw new Error(`Load log: ${lErr.message}`);

  const report = [];
  for (const u of active) {
    const mine = logs.filter(l => l.user_id === u.id);
    const d = memberData(cfg, u, sections.filter(s => s.user_id === u.id));

    if (membership.pastDue(u)) {
      // The past_due email for this target date: one sent after the date passed.
      const pastDueSent = mine.filter(l => l.touchpoint === 'past_due' && l.sent_at && pacificDate(l.sent_at) > u.deadline)
        .map(l => pacificDate(l.sent_at)).sort().pop();
      if (!pastDueSent) {
        report.push(await send(cfg, u, 'past_due', d, today, opts));
      } else if (daysBetween(pastDueSent, today) >= CLOSE_AFTER_DAYS) {
        report.push(await close(cfg, u, d, today, opts, pastDueSent));
      }
      continue;
    }

    const last = [u.enrolled_at, ...mine.map(l => l.sent_at)].filter(Boolean).sort().pop();
    if (last && daysBetween(pacificDate(last), today) < CADENCE_DAYS) continue;
    report.push(await send(cfg, u, d.allRequirementsDone ? 'ready' : 'checkin', d, today, opts));
  }

  if (!opts.dryRun && report.length && process.env.ONBOARDING_NOTIFY_EMAIL) {
    const errors = report.filter(r => r.result !== 'sent');
    const LABEL = { checkin: 'progress check-in', ready: 'ready for final review', past_due: 'target date passed',
      closed: `membership closed (no response ${CLOSE_AFTER_DAYS} days after the target date email)` };
    const lines = report.map(r => `${r.result === 'sent' ? '✓' : '✗'} ${r.company}: ${LABEL[r.template]} (target ${r.target})${r.note ? `. ${r.note}` : ''}${r.result !== 'sent' ? ` — ${r.result}` : ''}`);
    try {
      await postmark({ _internal: true, To: process.env.ONBOARDING_NOTIFY_EMAIL,
        Subject: `${errors.length ? '⚠️ Needs attention: ' : ''}${cfg.name} check-ins: ${report.length} today`, TextBody: lines.join('\n') });
    } catch (e) {
      console.error('Summary email failed:', e.message);
    }
  }
  return { report };
}

module.exports = { run, buildEmail, memberData, removeFromHtml, removeFromDirectory, daysBetween, fmtDate, todayPacific, TEMPLATES, PROGRAMS, CADENCE_DAYS, CLOSE_AFTER_DAYS };
