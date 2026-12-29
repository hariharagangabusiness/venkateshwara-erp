// ---- GRN receipt lot labels and the camera barcode / QR scanner (2026-12-29) ----
// A label's QR is a link (<origin>/?scan=GRN-12-L1), so a phone's own camera app works too.
function extractScanCode(text) {
  const t = String(text || '').trim();
  const m = /[?&]scan=([^&#]+)/.exec(t);
  return m ? decodeURIComponent(m[1]) : t;
}

let SCANNER = null, SCAN_CARD = null;
function loadScannerLib() {
  if (window.Html5Qrcode) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = '/vendor/html5-qrcode.min.js';
    s.onload = resolve;
    s.onerror = () => { s.remove(); reject(new Error('Scanner library could not be loaded.')); };
    document.head.appendChild(s);
  });
}
async function stopScanner() {
  const s = SCANNER; SCANNER = null;
  if (!s) return;
  try { await s.stop(); s.clear(); } catch (e) { /* camera never started */ }
}
// The modal can be closed several ways, so the camera is released when its box leaves the page.
new MutationObserver(() => { if (SCANNER && !document.getElementById('scan-camera')) stopScanner(); })
  .observe(document.body, { childList: true });

window.openScanner = async () => {
  await stopScanner();
  openAppModal('Scan Barcode / QR', `
    <div id="scan-camera" style="width:100%;max-width:420px;margin:0 auto;"></div>
    <div id="scan-hint" class="muted" style="margin:8px 0;" role="status">Starting camera...</div>
    <form onsubmit="event.preventDefault();showScanResult(document.getElementById('scan-code').value)" style="display:flex;gap:8px;">
      <input id="scan-code" aria-label="Barcode or lot code" placeholder="Type or scan with a USB scanner" autocomplete="off" style="flex:1;min-width:0;font-size:16px;padding:10px;">
      <button class="btn" type="submit">Go</button>
    </form>`);
  const hint = document.getElementById('scan-hint');
  const fallback = (why) => {
    hint.textContent = `${why} Type the code or use a USB scanner below, or point your phone's camera app at the label's QR.`;
    document.getElementById('scan-code').focus();
  };
  if (!window.isSecureContext) return fallback('The in-page camera needs https://.');
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return fallback('This browser cannot use the camera.');
  try {
    await loadScannerLib();
    if (!document.getElementById('scan-camera')) return; // closed while loading
    const scanner = new Html5Qrcode('scan-camera', { verbose: false });
    await scanner.start({ facingMode: 'environment' }, { fps: 10, qrbox: (w, h) => ({ width: Math.round(w * 0.8), height: Math.round(Math.min(h, w) * 0.6) }) },
      (text) => { if (SCANNER === scanner) showScanResult(text); });
    SCANNER = scanner;
    if (!document.getElementById('scan-camera')) return stopScanner();
    hint.textContent = 'Point the camera at a lot label or item barcode.';
  } catch (e) { fallback('Camera not available (permission denied or in use).'); }
};

