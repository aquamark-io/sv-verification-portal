/**
 * Daily job: member check-ins (lib/checkins.js), then annual renewals (lib/renewals.js).
 *
 * Runs only while both "Daily job" and "Customer emails" are on in /admin/settings; otherwise it records a
 * skipped run and stops, so nobody is emailed, closed or removed from the directory. Every run shows on /admin/status.
 *
 * Render Cron Job command:   node scripts/checkins.js
 * Plan only, change nothing: node scripts/checkins.js --dry-run
 * Preview every template:    node scripts/checkins.js --preview-to=you@example.com
 */
require('dotenv').config();
const program = require('../lib/program');
const settings = require('../lib/settings');
const jobs = require('../lib/jobs');
const { run } = require('../lib/checkins');

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const previewArg = args.find(a => a.startsWith('--preview-to='));
const previewTo = previewArg ? previewArg.split('=')[1] : null;

async function main() {
  if (!dryRun && !previewTo) {
    const [jobOn, emailsOn] = await Promise.all([settings.get('daily_job'), settings.get('customer_emails')]);
    if (!jobOn || !emailsOn) {
      const reason = !jobOn ? 'Daily job is off in Settings.' : 'Customer emails are off in Settings.';
      await jobs.skipped('daily', reason);
      console.log(`Skipped: ${reason}`);
      return 0;
    }
  }
  const runId = dryRun || previewTo ? null : await jobs.start('daily');
  try {
    const out = await run(program, { dryRun, previewTo });
    console.log(JSON.stringify(out, null, 2));
    let renewed = [];
    if (!previewTo) {
      renewed = await require('../lib/renewals').run({ dryRun });
      console.log(JSON.stringify({ renewals: renewed }, null, 2));
    }
    const lines = out.report || [];
    const errors = lines.filter(r => String(r.result).startsWith('error')).length + renewed.filter(r => r.step === 'error').length;
    const sent = lines.filter(r => r.result === 'sent').length;
    await jobs.finish(runId, errors ? 'failed' : 'ok', { sent, errors, renewals: renewed.length, ...(out.note ? { text: out.note } : {}) });
    return errors ? 1 : 0;
  } catch (err) {
    await jobs.finish(runId, 'failed', { text: String(err.message || err).slice(0, 500) });
    throw err;
  }
}

main().then(code => process.exit(code)).catch(err => { console.error(err); process.exit(1); });
