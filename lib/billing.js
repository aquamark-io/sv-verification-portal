/**
 * Member fee billing through Stripe (one Stripe account shared by every program; events are told apart by
 * metadata.program, so each portal only acts on its own members).
 *
 * Plans
 *   annual   Pay in full: a yearly subscription. Stripe charges the full fee again each year.
 *   monthly  3, 6, 9 or 12 payments of fee / N, then nothing until the anniversary of the first payment, when the
 *            same number of payments starts again. Each year is one Stripe subscription schedule (N payments, then a
 *            trial gap for the rest of the year, then it ends); when it ends, the webhook starts next year's on the
 *            saved card. Amounts are split to the cent: every payment is the same except the last, which absorbs the
 *            rounding so the year adds up to exactly the fee.
 *
 * The member is marked paid when the first payment succeeds. Cancelling (renewal_cancelled_at) stops the next
 * year from starting; payments already scheduled for the current year still run (the rest of the year is owed).
 *
 * Products and prices are created in Stripe on first use (fixed product ids, price lookup_keys), so nothing has
 * to be set up by hand. Env: STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET.
 */
const Stripe = require('stripe');
const supabase = require('./supabase');
const postmark = require('./postmark');
const emailLayout = require('./email-layout');

const API_VERSION = '2024-06-20';
const enabled = () => !!process.env.STRIPE_SECRET_KEY;
let client = null;
const stripe = () => (client ||= Stripe(process.env.STRIPE_SECRET_KEY, { apiVersion: API_VERSION }));
const INSTALLMENTS = [3, 6, 9, 12];
const priceCache = new Map();
const productReady = new Map();

const fmt = cents => `$${(cents / 100).toLocaleString('en-US', { minimumFractionDigits: cents % 100 ? 2 : 0, maximumFractionDigits: 2 })}`;

// Every payment equal except the last, which takes the rounding.
function split(total, n) {
  const each = Math.round(total / n);
  return { each, last: total - each * (n - 1) };
}

// Per program (this portal uses the vendor entry; the others are kept so the file matches the other portals).
// Annual fee in cents, by tier. Secure Broker size is the member's own choice (honor system).
const PROGRAMS = {
  funder: { P: 'sf', table: 'sf_users', name: 'Secure Funder', product: 'secure_funder_membership', where: 'in the portal',
    tiers: { standard: { label: 'Annual membership', annual: 249900 } } },
  broker: { P: 'sb', table: 'sb_users', name: 'Secure Broker', product: 'secure_broker_membership', where: 'in the portal',
    tiers: { small: { label: 'Less than 10 employees', annual: 49900 }, large: { label: 'More than 10 employees', annual: 149900 } } },
  vendor: { P: 'sv', table: 'sv_users', name: 'Secure Vendor', product: 'secure_vendor_membership', where: 'in the portal',
    tiers: { standard: { label: 'Annual membership', annual: 249900 } } },
};