window.showScanResult = async (raw) => {
  const code = extractScanCode(raw);
  if (!code) return;
  await stopScanner();
  let d;
  try { d = await api('/purchase/store/scan/' + encodeURIComponent(code)); }
  catch (e) {
    openAppModal('Not found', `<div class="msg err" style="display:block;">${esc(e.message)}</div><button class="btn" type="button" onclick="openScanner()">Scan again</button>`);
    return;
  }
  SCAN_CARD = d;
  const line = (label, value) => `<p style="margin:0 0 6px;"><b>${label}:</b> ${value || '-'}</p>`;
  const again = '<button class="btn outline" type="button" onclick="openScanner()">Scan another</button>';
  if (d.type === 'item') {
    const i = d.item;
    openAppModal(`${esc(i.item_code)} &mdash; ${esc(i.name)}`, line('Total stock', `${i.current_stock} ${esc(i.unit)}`) + line('Rack / Bin', esc(i.location))
      + collapsiblePanel('scan-item-lots', `Open receipt lots (${d.lots.length})`, tableHTML(['Lot', 'Project', 'Balance', 'Bin'], d.lots, l => `<tr>
        <td><a href="#" onclick="event.preventDefault();showScanResult('${esc(l.lot_code)}')">${esc(l.lot_code)}</a></td>
        <td>${esc(l.project_code) || 'General Stock'}</td><td>${l.remaining_qty} / ${l.received_qty}</td><td>${esc(l.bin_location) || '-'}</td></tr>`)) + again);
    return;
  }
  const l = d.lot, canStore = has('store.manage');
  openAppModal(`${esc(l.lot_code)} ${badge(l.grn_status)}`, `
    <h4 style="margin:0 0 8px;">${esc(l.client_name) || (l.project_id ? '-' : 'GENERAL STOCK')}</h4>
    ${l.project_id ? line('Sales Order / Project', [l.order_no, l.project_code].filter(Boolean).map(esc).join(' / '))
      + line('Project', `${esc(l.project_title)} ${badge(l.project_status)}`)
      + collapsiblePanel('scan-job-cards', `Job cards (${d.job_cards.length})`, tableHTML(['Stage', 'Status'], d.job_cards, j => `<tr><td>${esc(j.stage)}</td><td>${badge(j.status)}</td></tr>`)) : ''}
    ${line('Item', `${esc(l.item_name)} (${esc(l.item_code)})`)}
    ${line('Vendor', esc(l.vendor_name))}${line('PO', esc(l.po_no))}${line('Received', fmtDMY(l.received_at))}
    ${line('Rack / Bin', esc(l.bin_location))}
    ${line('Balance', l.remaining_qty === null ? `Not tracked (received ${l.received_qty} ${esc(l.unit)} before lot tracking)` : `${l.remaining_qty} / ${l.received_qty} ${esc(l.unit)}`)}
    ${l.reserved ? '<p class="muted">Reserved for this project.</p>' : ''}
    <div style="display:flex;gap:8px;flex-wrap:wrap;">
      ${canStore && l.remaining_qty !== 0 ? `<button class="btn" type="button" onclick="issueFromScannedLot()">${l.project_id ? 'Issue to This Project' : 'Issue from This Lot'}</button>` : ''}
      ${canStore ? '<button class="btn outline" type="button" onclick="editScannedBin()">Update Rack/Bin</button>' : ''}
      ${again}
    </div>`);
};

window.editScannedBin = async () => {
  const l = SCAN_CARD.lot;
  const bin = prompt(`Rack / bin location for lot ${l.lot_code}:`, l.bin_location || '');
  if (bin === null) return;
  try {
    await api('/purchase/store/lots/' + l.id, { method: 'PATCH', body: JSON.stringify({ bin_location: bin }) });
    showScanResult(l.lot_code);
  } catch (e) { alert(e.message); }
};
// The Store Issue tab reads ISSUE_PREFILL once when it renders (purchase.js).
window.issueFromScannedLot = async () => {
  const l = SCAN_CARD.lot;
  window.ISSUE_PREFILL = { project_id: l.project_status === 'Completed' ? '' : l.project_id, item_id: l.item_id, lot_id: l.id, lot_code: l.lot_code };
  CURRENT_STOCK_TAB = 'issue';
  closeAppModal();
  await navigate('stock-in-out');
};

// POST that asks for an override reason when the server says the stock is reserved for another project.
window.postWithOverride = async (path, body) => {
  try { return await api(path, { method: 'POST', body: JSON.stringify(body) }); }
  catch (e) {
    if (!e.data || !e.data.needs_override || !e.data.can_override) throw e;
    const reason = (prompt(e.message + '\n\nOverride reason:') || '').trim();
    if (!reason) throw new Error('Not issued - no override reason given.');
    return api(path, { method: 'POST', body: JSON.stringify({ ...body, override_reason: reason }) });
  }
};

