/**
 * Final review rounds. Reviews are done by a person; there is no automated or AI draft.
 *
 * startReview(userId): opens the next review round for a member with a blank report. Items cleared in the
 * last finalized round carry forward; everything else starts Pending for the reviewer to fill in on the
 * admin review page. Notes saved on the admin Members page are copied into each item's internal note.
 *
 * Env: POSTMARK_SERVER_TOKEN, ONBOARDING_FROM_EMAIL, ONBOARDING_NOTIFY_EMAIL
 */
const supabase = require('../supabase');
const PROGRAM = require('../program');
const report = require('./report');
const sendEmail = require('../postmark');

const P = 'sv';
const NAME = 'Secure Vendor';
const PORTAL = 'https://portal.securevendor.org';
const REVIEWS = `${P}_reviews`;
const UPLOAD_BUCKET = `${P}-verification-uploads`;

// Files we upload back to the member (reports, badges, media kits) are never evidence.
const isOurFile = u => /final review|certification badge|media[ _]kit|certificate of deletion|deletion_certificate/i.test(`${u.file_name || ''} ${u.field_key || ''}`);

// Each requirement's uploads are stored under its section, so the section is the report item.
// General uploads (All Uploads page) aren't shown per item.
const fileItem = u => (requirements.KEYS.includes(u.section_key) ? u.section_key : null);

const requirements = require('../requirements');

// Notes saved on the admin Members page, by review item (one section per item).
const SECTION_ITEMS = Object.fromEntries(requirements.KEYS.map(k => [k, [k]]));
function sectionNotes(sections) {
  const out = {};
  for (const sec of sections) {
    const items = SECTION_ITEMS[sec.section_key];
    if (!items) continue;
    const day = sec.cleared_at ? new Date(sec.cleared_at).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'America/Los_Angeles' }) : null;
    for (const k of items) {
      const parts = [];
      if (day) parts.push(`Section cleared on ${day}, before final review.`);
      const note = sec.review_notes && sec.review_notes[k];
      if (note) parts.push(String(note).trim());
      if (parts.length) out[k] = parts.join(' ');
    }
  }
  return out;
}

function paymentItem(user) {
  return user.payment_status === 'paid'
    ? { status: 'cleared', evidence: 'Payment recorded in the member portal.', result: 'Requirement met.', next_step: '' }
    : { status: 'pending', evidence: 'No payment recorded in the member portal.',
        result: 'The annual program fee hasn\'t been paid yet.',
        next_step: 'Payment of the annual program fee through the member portal.' };
}

function reportFromReview(user, review, { draft = true } = {}) {
  return {
    member: {
      member_number: user.member_number,
      legal_name: review.findings?.member?.legal_name || user.company_name,
      dba: review.findings?.member?.dba || '',
      state: review.findings?.member?.state || '',
      enrolled_at: user.enrolled_at,
      deadline: user.deadline,
    },
    review_date: review.findings?.review_date || new Date().toISOString(),
    draft,
    items: review.findings.items,
    owner_only: !!review.findings.owner_only,
  };
}

async function emailFailure({ subject, message }) {
  try {
    await sendEmail({ To: process.env.ONBOARDING_NOTIFY_EMAIL, Subject: `⚠️ ${subject}`, TextBody: message });
  } catch (e) {
    console.error('Failure email failed:', e);
  }
}

// Opens the next review round. Returns { review, existing }: if the member already has an open
// (not finalized) round, that one is returned instead of creating another.
async function startReview(userId) {
  const { data: open } = await supabase.from(REVIEWS).select('id, round')
    .eq('user_id', userId).eq('status', 'ready').order('created_at', { ascending: false }).limit(1);
  if (open && open.length) return { review: open[0], existing: true };

  const { data: user, error: uErr } = await supabase.from(`${P}_users`).select('*').eq('id', userId).single();
  if (uErr) throw new Error(`Loading member: ${uErr.message}`);
  const { data: sections } = await supabase.from(`${P}_verification_sections`)
    .select('section_key, responses, review_notes, cleared_at').eq('user_id', userId);
  const gs = ((sections || []).find(s => s.section_key === 'registration') || {}).responses || {};
  const ownerOnly = requirements.isOwnerOnly(sections);
  const notes = sectionNotes(sections || []);

  const { data: lastFinal } = await supabase.from(REVIEWS).select('round, findings')
    .eq('user_id', userId).eq('status', 'finalized').order('created_at', { ascending: false }).limit(1);
  const base = lastFinal && lastFinal[0] && lastFinal[0].findings?.items ? lastFinal[0] : null;

  const items = {};
  for (const k of report.REVIEW_ITEM_KEYS) {
    const prev = base && base.findings.items[k];
    items[k] = prev && prev.status === 'cleared'
      ? { ...prev, carried_from_round: base.round }
      : { status: 'pending', evidence: '', result: '', next_step: '', my_note: notes[k] || '' };
  }
  // Solo operator (from the Company answer): these items aren't required.
  if (ownerOnly) for (const k of report.OWNER_ONLY_KEYS) items[k] = report.ownerOnlyItem(k, items[k]);
  // Solo operator with no CRM: CRM sign-in protection doesn't apply.
  if (requirements.noCrm(sections)) items.mfa_sor = { status: 'cleared', evidence: 'Not required: a solo operator with no CRM, who keeps merchant documents only on their own computer.', result: 'Requirement met.', next_step: '', reviewer_notes: [], screenshare_prompts: [] };
  items.payment = paymentItem(user);
  const findings = {
    items,
    owner_only: ownerOnly,
    member: { legal_name: gs.legal_name || user.company_name, dba: gs.dba || '', state: gs.state || '' },
    review_date: new Date().toISOString(),
  };

  const { count } = await supabase.from(REVIEWS).select('id', { count: 'exact', head: true })
    .eq('user_id', userId).neq('status', 'error');
  const { data: review, error } = await supabase.from(REVIEWS)
    .insert({ user_id: userId, company_name: user.company_name, round: (count || 0) + 1, status: 'ready', findings, submitted_email: user.email })
    .select('id, round').single();
  if (error) throw new Error(`Creating review: ${error.message}`);
  return { review, existing: false };
}

// Tells the admin a member submitted for final review.
async function notifySubmission(user, review) {
  const url = `${PORTAL}/admin/reviews/${review.id}`;
  await sendEmail({
    To: process.env.ONBOARDING_NOTIFY_EMAIL,
    Subject: `New final review submission: ${user.company_name}`,
    TextBody: `${user.company_name} (${user.member_number || 'no member number'}) submitted for final review and is now Under Review.\n\nReview round ${review.round}: ${url}\n\n${NAME} Portal`,
  });
}

module.exports = { startReview, notifySubmission, reportFromReview, emailFailure, fileItem, isOurFile, UPLOAD_BUCKET, postmark: sendEmail };
