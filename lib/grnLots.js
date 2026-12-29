'use strict';
// GRN receipt lots (2026-12-29): a lot IS a grn_reconciliations row. Balance = received - OUT movements tagged with the lot
// (derived, never stored). A tracked lot linked to a live project is reserved for it. Receipts made before lot tracking
// (lot_tracked = 0) have no balance and reserve nothing. Every function takes db, so db/index.js can use the SQL at boot.
const { SO_CLOSED_STATUSES } = require('./soStatuses');

// GRN-<batch>-L<position in batch>; unbatched legacy rows use the row id. Only fills blanks, so codes never change.
const LOT_CODE_SQL = `UPDATE grn_reconciliations SET lot_code = 'GRN-' || COALESCE(grn_batch_id, 0) || '-L' ||
  CASE WHEN grn_batch_id IS NULL THEN id ELSE (SELECT COUNT(*) FROM grn_reconciliations g2
    WHERE g2.grn_batch_id = grn_reconciliations.grn_batch_id AND g2.id <= grn_reconciliations.id) END
  WHERE lot_code IS NULL`;

function markNewLot(db, grnId) {
  db.prepare(`UPDATE grn_reconciliations SET lot_tracked = 1, bin_location =
    (SELECT i.location FROM purchase_orders po JOIN items i ON i.id = po.item_id WHERE po.id = grn_reconciliations.po_id) WHERE id = ?`).run(grnId);
  db.prepare(LOT_CODE_SQL).run();
}

// No money columns here on purpose: the scan endpoint is open to every signed-in user.
function lots(db, where, ...params) {
  return db.prepare(`
    SELECT g.id, g.lot_code, g.lot_tracked, g.grn_batch_id, g.status AS grn_status, g.received_qty, g.created_at AS received_at,
      po.po_no, po.item_id, COALESCE(po.unit, i.unit) AS unit, i.item_code, i.name AS item_name, i.current_stock,
      COALESCE(g.bin_location, i.location) AS bin_location, v.name AS vendor_name,
      p.id AS project_id, p.project_code, p.title AS project_title, p.status AS project_status,
      so.order_no, so.status AS so_status, c.name AS client_name,
      COALESCE((SELECT SUM(quantity) FROM stock_movements WHERE lot_id = g.id AND movement_type = 'OUT'), 0) AS issued_qty
    FROM grn_reconciliations g
    JOIN purchase_orders po ON po.id = g.po_id
    JOIN items i ON i.id = po.item_id
    LEFT JOIN vendors v ON v.id = po.vendor_id
    LEFT JOIN stock_movements m ON m.id = g.stock_movement_id
    LEFT JOIN purchase_requests pr ON pr.id = po.purchase_request_id
    LEFT JOIN projects p ON p.id = COALESCE(m.project_id, pr.project_id)
    LEFT JOIN sales_orders so ON so.id = p.sales_order_id
    LEFT JOIN clients c ON c.id = so.client_id
    WHERE ${where} ORDER BY g.id`).all(...params).map(l => {
    const remaining_qty = l.lot_tracked ? Math.max(0, round(l.received_qty - l.issued_qty)) : null;
    const reserved = !!remaining_qty && !!l.project_id && l.project_status !== 'Completed' && !SO_CLOSED_STATUSES.includes(l.so_status);
    return { ...l, remaining_qty, reserved };
  });
}
const round = (n) => Math.round(n * 1000) / 1000;

// Turns issue lines into stock_movements rows. Unscanned stock goes: this project's own reserved lots first, then free
// stock, and only then other projects' reserved lots (reported as conflicts, which need an override).
// lines: [{ item_id, quantity, lot_id? }] (stock sufficiency already checked by the caller).
function planIssue(db, lines, projectId) {
  const moves = [], conflicts = [], state = new Map();
  const pid = Number(projectId) || null;
  for (const line of lines) {
    const itemId = Number(line.item_id);
    if (!state.has(itemId)) {
      state.set(itemId, {
        stock: db.prepare('SELECT current_stock FROM items WHERE id = ?').get(itemId).current_stock,
        lots: lots(db, 'po.item_id = ? AND g.lot_tracked = 1', itemId),
      });
    }
    const s = state.get(itemId);
    let need = Number(line.quantity);
    const take = (lotId, qty) => {
      qty = round(Math.min(qty, need));
      if (qty <= 0) return;
      moves.push({ item_id: itemId, quantity: qty, lot_id: lotId });
      need = round(need - qty);
      s.stock = round(s.stock - qty);
      const lot = s.lots.find(l => l.id === lotId);
      if (lot) lot.remaining_qty = Math.max(0, round(lot.remaining_qty - qty));
    };
    const conflict = (lot, qty) => conflicts.push({
      lot_id: lot.id,
      message: `${qty} ${lot.unit || ''} of ${lot.item_name} is reserved for ${lot.project_code}${lot.client_name ? ' (' + lot.client_name + ')' : ''} - lot ${lot.lot_code}.`,
    });
    let scanned = null;
    if (line.lot_id) {
      scanned = s.lots.find(l => l.id === Number(line.lot_id)) || lots(db, 'g.id = ?', Number(line.lot_id))[0];
      if (!scanned || scanned.item_id !== itemId) return { error: 'The scanned lot does not belong to the selected item.' };
      if (scanned.lot_tracked) {
        if (need > scanned.remaining_qty) return { error: `Lot ${scanned.lot_code} has only ${scanned.remaining_qty} ${scanned.unit || ''} left.` };
        if (scanned.reserved && scanned.project_id !== pid) conflict(scanned, need);
        take(scanned.id, need);
        continue;
      }
    }
    const held = () => s.lots.filter(l => l.reserved && l.remaining_qty > 0);
    held().filter(l => l.project_id === pid).forEach(l => take(l.id, l.remaining_qty));
    const free = Math.max(0, round(s.stock - held().reduce((n, l) => n + l.remaining_qty, 0)));
    take(scanned ? scanned.id : null, free);
    held().forEach(l => {
      const qty = round(Math.min(l.remaining_qty, need));
      if (qty > 0) { conflict(l, qty); take(l.id, qty); }
    });
    take(scanned ? scanned.id : null, need);
  }
  return { moves, conflicts };
}

module.exports = { LOT_CODE_SQL, markNewLot, lots, planIssue };
