// The whole business runs in India - every timestamp this app stores or
// displays (created_at defaults, "today" calculations for overdue/SLA/
// escalation logic, etc.) should be IST, not whatever zone the host happens
// to boot in (previously UTC, with no TZ set at all). Must be the very
// first thing this file does, before dotenv or any other require, so every
// Date computation anywhere in the process - including inside modules
// required below - reads the correct local wall-clock value from the start.
process.env.TZ = process.env.TZ || 'Asia/Kolkata';
require('dotenv').config();
const express = require('express');
const cors = require('cors');
const path = require('path');

// initializes db + runs schema on require
const { isNew, bootstrapForeignPayments, bootstrapBgManageGrant, bootstrapProjectCreateGrant, bootstrapStockValuationGrant, bootstrapSoViewAmountsGrant, bootstrapSparesLibraryReviewPermission, bootstrapPurchaseOrderApproval, bootstrapPurchaseInvoiceApproval, bootstrapHrCompensationApprovals, bootstrapSalesFulfillmentApprovals, bootstrapPurchaseApproverGrants, bootstrapDataExportGrant, repairCorruptedEmployeeNumericFields, bootstrapServiceRequestApproval, bootstrapGrnReconciliationApproval, bootstrapTodoCompletionApproval, bootstrapJobCardRecallPermission, bootstrapProjectPlanSparesPermission, bootstrapTourExpenseGrant, bootstrapSalesReturnApproval, bootstrapChallanEditApproval } = require('./db');
const { getUploadsDir } = require('./lib/paths');

// Seed roles/departments/permissions/demo users/admin login whenever the
// database file did not already exist before this boot - covers a fresh
// deploy target (e.g. Railway with no persistent volume yet, or the first
// boot on a new one) where nobody has a chance to run db/seed.js by hand.
// seed.js is idempotent (INSERT OR IGNORE / upsert throughout) so this is
// also safe to leave running against a carried-forward database.
if (isNew) {
  console.log('New database detected - running seed...');
  require('./db/seed');
}

// Must run after the seed step above: on a brand-new database, roles/
// permissions don't exist until db/seed.js just created them, and this
// bootstrap's own INSERT OR IGNORE grants would silently no-op against a
// role_id that doesn't exist yet if run any earlier (e.g. from inside
// db/index.js at require() time).
bootstrapForeignPayments();
bootstrapBgManageGrant();
bootstrapStockValuationGrant();
bootstrapProjectCreateGrant();
bootstrapSoViewAmountsGrant();
bootstrapSparesLibraryReviewPermission();
bootstrapPurchaseOrderApproval();
bootstrapPurchaseInvoiceApproval();
bootstrapHrCompensationApprovals();
bootstrapSalesFulfillmentApprovals();
bootstrapPurchaseApproverGrants();
bootstrapDataExportGrant();
repairCorruptedEmployeeNumericFields();
bootstrapServiceRequestApproval();
bootstrapGrnReconciliationApproval();
bootstrapTodoCompletionApproval();
bootstrapJobCardRecallPermission();
bootstrapProjectPlanSparesPermission();
bootstrapTourExpenseGrant();
bootstrapSalesReturnApproval();
bootstrapChallanEditApproval();

const app = express();
app.use(cors());
app.use(require('compression')());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));
// Explicit mount so uploaded files stay servable at /uploads/... even when
// UPLOADS_DIR points outside public/ (e.g. a Render persistent disk).
const uploadsDir = getUploadsDir();
app.use('/uploads', express.static(uploadsDir));
// GrapesJS (Offer PDF Layout Designer, routes/offers.js's pdf-layout) is a
// dev dependency of the page, not the app - served straight from
// node_modules rather than copied into public/, so `npm install` alone
// keeps it current.
app.use('/vendor/grapesjs', express.static(path.join(__dirname, 'node_modules', 'grapesjs', 'dist')));
app.use('/vendor/grapesjs-preset-webpage', express.static(path.join(__dirname, 'node_modules', 'grapesjs-preset-webpage', 'dist')));
// grapesjs-preset-webpage's own block set is just link/quote/text (see its
// default `blocks` option) - grapesjs-blocks-basic adds Image and 1/2/3
// column layout blocks, which is what the header/footer designer actually
// needs (e.g. a logo image beside company text in two columns).
app.use('/vendor/grapesjs-blocks-basic', express.static(path.join(__dirname, 'node_modules', 'grapesjs-blocks-basic', 'dist')));
// Printed once at boot specifically so a deploy log makes it obvious
// whether UPLOADS_DIR is actually in effect on THIS running container -
// a variable saved but not yet deployed on Railway looks identical from
// the dashboard, but this line would still show the ephemeral default.
console.log(process.env.UPLOADS_DIR
  ? `[uploads] using persistent UPLOADS_DIR: ${uploadsDir}`
  : `[uploads] UPLOADS_DIR not set - using ephemeral default: ${uploadsDir}`);

