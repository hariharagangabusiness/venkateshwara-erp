#!/usr/bin/env node
// Read-only diagnostic for "why can't I delete this Sales Order" reports.
// Mirrors routes/sales.js's DELETE /orders/:id exactly - including its
// generic FK-based scan (findForeignKeyBlockers there / here) that replaced
// a hand-maintained blocker list on 2026-11-11, after that hand-maintained
// list was found to have fallen behind several newer features (Site Visits,
// Customer Communications, Material Requisitions, Stock Movements, Service
// Requests, Challans, Purchase Requests, job_card_comments,
// job_card_dependencies) - none of their FKs into sales_orders/projects/
// job_cards had ever been added to either the cascade-delete set or the
// blockers list, so a real order with any of that activity against it threw
// a raw, uncaught "FOREIGN KEY constraint failed" instead of a clear 400.
// Never writes anything.
//
// Usage: node scripts/diagnose-so-delete.js <path-to-erp.db> <order_no>
'use strict';
const dbPath = process.argv[2];
const orderNo = process.argv[3];
if (!dbPath || !orderNo) {
  console.error('Usage: node scripts/diagnose-so-delete.js <path-to-erp.db> <order_no>');
  process.exit(1);
}
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync(dbPath, { readOnly: true });

const ORDER_DELETE_CASCADE_TABLES = ['job_card_attachments', 'job_card_comments', 'job_card_dependencies', 'job_cards', 'order_confirmations', 'annexure_reviews', 'sales_order_items', 'proforma_invoices', 'sales_invoices', 'foc_requests', 'service_requests'];

// Mirrors routes/sales.js's SALES_ORDER_STATUS_AWARE_CHILDREN exactly (2026-11-20).
const SALES_ORDER_STATUS_AWARE_CHILDREN = [
  ['proforma_invoices', 'Proforma Invoice', ['Cancelled']],
  ['sales_invoices', 'Sales Invoice', ['Cancelled']],
  ['foc_requests', 'FOC Request', ['Rejected']],
  ['service_requests', 'Service Request', ['Rejected']],
];

function findForeignKeyBlockers(targetTable, ids, exclude) {
  if (!ids.length) return [];
  const tables = db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all().map(r => r.name);
  const placeholders = ids.map(() => '?').join(',');
  const blockers = [];
  for (const t of tables) {
    if (exclude.includes(t)) continue;
    const fks = db.prepare(`PRAGMA foreign_key_list(${t})`).all();
    for (const fk of fks) {
      if (fk.table !== targetTable) continue;
      const n = db.prepare(`SELECT COUNT(*) as n FROM ${t} WHERE ${fk.from} IN (${placeholders})`).get(...ids).n;
      if (n > 0) blockers.push([`${t}.${fk.from}`, n]);
    }
  }
  return blockers;
}

const order = db.prepare('SELECT * FROM sales_orders WHERE order_no = ?').get(orderNo);
if (!order) {
  console.error(`No sales order found with order_no = ${orderNo}`);
  process.exit(1);
}

console.log(`Sales Order: ${order.order_no} (id ${order.id})`);
console.log(`  status: ${order.status}`);

if (order.status !== 'Confirmed') {
  console.log(`\nBLOCKED: status is '${order.status}', not 'Confirmed' - only a Confirmed order with nothing built on it yet can be deleted.`);
  process.exit(0);
}

// Main Project and any Sub-Projects.
const projects = db.prepare('SELECT * FROM projects WHERE sales_order_id = ? ORDER BY id').all(order.id);
let jobCardIds = [];
for (const project of projects) {
  console.log(`  linked project: ${project.project_code} (id ${project.id}), status ${project.status}`);
  const startedJobCard = db.prepare(`
    SELECT id, stage, status, started_at FROM job_cards WHERE project_id = ? AND ((status != 'Pending' AND status != 'NotApplicable') OR started_at IS NOT NULL)
  `).all(project.id);
  if (startedJobCard.length) {
    console.log(`\nBLOCKED: production has already started - ${startedJobCard.length} job card(s) in progress or further along:`);
    for (const jc of startedJobCard) console.log(`    - [${jc.id}] ${jc.stage}: status=${jc.status}, started_at=${jc.started_at}`);
    process.exit(0);
  }
  console.log('  job cards: none started (ok)');
  jobCardIds.push(...db.prepare('SELECT id FROM job_cards WHERE project_id = ?').all(project.id).map(r => r.id));
}
if (!projects.length) console.log('  linked project: none');

