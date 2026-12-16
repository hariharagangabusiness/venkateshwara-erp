// What each queued WorkDrive job uploads. resolve() is cheap (ids only) and returns { skip } or
// { clientId, folder, name, render() -> { buffer } }; documents are rendered from live data at upload time.
const fs = require('fs');
const path = require('path');
const { db } = require('../db');
const { resolveUploadPath } = require('./paths');
const { getCompanySettings } = require('./settings');

const safe = (s) => String(s || '').replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^_+|_+$/g, '');
const row = (table, id) => db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id);
const clientById = (id) => (id ? row('clients', id) : null);
const skip = (why) => ({ skip: why });

// Generators write into a temp dir; read the bytes and clean it up.
async function fromGenerator(gen) {
  try { return fs.readFileSync(gen.outPath); } finally { fs.rm(gen.tmpDir, { recursive: true, force: true }, () => {}); }
}

const CHALLAN_SYNC_TYPES = ['Delivery Challan', 'Sales Return'];
// The linked customer (picked directly or through a Sales Order), else match the consignee's GSTIN, else its exact name, to exactly one client.
function challanClient(challan) {
  const linked = clientById(challan.client_id);
  if (linked) return linked;
  const one = (rows) => (rows.length === 1 ? rows[0] : null);
  const gstin = String(challan.consignee_gstin || '').trim();
  const byGstin = gstin ? one(db.prepare('SELECT * FROM clients WHERE UPPER(TRIM(gstin)) = UPPER(?)').all(gstin)) : null;
  if (byGstin) return byGstin;
  const name = String(challan.consignee_name || '').trim();
  return name ? one(db.prepare('SELECT * FROM clients WHERE LOWER(TRIM(name)) = LOWER(?)').all(name)) : null;
}

function salesOrderDoc(id, name, render) {
  const so = row('sales_orders', id);
  if (!so) return skip('Sales order no longer exists.');
  if (!so.client_id) return skip('Sales order has no client.');
  return { clientId: so.client_id, folder: 'orders', name: name(so), render: () => render(so) };
}

