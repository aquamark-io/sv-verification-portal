/**
 * Admin: members and section clearing (/admin/members). Mounted inside routes/admin.js,
 * after requireAdmin. Same file in both portals.
 *
 *   /admin/members                              every open membership, requirement by requirement
 *   /admin/members/:userId                      one member: details, requirements, reviews, activity, actions
 *   .../extend   (POST)  grant the one 90-day extension (new target date: 90 days from today, or from the
 *                        current target date if that's later)
 *   .../close    (POST)  close the membership and remove the directory listing
 *   .../reopen   (POST)  reopen a closed membership (the directory listing isn't added back automatically)
 *   .../checkins (POST)  pause or resume check-in emails for this member
 *   .../delete-evidence (POST)  permanently delete the member's uploaded evidence (type DELETE to confirm)
 *   /admin/members/:userId/sections/:key        the member's answers and files for one section
 *   .../clear    (POST)  mark the section cleared; optionally email the member
 *   .../unclear  (POST)  undo
 *   .../notes    (POST)  save reviewer notes for the final review, without clearing
 *
 * Reviewer notes (review_notes, by review item) are copied into that item's internal note when a final
 * review round opens (lib/review/rounds.js), e.g. Registration: "ABC Company confirmed registered in NY,
 * entity ID 204802".
 *
 * A section can be cleared once the member has marked it complete. If the member later changes
 * it (answers or files), cleared_at is reset in routes/sections.js and it needs clearing again.
 */
const express = require('express');
const supabase = require('../lib/supabase');
const PROGRAM = require('../lib/program');
const requirements = require('../lib/requirements');
const rounds = require('../lib/review/rounds');
const memberEmails = require('../lib/review/member-emails');
const { SECTION_DEFINITIONS } = requirements;
const report = require('../lib/review/report');
const { logAdmin, ACTIONS } = require('../lib/audit');
const checkins = require('../lib/checkins');
const membership = require('../lib/membership');

const router = express.Router();

const P = 'sv';
const USERS = `${P}_users`;
const SECTIONS_TABLE = `${P}_verification_sections`;
const UPLOADS = `${P}_uploads`;

// One portal section per requirement (lib/requirements.js); each is also one final-review item.
const SECTIONS = requirements.REQUIREMENTS.map(r => ({ key: r.key, name: r.name }));
const NAME = requirements.NAMES;
const SECTION_ITEMS = Object.fromEntries(requirements.KEYS.map(k => [k, [k]]));
const NOTE_HINT = {
  registration: 'e.g. ABC Company confirmed registered in NY, entity ID 204802',
};

// Notes from the form, trimmed; empty ones dropped.
function notesFrom(body, key) {
  const posted = (body && body.notes) || {};
  const out = {};
  for (const k of SECTION_ITEMS[key]) {
    const v = typeof posted[k] === 'string' ? posted[k].replace(/\r\n/g, '\n').trim() : '';
    if (v) out[k] = v;
  }
  return out;
}

// Saves notes on the section row, creating the row if the member hasn't opened the section yet.
async function saveNotes(userId, key, notes, section) {
  if (section) {
    const { error } = await supabase.from(SECTIONS_TABLE).update({ review_notes: notes }).eq('user_id', userId).eq('section_key', key);
    return error;
  }
  const { error } = await supabase.from(SECTIONS_TABLE).insert({ user_id: userId, section_key: key, status: 'incomplete', responses: {}, review_notes: notes });
  return error;
}

const audit = (req, action, user, key, detail = {}) => logAdmin(req, action, { targetType: 'member', targetId: user.id,
  targetLabel: `${user.company_name}: ${NAME[key]}`, detail }).catch(e => console.error(e.message));

