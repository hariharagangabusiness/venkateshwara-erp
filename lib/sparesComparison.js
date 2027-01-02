// "What did we quote vs. what did they order" for Spares offers: per customer, by spare, and a QoQ/YoY trend.
// Read-only over offer lines, Annexure rows and the Sales Order lines confirmed from them.
//  * Quoted  = the latest version of each offer number, once, whatever its status (a Draft is flagged on screen).
//  * Ordered = order lines linked to their offer line (source_offer_item_id), Cancelled orders excluded. An older order
//    without the link counts only when description + qty match exactly one line on each side.
//  * Rates are net per unit after line discount, excluding GST.
//  * Same spare = same Spares Library entry, else exact name + description (+ an Annexure's real part code).
//    Never the offer line's Item Code: those are line letters ("A / B / C").
const { db } = require('../db');

const norm = (s) => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');

const ROOT = (a) => `COALESCE(${a}.parent_offer_id, ${a}.id)`;
const LATEST = `o.offer_format = 'Spares' AND o.is_template = 0 AND NOT EXISTS (
  SELECT 1 FROM offers n WHERE ${ROOT('n')} = ${ROOT('o')} AND (n.version > o.version OR (n.version = o.version AND n.id > o.id)))`;
const OFFER_COLS = `o.client_id, c.name as client_name, o.created_at as quote_date, o.status as offer_status, ${ROOT('o')} as offer_root`;
const LINE_COLS = `oi.id as line_id, oi.section_title, oi.description, NULL as part_code, NULL as hsn_code, oi.unit, oi.spares_library_id,
  sl.title as lib_title, sl.make, sl.part_code as lib_part_code, sl.hsn_code as lib_hsn_code, ${OFFER_COLS}`;
const LINE_JOINS = `JOIN offers o ON o.id = oi.offer_id JOIN clients c ON c.id = o.client_id LEFT JOIN spares_library sl ON sl.id = oi.spares_library_id`;

// Identity and display fields of one quoted line (scope line or Annexure row).
function describe(r) {
  const linked = !!(r.spares_library_id && r.lib_title);
  const name = linked ? r.lib_title : (r.section_title || r.description || 'Unnamed spare');
  const description = norm(r.description) === norm(name) ? '' : String(r.description || '').trim();
  // an Annexure "Item Code" is a part code only when it looks like one (has a digit, 3+ characters)
  const code = /^(?=.*\d).{3,}$/.test(String(r.part_code || '').trim()) ? String(r.part_code).trim() : '';
  return {
    key: linked ? 'lib:' + r.spares_library_id : ['txt', norm(name), norm(description), norm(code)].join('|'),
    name, description, approximate: !linked,
    make: linked ? r.make || '' : '',
    part_code: linked ? r.lib_part_code || '' : code,
    hsn_code: linked ? r.lib_hsn_code || '' : r.hsn_code || '',
    unit: r.unit || 'Nos',
  };
}
const withDiscount = (list, discount) => (Number(discount) > 0 ? { list_price: Number(list) || 0, discount: Number(discount) } : { list_price: null, discount: null });

function quoteEvents() {
  const scope = db.prepare(`SELECT ${LINE_COLS}, oi.qty, oi.unit_price, oi.discount_amount, oi.total_price FROM offer_items oi ${LINE_JOINS} WHERE ${LATEST}`).all()
    .map(r => {
      const qty = Number(r.qty) || 1;
      const taxable = r.total_price != null ? Number(r.total_price) : qty * (Number(r.unit_price) || 0) - (Number(r.discount_amount) || 0);
      return { ...r, ...describe(r), source: 'scope', qty, net: taxable / qty, ...withDiscount(r.unit_price, r.discount_amount) };
    });
  const annexure = db.prepare(`SELECT an.id as line_id, NULL as section_title, an.description, an.item_code as part_code, an.hsn_code, an.unit,
      NULL as spares_library_id, ${OFFER_COLS}, an.qty, an.rate
    FROM offer_annexures an JOIN offers o ON o.id = an.offer_id JOIN clients c ON c.id = o.client_id WHERE ${LATEST}`).all()
    .map(r => ({ ...r, ...describe(r), source: 'annexure', net: Number(r.rate) > 0 ? Number(r.rate) : null, ...withDiscount(0, 0) }));
  return scope.concat(annexure);
}

