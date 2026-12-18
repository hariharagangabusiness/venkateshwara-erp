// Matches a Spares Library entry (or pending suggestion) against Store Inventory items (`items`).
// high = safe to auto-assign (normalised title equals the item name with the same numbers, or the spare's part code IS the item code),
// near = candidate for a one-click pick. Reuses lib/sparesMatch.js so the numeric/model-token rules stay in ONE place.
const { db } = require('../db');
const sm = require('./sparesMatch');

// Only live, approved items can be linked (Pending / Discontinued ones are not offered).
function loadStoreItems() {
  return db.prepare(`SELECT id, item_code, name, unit, hsn_code, current_stock FROM items WHERE COALESCE(status,'Approved') = 'Approved'`).all();
}
const pub = (i, m) => ({ id: i.id, item_code: i.item_code, name: i.name, unit: i.unit, hsn_code: i.hsn_code, current_stock: i.current_stock, level: m.level, reason: m.reason });

// -> { high: [...], near: [...] } (best first). More than one high is ambiguous: the caller must not auto-assign.
function matchStoreItems(spare, items, limit = 5) {
  const code = sm.normCode(spare.part_code);
  const sh = String(spare.hsn_code || '').trim();
  const high = [], near = [];
  for (const i of items) {
    if (code && code === sm.normCode(i.item_code)) { high.push(pub(i, { level: 'high', reason: 'Part code equals Store item code' })); continue; }
    const m = sm.compare({ title: spare.title, hsn_code: sh }, { title: i.name, hsn_code: i.hsn_code });
    if (!m) continue;
    const ih = String(i.hsn_code || '').trim();
    if (m.level === 'exact' && !(sh && ih && sh !== ih)) high.push(pub(i, { level: 'high', reason: 'Same name' }));
    else near.push(pub(i, m.level === 'exact' ? { level: 'near', reason: 'Same name, different HSN' } : m));
  }
  return { high: high.slice(0, limit), near: near.slice(0, limit) };
}

// Server-side picker search (the item master is too big to ship to the browser).
function searchStoreItems(q, limit = 30) {
  const like = '%' + String(q || '').trim().replace(/[%_]/g, '') + '%';
  return db.prepare(`SELECT id, item_code, name, unit, hsn_code, current_stock FROM items
    WHERE COALESCE(status,'Approved') = 'Approved' AND (item_code LIKE ? OR name LIKE ?) ORDER BY name LIMIT ?`).all(like, like, limit);
}
const getStoreItem = (id) => db.prepare(`SELECT id, item_code, name, unit, hsn_code FROM items WHERE id = ? AND COALESCE(status,'Approved') = 'Approved'`).get(Number(id) || 0);

// Spares / pending suggestions that point at an item (blocks the item's delete).
function linkedSpares(itemId) {
  return [
    ...db.prepare(`SELECT title FROM spares_library WHERE store_item_id = ?`).all(itemId).map(r => r.title),
    ...db.prepare(`SELECT title FROM section_title_suggestions WHERE store_item_id = ? AND status = 'Pending'`).all(itemId).map(r => r.title + ' (pending review)'),
  ];
}
const linkedMessage = (item, titles) => `Store item ${item.item_code} "${item.name}" is linked to ${titles.length} Spares Library entr${titles.length === 1 ? 'y' : 'ies'}: ${titles.slice(0, 5).join(', ')}${titles.length > 5 ? ', ...' : ''}. Unlink ${titles.length === 1 ? 'it' : 'them'} on the Spares Library first.`;

module.exports = { loadStoreItems, matchStoreItems, searchStoreItems, getStoreItem, linkedSpares, linkedMessage };
