// Background WorkDrive sync: queue, worker, request hooks and backfill. Nothing here may ever fail the user's request.
const { db } = require('../db');
const { getWorkdriveSettings } = require('./settings');
const drive = require('./workdrive');
const { resolve, CHALLAN_SYNC_TYPES } = require('./workdriveDocs');
const { localDateTimeStr } = require('./dateUtil');

// quiet period after the last edit, so editing an offer line by line uploads once
const debounceMs = () => (process.env.WORKDRIVE_DEBOUNCE_MS !== undefined ? Number(process.env.WORKDRIVE_DEBOUNCE_MS) : 5 * 60 * 1000);
const retryUnitMs = () => (process.env.WORKDRIVE_RETRY_UNIT_MS !== undefined ? Number(process.env.WORKDRIVE_RETRY_UNIT_MS) : 60 * 1000);
const RETRY_STEPS = [1, 5, 15, 60, 180]; // x retry unit; the 6th failure gives up
const ENTITY_TABLE = {
  offer: 'offer', order_confirmation: 'sales_order', annexure_pdf: 'sales_order', annexure_docx: 'sales_order', customer_po: 'attachment',
  proforma: 'proforma_invoice', invoice: 'sales_invoice', dispatch: 'fg_dispatch', challan: 'challan', folder_rename: 'client',
};

function insert(jobType, id, delay) {
  db.prepare(`INSERT INTO workdrive_sync_queue (job_type, entity_type, entity_id, status, next_attempt_at, created_at, updated_at) VALUES (?,?,?,'Pending',?,?,?)`)
    .run(jobType, ENTITY_TABLE[jobType], id, Date.now() + delay, localDateTimeStr(), localDateTimeStr());
}
const pendingJob = (jobType, id) => db.prepare(`SELECT id FROM workdrive_sync_queue WHERE job_type = ? AND entity_id = ? AND status = 'Pending'`).get(jobType, id);

// One pending job per document: a repeat edit pushes it back rather than adding another.
function enqueue(jobType, entityId, delay) {
  try {
    const id = Number(entityId);
    if (!id || !drive.isActive()) return;
    const wait = delay === undefined ? debounceMs() : delay;
    const p = pendingJob(jobType, id);
    if (p) db.prepare('UPDATE workdrive_sync_queue SET next_attempt_at = ?, attempts = 0, last_error = NULL, updated_at = ? WHERE id = ?').run(Date.now() + wait, localDateTimeStr(), p.id);
    else insert(jobType, id, wait);
  } catch (e) { console.error('[workdrive] enqueue failed:', e.message); }
}
const enqueueOrder = (soId) => ['order_confirmation', 'annexure_pdf', 'annexure_docx'].forEach(t => enqueue(t, soId));
const enqueueClientRename = (clientId) => {
  const c = db.prepare('SELECT * FROM clients WHERE id = ?').get(clientId);
  if (c && c.workdrive_folder_id && drive.clientFolderName(c) !== c.workdrive_folder_name) enqueue('folder_rename', c.id, 0);
};

// ---- Request hooks: [methods, path, handler(match, responseBody)] for every route that creates or changes a customer document ----
const WRITE = ['POST', 'PUT', 'PATCH', 'DELETE'];
const RULES = [
  [['POST'], /^\/offers$/, (m, b) => enqueue('offer', b.id)],
  [['POST'], /^\/offers\/\d+\/copy$/, (m, b) => enqueue('offer', b.id)],
  // an edit to a sent offer forks a new version: the response names it
  [['PUT'], /^\/offers\/(\d+)$/, (m, b) => enqueue('offer', b.id || m[1])],
  [WRITE, /^\/offers\/(\d+)\/(?:scope-notes|items|equipment-references|tech-specs|bought-out|terms|annexures(?!\/parse)|commercial-terms|mark-sent|unlock)(?:\/|$)/, (m, b) => enqueue('offer', b.offerId || m[1])],
  [['POST'], /^\/offers\/(\d+)\/confirm$/, (m, b) => { enqueue('offer', m[1]); if (b.salesOrderId) enqueueOrder(b.salesOrderId); }],
  [['POST'], /^\/sales\/orders$/, (m, b) => enqueueOrder(b.id)],
  [['PUT'], /^\/sales\/orders\/(\d+)$/, (m) => enqueueOrder(m[1])],
  [WRITE, /^\/sales\/orders\/(\d+)\/(?:items|po|order-type|commercial-terms|regenerate-annexure)(?:\/|$)/, (m) => enqueueOrder(m[1])],
  [WRITE, /^\/order-confirmation\/order-confirmations\/(\d+)(?:\/|$)/, (m) => enqueue('order_confirmation', m[1])],
  [WRITE, /^\/order-confirmation\/annexure-reviews\/(\d+)(?:\/|$)/, (m) => { enqueue('annexure_pdf', m[1]); enqueue('annexure_docx', m[1]); }],
  [['POST'], /^\/attachments\/sales_order\/\d+$/, (m, b) => { if (b.document_type === 'CustomerPO') enqueue('customer_po', b.id); }],
  [['POST'], /^\/finance\/proforma-invoices\/from-sales-order\/\d+$/, (m, b) => enqueue('proforma', b.id)],
  [['PUT'], /^\/finance\/proforma-invoices\/(\d+)$/, (m) => enqueue('proforma', m[1])],
  [['POST'], /^\/finance\/proforma-invoices\/(\d+)\/(?:mark-received|cancel)$/, (m) => enqueue('proforma', m[1])],
  [['POST'], /^\/finance\/invoices\/from-sales-order\/\d+$/, (m, b) => enqueue('invoice', b.id)],
  [['POST'], /^\/finance\/invoices\/(\d+)\/(?:cancel|mark-paid)$/, (m) => enqueue('invoice', m[1])],
  [['POST'], /^\/sales\/dispatches$/, (m, b) => enqueue('dispatch', b.id)],
  [['POST'], /^\/sales\/dispatches\/(\d+)\/finalize-logistics$/, (m) => enqueue('dispatch', m[1])],
  [['POST'], /^\/purchase\/store\/challans$/, (m, b) => enqueue('challan', b.id)],
  [['PUT'], /^\/purchase\/store\/challans\/(\d+)$/, (m) => enqueue('challan', m[1])],
  [['POST'], /^\/purchase\/store\/challans\/(\d+)\/receive-back$/, (m) => enqueue('challan', m[1])],
  [['PUT'], /^\/masters\/clients\/(\d+)$/, (m) => enqueueClientRename(Number(m[1]))],
];

