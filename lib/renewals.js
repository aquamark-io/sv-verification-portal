/**
 * Annual renewals. Runs once a day with the check-ins (scripts/checkins.js).
 *
 * A member's renewal date is plan_year_ends_at (one year after their first payment, then yearly).
 *   30 days before: the renewal notice goes to the member, with a copy to the admin. renewal_cycle_date is set to
 *     that renewal date and the member's Renewal page opens with three choices:
 *       no_changes  nothing to do; renews as usual
 *       changes     the member picks the areas that changed; those sections reopen for new evidence
 *       cancel      they leave the program at the renewal date (the rest of the current year is still owed)
 *     No response is treated as no changes.
 *   On the renewal date (processed once per cycle):
 *     cancel     membership closes (closed_at, directory listing removed). Stripe stops: an annual subscription
 *                was set to end at the period end when they cancelled; a monthly plan simply isn't renewed.
 *     otherwise  if billing renews automatically (a Stripe subscription), the next year's badge is added to their
 *                uploads (for "changes", only after you've cleared the reopened sections; you're emailed instead)
 *                and the renewal date moves forward a year. Members without a card on file (paid once by link)
 *                must pay on the Member Fee page; until they do you're emailed once, they stay marked paid, and
 *                the renewal is processed the day after they pay.
 * Every step emails the admin. Members are never set to unpaid.
 */
const supabase = require('./supabase');
const PROGRAM = require('./program');
const emailLayout = require('./email-layout');
const postmark = require('./postmark');
const badge = require('./badge');

const P = 'sv';
const USERS = `${P}_users`;
const SECTIONS = `${P}_verification_sections`;
const NAME = 'Secure Vendor';
const PORTAL = 'https://portal.securevendor.org';
const NOTICE_DAYS = 30;

// Requirements a member can report as changed (Company is company details, not safeguards).
const CHANGE_AREAS = require('./requirements').REQUIREMENTS.filter(r => r.key !== 'registration').map(r => ({ key: r.key, name: r.name }));

const todayPacific = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' }); // YYYY-MM-DD
const ymd = d => (d ? new Date(d).toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' }) : null);
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 864e5);
const fmtDate = d => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const yearOf = d => Number(String(d).slice(0, 4));
const addYear = d => { const t = new Date(`${d}T12:00:00Z`); t.setUTCFullYear(t.getUTCFullYear() + 1); return t.toISOString().slice(0, 10); };

const autoBilled = u => !!u.stripe_subscription_id; // a Stripe subscription charges at renewal

// ---------- emails ----------

function noticeEmail(u, cycle) {
  const L = emailLayout(PROGRAM);
  const date = fmtDate(cycle);
  const year = yearOf(cycle);
  const url = `${PORTAL}/portal/renewal`;
  const billing = autoBilled(u)
    ? `Your membership renews automatically on ${date} using the payment method on file.`
    : `To renew, choose a payment option on the Member Fee page in your portal by ${date}. After that, it renews automatically each year.`;
  const lines = [
    `Hi ${u.company_name} team,`,
    `Your ${NAME} renewal is coming up on ${date}.`,
    billing,
    'Before then, let us know one thing in your portal: have your processes or systems changed since your last review?',
  ];
  const choices = [
    `<strong style="color:#1F2937;">No changes:</strong> nothing else to do. You&rsquo;ll receive your ${year} digital badge when your membership renews. If we don&rsquo;t hear from you, we&rsquo;ll treat it as no changes.`,
    '<strong style="color:#1F2937;">Changes were made:</strong> tell us what changed and upload proof of the new safeguards in the portal.',
    '<strong style="color:#1F2937;">Cancel:</strong> leave the program at your renewal date.',
  ];
  const text = [...lines, '', '- No changes: nothing else to do. You\'ll receive your ' + year + ' digital badge when your membership renews. If we don\'t hear from you, we\'ll treat it as no changes.',
    '- Changes were made: tell us what changed and upload proof of the new safeguards in the portal.',
    '- Cancel: leave the program at your renewal date.', '', `Open your renewal: ${url}`, '',
    'Questions? Reply to this email.', '', 'Best,', 'Christina Duncan', `${NAME} | Program Director`].join('\n');
  const html = L.layout({
    preheader: `Your ${NAME} renewal is on ${date}.`,
    heading: `Your ${year} renewal`,
    bodyHtml: lines.map(l => L.p(L.esc(l))).join('') + L.list(choices) + L.button(url, 'Open your renewal')
      + L.p('Questions? Reply to this email.') + L.signoff(['Best,', 'Christina Duncan', `${NAME} | Program Director`]),
  });
  return { Subject: `Your ${NAME} renewal is on ${date}`, TextBody: text, HtmlBody: html };
}

