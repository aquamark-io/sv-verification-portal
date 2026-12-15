/**
 * Program requirements: the one list every page uses (member portal, admin, check-ins, renewals,
 * final review). Same file in both portals; wording that differs comes from PROGRAM.
 *
 * Each requirement is one portal section (section_key = key) and one final-review report item.
 * Members answer a few short questions and upload the evidence, then mark it done. The admin clears
 * each requirement on its own.
 *
 * Secure Vendor: the same six requirements as the broker and funder portals, worded for technology and service
 * providers (systems that store sensitive documents or data, non-management staff). No solo operators and no
 * Broker Submissions. The solo-operator code paths below stay off (PROGRAM is never 'broker' here).
 */
const PROGRAM = require('./program');

const SITE = 'https://securevendor.org';
const NAME = 'Secure Vendor';
const link = (path, text) => `<a href="${SITE}${path}" target="_blank" rel="noopener" style="color:#2563EB; text-decoration:underline;">${text}</a>`;

const OWNERS_ONLY = 'owners_only'; // older answer, before 'solo'
// Solo operators exist only in Secure Broker; Secure Vendor members are always companies with staff.
const OWNER_TEAMS = PROGRAM === 'broker' ? ['solo'] : [];
const PROVIDER_GIVEN = { key: 'email_provider', filled: true }; // shown once the email provider is named
// CRM: what we're looking for and the upload appear once the CRM is named (companies with staff, or solo operators who use one).
const CRM_NAMED = { any: [
  { all: [{ section: 'registration', key: 'team', notIn: OWNER_TEAMS }, { key: 'sor_name', filled: true }] },
  { all: [{ key: 'uses_crm', value: 'Yes' }, { key: 'sor_name', filled: true }] },
] };
// CRM name and screenshot: shown unless a solo operator told us they don't use a CRM.
const CRM_FIELDS_SHOWN = { any: [{ section: 'registration', key: 'team', notIn: OWNER_TEAMS }, { key: 'uses_crm', value: 'Yes' }] };
const OWNER_ONLY_SKIP = ['offboarding', 'download_safeguards', 'broker_submissions'];

// Document and Data Protection: whether non-management staff can download or export sensitive documents or data.
const DOC_PROTECTION = {
  key: 'download_safeguards',
  name: 'Document and Data Protection',
  title: 'Document and Data Protection',
  desc: 'Reduces the risk of sensitive documents and data leaving company systems.',
  looking: null, // shown after the question, depending on the answer
  examples: '',
  purposeNote: '<p style="margin:0; font-size:14px;">For non-management staff: view-only access to sensitive documents and data, or downloads and exports with safeguards.</p>',
  questions: [
    {
      key: 'access',
      label: 'Document and data protection (choose one)',
      type: 'select',
      options: [{ value: 'view_only', label: 'A. Downloads and exports are restricted' }, { value: 'safeguard', label: 'B. Downloads and exports are permitted' }],
    },
    { key: 'look_no', type: 'look', showWhen: { key: 'access', value: 'view_only' },
      text: 'Non-management staff cannot download or export sensitive documents or data from company systems. To confirm, provide either (1) a screenshot from a non-management user\u2019s account showing no download or export option, (2) a screenshot of role-based access settings showing downloads and exports are disabled for non-management roles, or (3) a short screen recording showing either one.' },
    { key: 'look_yes', type: 'look', showWhen: { key: 'access', value: 'safeguard' },
      text: 'Non-management staff can download or export sensitive documents or data with one of the acceptable safeguards in place. Acceptable safeguards include, but are not limited to: (1) <a href="https://www.aquamark.io/" target="_blank" rel="noopener">Watermark</a> documents to deter theft. Any provider is acceptable. (2) Virtual desktops that keep files in the company\u2019s environment. (3) Browser controls that block access to personal email and cloud storage sites, and USB storage, the most common ways employees take files. Screenshots or a short screen recording of the safeguard in place are both accepted.' },
    { key: 'protection_evidence', type: 'file', topic: 'Evidence', label: 'Your evidence.', video: true, showWhen: { key: 'access', in: ['view_only', 'safeguard'] } },
  ],
};
const BROKER_SUBMISSIONS = {
  key: 'broker_submissions',
  name: 'Broker Submissions',
  title: 'Broker Submissions',
  desc: 'Reduces the risk of merchant files leaving company systems through email.',
  looking: null, // shown after the email question, depending on the answer
  examples: '',
  purposeNote: '',
  questions: [
    { key: 'email_intake', label: 'Do you accept broker submissions by email?', type: 'select', options: ['Yes', 'No'] },
    { key: 'look_iso', type: 'look', text: 'A copy of your most recent ISO guidelines (submission instructions for brokers) confirming email is not an intake option.', showWhen: { key: 'email_intake', value: 'No' } },
    { key: 'iso_guidelines', type: 'file', topic: 'ISO guidelines', label: 'Your ISO guidelines.', showWhen: { key: 'email_intake', value: 'No' } },
    { key: 'look_email', type: 'look', text: 'Choose one: (1) automated email intake that routes submissions directly to your CRM, or (2) any of the Document Protection safeguards in the section above.', showWhen: { key: 'email_intake', value: 'Yes' } },
    { key: 'protection_evidence', type: 'file', topic: 'Evidence', label: 'Evidence of your safeguard.', showWhen: { key: 'email_intake', value: 'Yes' } },
  ],
};

