const express = require('express');
const router = express.Router();
const requirements = require('../lib/requirements');
const membership = require('../lib/membership');
const PROGRAM = require('../lib/program');
const { logAdmin } = require('../lib/audit');
const supabase = require('../lib/supabase');
const { requireAuth } = require('../middleware/auth');
const fs = require('fs');
const path = require('path');
const badge = require('../lib/badge');

router.use(requireAuth);

router.get('/', async (req, res) => {
  try {
    const { data: user } = await supabase
      .from('sv_users')
      .select('*')
      .eq('id', req.user.id)
      .single();

    const { data: sections } = await supabase
      .from('sv_verification_sections')
      .select('*')
      .eq('user_id', req.user.id);

    let logoUrl = null;
    if (user.logo_url && /^https?:\/\//.test(user.logo_url)) {
      logoUrl = user.logo_url; // a full URL (e.g. a public image) is used as-is
    } else if (user.logo_url) {
      const { data: signedData } = await supabase.storage
        .from('vendor-logos')
        .createSignedUrl(user.logo_url, 3600);
      logoUrl = signedData?.signedUrl;
    }

    // Requirements not needed for owner-only teams count as done.
    const progress = requirements.progress(sections);
    const { data: uploads } = await supabase.from(USERS_TABLE.replace('_users', '_uploads'))
      .select('id, section_key, field_key, file_name, file_size, file_path, link_url, uploaded_at').eq('user_id', req.user.id).order('uploaded_at', { ascending: true });
    // One row per requirement for the checklist: plain-words status and what's already there.
    const rows = progress.map(p => {
      const sec = (sections || []).find(x => x.section_key === p.key) || {};
      const files = (uploads || []).filter(u => u.section_key === p.key);
      const status = p.state === 'na' ? 'Not required' : p.state === 'cleared' ? 'Cleared' : p.state === 'done' ? 'Submitted'
        : requirements.started(p.key, sec.responses || {}, files) ? 'In progress' : 'Not started';
      return { ...p, def: requirements.byKey[p.key], responses: sec.responses || {}, files, status, feedback: p.state === 'open' ? sec.review_feedback || null : null };
    });
    const totalSections = progress.length;
    const completeSections = progress.filter(p => p.state !== 'open').length;

    // Final Review button: first submission or a resubmission after a finalized round.
    const { count: finalizedRounds } = await supabase.from('sv_reviews')
      .select('id', { count: 'exact', head: true }).eq('user_id', req.user.id).eq('status', 'finalized');

    // This year's badge (public/badge-<year>.png), shown in the dashboard header.
    const badgeYear = badge.certificationYear();
    const badgeSrc = fs.existsSync(path.join(__dirname, '../public', `badge-${badgeYear}.png`)) ? `/badge-${badgeYear}.png` : null;

    res.render('dashboard', {
      user,
      sections,
      logoUrl,
      badgeYear,
      badgeSrc,
      totalSections,
      completeSections,
      reviewedBefore: (finalizedRounds || 0) > 0,
      pastDue: membership.pastDue(user),
      extendTo: membership.fmtYmd(membership.extensionTarget(user)),
      fmtYmd: membership.fmtYmd,
      notice: typeof req.query.notice === 'string' ? req.query.notice
        : null,
      problem: req.query.error ? 'Something went wrong. Please try again.' : req.query.nofile ? 'Choose a file to upload.'
        : req.query.toolarge ? 'That file is over 50 MB. For a longer screen recording, share a link instead.'
        : req.query.badlink ? 'Please enter the full link, starting with https://' : null,
      rows,
      open: typeof req.query.open === 'string' && requirements.byKey[req.query.open] ? req.query.open : null,
      justSaved: !!req.query.saved, // Save always closes the requirement
      justUploaded: !!req.query.uploaded, // an upload closes it only if that completes it
      SITE: requirements.SITE,
      activeTab: 'dashboard'
    });
  } catch (err) {
    console.error('Dashboard error:', err);
    res.status(500).render('error', { message: 'Something went wrong.' });
  }
});

