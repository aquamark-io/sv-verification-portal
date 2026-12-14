/**
 * Admin: relaunch invitation (/admin/relaunch). Same file in both portals. See lib/relaunch.js.
 *
 *   GET  /admin/relaunch          who gets it, a preview for each situation, send buttons
 *   GET  /admin/relaunch/preview  the email itself (?as=in_progress|past_due|under_review|certified)
 *   POST /admin/relaunch/test     send a test to the signed-in admin
 *   POST /admin/relaunch/send     send to every member who hasn't had it (needs customer emails on)
 */
const express = require('express');
const relaunch = require('../lib/relaunch');
const settings = require('../lib/settings');
const { logAdmin } = require('../lib/audit');

const router = express.Router();
const go = (res, msg) => res.redirect(303, `/admin/relaunch${msg ? `?msg=${encodeURIComponent(msg)}` : ''}`);
const SITUATIONS = Object.keys(relaunch.SITUATION);

router.get('/relaunch', async (req, res, next) => {
  try {
    const [list, emailsOn] = await Promise.all([relaunch.recipients(), settings.get('customer_emails')]);
    res.render('admin/relaunch', { pageTitle: 'Relaunch', list, emailsOn, SITUATION: relaunch.SITUATION,
      subject: relaunch.buildEmail(relaunch.SAMPLE).Subject, msg: req.query.msg || null });
  } catch (err) { next(err); }
});

router.get('/relaunch/preview', (req, res) => {
  const situation = SITUATIONS.includes(req.query.as) ? req.query.as : 'in_progress';
  res.set('Content-Type', 'text/html').send(relaunch.buildEmail({ ...relaunch.SAMPLE, situation }).HtmlBody);
});

router.post('/relaunch/test', async (req, res) => {
  try {
    const situation = SITUATIONS.includes(req.body.as) ? req.body.as : 'in_progress';
    await relaunch.sendTest(req.admin.email, situation);
    await logAdmin(req, 'relaunch_test_sent', { detail: { to: req.admin.email, version: relaunch.SITUATION[situation] } }).catch(e => console.error(e.message));
    go(res, `Test sent to ${req.admin.email} (${relaunch.SITUATION[situation]} version).`);
  } catch (err) { go(res, `Test failed: ${err.message}`); }
});

router.post('/relaunch/send', async (req, res) => {
  if (req.body.confirm !== 'SEND') return go(res, 'Type SEND in the box to confirm.');
  try {
    const out = await relaunch.sendAll();
    await logAdmin(req, 'relaunch_sent', { detail: { sent: out.sent, failed: out.failed.length } }).catch(e => console.error(e.message));
    go(res, `Invitations sent: ${out.sent}.${out.failed.length ? ` Failed: ${out.failed.map(f => `${f.company} (${f.error})`).join('; ')}. Send again to retry them.` : ''}`);
  } catch (err) { go(res, `Send failed: ${err.message}`); }
});

module.exports = router;
