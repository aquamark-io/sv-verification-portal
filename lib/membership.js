/**
 * Membership changes shared by the admin member page (routes/admin-members.js) and the member's own
 * past-due choice on the dashboard (routes/portal.js). Same file in both portals.
 *
 *   pastDue(user)             true when the target date has passed and they haven't submitted
 *   extensionTarget(user)     the date the one extension would give: 90 days from today, or from the
 *                             current target date if that's later
 *   grantExtension(user, by)  uses the member's one extension; resolves to the new target date, or null if used
 *   closeMembership(user)     sets closed_at and removes the directory listing; resolves to
 *                             { closed, directory: 'removed' | 'not_found' | 'ambiguous' | 'certified' | 'error', error }
 */
const supabase = require('./supabase');
const PROGRAM = require('./program');

const USERS = `sv_users`;
const EXTENSION_DAYS = 90;

const todayPacific = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' });
const addDays = (ymd, n) => new Date(Date.parse(`${ymd}T12:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const daysFrom = (a, b) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 864e5);
const fmtYmd = ymd => (ymd ? new Date(`${ymd}T12:00:00Z`).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' }) : '');

const ACTIVE = u => !u.closed_at && !u.submitted && !['certified', 'declined', 'under_review'].includes(u.certification_status);
const pastDue = u => !!(u && ACTIVE(u) && u.deadline && u.deadline < todayPacific());

function extensionTarget(user) {
  const today = todayPacific();
  return addDays(user.deadline && user.deadline > today ? user.deadline : today, EXTENSION_DAYS);
}

async function grantExtension(user, grantedBy) {
  if (user.extension_granted_at || user.closed_at) return null;
  const newTarget = extensionTarget(user);
  const extensionDays = (user.extension_days || 0) + daysFrom(user.deadline, newTarget);
  const { data, error } = await supabase.from(USERS)
    .update({ extension_days: extensionDays, extension_granted_at: new Date().toISOString(), extension_granted_by: grantedBy })
    .eq('id', user.id).is('extension_granted_at', null).is('closed_at', null).select('deadline').maybeSingle();
  if (error) throw new Error(`Extension: ${error.message}`);
  return data ? data.deadline : null;
}

async function closeMembership(user) {
  const { data, error } = await supabase.from(USERS).update({ closed_at: new Date().toISOString() })
    .eq('id', user.id).is('closed_at', null).select('id').maybeSingle();
  if (error) throw new Error(`Closing: ${error.message}`);
  if (!data) return { closed: false };
  const checkins = require('./checkins');
  try {
    const directory = await checkins.removeFromDirectory(checkins.PROGRAMS[PROGRAM], [user.company_name], user.company_name);
    return { closed: true, directory };
  } catch (e) {
    return { closed: true, directory: 'error', error: e.message };
  }
}

module.exports = { EXTENSION_DAYS, todayPacific, addDays, daysFrom, fmtYmd, pastDue, extensionTarget, grantExtension, closeMembership };
