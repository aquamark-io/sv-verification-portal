/**
 * Admin (/admin). Named admins sign in with an emailed code (routes/admin-auth.js); every action is
 * recorded in the audit log (lib/audit.js, shown under Activity).
 *
 *   /admin                  review list (all members, newest first)
 *   /admin/reviews/:id      item-by-item editor: Save, Preview PDF, Finalize
 *   .../reopen              back to draft (only before it's sent)
 *   .../send                publish the final report to the member + short email + status update
 *   .../delete              delete an unfinalized draft (e.g. test drafts)
 *   /admin/files/:uploadId  open any member's evidence file (signed URL)
 *   /admin/members          members by requirement; clear requirements before final review (routes/admin-members.js)
 *   /admin/settings, /status, /activity   switches and admins, health checks, audit log (routes/admin-settings.js)
 */
const express = require('express');
const supabase = require('../lib/supabase');
const report = require('../lib/review/report');
const rounds = require('../lib/review/rounds');
const admin = require('../middleware/admin');
const { logAdmin } = require('../lib/audit');
const memberEmails = require('../lib/review/member-emails');
const directory = require('../lib/directory');
const fs = require('fs');
const path = require('path');

const badgeLib = require('../lib/badge');

const router = express.Router();

const STATUSES = ['cleared', 'pending', 'flagged'];
const TEXT_FIELDS = ['evidence', 'result', 'next_step', 'my_note'];

// ---------- sign in (emailed code) ----------
router.use(require('./admin-auth'));

router.use(admin.requireAdmin);
router.use((req, res, next) => {
  res.locals.fmtDate = report.fmtDate;
  res.locals.fmtDateTime = d => d ? new Date(d).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'America/Los_Angeles' }) : '';
  res.locals.num = n => (n == null ? '' : Number(n).toLocaleString('en-US'));
  next();
});

// Records an admin action after it's done. A failure to record is logged, never undoes the action.
const audit = (req, action, opts) => logAdmin(req, action, opts).catch(e => console.error(e.message));
const reviewTarget = (review, user) => ({ targetType: 'member', targetId: review.user_id,
  targetLabel: `${(user && user.company_name) || review.company_name} (review round ${review.round})` });

// Settings, Status, Activity.
router.use(require('./admin-settings'));
// Relaunch invitation.
router.use(require('./admin-relaunch'));

// Members list and section clearing (before final review).
router.use('/members', require('./admin-members'));

// Secure Vendor members and verification call notes (no portal of its own).

// ---------- helpers ----------

async function loadReview(id) {
  const { data: review, error } = await supabase.from('sv_reviews').select('*').eq('id', id).single();
  if (error || !review) return {};
  const { data: user } = await supabase.from('sv_users').select('*').eq('id', review.user_id).single();
  // Until it's sent, the report's company details follow the member's Company answers, so a correction
  // (legal name, DBA, state) shows up in the next preview or final PDF. Sent reports stay as sent.
  if (!review.sent_at && review.findings) {
    const { data: reg } = await supabase.from('sv_verification_sections').select('responses')
      .eq('user_id', review.user_id).eq('section_key', 'registration').maybeSingle();
    const gs = (reg && reg.responses) || {};
    review.findings.member = { ...(review.findings.member || {}),
      legal_name: gs.legal_name || (user && user.company_name) || '', dba: gs.dba || '', state: gs.state || '' };
  }
  return { review, user };
}

const back = (id, msg) => `/admin/reviews/${id}${msg ? `?msg=${encodeURIComponent(msg)}` : ''}`;

// Applies the editor form to the review's findings. Returns the updated findings.
function applyEdits(review, body) {
  const findings = review.findings;
  const posted = body.items || {};
  for (const k of report.ITEM_KEYS) {
    const item = findings.items[k];
    const p = posted[k];
    if (!item || !p) continue;
    if (STATUSES.includes(p.status)) item.status = p.status;
    for (const f of TEXT_FIELDS) {
      if (typeof p[f] === 'string') item[f] = p[f].replace(/\r\n/g, '\n').trim();
    }
  }
  findings.owner_only = body.owner_only === 'on';
  // Owner-only clears Background Checks, Offboarding Process and Download Safeguards. Unchecking it reopens them for review.
  for (const k of report.OWNER_ONLY_KEYS) {
    const item = findings.items[k] || {};
    if (findings.owner_only) findings.items[k] = report.ownerOnlyItem(k, item);
    else if (item.owner_only_auto) {
      findings.items[k] = { ...item, status: 'pending', owner_only_auto: false,
        evidence: 'No longer marked owner-only. Review the evidence for this item.', result: '', next_step: '' };
    }
  }
  return findings;
}

