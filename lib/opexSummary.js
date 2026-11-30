// Operating Expenses Monthly Category Summary: the one definition of the numbers (used by the on-screen report and by both exports),
// plus the MoM / YoY analysis and the .xlsx / .pptx builders (2026-11-30). Takes the db handle so it has no require cycle.
'use strict';
const XLSX = require('xlsx');
const PptxGenJS = require('pptxgenjs');
const { formatDate } = require('./dateFormat');

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const NAVY = '1E3A5F', WASH = 'F7F9FB', RULE = 'DDE3E8', GREEN = '2F855A', RED = 'C53030', INK = '1A202C', PENCIL = '6B7686';

// Month x Category grid for one calendar year. An active category always shows (zeros included); an inactive one only when it has spend that
// year; spend with no category is bucketed as "(Uncategorized)" so the total always reconciles.
function loadOpexSummary(db, year) {
  const allCategories = db.prepare('SELECT * FROM operating_expense_categories ORDER BY sort_order, name').all();
  const rows = db.prepare(`
    SELECT COALESCE(category, '(Uncategorized)') as category, substr(expense_date, 1, 7) as month, SUM(amount) as total
    FROM operating_expenses WHERE substr(expense_date, 1, 4) = ?
    GROUP BY COALESCE(category, '(Uncategorized)'), substr(expense_date, 1, 7)
  `).all(year);
  const byCategory = {};
  const namesWithData = new Set();
  rows.forEach(r => {
    byCategory[r.category] = byCategory[r.category] || {};
    byCategory[r.category][r.month] = r.total;
    namesWithData.add(r.category);
  });
  const namesToShow = [];
  allCategories.forEach(c => {
    if (c.active || namesWithData.has(c.name)) namesToShow.push(c.name);
    namesWithData.delete(c.name);
  });
  Array.from(namesWithData).sort().forEach(name => namesToShow.push(name));
  const months = Array.from({ length: 12 }, (_, i) => `${year}-${String(i + 1).padStart(2, '0')}`);
  const grid = namesToShow.map(name => ({ category: name, months: months.map(m => (byCategory[name] && byCategory[name][m]) || 0) }));
  const monthTotals = months.map((m, i) => grid.reduce((s, r) => s + r.months[i], 0));
  return { year, months, categories: grid, monthTotals, grandTotal: monthTotals.reduce((a, b) => a + b, 0) };
}

const inr = (n) => Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 0 });
const signedInr = (n) => (n > 0 ? '+' : n < 0 ? '-' : '') + '₹' + inr(Math.abs(n));
const pctText = (p) => (p === null ? 'N/A' : (p > 0 ? '+' : '') + p.toFixed(1) + '%');

// Focus month = the latest month of the year that has spend. MoM compares it with the month before (December of the previous year when the
// focus is January); YoY compares it, and the year-to-date, with the same period of the previous year. A zero base gives pct = null ("N/A").
function analyse(cur, prev) {
  let idx = -1;
  cur.monthTotals.forEach((t, i) => { if (t > 0) idx = i; });
  if (idx < 0) return null;
  const prevYear = String(Number(cur.year) - 1);
  const prevMap = new Map((prev ? prev.categories : []).map(c => [c.category, c.months]));
  const curMap = new Map(cur.categories.map(c => [c.category, c.months]));
  const names = [...curMap.keys(), ...[...prevMap.keys()].filter(n => !curMap.has(n))];
  const z = new Array(12).fill(0);
  const row = (category, base, now) => { const delta = now - base; return { category, base, cur: now, delta, pct: base > 0 ? (delta / base) * 100 : null }; };
  const sumTo = (m, upto) => m.slice(0, upto + 1).reduce((a, b) => a + b, 0);
  const priorIdx = idx - 1;
  const mom = names.map(n => {
    const c = curMap.get(n) || z, p = prevMap.get(n) || z;
    return row(n, priorIdx >= 0 ? c[priorIdx] : p[11], c[idx]);
  });
  const yoy = names.map(n => row(n, (prevMap.get(n) || z)[idx], (curMap.get(n) || z)[idx]));
  const ytd = names.map(n => row(n, sumTo(prevMap.get(n) || z, idx), sumTo(curMap.get(n) || z, idx)));
  const total = (rows) => row('Total', rows.reduce((s, r) => s + r.base, 0), rows.reduce((s, r) => s + r.cur, 0));
  return {
    idx, focusLabel: `${MONTHS[idx]} ${cur.year}`,
    priorLabel: priorIdx >= 0 ? `${MONTHS[priorIdx]} ${cur.year}` : `Dec ${prevYear}`,
    yoyLabel: `${MONTHS[idx]} ${prevYear}`, prevYear, prevHasData: !!(prev && prev.grandTotal > 0),
    mom, yoy, ytd, momTotal: total(mom), yoyTotal: total(yoy), ytdTotal: total(ytd),
  };
}

