// Off-site copies in Zoho WorkDrive for lib/backup.js: the database archive, pruning of old ones, and an
// incremental copy of every uploaded attachment under <backup folder>/attachments/. Nothing here throws to
// the caller, and files are streamed from disk rather than loaded into memory.
const fs = require('fs');
const path = require('path');
const { db } = require('../db');
const { getSetting, setSetting, getWorkdriveSettings } = require('./settings');
const workdrive = require('./workdrive');
const { localDateTimeStr } = require('./dateUtil');

function getConfig() {
  return {
    clientId: process.env.ZOHO_WORKDRIVE_CLIENT_ID || '',
    clientSecret: process.env.ZOHO_WORKDRIVE_CLIENT_SECRET || '',
    refreshToken: process.env.ZOHO_WORKDRIVE_REFRESH_TOKEN || '',
    folderId: process.env.ZOHO_WORKDRIVE_FOLDER_ID || '',
    // data-center suffix: com, in, eu, com.au ... If unset the code assumes in.
    dc: process.env.ZOHO_WORKDRIVE_DC || 'in',
  };
}
function isConfigured(cfg) {
  return !!(cfg.clientId && cfg.clientSecret && cfg.refreshToken && cfg.folderId);
}

// Which credentials a backup uses: all four .env keys win; otherwise the connection made in
// Company Settings -> Zoho WorkDrive plus its Backup Folder ID (independent of the document-sync Enabled toggle).
const ENV_SOURCE = '.env';
const APP_SOURCE = 'Company Settings';
function target() {
  const env = getConfig();
  if (isConfigured(env)) {
    const dc = env.dc === 'ca' ? 'zohocloud.ca' : env.dc.startsWith('zoho') ? env.dc : 'zoho.' + env.dc;
    return { source: ENV_SOURCE, folderId: env.folderId, cfg: { dc, client_id: env.clientId, client_secret: env.clientSecret, refresh_token: env.refreshToken } };
  }
  const c = getWorkdriveSettings();
  return c.client_id && c.client_secret && c.refresh_token && c.backup_folder_id ? { source: APP_SOURCE, folderId: c.backup_folder_id, cfg: c } : null;
}
const backupSource = () => { const t = target(); return t ? t.source : null; };

const NOT_CONFIGURED = 'Zoho WorkDrive is not configured: connect it in Company Settings > Zoho WorkDrive and set a Backup Folder ID (or set all four ZOHO_WORKDRIVE_* keys in .env).';
// fetch hides the useful part (DNS, refused, ...) in e.cause
const why = (e) => e.message + (e.cause ? ` (${e.cause.code || e.cause.message})` : '');

// Returns { uploaded: true, fileId, source } or { uploaded: false, reason, source }.
async function uploadFile(filePath) {
  const t = target();
  if (!t) return { uploaded: false, source: null, reason: NOT_CONFIGURED };
  try {
    const fileId = await workdrive.uploadFile(t.cfg, t.folderId, path.basename(filePath), filePath);
    return { uploaded: true, source: t.source, fileId: fileId || null };
  } catch (e) { return { uploaded: false, source: t.source, reason: why(e) }; }
}

// Moves the files in the backup folder that pickExpired(names) returns to Zoho Trash.
async function pruneRemote(pickExpired) {
  const t = target();
  if (!t) return { trashed: 0, error: NOT_CONFIGURED };
  let trashed = 0;
  try {
    const files = await workdrive.listFiles(t.cfg, t.folderId);
    const expired = new Set(pickExpired(files.map(f => f.name)));
    for (const f of files.filter(x => expired.has(x.name))) { await workdrive.trashFile(t.cfg, f.id); trashed++; }
    return { trashed, error: null };
  } catch (e) { return { trashed, error: why(e) }; }
}

// ---- Attachments: only new or changed files, one at a time ----
const STATE_KEY = 'backup_attachments_state';
const getAttachmentState = () => getSetting(STATE_KEY, null);
const paceMs = () => (process.env.WORKDRIVE_PACE_MS !== undefined ? Number(process.env.WORKDRIVE_PACE_MS) : 2000);
const MAX_FAILURES_IN_A_ROW = 5; // Zoho down or disconnected: stop, the next run picks up where this one left off

