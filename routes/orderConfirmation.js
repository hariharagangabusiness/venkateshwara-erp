const express = require('express');
const fs = require('fs');
const path = require('path');
const multer = require('multer');
const { db } = require('../db');
const { localDateFromValue } = require('../lib/dateUtil');
const { authRequired, requirePermission, requireRole } = require('../middleware/auth');
const { requireSoAmounts } = require('../lib/soAmountMask');
const { submit, approve, reject, unlock } = require('../lib/reviewWorkflow');
const { logSo } = require('../lib/soHistory');
const { generateOrderConfirmationPdf } = require('../lib/orderConfirmationPdf');
const { getCompanySettings } = require('../lib/settings');
const { buildDownloadFilename, buildVersionStamp } = require('../lib/downloadFilename');

const { makeUpload } = require('../lib/upload');
const { regenerateAnnexureIfUnlocked } = require('./sales');
const router = express.Router();
router.use(authRequired);

const canEdit = requirePermission('sales_order.manage');
const canView = requirePermission('sales_order.manage', 'report.view_all');

function getOrder(soId) {
  const order = db.prepare('SELECT * FROM sales_orders WHERE id = ?').get(soId);
  if (!order) throw Object.assign(new Error('Sales order not found'), { status: 404 });
  return order;
}

// Blocks an edit against a row that's either locked (already Approved) or
// sitting in PendingApproval - the latter matters just as much: silently
// changing the content while an approver is deciding would mean whatever
// they approve doesn't match what they actually reviewed. Only Draft or
// Rejected rows are genuinely editable.
function assertEditable(row) {
  if (row.locked) throw Object.assign(new Error('This has already been approved and is locked.'), { status: 400 });
  if (row.status === 'PendingApproval') throw Object.assign(new Error('This is awaiting approval and cannot be edited - it must be approved or rejected first.'), { status: 400 });
}

// ===================== Order Confirmation letter =====================

// Lazily creates the Draft row on first access, so every existing sales
// order (confirmed before this workflow existed) gets one on demand instead
// of needing a backfill migration.
function ensureOrderConfirmation(soId) {
  let row = db.prepare('SELECT * FROM order_confirmations WHERE sales_order_id = ?').get(soId);
  if (row) return row;
  const info = db.prepare(`INSERT INTO order_confirmations (sales_order_id) VALUES (?)`).run(soId);
  return db.prepare('SELECT * FROM order_confirmations WHERE id = ?').get(info.lastInsertRowid);
}

router.get('/order-confirmations/:soId', canView, (req, res) => {
  try {
    getOrder(req.params.soId);
    res.json(ensureOrderConfirmation(req.params.soId));
  } catch (e) { res.status(e.status || 400).json({ error: e.message }); }
});

router.put('/order-confirmations/:soId', canEdit, (req, res) => {
  try {
    getOrder(req.params.soId);
    const row = ensureOrderConfirmation(req.params.soId);
    assertEditable(row);
    const { delivery_terms, payment_terms, special_instructions } = req.body;
    db.prepare(`
      UPDATE order_confirmations SET delivery_terms = ?, payment_terms = ?, special_instructions = ?, updated_at = (datetime('now','localtime'))
      WHERE id = ?
    `).run(delivery_terms || null, payment_terms || null, special_instructions || null, row.id);
    res.json({ ok: true });
  } catch (e) { res.status(e.status || 400).json({ error: e.message }); }
});

