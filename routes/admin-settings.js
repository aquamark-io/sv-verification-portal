/**
 * Admin: Settings, Status and Activity (mounted on /admin after requireAdmin). Same file in both portals.
 *
 *   /admin/settings     on/off switches (customer emails, daily job) and admins (add, rename, disable)
 *   /admin/status       is everything working: email, GitHub (directory), database, daily job runs
 *   /admin/activity     the audit log: who did what, when
 */
const express = require('express');
const supabase = require('../lib/supabase');
const PROGRAM = require('../lib/program');
const settings = require('../lib/settings');
const jobs = require('../lib/jobs');
const adminMw = require('../middleware/admin');
const sendEmail = require('../lib/postmark');
const { logAdmin, ACTIONS } = require('../lib/audit');

const router = express.Router();
const SITE_REPO = 'aquamark-io/secure-vendor-site';
const normEmail = v => (typeof v === 'string' ? v.trim().toLowerCase() : '');
const validEmail = v => v.length <= 254 && /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/.test(v);
const cleanName = v => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, 120) : '');
const go = (res, path, msg) => res.redirect(303, `${path}${msg ? `?msg=${encodeURIComponent(msg)}` : ''}`);

// ---------- settings ----------

router.get('/settings', async (req, res, next) => {
  try {
    const [switches, { data: admins, error }] = await Promise.all([
      settings.all(),
      supabase.from('portal_admins').select('*').order('status').order('name'),
    ]);
    if (error) throw new Error(error.message);
    res.render('admin/settings', { pageTitle: 'Settings', switches, admins: admins || [], ownerEmail: adminMw.ownerEmail(), msg: req.query.msg || null });
  } catch (err) { next(err); }
});

router.post('/settings/switch', async (req, res, next) => {
  try {
    const key = String(req.body.key || '');
    if (!settings.SWITCHES[key]) return go(res, '/admin/settings', 'Unknown setting.');
    const on = req.body.on === 'true';
    await settings.set(key, on, req.admin.name);
    await logAdmin(req, 'setting_changed', { targetType: 'setting', targetId: key, targetLabel: settings.SWITCHES[key].label, detail: { on } });
    go(res, '/admin/settings', `${settings.SWITCHES[key].label} turned ${on ? 'on' : 'off'}.`);
  } catch (err) { next(err); }
});

router.post('/settings/admins', async (req, res, next) => {
  try {
    const email = normEmail(req.body.email);
    const name = cleanName(req.body.name);
    if (!name || !validEmail(email)) return go(res, '/admin/settings', 'Enter a name and a valid email.');
    const { data: made, error } = await supabase.from('portal_admins').insert({ name, email, added_by: req.admin.id }).select('id').single();
    if (error) return go(res, '/admin/settings', /duplicate/i.test(error.message) ? 'That email is already an admin.' : `Error: ${error.message}`);
    await logAdmin(req, 'admin_added', { targetType: 'admin', targetId: made.id, targetLabel: `${name} (${email})` });
    go(res, '/admin/settings', `${name} added. They sign in at /admin with ${email}.`);
  } catch (err) { next(err); }
});

router.post('/settings/admins/:id/:action(disable|enable|rename)', async (req, res, next) => {
  try {
    const { data: a } = await supabase.from('portal_admins').select('*').eq('id', req.params.id).maybeSingle();
    if (!a) return go(res, '/admin/settings', 'Admin not found.');
    const { action } = req.params;
    if (action === 'disable') {
      if (a.id === req.admin.id) return go(res, '/admin/settings', 'You can\'t disable yourself.');
      if (a.email === adminMw.ownerEmail()) return go(res, '/admin/settings', 'The owner can\'t be disabled.');
    }
    const update = action === 'rename' ? { name: cleanName(req.body.name) } : { status: action === 'disable' ? 'disabled' : 'active' };
    if (action === 'rename' && !update.name) return go(res, '/admin/settings', 'Enter a name.');
    const { error } = await supabase.from('portal_admins').update({ ...update, updated_at: new Date().toISOString() }).eq('id', a.id);
    if (error) return go(res, '/admin/settings', `Error: ${error.message}`);
    await logAdmin(req, { disable: 'admin_disabled', enable: 'admin_enabled', rename: 'admin_renamed' }[action],
      { targetType: 'admin', targetId: a.id, targetLabel: `${update.name || a.name} (${a.email})`, detail: action === 'rename' ? { from: a.name } : {} });
    go(res, '/admin/settings', { disable: `${a.name} disabled.`, enable: `${a.name} re-enabled.`, rename: 'Name saved.' }[action]);
  } catch (err) { next(err); }
});