function movers(rows) {
  const active = rows.filter(r => r.cur || r.base);
  const up = active.filter(r => r.delta > 0).sort((a, b) => b.delta - a.delta)[0];
  const down = active.filter(r => r.delta < 0).sort((a, b) => a.delta - b.delta)[0];
  return { up, down };
}
function commentary(label, baseLabel, tot, rows) {
  const { up, down } = movers(rows);
  const parts = [`Total spend ${label}: ₹${inr(tot.cur)} vs ₹${inr(tot.base)} in ${baseLabel} (${signedInr(tot.delta)}, ${pctText(tot.pct)}).`];
  if (up) parts.push(`Biggest increase: ${up.category} (${signedInr(up.delta)}, ${pctText(up.pct)}).`);
  if (down) parts.push(`Biggest decrease: ${down.category} (${signedInr(down.delta)}, ${pctText(down.pct)}).`);
  return parts.join(' ');
}

// ---------------- Excel ----------------
function buildOpexXlsx(summary, company, generatedAt) {
  const name = company.trade_name || company.legal_name || 'Venkateshwara Engineers';
  const header = ['Category', ...MONTHS.map(m => `${m} ${summary.year}`), 'Total'];
  const aoa = [
    [name], ['Operating Expenses - Monthly Category Summary'], [`Period: January - December ${summary.year}`], [`Generated: ${formatDate(generatedAt)}`], [],
    header,
    ...summary.categories.map(r => [r.category, ...r.months, r.months.reduce((a, b) => a + b, 0)]),
    ['Total', ...summary.monthTotals, summary.grandTotal],
  ];
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  const firstData = 6; // zero-based row index of the first category row
  for (let r = firstData; r < aoa.length; r++) {
    for (let c = 1; c < header.length; c++) {
      const cell = ws[XLSX.utils.encode_cell({ r, c })];
      if (cell) { cell.t = 'n'; cell.z = '#,##0.00'; }
    }
  }
  ws['!cols'] = [{ wch: 30 }, ...MONTHS.map(() => ({ wch: 13 })), { wch: 16 }];
  ws['!merges'] = [0, 1, 2, 3].map(r => ({ s: { r, c: 0 }, e: { r, c: header.length - 1 } }));
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, `OpEx ${summary.year}`);
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
}

// ---------------- PowerPoint ----------------
function addTitleBar(slide, text) {
  slide.addShape('rect', { x: 0, y: 0, w: 13.33, h: 0.9, fill: { color: NAVY } });
  slide.addText(text, { x: 0.5, y: 0.12, w: 12.3, h: 0.66, fontSize: 22, bold: true, color: 'FFFFFF', fontFace: 'Calibri' });
}
const head = (t, extra = {}) => ({ text: t, options: { bold: true, color: 'FFFFFF', fill: { color: NAVY }, fontSize: 9, ...extra } });

