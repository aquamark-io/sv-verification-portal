/**
 * Member onboarding for the site's join form (routes/join.js). Every join runs these steps:
 *   1. Creates the portal user (applied/unpaid; members sign in with an emailed code, no password).
 *      The database assigns the member number, sections, and 90-day deadline.
 *   2. Uploads the logo to the Supabase logo bucket and sets logo_url
 *   3. Commits the logo + a new "applied" directory entry to the public site repo
 *   4. Sends the welcome email to the member (Postmark)
 *   5. Sends Christina a summary with the logo attached (for the LinkedIn post)
 *
 * Test mode: a Company Name starting with "[TEST]" runs everything except the
 * directory commit, so a test never touches the public site.
 *
 * Env vars:
 *   POSTMARK_SERVER_TOKEN    Postmark server API token
 *   ONBOARDING_FROM_EMAIL    verified Postmark sender, e.g. "Secure Broker <hello@securebroker.org>"
 *   ONBOARDING_NOTIFY_EMAIL  where the internal summary goes
 *   GITHUB_TOKEN             fine-grained token, Contents read/write on the site repo only
 */
const crypto = require('crypto');

// Secure Vendor charter members: everyone who joins through March 31, 2027 (Pacific time).
// The program opens January 1, 2027: anyone who joined in 2026 has 90 days from then (the database works out the deadline).
const CHARTER_END = '2027-04-01';
const isCharter = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' }) < CHARTER_END;
const { norm } = require('./directory');
const supabase = require('./supabase');
const emailLayout = require('./email-layout');
const PROGRAM = require('./program');

// ---- Program-specific settings ----------------------------------------------
const CONFIG = {
  programName: 'Secure Vendor',
  usersTable: 'sv_users',
  logoBucket: 'vendor-logos',
  // vendor-logos/{email}/logo.png
  logoPath: ({ email, ext }) => `${email}/logo.${ext}`,
  directoryUrl: 'https://securevendor.org/directory/',
  portalUrl: 'https://portal.securevendor.org/login',
  siteRepo: 'aquamark-io/secure-vendor-site',
};
// -----------------------------------------------------------------------------

// ---------- helpers ----------

// "Bear Financial LLC" -> "bearfinancial"
function slugify(companyName) {
  return companyName
    .toLowerCase()
    .replace(/\b(llc|inc|corp|corporation|ltd|l\.l\.c)\b\.?/g, '')
    .replace(/[^a-z0-9]/g, '');
}

// Directory display name: "Bear Financial LLC" -> "Bear Financial"
function displayName(companyName) {
  return companyName
    .replace(/[,\s]+(llc|l\.l\.c\.?|inc\.?|incorporated|corp\.?|corporation|ltd\.?)$/i, '')
    .trim();
}

