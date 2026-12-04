// Zoho WorkDrive REST API v1 for customer documents: OAuth (server-based app), per-customer folder tree, uploads.
// Separate from lib/zohoWorkdrive.js (the .env-configured backup uploader), which is deliberately untouched.
const crypto = require('crypto');
const { db } = require('../db');
const { getSetting, setSetting, getWorkdriveSettings, setWorkdriveSettings } = require('./settings');

// data center -> Zoho API host suffix (Canada's accounts / API domains differ)
const DATA_CENTERS = {
  'zoho.com': 'zohoapis.com', 'zoho.in': 'zohoapis.in', 'zoho.eu': 'zohoapis.eu', 'zoho.com.au': 'zohoapis.com.au',
  'zoho.jp': 'zohoapis.jp', 'zoho.sa': 'zohoapis.sa', 'zoho.uk': 'zohoapis.uk', 'zohocloud.ca': 'zohoapis.ca',
};
const SCOPE = 'WorkDrive.files.ALL';
const SUBFOLDERS = { offers: '01_Offers', orders: '02_Orders_&_Annexures', invoices: '03_Proforma_&_Invoices', dispatch: '04_Dispatch_&_Challans' };
const CALLBACK_PATH = '/api/settings/workdrive/callback';

// ZOHO_WD_MOCK_URL is a test-only escape hatch pointing every Zoho call at a local mock - never set it in production.
const mock = () => process.env.ZOHO_WD_MOCK_URL;
const dcOf = (cfg) => (DATA_CENTERS[cfg.dc] ? cfg.dc : 'zoho.com');
const accountsBase = (dc) => mock() || `https://accounts.${dc}`;
const apiBase = (cfg) => (mock() || `https://www.${DATA_CENTERS[dcOf(cfg)]}`) + '/workdrive/api/v1';
const folderUrl = (cfg, id) => `https://workdrive.${dcOf(cfg)}/folder/${encodeURIComponent(id)}`;

const isConnected = (cfg) => !!(cfg.client_id && cfg.client_secret && cfg.refresh_token && cfg.root_folder_id);
const isActive = () => { const c = getWorkdriveSettings(); return !!c.enabled && isConnected(c); };

class DriveError extends Error {
  constructor(message, { status, code, transient } = {}) { super(message); this.status = status; this.code = code; this.transient = !!transient; }
}

// ---- OAuth ----
function authorizeUrl(redirectUri) {
  const cfg = getWorkdriveSettings();
  if (!cfg.client_id || !cfg.client_secret) throw new DriveError('Save the Client ID and Client Secret first.', { status: 400 });
  const state = crypto.randomBytes(24).toString('hex');
  setSetting('workdrive_oauth_state', { state, redirect_uri: redirectUri, expires: Date.now() + 10 * 60 * 1000 });
  return `${accountsBase(dcOf(cfg))}/oauth/v2/auth?` + new URLSearchParams({
    response_type: 'code', client_id: cfg.client_id, scope: SCOPE, redirect_uri: redirectUri, access_type: 'offline', prompt: 'consent', state,
  });
}

async function tokenRequest(base, params) {
  let resp, json;
  try {
    resp = await fetch(base + '/oauth/v2/token', { method: 'POST', body: new URLSearchParams(params), signal: AbortSignal.timeout(30000) });
    json = await resp.json().catch(() => ({}));
  } catch (e) { throw new DriveError('Could not reach Zoho Accounts: ' + e.message, { transient: true }); }
  if (!resp.ok || !json.access_token) {
    const why = json.error_description || json.error || `HTTP ${resp.status}`;
    throw new DriveError('Zoho token request failed: ' + why, { status: resp.status, transient: resp.status >= 500 || resp.status === 429 || /too many requests/i.test(why) });
  }
  return json;
}

