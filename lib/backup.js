// Daily backup, in two parts:
//  1. the database: an online snapshot (safe against a live database), gzipped to erp-db-YYYY-MM-DD.sqlite.gz
//     in the backup directory and copied to Zoho WorkDrive when connected;
//  2. uploaded attachments: NOT copied locally. New or changed files go straight to Zoho WorkDrive
//     (lib/zohoWorkdrive.js); Admin > Backups can also stream them all down as one .tar.gz.
// Every database run is logged to backup_runs. Backups are never emailed: they hold salaries, password
// hashes and stored secrets.
//
// Restoring: stop the app, gunzip the backup over erp.db (delete erp.db-wal / erp.db-shm), put the
// attachments back in the uploads directory, start the app.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const sqlite = require('node:sqlite');
const { pipeline } = require('stream/promises');
const { localDateStr } = require('./dateUtil');
const { db, dataDir } = require('../db');
const { getUploadsDir } = require('./paths');
const zohoWorkdrive = require('./zohoWorkdrive');

const MONTHLY_SNAPSHOTS = 12;
const BACKUP_NAME = /^erp-db-(\d{4}-\d{2}-\d{2})(-\d{6})?\.sqlite\.gz$/;
const STAGING_PREFIX = '.staging-';

function getBackupDir() {
  const dir = process.env.BACKUP_DIR || path.join(dataDir, 'backups');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function getRetentionDays() {
  const n = Number(process.env.BACKUP_RETENTION_DAYS);
  return Number.isFinite(n) && n > 0 ? n : 14;
}

// The database backups to delete: keeps the newest, everything from the last `days` days, and the first
// backup of each of the last 12 months. Names that are not database backups are never returned.
function expiredBackups(names, today = localDateStr(), days = getRetentionDays()) {
  const list = names.map(n => ({ n, m: BACKUP_NAME.exec(n) })).filter(x => x.m)
    .map(x => ({ n: x.n, date: x.m[1], key: x.m[1] + (x.m[2] || '') })).sort((a, b) => a.key.localeCompare(b.key));
  const [y, mo, d] = today.split('-').map(Number);
  const cutoff = localDateStr(new Date(y, mo - 1, d - (days - 1)));
  const monthNo = (s) => Number(s.slice(0, 4)) * 12 + Number(s.slice(5, 7));
  const seen = new Set();
  return list.filter((b, i) => {
    const firstOfMonth = !seen.has(b.date.slice(0, 7));
    seen.add(b.date.slice(0, 7));
    return !(i === list.length - 1 || b.date >= cutoff || (firstOfMonth && monthNo(today) - monthNo(b.date) < MONTHLY_SNAPSHOTS));
  }).map(b => b.n);
}

function archiveName(triggerType, d) {
  const p = n => String(n).padStart(2, '0');
  const time = triggerType === 'Scheduled' ? '' : `-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  return `erp-db-${localDateStr(d)}${time}.sqlite.gz`;
}

// Abort before writing anything if the disk could not hold the snapshot and its compressed copy.
function assertFreeSpace(dir) {
  const dbPath = path.join(dataDir, 'erp.db');
  const size = [dbPath, dbPath + '-wal'].reduce((t, p) => t + (fs.existsSync(p) ? fs.statSync(p).size : 0), 0);
  const s = fs.statfsSync(dir);
  const free = s.bavail * s.bsize;
  const mb = (n) => (n / 1048576).toFixed(0) + 'MB';
  if (free < 2 * size) throw new Error(`Not enough free disk space for a backup: ${mb(free)} free, ${mb(2 * size)} needed.`);
}

async function snapshotDatabase(dest) {
  if (sqlite.backup) await sqlite.backup(db.raw, dest); // Node 22.16+ / 23.8+
  else db.exec(`VACUUM INTO '${dest.replace(/'/g, "''")}'`);
}

// A run still marked Running at startup died with the previous process.
db.prepare(`UPDATE backup_runs SET status='Failed', error_message='Interrupted by a server restart.' WHERE status='Running'`).run();
zohoWorkdrive.closeInterruptedSync();
// a killed process never reaches its finally block
for (const name of fs.readdirSync(getBackupDir())) if (name.startsWith(STAGING_PREFIX)) fs.rmSync(path.join(getBackupDir(), name), { recursive: true, force: true });

function insertRun(triggerType, triggeredBy) {
  const info = db.prepare(`INSERT INTO backup_runs (trigger_type, triggered_by, status) VALUES (?,?,'Running')`)
    .run(triggerType, triggeredBy || null);
  return info.lastInsertRowid;
}
function finishRun(id, fields) {
  const cols = Object.keys(fields);
  const sets = cols.map(c => `${c}=?`).join(',');
  db.prepare(`UPDATE backup_runs SET finished_at=(datetime('now','localtime')), ${sets} WHERE id=?`).run(...cols.map(c => fields[c]), id);
}

// Database backups follow expiredBackups(); anything else in the folder (older full .tar.gz backups,
// inventory-import snapshots) still ages out after the retention window. backup_runs rows are kept.
function purgeOldBackups() {
  const backupDir = getBackupDir();
  const cutoff = Date.now() - getRetentionDays() * 86400000;
  let names;
  try { names = fs.readdirSync(backupDir); } catch (e) { return; }
  const expired = new Set(expiredBackups(names));
  names.forEach(name => {
    const full = path.join(backupDir, name);
    try {
      if (BACKUP_NAME.test(name) ? !expired.has(name) : fs.statSync(full).mtimeMs >= cutoff) return;
      fs.rmSync(full, { recursive: true, force: true });
    } catch (e) {}
  });
}

