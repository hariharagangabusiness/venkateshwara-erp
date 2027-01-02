// Sales Order money visibility (so.view_amounts). One deep-walk masker used by a response hook on the /sales router, so a new
// endpoint that returns SO rows cannot silently leak. Masked fields come back as null (keys stay, so CSV / table columns do not shift).
const { canViewSoAmounts } = require('../middleware/auth');

// Keys that are SO money wherever they appear under /sales (SO rows, SO items, dispatch / MRN / return lines, credit notes).
const SO_MONEY_KEYS = new Set([
  'order_value', 'shipped_value', 'balance_value', 'shipped_value_total', 'balance_value_total', 'abg_amount', 'pbg_amount', 'po_abg_amount', 'po_pbg_amount', 'pending_value',
  'rate', 'value', 'unit_price', 'discount_amount', 'gst_rate',
  'total_value', 'taxable_value', 'cgst', 'sgst', 'igst', 'gst_amount', 'amount', 'credit_amount', 'totalBusinessValue',
]);

// Spares Comparison reads its ordered side from SO lines but also carries offer prices (unit_price), so it masks only these keys.
const SPARES_ORDERED_KEYS = new Set(['last_ordered_rate', 'avg_ordered_rate', 'last_ordered_list_price', 'last_ordered_discount']);

function stripSoAmounts(v, keys = SO_MONEY_KEYS) {
  if (Array.isArray(v)) return v.map(x => stripSoAmounts(x, keys));
  if (v && typeof v === 'object' && !(v instanceof Date) && !Buffer.isBuffer(v)) {
    const out = {};
    for (const k of Object.keys(v)) out[k] = keys.has(k) ? null : stripSoAmounts(v[k], keys);
    return out;
  }
  return v;
}

// Router-level hook: wraps res.json for users without so.view_amounts. `skip` = path prefixes whose keys are not SO money (leads use `value`).
// Proforma / Tax Invoice documents carry extra SO-derived money columns beyond the base set.
const FIN_DOC_KEYS = new Set([...SO_MONEY_KEYS, 'packing_forwarding_amount', 'courier_charges_amount', 'insurance_amount', 'advance_received',
  'advance_claim_amount', 'advance_claim_percent', 'grand_total']);

// 403 for a route that only makes sense with prices (money documents, SOA, GST summary): the document IS the amounts.
function requireSoAmounts(req, res, next) {
  if (canViewSoAmounts(req.user)) return next();
  return res.status(403).json({ error: 'Access denied: Sales Order amounts are restricted (missing permission so.view_amounts)' });
}

function soAmountMask(skip = [], keys = SO_MONEY_KEYS) {
  return (req, res, next) => {
    if (!req.user || skip.some(p => req.path.startsWith(p)) || canViewSoAmounts(req.user)) return next();
    const json = res.json.bind(res);
    res.json = body => json(stripSoAmounts(body, keys));
    next();
  };
}

module.exports = { stripSoAmounts, soAmountMask, SO_MONEY_KEYS, SPARES_ORDERED_KEYS, FIN_DOC_KEYS, requireSoAmounts };
