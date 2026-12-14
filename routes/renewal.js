/**
 * The member's Renewal page (open from the 30-day notice until the renewal date is processed). See lib/renewals.js.
 *   GET  /portal/renewal          the three choices, or what they chose
 *   POST /portal/renewal          action = no_changes | changes (areas[], description) | cancel (confirm)
 */
const express = require('express');
const supabase = require('../lib/supabase');
const PROGRAM = require('../lib/program');
const renewals = require('../lib/renewals');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();
router.use(requireAuth);
const USERS = 'sv_users';

async function load(id) {
  const { data } = await supabase.from(USERS).select('*').eq('id', id).single();
  return data;
}

router.get('/', async (req, res) => {
  const user = await load(req.user.id);
  const open = !!(user.renewal_cycle_date && user.renewal_processed_for !== user.renewal_cycle_date && !user.closed_at);
  res.render('renewal', {
    user, open, activeTab: 'renewal', areas: renewals.CHANGE_AREAS,
    date: user.renewal_cycle_date ? renewals.fmtDate(user.renewal_cycle_date) : null,
    nextDate: user.plan_year_ends_at ? renewals.fmtDate(renewals.ymd(user.plan_year_ends_at)) : null,
    saved: req.query.saved === '1', error: typeof req.query.error === 'string' ? req.query.error : null,
  });
});

router.post('/', async (req, res) => {
  const back = q => res.redirect(303, `/portal/renewal?${new URLSearchParams(q)}`);
  try {
    const user = await load(req.user.id);
    const action = ['no_changes', 'changes', 'cancel'].includes(req.body.action) ? req.body.action : null;
    if (!action) return back({ error: 'Choose an option.' });
    if (action === 'cancel' && req.body.confirm !== 'on') return back({ error: 'Please tick the box to confirm you want to cancel.' });
    const areas = [].concat(req.body.areas || []).map(String);
    await renewals.respond(user, action, { areas, description: typeof req.body.description === 'string' ? req.body.description.trim() : '' });
    back({ saved: '1' });
  } catch (e) {
    console.error('Renewal response failed:', e.message);
    back({ error: /Choose at least one area|No renewal is open/.test(e.message) ? e.message : 'Something went wrong. Please try again, or contact us.' });
  }
});

module.exports = router;
