const express = require('express');
const router = express.Router();
const requirements = require('../lib/requirements');
const multer = require('multer');
const supabase = require('../lib/supabase');
const { requireAuth } = require('../middleware/auth');

router.use(requireAuth);

// Same file in both portals.
const P = 'sv';
const SECTIONS_TABLE = `${P}_verification_sections`;
const UPLOADS = `${P}_uploads`;
const USERS = `${P}_users`;
const BUCKET = `${P}-verification-uploads`;
const { SECTION_DEFINITIONS } = requirements;

// Requirements are shown on the dashboard checklist; every action returns there with that requirement open.
const back = (key, flag) => `/portal?open=${encodeURIComponent(key)}${flag ? `&${flag}=1` : ''}#req-${encodeURIComponent(key)}`;

// Done when every required answer and file is there; the member doesn't mark it complete themselves.
// Answers from other requirements that some questions depend on (e.g. the Company team answer).
async function contextFor(userId) {
  const { data } = await supabase.from(SECTIONS_TABLE).select('section_key, responses').eq('user_id', userId).eq('section_key', 'registration');
  return requirements.contextFrom(data || []);
}

// Only Save marks a requirement complete. Everything else (uploads, removals, the background save before an
// upload, a Company change) can only mark it incomplete: pass { saved: true } from Save alone.
async function refreshStatus(userId, key, { saved = false } = {}) {
  const [{ data: row }, { data: uploads }, ctx] = await Promise.all([
    supabase.from(SECTIONS_TABLE).select('responses, status').eq('user_id', userId).eq('section_key', key).maybeSingle(),
    supabase.from(UPLOADS).select('section_key, field_key').eq('user_id', userId).eq('section_key', key),
    contextFor(userId),
  ]);
  let status = requirements.isComplete(key, (row && row.responses) || {}, uploads || [], ctx) ? 'complete' : 'incomplete';
  if (status === 'complete' && !saved && !(row && row.status === 'complete')) status = 'incomplete';
  if (row && row.status !== status) await supabase.from(SECTIONS_TABLE).update({ status }).eq('user_id', userId).eq('section_key', key);
  if (!row) await supabase.from(SECTIONS_TABLE).upsert({ user_id: userId, section_key: key, responses: {}, status }, { onConflict: 'user_id,section_key' });
}

// A section the admin cleared goes back to "needs clearing" when the member changes it
// (different answers, marked incomplete, or files added/removed). See routes/admin-members.js.
async function unclearSection(userId, sectionKey) {
  const { error } = await supabase.from(SECTIONS_TABLE)
    .update({ cleared_at: null }).eq('user_id', userId).eq('section_key', sectionKey).not('cleared_at', 'is', null);
  if (error) console.error('Unclear section:', error.message);
}

// Same answers regardless of key order.
const sameAnswers = (a, b) => {
  const norm = o => JSON.stringify(Object.keys(o || {}).sort().map(k => [k, o[k]]));
  return norm(a) === norm(b);
};

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 50 * 1024 * 1024 }
});

router.get('/:sectionKey', (req, res) => {
  const { sectionKey } = req.params;
  if (!SECTION_DEFINITIONS[sectionKey]) return res.status(404).render('error', { message: 'Section not found.' });
  res.redirect(back(sectionKey));
});

router.post('/:sectionKey/save', async (req, res) => {
  const { sectionKey } = req.params;

  if (!SECTION_DEFINITIONS[sectionKey]) {
    return res.status(404).json({ error: 'Section not found' });
  }

  try {
    const definition = SECTION_DEFINITIONS[sectionKey];

    const responses = {};
    for (const q of definition.questions) {
      if (q.type === 'file' || q.type === 'info') continue;

      if (q.type === 'multi_select') {
        const val = req.body[q.key];
        if (val) {
          responses[q.key] = Array.isArray(val) ? val : [val];
        } else {
          responses[q.key] = [];
        }
      } else if (q.type === 'checkbox') {
        const val = req.body[q.key];
        responses[q.key] = (val === 'Yes' || (Array.isArray(val) && val.includes('Yes'))) ? 'Yes' : '';
      } else if (req.body[q.key] !== undefined) {
        responses[q.key] = req.body[q.key];
      }
    }

    const { data: existingRow } = await supabase
      .from(SECTIONS_TABLE)
      .select('responses, status, cleared_at')
      .eq('user_id', req.user.id)
      .eq('section_key', sectionKey)
      .maybeSingle();

    const { data: sectionUploads } = await supabase.from(UPLOADS).select('section_key, field_key').eq('user_id', req.user.id).eq('section_key', sectionKey);
    const ctx = sectionKey === 'registration' ? requirements.contextFrom([{ section_key: 'registration', responses }]) : await contextFor(req.user.id);
    let status = requirements.isComplete(sectionKey, responses, sectionUploads || [], ctx) ? 'complete' : 'incomplete';
    // The page saves answers in the background before an upload or removal (draft=1): that never marks it complete.
    const draft = req.body._draft === '1';
    if (draft && status === 'complete' && existingRow?.status !== 'complete') status = 'incomplete';
    const resetClear = existingRow?.cleared_at && (status !== 'complete' || !sameAnswers(existingRow.responses, responses));

    // Upsert: creates the row the first time the member saves the section.
    const { error } = await supabase
      .from(SECTIONS_TABLE)
      .upsert(
        { user_id: req.user.id, section_key: sectionKey, responses, status, ...(resetClear ? { cleared_at: null } : {}), ...(status === 'complete' && !draft ? { review_feedback: null } : {}) },
        { onConflict: 'user_id,section_key' }
      );

    if (error) throw error;

    // The Company team answer changes what the Sign-In Protection requirements ask for.
    if (sectionKey === 'registration') {
      for (const k of ['mfa_email', 'mfa_sor']) {
        const { data: other } = await supabase.from(SECTIONS_TABLE).select('section_key').eq('user_id', req.user.id).eq('section_key', k).maybeSingle();
        if (other) await refreshStatus(req.user.id, k);
      }
    }
    if (draft) return res.status(204).end();
    res.redirect(back(sectionKey, 'saved'));
  } catch (err) {
    console.error('Save error:', err);
    res.redirect(back(sectionKey, 'error'));
  }
});

