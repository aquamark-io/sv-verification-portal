/**
 * Public directory (securevendor.org/directory) updates on the site repo.
 * The directory is the MEMBERS array in directory/index.html. Onboarding adds members as
 * "pending"; certifying flips that member's line to "certified" (the vendor site's statuses are lowercase).
 * Env: GITHUB_TOKEN (Contents read/write on the site repo; same token onboarding uses).
 */
const SITE_REPO = 'aquamark-io/secure-vendor-site';
const FILE = 'directory/index.html';

async function gh(path, opts = {}) {
  const res = await fetch(`https://api.github.com/repos/${SITE_REPO}${path}`, {
    ...opts,
    headers: {
      Authorization: `Bearer ${process.env.GITHUB_TOKEN}`,
      Accept: 'application/vnd.github+json',
      'Content-Type': 'application/json',
      ...(opts.headers || {}),
    },
  });
  if (!res.ok) throw new Error(`GitHub ${opts.method || 'GET'} ${path}: ${res.status} ${(await res.text()).slice(0, 300)}`);
  return res.json();
}

// "Bizfuel Capital, LLC" -> "bizfuelcapital"
const norm = s => String(s || '').toLowerCase()
  .replace(/&/g, 'and')
  .replace(/\.(ai|io|com|net|org)\b/g, '').replace(/\s+ai\s*$/, '') // "Levr.ai" / "Levr AI" = "Levr"
  .replace(/\b(llc|l\.l\.c|inc|incorporated|corp|corporation|co|ltd|lp|llp|pllc)\b\.?/g, '')
  .replace(/[^a-z0-9]/g, '');

// Returns { html, result } where result is 'updated' | 'already' | 'not_found' | 'ambiguous'.
// Exported for testing.
function certifyInHtml(html, names) {
  const start = html.indexOf('const MEMBERS = [');
  if (start === -1) throw new Error('MEMBERS array not found in directory page');
  const end = html.indexOf('];', start);
  const lines = html.slice(start, end).split('\n');
  const wanted = new Set(names.map(norm).filter(Boolean));
  const hits = [];
  lines.forEach((line, i) => {
    const m = line.match(/name:\s*"([^"]+)"/);
    if (m && wanted.has(norm(m[1]))) hits.push(i);
  });
  if (!hits.length) return { html, result: 'not_found' };
  if (hits.length > 1) return { html, result: 'ambiguous' };
  const i = hits[0];
  if (/status:\s*"certified"/i.test(lines[i])) return { html, result: 'already' };
  lines[i] = lines[i].replace(/status:\s*"[^"]*"/, 'status: "certified"');
  return { html: html.slice(0, start) + lines.join('\n') + html.slice(end), result: 'updated' };
}

// names: the company name plus any legal name / DBA to try matching against.
async function certifyMember(names, label) {
  if (!process.env.GITHUB_TOKEN) throw new Error('GITHUB_TOKEN not set');
  const file = await gh(`/contents/${FILE}?ref=main`);
  const current = Buffer.from(file.content, 'base64').toString('utf8');
  const { html, result } = certifyInHtml(current, names);
  if (result !== 'updated') return result;
  await gh(`/contents/${FILE}`, {
    method: 'PUT',
    body: JSON.stringify({
      message: `Directory: ${label} certified`,
      content: Buffer.from(html, 'utf8').toString('base64'),
      sha: file.sha,
      branch: 'main',
    }),
  });
  return 'updated';
}

module.exports = { certifyMember, certifyInHtml, norm };
