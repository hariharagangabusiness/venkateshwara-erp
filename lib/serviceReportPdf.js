const fs = require('fs');
const os = require('os');
const path = require('path');
const { getBrowser } = require('./browserPath');
const { WATERMARK_STYLE, watermarkHtml, PDF_BASE_TYPOGRAPHY, LETTERHEAD_STYLE, companyLetterheadHtml } = require('./pdfBranding');
const { formatDate } = require('./dateFormat');
const { esc, fmt } = require('./pdfHtml');
const { visitInfo } = require('./serviceVisit');
const { badge: otpBadge } = require('./otp');
const { resolveUploadPath } = require('./paths');


function row(label, value) {
  return `<div><span>${esc(label)}:</span> <b>${esc(value) || '-'}</b></div>`;
}

// Each on-site segment as captured by Start Visit and Pause / Submit; nothing extra on older reports.
function visitRows(report) {
  const v = visitInfo(report);
  if (!v.segments.length) return '';
  const at = (stamp, map) => `${formatDate(stamp)} ${stamp.slice(11, 16)} ${map ? `<a href="${map}">Map</a>` : '(location not captured)'}`;
  return v.segments.map((s, i) => `<div style="grid-column:1/-1;"><span>Visit ${i + 1}:</span> <b>${at(s.start_at, s.start_map)} to ${s.end_at ? at(s.end_at, s.end_map) : '-'}${s.duration ? ', ' + s.duration : ''}</b>${s.pending_note ? ` <span>(paused: ${esc(s.pending_note)})</span>` : ''}</div>`).join('')
    + row('Time on Site', v.duration) + (v.edited_by ? row('Times entered by', v.edited_by) : '');
}

// The page is loaded from a string, so a '/uploads/...' src cannot resolve: put the image in the document.
function inlineImage(relPath) {
  if (!relPath) return relPath;
  try { return 'data:image/png;base64,' + fs.readFileSync(resolveUploadPath(relPath)).toString('base64'); } catch (e) { return ''; }
}

