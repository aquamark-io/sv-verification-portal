/**
 * Daily job runs (table portal_job_runs), shown on /admin/status. Same file in both portals.
 * Recording never stops the job itself: failures to record are only logged.
 */
const supabase = require('./supabase');
const PROGRAM = require('./program');

async function start(job) {
  const { data, error } = await supabase.from('portal_job_runs').insert({ program: PROGRAM, job }).select('id').single();
  if (error) { console.error('Recording job start failed:', error.message); return null; }
  return data.id;
}

async function finish(id, outcome, summary = {}) {
  if (!id) return;
  const { error } = await supabase.from('portal_job_runs')
    .update({ outcome, summary, finished_at: new Date().toISOString() }).eq('id', id);
  if (error) console.error('Recording job finish failed:', error.message);
}

async function skipped(job, reason) {
  const { error } = await supabase.from('portal_job_runs')
    .insert({ program: PROGRAM, job, outcome: 'skipped', summary: { reason }, finished_at: new Date().toISOString() });
  if (error) console.error('Recording skipped job failed:', error.message);
}

async function recent(limit = 15) {
  const { data, error } = await supabase.from('portal_job_runs').select('*').eq('program', PROGRAM)
    .order('started_at', { ascending: false }).limit(limit);
  if (error) throw new Error(error.message);
  return data || [];
}

module.exports = { start, finish, skipped, recent };