const REQUIREMENTS = [
  {
    key: 'registration',
    name: 'Company',
    title: 'Company',
    desc: 'Confirms you are a registered company, not only a brand name.',
    looking: null, // Company has no 'What we're looking for'
    examples: '/program-guidelines/',
    purposeNote: '<p style="margin:0; font-size:14px;">Your company is registered with your Secretary of State and has a website.</p>',
    questions: [
      { key: 'legal_name', label: 'Legal name', type: 'text' },
      { key: 'dba', label: 'DBA(s)', type: 'text', optional: true },
      { key: 'state', label: 'State of registration', type: 'text' },
      { key: 'website', label: 'Company website', type: 'text', placeholder: 'https://' },
      ...(PROGRAM === 'broker' ? [{
        key: 'team',
        label: 'Which best describes your company?',
        type: 'select',
        options: [
          { value: 'solo', label: 'Solo operator' },
          { value: 'staff', label: 'Company with staff' },
        ],
      }] : []),
      {
        key: 'attestation',
        label: `I agree to the ${link('/terms-privacy/', 'Program Terms')} and certify that the information I provide is accurate and complete.`,
        type: 'checkbox',
      },
    ],
  },
  {
    key: 'mfa_email',
    name: 'Sign-In Protection (Email)',
    title: 'Sign-In Protection (Email)',
    desc: 'Helps prevent unauthorized access to company email.',
    looking: null, // shown once they name their email provider: see 'look_email'
    examples: '/program-guidelines/',
    purposeNote: '<p style="margin:0; font-size:14px;">Sign-in protection (MFA, SSO, an authenticator app, a passkey, a PIN, or biometrics) is on for company email.</p>',
    questions: [
      { key: 'email_provider', label: 'Which email provider do you use?', type: 'text' },
      { key: 'look_email', type: 'look', showWhen: { all: [{ section: 'registration', key: 'team', notIn: OWNER_TEAMS }, PROVIDER_GIVEN] }, text: 'A screenshot of your admin setting showing sign-in protection is enabled. Examples include: MFA, 2FA, SSO, Authenticator, Passkey, PIN, Biometrics.' },
      { key: 'look_email_solo', type: 'look', showWhen: { all: [{ section: 'registration', key: 'team', in: OWNER_TEAMS }, PROVIDER_GIVEN] },
        text: '(1) A screenshot of your admin setting showing sign-in protection is enabled. Examples include: MFA, 2FA, SSO, Authenticator, Passkey, PIN, Biometrics. (2) Solo-operator exemption: to confirm no one else has access, upload a screenshot of your email admin user list showing you\u2019re the only user.' },
      {
        key: 'mfa_email_evidence',
        type: 'file',
        topic: '1. Sign-in protection',
        label: 'A screenshot showing sign-in protection is enabled for company email.',
        labelWhen: { section: 'registration', key: 'team', in: OWNER_TEAMS },
        showWhen: PROVIDER_GIVEN,
      },
      {
        key: 'team_proof',
        type: 'file',
        topic: '2. User list',
        label: 'A screenshot of your email admin user list, with names and contact details redacted.',
        labelWhen: { section: 'registration', key: 'team', in: OWNER_TEAMS },
        showWhen: { all: [{ section: 'registration', key: 'team', in: OWNER_TEAMS }, PROVIDER_GIVEN] },
      },
    ],
  },
  {
    key: 'mfa_sor',
    name: 'Sign-In Protection (Systems)',
    title: 'Sign-In Protection (Systems)',
    desc: 'Helps prevent unauthorized access to sensitive documents and data.',
    looking: null, // shown after the questions: see the 'look' items
    examples: '/program-guidelines/',
    purposeNote: '<p style="margin:0; font-size:14px;">Sign-in protection (MFA, SSO, an authenticator app, a passkey, a PIN, or biometrics) is on for the systems that store sensitive documents or data.</p>',
    questions: [
      { key: 'uses_crm', label: 'Do you use a CRM to manage your deal flow?', type: 'select', options: ['Yes', 'No'],
        showWhen: { section: 'registration', key: 'team', in: OWNER_TEAMS } },
      { key: 'sor_name', label: 'Which system(s) store sensitive documents or data?', type: 'text', showWhen: CRM_FIELDS_SHOWN },
      { key: 'storage', label: 'Where do you store merchant documents?', type: 'select',
        options: [{ value: 'cloud', label: 'Cloud storage (Dropbox, Proton, etc.)' }, { value: 'computer', label: 'Only on my computer' }],
        showWhen: { all: [{ section: 'registration', key: 'team', in: OWNER_TEAMS }, { key: 'uses_crm', value: 'No' }] } },
      { key: 'look_crm', type: 'look', showWhen: CRM_NAMED, text: 'A screenshot of your admin setting showing sign-in protection is enabled. Examples include: MFA, 2FA, SSO, Authenticator, Passkey, PIN, Biometrics.' },
      { key: 'look_cloud', type: 'look', showWhen: { all: [{ section: 'registration', key: 'team', in: OWNER_TEAMS }, { key: 'storage', value: 'cloud' }] },
        text: 'If you use cloud storage (Dropbox, Proton, etc.), provide evidence of sign-in protection. Examples include: MFA, 2FA, SSO, Authenticator, Passkey, PIN, Biometrics.' },
      {
        key: 'mfa_sor_evidence',
        type: 'file',
        topic: 'Evidence',
        label: 'A screenshot showing sign-in protection is enabled.',
        showWhen: { any: [...CRM_NAMED.any, { all: [{ key: 'uses_crm', value: 'No' }, { key: 'storage', value: 'cloud' }] }] },
      },
    ],
  },
  {
    key: 'screen_lock',
    name: 'Screen Lock',
    title: 'Screen Lock',
    desc: 'Keeps others out of your computer when you step away.',
    looking: null, // shown after the question, for the method chosen (solo operators: device setting only)
    examples: '/program-guidelines/',
    purposeNote: '<p style="margin:0; font-size:14px;">Screens lock when unattended, through a device setting, a written policy, or a company instruction.</p>',
    questions: [
      {
        key: 'screen_lock_method',
        label: 'How is screen lock required?',
        type: 'select',
        options: ['Device setting', 'Written policy', 'Company instruction (email, chat, or similar)'],
        showWhen: { section: 'registration', key: 'team', notIn: OWNER_TEAMS },
      },
      { key: 'look_device', type: 'look', showWhen: { key: 'screen_lock_method', value: 'Device setting' },
        text: 'A screenshot of settings showing that computers lock automatically when idle.' },
      { key: 'look_policy', type: 'look', showWhen: { key: 'screen_lock_method', value: 'Written policy' },
        text: 'A copy of a policy shared with staff requiring them to lock their computers whenever they step away.' },
      { key: 'look_instruction', type: 'look', showWhen: { key: 'screen_lock_method', value: 'Company instruction (email, chat, or similar)' },
        text: 'A screenshot of an email or chat instructing staff to enable automatic screen lock on their devices.' },
      { key: 'look_solo', type: 'look', showWhen: { section: 'registration', key: 'team', in: OWNER_TEAMS },
        text: 'A screenshot of your settings showing that your computer locks automatically when idle.' },
      {
        key: 'screen_lock_evidence',
        type: 'file',
        topic: 'Evidence',
        label: 'Your evidence.',
        showWhen: { any: [{ section: 'registration', key: 'team', in: OWNER_TEAMS }, { key: 'screen_lock_method', in: ['Device setting', 'Written policy', 'Company instruction (email, chat, or similar)'] }] },
      },
    ],
  },
  {
    key: 'offboarding',
    name: 'Offboarding',
    title: 'Offboarding',
    desc: 'Ensures prompt and consistent removal when someone leaves.',
    looking: 'A written offboarding checklist that confirms you have a process in place to promptly remove access when someone leaves the company. Redact anything sensitive.',
    examples: '/program-guidelines/',
    purposeNote: '<p style="margin:0; font-size:14px;">A documented checklist for removing access promptly when someone leaves or changes roles.</p>',
    questions: [
      {
        key: 'offboarding_checklist',
        type: 'file',
        topic: 'Offboarding checklist',
        label: 'Your checklist: the steps you follow to remove access to email and company systems.',
      },
    ],
  },
  DOC_PROTECTION,
];

