// Batch-wise Item-Level Inventory upload (2026-11-30): validate + preview, apply in ONE transaction after a DB snapshot, per-row undo.
// Strict isolation: only items listed in the file are ever read for writing - nothing is swept, zeroed or deactivated.
// Stock is SET to the file's stock_qty; the signed difference is posted as one 'ADJUST' stock_movements row (reference INV-IMPORT-<batch>) so
// IN / OUT totals and PO received-quantity sums (movement_type 'IN') stay untouched. Takes the db wrapper as an argument (no require cycle).
'use strict';
const fs = require('fs');
const path = require('path');
const XLSX = require('xlsx');

const TEMPLATE_COLUMNS = ['item_code', 'item_name', 'category', 'unit', 'hsn_code', 'stock_qty', 'min_stock', 'location'];
const PREVIEW_TTL_MINUTES = 60;
const sqlQuote = (p) => String(p).replace(/'/g, "''");
const s = (v) => String(v === undefined || v === null ? '' : v).trim();
const normHeader = (h) => s(h).toLowerCase().replace(/[\s-]+/g, '_');

function parseWorkbook(buffer) {
  let wb;
  try { wb = XLSX.read(buffer, { type: 'buffer' }); } catch (e) { throw new Error('Could not read that file as an Excel workbook.'); }
  if (!wb.SheetNames.length) throw new Error('The workbook has no sheets.');
  const raw = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, defval: '', blankrows: false });
  if (!raw.length) throw new Error('The first sheet is empty.');
  const headers = raw[0].map(normHeader);
  const missing = ['item_code', 'stock_qty'].filter(h => !headers.includes(h));
  if (missing.length) throw new Error(`Missing required column(s): ${missing.join(', ')}. Download the template for the exact headers.`);
  const unknown = headers.filter(h => h && !TEMPLATE_COLUMNS.includes(h));
  const rows = raw.slice(1).map((cells, i) => {
    const o = { _row: i + 2 };
    headers.forEach((h, c) => { if (h) o[h] = cells[c]; });
    return o;
  }).filter(r => TEMPLATE_COLUMNS.some(c => s(r[c]) !== ''));
  return { rows, unknownHeaders: unknown };
}

function parseQty(v) {
  if (s(v) === '') return { err: 'is blank' };
  const n = Number(String(v).replace(/,/g, ''));
  if (!Number.isFinite(n)) return { err: `"${s(v)}" is not a number` };
  if (n < 0) return { err: 'is negative' };
  return { n };
}

