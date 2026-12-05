const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { db } = require('../db');
const { authRequired, requireRole } = require('../middleware/auth');
const { runBackup, listBackupRuns, getBackupRun, offsiteStatus } = require('../lib/backup');
const { getUploadsDir } = require('../lib/paths');
const { localDateStr } = require('../lib/dateUtil');
const router = express.Router();

// All attachments as one .tar.gz, streamed straight to the browser: nothing is written on the server.
// A plain browser download cannot send the login header, so an Admin first gets a one-time link.
const links = new Map();
router.get('/attachments/download', (req, res) => {
  const expires = links.get(String(req.query.t || ''));
  links.delete(String(req.query.t || ''));
  if (!expires || expires < Date.now()) return res.status(403).json({ error: 'This download link has expired. Click Download again.' });
  const dir = path.resolve(getUploadsDir());
  const tar = spawn('tar', ['-czf', '-', path.basename(dir)], { cwd: path.dirname(dir), stdio: ['ignore', 'pipe', 'ignore'] });
  res.setHeader('Content-Type', 'application/gzip');
  res.setHeader('Content-Disposition', `attachment; filename="erp-attachments-${localDateStr()}.tar.gz"`);
  tar.on('error', (e) => { console.error('[backup] attachment download failed:', e.message); res.removeHeader('Content-Disposition'); res.status(500).json({ error: 'tar is not available on this server.' }); });
  tar.stdout.pipe(res, { end: false });
  // exit 1 = a file changed while being read; anything higher means a broken archive, so cut the connection
  tar.on('close', (code) => { if (code === 0 || code === 1) res.end(); else if (code > 1) res.destroy(); });
  res.on('close', () => tar.kill());
});

router.use(authRequired);
router.use(requireRole('Admin'));

router.post('/attachments/link', (req, res) => {
  const t = crypto.randomBytes(24).toString('hex');
  links.set(t, Date.now() + 60 * 1000);
  res.json({ url: '/api/backups/attachments/download?t=' + t });
});
router.get('/offsite', (req, res) => res.json(offsiteStatus()));

router.get('/', (req, res) => {
  res.json(listBackupRuns(50));
});

router.post('/run', async (req, res) => {
  const result = await runBackup({ triggerType: 'Manual', triggeredBy: req.user.id });
  if (!result.ok) return res.status(500).json({ error: result.error });
  res.json(result);
});

router.get('/:id/download', (req, res) => {
  const run = getBackupRun(req.params.id);
  if (!run) return res.status(404).json({ error: 'Not found' });
  if (!run.artifact_path || !fs.existsSync(run.artifact_path)) {
    return res.status(410).json({ error: 'This backup has been purged by retention cleanup and is no longer on disk - the log entry is kept for the audit trail, but the file itself is gone.' });
  }
  if (!run.is_archive) {
    return res.status(400).json({ error: 'This backup is an uncompressed folder (tar was unavailable when it ran), not a single downloadable file - copy it directly from the server\'s backup directory instead.' });
  }
  res.download(run.artifact_path, path.basename(run.artifact_path));
});

router.delete('/:id', (req, res) => {
  const run = getBackupRun(req.params.id);
  if (!run) return res.status(404).json({ error: 'Not found' });
  if (run.artifact_path && fs.existsSync(run.artifact_path)) {
    fs.rmSync(run.artifact_path, { recursive: true, force: true });
  }
  db.prepare('DELETE FROM backup_runs WHERE id = ?').run(run.id);
  res.json({ ok: true });
});

module.exports = router;