// ---- Receipt labels ----
let LABEL_LOTS = [];
window.openReceiptLabels = async (grnId) => {
  try {
    LABEL_LOTS = await api(`/purchase/store/grn-labels?grn_id=${grnId}&origin=${encodeURIComponent(location.origin)}`);
  } catch (e) { alert(e.message); return; }
  openAppModal('Print Receipt Labels', `
    <label>Layout</label>
    <select id="label-layout"><option value="thermal">Thermal roll 75 x 50 mm</option><option value="a4">A4 sticker sheet (10 per page, 99 x 57 mm)</option></select>
    ${tableHTML(['Lot', 'Item', 'Qty', 'Copies'], LABEL_LOTS.map((l, i) => ({ ...l, i })), l => `<tr><td>${esc(l.lot_code)}</td><td>${esc(l.item_name)}</td>
      <td>${l.received_qty} ${esc(l.unit)}</td><td><input type="number" min="0" max="200" step="1" value="1" id="label-copies-${l.i}" aria-label="Copies for ${esc(l.lot_code)}" style="width:70px;"></td></tr>`)}
    <button class="btn" type="button" onclick="printReceiptLabels()">Print</button>`);
};
function receiptLabelHTML(l) {
  return `<div class="label">
    <div class="head"><b>${esc(l.client_name) || (l.project_id ? '-' : 'GENERAL STOCK')}</b>${l.project_id ? `<br>${[l.order_no, l.project_code].filter(Boolean).map(esc).join(' / ')}` : ''}</div>
    <div class="body"><div class="text">
      <b>${esc(l.item_code)}</b> ${esc(l.item_name)}<br>Recd: <b>${l.received_qty} ${esc(l.unit)}</b><br>
      ${esc(l.lot_code)} &nbsp; ${esc(l.po_no)}<br>${fmtDMY(l.received_at)}<br>Bin: ${esc(l.bin_location) || '-'}
    </div><div class="qr"><img src="${l.qr}" alt="QR ${esc(l.lot_code)}"><div>${esc(l.lot_code)}</div></div></div>
  </div>`;
}
window.receiptLabelsDocument = (layout, lots) => {
  const a4 = layout === 'a4';
  return `<!doctype html><meta charset="utf-8"><title>Receipt labels</title><style>
    @page { size: ${a4 ? 'A4' : '75mm 50mm'}; margin: ${a4 ? '6mm' : '0'}; }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { font: 9pt/1.25 Arial, sans-serif; color: #000; }
    .sheet { ${a4 ? 'display:grid; grid-template-columns:99mm 99mm; grid-auto-rows:57mm;' : ''} }
    .label { width: ${a4 ? '99mm' : '75mm'}; height: ${a4 ? '57mm' : '49.5mm'}; padding: 3mm; overflow: hidden; break-inside: avoid; ${a4 ? '' : 'break-after: page;'} }
    .label:last-child { break-after: auto; }
    .head { border-bottom: 1px solid #000; padding-bottom: 1mm; margin-bottom: 1.5mm; font-size: 10pt; max-height: 11mm; overflow: hidden; }
    .body { display: flex; gap: 2mm; } .text { flex: 1; min-width: 0; overflow-wrap: anywhere; max-height: ${a4 ? '40mm' : '32mm'}; overflow: hidden; }
    .qr { width: 25mm; text-align: center; font-size: 7pt; } .qr img { width: 25mm; height: 25mm; }
  </style><div class="sheet">${lots.map(receiptLabelHTML).join('')}</div>`;
};
window.printReceiptLabels = () => {
  const copies = LABEL_LOTS.flatMap((l, i) => Array(Math.max(0, Math.min(200, parseInt(val('label-copies-' + i), 10) || 0))).fill(l));
  if (!copies.length) { alert('Set at least one copy.'); return; }
  const win = window.open('', '_blank');
  if (!win) { alert('Allow pop-ups for this site to print labels.'); return; }
  win.document.write(receiptLabelsDocument(val('label-layout'), copies));
  win.document.close();
  // QR images are data URIs; give the layout a tick before the print dialog.
  win.onafterprint = () => win.close();
  setTimeout(() => { win.focus(); win.print(); }, 300);
};
