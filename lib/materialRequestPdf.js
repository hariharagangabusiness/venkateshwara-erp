const fs = require('fs');
const os = require('os');
const path = require('path');
const { getBrowser } = require('./browserPath');
const { WATERMARK_STYLE, watermarkHtml, logoDataUri, PDF_BASE_TYPOGRAPHY, LETTERHEAD_STYLE, companyLetterheadHtml } = require('./pdfBranding');
const { formatDate } = require('./dateFormat');
const { esc } = require('./pdfHtml');
const { requestStatus } = require('./materialRequests');

// Store Material Request / Issue Slip. Quantities only: never add a rate or amount here.
function materialRequestHtml(lines, company) {
  const h = lines[0], logo = logoDataUri(company);
  const meta = (label, value) => `<div><span>${label}:</span> <b>${esc(value) || '-'}</b></div>`;
  const rows = lines.map((l, i) => {
    const remarks = [l.status === 'Issued' && l.lot_code ? `Bin ${l.bin_location || '-'} (${l.lot_code})` : '', l.request_notes, l.status === 'Rejected' ? 'Rejected' : '', l.decision_notes].filter(Boolean).join(' - ');
    return `<tr><td>${i + 1}</td><td>${esc(l.item_code) || '-'}</td><td>${esc(l.item_master_name || l.item_name)}</td><td>${esc(l.unit || l.item_master_unit) || 'Nos'}</td><td>${l.quantity_requested}</td><td>${l.status === 'Issued' ? l.quantity_requested : ''}</td><td>${esc(remarks)}</td></tr>`;
  }).join('');
  return `<!doctype html><html><head><meta charset="utf-8"><style>
    body{padding:0;margin:0;color:#111;}
    h1{font-size:16px;margin:16px 0 2px;text-align:center;text-decoration:underline;}
    table{width:100%;border-collapse:separate;border-spacing:0;margin-top:14px;} thead{display:table-header-group;} tr{page-break-inside:avoid;} th,td{box-shadow:inset 0 0 0 1px #999;padding:6px 8px;font-size:12px;text-align:left;overflow-wrap:anywhere;}
    .meta{display:grid;grid-template-columns:1fr 1fr;gap:4px 24px;font-size:12px;margin-top:12px;}
    .meta div span{color:#555;}
    .logo{display:block;max-height:60px;margin:0 auto 6px;}
    .sign{display:grid;grid-template-columns:repeat(4,1fr);gap:18px;margin-top:70px;font-size:12px;text-align:center;page-break-inside:avoid;}
    .sign div{border-top:1px solid #333;padding-top:6px;}
    ${PDF_BASE_TYPOGRAPHY}${LETTERHEAD_STYLE}${WATERMARK_STYLE}
  </style></head><body>
  ${watermarkHtml(company)}
  ${logo ? `<img class="logo" src="${logo}">` : ''}
  ${companyLetterheadHtml(company)}
  <h1>STORE MATERIAL REQUEST / ISSUE SLIP</h1>
  <div class="meta">
    ${meta('MR No', h.request_no)}${meta('Date', formatDate(h.created_at))}
    ${meta('Project', [h.project_code, h.project_title].filter(Boolean).join(' - '))}${meta('Status', requestStatus(lines))}
    ${meta('Sales Order', h.order_no)}${meta('Client', h.client_name)}
    ${meta('Department', h.department_name)}${meta('Job Card', h.job_card_id ? `${h.job_card_stage || ''} #${h.job_card_id}` : '')}
    ${meta('Requested By', h.requested_by_name)}
  </div>
  <table><thead><tr><th>#</th><th>Item Code</th><th>Item Description</th><th>UOM</th><th>Requested Qty</th><th>Issued Qty</th><th>Bin / Remarks</th></tr></thead><tbody>${rows}</tbody></table>
  <div class="sign"><div>Requested By</div><div>Approved By</div><div>Store Keeper</div><div>Received By</div></div>
  </body></html>`;
}

async function generateMaterialRequestPdf(lines, company) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mr-'));
  const outPath = path.join(tmpDir, 'mr.pdf');
  const browser = await getBrowser();
  let page;
  try {
    page = await browser.newPage();
    await page.setContent(materialRequestHtml(lines, company), { waitUntil: 'load' });
    await page.pdf({ path: outPath, format: 'A4', printBackground: true, margin: { top: '15mm', bottom: '15mm', left: '15mm', right: '15mm' } });
  } finally {
    if (page) await page.close();
  }
  return { outPath, tmpDir };
}
module.exports = { generateMaterialRequestPdf, materialRequestHtml };
