/**
 * Branded HTML layout for member emails (same file in both portals).
 * Same look as the certified congratulations email: light gray page, white card,
 * Inter, program color on the top bar and buttons. Always send a TextBody too.
 *
 *   const { layout, p, list, button, details, signoff, esc } = require('./email-layout')('broker');
 */
const BRANDS = {
  broker: {
    name: 'Secure Broker',
    color: '#1E6B44',
    portal: 'https://portal.securebroker.org',
    logo: 'https://portal.securebroker.org/email-logo.png',
  },
  vendor: {
    name: 'Secure Vendor',
    color: '#8B54C9',
    portal: 'https://portal.securevendor.org',
    logo: 'https://portal.securevendor.org/email-logo.png',
  },
  funder: {
    name: 'Secure Funder',
    color: '#1F3A5F',
    portal: 'https://portal.securefunder.org',
    logo: 'https://portal.securefunder.org/email-logo.png',
  },
};

const FONT = "'Inter', -apple-system, 'Segoe UI', Helvetica, Arial, sans-serif";
const INK = '#1F2937';
const BODY = '#4A5568';
const MUTED = '#6B7686';
const LINE = '#E5E9EF';

const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function brandFor(program) {
  if (BRANDS[program]) return BRANDS[program];
  const hit = Object.values(BRANDS).find(b => b.name === program);
  if (!hit) throw new Error(`Unknown program: ${program}`);
  return hit;
}

module.exports = function emailLayout(program) {
  const b = brandFor(program);

  // Inline HTML (already escaped by the caller) in a paragraph.
  const p = html => `<p style="margin:0 0 16px; font-family:${FONT}; font-size:15px; line-height:24px; color:${BODY};">${html}</p>`;

  const list = (items, { ordered = false } = {}) => {
    const tag = ordered ? 'ol' : 'ul';
    return `<${tag} style="margin:0 0 16px; padding-left:22px; font-family:${FONT}; font-size:15px; line-height:24px; color:${BODY};">${
      items.map((t, i) => `<li style="margin:0 0 ${i < items.length - 1 ? 6 : 0}px;">${t}</li>`).join('')}</${tag}>`;
  };

  const button = (href, label) => `<table role="presentation" cellpadding="0" cellspacing="0" border="0" class="sm-cta-table" style="margin:8px 0 24px;"><tr>
  <td align="center" bgcolor="${b.color}" style="background-color:${b.color}; border-radius:6px;" class="sm-cta-btn">
    <a href="${esc(href)}" target="_blank" style="display:inline-block; padding:13px 26px; font-family:${FONT}; font-size:14px; font-weight:600; letter-spacing:0.02em; color:#FFFFFF; text-decoration:none; border-radius:6px;">${esc(label)}</a>
  </td></tr></table>`;

  // Label/value rows in a plain bordered box, e.g. portal login details. rows: [[label, valueHtml], ...]
  const details = (rows, title) => `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 20px; border:1px solid ${LINE}; border-collapse:separate;">
  ${title ? `<tr><td colspan="2" style="padding:14px 18px 6px; font-family:${FONT}; font-size:12px; font-weight:600; letter-spacing:0.06em; text-transform:uppercase; color:${MUTED};">${esc(title)}</td></tr>` : ''}
  ${rows.map(([k, v], i) => {
    const top = i === 0 ? (title ? 6 : 14) : 8;
    const bottom = i === rows.length - 1 ? 14 : 8;
    const rule = i > 0 ? `border-top:1px solid ${LINE};` : '';
    return `<tr>
    <td style="padding:${top}px 40px ${bottom}px 18px; ${rule} font-family:${FONT}; font-size:14px; line-height:20px; color:${MUTED}; white-space:nowrap; vertical-align:top; width:1%;">${esc(k)}</td>
    <td style="padding:${top}px 18px ${bottom}px 0; ${rule} font-family:${FONT}; font-size:14px; line-height:20px; color:${INK}; word-break:break-word;">${v}</td>
  </tr>`;
  }).join('')}
</table>`;

  const signoff = lines => `<p style="margin:24px 0 0; font-family:${FONT}; font-size:15px; line-height:24px; color:${INK};">${lines.map(esc).join('<br>')}</p>`;

  const layout = ({ preheader, heading, bodyHtml }) => `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(heading || b.name)}</title>
<style type="text/css">
  @media only screen and (max-width: 480px) {
    .sm-px { padding-left: 24px !important; padding-right: 24px !important; }
    .sm-title { font-size: 21px !important; line-height: 28px !important; }
    .sm-cta-table { width: 100% !important; }
    .sm-cta-btn a { display: block !important; text-align: center !important; }
  }
</style></head>
<body style="margin:0; padding:0; background-color:#EEF1F5; -webkit-text-size-adjust:100%;">
  <div style="display:none; max-height:0; overflow:hidden; mso-hide:all;">${esc(preheader || '')}</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#EEF1F5;">
    <tr><td align="center" style="padding:32px 12px;">
      <table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%; max-width:600px; background-color:#FFFFFF; border-top:4px solid ${b.color};">
        <tr><td class="sm-px" style="padding:28px 48px 0 48px;">
          <table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
            <td style="vertical-align:middle; padding-right:10px;"><img src="${b.logo}" width="26" height="26" alt="" style="display:block; width:26px; height:26px; border:0;"></td>
            <td style="vertical-align:middle; font-family:${FONT}; font-size:17px; font-weight:700; color:${INK};">${esc(b.name)}<sup style="font-size:10px; font-weight:600;">&trade;</sup></td>
          </tr></table>
        </td></tr>
        ${heading ? `<tr><td class="sm-px" style="padding:28px 48px 0 48px;">
          <h1 class="sm-title" style="margin:0; font-family:${FONT}; font-size:23px; line-height:31px; font-weight:700; color:${INK}; letter-spacing:-0.01em;">${esc(heading)}</h1>
        </td></tr>` : ''}
        <tr><td class="sm-px" style="padding:20px 48px 36px 48px;">
          ${bodyHtml}
        </td></tr>
        <tr><td class="sm-px" style="padding:18px 48px 24px 48px; border-top:1px solid ${LINE}; font-family:${FONT}; font-size:12px; line-height:18px; color:${MUTED};">
          ${esc(b.name)}&trade;${b.footer || ' Verification Portal'} &middot; <a href="${b.portal}${b.footer == null ? '/login' : '/'}" style="color:${MUTED}; text-decoration:underline;">${esc(b.portal.replace(/^https:\/\//, ''))}</a>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body></html>`;

  return { brand: b, layout, p, list, button, details, signoff, esc };
};

module.exports.esc = esc;
module.exports.brandFor = brandFor;
