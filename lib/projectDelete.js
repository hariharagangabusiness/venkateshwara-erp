// Admin-only Delete Project: what blocks it, what goes with it, what is merely unlinked. Strict - there is no force delete.
const { db } = require('../db');
const { soIdForBg } = require('./soHistory');

const UNTOUCHED_CARD = `status IN ('Pending', 'NotApplicable') AND started_at IS NULL AND completed_at IS NULL
  AND id NOT IN (SELECT job_card_id FROM job_card_comments) AND id NOT IN (SELECT job_card_id FROM job_card_attachments)`;

// Every table with a foreign key into projects / job_cards that has a rule below. Any other (added later) blocks by itself.
const HANDLED = ['job_cards', 'job_card_comments', 'job_card_attachments', 'job_card_dependencies', 'customer_communications',
  'purchase_requests', 'stock_movements', 'store_material_requests', 'service_requests', 'site_visits', 'challans', 'foc_requests',
  'bank_guarantees', 'sale_rejection_mrns', 'fg_dispatches'];

function projectDeletePlan(project) {
  const p = project.id, so = project.sales_order_id || -1;
  const cards = db.prepare('SELECT id FROM job_cards WHERE project_id = ?').all(p).map(r => r.id);
  const inCards = cards.length ? `IN (${cards.join(',')})` : 'IN (NULL)';
  const count = (sql, ...a) => db.prepare(sql).get(...a).n;
  const ids = (sql, ...a) => db.prepare(sql).all(...a).map(r => r.id);

  const orderBgs = db.prepare(`SELECT * FROM bank_guarantees WHERE status != 'Released'`).all()
    .filter(bg => bg.project_id === p || soIdForBg(bg) === so);
  const activePr = `project_id = ? AND (status NOT IN ('Draft', 'Rejected', 'Cancelled')
    OR id IN (SELECT purchase_request_id FROM purchase_orders WHERE status != 'Cancelled' AND purchase_request_id IS NOT NULL))`;

  const blockers = [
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
  return db.transaction(() => {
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
    // The order's History line. Regenerate Annexure reads it so the project is not silently recreated; the reason stays off History (it may quote money).
    if (project.sales_order_id) audit.run(userId, 'project_deleted', 'sales_order', project.sales_order_id, `${project.project_code} "${project.title}" deleted by Admin (reason on file).`);
    return plan;
  })();
}

module.exports = { projectDeletePlan, deleteProject };
