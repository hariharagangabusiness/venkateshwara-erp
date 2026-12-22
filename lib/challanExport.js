// Line-item export of Store Challans (one row per challan line), grouped by Consignee.
// Filters mirror the Saved Challans screen; the screen and this export share the same rules.
const XLSX = require('xlsx');
const { formatDate } = require('./dateFormat');
const { withDue, isDate } = require('./returnableChallans');
const { localDateStr, localDateFromValue } = require('./dateUtil');

const csvCell = (v) => { const s = v === null || v === undefined ? '' : String(v); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
const norm = (s) => String(s || '').trim().toLowerCase();

function statusOf(c, partial) {
  if (!c.is_returnable) return 'Not returnable';
  if (c.received_back) return 'Received Back';
  return partial ? 'Partially Received' : 'Open';
}

const HEADER = ['Consignee', 'Challan No', 'Challan Date', 'Type', 'Returnable Status', 'Returnable', 'Expected Return Date', 'Due Date', 'Overdue Days',
  'From', 'To', 'Consignor', 'Consignor GSTIN', 'Consignor Address', 'Consignor Phone', 'Consignor State', 'Consignor State Code',
  'Consignee GSTIN', 'Consignee Address', 'Consignee Phone', 'Consignee State', 'Consignee State Code',
  'Vehicle', 'Transport Mode', 'Transporter', 'Distance (km)', 'E-Way Bill', 'PO / Reference', 'Project', 'Sales Order', 'Reason', 'GST Type',
  'Challan Value', 'CGST', 'SGST', 'IGST', 'Received Back On', 'Received Notes', 'Return Comments', 'Created By', 'Created At',
  'Line No', 'Item Code', 'Description', 'HSN', 'Qty', 'Unit', 'Rate', 'GST %', 'GST Amount', 'Line Value', 'Returned Qty', 'Balance Qty'];

// f: { consignee, type, returnable: all|open|received|none, from, to, q } (all optional)
function loadRows(db, f = {}) {
  const challans = db.prepare(`
    SELECT c.*, u.full_name AS created_by_name, p.project_code, so.order_no AS so_no
    FROM challans c LEFT JOIN users u ON u.id = c.created_by LEFT JOIN projects p ON p.id = c.project_id
    LEFT JOIN sales_orders so ON so.id = c.sales_order_id`).all();
  const items = db.prepare(`
    SELECT ci.*, i.item_code FROM challan_items ci LEFT JOIN items i ON i.id = ci.item_id ORDER BY ci.challan_id, ci.sort_order, ci.id`).all();
  const byChallan = new Map();
  for (const it of items) { if (!byChallan.has(it.challan_id)) byChallan.set(it.challan_id, []); byChallan.get(it.challan_id).push(it); }
  const words = norm(f.q).split(/\s+/).filter(Boolean);
  const out = [];
  for (const raw of challans) {
    const lines = byChallan.get(raw.id) || [];
    const partial = lines.some(l => l.returned_qty > 0 && l.returned_qty < l.quantity);
    const c = withDue(raw);
    const status = statusOf(c, partial);
    const day = localDateFromValue(c.challan_date) || '';
    if (f.consignee && norm(c.consignee_name) !== norm(f.consignee)) continue;
    if (f.type && c.challan_type !== f.type) continue;
    if (f.returnable === 'open' && !(c.is_returnable && !c.received_back)) continue;
    if (f.returnable === 'received' && !(c.is_returnable && c.received_back)) continue;
    if (f.returnable === 'none' && c.is_returnable) continue;
    if (isDate(f.from) && day < f.from) continue;
    if (isDate(f.to) && day > f.to) continue;
    if (words.length) {
      const hay = norm([c.challan_no, c.vehicle_no, c.from_location, c.to_location, c.challan_type, c.consignee_name].join(' '));
      if (!words.every(w => hay.includes(w))) continue;
    }
    const head = [c.consignee_name || '(No consignee)', c.challan_no, formatDate(c.challan_date), c.challan_type, status, c.is_returnable ? 'Yes' : 'No',
      c.expected_return_date ? formatDate(c.expected_return_date) : '', c.due_date ? formatDate(c.due_date) : '', c.is_returnable ? c.overdue_days : '',
      c.from_location, c.to_location, c.consignor_name, c.consignor_gstin, c.consignor_address, c.consignor_phone, c.consignor_state, c.consignor_state_code,
      c.consignee_gstin, c.consignee_address, c.consignee_phone, c.consignee_state, c.consignee_state_code,
      c.vehicle_no, c.transport_mode, c.transporter_name, c.distance_km, c.eway_bill_no, c.po_no, c.project_code, c.so_no, c.reason, c.supply_type,
      c.total_value, c.cgst_amount, c.sgst_amount, c.igst_amount, c.received_at ? formatDate(c.received_at) : '', c.received_notes, c.return_comments, c.created_by_name, c.created_at];
    const mk = (l, n) => [...head, n, l?.item_code, l?.description, l?.hsn_code, l?.quantity, l?.unit, l?.rate, l?.gst_rate, l?.gst_amount, l?.value,
      l ? (l.returned_qty || 0) : '', l ? Math.max(0, (l.quantity || 0) - (l.returned_qty || 0)) : ''];
    const rows = lines.length ? lines.map((l, i) => mk(l, i + 1)) : [mk(null, '')]; // a challan with no lines still appears
    rows.forEach(r => out.push({ sortKey: [norm(c.consignee_name), day, c.challan_no || '', r[HEADER.indexOf('Line No')] || 0], row: r, challanId: c.id, status, value: c.total_value }));
  }
  out.sort((a, b) => { for (let i = 0; i < 4; i++) { if (a.sortKey[i] < b.sortKey[i]) return -1; if (a.sortKey[i] > b.sortKey[i]) return 1; } return 0; });
  return out;
}

function build(db, f, format) {
  const rows = loadRows(db, f);
  const consignee = f.consignee && rows.length ? rows[0].row[0] : f.consignee; // real spelling, not the typed filter
  const aoa = [HEADER, ...rows.map(r => r.row.map(v => v === undefined || v === null ? '' : v))];
  if (format === 'csv') return { buffer: Buffer.from('﻿' + aoa.map(r => r.map(csvCell).join(',')).join('\r\n'), 'utf8'), ext: 'csv', contentType: 'text/csv; charset=utf-8', count: rows.length, consignee };
  const sum = new Map();
  const qi = HEADER.indexOf('Qty');
  for (const r of rows) {
    const k = r.row[0];
    const s = sum.get(k) || { ids: new Set(), lines: 0, qty: 0, value: 0, open: new Set() };
    if (!s.ids.has(r.challanId)) { s.value += Number(r.value) || 0; if (r.status === 'Open' || r.status === 'Partially Received') s.open.add(r.challanId); }
    s.ids.add(r.challanId); s.lines++; s.qty += Number(r.row[qi]) || 0; sum.set(k, s);
  }
  const summary = [['Consignee', 'Challans', 'Line Items', 'Total Qty', 'Total Challan Value', 'Open Returnable Challans'],
    ...[...sum].map(([k, s]) => [k, s.ids.size, s.lines, s.qty, s.value, s.open.size])];
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet(aoa); ws['!cols'] = HEADER.map(() => ({ wch: 18 }));
  XLSX.utils.book_append_sheet(wb, ws, 'Line Items');
  const ss = XLSX.utils.aoa_to_sheet(summary); ss['!cols'] = summary[0].map((_, i) => ({ wch: i ? 18 : 34 }));
  XLSX.utils.book_append_sheet(wb, ss, 'Summary by Consignee');
  return { buffer: XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }), ext: 'xlsx', contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', count: rows.length, consignee };
}

function fileName(consignee, ext) {
  const [y, m, d] = localDateStr().split('-');
  const who = consignee ? String(consignee).replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'Consignee' : 'All_Consignees';
  return `${who}_Challan_Items_${d}-${m}-${y}.${ext}`;
}

module.exports = { build, loadRows, fileName, HEADER };