// ---------- past due: the member's own choice ----------
// Shown on the dashboard once the target date passes: take the one 90-day extension, or leave the program
// (membership closes and the directory listing is removed; they can rejoin any time).
const PROGRAM_NAME = 'Secure Vendor';
const USERS_TABLE = `sv_users`;
const asMember = user => ({ id: null, name: `${user.company_name} (member)`, email: user.email });
const target = user => ({ targetType: 'member', targetId: user.id, targetLabel: user.company_name });

async function tellAdmin(subject, lines) {
  if (!process.env.ONBOARDING_NOTIFY_EMAIL) return;
  await require('../lib/postmark')({ _internal: true, To: process.env.ONBOARDING_NOTIFY_EMAIL, Subject: subject, TextBody: lines.join('\n') })
    .catch(e => console.error('Admin notice failed:', e.message));
}

router.post('/past-due/extend', async (req, res) => {
  try {
    const { data: user } = await supabase.from(USERS_TABLE).select('*').eq('id', req.user.id).single();
    if (!membership.pastDue(user) || user.extension_granted_at) return res.redirect('/portal');
    const newDeadline = await membership.grantExtension(user, 'Member (dashboard)');
    if (!newDeadline) return res.redirect('/portal');
    await logAdmin(req, 'member_took_extension', { ...target(user), detail: { from: user.deadline, to: newDeadline } }, asMember(user)).catch(e => console.error(e.message));
    await tellAdmin(`${user.company_name} took their 90-day extension`, [
      `${user.company_name} (${user.member_number}) chose the 90-day extension on their dashboard.`, '',
      `Target date: ${membership.fmtYmd(user.deadline)} -> ${membership.fmtYmd(newDeadline)}`, '', `${PROGRAM_NAME} Portal`]);
    res.redirect(`/portal?notice=${encodeURIComponent(`Your extension is set. Your new target date is ${membership.fmtYmd(newDeadline)}.`)}`);
  } catch (err) {
    console.error('Member extension error:', err);
    res.status(500).render('error', { message: 'Something went wrong. Please try again, or contact us.' });
  }
});

router.post('/past-due/leave', async (req, res) => {
  try {
    const { data: user } = await supabase.from(USERS_TABLE).select('*').eq('id', req.user.id).single();
    if (!membership.pastDue(user)) return res.redirect('/portal');
    const result = await membership.closeMembership(user);
    if (!result.closed) return res.redirect('/portal');
    await logAdmin(req, 'member_left', { ...target(user), detail: { directory: result.directory, ...(result.error ? { directory_error: result.error } : {}) } }, asMember(user)).catch(e => console.error(e.message));
    const DIR = { removed: 'Directory listing removed.', not_found: 'No directory listing matched; nothing to remove.',
      ambiguous: 'More than one directory listing matched, so nothing was removed. Remove it by hand.',
      certified: 'The listing shows Certified, so it was left in place. Check it by hand.', error: `The directory couldn't be updated (${result.error}). Remove the listing by hand.` };
    await tellAdmin(`${user.company_name} left the program`, [
      `${user.company_name} (${user.member_number}) chose to leave ${PROGRAM_NAME} on their dashboard. Their membership is closed.`, '',
      DIR[result.directory], '', 'They can rejoin any time: reopen them from their member page in the admin.', '', `${PROGRAM_NAME} Portal`]);
    res.redirect('/portal');
  } catch (err) {
    console.error('Member leave error:', err);
    res.status(500).render('error', { message: 'Something went wrong. Please try again, or contact us.' });
  }
});

