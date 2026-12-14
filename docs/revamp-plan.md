# Portal revamp plan (Secure Broker + Secure Funder)

Agreed Nov 27, 2026. Applies to sb-verification-portal and sf-verification-portal; keep them in step.
Vendor is not launched; leave it alone. Reference builds: findex-portal and csbfp (same Supabase project).
Pushing straight to main is approved while this work is in progress.

## Done
- **Customer emails blocked** (`lib/email-guard.js`). Nothing reaches a member/applicant while
  "Customer emails" is off in /admin/settings. Internal addresses still get through (ONBOARDING_NOTIFY_EMAIL, CHECKIN_CC,
  INTERNAL_EMAILS, @aquamark.io). The daily job (`scripts/checkins.js`, incl. renewals) and
  `scripts/pastdue-offer.js` exit immediately while it is off, so no one is closed or removed silently.
- New GITHUB_TOKEN set in Render for both services (old one returned 401).

## To build, in order
1. **Human-only final review.** DONE Nov 27. The AI review is deleted (pipeline, review standards/rubric, prompts,
   partner AI context, pdf-lib, Redraft, token counts). Submitting opens a blank review round (`lib/review/rounds.js`):
   items cleared in the last finalized round carry forward, the rest start Pending, Members-page notes become
   internal notes, and the admin gets an email with the link. The admin fills in each item, then Finalize and Send.
   Terms rewrite is on branch claude/lucid-galileo-bz65x1 in both site repos, waiting for approval to merge.
2. **Simpler requirements.** DONE Nov 27. One portal section per published requirement (`lib/requirements.js`,
   the single list every page uses): Company (registration, website, owner-only answer), MFA on Email, MFA on
   Document Systems, Screen Lock, Offboarding, Document Protection. Background checks dropped; forml partner versions
   deleted. Owner-only or founding-team-only members don't need Offboarding or Document Protection. Each requirement
   is cleared on its own. Existing answers, uploads, cleared dates and notes were moved over (migration
   portal_requirements_simplified); old section rows were left in place as a record.
3. **Admin portal like FinDex/CSBFP.** PART 1 DONE Nov 27: named admins with emailed sign-in codes (shared
   portal_admins table; ADMIN_OWNER_EMAIL, else CHECKIN_CC, is the owner), Settings (switches for customer emails
   and the daily job, stored in portal_settings instead of Render; add/rename/disable admins), Status (Postmark,
   GitHub token, database, switches, daily job runs, test email), Activity (append-only audit log of every admin
   action). ADMIN_PASSWORD and CUSTOMER_EMAILS_ENABLED are no longer used.
   PART 2 DONE Nov 27: member page (/admin/members/:id) with details, requirements, reviews and that member's
   activity, and one-click actions: grant the one 90-day extension (new date is 90 days from today, or from the
   current target date if later; tracked in extension_granted_at/_by), close + remove the directory listing,
   reopen, pause/resume check-ins. Members list has a Past due filter.
   NEXT: plain-language review queue.
4. **Past-due flow in the portal, not by email.** DONE Nov 27: dashboard card (lib/membership.js shared with the admin
   buttons); taking the extension or leaving is logged under Activity and emailed to ONBOARDING_NOTIFY_EMAIL.
   (The old daily job's automatic closing was removed in step 7.) On login, a past-due member sees a dashboard notice with two choices:
   - request one more 90-day extension (granted once), or
   - leave the program and be removed from the directory (can rejoin any time).
   Directory must stay accurate: removal happens on their choice or on admin action, and errors show on the Status page.
5. **Relaunch email.** BUILT Nov 27, NOT SENT (planned for Monday): /admin/relaunch (lib/relaunch.js) shows who gets
   it, a preview of each version (in progress / past due / under review / certified), a test send, and a send
   button that needs customer emails on and typing SEND. Each member gets it once (member_checkins "relaunch");
   the first send records relaunch_sent_at, which starts check-ins.
6. **Sign-in by emailed code** (like FinDex and CSBFP). DONE Nov 27: members enter their email and get a 6-digit code
   (sent even while customer emails are off, since they asked for it). Passwords removed from the login page, the
   welcome and check-in emails, the Change Password page and scripts/create-user.js; stored passwords cleared.
7. **Check-ins every 2 weeks.** DONE Nov 27 (lib/checkins.js): one short email every 14 days from the member's
   last email or enrollment: progress, ready for final review, or target date passed (sign in and choose).
   No automatic closing any more. Starts only after the relaunch invitation. Runs only while both switches are on.
8. **Site terms** (`secure-broker-site` and `secure-funder-site`, `terms-privacy/index.html`): sections
   11 "Evidence Storage, AI Processing & Deletion" and 21 "Service Providers & AI Processing" describe AI review of
   evidence. Rewrite for human-only review when step 1 ships; review the wording before publishing.

## Decisions (Nov 27)
- Past-due members who never log in after the relaunch: cleaned up manually by admin before Dec 31, 2026.
- One extension only (90 days). Everyone starts with zero extensions used; track it so it can't be requested twice.
- Flatrock Capital Partners: reopened (closed_at cleared Nov 27) and still listed; treated as past due and gets the
  same relaunch email as everyone else.
- Paused members (checkins_paused): 7 got the 60-day past-due offer in Oct. Treat them as past due under the new flow.
- Test accounts removed Nov 27: forml.ai (broker and funder) and Kapitus TEST (funder).

