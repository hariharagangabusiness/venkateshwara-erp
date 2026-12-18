const jwt = require('jsonwebtoken');
const { db } = require('../db');
const { oversightRoleIds } = require('../lib/roleOversight');
const { applyDelegation, actingNote } = require('../lib/hodDelegation');
const SECRET = process.env.JWT_SECRET || 'venkateshwara-erp-dev-secret';

function authRequired(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'Not authenticated' });
  try {
    const payload = jwt.verify(token, SECRET);
    const user = db.prepare(`
      SELECT u.*, r.name as role_name FROM users u
      JOIN roles r ON r.id = u.role_id
      WHERE u.id = ? AND u.is_active = 1
    `).get(payload.id);
    if (!user) return res.status(401).json({ error: 'Invalid session' });
    req.user = applyDelegation(user);
    require('../lib/settingsAudit').setActor(user);
    // A Supervisor acting as HOD delegate: every change they make is
    // attributed to them with the HOD named (approvals add their own note).
    const note = actingNote(user);
    if (note && req.method !== 'GET') {
      try {
        db.prepare(`INSERT INTO audit_log (user_id, action, details) VALUES (?, 'delegate_action', ?)`)
          .run(user.id, `${note}: ${req.method} ${req.originalUrl}`);
      } catch (e) { /* audit is best-effort; never log the user out over it */ }
    }
    next();
  } catch (e) {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
}

// Checks that the user's role has ANY of the given permission codes,
// OR that the user's role is 'Admin' (Admin bypasses all checks), OR that
// the user has been granted cross-department oversight (role_oversight) of
// another role that itself holds one of the codes - e.g. a unified
// Electrical & Service HOD picks up Service's permissions on top of their
// own without their account's actual role/department changing.
// Same check requirePermission's middleware runs, exposed as a plain
// boolean - for a route whose access depends on more than just "does this
// user hold one of these codes" (e.g. project.plan_spares, which also
// depends on which project is being acted on), so the extra condition can
// be woven into one inline check instead of the route needing a second,
// parallel permission lookup.
function hasPermission(user, ...codes) {
  if (user.role_name === 'Admin') return true;
  const roleIds = [user.role_id, ...oversightRoleIds(db, user.id)];
  const placeholders = roleIds.map(() => '?').join(',');
  const rows = db.prepare(`
    SELECT p.code FROM role_permissions rp
    JOIN permissions p ON p.id = rp.permission_id
    WHERE rp.role_id IN (${placeholders})
  `).all(...roleIds);
  const granted = new Set(rows.map(r => r.code));
  if (codes.some(c => granted.has(c))) return true;
  // One-off extra grants (mirrors extra_page_access's Department/User shape,
  // 2026-11-17) - lets Admin grant a specific permission code to one user or
  // a whole department without widening it to the entire role, the same
  // "one-off exception" intent Extra Page Access already covers for page
  // visibility.
  const extra = db.prepare(`
    SELECT permission_code FROM extra_permission_access
    WHERE user_id = ? OR (department_id IS NOT NULL AND department_id = ?)
  `).all(user.id, user.department_id || -1);
  const extraGranted = new Set(extra.map(r => r.permission_code));
  return codes.some(c => extraGranted.has(c));
}

// Sales Order money (rate, value, order value, BG / PO BG amounts, pending value). Plain permission, so Admin bypass, role grants,
// oversight and per-user extras all work; HOD delegation never changes a role so it cannot widen this.
function canViewSoAmounts(user) { return hasPermission(user, 'so.view_amounts'); }

function requirePermission(...codes) {
  return (req, res, next) => {
    if (hasPermission(req.user, ...codes)) return next();
    return res.status(403).json({ error: 'Access denied: missing permission ' + codes.join(',') });
  };
}

function requireRole(...roleNames) {
  return (req, res, next) => {
    if (req.user.role_name === 'Admin') return next();
    if (roleNames.includes(req.user.role_name)) return next();
    return res.status(403).json({ error: 'Access denied: role required ' + roleNames.join(',') });
  };
}

// Manufacturing (non-Admin) may only work on FG Dispatch Packing & Loading.
function isManufacturingDispatchOnly(user) {
  return !!user && user.role_name === 'Manufacturing';
}
const MFG_DISPATCH_ALLOWED = [
  ['GET', /^\/dispatches\/?$/], ['GET', /^\/dispatches\/\d+\/?$/],
  ['POST', /^\/dispatches\/\d+\/loading-details$/],
  ['POST', /^\/dispatches\/\d+\/step2-files\/[^/]+$/], ['DELETE', /^\/dispatches\/\d+\/step2-files\/\d+$/],
  // a truck's loading entry (the route itself refuses to remove a truck that already has logistics data)
  ['POST', /^\/dispatches\/\d+\/trucks$/], ['DELETE', /^\/dispatches\/\d+\/trucks\/\d+$/],
];
// Router-level guard for /sales: blocks every other dispatch route for a Manufacturing user.
function manufacturingDispatchGuard(req, res, next) {
  if (!isManufacturingDispatchOnly(req.user) || !/^\/dispatches(\/|$)/.test(req.path)) return next();
  if (MFG_DISPATCH_ALLOWED.some(([m, re]) => m === req.method && re.test(req.path))) return next();
  res.status(403).json({ error: 'Manufacturing users can only update Packing & Loading details' });
}
module.exports = { isManufacturingDispatchOnly, manufacturingDispatchGuard, authRequired, requirePermission, hasPermission, canViewSoAmounts, requireRole, SECRET };
