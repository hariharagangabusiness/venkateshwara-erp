function esc(s) {
  return (s === null || s === undefined) ? '' : String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function fmt(n) { return Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 }); }
// Line breaks in a multi-line description (Sales Order lines) survive into the PDF table cell.
function nl2br(s) { return esc(s).replace(/\r?\n/g, '<br>'); }

module.exports = { esc, fmt, nl2br };