// ---------- status ----------

const withTimeout = (p, ms = 8000) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('No answer in 8 seconds')), ms))]);

async function check(name, fn) {
  try {
    const detail = await withTimeout(fn());
    return { name, ok: true, detail };
  } catch (e) {
    return { name, ok: false, detail: e.message };
  }
}

router.get('/status', async (req, res, next) => {
  try {
    const checks = await Promise.all([
      check('Email (Postmark)', async () => {
        if (!process.env.POSTMARK_SERVER_TOKEN) throw new Error('POSTMARK_SERVER_TOKEN is not set in Render.');
        const r = await fetch('https://api.postmarkapp.com/server', { headers: { Accept: 'application/json', 'X-Postmark-Server-Token': process.env.POSTMARK_SERVER_TOKEN } });
        if (!r.ok) throw new Error(`Postmark answered ${r.status}. Check POSTMARK_SERVER_TOKEN in Render.`);
        const s = await r.json();
        return `Connected to server "${s.Name}". Sending from ${process.env.ONBOARDING_FROM_EMAIL || '(ONBOARDING_FROM_EMAIL not set)'}.`;
      }),
      check('Directory (GitHub)', async () => {
        if (!process.env.GITHUB_TOKEN) throw new Error('GITHUB_TOKEN is not set in Render.');
        const r = await fetch(`https://api.github.com/repos/${SITE_REPO}/contents/directory/index.html?ref=main`, {
          headers: { Authorization: `Bearer ${process.env.GITHUB_TOKEN}`, Accept: 'application/vnd.github+json' } });
        if (r.status === 401) throw new Error('GitHub rejected the token (401): it has expired or been revoked. Make a new one and update GITHUB_TOKEN in Render.');
        if (!r.ok) throw new Error(`GitHub answered ${r.status}. The token needs Contents read and write on ${SITE_REPO}.`);
        // Reading isn't enough: adding and removing listings needs write access.
        // A tiny unreferenced blob: proves write access (as adding a listing needs) without changing any file on the site.
        const blob = await fetch(`https://api.github.com/repos/${SITE_REPO}/git/blobs`, { method: 'POST',
          headers: { Authorization: `Bearer ${process.env.GITHUB_TOKEN}`, Accept: 'application/vnd.github+json', 'Content-Type': 'application/json' },
          body: JSON.stringify({ content: 'status check', encoding: 'utf-8' }) });
        if (!blob.ok) throw new Error(`The token can read ${SITE_REPO} but can't change it, so directory listings can't be added or removed. In GitHub, give the token Contents: Read and write on ${SITE_REPO}.`);
        return `Token works. It can read and update the directory in ${SITE_REPO}.`;
      }),
      check('Database (Supabase)', async () => {
        const { error } = await supabase.from('portal_settings').select('key').limit(1);
        if (error) throw new Error(error.message);
        return 'Connected.';
      }),
    ]);
    const [switches, runs] = await Promise.all([settings.all(), jobs.recent(15).catch(() => [])]);
    res.render('admin/status', { pageTitle: 'Status', checks, switches, runs, msg: req.query.msg || null });
  } catch (err) { next(err); }
});

router.post('/status/test-email', async (req, res, next) => {
  try {
    await sendEmail({ _internal: true, To: req.admin.email, Tag: 'admin-test', Subject: 'Test email from the admin Status page',
      TextBody: `This is a test from the ${'Secure Vendor'} admin Status page. Email is working.` });
    await logAdmin(req, 'test_email_sent', { detail: { to: req.admin.email } });
    go(res, '/admin/status', `Test email sent to ${req.admin.email}.`);
  } catch (err) {
    go(res, '/admin/status', `Test email failed: ${err.message}`);
  }
});

// ---------- activity (audit log) ----------

router.get('/activity', async (req, res, next) => {
  try {
    let q = supabase.from('portal_admin_audit').select('*').eq('program', PROGRAM).order('created_at', { ascending: false }).limit(300);
    if (req.query.admin) q = q.eq('admin_id', String(req.query.admin));
    if (req.query.action && ACTIONS[req.query.action]) q = q.eq('action', req.query.action);
    if (req.query.target) q = q.eq('target_id', String(req.query.target));
    const [{ data: rows, error }, { data: admins }] = await Promise.all([q, supabase.from('portal_admins').select('id, name').order('name')]);
    if (error) throw new Error(error.message);
    res.render('admin/activity', { pageTitle: 'Activity', rows: rows || [], admins: admins || [], ACTIONS, filters: req.query });
  } catch (err) { next(err); }
});

module.exports = router;
