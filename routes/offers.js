const express = require('express');
const { soAmountMask, SPARES_ORDERED_KEYS } = require('../lib/soAmountMask');
const fs = require('fs');
const path = require('path');
const multer = require('multer');
const { db } = require('../db');
const { authRequired, requirePermission, requireRole, hasPermission } = require('../middleware/auth');
const sparesMatch = require('../lib/sparesMatch');
const sparesComparison = require('../lib/sparesComparison');
const storeMatch = require('../lib/storeMatch');
const { logChange } = require('../lib/settingsAudit');
const defaults = require('../lib/offerDefaults');
const { generateOfferPdf } = require('../lib/offerPdf');
const { generateAnnexureDocx } = require('../lib/annexureDocx');
const { generateAnnexurePdf, pickGaDrawing } = require('../lib/annexurePdf');
const { createJobCardsForProject } = require('../lib/pipeline');
const { localDateStr, localDateTimeStr, localDateFromValue } = require('../lib/dateUtil');
const { autoCompleteSystemTodos } = require('../lib/systemTodos');
const { ensureEditableVersion } = require('../lib/offerVersioning');
const { copyOfferContentToOrder } = require('../lib/soContent');
const { offerVisibilityWhere, canSeeOffer, offerRootCreatorId } = require('../lib/offerVisibility');
const { getOfferPdfTemplate, setOfferPdfTemplate, DEFAULT_OFFER_PDF_TEMPLATE, getOfferGovernanceSettings, setOfferGovernanceSettings, getOfferPdfLayout, setOfferPdfLayoutPiece, getCompanySettings } = require('../lib/settings');
const { compressImage, compressUploadedImageFile } = require('../lib/imageCompress');

const { makeUpload, uploadMemory } = require('../lib/upload');
const XLSX = require('xlsx');
const router = express.Router();
router.use(authRequired);

const { getUploadsSubdir, resolveUploadPath } = require('../lib/paths');
const { buildDownloadFilename } = require('../lib/downloadFilename');
const { sendMail } = require('../lib/mailer');
const { getWorkflowTemplate, renderTemplate } = require('../lib/emailTemplates');
const uploadDir = getUploadsSubdir('offers');
const upload = makeUpload('offers', 8);

function offerPerm() { return requirePermission('sales_order.manage', 'lead.manage'); }

// Runs right after multer's upload.single('image') so every offer/library
// image is shrunk on the way in, not just at PDF/Word render time - keeps
// disk usage down and makes every later generation cheaper. A compression
// failure never fails the upload itself (see lib/imageCompress.js).
async function compressUploadedImage(req, res, next) {
  if (!req.file) return next();
  try {
    const newFilename = await compressUploadedImageFile(req.file.path);
    req.file.filename = newFilename;
    req.file.path = path.join(path.dirname(req.file.path), newFilename);
  } catch (e) { /* leave the file exactly as multer saved it */ }
  next();
}

// A scope line picked from the Section Title library needs its own copy of
// the library's picture, not a shared reference to it - editing/deleting an
// offer_items row already unlinks its image_path from disk (see PUT/DELETE
// /:id/items/:itemId below), which would otherwise take the library's own
// picture out from under every other line and the library entry itself.
function copyLibraryImage(libraryImagePath) {
  if (!libraryImagePath) return null;
  const srcAbs = resolveUploadPath(libraryImagePath);
  if (!fs.existsSync(srcAbs)) return null;
  const destName = Date.now() + '-libcopy' + path.extname(libraryImagePath);
  fs.copyFileSync(srcAbs, path.join(uploadDir, destName));
  return '/uploads/offers/' + destName;
}

// A user typing a brand-new section title on an offer item (the "type a
// new one" path, bypassing the library dropdown) never reaches
// section_title_library on its own - this is what gets it in front of an
// Admin instead of just vanishing onto that one offer item. Never touches
// the offer item itself (that already saved with its typed text either
// way); skipped entirely if the title already matches something in the
// library, or a suggestion for it is already pending, so re-saving the
// same item repeatedly doesn't spam the review queue.
// libraryType: 'Machine' (default, Section Title Library) or 'Spares'
// (Spares Library, 2026-11-01) - a Spares-format offer's items route here
// too, just checked/filed against spares_library instead.
function maybeSuggestNewSectionTitle({ offerId, itemId, title, description, summary, imagePath, userId, libraryType, rate, unit, partCode }) {
  const trimmed = String(title || '').trim();
  if (!trimmed) return;
  const type = libraryType === 'Spares' ? 'Spares' : 'Machine';
  let near = [];
  if (type === 'Spares') {
    // Exact normalised match against the library OR a pending suggestion = nothing to queue; near matches ride along for the reviewer.
    const m = sparesMatch.check({ title: trimmed, part_code: partCode });
    if (m.exact.length) return;
    near = m.near;
  } else {
    if (db.prepare(`SELECT id FROM section_title_library WHERE LOWER(title) = LOWER(?)`).get(trimmed)) return;
    if (db.prepare(`SELECT id FROM section_title_suggestions WHERE LOWER(title) = LOWER(?) AND status = 'Pending' AND library_type = 'Machine'`).get(trimmed)) return;
  }
  const id = queueSuggestion({ title: trimmed, description, summary, imagePath: imagePath ? copyLibraryImage(imagePath) : null, offerId, itemId, userId, type, rate, unit, partCode, near,
    details: `Typed on an offer instead of picked from the library - review on the Offer Field Options page and Approve to add it to the ${type === 'Spares' ? 'Spares Library' : 'Machine Library'}${type === 'Spares' ? ', Merge it into an existing spare,' : ''} or Reject to discard.` });
  return id;
}

// Inserts one pending suggestion + the reviewer To-Do / notification. Spares go to Admins and holders of spares_library.review.
function queueSuggestion({ title, description, summary, imagePath, offerId, itemId, userId, type, rate, unit, partCode, hsnCode, machineType, near, details }) {
  const info = db.prepare(`
    INSERT INTO section_title_suggestions (title, description, summary, image_path, offer_id, offer_item_id, suggested_by, library_type, rate, unit, part_code, hsn_code, machine_type, match_json)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
  `).run(title, description || null, summary || null, imagePath || null, offerId || null, itemId || null, userId, type,
    type === 'Spares' ? (Number(rate) || null) : null, type === 'Spares' ? (unit || null) : null,
    String(partCode || '').trim() || null, String(hsnCode || '').trim() || null, String(machineType || '').trim() || null,
    near && near.length ? JSON.stringify(near) : null);
  const libraryLabel = type === 'Spares' ? 'Spares Library' : 'Machine Library';
  const brief = `Review new ${libraryLabel} suggestion: "${title}"`;
  const reviewers = type === 'Spares'
    ? db.prepare(`SELECT DISTINCT u.id FROM users u JOIN roles r ON r.id = u.role_id
        LEFT JOIN role_permissions rp ON rp.role_id = r.id LEFT JOIN permissions p ON p.id = rp.permission_id AND p.code = 'spares_library.review'
        WHERE u.is_active = 1 AND (r.name = 'Admin' OR p.id IS NOT NULL)`).all()
    : db.prepare(`SELECT u.id FROM users u JOIN roles r ON r.id = u.role_id WHERE r.name = 'Admin' AND u.is_active = 1`).all();
  const today = localDateStr();
  const targetDate = localDateStr(new Date(Date.now() + 5 * 86400000));
  for (const rv of reviewers) {
    db.prepare(`
      INSERT INTO todos (hod_id, assigned_to, start_date, target_date, brief_description, details, priority, source_type, source_id)
      VALUES (?,?,?,?,?,?,?,?,?)
    `).run(rv.id, rv.id, today, targetDate, brief, details || `Review on the Offer Field Options page.`, 'Normal', 'SECTION_TITLE_SUGGESTION', info.lastInsertRowid);
    db.prepare(`INSERT INTO notifications (user_id, source_type, source_id, message) VALUES (?,?,?,?)`)
      .run(rv.id, 'SECTION_TITLE_SUGGESTION', info.lastInsertRowid, brief);
  }
  return Number(info.lastInsertRowid);
}

// ===================== Admin-editable dropdown options =====================
// Application / Type of System / Material of Construction - one generic
// table for all three fields (see db/index.js Round 21). Values are never
// hard-deleted (only deactivated) so an offer written before a value was
// retired still displays it correctly. Mutation routes are Admin-only (a
// master template control, not a Sales function, per Round 40's RBAC
// tightening) - Sales still reads the active list via offerPerm() below to
// pick a value when building an offer.
const OFFER_OPTION_FIELDS = ['application', 'type_of_system', 'material_of_construction', 'unit', 'spares_machine_type'];

router.get('/field-options/:field', offerPerm(), (req, res) => {
  if (!OFFER_OPTION_FIELDS.includes(req.params.field)) return res.status(404).json({ error: 'Unknown field' });
  res.json(db.prepare(`
    SELECT * FROM offer_field_options WHERE field_name = ? AND active = 1 ORDER BY sort_order, value
  `).all(req.params.field));
});
// Admin view lists every option (including inactive) so they can be reactivated.
router.get('/field-options', requireRole('Admin'), (req, res) => {
  res.json(db.prepare(`SELECT * FROM offer_field_options ORDER BY field_name, sort_order, value`).all());
});
router.post('/field-options', requireRole('Admin'), (req, res) => {
  const { field_name, value, sort_order } = req.body;
  if (!OFFER_OPTION_FIELDS.includes(field_name)) return res.status(400).json({ error: 'field_name must be application, type_of_system, material_of_construction, unit, or spares_machine_type' });
  if (!String(value || '').trim()) return res.status(400).json({ error: 'Enter a value.' });
  try {
    const info = db.prepare(`INSERT INTO offer_field_options (field_name, value, sort_order) VALUES (?,?,?)`)
      .run(field_name, value.trim(), Number(sort_order) || 0);
    res.json({ id: info.lastInsertRowid });
  } catch (e) {
    res.status(400).json({ error: 'That value already exists for this field.' });
  }
});
router.put('/field-options/:id', requireRole('Admin'), (req, res) => {
  const existing = db.prepare('SELECT * FROM offer_field_options WHERE id = ?').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Not found' });
  const { value, sort_order, active } = req.body;
  db.prepare(`UPDATE offer_field_options SET value=?, sort_order=?, active=? WHERE id=?`).run(
    value !== undefined ? value : existing.value,
    sort_order !== undefined ? Number(sort_order) : existing.sort_order,
    active !== undefined ? (active ? 1 : 0) : existing.active,
    existing.id
  );
  res.json({ ok: true });
});

// ===================== Section Title library =====================
// Admin-managed catalog (title + description + summary + picture) the Offer
// Builder's "Add Machinery / Scope Line" form picks from to auto-fill the
// line's description/image. Entries are hard-deletable (unlike the
// field-options above) since offer_items copies the text/image at the time
// a line is added rather than referencing this table by id - nothing on an
// existing offer breaks if a library entry is later edited or removed.
// Mutation routes (incl. the image/description asset uploads) are
// Admin-only - Sales reads it via offerPerm() to pick from, never to edit.
router.get('/section-titles', offerPerm(), (req, res) => {
  res.json(db.prepare('SELECT * FROM section_title_library ORDER BY title').all());
});
router.post('/section-titles', requireRole('Admin'), upload.single('image'), compressUploadedImage, (req, res) => {
  const { title, description, summary } = req.body;
  if (!String(title || '').trim()) return res.status(400).json({ error: 'Enter a title.' });
  const imagePath = req.file ? '/uploads/offers/' + req.file.filename : null;
  try {
    const info = db.prepare(`INSERT INTO section_title_library (title, description, summary, image_path, created_by) VALUES (?,?,?,?,?)`)
      .run(title.trim(), description || null, summary || null, imagePath, req.user.id);
    res.json({ id: info.lastInsertRowid });
  } catch (e) {
    res.status(400).json({ error: 'That section title already exists in the library.' });
  }
});
router.put('/section-titles/:id', requireRole('Admin'), upload.single('image'), compressUploadedImage, (req, res) => {
  const existing = db.prepare('SELECT * FROM section_title_library WHERE id = ?').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Not found' });
  const { title, description, summary } = req.body;
  let imagePath = existing.image_path;
  if (req.file) {
    imagePath = '/uploads/offers/' + req.file.filename;
    if (existing.image_path) fs.unlink(resolveUploadPath(existing.image_path), () => {});
  }
  try {
    db.prepare(`UPDATE section_title_library SET title=?, description=?, summary=?, image_path=? WHERE id=?`).run(
      title !== undefined ? title.trim() : existing.title,
      description !== undefined ? description : existing.description,
      summary !== undefined ? summary : existing.summary,
      imagePath, existing.id
    );
    res.json({ ok: true, image_path: imagePath });
  } catch (e) {
    res.status(400).json({ error: 'That section title already exists in the library.' });
  }
});
router.delete('/section-titles/:id', requireRole('Admin'), (req, res) => {
  const existing = db.prepare('SELECT * FROM section_title_library WHERE id = ?').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Not found' });
  if (existing.image_path) fs.unlink(resolveUploadPath(existing.image_path), () => {});
  db.prepare('DELETE FROM section_title_library WHERE id = ?').run(existing.id);
  res.json({ ok: true });
});

// ---- Move an entry between the Machine and Spares libraries (Admin) ----
// Copies title/description/summary/picture into the other library, then removes the original (the picture
// file is kept - the new row points at it). Offer lines keep their own copy of the text; only their link back
// to the library row is cleared so no FK dangles. A title that already exists in the target blocks the move.
function moveLibraryEntry(req, res, from, to) {
  const row = db.prepare(`SELECT * FROM ${from} WHERE id = ?`).get(req.params.id);
  if (!row) return res.status(404).json({ error: 'Not found' });
  if (db.prepare(`SELECT id FROM ${to} WHERE LOWER(title) = LOWER(?)`).get(row.title)) {
    return res.status(400).json({ error: `"${row.title}" already exists in the ${to === 'spares_library' ? 'Spares' : 'Machine'} Library - rename or delete one of them first.` });
  }
  // Duplicate gate for the Spares Library: an exact normalised match blocks (409); similar entries need the Admin's explicit confirmation.
  if (to === 'spares_library') {
    const m = sparesMatch.check({ title: row.title });
    if (m.exact.length) return res.status(409).json({ error: `"${row.title}" is already ${m.exact[0].source === 'pending' ? 'waiting for review' : 'in the Spares Library'} as "${m.exact[0].title}".`, exact: m.exact, near: m.near });
    if (m.near.length && !(req.body && req.body.confirm)) return res.status(409).json({ error: `Similar spares exist: ${m.near.map(x => '"' + x.title + '"').join(', ')}.`, needs_confirm: true, near: m.near });
  }
  const tx = db.transaction(() => {
    const info = to === 'spares_library'
      ? db.prepare('INSERT INTO spares_library (title, description, summary, image_path, rate, unit, created_by) VALUES (?,?,?,?,?,?,?)').run(row.title, row.description, row.summary, row.image_path, null, 'Nos', req.user.id)
      : db.prepare('INSERT INTO section_title_library (title, description, summary, image_path, created_by) VALUES (?,?,?,?,?)').run(row.title, row.description, row.summary, row.image_path, req.user.id);
    if (from === 'spares_library') db.prepare('UPDATE offer_items SET spares_library_id = NULL WHERE spares_library_id = ?').run(row.id);
    else db.prepare('UPDATE offer_equipment_references SET section_title_library_id = NULL WHERE section_title_library_id = ?').run(row.id);
    db.prepare(`DELETE FROM ${from} WHERE id = ?`).run(row.id);
    return info.lastInsertRowid;
  });
  res.json({ ok: true, id: tx() });
}
router.post('/section-titles/:id/move-to-spares', requireRole('Admin'), (req, res) => moveLibraryEntry(req, res, 'section_title_library', 'spares_library'));
router.post('/spares-library/:id/move-to-machine', requireRole('Admin'), (req, res) => moveLibraryEntry(req, res, 'spares_library', 'section_title_library'));

