// Admin-only Delete Project: what blocks it, what goes with it, what is merely unlinked. Strict - there is no force delete.
const { db, ensureMainProjectIndex } = require('../db');
const { takeSubCode } = require('./mainProject');
const { soIdForBg } = require('./soHistory');

const UNTOUCHED_CARD = `status IN ('Pending', 'NotApplicable') AND started_at IS NULL AND completed_at IS NULL
  AND id NOT IN (SELECT job_card_id FROM job_card_comments) AND id NOT IN (SELECT job_card_id FROM job_card_attachments)`;

// Every table with a foreign key into projects / job_cards that has a rule below. Any other (added later) blocks by itself.
const HANDLED = ['job_cards', 'job_card_comments', 'job_card_attachments', 'job_card_dependencies', 'customer_communications',
  'purchase_requests', 'stock_movements', 'store_material_requests', 'service_requests', 'site_visits', 'challans', 'foc_requests',
  'bank_guarantees', 'sale_rejection_mrns', 'fg_dispatches', 'projects'];

const otherMain = (project) => !!db.prepare('SELECT 1 FROM projects WHERE sales_order_id = ? AND parent_project_id IS NULL AND id != ?').get(project.sales_order_id, project.id);

// The order's own activity (dispatches, BG ...) belongs to its only Main Project. A Sub-Project, or a duplicate Main Project,
// is judged on what is linked to it alone.
function projectDeletePlan(project) {
  const p = project.id;
  const so = !project.parent_project_id && project.sales_order_id && !otherMain(project) ? project.sales_order_id : -1;
  const cards = db.prepare('SELECT id FROM job_cards WHERE project_id = ?').all(p).map(r => r.id);
  const inCards = cards.length ? `IN (${cards.join(',')})` : 'IN (NULL)';
  const count = (sql, ...a) => db.prepare(sql).get(...a).n;
  const ids = (sql, ...a) => db.prepare(sql).all(...a).map(r => r.id);

  const orderBgs = db.prepare(`SELECT * FROM bank_guarantees WHERE status != 'Released'`).all()
    .filter(bg => bg.project_id === p || soIdForBg(bg) === so);
  const activePr = `project_id = ? AND (status NOT IN ('Draft', 'Rejected', 'Cancelled')
    OR id IN (SELECT purchase_request_id FROM purchase_orders WHERE status != 'Cancelled' AND purchase_request_id IS NOT NULL))`;

  const blockers = [
    ['Sub-Projects', count('SELECT COUNT(*) n FROM projects WHERE parent_project_id = ?', p)],
    ['Job cards already worked on', count(`SELECT COUNT(*) n FROM job_cards WHERE project_id = ? AND NOT (${UNTOUCHED_CARD})`, p)],
    ['Stock movements', count('SELECT COUNT(*) n FROM stock_movements WHERE project_id = ?', p)],
    ['Active purchase requests', count(`SELECT COUNT(*) n FROM purchase_requests WHERE ${activePr}`, p)],
    ['Active purchase orders', count(`SELECT COUNT(*) n FROM purchase_orders WHERE status != 'Cancelled' AND purchase_request_id IN (SELECT id FROM purchase_requests WHERE project_id = ?)`, p)],
    ['Material requests', count(`SELECT COUNT(*) n FROM store_material_requests WHERE (project_id = ? OR job_card_id ${inCards}) AND status != 'Rejected'`, p)],
    // Challans have no cancelled state, so any challan counts.
    ['Challans', count('SELECT COUNT(*) n FROM challans WHERE project_id = ? OR sales_order_id = ?', p, so)],
    ['FG dispatches', count(`SELECT COUNT(*) n FROM fg_dispatches WHERE (project_id = ? OR sales_order_id = ?) AND status NOT IN ('Cancelled', 'Rejected')`, p, so)],
    ['FOC requests', count(`SELECT COUNT(*) n FROM foc_requests WHERE (project_id = ? OR sales_order_id = ?) AND status NOT IN ('Cancelled', 'Rejected')`, p, so)],
    ['Service requests', count(`SELECT COUNT(*) n FROM service_requests WHERE (project_id = ? OR sales_order_id = ?) AND status NOT IN ('Cancelled', 'Rejected')`, p, so)],
    ['Customer communications', count('SELECT COUNT(*) n FROM customer_communications WHERE project_id = ?', p)],
    ['Sale rejection MRNs', count('SELECT COUNT(*) n FROM sale_rejection_mrns WHERE project_id = ? OR sales_order_id = ?', p, so)],
    ['Site visit work logs', count('SELECT COUNT(*) n FROM daily_work_logs WHERE site_visit_id IN (SELECT id FROM site_visits WHERE project_id = ?)', p)],
    ['Bank Guarantees not released', orderBgs.length],
  ];
  for (const { name: t } of db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all()) {
    if (HANDLED.includes(t)) continue;
    for (const fk of db.prepare(`PRAGMA foreign_key_list("${t}")`).all()) {
      const match = fk.table === 'projects' ? `= ${p}` : fk.table === 'job_cards' ? inCards : null;
      if (match) blockers.push([t.replace(/_/g, ' '), count(`SELECT COUNT(*) n FROM "${t}" WHERE "${fk.from}" ${match}`)]);
    }
  }

  // Only rows that never became real activity are left once nothing blocks; they keep their record and lose the project link.
  const unlink = [
    ['purchase_requests', 'Draft / rejected purchase requests'], ['store_material_requests', 'Rejected material requests'],
    ['fg_dispatches', 'Cancelled dispatches'], ['foc_requests', 'Rejected FOC requests'], ['service_requests', 'Rejected service requests'],
    ['site_visits', 'Site visits without work logs'], ['bank_guarantees', 'Released Bank Guarantees'],
  ].map(([table, label]) => ({ table, label, ids: ids(`SELECT id FROM ${table} WHERE project_id = ?${table === 'store_material_requests' ? ` OR job_card_id ${inCards}` : ''}`, p) }))
    .filter(u => u.ids.length);

  return { blockers: blockers.filter(([, n]) => n > 0), jobCards: cards.length, unlink };
}

