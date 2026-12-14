/**
 * Certification badge images (lib/assets) and adding one to a member's All Uploads.
 *   lib/assets/<program>-badge-<year>.png   e.g. vendor-badge-2027.png
 *   lib/assets/<program>-badge.png          the 2026 badge (original file name)
 *   lib/assets/<program>-media-kit-<year>.zip   media kit (badge files + one-page guide), added with the badge
 * Used at final review (routes/admin.js) and at renewal (lib/renewals.js).
 */
const fs = require('fs');
const path = require('path');
const supabase = require('./supabase');
const PROGRAM = require('./program');

const P = 'sv';
const NAME = 'Secure Vendor';
const ASSETS = path.join(__dirname, 'assets');

function badgeFile(year) {
  const named = path.join(ASSETS, `${PROGRAM}-badge-${year}.png`);
  if (fs.existsSync(named)) return named;
  if (Number(year) === 2026) return path.join(ASSETS, `${PROGRAM}-badge.png`);
  return null;
}

function mediaKitFile(year) {
  const f = path.join(ASSETS, `${PROGRAM}-media-kit-${year}.zip`);
  return fs.existsSync(f) ? f : null;
}

/** Add the badge for `year` to the member's uploads, and that year's media kit if there is one (mediaKit: false skips it).
 *  Throws if that year's badge image doesn't exist; a media kit that can't be added is logged, not thrown. */
async function issueBadge(user, year, { section = 'final_review', mediaKit = true } = {}) {
  const file = badgeFile(year);
  if (!file) throw new Error(`No ${year} badge image (add lib/assets/${PROGRAM}-badge-${year}.png)`);
  const { UPLOAD_BUCKET } = require('./review/rounds');
  const badge = fs.readFileSync(file);
  const badgePath = `${user.id}/final-review/${Date.now()}_${NAME.replace(' ', '_')}_Certification_Badge_${year}.png`;
  const { error: bErr } = await supabase.storage.from(UPLOAD_BUCKET).upload(badgePath, badge, { contentType: 'image/png', upsert: false });
  if (bErr) throw new Error(bErr.message);
  const { error: rErr } = await supabase.from(`${P}_uploads`).insert({
    user_id: user.id, section_key: section, field_key: 'certification_badge',
    file_name: `${NAME} Certification Badge ${year}.png`, file_path: badgePath,
    file_size: badge.length, mime_type: 'image/png',
  });
  if (rErr) throw new Error(rErr.message);
  if (mediaKit) {
    try { await addMediaKit(user, year, section); }
    catch (e) { console.error(`Media kit for ${user.company_name || user.id}:`, e.message); }
  }
}

async function addMediaKit(user, year, section) {
  const file = mediaKitFile(year);
  if (!file) return;
  const { UPLOAD_BUCKET } = require('./review/rounds');
  const kit = fs.readFileSync(file);
  const kitPath = `${user.id}/final-review/${Date.now()}_${NAME.replace(' ', '_')}_Media_Kit_${year}.zip`;
  const { error: kErr } = await supabase.storage.from(UPLOAD_BUCKET).upload(kitPath, kit, { contentType: 'application/zip', upsert: false });
  if (kErr) throw new Error(kErr.message);
  const { error: rErr } = await supabase.from(`${P}_uploads`).insert({
    user_id: user.id, section_key: section, field_key: 'media_kit',
    file_name: `${NAME} Media Kit ${year}.zip`, file_path: kitPath,
    file_size: kit.length, mime_type: 'application/zip',
  });
  if (rErr) throw new Error(rErr.message);
}

const currentYear = () => Number(new Date().toLocaleString('en-US', { year: 'numeric', timeZone: 'America/Los_Angeles' }));

// The badge year for a new certification. 2027 badges are issued from December 2026 on; after that, the current
// year (Pacific). Raise ISSUING_YEAR (and add lib/assets/<program>-badge-<year>.png) to start the next year early.
const ISSUING_YEAR = 2027;
const certificationYear = () => Math.max(ISSUING_YEAR, currentYear());

// Adds the `year` badge, and the `year` media kit, to every certified, open member who doesn't have them yet. Safe to
// run repeatedly (runs at startup, server.js). Resolves to { added, failed, kitsAdded, kitsFailed } (company names;
// failures are { company, error }).
async function backfillBadges(year = certificationYear()) {
  if (!badgeFile(year)) return { added: [], failed: [], kitsAdded: [], kitsFailed: [] };
  const { data: users, error } = await supabase.from(`${P}_users`).select('id, company_name')
    .eq('certification_status', 'certified').is('closed_at', null);
  if (error) throw new Error(error.message);
  const { data: have } = await supabase.from(`${P}_uploads`).select('user_id, file_name').eq('field_key', 'certification_badge');
  const done = new Set((have || []).filter(h => String(h.file_name || '').includes(String(year))).map(h => h.user_id));
  const out = { added: [], failed: [], kitsAdded: [], kitsFailed: [] };
  for (const u of users || []) {
    if (done.has(u.id)) continue;
    try { await issueBadge(u, year, { mediaKit: false }); out.added.push(u.company_name); }
    catch (e) { out.failed.push({ company: u.company_name, error: e.message }); }
  }
  if (mediaKitFile(year)) {
    const { data: kits } = await supabase.from(`${P}_uploads`).select('user_id, file_name').eq('field_key', 'media_kit');
    const hasKit = new Set((kits || []).filter(k => String(k.file_name || '').includes(String(year))).map(k => k.user_id));
    for (const u of users || []) {
      if (hasKit.has(u.id)) continue;
      try { await addMediaKit(u, year, 'final_review'); out.kitsAdded.push(u.company_name); }
      catch (e) { out.kitsFailed.push({ company: u.company_name, error: e.message }); }
    }
  }
  if (out.added.length || out.failed.length || out.kitsAdded.length || out.kitsFailed.length) {
    try {
      await require('./audit').logAdmin({}, 'badges_backfilled', { detail: { year, ...out } }, { name: 'System (badge backfill)' });
    } catch (e) { console.error('Badge backfill audit:', e.message); }
  }
  return out;
}

module.exports = { badgeFile, mediaKitFile, issueBadge, currentYear, certificationYear, backfillBadges };
