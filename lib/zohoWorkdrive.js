// Minimal Zoho WorkDrive integration for backup uploads: refresh an OAuth
// access token from a long-lived refresh token (the standard server-side
// "Self Client" OAuth flow - see README's "Backups & migration" section for
// exactly how to obtain one, since that requires a human to walk through
// Zoho's API Console and can't be done from here), then upload one file via
// WorkDrive's REST API. Used by lib/backup.js as an optional additional
// offsite copy alongside the existing email option - skips gracefully
// (never throws) when unconfigured, exactly like lib/mailer.js's sendMail
// does when SMTP isn't set up.
const fs = require('fs');
const path = require('path');
const { getWorkdriveSettings } = require('./settings');
const workdrive = require('./workdrive');

function getConfig() {
  return {
    clientId: process.env.ZOHO_WORKDRIVE_CLIENT_ID || '',
    clientSecret: process.env.ZOHO_WORKDRIVE_CLIENT_SECRET || '',
    refreshToken: process.env.ZOHO_WORKDRIVE_REFRESH_TOKEN || '',
    folderId: process.env.ZOHO_WORKDRIVE_FOLDER_ID || '',
    // Zoho's data-center domain suffix - an account created on the India
    // data center (the default for an Indian company signup) uses zoho.in,
    // a US one uses zoho.com, etc. Get this wrong and every call 404s/400s.
    dc: process.env.ZOHO_WORKDRIVE_DC || 'in',
  };
}
function isConfigured(cfg) {
  return !!(cfg.clientId && cfg.clientSecret && cfg.refreshToken && cfg.folderId);
}

// Test-only escape hatches so the real HTTP request/response handling below
// can be exercised against a local mock server, without touching Zoho's
// actual API or adding a mocking library - never set these in production.
function tokenUrl(cfg) {
  return process.env.ZOHO_WORKDRIVE_TOKEN_URL_OVERRIDE || `https://accounts.zoho.${cfg.dc}/oauth/v2/token`;
}
function uploadUrl(cfg) {
  return process.env.ZOHO_WORKDRIVE_UPLOAD_URL_OVERRIDE || `https://www.zohoapis.${cfg.dc}/workdrive/api/v1/upload`;
}

async function getAccessToken(cfg) {
  const params = new URLSearchParams({
    refresh_token: cfg.refreshToken, client_id: cfg.clientId, client_secret: cfg.clientSecret,
    grant_type: 'refresh_token',
  });
  const resp = await fetch(tokenUrl(cfg), { method: 'POST', body: params });
  const json = await resp.json().catch(() => ({}));
  if (!resp.ok || !json.access_token) {
    throw new Error(`Zoho token refresh failed (HTTP ${resp.status}): ${json.error || JSON.stringify(json).slice(0, 300)}`);
  }
  return json.access_token;
}

// Which credentials a backup would use: all four .env keys win; otherwise the connection made in
// Company Settings -> Zoho WorkDrive plus its Backup Folder ID (independent of the document-sync Enabled toggle).
const ENV_SOURCE = '.env';
const APP_SOURCE = 'Company Settings';
function backupSource() {
  if (isConfigured(getConfig())) return ENV_SOURCE;
  const c = getWorkdriveSettings();
  return c.client_id && c.client_secret && c.refresh_token && c.backup_folder_id ? APP_SOURCE : null;
}

async function uploadWithEnv(filePath) {
  const cfg = getConfig();
  const accessToken = await getAccessToken(cfg);
  const fileBuffer = fs.readFileSync(filePath);
  const form = new FormData();
  form.append('parent_id', cfg.folderId);
  form.append('override-name-exist', 'true');
  form.append('content', new Blob([fileBuffer]), path.basename(filePath));
  const resp = await fetch(uploadUrl(cfg), {
    method: 'POST',
    headers: { Authorization: `Zoho-oauthtoken ${accessToken}` },
    body: form,
  });
  const json = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new Error(`Zoho upload failed (HTTP ${resp.status}): ${JSON.stringify(json).slice(0, 300)}`);
  const entry = Array.isArray(json.data) ? json.data[0] : json.data;
  return entry && (entry.attributes ? (entry.attributes.resource_id || entry.id) : entry.id);
}

// shortcut: the whole file is held in memory and Zoho's simple upload stops at 250MB; bigger
// backups need Zoho's streaming upload. Reading an 850MB one got the live server OOM-killed.
const MAX_UPLOAD_BYTES = 250 * 1024 * 1024;

// Uploads one file to the backup folder. Returns { uploaded: true, fileId, source } or
// { uploaded: false, reason, source }. Never throws - callers should always get a usable
// result, not a crash, same convention as lib/mailer.js's sendMail.
async function uploadFile(filePath) {
  const source = backupSource();
  if (!source) {
    return { uploaded: false, source, reason: 'Zoho WorkDrive is not configured: connect it in Company Settings > Zoho WorkDrive and set a Backup Folder ID (or set all four ZOHO_WORKDRIVE_* keys in .env).' };
  }
  try {
    const { size } = fs.statSync(filePath);
    if (size > MAX_UPLOAD_BYTES) {
      return { uploaded: false, source, reason: `Backup is ${(size / 1024 / 1024).toFixed(0)}MB, over the ${MAX_UPLOAD_BYTES / 1024 / 1024}MB upload limit - not sent to WorkDrive, kept on the server.` };
    }
    const cfg = getWorkdriveSettings();
    const fileId = source === ENV_SOURCE
      ? await uploadWithEnv(filePath)
      : await workdrive.uploadBuffer(cfg, cfg.backup_folder_id, path.basename(filePath), fs.readFileSync(filePath), 10 * 60 * 1000);
    return { uploaded: true, source, fileId: fileId || null };
  } catch (e) {
    // fetch hides the useful part (DNS, refused, ...) in e.cause
    return { uploaded: false, source, reason: e.message + (e.cause ? ` (${e.cause.code || e.cause.message})` : '') };
  }
}

module.exports = { uploadFile, isConfigured, getConfig, backupSource };