// ---- Section Title suggestions review queue (see maybeSuggestNewSectionTitle) ----
// Admin reviews everything; a holder of spares_library.review reviews the Spares entries only.
function suggestionReviewer(req, res, suggestion) {
  if (req.user.role_name === 'Admin') return true;
  const target = ['Machine', 'Spares'].includes(req.body && req.body.library_type) ? req.body.library_type : suggestion.library_type;
  if (suggestion.library_type === 'Spares' && target === 'Spares' && hasPermission(req.user, 'spares_library.review')) return true;
  res.status(403).json({ error: 'Access denied: reviewing this entry needs Admin, or spares_library.review for a Spares entry' });
  return false;
}
const reviewerOnly = (req, res, next) => (hasPermission(req.user, 'spares_library.review') ? next() : res.status(403).json({ error: 'Access denied: missing permission spares_library.review' }));
router.get('/section-title-suggestions', reviewerOnly, (req, res) => {
  const isAdmin = req.user.role_name === 'Admin';
  const rows = db.prepare(`
    SELECT s.*, o.offer_no, u.full_name as suggested_by_name
    FROM section_title_suggestions s
    LEFT JOIN offers o ON o.id = s.offer_id
    LEFT JOIN users u ON u.id = s.suggested_by
    WHERE s.status = 'Pending' ${isAdmin ? '' : "AND s.library_type = 'Spares'"}
    ORDER BY s.id DESC
  `).all();
  // The cross-check is recomputed live, so a library change since the entry was queued shows up here.
  const candidates = sparesMatch.loadCandidates();
  const storeItems = rows.some(s => s.library_type === 'Spares') ? storeMatch.loadStoreItems() : [];
  res.json(rows.map(s => s.library_type === 'Spares'
    ? { ...s, matches: sparesMatch.check(s, { excludeSuggestionId: s.id, candidates }), store_candidates: storeMatch.matchStoreItems(s, storeItems), store_item: s.store_item_id ? storeMatch.getStoreItem(s.store_item_id) || null : null }
    : { ...s, matches: { exact: [], near: [] } }));
});
router.post('/section-title-suggestions/:id/approve', (req, res) => {
  const suggestion = db.prepare(`SELECT * FROM section_title_suggestions WHERE id = ?`).get(req.params.id);
  if (!suggestion) return res.status(404).json({ error: 'Not found' });
  if (!suggestionReviewer(req, res, suggestion)) return;
  if (suggestion.status !== 'Pending') return res.status(400).json({ error: 'This suggestion has already been reviewed.' });
  // Admin can override which library the entry lands in (body.library_type), defaulting to where it was suggested
  const targetType = ['Machine', 'Spares'].includes(req.body && req.body.library_type) ? req.body.library_type : suggestion.library_type;
  const libraryTable = targetType === 'Spares' ? 'spares_library' : 'section_title_library';
  if (targetType === 'Spares') {
    const dup = sparesMatch.check(suggestion, { excludeSuggestionId: suggestion.id }).exact.find(x => x.source === 'library');
    if (dup) return res.status(409).json({ error: `"${suggestion.title}" is already in the Spares Library as "${dup.title}" - use Merge into existing instead.`, exact: [dup] });
  }
  // Optional Store item link (the reviewer's pick wins over one saved on the suggestion); a blank hsn_code is filled from the item.
  const pickedStore = targetType === 'Spares' ? (req.body && req.body.store_item_id) || suggestion.store_item_id : null;
  const storeItem = pickedStore ? storeMatch.getStoreItem(pickedStore) : null;
  if (pickedStore && !storeItem) return res.status(400).json({ error: 'That Store item is no longer available - pick another or leave it unlinked.' });
  try {
    if (targetType === 'Spares') {
      db.prepare(`INSERT INTO spares_library (title, description, summary, image_path, rate, unit, created_by, part_code, hsn_code, machine_type, store_item_id) VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
        .run(suggestion.title, suggestion.description, suggestion.summary, suggestion.image_path, suggestion.rate, suggestion.unit || 'Nos', req.user.id, suggestion.part_code, suggestion.hsn_code || (storeItem && storeItem.hsn_code) || null, suggestion.machine_type, storeItem ? storeItem.id : null);
    } else {
      db.prepare(`INSERT INTO ${libraryTable} (title, description, summary, image_path, created_by) VALUES (?,?,?,?,?)`)
        .run(suggestion.title, suggestion.description, suggestion.summary, suggestion.image_path, req.user.id);
    }
  } catch (e) {
    return res.status(400).json({ error: 'That title already exists in the library - reject this suggestion instead.' });
  }
  db.prepare(`UPDATE section_title_suggestions SET status = 'Approved', reviewed_by = ?, reviewed_at = (datetime('now','localtime')) WHERE id = ?`)
    .run(req.user.id, suggestion.id);
  autoCompleteSystemTodos('SECTION_TITLE_SUGGESTION', suggestion.id);
  res.json({ ok: true });
});
router.post('/section-title-suggestions/:id/reject', (req, res) => {
  const suggestion = db.prepare(`SELECT * FROM section_title_suggestions WHERE id = ?`).get(req.params.id);
  if (!suggestion) return res.status(404).json({ error: 'Not found' });
  if (!suggestionReviewer(req, res, suggestion)) return;
  if (suggestion.status !== 'Pending') return res.status(400).json({ error: 'This suggestion has already been reviewed.' });
  if (suggestion.image_path) fs.unlink(resolveUploadPath(suggestion.image_path), () => {});
  db.prepare(`UPDATE section_title_suggestions SET status = 'Rejected', reviewed_by = ?, reviewed_at = (datetime('now','localtime')) WHERE id = ?`)
    .run(req.user.id, suggestion.id);
  autoCompleteSystemTodos('SECTION_TITLE_SUGGESTION', suggestion.id);
  res.json({ ok: true });
});
// Merge a pending Spares suggestion into an existing library entry: the offer line that suggested it is re-pointed to
// that entry, blanks on the entry are filled from the suggestion, and the suggestion closes as Merged.
router.post('/section-title-suggestions/:id/merge', (req, res) => {
  const suggestion = db.prepare(`SELECT * FROM section_title_suggestions WHERE id = ?`).get(req.params.id);
  if (!suggestion) return res.status(404).json({ error: 'Not found' });
  if (!suggestionReviewer(req, res, suggestion)) return;
  if (suggestion.status !== 'Pending') return res.status(400).json({ error: 'This suggestion has already been reviewed.' });
  if (suggestion.library_type !== 'Spares') return res.status(400).json({ error: 'Only Spares Library entries can be merged.' });
  const target = db.prepare('SELECT * FROM spares_library WHERE id = ?').get(req.body && req.body.library_id);
  if (!target) return res.status(400).json({ error: 'Pick the existing Spares Library entry to merge into.' });
  let keepImage = false;
  const mergeStore = (req.body && req.body.store_item_id) || suggestion.store_item_id;
  const mergeItem = mergeStore ? storeMatch.getStoreItem(mergeStore) : null;
  db.transaction(() => {
    if (mergeItem && !target.store_item_id) db.prepare(`UPDATE spares_library SET store_item_id = ?, hsn_code = COALESCE(NULLIF(hsn_code,''), ?) WHERE id = ?`).run(mergeItem.id, mergeItem.hsn_code || null, target.id);
    if (suggestion.offer_item_id) db.prepare('UPDATE offer_items SET spares_library_id = ? WHERE id = ?').run(target.id, suggestion.offer_item_id);
    keepImage = !target.image_path && !!suggestion.image_path;
    db.prepare(`UPDATE spares_library SET description = COALESCE(NULLIF(description,''), ?), summary = COALESCE(NULLIF(summary,''), ?), image_path = COALESCE(image_path, ?),
      rate = COALESCE(rate, ?), part_code = COALESCE(part_code, ?), hsn_code = COALESCE(hsn_code, ?), machine_type = COALESCE(machine_type, ?) WHERE id = ?`)
      .run(suggestion.description, suggestion.summary, keepImage ? suggestion.image_path : null, suggestion.rate, suggestion.part_code, suggestion.hsn_code, suggestion.machine_type, target.id);
    db.prepare(`UPDATE section_title_suggestions SET status = 'Merged', merged_into_id = ?, merge_note = ?, reviewed_by = ?, reviewed_at = (datetime('now','localtime')) WHERE id = ?`)
      .run(target.id, `Merged into "${target.title}"`, req.user.id, suggestion.id);
    db.prepare('INSERT INTO audit_log (user_id, action, entity_type, entity_id, details) VALUES (?,?,?,?,?)')
      .run(req.user.id, 'spares_suggestion_merged', 'spares_library', target.id, `Suggestion "${suggestion.title}" merged into "${target.title}"`);
  })();
  if (suggestion.image_path && !keepImage) fs.unlink(resolveUploadPath(suggestion.image_path), () => {});
  logChange('Other Settings', 'spares_library', `Spares suggestion "${suggestion.title}" merged into library entry "${target.title}"`);
  autoCompleteSystemTodos('SECTION_TITLE_SUGGESTION', suggestion.id);
  res.json({ ok: true });
});

// ===================== Spares Library =====================
// Sibling to Section Title Library (renamed "Machine Library" in the UI) -
// a Spares-format offer's item picker reads this instead, per the locked
// 2026-11-01 answer. Same CRUD shape, plus a default rate/unit per entry
// and an Excel bulk-upload (Admin-only, same pattern as every other
// template importer in this app).
router.get('/spares-library', offerPerm(), (req, res) => {
  res.json(db.prepare(`SELECT sl.*, i.item_code AS store_item_code, i.name AS store_item_name, i.unit AS store_item_unit, i.current_stock AS store_item_stock
    FROM spares_library sl LEFT JOIN items i ON i.id = sl.store_item_id ORDER BY sl.title`).all());
});
// Store item picker search (the item master is too large to send to the browser). Reviewers and Admin only.
router.get('/spares-library/store-items', reviewerOnly, (req, res) => res.json(storeMatch.searchStoreItems(req.query.q)));

// Bulk "Match & Assign Store Item Codes" (Admin). Preview writes nothing; Apply re-checks every pair against live data.
router.post('/spares-library/store-match/preview', requireRole('Admin'), (req, res) => {
  const items = storeMatch.loadStoreItems();
  const spares = db.prepare('SELECT id, title, part_code, hsn_code, unit FROM spares_library WHERE store_item_id IS NULL ORDER BY title').all();
  const auto = [], review = [], none = [];
  for (const s of spares) {
    const m = storeMatch.matchStoreItems(s, items);
    if (m.high.length === 1) auto.push({ spare: s, item: m.high[0], also: m.near });
    else if (m.high.length > 1 || m.near.length) review.push({ spare: s, candidates: [...m.high, ...m.near].slice(0, 5), ambiguous: m.high.length > 1 });
    else none.push(s);
  }
  // two spares auto-matched to one item is allowed (variants can share stock) but is shown to the Admin
  const perItem = {};
  auto.forEach(a => { perItem[a.item.id] = (perItem[a.item.id] || 0) + 1; });
  auto.forEach(a => { a.shared = perItem[a.item.id] > 1; });
  res.json({ scanned: spares.length, auto, review, unmatched: none.length });
});
router.post('/spares-library/store-match/apply', requireRole('Admin'), (req, res) => {
  const pairs = Array.isArray(req.body && req.body.pairs) ? req.body.pairs : [];
  let linked = 0, skipped = 0;
  db.transaction(() => {
    for (const p of pairs) {
      const sp = db.prepare('SELECT id, title, store_item_id FROM spares_library WHERE id = ?').get(Number(p.spare_id) || 0);
      const item = storeMatch.getStoreItem(p.item_id);
      if (!sp || !item || sp.store_item_id) { skipped++; continue; }
      db.prepare(`UPDATE spares_library SET store_item_id = ?, hsn_code = COALESCE(NULLIF(hsn_code,''), ?) WHERE id = ?`).run(item.id, item.hsn_code || null, sp.id);
      db.prepare('INSERT INTO audit_log (user_id, action, entity_type, entity_id, details) VALUES (?,?,?,?,?)')
        .run(req.user.id, 'spares_store_item_linked', 'spares_library', sp.id, `"${sp.title}" linked to Store item ${item.item_code} "${item.name}"`);
      linked++;
    }
  })();
  if (linked) logChange('Other Settings', 'spares_library', `${linked} spare(s) linked to Store item codes`);
  res.json({ ok: true, linked, skipped });
});
// Specific, named duplicate warning (never a generic alert).
const dupMessage = (title, m) => `"${title}" is already ${m.source === 'pending' ? 'waiting in the review queue' : 'in the Spares Library'} as "${m.title}"${m.unit ? ' (' + m.unit + ')' : ''}.`;
const truthy = (v) => v === true || v === 1 || /^(1|true|yes|on)$/i.test(String(v || ''));

// Live cross-check used by the Add Spare form, the offer line editor and the Item Master-style inline warning.
router.post('/spares-library/check', requirePermission('sales_order.manage', 'lead.manage', 'spares_library.review'), (req, res) => {
  const { title, part_code, hsn_code, exclude_library_id } = req.body || {};
  if (!String(title || '').trim()) return res.json({ exact: [], near: [] });
  const r = sparesMatch.check({ title, part_code, hsn_code }, { excludeLibraryId: exclude_library_id });
  res.json({ ...r, store_candidates: storeMatch.matchStoreItems({ title, part_code, hsn_code }, storeMatch.loadStoreItems()) });
});

// Add Spare (Admin). Queued for review by default; "direct" (the Admin's I-checked override) adds it straight to the library.
// An exact normalised duplicate is always refused; similar entries only warn.
router.post('/spares-library', requireRole('Admin'), upload.single('image'), compressUploadedImage, (req, res) => {
  const { title, description, summary, rate, unit, machine_type, part_code, hsn_code } = req.body;
  if (!String(title || '').trim()) return res.status(400).json({ error: 'Enter a title.' });
  const m = sparesMatch.check({ title, part_code, hsn_code });
  const imagePath = req.file ? '/uploads/offers/' + req.file.filename : null;
  if (m.exact.length) {
    if (imagePath) fs.unlink(resolveUploadPath(imagePath), () => {});
    return res.status(409).json({ error: dupMessage(title.trim(), m.exact[0]), exact: m.exact, near: m.near });
  }
  try {
    if (truthy(req.body.direct)) {
      const info = db.prepare(`INSERT INTO spares_library (title, description, summary, image_path, rate, unit, created_by, machine_type, part_code, hsn_code) VALUES (?,?,?,?,?,?,?,?,?,?)`)
        .run(title.trim(), description || null, summary || null, imagePath, Number(rate) || null, unit || 'Nos', req.user.id, String(machine_type || '').trim() || null, String(part_code || '').trim() || null, String(hsn_code || '').trim() || null);
      return res.json({ id: info.lastInsertRowid, status: 'Added', near: m.near });
    }
    const id = queueSuggestion({ title: title.trim(), description, summary, imagePath, userId: req.user.id, type: 'Spares', rate, unit: unit || 'Nos', partCode: part_code, hsnCode: hsn_code, machineType: machine_type, near: m.near,
      details: 'Added from the Spares Library form - review it on the Offer Field Options page: Approve, Merge into an existing spare, or Reject.' });
    res.json({ suggestion_id: id, status: 'Queued', near: m.near });
  } catch (e) {
    res.status(400).json({ error: 'That spare already exists in the library.' });
  }
});
router.put('/spares-library/:id', requireRole('Admin'), upload.single('image'), compressUploadedImage, (req, res) => {
  const existing = db.prepare('SELECT * FROM spares_library WHERE id = ?').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Not found' });
  const { title, description, summary, rate, unit, machine_type, part_code, hsn_code, make } = req.body;
  if (title !== undefined && title.trim() !== existing.title) {
    const dup = sparesMatch.check({ title, part_code: part_code !== undefined ? part_code : existing.part_code }, { excludeLibraryId: existing.id }).exact[0];
    if (dup) return res.status(409).json({ error: dupMessage(title.trim(), dup), exact: [dup] });
  }
  // Store item link: a blank store_item_id never changes it; only an explicit clear_store_item removes it.
  let storeId = existing.store_item_id, storeHsn = null;
  if (truthy(req.body.clear_store_item)) storeId = null;
  else if (String(req.body.store_item_id || '').trim()) {
    const it = storeMatch.getStoreItem(req.body.store_item_id);
    if (!it) return res.status(400).json({ error: 'That Store item is not available - pick an approved item.' });
    storeId = it.id; storeHsn = it.hsn_code || null;
  }
  let imagePath = existing.image_path;
  if (req.file) {
    imagePath = '/uploads/offers/' + req.file.filename;
    if (existing.image_path) fs.unlink(resolveUploadPath(existing.image_path), () => {});
  }
  try {
    db.prepare(`UPDATE spares_library SET store_item_id=?, title=?, description=?, summary=?, image_path=?, rate=?, unit=?, machine_type=?, part_code=?, hsn_code=?, make=? WHERE id=?`).run(
      storeId,
      title !== undefined ? title.trim() : existing.title,
      description !== undefined ? description : existing.description,
      summary !== undefined ? summary : existing.summary,
      imagePath,
      rate !== undefined ? (Number(rate) || null) : existing.rate,
      unit !== undefined ? unit : existing.unit,
      machine_type !== undefined ? (String(machine_type).trim() || null) : existing.machine_type,
      part_code !== undefined ? (String(part_code).trim() || null) : existing.part_code,
      hsn_code !== undefined ? (String(hsn_code).trim() || null) : (existing.hsn_code || storeHsn),
      make !== undefined ? (String(make).trim() || null) : existing.make,
      existing.id
    );
    if (storeId !== existing.store_item_id) {
      db.prepare('INSERT INTO audit_log (user_id, action, entity_type, entity_id, details) VALUES (?,?,?,?,?)')
        .run(req.user.id, 'spares_store_item_linked', 'spares_library', existing.id, storeId ? `"${existing.title}" linked to Store item #${storeId}` : `"${existing.title}" Store item link cleared`);
    }
    res.json({ ok: true, image_path: imagePath });
  } catch (e) {
    res.status(400).json({ error: 'That spare already exists in the library.' });
  }
});
router.delete('/spares-library/:id', requireRole('Admin'), (req, res) => {
  const existing = db.prepare('SELECT * FROM spares_library WHERE id = ?').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Not found' });
  if (existing.image_path) fs.unlink(resolveUploadPath(existing.image_path), () => {});
  db.prepare('DELETE FROM spares_library WHERE id = ?').run(existing.id);
  res.json({ ok: true });
});
// Columns: Title / Description / Summary / Rate / Unit (+ Machine Type, Part Code, HSN), header-name matched
// (same tolerant mapping-by-name convention the Offer Annexure upload
// already uses). Each row is reported: added (Admin "direct" tick), queued for review (default), or
// blocked as an exact duplicate of a library / pending entry (also repeats inside the same file). Never overwrites.
router.post('/spares-library/bulk-upload', requireRole('Admin'), uploadMemory.single('file'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file uploaded.' });
  let wb;
  try { wb = XLSX.read(req.file.buffer, { type: 'buffer' }); }
  catch (e) { return res.status(400).json({ error: 'Could not read that file as an Excel/CSV workbook.' }); }
  const ws = wb.Sheets[wb.SheetNames[0]];
  const grid = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '' }).filter(r => r.some(c => String(c).trim() !== ''));
  if (!grid.length) return res.status(400).json({ error: 'No usable rows found in that file.' });
  let headerRow = grid[0].map(c => String(c).trim().toLowerCase());
  const hasHeader = headerRow.some(h => h === 'title');
  const idx = (...names) => headerRow.findIndex(h => names.includes(h));
  const map = hasHeader
    ? { title: idx('title'), description: idx('description'), summary: idx('summary'), rate: idx('rate'), unit: idx('unit'), machine_type: idx('machine type', 'machine_type'), part_code: idx('part code', 'part_code', 'part no', 'part number'), hsn_code: idx('hsn', 'hsn code', 'hsn_code') }
    : { title: 0, description: 1, summary: 2, rate: 3, unit: 4, machine_type: 5 };
  const dataRows = hasHeader ? grid.slice(1) : grid;
  const at = (row, i) => (i !== undefined && i >= 0 && i < row.length ? row[i] : '');
  const direct = truthy(req.body && req.body.direct);
  const candidates = sparesMatch.loadCandidates(); // loaded once; each accepted row is appended so repeats inside the file are caught
  const rows = [];
  let added = 0, queued = 0, blocked = 0, skipped = 0;
  dataRows.forEach((r, n) => {
    const rowNo = n + (hasHeader ? 2 : 1);
    const title = String(at(r, map.title) || '').trim();
    if (!title) { skipped++; rows.push({ row: rowNo, title: '', result: 'skipped', reason: 'Blank title' }); return; }
    const rec = { title, description: String(at(r, map.description) || '').trim() || null, summary: String(at(r, map.summary) || '').trim() || null,
      rate: Number(at(r, map.rate)) || null, unit: String(at(r, map.unit) || '').trim() || 'Nos', machine_type: String(at(r, map.machine_type) || '').trim() || null,
      part_code: String(at(r, map.part_code) || '').trim() || null, hsn_code: String(at(r, map.hsn_code) || '').trim() || null };
    const m = sparesMatch.check(rec, { candidates });
    if (m.exact.length) { blocked++; rows.push({ row: rowNo, title, result: 'blocked', reason: dupMessage(title, m.exact[0]) }); return; }
    try {
      if (direct) {
        const info = db.prepare(`INSERT INTO spares_library (title, description, summary, rate, unit, created_by, machine_type, part_code, hsn_code) VALUES (?,?,?,?,?,?,?,?,?)`)
          .run(rec.title, rec.description, rec.summary, rec.rate, rec.unit, req.user.id, rec.machine_type, rec.part_code, rec.hsn_code);
        candidates.push({ id: Number(info.lastInsertRowid), source: 'library', status: 'In library', ...rec });
        added++; rows.push({ row: rowNo, title, result: 'added', near: m.near.map(x => x.title) });
      } else {
        const id = queueSuggestion({ title, description: rec.description, summary: rec.summary, userId: req.user.id, type: 'Spares', rate: rec.rate, unit: rec.unit,
          partCode: rec.part_code, hsnCode: rec.hsn_code, machineType: rec.machine_type, near: m.near, details: 'Row from a bulk upload - review on the Offer Field Options page.' });
        candidates.push({ id, source: 'pending', status: 'Pending review', ...rec });
        queued++; rows.push({ row: rowNo, title, result: 'queued', near: m.near.map(x => x.title) });
      }
    } catch (e) { skipped++; rows.push({ row: rowNo, title, result: 'skipped', reason: e.message }); }
  });
  res.json({ added, queued, blocked, skipped, rows });
});