// Returns { blockers } and changes nothing when blocked; otherwise deletes in one transaction with its audit rows.
function deleteProject(projectId, userId, reason) {
  const result = db.transaction(() => {
    const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId);
    const plan = projectDeletePlan(project);
    if (plan.blockers.length) return plan;
    const jobCards = db.prepare('SELECT * FROM job_cards WHERE project_id = ?').all(project.id);
    for (const u of plan.unlink) {
      db.prepare(`UPDATE ${u.table} SET project_id = NULL${u.table === 'store_material_requests' ? ', job_card_id = NULL' : ''} WHERE id IN (${u.ids.join(',')})`).run();
    }
    db.prepare(`DELETE FROM job_card_dependencies WHERE job_card_id IN (SELECT id FROM job_cards WHERE project_id = ?) OR depends_on_id IN (SELECT id FROM job_cards WHERE project_id = ?)`).run(project.id, project.id);
    db.prepare('DELETE FROM job_cards WHERE project_id = ?').run(project.id);
    db.prepare('DELETE FROM projects WHERE id = ?').run(project.id);
    const audit = db.prepare('INSERT INTO audit_log (user_id, action, entity_type, entity_id, details) VALUES (?,?,?,?,?)');
    audit.run(userId, 'project_deleted', 'project', project.id, JSON.stringify({ reason, project, job_cards: jobCards, unlinked: plan.unlink }));
    // The order's History line. Regenerate Annexure reads 'project_deleted' so the project is not silently recreated - only the order's
    // last Main Project writes that one. The reason stays off History (it may quote money).
    const action = project.parent_project_id ? 'sub_project_deleted' : (otherMain(project) ? 'duplicate_project_removed' : 'project_deleted');
    if (project.sales_order_id) audit.run(userId, action, 'sales_order', project.sales_order_id, `${project.project_code} "${project.title}" deleted by Admin (reason on file).`);
    return plan;
  })();
  ensureMainProjectIndex();
  return result;
}