function normalizeUrl(raw) {
  if (!raw) return null;
  let u = String(raw).trim();
  if (!u) return null;
  if (!/^https?:\/\//i.test(u)) u = 'https://' + u;
  try {
    const parsed = new URL(u);
    return parsed.origin + (parsed.pathname === '/' ? '/' : parsed.pathname);
  } catch {
    return null;
  }
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// ---------- GitHub: logo + directory entry in one commit ----------

async function gh(path, opts = {}) {
  const res = await fetch(`https://api.github.com/repos/${CONFIG.siteRepo}${path}`, {
    ...opts,
    headers: {
      Authorization: `Bearer ${process.env.GITHUB_TOKEN}`,
      Accept: 'application/vnd.github+json',
      'Content-Type': 'application/json',
      ...(opts.headers || {}),
    },
  });
  if (!res.ok) throw new Error(`GitHub ${opts.method || 'GET'} ${path}: ${res.status} ${await res.text()}`);
  return res.json();
}

async function ghFileExists(path) {
  const res = await fetch(`https://api.github.com/repos/${CONFIG.siteRepo}/contents/${path}?ref=main`, {
    headers: { Authorization: `Bearer ${process.env.GITHUB_TOKEN}`, Accept: 'application/vnd.github+json' },
  });
  return res.ok;
}

// Insert a new MEMBERS entry in alphabetical position. Exported for testing.
function insertDirectoryEntry(html, entry) {
  const start = html.indexOf('const MEMBERS = [');
  if (start === -1) throw new Error('MEMBERS array not found in directory page');
  const end = html.indexOf('];', start);
  const block = html.slice(start, end);

  // Already listed (for example, added by hand before they joined)? Names match the way the certify step matches
  // them, ignoring case, punctuation and endings like LLC or Inc., so "MoneyThumb LLC" finds "MoneyThumb".
  const want = norm(entry.name);
  if (want && block.split('\n').some(l => { const m = l.match(/name:\s*"([^"]+)"/); return m && norm(m[1]) === want; })) {
    return { html, added: false };
  }

  const line = `      { name: ${JSON.stringify(entry.name)}, status: "pending", charter: ${entry.charter ? 'true' : 'false'}, logo: ${JSON.stringify(entry.logo)}, url: ${JSON.stringify(entry.url || '')} },`;

  const lines = block.split('\n');
  let insertAt = -1;
  let lastEntry = -1;
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/name:\s*"([^"]+)"/);
    if (!m) continue;
    lastEntry = i;
    if (insertAt === -1 && m[1].localeCompare(entry.name, 'en', { sensitivity: 'base' }) > 0) insertAt = i;
  }

  if (lastEntry === -1) {
    // Empty directory: first entry goes right after "const MEMBERS = [".
    lines.splice(1, 0, line);
  } else if (insertAt === -1) {
    // Goes last: add a comma to the current last entry if it lacks one.
    lines[lastEntry] = lines[lastEntry].replace(/\}\s*,?\s*$/, '},');
    lines.splice(lastEntry + 1, 0, line.replace(/,$/, ''));
  } else {
    lines.splice(insertAt, 0, line);
  }

  return { html: html.slice(0, start) + lines.join('\n') + html.slice(end), added: true };
}

async function commitToSite({ companyName, website, slug, logoFile, charter }) {
  if (!process.env.GITHUB_TOKEN) throw new Error('GITHUB_TOKEN not set');

  // Unique logo filename at the site root
  let logoName = `${slug}.${logoFile.ext}`;
  for (let n = 2; await ghFileExists(logoName); n++) logoName = `${slug}-${n}.${logoFile.ext}`;

  const ref = await gh('/git/ref/heads/main');
  const baseCommit = await gh(`/git/commits/${ref.object.sha}`);

  const dirFile = await gh('/contents/directory/index.html?ref=main');
  const current = Buffer.from(dirFile.content, 'base64').toString('utf8');
  const { html, added } = insertDirectoryEntry(current, { name: companyName, logo: `/${logoName}`, url: website, charter });

  const logoBlob = await gh('/git/blobs', {
    method: 'POST',
    body: JSON.stringify({ content: logoFile.buffer.toString('base64'), encoding: 'base64' }),
  });

  const tree = [{ path: logoName, mode: '100644', type: 'blob', sha: logoBlob.sha }];
  if (added) tree.push({ path: 'directory/index.html', mode: '100644', type: 'blob', content: html });

  const newTree = await gh('/git/trees', {
    method: 'POST',
    body: JSON.stringify({ base_tree: baseCommit.tree.sha, tree }),
  });
  const commit = await gh('/git/commits', {
    method: 'POST',
    body: JSON.stringify({
      message: `Add ${companyName} to directory (pending)`,
      tree: newTree.sha,
      parents: [ref.object.sha],
    }),
  });
  await gh('/git/refs/heads/main', { method: 'PATCH', body: JSON.stringify({ sha: commit.sha }) });

  return { logoName, directoryUpdated: added };
}

// ---------- email ----------

async function sendEmail({ to, subject, text, html, attachments }) {
  const allowed = await require('./email-guard').guard({ To: to, Subject: subject });
  if (!allowed) return false; // held back: customer emails are off
  to = allowed.To;
  const res = await fetch('https://api.postmarkapp.com/email', {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'X-Postmark-Server-Token': process.env.POSTMARK_SERVER_TOKEN,
    },
    body: JSON.stringify({
      From: process.env.ONBOARDING_FROM_EMAIL,
      To: to,
      Subject: subject,
      TextBody: text,
      HtmlBody: html,
      MessageStream: 'outbound',
      Attachments: attachments,
    }),
  });
  if (!res.ok) throw new Error(`Postmark: ${res.status} ${await res.text()}`);
}