function requestHooks(req, res, next) {
  if (!WRITE.includes(req.method)) return next();
  const path = req.path.replace(/\/+$/, '');
  const hits = RULES.filter(([methods, re]) => methods.includes(req.method) && re.test(path));
  if (!hits.length) return next();
  let body = {};
  const json = res.json;
  res.json = function (b) { body = b || {}; return json.call(this, b); };
  res.on('finish', () => {
    if (res.statusCode >= 400) return;
    hits.forEach(([, re, run]) => { try { run(path.match(re), body); } catch (e) { console.error('[workdrive] hook failed:', e.message); } });
  });
  next();
}

// ---- Worker ----
function finish(job, status, fields = {}) {
  db.prepare(`UPDATE workdrive_sync_queue SET status = ?, last_error = ?, client_id = COALESCE(?, client_id), file_name = COALESCE(?, file_name), remote_file_id = COALESCE(?, remote_file_id),
    updated_at = ?, done_at = ? WHERE id = ?`).run(status, fields.error || null, fields.clientId || null, fields.name || null, fields.fileId || null,
    localDateTimeStr(), status === 'Pending' ? null : localDateTimeStr(), job.id);
}

async function runJob(job) {
  const cfg = getWorkdriveSettings();
  if (job.job_type === 'folder_rename') {
    const renamed = await drive.renameClientFolder(cfg, job.entity_id);
    return finish(job, renamed ? 'Done' : 'Skipped', { clientId: job.entity_id });
  }
  const doc = resolve(job.job_type, job.entity_id);
  if (doc.skip) return finish(job, 'Skipped', { error: doc.skip });
  const buffer = await doc.render();
  const upload = async () => drive.uploadBuffer(cfg, (await drive.ensureClientFolders(cfg, doc.clientId))[doc.folder], doc.name, buffer);
  let fileId;
  try { fileId = await upload(); } catch (e) {
    // a cached folder deleted or moved in Zoho: look the tree up again once
    if (!(e.code === 'R602' || e.status === 404)) throw e;
    drive.forgetFolders(doc.clientId);
    fileId = await upload();
  }
  finish(job, 'Done', { clientId: doc.clientId, name: doc.name, fileId });
}

function fail(job, e) {
  const attempts = job.attempts + 1;
  // Zoho errors say whether they are worth retrying; anything else (e.g. a browser hiccup while rendering) is retried too
  const retry = e.transient !== false && attempts <= RETRY_STEPS.length;
  db.prepare('UPDATE workdrive_sync_queue SET attempts = ? WHERE id = ?').run(attempts, job.id);
  if (!retry) return finish(job, 'Failed', { error: e.message });
  // a newer pending job for the same document supersedes this one
  if (pendingJob(job.job_type, job.entity_id)) return finish(job, 'Skipped', { error: 'Superseded by a newer change. ' + e.message });
  db.prepare(`UPDATE workdrive_sync_queue SET next_attempt_at = ? WHERE id = ?`).run(Date.now() + RETRY_STEPS[attempts - 1] * retryUnitMs(), job.id);
  finish(job, 'Pending', { error: e.message });
}