async function admin(subject, lines) {
  if (!process.env.ONBOARDING_NOTIFY_EMAIL) return;
  const L = emailLayout(PROGRAM);
  await postmark({
    To: process.env.ONBOARDING_NOTIFY_EMAIL, Tag: 'renewal-admin', Subject: `${NAME}: ${subject}`,
    TextBody: lines.join('\n'),
    HtmlBody: L.layout({ preheader: subject, heading: subject, bodyHtml: lines.map(l => L.p(L.esc(l))).join('') }),
  });
}

const who = u => `${u.company_name} (${u.member_number})`;

// ---------- member actions (routes/renewal.js) ----------

/** Record the member's choice. action: 'no_changes' | 'changes' | 'cancel'. */
async function respond(u, action, { areas = [], description = '' } = {}) {
  if (!u.renewal_cycle_date || u.renewal_processed_for === u.renewal_cycle_date) throw new Error('No renewal is open');
  const date = fmtDate(u.renewal_cycle_date);
  const update = { renewal_response: action, renewal_responded_at: new Date().toISOString(), renewal_details: null, renewal_cancelled_at: null };

  if (action === 'changes') {
    const keys = CHANGE_AREAS.map(a => a.key).filter(k => areas.includes(k));
    if (!keys.length) throw new Error('Choose at least one area that changed.');
    update.renewal_details = { areas: keys, description: description.slice(0, 3000) };
    // Reopen those sections: not marked done, not cleared. Their answers and uploads stay.
    const { error } = await supabase.from(SECTIONS).update({ status: 'incomplete', cleared_at: null }).eq('user_id', u.id).in('section_key', keys);
    if (error) throw new Error(`Reopening sections: ${error.message}`);
  }
  if (action === 'cancel') update.renewal_cancelled_at = new Date().toISOString();

  // Stripe: an annual subscription stops at the period end; undo that if they change their mind.
  // Monthly plans need nothing here (the next year simply isn't started; the rest of this year is still owed).
  if (u.stripe_subscription_id && u.payment_plan === 'annual') {
    const billing = require('./billing');
    if (billing.enabled()) await billing.setCancelAtPeriodEnd(u.stripe_subscription_id, action === 'cancel');
  }
  if (u.stripe_subscription_id && u.payment_plan === 'monthly') {
    // Plain monthly subscriptions set up by hand (no yearly schedule) would keep charging: end them at the renewal date.
    const billing = require('./billing');
    if (billing.enabled()) await billing.setLegacyMonthlyEnd(u.stripe_subscription_id, action === 'cancel' ? u.renewal_cycle_date : null);
  }

  const { error } = await supabase.from(USERS).update(update).eq('id', u.id);
  if (error) throw new Error(error.message);

  if (action === 'no_changes') await admin(`Renewal: no changes, ${u.company_name}`, [`${who(u)} confirmed no changes for their ${date} renewal.`]);
  if (action === 'changes') {
    const names = CHANGE_AREAS.filter(a => update.renewal_details.areas.includes(a.key)).map(a => a.name);
    await admin(`Renewal: changes reported, ${u.company_name}`, [
      `${who(u)} reported changes before their ${date} renewal.`,
      `Areas: ${names.join(', ')} (reopened in their portal for new evidence).`,
      update.renewal_details.description ? `What changed: ${update.renewal_details.description}` : 'No description given.',
      'Review and clear those sections as usual. Their next badge is held until you do.',
    ]);
  }
  if (action === 'cancel') await admin(`Renewal: cancelling, ${u.company_name}`, [
    `${who(u)} chose to cancel at their ${date} renewal.`,
    u.payment_plan === 'monthly' ? 'Their remaining payments for this year still run; next year won’t start.' : 'They won’t be charged again.',
    'Their membership closes and their directory listing is removed on the renewal date.',
  ]);
}

// ---------- daily run ----------

