/**
 * Final Review Summary report: findings -> HTML (approved template) -> PDF.
 * The same HTML is used for the admin panel preview and the PDF.
 */
const fs = require('fs');
const path = require('path');

const PROGRAM = 'Secure Vendor';
const RUBRIC_VERSION = 'v0.4';

// Fixed report structure. The report shows each requirement's short subtitle.
const SECTIONS = [
  {
    title: 'Company',
    desc: 'Confirms the member is an established, registered company.',
    items: [{
      key: 'registration', name: 'Registration and Website',
      subtitle: 'Registered with the Secretary of State and has a company website.',
      requirement: 'The company is registered as a legal entity with the Secretary of State or equivalent state agency, and has a company website.',
    }],
  },
  {
    title: 'Sign-In Protection',
    desc: 'Sign-in protection (MFA, SSO, an authenticator app, a passkey, a PIN, or biometrics) on email and systems with sensitive data.',
    items: [
      { key: 'mfa_email', name: 'Sign-In Protection (Email)',
      subtitle: 'Sign-in protection is on for company email.',
        requirement: 'Sign-in protection (MFA, SSO, an authenticator app, a passkey, a PIN, or biometrics) is required on company email.' },
      { key: 'mfa_sor', name: 'Sign-In Protection (Systems)',
      subtitle: 'Sign-in protection is on for systems that store sensitive documents or data.',
        requirement: 'Sign-in protection (MFA, SSO, an authenticator app, a passkey, a PIN, or biometrics) is required on systems that store sensitive documents or data.' },
    ],
  },
  {
    title: 'Staff Practices',
    desc: 'Basic practices for the people who handle sensitive documents and data.',
    items: [
      { key: 'screen_lock', name: 'Screen Lock',
      subtitle: 'Screens lock when unattended, by a device setting, written policy, or company instruction.',
        requirement: 'Screens are required to lock when unattended, through a setting, a written policy, or a company instruction.' },
      { key: 'offboarding', name: 'Offboarding',
      subtitle: 'A documented checklist for removing access when someone leaves or changes roles.',
        requirement: 'A documented process for promptly and consistently removing access when staff leave or change roles.' },
    ],
  },
  {
    title: 'Document and Data Protection',
    desc: 'Protection for sensitive documents and data once staff can download or export them.',
    items: [{
      key: 'download_safeguards', name: 'Document and Data Protection',
      subtitle: 'View-only for non-management staff, or protected by an accepted safeguard.',
      requirement: 'Sensitive documents and data are view-only for non-management staff, or downloadable or exportable only with an accepted safeguard.',
    }],
  },
  {
    title: 'Member Fee',
    desc: 'Annual program fee.',
    items: [{
      key: 'payment', name: 'Payment',
      subtitle: 'The annual program fee is paid.',
      requirement: 'The annual program fee is paid.',
    }],
  },
];

const ITEM_KEYS = SECTIONS.flatMap(s => s.items.map(i => i.key));
const REVIEW_ITEM_KEYS = ITEM_KEYS.filter(k => k !== 'payment');
const ITEM_NAMES = Object.fromEntries(SECTIONS.flatMap(s => s.items.map(i => [i.key, i.name])));
const LABEL = { cleared: 'Cleared', pending: 'Pending', flagged: 'Flagged' };

// Solo operators: these items aren't required, with the reason printed in the report.
const OWNER_ONLY_KEYS = ['offboarding', 'download_safeguards', 'broker_submissions'].filter(k => ITEM_KEYS.includes(k));
const OWNER_ONLY_EVIDENCE = {
  offboarding: 'Not required: a solo operator, with no staff to offboard.',
  download_safeguards: 'Not required: a solo operator, with no staff who access merchant files.',
  broker_submissions: 'Not required: a solo operator, with no staff who access merchant files.',
};
function ownerOnlyItem(key, prev = {}) {
  return {
    ...(prev.my_note ? { my_note: prev.my_note } : {}),
    status: 'cleared',
    evidence: OWNER_ONLY_EVIDENCE[key], result: 'Requirement met.', next_step: '',
    screenshare_prompts: [], reviewer_notes: [], owner_only_auto: true,
  };
}