// Every requirement ends with an optional note to our team.
const NOTE_QUESTION = { key: 'member_note', label: 'Notes for our team', type: 'textarea', optional: true };
for (const r of REQUIREMENTS) r.questions.push(NOTE_QUESTION);

const KEYS = REQUIREMENTS.map(r => r.key);
const NAMES = Object.fromEntries(REQUIREMENTS.map(r => [r.key, r.name]));
const byKey = Object.fromEntries(REQUIREMENTS.map(r => [r.key, r]));

// Section definitions keyed by section_key, in the shape views/section.ejs expects.
const SECTION_DEFINITIONS = Object.fromEntries(REQUIREMENTS.map(r => [r.key, { title: r.title, purposeNote: r.purposeNote, questions: r.questions }]));

// rows: the member's section rows. True for a solo operator (no staff).
function isOwnerOnly(rows) {
  const reg = (rows || []).find(r => r.section_key === 'registration');
  const team = reg && reg.responses && reg.responses.team;
  return PROGRAM === 'broker' && (team === OWNERS_ONLY || OWNER_TEAMS.includes(team));
}

// A solo operator with no CRM who keeps merchant documents only on their own computer (nothing to upload).
function noCrm(rows) {
  const reg = (rows || []).find(r => r.section_key === 'registration');
  const crm = (rows || []).find(r => r.section_key === 'mfa_sor');
  return !!(PROGRAM === 'broker' && reg && reg.responses && reg.responses.team === 'solo' && crm && crm.responses && crm.responses.uses_crm === 'No' && crm.responses.storage === 'computer');
}