function comparisonSlide(pptx, title, rows, tot, baseLabel, curLabel, note) {
  const slide = pptx.addSlide();
  addTitleBar(slide, title);
  const shown = rows.filter(r => r.cur || r.base).sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));
  const tableRows = [[head('Category'), head(baseLabel, { align: 'right' }), head(curLabel, { align: 'right' }), head('Variance (₹)', { align: 'right' }), head('Variance (%)', { align: 'right' })]];
  [...shown.slice(0, 9), tot].forEach((r, i) => {
    const bold = r.category === 'Total';
    const colour = r.delta > 0 ? RED : r.delta < 0 ? GREEN : INK; // more spend is the "bad" direction
    const fill = { color: bold ? 'E8EDF3' : (i % 2 ? WASH : 'FFFFFF') };
    tableRows.push([
      { text: r.category, options: { bold, fill, fontSize: 9 } },
      { text: '₹' + inr(r.base), options: { align: 'right', bold, fill, fontSize: 9 } },
      { text: '₹' + inr(r.cur), options: { align: 'right', bold, fill, fontSize: 9 } },
      { text: signedInr(r.delta), options: { align: 'right', bold, fill, fontSize: 9, color: colour } },
      { text: pctText(r.pct), options: { align: 'right', bold, fill, fontSize: 9, color: colour } },
    ]);
  });
  slide.addTable(tableRows, { x: 0.4, y: 1.1, w: 6.7, colW: [2.1, 1.1, 1.1, 1.2, 1.2], border: { type: 'solid', color: RULE, pt: 0.5 } });
  const top = shown.slice(0, 8);
  if (top.length) {
    slide.addChart(pptx.charts.BAR, [
      { name: baseLabel, labels: top.map(r => r.category), values: top.map(r => Math.round(r.base)) },
      { name: curLabel, labels: top.map(r => r.category), values: top.map(r => Math.round(r.cur)) },
    ], { x: 7.3, y: 1.1, w: 5.7, h: 4.2, barDir: 'col', barGrouping: 'clustered', chartColors: ['9AA9BC', NAVY], showLegend: true, legendPos: 'b', legendFontSize: 9,
      catAxisLabelFontSize: 8, valAxisLabelFontSize: 8, valAxisLabelFormatCode: '#,##0', showTitle: true, title: 'Top movers (₹)', titleFontSize: 11, titleColor: INK });
  }
  slide.addText(note, { x: 0.4, y: 5.6, w: 12.5, h: 1.2, fontSize: 12, color: INK, valign: 'top', fontFace: 'Calibri' });
  return slide;
}

