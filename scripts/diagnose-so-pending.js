#!/usr/bin/env node
// Read-only diagnostic for "this Sales Order still shows in the Pending
// Execution / pending orders list, but I think it shouldn't." Mirrors the
// exact logic of lib/soItems.js soPendingExecution()/soDispatchProgress()
// against the real DB, line by line, so the reason an order is still
// counted as open/pending is visible directly instead of guessed at.
// Never writes anything.
//
// Usage: node scripts/diagnose-so-pending.js <path-to-erp.db> <order_no>
'use strict';
const dbPath = process.argv[2];
const orderNo = process.argv[3];
if (!dbPath || !orderNo) {
  console.error('Usage: node scripts/diagnose-so-pending.js <path-to-erp.db> <order_no>');
  process.exit(1);
}
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync(dbPath, { readOnly: true });

const SO_OPEN_STATUSES = ['Confirmed', 'InProduction', 'PartiallyDispatched'];

const so = db.prepare('SELECT * FROM sales_orders WHERE order_no = ?').get(orderNo);
if (!so) {
  console.error(`No sales order found with order_no = ${orderNo}`);
  process.exit(1);
}
console.log(`Sales Order: ${so.order_no} (id ${so.id})`);
console.log(`  status: ${so.status}`);
console.log(`  order_value: ${so.order_value}`);
console.log(`  -> soPendingExecution() treats SO_OPEN_STATUSES = ${JSON.stringify(SO_OPEN_STATUSES)}`);
console.log(`  -> this order's status IS ${SO_OPEN_STATUSES.includes(so.status) ? '' : 'NOT '}in that open list.`);

if (!SO_OPEN_STATUSES.includes(so.status)) {
  console.log(`\nSince status "${so.status}" is not in SO_OPEN_STATUSES, soPendingExecution() returns { open: false }`);
  console.log('for this order regardless of its lines/dispatches. If it is still showing as pending in the UI/list,');
  console.log('the list is either stale-cached, filtering on something else, or this is a different row than expected.');
  process.exit(0);
}

const lines = db.prepare(`
  SELECT soi.id, soi.description, soi.unit, soi.quantity, soi.rate,
    COALESCE((SELECT SUM(fdi.quantity) FROM fg_dispatch_items fdi JOIN fg_dispatches fd ON fd.id = fdi.dispatch_id
      WHERE fdi.sales_order_item_id = soi.id AND fd.status = 'Dispatched'), 0) AS dispatched
  FROM sales_order_items soi WHERE soi.sales_order_id = ? ORDER BY soi.sort_order, soi.id
`).all(so.id);

if (!lines.length) {
  console.log('\nThis order has NO line items on file - soPendingExecution() cannot measure dispatch progress for');
  console.log('a line-less order, so it stays pending on status alone: { open: true, qty: null, value: order_value }.');
  process.exit(0);
}

console.log(`\n${lines.length} line item(s) (only fg_dispatches with status='Dispatched' count toward "done"):`);
let anyDispatched = false, anyPending = false;
for (const l of lines) {
  const qty = Number(l.quantity || 0);
  const done = Math.min(qty, Number(l.dispatched || 0));
  const left = Math.round((qty - done) * 1000) / 1000;
  if (done > 0) anyDispatched = true;
  if (left > 0.0001) anyPending = true;
  console.log(`  SO item #${l.id}: "${l.description}" qty=${qty} dispatched(Dispatched-status only)=${l.dispatched} -> done=${done} pendingQty=${left}`);
}
console.log(`\n=> anyDispatched=${anyDispatched}  anyLinePending=${anyPending}`);
console.log(`=> soPendingExecution() for this order: { open: ${anyPending}, ... } (open=true means it stays in the Pending Execution list)`);

console.log('\nAll fg_dispatches rows referencing this order (any status, not just Dispatched):');
const disps = db.prepare(`
  SELECT fd.id, fd.dispatch_no, fd.status, fd.created_at
  FROM fg_dispatches fd WHERE fd.sales_order_id = ? ORDER BY fd.id
`).all(so.id);
if (!disps.length) console.log('  (none at all)');
for (const d of disps) {
  console.log(`  DISP #${d.id} ${d.dispatch_no} status=${d.status} created_at=${d.created_at}`);
  const items = db.prepare('SELECT sales_order_item_id, quantity FROM fg_dispatch_items WHERE dispatch_id = ?').all(d.id);
  for (const it of items) console.log(`      -> SO item #${it.sales_order_item_id}: qty ${it.quantity}`);
}

console.log('\nIf a dispatch above is NOT status=Dispatched (e.g. Draft/PendingApproval/Cancelled), its quantity is');
console.log('NOT counted by soDispatchProgress(), so the line(s) it covers still show as pending in the list even');
console.log('though a dispatch document exists for them - the dispatch needs to be Approved (-> Dispatched) first.');
