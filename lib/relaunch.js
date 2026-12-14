/**
 * Relaunch invitation: one email to every member inviting them to the upgraded portal. Same file in both portals.
 * Sent from /admin/relaunch (routes/admin-relaunch.js), only while "Customer emails" is on.
 *
 * Who gets it: every member who isn't closed or declined (applied, under review and certified alike).
 * Each send is logged in member_checkins (touchpoint "relaunch"), so nobody gets it twice and a send that stops
 * halfway can simply be run again. The first send records relaunch_sent_at in portal_settings; check-ins
 * (lib/checkins.js) start 14 days after each member's invitation.
 */
const supabase = require('./supabase');
const PROGRAM = require('./program');
const requirements = require('./requirements');
const membership = require('./membership');
const settings = require('./settings');
const emailLayout = require('./email-layout');
const sendEmail = require('./postmark');

const P = 'sv';
const NAME = 'Secure Vendor';
const PORTAL = 'https://portal.securevendor.org/login';
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Members who get the invitation, each with what the email will say about them.
async function recipients() {
  const { data: users, error } = await supabase.from(`${P}_users`)
    .select('id, email, company_name, member_number, certification_status, payment_status, submitted, deadline, extension_granted_at, closed_at')
    .is('closed_at', null).order('company_name');
  if (error) throw new Error(`Load members: ${error.message}`);
  const list = (users || []).filter(u => u.certification_status !== 'declined' && u.email);
  const ids = list.map(u => u.id);
  const [{ data: rows }, { data: sent }] = ids.length ? await Promise.all([
    supabase.from(`${P}_verification_sections`).select('user_id, section_key, status, cleared_at, responses').in('user_id', ids),
    supabase.from('member_checkins').select('user_id, sent_at').eq('program', PROGRAM).eq('touchpoint', 'relaunch').in('user_id', ids),
  ]) : [{ data: [] }, { data: [] }];
  // Logged at all means invited (the date is for display).
  const sentAt = Object.fromEntries((sent || []).map(s => [s.user_id, s.sent_at || new Date().toISOString()]));
  return list.map(u => {
    const progress = requirements.progress((rows || []).filter(r => r.user_id === u.id)).filter(p => p.state !== 'na');
    const situation = u.certification_status === 'certified' ? 'certified'
      : u.certification_status === 'under_review' || u.submitted ? 'under_review'
        : membership.pastDue(u) ? 'past_due' : 'in_progress';
    return { ...u, situation, done: progress.filter(p => p.state !== 'open').length, total: progress.length, sent_at: sentAt[u.id] || null };
  });
}

const SITUATION = { in_progress: 'In progress', past_due: 'Past due', under_review: 'Under review', certified: 'Certified' };

