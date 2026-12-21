# sv-verification-portal

Member and admin portal for **Secure Vendor™** at `portal.securevendor.org`.

It is the same codebase as the Secure Broker and Secure Funder portals, set to the vendor program by
`lib/program.js` (`'vendor'`). Members sign in with an emailed code. They complete six self-guided
requirement sections, upload evidence and pay the member fee. Admins review the evidence and certify
members, then the portal issues the badge and media kit and updates the directory on securevendor.org.

## Data

Supabase tables `sv_users`, `sv_verification_sections`, `sv_uploads` and `sv_reviews`, plus the private
storage bucket `sv-verification-uploads`. The full schema is in `docs/schema.sql`, which is already applied.

Shared with the other portals: `portal_admins`, `portal_settings`, `portal_admin_audit`, `portal_job_runs`,
`portal_member_login_codes`, `member_checkins` (rows have `program = 'vendor'`).

**Charter members:** anyone who joins through 2027-03-31 (Pacific time) gets `charter = true`. The program opens
2027-01-01: anyone who enrolled before then has 90 days from 2027-01-01 (target 2027-04-01). Everyone else gets 90 days from enrollment. The `deadline`
column is computed by the database, so don't write to it.

## Site forms

securevendor.org posts its forms to this portal:

| Form | Endpoint |
|---|---|
| Join | `POST https://portal.securevendor.org/join` |
| Contact | `POST https://portal.securevendor.org/message` |
| Newsletter | `POST https://portal.securevendor.org/newsletter` |

## Environment

| Variable | Notes |
|---|---|
| `SUPABASE_URL`, `SUPABASE_SERVICE_KEY` | Same project as the other portals |
| `JWT_SECRET` | New random value for this portal |
| `POSTMARK_SERVER_TOKEN` | Postmark server token |
| `ONBOARDING_FROM_EMAIL` | A securevendor.org sender verified in Postmark |
| `ONBOARDING_NOTIFY_EMAIL` | Where new-join alerts go |
| `INTERNAL_EMAILS`, `CHECKIN_CC` | Same as the other portals |
| `ADMIN_OWNER_EMAIL` | Same as the other portals |
| `GITHUB_TOKEN` | Write access to `aquamark-io/secure-vendor-site` (directory updates) |
| `STRIPE_SECRET_KEY` | Same Stripe account. Product `secure_vendor_membership` is created on first use |
| `STRIPE_WEBHOOK_SECRET` | From a new Stripe webhook endpoint: `https://portal.securevendor.org/webhooks/stripe` |
| `NODE_ENV` | `production` |

Leave `TURNSTILE_SECRET_KEY` unset: the site forms don't use Turnstile.

Customer emails are off until they're turned on in Admin → Settings.

## Jobs

Daily Render Cron Job: `node scripts/checkins.js` (90-day check-ins, reminders and renewals). It runs only while "Daily job" and "Customer emails" are both on in Admin → Settings.

## Run locally

```
npm ci
npm start
```
