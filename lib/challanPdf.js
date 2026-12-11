const fs = require('fs');
const os = require('os');
const path = require('path');
const { getBrowser } = require('./browserPath');
const { WATERMARK_STYLE, watermarkHtml, PDF_BASE_TYPOGRAPHY, LETTERHEAD_STYLE, companyLetterheadHtml } = require('./pdfBranding');
const { getCompanySettings } = require('./settings');
const { formatDate } = require('./dateFormat');
const { esc, fmt, nl2br } = require('./pdfHtml');

 
// Address / state / phone lines print only when filled, so older challans look as before.
function partyHtml(c, who) {
  const state = [c[who + '_state'], c[who + '_state_code'] && '(' + c[who + '_state_code'] + ')'].filter(Boolean).join(' ');
  return `<b>${esc(c[who + '_name'])||'-'}</b> (${esc(c[who + '_gstin'])||'GSTIN N/A'})`
    + (c[who + '_address'] ? '<br>' + nl2br(c[who + '_address']) : '')
    + (state ? '<br>State: ' + esc(state) : '')
    + (c[who + '_phone'] ? '<br>Phone: ' + esc(c[who + '_phone']) : '');
}

function challanHtml(c, items, company) {
  return `<!doctype html><html><head><meta charset="utf-8"><style>
    body{padding:0;margin:0;color:#111;}
    h1{font-size:18px;margin:0 0 2px;} .sub{color:#555;font-size:12px;margin-bottom:16px;}
    /* border-collapse:collapse stops Chromium repeating <thead> across a
       page break when printing, so cell borders are drawn with box-shadow
       instead of border - same look, doesn't trigger the bug. */
    table{width:100%;border-collapse:separate;border-spacing:0;margin-top:14px;} thead{display:table-header-group;} tr{page-break-inside:avoid;} th,td{box-shadow:inset 0 0 0 1px #999;padding:6px 8px;font-size:12px;text-align:left;}
    .meta{display:grid;grid-template-columns:1fr 1fr;gap:4px 24px;font-size:13px;margin-top:10px;}
    .meta div span{color:#555;}
    .foot{margin-top:40px;display:flex;justify-content:space-between;font-size:12px;}
    ${PDF_BASE_TYPOGRAPHY}
    ${WATERMARK_STYLE}
    ${LETTERHEAD_STYLE}
  </style></head><body>
  ${watermarkHtml(company, 'Venkateshwara Engineers')}
  ${companyLetterheadHtml(company)}
  <div class="sub" style="margin-top:8px;">DELIVERY CHALLAN (Not a Tax Invoice / Not For Sale)</div>
  <div class="meta">
    <div><span>Challan No:</span> <b>${esc(c.challan_no)}</b></div>
    <div><span>Date:</span> <b>${formatDate(c.challan_date)}</b></div>
    <div><span>Challan Type:</span> <b>${esc(c.challan_type)||'-'}</b></div>
    <div><span>From Location:</span> <b>${esc(c.from_location)}</b></div>
    <div><span>To Location:</span> <b>${esc(c.to_location)}</b></div>
    <div><span>Vehicle No:</span> <b>${esc(c.vehicle_no)||'-'}</b></div>
    <div><span>Transport Mode:</span> <b>${esc(c.transport_mode)}</b></div>
    <div><span>Transporter:</span> <b>${esc(c.transporter_name)||'-'}</b></div>
    <div><span>Distance (km):</span> <b>${esc(c.distance_km)||'-'}</b></div>
    <div><span>Consignor:</span> ${partyHtml(c, 'consignor')}</div>
    <div><span>Consignee:</span> ${partyHtml(c, 'consignee')}</div>
    <div><span>E-Way Bill No:</span> <b>${esc(c.eway_bill_no)||'-'}</b></div>
    <div><span>PO/Reference:</span> <b>${esc(c.po_no)||'-'}</b></div>
    <div><span>Place of Supply:</span> <b>${c.supply_type === 'Intra' ? 'Within State (CGST+SGST)' : c.supply_type === 'Inter' ? 'Outside State (IGST)' : '-'}</b></div>
    <div><span>Returnable:</span> <b>${c.is_returnable ? 'Yes' : 'No'}</b></div>
    ${c.is_returnable ? `<div><span>Expected Return:</span> <b>${c.expected_return_date ? formatDate(c.expected_return_date) : 'Not specified'}</b></div>` : ''}
    ${c.is_returnable ? `<div><span>Received Back:</span> <b>${c.received_back ? 'Yes (' + formatDate(c.received_at) + ')' : 'No - still with the other party'}</b></div>` : ''}
    <div style="grid-column:1/-1;"><span>Reason for Transport:</span> <b>${esc(c.reason)}</b></div>
  </div>
  <table><thead><tr><th>#</th><th>Description</th><th>HSN Code</th><th>Qty</th><th>Unit</th><th>Rate (₹)</th><th>Taxable (₹)</th><th>GST %</th><th>GST (₹)</th><th>Line Total (₹)</th></tr></thead>
  <tbody>${items.map((it,i) => `<tr><td>${i+1}</td><td>${nl2br(it.description)}</td><td>${esc(it.hsn_code)||'-'}</td><td>${it.quantity}</td><td>${esc(it.unit)}</td><td>${fmt(it.rate)}</td><td>${fmt(it.value)}</td><td>${fmt(it.gst_rate)}%</td><td>${fmt(it.gst_amount)}</td><td>${fmt((Number(it.value)||0) + (Number(it.gst_amount)||0))}</td></tr>`).join('')}</tbody>
  <tfoot>
    <tr><td colspan="9" style="text-align:right;">Taxable Value</td><td>₹${fmt(items.reduce((s, it) => s + (Number(it.value) || 0), 0))}</td></tr>
    ${c.supply_type === 'Intra'
      ? `<tr><td colspan="9" style="text-align:right;">CGST</td><td>₹${fmt(c.cgst_amount)}</td></tr><tr><td colspan="9" style="text-align:right;">SGST</td><td>₹${fmt(c.sgst_amount)}</td></tr>`
      : `<tr><td colspan="9" style="text-align:right;">IGST</td><td>₹${fmt(c.igst_amount)}</td></tr>`}
    <tr><td colspan="9" style="text-align:right;"><b>Grand Total</b></td><td><b>₹${fmt(c.total_value)}</b></td></tr>
  </tfoot></table>
  <div class="foot"><div>Receiver's Signature</div><div>For ${esc(company.legal_name) || 'Venkateshwara Engineers'}<br><br><br>Authorized Signatory</div></div>
  </body></html>`;
}
 
// Generates the challan PDF and returns its filesystem path (caller should
// delete the returned tmpDir after streaming it).
async function generateChallanPdf(challan, items) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'challan-'));
  const outPath = path.join(tmpDir, 'challan.pdf');

  const browser = await getBrowser();
  let page;
  try {
    page = await browser.newPage();
    await page.setContent(challanHtml(challan, items, getCompanySettings()), { waitUntil: 'load' });
    await page.pdf({ path: outPath, format: 'A4', printBackground: true, margin: { top: '15mm', bottom: '15mm', left: '15mm', right: '15mm' } });
  } finally {
    if (page) await page.close();
  }
 
  return { outPath, tmpDir };
}
 
module.exports = { generateChallanPdf };