async function completeAuthorization({ code, state, accountsServer }) {
  const saved = getSetting('workdrive_oauth_state', null);
  if (!saved || !state || saved.state !== state || saved.expires < Date.now()) throw new DriveError('This authorization link has expired or was not started from this ERP. Click Connect again.', { status: 400 });
  setSetting('workdrive_oauth_state', null); // single use
  if (!code) throw new DriveError('Zoho did not return an authorization code.', { status: 400 });
  const cfg = getWorkdriveSettings();
  let dc = dcOf(cfg);
  if (accountsServer) {
    // the client secret is only ever sent to a known Zoho accounts server
    const found = Object.keys(DATA_CENTERS).find(d => accountsServer.replace(/\/+$/, '') === `https://accounts.${d}`);
    if (!found && !mock()) throw new DriveError('Unrecognised Zoho accounts server: ' + accountsServer, { status: 400 });
    dc = found || dc;
  }
  const json = await tokenRequest(accountsBase(dc), {
    grant_type: 'authorization_code', client_id: cfg.client_id, client_secret: cfg.client_secret, redirect_uri: saved.redirect_uri, code,
  });
  if (!json.refresh_token) throw new DriveError('Zoho did not return a refresh token. Click Connect again and accept the consent screen.', { status: 400 });
  setWorkdriveSettings({ dc, refresh_token: json.refresh_token, connected_at: new Date().toISOString() });
  cached = null;
}

// Zoho allows only 10 token refreshes per 10 minutes, so the 1-hour access token is cached.
let cached = null;
async function accessToken(cfg) {
  if (cached && cached.refresh === cfg.refresh_token && cached.expires > Date.now()) return cached.token;
  const json = await tokenRequest(accountsBase(dcOf(cfg)), {
    grant_type: 'refresh_token', client_id: cfg.client_id, client_secret: cfg.client_secret, refresh_token: cfg.refresh_token,
  });
  cached = { token: json.access_token, refresh: cfg.refresh_token, expires: Date.now() + (Number(json.expires_in) || 3600) * 1000 - 5 * 60 * 1000 };
  return cached.token;
}

// ---- API ----
async function call(cfg, path, { method = 'GET', json, form, timeout = 120000 } = {}, retried) {
  const headers = { Authorization: `Zoho-oauthtoken ${await accessToken(cfg)}`, Accept: 'application/vnd.api+json' };
  if (json) headers['Content-Type'] = 'application/vnd.api+json';
  let resp, body;
  try {
    resp = await fetch(apiBase(cfg) + path, { method, headers, body: json ? JSON.stringify(json) : form, signal: AbortSignal.timeout(timeout) });
    body = await resp.json().catch(() => ({}));
  } catch (e) { throw new DriveError('Could not reach Zoho WorkDrive: ' + e.message, { transient: true }); }
  if (resp.ok) return body;
  if (resp.status === 401 && !retried) { cached = null; return call(cfg, path, { method, json, form, timeout }, true); }
  const err = (body.errors && body.errors[0]) || {};
  const code = err.id || err.code || '';
  throw new DriveError(`Zoho WorkDrive ${method} ${path.split('?')[0]} failed (HTTP ${resp.status}${code ? ' ' + code : ''}): ${err.title || JSON.stringify(body).slice(0, 200)}`,
    { status: resp.status, code: String(code), transient: resp.status === 429 || resp.status >= 500 || ['R101', 'R102', 'F000'].includes(String(code)) });
}

async function listFolders(cfg, parentId) {
  const out = [];
  for (let offset = 0; ; offset += 50) {
    const r = await call(cfg, `/files/${encodeURIComponent(parentId)}/files?filter%5Btype%5D=folder&page%5Blimit%5D=50&page%5Boffset%5D=${offset}`);
    const rows = r.data || [];
    out.push(...rows.map(x => ({ id: x.id, name: (x.attributes && x.attributes.name) || '' })));
    if (rows.length < 50) return out;
  }
}

const createdId = (r) => { const d = Array.isArray(r.data) ? r.data[0] : r.data; return (d && (d.id || (d.attributes && d.attributes.resource_id))) || r.resourceId || r.resource_id || null; };
async function createFolder(cfg, parentId, name) {
  const r = await call(cfg, '/files', { method: 'POST', json: { data: { attributes: { name, parent_id: parentId }, type: 'files' } } });
  const id = createdId(r);
  if (!id) throw new DriveError('Zoho created a folder but returned no id: ' + JSON.stringify(r).slice(0, 200));
  return id;
}
async function findOrCreate(cfg, parentId, name, existing, matches) {
  const hit = existing.find(matches || (f => f.name.toLowerCase() === name.toLowerCase()));
  return hit ? hit.id : createFolder(cfg, parentId, name);
}

