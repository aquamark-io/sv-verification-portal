/**
 * Certificate of Deletion: a signed PDF confirming a member's uploaded evidence was deleted. Made by the
 * admin Delete evidence action (routes/admin-members.js) and added to the member's All Uploads, so the
 * member has written proof. Signed by the Program Director. Same file in every portal.
 */
const fs = require('fs');
const path = require('path');
const supabase = require('./supabase');
const requirements = require('./requirements');
const report = require('./review/report');
const { UPLOAD_BUCKET } = require('./review/rounds');

const P = UPLOAD_BUCKET.split('-')[0];
const NAME = requirements.NAME;
const SIGNER = { name: 'Christina Duncan', title: 'Managing Member', company: 'Duncan Consulting LLC (dba Aquamark)' };
const SIGNATURE = path.join(__dirname, 'assets', 'signature-christina-duncan.png');

const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fmt = d => (d ? report.fmtDate(d) : '');

// items: [{ name, section, uploaded_at }]; deletedAt: ISO time of the deletion.
function html(user, items, deletedAt) {
  const sig = fs.readFileSync(SIGNATURE).toString('base64');
  const rows = items.map(i => `<tr><td>${esc(i.name)}</td><td>${esc(requirements.NAMES[i.section] || i.section || '')}</td><td>${esc(fmt(i.uploaded_at))}</td></tr>`).join('');
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
@page { size: Letter; margin: 0.9in 0.9in 0.8in; }
body { font-family: Helvetica, Arial, sans-serif; font-size: 10.5pt; line-height: 1.5; color: #222; margin: 0; }
.eyebrow { font-size: 8.5pt; letter-spacing: .12em; text-transform: uppercase; color: #666; margin: 0 0 6px; }
h1 { font-size: 22pt; font-weight: 600; margin: 0 0 18px; }
.meta { display: flex; gap: 40px; margin: 0 0 20px; padding: 12px 0; border-top: 1px solid #ccc; border-bottom: 1px solid #ccc; }
.meta div span { display: block; font-size: 8.5pt; color: #666; }
.meta div strong { font-weight: 600; }
h2 { font-size: 11.5pt; font-weight: 600; margin: 22px 0 6px; }
p { margin: 0 0 10px; }
table { width: 100%; border-collapse: collapse; margin: 6px 0 4px; font-size: 9.5pt; }
th, td { border: 1px solid #ccc; padding: 5px 8px; text-align: left; vertical-align: top; word-break: break-word; }
th { background: #f2f2f2; font-weight: 600; }
.sig { margin-top: 34px; break-inside: avoid; }
.sig img { height: 54px; display: block; margin: 0 0 2px -4px; }
.line { border-top: 1px solid #333; width: 300px; padding-top: 5px; }
.small { font-size: 9pt; color: #555; }
</style></head><body>
<p class="eyebrow">${esc(NAME)}&trade; Certification Program</p>
<h1>Certificate of Deletion</h1>
<div class="meta">
  <div><span>Member</span><strong>${esc(user.company_name)}</strong></div>
  <div><span>Member ID</span><strong>${esc(user.member_number)}</strong></div>
  <div><span>Date of deletion</span><strong>${esc(fmt(deletedAt))}</strong></div>
</div>
<p>This certifies that on <strong>${esc(fmt(deletedAt))}</strong>, Duncan Consulting LLC (dba Aquamark), Program Operator of the ${esc(NAME)}&trade; certification program, permanently deleted the original verification materials ${esc(user.company_name)} uploaded to the ${esc(NAME)}&trade; member portal. The files were deleted from active storage and their records were removed from the portal.</p>
<h2>Materials deleted (${items.length})</h2>
<table><tr><th style="width:48%">File or link</th><th>Requirement</th><th style="width:22%">Uploaded</th></tr>${rows}</table>
<h2>Retained</h2>
<p>Certification records and the final review report, the member&rsquo;s written responses in the portal, and program correspondence. These contain no original evidence files.</p>
<h2>Backups</h2>
<p>Copies held in automated database backups are not accessed and are removed automatically under the hosting provider&rsquo;s standard backup retention schedule.</p>
<div class="sig">
  <img src="data:image/png;base64,${sig}" alt="">
  <div class="line"><strong>${esc(SIGNER.name)}</strong>, ${esc(SIGNER.title)}<br><span class="small">${esc(SIGNER.company)}</span></div>
</div>
</body></html>`;
}

async function renderPdf(htmlDoc) {
  const browser = await report.launchBrowser();
  try {
    const page = await browser.newPage();
    await page.setContent(htmlDoc, { waitUntil: 'load' });
    return Buffer.from(await page.pdf({ format: 'Letter', preferCSSPageSize: true, printBackground: true }));
  } finally { await browser.close(); }
}

// Makes the certificate and adds it to the member's All Uploads. Returns the upload's file name.
async function issue(user, items, deletedAt) {
  const pdf = await renderPdf(html(user, items, deletedAt));
  const day = new Date(deletedAt).toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' });
  const fileName = `Certificate of Deletion ${day}.pdf`;
  const filePath = `${user.id}/final-review/${Date.now()}_Certificate_of_Deletion_${day}.pdf`;
  const { error: upErr } = await supabase.storage.from(UPLOAD_BUCKET).upload(filePath, pdf, { contentType: 'application/pdf', upsert: false });
  if (upErr) throw new Error(upErr.message);
  const { error } = await supabase.from(`${P}_uploads`).insert({
    user_id: user.id, section_key: 'final_review', field_key: 'deletion_certificate',
    file_name: fileName, file_path: filePath, file_size: pdf.length, mime_type: 'application/pdf',
  });
  if (error) throw new Error(error.message);
  return fileName;
}

module.exports = { issue, html };
