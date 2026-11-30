// Inventory upload (batch-wise, Admin-only): template, validate + preview, confirm + apply, rollback, history. See lib/inventoryImport.js.
// Literal routes first; the only parameterized route (GET /batches/:id) is last.
const express = require('express');
const { db } = require('../db');
const { authRequired, requireRole } = require('../middleware/auth');
const { uploadMemory } = require('../lib/upload');
const { getBackupDir } = require('../lib/backup');
const { generateItemBarcode } = require('../lib/barcode');
const { localDateStr, localDateTimeStr } = require('../lib/dateUtil');
const { buildDownloadFilename, buildVersionStamp } = require('../lib/downloadFilename');
const inv = require('../lib/inventoryImport');

const router = express.Router();
router.use(authRequired, requireRole('Admin'));

const fail = (res, e) => res.status(e.status || 400).json({ error: e.message });

router.get('/template', (req, res) => {
  res.setHeader('Content-Disposition', `attachment; filename="${buildDownloadFilename({ docType: 'Inventory_Upload_Template', date: localDateStr(), version: buildVersionStamp(), ext: 'xlsx' })}"`);
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.send(inv.buildTemplate());
});

// Step 1: parse + validate, write nothing but the preview record. Returns the plan the user reviews.
router.post('/preview', uploadMemory.single('file'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file uploaded.' });
  try {
    res.json(inv.createPreview(db, { buffer: req.file.buffer, filename: req.file.originalname, createMissing: req.body.create_missing === '1' || req.body.create_missing === 'true', userId: req.user.id, now: localDateTimeStr() }));
  } catch (e) { fail(res, e); }
});

// Step 2: apply exactly the previewed plan (snapshot first, one transaction).
router.post('/import', (req, res) => {
  const batchId = Number(req.body && req.body.batch_id);
  if (!batchId) return res.status(400).json({ error: 'batch_id is required.' });
  try {
    const stamp = localDateTimeStr().replace(/[: ]/g, '-').replace(/-+/g, '-');
    res.json(inv.applyBatch(db, batchId, { userId: req.user.id, now: localDateTimeStr(), stamp, backupDir: getBackupDir(), generateItemBarcode }));
  } catch (e) { fail(res, e); }
});

router.post('/rollback', (req, res) => {
  const batchId = Number(req.body && req.body.batch_id);
  if (!batchId) return res.status(400).json({ error: 'batch_id is required.' });
  try { res.json(inv.rollbackBatch(db, batchId, { userId: req.user.id, now: localDateTimeStr() })); } catch (e) { fail(res, e); }
});

router.get('/batches', (req, res) => {
  const rows = db.prepare(`
    SELECT b.id, b.status, b.filename, b.created_at, b.applied_at, b.updated_count, b.created_count, b.snapshot_path, b.rolled_back_at, b.create_missing,
      u.full_name as created_by_name FROM inventory_import_batches b LEFT JOIN users u ON u.id = b.created_by
    WHERE b.status != 'Previewed' ORDER BY b.id DESC LIMIT 100`).all();
  const lastApplied = rows.find(r => r.status === 'Applied');
  res.json(rows.map(r => ({ ...r, rollback_blocker: r.status === 'Applied' ? inv.rollbackBlocker(db, db.prepare('SELECT * FROM inventory_import_batches WHERE id = ?').get(r.id)) : null, is_last_applied: !!lastApplied && lastApplied.id === r.id })));
});

router.get('/batches/:id', (req, res) => {
  const b = db.prepare('SELECT * FROM inventory_import_batches WHERE id = ?').get(req.params.id);
  if (!b) return res.status(404).json({ error: 'Not found' });
  const { plan_json: planJson, ...rest } = b;
  res.json({ ...rest, plan: JSON.parse(planJson) });
});

module.exports = router;
