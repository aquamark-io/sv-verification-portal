
@font-face { font-family: "Report Serif"; font-weight: 400; font-style: normal; src: url(data:font/woff2;base64,${F400}) format("woff2"); }
@font-face { font-family: "Report Serif"; font-weight: 400; font-style: italic; src: url(data:font/woff2;base64,${F400I}) format("woff2"); }
@font-face { font-family: "Report Serif"; font-weight: 600; font-style: normal; src: url(data:font/woff2;base64,${F600}) format("woff2"); }

:root {
  --ink: #1d1d1b;
  --muted: #6b6b66;
  --rule: #d6d5d0;
  --rule-strong: #1d1d1b;
  --cleared-bg: #e3f1e6; --cleared-ink: #1e6b34;
  --pending-bg: #f9e3e1; --pending-ink: #a3302a;
  --flagged-bg: #fbeed3; --flagged-ink: #8a5a00;
}
@page { size: Letter; margin: 0.85in 0.9in 0.9in 0.9in; }
* { box-sizing: border-box; }
html, body { margin: 0; background: #fff; }
body {
  font-family: "Report Serif", Georgia, "Times New Roman", serif;
  color: var(--ink);
  font-size: 10.5pt;
  line-height: 1.45;
  -webkit-print-color-adjust: exact; print-color-adjust: exact;
}
.page { max-width: 6.7in; margin: 0 auto; }

/* Masthead */
.masthead { padding-bottom: 14pt; border-bottom: 1.25pt solid var(--rule-strong); }
.masthead h1 { font-size: 17pt; font-weight: 600; margin: 0; letter-spacing: -0.005em; line-height: 1.2; }
.masthead .subtitle { font-size: 12pt; color: var(--muted); margin-top: 2pt; }

/* Summary */
.summary { width: 100%; border-collapse: collapse; margin-top: 4pt; }
.summary th, .summary td { text-align: left; vertical-align: top; padding: 5.5pt 0; border-bottom: 0.5pt solid var(--rule); font-weight: 400; }
.summary th { width: 1.0in; color: var(--muted); }
.summary td { padding-right: 14pt; }
.summary td.strong { font-weight: 600; }
.summary .highlight { background: #fbf5d6; padding: 2pt 7pt; margin-left: -7pt; }
.summary tr:last-child th, .summary tr:last-child td { border-bottom: 1.25pt solid var(--rule-strong); }

/* Sections */
.section { margin-top: 30pt; }
.section h2, .section .desc { break-after: avoid; }
.section h2 { font-size: 11.5pt; font-weight: 600; margin: 0 0 10pt; }
.section .desc { color: var(--muted); margin: 2pt 0 10pt; }

.item { border-top: 0.5pt solid var(--rule); padding: 10pt 0 12pt; break-inside: avoid; }
.section .item:last-of-type { border-bottom: 0.5pt solid var(--rule); }
.item .line { display: flex; justify-content: space-between; align-items: baseline; gap: 12pt; }
.item .name { flex: 1; }
.status {
  flex: none; text-align: center;
  font-size: 9pt; padding: 2pt 8pt; border-radius: 4pt;
}
.status.cleared { background: var(--cleared-bg); color: var(--cleared-ink); }
.status.pending { background: var(--pending-bg); color: var(--pending-ink); }
.status.flagged { background: var(--flagged-bg); color: var(--flagged-ink); }
.item .line .name { font-weight: 600; }
.item .sub { color: var(--muted); font-size: 9.5pt; margin-top: 2pt; }
.detail { display: grid; grid-template-columns: 1.3in 1fr; column-gap: 10pt; row-gap: 7pt; margin: 8pt 0.9in 3pt 0; font-size: 9.5pt; line-height: 1.5; }
.detail dt { color: var(--muted); }
.detail dd { margin: 0; color: #2e2e2b; }
.detail dd p { margin: 0 0 5pt; }
.detail dd ol.opts { margin: 2pt 0 0; padding-left: 14pt; }
.detail dd ol.opts li { margin-bottom: 5pt; }
.detail dd a { color: #2563eb; text-decoration: none; }
.detail dd mark { background: #fbf5d6; color: inherit; font-weight: 600; padding: 0 1pt; }

/* Next steps */
.next { margin-top: 34pt; padding-top: 10pt; border-top: 1.25pt solid var(--rule-strong); break-inside: avoid; }
.next h2 { font-size: 11.5pt; font-weight: 600; margin: 0 0 4pt; }
.next p { margin: 0 0 6pt; max-width: 5.6in; }
.next ul { margin: 4pt 0 0; padding-left: 14pt; max-width: 5.6in; }
.next li { margin-bottom: 8pt; }

.signoff { margin-top: 26pt; color: var(--muted); font-size: 9.5pt; max-width: 5.6in; }
