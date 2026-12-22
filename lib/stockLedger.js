// Stock ledger (2026-11-30): ONE shared reader for the per-item Stock History modal and the Consolidated Stock Issue & In report, plus their
// CSV / Excel exports. It reads only real `stock_movements` rows (GRN, issues, challans, service, adjustments - every writer posts a row), so
// nothing is unioned in from another table and nothing can be counted twice.
//   * Balances are anchored BACKWARDS from items.current_stock, so Opening + In - Out + Adjust = Closing always holds; items whose balance was
//     never recorded as a movement show the difference as a visible "legacy / unrecorded opening" amount.
//   * Valuation (unit rate / value) is computed ONLY when the caller passes canSeeValuation = true; otherwise those fields are never created, so
//     they cannot reach JSON, the UI, or an export. Cost = running weighted average of received stock with a known PO rate (rate less discount).
// Takes the db wrapper as an argument (no require cycle).
'use strict';
const XLSX = require('xlsx');
const { formatDate } = require('./dateFormat');

const SUB_LABELS = {
  GRN: 'GRN', CHALLAN_RETURN: 'Challan Return', RETURN: 'Sales Return', MANUAL_IN: 'Manual Stock In',
  ISSUE: 'Issue (Job Card / Project / Dept)', CHALLAN_OUT: 'Challan', SERVICE_OUT: 'Service Center', MANUAL_OUT: 'Manual Stock Out',
  IMPORT_ADJUST: 'Inventory Upload', CHALLAN_EDIT: 'Challan Edit (approved)', MANUAL_ADJUST: 'Adjustment',
};
const r6 = (n) => Math.round(n * 1e6) / 1e6;
const signed = (r) => (r.movement_type === 'OUT' ? -Number(r.quantity) : Number(r.quantity)); // IN +, OUT -, ADJUST is stored signed
const dayOf = (r) => String(r.moved_at || '').slice(0, 10);

function classify(r) {
  if (r.sub_type) return r.sub_type;
  const ref = String(r.reference || '');
  if (r.movement_type === 'ADJUST') return ref.startsWith('INV-IMPORT-') ? 'IMPORT_ADJUST' : 'MANUAL_ADJUST';
  if (r.movement_type === 'IN') {
    if (ref.startsWith('PO#')) return 'GRN';
    if (ref.startsWith('CHALLAN-RET#')) return 'CHALLAN_RETURN';
    if (ref.startsWith('SalesReturn#')) return 'RETURN';
    return 'MANUAL_IN';
  }
  if (ref.startsWith('CHALLAN#')) return 'CHALLAN_OUT';
  if (r.service_center_id) return 'SERVICE_OUT';
  if (ref.startsWith('JobCard#') || ref.startsWith('Project#') || r.project_id || r.department_id) return 'ISSUE';
  return 'MANUAL_OUT';
}

function sourceLabel(r) {
  const t = r.movement_type;
  if (r.sub === 'CHALLAN_OUT') return `${t} · ${r.is_returnable ? 'Returnable' : 'Non-Returnable'} Challan`;
  if (r.sub === 'CHALLAN_RETURN') return `${t} · Challan Return (Job Work)`;
  if (r.sub === 'ISSUE') return `${t} · ${String(r.reference || '').startsWith('JobCard#') ? 'Job Card Issue' : 'Issue'}`;
  return `${t} · ${SUB_LABELS[r.sub] || r.sub}`;
}

const MOVEMENT_SQL = `
  SELECT sm.id, sm.item_id, sm.movement_type, sm.quantity, sm.reference, sm.sub_type, sm.moved_at, sm.project_id, sm.department_id, sm.client_id,
    sm.service_center_id, sm.challan_id, sm.moved_by,
    i.item_code, i.name AS item_name, i.unit, i.category, i.current_stock,
    d.name AS department_name, p.project_code, c.name AS client_name, sc.name AS service_center_name, u.full_name AS user_name,
    po.po_no, po.rate AS po_rate, po.discount_percent AS po_discount, v.name AS vendor_name,
    ch.challan_no, ch.is_returnable, ch.consignee_name
  FROM stock_movements sm
  JOIN items i ON i.id = sm.item_id
  LEFT JOIN departments d ON d.id = sm.department_id
  LEFT JOIN projects p ON p.id = sm.project_id
  LEFT JOIN clients c ON c.id = sm.client_id
  LEFT JOIN service_centers sc ON sc.id = sm.service_center_id
  LEFT JOIN users u ON u.id = sm.moved_by
  LEFT JOIN purchase_orders po ON sm.reference = 'PO#' || po.id
  LEFT JOIN vendors v ON v.id = po.vendor_id
  LEFT JOIN challans ch ON ch.id = sm.challan_id`;