// Read-only: builds the plan. Never writes.
function buildPlan(db, parsed, { createMissing }) {
  const find = db.prepare('SELECT * FROM items WHERE item_code = ?');
  const findCI = db.prepare('SELECT item_code FROM items WHERE LOWER(item_code) = LOWER(?)');
  const counts = new Map();
  parsed.rows.forEach(r => { const k = s(r.item_code).toLowerCase(); if (k) counts.set(k, (counts.get(k) || 0) + 1); });
  const out = [];
  for (const r of parsed.rows) {
    const code = s(r.item_code);
    const e = [], w = [];
    const row = { row: r._row, item_code: code, name: s(r.item_name), action: 'update', current: null, new_stock: null, delta: null, changes: [], errors: e, warnings: w };
    if (!code) e.push('item_code is blank');
    else if (counts.get(code.toLowerCase()) > 1) e.push(`item_code "${code}" appears ${counts.get(code.toLowerCase())} times in this file - keep one row per item`);
    const q = parseQty(r.stock_qty);
    if (q.err) e.push(`stock_qty ${q.err}`); else row.new_stock = q.n;
    let minStock = null;
    if (s(r.min_stock) !== '') {
      const m = parseQty(r.min_stock);
      if (m.err) e.push(`min_stock ${m.err}`); else minStock = m.n;
    }
    const unit = s(r.unit), category = s(r.category), hsn = s(r.hsn_code), location = s(r.location), name = s(r.item_name);
    const existing = code ? find.get(code) : null;
    if (code && !existing) {
      const ci = findCI.get(code);
      if (ci) e.push(`no item with code "${code}", but "${ci.item_code}" exists - check the capitalisation`);
      else if (!createMissing) e.push(`item_code "${code}" is not in the Item Master (turn on "Create new items" to add it)`);
      else {
        row.action = 'create';
        if (!name) e.push('item_name is required to create a new item');
        if (!unit) w.push('no unit given - will be created with "Nos"');
        row.current = 0;
        row.create = { name, unit: unit || 'Nos', category: category || null, hsn_code: hsn || null, location: location || null, reorder_level: minStock === null ? 0 : minStock };
      }
    } else if (existing) {
      row.item_id = existing.id;
      row.name = existing.name;
      row.current = Number(existing.current_stock) || 0;
      if (unit && existing.unit && unit.toLowerCase() !== String(existing.unit).toLowerCase()) e.push(`unit "${unit}" differs from the item's unit "${existing.unit}" - fix the file (an item with stock history cannot silently change unit)`);
      if (!unit && !existing.unit) w.push('item has no unit on file and none given');
      if (row.current !== 0 && row.new_stock !== null && row.current !== row.new_stock) w.push(`existing stock ${row.current} will be overwritten with ${row.new_stock}`);
      if (existing.status && existing.status !== 'Approved') w.push(`item status is "${existing.status}"`);
      // Non-blanking master updates, same rule as the Item Master bulk upload.
      const chg = (label, field, val, old) => { if (val !== '' && val !== null && String(val) !== String(old ?? '')) row.changes.push({ field, label, from: old ?? null, to: val }); };
      chg('Name', 'name', name, existing.name);
      chg('Category', 'category', category, existing.category);
      chg('HSN', 'hsn_code', hsn, existing.hsn_code);
      chg('Location', 'location', location, existing.location);
      if (minStock !== null) chg('Min stock', 'reorder_level', minStock, existing.reorder_level);
    }
    if (row.new_stock !== null && row.current !== null) row.delta = Math.round((row.new_stock - row.current) * 1e6) / 1e6;
    out.push(row);
  }
  const summary = {
    total: out.length, update: out.filter(r => r.action === 'update' && !r.errors.length).length, create: out.filter(r => r.action === 'create' && !r.errors.length).length,
    errors: out.filter(r => r.errors.length).length, warnings: out.filter(r => r.warnings.length).length, unknownHeaders: parsed.unknownHeaders,
  };
  return { rows: out, summary };
}

function createPreview(db, { buffer, filename, createMissing, userId, now }) {
  const parsed = parseWorkbook(buffer);
  if (!parsed.rows.length) throw new Error('The file has a header row but no data rows.');
  const plan = buildPlan(db, parsed, { createMissing: !!createMissing });
  const info = db.prepare(`INSERT INTO inventory_import_batches (status, filename, created_by, created_at, create_missing, plan_json) VALUES ('Previewed', ?, ?, ?, ?, ?)`)
    .run(filename || null, userId, now, createMissing ? 1 : 0, JSON.stringify(plan));
  return { batch_id: info.lastInsertRowid, ...plan };
}

// Consistent snapshot of the database only (not uploads) via VACUUM INTO - same technique as lib/backup.js - into <backupDir>/inventory-imports/.
function takeSnapshot(db, backupDir, batchId, stamp) {
  const dir = path.join(backupDir, 'inventory-imports', `${stamp}-batch${batchId}`);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'erp.db');
  db.exec(`VACUUM INTO '${sqlQuote(file)}'`);
  return file;
}

