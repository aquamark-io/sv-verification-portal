const express = require('express');
const router = express.Router();
const multer = require('multer');
const supabase = require('../lib/supabase');
const { requireAuth } = require('../middleware/auth');

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 50 * 1024 * 1024 }
});

router.use(requireAuth);

// All uploads page
router.get('/', async (req, res) => {
  try {
    const { data: uploads } = await supabase
      .from('sv_uploads')
      .select('*')
      .eq('user_id', req.user.id)
      .order('uploaded_at', { ascending: false });

    const { data: user } = await supabase
      .from('sv_users')
      .select('certification_status, email')
      .eq('id', req.user.id)
      .single();

    const { data: allSections } = await supabase
      .from('sv_verification_sections')
      .select('*')
      .eq('user_id', req.user.id);

    res.render('uploads', {
      uploads: uploads || [],
      user,
      sections: allSections,
      activeTab: 'uploads'
    });
  } catch (err) {
    console.error('Uploads page error:', err);
    res.status(500).render('error', { message: 'Something went wrong.' });
  }
});

// General file upload
// General uploads are retired: members upload under each item, and reports arrive through Send.
router.post('/general', (req, res) => res.redirect('/portal/uploads'));

router.post('/delete/:uploadId', async (req, res) => {
  try {
    const { data: upload } = await supabase
      .from('sv_uploads')
      .select('*')
      .eq('id', req.params.uploadId)
      .eq('user_id', req.user.id)
      .single();

    if (!upload || upload.section_key === 'final_review') return res.redirect('/portal/uploads');

    if (upload.file_path) {
      await supabase.storage.from('sv-verification-uploads').remove([upload.file_path]);
    }

    await supabase.from('sv_uploads').delete().eq('id', upload.id);

    res.redirect('/portal/uploads?deleted=true');
  } catch (err) {
    console.error('Delete error:', err);
    res.redirect('/portal/uploads');
  }
});

// Download a file (signed URL redirect)
router.get('/download/:uploadId', async (req, res) => {
  try {
    const { data: upload } = await supabase
      .from('sv_uploads')
      .select('*')
      .eq('id', req.params.uploadId)
      .eq('user_id', req.user.id)
      .single();

    if (!upload) return res.status(404).render('error', { message: 'File not found.' });

    if (upload.link_url) return res.redirect(upload.link_url);

    const { data: signedData } = await supabase.storage
      .from('sv-verification-uploads')
      .createSignedUrl(upload.file_path, 300);

    if (!signedData?.signedUrl) return res.status(500).render('error', { message: 'Could not generate download link.' });

    res.redirect(signedData.signedUrl);
  } catch (err) {
    console.error('Download error:', err);
    res.status(500).render('error', { message: 'Something went wrong.' });
  }
});

module.exports = router;