// ---- Admin cleanup of the EXISTING library: scan for suspected duplicate groups, then merge a duplicate into the one to keep ----
router.get('/spares-library/duplicates', reviewerOnly, (req, res) => {
  const lib = db.prepare(`SELECT sl.*, (SELECT COUNT(*) FROM offer_items oi WHERE oi.spares_library_id = sl.id) AS linked_offer_items FROM spares_library sl ORDER BY sl.id`).all();
  res.json({ scanned: lib.length, clusters: sparesMatch.clusters(lib) });
});
router.post('/spares-library/merge', reviewerOnly, (req, res) => {
  const keep = db.prepare('SELECT * FROM spares_library WHERE id = ?').get(req.body && req.body.keep_id);
  const dup = db.prepare('SELECT * FROM spares_library WHERE id = ?').get(req.body && req.body.duplicate_id);
  if (!keep || !dup) return res.status(404).json({ error: 'One of the two spares no longer exists - rescan.' });
  if (keep.id === dup.id) return res.status(400).json({ error: 'Pick two different spares.' });
  let moved = 0, imageKept = false;
  db.transaction(() => {
    moved = db.prepare('UPDATE offer_items SET spares_library_id = ? WHERE spares_library_id = ?').run(keep.id, dup.id).changes;
    imageKept = !keep.image_path && !!dup.image_path;
    db.prepare(`UPDATE spares_library SET description = COALESCE(NULLIF(description,''), ?), summary = COALESCE(NULLIF(summary,''), ?), image_path = COALESCE(image_path, ?),
      rate = COALESCE(rate, ?), part_code = COALESCE(part_code, ?), hsn_code = COALESCE(hsn_code, ?), machine_type = COALESCE(machine_type, ?), make = COALESCE(make, ?), store_item_id = COALESCE(store_item_id, ?) WHERE id = ?`)
      .run(dup.description, dup.summary, imageKept ? dup.image_path : null, dup.rate, dup.part_code, dup.hsn_code, dup.machine_type, dup.make, dup.store_item_id, keep.id);
    // a pending suggestion's stored cross-check may name the duplicate: point it at the entry that survives
    for (const sg of db.prepare(`SELECT id, match_json FROM section_title_suggestions WHERE match_json IS NOT NULL AND status = 'Pending'`).all()) {
      let arr; try { arr = JSON.parse(sg.match_json); } catch (e) { continue; }
      let changed = false;
      for (const x of arr) if (x.source === 'library' && x.id === dup.id) { x.id = keep.id; x.title = keep.title; changed = true; }
      if (changed) db.prepare('UPDATE section_title_suggestions SET match_json = ? WHERE id = ?').run(JSON.stringify(arr), sg.id);
    }
    db.prepare('DELETE FROM spares_library WHERE id = ?').run(dup.id);
    db.prepare('INSERT INTO audit_log (user_id, action, entity_type, entity_id, details) VALUES (?,?,?,?,?)')
      .run(req.user.id, 'spares_library_merged', 'spares_library', keep.id, `Duplicate #${dup.id} "${dup.title}" merged into #${keep.id} "${keep.title}"; ${moved} offer line(s) re-pointed`);
  })();
  if (dup.image_path && !imageKept) fs.unlink(resolveUploadPath(dup.image_path), () => {});
  logChange('Other Settings', 'spares_library', `Spares duplicate "${dup.title}" merged into "${keep.title}" (${moved} offer line(s) re-pointed)`);
  res.json({ ok: true, moved });
});

// ===================== Offer Clause Library =====================
// Admin-managed reusable clauses for Terms & Conditions / Inclusions /
// Exclusions / Utilities Requirement / Instrument Air Supply - Sales picks
// from these (offerPerm(), active-only, one category at a time) instead of
// only ever typing free text; mutation is Admin-only, same as the other
// master template controls above. Entries are hard-deletable, same
// reasoning as Section Title library: offer_terms/offer text fields copy
// the label/body text at pick time rather than referencing this row.
const CLAUSE_CATEGORIES = ['term', 'inclusion', 'exclusion', 'utilities', 'instrument_air'];

router.get('/clause-library/:category', offerPerm(), (req, res) => {
  if (!CLAUSE_CATEGORIES.includes(req.params.category)) return res.status(404).json({ error: 'Unknown category' });
  res.json(db.prepare(`
    SELECT * FROM offer_clause_library WHERE category = ? AND active = 1 ORDER BY sort_order, label
  `).all(req.params.category));
});
// Admin view lists every clause (including inactive) across all categories.
router.get('/clause-library', requireRole('Admin'), (req, res) => {
  res.json(db.prepare(`SELECT * FROM offer_clause_library ORDER BY category, sort_order, label`).all());
});
router.post('/clause-library', requireRole('Admin'), (req, res) => {
  const { category, label, body, sort_order } = req.body;
  if (!CLAUSE_CATEGORIES.includes(category)) return res.status(400).json({ error: 'category must be one of: ' + CLAUSE_CATEGORIES.join(', ') });
  if (!String(label || '').trim()) return res.status(400).json({ error: 'Enter a label.' });
  if (!String(body || '').trim()) return res.status(400).json({ error: 'Enter the clause text.' });
  const info = db.prepare(`INSERT INTO offer_clause_library (category, label, body, sort_order, created_by) VALUES (?,?,?,?,?)`)
    .run(category, label.trim(), body.trim(), Number(sort_order) || 0, req.user.id);
  res.json({ id: info.lastInsertRowid });
});
router.put('/clause-library/:id', requireRole('Admin'), (req, res) => {
  const existing = db.prepare('SELECT * FROM offer_clause_library WHERE id = ?').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Not found' });
  const { label, body, sort_order, active } = req.body;
  db.prepare(`UPDATE offer_clause_library SET label=?, body=?, sort_order=?, active=? WHERE id=?`).run(
    label !== undefined ? label : existing.label,
    body !== undefined ? body : existing.body,
    sort_order !== undefined ? Number(sort_order) : existing.sort_order,
    active !== undefined ? (active ? 1 : 0) : existing.active,
    existing.id
  );
  res.json({ ok: true });
});
router.delete('/clause-library/:id', requireRole('Admin'), (req, res) => {
  const existing = db.prepare('SELECT * FROM offer_clause_library WHERE id = ?').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Not found' });
  db.prepare('DELETE FROM offer_clause_library WHERE id = ?').run(existing.id);
  res.json({ ok: true });
});