function applyBatch(db, batchId, { userId, now, stamp, backupDir, generateItemBarcode }) {
  const batch = db.prepare('SELECT * FROM inventory_import_batches WHERE id = ?').get(batchId);
  if (!batch) throw Object.assign(new Error('Batch not found.'), { status: 404 });
  if (batch.status !== 'Previewed') throw Object.assign(new Error(`This batch is ${batch.status} - upload and preview the file again.`), { status: 400 });
  const ageMin = (Date.parse(String(now).replace(' ', 'T')) - Date.parse(String(batch.created_at).replace(' ', 'T'))) / 60000;
  if (ageMin > PREVIEW_TTL_MINUTES) throw Object.assign(new Error('This preview is more than an hour old - upload the file again to re-validate.'), { status: 400 });
  const plan = JSON.parse(batch.plan_json);
  if (plan.rows.some(r => r.errors.length)) throw Object.assign(new Error('The file still has errors - fix them and upload again.'), { status: 400 });
  // Re-check against the live data: anything that moved since the preview invalidates it.
  for (const r of plan.rows) {
    if (r.action === 'update') {
      const it = db.prepare('SELECT current_stock FROM items WHERE id = ?').get(r.item_id);
      if (!it || (Number(it.current_stock) || 0) !== r.current) throw Object.assign(new Error(`"${r.item_code}" changed since the preview (stock is now ${it ? it.current_stock : 'gone'}, preview saw ${r.current}) - upload the file again.`), { status: 409 });
    } else if (db.prepare('SELECT 1 FROM items WHERE item_code = ?').get(r.item_code)) {
      throw Object.assign(new Error(`"${r.item_code}" now exists in the Item Master - upload the file again.`), { status: 409 });
    }
  }
  const snapshotPath = takeSnapshot(db, backupDir, batchId, stamp); // before ANY write; a failure here aborts the import
  const startMovement = db.prepare('SELECT COALESCE(MAX(id), 0) as m FROM stock_movements').get().m;
  let updated = 0, created = 0;
  db.transaction(() => {
    const insMove = db.prepare(`INSERT INTO stock_movements (item_id, movement_type, quantity, reference, moved_by, moved_at) VALUES (?, 'ADJUST', ?, ?, ?, ?)`);
    const insRow = db.prepare('INSERT INTO inventory_import_rows (batch_id, item_id, item_code, created, before_json, new_stock, movement_id) VALUES (?,?,?,?,?,?,?)');
    for (const r of plan.rows) {
      let itemId = r.item_id, before = null;
      if (r.action === 'create') {
        const c = r.create;
        const info = db.prepare('INSERT INTO items (item_code, name, unit, category, reorder_level, hsn_code, location, current_stock) VALUES (?,?,?,?,?,?,?,0)')
          .run(r.item_code, c.name, c.unit, c.category, c.reorder_level, c.hsn_code, c.location);
        itemId = info.lastInsertRowid;
        db.prepare('UPDATE items SET barcode = ? WHERE id = ?').run(generateItemBarcode(itemId), itemId);
        created++;
      } else {
        const it = db.prepare('SELECT name, category, hsn_code, location, reorder_level, current_stock FROM items WHERE id = ?').get(itemId);
        before = it;
        const sets = [], vals = [];
        r.changes.forEach(ch => { sets.push(`${ch.field} = ?`); vals.push(ch.to); });
        if (sets.length) db.prepare(`UPDATE items SET ${sets.join(', ')} WHERE id = ?`).run(...vals, itemId);
        updated++;
      }
      db.prepare('UPDATE items SET current_stock = ? WHERE id = ?').run(r.new_stock, itemId);
      let movementId = null;
      if (r.delta) movementId = insMove.run(itemId, r.delta, `INV-IMPORT-${batchId}`, userId, now).lastInsertRowid;
      insRow.run(batchId, itemId, r.item_code, r.action === 'create' ? 1 : 0, before ? JSON.stringify(before) : null, r.new_stock, movementId);
    }
    db.prepare(`UPDATE inventory_import_batches SET status = 'Applied', applied_by = ?, applied_at = ?, snapshot_path = ?, updated_count = ?, created_count = ?, start_movement_id = ? WHERE id = ?`)
      .run(userId, now, snapshotPath, updated, created, startMovement, batchId);
    db.prepare('INSERT INTO audit_log (user_id, action, entity_type, entity_id, details) VALUES (?,?,?,?,?)')
      .run(userId, 'inventory_import_applied', 'inventory_import', batchId, `${batch.filename || 'file'}: ${updated} updated, ${created} created; snapshot ${snapshotPath}`);
  })();
  return { updated, created, snapshot_path: snapshotPath };
}

// Rows referencing an item through any foreign key (excluding the import's own bookkeeping and the movement ledger).
function itemFkReferences(db, itemId) {
  let n = 0;
  for (const t of db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map(r => r.name)) {
    if (['stock_movements', 'inventory_import_rows', 'items'].includes(t)) continue;
    for (const fk of db.prepare(`PRAGMA foreign_key_list(${t})`).all()) {
      if (fk.table === 'items') n += db.prepare(`SELECT COUNT(*) as n FROM ${t} WHERE ${fk.from} = ?`).get(itemId).n;
    }
  }
  return n;
}