const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Member-facing text: plain text, plus [label](https://...) links and ==highlighted== words. Multi-line text (the Download Safeguards
// template) becomes paragraphs, with consecutive "1. Label: text" lines as a numbered list.
function inline(t) {
  return esc(t)
    .replace(/\[([^\]]+)\]\((https:\/\/[^\s)]+)\)/g, (m, label, url) => `<a href="${url}">${label}</a>`)
    .replace(/==([^=\n]+)==/g, '<mark>$1</mark>');
}
// Document and Data Protection: always highlight "non-management", whether or not the reviewer added == markers.
function highlightTerms(text) {
  return String(text == null ? '' : text).replace(/==/g, '').replace(/\bnon-management\b/gi, m => `==${m}==`);
}
function richText(text) {
  const lines = String(text == null ? '' : text).split('\n').map(l => l.trim()).filter(Boolean);
  if (lines.length <= 1) return inline(lines[0] || '');
  let out = '', list = [];
  const flush = () => { if (list.length) out += `<ol class="opts">${list.join('')}</ol>`; list = []; };
  for (const line of lines) {
    const m = /^\d+[.)]\s+(.*)$/.exec(line);
    if (!m) { flush(); out += `<p>${inline(line)}</p>`; continue; }
    const lab = /^([^:]{1,40}):\s+(.*)$/.exec(m[1]);
    list.push(lab ? `<li><strong>${inline(lab[1])}:</strong> ${inline(lab[2])}</li>` : `<li>${inline(m[1])}</li>`);
  }
  flush();
  return out;
}

function fmtDate(d) {
  if (!d) return '';
  const date = typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) ? new Date(d + 'T12:00:00Z') : new Date(d);
  return date.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'America/Los_Angeles' });
}

let cssCache = null;
function css() {
  if (cssCache) return cssCache;
  const fontDir = path.dirname(require.resolve('@fontsource/source-serif-4/package.json')) + '/files/';
  const b64 = f => fs.readFileSync(fontDir + `source-serif-4-${f}.woff2`).toString('base64');
  const F400 = b64('latin-400-normal'), F400I = b64('latin-400-italic'), F600 = b64('latin-600-normal');
  const tpl = fs.readFileSync(path.join(__dirname, 'report.css.tpl'), 'utf8');
  cssCache = tpl.replace('${F400}', F400).replace('${F400I}', F400I).replace('${F600}', F600);
  return cssCache;
}

function overallStatus(items) {
  const open = ITEM_KEYS.filter(k => items[k] && items[k].status !== 'cleared').length;
  if (open === 0) return 'Certified';
  return `${open} item${open === 1 ? '' : 's'} pending`;
}

/**
 * report = {
 *   member: { member_number, legal_name, dba, state, enrolled_at, deadline },
 *   review_date, draft: bool,
 *   items: { [key]: { status, evidence, result, next_step } },
 *   owner_only: bool
 * }
 */