async function buildOpexPptx(summary, prevSummary, company, generatedAt) {
  const name = company.trade_name || company.legal_name || 'Venkateshwara Engineers';
  const a = analyse(summary, prevSummary);
  const pptx = new PptxGenJS();
  pptx.layout = 'LAYOUT_WIDE';

  // 1. Title
  const s1 = pptx.addSlide();
  s1.background = { color: NAVY };
  s1.addText('Operating Expenses Summary', { x: 0.7, y: 1.5, w: 12, h: 1, fontSize: 40, bold: true, color: 'FFFFFF' });
  s1.addText(`${name}  |  January - December ${summary.year}  |  Generated ${formatDate(generatedAt)}`, { x: 0.7, y: 2.6, w: 12, h: 0.5, fontSize: 16, color: 'DDE3E8' });
  s1.addText('Total spend', { x: 0.7, y: 3.8, w: 5, h: 0.4, fontSize: 14, color: 'DDE3E8' });
  s1.addText('₹' + inr(summary.grandTotal), { x: 0.7, y: 4.2, w: 8, h: 0.9, fontSize: 44, bold: true, color: 'FFFFFF' });
  if (a) s1.addText(`${a.focusLabel}: ₹${inr(a.momTotal.cur)}   |   YTD vs ${a.prevYear}: ${a.prevHasData ? pctText(a.ytdTotal.pct) : 'N/A'}`, { x: 0.7, y: 5.2, w: 12, h: 0.4, fontSize: 14, color: 'F2C686' });

  // 2. Monthly category breakdown (as many slides as the category count needs)
  const per = 11;
  // Categories with no spend all year are left off the deck (the Excel export and the screen keep every row), with a footnote saying so.
  const cats = summary.categories.filter(r => r.months.some(v => v));
  const omitted = summary.categories.length - cats.length;
  for (let i = 0; i < Math.max(cats.length, 1); i += per) {
    const slide = pptx.addSlide();
    addTitleBar(slide, `Monthly Category Breakdown ${summary.year}${cats.length > per ? ` (${Math.floor(i / per) + 1}/${Math.ceil(cats.length / per)})` : ''}`);
    const chunk = cats.slice(i, i + per);
    const last = i + per >= cats.length;
    const rows = [[head('Category', { fontSize: 8 }), ...MONTHS.map(m => head(m, { align: 'right', fontSize: 8 })), head('Total', { align: 'right', fontSize: 8 })]];
    chunk.forEach((r, k) => {
      const fill = { color: k % 2 ? WASH : 'FFFFFF' };
      rows.push([{ text: r.category, options: { fontSize: 8, fill } }, ...r.months.map(v => ({ text: v ? inr(v) : '-', options: { align: 'right', fontSize: 8, fill } })),
        { text: inr(r.months.reduce((x, y) => x + y, 0)), options: { align: 'right', bold: true, fontSize: 8, fill } }]);
    });
    if (last) {
      const fill = { color: 'E8EDF3' };
      rows.push([{ text: 'Total', options: { bold: true, fontSize: 8, fill } }, ...summary.monthTotals.map(v => ({ text: v ? inr(v) : '-', options: { align: 'right', bold: true, fontSize: 8, fill } })),
        { text: inr(summary.grandTotal), options: { align: 'right', bold: true, fontSize: 8, fill } }]);
    }
    slide.addTable(rows, { x: 0.35, y: 1.1, w: 12.6, colW: [2.2, ...MONTHS.map(() => 0.78), 1.04], border: { type: 'solid', color: RULE, pt: 0.5 } });
    slide.addText('Amounts in ₹' + (omitted ? `  |  ${omitted} categor${omitted === 1 ? 'y' : 'ies'} with no spend this year omitted` : ''), { x: 0.35, y: 7.0, w: 9, h: 0.3, fontSize: 9, color: PENCIL });
  }

  // 3 + 4. MoM and YoY
  if (!a) {
    const s = pptx.addSlide();
    addTitleBar(s, 'Month-over-Month and Year-over-Year Analysis');
    s.addText(`No Operating Expenses recorded in ${summary.year}.`, { x: 0.5, y: 3, w: 12, h: 1, fontSize: 20, color: PENCIL, align: 'center' });
  } else {
    comparisonSlide(pptx, `Month-over-Month: ${a.focusLabel} vs ${a.priorLabel}`, a.mom, a.momTotal, a.priorLabel, a.focusLabel,
      commentary(a.focusLabel, a.priorLabel, a.momTotal, a.mom));
    if (a.prevHasData) {
      comparisonSlide(pptx, `Year-over-Year: ${a.focusLabel} vs ${a.yoyLabel}`, a.yoy, a.yoyTotal, a.yoyLabel, a.focusLabel,
        commentary(a.focusLabel, a.yoyLabel, a.yoyTotal, a.yoy) + `  Year to date (Jan-${MONTHS[a.idx]}): ₹${inr(a.ytdTotal.cur)} vs ₹${inr(a.ytdTotal.base)} (${signedInr(a.ytdTotal.delta)}, ${pctText(a.ytdTotal.pct)}).`);
    } else {
      const s = pptx.addSlide();
      addTitleBar(s, `Year-over-Year: ${a.focusLabel} vs ${a.yoyLabel}`);
      s.addText(`No Operating Expenses were recorded in ${a.prevYear}, so a year-over-year comparison is N/A.\nThis year: ${a.focusLabel} ₹${inr(a.yoyTotal.cur)}; year to date ₹${inr(a.ytdTotal.cur)}.`,
        { x: 0.5, y: 2.8, w: 12.3, h: 1.6, fontSize: 18, color: INK, align: 'center' });
    }
  }
  return pptx.write({ outputType: 'nodebuffer' });
}

module.exports = { loadOpexSummary, analyse, buildOpexXlsx, buildOpexPptx };