function partyOf(r) {
  const bits = [];
  if (r.vendor_name) bits.push(r.vendor_name);
  if (r.consignee_name && r.sub.startsWith('CHALLAN')) bits.push(r.consignee_name);
  if (r.client_name) bits.push(r.client_name);
  if (r.department_name) bits.push(r.department_name);
  if (r.project_code) bits.push(r.project_code);
  if (r.service_center_name) bits.push(r.service_center_name);
  return bits.join(' / ');
}
function docNoOf(r) {
  if (r.po_no) return r.po_no;
  if (r.challan_no) return r.challan_no;
  return r.reference || '';
}

// Rows of ONE item, oldest first: classifies, anchors the running balance, and (only when withCost) values every row.
function enrichItem(rows, currentStock, withCost) {
  const net = rows.reduce((s, r) => s + signed(r), 0);
  let bal = Number(currentStock || 0) - net;
  const legacyOpening = r6(bal);
  let cq = 0, cv = 0;
  const avg = () => (cq > 1e-9 ? cv / cq : null);
  for (const r of rows) {
    r.sub = classify(r);
    const q = Math.abs(Number(r.quantity));
    bal = r6(bal + signed(r));
    r.running_balance = bal;
    if (!withCost) continue;
    let rate = null;
    const increases = r.movement_type === 'IN' || (r.movement_type === 'ADJUST' && Number(r.quantity) > 0);
    if (increases) {
      rate = r.sub === 'GRN' && Number(r.po_rate) > 0 ? Number(r.po_rate) * (1 - (Number(r.po_discount) || 0) / 100) : avg();
      if (rate !== null) { cq += q; cv += q * rate; }
    } else {
      rate = avg();
      if (rate !== null) { const take = Math.min(q, cq); cq -= take; cv -= take * rate; if (cq < 1e-9) { cq = 0; cv = 0; } }
    }
    r.unit_rate = rate === null ? null : r6(rate);
    r.line_value = rate === null ? null : r6(q * rate);
    const a = avg();
    r.avg_after = a === null ? null : r6(a);
    r.closing_value = a === null ? null : r6(Math.max(bal, 0) * a);
  }
  return { legacyOpening, avgFinal: avg() };
}

function shapeRow(r, withCost) {
  const out = {
    id: r.id, item_id: r.item_id, item_code: r.item_code, item_name: r.item_name, unit: r.unit, category: r.category,
    date: r.moved_at, movement_type: r.movement_type, sub_type: r.sub, source_label: sourceLabel(r),
    reference: docNoOf(r), party: partyOf(r), department: r.department_name || null, project: r.project_code || null,
    qty_in: r.movement_type === 'IN' || (r.movement_type === 'ADJUST' && Number(r.quantity) > 0) ? Math.abs(Number(r.quantity)) : 0,
    qty_out: r.movement_type === 'OUT' || (r.movement_type === 'ADJUST' && Number(r.quantity) < 0) ? Math.abs(Number(r.quantity)) : 0,
    running_balance: r.running_balance, user: r.user_name || null,
    returnable: r.sub === 'CHALLAN_OUT' || r.sub === 'CHALLAN_RETURN' ? !!r.is_returnable : null,
  };
  if (withCost) { out.unit_rate = r.unit_rate; out.line_value = r.line_value; out.closing_value = r.closing_value; }
  return out;
}