function orderEvents() {
  const cols = `${LINE_COLS}, soi.id as so_line_id, soi.rate as so_rate, soi.quantity as so_qty, soi.unit_price as so_list, soi.discount_amount as so_discount,
    so.id as so_id, so.order_date`;
  const liveSo = `JOIN sales_orders so ON so.id = soi.sales_order_id AND so.status <> 'Cancelled'`;
  const spares = `o.offer_format = 'Spares' AND o.is_template = 0`;
  const linked = db.prepare(`SELECT ${cols} FROM sales_order_items soi ${liveSo} JOIN offer_items oi ON oi.id = soi.source_offer_item_id ${LINE_JOINS} WHERE ${spares}`).all();
  const guesses = db.prepare(`SELECT ${cols} FROM offer_items oi ${LINE_JOINS}
    JOIN sales_order_items soi ON soi.sales_order_id = o.sales_order_id AND soi.source_offer_item_id IS NULL
      AND soi.description = COALESCE(NULLIF(oi.description,''), NULLIF(oi.section_title,''), NULLIF(oi.item_code,''), 'Item')
      AND soi.quantity = COALESCE(NULLIF(oi.qty,0), 1)
    ${liveSo}
    WHERE ${spares} AND NOT EXISTS (SELECT 1 FROM sales_order_items x WHERE x.source_offer_item_id = oi.id)`).all();
  const count = (field) => guesses.reduce((m, r) => m.set(r[field], (m.get(r[field]) || 0) + 1), new Map());
  const perLine = count('line_id'), perSoLine = count('so_line_id');
  return linked.concat(guesses.filter(r => perLine.get(r.line_id) === 1 && perSoLine.get(r.so_line_id) === 1))
    .map(r => ({ ...r, ...describe(r), source: 'scope', qty: r.so_qty, net: r.so_rate, ...withDiscount(r.so_list, r.so_discount) }));
}

// Groups quotes and orders by keyFn into one comparison row each.
function groupEvents(keyFn, quotes = quoteEvents(), orders = orderEvents()) {
  const groups = new Map();
  const add = (kind) => (e) => {
    const k = keyFn(e);
    if (!groups.has(k)) groups.set(k, { quotes: [], orders: [] });
    groups.get(k)[kind].push(e);
  };
  quotes.forEach(add('quotes'));
  orders.forEach(add('orders'));
  return [...groups.values()];
}
const byDate = (field) => (a, b) => (a[field] < b[field] ? -1 : a[field] > b[field] ? 1 : a.line_id - b.line_id);

function toRow(g) {
  const quotes = g.quotes.sort(byDate('quote_date')), orders = g.orders.sort(byDate('order_date'));
  const q = quotes[quotes.length - 1], o = orders[orders.length - 1], shown = q || o;
  return {
    client_id: shown.client_id, client_name: shown.client_name,
    spare: shown.name, description: shown.description, make: shown.make, part_code: shown.part_code, hsn_code: shown.hsn_code,
    unit: shown.unit, approximate: shown.approximate, source: shown.source,
    last_quoted_rate: q ? q.net : null, last_quoted_qty: q ? q.qty : null, last_quoted_date: q ? q.quote_date : null, last_quoted_status: q ? q.offer_status : null,
    last_quoted_list_price: q ? q.list_price : null, last_quoted_discount: q ? q.discount : null,
    last_ordered_rate: o ? o.net : null, last_ordered_qty: o ? o.qty : null, last_ordered_date: o ? o.order_date : null,
    last_ordered_list_price: o ? o.list_price : null, last_ordered_discount: o ? o.discount : null,
    quote_count: new Set(quotes.map(x => x.offer_root)).size,
    order_count: new Set(orders.map(x => x.so_id)).size,
  };
}
const newestFirst = (a, b) => String(b.last_quoted_date || '').localeCompare(String(a.last_quoted_date || ''));

function perCustomer(clientId) {
  const mine = (e) => Number(e.client_id) === Number(clientId);
  return groupEvents(e => e.key, quoteEvents().filter(mine), orderEvents().filter(mine)).map(toRow).sort(newestFirst);
}

// One row per customer AND spare; every typed word must appear in its name, description, make, part code or HSN.
function searchBySpare(query) {
  const words = norm(query).split(' ').filter(Boolean);
  if (!words.length) return [];
  const text = (e) => norm([e.name, e.description, e.section_title, e.make, e.part_code, e.hsn_code].join(' '));
  return groupEvents(e => e.client_id + '|' + e.key)
    .filter(g => g.quotes.concat(g.orders).some(e => words.every(w => text(e).includes(w))))
    .map(toRow).sort(newestFirst);
}

