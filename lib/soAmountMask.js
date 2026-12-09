// Sales Order money visibility (so.view_amounts). One deep-walk masker used by a response hook on the /sales router, so a new
// endpoint that returns SO rows cannot silently leak. Masked fields come back as null (keys stay, so CSV / table columns do not shift).
const { canViewSoAmounts } = require('../middleware/auth');

// Keys that are SO money wherever they appear under /sales (SO rows, SO items, dispatch / MRN / return lines, credit notes).
const SO_MONEY_KEYS = new Set([
  'order_value', 'abg_amount', 'pbg_amount', 'po_abg_amount', 'po_pbg_amount', 'pending_value',
  'rate', 'value', 'unit_price', 'discount_amount', 'gst_rate',
  'total_value', 'taxable_value', 'cgst', 'sgst', 'igst', 'gst_amount', 'amount', 'credit_amount', 'totalBusinessValue',
]);

function stripSoAmounts(v) {
  if (Array.isArray(v)) return v.map(stripSoAmounts);
  if (v && typeof v === 'object' && !(v instanceof Date) && !Buffer.isBuffer(v)) {
    const out = {};
    for (const k of Object.keys(v)) out[k] = SO_MONEY_KEYS.has(k) ? null : stripSoAmounts(v[k]);
    return out;
  }
  return v;
}

// Router-level hook: wraps res.json for users without so.view_amounts. `skip` = path prefixes whose keys are not SO money (leads use `value`).
function soAmountMask(skip = []) {
  return (req, res, next) => {
    if (!req.user || skip.some(p => req.path.startsWith(p)) || canViewSoAmounts(req.user)) return next();
    const json = res.json.bind(res);
    res.json = body => json(stripSoAmounts(body));
    next();
  };
}

module.exports = { stripSoAmounts, soAmountMask, SO_MONEY_KEYS };