const workdriveSync = require('./lib/workdriveSync');
app.use('/api', workdriveSync.requestHooks); // queues customer documents for Zoho WorkDrive after a successful write
app.use('/api/auth', require('./routes/auth'));
// Unauthenticated by design (token-gated + rate-limited inside the router).
app.use('/api/public', require('./routes/vendorPortal'));
app.use('/api/public/service-feedback', require('./routes/serviceFeedback'));
app.get('/service-feedback/:token', (req, res) => res.sendFile(path.join(__dirname, 'public', 'service-feedback.html')));
app.use('/api/masters', require('./routes/masters'));
app.use('/api/approvals', require('./routes/approvals'));
app.use('/api/hr', require('./routes/hr'));
app.use('/api/finance', require('./routes/finance'));
app.use('/api/expense-tracker', require('./routes/expenseTracker'));
app.use('/api/site-visits', require('./routes/siteVisits'));
app.use('/api/sales', require('./routes/sales'));
app.use('/api/offers', require('./routes/offers'));
app.use('/api/projects', require('./routes/projects'));
app.use('/api/purchase', require('./routes/purchase'));
app.use('/api/service', require('./routes/service'));
app.use('/api/service-centers', require('./routes/serviceCenters'));
app.use('/api/dashboard', require('./routes/dashboard'));
app.use('/api/admin', require('./routes/admin'));
app.use('/api/reports', require('./routes/reports'));
app.use('/api/attachments', require('./routes/attachments'));
app.use('/api/settings/workdrive', require('./routes/workdrive')); // before /api/settings: its OAuth callback is public
app.use('/api/settings', require('./routes/settings'));
app.use('/api/assets', require('./routes/assets'));
app.use('/api/tickets', require('./routes/tickets'));
app.use('/api/data-import', require('./routes/dataImport'));
app.use('/api/bg', require('./routes/bankGuarantees'));
app.use('/api/todos', require('./routes/todos'));
app.use('/api/org-hierarchy', require('./routes/orgHierarchy'));
app.use('/api/soa', require('./routes/soa'));
app.use('/api/order-confirmation', require('./routes/orderConfirmation'));
app.use('/api/backups', require('./routes/backups'));
app.use('/api/inventory-upload', require('./routes/inventoryImport'));
app.use('/api/foreign-payments', require('./routes/foreignPayments'));
app.use('/api/tour-expenses', require('./routes/tourExpenses'));

app.get('/health', (req, res) => res.json({ ok: true }));

// PO/SO delivery-date and Bank Guarantee expiry/reminder scan (Round 16).
// No background job runner in this app - a plain setInterval is the
// simplest fit for a single-process app; runs once at boot, then every
// 6 hours. Never let a scan failure crash the process.
const { runScan } = require('./lib/bgReminderScan');
const { runSoaScan } = require('./lib/soaScan');
const { runFpBoeScan } = require('./lib/foreignPaymentBoeScan');
const { runReferralIncentiveScan } = require('./lib/referralIncentiveScan');
const { runApprovalEscalationScan } = require('./lib/approvalEscalationScan');
function runReminderScanSafely() {
  try {
    const result = runScan();
    if (result.deliveryAlerts || result.bgReminders) {
      console.log(`[bg-scan] ${result.deliveryAlerts} delivery alert(s), ${result.bgReminders} BG reminder(s) raised`);
    }
  } catch (e) {
    console.error('[bg-scan] failed:', e.message);
  }
  // Piggybacks on the same timer - a Monthly/Quarterly cadence has no need
  // for its own more frequent interval, and the scan is idempotent per
  // (client, period_end) so running it every 6h is harmless.
  try {
    const soaResult = runSoaScan();
    if (soaResult.created) console.log(`[soa-scan] ${soaResult.created} statement(s) queued for review`);
  } catch (e) {
    console.error('[soa-scan] failed:', e.message);
  }
  // Foreign Payment BOE (Bill of Entry) 3-month compliance deadline - same
  // piggyback reasoning as the SOA scan above.
  try {
    const boeCreated = runFpBoeScan();
    if (boeCreated) console.log(`[fp-boe-scan] ${boeCreated} Bill of Entry reminder(s) raised`);
  } catch (e) {
    console.error('[fp-boe-scan] failed:', e.message);
  }
  // Referral incentive probation-complete flip - same piggyback reasoning
  // as the SOA/BOE scans above (idempotent, a 6-hourly cadence is plenty
  // for a date-based eligibility check).
  try {
    const eligibleCount = runReferralIncentiveScan();
    if (eligibleCount) console.log(`[referral-incentive-scan] ${eligibleCount} incentive(s) became eligible`);
  } catch (e) {
    console.error('[referral-incentive-scan] failed:', e.message);
  }
  // Approval escalation (24h un-acted, then every 12h until closed) - same
  // piggyback reasoning as the scans above; the 6-hourly cadence here is
  // coarser than the 12h repeat, which just means an escalation fires
  // within 6h of actually becoming due rather than the instant it does -
  // fine for a reminder email.
  try {
    const escResult = runApprovalEscalationScan();
    if (escResult.escalated) console.log(`[approval-escalation-scan] ${escResult.escalated} escalation(s) sent`);
  } catch (e) {
    console.error('[approval-escalation-scan] failed:', e.message);
  }
}
setTimeout(runReminderScanSafely, 5000); // let the server finish booting first
setInterval(runReminderScanSafely, 6 * 60 * 60 * 1000);