// ===================== Offer PDF Template override (optional) =====================
// Admin-uploaded header/footer/cover images that can OPTIONALLY replace
// pieces of the hand-tuned, pixel-matched default letterhead in
// lib/offerPdf.js. Every piece starts - and stays, until an admin
// explicitly uploads an image AND switches it on - inactive, so this
// feature existing never changes what any offer's PDF looks like on its
// own. Admin-only, same as the rest of Company/branding settings.
router.get('/pdf-template', requireRole('Admin'), (req, res) => {
  res.json(getOfferPdfTemplate());
});
const uploadPdfTemplate = upload.fields([
  { name: 'header_image', maxCount: 1 },
  { name: 'footer_image', maxCount: 1 },
  { name: 'cover_image', maxCount: 1 },
]);
// Trusted, Admin-only input (same trust level as the uploaded image paths)
// so a piece designed in the Offer PDF Layout Designer is stored as-is, but
// this strips a <script> tag anyway as a defense-in-depth floor before it's
// ever injected into the PDF's header/footer/cover template.
function stripScriptTags(html) {
  return String(html || '').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
}
router.post('/pdf-template', requireRole('Admin'), uploadPdfTemplate, (req, res) => {
  const current = getOfferPdfTemplate();
  const files = req.files || {};
  const update = {};
  ['header', 'footer', 'cover'].forEach(piece => {
    const uploaded = files[piece + '_image'] && files[piece + '_image'][0];
    if (uploaded) {
      const newPath = '/uploads/offers/' + uploaded.filename;
      if (current[piece + '_image_path']) fs.unlink(resolveUploadPath(current[piece + '_image_path']), () => {});
      update[piece + '_image_path'] = newPath;
    }
    const activeField = piece + '_active';
    if (req.body[activeField] !== undefined) {
      update[activeField] = req.body[activeField] === 'true' || req.body[activeField] === true;
    }
  });

  setOfferPdfTemplate(update);
  res.json(getOfferPdfTemplate());
});
// Reset to the default letterhead - clears every uploaded override image,
// switching every piece back off.
router.delete('/pdf-template', requireRole('Admin'), (req, res) => {
  const current = getOfferPdfTemplate();
  ['header_image_path', 'footer_image_path', 'cover_image_path'].forEach(f => {
    if (current[f]) fs.unlink(resolveUploadPath(current[f]), () => {});
  });
  setOfferPdfTemplate(DEFAULT_OFFER_PDF_TEMPLATE);
  res.json(getOfferPdfTemplate());
});

// ===================== Full custom body template (Word upload) =====================
// One-time conversion step: an uploaded .docx becomes HTML the Admin then
// hand-edits (inserting {{token}} merge fields and a repeat block for the
// scope-of-supply rows - see lib/offerPdf.js's bodyHtml()/expandRepeatBlocks)
// before saving it as the active template via PUT /pdf-template/custom-body
// below. This route only converts and returns the HTML - it does NOT save
// or activate anything on its own, so an Admin can review/edit first.
router.post('/pdf-template/convert-docx', requireRole('Admin'), upload.single('docx'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file uploaded.' });
  try {
    const mammoth = require('mammoth');
    const result = await mammoth.convertToHtml({ path: req.file.path });
    res.json({ html: result.value, warnings: (result.messages || []).map(m => m.message) });
  } catch (e) {
    res.status(400).json({ error: 'Could not read that file - is it a valid .docx? (' + e.message + ')' });
  } finally {
    fs.unlink(req.file.path, () => {});
  }
});
router.put('/pdf-template/custom-body', requireRole('Admin'), (req, res) => {
  const { active, html } = req.body;
  const update = {};
  if (active !== undefined) update.custom_body_active = !!active;
  if (html !== undefined) update.custom_body_html = stripScriptTags(String(html));
  setOfferPdfTemplate(update);
  res.json(getOfferPdfTemplate());
});

// ===================== Offer PDF Layout Designer (visual drag-and-drop) =====================
// A newer, higher-precedence alternative to the override pieces above - see
// lib/settings.js's DEFAULT_OFFER_PDF_LAYOUT for the data shape and
// lib/offerPdf.js's headerTemplate()/footerTemplate()/coverPage() for where
// it slots into the render precedence. Admin-only, same as the rest of this
// template-manager area.
const PDF_LAYOUT_PIECES = ['header', 'footer', 'cover'];

router.get('/pdf-layout', requireRole('Admin'), (req, res) => {
  res.json(getOfferPdfLayout());
});

// Saves one piece at a time (the designer UI edits header/footer/cover as
// separate tabs) - html/css are GrapesJS's own exported strings, project is
// its full project data (so the designer can re-open this piece later).
router.put('/pdf-layout/:piece', requireRole('Admin'), (req, res) => {
  const { piece } = req.params;
  if (!PDF_LAYOUT_PIECES.includes(piece)) return res.status(400).json({ error: 'piece must be one of: ' + PDF_LAYOUT_PIECES.join(', ') });
  const { active, html, css, project } = req.body;
  const update = {};
  if (active !== undefined) update.active = !!active;
  if (html !== undefined) update.html = stripScriptTags(String(html));
  if (css !== undefined) update.css = String(css);
  if (project !== undefined) update.project = project;
  res.json(setOfferPdfLayoutPiece(piece, update));
});

// Clears one piece back to inactive/empty - the other two pieces (and their
// own active state) are untouched.
router.delete('/pdf-layout/:piece', requireRole('Admin'), (req, res) => {
  const { piece } = req.params;
  if (!PDF_LAYOUT_PIECES.includes(piece)) return res.status(400).json({ error: 'piece must be one of: ' + PDF_LAYOUT_PIECES.join(', ') });
  res.json(setOfferPdfLayoutPiece(piece, { active: false, html: '', css: '', project: null }));
});

// ===================== Offer governance (immutability / clause-library toggles) =====================
// Admin-only kill switches - see lib/settings.js's DEFAULT_OFFER_GOVERNANCE
// for what each flag controls and why it's deliberately reversible.
router.get('/governance', requireRole('Admin'), (req, res) => {
  res.json(getOfferGovernanceSettings());
});
router.put('/governance', requireRole('Admin'), (req, res) => {
  const { lock_on_so_conversion, require_library_clauses, restrict_offers_to_creator } = req.body;
  const update = {};
  if (lock_on_so_conversion !== undefined) update.lock_on_so_conversion = !!lock_on_so_conversion;
  if (require_library_clauses !== undefined) update.require_library_clauses = !!require_library_clauses;
  if (restrict_offers_to_creator !== undefined) update.restrict_offers_to_creator = !!restrict_offers_to_creator;
  setOfferGovernanceSettings(update);
  res.json(getOfferGovernanceSettings());
});

// ===================== List / Detail =====================

router.get('/', (req, res) => {
  const { client_id, lead_id } = req.query;
  // Standard Templates (is_template=1) are never real customer quotes, so
  // they're excluded from this list by default - see GET /templates below,
  // the library view every offer-permission user (not just Admin) can
  // browse to pick one to copy from.
  // Offers visibility restriction (2026-10-07, Admin-editable governance
  // flag, off by default) - see lib/offerVisibility.js for the rule.
  const vis = offerVisibilityWhere(req.user);
  let q = `
    SELECT o.*, (SELECT ou.full_name FROM users ou WHERE ou.id = COALESCE((SELECT r.created_by FROM offers r WHERE r.id = o.parent_offer_id), o.created_by)) AS owner_name,
      c.name as client_name, c.workdrive_folder_url, c.group_id as group_id, cg.name as group_name, l.enquiry_details as lead_enquiry_details
    FROM offers o JOIN clients c ON c.id = o.client_id LEFT JOIN leads l ON l.id = o.lead_id
    LEFT JOIN client_groups cg ON cg.id = c.group_id
    ${vis.join}
    WHERE o.is_template = 0 AND (${vis.where})
  `;
  const params = [...vis.params];
  if (client_id) { q += ' AND o.client_id = ?'; params.push(client_id); }
  if (lead_id) { q += ' AND o.lead_id = ?'; params.push(lead_id); }
  q += ' ORDER BY o.id DESC';
  res.json(db.prepare(q).all(...params));
});

// Offer Templates library (2026-10-06) - Standard Templates an Admin
// maintains for Sales to reuse. Open to anyone with offer access to browse
// (so they can pick one to copy from via POST /:id/copy - "Create Offer
// from Template" in the UI); only Admin can create/edit/delete one (see
// the is_template branch of POST / below, and ensureEditableVersion's own
// is_template guard in lib/offerVersioning.js). Registered before GET
// /:id - Express matches routes in registration order and ':id' would
// otherwise swallow the literal string "templates", the same
// :id-before-literal-sibling bug already hit and fixed several times
// elsewhere in this codebase (Employee/Vendor "Download Template", the
// Purchase Invoice line picker).
router.get('/templates', offerPerm(), (req, res) => {
  res.json(db.prepare(`SELECT * FROM offers WHERE is_template = 1 ORDER BY id DESC`).all());
});

function getFullOffer(id) {
  const offer = db.prepare('SELECT * FROM offers WHERE id = ?').get(id);
  if (!offer) return null;
  // A Standard Template has no client (client_id is null) - see is_template
  // above.
  const client = offer.client_id ? db.prepare('SELECT * FROM clients WHERE id = ?').get(offer.client_id) : null;
  const items = db.prepare('SELECT * FROM offer_items WHERE offer_id = ? ORDER BY sort_order, id').all(id);
  const techSpecs = db.prepare('SELECT * FROM offer_tech_specs WHERE offer_id = ? ORDER BY sort_order, id').all(id);
  const boughtOut = db.prepare('SELECT * FROM offer_bought_out_items WHERE offer_id = ? ORDER BY sort_order, id').all(id);
  const terms = db.prepare('SELECT * FROM offer_terms WHERE offer_id = ? ORDER BY sort_order, id').all(id);
  const equipmentReferences = db.prepare('SELECT * FROM offer_equipment_references WHERE offer_id = ? ORDER BY sort_order, id').all(id);
  const annexures = db.prepare('SELECT * FROM offer_annexures WHERE offer_id = ? ORDER BY sort_order, id').all(id);
  return { offer, client, items, techSpecs, boughtOut, terms, equipmentReferences, annexures };
}

router.get('/:id', (req, res) => {
  const full = getFullOffer(req.params.id);
  if (!full) return res.status(404).json({ error: 'Not found' });
  // Offers visibility restriction (2026-10-07) - see lib/offerVisibility.js.
  // Detail-only: every mutating route below stays gated purely by the
  // existing offerPerm()/is_template checks, not this - it's about who can
  // see an offer, not who can act on one they already know the id of.
  if (!canSeeOffer(req.user, full.offer)) return res.status(403).json({ error: 'Access denied' });
  const ownerId = offerRootCreatorId(full.offer);
  const owner = ownerId ? db.prepare('SELECT full_name FROM users WHERE id = ?').get(ownerId) : null;
  full.offer.owner_id = ownerId; full.offer.owner_name = owner ? owner.full_name : null;
  const ld = full.offer.lead_id ? db.prepare('SELECT owner_id FROM leads WHERE id = ?').get(full.offer.lead_id) : null;
  full.offer.lead_owner_id = ld ? ld.owner_id : null;
  res.json(full);
});

// Commercial terms (delivery/LD/BG) - same shape and same "lightweight PATCH,
// no version fork" reasoning as sales_orders' equivalent endpoint. These
// aren't customer-facing offer content being revised, just the internal
// record of what we're proposing to commit to, filled in whenever it's known
// (often before all of the offer's other content is finalized). Copied into
// the Sales Order as its starting terms when the offer is confirmed (see
// POST /:id/confirm below).
router.patch('/:id/commercial-terms', offerPerm(), (req, res) => {
  const existing = db.prepare('SELECT id, is_template FROM offers WHERE id = ?').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Not found' });
  if (existing.is_template && req.user.role_name !== 'Admin') {
    return res.status(403).json({ error: 'Only Admin can edit a Standard Template - use "Create Offer from Template" to start a real customer offer from it.' });
  }
  const {
    promised_delivery_date, ld_percentage, ld_cap_percentage, ld_trigger_notes,
    abg_required, abg_percentage, abg_amount, abg_validity_days,
    pbg_required, pbg_percentage, pbg_amount, pbg_validity_days, bg_terms_notes,
  } = req.body;
  db.prepare(`
    UPDATE offers SET promised_delivery_date = ?, ld_percentage = ?, ld_cap_percentage = ?, ld_trigger_notes = ?,
      abg_required = ?, abg_percentage = ?, abg_amount = ?, abg_validity_days = ?,
      pbg_required = ?, pbg_percentage = ?, pbg_amount = ?, pbg_validity_days = ?, bg_terms_notes = ?
    WHERE id = ?
  `).run(promised_delivery_date || null, ld_percentage || null, ld_cap_percentage || null, ld_trigger_notes || null,
    abg_required ? 1 : 0, abg_percentage || null, abg_amount || null, abg_validity_days || null,
    pbg_required ? 1 : 0, pbg_percentage || null, pbg_amount || null, pbg_validity_days || null, bg_terms_notes || null,
    req.params.id);
  res.json({ ok: true });
});

// ===================== Versioning =====================
// A "family" of an offer's versions all share the same root: the version-1
// offer's own id, referenced by every later version's parent_offer_id.
function familyRootId(offer) { return offer.parent_offer_id || offer.id; }

router.get('/:id/versions', (req, res) => {
  const offer = db.prepare('SELECT * FROM offers WHERE id = ?').get(req.params.id);
  if (!offer) return res.status(404).json({ error: 'Not found' });
  const rootId = familyRootId(offer);
  const versions = db.prepare(`
    SELECT id, offer_no, version, status, offer_date, updated_at, revision_reason FROM offers
    WHERE id = ? OR parent_offer_id = ? ORDER BY version
  `).all(rootId, rootId);
  res.json(versions);
});

// ===================== Create =====================

router.post('/', offerPerm(), (req, res) => {
  const { client_id, lead_id, subject, contact_person, contact_phone, contact_email, application, type_of_system, material_of_construction, drawing_no, is_template, offer_format } = req.body;
  // A Standard Template (Offer Templates library, 2026-10-06) isn't tied to
  // any real customer - Admin-only to create (and, via
  // ensureEditableVersion's own guard, to edit afterward); everyone else
  // with offer access can only browse the library and copy one into a real
  // customer offer (POST /:id/copy - unaffected, see that route's comment).
  if (is_template && req.user.role_name !== 'Admin') {
    return res.status(403).json({ error: 'Only Admin can create a Standard Template.' });
  }
  if (!is_template && !client_id) return res.status(400).json({ error: 'client_id is required' });
  const offerNo = 'OFR-' + Date.now();

  const tx = db.transaction(() => {
    const info = db.prepare(`
      INSERT INTO offers (offer_no, client_id, lead_id, contact_person, contact_phone, contact_email, subject,
        application, type_of_system, material_of_construction, drawing_no,
        inclusions, exclusions, utilities_requirement, instrument_air_supply, is_template, offer_format, created_by, show_bought_out)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    `).run(offerNo, is_template ? null : client_id, is_template ? null : (lead_id || null), contact_person, contact_phone, contact_email, subject,
      application, type_of_system, material_of_construction, drawing_no,
      defaults.INCLUSIONS, defaults.EXCLUSIONS, defaults.UTILITIES_REQUIREMENT, defaults.INSTRUMENT_AIR_SUPPLY, is_template ? 1 : 0,
      offer_format === 'Spares' ? 'Spares' : 'Standard', req.user.id, offer_format === 'Spares' ? 0 : 1); // a spares quote starts with bought-out makes unticked, as the Offer Format dropdown does
    const offerId = info.lastInsertRowid;

    const specStmt = db.prepare(`INSERT INTO offer_tech_specs (offer_id, spec_key, spec_value, sort_order) VALUES (?,?,?,?)`);
    defaults.TECH_SPECS.forEach(([k, v], i) => specStmt.run(offerId, k, v, i));

    const boStmt = db.prepare(`INSERT INTO offer_bought_out_items (offer_id, component, make, sort_order) VALUES (?,?,?,?)`);
    defaults.BOUGHT_OUT_ITEMS.forEach(([c, m], i) => boStmt.run(offerId, c, m, i));

    const termStmt = db.prepare(`INSERT INTO offer_terms (offer_id, term_key, term_value, sort_order) VALUES (?,?,?,?)`);
    defaults.TERMS.forEach(([k, v], i) => termStmt.run(offerId, k, v, i));

    return offerId;
  });

  const offerId = tx();
  res.json({ id: offerId, offer_no: offerNo });
});