async function run({ dryRun = false } = {}) {
  const today = todayPacific();
  const { data: users, error } = await supabase.from(USERS).select('*')
    .is('closed_at', null).not('plan_year_ends_at', 'is', null);
  if (error) throw new Error(`Load members: ${error.message}`);
  const report = [];

  for (const u of users) {
    const renewal = ymd(u.plan_year_ends_at);
    const cycle = u.renewal_cycle_date;
    try {
      // 1. Notice, 30 days out (once per renewal date).
      if (cycle !== renewal && daysBetween(today, renewal) <= NOTICE_DAYS && daysBetween(today, renewal) >= 0) {
        report.push({ u, step: 'notice', renewal });
        if (dryRun) continue;
        const { error: e1 } = await supabase.from(USERS).update({
          renewal_cycle_date: renewal, renewal_response: null, renewal_details: null, renewal_responded_at: null,
          renewal_cancelled_at: null, renewal_unpaid_notified_for: null,
        }).eq('id', u.id);
        if (e1) throw new Error(e1.message);
        const mail = noticeEmail(u, renewal);
        await postmark({ To: u.email, Tag: 'renewal-notice', ...mail });
        await postmark({ To: process.env.ONBOARDING_NOTIFY_EMAIL, Tag: 'renewal-notice-copy', ...mail, Subject: `[Copy] ${who(u)}: ${mail.Subject}` });
        continue;
      }

      // 2. Renewal date reached for the open cycle (processed once).
      if (!cycle || u.renewal_processed_for === cycle || today < cycle) continue;

      if (u.renewal_response === 'cancel') {
        report.push({ u, step: 'close' });
        if (dryRun) continue;
        await supabase.from(USERS).update({ closed_at: new Date().toISOString(), renewal_processed_for: cycle }).eq('id', u.id);
        let dir = 'not changed';
        try {
          const { PROGRAMS, removeFromDirectory } = require('./checkins');
          dir = await removeFromDirectory(PROGRAMS[PROGRAM], [u.company_name], u.company_name);
        } catch (e) { dir = `error: ${e.message}`; }
        await admin(`Membership closed: ${u.company_name}`, [`${who(u)} cancelled, and their renewal date (${fmtDate(cycle)}) has passed. Membership closed; directory listing: ${dir}.`]);
        continue;
      }

      if (!autoBilled(u)) {
        // Paid once by link: they need to pay on the Member Fee page. Tell the admin once.
        if (u.renewal_unpaid_notified_for !== cycle) {
          report.push({ u, step: 'unpaid' });
          if (dryRun) continue;
          await supabase.from(USERS).update({ renewal_unpaid_notified_for: cycle }).eq('id', u.id);
          await admin(`Renewal not paid yet: ${u.company_name}`, [
            `${who(u)}'s renewal date was ${fmtDate(cycle)}, and they haven't set up payment on the Member Fee page.`,
            'They are still marked paid. Follow up with them; their renewal finishes automatically the day after they pay.',
          ]);
        }
        continue;
      }

      // Auto-billed: renew. Badge now, unless they reported changes and those sections aren't all cleared yet.
      const year = yearOf(cycle);
      if (u.renewal_response === 'changes') {
        const areas = (u.renewal_details && u.renewal_details.areas) || [];
        const { data: secs } = await supabase.from(SECTIONS).select('section_key, cleared_at').eq('user_id', u.id).in('section_key', areas);
        const open = (secs || []).filter(s => !s.cleared_at);
        if (open.length) {
          if (u.renewal_unpaid_notified_for !== cycle) { // reuse the once-per-cycle flag for this reminder
            report.push({ u, step: 'waiting on changes' });
            if (dryRun) continue;
            await supabase.from(USERS).update({ renewal_unpaid_notified_for: cycle }).eq('id', u.id);
            await admin(`Renewal waiting on review: ${u.company_name}`, [`${who(u)} renewed on ${fmtDate(cycle)} and reported changes. Clear their reopened sections to issue their ${year} badge.`]);
          }
          continue;
        }
      }
      report.push({ u, step: 'renewed', year });
      if (dryRun) continue;
      let badgeNote = `${year} badge added to their uploads`;
      if (u.certification_status === 'certified') {
        try { await badge.issueBadge(u, year); } catch (e) { badgeNote = `badge NOT added: ${e.message}`; }
      } else badgeNote = 'no badge (not certified yet)';
      const next = ymd(u.plan_year_ends_at) > cycle ? u.plan_year_ends_at : `${addYear(cycle)}T12:00:00Z`; // the webhook may have moved it already
      await supabase.from(USERS).update({ renewal_processed_for: cycle, plan_year_ends_at: next }).eq('id', u.id);
      await admin(`Renewed: ${u.company_name}`, [
        `${who(u)} renewed on ${fmtDate(cycle)} (${u.renewal_response === 'changes' ? 'changes reviewed and cleared' : u.renewal_response === 'no_changes' ? 'confirmed no changes' : 'no response, treated as no changes'}).`,
        `${badgeNote}. Next renewal: ${fmtDate(ymd(next))}.`,
      ]);
    } catch (e) {
      report.push({ u, step: 'error', error: e.message });
      try { await admin(`Renewal step failed: ${u.company_name}`, [`${who(u)}: ${e.message}`]); } catch { /* logged below */ }
      console.error(`Renewal for ${u.member_number} failed:`, e.message);
    }
  }
  return report.map(r => ({ member: r.u.member_number, company: r.u.company_name, step: r.step, ...(r.error ? { error: r.error } : {}) }));
}

module.exports = { run, respond, noticeEmail, CHANGE_AREAS, fmtDate, ymd, todayPacific, NOTICE_DAYS };