async function listLocal(root, rel = '', out = []) {
  let entries;
  try { entries = await fs.promises.readdir(path.join(root, rel), { withFileTypes: true }); } catch (e) {
    if (!rel) throw e;
    console.error('[backup] could not read uploads folder', rel, e.message);
    return out;
  }
  for (const e of entries) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) await listLocal(root, r, out);
    else if (e.isFile()) out.push(r);
  }
  return out;
}

let syncing = null;
function syncAttachments(uploadsDir) {
  const t = target();
  if (!t) return null;
  if (!syncing) syncing = runAttachmentSync(t, uploadsDir).finally(() => { syncing = null; });
  return syncing;
}

async function runAttachmentSync(t, uploadsDir) {
  const state = { running: true, source: t.source, started_at: localDateTimeStr(), finished_at: null, total: 0, pending: 0, uploaded: 0, failed: 0, error: null };
  const save = () => setSetting(STATE_KEY, state);
  try {
    save();
    // tracked against the attachments folder itself: if it is deleted in Zoho and re-created, everything is sent again
    const rootId = await workdrive.childFolder(t.cfg, t.folderId, 'attachments');
    const known = new Map(db.prepare('SELECT * FROM backup_uploaded_files WHERE folder_id = ?').all(rootId).map(r => [r.rel_path, r]));
    const pending = [];
    for (const rel of await listLocal(uploadsDir)) {
      let st;
      try { st = await fs.promises.stat(path.join(uploadsDir, rel)); } catch (e) { continue; }
      if (!st.size) continue; // Zoho refuses empty files
      state.total++;
      const k = known.get(rel), mtime = Math.floor(st.mtimeMs);
      if (!k || k.size !== st.size || k.mtime_ms !== mtime) pending.push({ rel, size: st.size, mtime });
    }
    state.pending = pending.length;
    save();
    const folders = new Map([['', rootId]]);
    const parentOf = (rel) => rel.slice(0, Math.max(0, rel.lastIndexOf('/')));
    const baseOf = (rel) => rel.slice(rel.lastIndexOf('/') + 1);
    const folderFor = async (dir) => {
      if (!folders.has(dir)) folders.set(dir, await workdrive.childFolder(t.cfg, await folderFor(parentOf(dir)), baseOf(dir)));
      return folders.get(dir);
    };
    let inARow = 0;
    for (const [n, f] of pending.entries()) {
      if (n) await new Promise(r => setTimeout(r, paceMs()));
      try {
        await workdrive.uploadFile(t.cfg, await folderFor(parentOf(f.rel)), baseOf(f.rel), path.join(uploadsDir, f.rel));
        db.prepare('INSERT OR REPLACE INTO backup_uploaded_files (folder_id, rel_path, size, mtime_ms, uploaded_at) VALUES (?,?,?,?,?)')
          .run(rootId, f.rel, f.size, f.mtime, localDateTimeStr());
        state.uploaded++; state.pending--; inARow = 0;
      } catch (e) {
        state.failed++; state.error = `${f.rel}: ${why(e)}`;
        console.error('[backup] attachment upload FAILED:', state.error);
        if (++inARow >= MAX_FAILURES_IN_A_ROW) { state.error = `Stopped after ${inARow} failures in a row. Last: ${state.error}`; break; }
      }
      save();
    }
  } catch (e) {
    state.error = why(e);
  }
  state.running = false; state.finished_at = localDateTimeStr();
  save();
  if (state.error) console.error(`[backup] WARNING: attachments are not fully backed up (${state.pending} waiting): ${state.error}`);
  else if (state.uploaded) console.log(`[backup] ${state.uploaded} attachment(s) copied to Zoho WorkDrive.`);
  return state;
}

// a run still marked running at startup died with the previous process
function closeInterruptedSync() {
  const s = getAttachmentState();
  if (s && s.running) setSetting(STATE_KEY, { ...s, running: false, error: 'Interrupted by a server restart; it resumes automatically.' });
}

module.exports = { uploadFile, pruneRemote, syncAttachments, getAttachmentState, closeInterruptedSync, isConfigured, getConfig, backupSource };