// Duplicates an image file under uploads/offers with a guaranteed-unique
// name. copyLibraryImage() above (Date.now()-only) is fine for its
// single-call-per-request use sites, but copying every item/equipment-
// reference picture of a whole offer in one request can easily complete
// more than one fs.copyFileSync within the same millisecond and collide -
// the counter guarantees uniqueness regardless of how fast the loop runs.
let offerCopySeq = 0;
function duplicateOfferImage(imagePath) {
  if (!imagePath) return null;
  const srcAbs = resolveUploadPath(imagePath);
  if (!fs.existsSync(srcAbs)) return null;
  const destName = `${Date.now()}-${offerCopySeq++}-copy${path.extname(imagePath)}`;
  fs.copyFileSync(srcAbs, path.join(uploadDir, destName));
  return '/uploads/offers/' + destName;
}

// Duplicates an entire offer's content into a brand-new, fully independent
// offer for a DIFFERENT customer - new offer_no, version 1, no lineage back
// to the source. This is deliberately separate from ensureEditableVersion's
// fork (lib/offerVersioning.js), which revises the SAME offer for the SAME
// customer and keeps a version-history link; a copy is an unrelated new
// document that just happens to start from the same content.
//
// Every picture is physically duplicated on disk (never the path string
// reused) so later editing/deleting a picture on the new offer can never
// touch the source offer's files - unlike a version fork, these two offers
// share no lineage or immutability relationship that would make reusing the
// file safe.
//
// Can copy from an offer in any status, including locked/Won ones -
// copying never writes to the source, so its lock is irrelevant here.
// Shared by POST /:id/copy (below) and POST /:id/save-as-template - both
// are "duplicate this offer's full content into a brand-new, independent
// offer row" with just different target defaults (a picked customer vs. no
// customer + is_template). `opts`: client_id/lead_id/contact_person/
// contact_phone/contact_email (all default null), subject (defaults to the
// source's own), is_template (defaults falsy/0), created_by (required).
function cloneOfferContent(source, opts) {
  const items = db.prepare('SELECT * FROM offer_items WHERE offer_id = ? ORDER BY sort_order, id').all(source.id);
  const techSpecs = db.prepare('SELECT * FROM offer_tech_specs WHERE offer_id = ? ORDER BY sort_order, id').all(source.id);
  const boughtOut = db.prepare('SELECT * FROM offer_bought_out_items WHERE offer_id = ? ORDER BY sort_order, id').all(source.id);
  const terms = db.prepare('SELECT * FROM offer_terms WHERE offer_id = ? ORDER BY sort_order, id').all(source.id);
  const equipmentRefs = db.prepare('SELECT * FROM offer_equipment_references WHERE offer_id = ? ORDER BY sort_order, id').all(source.id);
  const offerNo = 'OFR-' + Date.now();

  const tx = db.transaction(() => {
    const info = db.prepare(`
      INSERT INTO offers (offer_no, client_id, lead_id, contact_person, contact_phone, contact_email, subject,
        drawing_no, application, type_of_system, material_of_construction,
        inclusions, exclusions, utilities_requirement, instrument_air_supply,
        show_tech_specs, show_bought_out, show_inclusions_exclusions,
        promised_delivery_date, ld_percentage, ld_cap_percentage, ld_trigger_notes,
        abg_required, abg_percentage, abg_amount, abg_validity_days,
        pbg_required, pbg_percentage, pbg_amount, pbg_validity_days, bg_terms_notes,
        is_template, offer_format, customer_reference, scope_notes, created_by)
      VALUES (?,?,?,?,?,?,?, ?,?,?,?, ?,?,?,?, ?,?,?, ?,?,?,?, ?,?,?,?, ?,?,?,?,?, ?,?,?,?,?)
    `).run(offerNo, opts.client_id || null, opts.lead_id || null, opts.contact_person || null, opts.contact_phone || null, opts.contact_email || null, opts.subject || source.subject,
      source.drawing_no, source.application, source.type_of_system, source.material_of_construction,
      source.inclusions, source.exclusions, source.utilities_requirement, source.instrument_air_supply,
      source.show_tech_specs, source.show_bought_out, source.show_inclusions_exclusions,
      source.promised_delivery_date, source.ld_percentage, source.ld_cap_percentage, source.ld_trigger_notes,
      source.abg_required, source.abg_percentage, source.abg_amount, source.abg_validity_days,
      source.pbg_required, source.pbg_percentage, source.pbg_amount, source.pbg_validity_days, source.bg_terms_notes,
      opts.is_template ? 1 : 0, source.offer_format || 'Standard', opts.is_template ? null : source.customer_reference, source.scope_notes, opts.created_by);
    const newId = Number(info.lastInsertRowid);

    const itemStmt = db.prepare(`
      INSERT INTO offer_items (offer_id, item_code, section_title, description, summary, image_path, qty, unit_price, unit, discount_amount, remarks, total_price, sort_order, spares_library_id, machine_type)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    `);
    items.forEach(it => {
      itemStmt.run(newId, it.item_code, it.section_title, it.description, it.summary, duplicateOfferImage(it.image_path), it.qty, it.unit_price, it.unit || 'Nos', it.discount_amount || 0, it.remarks || null, it.total_price, it.sort_order, it.spares_library_id || null, it.machine_type || null);
    });
    const annStmt = db.prepare(`INSERT INTO offer_annexures (offer_id, item_code, hsn_code, description, qty, unit, rate, amount, remarks, sort_order) VALUES (?,?,?,?,?,?,?,?,?,?)`);
    db.prepare('SELECT * FROM offer_annexures WHERE offer_id = ? ORDER BY sort_order, id').all(source.id)
      .forEach(a => annStmt.run(newId, a.item_code, a.hsn_code, a.description, a.qty, a.unit, a.rate || 0, a.amount || 0, a.remarks, a.sort_order));
    const specStmt = db.prepare(`INSERT INTO offer_tech_specs (offer_id, spec_key, spec_value, sort_order) VALUES (?,?,?,?)`);
    techSpecs.forEach(s => specStmt.run(newId, s.spec_key, s.spec_value, s.sort_order));
    const boStmt = db.prepare(`INSERT INTO offer_bought_out_items (offer_id, component, make, sort_order) VALUES (?,?,?,?)`);
    boughtOut.forEach(b => boStmt.run(newId, b.component, b.make, b.sort_order));
    const termStmt = db.prepare(`INSERT INTO offer_terms (offer_id, term_key, term_value, sort_order) VALUES (?,?,?,?)`);
    terms.forEach(t => termStmt.run(newId, t.term_key, t.term_value, t.sort_order));
    const refStmt = db.prepare(`
      INSERT INTO offer_equipment_references (offer_id, section_title_library_id, title, summary, image_path, sort_order)
      VALUES (?,?,?,?,?,?)
    `);
    equipmentRefs.forEach(r => refStmt.run(newId, r.section_title_library_id, r.title, r.summary, duplicateOfferImage(r.image_path), r.sort_order));

    return newId;
  });
  const newId = tx();
  return { id: newId, offer_no: offerNo };
}

router.post('/:id/copy', offerPerm(), (req, res) => {
  const source = db.prepare('SELECT * FROM offers WHERE id = ?').get(req.params.id);
  if (!source) return res.status(404).json({ error: 'Not found' });
  const { client_id, lead_id, contact_person, contact_phone, contact_email } = req.body;
  if (!client_id) return res.status(400).json({ error: 'Pick a customer to copy this offer to.' });
  const client = db.prepare('SELECT id FROM clients WHERE id = ?').get(client_id);
  if (!client) return res.status(400).json({ error: 'That customer no longer exists - refresh and try again.' });
  res.json(cloneOfferContent(source, { client_id, lead_id, contact_person, contact_phone, contact_email, created_by: req.user.id }));
});

// "Save as Template" (2026-10-07) - Admin-only: spins off a brand-new,
// independent Standard Template from an existing real offer's content,
// without touching the source offer at all (same non-destructive reasoning
// as POST /:id/copy above - copying never writes to the source, so its
// status/lock is irrelevant; a Won, Sent, or locked offer can still be
// saved as a template). Strips every customer-identifying field (client_id/
// lead_id/contact person/phone/email) the same way POST / already does for
// an is_template=1 offer created from scratch - this exists purely to skip
// hand-rebuilding the scope/specs/terms/pictures of a template that closely
// matches a real offer already on file. Only ever exposed on the Offer
// Builder page (Admin-only button there) - the Admin reviews the actual
// content first, since not everything on a real customer offer belongs in
// a reusable template.
router.post('/:id/save-as-template', requireRole('Admin'), (req, res) => {
  const source = db.prepare('SELECT * FROM offers WHERE id = ?').get(req.params.id);
  if (!source) return res.status(404).json({ error: 'Not found' });
  if (source.is_template) return res.status(400).json({ error: 'This offer is already a Standard Template.' });
  const subject = (req.body.subject || '').trim();
  if (!subject) return res.status(400).json({ error: 'Give the template a name.' });
  res.json(cloneOfferContent(source, { subject, is_template: true, created_by: req.user.id }));
});

// ===================== Update header / narrative fields =====================

// Once an offer has moved past Draft (Sent or later), a header edit is a
// material change to a document that may already be in the customer's
// hands - so instead of silently overwriting it, fork a new version that
// carries the edit, keeping the earlier version exactly as it was sent.
// A plain status change (e.g. Draft -> Sent, or Won/Lost) on the *current*
// version is not itself forked - only real content edits are - so callers
// that only flip status (offer builder's own Confirm/etc. flows) pass no
// other changed fields and are cheap to detect: we fork whenever the offer
// being edited is not in Draft, which covers "materially edited after Sent".
router.put('/:id', offerPerm(), (req, res) => {
  const f = req.body;
  const existing = db.prepare('SELECT * FROM offers WHERE id = ?').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Not found' });
  // A Standard Template stays Draft forever (mark-sent is blocked on one -
  // see POST /:id/mark-sent), so the ensureEditableVersion() call below
  // never actually runs for it (it's conditional on having left Draft) -
  // its own is_template guard would never fire here. Checked directly
  // instead, same as commercial-terms/mark-sent/confirm above.
  if (existing.is_template && req.user.role_name !== 'Admin') {
    return res.status(403).json({ error: 'Only Admin can edit a Standard Template - use "Create Offer from Template" to start a real customer offer from it.' });
  }

  // Won means "became a Sales Order" (POST /:id/confirm); it cannot be typed in without one.
  if (f.status === 'Won' && existing.status !== 'Won'
    && !db.prepare("SELECT 1 FROM sales_orders WHERE id = ? AND status <> 'Cancelled'").get(existing.sales_order_id)) {
    return res.status(400).json({ error: 'An offer becomes Won only by confirming it into a Sales Order.' });
  }

  let targetId = existing.id;
  let forked = false;
  if (existing.status !== 'Draft' && !f.statusOnly) {
    const version = ensureEditableVersion(existing.id, req.user.id, f.revision_reason, req.user.role_name === 'Admin');
    targetId = version.id;
    forked = true;
  }

  db.prepare(`
    UPDATE offers SET subject=?, contact_person=?, contact_phone=?, contact_email=?,
      application=?, type_of_system=?, material_of_construction=?, drawing_no=?,
      inclusions=?, exclusions=?, utilities_requirement=?, instrument_air_supply=?,
      show_tech_specs=?, show_bought_out=?, show_inclusions_exclusions=?, offer_format=?, customer_reference=?,
      status=?, updated_at=(datetime('now','localtime'))
    WHERE id=?
  `).run(f.subject, f.contact_person, f.contact_phone, f.contact_email,
    f.application, f.type_of_system, f.material_of_construction, f.drawing_no,
    f.inclusions, f.exclusions, f.utilities_requirement, f.instrument_air_supply,
    f.show_tech_specs !== undefined ? (f.show_tech_specs ? 1 : 0) : existing.show_tech_specs,
    f.show_bought_out !== undefined ? (f.show_bought_out ? 1 : 0) : existing.show_bought_out,
    f.show_inclusions_exclusions !== undefined ? (f.show_inclusions_exclusions ? 1 : 0) : existing.show_inclusions_exclusions,
    f.offer_format !== undefined ? (f.offer_format === 'Spares' ? 'Spares' : 'Standard') : existing.offer_format,
    f.customer_reference !== undefined ? (String(f.customer_reference || '').trim() || null) : existing.customer_reference,
    forked ? 'Draft' : (f.status || existing.status || 'Draft'), targetId);
  res.json({ ok: true, newVersion: forked, id: targetId });
});

// ===================== Scope of Supply items (machinery, qty, price, picture) =====================

// Offer-level Notes printed right after the Scope of Supply table (offers.scope_notes). Same fork-on-edit rules as every other
// content route (ensureEditableVersion). A blank value clears the notes.
router.put('/:id/scope-notes', offerPerm(), (req, res) => {
  const { scope_notes, revision_reason } = req.body;
  const version = ensureEditableVersion(req.params.id, req.user.id, revision_reason, req.user.role_name === 'Admin');
  db.prepare("UPDATE offers SET scope_notes = ?, updated_at = (datetime('now','localtime')) WHERE id = ?")
    .run(String(scope_notes === undefined || scope_notes === null ? '' : scope_notes).trim() || null, version.id);
  res.json({ ok: true, newVersion: version.forked, offerId: version.id });
});
router.post('/:id/items', offerPerm(), upload.single('image'), compressUploadedImage, (req, res) => {
  const { item_code, section_title, description, summary, qty, unit_price, unit, discount_amount, remarks, sort_order, revision_reason, section_title_id, spares_library_id, machine_type } = req.body;
  const version = ensureEditableVersion(req.params.id, req.user.id, revision_reason, req.user.role_name === 'Admin');
  const q = Number(qty || 1), rate = Number(unit_price || 0);
  // Unit + flat Discount Amount (2026-10-15, Spares-format offers only on
  // the frontend, but stored unconditionally) - total_price stays "this
  // line's taxable value", now discount-adjusted, clamped so a stray
  // over-large discount can't push it negative.
  const discount = Math.max(0, Number(discount_amount || 0));
  const taxable = Math.max(0, q * rate - discount);
  let imagePath = req.file ? '/uploads/offers/' + req.file.filename : null;
  // No file uploaded by hand, but a library entry was picked and it has a
  // picture on file - a browser can't pre-fill a file input for security
  // reasons, so this is how the picture actually carries over. Spares
  // offers pick from spares_library instead of section_title_library
  // (2026-11-01) - a distinct param, since the two tables' ids overlap.
  if (!imagePath && section_title_id) {
    const lib = db.prepare('SELECT image_path FROM section_title_library WHERE id = ?').get(section_title_id);
    if (lib) imagePath = copyLibraryImage(lib.image_path);
  } else if (!imagePath && spares_library_id) {
    const lib = db.prepare('SELECT image_path FROM spares_library WHERE id = ?').get(spares_library_id);
    if (lib) imagePath = copyLibraryImage(lib.image_path);
  }
  const info = db.prepare(`
    INSERT INTO offer_items (offer_id, item_code, section_title, description, summary, image_path, qty, unit_price, unit, discount_amount, remarks, total_price, sort_order, spares_library_id, machine_type)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
  `).run(version.id, item_code, section_title, description, summary || null, imagePath, q, rate, unit || 'Nos', discount, String(remarks || '').trim() || null, taxable, sort_order || 0, spares_library_id || null, String(machine_type || '').trim() || null);
  if (!section_title_id && !spares_library_id) {
    const offerRow = db.prepare('SELECT offer_format FROM offers WHERE id = ?').get(version.id);
    maybeSuggestNewSectionTitle({
      offerId: version.id, itemId: info.lastInsertRowid, title: section_title,
      description, summary, imagePath, userId: req.user.id, rate, unit, partCode: item_code,
      libraryType: offerRow && offerRow.offer_format === 'Spares' ? 'Spares' : 'Machine',
    });
  }
  res.json({ id: info.lastInsertRowid, image_path: imagePath, newVersion: version.forked, offerId: version.id });
});

