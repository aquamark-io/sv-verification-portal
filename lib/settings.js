/**
 * On/off switches, changed by admins on /admin/settings (table portal_settings, one row per program and key).
 * Same file in both portals. Values are cached for 15 seconds, so a change takes effect within that time.
 * If the database can't be reached, every switch reads as off (the safe choice: nothing goes to customers).
 */
const supabase = require('./supabase');
const PROGRAM = require('./program');

const SWITCHES = {
  customer_emails: {
    label: 'Customer emails',
    help: 'Emails to members and applicants. While off, nothing reaches a customer; emails to admins still go out.',
  },
  daily_job: {
    label: 'Daily job',
    help: 'Check-ins, past-due handling and renewals, once a day. Runs only while customer emails are on too.',
  },
};

const TTL_MS = 15 * 1000;
let cache = null;

async function load() {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.values;
  const { data, error } = await supabase.from('portal_settings').select('key, value, updated_by, updated_at').eq('program', PROGRAM);
  if (error) {
    console.error('Settings could not be loaded, treating every switch as off:', error.message);
    return {};
  }
  const values = Object.fromEntries((data || []).map(r => [r.key, r]));
  cache = { at: Date.now(), values };
  return values;
}

// true / false for a switch.
async function get(key) {
  const row = (await load())[key];
  return !!(row && row.value === true);
}

// Every switch with its state, for the Settings and Status pages.
async function all() {
  const values = await load();
  return Object.entries(SWITCHES).map(([key, def]) => ({
    key, ...def, on: !!(values[key] && values[key].value === true),
    updated_by: values[key] ? values[key].updated_by : null, updated_at: values[key] ? values[key].updated_at : null,
  }));
}

async function set(key, on, adminName) {
  if (!SWITCHES[key]) throw new Error(`Unknown setting: ${key}`);
  const { error } = await supabase.from('portal_settings')
    .upsert({ program: PROGRAM, key, value: !!on, updated_by: adminName, updated_at: new Date().toISOString() }, { onConflict: 'program,key' });
  if (error) throw new Error(`Saving setting: ${error.message}`);
  cache = null;
}

module.exports = { SWITCHES, get, all, set };