// Daily backup (database archive; new attachments go to Zoho WorkDrive). Same plain-timer approach as the
// scan above - no cron dependency needed for a single-process app. Skips
// the boot-time run if a scheduled backup already ran today, so frequent
// restarts during active deploys don't produce several backups a day;
// steady-state production still gets exactly one per day via the 24h
// interval. Never lets a failure crash the process - runBackup itself
// already logs failures to backup_runs for the Admin Backups page to show.
const { runBackup, ranToday, startAttachmentSync } = require('./lib/backup');
async function runDailyBackupSafely() {
  try {
    if (ranToday()) return;
    const result = await runBackup({ triggerType: 'Scheduled' });
    if (result.ok) console.log(`[backup] scheduled backup succeeded: ${result.artifactPath} (${(result.totalSize / 1024 / 1024).toFixed(1)}MB)`);
    else console.error('[backup] scheduled backup failed:', result.error);
  } catch (e) {
    console.error('[backup] scheduled backup threw:', e.message);
  }
}
setTimeout(runDailyBackupSafely, 15000); // after the reminder scan's own boot delay
setInterval(runDailyBackupSafely, 24 * 60 * 60 * 1000);
setTimeout(startAttachmentSync, 60000); // resume an attachment copy a restart cut short

// Inbound Service mailbox poll (email -> service_requests review queue).
// poll_minutes is admin-configurable at runtime (Settings > Inbound Mail),
// so this ticks on a fixed 1-minute base and only actually polls once that
// many minutes have elapsed since the last run - avoids needing a process
// restart every time the interval is changed.
const { runInboundMailScan, applyInboundMailFixOnce } = require('./lib/inboundMail');
applyInboundMailFixOnce(); // flagged one-time: 5-min poll, created-after cutoff, 24h ack wording
const { getInboundMailSettings } = require('./lib/settings');
let lastInboundMailScanAt = 0;
async function runInboundMailScanSafely() {
  try {
    const cfg = getInboundMailSettings();
    if (!cfg.enabled) return;
    const dueAt = lastInboundMailScanAt + Math.max(1, Number(cfg.poll_minutes) || 5) * 60 * 1000;
    if (Date.now() < dueAt) return;
    lastInboundMailScanAt = Date.now();
    const result = await runInboundMailScan();
    if (!result.ran && !result.notRunning) console.error('[inbound-mail] poll did not run:', result.reason);
    else if (result.ran && (result.created || result.quarantined || result.failed)) {
      console.log(`[inbound-mail] ${result.created} SR(s) created, ${result.quarantined} quarantined, ${result.failed} failed`);
    }
  } catch (e) {
    console.error('[inbound-mail] scan failed:', e.message);
  }
}
setTimeout(runInboundMailScanSafely, 20000); // after the backup scan's own boot delay
setInterval(runInboundMailScanSafely, 60 * 1000);

// Inbound Purchase/RFQ mailbox poll (vendor reply -> purchase_request_quotes
// review queue) - separate mailbox/timer from Service's above, same
// due-time-tracking approach.
const { runInboundRfqScan } = require('./lib/inboundRfqMail');
const { getPurchaseInboundMailSettings } = require('./lib/settings');
let lastInboundRfqScanAt = 0;
async function runInboundRfqScanSafely() {
  try {
    const cfg = getPurchaseInboundMailSettings();
    if (!cfg.enabled) return;
    const dueAt = lastInboundRfqScanAt + Math.max(1, Number(cfg.poll_minutes) || 5) * 60 * 1000;
    if (Date.now() < dueAt) return;
    lastInboundRfqScanAt = Date.now();
    const result = await runInboundRfqScan();
    if (result.ran && (result.stored || result.failed)) {
      console.log(`[inbound-rfq-mail] ${result.stored} new item(s) queued for review, ${result.failed} failed`);
    }
  } catch (e) {
    console.error('[inbound-rfq-mail] scan failed:', e.message);
  }
}
setTimeout(runInboundRfqScanSafely, 25000); // after the Service inbound-mail scan's own boot delay
setInterval(runInboundRfqScanSafely, 60 * 1000);