function renderHtml(report) {
  const m = report.member;
  const items = report.items;
  const status = overallStatus(items);
  let body = `<div class="page">
  <header class="masthead">
    <h1>${PROGRAM} Certification</h1>
    <div class="subtitle">Final Review Summary${report.draft ? ' (Draft)' : ''}</div>
  </header>
  <table class="summary">
    <tr class="outcome"><th>Status</th><td class="strong"><span class="highlight">${esc(status)}</span></td><th>Review date</th><td>${esc(fmtDate(report.review_date))}</td></tr>
    <tr><th>Legal name</th><td>${esc(m.legal_name)}</td><th>Member No.</th><td>${esc(m.member_number)}</td></tr>
    <tr><th>DBA</th><td>${esc(m.dba)}</td><th>State</th><td>${esc(m.state)}</td></tr>
    <tr><th>Enrolled</th><td>${esc(fmtDate(m.enrolled_at))}</td><th>Target date</th><td>${esc(fmtDate(m.deadline))}</td></tr>
  </table>
`;
  for (const sec of SECTIONS) {
    body += `\n  <section class="section">\n    <h2>${esc(sec.title)}</h2>\n`;
    for (const it of sec.items) {
      const f = items[it.key] || {};
      const st = LABEL[f.status] ? f.status : 'pending';
      body += `    <div class="item">
      <div class="line"><span class="name">${esc(it.name)}</span><span class="status ${st}">${LABEL[st]}</span></div>
      ${it.subtitle ? `<div class="sub">${esc(it.subtitle)}</div>` : ''}
      <dl class="detail">
        <dt>Evidence reviewed</dt><dd>${esc(f.evidence)}</dd>${st !== 'cleared' && (f.result || '').trim() ? `
        <dt>Why it's pending</dt><dd>${richText(f.result)}</dd>` : ''}${st !== 'cleared' && (f.next_step || '').trim() ? `
        <dt>What we need</dt><dd>${richText(it.key === 'download_safeguards' ? highlightTerms(f.next_step) : f.next_step)}</dd>` : ''}
      </dl>
    </div>\n`;
    }
    body += '  </section>\n';
  }

  const open = ITEM_KEYS.filter(k => items[k] && items[k].status !== 'cleared');
  const ownerNote = report.owner_only
    ? `${PROGRAM === 'Secure Broker' ? 'Offboarding and Document Protection' : 'Offboarding, Document Protection and Broker Submissions'} were not required because the company is a solo operator. The company needs to let ${PROGRAM}™ know before giving anyone else access to merchant files. Those requirements will apply at that point.`
    : null;
  // What to send is printed inside each pending item ("What we need"); this section only says how to resubmit.
  // (Registration is checked by the reviewer, so it has no next step.)
  const todo = open.filter(k => (items[k].next_step || '').trim());
  if (todo.length) {
    body += `\n  <section class="next">\n    <h2>How to Resubmit</h2>
    <p>Each pending item is marked on your portal dashboard. Update and save each one, then click Submit under Next step. Please submit by <strong>${esc(fmtDate(m.deadline))}</strong>. Extensions are available on request.</p>\n`;
    if (ownerNote) body += `    <p style="margin-top:8pt"><strong>Ongoing obligation:</strong> ${esc(ownerNote)}</p>\n`;
    body += '  </section>\n';
  } else if (ownerNote) {
    body += `\n  <section class="next">\n    <h2>Ongoing Obligation</h2>\n    <p>${esc(ownerNote)}</p>\n  </section>\n`;
  }
  body += `\n  <p class="signoff">This summary reflects the evidence submitted through the ${PROGRAM} member portal and reviewed as of the date above. Findings describe the evidence provided and do not constitute an audit of the member's systems.</p>\n</div>`;

  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<title>Final Review Summary — ${esc(m.member_number)}</title>
<style>${css()}</style></head><body>${body}</body></html>`;
}

// PDFs are printed with a Chromium build that ships inside node_modules (@sparticuz/chromium),
// so nothing depends on downloading a browser during the build or at runtime.
async function launchBrowser() {
  const puppeteer = require('puppeteer-core');
  const chromium = require('@sparticuz/chromium').default;
  return puppeteer.launch({
    executablePath: await chromium.executablePath(),
    args: chromium.args,
    headless: true,
  });
}

async function renderPdf(html) {
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage();
    await page.setContent(html, { waitUntil: 'load' });
    return Buffer.from(await page.pdf({
      format: 'Letter',
      preferCSSPageSize: true,
      printBackground: true,
      displayHeaderFooter: true,
      headerTemplate: '<span></span>',
      footerTemplate: `<div style="width:100%;font-family:Georgia,serif;font-size:7.5pt;color:#6b6b66;padding:0 0.9in;display:flex;justify-content:space-between;">
<span>Reviewed under ${PROGRAM} Standard ${RUBRIC_VERSION}</span><span>Page <span class="pageNumber"></span> of <span class="totalPages"></span></span></div>`,
    }));
  } finally {
    await browser.close();
  }
}

module.exports = { OWNER_ONLY_KEYS, ownerOnlyItem, SECTIONS, ITEM_KEYS, REVIEW_ITEM_KEYS, ITEM_NAMES, PROGRAM, RUBRIC_VERSION, renderHtml, renderPdf, launchBrowser, overallStatus, fmtDate };