// Why this batch cannot be rolled back right now (null = it can). Used by the history list and re-checked by rollbackBatch itself.
function rollbackBlocker(db, batch) {
  if (batch.status !== 'Applied') return `batch is ${batch.status}`;
  const rows = db.prepare('SELECT * FROM inventory_import_rows WHERE batch_id = ?').all(batch.id);
  const ref = `INV-IMPORT-${batch.id}`;
  for (const r of rows) {
    const later = db.prepare(`SELECT COUNT(*) as n FROM stock_movements WHERE item_id = ? AND id > ? AND COALESCE(reference, '') != ?`).get(r.item_id, batch.start_movement_id || 0, ref).n;
    if (later) return `"${r.item_code}" has had ${later} stock movement(s) since this import (receipts / issues / another import)`;
    const it = db.prepare('SELECT current_stock FROM items WHERE id = ?').get(r.item_id);
    if (!it) return `"${r.item_code}" no longer exists`;
    if ((Number(it.current_stock) || 0) !== r.new_stock) return `"${r.item_code}" stock is now ${it.current_stock}, not the ${r.new_stock} this import set`;
    if (r.created && itemFkReferences(db, r.item_id)) return `item "${r.item_code}" created by this import is already used by other documents`;
  }
  return null;
}

function rollbackBatch(db, batchId, { userId, now }) {
  const batch = db.prepare('SELECT * FROM inventory_import_batches WHERE id = ?').get(batchId);
  if (!batch) throw Object.assign(new Error('Batch not found.'), { status: 404 });
  const blocker = rollbackBlocker(db, batch);
  if (blocker) throw Object.assign(new Error(`Cannot roll this import back: ${blocker}.`), { status: 409 });
  const rows = db.prepare('SELECT * FROM inventory_import_rows WHERE batch_id = ?').all(batchId);
  db.transaction(() => {
    for (const r of rows) {
      if (r.movement_id) db.prepare('DELETE FROM stock_movements WHERE id = ?').run(r.movement_id);
      if (r.created) db.prepare('DELETE FROM items WHERE id = ?').run(r.item_id);
      else {
        const b = JSON.parse(r.before_json);
        db.prepare('UPDATE items SET name = ?, category = ?, hsn_code = ?, location = ?, reorder_level = ?, current_stock = ? WHERE id = ?')
          .run(b.name, b.category, b.hsn_code, b.location, b.reorder_level, b.current_stock, r.item_id);
      }
    }
    db.prepare(`UPDATE inventory_import_batches SET status = 'RolledBack', rolled_back_by = ?, rolled_back_at = ? WHERE id = ?`).run(userId, now, batchId);
    db.prepare('INSERT INTO audit_log (user_id, action, entity_type, entity_id, details) VALUES (?,?,?,?,?)')
      .run(userId, 'inventory_import_rolled_back', 'inventory_import', batchId, `${rows.length} item(s) restored to their pre-import state`);
  })();
  return { restored: rows.length };
}

function buildTemplate() {
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.json_to_sheet([{ item_code: 'ITM-1001', item_name: 'MS Angle 40x40x5mm', category: 'Raw Material', unit: 'Kg', hsn_code: '7216', stock_qty: 250, min_stock: 100, location: 'Rack A-1' }], { header: TEMPLATE_COLUMNS });
  ws['!cols'] = TEMPLATE_COLUMNS.map(() => ({ wch: 18 }));
  XLSX.utils.book_append_sheet(wb, ws, 'Inventory');
  const notes = XLSX.utils.aoa_to_sheet([
    ['Notes'],
    ['One row per item. item_code is the key and must be unique in the file. stock_qty is the balance the item should have after the upload (not a change), and must be 0 or more.'],
    ['Only the items listed here are touched. Anything not in the file is left exactly as it is.'],
    ['item_name, category, unit, hsn_code, min_stock and location: a filled cell updates the item; a blank cell keeps what is on file. A unit that differs from the item\'s unit is rejected.'],
    ['Unknown item codes are errors unless "Create new items" is ticked; a new item needs item_name. Barcodes are generated automatically - do not add a barcode column.'],
  ]);
  XLSX.utils.book_append_sheet(wb, notes, 'Notes');
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
}

module.exports = { TEMPLATE_COLUMNS, createPreview, applyBatch, rollbackBatch, rollbackBlocker, buildTemplate };
