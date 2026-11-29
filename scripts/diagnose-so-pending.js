#!/usr/bin/env node
// Read-only diagnostic: why does a Sales Order still show in Pending Execution / Overdue Items?
// Mirrors lib/soItems.js (soDispatchProgress / soPendingExecution): a line is pending until APPROVED
// (fg_dispatches.status = 'Dispatched') dispatch quantity covers it. Never writes anything.
//
// Usage: node scripts/diagnose-so-pending.js <path-to-erp.db> <order_no>
//        node scripts/diagnose-so-pending.js <path-to-erp.db> --all   (every open order that is pending although some dispatch exists)
'use strict';
const [dbPath, arg] = process.argv.slice(2);
if (!dbPath || !arg) { console.error('Usage: node scripts/diagnose-so-pending.js <path-to-erp.db> <order_no|--all>'); process.exit(1); }
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync(dbPath, { readOnly: true });
const OPEN = ['Confirmed', 'InProduction', 'PartiallyDispatched'];

function lines(orderId) {
  return db.prepare(`
    SELECT soi.id, soi.description, soi.unit, soi.quantity, soi.rate,
      COALESCE((SELECT SUM(fdi.quantity) FROM fg_dispatch_items fdi JOIN fg_dispatches fd ON fd.id = fdi.dispatch_id WHERE fdi.sales_order_item_id = soi.id AND fd.status = 'Dispatched'), 0) AS approved,
      COALESCE((SELECT SUM(fdi.quantity) FROM fg_dispatch_items fdi JOIN fg_dispatches fd ON fd.id = fdi.dispatch_id WHERE fdi.sales_order_item_id = soi.id AND fd.status IN ('PendingApproval', 'InfoRequested')), 0) AS awaiting
    FROM sales_order_items soi WHERE soi.sales_order_id = ? ORDER BY soi.sort_order, soi.id`).all(orderId);
}
function verdict(so) {
  const ls = lines(so.id);
  if (!OPEN.includes(so.status)) return { pending: false, why: `status '${so.status}' is not an open status` };
  if (!ls.length) return { pending: true, why: 'NO line items: cannot be measured, stays pending on status alone', ls };
  const left = ls.filter(l => Number(l.quantity) - Math.min(Number(l.quantity), Number(l.approved)) > 0.0001);
  if (!left.length) return { pending: false, why: 'every line covered by approved dispatches', ls };
  const why = left.map(l => {
    const rest = Number(l.quantity) - Number(l.approved);
    return `"${l.description}" ordered ${l.quantity}, approved-dispatched ${l.approved}` + (l.awaiting >= rest - 0.0001 ? ` -> the rest (${l.awaiting}) is on a dispatch still awaiting approval` : ` -> ${rest} genuinely not dispatched`);
  }).join('; ');
  return { pending: true, why, ls };
}

if (arg === '--all') {
  const orders = db.prepare(`SELECT * FROM sales_orders WHERE status IN ('Confirmed','InProduction','PartiallyDispatched')`).all();
  for (const so of orders) {
    const hasDispatch = db.prepare('SELECT 1 FROM fg_dispatches WHERE sales_order_id = ?').get(so.id);
    const v = verdict(so);
    if (v.pending && hasDispatch) console.log(`${so.order_no} [${so.status}] ${v.why}`);
  }
  process.exit(0);
}

const so = db.prepare('SELECT * FROM sales_orders WHERE order_no = ?').get(arg);
if (!so) { console.error(`No sales order with order_no = ${arg}`); process.exit(1); }
console.log('ORDER', JSON.stringify(so));
const v = verdict(so);
console.log('LINES', JSON.stringify(lines(so.id), null, 1));
for (const d of db.prepare('SELECT id, dispatch_no, status, approval_id, project_id, dispatch_date FROM fg_dispatches WHERE sales_order_id = ?').all(so.id)) {
  const ap = d.approval_id ? db.prepare('SELECT status, current_step FROM approvals WHERE id = ?').get(d.approval_id) : null;
  console.log('DISPATCH', JSON.stringify(d), 'approval:', JSON.stringify(ap));
  console.log('  items', JSON.stringify(db.prepare('SELECT sales_order_item_id, quantity FROM fg_dispatch_items WHERE dispatch_id = ?').all(d.id)));
}
console.log('OFFERS', JSON.stringify(db.prepare('SELECT id, offer_format, status FROM offers WHERE sales_order_id = ?').all(so.id)));
console.log('PROJECTS', JSON.stringify(db.prepare('SELECT id, project_code, status FROM projects WHERE sales_order_id = ?').all(so.id)));
console.log('HISTORY', JSON.stringify(db.prepare("SELECT action, details, created_at FROM audit_log WHERE entity_type = 'sales_order' AND entity_id = ? ORDER BY id").all(so.id)));
console.log(`\nVERDICT: ${v.pending ? 'PENDING' : 'NOT pending'} - ${v.why}`);