function welcomeEmail({ firstName }) {
  const greeting = firstName ? `Hi ${firstName},` : 'Hi,';
  const name = CONFIG.programName;
  const intro = 'Your participation helps raise standards across the industry and demonstrates a willingness to lead by example. We appreciate you being part of that effort.';

  const text = [
    greeting,
    '',
    `Thank you for joining the ${name} program!`,
    '',
    intro,
    '',
    `Your company has been added to the public directory (${CONFIG.directoryUrl}) and you can begin verification when you're ready.`,
    '',
    `Open Portal: ${CONFIG.portalUrl}`,
    '',
    "We're here to help along the way. Call or text me anytime at 415-500-1117.",
    '',
    'Best,',
    'Christina Duncan',
    `${name} | Program Director`,
  ].join('\n');

  const L = emailLayout(PROGRAM);
  const html = L.layout({
    preheader: `Thank you for joining the ${name} program.`,
    heading: `Welcome to ${name}`,
    bodyHtml: L.p(escapeHtml(greeting))
      + L.p(`Thank you for joining the ${name} program!`)
      + L.p(intro)
      + L.p(`Your company has been added to the <a href="${CONFIG.directoryUrl}" style="color:${L.brand.color};">public directory</a> and you can begin verification when you&rsquo;re ready.`)
      + L.button(CONFIG.portalUrl, 'Open Portal')
      + L.p('We&rsquo;re here to help along the way. Call or text me anytime at <a href="tel:+14155001117" style="color:' + L.brand.color + ';">415-500-1117</a>.')
      + L.signoff(['Best,', 'Christina Duncan', `${name} | Program Director`]),
  });

  return { subject: `Welcome to ${name}`, text, html };
}

async function notifyChristina({ sub, user, steps, logoFile, logoName }) {
  const lines = [
    `${sub.companyName} joined ${CONFIG.programName}.`,
    '',
    `Member No.: ${user ? user.member_number : '—'}`,
    `Contact: ${sub.firstName} ${sub.lastName} <${sub.email}>`,
    `Website: ${sub.website || '—'}`,
    sub.message ? `Message: ${sub.message}` : null,
    '',
    ...steps.map(s => `${s.ok ? '✓' : '✗'} ${s.label}${s.detail ? ' — ' + s.detail : ''}`),
    '',
    'Logo attached for the LinkedIn announcement.',
  ].filter(l => l !== null);

  const anyFailed = steps.some(s => !s.ok);
  await sendEmail({
    to: process.env.ONBOARDING_NOTIFY_EMAIL,
    subject: `${anyFailed ? '⚠️ Needs attention: ' : ''}New ${CONFIG.programName} member: ${sub.companyName}`,
    text: lines.join('\n'),
    html: `<pre style="font-family:Arial,Helvetica,sans-serif;font-size:14px;white-space:pre-wrap">${escapeHtml(lines.join('\n'))}</pre>`,
    attachments: logoFile
      ? [{ Name: logoName || `${slugify(sub.companyName)}.${logoFile.ext}`, Content: logoFile.buffer.toString('base64'), ContentType: logoFile.contentType }]
      : undefined,
  });
}

// ---------- onboarding ----------

/**
 * The onboarding workflow (steps 1-5 above).
 * sub: { companyName, firstName, lastName, email, website, message, programPartnerRaw }
 * logoFile: { buffer, ext, contentType } from the join form's upload
 * Never throws: every failure is reported in the summary email.
 */