router.put('/:id/items/:itemId', offerPerm(), upload.single('image'), compressUploadedImage, (req, res) => {
  const { item_code, section_title, description, summary, qty, unit_price, unit, discount_amount, remarks, sort_order, revision_reason, section_title_id, spares_library_id, machine_type } = req.body;
  const q = Number(qty || 1), rate = Number(unit_price || 0);
  const discount = Math.max(0, Number(discount_amount || 0));
  const taxable = Math.max(0, q * rate - discount);
  const existing = db.prepare('SELECT * FROM offer_items WHERE id = ?').get(req.params.itemId);
  if (!existing) return res.status(404).json({ error: 'Not found' });
  const version = ensureEditableVersion(existing.offer_id, req.user.id, revision_reason, req.user.role_name === 'Admin');
  const targetItemId = version.itemIdMap.get(existing.id);
  let imagePath = existing.image_path;
  if (req.file) {
    imagePath = '/uploads/offers/' + req.file.filename;
    // Only delete the old file in place (Draft edit, one row references it) -
    // a forked copy's row still points at the same file, so the frozen
    // earlier version needs it to keep existing.
    if (existing.image_path && !version.forked) {
      fs.unlink(resolveUploadPath(existing.image_path), () => {});
    }
  } else if (section_title_id || (spares_library_id && (Number(spares_library_id) !== existing.spares_library_id || !existing.image_path))) {
    // Same "no manual file, but a library entry was picked" fallback as
    // create - gets its own fresh copy, same unlink-the-old-one rule as above.
    const lib = section_title_id
      ? db.prepare('SELECT image_path FROM section_title_library WHERE id = ?').get(section_title_id)
      : db.prepare('SELECT image_path FROM spares_library WHERE id = ?').get(spares_library_id);
    const copied = lib ? copyLibraryImage(lib.image_path) : null;
    if (copied) {
      if (existing.image_path && !version.forked) {
        fs.unlink(resolveUploadPath(existing.image_path), () => {});
      }
      imagePath = copied;
    }
  }
  db.prepare(`
    UPDATE offer_items SET item_code=?, section_title=?, description=?, summary=?, image_path=?, qty=?, unit_price=?, unit=?, discount_amount=?, remarks=?, total_price=?, sort_order=?, spares_library_id=?, machine_type=?
    WHERE id=?
  `).run(item_code, section_title, description, summary || null, imagePath, q, rate, unit || 'Nos', discount, String(remarks || '').trim() || null, taxable, sort_order || existing.sort_order, spares_library_id || null, String(machine_type || '').trim() || null, targetItemId);
  if (!section_title_id && !spares_library_id) {
    const offerRow = db.prepare('SELECT offer_format FROM offers WHERE id = ?').get(version.id);
    maybeSuggestNewSectionTitle({
      offerId: version.id, itemId: targetItemId, title: section_title,
      description, summary, imagePath, userId: req.user.id, rate, unit, partCode: item_code,
      libraryType: offerRow && offerRow.offer_format === 'Spares' ? 'Spares' : 'Machine',
    });
  }
  res.json({ ok: true, image_path: imagePath, newVersion: version.forked, offerId: version.id });
});

router.delete('/:id/items/:itemId', offerPerm(), (req, res) => {
  const existing = db.prepare('SELECT * FROM offer_items WHERE id = ?').get(req.params.itemId);
  if (!existing) return res.status(404).json({ error: 'Not found' });
  const version = ensureEditableVersion(existing.offer_id, req.user.id, req.body && req.body.revision_reason, req.user.role_name === 'Admin');
  const targetItemId = version.itemIdMap.get(existing.id);
  // Same reasoning as the image replacement above - a forked copy's row
  // shares the physical file with the frozen earlier version's row.
  if (existing.image_path && !version.forked) {
    fs.unlink(resolveUploadPath(existing.image_path), () => {});
  }
  // Same FK reasoning as the offer-delete route above - a suggestion
  // (see maybeSuggestNewSectionTitle) can reference this exact item row.
  db.prepare('DELETE FROM section_title_suggestions WHERE offer_item_id = ?').run(targetItemId);
  db.prepare('DELETE FROM offer_items WHERE id = ?').run(targetItemId);
  res.json({ ok: true, newVersion: version.forked, offerId: version.id });
});

// Reorder (2026-10-27) - sort_order was already a real column on every
// offer child table (set via Add/Edit, never exposed in any UI), but a
// brand-new line always lands at sort_order=0 like every sibling, so
// ORDER BY sort_order, id has only ever actually meant "insertion order"
// in practice. Rather than compute one adjacent swap value (which would
// leave ties/drift the moment two rows ever shared a sort_order), every
// move renumbers the WHOLE list to its new 0..N-1 positions in one
// transaction - self-healing, and safe to call on an offer that's never
// had sort_order touched before.
router.post('/:id/items/:itemId/move', offerPerm(), (req, res) => {
  const existing = db.prepare('SELECT * FROM offer_items WHERE id = ?').get(req.params.itemId);
  if (!existing) return res.status(404).json({ error: 'Not found' });
  const direction = req.body && req.body.direction;
  if (direction !== 'up' && direction !== 'down') return res.status(400).json({ error: 'direction must be up or down' });
  const version = ensureEditableVersion(existing.offer_id, req.user.id, req.body && req.body.revision_reason, req.user.role_name === 'Admin');
  const targetItemId = version.itemIdMap.get(existing.id);
  const rows = db.prepare('SELECT id FROM offer_items WHERE offer_id = ? ORDER BY sort_order, id').all(version.id);
  const idx = rows.findIndex(r => r.id === targetItemId);
  const swapWith = direction === 'up' ? idx - 1 : idx + 1;
  if (idx === -1 || swapWith < 0 || swapWith >= rows.length) return res.status(400).json({ error: 'Already at that end of the list.' });
  [rows[idx], rows[swapWith]] = [rows[swapWith], rows[idx]];
  db.transaction(() => {
    rows.forEach((r, i) => db.prepare('UPDATE offer_items SET sort_order = ? WHERE id = ?').run(i, r.id));
  })();
  res.json({ ok: true, newVersion: version.forked, offerId: version.id });
});

// ===================== Equipment Description references (customer-reference
// pictures/summaries, decoupled from pricing - see db/index.js's
// offer_equipment_references comment) =====================
router.post('/:id/equipment-references', offerPerm(), (req, res) => {
  const { section_title_library_id, revision_reason } = req.body;
  if (!section_title_library_id) return res.status(400).json({ error: 'Pick a library entry.' });
  const lib = db.prepare('SELECT * FROM section_title_library WHERE id = ?').get(section_title_library_id);
  if (!lib) return res.status(400).json({ error: 'That library entry no longer exists - refresh and pick again.' });
  const version = ensureEditableVersion(req.params.id, req.user.id, revision_reason, req.user.role_name === 'Admin');
  const imagePath = lib.image_path ? copyLibraryImage(lib.image_path) : null;
  const info = db.prepare(`
    INSERT INTO offer_equipment_references (offer_id, section_title_library_id, title, summary, image_path, sort_order)
    VALUES (?,?,?,?,?,?)
  `).run(version.id, lib.id, lib.title, lib.summary || null, imagePath, req.body.sort_order || 0);
  res.json({ id: info.lastInsertRowid, newVersion: version.forked, offerId: version.id });
});
router.delete('/:id/equipment-references/:refId', offerPerm(), (req, res) => {
  const existing = db.prepare('SELECT * FROM offer_equipment_references WHERE id = ?').get(req.params.refId);
  if (!existing) return res.status(404).json({ error: 'Not found' });
  const version = ensureEditableVersion(existing.offer_id, req.user.id, req.body && req.body.revision_reason, req.user.role_name === 'Admin');
  const targetRefId = version.equipmentRefIdMap.get(existing.id);
  // Same reasoning as the Scope-of-Supply item delete above - a forked
  // copy's row shares the physical file with the frozen earlier version's.
  if (existing.image_path && !version.forked) {
    fs.unlink(resolveUploadPath(existing.image_path), () => {});
  }
  db.prepare('DELETE FROM offer_equipment_references WHERE id = ?').run(targetRefId);
  res.json({ ok: true, newVersion: version.forked, offerId: version.id });
});
router.post('/:id/equipment-references/:refId/move', offerPerm(), (req, res) => {
  const existing = db.prepare('SELECT * FROM offer_equipment_references WHERE id = ?').get(req.params.refId);
  if (!existing) return res.status(404).json({ error: 'Not found' });
  const direction = req.body && req.body.direction;
  if (direction !== 'up' && direction !== 'down') return res.status(400).json({ error: 'direction must be up or down' });
  const version = ensureEditableVersion(existing.offer_id, req.user.id, req.body && req.body.revision_reason, req.user.role_name === 'Admin');
  const targetRefId = version.equipmentRefIdMap.get(existing.id);
  const rows = db.prepare('SELECT id FROM offer_equipment_references WHERE offer_id = ? ORDER BY sort_order, id').all(version.id);
  const idx = rows.findIndex(r => r.id === targetRefId);
  const swapWith = direction === 'up' ? idx - 1 : idx + 1;
  if (idx === -1 || swapWith < 0 || swapWith >= rows.length) return res.status(400).json({ error: 'Already at that end of the list.' });
  [rows[idx], rows[swapWith]] = [rows[swapWith], rows[idx]];
  db.transaction(() => {
    rows.forEach((r, i) => db.prepare('UPDATE offer_equipment_references SET sort_order = ? WHERE id = ?').run(i, r.id));
  })();
  res.json({ ok: true, newVersion: version.forked, offerId: version.id });
});

// ===================== Bulk-replace helpers for the editable sheets =====================
// Each of tech-specs / bought-out / terms is a simple ordered key-value list;
// the frontend sends the full current list back and we replace wholesale -
// this keeps prefilled-but-editable-and-addable rows simple to implement.

function bulkReplace(table, offerId, rows, colA, colB) {
  const tx = db.transaction(() => {
    db.prepare(`DELETE FROM ${table} WHERE offer_id = ?`).run(offerId);
    const stmt = db.prepare(`INSERT INTO ${table} (offer_id, ${colA}, ${colB}, sort_order) VALUES (?,?,?,?)`);
    rows.forEach((r, i) => stmt.run(offerId, r[colA], r[colB], i));
  });
  tx();
}

router.put('/:id/tech-specs', offerPerm(), (req, res) => {
  const version = ensureEditableVersion(req.params.id, req.user.id, req.body.revision_reason, req.user.role_name === 'Admin');
  bulkReplace('offer_tech_specs', version.id, req.body.rows || [], 'spec_key', 'spec_value');
  if (req.body.show_tech_specs !== undefined) {
    db.prepare('UPDATE offers SET show_tech_specs = ? WHERE id = ?').run(req.body.show_tech_specs ? 1 : 0, version.id);
  }
  res.json({ ok: true, newVersion: version.forked, offerId: version.id });
});
router.put('/:id/bought-out', offerPerm(), (req, res) => {
  const version = ensureEditableVersion(req.params.id, req.user.id, req.body.revision_reason, req.user.role_name === 'Admin');
  bulkReplace('offer_bought_out_items', version.id, req.body.rows || [], 'component', 'make');
  if (req.body.show_bought_out !== undefined) {
    db.prepare('UPDATE offers SET show_bought_out = ? WHERE id = ?').run(req.body.show_bought_out ? 1 : 0, version.id);
  }
  res.json({ ok: true, newVersion: version.forked, offerId: version.id });
});
router.put('/:id/terms', offerPerm(), (req, res) => {
  const version = ensureEditableVersion(req.params.id, req.user.id, req.body.revision_reason, req.user.role_name === 'Admin');
  bulkReplace('offer_terms', version.id, req.body.rows || [], 'term_key', 'term_value');
  res.json({ ok: true, newVersion: version.forked, offerId: version.id });
});

// Parse an uploaded Excel/CSV Annexure file into the same row shape the
// paste-from-Excel box already produces - read-only, nothing is saved here;
// the frontend appends the returned rows into its own editable grid exactly
// like a paste, so the Save Annexure button still owns the actual commit.
// Column detection mirrors parseAnnexureTsv() client-side: a header row
// naming "Description" maps every recognized column by name (any subset/
// order); otherwise falls back by column count to the real-world 9-column
// template (S.No/Item Code/HSN Code/Description/Qty/Unit/Rate/Amount/
// Remarks, confirmed 2026-10-29 against the owner's own sample file -
// PR #229's original format) for 8+ columns, or the older 5-column shape
// (S.No/Description/Qty/Unit/Remarks) for fewer, so an already-saved
// 5-column annexure/paste habit keeps working unchanged.
function parseAnnexureGrid(grid) {
  if (!grid.length) return [];
  let rows = grid.map(r => r.map(c => (c === null || c === undefined) ? '' : String(c).trim()));
  const hdr = rows[0].map(c => c.toLowerCase());
  let map;
  if (hdr.some(c => c.startsWith('desc'))) {
    map = {
      itemCode: hdr.findIndex(c => c.includes('item code') || c.includes('item_code')),
      hsnCode: hdr.findIndex(c => c.includes('hsn')),
      description: hdr.findIndex(c => c.startsWith('desc')),
      qty: hdr.findIndex(c => c === 'qty' || c.startsWith('quant')),
      unit: hdr.findIndex(c => c === 'unit' || c === 'uom'),
      rate: hdr.findIndex(c => c.startsWith('rate')),
      amount: hdr.findIndex(c => c.startsWith('amount')),
      remarks: hdr.findIndex(c => c.startsWith('remark')),
    };
    rows = rows.slice(1);
  } else if (rows[0].length >= 8) {
    // S.No, Item Code, HSN Code, Description, Qty, Uom, Rate, Amount, Remarks
    map = { itemCode: 1, hsnCode: 2, description: 3, qty: 4, unit: 5, rate: 6, amount: 7, remarks: 8 };
  } else {
    const off = rows[0].length >= 5 ? 1 : 0;
    map = { description: off, qty: off + 1, unit: off + 2, remarks: off + 3 };
  }
  const at = (row, i) => (i !== undefined && i >= 0 && i < row.length ? row[i] : '');
  return rows.map(r => ({
    item_code: at(r, map.itemCode), hsn_code: at(r, map.hsnCode), description: at(r, map.description),
    qty: at(r, map.qty), unit: at(r, map.unit), rate: at(r, map.rate), remarks: at(r, map.remarks),
  })).filter(r => r.description || r.qty || r.unit || r.remarks || r.item_code || r.hsn_code || r.rate);
}
router.post('/:id/annexures/parse-upload', offerPerm(), uploadMemory.single('file'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file uploaded.' });
  let wb;
  try { wb = XLSX.read(req.file.buffer, { type: 'buffer' }); }
  catch (e) { return res.status(400).json({ error: 'Could not read that file as an Excel/CSV workbook.' }); }
  const ws = wb.Sheets[wb.SheetNames[0]];
  const grid = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '' }).filter(r => r.some(c => String(c).trim() !== ''));
  const rows = parseAnnexureGrid(grid);
  if (!rows.length) return res.status(400).json({ error: 'No usable rows found in that file.' });
  res.json({ rows });
});

