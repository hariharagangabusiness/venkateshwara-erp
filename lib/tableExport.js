const XLSX = require('xlsx');
const { db } = require('../db');

// Exclude-list, not an include-list: "any ERP data table" (per the ask)
// should stay true as new tables get added, without someone having to
// remember to whitelist each one. Only these few are blocked outright -
// credentials, or internal access-control plumbing that isn't business data.
const EXCLUDED_TABLES = new Set([
  'users',                  // password_hash must never leave the system as a flat file
  'settings',               // generic key-value store - may hold SMTP/API credentials
  'permissions', 'role_permissions', 'roles', 'role_page_access', 'role_access_configured', 'extra_page_access', // ACL config, not business data
]);

// Sales Order money columns per table. Without so.view_amounts the column (and its header) stays but every cell is blank, so
// downstream column positions never shift.
const FIN = ['taxable_value', 'cgst', 'sgst', 'igst', 'total_value'];
const SO_MONEY_COLUMNS = {
  sales_orders: ['order_value', 'abg_amount', 'pbg_amount', 'po_abg_amount', 'po_pbg_amount'],
  sales_order_items: ['rate', 'value', 'gst_rate', 'unit_price', 'discount_amount'],
  proforma_invoices: [...FIN, 'packing_forwarding_amount', 'advance_received', 'courier_charges_amount', 'insurance_amount', 'advance_claim_amount', 'advance_claim_percent'],
  proforma_invoice_items: ['taxable_value', 'gst_rate', 'rate'],
  sales_invoices: FIN,
  sales_invoice_items: ['rate', 'taxable_value', 'gst_rate'],
  sales_credit_notes: FIN,
  payment_receipts: ['amount'],
};

function listExportableTables() {
  return db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`).all()
    .map(r => r.name).filter(t => !EXCLUDED_TABLES.has(t)).sort();
}

// Every raw column as-is - FKs, status codes, timestamps included - for
// deep-dive external analysis (Power BI, Python/pandas). No formatting,
// joins, or column renaming: that's what the app's own report pages are for.
function exportTableXlsx(res, table, { soAmounts = true } = {}) {
  if (!listExportableTables().includes(table)) {
    return res.status(404).json({ error: 'Unknown or non-exportable table' });
  }
  const rows = db.prepare(`SELECT * FROM ${table}`).all(); // table is whitelist-checked above, never raw user input in the query
  const masked = !soAmounts && SO_MONEY_COLUMNS[table];
  if (masked) rows.forEach(r => masked.forEach(c => { if (c in r) r[c] = null; }));
  const wb = XLSX.utils.book_new();
  const ws = rows.length ? XLSX.utils.json_to_sheet(rows) : XLSX.utils.aoa_to_sheet([['(no rows)']]);
  XLSX.utils.book_append_sheet(wb, ws, table.slice(0, 31));
  const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  res.setHeader('Content-Disposition', `attachment; filename="${table}_full_export.xlsx"`);
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.send(buf);
}

module.exports = { listExportableTables, exportTableXlsx };
