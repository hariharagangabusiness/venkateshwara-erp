const express = require('express');
const { db } = require('../db');
const { authRequired, requireRole } = require('../middleware/auth');
const { PAGE_CATALOG, ALL_PAGE_IDS } = require('../lib/pageCatalog');
const { PERMISSION_CATALOG, ALL_PERMISSION_CODES } = require('../lib/permissionCatalog');
const { getEmailTemplateCatalog, setEmailTemplate, resetEmailTemplate } = require('../lib/emailTemplates');
const router = express.Router();
router.use(authRequired);
const { auditRoutes } = require('../lib/settingsAudit');
const roleName = (id) => (db.prepare('SELECT name FROM roles WHERE id = ?').get(id) || {}).name || ('role ' + id);
const userName = (id) => (db.prepare('SELECT full_name FROM users WHERE id = ?').get(id) || {}).full_name || ('user ' + id);
const SEC = 'User Access';
const permLabel = Object.fromEntries(PERMISSION_CATALOG.flatMap(g => g.items.map(i => [i.code, i.label])));
const pageLabel = Object.fromEntries(PAGE_CATALOG.flatMap(g => g.items.map(i => [i.id, i.label])));
const pl = (id) => pageLabel[id] || id;
const permText = (c) => permLabel[c] ? `${permLabel[c]} (${c})` : c;
const deptName = (id) => (db.prepare('SELECT name FROM departments WHERE id = ?').get(id) || {}).name || 'a department';
router.use(auditRoutes([
  { re: /^\/access\/user\/(\d+)$/, section: SEC, key: m => 'User: ' + userName(m[1]) + ' (page overrides)',
    snap: m => db.prepare('SELECT page_id, access FROM user_page_overrides WHERE user_id = ?').all(m[1]).map(r => pl(r.page_id) + ' (' + r.access + ')') },
  { re: /^\/access\/(\d+)$/, section: SEC, key: m => 'Role: ' + roleName(m[1]) + ' (page access)',
    snap: m => db.prepare('SELECT page_id FROM role_page_access WHERE role_id = ?').all(m[1]).map(r => pl(r.page_id)) },
  { re: /^\/permissions\/(\d+)$/, section: SEC, key: m => 'Role: ' + roleName(m[1]) + ' (permissions)',
    snap: m => db.prepare('SELECT p.code FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id WHERE rp.role_id = ?').all(m[1]).map(r => permText(r.code)) },
  { re: /^\/extra-access/, section: SEC, key: () => 'Extra page access grants',
    snap: () => db.prepare('SELECT e.page_id, e.scope, e.department_id, u.full_name un FROM extra_page_access e LEFT JOIN users u ON u.id = e.user_id').all().map(r => `${pl(r.page_id)} -> ${r.un || (r.department_id ? deptName(r.department_id) + ' dept' : r.scope)}`) },
  { re: /^\/extra-permission-access/, section: SEC, key: () => 'Extra permission grants',
    snap: () => db.prepare('SELECT e.permission_code, e.scope, e.department_id, u.full_name un FROM extra_permission_access e LEFT JOIN users u ON u.id = e.user_id').all().map(r => `${permText(r.permission_code)} -> ${r.un || (r.department_id ? deptName(r.department_id) + ' dept' : r.scope)}`) },
  { re: /^\/role-oversight/, section: 'Roles', key: () => 'Cross-department oversight',
    snap: () => db.prepare('SELECT ro.user_id, ro.oversees_role_id FROM role_oversight ro').all().map(r => `${userName(r.user_id)} oversees ${roleName(r.oversees_role_id)}`) },
  { re: /^\/approval-matrix\/(\d+)$/, section: 'Approval Matrix', key: m => 'Chain: ' + ((db.prepare('SELECT * FROM approval_chains WHERE id = ?').get(m[1]) || {}).name || ('#' + m[1])),
    snap: m => db.prepare('SELECT s.step_order, r.name rn, s.min_amount, s.requires_supervisor, s.requires_team_supervisor, s.approver_type FROM approval_chain_steps s LEFT JOIN roles r ON r.id = s.approver_role_id WHERE s.chain_id = ? ORDER BY s.step_order').all(m[1])
      .map(s => `step ${s.step_order}: ${s.approver_type === 'role' ? s.rn : s.approver_type}${s.requires_supervisor ? ' (HOD)' : s.requires_team_supervisor ? ' (Supervisor)' : ''}${s.min_amount ? ' min ' + s.min_amount : ''}`) },
]));