// ---- Admin cleanup of blank / duplicate projects ----
// Candidates: a blank title, or a second Main Project on one Sales Order. The order's primary (most activity, else oldest) is kept.
// removable = completely untouched; anything else is listed with its reasons for Admin to rename, convert or leave.
function cleanupPreview() {
  const all = db.prepare(`SELECT p.*, so.order_no FROM projects p LEFT JOIN sales_orders so ON so.id = p.sales_order_id ORDER BY p.id`).all();
  const activity = (project) => {
    const plan = projectDeletePlan({ ...project, sales_order_id: null });
    const planned = db.prepare(`SELECT COUNT(*) n FROM job_cards WHERE project_id = ? AND (assigned_to IS NOT NULL OR planned_start IS NOT NULL OR planned_end IS NOT NULL)`).get(project.id).n;
    return [...plan.blockers, ...plan.unlink.map(u => [u.label, u.ids.length]), ...(planned ? [['Job cards planned or assigned', planned]] : [])];
  };
  const mains = {};
  all.filter(p => p.sales_order_id && !p.parent_project_id).forEach(p => (mains[p.sales_order_id] = mains[p.sales_order_id] || []).push(p));
  const weight = (p) => activity(p).reduce((s, [, n]) => s + n, 0);
  const primary = new Set(), duplicated = new Set();
  Object.values(mains).forEach(group => {
    primary.add([...group].sort((a, b) => weight(b) - weight(a) || a.id - b.id)[0].id);
    if (group.length > 1) group.forEach(p => duplicated.add(p.id));
  });
  return all.filter(p => duplicated.has(p.id) || !String(p.title || '').trim()).map(p => {
    const reasons = activity(p), kept = primary.has(p.id);
    return { id: p.id, project_code: p.project_code, title: p.title, sales_order_id: p.sales_order_id, order_no: p.order_no, parent_project_id: p.parent_project_id,
      duplicate: duplicated.has(p.id), blank: !String(p.title || '').trim(), primary: kept, activity: reasons, removable: !kept && !reasons.length };
  });
}

// Deletes the ticked rows that are still removable at this moment; the rest are left alone and reported.
function cleanupDelete(ids, userId, reason) {
  const removed = [], skipped = [];
  for (const id of ids.map(Number)) {
    const row = cleanupPreview().find(r => r.id === id);
    if (row && row.removable && !deleteProject(id, userId, 'Cleanup: ' + reason).blockers.length) removed.push(row.project_code);
    else skipped.push(row ? row.project_code : '#' + id);
  }
  return { removed, skipped, index: ensureMainProjectIndex() };
}

// Turns a Main Project (typically a duplicate that already has work on it) into a Sub-Project of another. It keeps its job cards and
// records; dispatches and BGs move to the Main Project, which is what every order lookup and dispatch completion targets.
function makeSubProject(projectId, parentId, userId, reason) {
  const result = db.transaction(() => {
    const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId);
    const parent = db.prepare('SELECT * FROM projects WHERE id = ?').get(parentId);
    if (!project || !parent || project.id === parent.id) return { error: 'Pick a different project to be the Main Project.' };
    if (project.parent_project_id || parent.parent_project_id) return { error: 'Sub-Projects go one level deep: both must be Main Projects now.' };
    if (db.prepare('SELECT 1 FROM projects WHERE parent_project_id = ?').get(project.id)) return { error: 'This project has Sub-Projects of its own, so it cannot become one.' };
    if (project.sales_order_id && project.sales_order_id !== parent.sales_order_id) return { error: 'They belong to different Sales Orders.' };
    const code = takeSubCode(parent);
    db.prepare('UPDATE projects SET parent_project_id = ?, sales_order_id = ?, project_code = ? WHERE id = ?').run(parent.id, parent.sales_order_id, code, project.id);
    for (const t of ['fg_dispatches', 'bank_guarantees']) db.prepare(`UPDATE ${t} SET project_id = ? WHERE project_id = ?`).run(parent.id, project.id);
    db.prepare('INSERT INTO audit_log (user_id, action, entity_type, entity_id, details) VALUES (?,?,?,?,?)')
      .run(userId, 'project_made_sub', 'project', project.id, JSON.stringify({ reason, before: project, parent_id: parent.id, new_code: code }));
    return { project_code: code };
  })();
  if (!result.error) result.index = ensureMainProjectIndex();
  return result;
}

module.exports = { projectDeletePlan, deleteProject, cleanupPreview, cleanupDelete, makeSubProject };