function periodKey(dateStr, period) {
  const d = new Date(dateStr);
  if (period === 'year') return String(d.getFullYear());
  return `Q${Math.floor(d.getMonth() / 3) + 1} ${d.getFullYear()}`;
}
const average = (list) => {
  const priced = list.filter(e => e.net != null);
  return priced.length ? priced.reduce((s, e) => s + Number(e.net), 0) / priced.length : null;
};

// Per period (of the quote) and spare: average quoted vs. average ordered net rate.
function trend(period) {
  return groupEvents(e => periodKey(e.quote_date, period) + '|' + e.key).map(g => {
    const e = g.quotes[0] || g.orders[0];
    return {
      period: periodKey(e.quote_date, period), spare: e.name, description: e.description, make: e.make, part_code: e.part_code, hsn_code: e.hsn_code, approximate: e.approximate,
      avg_quoted_rate: average(g.quotes), avg_ordered_rate: average(g.orders),
      quote_count: new Set(g.quotes.map(x => x.offer_root)).size,
      order_count: new Set(g.orders.map(x => x.so_id)).size,
    };
  }).sort((a, b) => (a.period.split(' ').reverse().join() < b.period.split(' ').reverse().join() ? 1 : -1));
}

// Read-only audit of data lost before 2027-01-02: library links dropped by a line edit, Annexure columns dropped by a revision.
function damaged() {
  const annexure = db.prepare(`SELECT o.offer_no, o.version, o.status, c.name as client_name, an.id, an.offer_id, an.description, an.item_code, an.hsn_code, an.rate, an.amount
    FROM offer_annexures an JOIN offers o ON o.id = an.offer_id LEFT JOIN clients c ON c.id = o.client_id
    WHERE COALESCE(an.rate,0) = 0 OR COALESCE(an.item_code,'') = '' OR COALESCE(an.hsn_code,'') = '' ORDER BY o.offer_no, o.version, an.sort_order`).all()
    .map(r => {
      const was = db.prepare(`SELECT p.item_code, p.hsn_code, p.rate, p.amount, po.version
        FROM offer_annexures p JOIN offers po ON po.id = p.offer_id, offers o, offer_annexures an
        WHERE o.id = ? AND an.id = ? AND ${ROOT('po')} = ${ROOT('o')} AND po.version < o.version
          AND lower(trim(COALESCE(p.description,''))) = lower(trim(COALESCE(an.description,'')))
          AND ((COALESCE(an.rate,0) = 0 AND p.rate > 0) OR (COALESCE(an.item_code,'') = '' AND p.item_code <> '') OR (COALESCE(an.hsn_code,'') = '' AND p.hsn_code <> ''))
        ORDER BY po.version DESC LIMIT 1`).get(r.offer_id, r.id);
      return was ? { offer_no: r.offer_no, version: r.version, status: r.status, client_name: r.client_name, description: r.description, from_version: was.version, item_code: was.item_code, hsn_code: was.hsn_code, rate: was.rate } : null;
    }).filter(Boolean);

  const library = new Map(db.prepare('SELECT id, title FROM spares_library').all().map(l => [norm(l.title), l]));
  const links = db.prepare(`SELECT o.offer_no, o.version, o.status, c.name as client_name, oi.id, oi.offer_id, oi.section_title, oi.description
    FROM offer_items oi JOIN offers o ON o.id = oi.offer_id LEFT JOIN clients c ON c.id = o.client_id
    WHERE o.offer_format = 'Spares' AND o.is_template = 0 AND oi.spares_library_id IS NULL ORDER BY o.offer_no, o.version, oi.sort_order`).all()
    .map(r => {
      const was = db.prepare(`SELECT p.spares_library_id as id, l.title, po.version
        FROM offer_items p JOIN offers po ON po.id = p.offer_id JOIN spares_library l ON l.id = p.spares_library_id, offers o
        WHERE o.id = ? AND ${ROOT('po')} = ${ROOT('o')} AND po.version < o.version AND lower(trim(COALESCE(p.section_title,''))) = ?
        ORDER BY po.version DESC LIMIT 1`).get(r.offer_id, String(r.section_title || '').trim().toLowerCase());
      const match = was || library.get(norm(r.section_title));
      if (!match) return null;
      return { offer_no: r.offer_no, version: r.version, status: r.status, client_name: r.client_name, spare: r.section_title, library_title: match.title,
        evidence: was ? `Linked in version ${was.version}` : 'Name matches a library entry (may never have been linked)' };
    }).filter(Boolean);
  return { links, annexure };
}

module.exports = { perCustomer, trend, searchBySpare, damaged };
