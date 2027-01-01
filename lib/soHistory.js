// Sales Order History writers (audit_log, entity_type 'sales_order'). Any amount must be written with rs() so the history
// route can blank it for users without so.view_amounts; free text that can quote money (payment terms, BG notes) is never copied.
const { db } = require('../db');
const { formatDate } = require('./dateFormat');

// Best-effort, never blocks the action it records. userId null = the system did it.
function logSo(userId, action, orderId, details) {
  if (!orderId) return;
  try { db.prepare('INSERT INTO audit_log (user_id, action, entity_type, entity_id, details) VALUES (?,?,?,?,?)').run(userId || null, action, 'sales_order', Number(orderId), details); } catch (e) { /* ignore */ }
}
const rs = (n) => '₹' + Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 });

const plain = (v) => (v === null || v === undefined || v === '' ? '-' : String(v));
const TERMS = [
  ['status', 'status'], ['promised_delivery_date', 'delivery date', (v) => (v ? formatDate(v) : '-')], ['ld_percentage', 'LD %'], ['ld_cap_percentage', 'LD cap %'],
  ['abg_required', 'ABG required', (v) => (v ? 'Yes' : 'No')], ['abg_percentage', 'ABG %'], ['abg_amount', 'ABG amount', (v) => (v ? rs(v) : '-')], ['abg_validity_days', 'ABG validity (days)'],
  ['pbg_required', 'PBG required', (v) => (v ? 'Yes' : 'No')], ['pbg_percentage', 'PBG %'], ['pbg_amount', 'PBG amount', (v) => (v ? rs(v) : '-')], ['pbg_validity_days', 'PBG validity (days)'],
];
// "delivery date 01/02/2027 → 15/02/2027, PBG % - → 10" for two sales_orders rows; '' when nothing listed changed.
function termsChanges(before, after) {
  const out = TERMS.filter(([k]) => plain(before[k]) !== plain(after[k])).map(([k, label, f = plain]) => `${label} ${f(before[k])} → ${f(after[k])}`);
  if (plain(before.payment_terms) !== plain(after.payment_terms)) out.push('payment terms changed');
  if (plain(before.bg_terms_notes) !== plain(after.bg_terms_notes)) out.push('BG terms notes changed');
  return out.join(', ');
}

// The Sales Order a BG belongs to: a system SO, or a manual-order BG typed against that order number for the same client.
function soIdForBg(bg) {
  if (!bg) return null;
  if (bg.order_type === 'SO') return bg.order_id;
  if (bg.order_type !== 'LEGACY' || !bg.legacy_ref) return null;
  const so = db.prepare('SELECT id FROM sales_orders WHERE client_id = ? AND LOWER(order_no) = LOWER(TRIM(?))').get(bg.client_id, bg.legacy_ref);
  return so ? so.id : null;
}
const bgPrefix = (bg) => (bg.bg_type === 'Advance' ? 'abg' : 'pbg');
const bgName = (bg) => `${bg.bg_no || 'BG without number'} (BG record ${bg.id})`;
function logBg(userId, suffix, bg, text) {
  logSo(userId, `${bgPrefix(bg)}_${suffix}`, soIdForBg(bg), `${bgName(bg)}${text ? ': ' + text : ''}`);
}

module.exports = { logSo, logBg, rs, termsChanges, soIdForBg, bgPrefix, bgName };