const cleanName = (s) => String(s || '').replace(/[\\/:*?"<>|\x00-\x1f]+/g, ' ').replace(/\s+/g, ' ').trim();
const clientCode = (c) => c.client_code || 'CLI-' + String(c.id).padStart(6, '0');
function clientFolderName(c) {
  const suffix = ` [${clientCode(c)}]`;
  return (cleanName(c.name) || 'Client').slice(0, 200 - suffix.length).trim() + suffix;
}

function cachedFolders(cfg, client) {
  try {
    const f = JSON.parse(client.workdrive_folders || 'null');
    return f && client.workdrive_folder_id && f.root === cfg.root_folder_id && Object.keys(SUBFOLDERS).every(k => f[k]) ? f : null;
  } catch (e) { return null; }
}
const forgetFolders = (clientId) => db.prepare('UPDATE clients SET workdrive_folder_id = NULL, workdrive_folder_name = NULL, workdrive_folders = NULL, workdrive_folder_url = NULL WHERE id = ?').run(clientId);

// Returns { offers, orders, invoices, dispatch } folder ids, creating (or adopting) whatever is missing.
async function ensureClientFolders(cfg, clientId) {
  const client = db.prepare('SELECT * FROM clients WHERE id = ?').get(clientId);
  const have = cachedFolders(cfg, client);
  if (have) return have;
  const name = clientFolderName(client);
  const suffix = `[${clientCode(client)}]`;
  const id = await findOrCreate(cfg, cfg.root_folder_id, name, await listFolders(cfg, cfg.root_folder_id), f => f.name.endsWith(suffix));
  const subs = await listFolders(cfg, id);
  const folders = { root: cfg.root_folder_id };
  for (const [key, sub] of Object.entries(SUBFOLDERS)) folders[key] = await findOrCreate(cfg, id, sub, subs);
  db.prepare('UPDATE clients SET workdrive_folder_id = ?, workdrive_folder_name = ?, workdrive_folders = ?, workdrive_folder_url = ? WHERE id = ?')
    .run(id, name, JSON.stringify(folders), folderUrl(cfg, id), clientId);
  return folders;
}

async function renameClientFolder(cfg, clientId) {
  const client = db.prepare('SELECT * FROM clients WHERE id = ?').get(clientId);
  if (!client || !cachedFolders(cfg, client)) return false;
  const name = clientFolderName(client);
  if (name === client.workdrive_folder_name) return false;
  await call(cfg, '/files/' + encodeURIComponent(client.workdrive_folder_id), { method: 'PATCH', json: { data: { attributes: { name }, type: 'files' } } });
  db.prepare('UPDATE clients SET workdrive_folder_name = ? WHERE id = ?').run(name, clientId);
  return true;
}

// override-name-exist=true: a same-named file gets a new version instead of a duplicate.
async function uploadBuffer(cfg, parentId, fileName, buffer, timeout) {
  const form = new FormData();
  form.append('parent_id', parentId);
  form.append('override-name-exist', 'true');
  form.append('content', new Blob([buffer]), fileName);
  const r = await call(cfg, '/upload', { method: 'POST', form, timeout });
  const d = Array.isArray(r.data) ? r.data[0] : r.data;
  return (d && ((d.attributes && d.attributes.resource_id) || d.id)) || null;
}

async function testConnection() {
  const cfg = getWorkdriveSettings();
  if (!isConnected(cfg)) throw new DriveError('Not connected yet: save the settings, then click Connect.', { status: 400 });
  const info = await call(cfg, '/files/' + encodeURIComponent(cfg.root_folder_id));
  const a = (info.data && info.data.attributes) || {};
  const folders = await listFolders(cfg, cfg.root_folder_id);
  if (a.capabilities && a.capabilities.can_upload_files === false) throw new DriveError(`Connected, but this account cannot upload into "${a.name}".`, { status: 400 });
  return { name: a.name || cfg.root_folder_id, folders: folders.length };
}

module.exports = {
  DATA_CENTERS, SUBFOLDERS, CALLBACK_PATH, DriveError, isConnected, isActive, authorizeUrl, completeAuthorization,
  ensureClientFolders, forgetFolders, renameClientFolder, uploadBuffer, testConnection, clientFolderName, cachedFolders,
};