function create(PROGRAM) {
const C = PROGRAMS[PROGRAM];
if (!C) throw new Error(`Unknown program: ${PROGRAM}`);
const { P, table: USERS, name: PROGRAM_NAME, product: PRODUCT_ID, tiers: TIERS } = C;

// ---------- products and prices (created on first use) ----------

async function ensureProduct() {
  if (!productReady.has(PRODUCT_ID)) {
    const ready = stripe().products.retrieve(PRODUCT_ID).catch(async e => {
      if (e.code !== 'resource_missing') throw e;
      return stripe().products.create({ id: PRODUCT_ID, name: `${PROGRAM_NAME} Membership`, metadata: { program: PROGRAM } });
    });
    productReady.set(PRODUCT_ID, ready);
    ready.catch(() => productReady.delete(PRODUCT_ID));
  }
  return productReady.get(PRODUCT_ID);
}

async function price(lookupKey, unitAmount, interval) {
  if (priceCache.has(lookupKey)) return priceCache.get(lookupKey);
  await ensureProduct();
  const found = await stripe().prices.list({ lookup_keys: [lookupKey], active: true, limit: 1 });
  let p = found.data[0];
  if (p && (p.unit_amount !== unitAmount || p.recurring?.interval !== interval)) p = null; // fee changed: replace
  if (!p) {
    p = await stripe().prices.create({
      product: PRODUCT_ID, currency: 'usd', unit_amount: unitAmount, recurring: { interval },
      lookup_key: lookupKey, transfer_lookup_key: true, metadata: { program: PROGRAM },
    });
  }
  priceCache.set(lookupKey, p.id);
  return p.id;
}

const annualPrice = tier => price(`${P}_${tier}_annual`, TIERS[tier].annual, 'year');
async function monthlyPrices(tier, n) {
  const { each, last } = split(TIERS[tier].annual, n);
  return {
    each: await price(`${P}_${tier}_m${n}`, each, 'month'),
    last: last === each ? null : await price(`${P}_${tier}_m${n}_last`, last, 'month'),
    amounts: { each, last },
  };
}

// One year of a monthly plan as schedule phases. firstStart: the first phase's start (only when converting a
// subscription that already started).
async function yearPhases({ tier, n, metadata, firstStart }) {
  const pr = await monthlyPrices(tier, n);
  const phases = [{ items: [{ price: pr.each }], iterations: pr.last ? n - 1 : n, metadata }];
  if (firstStart) phases[0].start_date = firstStart;
  if (pr.last) phases.push({ items: [{ price: pr.last }], iterations: 1, metadata });
  if (n < 12) phases.push({ items: [{ price: pr.each }], iterations: 12 - n, trial: true, metadata });
  return phases;
}

const addMonths = (unix, months) => { const d = new Date(unix * 1000); d.setUTCMonth(d.getUTCMonth() + months); return d.toISOString(); };

// ---------- checkout ----------

/** Start Stripe Checkout for a member. plan: 'annual' | 'monthly'; tier: a TIERS key; n: installments (monthly).
 *  startOn (YYYY-MM-DD, optional): a renewing member pays now but is first charged on their renewal date
 *  (also Secure Vendor charter members, first charged January 1, 2027: charter = true).
 *  successUrl / cancelUrl default to the portal's Member Fee page. */
async function createCheckout(user, { plan, tier, n, startOn, charter }, { portalUrl, successUrl, cancelUrl }) {
  if (!TIERS[tier]) throw new Error('Unknown tier');
  if (plan === 'monthly' && !INSTALLMENTS.includes(n)) throw new Error('Unknown number of payments');
  let customer = user.stripe_customer_id;
  if (!customer) {
    customer = (await stripe().customers.create({
      email: user.email, name: user.company_name,
      metadata: { program: PROGRAM, user_id: user.id, member_number: user.member_number || '' },
    })).id;
    await supabase.from(USERS).update({ stripe_customer_id: customer }).eq('id', user.id);
  }
  const metadata = { program: PROGRAM, user_id: user.id, plan, tier, installments: plan === 'monthly' ? String(n) : '', ...(charter ? { charter: '1' } : {}) };
  const trial = trialUntil(startOn);
  const lineItem = plan === 'annual' ? await annualPrice(tier) : (await monthlyPrices(tier, n)).each;
  const session = await stripe().checkout.sessions.create({
    mode: 'subscription',
    customer,
    client_reference_id: user.id,
    line_items: [{ price: lineItem, quantity: 1 }],
    metadata,
    subscription_data: { metadata, description: `${PROGRAM_NAME} membership`, ...trial },
    payment_method_collection: 'always',
    ...(trial.trial_end ? { custom_text: { submit: { message: `Nothing is charged today. Your first payment is on ${new Date(trial.trial_end * 1000).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'America/Los_Angeles' })}.` } } } : {}),
    success_url: successUrl || `${portalUrl}/portal/payment?paid=1`,
    cancel_url: cancelUrl || `${portalUrl}/portal/payment`,
  });
  return session.url;
}

// Stripe needs a trial to end at least 2 days out; closer than that, the renewal is simply charged now.
function trialUntil(startOn) {
  if (!startOn) return {};
  const t = Math.floor(Date.parse(`${startOn}T17:00:00Z`) / 1000); // ~9am Pacific
  return t - Date.now() / 1000 > 2 * 86400 ? { trial_end: t } : {};
}

/** Stripe-hosted page where the member updates their card and sees invoices (no cancel button). */
async function billingPortalUrl(user, { portalUrl, returnUrl }) {
  const configs = await stripe().billingPortal.configurations.list({ limit: 20 });
  let config = configs.data.find(c => c.metadata?.app === 'member-portal' && c.active);
  if (!config) {
    config = await stripe().billingPortal.configurations.create({
      metadata: { app: 'member-portal' },
      business_profile: { headline: 'Update your card or download invoices.' },
      features: { payment_method_update: { enabled: true }, invoice_history: { enabled: true }, subscription_cancel: { enabled: false } },
    });
  }
  const s = await stripe().billingPortal.sessions.create({ customer: user.stripe_customer_id, configuration: config.id, return_url: returnUrl || `${portalUrl}/portal/payment` });
  return s.url;
}

// ---------- webhook ----------

async function notifyAdmin(subject, lines) {
  if (!process.env.ONBOARDING_NOTIFY_EMAIL) return;
  const L = emailLayout(PROGRAM);
  try {
    await postmark({
      To: process.env.ONBOARDING_NOTIFY_EMAIL, Tag: 'billing', Subject: `${PROGRAM_NAME}: ${subject}`,
      TextBody: lines.join('\n'),
      HtmlBody: L.layout({ preheader: subject, heading: subject, bodyHtml: lines.map(l => L.p(L.esc(l))).join('') }),
    });
  } catch (e) { console.error('Billing email failed:', e.message); }
}

async function loadUser(id) {
  if (!id) return null;
  const { data } = await supabase.from(USERS).select('*').eq('id', id).maybeSingle();
  return data;
}

const planText = (plan, tier, n) => {
  const fee = TIERS[tier] ? TIERS[tier].annual : 0;
  if (plan === 'annual') return `Pay in full, ${fmt(fee)}/year${PROGRAM === 'broker' ? ` (${TIERS[tier].label.toLowerCase()})` : ''}`;
  const { each, last } = split(fee, n);
  return `${n} monthly payments of ${fmt(each)}${last !== each ? ` (last ${fmt(last)})` : ''} each year${PROGRAM === 'broker' ? `, ${TIERS[tier].label.toLowerCase()}` : ''}`;
};

// A subscription is converted to a schedule right after checkout; next years are new schedules.
async function startYearFromSubscription(sub, meta) {
  const sched = await stripe().subscriptionSchedules.create({ from_subscription: sub.id });
  const start = sched.phases[0].start_date;
  if (sub.trial_end && sub.trial_end > Date.now() / 1000) {
    // Renewing member: nothing charged until their renewal date, then the year's payments.
    const year = await yearPhases({ tier: meta.tier, n: Number(meta.installments), metadata: meta });
    const phases = [{ items: [{ price: sub.items.data[0].price.id }], start_date: start, end_date: sub.trial_end, trial: true, metadata: meta }, ...year];
    await stripe().subscriptionSchedules.update(sched.id, { end_behavior: 'cancel', proration_behavior: 'none', phases, metadata: meta });
    return addMonths(sub.trial_end, 12);
  }
  const phases = await yearPhases({ tier: meta.tier, n: Number(meta.installments), metadata: meta, firstStart: start });
  await stripe().subscriptionSchedules.update(sched.id, { end_behavior: 'cancel', proration_behavior: 'none', phases, metadata: meta });
  return addMonths(start, 12);
}

/** Annual subscription: stop at the end of the current year (cancel = true) or keep renewing (false). */
async function setCancelAtPeriodEnd(subId, cancel) {
  await stripe().subscriptions.update(subId, { cancel_at_period_end: !!cancel });
}

/** Monthly subscriptions set up by hand without a yearly schedule: end at the renewal date (or clear that). */
async function setLegacyMonthlyEnd(subId, renewalDate) {
  const sub = await stripe().subscriptions.retrieve(subId);
  if (sub.schedule) return; // yearly schedules end on their own; the next year just isn't started
  await stripe().subscriptions.update(subId, renewalDate
    ? { cancel_at: Math.floor(Date.parse(`${renewalDate}T17:00:00Z`) / 1000), proration_behavior: 'none' }
    : { cancel_at: '' });
}

async function startNextYear(sub, meta, user) {
  const pm = sub.default_payment_method
    || (sub.collection_method === 'send_invoice' ? null : (await stripe().customers.retrieve(sub.customer)).invoice_settings?.default_payment_method);
  const phases = await yearPhases({ tier: meta.tier, n: Number(meta.installments), metadata: meta });
  // Members invoiced by email (set up by hand in Stripe) keep getting invoices; everyone else is charged on file.
  const invoiced = sub.collection_method === 'send_invoice';
  const sched = await stripe().subscriptionSchedules.create({
    customer: sub.customer, start_date: 'now', end_behavior: 'cancel', metadata: meta,
    default_settings: invoiced
      ? { collection_method: 'send_invoice', invoice_settings: { days_until_due: sub.days_until_due || 30 } }
      : { collection_method: 'charge_automatically', ...(pm ? { default_payment_method: pm } : {}) },
    phases,
  });
  await supabase.from(USERS).update({ stripe_subscription_id: sched.subscription, plan_year_ends_at: addMonths(Math.floor(Date.now() / 1000), 12) }).eq('id', user.id);
  await notifyAdmin(`Monthly plan renewed for ${user.company_name}`, [
    `${user.company_name} (${user.member_number}) started a new year: ${planText('monthly', meta.tier, Number(meta.installments))}.`,
  ]);
}

/** Handle a verified Stripe event. Returns a short note (for logs/tests). */
async function handleEvent(event) {
  const obj = event.data.object;
  // Invoices: the subscription moved under parent.subscription_details in newer Stripe API versions; the webhook
  // endpoint's version decides the shape, so read both.
  const invSubDetails = obj.parent?.subscription_details || obj.subscription_details || null;
  const invSubId = obj.object === 'invoice' ? (obj.subscription || invSubDetails?.subscription || null) : null;
  const meta = obj.metadata?.program ? obj.metadata
    : invSubDetails?.metadata?.program ? invSubDetails.metadata
    : {};
  if (meta.program !== PROGRAM) return 'other program';

  if (event.type === 'checkout.session.completed') {
    if (obj.mode !== 'subscription' || !obj.subscription) return 'ignored';
    const user = await loadUser(meta.user_id || obj.client_reference_id);
    if (!user) { await notifyAdmin('Payment for an unknown member', [`Checkout ${obj.id} paid, but no member ${meta.user_id} was found.`]); return 'no user'; }
    const sub = await stripe().subscriptions.retrieve(obj.subscription);
    if (sub.default_payment_method) {
      await stripe().customers.update(sub.customer, { invoice_settings: { default_payment_method: sub.default_payment_method } });
    }
    const firstCharge = sub.trial_end && sub.trial_end > Date.now() / 1000 ? sub.trial_end : sub.start_date;
    let yearEnds = addMonths(firstCharge, 12);
    if (meta.plan === 'monthly') yearEnds = await startYearFromSubscription(sub, meta);
    await supabase.from(USERS).update({
      payment_status: 'paid', stripe_customer_id: sub.customer, stripe_subscription_id: sub.id,
      payment_plan: meta.plan, installments: meta.plan === 'monthly' ? Number(meta.installments) : null, fee_tier: meta.tier,
      plan_started_at: new Date(firstCharge * 1000).toISOString(), plan_year_ends_at: yearEnds, renewal_cancelled_at: null,
    }).eq('id', user.id);
    const later = firstCharge !== sub.start_date;
    const firstDate = new Date(firstCharge * 1000).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'America/Los_Angeles' });
    const renewing = later && meta.charter !== '1';
    if (later && meta.charter === '1') {
      await notifyAdmin(`Charter member payment set up: ${user.company_name}`, [
        `${user.company_name} (${user.member_number}) set up their member fee ${C.where}.`,
        `Plan: ${planText(meta.plan, meta.tier, Number(meta.installments))}. First charge on ${firstDate}.`,
        'They are marked paid.',
      ]);
      return 'paid';
    }
    await notifyAdmin(renewing ? `Renewal payment set up: ${user.company_name}` : `Member fee paid: ${user.company_name}`, renewing ? [
      `${user.company_name} (${user.member_number}) set up their renewal payment in the portal.`,
      `Plan: ${planText(meta.plan, meta.tier, Number(meta.installments))}. First charge on ${new Date(firstCharge * 1000).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })} (their renewal date).`,
    ] : [
      `${user.company_name} (${user.member_number}) paid their member fee ${C.where}.`,
      `Plan: ${planText(meta.plan, meta.tier, Number(meta.installments))}.`,
      'They are marked paid.',
    ]);
    return 'paid';
  }

  if (event.type === 'invoice.payment_failed') {
    const sub = invSubId ? await stripe().subscriptions.retrieve(invSubId) : null;
    const user = await loadUser((sub && sub.metadata.user_id) || meta.user_id);
    await notifyAdmin(`Payment failed: ${user ? user.company_name : obj.customer_email || obj.customer}`, [
      `A ${fmt(obj.amount_due)} member fee payment failed${user ? ` for ${user.company_name} (${user.member_number})` : ''}.`,
      `Stripe retries automatically and emails the member if card emails are on in Stripe. They can update their card from the Member Fee page.`,
    ]);
    return 'failed';
  }

  if (event.type === 'customer.subscription.deleted') {
    const user = await loadUser(meta.user_id);
    if (!user) return 'no user';
    if (user.stripe_subscription_id && user.stripe_subscription_id !== obj.id) return 'old subscription';
    const yearDone = user.plan_year_ends_at && Date.now() >= new Date(user.plan_year_ends_at).getTime() - 3 * 864e5;
    if (meta.plan === 'monthly' && yearDone && !user.renewal_cancelled_at) {
      try { await startNextYear(obj, meta, user); return 'renewed'; } catch (e) {
        await notifyAdmin(`Couldn't renew the monthly plan for ${user.company_name}`, [`Starting next year's payments failed: ${e.message}`, 'Set it up in Stripe by hand.']);
        return 'renew failed';
      }
    }
    await supabase.from(USERS).update({ stripe_subscription_id: null }).eq('id', user.id);
    await notifyAdmin(`Membership billing ended: ${user.company_name}`, [
      `${user.company_name} (${user.member_number}) no longer has an active ${meta.plan === 'monthly' ? 'monthly plan' : 'annual subscription'} in Stripe.`,
      user.renewal_cancelled_at ? 'They had cancelled their membership.' : 'This wasn’t a cancellation from the portal (for example, payments failed and Stripe ended it). Check Stripe.',
    ]);
    return 'ended';
  }
  return 'ignored';
}

return { PROGRAM, TIERS, PROGRAM_NAME, planText, createCheckout, billingPortalUrl, handleEvent, setCancelAtPeriodEnd, setLegacyMonthlyEnd, _test: { yearPhases, monthlyPrices, annualPrice } };
}

function constructEvent(rawBody, signature) {
  return stripe().webhooks.constructEvent(rawBody, signature, process.env.STRIPE_WEBHOOK_SECRET);
}

const instances = {};
const forProgram = program => (instances[program] ||= create(program));
const main = forProgram(require('./program'));

module.exports = {
  ...main, enabled, INSTALLMENTS, fmt, split, constructEvent, forProgram,
  _test: { ...main._test, setClient: c => { client = c; priceCache.clear(); productReady.clear(); } },
};
