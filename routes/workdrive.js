const express = require('express');
const { authRequired, requireRole } = require('../middleware/auth');
const { getWorkdriveSettings, setWorkdriveSettings } = require('../lib/settings');
const drive = require('../lib/workdrive');
const sync = require('../lib/workdriveSync');
const { backupSource } = require('../lib/zohoWorkdrive');
const { listBackupRuns } = require('../lib/backup');
const { esc } = require('../lib/pdfHtml');
const router = express.Router();
const MASK = '••••••••';

// Zoho redirects the browser here with no ERP token: protected by the single-use `state` issued to an Admin.
router.get('/callback', async (req, res) => {
  const page = (title, text) => `<!doctype html><meta charset="utf-8"><title>${title}</title><body style="font-family:sans-serif;padding:32px;"><h2>${title}</h2><p>${esc(text)}</p><p><a href="/">Back to the ERP</a></p>`;
  try {
    if (req.query.error) throw new Error('Zoho refused the authorization: ' + req.query.error);
    await drive.completeAuthorization({ code: String(req.query.code || ''), state: String(req.query.state || ''), accountsServer: String(req.query['accounts-server'] || '') });
    res.send(page('Zoho WorkDrive connected', 'Open Company Settings, run Test Connection, then switch sync on.'));
  } catch (e) { res.status(400).send(page('Zoho WorkDrive was not connected', e.message)); }
});

router.use(authRequired, requireRole('Admin'));

// secrets never leave the server
const view = () => {
  const c = getWorkdriveSettings();
  return {
    dc: c.dc, client_id: c.client_id, client_secret: c.client_secret ? MASK : '', root_folder_id: c.root_folder_id, backup_folder_id: c.backup_folder_id, enabled: !!c.enabled,
    backup: { source: backupSource(), latest: listBackupRuns(1)[0] || null },
    connected: !!c.refresh_token, connected_at: c.connected_at || null, data_centers: Object.keys(drive.DATA_CENTERS), callback_path: drive.CALLBACK_PATH,
  };
};
router.get('/', (req, res) => res.json({ ...view(), queue: sync.queueSummary() }));
router.put('/', (req, res) => {
  const cur = getWorkdriveSettings();
  const b = req.body || {};
  const patch = {};
  if (b.dc !== undefined) {
    if (!drive.DATA_CENTERS[b.dc]) return res.status(400).json({ error: 'Unknown data center.' });
    patch.dc = b.dc;
  }
  for (const k of ['client_id', 'root_folder_id', 'backup_folder_id']) if (b[k] !== undefined) patch[k] = String(b[k]).trim();
  if (patch.root_folder_id === '') return res.status(400).json({ error: 'Root Folder ID is required.' });
  if (b.client_secret !== undefined && b.client_secret !== MASK && String(b.client_secret).trim()) patch.client_secret = String(b.client_secret).trim();
  // a refresh token belongs to one app on one data center
  const reconnect = ['dc', 'client_id', 'client_secret'].some(k => patch[k] !== undefined && patch[k] !== cur[k]);
  if (reconnect) Object.assign(patch, { refresh_token: '', connected_at: null });
  if (b.enabled !== undefined) {
    if (b.enabled && (reconnect || !cur.refresh_token)) return res.status(400).json({ error: 'Connect Zoho WorkDrive before switching sync on.' });
    patch.enabled = !!b.enabled;
  }
  if (reconnect) patch.enabled = false;
  setWorkdriveSettings(patch);
  res.json(view());
});
router.post('/authorize', (req, res) => {
  let url;
  try { url = new URL(String(req.body.redirect_uri || '')); } catch (e) { url = null; }
  if (!url || !/^https?:$/.test(url.protocol) || url.pathname !== drive.CALLBACK_PATH || url.search || url.hash) return res.status(400).json({ error: 'Invalid redirect address.' });
  try { res.json({ url: drive.authorizeUrl(url.href) }); } catch (e) { res.status(400).json({ error: e.message }); }
});
router.post('/test', async (req, res) => {
  try { res.json(await drive.testConnection()); } catch (e) { res.status(400).json({ error: e.message }); }
});
router.post('/backfill', (req, res) => {
  const dryRun = !!(req.body && req.body.dry_run);
  if (!dryRun && !drive.isActive()) return res.status(400).json({ error: 'Connect and switch sync on before backfilling.' });
  res.json(sync.backfill(dryRun));
});
router.post('/retry-failed', (req, res) => res.json({ retried: sync.retryFailed() }));

module.exports = router;