async function saveEdits(review, body) {
  const findings = applyEdits(review, body);
  const reviewer_notes = typeof body.reviewer_notes === 'string' ? body.reviewer_notes.trim() : review.reviewer_notes;
  const { error } = await supabase.from('sv_reviews')
    .update({ findings, reviewer_notes, updated_at: new Date().toISOString() }).eq('id', review.id);
  if (error) throw new Error(`Saving: ${error.message}`);
  return { ...review, findings, reviewer_notes };
}

async function pdfFor(user, review, { draft }) {
  const html = report.renderHtml(rounds.reportFromReview(user, review, { draft }));
  return report.renderPdf(html);
}

const reportFileName = (user, review, draft) =>
  `Secure Vendor Final Review - ${user.company_name} (${user.member_number}) - Round ${review.round}${draft ? ' DRAFT' : ''}.pdf`;

function sendPdf(res, pdf, name, inline = true) {
  res.set('Content-Type', 'application/pdf');
  res.set('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename="${name.replace(/"/g, '')}"`);
  res.send(pdf);
}

// ---------- list ----------

// One row per member: their current review (newest, skipping failed runs that produced nothing
// when an earlier usable one exists) and how many items are cleared.
router.get('/', async (req, res) => {
  const { data: reviews, error } = await supabase.from('sv_reviews')
    .select('id, user_id, company_name, round, status, created_at, updated_at, sent_at, sent_status, error')
    .order('created_at', { ascending: false }).limit(1000);
  const groups = new Map();
  for (const r of reviews || []) {
    if (!groups.has(r.user_id)) groups.set(r.user_id, []);
    groups.get(r.user_id).push(r);
  }
  const rows = [];
  for (const [userId, list] of groups) {
    // Newest first. A failed run with no draft only counts as current if it's the newest thing.
    const current = list.find(r => !(r.status === 'error')) || list[0];
    const newestError = list[0].status === 'error' ? list[0] : null;
    rows.push({ userId, current, newestError, activity: list[0].updated_at || list[0].created_at });
  }
  const ids = rows.map(r => r.userId);
  const curIds = rows.map(r => r.current.id);
  const [{ data: users }, { data: itemRows }] = ids.length ? await Promise.all([
    supabase.from('sv_users').select('id, member_number, company_name, certification_status').in('id', ids),
    supabase.from('sv_reviews').select('id, findings->items').in('id', curIds),
  ]) : [{ data: [] }, { data: [] }];
  const userById = Object.fromEntries((users || []).map(u => [u.id, u]));
  const itemsById = Object.fromEntries((itemRows || []).map(r => [r.id, r.items]));
  for (const row of rows) {
    row.member = userById[row.userId] || {};
    const items = itemsById[row.current.id];
    row.items = items ? report.ITEM_KEYS.map(k => ({ key: k, name: report.ITEM_NAMES[k], status: (items[k] && items[k].status) || 'pending' })) : null;
    row.cleared = row.items ? row.items.filter(i => i.status === 'cleared').length : null;
  }
  rows.sort((a, b) => new Date(b.activity) - new Date(a.activity));
  res.render('admin/list', { rows, total: report.ITEM_KEYS.length, loadError: error ? error.message : null, msg: req.query.msg || null });
});

// Open a review round for a member (or go to their open one). Doesn't change their status.
router.post('/run', async (req, res) => {
  const memberNumber = String(req.body.member || '').trim().toUpperCase();
  const { data: user } = await supabase.from('sv_users').select('id, company_name').eq('member_number', memberNumber).maybeSingle();
  if (!user) return res.redirect(`/admin?msg=${encodeURIComponent(`No member ${memberNumber}.`)}`);
  try {
    const { review, existing } = await rounds.startReview(user.id);
    if (!existing) await audit(req, 'review_opened', reviewTarget({ ...review, user_id: user.id }, user));
    res.redirect(`/admin/reviews/${review.id}`);
  } catch (e) {
    res.redirect(`/admin?msg=${encodeURIComponent(e.message)}`);
  }
});

// ---------- review page ----------

router.get('/reviews/:id', async (req, res) => {
  const { review, user } = await loadReview(req.params.id);
  if (!review) return res.status(404).send('Review not found.');

  const [{ data: uploads }, { data: allReviews }] = await Promise.all([
    supabase.from('sv_uploads').select('id, section_key, field_key, file_name, file_size, mime_type, link_url, uploaded_at')
      .eq('user_id', user.id).order('uploaded_at', { ascending: true }),
    supabase.from('sv_reviews').select('id, round, status, created_at, sent_at, error').eq('user_id', user.id),
  ]);

  const filesByItem = {};
  for (const u of uploads || []) {
    if (rounds.isOurFile(u)) continue;
    const item = rounds.fileItem(u);
    if (!item) continue;
    (filesByItem[item] = filesByItem[item] || []).push(u);
  }

  const history = (allReviews || []).filter(r => r.id !== review.id)
    .sort((a, b) => new Date(b.created_at) - new Date(a.created_at));

  res.render('admin/review', {
    review, user, filesByItem, history,
    sections: report.SECTIONS,
    overall: review.findings?.items ? report.overallStatus(review.findings.items) : null,
    locked: review.status === 'finalized',
    msg: req.query.msg || null,
  });
});

// Save / Preview / Finalize all post the editor form, so nothing typed is lost.
router.post('/reviews/:id', async (req, res) => {
  const { review, user } = await loadReview(req.params.id);
  if (!review) return res.status(404).send('Review not found.');
  const action = req.body.action || 'save';
  if (review.status === 'finalized') return res.redirect(back(review.id, 'This review is finalized. Reopen it to edit.'));
  if (!review.findings) return res.redirect(back(review.id, 'This review has no report to edit.'));

  try {
    const saved = await saveEdits(review, req.body);

    if (action === 'preview') {
      return sendPdf(res, await pdfFor(user, saved, { draft: true }), reportFileName(user, saved, true));
    }

    if (action === 'finalize') {
      saved.findings.review_date = new Date().toISOString();
      const pdf = await pdfFor(user, saved, { draft: false });
      // One final file per review, replaced if it's reopened and finalized again.
      const pdfPath = `${user.id}/reviews/${review.id}-final.pdf`;
      const { error: upErr } = await supabase.storage.from(rounds.UPLOAD_BUCKET)
        .upload(pdfPath, pdf, { contentType: 'application/pdf', upsert: true });
      if (upErr) throw new Error(`Saving final PDF: ${upErr.message}`);
      if (review.final_pdf_path && review.final_pdf_path !== pdfPath) {
        await supabase.storage.from(rounds.UPLOAD_BUCKET).remove([review.final_pdf_path]);
      }
      const { error } = await supabase.from('sv_reviews').update({
        status: 'finalized', finalized_at: new Date().toISOString(), final_pdf_path: pdfPath,
        findings: saved.findings, error: null,
      }).eq('id', review.id);
      if (error) throw new Error(`Finalizing: ${error.message}`);
      await audit(req, 'review_finalized', reviewTarget(review, user));
      return res.redirect(back(review.id, 'Finalized. Check the final PDF, then Send to member.'));
    }

    await audit(req, 'review_saved', reviewTarget(review, user));
    res.redirect(back(review.id, 'Saved.'));
  } catch (e) {
    console.error('Admin review action failed:', e);
    if (action === 'preview') return res.status(500).send(`Preview failed: ${e.message}`);
    res.redirect(back(review.id, `Error: ${e.message}`));
  }
});

router.get('/reviews/:id/preview.pdf', async (req, res) => {
  const { review, user } = await loadReview(req.params.id);
  if (!review || !review.findings) return res.status(404).send('No draft to preview.');
  try {
    sendPdf(res, await pdfFor(user, review, { draft: review.status !== 'finalized' }), reportFileName(user, review, review.status !== 'finalized'));
  } catch (e) {
    res.status(500).send(`Preview failed: ${e.message}`);
  }
});

router.get('/reviews/:id/final.pdf', async (req, res) => {
  const { review, user } = await loadReview(req.params.id);
  if (!review || !review.final_pdf_path) return res.status(404).send('No final PDF.');
  const { data, error } = await supabase.storage.from(rounds.UPLOAD_BUCKET).download(review.final_pdf_path);
  if (error || !data) return res.status(500).send(`Could not load the final PDF: ${error ? error.message : 'empty'}`);
  sendPdf(res, Buffer.from(await data.arrayBuffer()), reportFileName(user, review, false));
});

router.post('/reviews/:id/reopen', async (req, res) => {
  const { review } = await loadReview(req.params.id);
  if (!review) return res.status(404).send('Review not found.');
  if (review.sent_at) return res.redirect(back(review.id, 'Already sent to the member, so it can\'t be reopened.'));
  await supabase.from('sv_reviews').update({ status: 'ready', finalized_at: null }).eq('id', review.id);
  await audit(req, 'review_reopened', reviewTarget(review));
  res.redirect(back(review.id, 'Reopened for editing.'));
});

router.post('/reviews/:id/delete', async (req, res) => {
  const { review } = await loadReview(req.params.id);
  if (!review) return res.redirect('/admin');
  if (review.status === 'finalized') return res.redirect(back(review.id, 'Finalized reviews can\'t be deleted.'));
  const paths = [review.draft_pdf_path, review.final_pdf_path].filter(Boolean);
  if (paths.length) await supabase.storage.from(rounds.UPLOAD_BUCKET).remove(paths);
  await supabase.from('sv_reviews').delete().eq('id', review.id);
  await audit(req, 'review_deleted', reviewTarget(review));
  res.redirect(`/admin?msg=${encodeURIComponent(`Deleted a draft for ${review.company_name}.`)}`);
});

// The member's email: short notice if items are pending, formal congratulations if certified.
async function emailMember(user, newStatus, openCount, { directoryListed = false } = {}) {
  const msg = newStatus === 'certified'
    ? memberEmails.certifiedEmail(user, { directoryListed })
    : memberEmails.pendingEmail(user, openCount);
  // Certified emails are copied to the program director.
  const cc = newStatus === 'certified' ? { Cc: 'christina@aquamark.io' } : {};
  await rounds.postmark({ To: user.email, ...cc, ...msg });
}

// Resends the member's email for a review that was already sent (e.g. after a failed email).
router.post('/reviews/:id/email', async (req, res) => {
  const { review, user } = await loadReview(req.params.id);
  if (!review || !review.sent_at) return res.redirect(back(req.params.id, 'This review hasn\'t been sent.'));
  const openCount = report.ITEM_KEYS.filter(k => review.findings.items[k] && review.findings.items[k].status !== 'cleared').length;
  try {
    const sentInfo = review.findings.sent || {};
    await emailMember(user, review.sent_status || (openCount ? 'applied' : 'certified'), openCount,
      { directoryListed: ['updated', 'already'].includes(sentInfo.directory) });
    await audit(req, 'review_email_resent', reviewTarget(review, user));
    res.redirect(back(review.id, `Email sent to ${user.email}.`));
  } catch (e) {
    res.redirect(back(review.id, `Email failed: ${e.message}`));
  }
});

// Rebuild a sent report from its saved findings with the current template, and replace the
// member's copy under All Uploads (same file, same review date). No email; status unchanged.
router.post('/reviews/:id/refresh', async (req, res) => {
  const { review, user } = await loadReview(req.params.id);
  if (!review || !review.sent_at || !review.final_pdf_path) return res.redirect(back(req.params.id, 'Only sent reviews can be refreshed.'));
  try {
    const pdf = await pdfFor(user, review, { draft: false });
    const fileName = `Secure Vendor Final Review - Round ${review.round}.pdf`;
    const { data: rows, error: qErr } = await supabase.from('sv_uploads').select('id, file_path')
      .eq('user_id', user.id).eq('field_key', 'final_review_report').eq('file_name', fileName)
      .order('uploaded_at', { ascending: false }).limit(1);
    if (qErr) throw new Error(qErr.message);
    if (!rows || !rows.length) throw new Error('The member\'s copy of this report wasn\'t found under All Uploads.');
    for (const p of [rows[0].file_path, review.final_pdf_path]) {
      const { error } = await supabase.storage.from(rounds.UPLOAD_BUCKET).upload(p, pdf, { contentType: 'application/pdf', upsert: true });
      if (error) throw new Error(error.message);
    }
    await supabase.from('sv_uploads').update({ file_size: pdf.length }).eq('id', rows[0].id);
    await audit(req, 'review_refreshed', reviewTarget(review, user));
    res.redirect(back(review.id, 'Sent PDF refreshed. The member\'s copy under All Uploads now uses the current template. No email was sent.'));
  } catch (e) {
    res.redirect(back(review.id, `Refresh failed, the member's copy is unchanged: ${e.message}`));
  }
});

// Publish the final report to the member, email them, and set their status:
// all cleared -> certified; anything open -> applied (so they can Resubmit).
router.post('/reviews/:id/send', async (req, res) => {
  const { review, user } = await loadReview(req.params.id);
  if (!review) return res.status(404).send('Review not found.');
  if (review.status !== 'finalized' || !review.final_pdf_path) return res.redirect(back(review.id, 'Finalize before sending.'));
  if (review.sent_at) return res.redirect(back(review.id, 'Already sent.'));

  // Claim the send first so a double click can't send twice.
  const sentAt = new Date().toISOString();
  const { data: claimed } = await supabase.from('sv_reviews').update({ sent_at: sentAt })
    .eq('id', review.id).is('sent_at', null).select('id');
  if (!claimed || !claimed.length) return res.redirect(back(review.id, 'Already sent.'));

  try {
    // 1. Copy the final PDF to the member's files (shows under All Uploads with a Download button).
    const { data: file, error: dlErr } = await supabase.storage.from(rounds.UPLOAD_BUCKET).download(review.final_pdf_path);
    if (dlErr || !file) throw new Error(`Loading final PDF: ${dlErr ? dlErr.message : 'empty'}`);
    const pdf = Buffer.from(await file.arrayBuffer());
    const fileName = `Secure Vendor Final Review - Round ${review.round}.pdf`;
    const memberPath = `${user.id}/final-review/${Date.now()}_Secure_Vendor_Final_Review_Round_${review.round}.pdf`;
    const { error: upErr } = await supabase.storage.from(rounds.UPLOAD_BUCKET)
      .upload(memberPath, pdf, { contentType: 'application/pdf', upsert: false });
    if (upErr) throw new Error(`Publishing report: ${upErr.message}`);
    const { error: rowErr } = await supabase.from('sv_uploads').insert({
      user_id: user.id, section_key: 'final_review', field_key: 'final_review_report',
      file_name: fileName, file_path: memberPath, file_size: pdf.length, mime_type: 'application/pdf',
    });
    if (rowErr) throw new Error(`Publishing report: ${rowErr.message}`);

    // 2. Member status.
    const items = review.findings.items;
    const open = report.ITEM_KEYS.filter(k => items[k] && items[k].status !== 'cleared');
    const newStatus = open.length ? 'applied' : 'certified';
    const { error: stErr } = await supabase.from('sv_users')
      .update({ certification_status: newStatus, ...(newStatus === 'applied' ? { submitted: false } : {}) }).eq('id', user.id);
    if (stErr) throw new Error(`Updating member status: ${stErr.message}`);

    // 2b. The dashboard mirrors the review: cleared items show as cleared; pending ones are unchecked with
    // "What we need" shown inside, until the member saves them again (routes/sections.js clears the note).
    await syncSections(user.id, items);

    // 3. Certified: badge in All Uploads, directory listing to Certified.
    const notes = [];
    const sentInfo = { badge: null, directory: null };
    if (newStatus === 'certified') {
      try {
        await badgeLib.issueBadge(user, badgeLib.certificationYear());
        sentInfo.badge = 'added';
      } catch (e) {
        sentInfo.badge = 'error';
        notes.push(`The badge couldn't be added (${e.message}); upload it by hand.`);
      }
      try {
        const m = review.findings.member || {};
        sentInfo.directory = await directory.certifyMember(
          [user.company_name, m.legal_name, m.dba].filter(v => v && !/^n\/?a$/i.test(String(v).trim())),
          user.company_name);
      } catch (e) {
        sentInfo.directory = 'error';
        notes.push(`The directory update failed (${e.message}); update it by hand.`);
      }
      if (sentInfo.directory === 'not_found') notes.push('No directory listing matched this member, so the directory wasn\'t changed and the email doesn\'t mention it. Update it by hand if they should be listed.');
      if (sentInfo.directory === 'ambiguous') notes.push('More than one directory listing matched, so nothing was changed. Update it by hand.');
    }
    await supabase.from('sv_reviews')
      .update({ sent_status: newStatus, findings: { ...review.findings, sent: sentInfo } }).eq('id', review.id);
    review.findings.sent = sentInfo;
    await audit(req, 'review_sent', { ...reviewTarget(review, user), detail: { result: newStatus, badge: sentInfo.badge, directory: sentInfo.directory } });

    // 4. Email.
    try {
      await emailMember(user, newStatus, open.length, { directoryListed: ['updated', 'already'].includes(sentInfo.directory) });
    } catch (e) {
      return res.redirect(back(review.id, [`Report published and status set to ${newStatus}, but the email failed: ${e.message}. Use Email member again once it's fixed.`, ...notes].join(' ')));
    }
    if (notes.length) return res.redirect(back(review.id, [`Sent. ${user.company_name} is now ${newStatus}.`, ...notes].join(' ')));
    if (newStatus === 'certified') {
      return res.redirect(back(review.id, `Sent. ${user.company_name} is now certified: badge added${sentInfo.directory === 'updated' ? ', directory updated (live in a few minutes)' : ', directory already showed Certified'}, congratulations email sent.`));
    }
    res.redirect(back(review.id, `Sent. ${user.company_name} is now ${newStatus}.`));
  } catch (e) {
    console.error('Send failed:', e);
    await supabase.from('sv_reviews').update({ sent_at: null }).eq('id', review.id);
    res.redirect(back(review.id, `Send failed, nothing was emailed: ${e.message}`));
  }
});

// Copies a sent review's results onto the member's requirements (see Send above).
async function syncSections(userId, items) {
  const requirements = require('../lib/requirements');
  const SECTIONS = 'sv_verification_sections';
  const { data: rows } = await supabase.from(SECTIONS).select('section_key, cleared_at').eq('user_id', userId);
  const now = new Date().toISOString();
  for (const k of requirements.KEYS) {
    const it = items[k];
    if (!it) continue;
    const row = (rows || []).find(x => x.section_key === k);
    const change = it.status === 'cleared'
      ? (row && row.cleared_at ? null : { cleared_at: now, review_feedback: null })
      : { status: 'incomplete', cleared_at: null, review_feedback: (it.next_step || '').trim() || (it.result || '').trim() || 'Our team needs more information for this requirement.' };
    if (!change) continue;
    const { error } = row
      ? await supabase.from(SECTIONS).update(change).eq('user_id', userId).eq('section_key', k)
      : await supabase.from(SECTIONS).insert({ user_id: userId, section_key: k, responses: {}, status: 'incomplete', ...change });
    if (error) throw new Error(`Updating ${k}: ${error.message}`);
  }
}

// ---------- files ----------

router.get('/files/:uploadId', async (req, res) => {
  const { data: u } = await supabase.from('sv_uploads').select('user_id, company_name, file_name, file_path, link_url').eq('id', req.params.uploadId).single();
  if (!u) return res.status(404).send('File not found.');
  await audit(req, 'file_opened', { targetType: 'member', targetId: u.user_id, targetLabel: u.company_name, detail: { file: u.file_name || u.link_url } });
  if (u.link_url && !u.file_path) return res.redirect(u.link_url);
  const { data } = await supabase.storage.from(rounds.UPLOAD_BUCKET).createSignedUrl(u.file_path, 300);
  if (!data?.signedUrl) return res.status(500).send('Could not open the file.');
  res.redirect(data.signedUrl);
});

module.exports = router;
