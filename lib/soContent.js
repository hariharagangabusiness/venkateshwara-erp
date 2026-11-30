// Sales Order's own editable copy of the Offer content that feeds its outputs (Annexure PDF/Word etc.), 2026-11-30.
// The confirmed Offer stays locked; the order carries its own header fields (sales_orders.*), line extras (sales_order_items.*)
// and three child tables, so corrections are made on the order in place - no offer version is created. `content_copied = 1`
// means the order's copy is authoritative; 0 means "read the linked offer" (orders never confirmed from / copied from an offer).
// Takes the db handle as an argument so db/index.js (boot backfill) can use it without a require cycle.
'use strict';

const HEADER_TEXT_FIELDS = ['contact_person', 'contact_phone', 'contact_email', 'subject', 'customer_reference', 'drawing_no', 'application',
  'type_of_system', 'material_of_construction', 'inclusions', 'exclusions', 'utilities_requirement', 'instrument_air_supply'];
const HEADER_FLAG_FIELDS = ['show_tech_specs', 'show_bought_out', 'show_inclusions_exclusions'];
const HEADER_FIELDS = [...HEADER_TEXT_FIELDS, ...HEADER_FLAG_FIELDS];
const CHILD_TABLES = ['sales_order_tech_specs', 'sales_order_bought_out_items', 'sales_order_annexure_rows'];

// Copies one offer's content onto its order (header + child rows + per-line extras matched by source_offer_item_id). Run inside the caller's transaction.
function copyOfferContentToOrder(db, offerId, orderId) {
  const offer = db.prepare('SELECT * FROM offers WHERE id = ?').get(offerId);
  if (!offer) return false;
  db.prepare(`UPDATE sales_orders SET ${HEADER_FIELDS.map(f => `${f} = ?`).join(', ')}, content_copied = 1 WHERE id = ?`)
    .run(...HEADER_FIELDS.map(f => (offer[f] === undefined ? null : offer[f])), orderId);
  for (const t of CHILD_TABLES) db.prepare(`DELETE FROM ${t} WHERE sales_order_id = ?`).run(orderId);
  const insTech = db.prepare('INSERT INTO sales_order_tech_specs (sales_order_id, spec_key, spec_value, sort_order) VALUES (?,?,?,?)');
  db.prepare('SELECT * FROM offer_tech_specs WHERE offer_id = ? ORDER BY sort_order, id').all(offerId).forEach((r, i) => insTech.run(orderId, r.spec_key, r.spec_value, i));
  const insBo = db.prepare('INSERT INTO sales_order_bought_out_items (sales_order_id, component, make, sort_order) VALUES (?,?,?,?)');
  db.prepare('SELECT * FROM offer_bought_out_items WHERE offer_id = ? ORDER BY sort_order, id').all(offerId).forEach((r, i) => insBo.run(orderId, r.component, r.make, i));
  const insAn = db.prepare('INSERT INTO sales_order_annexure_rows (sales_order_id, description, qty, unit, remarks, sort_order) VALUES (?,?,?,?,?,?)');
  db.prepare('SELECT * FROM offer_annexures WHERE offer_id = ? ORDER BY sort_order, id').all(offerId).forEach((r, i) => insAn.run(orderId, r.description, r.qty, r.unit, r.remarks, i));
  const upd = db.prepare('UPDATE sales_order_items SET item_code = ?, section_title = ?, summary = ?, image_path = ?, unit_price = ?, discount_amount = ?, remarks = ? WHERE id = ?');
  for (const li of db.prepare('SELECT id, source_offer_item_id FROM sales_order_items WHERE sales_order_id = ? AND source_offer_item_id IS NOT NULL').all(orderId)) {
    const oi = db.prepare('SELECT * FROM offer_items WHERE id = ?').get(li.source_offer_item_id);
    if (oi) upd.run(oi.item_code, oi.section_title, oi.summary, oi.image_path, oi.unit_price, oi.discount_amount || 0, oi.remarks, li.id);
  }
  return true;
}

const blankHeader = () => Object.fromEntries(HEADER_FIELDS.map(f => [f, null]));
const pickHeader = (row) => Object.fromEntries(HEADER_FIELDS.map(f => [f, row[f] === undefined ? null : row[f]]));