// Weekly, department-wise pending-approvals digest (2026-11-13) - checked
// hourly; the module itself (lib/weeklyApprovalDigest.js) decides whether
// the Admin-configured day/hour has actually arrived and whether it's
// already been sent this week, so this timer's own 1-hour interval doesn't
// need to line up exactly with the configured hour.
const { runWeeklyApprovalDigest } = require('./lib/weeklyApprovalDigest');
function runWeeklyApprovalDigestSafely() {
  try {
    const result = runWeeklyApprovalDigest();
    if (result && result.sent) console.log(`[weekly-approval-digest] sent ${result.sent} department email(s)`);
  } catch (e) {
    console.error('[weekly-approval-digest] run failed:', e.message);
  }
}
// Daily Purchase Velocity & Aging digest - checked every 5 minutes; lib/purchaseDailyDigest.js decides whether the
// Admin-configured IST send time has passed and it hasn't already gone out today (last_sent_date guard, restart-safe).
const { runDailyPurchaseDigest } = require('./lib/purchaseDailyDigest');
async function runDailyPurchaseDigestSafely() {
  try {
    const result = await runDailyPurchaseDigest();
    if (result && result.sent) console.log(`[daily-purchase-digest] sent to ${result.recipients.length} recipient(s)`);
  } catch (e) {
    console.error('[daily-purchase-digest] run failed:', e.message);
  }
}
// Daily + Weekly Returnable Challan digests - checked every 5 minutes; lib/returnableChallanDigest.js decides if due.
const { runReturnableChallanDigest } = require('./lib/returnableChallanDigest');
async function runReturnableChallanDigestsSafely() {
  for (const kind of ['daily', 'weekly']) {
    try {
      const result = await runReturnableChallanDigest(kind);
      if (result && result.sent) console.log(`[returnable-challan-${kind}] sent to ${result.recipients.length} recipient(s)`);
    } catch (e) {
      console.error(`[returnable-challan-${kind}] run failed:`, e.message);
    }
  }
}
workdriveSync.startWorker();
setTimeout(runReturnableChallanDigestsSafely, 50000);
setInterval(runReturnableChallanDigestsSafely, 5 * 60 * 1000);
setTimeout(runDailyPurchaseDigestSafely, 45000);
setInterval(runDailyPurchaseDigestSafely, 5 * 60 * 1000);
setTimeout(runWeeklyApprovalDigestSafely, 30000); // after the RFQ inbound-mail scan's own boot delay
setInterval(runWeeklyApprovalDigestSafely, 60 * 60 * 1000);


// Friendly names for UNIQUE-indexed columns, so a raw SQLite constraint
// error ("UNIQUE constraint failed: clients.gstin") becomes a clean message
// instead of leaking a raw 500/stack trace to the UI. Express 5 forwards a
// synchronous route-handler throw here automatically, so this single
// handler covers every UNIQUE index added across the app (existing
// server-generated numbers like pr_no/po_no/project_code never actually
// collide in practice, so they've never needed this - but this now also
// protects them if that ever changes).
const UNIQUE_FIELD_LABELS = {
  'clients.gstin': 'A client with this GSTIN already exists.',
  'vendors.gstin': 'A vendor with this GSTIN already exists.',
  'service_reports.sl_no': 'This report serial number is already in use - please retry the save.',
  'users.username': 'That username is already taken.',
  'items.item_code': 'An item with this item code already exists.',
  'employees.employee_code': 'An employee with this employee code already exists.',
};
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (err && /UNIQUE constraint failed/i.test(err.message || '')) {
    const m = /UNIQUE constraint failed:\s*([\w.]+)/i.exec(err.message);
    const field = m && m[1];
    const friendly = (field && UNIQUE_FIELD_LABELS[field]) || 'This record duplicates one that already exists.';
    return res.status(400).json({ error: friendly });
  }
  // A route that threw a deliberate, already-friendly error (e.g.
  // lib/offerVersioning.js's locked-offer guard) carries its intended HTTP
  // status on err.status - honor it instead of falling through to 500.
  if (err && err.status) return res.status(err.status).json({ error: err.message });
  // Belt-and-suspenders: a schema.sql immutability trigger fired directly
  // (the app-level guard above was somehow bypassed) - same 423 the app-
  // level guard itself would have returned, not a raw SQLite abort message.
  if (err && /OFFER_LOCKED/.test(err.message || '')) {
    return res.status(423).json({ error: 'This record is locked and cannot be modified.' });
  }
  console.error(err);
  res.status(500).json({ error: 'Something went wrong. Please try again.' });
});

const PORT = process.env.PORT || 4000;
app.listen(PORT, () => console.log(`Venkateshwara Engineers ERP running on http://localhost:${PORT}`));