// A file over 50 MB comes back with a clear message, not a generic error.
const uploadFiles = (req, res, next) => upload.array('file', 20)(req, res, err => {
  if (err && err.code === 'LIMIT_FILE_SIZE') return res.redirect(back(req.params.sectionKey, 'toolarge'));
  next(err);
});

router.post('/:sectionKey/upload', uploadFiles, async (req, res) => {
  const { sectionKey } = req.params;
  if (!SECTION_DEFINITIONS[sectionKey]) return res.status(404).render('error', { message: 'Section not found.' });
  const { field_key } = req.body;
  const files = req.files || [];
  const link_url = typeof req.body.link_url === 'string' ? req.body.link_url.trim() : '';

  try {
    if (link_url && !files.length) {
      if (link_url.length > 2000 || !/^https?:\/\/[^\s/]+\.[^\s]+$/i.test(link_url)) return res.redirect(back(sectionKey, 'badlink'));
      const { error } = await supabase
        .from(UPLOADS)
        .insert({
          user_id: req.user.id,
          section_key: sectionKey,
          field_key: field_key || 'general',
          file_name: 'External Link',
          file_path: '',
          link_url
        });

      if (error) throw error;
      await unclearSection(req.user.id, sectionKey);
      await refreshStatus(req.user.id, sectionKey);
      return res.redirect(back(sectionKey, 'uploaded'));
    }

    if (!files.length) {
      return res.redirect(back(sectionKey, 'nofile'));
    }

    // Members can select several files at once; each is stored and recorded separately.
    for (const file of files) {
      // The browser sends file names as UTF-8 but they arrive read as Latin-1: undo that so "—", accents etc. survive.
      file.originalname = Buffer.from(file.originalname, 'latin1').toString('utf8');
      const timestamp = Date.now();
      const safeName = file.originalname.replace(/[^a-zA-Z0-9._-]/g, '_');
      const storagePath = `${req.user.id}/${sectionKey}/${timestamp}_${safeName}`;

      const { error: storageError } = await supabase.storage
        .from(BUCKET)
        .upload(storagePath, file.buffer, {
          contentType: file.mimetype,
          upsert: false
        });

      if (storageError) throw storageError;

      const { error: dbError } = await supabase
        .from(UPLOADS)
        .insert({
          user_id: req.user.id,
          section_key: sectionKey,
          field_key: field_key || 'general',
          file_name: file.originalname,
          file_path: storagePath,
          file_size: file.size,
          mime_type: file.mimetype,
          link_url: link_url || null
        });

      if (dbError) throw dbError;
    }

    await unclearSection(req.user.id, sectionKey);
    await refreshStatus(req.user.id, sectionKey);
    res.redirect(back(sectionKey, 'uploaded'));
  } catch (err) {
    console.error('Upload error:', err);
    res.redirect(back(sectionKey, 'error'));
  }
});

router.post('/:sectionKey/upload/:uploadId/delete', async (req, res) => {
  const { sectionKey, uploadId } = req.params;

  try {
    const { data: uploadRecord } = await supabase
      .from(UPLOADS)
      .select('*')
      .eq('id', uploadId)
      .eq('user_id', req.user.id)
      .single();

    if (!uploadRecord) {
      return res.redirect(back(sectionKey, 'error'));
    }

    if (uploadRecord.file_path) {
      await supabase.storage
        .from(BUCKET)
        .remove([uploadRecord.file_path]);
    }

    await supabase
      .from(UPLOADS)
      .delete()
      .eq('id', uploadId);

    await unclearSection(req.user.id, sectionKey);
    await refreshStatus(req.user.id, sectionKey);
    res.redirect(back(sectionKey, 'deleted'));
  } catch (err) {
    console.error('Delete error:', err);
    res.redirect(back(sectionKey, 'error'));
  }
});

module.exports = router;
module.exports.SECTION_DEFINITIONS = SECTION_DEFINITIONS;