function rowPassesFilters(r, f) {
  const d = dayOf(r);
  if (f.from && d < f.from) return false;
  if (f.to && d > f.to) return false;
  if (f.type && f.type !== 'ALL' && r.movement_type !== f.type) return false;
  if (f.subType && !String(f.subType).split(',').includes(r.sub)) return false;
  if (f.returnable && !((r.sub === 'CHALLAN_OUT' || r.sub === 'CHALLAN_RETURN') && r.is_returnable)) return false;
  if (f.departmentId && Number(r.department_id) !== Number(f.departmentId)) return false;
  if (f.projectId && Number(r.project_id) !== Number(f.projectId)) return false;
  if (f.search) {
    const q = String(f.search).toLowerCase();
    const hay = [r.item_code, r.item_name, r.reference, r.po_no, r.challan_no, partyOf(r)].join(' ').toLowerCase();
    if (!hay.includes(q)) return false;
  }
  return true;
}

// ---------------- per-item ledger ----------------
function itemLedger(db, itemId, f, canSeeValuation) {
  const item = db.prepare('SELECT * FROM items WHERE id = ?').get(itemId);
  if (!item) return null;
  const rows = db.prepare(`${MOVEMENT_SQL} WHERE sm.item_id = ? ORDER BY sm.moved_at ASC, sm.id ASC`).all(itemId);
  const { legacyOpening, avgFinal } = enrichItem(rows, item.current_stock, canSeeValuation);
  const inRange = rows.filter(r => rowPassesFilters(r, { from: f.from, to: f.to }));
  const sum = (pred) => r6(inRange.filter(pred).reduce((s, r) => s + Math.abs(Number(r.quantity)), 0));
  const summary = {
    total_in: sum(r => r.movement_type === 'IN'), total_out: sum(r => r.movement_type === 'OUT'),
    net_adjust: r6(inRange.filter(r => r.movement_type === 'ADJUST').reduce((s, r) => s + Number(r.quantity), 0)),
    current_stock: Number(item.current_stock) || 0, legacy_opening: legacyOpening,
  };
  if (canSeeValuation) {
    summary.current_stock_value = avgFinal === null ? null : r6(Math.max(summary.current_stock, 0) * avgFinal);
    summary.avg_cost = avgFinal === null ? null : r6(avgFinal);
    summary.total_in_value = r6(inRange.filter(r => r.movement_type === 'IN').reduce((s, r) => s + (r.line_value || 0), 0));
    summary.total_out_value = r6(inRange.filter(r => r.movement_type === 'OUT').reduce((s, r) => s + (r.line_value || 0), 0));
  }
  const shown = rows.filter(r => rowPassesFilters(r, f)).reverse().map(r => shapeRow(r, canSeeValuation));
  return { item: { id: item.id, item_code: item.item_code, name: item.name, unit: item.unit, category: item.category }, summary, rows: shown };
}

