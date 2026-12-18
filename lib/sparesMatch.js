// Duplicate matching for the Spares Library (and, warn-only, the Item Master).
// ONE definition used by the offer line check, the Add / bulk / Move-to-Spares / approve routes,
// the pending review queue and the Admin "scan existing spares" tool.
//
// exact  = same normalised title (punctuation, case, spacing, word order and a trailing plural "s" ignored).
//          Only this blocks (409).
// near   = a warning only, never blocks: token overlap >= 0.75, edit distance <= 2 on the ordered text,
//          the same part code, or the same HSN plus a reasonably close title.
//          Digit-bearing tokens (6205, 25mm, 3hp, m12, 35x52x7) identify a distinct part: when BOTH titles
//          have them and the sets differ, only the same part code (or a long title with >= 80% overlap) is near.
const { db } = require('../db');

// "35 x 52 x 7", "35X52X7" and "35x52x7" are the same dimension string
const clean = (s) => String(s || '').toLowerCase().replace(/(\d)\s*[x\u00d7]\s*(?=\d)/g, '$1x').replace(/(\d)\s+(?=(?:mm|cm|m|kg|hp|kw|kva|hz|bar|v|psi|ltr|mtr)\b)/g, '$1').replace(/[^a-z0-9]+/g, ' ').trim();
const singular = (t) => (t.length > 3 && t.endsWith('s') && !t.endsWith('ss') ? t.slice(0, -1) : t);
const tokens = (s) => [...new Set(clean(s).split(' ').filter(Boolean).map(singular))].sort();
const numTokens = (tok) => tok.filter(t => /\d/.test(t)).join(' ');
const normTitle = (s) => tokens(s).join(' ');
const normCode = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

function editDistance(a, b) {
  if (Math.abs(a.length - b.length) > 2) return 3;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}
const jaccard = (a, b) => {
  if (!a.length || !b.length) return 0;
  const sb = new Set(b);
  const inter = a.filter(x => sb.has(x)).length;
  return inter / (a.length + b.length - inter);
};

// Compares one proposed spare with one existing entry. Returns null when unrelated, else { level, reason }.
const prep = (x) => x._p || (x._p = { tok: tokens(x.title), clean: clean(x.title), code: normCode(x.part_code) });
function compare(p, c) {
  const P = prep(p), C = prep(c);
  if (P.tok.length && P.tok.join(' ') === C.tok.join(' ')) return { level: 'exact', reason: 'Same title' };
  if (P.code && P.code === C.code) return { level: 'near', reason: 'Same part code' };
  const j = jaccard(P.tok, C.tok);
  const nP = numTokens(P.tok), nC = numTokens(C.tok);
  if (nP && nC && nP !== nC) {
    // shortcut: "long" = both titles >= 6 words; tune if real descriptive titles still false-flag
    return P.tok.length >= 6 && C.tok.length >= 6 && j >= 0.8 ? { level: 'near', reason: 'Very similar words' } : null;
  }
  if (j >= 0.75) return { level: 'near', reason: 'Very similar words' };
  const a = P.clean, b = C.clean;
  if (a.length >= 5 && b.length >= 5 && editDistance(a, b) <= 2) return { level: 'near', reason: 'Almost the same spelling' };
  const ph = String(p.hsn_code || '').trim(), ch = String(c.hsn_code || '').trim();
  if (ph && ph === ch && j >= 0.5) return { level: 'near', reason: 'Same HSN and a close title' };
  return null;
}

// Library rows + still-pending suggestions (a pending one is not yet selectable but must not be repeated).
function loadCandidates() {
  const lib = db.prepare(`SELECT id, title, unit, rate, part_code, hsn_code, image_path FROM spares_library`).all()
    .map(r => ({ ...r, source: 'library', status: 'In library' }));
  const pend = db.prepare(`SELECT id, title, unit, rate, part_code, hsn_code, image_path FROM section_title_suggestions WHERE status = 'Pending' AND library_type = 'Spares'`).all()
    .map(r => ({ ...r, source: 'pending', status: 'Pending review' }));
  return [...lib, ...pend];
}

// check({title, part_code, hsn_code}, { excludeLibraryId, excludeSuggestionId, candidates }) -> { exact: [...], near: [...] }
function check(p, opts = {}) {
  const exact = [], near = [];
  for (const c of (opts.candidates || loadCandidates())) {
    if (c.source === 'library' && opts.excludeLibraryId && Number(c.id) === Number(opts.excludeLibraryId)) continue;
    if (c.source === 'pending' && opts.excludeSuggestionId && Number(c.id) === Number(opts.excludeSuggestionId)) continue;
    const m = compare(p, c);
    if (!m) continue;
    const row = { id: c.id, source: c.source, status: c.status, title: c.title, unit: c.unit, rate: c.rate, part_code: c.part_code, hsn_code: c.hsn_code, level: m.level, reason: m.reason };
    (m.level === 'exact' ? exact : near).push(row);
  }
  return { exact, near: near.slice(0, 8) };
}

// Groups the existing library into clusters of suspected duplicates (union-find over exact / near pairs).
function clusters(rows) {
  const parent = rows.map((_, i) => i);
  const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const reasons = new Map();
  for (let i = 0; i < rows.length; i++) {
    for (let j = i + 1; j < rows.length; j++) {
      const m = compare(rows[i], rows[j]);
      if (!m) continue;
      parent[find(i)] = find(j);
      reasons.set(`${rows[i].id}-${rows[j].id}`, m.reason);
    }
  }
  const groups = new Map();
  rows.forEach((r, i) => { const k = find(i); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(r); });
  return [...groups.values()].filter(g => g.length > 1).map(g => {
    const ids = g.map(x => x.id);
    const why = [...new Set([...reasons].filter(([k]) => k.split('-').every(x => ids.includes(Number(x)))).map(([, v]) => v))];
    return { rows: g, reasons: why };
  });
}

module.exports = { check, clusters, compare, normTitle, loadCandidates, clean, tokens, numTokens, normCode };