const stripTags = s => String(s || '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();

// 'cleared' | 'done' | 'open' | 'na' (not required for owner-only teams) for each requirement.
const progressFor = rows => requirements.progress(rows);

// ---------- list ----------

router.get('/', async (req, res) => {
  const show = ['all', 'past_due'].includes(req.query.show) ? req.query.show : 'open';
  let q = supabase.from(USERS)
    .select('id, member_number, company_name, email, certification_status, payment_status, submitted, deadline, closed_at, enrolled_at')
    .order('company_name', { ascending: true }).limit(2000);
  if (show !== 'all') q = q.is('closed_at', null).not('certification_status', 'in', '("certified","declined")');
  const { data: users, error } = await q;
  const ids = (users || []).map(u => u.id);
  const { data: rows } = ids.length
    ? await supabase.from(SECTIONS_TABLE).select('user_id, section_key, status, cleared_at').in('user_id', ids)
    : { data: [] };
  const byUser = {};
  for (const r of rows || []) (byUser[r.user_id] = byUser[r.user_id] || []).push(r);

  const today = todayPacific();
  let members = (users || []).map(u => {
    const progress = progressFor(byUser[u.id]);
    const pastDue = !u.closed_at && !u.submitted && !['certified', 'declined', 'under_review'].includes(u.certification_status) && u.deadline && u.deadline < today;
    return { ...u, progress, pastDue, waiting: progress.filter(s => s.state === 'done').length };
  });
  if (show === 'past_due') members = members.filter(m => m.pastDue);
  // Members with sections waiting to be cleared first, then alphabetical.
  if (req.query.sort !== 'name') members.sort((a, b) => (b.waiting > 0) - (a.waiting > 0) || String(a.company_name).localeCompare(String(b.company_name)));

  res.render('admin/members', {
    members, sections: SECTIONS, show, sort: req.query.sort || 'waiting',
    loadError: error ? error.message : null, msg: req.query.msg || null,
  });
});

// ---------- one member ----------

const P_NAME = 'Secure Vendor';
const PORTAL_URL = 'https://portal.securevendor.org/login';
const { todayPacific, daysFrom, fmtYmd } = membership;
const memberBack = (userId, msg) => `/admin/members/${userId}${msg ? `?msg=${encodeURIComponent(msg)}` : ''}`;
const memberAudit = (req, action, user, detail = {}) => logAdmin(req, action, { targetType: 'member', targetId: user.id, targetLabel: user.company_name, detail })
  .catch(e => console.error(e.message));

async function loadMember(userId) {
  if (!/^[0-9a-f-]{36}$/i.test(userId)) return {};
  const [{ data: user }, { data: rows }, { data: reviews }, { data: activity }] = await Promise.all([
    supabase.from(USERS).select('*').eq('id', userId).maybeSingle(),
    supabase.from(SECTIONS_TABLE).select('*').eq('user_id', userId),
    supabase.from(`${P}_reviews`).select('id, round, status, created_at, sent_at, sent_status').eq('user_id', userId).order('created_at', { ascending: false }),
    supabase.from('portal_admin_audit').select('*').eq('program', PROGRAM).eq('target_id', userId).order('created_at', { ascending: false }).limit(50),
  ]);
  return { user, rows: rows || [], reviews: reviews || [], activity: activity || [] };
}

// Emails the member through the customer email switch: while it's off, nothing is sent.
async function emailMember(user, template, extra) {
  const pending = progressFor((await supabase.from(SECTIONS_TABLE).select('*').eq('user_id', user.id)).data || [])
    .filter(p => p.state === 'open').map(p => p.name);
  const e = checkins.buildEmail(template, { program: P_NAME, company: user.company_name, pending, portal: PORTAL_URL,
    email: user.email, ...extra });
  const settings = require('../lib/settings');
  if (!(await settings.get('customer_emails'))) return 'not sent (customer emails are off)';
  await rounds.postmark({ To: user.email, Subject: e.subject, HtmlBody: e.html, TextBody: e.text });
  return `emailed to ${user.email}`;
}

router.get('/:userId', async (req, res, next) => {
  try {
    const { user, rows, reviews, activity } = await loadMember(req.params.userId);
    if (!user) return res.status(404).send('Member not found.');
    const today = todayPacific();
    const settings = require('../lib/settings');
    res.render('admin/member', {
      user, reviews, activity, ACTIONS, progress: progressFor(rows), ownerOnly: requirements.isOwnerOnly(rows),
      today, daysToTarget: user.deadline ? daysFrom(today, user.deadline) : null,
      extendTo: fmtYmd(membership.extensionTarget(user)),
      emailsOn: await settings.get('customer_emails'), msg: req.query.msg || null, PROGRAM_NAME: P_NAME,
      evidenceCount: (await evidenceFor(user.id)).length,
    });
  } catch (err) { next(err); }
});

router.post('/:userId/extend', async (req, res, next) => {
  try {
    const { user } = await loadMember(req.params.userId);
    if (!user) return res.status(404).send('Member not found.');
    if (user.extension_granted_at) return res.redirect(memberBack(user.id, 'This member has already used their extension.'));
    if (user.closed_at) return res.redirect(memberBack(user.id, 'Reopen the membership before granting an extension.'));
    const newDeadline = await membership.grantExtension(user, req.admin.name);
    if (!newDeadline) return res.redirect(memberBack(user.id, 'This member has already used their extension.'));
    const done = { deadline: newDeadline };
    let note = '';
    if (req.body.email === 'on') {
      try { note = ` Email ${await emailMember(user, 'extension', { target: fmtYmd(done.deadline), extensionDays: daysFrom(user.deadline, done.deadline) })}.`; }
      catch (e) { note = ` The email failed: ${e.message}`; }
    }
    await memberAudit(req, 'extension_granted', user, { from: user.deadline, to: done.deadline });
    res.redirect(memberBack(user.id, `Extension granted. New target date: ${fmtYmd(done.deadline)}.${note}`));
  } catch (err) { next(err); }
});

router.post('/:userId/close', async (req, res, next) => {
  try {
    const { user } = await loadMember(req.params.userId);
    if (!user) return res.status(404).send('Member not found.');
    if (user.closed_at) return res.redirect(memberBack(user.id, 'Already closed.'));
    const result = await membership.closeMembership(user);
    if (!result.closed) return res.redirect(memberBack(user.id, 'Already closed.'));
    const DIR = { removed: 'Directory listing removed (live in a few minutes).', not_found: 'No directory listing matched, so the directory wasn\'t changed.',
      ambiguous: 'More than one directory listing matched, so nothing was removed. Remove it by hand.', certified: 'The listing shows Certified, so it was left in place. Remove it by hand if needed.' };
    const dir = result.directory;
    if (dir === 'error') DIR.error = `The directory couldn't be updated (${result.error}). Check Status, then remove the listing by hand.`;
    let note = '';
    if (req.body.email === 'on') {
      try { note = ` Closing email ${await emailMember(user, 'closed', { target: fmtYmd(user.deadline) })}.`; }
      catch (e) { note = ` The email failed: ${e.message}`; }
    }
    await memberAudit(req, 'membership_closed', user, { directory: dir });
    res.redirect(memberBack(user.id, `Membership closed. ${DIR[dir]}${note}`));
  } catch (err) { next(err); }
});

// Deletes the evidence a member uploaded (files and links): for deletion requests under the Program Terms, or
// an agreement like a vendor's order form. Keeps what we sent them (review reports, badges, media kits),
// their written answers, reviews and certification status. Typed confirmation; can't be undone.
const isEvidence = u => u.section_key !== 'final_review' && !rounds.isOurFile(u);
async function evidenceFor(userId) {
  const { data, error } = await supabase.from(UPLOADS).select('id, section_key, field_key, file_name, file_path, link_url, uploaded_at').eq('user_id', userId);
  if (error) throw new Error(`Loading uploads: ${error.message}`);
  return (data || []).filter(isEvidence);
}

// Preview of the Certificate of Deletion (marked Preview): today's date, the member's current evidence.
router.get('/:userId/deletion-certificate-preview.pdf', async (req, res, next) => {
  try {
    const { user } = await loadMember(req.params.userId);
    if (!user) return res.status(404).send('Member not found.');
    const items = (await evidenceFor(user.id)).map(u => ({ name: u.file_name || u.link_url, section: u.section_key, uploaded_at: u.uploaded_at }));
    const pdf = await require('../lib/deletion-certificate').preview(user, items);
    res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': 'inline; filename="Certificate of Deletion (preview).pdf"' }).send(pdf);
  } catch (err) { next(err); }
});

router.post('/:userId/delete-evidence', async (req, res, next) => {
  try {
    const { user } = await loadMember(req.params.userId);
    if (!user) return res.status(404).send('Member not found.');
    if (String(req.body.confirm || '').trim().toUpperCase() !== 'DELETE') return res.redirect(memberBack(user.id, 'Nothing deleted: type DELETE to confirm.'));
    const evidence = await evidenceFor(user.id);
    if (!evidence.length) return res.redirect(memberBack(user.id, 'This member has no uploaded evidence.'));
    const paths = evidence.map(u => u.file_path).filter(Boolean);
    for (let i = 0; i < paths.length; i += 100) {
      const { error } = await supabase.storage.from(rounds.UPLOAD_BUCKET).remove(paths.slice(i, i + 100));
      if (error) throw new Error(`Deleting files: ${error.message}`);
    }
    const { error } = await supabase.from(UPLOADS).delete().in('id', evidence.map(u => u.id));
    if (error) throw new Error(`Files deleted, but their records weren't: ${error.message}`);
    const links = evidence.length - paths.length;
    // The list of what was deleted stays in the audit log, as proof of deletion if the member asks.
    const items = evidence.map(u => ({ name: u.file_name || u.link_url, section: u.section_key, uploaded_at: u.uploaded_at }));
    await memberAudit(req, 'evidence_deleted', user, { files: paths.length, links, items });
    // Signed Certificate of Deletion, added to the member's All Uploads as their written proof.
    // Then (box ticked) emailed to the member with it attached, copying the Program Director.
    const certs = require('../lib/deletion-certificate');
    const deletedAt = new Date().toISOString();
    let cert = null, note;
    try { cert = await certs.issue(user, items, deletedAt); note = 'The signed Certificate of Deletion is in their All Uploads.'; }
    catch (e) { console.error('Deletion certificate failed:', e); note = 'The Certificate of Deletion couldn\'t be made, so nothing was emailed: check the logs.'; }
    if (cert && req.body.email === 'on') {
      const settings = require('../lib/settings');
      if (!(await settings.get('customer_emails'))) note += ' Not emailed: customer emails are off in Settings.';
      else {
        try { await certs.email(user, cert, evidence.length, deletedAt); note += ` Emailed to ${user.email} (CC christina@aquamark.io).`; }
        catch (e) { console.error('Deletion certificate email failed:', e); note += ` The email failed: ${e.message}`; }
      }
    }
    const what = [paths.length && `${paths.length} file${paths.length === 1 ? '' : 's'}`, links && `${links} link${links === 1 ? '' : 's'}`].filter(Boolean).join(' and ');
    res.redirect(memberBack(user.id, `Deleted ${what} on ${fmtYmd(todayPacific())}. Their answers, reports and certification status are kept. ${note}`));
  } catch (err) { next(err); }
});

router.post('/:userId/reopen', async (req, res, next) => {
  try {
    const { user } = await loadMember(req.params.userId);
    if (!user) return res.status(404).send('Member not found.');
    if (!user.closed_at) return res.redirect(memberBack(user.id, 'This membership is open.'));
    const { error } = await supabase.from(USERS).update({ closed_at: null }).eq('id', user.id);
    if (error) return res.redirect(memberBack(user.id, `Error: ${error.message}`));
    await memberAudit(req, 'membership_reopened', user);
    res.redirect(memberBack(user.id, 'Membership reopened. If they should be listed in the directory again, add them back by hand.'));
  } catch (err) { next(err); }
});

router.post('/:userId/checkins', async (req, res, next) => {
  try {
    const { user } = await loadMember(req.params.userId);
    if (!user) return res.status(404).send('Member not found.');
    const paused = req.body.paused === 'true';
    const { error } = await supabase.from(USERS).update({ checkins_paused: paused }).eq('id', user.id);
    if (error) return res.redirect(memberBack(user.id, `Error: ${error.message}`));
    await memberAudit(req, paused ? 'checkins_paused' : 'checkins_resumed', user);
    res.redirect(memberBack(user.id, paused ? 'Check-in emails paused for this member.' : 'Check-in emails resumed for this member.'));
  } catch (err) { next(err); }
});

// ---------- one section ----------

async function load(userId, key) {
  if (!NAME[key]) return {};
  const [{ data: user }, { data: rows }, { data: uploads }] = await Promise.all([
    supabase.from(USERS).select('*').eq('id', userId).maybeSingle(),
    supabase.from(SECTIONS_TABLE).select('*').eq('user_id', userId),
    supabase.from(UPLOADS).select('id, field_key, file_name, file_size, link_url, uploaded_at')
      .eq('user_id', userId).eq('section_key', key).order('uploaded_at', { ascending: true }),
  ]);
  if (!user) return {};
  const section = (rows || []).find(r => r.section_key === key) || null;
  return { user, rows: rows || [], section, uploads: uploads || [] };
}

// Question/answer pairs as the member saw them (hidden follow-ups left out), plus their files.
function answersFor(definition, responses, uploads) {
  const out = [];
  const used = new Set();
  const shown = q => {
    const w = q.showWhen;
    if (!w) return true;
    const v = responses[w.key];
    if (w.value !== undefined) return v === w.value;
    if (w.includes !== undefined) return Array.isArray(v) ? v.includes(w.includes) : v === w.includes;
    return true;
  };
  for (const q of definition.questions || []) {
    if (['success', 'warning', 'section-break', 'info', 'look'].includes(q.type) || !shown(q)) continue;
    const label = stripTags(q.topic || q.label || q.key);
    if (q.type === 'file') {
      const files = uploads.filter(u => u.field_key === q.key);
      files.forEach(f => used.add(f.id));
      out.push({ label, files, hint: stripTags(q.label) });
      continue;
    }
    let v = responses[q.key];
    if (q.type === 'checkbox') v = v ? 'Yes' : 'No';
    else if (Array.isArray(v)) v = v.join(', ');
    out.push({ label, value: v == null || v === '' ? null : String(v) });
  }
  const other = uploads.filter(u => !used.has(u.id) && !rounds.isOurFile(u));
  if (other.length) out.push({ label: 'Other files', files: other });
  return out;
}

router.get('/:userId/sections/:key', async (req, res) => {
  const { key } = req.params;
  const { user, rows, section, uploads } = await load(req.params.userId, key);
  if (!user) return res.status(404).send('Member or section not found.');
  const definition = SECTION_DEFINITIONS[key];
  res.render('admin/member-section', {
    user, key, name: NAME[key], definition, section,
    answers: answersFor(definition, (section && section.responses) || {}, uploads),
    progress: progressFor(rows), sections: SECTIONS, notRequired: requirements.notRequired(key, rows),
    items: SECTION_ITEMS[key].map(k => ({ key: k, name: report.ITEM_NAMES[k], note: ((section && section.review_notes) || {})[k] || '', hint: NOTE_HINT[k] || '' })),
    msg: req.query.msg || null,
  });
});

const back = (userId, key, msg) => `/admin/members/${userId}/sections/${key}${msg ? `?msg=${encodeURIComponent(msg)}` : ''}`;

router.post('/:userId/sections/:key/clear', async (req, res) => {
  const { userId, key } = req.params;
  const { user, rows, section } = await load(userId, key);
  if (!user) return res.status(404).send('Member or section not found.');
  if (!section || section.status !== 'complete') return res.redirect(back(userId, key, 'The member hasn\'t marked this section complete yet, so it can\'t be cleared.'));
  if (section.cleared_at) return res.redirect(back(userId, key, 'Already cleared.'));

  const clearedAt = new Date().toISOString();
  const { error } = await supabase.from(SECTIONS_TABLE).update({ cleared_at: clearedAt, review_notes: notesFrom(req.body, key) })
    .eq('user_id', userId).eq('section_key', key);
  if (error) return res.redirect(back(userId, key, `Error: ${error.message}`));

  await audit(req, 'requirement_cleared', user, key, { emailed: req.body.email === 'on' });
  let note = `${NAME[key]} cleared.`;
  if (req.body.email === 'on') {
    const progress = progressFor(rows.map(r => (r.section_key === key ? { ...r, cleared_at: clearedAt } : r)));
    try {
      await rounds.postmark({ To: user.email, Tag: 'section-cleared', ...memberEmails.sectionClearedEmail(user, NAME[key], progress) });
      note += ` Email sent to ${user.email}.`;
    } catch (e) {
      note += ` The email failed: ${e.message}`;
    }
  } else {
    note += ' No email sent.';
  }
  res.redirect(back(userId, key, note));
});

router.post('/:userId/sections/:key/notes', async (req, res) => {
  const { userId, key } = req.params;
  const { user, section } = await load(userId, key);
  if (!user) return res.status(404).send('Member or section not found.');
  const error = await saveNotes(userId, key, notesFrom(req.body, key), section);
  if (!error) await audit(req, 'requirement_notes_saved', user, key);
  res.redirect(back(userId, key, error ? `Error: ${error.message}` : 'Notes saved. They appear on the final review as internal notes.'));
});

router.post('/:userId/sections/:key/unclear', async (req, res) => {
  const { userId, key } = req.params;
  if (!NAME[key]) return res.status(404).send('Section not found.');
  const { user } = await load(userId, key);
  if (!user) return res.status(404).send('Member not found.');
  const { error } = await supabase.from(SECTIONS_TABLE).update({ cleared_at: null })
    .eq('user_id', userId).eq('section_key', key);
  if (!error) await audit(req, 'requirement_uncleared', user, key);
  res.redirect(back(userId, key, error ? `Error: ${error.message}` : `${NAME[key]} is no longer cleared. The member wasn't emailed.`));
});

module.exports = router;
module.exports.progressFor = progressFor;
module.exports.SECTION_ITEMS = SECTION_ITEMS;
