// A Material Request is the store_material_requests rows sharing one request_no (like purchase_orders.po_no).
// Takes the db handle as an argument so db/index.js can use it for the backfill without a require cycle.
function nextMrNo(db, date) { // date: 'YYYY-MM-DD...'
  const y = Number(date.slice(0, 4)), start = Number(date.slice(5, 7)) >= 4 ? y : y - 1;
  const fy = `${start}-${String((start + 1) % 100).padStart(2, '0')}`;
  const key = `mr_seq_${fy}`;
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  const next = row ? Number(row.value) + 1 : 1;
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, String(next));
  return `MR-${fy}-${String(next).padStart(4, '0')}`;
}
// Rows from before request_no existed: one submission = same requester, second, project, job card and department.
function backfillMrNumbers(db) {
  const rows = db.prepare('SELECT * FROM store_material_requests WHERE request_no IS NULL ORDER BY created_at, id').all();
  const numbers = new Map();
  const set = db.prepare('UPDATE store_material_requests SET request_no = ? WHERE id = ?');
  for (const r of rows) {
    const key = JSON.stringify([r.requested_by, r.created_at, r.project_id, r.job_card_id, r.department_id]);
    if (!numbers.has(key)) numbers.set(key, nextMrNo(db, String(r.created_at || new Date().getFullYear() + '-04-01')));
    set.run(numbers.get(key), r.id);
  }
  return rows.length;
}
// Every line of the request (or of all requests) with what the screens and the slip show. No money columns.
function requestLines(db, where = '1=1', ...params) {
  return db.prepare(`
    SELECT smr.*, jc.stage as job_card_stage, p.project_code, p.title as project_title, so.order_no, c.name as client_name,
      COALESCE(d.name, ud.name) as department_name, i.unit as item_master_unit, i.item_code, i.name as item_master_name, i.current_stock,
      ur.full_name as requested_by_name, ui.full_name as issued_by_name, g.bin_location, g.lot_code
    FROM store_material_requests smr
    LEFT JOIN job_cards jc ON jc.id = smr.job_card_id
    LEFT JOIN projects p ON p.id = smr.project_id
    LEFT JOIN sales_orders so ON so.id = p.sales_order_id
    LEFT JOIN clients c ON c.id = so.client_id
    LEFT JOIN departments d ON d.id = smr.department_id
    LEFT JOIN items i ON i.id = smr.item_id
    LEFT JOIN users ur ON ur.id = smr.requested_by
    LEFT JOIN departments ud ON ud.id = ur.department_id  -- job-card requests store no department of their own
    LEFT JOIN users ui ON ui.id = smr.issued_by
    LEFT JOIN stock_movements sm ON sm.id = smr.stock_movement_id
    LEFT JOIN grn_reconciliations g ON g.id = sm.lot_id  -- shortcut: a line split over several lots shows the first one
    WHERE ${where} ORDER BY smr.id`).all(...params);
}
// Derived, never stored. A request with issued and rejected lines and nothing pending counts as Issued.
function requestStatus(lines) {
  const has = (s) => lines.some(l => l.status === s);
  if (has('Pending')) return has('Issued') ? 'Partially Issued' : 'Pending';
  return has('Issued') ? 'Issued' : 'Rejected';
}
module.exports = { nextMrNo, backfillMrNumbers, requestLines, requestStatus };