// Offer annexure appendix (Excel-pasted/uploaded grid) - full replace, same
// shape as the other bulk-replace sheets. Rows:
// [{item_code, hsn_code, description, qty, unit, rate, remarks}]. Amount is
// always server-computed as Qty x Rate (locked 2026-10-29 answer - not a
// separately user-editable value) rather than trusted from the client, so
// it can never drift from the two numbers it's derived from.
router.put('/:id/annexures', offerPerm(), (req, res) => {
  const version = ensureEditableVersion(req.params.id, req.user.id, req.body.revision_reason, req.user.role_name === 'Admin');
  const rows = (Array.isArray(req.body.rows) ? req.body.rows : [])
    .map(r => ({
      item_code: String(r.item_code || '').trim(), hsn_code: String(r.hsn_code || '').trim(),
      description: String(r.description || '').trim(), qty: String(r.qty || '').trim(), unit: String(r.unit || '').trim(),
      rate: Number(r.rate) || 0, remarks: String(r.remarks || '').trim(),
    }))
    .filter(r => r.description || r.qty || r.unit || r.remarks || r.item_code || r.hsn_code || r.rate);
  db.transaction(() => {
    db.prepare('DELETE FROM offer_annexures WHERE offer_id = ?').run(version.id);
    const stmt = db.prepare('INSERT INTO offer_annexures (offer_id, item_code, hsn_code, description, qty, unit, rate, amount, remarks, sort_order) VALUES (?,?,?,?,?,?,?,?,?,?)');
    rows.forEach((r, i) => {
      const qtyNum = Number(r.qty) || 0;
      const amount = qtyNum * r.rate;
      stmt.run(version.id, r.item_code, r.hsn_code, r.description, r.qty, r.unit, r.rate, amount, r.remarks, i);
    });
  })();
  res.json({ ok: true, newVersion: version.forked, offerId: version.id });
});

// ===================== PDF generation =====================

// Puppeteer renders from an HTML string with no access to this server's own
// disk, so every image an offer PDF might show (a Scope-of-Supply item's
// picture, or a reference-only Equipment Description entry's) has to travel
// as an inline data: URI rather than a file path. Also re-runs the same
// compressImage() pass used at upload time (lib/imageCompress.js) on
// whatever bytes are actually on disk - a safety net for any image that was
// uploaded before that upload-time compression existed, so an old offer's
// PDF/Word doc shrinks too without needing a one-off backfill migration.
async function withImageDataUri(row) {
  let image_data_uri = null;
  if (row.image_path) {
    try {
      const abs = resolveUploadPath(row.image_path);
      const original = fs.readFileSync(abs);
      const { buffer, mime } = await compressImage(original);
      const ext = mime ? 'jpeg' : (path.extname(abs).slice(1).toLowerCase() || 'jpeg');
      image_data_uri = `data:image/${ext === 'jpg' ? 'jpeg' : ext};base64,${buffer.toString('base64')}`;
    } catch (e) { /* image missing on disk - skip silently */ }
  }
  return { ...row, image_data_uri };
}

async function renderOfferPdf(full) {
  const itemsForPdf = await Promise.all(full.items.map(withImageDataUri));
  const equipmentReferencesForPdf = await Promise.all(full.equipmentReferences.map(withImageDataUri));
  return generateOfferPdf(full.offer, full.client, itemsForPdf, full.techSpecs, full.boughtOut, full.terms, equipmentReferencesForPdf, full.annexures);
}
router.get('/:id/pdf', async (req, res) => {
  const full = getFullOffer(req.params.id);
  if (!full) return res.status(404).json({ error: 'Not found' });
  try {
    const gen = await renderOfferPdf(full);
    const filename = buildDownloadFilename({
      docType: 'Offer',
      reference: full.offer.offer_no,
      partyName: full.client && full.client.name,
      date: localDateFromValue(full.offer.offer_date),
      version: full.offer.version ? 'v' + full.offer.version : undefined,
    });
    res.download(gen.outPath, filename, () => {
      fs.rm(gen.tmpDir, { recursive: true, force: true }, () => {});
    });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: e.message });
  }
});

// ---- Send Email (offer_send workflow) ----
// Two-segment paths, so GET /:id cannot shadow them.
const EMAIL_RE = /^[^@\s,;]+@[^@\s,;]+\.[^@\s,;]+$/;
const splitEmails = (v) => String(v || '').split(/[,;\s]+/).map(s => s.trim()).filter(Boolean);
function offerEmailContext(full) {
  const o = full.offer;
  const total = full.items.reduce((a, b) => a + Number(b.total_price || 0), 0);
  const [y, m, d] = String(o.offer_date || '').slice(0, 10).split('-');
  return { offer_no: o.offer_no || '', revision: o.version || 1, client_name: (full.client && full.client.name) || '',
    contact_name: o.contact_person || (full.client && full.client.name) || 'Sir / Madam', project_name: o.subject || '',
    total_amount: total.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
    valid_until: '' /* offers carry no validity date column */, sender_name: '' };
}
function loadEmailableOffer(req, res) {
  const full = getFullOffer(req.params.id);
  if (!full) { res.status(404).json({ error: 'Not found' }); return null; }
  if (full.offer.is_template || !canSeeOffer(req.user, full.offer)) { res.status(403).json({ error: 'Access denied' }); return null; }
  return full;
}
router.get('/:id/email-draft', offerPerm(), (req, res) => {
  const full = loadEmailableOffer(req, res); if (!full) return;
  const ctx = { ...offerEmailContext(full), sender_name: req.user.full_name || req.user.username || '' };
  const t = renderTemplate(getWorkflowTemplate('offer_send', 'offer_send'), ctx);
  const last = db.prepare(`SELECT e.sent_at, u.full_name AS sent_by FROM offer_emails e LEFT JOIN users u ON u.id = e.sent_by WHERE e.offer_id = ? ORDER BY e.id DESC LIMIT 1`).get(full.offer.id);
  res.json({ to: full.offer.contact_email || (full.client && full.client.email) || '', subject: t.subject, body: t.body,
    status: full.offer.status, pdf_name: emailPdfName(full), last_emailed: last || null });
});
function emailPdfName(full) {
  return buildDownloadFilename({ docType: 'Offer', reference: full.offer.offer_no, partyName: full.client && full.client.name,
    date: localDateFromValue(full.offer.offer_date), version: full.offer.version ? 'v' + full.offer.version : undefined });
}
router.post('/:id/send-email', offerPerm(), async (req, res) => {
  const full = loadEmailableOffer(req, res); if (!full) return;
  const to = splitEmails(req.body.to), cc = splitEmails(req.body.cc), bcc = splitEmails(req.body.bcc);
  const subject = String(req.body.subject || '').trim(), body = String(req.body.body || '').trim();
  if (!to.length) return res.status(400).json({ error: 'Enter at least one recipient in To.' });
  const bad = [...to, ...cc, ...bcc].filter(a => !EMAIL_RE.test(a));
  if (bad.length) return res.status(400).json({ error: 'Invalid email address: ' + bad.join(', ') });
  if (!subject || !body) return res.status(400).json({ error: 'Subject and message are required.' });
  const attach = req.body.attach_pdf !== false && req.body.attach_pdf !== 0 && req.body.attach_pdf !== 'false';
  let gen = null;
  try {
    const attachments = [];
    if (attach) {
      gen = await renderOfferPdf(full);
      attachments.push({ filename: emailPdfName(full), content: fs.readFileSync(gen.outPath), contentType: 'application/pdf' });
    }
    const r = await sendMail({ workflow: 'offer_send', to: to.join(', '), cc: cc.length ? cc : undefined, bcc: bcc.length ? bcc.join(', ') : undefined,
      subject, text: body, attachments, skipDefaultCc: true });
    if (!r.sent) return res.status(502).json({ error: r.reason || (r.skipped ? 'Not sent: no recipients.' : 'Email is not configured or failed to send.') });
    db.transaction(() => {
      db.prepare('INSERT INTO offer_emails (offer_id, sent_by, to_addrs, cc_addrs, bcc_addrs, subject, attached_pdf) VALUES (?,?,?,?,?,?,?)')
        .run(full.offer.id, req.user.id, to.join(', '), cc.join(', '), bcc.join(', '), subject, attach ? 1 : 0);
      db.prepare('INSERT INTO audit_log (user_id, action, entity_type, entity_id, details) VALUES (?,?,?,?,?)')
        .run(req.user.id, 'offer_emailed', 'offer', full.offer.id, `${localDateTimeStr()} - to ${to.join(', ')}${cc.length ? '; cc ' + cc.join(', ') : ''}; subject "${subject}"; PDF ${attach ? 'attached' : 'not attached'}`);
    })();
    res.json({ ok: true });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: e.message });
  } finally {
    if (gen && gen.tmpDir) fs.rm(gen.tmpDir, { recursive: true, force: true }, () => {});
  }
});

// Preview of the Sales Order Annexure document, before this Offer has even
// been confirmed into a Sales Order - genAnnexurePdf()/generateAnnexureDocx()
// (routes/sales.js's loadAnnexureData()) are both hard-wired to a real
// sales_orders row, so this builds the identical {salesOrder, client, offer,
// items, techSpecs, boughtOut, company} shape directly from the Offer's own
// data instead - a fake "salesOrder" carrying just the 4 header fields
// annexureHtml()/annexureDocx() actually read (order_no/description/
// order_date; no po_number/po_date, since there's no customer PO at this
// stage). Always rendered fresh, same "never stored, always current" choice
// the real post-confirm Annexure PDF route already makes - there's nothing
// to persist here anyway, since the real document doesn't exist until a
// Sales Order does.
function offerAsFakeSalesOrder(offer) {
  return { order_no: offer.offer_no, description: offer.subject, order_date: offer.offer_date, po_number: null, po_date: null };
}
router.get('/:id/annexure/preview-pdf', offerPerm(), async (req, res) => {
  try {
    const full = getFullOffer(req.params.id);
    if (!full) return res.status(404).json({ error: 'Not found' });
    const gaDrawingAtt = pickGaDrawing(db.prepare(`
      SELECT file_path, original_name FROM attachments
      WHERE entity_type = 'offer' AND entity_id = ? AND document_type = 'GADrawing'
      ORDER BY id DESC
    `).all(full.offer.id));
    const data = {
      salesOrder: offerAsFakeSalesOrder(full.offer),
      client: full.client || {},
      offer: full.offer,
      items: full.items,
      techSpecs: full.techSpecs,
      boughtOut: full.boughtOut,
      annexures: full.annexures,
      gaDrawing: gaDrawingAtt || null,
      notes: null,
      company: getCompanySettings(),
    };
    const gen = await generateAnnexurePdf(data);
    const filename = buildDownloadFilename({
      docType: 'Annexure_Preview',
      reference: full.offer.offer_no,
      partyName: full.client && full.client.name,
      date: localDateFromValue(full.offer.offer_date),
    });
    res.download(gen.outPath, filename, () => {
      fs.rm(gen.tmpDir, { recursive: true, force: true }, () => {});
    });
  } catch (e) {
    console.error(e);
    res.status(e.status || 500).json({ error: e.message });
  }
});

// Marks a Draft offer as Sent - the point at which it's considered actually
// handed to the customer, distinct from just drafting it. Refreshes
// offer_date to today at the same moment: "offer date" should mean "the day
// this was sent", not "the day someone started typing it", and PDF
// generation never touches it (it's a pure read of whatever's already
// stored) - without an explicit action like this the date would otherwise
// sit stale at Draft-creation time indefinitely, however long it took to
// actually finish and send the quote.
router.post('/:id/mark-sent', offerPerm(), (req, res) => {
  const existing = db.prepare('SELECT * FROM offers WHERE id = ?').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Not found' });
  // A Standard Template was never meant to go to anyone - unlike the
  // content-edit routes, nobody (not even Admin) can mark one Sent.
  if (existing.is_template) {
    return res.status(400).json({ error: 'A Standard Template cannot be marked Sent - use "Create Offer from Template" to start a real customer offer first.' });
  }
  if (existing.status !== 'Draft') {
    return res.status(400).json({ error: `This offer is already ${existing.status} - only a Draft offer can be marked as Sent.` });
  }
  db.prepare(`UPDATE offers SET status = 'Sent', offer_date = (datetime('now','localtime')), updated_at = (datetime('now','localtime')) WHERE id = ?`).run(existing.id);
  res.json({ ok: true });
});

// ===================== Confirm -> Sales Order + Execution Queue (Project) =====================