// One job at a time (PDF rendering drives a headless browser).
let running = false;
async function processQueue(limit = 5) {
  if (running || !drive.isActive()) return 0;
  running = true;
  let n = 0;
  try {
    while (n < limit) {
      const job = db.prepare(`SELECT * FROM workdrive_sync_queue WHERE status = 'Pending' AND next_attempt_at <= ? ORDER BY next_attempt_at, id LIMIT 1`).get(Date.now());
      if (!job) break;
      db.prepare(`UPDATE workdrive_sync_queue SET status = 'Running', updated_at = ? WHERE id = ?`).run(localDateTimeStr(), job.id);
      try { await runJob(job); } catch (e) { console.error(`[workdrive] ${job.job_type} #${job.entity_id} failed:`, e.message); fail(job, e); }
      n++;
    }
  } finally { running = false; }
  return n;
}

function startWorker() {
  // anything left Running by a restart goes back in line
  db.prepare(`UPDATE workdrive_sync_queue SET status = 'Skipped', last_error = 'Superseded after restart.' WHERE status = 'Running'
    AND EXISTS (SELECT 1 FROM workdrive_sync_queue p WHERE p.status = 'Pending' AND p.job_type = workdrive_sync_queue.job_type AND p.entity_id = workdrive_sync_queue.entity_id)`).run();
  db.prepare(`UPDATE workdrive_sync_queue SET status = 'Pending' WHERE status = 'Running'`).run();
  const tick = () => processQueue().catch(e => console.error('[workdrive] worker failed:', e.message));
  setInterval(tick, Number(process.env.WORKDRIVE_TICK_MS) || 15000).unref();
}

// ---- Backfill: every existing, non-cancelled customer document ----
function backfillJobs() {
  const ids = (sql, ...p) => db.prepare(sql).all(...p).map(r => r.id);
  const orders = ids(`SELECT id FROM sales_orders WHERE client_id IS NOT NULL AND status <> 'Cancelled'`);
  const sets = {
    offer: ids('SELECT id FROM offers WHERE client_id IS NOT NULL AND COALESCE(is_template, 0) = 0'),
    order_confirmation: orders, annexure_pdf: orders, annexure_docx: orders,
    customer_po: ids(`SELECT a.id FROM attachments a JOIN sales_orders so ON so.id = a.entity_id WHERE a.entity_type = 'sales_order' AND a.document_type = 'CustomerPO' AND so.status <> 'Cancelled'`),
    proforma: ids(`SELECT id FROM proforma_invoices WHERE COALESCE(status, '') <> 'Cancelled'`),
    invoice: ids(`SELECT id FROM sales_invoices WHERE COALESCE(status, '') <> 'Cancelled'`),
    dispatch: ids(`SELECT id FROM fg_dispatches WHERE COALESCE(status, '') NOT IN ('Cancelled', 'Rejected')`),
    challan: ids(`SELECT id FROM challans WHERE challan_type IN (${CHALLAN_SYNC_TYPES.map(() => '?').join(',')})`, ...CHALLAN_SYNC_TYPES).filter(id => !resolve('challan', id).skip),
  };
  return Object.entries(sets).flatMap(([type, list]) => list.map(id => [type, id]));
}
function backfill(dryRun) {
  const jobs = backfillJobs();
  const counts = {};
  jobs.forEach(([t]) => { counts[t] = (counts[t] || 0) + 1; });
  if (!dryRun) db.transaction(() => jobs.forEach(([t, id]) => { if (!pendingJob(t, id)) insert(t, id, 0); }))();
  return { total: jobs.length, counts };
}

function queueSummary() {
  const counts = {};
  db.prepare('SELECT status, COUNT(*) AS n FROM workdrive_sync_queue GROUP BY status').all().forEach(r => { counts[r.status] = r.n; });
  const recent = db.prepare(`SELECT id, job_type, entity_id, status, attempts, file_name, last_error, updated_at FROM workdrive_sync_queue
    WHERE status = 'Failed' OR last_error IS NOT NULL ORDER BY id DESC LIMIT 25`).all();
  return { counts, recent };
}
function retryFailed() {
  const failed = db.prepare(`SELECT * FROM workdrive_sync_queue WHERE status = 'Failed'`).all();
  failed.forEach(j => {
    if (pendingJob(j.job_type, j.entity_id)) return finish(j, 'Skipped', { error: 'Superseded by a newer change.' });
    db.prepare('UPDATE workdrive_sync_queue SET attempts = 0, next_attempt_at = ? WHERE id = ?').run(Date.now(), j.id);
    finish(j, 'Pending');
  });
  return failed.length;
}

module.exports = { enqueue, requestHooks, processQueue, startWorker, backfill, queueSummary, retryFailed };