// ---------------- consolidated report ----------------
function consolidated(db, f, canSeeValuation) {
  const where = [], params = [];
  if (f.category) { where.push('i.category = ?'); params.push(f.category); }
  if (f.itemId) { where.push('i.id = ?'); params.push(f.itemId); }
  const items = db.prepare(`SELECT * FROM items i ${where.length ? 'WHERE ' + where.join(' AND ') : ''}`).all(...params);
  const byId = new Map(items.map(i => [i.id, i]));
  const all = db.prepare(`${MOVEMENT_SQL} ORDER BY sm.moved_at ASC, sm.id ASC`).all().filter(r => byId.has(r.item_id));
  const grouped = new Map();
  all.forEach(r => { if (!grouped.has(r.item_id)) grouped.set(r.item_id, []); grouped.get(r.item_id).push(r); });
  const movementFilters = !!(f.type && f.type !== 'ALL') || !!f.subType || !!f.returnable || !!f.departmentId || !!f.projectId;
  const reconcilable = !movementFilters;
  const itemSummary = [];
  const txRows = [];
  for (const [itemId, rows] of grouped) {
    const item = byId.get(itemId);
    const { legacyOpening } = enrichItem(rows, item.current_stock, canSeeValuation);
    const passing = rows.filter(r => rowPassesFilters(r, f));
    // Item-level search narrows items in the summary; the transaction list searches references / parties too (rowPassesFilters above).
    if (!passing.length) continue;
    passing.forEach(r => txRows.push(r));
    const before = f.from ? rows.filter(r => dayOf(r) < f.from) : [];
    const upto = f.to ? rows.filter(r => dayOf(r) <= f.to) : rows;
    const last = (arr) => (arr.length ? arr[arr.length - 1] : null);
    const openRow = last(before), closeRow = last(upto);
    const opening = openRow ? openRow.running_balance : (f.from ? legacyOpening : legacyOpening);
    const closing = closeRow ? closeRow.running_balance : legacyOpening;
    const inQty = r6(passing.filter(r => r.movement_type === 'IN').reduce((s, r) => s + Number(r.quantity), 0));
    const outQty = r6(passing.filter(r => r.movement_type === 'OUT').reduce((s, r) => s + Number(r.quantity), 0));
    const adj = r6(passing.filter(r => r.movement_type === 'ADJUST').reduce((s, r) => s + Number(r.quantity), 0));
    const row = { item_id: itemId, item_code: item.item_code, item_name: item.name, unit: item.unit, category: item.category,
      opening_stock: reconcilable ? r6(opening) : null, total_in: inQty, total_out: outQty, net_adjust: adj, closing_stock: reconcilable ? r6(closing) : null,
      legacy_opening: legacyOpening, current_stock: Number(item.current_stock) || 0 };
    if (canSeeValuation) {
      row.avg_cost = closeRow ? closeRow.avg_after : null;
      row.closing_value = reconcilable && row.avg_cost !== null ? r6(Math.max(closing, 0) * row.avg_cost) : null;
      row.opening_value = reconcilable && openRow && openRow.avg_after !== null ? r6(Math.max(opening, 0) * openRow.avg_after) : null;
      row.in_value = r6(passing.filter(r => r.movement_type === 'IN').reduce((s, r) => s + (r.line_value || 0), 0));
      row.out_value = r6(passing.filter(r => r.movement_type === 'OUT').reduce((s, r) => s + (r.line_value || 0), 0));
    }
    itemSummary.push(row);
  }
  txRows.sort((a, b) => (a.moved_at === b.moved_at ? b.id - a.id : (a.moved_at < b.moved_at ? 1 : -1)));
  itemSummary.sort((a, b) => String(a.item_code || '').localeCompare(String(b.item_code || '')));
  const sumBy = (arr, k) => r6(arr.reduce((s, r) => s + (r[k] || 0), 0));
  const summary = {
    items: itemSummary.length, transactions: txRows.length, reconcilable,
    total_in: sumBy(itemSummary, 'total_in'), total_out: sumBy(itemSummary, 'total_out'), net_adjust: sumBy(itemSummary, 'net_adjust'),
    opening_stock: reconcilable ? sumBy(itemSummary, 'opening_stock') : null, closing_stock: reconcilable ? sumBy(itemSummary, 'closing_stock') : null,
    legacy_opening_items: itemSummary.filter(r => Math.abs(r.legacy_opening) > 1e-6).length,
  };
  if (canSeeValuation) {
    summary.total_in_value = sumBy(itemSummary, 'in_value'); summary.total_out_value = sumBy(itemSummary, 'out_value');
    summary.closing_value = reconcilable ? sumBy(itemSummary, 'closing_value') : null;
  }
  const LIMIT = 5000;
  return { summary, itemSummary, rows: txRows.slice(0, LIMIT).map(r => shapeRow(r, canSeeValuation)), truncated: txRows.length > LIMIT };
}

// ---------------- exports ----------------
const csvCell = (v) => { const s = v === null || v === undefined ? '' : String(v); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
const toCsv = (aoa) => '﻿' + aoa.map(r => r.map(csvCell).join(',')).join('\r\n');
const fmtD = (d) => formatDate(d);

function ledgerHeader(canSeeValuation) {
  const h = ['Date', 'Type', 'Source', 'Reference', 'Party / Dept / Project', 'In Qty', 'Out Qty', 'Running Balance', 'User'];
  return canSeeValuation ? [...h, 'Unit Rate', 'Value', 'Closing Value'] : h;
}
function ledgerLine(r, canSeeValuation) {
  const base = [fmtD(r.date), r.movement_type, r.source_label, r.reference, r.party, r.qty_in || '', r.qty_out || '', r.running_balance, r.user || ''];
  return canSeeValuation ? [...base, r.unit_rate ?? '', r.line_value ?? '', r.closing_value ?? ''] : base;
}
function packAoa(aoaSheets, format, baseName) {
  if (format === 'csv') return { buffer: Buffer.from(toCsv(aoaSheets[0].aoa), 'utf8'), ext: 'csv', contentType: 'text/csv; charset=utf-8' };
  const wb = XLSX.utils.book_new();
  aoaSheets.forEach(sh => {
    const ws = XLSX.utils.aoa_to_sheet(sh.aoa);
    ws['!cols'] = (sh.aoa[sh.headerRow || 0] || []).map((_, c) => ({ wch: c === 4 || c === 2 ? 34 : 16 }));
    XLSX.utils.book_append_sheet(wb, ws, sh.name);
  });
  return { buffer: XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }), ext: 'xlsx', contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', baseName };
}

