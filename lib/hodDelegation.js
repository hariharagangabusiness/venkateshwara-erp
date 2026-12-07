const { db } = require('../db');

// HOD out-of-office delegation. Who is delegating to whom TODAY lives in ONE
// place, the `active_hod_delegations` view (db/index.js): manual
// hod_delegations rows whose date range covers today, plus an HOD's
// default_delegate_id while an Approved leave_request of theirs covers today.
// Only an active Supervisor of the HOD's current department counts, so a
// stale row goes inert on its own and nothing has to run on a schedule.

// SQL condition "this user is an HOD, or is acting for one today".
// Use for HOD recipient lists (digests, reminders); single-owner lookups
// (LIMIT 1) keep the real HOD.
const EFFECTIVE_HOD_SQL = (alias = 'u') =>
  `(${alias}.is_hod = 1 OR ${alias}.id IN (SELECT delegate_user_id FROM active_hod_delegations))`;

// One row per HOD/delegate pair even when a manual delegation and an approved
// leave overlap: 'leave' wins as the source, the later end date wins (NULL = open).
const PAIRS = `
  SELECT hod_user_id, delegate_user_id, MIN(source) AS source,
    NULLIF(MAX(COALESCE(NULLIF(to_date, ''), '9999-12-31')), '9999-12-31') AS to_date
  FROM active_hod_delegations GROUP BY hod_user_id, delegate_user_id`;

// HODs this user is covering today: [{ hod_user_id, hod_name, source, to_date }]
function actingFor(userId) {
  return db.prepare(`
    SELECT a.hod_user_id, h.full_name AS hod_name, a.source, a.to_date
    FROM (${PAIRS}) a JOIN users h ON h.id = a.hod_user_id
    WHERE a.delegate_user_id = ? ORDER BY h.full_name
  `).all(userId);
}

// Today's delegates of one HOD: [{ id, full_name, email, source, to_date }]
function delegatesOf(hodUserId) {
  return db.prepare(`
    SELECT d.id, d.full_name, d.email, a.source, a.to_date
    FROM (${PAIRS}) a JOIN users d ON d.id = a.delegate_user_id
    WHERE a.hod_user_id = ? ORDER BY d.id
  `).all(hodUserId);
}

// Called once per authenticated request: an acting delegate is an HOD for
// every req.user.is_hod check. is_hod_own keeps their real flag.
function applyDelegation(user) {
  user.is_hod_own = user.is_hod;
  user.acting_for = actingFor(user.id);
  if (user.acting_for.length) user.is_hod = 1;
  return user;
}

const effectiveIsHod = user => !!(user && (user.is_hod || (user.acting_for && user.acting_for.length)));
const actingNote = user => user && user.acting_for && user.acting_for.length
  ? 'Acting as delegate for ' + user.acting_for.map(a => a.hod_name).join(', ')
  : null;

module.exports = { EFFECTIVE_HOD_SQL, actingFor, delegatesOf, applyDelegation, effectiveIsHod, actingNote };