const notRequired = (key, rows) => isOwnerOnly(rows) && OWNER_ONLY_SKIP.includes(key);

// Why a requirement doesn't apply, in the member's words.
const notRequiredReason = () => 'you told us you\'re a solo operator';

// Answers other requirements' questions depend on, from the member's section rows.
const contextFrom = rows => ({ registration: (((rows || []).find(r => r.section_key === 'registration')) || {}).responses || {} });

// Is a question shown, given the answers so far? (Same rules as the member page.)
// One showWhen condition. ctx: the member's other answers by section, e.g. { registration: {...} }.
function condition(w, responses, ctx) {
  if (w.any) return w.any.some(c => condition(c, responses, ctx));
  if (w.all) return w.all.every(c => condition(c, responses, ctx));
  const v = w.section ? ((ctx[w.section] || {})[w.key]) : responses[w.key];
  if (w.filled) return String(v == null ? '' : v).trim() !== '';
  if (w.notIn !== undefined) return !w.notIn.includes(v);
  if (w.notValue !== undefined) return v !== w.notValue;
  if (w.value !== undefined) return v === w.value;
  if (w.includes !== undefined) return Array.isArray(v) ? v.includes(w.includes) : v === w.includes;
  if (w.in !== undefined) return w.in.includes(v);
  return true;
}

// Is a question shown, given the answers so far? (Same rules as the member page.)
const shown = (q, responses, ctx = {}) => !q.showWhen || condition(q.showWhen, responses, ctx);

const ANSWERABLE = ['text', 'select', 'textarea', 'checkbox', 'multi_select', 'file'];

// True when every shown, required question has an answer and every shown file question has a file.
function isComplete(key, responses = {}, uploads = [], ctx = {}) {
  const def = byKey[key];
  if (!def) return false;
  return def.questions.every(q => {
    if (!ANSWERABLE.includes(q.type) || q.optional || !shown(q, responses, ctx)) return true;
    if (q.type === 'file') return uploads.some(u => u.field_key === q.key && u.section_key === key);
    const v = responses[q.key];
    if (q.type === 'checkbox') return v === 'Yes';
    return Array.isArray(v) ? v.length > 0 : String(v == null ? '' : v).trim() !== '';
  });
}

// Has the member started this requirement (any answer or file)?
function started(key, responses = {}, uploads = []) {
  return uploads.some(u => u.section_key === key) || Object.entries(responses).some(([k, v]) => k !== 'attestation' && (Array.isArray(v) ? v.length : String(v == null ? '' : v).trim()));
}

// [{ key, name, state, cleared_at }] for every requirement.
// state: 'cleared' (admin cleared) | 'done' (member marked done, waiting) | 'open' | 'na' (not required).
function progress(rows) {
  const by = Object.fromEntries((rows || []).map(r => [r.section_key, r]));
  return REQUIREMENTS.map(r => {
    const row = by[r.key];
    const state = notRequired(r.key, rows) ? 'na'
      : row && row.cleared_at ? 'cleared'
        : row && row.status === 'complete' ? 'done' : 'open';
    return { key: r.key, name: r.name, state, cleared_at: row ? row.cleared_at : null };
  });
}

module.exports = {
  PROGRAM, NAME, SITE, REQUIREMENTS, KEYS, NAMES, SECTION_DEFINITIONS, OWNERS_ONLY, OWNER_ONLY_SKIP,
  byKey, isOwnerOnly, noCrm, notRequired, notRequiredReason, contextFrom, progress, shown, isComplete, started,
};