// Email Template Customizer (2026-10-19) - see lib/emailTemplates.js for
// the DEFAULT_TEMPLATES/fallback shape. GET is open to any authenticated
// user (read-only, same convention as /page-catalog above); only the save
// is Admin-gated.
router.get('/email-templates', (req, res) => res.json(getEmailTemplateCatalog()));
router.put('/email-templates/:key', requireRole('Admin'), (req, res) => {
  try {
    setEmailTemplate(req.params.key, req.body.subject, req.body.body, req.user.id);
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});
// Removes a saved customization outright - the catalog then falls back to
// DEFAULT_TEMPLATES again (getEmailTemplateCatalog()'s own "no row = built-in
// text" behavior), so this is a genuine "restore the original wording"
// action, not just clearing the textarea for the Admin to retype by hand.
router.delete('/email-templates/:key', requireRole('Admin'), (req, res) => {
  try {
    resetEmailTemplate(req.params.key);
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

router.get('/page-catalog', (req, res) => res.json(PAGE_CATALOG));

// Full matrix for the User Access screen: every role x whether each page is
// explicitly configured for it and, if so, which pages are checked.
router.get('/access', requireRole('Admin'), (req, res) => {
  const roles = db.prepare('SELECT id, name FROM roles ORDER BY name').all();
  const configured = new Set(db.prepare('SELECT role_id FROM role_access_configured').all().map(r => r.role_id));
  const rows = db.prepare('SELECT role_id, page_id FROM role_page_access').all();
  const byRole = {};
  rows.forEach(r => { (byRole[r.role_id] = byRole[r.role_id] || []).push(r.page_id); });
  res.json({
    pageCatalog: PAGE_CATALOG,
    roles: roles.map(r => ({
      id: r.id, name: r.name,
      configured: configured.has(r.id),
      allowedPages: byRole[r.id] || null, // null = unrestricted (sees everything)
    })),
  });
});

// Replace one role's allowed page list. Passing an empty array explicitly
// locks that role out of every page (still overridable per-page by editing
// again) - that's different from never having configured it at all.
router.put('/access/:roleId', requireRole('Admin'), (req, res) => {
  const roleId = Number(req.params.roleId);
  const role = db.prepare('SELECT * FROM roles WHERE id = ?').get(roleId);
  if (!role) return res.status(404).json({ error: 'Role not found' });
  if (role.name === 'Admin') return res.status(400).json({ error: "Admin's access can't be restricted." });
  const pageIds = Array.isArray(req.body.page_ids) ? req.body.page_ids : [];
  const validIds = new Set(ALL_PAGE_IDS);
  const tx = db.transaction(() => {
    db.prepare('DELETE FROM role_page_access WHERE role_id = ?').run(roleId);
    const insert = db.prepare('INSERT INTO role_page_access (role_id, page_id) VALUES (?, ?)');
    pageIds.filter(id => validIds.has(id)).forEach(id => insert.run(roleId, id));
    db.prepare('INSERT OR IGNORE INTO role_access_configured (role_id) VALUES (?)').run(roleId);
  });
  tx();
  res.json({ ok: true });
});

// Reset a role back to "unrestricted" (removes explicit configuration).
router.delete('/access/:roleId', requireRole('Admin'), (req, res) => {
  const roleId = Number(req.params.roleId);
  const tx = db.transaction(() => {
    db.prepare('DELETE FROM role_page_access WHERE role_id = ?').run(roleId);
    db.prepare('DELETE FROM role_access_configured WHERE role_id = ?').run(roleId);
  });
  tx();
  res.json({ ok: true });
});

// ---- Per-user page access ----
// The role matrix above (plus Extra Page Access below) is additive only -
// there's no way to take one page away from one specific person short of
// reconfiguring their whole role. This gives an Admin a single per-person
// screen instead: pick a user, see exactly what they can see today (their
// role's baseline plus any Extra Page Access), and grant or revoke
// individual pages on top of that - see user_page_overrides and
// lib/pageAccess.js's computeAllowedPages() for how it's merged.
router.get('/access/user/:userId', requireRole('Admin'), (req, res) => {
  const user = db.prepare(`
    SELECT u.id, u.full_name, u.department_id, u.role_id, r.name as role_name, d.name as department_name
    FROM users u JOIN roles r ON r.id = u.role_id LEFT JOIN departments d ON d.id = u.department_id
    WHERE u.id = ?
  `).get(req.params.userId);
  if (!user) return res.status(404).json({ error: 'User not found' });
  if (user.role_name === 'Admin') return res.status(400).json({ error: "Admin's access can't be restricted." });
  const configured = db.prepare('SELECT 1 FROM role_access_configured WHERE role_id = ?').get(user.role_id);
  let baselinePages = null;
  if (configured) {
    const rows = db.prepare('SELECT page_id FROM role_page_access WHERE role_id = ?').all(user.role_id);
    const pages = new Set(rows.map(r => r.page_id));
    const extra = db.prepare(`
      SELECT page_id FROM extra_page_access WHERE user_id = ? OR (department_id IS NOT NULL AND department_id = ?)
    `).all(user.id, user.department_id || -1);
    extra.forEach(r => pages.add(r.page_id));
    baselinePages = Array.from(pages);
  }
  const overrides = {};
  db.prepare('SELECT page_id, access FROM user_page_overrides WHERE user_id = ?').all(user.id)
    .forEach(r => { overrides[r.page_id] = r.access; });
  res.json({
    pageCatalog: PAGE_CATALOG,
    user: { id: user.id, full_name: user.full_name, role_name: user.role_name, department_name: user.department_name },
    roleConfigured: !!configured,
    baselinePages, // null = role is unrestricted (baseline is every page)
    overrides,     // { [page_id]: 'granted' | 'revoked' }, on top of baselinePages
  });
});

// Full replace of one user's overrides (mirrors PUT /access/:roleId's
// full-replace style). An empty object clears every override, resetting the
// user back to exactly their role's default.
router.put('/access/user/:userId', requireRole('Admin'), (req, res) => {
  const user = db.prepare(`
    SELECT u.id, r.name as role_name FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = ?
  `).get(req.params.userId);
  if (!user) return res.status(404).json({ error: 'User not found' });
  if (user.role_name === 'Admin') return res.status(400).json({ error: "Admin's access can't be restricted." });
  const overrides = req.body.overrides && typeof req.body.overrides === 'object' ? req.body.overrides : {};
  const validIds = new Set(ALL_PAGE_IDS);
  const tx = db.transaction(() => {
    db.prepare('DELETE FROM user_page_overrides WHERE user_id = ?').run(user.id);
    const insert = db.prepare('INSERT INTO user_page_overrides (user_id, page_id, access, granted_by) VALUES (?,?,?,?)');
    for (const [pageId, access] of Object.entries(overrides)) {
      if (!validIds.has(pageId) || !['granted', 'revoked'].includes(access)) continue;
      insert.run(user.id, pageId, access, req.user.id);
    }
  });
  tx();
  res.json({ ok: true });
});

// ---- Extra Page Access (Round 3): grant a page to an entire department
// (current + future users) or to specific individual users, on top of the
// role-based matrix above. Checked additively in /auth/my-pages.
router.get('/extra-access', requireRole('Admin'), (req, res) => {
  const rows = db.prepare(`
    SELECT e.*, d.name as department_name, u.full_name as user_name
    FROM extra_page_access e
    LEFT JOIN departments d ON d.id = e.department_id
    LEFT JOIN users u ON u.id = e.user_id
    ORDER BY e.id DESC
  `).all();
  res.json(rows);
});
router.post('/extra-access', requireRole('Admin'), (req, res) => {
  const { scope, department_id, user_ids, page_id } = req.body;
  if (!page_id) return res.status(400).json({ error: 'page_id is required' });
  if (scope === 'Department') {
    if (!department_id) return res.status(400).json({ error: 'department_id is required for Department scope' });
    db.prepare(`INSERT INTO extra_page_access (scope, department_id, page_id) VALUES ('Department', ?, ?)`).run(department_id, page_id);
  } else if (scope === 'User') {
    const ids = Array.isArray(user_ids) ? user_ids : [user_ids].filter(Boolean);
    if (!ids.length) return res.status(400).json({ error: 'Pick at least one user for User scope' });
    const insert = db.prepare(`INSERT INTO extra_page_access (scope, user_id, page_id) VALUES ('User', ?, ?)`);
    ids.forEach(id => insert.run(id, page_id));
  } else {
    return res.status(400).json({ error: "scope must be 'Department' or 'User'" });
  }
  res.json({ ok: true });
});
router.delete('/extra-access/:id', requireRole('Admin'), (req, res) => {
  db.prepare('DELETE FROM extra_page_access WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});

// ---- Extra Permission Access (2026-11-17): the missing other half of
// Extra Page Access above - that one only ever grants page VISIBILITY, so
// someone granted a page whose actions are requirePermission-gated still
// 403s unless their whole role also holds the code. This grants an actual
// permission code to one user or a whole department, without widening it to
// the rest of their role - checked by middleware/auth.js's hasPermission().
router.get('/extra-permission-access', requireRole('Admin'), (req, res) => {
  const rows = db.prepare(`
    SELECT e.*, d.name as department_name, u.full_name as user_name
    FROM extra_permission_access e
    LEFT JOIN departments d ON d.id = e.department_id
    LEFT JOIN users u ON u.id = e.user_id
    ORDER BY e.id DESC
  `).all();
  res.json(rows);
});
router.post('/extra-permission-access', requireRole('Admin'), (req, res) => {
  const { scope, department_id, user_ids, permission_code } = req.body;
  if (!permission_code || !ALL_PERMISSION_CODES.includes(permission_code)) {
    return res.status(400).json({ error: 'A valid permission_code is required' });
  }
  if (scope === 'Department') {
    if (!department_id) return res.status(400).json({ error: 'department_id is required for Department scope' });
    db.prepare(`INSERT INTO extra_permission_access (scope, department_id, permission_code) VALUES ('Department', ?, ?)`).run(department_id, permission_code);
  } else if (scope === 'User') {
    const ids = Array.isArray(user_ids) ? user_ids : [user_ids].filter(Boolean);
    if (!ids.length) return res.status(400).json({ error: 'Pick at least one user for User scope' });
    const insert = db.prepare(`INSERT INTO extra_permission_access (scope, user_id, permission_code) VALUES ('User', ?, ?)`);
    ids.forEach(id => insert.run(id, permission_code));
  } else {
    return res.status(400).json({ error: "scope must be 'Department' or 'User'" });
  }
  res.json({ ok: true });
});
router.delete('/extra-permission-access/:id', requireRole('Admin'), (req, res) => {
  db.prepare('DELETE FROM extra_permission_access WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});

// ---- Cross-Department Oversight (Round 22): grant a specific user
// supervisor-level reach into another role's domain (Job Cards, To-Dos, and
// any permission-gated route via requirePermission), without merging the
// two departments/roles - e.g. a real-world HOD who covers both Electrical
// and Service. Purely additive; see lib/roleOversight.js for how it's
// applied. Doesn't touch page-level nav visibility - pair it with Extra
// Page Access above if the granted user's own role can't already see the
// other department's pages.
router.get('/role-oversight', requireRole('Admin'), (req, res) => {
  const rows = db.prepare(`
    SELECT ro.*, u.full_name as user_name, r.name as oversees_role_name
    FROM role_oversight ro
    JOIN users u ON u.id = ro.user_id
    JOIN roles r ON r.id = ro.oversees_role_id
    ORDER BY ro.id DESC
  `).all();
  res.json(rows);
});
router.post('/role-oversight', requireRole('Admin'), (req, res) => {
  const { user_id, oversees_role_id } = req.body;
  if (!user_id || !oversees_role_id) return res.status(400).json({ error: 'user_id and oversees_role_id are required' });
  const user = db.prepare('SELECT id, role_id FROM users WHERE id = ?').get(user_id);
  if (!user) return res.status(400).json({ error: 'User not found' });
  if (user.role_id === Number(oversees_role_id)) return res.status(400).json({ error: 'A user already has full reach over their own role - pick a different one to grant.' });
  db.prepare(`INSERT OR IGNORE INTO role_oversight (user_id, oversees_role_id, granted_by) VALUES (?,?,?)`)
    .run(user_id, oversees_role_id, req.user.id);
  res.json({ ok: true });
});
router.delete('/role-oversight/:id', requireRole('Admin'), (req, res) => {
  db.prepare('DELETE FROM role_oversight WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});

// ---- Approval Matrix (Admin only) ----
// Lets an Admin edit which role approves each step of each approval chain
// (Expense Voucher, Leave, Purchase Request, Salary Advance, Payroll),
// the amount threshold each step kicks in at, and whether that step
// requires the approving role's HOD/Supervisor specifically (rather than
// any user holding that role).
router.get('/approval-matrix', requireRole('Admin'), (req, res) => {
  const chains = db.prepare('SELECT * FROM approval_chains ORDER BY id').all();
  const steps = db.prepare(`
    SELECT s.*, r.name as role_name FROM approval_chain_steps s JOIN roles r ON r.id = s.approver_role_id
    ORDER BY s.chain_id, s.step_order
  `).all();
  const roles = db.prepare("SELECT id, name FROM roles WHERE name != 'Admin' ORDER BY name").all();
  res.json({
    roles,
    chains: chains.map(c => ({ ...c, steps: steps.filter(s => s.chain_id === c.id) })),
  });
});

// Replace one chain's entire step list.
router.put('/approval-matrix/:chainId', requireRole('Admin'), (req, res) => {
  const chainId = Number(req.params.chainId);
  const chain = db.prepare('SELECT * FROM approval_chains WHERE id = ?').get(chainId);
  if (!chain) return res.status(404).json({ error: 'Chain not found' });
  const steps = Array.isArray(req.body.steps) ? req.body.steps : [];
  if (steps.length === 0) return res.status(400).json({ error: 'A chain needs at least one approval step.' });
  const adminRole = db.prepare("SELECT id FROM roles WHERE name = 'Admin'").get();
  for (const s of steps) {
    if (!['requester_hod', 'requester_supervisor'].includes(s.approver_type)) s.approver_type = 'role';
    // approver_role_id is NOT NULL; requester_* steps ignore it, so park it on Admin.
    if (s.approver_type !== 'role') { s.approver_role_id = adminRole.id; s.requires_supervisor = false; s.requires_team_supervisor = false; }
    if (s.requires_supervisor) s.requires_team_supervisor = false; // HOD only wins
    if (!s.approver_role_id) return res.status(400).json({ error: 'Every step needs an approver role.' });
  }
  const tx = db.transaction(() => {
    db.prepare('DELETE FROM approval_chain_steps WHERE chain_id = ?').run(chainId);
    const insert = db.prepare(`
      INSERT INTO approval_chain_steps (chain_id, step_order, approver_role_id, min_amount, requires_supervisor, approver_type, requires_team_supervisor) VALUES (?,?,?,?,?,?,?)
    `);
    steps.forEach((s, i) => insert.run(chainId, i + 1, s.approver_role_id, s.min_amount || 0, s.requires_supervisor ? 1 : 0, s.approver_type, s.requires_team_supervisor ? 1 : 0));
  });
  tx();
  res.json({ ok: true });
});

// ---- Role Permissions (2026-10-09): grant/revoke an action-level
// permission code (role_permissions) for a role via UI, rather than only
// through a boot-time bootstrap*() backfill in db/index.js - those re-grant
// on every restart, which makes a permission effectively impossible for an
// Admin to revoke (prompted by Purchase's HOD needing item.manage, which
// this app had never exposed a way to grant through the UI at all). Mirrors
// GET/PUT /access's own role-matrix shape, just over role_permissions
// instead of role_page_access.
router.get('/permissions', requireRole('Admin'), (req, res) => {
  const roles = db.prepare("SELECT id, name FROM roles WHERE name != 'Admin' ORDER BY name").all();
  const rows = db.prepare(`
    SELECT rp.role_id, p.code FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id
  `).all();
  const byRole = {};
  rows.forEach(r => { (byRole[r.role_id] = byRole[r.role_id] || []).push(r.code); });
  res.json({
    permissionCatalog: PERMISSION_CATALOG,
    roles: roles.map(r => ({ id: r.id, name: r.name, grantedCodes: byRole[r.id] || [] })),
  });
});

// Replace one role's entire permission set with exactly the codes given.
router.put('/permissions/:roleId', requireRole('Admin'), (req, res) => {
  const roleId = Number(req.params.roleId);
  const role = db.prepare('SELECT * FROM roles WHERE id = ?').get(roleId);
  if (!role) return res.status(404).json({ error: 'Role not found' });
  if (role.name === 'Admin') return res.status(400).json({ error: "Admin already has every permission - nothing to configure." });
  const codes = Array.isArray(req.body.codes) ? req.body.codes : [];
  const validCodes = new Set(ALL_PERMISSION_CODES);
  const tx = db.transaction(() => {
    db.prepare('DELETE FROM role_permissions WHERE role_id = ?').run(roleId);
    const insert = db.prepare(`
      INSERT INTO role_permissions (role_id, permission_id) VALUES (?, (SELECT id FROM permissions WHERE code = ?))
    `);
    codes.filter(c => validCodes.has(c)).forEach(c => insert.run(roleId, c));
  });
  tx();
  res.json({ ok: true });
});

module.exports = router;
