/**
 * Admin audit log (table portal_admin_audit): which admin did what, to what, when, from which IP.
 * Same file in both portals. Append-only: the database rejects every change and delete.
 * Throws if the entry can't be saved, so an admin action never goes unrecorded silently.
 */
const supabase = require('./supabase');
const PROGRAM = require('./program');

const ACTIONS = {
  admin_login: 'Signed in',
  admin_login_failed: 'Wrong sign-in code',
  admin_logout: 'Signed out',
  admin_added: 'Admin added',
  admin_disabled: 'Admin disabled',
  admin_enabled: 'Admin re-enabled',
  admin_renamed: 'Admin renamed',
  setting_changed: 'Setting changed',
  test_email_sent: 'Test email sent',
  requirement_cleared: 'Requirement cleared',
  requirement_uncleared: 'Requirement un-cleared',
  requirement_notes_saved: 'Requirement notes saved',
  review_opened: 'Review round opened',
  review_saved: 'Review saved',
  review_finalized: 'Review finalized',
  review_reopened: 'Review reopened',
  review_deleted: 'Review deleted',
  review_sent: 'Review sent to member',
  review_email_resent: 'Review email resent',
  review_refreshed: 'Sent review PDF refreshed',
  file_opened: 'Member file opened',
  extension_granted: 'Extension granted',
  badges_backfilled: 'Badges added to certified members',
  membership_closed: 'Membership closed',
  membership_reopened: 'Membership reopened',
  evidence_deleted: 'Evidence deleted',
  checkins_paused: 'Check-ins paused',
  checkins_resumed: 'Check-ins resumed',
  member_took_extension: 'Member took their 90-day extension',
  member_left: 'Member left the program',
  relaunch_test_sent: 'Relaunch test email sent',
  relaunch_sent: 'Relaunch invitations sent',
};

async function logAdmin(req, action, { targetType = null, targetId = null, targetLabel = null, detail = {} } = {}, adminOverride) {
  const admin = adminOverride || req.admin;
  if (!admin) throw new Error('Audit log: no admin');
  const { error } = await supabase.from('portal_admin_audit').insert({
    program: PROGRAM,
    admin_id: admin.id || null,
    admin_name: admin.name,
    admin_email: admin.email || null,
    action,
    target_type: targetType,
    target_id: targetId == null ? null : String(targetId),
    target_label: targetLabel,
    detail,
    ip: req.ip || null,
  });
  if (error) throw new Error(`Audit log (${action}): ${error.message}`);
}

module.exports = { logAdmin, ACTIONS };