async function onboard(sub, { logoFile: uploadedLogo = null } = {}) {
  const isTest = /^\[test\]/i.test(sub.companyName);
  const steps = [];
  let user = null;
  let logoFile = uploadedLogo;
  let logoName = null;

  try {
    // Duplicate check
    const { data: existing } = await supabase
      .from(CONFIG.usersTable).select('id, member_number').eq('email', sub.email).maybeSingle();
    if (existing) {
      steps.push({ ok: false, label: 'Skipped: a portal user with this email already exists', detail: existing.member_number });
      await notifyChristina({ sub, user: existing, steps });
      return;
    }

    // Logo
    if (logoFile) steps.push({ ok: true, label: 'Logo received' });
    else steps.push({ ok: false, label: 'No logo uploaded on the form' });

    // 1. Create user
    const slug = slugify(sub.companyName) || 'member';
    const storagePath = logoFile ? CONFIG.logoPath({ slug, email: sub.email, ext: logoFile.ext }) : null;

    const { data: created, error: insertError } = await supabase
      .from(CONFIG.usersTable)
      .insert({
        email: sub.email,
        company_name: sub.companyName,
        certification_status: 'applied',
        payment_status: 'unpaid',
        logo_url: storagePath,
        // Charter members: anyone who joins through March 31, 2027.
        ...(isCharter() ? { charter: true } : {}),
      })
      .select()
      .single();
    if (insertError) throw new Error(`Creating user: ${insertError.message}`);
    user = created;
    steps.push({ ok: true, label: 'Portal user created', detail: `${user.member_number}, deadline ${user.deadline}` });

    // Pre-fill the Company requirement with what they gave us on the application.
    const { error: regErr } = await supabase.from(CONFIG.usersTable.replace('_users', '_verification_sections')).upsert(
      { user_id: user.id, section_key: 'registration', status: 'incomplete', responses: { legal_name: sub.companyName || '', website: sub.website || '' } },
      { onConflict: 'user_id,section_key' });
    steps.push(regErr
      ? { ok: false, label: 'Company details not pre-filled', detail: regErr.message }
      : { ok: true, label: 'Company details pre-filled (name, website)' });

    // 2. Logo → Supabase storage
    if (logoFile) {
      let finalPath = storagePath;
      let upErr = null;
      for (let n = 1; n <= 5; n++) {
        finalPath = n === 1 ? storagePath : storagePath.replace(/(\.[a-z0-9]+)$/i, `-${n}$1`);
        ({ error: upErr } = await supabase.storage
          .from(CONFIG.logoBucket)
          .upload(finalPath, logoFile.buffer, { contentType: logoFile.contentType, upsert: false }));
        if (!upErr || !/exists|duplicate/i.test(upErr.message)) break;
      }
      if (!upErr && finalPath !== storagePath) {
        await supabase.from(CONFIG.usersTable).update({ logo_url: finalPath }).eq('id', user.id);
      }
      if (upErr) {
        await supabase.from(CONFIG.usersTable).update({ logo_url: null }).eq('id', user.id);
        steps.push({ ok: false, label: `Logo upload to ${CONFIG.logoBucket}`, detail: upErr.message });
      } else {
        steps.push({ ok: true, label: `Logo saved to ${CONFIG.logoBucket}/${finalPath}` });
      }
    }

    // 3. Directory (needs a logo; the directory shows logos)
    if (isTest) {
      steps.push({ ok: true, label: 'Test submission: directory commit skipped' });
    } else if (logoFile) {
      try {
        const r = await commitToSite({ companyName: displayName(sub.companyName), website: sub.website, slug, logoFile, charter: !!user.charter });
        logoName = r.logoName;
        steps.push({
          ok: true,
          label: r.directoryUpdated ? 'Added to public directory' : 'Directory already listed this company; logo committed only',
          detail: `/${r.logoName}`,
        });
        if (!sub.website) steps.push({ ok: false, label: 'No website on the form; directory entry has an empty link' });
      } catch (e) {
        steps.push({ ok: false, label: 'Directory update', detail: e.message });
      }
    } else {
      steps.push({ ok: false, label: 'Directory not updated (no logo); add manually' });
    }

    // 4. Welcome email
    try {
      const w = welcomeEmail({ firstName: sub.firstName });
      const sent = await sendEmail({ to: sub.email, subject: w.subject, text: w.text, html: w.html });
      steps.push(sent === false
        ? { ok: false, label: 'Welcome email not sent: customer emails are off in admin Settings' }
        : { ok: true, label: 'Welcome email sent' });
    } catch (e) {
      steps.push({ ok: false, label: 'Welcome email', detail: e.message });
    }
  } catch (e) {
    steps.push({ ok: false, label: 'Onboarding stopped', detail: e.message });
  }

  // 5. Summary to Christina (always)
  try {
    await notifyChristina({ sub, user, steps, logoFile, logoName });
  } catch (e) {
    console.error('Onboarding summary email failed:', e, steps);
  }
}

module.exports = { onboard, normalizeUrl };
module.exports._test = { displayName, insertDirectoryEntry, slugify, normalizeUrl };