function buildEmail(m) {
  const L = emailLayout(PROGRAM);
  const fmt = membership.fmtYmd;
  const status = {
    in_progress: [`You have <strong style="color:#1F2937;">${m.done} of ${m.total}</strong> requirements done, and your target date is <strong style="color:#1F2937;">${esc(fmt(m.deadline))}</strong>. Everything you&rsquo;ve already uploaded carried over, so you can pick up where you left off.`,
      `You have ${m.done} of ${m.total} requirements done, and your target date is ${fmt(m.deadline)}. Everything you've already uploaded carried over, so you can pick up where you left off.`],
    past_due: [m.extension_granted_at
      ? `Your target date of <strong style="color:#1F2937;">${esc(fmt(m.deadline))}</strong> has passed. When you sign in, you can submit what you have for final review or choose to leave the program.`
      : `Your target date of <strong style="color:#1F2937;">${esc(fmt(m.deadline))}</strong> has passed. When you sign in, you can take a one-time <strong style="color:#1F2937;">90-day extension</strong>, or choose to leave the program. Everything you&rsquo;ve already uploaded carried over.`,
    m.extension_granted_at
      ? `Your target date of ${fmt(m.deadline)} has passed. When you sign in, you can submit what you have for final review or choose to leave the program.`
      : `Your target date of ${fmt(m.deadline)} has passed. When you sign in, you can take a one-time 90-day extension, or choose to leave the program. Everything you've already uploaded carried over.`],
    under_review: ['Your submission is with our team for final review. There&rsquo;s nothing you need to do right now; we&rsquo;ll be in touch.',
      "Your submission is with our team for final review. There's nothing you need to do right now; we'll be in touch."],
    certified: ['Your certification is active, so there&rsquo;s nothing you need to do right now. You&rsquo;ll use the portal for your annual renewal.',
      "Your certification is active, so there's nothing you need to do right now. You'll use the portal for your annual renewal."],
  }[m.situation];
  const intro = `${NAME} is growing, and we&rsquo;ve upgraded the member portal to keep pace and make certification simpler.`;
  const whatsNew = [
    `${requirements.REQUIREMENTS.length === 7 ? 'Seven' : 'Six'} short requirements that match the published Program Requirements, most with a single screenshot.`,
    'Sign in with your email: we send you a code, so there&rsquo;s no password to remember.',
    'See at a glance what&rsquo;s done, what our team has cleared, and what&rsquo;s left.',
  ];
  const html = L.layout({
    preheader: `${NAME} is growing, and we've upgraded the member portal.`,
    heading: `A better ${NAME} portal`,
    bodyHtml: L.p(`Hi ${esc(m.company_name)} team,`)
      + L.p(intro)
      + L.p('<strong style="color:#1F2937;">What&rsquo;s new</strong>')
      + L.list(whatsNew)
      + L.p(status[0])
      + L.button(PORTAL, 'Open the portal')
      + L.p('Questions? Reply to this email.')
      + L.signoff([`${NAME} Team`]),
  });
  const text = [
    `Hi ${m.company_name} team,`, '',
    `${NAME} is growing, and we've upgraded the member portal to keep pace and make certification simpler.`, '',
    "What's new:",
    ...whatsNew.map(w => `- ${w.replace(/&rsquo;/g, '\'')}`), '',
    status[1], '',
    `Open the portal: ${PORTAL}`,
    'Sign in with your email and we\'ll send you a code.', '',
    'Questions? Reply to this email.', '',
    `${NAME} Team`,
  ].join('\n');
  return { Subject: `Your ${NAME} portal has been upgraded`, HtmlBody: html, TextBody: text };
}

// A sample member for the preview and the test email.
const SAMPLE = { company_name: 'Sample Company', deadline: '2027-01-31', done: 3, total: 6, situation: 'in_progress', extension_granted_at: null };

async function sendTest(to, situation = 'in_progress') {
  const e = buildEmail({ ...SAMPLE, situation });
  await sendEmail({ _internal: true, To: to, Tag: 'relaunch-test', ...e, Subject: `[Test] ${e.Subject}` });
}

// Sends to everyone who hasn't had it. Resolves to { sent, failed: [{ company, error }], skipped }.
async function sendAll() {
  if (!(await settings.get('customer_emails'))) throw new Error('Customer emails are off in Settings. Turn them on first.');
  const today = membership.todayPacific();
  const list = (await recipients()).filter(m => !m.sent_at);
  const out = { sent: 0, failed: [], skipped: 0 };
  for (const m of list) {
    const { error: claimErr } = await supabase.from('member_checkins').insert({ program: PROGRAM, user_id: m.id, touchpoint: 'relaunch', target_date: today });
    if (claimErr) { out.skipped++; continue; }
    try {
      await sendEmail({ To: m.email, Tag: 'relaunch', ...buildEmail(m) });
      out.sent++;
    } catch (e) {
      await supabase.from('member_checkins').delete().eq('program', PROGRAM).eq('user_id', m.id).eq('touchpoint', 'relaunch').eq('target_date', today);
      out.failed.push({ company: m.company_name, error: e.message });
    }
  }
  if (out.sent) {
    const { data: existing } = await supabase.from('portal_settings').select('value').eq('program', PROGRAM).eq('key', 'relaunch_sent_at').maybeSingle();
    if (!existing) await supabase.from('portal_settings').insert({ program: PROGRAM, key: 'relaunch_sent_at', value: new Date().toISOString(), updated_by: 'relaunch' });
  }
  return out;
}

module.exports = { recipients, buildEmail, sendTest, sendAll, SAMPLE, SITUATION };