router.post('/order-confirmations/:soId/submit', canEdit, (req, res) => {
  try {
    const row = ensureOrderConfirmation(req.params.soId);
    submit('order_confirmations', row.id, req.user.id);
    logSo(req.user.id, 'order_confirmation_submitted', req.params.soId, '');
    res.json({ ok: true });
  } catch (e) { res.status(400).json({ error: e.message }); }
});
router.post('/order-confirmations/:soId/approve', requirePermission('order_confirmation.approve'), (req, res) => {
  try {
    const row = ensureOrderConfirmation(req.params.soId);
    approve('order_confirmations', row.id, req.user.id);
    logSo(req.user.id, 'order_confirmation_approved', req.params.soId, '');
    res.json({ ok: true });
  } catch (e) { res.status(400).json({ error: e.message }); }
});
router.post('/order-confirmations/:soId/reject', requirePermission('order_confirmation.approve'), (req, res) => {
  try {
    const row = ensureOrderConfirmation(req.params.soId);
    reject('order_confirmations', row.id, req.user.id, req.body.reason);
    logSo(req.user.id, 'order_confirmation_rejected', req.params.soId, req.body.reason || '');
    res.json({ ok: true });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

// Admin-only - reject() can't reach an already-Approved letter (it only
// acts on PendingApproval), so this is the only way back to an editable
// state for one that genuinely needs revision after sign-off - mirrors
// annexure-reviews/:soId/unlock exactly (same lib/reviewWorkflow.js helper,
// same two columns, added 2026-11-20 after a real order got stuck with no
// escape hatch). See lib/reviewWorkflow.js.
router.post('/order-confirmations/:soId/unlock', requireRole('Admin'), (req, res) => {
  try {
    const row = ensureOrderConfirmation(req.params.soId);
    unlock('order_confirmations', row.id, req.user.id, req.body.reason);
    logSo(req.user.id, 'order_confirmation_unlocked', req.params.soId, req.body.reason || '');
    res.json({ ok: true });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

router.get('/order-confirmations/:soId/pdf', canView, requireSoAmounts, async (req, res) => {
  try {
    const salesOrder = getOrder(req.params.soId);
    const client = db.prepare('SELECT * FROM clients WHERE id = ?').get(salesOrder.client_id);
    const oc = ensureOrderConfirmation(req.params.soId);
    const gen = await generateOrderConfirmationPdf(oc, salesOrder, client || {}, getCompanySettings());
    const filename = buildDownloadFilename({
      docType: 'Order_Confirmation',
      reference: salesOrder.order_no,
      partyName: client && client.name,
      date: localDateFromValue(salesOrder.order_date),
      version: buildVersionStamp(),
    });
    res.download(gen.outPath, filename, () => {
      fs.rm(gen.tmpDir, { recursive: true, force: true }, () => {});
    });
  } catch (e) {
    console.error(e);
    res.status(e.status || 500).json({ error: e.message });
  }
});

// ===================== Annexure review =====================

function ensureAnnexureReview(soId) {
  let row = db.prepare('SELECT * FROM annexure_reviews WHERE sales_order_id = ?').get(soId);
  if (row) return row;
  const info = db.prepare(`INSERT INTO annexure_reviews (sales_order_id) VALUES (?)`).run(soId);
  return db.prepare('SELECT * FROM annexure_reviews WHERE id = ?').get(info.lastInsertRowid);
}

router.get('/annexure-reviews/:soId', canView, (req, res) => {
  try {
    const order = getOrder(req.params.soId);
    // annexure_is_manual lives on sales_orders (routes/sales.js owns that
    // column), not on this table - surfaced here too so the modal can warn
    // before Regenerate Annexure would overwrite a deliberate upload.
    res.json({ ...ensureAnnexureReview(req.params.soId), annexure_is_manual: !!order.annexure_is_manual });
  } catch (e) { res.status(e.status || 400).json({ error: e.message }); }
});

router.put('/annexure-reviews/:soId', canEdit, async (req, res) => {
  try {
    getOrder(req.params.soId);
    const row = ensureAnnexureReview(req.params.soId);
    assertEditable(row);
    db.prepare(`UPDATE annexure_reviews SET review_notes = ?, notes = ?, updated_at = (datetime('now','localtime')) WHERE id = ?`)
      .run(req.body.review_notes || null, req.body.notes || null, row.id);
    // So a changed "Annexure Notes" value (printed on the document) shows
    // up in the stored .docx immediately, not only after a separate
    // "Regenerate Annexure" click - mirrors every other incidental order-
    // edit route that already does this (Customer PO, line items, etc.).
    await regenerateAnnexureIfUnlocked(req.params.soId);
    res.json({ ok: true });
  } catch (e) { res.status(e.status || 400).json({ error: e.message }); }
});

// A manual replacement file for the auto-generated annexure - e.g. a
// reviewer tweaked wording directly in Word before sign-off. Blocked once
// locked, same as the existing regenerate-annexure route in routes/sales.js.
// annexure_is_manual=1 marks the file as a deliberate override so
// regenerateAnnexureIfUnlocked() (routes/sales.js) - fired by several
// incidental order-edit routes - doesn't silently overwrite it the next time
// anyone touches the order's Customer PO/items/header; it's cleared again
// only by a genuine auto-generation (ensureAnnexureForOrder), including an
// explicit click of "Regenerate Annexure".
const upload = makeUpload('annexures', 15);
router.post('/annexure-reviews/:soId/upload', canEdit, upload.single('file'), (req, res) => {
  try {
    const salesOrder = getOrder(req.params.soId);
    const row = ensureAnnexureReview(req.params.soId);
    assertEditable(row);
    if (!req.file) return res.status(400).json({ error: 'No file uploaded.' });
    db.prepare('UPDATE sales_orders SET annexure_path = ?, annexure_is_manual = 1 WHERE id = ?')
      .run('/uploads/annexures/' + req.file.filename, salesOrder.id);
    logSo(req.user.id, 'annexure_uploaded', salesOrder.id, 'Replacement Annexure file uploaded.');
    res.json({ ok: true });
  } catch (e) { res.status(e.status || 400).json({ error: e.message }); }
});

router.post('/annexure-reviews/:soId/submit', canEdit, (req, res) => {
  try {
    const row = ensureAnnexureReview(req.params.soId);
    submit('annexure_reviews', row.id, req.user.id);
    logSo(req.user.id, 'annexure_review_submitted', req.params.soId, '');
    res.json({ ok: true });
  } catch (e) { res.status(400).json({ error: e.message }); }
});
router.post('/annexure-reviews/:soId/approve', requirePermission('annexure.approve'), (req, res) => {
  try {
    const row = ensureAnnexureReview(req.params.soId);
    approve('annexure_reviews', row.id, req.user.id);
    logSo(req.user.id, 'annexure_review_approved', req.params.soId, '');
    res.json({ ok: true });
  } catch (e) { res.status(400).json({ error: e.message }); }
});
router.post('/annexure-reviews/:soId/reject', requirePermission('annexure.approve'), (req, res) => {
  try {
    const row = ensureAnnexureReview(req.params.soId);
    reject('annexure_reviews', row.id, req.user.id, req.body.reason);
    logSo(req.user.id, 'annexure_review_rejected', req.params.soId, req.body.reason || '');
    res.json({ ok: true });
  } catch (e) { res.status(400).json({ error: e.message }); }
});
// Admin-only - reject() can't reach an already-Approved review (it only acts
// on PendingApproval), so this is the only way back to an editable state for
// one that genuinely needs revision after sign-off. See lib/reviewWorkflow.js.
router.post('/annexure-reviews/:soId/unlock', requireRole('Admin'), (req, res) => {
  try {
    const row = ensureAnnexureReview(req.params.soId);
    unlock('annexure_reviews', row.id, req.user.id, req.body.reason);
    logSo(req.user.id, 'annexure_review_unlocked', req.params.soId, req.body.reason || '');
    res.json({ ok: true });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

module.exports = router;