// What the order's outputs and the Edit form read: the order's own copy when it has one, else the linked offer's rows.
function orderContent(db, so) {
  if (so.content_copied) {
    return {
      source: 'order',
      header: pickHeader(so),
      techSpecs: db.prepare('SELECT * FROM sales_order_tech_specs WHERE sales_order_id = ? ORDER BY sort_order, id').all(so.id),
      boughtOut: db.prepare('SELECT * FROM sales_order_bought_out_items WHERE sales_order_id = ? ORDER BY sort_order, id').all(so.id),
      annexures: db.prepare('SELECT * FROM sales_order_annexure_rows WHERE sales_order_id = ? ORDER BY sort_order, id').all(so.id),
    };
  }
  const offer = db.prepare('SELECT * FROM offers WHERE sales_order_id = ?').get(so.id);
  if (!offer) return { source: 'none', header: blankHeader(), techSpecs: [], boughtOut: [], annexures: [] };
  return {
    source: 'offer',
    header: pickHeader(offer),
    techSpecs: db.prepare('SELECT * FROM offer_tech_specs WHERE offer_id = ? ORDER BY sort_order, id').all(offer.id),
    boughtOut: db.prepare('SELECT * FROM offer_bought_out_items WHERE offer_id = ? ORDER BY sort_order, id').all(offer.id),
    annexures: db.prepare('SELECT * FROM offer_annexures WHERE offer_id = ? ORDER BY sort_order, id').all(offer.id),
  };
}

// Replaces the order's own copy from an edit payload ({ header, tech_specs, bought_out, annexure_rows }); any part left undefined is kept.
// A first save on an order that still reads from its offer seeds the copy from the offer first, so omitted parts are not lost.
function saveOrderContent(db, so, content) {
  if (!so.content_copied) {
    const offer = db.prepare('SELECT id FROM offers WHERE sales_order_id = ?').get(so.id);
    if (offer) copyOfferContentToOrder(db, offer.id, so.id);
    else db.prepare('UPDATE sales_orders SET content_copied = 1 WHERE id = ?').run(so.id);
  }
  const s = (v) => String(v === undefined || v === null ? '' : v).trim();
  const h = content.header;
  if (h && typeof h === 'object') {
    const sets = [], vals = [];
    for (const f of HEADER_TEXT_FIELDS) if (h[f] !== undefined) { sets.push(`${f} = ?`); vals.push(s(h[f]) || null); }
    for (const f of HEADER_FLAG_FIELDS) if (h[f] !== undefined) { sets.push(`${f} = ?`); vals.push(h[f] ? 1 : 0); }
    if (sets.length) db.prepare(`UPDATE sales_orders SET ${sets.join(', ')} WHERE id = ?`).run(...vals, so.id);
  }
  if (Array.isArray(content.tech_specs)) {
    db.prepare('DELETE FROM sales_order_tech_specs WHERE sales_order_id = ?').run(so.id);
    const ins = db.prepare('INSERT INTO sales_order_tech_specs (sales_order_id, spec_key, spec_value, sort_order) VALUES (?,?,?,?)');
    content.tech_specs.filter(r => s(r.spec_key) || s(r.spec_value)).forEach((r, i) => ins.run(so.id, s(r.spec_key), s(r.spec_value), i));
  }
  if (Array.isArray(content.bought_out)) {
    db.prepare('DELETE FROM sales_order_bought_out_items WHERE sales_order_id = ?').run(so.id);
    const ins = db.prepare('INSERT INTO sales_order_bought_out_items (sales_order_id, component, make, sort_order) VALUES (?,?,?,?)');
    content.bought_out.filter(r => s(r.component) || s(r.make)).forEach((r, i) => ins.run(so.id, s(r.component), s(r.make), i));
  }
  if (Array.isArray(content.annexure_rows)) {
    db.prepare('DELETE FROM sales_order_annexure_rows WHERE sales_order_id = ?').run(so.id);
    const ins = db.prepare('INSERT INTO sales_order_annexure_rows (sales_order_id, description, qty, unit, remarks, sort_order) VALUES (?,?,?,?,?,?)');
    content.annexure_rows.filter(r => s(r.description)).forEach((r, i) => ins.run(so.id, s(r.description), s(r.qty) || null, s(r.unit) || null, s(r.remarks) || null, i));
  }
}

module.exports = { HEADER_FIELDS, copyOfferContentToOrder, orderContent, saveOrderContent };