function itemLedgerExport(data, canSeeValuation, format, filterText, company, generatedOn) {
  const s = data.summary;
  const head = [
    [company.trade_name || company.legal_name || 'Venkateshwara Engineers'], [`Stock History - ${data.item.item_code || ''} ${data.item.name}`], [`Filters: ${filterText}`], [`Generated: ${fmtD(generatedOn)}`],
    ['Total In', s.total_in, 'Total Out', s.total_out, 'Net Adjust', s.net_adjust, 'Current Stock', s.current_stock, ...(canSeeValuation ? ['Stock Value', s.current_stock_value ?? ''] : [])], [],
  ];
  const aoa = [...head, ledgerHeader(canSeeValuation), ...data.rows.map(r => ledgerLine(r, canSeeValuation))];
  return packAoa([{ name: 'Stock History', aoa, headerRow: head.length }], format);
}

function consolidatedExport(data, canSeeValuation, format, filterText, company, generatedOn) {
  const s = data.summary;
  const head = [[company.trade_name || company.legal_name || 'Venkateshwara Engineers'], ['Consolidated Stock Issue & In Report'], [`Filters: ${filterText}`], [`Generated: ${fmtD(generatedOn)}`], []];
  const txHeader = ['Date', 'Item Code', 'Item', 'Type', 'Source', 'Reference', 'Party / Dept / Project', 'In Qty', 'Out Qty', 'User', ...(canSeeValuation ? ['Unit Rate', 'Value'] : [])];
  const txLines = data.rows.map(r => [fmtD(r.date), r.item_code, r.item_name, r.movement_type, r.source_label, r.reference, r.party, r.qty_in || '', r.qty_out || '', r.user || '', ...(canSeeValuation ? [r.unit_rate ?? '', r.line_value ?? ''] : [])]);
  const txFoot = [['Totals', '', '', '', '', '', '', s.total_in, s.total_out, '', ...(canSeeValuation ? ['', s.total_in_value + s.total_out_value > 0 ? `In ${s.total_in_value} / Out ${s.total_out_value}` : ''] : [])]];
  const sumHeader = ['Item Code', 'Item', 'Unit', 'Category', 'Opening', 'In', 'Out', 'Adjust', 'Closing', ...(canSeeValuation ? ['Avg Cost', 'In Value', 'Out Value', 'Closing Value'] : [])];
  const sumLines = data.itemSummary.map(r => [r.item_code, r.item_name, r.unit, r.category || '', r.opening_stock ?? 'n/a', r.total_in, r.total_out, r.net_adjust, r.closing_stock ?? 'n/a',
    ...(canSeeValuation ? [r.avg_cost ?? '', r.in_value, r.out_value, r.closing_value ?? ''] : [])]);
  const sumFoot = [['Totals', '', '', '', s.opening_stock ?? 'n/a', s.total_in, s.total_out, s.net_adjust, s.closing_stock ?? 'n/a', ...(canSeeValuation ? ['', s.total_in_value, s.total_out_value, s.closing_value ?? ''] : [])]];
  if (format === 'csv') return packAoa([{ aoa: [...head, txHeader, ...txLines, ...txFoot] }], 'csv');
  return packAoa([
    { name: 'Transactions', aoa: [...head, txHeader, ...txLines, ...txFoot], headerRow: head.length },
    { name: 'Item Summary', aoa: [...head, sumHeader, ...sumLines, ...sumFoot], headerRow: head.length },
  ], 'xlsx');
}

module.exports = { itemLedger, consolidated, itemLedgerExport, consolidatedExport, classify, SUB_LABELS };
