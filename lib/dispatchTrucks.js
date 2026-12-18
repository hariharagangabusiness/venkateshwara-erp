// Multiple trucks per FG Dispatch. fg_dispatch_vehicles holds one row per truck; Truck #1 (lowest truck_seq) is mirrored onto the
// legacy single-truck columns of fg_dispatches (vehicle_no, transporter_name, eway_bill_no, load_*) so lists, emails, PDFs and old
// queries keep working. Quantities stay at the dispatch level; a truck's `packing_notes` carries its own item / package notes.
const { db } = require('../db');

const MAX_TRUCKS = 10;
const MAX_PHOTOS_PER_TRUCK = 10;
const LOAD_FIELDS = [['load_length_mm', 'Length'], ['load_width_mm', 'Width'], ['load_height_mm', 'Height'], ['load_weight_kg', 'Weight']];
const LOGISTICS_FIELDS = ['vehicle_no', 'transporter_name', 'driver_name', 'driver_phone', 'lr_no', 'lr_date', 'eway_bill_no'];

function listTrucks(dispatchId) {
  return db.prepare('SELECT * FROM fg_dispatch_vehicles WHERE dispatch_id = ? ORDER BY truck_seq, id').all(dispatchId);
}
// Truck #1 is created from the legacy columns the first time a dispatch is touched (also covers a dispatch with no vehicle data yet).
function ensureTruck1(dispatchId) {
  const trucks = listTrucks(dispatchId);
  if (trucks.length) return trucks[0];
  const d = db.prepare('SELECT * FROM fg_dispatches WHERE id = ?').get(dispatchId);
  if (!d) return null;
  const info = db.prepare(`INSERT INTO fg_dispatch_vehicles (dispatch_id, truck_seq, vehicle_no, transporter_name, eway_bill_no, load_length_mm, load_width_mm, load_height_mm, load_weight_kg)
    VALUES (?,1,?,?,?,?,?,?,?)`).run(dispatchId, d.vehicle_no, d.transporter_name, d.eway_bill_no, d.load_length_mm, d.load_width_mm, d.load_height_mm, d.load_weight_kg);
  return db.prepare('SELECT * FROM fg_dispatch_vehicles WHERE id = ?').get(info.lastInsertRowid);
}
function syncTruck1(dispatchId) {
  const t = listTrucks(dispatchId)[0];
  if (!t) return;
  db.prepare(`UPDATE fg_dispatches SET vehicle_no = ?, transporter_name = ?, eway_bill_no = ?, load_length_mm = ?, load_width_mm = ?, load_height_mm = ?, load_weight_kg = ? WHERE id = ?`)
    .run(t.vehicle_no, t.transporter_name, t.eway_bill_no, t.load_length_mm, t.load_width_mm, t.load_height_mm, t.load_weight_kg, dispatchId);
}
function addTruck(dispatchId, fields = {}) {
  ensureTruck1(dispatchId);
  const n = listTrucks(dispatchId).length;
  if (n >= MAX_TRUCKS) throw Object.assign(new Error(`A dispatch can have at most ${MAX_TRUCKS} trucks.`), { http: 400 });
  const seq = (db.prepare('SELECT MAX(truck_seq) m FROM fg_dispatch_vehicles WHERE dispatch_id = ?').get(dispatchId).m || 0) + 1;
  const id = db.prepare('INSERT INTO fg_dispatch_vehicles (dispatch_id, truck_seq) VALUES (?,?)').run(dispatchId, seq).lastInsertRowid;
  if (Object.keys(fields).length) updateLogistics(id, fields);
  return id;
}
const clean = (v) => { const s = String(v == null ? '' : v).trim(); return s || null; };
// Logistics fields (Sales only). A field that is not sent keeps its value; a blank one clears it.
function updateLogistics(truckId, f) {
  const t = db.prepare('SELECT * FROM fg_dispatch_vehicles WHERE id = ?').get(truckId);
  const v = {};
  for (const k of LOGISTICS_FIELDS) v[k] = f[k] === undefined ? t[k] : clean(f[k]);
  if (v.lr_date && !/^\d{4}-\d{2}-\d{2}$/.test(v.lr_date)) throw Object.assign(new Error('LR date must be a valid date.'), { http: 400 });
  db.prepare(`UPDATE fg_dispatch_vehicles SET vehicle_no = ?, transporter_name = ?, driver_name = ?, driver_phone = ?, lr_no = ?, lr_date = ?, eway_bill_no = ? WHERE id = ?`)
    .run(v.vehicle_no, v.transporter_name, v.driver_name, v.driver_phone, v.lr_no, v.lr_date, v.eway_bill_no, truckId);
}
// Load measurements + packing notes (Sales and Manufacturing). Blank never overwrites a stored measurement.
function updateLoading(truckId, f) {
  const t = db.prepare('SELECT * FROM fg_dispatch_vehicles WHERE id = ?').get(truckId);
  const out = {};
  for (const [k, label] of LOAD_FIELDS) {
    const x = f[k];
    if (x === undefined || x === null || String(x).trim() === '') { out[k] = t[k]; continue; }
    const n = Number(x);
    if (!Number.isFinite(n) || n < 0 || n > 1e9) throw Object.assign(new Error(`${label} must be a positive number.`), { http: 400 });
    out[k] = n;
  }
  const notes = f.packing_notes === undefined ? t.packing_notes : clean(f.packing_notes);
  if (notes && notes.length > 1000) throw Object.assign(new Error('Packing notes can be at most 1000 characters.'), { http: 400 });
  db.prepare('UPDATE fg_dispatch_vehicles SET load_length_mm = ?, load_width_mm = ?, load_height_mm = ?, load_weight_kg = ?, packing_notes = ? WHERE id = ?')
    .run(out.load_length_mm, out.load_width_mm, out.load_height_mm, out.load_weight_kg, notes, truckId);
}
const hasLogistics = (t) => LOGISTICS_FIELDS.some(k => t[k]);
// Files tied to a truck: truck_id NULL (legacy / pre-multi-truck uploads) belongs to Truck #1.
function truckFiles(dispatchId, trucks) {
  const t1 = trucks[0] && trucks[0].id;
  const rows = db.prepare(`SELECT id, file_path, original_name, document_type, truck_id FROM attachments WHERE entity_type = 'fg_dispatch' AND entity_id = ? AND document_type IN ('vehicle_photo','eway_bill_file','transporter_receipt_file') ORDER BY id`).all(dispatchId);
  const by = new Map(trucks.map(t => [t.id, []]));
  rows.forEach(r => { const k = r.truck_id || t1; if (by.has(k)) by.get(k).push(r); });
  return by;
}
// trucks with their files attached as `files`
function trucksWithFiles(dispatchId) {
  const trucks = listTrucks(dispatchId);
  const by = truckFiles(dispatchId, trucks);
  return trucks.map(t => ({ ...t, files: by.get(t.id) || [] }));
}
module.exports = { MAX_TRUCKS, MAX_PHOTOS_PER_TRUCK, LOGISTICS_FIELDS, listTrucks, ensureTruck1, syncTruck1, addTruck, updateLogistics, updateLoading, hasLogistics, trucksWithFiles };