const JOBS = {
  offer(id) {
    const offer = row('offers', id);
    if (!offer) return skip('Offer no longer exists.');
    if (offer.is_template || !offer.client_id) return skip('Standard Templates are not synced.');
    return {
      clientId: offer.client_id, folder: 'offers', name: `Offer_${safe(offer.offer_no)}_v${offer.version || 1}.pdf`,
      render: async () => { const r = require('../routes/offers'); return fromGenerator(await r.renderOfferPdf(r.getFullOffer(id))); },
    };
  },
  order_confirmation: (id) => salesOrderDoc(id, so => `Order_Confirmation_${safe(so.order_no)}.pdf`, async (so) => {
    const { generateOrderConfirmationPdf } = require('./orderConfirmationPdf');
    // read only: an order nobody has opened yet prints as a blank Draft without creating its row
    const oc = db.prepare('SELECT * FROM order_confirmations WHERE sales_order_id = ?').get(so.id) || { status: 'Draft' };
    return fromGenerator(await generateOrderConfirmationPdf(oc, so, clientById(so.client_id) || {}, getCompanySettings()));
  }),
  annexure_pdf: (id) => salesOrderDoc(id, so => `Annexure_${safe(so.order_no)}.pdf`, async (so) => {
    const { generateAnnexurePdf } = require('./annexurePdf');
    return fromGenerator(await generateAnnexurePdf(require('../routes/sales').loadAnnexureData(so)));
  }),
  annexure_docx: (id) => salesOrderDoc(id, so => `Annexure_${safe(so.order_no)}${path.extname(so.annexure_path || '') || '.docx'}`, async (so) => {
    const abs = so.annexure_path ? resolveUploadPath(so.annexure_path) : null;
    if (abs && fs.existsSync(abs)) return fs.readFileSync(abs); // includes a manual upload
    if (so.annexure_is_manual) throw new Error('The manually uploaded annexure file is missing on disk.');
    const { generateAnnexureDocx } = require('./annexureDocx');
    return fs.readFileSync((await generateAnnexureDocx(require('../routes/sales').loadAnnexureData(so))).filePath);
  }),
  customer_po(id) {
    const att = row('attachments', id);
    if (!att || att.entity_type !== 'sales_order' || att.document_type !== 'CustomerPO') return skip('Not a Customer PO attachment (or deleted).');
    const ext = safe(path.extname(att.original_name || att.file_path).slice(1));
    return salesOrderDoc(att.entity_id, so => `Customer_PO_${safe(so.order_no)}_${att.id}${ext ? '.' + ext : ''}`,
      async () => fs.readFileSync(resolveUploadPath(att.file_path)));
  },
  // Step 2 files of an FG dispatch (packing list, vehicle photos, weighment receipt): one job per attachment.
  dispatch_att(id) {
    const att = row('attachments', id);
    if (!att || att.entity_type !== 'fg_dispatch' || !['packing_list_xlsx', 'vehicle_photo', 'weighment_receipt'].includes(att.document_type)) return skip('Not a Step 2 dispatch file (or deleted).');
    const d = row('fg_dispatches', att.entity_id);
    if (!d || !d.client_id) return skip('Dispatch is gone or has no client.');
    if (['Cancelled', 'Rejected'].includes(d.status)) return skip('Dispatch is ' + d.status + '.');
    const ext = safe(path.extname(att.original_name || att.file_path).slice(1));
    const kind = { packing_list_xlsx: 'Packing_List', vehicle_photo: 'Vehicle_Photo', weighment_receipt: 'Weighment_Receipt' }[att.document_type];
    const suffix = att.document_type === 'vehicle_photo' ? '_' + att.id : '';
    return { clientId: d.client_id, folder: 'dispatch', name: `${kind}_${safe(d.dispatch_no)}${suffix}${ext ? '.' + ext : ''}`, render: async () => fs.readFileSync(resolveUploadPath(att.file_path)) };
  },
  proforma(id) {
    const pf = db.prepare('SELECT pf.*, so.client_id AS so_client_id, so.order_no AS so_order_no, so.po_number AS so_po_number, so.po_date AS so_po_date FROM proforma_invoices pf LEFT JOIN sales_orders so ON so.id = pf.sales_order_id WHERE pf.id = ?').get(id);
    if (!pf) return skip('Proforma no longer exists.');
    if (!pf.so_client_id) return skip('Proforma has no client.');
    return {
      clientId: pf.so_client_id, folder: 'invoices', name: `Proforma_${safe(pf.proforma_no)}.pdf`,
      render: async () => {
        const items = db.prepare('SELECT * FROM proforma_invoice_items WHERE proforma_id = ? ORDER BY sort_order, id').all(id);
        const { generateProformaInvoicePdf } = require('./proformaInvoicePdf');
        return fromGenerator(await generateProformaInvoicePdf(pf, items, clientById(pf.so_client_id) || {}, getCompanySettings()));
      },
    };
  },
  invoice(id) {
    const inv = row('sales_invoices', id);
    if (!inv) return skip('Invoice no longer exists.');
    if (!inv.client_id) return skip('Invoice has no client.');
    return {
      clientId: inv.client_id, folder: 'invoices', name: `Tax_Invoice_${safe(inv.invoice_no)}.pdf`,
      render: async () => {
        const items = db.prepare('SELECT * FROM sales_invoice_items WHERE invoice_id = ? ORDER BY sort_order, id').all(id);
        const { generateInvoicePdf } = require('./invoicePdf');
        return fromGenerator(await generateInvoicePdf(inv, items, clientById(inv.client_id) || {}, getCompanySettings()));
      },
    };
  },
  dispatch(id) {
    const d = row('fg_dispatches', id);
    if (!d) return skip('Dispatch no longer exists.');
    if (!d.client_id) return skip('Dispatch has no client.');
    return {
      clientId: d.client_id, folder: 'dispatch', name: `Dispatch_${safe(d.dispatch_no)}.pdf`,
      render: async () => {
        const bundle = require('../routes/sales').dispatchBundle(id);
        const { generateFgDispatchPdf } = require('./fgDispatchPdf');
        return fromGenerator(await generateFgDispatchPdf(bundle.dispatch, bundle.items, clientById(d.client_id), getCompanySettings()));
      },
    };
  },
  challan(id) {
    const ch = row('challans', id);
    if (!ch) return skip('Challan no longer exists.');
    if (!CHALLAN_SYNC_TYPES.includes(ch.challan_type)) return skip(`${ch.challan_type || 'Untyped'} challans are internal and not synced.`);
    const client = challanClient(ch);
    if (!client) return skip('Consignee does not match exactly one client (by GSTIN or name).');
    return {
      clientId: client.id, folder: 'dispatch', name: `Challan_${safe(ch.challan_no)}.pdf`,
      render: async () => {
        const items = db.prepare('SELECT * FROM challan_items WHERE challan_id = ? ORDER BY sort_order, id').all(id);
        const { generateChallanPdf } = require('./challanPdf');
        return fromGenerator(await generateChallanPdf(ch, items));
      },
    };
  },
};

const resolve = (jobType, id) => (JOBS[jobType] ? JOBS[jobType](id) : skip('Unknown job type ' + jobType));

module.exports = { resolve, CHALLAN_SYNC_TYPES };