router.post('/:id/confirm', requirePermission('sales_order.manage'), async (req, res) => {
  const full = getFullOffer(req.params.id);
  if (!full) return res.status(404).json({ error: 'Not found' });
  // A Standard Template has no real customer to create a Sales Order
  // against (client_id is null) - nobody can confirm one, same as mark-sent.
  if (full.offer.is_template) {
    return res.status(400).json({ error: 'A Standard Template cannot be confirmed into a Sales Order - use "Create Offer from Template" to start a real customer offer first.' });
  }
  if (full.offer.status === 'Won' && full.offer.sales_order_id) {
    return res.status(400).json({ error: 'Offer already confirmed into a sales order' });
  }
  // Billing-details mandate (2026-10-14, per the owner's explicit ask) - a
  // Sales Order confirmed with no real billing address/GSTIN on file leaves
  // every downstream step (Sales Invoice, Proforma, GST compliance) with
  // nothing to work from. Hard-blocked here, the one real chokepoint every
  // offer funnels through before a Sales Order exists, rather than at Add
  // Client (which has no idea yet whether this client will ever be billed).
  const confirmClient = db.prepare('SELECT * FROM clients WHERE id = ?').get(full.offer.client_id);
  const hasBillingAddress = !!db.prepare(`
    SELECT 1 FROM client_addresses
    WHERE client_id = ? AND address_type = 'Billing'
      AND TRIM(COALESCE(line1, '')) != '' AND TRIM(COALESCE(state, '')) != '' AND TRIM(COALESCE(state_code, '')) != ''
  `).get(confirmClient.id);
  const missingBillingDetails = [];
  if (!hasBillingAddress) missingBillingDetails.push('a Billing address (Line 1, State, and State Code)');
  if (!confirmClient.gstin || !String(confirmClient.gstin).trim()) missingBillingDetails.push('GSTIN');
  if (missingBillingDetails.length) {
    // Structured alongside the human-readable message (2026-10-15) so the
    // Offer Builder can open an inline fix-it popup on the same client
    // right here, instead of just telling the user to go find Clients ->
    // Edit -> Bill-to/Ship-to Addresses themselves.
    return res.status(400).json({
      error: `Cannot confirm this order - ${confirmClient.name} is missing ${missingBillingDetails.join(' and ')}. Add it under Sales & Marketing → Clients → Edit → Bill-to/Ship-to Addresses (and GSTIN), then try again.`,
      missing_billing: true,
      client: confirmClient,
    });
  }
  // A Spares offer priced only on its Annexure tab: those priced rows ARE what is being ordered (owner rule, 2027-01-02).
  const annexureLines = full.offer.offer_format === 'Spares' && !full.items.length
    ? full.annexures.filter(a => Number(a.rate) > 0).map(a => ({ ...a, orderQty: sparesComparison.annexureQty(a.qty) }))
    : [];
  const orderValue = full.items.reduce((a, b) => a + Number(b.total_price || 0), 0) + annexureLines.reduce((a, r) => a + r.orderQty * Number(r.rate), 0);

  const tx = db.transaction(() => {
    const orderNo = 'SO-' + Date.now();
    const soInfo = db.prepare(`
      INSERT INTO sales_orders (order_no, client_id, description, order_value, created_by,
        promised_delivery_date, ld_percentage, ld_cap_percentage, ld_trigger_notes,
        abg_required, abg_percentage, abg_amount, abg_validity_days,
        pbg_required, pbg_percentage, pbg_amount, pbg_validity_days, bg_terms_notes, order_type)
      VALUES (?,?,?,?,?, ?,?,?,?, ?,?,?,?, ?,?,?,?,?, ?)
    `).run(orderNo, full.offer.client_id, full.offer.subject, orderValue, req.user.id,
      full.offer.promised_delivery_date, full.offer.ld_percentage, full.offer.ld_cap_percentage, full.offer.ld_trigger_notes,
      full.offer.abg_required, full.offer.abg_percentage, full.offer.abg_amount, full.offer.abg_validity_days,
      full.offer.pbg_required, full.offer.pbg_percentage, full.offer.pbg_amount, full.offer.pbg_validity_days, full.offer.bg_terms_notes,
      full.offer.offer_format === 'Spares' ? 'Spares' : 'Standard');
    const salesOrderId = soInfo.lastInsertRowid;

    // Copy the offer's line items across so the order has real dispatchable
    // lines from day one (FG Dispatch/Sale Rejection MRN need these - see
    // routes/sales.js) - offer_items has no GST rate field, so each line
    // defaults to the company's standard rate; Sales can correct any line
    // afterwards via the Sales Order's own item editor. `value` carries
    // through as `it.total_price`, which is already discount-adjusted
    // (2026-10-15's Unit/Discount Amount fields) - GST applied downstream
    // against this value is already computed on the post-discount taxable
    // figure with no extra math needed here.
    //
    // `rate` is the per-unit price AFTER the line's own discount_amount,
    // not offer_items.unit_price itself (2026-11-23 fix) - previously this
    // stored the raw pre-discount unit_price while `value`/total_price was
    // already discount-adjusted, so rate*qty != value for any discounted
    // line. That silent mismatch was invisible on the Sales Order's own
    // total (summed from `value`), but the Proforma Invoice's "Order Line
    // Items" screen bills off qty*rate, so a ticked discounted line
    // silently re-added the discount back into the invoiced amount.
    // Computing rate as total_price/qty keeps qty*rate == value exactly
    // (same identity a plain, never-discounted line already had, since
    // total_price was just qty*unit_price with discount_amount=0 then).
    if (full.items.length) {
      // source_offer_item_id links this copy back to the offer_items row it
      // came from, so routes/sales.js's loadAnnexureData() can still show
      // the offer's own section_title/image_path on the Annexure while
      // reading quantity/description/unit live off this row - the fix for
      // an Annexure not picking up a later quantity edit made via the Sales
      // Order's own Items panel (see the sales_order_items.source_offer_item_id
      // column comment in db/index.js for the full root cause).
      const insertSoItem = db.prepare(`
        INSERT INTO sales_order_items (sales_order_id, description, quantity, unit, rate, value, gst_rate, sort_order, source_offer_item_id)
        VALUES (?,?,?,?,?,?,18,?,?)
      `);
      full.items.forEach(it => {
        const qty = Number(it.qty) || 1;
        const totalPrice = Number(it.total_price) || 0;
        const discountedRate = qty ? totalPrice / qty : (Number(it.unit_price) || 0);
        insertSoItem.run(
          salesOrderId, it.description || it.section_title || it.item_code || 'Item',
          qty, it.unit || 'Nos', discountedRate, totalPrice, it.sort_order || 0, it.id
        );
      });
    }

    const insertAnnexureLine = db.prepare(`
      INSERT INTO sales_order_items (sales_order_id, description, hsn_code, item_code, quantity, unit, rate, value, gst_rate, sort_order, unit_price, source_annexure_id)
      VALUES (?,?,?,?,?,?,?,?,18,?,?,?)
    `);
    annexureLines.forEach((r, i) => insertAnnexureLine.run(salesOrderId, r.description || r.item_code || 'Item', r.hsn_code || null, r.item_code || null,
      r.orderQty, r.unit || 'Nos', Number(r.rate), r.orderQty * Number(r.rate), i, Number(r.rate), r.id));

    // The order gets its own editable copy of the offer's content (header, tech specs, bought-out, annexure grid, line extras).
    copyOfferContentToOrder(db, full.offer.id, salesOrderId);

    const projCode = 'PRJ-' + Date.now();
    const projInfo = db.prepare(`
      INSERT INTO projects (project_code, sales_order_id, title, pm_id, start_date)
      VALUES (?,?,?,?, date('now'))
    `).run(projCode, salesOrderId, full.offer.subject || full.client.name, req.user.id);
    const projectId = projInfo.lastInsertRowid;

    createJobCardsForProject(db, projectId);

    // Round 40: lock the offer against further edits/forks the moment it
    // becomes a real Sales Order - gated by an admin-editable, reversible
    // setting rather than hardcoded on, so a site that needs the old
    // "conversion never locks" behavior can flip it off instantly.
    const governance = getOfferGovernanceSettings();
    const lockIt = governance.lock_on_so_conversion;
    db.prepare(`
      UPDATE offers SET status = 'Won', sales_order_id = ?, locked = ?, locked_at = ?, locked_reason = ?, updated_at = (datetime('now','localtime'))
      WHERE id = ?
    `).run(salesOrderId, lockIt ? 1 : 0, lockIt ? localDateTimeStr() : null,
      lockIt ? ('Converted to Sales Order ' + orderNo) : null, full.offer.id);

    return { salesOrderId, orderNo, projectId, projCode };
  });

  const result = tx();

  // Generate the internal execution annexure (technical content only, no
  // pricing) and attach it to the new sales order. Failure here shouldn't
  // block the order from being created - it can be regenerated on demand.
  try {
    const salesOrder = db.prepare('SELECT * FROM sales_orders WHERE id = ?').get(result.salesOrderId);
    const annex = await generateAnnexureDocx({
      salesOrder, client: full.client, offer: full.offer,
      items: full.items, techSpecs: full.techSpecs, boughtOut: full.boughtOut, annexures: full.annexures,
      company: getCompanySettings(),
    });
    db.prepare('UPDATE sales_orders SET annexure_path = ? WHERE id = ?').run(annex.relativePath, result.salesOrderId);
    result.annexureFile = annex.fileName;
  } catch (e) {
    console.error('Annexure generation failed:', e);
    result.annexureError = e.message;
  }

  res.json(result);
});

// Emergency escape hatch for a locked offer (e.g. a conversion recorded in
// error) - Admin-only, and requires a reason so the audit_log entry it
// writes actually explains why. Unlike lock_on_so_conversion above, this
// reverses a SPECIFIC offer's lock, not the policy that sets it.
router.post('/:id/unlock', requireRole('Admin'), (req, res) => {
  const existing = db.prepare('SELECT * FROM offers WHERE id = ?').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Not found' });
  if (!existing.locked) return res.status(400).json({ error: 'This offer is not locked.' });
  const reason = String((req.body && req.body.reason) || '').trim();
  if (!reason) return res.status(400).json({ error: 'Enter a reason for unlocking this offer.' });
  db.prepare(`UPDATE offers SET locked = 0, locked_at = NULL, locked_reason = NULL, updated_at = (datetime('now','localtime')) WHERE id = ?`).run(existing.id);
  db.prepare(`INSERT INTO audit_log (user_id, action, entity_type, entity_id, details) VALUES (?,?,?,?,?)`)
    .run(req.user.id, 'offer_unlock', 'offer', existing.id, reason);
  res.json({ ok: true });
});

// Admin-only ownership transfer (2026-12-12): visibility keys off the family root's created_by, so the root and every
// revision move together. A locked (converted) offer is refused - its triggers block the update; unlock it first.
router.post('/:id/transfer-owner', requireRole('Admin'), (req, res) => {
  const offer = db.prepare('SELECT * FROM offers WHERE id = ?').get(req.params.id);
  if (!offer) return res.status(404).json({ error: 'Not found' });
  if (offer.is_template) return res.status(400).json({ error: 'A Standard Template has no owner to transfer.' });
  const reason = String((req.body && req.body.reason) || '').trim();
  if (!reason) return res.status(400).json({ error: 'Enter a reason for the transfer.' });
  const newOwner = db.prepare('SELECT id, full_name, is_active FROM users WHERE id = ?').get(Number(req.body && req.body.new_owner_id) || 0);
  if (!newOwner || !newOwner.is_active) return res.status(400).json({ error: 'Pick an active user as the new owner.' });
  const rootId = offer.parent_offer_id || offer.id;
  const family = db.prepare('SELECT id, locked FROM offers WHERE id = ? OR parent_offer_id = ?').all(rootId, rootId);
  if (family.some(f => f.locked)) return res.status(400).json({ error: 'This offer family has a locked (converted to Sales Order) version. Unlock it first, then transfer.' });
  const oldId = offerRootCreatorId(offer);
  if (oldId === newOwner.id) return res.status(400).json({ error: 'That user already owns this offer.' });
  const oldOwner = oldId ? db.prepare('SELECT full_name FROM users WHERE id = ?').get(oldId) : null;
  let leadMoved = false;
  db.transaction(() => {
    db.prepare(`UPDATE offers SET created_by = ?, updated_at = (datetime('now','localtime')) WHERE id = ? OR parent_offer_id = ?`).run(newOwner.id, rootId, rootId);
    const root = db.prepare('SELECT lead_id FROM offers WHERE id = ?').get(rootId);
    if (req.body.reassign_lead && root && root.lead_id) {
      leadMoved = db.prepare('UPDATE leads SET owner_id = ? WHERE id = ? AND owner_id IS ?').run(newOwner.id, root.lead_id, oldId).changes > 0;
    }
    db.prepare('INSERT INTO audit_log (user_id, action, entity_type, entity_id, details) VALUES (?,?,?,?,?)')
      .run(req.user.id, 'offer_owner_transferred', 'offer', rootId,
        `${oldOwner ? oldOwner.full_name : 'none'} (#${oldId}) -> ${newOwner.full_name} (#${newOwner.id}); ${family.length} version(s)${leadMoved ? '; linked lead reassigned' : ''}; reason: ${reason}`);
  })();
  res.json({ ok: true, owner_id: newOwner.id, owner_name: newOwner.full_name, lead_reassigned: leadMoved });
});

// Admin-only permanent delete, for cleaning up an offer that never went
// anywhere (a mistaken Draft/Sent/Lost quote) rather than leaving it in the
// list forever. Two safety gates, both hard blocks (no override):
//   - locked (converted to a Sales Order) - that's real downstream data,
//     not this route's job; unlock via the escape hatch above first if it
//     genuinely needs undoing.
//   - has a later revision built on it (another offer's parent_offer_id
//     points here) - deleting it would orphan that revision's FK. Only a
//     leaf version (or a standalone single-version offer) can go.
router.delete('/:id', requireRole('Admin'), (req, res) => {
  const existing = db.prepare('SELECT * FROM offers WHERE id = ?').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Not found' });
  if (existing.locked) {
    return res.status(400).json({ error: 'This offer is locked (converted to a Sales Order) and cannot be deleted. Unlock it first if this conversion genuinely needs undoing.' });
  }
  const childCount = db.prepare('SELECT COUNT(*) as n FROM offers WHERE parent_offer_id = ?').get(existing.id).n;
  if (childCount > 0) {
    return res.status(400).json({ error: 'This offer has a later revision built on it and cannot be deleted directly - delete the newest version first, then work backwards.' });
  }
  // An Admin unlock lifts the lock, not the conversion: the Sales Order still came from this offer.
  const order = db.prepare(`
    SELECT order_no FROM sales_orders WHERE id = ?
    UNION SELECT so.order_no FROM sales_orders so JOIN sales_order_items soi ON soi.sales_order_id = so.id
      JOIN offer_items oi ON oi.id = soi.source_offer_item_id WHERE oi.offer_id = ?
  `).get(existing.sales_order_id, existing.id);
  if (order) {
    return res.status(400).json({ error: `This offer was converted to Sales Order ${order.order_no} and cannot be deleted while that order exists.` });
  }
  const tx = db.transaction(() => {
    // A pending/reviewed Section Title suggestion (see maybeSuggestNewSectionTitle
    // above) references the offer/item it came from - the suggestion itself is
    // just a review-queue record, not something worth blocking an offer delete
    // over, so it goes with the offer rather than orphaning the FK.
    db.prepare('DELETE FROM section_title_suggestions WHERE offer_id = ? OR offer_item_id IN (SELECT id FROM offer_items WHERE offer_id = ?)').run(existing.id, existing.id);
    // every table with a foreign key to offers.id belongs in this list
    ['offer_emails', 'offer_items', 'offer_tech_specs', 'offer_bought_out_items', 'offer_terms', 'offer_annexures', 'offer_equipment_references']
      .forEach(t => db.prepare(`DELETE FROM ${t} WHERE offer_id = ?`).run(existing.id));
    // no foreign keys on these, and an offer id can be reused: nothing may carry over to a later offer (uploaded files stay)
    db.prepare("DELETE FROM attachments WHERE entity_type = 'offer' AND entity_id = ?").run(existing.id);
    db.prepare("DELETE FROM workdrive_sync_queue WHERE job_type = 'offer' AND entity_id = ? AND status = 'Pending'").run(existing.id);
    db.prepare("DELETE FROM workdrive_synced_files WHERE job_type = 'offer' AND entity_id = ?").run(existing.id);
    db.prepare('DELETE FROM offers WHERE id = ?').run(existing.id);
  });
  tx();
  res.json({ ok: true });
});

// ===================== Spares Price Comparison (2026-11-01) =====================
// Finance's "what did we quote vs. what did they actually order" review
// against a new spares RFQ - see lib/sparesComparison.js for the matching
// logic (Spares Library id where available, a normalized-description
// fallback otherwise, flagged `approximate` either way it's used).
// The ordered side of the comparison is read from Sales Order lines, so it follows so.view_amounts (offered prices stay visible).
router.use('/spares-comparison', soAmountMask([], SPARES_ORDERED_KEYS));
router.get('/spares-comparison/customer/:clientId', offerPerm(), (req, res) => {
  res.json(sparesComparison.perCustomer(req.params.clientId));
});
router.get('/spares-comparison/trend', offerPerm(), (req, res) => {
  const period = req.query.period === 'year' ? 'year' : 'quarter';
  res.json(sparesComparison.trend(period));
});
router.get('/spares-comparison/audit', requireRole('Admin'), (req, res) => res.json(sparesComparison.damaged()));
router.get('/spares-comparison/search', offerPerm(), (req, res) => {
  res.json(sparesComparison.searchBySpare(req.query.q || ''));
});

module.exports = router;
module.exports.getFullOffer = getFullOffer;
module.exports.renderOfferPdf = renderOfferPdf;
