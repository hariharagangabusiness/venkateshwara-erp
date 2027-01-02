// The item name / section of a Sales Order line, printed with its description on Proforma and Tax Invoices. It is copied onto the
// invoice line when the document is saved, so issued documents never change; lines saved before this have none.
const { esc, nl2br } = require('./pdfHtml');

// Map(sales_order_item_id -> name). The offer's title counts only while the order still reads its content from the offer.
function soLineNames(db, soId) {
  const rows = db.prepare(`
    SELECT soi.id, COALESCE(NULLIF(TRIM(soi.section_title), ''), CASE WHEN so.content_copied THEN NULL ELSE NULLIF(TRIM(oi.section_title), '') END, i.name) AS name
    FROM sales_order_items soi JOIN sales_orders so ON so.id = soi.sales_order_id
    LEFT JOIN offer_items oi ON oi.id = soi.source_offer_item_id LEFT JOIN items i ON i.id = soi.item_id
    WHERE soi.sales_order_id = ? ORDER BY soi.sort_order, soi.id`).all(soId);
  return new Map(rows.map(r => [r.id, r.name || null]));
}
// An invoice line tied to an order line takes that line's name; a single summary line takes all of the order's names.
function invoiceLineName(names, soItemId) {
  if (soItemId && names.has(soItemId)) return names.get(soItemId);
  return [...new Set([...names.values()].filter(Boolean))].join(' / ') || null;
}
const flat = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
// Table cell: bold name, then the description. A name already written in the description is not repeated.
function lineCellHtml(line) {
  const name = String(line.item_name || '').trim();
  if (!name || flat(line.description).includes(flat(name))) return nl2br(line.description);
  return `<b>${esc(name)}</b>${flat(line.description) ? '<br>' + nl2br(line.description) : ''}`;
}
module.exports = { soLineNames, invoiceLineName, lineCellHtml };
