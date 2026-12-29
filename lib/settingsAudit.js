// Settings Change History: every Admin settings / access / matrix change lands in settings_audit_log.
// setSetting() logs through logSettingChange() (actor comes from authRequired via AsyncLocalStorage, so
// boot-time and scheduler writes with no signed-in user are never logged); routes that write other tables
// log through auditRoutes(), which diffs a before/after snapshot of what the route touches.
const { AsyncLocalStorage } = require('async_hooks');
const { db } = require('../db');
const { localDateTimeStr } = require('./dateUtil');

const actorStore = new AsyncLocalStorage();
const MASK = '••••••••';
const SECRET_RE = /pass|secret|token|api_?key|private|client_secret|credential|refresh/i;

function setActor(user) { if (user) actorStore.enterWith({ id: user.id, name: user.full_name || user.username || String(user.id), username: user.username || null }); }

// First matching prefix wins; anything unmapped is "Other Settings".
const SECTION_BY_KEY = [
  [/^email_workflow_templates|^offer_pdf/, 'Templates'],
  [/^company$/, 'Company & Letterhead'],
  [/^email|^inbound_mail|^service_ack_mail|^purchase_inbound_mail|^weekly_digest|^daily_purchase_digest|^returnable_challan_digest|^approval_alerts/, 'Email & Workflows'],
  [/^purchase$/, 'Purchase Settings'],
  [/^service$/, 'Service Settings'],
  [/^offer_governance/, 'Offer Governance'],
  [/^workdrive/, 'WorkDrive'],
  [/^messaging$/, 'Email & Workflows'],
  [/^backup/, 'Backups'],
  [/^project_plan_spares_mode$/, 'User Access'],
  [/^operating_expense_paid_via$|^bg_lead_days$/, 'Finance Settings'],
];
function sectionFor(key) { const m = SECTION_BY_KEY.find(([re]) => re.test(key)); return m ? m[1] : 'Other Settings'; }

const show = (v) => {
  if (v === undefined || v === null || v === '') return '(blank)';
  const s = typeof v === 'string' ? v : JSON.stringify(v);
  return s.length > 80 ? s.slice(0, 77) + '...' : s;
};
// Flatten nested objects to dotted paths; arrays and long values stay as one leaf.
function flatten(v, prefix = '', out = {}, depth = 0) {
  if (v && typeof v === 'object' && !Array.isArray(v) && depth < 3) {
    for (const k of Object.keys(v)) flatten(v[k], prefix ? prefix + '.' + k : k, out, depth + 1);
    if (!Object.keys(v).length && prefix) out[prefix] = '{}';
  } else out[prefix || '(value)'] = v;
  return out;
}
function diffLines(oldV, newV) {
  const a = flatten(oldV), b = flatten(newV), lines = [];
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (JSON.stringify(a[k]) === JSON.stringify(b[k])) continue;
    const secret = SECRET_RE.test(k.split('.').pop());
    const f = (v) => (secret && v !== undefined && v !== null && v !== '') ? MASK : show(v);
    lines.push(`${k}: ${f(a[k])} → ${f(b[k])}`);
  }
  return lines;
}

function insertLog(section, key, summary) {
  const actor = actorStore.getStore();
  if (!actor || !summary) return;
  try {
    db.prepare('INSERT INTO settings_audit_log (section, setting_key, summary, changed_by, changed_by_name, changed_by_username, changed_at) VALUES (?,?,?,?,?,?,?)')
      .run(section, key, summary.length > 1500 ? summary.slice(0, 1497) + '...' : summary, actor.id, actor.name, actor.username || null, localDateTimeStr());
  } catch (e) { /* history is best-effort; never fail a save over it */ }
}

// Operational bookkeeping written by schedulers / OAuth, not an Admin decision.
const IGNORE_KEY = /oauth_state|_migrated$|_split$|_since$|_state$/;
function logSettingChange(key, oldV, newV) {
  if (!actorStore.getStore() || IGNORE_KEY.test(key)) return;
  const lines = diffLines(oldV, newV);
  if (lines.length) insertLog(sectionFor(key), key, lines.join('; '));
}

// Router-level hook: rules = [{ re, section, key(m), snap(m) -> string[] }]. Non-GET only; logs after a 2xx.
function auditRoutes(rules) {
  return (req, res, next) => {
    if (req.method === 'GET') return next();
    let rule, m;
    for (const r of rules) { m = r.re.exec(req.path); if (m) { rule = r; break; } }
    if (!rule) return next();
    let before = [];
    try { before = rule.snap(m, req); } catch (e) { return next(); }
    const actor = actorStore.getStore();
    res.on('finish', () => {
      if (res.statusCode >= 400) return;
      try {
        const after = rule.snap(m, req);
        // rule.diff(before, after) -> custom "field: old → new" text (users); otherwise a set diff of string snapshots.
        if (rule.diff) {
          const text = rule.diff(before, after, req);
          const w = actor || (req.user ? { id: req.user.id, name: req.user.full_name, username: req.user.username } : null);
          if (text && w) actorStore.run(w, () => insertLog(rule.section, rule.key(m, after, before), text));
          return;
        }
        const added = after.filter(x => !before.includes(x)), removed = before.filter(x => !after.includes(x));
        if (!added.length && !removed.length) return;
        const parts = [];
        if (added.length) parts.push('added: ' + added.join(', '));
        if (removed.length) parts.push('removed: ' + removed.join(', '));
        const who = actor || (req.user ? { id: req.user.id, name: req.user.full_name, username: req.user.username } : null);
        if (!who) return;
        actorStore.run(who, () => insertLog(rule.section, rule.key(m), parts.join('; ')));
      } catch (e) { /* best-effort */ }
    });
    next();
  };
}

function history({ section, q } = {}) {
  let sql = 'SELECT * FROM settings_audit_log WHERE 1=1';
  const p = [];
  const sections = String(section || '').split(',').map(x => x.trim()).filter(Boolean); // comma-separated list allowed
  if (sections.length) { sql += ` AND section IN (${sections.map(() => '?').join(',')})`; p.push(...sections); }
  if (q) { sql += ' AND (summary LIKE ? OR setting_key LIKE ? OR changed_by_name LIKE ? OR changed_by_username LIKE ? OR section LIKE ?)'; const l = '%' + q + '%'; p.push(l, l, l, l, l); }
  return db.prepare(sql + ' ORDER BY id DESC LIMIT 500').all(...p);
}

function logChange(section, key, summary) { insertLog(section, key, summary); }
module.exports = { setActor, logSettingChange, logChange, auditRoutes, history, MASK };
