require('dotenv').config();
const express = require('express');
const cookieParser = require('cookie-parser');
const path = require('path');

const app = express();

// Render sits in front of the app: use the visitor's IP (X-Forwarded-For), as FinDex does.
// Needed for the sign-in lockouts (middleware/login-limit.js, middleware/admin.js).
app.set('trust proxy', 1);

// Stripe webhook: needs the raw body to check Stripe's signature, so it's registered before the JSON parser.
app.post('/webhooks/stripe', express.raw({ type: 'application/json' }), async (req, res) => {
  const billing = require('./lib/billing');
  let event;
  try {
    event = billing.constructEvent(req.body, req.get('stripe-signature'));
  } catch (e) {
    return res.status(400).send(`Webhook signature check failed: ${e.message}`);
  }
  try {
    let result = await billing.handleEvent(event);
    res.json({ received: true, result });
  } catch (e) {
    console.error(`Stripe webhook ${event.type} failed:`, e);
    res.status(500).json({ error: 'handler failed' }); // Stripe retries
  }
});

// Middleware
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());
app.use(express.static(path.join(__dirname, 'public')));

// View engine
app.set('view engine', 'ejs');
// The program requirements list, for every template (sidebar, dashboard).
app.locals.requirements = require('./lib/requirements');
app.set('views', path.join(__dirname, 'views'));

// Health check (always available, excluded from maintenance mode)
app.get('/health', (req, res) => res.json({ status: 'ok' }));

// The site's join and newsletter forms (registered before maintenance mode so sign-ups always process)
app.use('/join', require('./routes/join'));
app.use('/newsletter', require('./routes/newsletter'));
app.use('/message', require('./routes/message')); // program site Contact page form

// Reviewer admin panel (own login; stays available in maintenance mode)
app.use('/admin', require('./routes/admin'));

// Maintenance mode — set MAINTENANCE_MODE=true in the environment to re-enable.
const MAINTENANCE_MODE = process.env.MAINTENANCE_MODE === 'true';
app.use((req, res, next) => {
  if (!MAINTENANCE_MODE) return next();
  return res.status(503).render('maintenance');
});

// Routes
app.use('/', require('./routes/auth'));
app.use('/portal', require('./routes/portal'));
app.use('/portal/sections', require('./routes/sections'));
app.use('/portal/uploads', require('./routes/uploads'));
app.use('/portal/requests', require('./routes/requests'));
app.use('/portal/renewal', require('./routes/renewal'));

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  // Certified members get the current badge in All Uploads if they don't have it yet (lib/badge.js).
  setTimeout(() => require('./lib/badge').backfillBadges()
    .then(r => { if (r.added.length || r.failed.length || r.kitsAdded.length || r.kitsFailed.length) console.log('Badge backfill:', JSON.stringify(r)); })
    .catch(e => console.error('Badge backfill failed:', e.message)), 5000);
  console.log(`SV Verification Portal running on port ${PORT}`);
});