function serviceReportHtml(report, sr, company, spares) {
  const total = (Number(report.amount_travel) || 0) + (Number(report.amount_service) || 0) + (Number(report.amount_spares) || 0) + (Number(report.amount_updown_food) || 0);
  return `<!doctype html><html><head><meta charset="utf-8"><style>
    body{padding:0;margin:0;color:#111;}
    h1{font-size:16px;margin:16px 0 2px;text-align:center;text-decoration:underline;}
    h4{font-size:13px;margin:14px 0 4px;color:#1a3a6b;}
    /* border-collapse:collapse stops Chromium repeating <thead> across a
       page break when printing, so cell borders are drawn with box-shadow
       instead of border - same look, doesn't trigger the bug. */
    table{width:100%;border-collapse:separate;border-spacing:0;margin-top:6px;} thead{display:table-header-group;} tr{page-break-inside:avoid;} th,td{box-shadow:inset 0 0 0 1px #999;padding:5px 7px;font-size:11px;text-align:left;}
    .meta{display:grid;grid-template-columns:1fr 1fr;gap:3px 24px;font-size:12px;}
    .meta div span{color:#555;}
    .box{border:1px solid #ccc;padding:8px;border-radius:4px;font-size:12px;margin-top:4px;white-space:pre-wrap;}
    .foot{margin-top:40px;display:flex;justify-content:space-between;font-size:12px;}
    img.sig{max-width:220px;max-height:80px;border:1px solid #ccc;background:#fff;}
    ${PDF_BASE_TYPOGRAPHY}
    ${WATERMARK_STYLE}
    ${LETTERHEAD_STYLE}
  </style></head><body>
  ${watermarkHtml(company)}
  ${companyLetterheadHtml(company)}
  <h1>SERVICE REPORT</h1>
  <div class="meta">
    ${row('SR No', sr.sr_no)} ${row('SL. No', report.sl_no)}
    ${row('Customer', report.customer_name)} ${row('Contact Person', report.contact_person)}
    ${row('Contact No', report.contact_no)} ${row('Engineer', report.engineer_name)}
    ${row('Visit From', report.visit_from ? formatDate(report.visit_from) : '')} ${row('Visit To', report.visit_to ? formatDate(report.visit_to) : '')}
    ${row('Activity Date', report.activity_date ? formatDate(report.activity_date) : '')} ${row('Activity Time', (report.activity_start_time||'-') + ' - ' + (report.activity_end_time||'-'))}
    ${visitRows(report)}
    ${row('Machine Type', report.machine_type)} ${row('Capacity', report.machine_capacity)}
    ${row('Type of Visit', report.type_of_visit)} ${row('Status', report.status)}
  </div>
  <div style="grid-column:1/-1;">${row('Customer Address', report.customer_address)}</div>
  <h4>Reason for Visit</h4><div class="box">${esc(report.reason_for_visit)||'-'}</div>
  <h4>What Went Wrong (Root Cause)</h4><div class="box">${esc(report.faults_found)||'-'}</div>
  <h4>How It Was Corrected (Action Taken)</h4><div class="box">${esc(report.action_taken)||'-'}</div>
  <h4>Completion Remarks / Pending Reasons</h4><div class="box">${esc(report.completion_remarks)||'-'}</div>
  <h4>Spares Used</h4>
  <table><thead><tr><th>#</th><th>Item</th><th>Qty</th><th>Unit Rate (₹)</th><th>Value (₹)</th></tr></thead>
  <tbody>${(spares||[]).length ? spares.map((s,i) => `<tr><td>${i+1}</td><td>${esc(s.item_name)}</td><td>${s.quantity}</td><td>${fmt(s.unit_rate)}</td><td>${fmt((s.quantity||0)*(s.unit_rate||0))}</td></tr>`).join('') : '<tr><td colspan="5">No spares used</td></tr>'}</tbody></table>
  <h4>Charges</h4>
  <table><tbody>
    <tr><td>Service Charge</td><td>₹${fmt(report.amount_service)}</td></tr>
    <tr><td>Travel</td><td>₹${fmt(report.amount_travel)}</td></tr>
    <tr><td>Up/Down &amp; Food</td><td>₹${fmt(report.amount_updown_food)}</td></tr>
    <tr><td>Spares (claimed)</td><td>₹${fmt(report.amount_spares)}</td></tr>
    ${report.payment_mode ? `<tr><td>Payment Mode</td><td>${esc(report.payment_mode)}${report.payment_reference ? ' - ' + esc(report.payment_reference) : ''}</td></tr>` : ''}
    <tr><td><b>Total</b></td><td><b>₹${fmt(total)}</b></td></tr>
  </tbody></table>
  ${[report.machine_working_satisfactorily, report.visit_rating, report.overall_feedback, report.customer_remarks].some(Boolean) ? `<h4>Customer Feedback</h4>
    <div class="meta">
      ${row('Machine Working Satisfactorily', report.machine_working_satisfactorily)}
      ${row('Visit Rating', report.visit_rating)}
      ${row('Overall Feedback', report.overall_feedback)}
    </div>
    <div class="box">${esc(report.customer_remarks)||'-'}</div>` : ''}
  ${report.feedback_submitted_at ? `<h4>Customer Feedback by QR${report.customer_mobile_verified ? ` <span style="border:1px solid #1a7f37;color:#1a7f37;border-radius:10px;padding:1px 8px;font-size:11px;">&#10003; ${otpBadge(report.otp_channel)}</span>` : ''}</h4>
  <div class="meta">${row('Mobile Number', report.customer_mobile)} ${row('Name / Designation', report.feedback_name)}
    ${row('Rating', report.feedback_rating + ' / 5')} ${row('Received', formatDate(report.feedback_submitted_at) + ' ' + report.feedback_submitted_at.slice(11, 16))}</div>
  <div class="box">${esc(report.feedback_text)}</div>
  ${report.feedback_signature_path ? `<img class="sig" src="${report.feedback_signature_path}">` : ''}` : ''}
  <div class="foot">
    <div>${report.customer_signature_path ? `Customer Signature<br><img class="sig" src="${report.customer_signature_path}">` : ''}</div>
    <div>Engineer: ${esc(report.engineer_name)||'-'}</div>
  </div>
  </body></html>`;
}

async function generateServiceReportPdf(report, sr, company, spares) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'svcrpt-'));
  const outPath = path.join(tmpDir, 'service-report.pdf');
  const browser = await getBrowser();
  let page;
  try {
    page = await browser.newPage();
    const doc = { ...report, customer_signature_path: inlineImage(report.customer_signature_path), feedback_signature_path: inlineImage(report.feedback_signature_path) };
    await page.setContent(serviceReportHtml(doc, sr, company, spares), { waitUntil: 'load' });
    await page.pdf({ path: outPath, format: 'A4', printBackground: true, margin: { top: '15mm', bottom: '15mm', left: '15mm', right: '15mm' } });
  } finally {
    if (page) await page.close();
  }
  return { outPath, tmpDir };
}

module.exports = { generateServiceReportPdf, serviceReportHtml };