const manualBlockers = [
  ['Bank Guarantee (order_type/order_id)', db.prepare(`SELECT COUNT(*) as n FROM bank_guarantees WHERE order_type = 'SO' AND order_id = ?`).get(order.id).n],
  ['Payment Milestone (order_type/order_id)', db.prepare(`SELECT COUNT(*) as n FROM payment_milestones WHERE order_type = 'SO' AND order_id = ?`).get(order.id).n],
];
const fkBlockers = [
  ...findForeignKeyBlockers('sales_orders', [order.id], [...ORDER_DELETE_CASCADE_TABLES, 'projects', 'offers']),
  ...(projects.length ? findForeignKeyBlockers('projects', projects.map(p => p.id), [...ORDER_DELETE_CASCADE_TABLES, 'projects']) : []),
  ...(jobCardIds.length ? findForeignKeyBlockers('job_cards', jobCardIds, ORDER_DELETE_CASCADE_TABLES) : []),
];

console.log('\nBlocker checks (manual, polymorphic order_type/order_id - no real FK):');
for (const [label, n] of manualBlockers) console.log(`    - ${label}: ${n} row(s)${n > 0 ? '  <-- BLOCKS DELETE' : ''}`);
console.log('\nBlocker checks (generic FK scan against sales_orders/projects/job_cards):');
if (!fkBlockers.length) console.log('    (none found)');
for (const [label, n] of fkBlockers) console.log(`    - ${label}: ${n} row(s)  <-- BLOCKS DELETE`);

// Draft and Rejected are both no-activity states (freely editable/
// resubmittable, locked=0) - only PendingApproval or an Approved/locked
// review actually blocks delete. Mirrors routes/sales.js's own check.
const oc = db.prepare('SELECT status, locked FROM order_confirmations WHERE sales_order_id = ?').get(order.id);
const ocBlocks = oc && (oc.status === 'PendingApproval' || oc.locked);
console.log(`\n    - Order Confirmation letter: ${oc ? oc.status : '(none)'}${ocBlocks ? '  <-- BLOCKS DELETE' : ''}${oc && oc.status === 'Approved' && oc.locked ? ' (Admin can "Unlock for Revision" on the Order Confirmation & Annexure modal to clear this, since 2026-11-20)' : ''}`);

const ar = db.prepare('SELECT status, locked FROM annexure_reviews WHERE sales_order_id = ?').get(order.id);
const arBlocks = ar && (ar.status === 'PendingApproval' || ar.locked);
console.log(`    - Annexure review: ${ar ? ar.status : '(none)'}${arBlocks ? '  <-- BLOCKS DELETE' : ''}${ar && ar.status === 'Approved' && ar.locked ? ' (Admin can "Unlock for Revision" to clear this)' : ''}`);

// Each of these is excluded from the generic FK scan above and gets its own
// status-aware check instead - a Cancelled/Rejected row never actually
// happened and must not block delete, only a genuinely live one does.
let statusAwareBlocks = false;
for (const [table, label, nonBlockingStatuses] of SALES_ORDER_STATUS_AWARE_CHILDREN) {
  const placeholders = nonBlockingStatuses.map(() => '?').join(',');
  const n = db.prepare(`SELECT COUNT(*) as n FROM ${table} WHERE sales_order_id = ? AND status NOT IN (${placeholders})`).get(order.id, ...nonBlockingStatuses).n;
  const blocks = n > 0;
  if (blocks) statusAwareBlocks = true;
  console.log(`    - ${label} (not ${nonBlockingStatuses.join('/')}): ${n} row(s)${blocks ? '  <-- BLOCKS DELETE' : ''}`);
}

// A Cancelled sales_invoice is otherwise non-blocking, but a real
// payment_receipts/sales_credit_notes row recorded against it (both nullable
// FKs with no ON DELETE CASCADE, neither reachable via the generic
// sales_orders-level scan since they reference sales_invoices directly)
// represents genuine money received/credited and must still block.
const invoiceIds = db.prepare('SELECT id FROM sales_invoices WHERE sales_order_id = ?').all(order.id).map(r => r.id);
let prCount = 0, scnCount = 0;
if (invoiceIds.length) {
  const ph = invoiceIds.map(() => '?').join(',');
  prCount = db.prepare(`SELECT COUNT(*) as n FROM payment_receipts WHERE sales_invoice_id IN (${ph})`).get(...invoiceIds).n;
  scnCount = db.prepare(`SELECT COUNT(*) as n FROM sales_credit_notes WHERE sales_invoice_id IN (${ph})`).get(...invoiceIds).n;
}
console.log(`    - Payment Receipt (against this order's own invoices): ${prCount} row(s)${prCount > 0 ? '  <-- BLOCKS DELETE' : ''}`);
console.log(`    - Sales Credit Note (against this order's own invoices): ${scnCount} row(s)${scnCount > 0 ? '  <-- BLOCKS DELETE' : ''}`);

const anyBlocked = manualBlockers.some(([, n]) => n > 0) || fkBlockers.length > 0 || ocBlocks || arBlocks || statusAwareBlocks || prCount > 0 || scnCount > 0;
console.log(anyBlocked ? '\nRESULT: delete is blocked (see <-- markers above).' : '\nRESULT: nothing blocks delete - this order should be deletable as Admin.');