// Member submits (or resubmits) for final review. Sets Under Review, opens a review round for a
// person to fill in, and emails the admin. Nothing is sent to the member until the reviewer sends the report.
router.post('/final-review', async (req, res) => {
  const { startReview, notifySubmission, emailFailure } = require('../lib/review/rounds');
  try {
    const { data: user } = await supabase.from('sv_users')
      .select('id, company_name, member_number, email, certification_status').eq('id', req.user.id).single();
    if (!user || ['under_review', 'certified'].includes(user.certification_status)) return res.redirect('/portal');
    // Only once every requirement is done and the fee is paid (the button is off until then too).
    const { data: secRows } = await supabase.from(USERS_TABLE.replace('_users', '_verification_sections')).select('section_key, status, cleared_at, responses').eq('user_id', user.id);
    const { data: feeRow } = await supabase.from(USERS_TABLE).select('payment_status').eq('id', user.id).single();
    if (requirements.progress(secRows || []).some(p => p.state === 'open') || !feeRow || feeRow.payment_status !== 'paid') return res.redirect('/portal');

    await supabase.from('sv_users')
      .update({ certification_status: 'under_review', submitted: true, submitted_at: new Date().toISOString() })
      .eq('id', user.id);

    const { review } = await startReview(user.id);
    notifySubmission(user, review).catch(e => console.error('Submission notice failed:', e));
    res.redirect('/portal');
  } catch (err) {
    console.error('Final review submit error:', err);
    emailFailure({
      subject: 'Final review submission could not start',
      message: `A member (user ${req.user.id}) clicked Submit for Final Review, but the review round could not be opened.\n\nError: ${err.message || err}\n\nThey may be set to under review; check Supabase and start a review round from the admin page.`,
    });
    res.status(500).render('error', { message: 'Something went wrong submitting for final review. Please try again, or contact us.' });
  }
});

router.get('/payment', async (req, res) => {
  const billing = require('../lib/billing');
  const { data: user } = await supabase
    .from('sv_users')
    .select('*')
    .eq('id', req.user.id)
    .single();

  res.render('payment', {
    user,
    activeTab: 'payment',
    billing,
    billingOn: billing.enabled(),
    justPaid: req.query.paid === '1',
    error: typeof req.query.error === 'string' ? req.query.error : null,
    stripeLinks: [{ label: 'Pay in full', amount: '$2,499/year', url: process.env.STRIPE_PAYMENT_URL }].filter(l => l.url),
  });
});

// Start Stripe Checkout for the member fee (pay in full, or 3/6/9/12 monthly payments).
router.post('/payment/checkout', async (req, res) => {
  const billing = require('../lib/billing');
  if (!billing.enabled()) return res.redirect('/portal/payment');
  try {
    const { data: user } = await supabase.from('sv_users').select('*').eq('id', req.user.id).single();
    if (user.stripe_subscription_id) return res.redirect('/portal/payment');
    const plan = req.body.plan === 'monthly' ? 'monthly' : 'annual';
    const tier = String(req.body.tier || Object.keys(billing.TIERS)[0]);
    const n = Number(req.body.installments);
    // Paid once by link and now renewing: pay now, first charge on the renewal date.
    const startOn = user.payment_status === 'paid' && user.renewal_cycle_date && user.renewal_processed_for !== user.renewal_cycle_date ? user.renewal_cycle_date : null;
    const url = await billing.createCheckout(user, { plan, tier, n, startOn }, { portalUrl: `${req.protocol}://${req.get('host')}` });
    res.redirect(303, url);
  } catch (e) {
    console.error('Checkout error:', e.message);
    res.redirect(`/portal/payment?error=${encodeURIComponent('We couldn\u2019t start checkout. Please try again, or contact us.')}`);
  }
});

// Stripe-hosted page to update the card on file and see invoices.
router.get('/payment/manage', async (req, res) => {
  const billing = require('../lib/billing');
  try {
    const { data: user } = await supabase.from('sv_users').select('*').eq('id', req.user.id).single();
    if (!billing.enabled() || !user.stripe_customer_id) return res.redirect('/portal/payment');
    res.redirect(303, await billing.billingPortalUrl(user, { portalUrl: `${req.protocol}://${req.get('host')}` }));
  } catch (e) {
    console.error('Billing portal error:', e.message);
    res.redirect(`/portal/payment?error=${encodeURIComponent('We couldn\u2019t open billing. Please try again, or contact us.')}`);
  }
});

// Resources: watermarking, state compliance, capital introductions (views/resources.ejs).
router.get('/resources', async (req, res) => {
  const { data: user } = await supabase.from(USERS_TABLE).select('company_name, member_number').eq('id', req.user.id).single();
  res.render('resources', { user: user || {}, activeTab: 'resources' });
});
router.get('/tools', (req, res) => res.redirect(301, '/portal/resources'));

// Passwords were replaced by emailed sign-in codes; old links go to the dashboard.
router.get('/change-password', (req, res) => res.redirect(301, '/portal'));


module.exports = router;
