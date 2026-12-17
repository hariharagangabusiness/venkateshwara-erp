// Mandatory proof files (challan return receipt, BG release letter): saved to the generic attachments table.
const fs = require('fs');
const path = require('path');
const { db } = require('../db');
const { compressUploadedImageFile } = require('./imageCompress');

const OK_EXT = new Set(['.pdf', '.jpg', '.jpeg', '.png', '.webp', '.gif']);

function discard(file) { if (file) try { fs.unlinkSync(file.path); } catch (e) { /* already gone */ } }
function hasAttachment(entityType, entityId, documentType) {
  return !!db.prepare('SELECT 1 FROM attachments WHERE entity_type = ? AND entity_id = ? AND document_type = ?').get(entityType, entityId, documentType);
}
function badType(file) { return !OK_EXT.has(path.extname(file.originalname || file.path).toLowerCase()); }
// Call inside the caller's transaction once every validation has passed.
async function prepare(file) {
  const ext = path.extname(file.path).toLowerCase();
  return ext === '.pdf' ? path.basename(file.path) : compressUploadedImageFile(file.path);
}
function insert(file, storedName, entityType, entityId, documentType, userId) {
  return db.prepare('INSERT INTO attachments (entity_type, entity_id, file_path, original_name, uploaded_by, document_type) VALUES (?,?,?,?,?,?)')
    .run(entityType, entityId, '/uploads/attachments/' + storedName, file.originalname, userId, documentType);
}

module.exports = { discard, hasAttachment, badType, prepare, insert };
