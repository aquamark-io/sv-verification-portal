/**
 * Member requests from the portal (replaces the Fillout forms):
 *   /portal/requests/extension          more time to complete verification
 *   /portal/requests/monthly-payments   split the member fee into monthly payments
 *
 * The member fills in a short form; the admin (ONBOARDING_NOTIFY_EMAIL) gets an email through Postmark with
 * the member's details and answers, and replies to the member directly. Nothing changes automatically.
 */
const express = require('express');
const supabase = require('../lib/supabase');
const emailLayout = require('../lib/email-layout');
const PROGRAM = require('../lib/program');
const postmark = require('../lib/postmark');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();
router.use(requireAuth);

const USERS_TABLE = 'sv_users';

const REQUESTS = {
  extension: {
    title: 'Request Extension',
    asked: 'requested an extension',
    tab: 'extension',
    intro: 'Need more time to complete verification?',
    button: 'Send Request',
    done: 'Request sent. We’ll reply by email, usually within one business day.',
    questions: [
      { key: 'time', label: 'How much more time do you need?', type: 'select', required: true,
        options: ['30 days', '60 days', '90 days', 'Other (explain below)'] },
      { key: 'note', label: 'Anything we should know?', type: 'textarea', optional: true },
    ],
  },
  'monthly-payments': {
    title: 'Request Monthly Payments',
    asked: 'requested monthly payments',
    tab: 'payment',
    intro: 'Split your member fee into monthly payments. Send a request and we’ll email you a payment schedule.',
    button: 'Send Request',
    done: 'Request sent. We’ll email you a payment schedule, usually within one business day.',
    questions: [
      { key: 'payments', label: 'Number of monthly payments', type: 'select', required: true,
        options: ['3', '6', '9', '12'] },
      { key: 'note', label: 'Anything we should know?', type: 'textarea', optional: true, placeholder: '' },
    ],
  },
};

// One request of each kind per member every 10 minutes, so a double click doesn't send two emails.
const recent = new Map();
function tooSoon(userId, kind) {
  const key = `${userId}:${kind}`, now = Date.now();
  for (const [k, t] of recent) if (now - t > 10 * 60 * 1000) recent.delete(k);
  if (recent.has(key)) return true;
  recent.set(key, now);
  return false;
}

const fmtDate = d => (d ? new Date(`${d}T00:00:00Z`).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' }) : '');

async function loadUser(id) {
  const { data } = await supabase.from(USERS_TABLE)
    .select('id, email, company_name, member_number, deadline, certification_status, payment_status').eq('id', id).single();
  return data;
}

function requestEmail(kind, user, answers) {
  const L = emailLayout(PROGRAM);
  const r = REQUESTS[kind];
  const when = new Date().toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'America/Los_Angeles' }) + ' PT';
  const rows = [
    ['Company', user.company_name], ['Member No.', user.member_number], ['Email', user.email],
    ['Current deadline', fmtDate(user.deadline)], ['Member fee', user.payment_status === 'paid' ? 'Paid' : 'Not paid'],
    ...r.questions.map(q => [q.label, answers[q.key] || '—']),
    ['When', when],
  ].filter(([, v]) => v);
  const intro = `${user.company_name} ${r.asked} in the portal. Reply to the member at ${user.email}.`;
  return {
    Subject: `${L.brand.name}: ${r.title.replace('Request ', '')} request, ${user.company_name}`,
    ReplyTo: user.email,
    TextBody: [intro, '', ...rows.map(([k, v]) => `${k}: ${v}`)].join('\n'),
    HtmlBody: L.layout({
      preheader: `${r.title}: ${user.company_name}`,
      heading: r.title.replace('Request ', '') + ' request',
      bodyHtml: L.p(L.esc(intro)) + L.details(rows.map(([k, v]) => [k, L.esc(v)])) + L.button(`${L.brand.portal}/admin`, 'Open admin panel'),
    }),
  };
}


// Monthly payments are chosen and paid on the Member Fee page once Stripe is set up.
router.use('/monthly-payments', (req, res, next) => (require('../lib/billing').enabled() ? res.redirect('/portal/payment') : next()));

router.get('/:kind', async (req, res, next) => {
  const r = REQUESTS[req.params.kind];
  if (!r) return next();
  const user = await loadUser(req.user.id);
  res.render('request', {
    user, r, kind: req.params.kind, activeTab: r.tab, values: {},
    deadline: fmtDate(user && user.deadline),
    sent: req.query.sent === '1', error: null,
  });
});

router.post('/:kind', async (req, res, next) => {
  const kind = req.params.kind;
  const r = REQUESTS[kind];
  if (!r) return next();
  const user = await loadUser(req.user.id);
  const values = {};
  for (const q of r.questions) {
    const v = typeof req.body[q.key] === 'string' ? req.body[q.key].trim().slice(0, q.type === 'textarea' ? 2000 : 100) : '';
    values[q.key] = q.type === 'select' && v && !q.options.includes(v) ? '' : v;
  }
  const render = (error) => res.status(error ? 400 : 200).render('request', {
    user, r, kind, activeTab: r.tab, values, deadline: fmtDate(user && user.deadline), sent: false, error,
  });

  const missing = r.questions.find(q => q.required && !values[q.key]);
  if (missing) return render(`Please answer “${missing.label}”.`);
  if (values.time === 'Other (explain below)' && !values.note) return render('Please tell us how much time you need.');
  if (tooSoon(user.id, kind)) return res.redirect(303, `/portal/requests/${kind}?sent=1`);

  try {
    if (!process.env.ONBOARDING_NOTIFY_EMAIL) throw new Error('ONBOARDING_NOTIFY_EMAIL not set');
    await postmark({ To: process.env.ONBOARDING_NOTIFY_EMAIL, Tag: `member-request-${kind}`, ...requestEmail(kind, user, values) });
    res.redirect(303, `/portal/requests/${kind}?sent=1`);
  } catch (e) {
    console.error(`Member request (${kind}) failed:`, e.message);
    recent.delete(`${user.id}:${kind}`);
    render('Something went wrong sending your request. Please try again.');
  }
});

module.exports = router;
module.exports._test = { REQUESTS, requestEmail };