// Starts the attachment copy in the background (the first one can take hours). False when not connected.
function startAttachmentSync() {
  const run = zohoWorkdrive.syncAttachments(getUploadsDir());
  if (run) run.catch(e => console.error('[backup] attachment sync failed:', e.message));
  return !!run;
}

let running = false; // a second click must not start a parallel run
async function runBackup(opts) {
  if (running) return { ok: false, error: 'A backup is already running - check again in a few minutes.' };
  running = true;
  try { return await doBackup(opts); } finally { running = false; }
}

async function doBackup({ triggerType, triggeredBy } = {}) {
  const type = triggerType || 'Manual';
  const runId = insertRun(type, triggeredBy);
  let staging = null;
  try {
    const backupDir = getBackupDir();
    assertFreeSpace(backupDir);
    const name = archiveName(type, new Date());
    staging = fs.mkdtempSync(path.join(backupDir, STAGING_PREFIX));
    const snapshot = path.join(staging, 'erp.db');
    await snapshotDatabase(snapshot);
    const dbSize = fs.statSync(snapshot).size;
    const packed = path.join(staging, name);
    await pipeline(fs.createReadStream(snapshot), zlib.createGzip(), fs.createWriteStream(packed));
    const artifactPath = path.join(backupDir, name);
    fs.renameSync(packed, artifactPath);
    const totalSize = fs.statSync(artifactPath).size;

    const zoho = await zohoWorkdrive.uploadFile(artifactPath);
    if (zoho.uploaded) {
      console.log(`[backup] database uploaded to Zoho WorkDrive (using ${zoho.source}).`);
      const pruned = await zohoWorkdrive.pruneRemote(expiredBackups); // only ever after a successful new upload
      if (pruned.error) console.error('[backup] could not move old backups to Zoho Trash:', pruned.error);
      else if (pruned.trashed) console.log(`[backup] moved ${pruned.trashed} old backup(s) to Zoho Trash.`);
    } else {
      console.error(`[backup] Zoho WorkDrive upload FAILED${zoho.source ? ` (using ${zoho.source})` : ''}: ${zoho.reason}`);
    }

    finishRun(runId, {
      status: 'Success', artifact_path: artifactPath, is_archive: 1, db_size_bytes: dbSize, total_size_bytes: totalSize,
      zoho_uploaded: zoho.uploaded ? 1 : 0, zoho_file_id: zoho.fileId || null, zoho_error: zoho.uploaded ? null : zoho.reason, zoho_source: zoho.source,
    });
    purgeOldBackups();
    const attachments = startAttachmentSync();
    if (!attachments) console.error('[backup] WARNING: Zoho WorkDrive is not connected - uploaded attachments have NO backup.');
    return { ok: true, id: runId, artifactPath, totalSize, zohoUploaded: zoho.uploaded, zohoError: zoho.uploaded ? null : zoho.reason, zohoSource: zoho.source, attachments };
  } catch (e) {
    console.error('[backup] FAILED:', e.message);
    finishRun(runId, { status: 'Failed', error_message: e.message });
    return { ok: false, id: runId, error: e.message };
  } finally {
    if (staging) fs.rmSync(staging, { recursive: true, force: true });
  }
}

function listBackupRuns(limit) {
  return db.prepare(`
    SELECT b.*, u.full_name as triggered_by_name FROM backup_runs b LEFT JOIN users u ON u.id = b.triggered_by
    ORDER BY b.id DESC LIMIT ?
  `).all(limit || 50);
}
function getBackupRun(id) {
  return db.prepare(`SELECT * FROM backup_runs WHERE id = ?`).get(id);
}
// Has today's backup (any status) already run? Used to skip a redundant
// re-run on every server restart (frequent during active deploys) while
// still guaranteeing a true daily cadence in steady-state production.
function ranToday() {
  const today = localDateStr();
  return !!db.prepare(`SELECT id FROM backup_runs WHERE substr(started_at, 1, 10) = ? AND trigger_type = 'Scheduled'`).get(today);
}

// What the Admin screens show about the off-site copy, including anything currently unprotected.
function offsiteStatus() {
  const source = zohoWorkdrive.backupSource();
  const latest = listBackupRuns(1)[0] || null;
  const attachments = zohoWorkdrive.getAttachmentState();
  const warnings = [];
  if (!source) warnings.push('Zoho WorkDrive is not connected: uploaded attachments have NO backup, and database backups stay on this server only.');
  else {
    if (latest && latest.status !== 'Running' && !latest.zoho_uploaded) warnings.push('The latest database backup did not reach Zoho WorkDrive: ' + (latest.zoho_error || latest.error_message || 'unknown reason'));
    if (attachments && attachments.error) warnings.push(`Attachments are not fully backed up (${attachments.pending} waiting): ${attachments.error}`);
  }
  return { source, latest, attachments, warnings };
}

module.exports = { runBackup, listBackupRuns, getBackupRun, ranToday, getBackupDir, getRetentionDays, purgeOldBackups, expiredBackups, startAttachmentSync, offsiteStatus };
