const express = require('express');
const fs = require('fs');
const path = require('path');
const multer = require('multer');
const { db } = require('../db');
const { localDateStr, localMonthStr, localDateTimeStr } = require('../lib/dateUtil');
const { siteVisitOn } = require('../lib/visitDays');
const { authRequired, requirePermission, hasPermission } = require('../middleware/auth');
const { generateServiceReportPdf } = require('../lib/serviceReportPdf');
const { getCompanySettings, getServiceSettings, getServiceAckMailSettings, setServiceAckMailSettings, getInboundMailSettings } = require('../lib/settings');
const { buildDownloadFilename, buildVersionStamp } = require('../lib/downloadFilename');
const { runInboundMailScan } = require('../lib/inboundMail');
const { makeUpload } = require('../lib/upload');
const { badge: otpBadge } = require('../lib/otp');
const signoff = require('../lib/serviceSignoff');
const QRCode = require('qrcode');
const { geo, visitInfo, newToken, openSegment, closeSegment, seedSegment, syncReport, splitByVisitDays } = require('../lib/serviceVisit');
const router = express.Router();
router.use(authRequired);

// Technician job-state machine (part B): Assigned/OnHold -> InProgress (Start/Restart),
// InProgress -> OnHold (Hold). Completed is set by the server on final report submit,
// never via this action endpoint.
const JOB_STATUS_TRANSITIONS = {
  start: { from: ['Assigned', 'OnHold'], to: 'InProgress' },
  hold: { from: ['InProgress'], to: 'OnHold' },
  restart: { from: ['OnHold'], to: 'InProgress' },
};

const { getUploadsSubdir } = require('../lib/paths');
const uploadDir = getUploadsSubdir('service-reports');
const upload = makeUpload('service-reports', 15);

// Only the Service department's HOD/Supervisor (or Admin) can open a logged
// request and create its schedule (assign an employee + date) - anyone with
// service_request.manage can log step one, but scheduling is step two.
function isServiceHOD(user) {
  return user.role_name === 'Admin' || (user.role_name === 'Service' && !!user.is_hod);
}
const canSignOff = (user) => isServiceHOD(user) || user.role_name === 'Management';
const canVerifyCollection = (user) => user.role_name === 'Admin' || user.role_name === 'Accounts';
// The report being worked on, or null when the technician should start a new one (after a reopen or a reassignment).
// While the SR is Closed / PendingSignOff the latest report is its outcome. Otherwise another technician's report, or a
// locked one on an SR that is active again, is history and is never written over.
const LOCKED_REPORT = ['Reconciliation', 'Approved', 'SubmittedToAccounts'];
function currentReport(sr) {
  const r = db.prepare('SELECT * FROM service_reports WHERE service_request_id = ? AND superseded = 0 ORDER BY id DESC LIMIT 1').get(sr.id);
  if (!r || sr.status === 'Closed' || sr.status === 'PendingSignOff') return r || null;
  if (r.employee_id && sr.employee_id && r.employee_id !== sr.employee_id) return null;
  if (LOCKED_REPORT.includes(r.status) && sr.status !== 'Resolved') return null;
  return r;
}

// A sent-back report handed to a different technician is retired; the new one starts blank and can start a visit.
function handOverSentBack(sr, employeeId, userId) {
  if (sr.status !== 'PendingSignOff' || !employeeId || Number(employeeId) === sr.employee_id) return;
  const report = currentReport(sr);
  if (!report || report.status !== 'SentBack') return;
  db.transaction(() => {
    // Older unfinished reports go too, so a returning technician does not pick up an earlier paused draft.
    db.prepare("UPDATE service_reports SET superseded = 1 WHERE service_request_id = ? AND status IN ('Draft','Submitted','SentBack')").run(sr.id);
    db.prepare("UPDATE service_requests SET status = 'Scheduled', job_status = 'Assigned' WHERE id = ?").run(sr.id);
    db.prepare('INSERT INTO sr_updates (sr_id, user_id, note, status_change, action_taken) VALUES (?,?,?,?,?)')
      .run(sr.id, userId, report.signoff_remarks || null, 'PendingSignOff -> Scheduled', 'Reassigned while sent back: the earlier report was set aside');
  })();
}

router.get('/', (req, res) => {
  const rows = db.prepare(`
    SELECT sr.*, c.name as client_master_name, e.full_name as employee_name, u.full_name as assigned_to_name,
      so.order_no as sales_order_no, so.status as sales_order_status,
      (SELECT COUNT(*) FROM service_reports WHERE service_request_id = sr.id) as report_count,
      (SELECT status FROM service_reports WHERE service_request_id = sr.id AND superseded = 0 ORDER BY id DESC LIMIT 1) as report_status,
      (SELECT signoff_remarks FROM service_reports WHERE service_request_id = sr.id AND superseded = 0 ORDER BY id DESC LIMIT 1) as signoff_remarks
    FROM service_requests sr
    LEFT JOIN clients c ON c.id = sr.client_id
    LEFT JOIN sales_orders so ON so.id = sr.sales_order_id
    LEFT JOIN employees e ON e.id = sr.employee_id
    LEFT JOIN users u ON u.id = sr.assigned_to
    ORDER BY sr.id DESC
  `).all();
  const windowDays = getServiceSettings().reopen_window_days;
  res.json(rows.map(r => {
    let can_reopen = false;
    if (r.status === 'Closed' && r.closed_at) {
      can_reopen = new Date() <= new Date(new Date(r.closed_at).getTime() + windowDays * 24 * 60 * 60 * 1000);
    }
    return { ...r, can_schedule: isServiceHOD(req.user), can_reopen };
  }));
});

// Order picker source: no money columns at all, so it is safe for every Service user whatever their so.view_amounts.
router.get('/sales-orders', (req, res) => {
  res.json(db.prepare(`SELECT so.id, so.order_no, so.client_id, c.name as client_name, so.status, so.order_date, so.description
    FROM sales_orders so JOIN clients c ON c.id = so.client_id ORDER BY so.id DESC`).all());
});
// Validates the order link against the client: blank client takes the order's, a different client is refused.
// Returns { error } or { salesOrderId, clientId } (clientId = the client to store).
function resolveOrderLink(salesOrderId, clientId) {
  if (!salesOrderId) return { salesOrderId: null, clientId };
  const so = db.prepare('SELECT so.id, so.order_no, so.client_id, c.name as client_name FROM sales_orders so JOIN clients c ON c.id = so.client_id WHERE so.id = ?').get(salesOrderId);
  if (!so) return { error: 'Selected Sales Order not found.' };
  if (clientId && Number(clientId) !== so.client_id) return { error: `Sales Order ${so.order_no} belongs to ${so.client_name}, not the customer on this request - pick that customer or another order.` };
  return { salesOrderId: so.id, clientId: so.client_id };
}

// Step 1: log the request - just the customer/issue details, no schedule
// yet. Anyone with service_request.manage can do this (any Service team
// member, not just the HOD) - it lands in the Service Request Queue for
// the HOD/Supervisor to pick up next.
router.post('/', requirePermission('service_request.manage'), (req, res) => {
  const { client_id: bodyClientId, customer_name, contact_person, contact_phone, project_id, issue_description, spare_parts_needed } = req.body;
  const link = resolveOrderLink(req.body.sales_order_id, bodyClientId);
  if (link.error) return res.status(400).json({ error: link.error });
  const client_id = link.clientId;
  if (!client_id && !customer_name) {
    return res.status(400).json({ error: 'Pick a client, or enter a customer name manually.' });
  }
  if (!issue_description) return res.status(400).json({ error: 'Describe the issue.' });
  const srNo = 'SR-' + Date.now();
  const info = db.prepare(`
    INSERT INTO service_requests (sr_no, client_id, customer_name, contact_person, contact_phone, project_id,
      issue_description, spare_parts_needed, sales_order_id)
    VALUES (?,?,?,?,?,?,?,?,?)
  `).run(srNo, client_id || null, customer_name || null, contact_person || null, contact_phone || null,
    project_id || null, issue_description, spare_parts_needed || null, link.salesOrderId);
  res.json({ id: info.lastInsertRowid, sr_no: srNo });
});

// ===================== Inbound mail review queue =====================
// Mail read from the Service inbox (lib/inboundMail.js, polled from
// server.js) is recorded here for every message, whatever the pipeline
// decided to do with it (2026-10-11): 'AutoCreated' (started a new SR,
// linked_sr_id points at it), 'ThreadLinked' (a follow-up appended to an
// existing SR's activity log, linked_sr_id points at that SR), or
// 'Quarantined' (couldn't be trusted to act on automatically - see
// lib/inboundMail.js's quarantineReason()). This is now primarily an audit
// trail, not a mandatory human gate - but a Quarantined item can still be
// manually recovered via the same Confirm/Dismiss actions below (legacy
// 'Pending' rows, from before this round, work the same way).
// Rolling window, matching the scan's own scan_window_days (default 14) -
// this list previously showed every row ever recorded, forever, so an old
// entry (e.g. from before the mailbox was pointed at the right address)
// sat here indefinitely regardless of status, cluttering the view with
// nothing left to act on. Rows themselves are never deleted (a Service
// Request's "View Original Email" still resolves one past this window via
// GET /:id/source-email, which has no date filter) - only what this list
// returns is bounded, so it "refreshes" to track the mailbox's own
// recent-mail window rather than accumulating forever.
router.get('/inbox', requirePermission('service_request.manage'), (req, res) => {
  const windowDays = Number(getInboundMailSettings().scan_window_days || 14);
  const rows = db.prepare(`
    SELECT ise.*, c.name as matched_client_name, sr.sr_no as linked_sr_no, sr.status as linked_sr_status
    FROM incoming_service_emails ise
    LEFT JOIN clients c ON c.id = ise.matched_client_id
    LEFT JOIN service_requests sr ON sr.id = ise.linked_sr_id
    WHERE datetime(ise.received_at) >= datetime('now', '-' || ? || ' days')
    ORDER BY ise.received_at DESC LIMIT 300
  `).all(windowDays);
  res.json(rows.map(r => ({ ...r, can_confirm: isServiceHOD(req.user) })));
});

// Last-poll health (written by runInboundMailScan) for the Incoming Requests panel.
router.get('/inbox/status', requirePermission('service_request.manage'), (req, res) => {
  const row = db.prepare("SELECT value FROM settings WHERE key = 'inbound_mail_status'").get();
  const cfg = getInboundMailSettings();
  res.json({ enabled: !!cfg.enabled, poll_minutes: cfg.poll_minutes, status: row ? JSON.parse(row.value) : null });
});

router.post('/inbox/:id/confirm', requirePermission('service_request.manage'), (req, res) => {
  if (!isServiceHOD(req.user)) {
    return res.status(403).json({ error: 'Only the Service HOD/Supervisor (or Admin) can confirm an incoming request.' });
  }
  const item = db.prepare(`SELECT * FROM incoming_service_emails WHERE id = ?`).get(req.params.id);
  if (!item) return res.status(404).json({ error: 'Not found' });
  if (!['Pending', 'Quarantined'].includes(item.status)) return res.status(400).json({ error: `Already ${item.status}.` });

  const { client_id, customer_name, contact_person, contact_phone, issue_description, spare_parts_needed } = req.body;
  const finalCustomerName = customer_name !== undefined ? customer_name : item.guessed_customer_name;
  const finalClientId = client_id !== undefined ? (client_id || null) : item.matched_client_id;
  const finalIssue = (issue_description !== undefined ? issue_description : item.subject) || item.body_text;
  if (!finalClientId && !finalCustomerName) {
    return res.status(400).json({ error: 'Pick a client, or enter a customer name manually.' });
  }
  if (!finalIssue) return res.status(400).json({ error: 'Describe the issue.' });

  const srNo = 'SR-' + Date.now();
  const tx = db.transaction(() => {
    const info = db.prepare(`
      INSERT INTO service_requests (sr_no, client_id, customer_name, contact_person, contact_phone, issue_description, spare_parts_needed)
      VALUES (?,?,?,?,?,?,?)
    `).run(srNo, finalClientId, finalClientId ? null : finalCustomerName,
      contact_person !== undefined ? (contact_person || null) : null,
      contact_phone !== undefined ? contact_phone : item.guessed_contact_phone,
      finalIssue, spare_parts_needed || null);
    db.prepare(`
      UPDATE incoming_service_emails SET status = 'Confirmed', confirmed_sr_id = ?, confirmed_by = ?, confirmed_at = (datetime('now','localtime')) WHERE id = ?
    `).run(info.lastInsertRowid, req.user.id, item.id);
    return info;
  });
  const info = tx();
  res.json({ id: info.lastInsertRowid, sr_no: srNo });
});

router.post('/inbox/:id/dismiss', requirePermission('service_request.manage'), (req, res) => {
  if (!isServiceHOD(req.user)) {
    return res.status(403).json({ error: 'Only the Service HOD/Supervisor (or Admin) can dismiss an incoming request.' });
  }
  const item = db.prepare(`SELECT * FROM incoming_service_emails WHERE id = ?`).get(req.params.id);
  if (!item) return res.status(404).json({ error: 'Not found' });
  if (!['Pending', 'Quarantined'].includes(item.status)) return res.status(400).json({ error: `Already ${item.status}.` });
  db.prepare(`
    UPDATE incoming_service_emails SET status = 'Dismissed', dismissed_by = ?, dismissed_at = (datetime('now','localtime')), dismiss_reason = ? WHERE id = ?
  `).run(req.user.id, req.body && req.body.reason || null, item.id);
  res.json({ ok: true });
});

// Manual on-demand poll (Admin only) - lets an Admin confirm the mailbox is
// wired up correctly without waiting for the next scheduled scan.
router.post('/inbox/scan', requirePermission('service_request.manage'), async (req, res) => {
  if (req.user.role_name !== 'Admin') return res.status(403).json({ error: 'Admin only.' });
  const result = await runInboundMailScan();
  res.json(result);
});

// The acknowledgement email sent to a customer the moment their inbound
// email auto-creates a new SR (lib/inboundMail.js's sendAcknowledgement()).
// Editable by Admin or the Service HOD/Supervisor - unlike the IMAP
// connection settings (Settings > Inbound Mail, Admin-only, since those are
// credentials), this is business content the Service HOD should be able to
// tune without going through an Admin.
router.get('/ack-template', requirePermission('service_request.manage'), (req, res) => {
  if (!isServiceHOD(req.user)) return res.status(403).json({ error: 'Only the Service HOD/Supervisor (or Admin) can view the acknowledgement template.' });
  res.json(getServiceAckMailSettings());
});
router.put('/ack-template', requirePermission('service_request.manage'), (req, res) => {
  if (!isServiceHOD(req.user)) return res.status(403).json({ error: 'Only the Service HOD/Supervisor (or Admin) can edit the acknowledgement template.' });
  const { enabled, subject, body } = req.body;
  setServiceAckMailSettings({ enabled: !!enabled, subject: subject || '', body: body || '' });
  res.json(getServiceAckMailSettings());
});

// Step 2: the Service HOD/Supervisor opens a logged request and schedules
// it - assigns a service employee (from the Employees table) and a date.
// An email-originated SR still sitting in PendingApproval can't be
// scheduled yet - it hasn't cleared the ServiceRequest approval chain (see
// lib/inboundMail.js's autoCreateServiceRequest()).
router.patch('/:id/schedule', requirePermission('service_request.manage'), (req, res) => {
  if (!isServiceHOD(req.user)) {
    return res.status(403).json({ error: 'Only the Service HOD/Supervisor (or Admin) can schedule a request.' });
  }
  const existing = db.prepare('SELECT * FROM service_requests WHERE id = ?').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Not found' });
  if (existing.status === 'PendingApproval') return res.status(400).json({ error: 'This request is still pending approval - it needs to be approved under My Approvals before it can be scheduled.' });
  const { employee_id, scheduled_date } = req.body;
  if (!employee_id || !scheduled_date) return res.status(400).json({ error: 'Pick both an employee and a date.' });
  // Scheduling a paused (Pending Items) request resumes it: the technician can start the next visit.
  db.prepare(`
    UPDATE service_requests SET employee_id = ?, scheduled_date = ?, status = CASE WHEN status IN ('Open','Pending Items') THEN 'Scheduled' ELSE status END,
      job_status = CASE WHEN status = 'Pending Items' THEN 'Assigned' ELSE job_status END
    WHERE id = ?
  `).run(employee_id, scheduled_date, existing.id);
  handOverSentBack(existing, employee_id, req.user.id);
  res.json({ ok: true });
});

router.patch('/:id', requirePermission('service_request.manage'), (req, res) => {
  const existing = db.prepare('SELECT * FROM service_requests WHERE id = ?').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Not found' });
  const {
    status, assigned_to, employee_id, scheduled_date, client_id,
    customer_name, contact_person, contact_phone, issue_description, spare_parts_needed,
  } = req.body;
  if ((employee_id !== undefined || scheduled_date !== undefined) && !isServiceHOD(req.user)) {
    return res.status(403).json({ error: 'Only the Service HOD/Supervisor (or Admin) can change the schedule.' });
  }
  // An email-originated SR still in PendingApproval can't have its status
  // hand-set around the ServiceRequest approval chain - that would let
  // anyone with service_request.manage bypass the HOD/Supervisor sign-off
  // this round introduced. The chain's own Approve/Reject action (routes/
  // approvals.js's syncEntityStatus) is the only thing allowed to move it
  // out of PendingApproval.
  if (status !== undefined && existing.status === 'PendingApproval') {
    return res.status(400).json({ error: 'This request is still pending approval - it needs to be approved or rejected under My Approvals first.' });
  }
  if (client_id) {
    const clientRow = db.prepare('SELECT id FROM clients WHERE id = ?').get(client_id);
    if (!clientRow) return res.status(400).json({ error: 'Selected customer not found.' });
  }
  // Sign-off owns this state: only the report's Sign Off / Send Back actions move a request in or out of it.
  if (status !== undefined && status !== existing.status && (status === 'PendingSignOff' || existing.status === 'PendingSignOff')) {
    return res.status(400).json({ error: 'This request is waiting for Service Report sign-off - use Sign Off or Send Back on the Reconciliation page.' });
  }
  // Order link: '' / null clears it; the effective client (sent or stored) must match the effective order's client.
  let linkedClientId = client_id;
  const soSent = req.body.sales_order_id !== undefined;
  const effSo = soSent ? (req.body.sales_order_id || null) : existing.sales_order_id;
  const effClient = client_id !== undefined ? (client_id || null) : existing.client_id;
  if (effSo && (soSent || client_id !== undefined)) {
    const link = resolveOrderLink(effSo, effClient);
    if (link.error) return res.status(400).json({ error: soSent ? link.error : link.error + ' (clear the Linked Sales Order first to change the customer)' });
    if (!effClient) linkedClientId = link.clientId;
  }
  const fields = { sales_order_id: soSent ? (req.body.sales_order_id || null) : undefined, status, assigned_to, employee_id, scheduled_date, client_id: linkedClientId, customer_name, contact_person, contact_phone, issue_description, spare_parts_needed };
  const updates = [], params = [];
  Object.entries(fields).forEach(([k, v]) => { if (v !== undefined) { updates.push(`${k} = ?`); params.push(v === '' ? null : v); } });
  if (status === 'Closed' && existing.status !== 'Closed') { updates.push('closed_at = ?'); params.push(localDateTimeStr()); }
  if (status && existing.status === 'Pending Items' && status !== 'Pending Items') updates.push(`job_status = 'Assigned'`);
  if (!updates.length) return res.json({ ok: true });
  params.push(req.params.id);
  db.prepare(`UPDATE service_requests SET ${updates.join(', ')} WHERE id = ?`).run(...params);
  handOverSentBack(existing, employee_id, req.user.id);
  res.json({ ok: true });
});

const ON_HOLD = 'This request is on hold for pending items. The Service HOD has to resume or reassign it first.';

// ===================== Technician job-state actions (part B) =====================
// Start Work / Hold / Restart. Best-effort geolocation is captured on "start"
// only (job start location); the end location is captured on final report submit.
router.patch('/:id/job-status', (req, res) => {
  const sr = db.prepare('SELECT * FROM service_requests WHERE id = ?').get(req.params.id);
  if (!sr) return res.status(404).json({ error: 'Not found' });
  if (!canFillReport(req, sr)) return res.status(403).json({ error: 'Only the technician this request is scheduled to (or Admin) can update its job status.' });
  const { action, lat, lng, accuracy } = req.body;
  if (sr.status === 'Pending Items') return res.status(400).json({ error: ON_HOLD });
  const rule = JOB_STATUS_TRANSITIONS[action];
  if (!rule) return res.status(400).json({ error: 'Unknown action.' });
  const current = sr.job_status || 'Assigned';
  if (!rule.from.includes(current)) {
    return res.status(400).json({ error: `Cannot ${action} from job status "${current}".` });
  }
  const latNum = (lat !== undefined && lat !== null && lat !== '') ? Number(lat) : null;
  const lngNum = (lng !== undefined && lng !== null && lng !== '') ? Number(lng) : null;
  const tx = db.transaction(() => {
    const startCols = action === 'start'
      ? `, start_lat = ?, start_lng = ?, start_captured_at = (datetime('now','localtime'))`
      : '';
    const params = action === 'start' ? [rule.to, latNum, lngNum, sr.id] : [rule.to, sr.id];
    db.prepare(`UPDATE service_requests SET job_status = ?${startCols} WHERE id = ?`).run(...params);
    db.prepare(`
      INSERT INTO service_request_status_log (sr_id, from_status, to_status, changed_by, lat, lng)
      VALUES (?,?,?,?,?,?)
    `).run(sr.id, current, rule.to, req.user.id, latNum, lngNum);
    const report = currentReport(sr);
    if (report && !LOCKED_REPORT.includes(report.status)) {
      const at = geo(lat, lng, accuracy);
      if (action === 'hold') closeSegment(report.id, at, localDateTimeStr(), 'hold');
      if (action === 'restart' && report.visit_start_at) openSegment(report.id, at, localDateTimeStr());
    }
  });
  tx();
  res.json({ ok: true, job_status: rule.to });
});

// History of every submitted service report for this SR (part A: so the
// assigner can review what a previous technician found/did before a
// re-queued SR - e.g. status 'Pending Items' - gets reassigned).
router.get('/:id/reports', (req, res) => {
  const rows = db.prepare(`
    SELECT sr.*, e.full_name as employee_name FROM service_reports sr
    LEFT JOIN employees e ON e.id = sr.employee_id
    WHERE sr.service_request_id = ? ORDER BY sr.id DESC
  `).all(req.params.id);
  res.json(rows.map(x => ({ ...x, feedback_token: undefined, otp_hash: undefined, visit: visitInfo(x) })));
});

// ===================== 15-day free-of-charge reopen (part C) =====================
// Confirms a Resolved request (no field visit left to sign off) as Closed, with a note.
router.post('/:id/close', (req, res) => {
  if (!canSignOff(req.user)) return res.status(403).json({ error: 'Only the Service HOD, Management or Admin can close a resolved request.' });
  const sr = db.prepare('SELECT * FROM service_requests WHERE id = ?').get(req.params.id);
  if (!sr) return res.status(404).json({ error: 'Not found' });
  if (sr.status !== 'Resolved') return res.status(400).json({ error: 'Only a Resolved request can be closed this way.' });
  const note = String((req.body || {}).note || '').trim();
  if (!note) return res.status(400).json({ error: 'Add a short closure note.' });
  if (note.length > 500) return res.status(400).json({ error: 'Keep the closure note under 500 characters.' });
  db.transaction(() => {
    db.prepare("UPDATE service_requests SET status = 'Closed', closed_at = ? WHERE id = ?").run(localDateTimeStr(), sr.id);
    db.prepare('INSERT INTO sr_updates (sr_id, user_id, note, status_change, action_taken) VALUES (?,?,?,?,?)')
      .run(sr.id, req.user.id, note, 'Resolved -> Closed', 'Closed from Pending to Be Closed');
    db.prepare('INSERT INTO audit_log (user_id, action, entity_type, entity_id, details) VALUES (?,?,?,?,?)')
      .run(req.user.id, 'service_request_closed', 'service_request', sr.id, `${sr.sr_no}: ${note}`);
  })();
  res.json({ ok: true });
});

router.post('/:id/reopen', requirePermission('service_request.manage'), (req, res) => {
  const sr = db.prepare('SELECT * FROM service_requests WHERE id = ?').get(req.params.id);
  if (!sr) return res.status(404).json({ error: 'Not found' });
  if (sr.status !== 'Closed') return res.status(400).json({ error: 'Only a Closed SR can be reopened.' });
  if (!sr.closed_at) return res.status(400).json({ error: 'No closure date on record for this SR - cannot verify the 15-day window.' });
  const windowDays = getServiceSettings().reopen_window_days;
  const closedAt = new Date(sr.closed_at);
  const deadline = new Date(closedAt.getTime() + windowDays * 24 * 60 * 60 * 1000);
  if (new Date() > deadline) {
    return res.status(400).json({ error: `This SR was closed on ${sr.closed_at.slice(0,10)} - the ${windowDays}-day free-of-charge reopen window has expired.` });
  }
  const { reason } = req.body;
  const tx = db.transaction(() => {
    db.prepare(`
      INSERT INTO service_request_reopenings (sr_id, original_closed_at, reopened_by, technician_id, reason)
      VALUES (?,?,?,?,?)
    `).run(sr.id, sr.closed_at, req.user.id, sr.employee_id || null, reason || null);
    db.prepare(`UPDATE service_requests SET status = 'Open', job_status = 'Assigned', closed_at = NULL WHERE id = ?`).run(sr.id);
    db.prepare('UPDATE service_reports SET superseded = 1 WHERE service_request_id = ?').run(sr.id);
    // Folds into the same activity timeline as ordinary notes (below) so
    // "why was this reopened" shows up right alongside everything else
    // support/ops logs against the SR, not only in the separate reopenings report.
    db.prepare(`
      INSERT INTO sr_updates (sr_id, user_id, note, status_change, action_taken) VALUES (?,?,?,?,?)
    `).run(sr.id, req.user.id, reason || null, 'Closed -> Open (reopened)', 'Reopened under the 15-day free-of-charge policy');
  });
  tx();
  res.json({ ok: true });
});

// The original inbound email that auto-created this SR (if any) - lets the
// Queue table and the My Approvals drilldown link straight to the full
// sender/subject/body instead of making whoever's looking separately hunt
// through the Incoming Requests panel for the matching row. Only the
// 'AutoCreated' row is the SR's actual origin - a later thread-matched
// follow-up also carries this SR's linked_sr_id, but isn't what created it.
router.get('/:id/source-email', requirePermission('service_request.manage'), (req, res) => {
  const row = db.prepare(`
    SELECT from_address, from_name, subject, body_text, received_at
    FROM incoming_service_emails WHERE linked_sr_id = ? AND status = 'AutoCreated'
    ORDER BY id ASC LIMIT 1
  `).get(req.params.id);
  res.json({ found: !!row, email: row || null });
});

// ===================== Activity log (free-form updates, part E) =====================
// Independent of the formal status/job-status machines above - lets
// support/ops record "called customer, waiting on part" or similar without
// that being a status transition, and gives every real transition
// (including a reopen, logged above) one shared timeline to read back.
function canLogSrUpdate(req, sr) {
  if (req.user.role_name === 'Admin') return true;
  if (canFillReport(req, sr)) return true; // the technician this SR is scheduled to
  const rows = db.prepare(`
    SELECT p.code FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id WHERE rp.role_id = ?
  `).all(req.user.role_id);
  return rows.some(r => r.code === 'service_request.manage');
}
router.get('/:id/updates', (req, res) => {
  const sr = db.prepare('SELECT id FROM service_requests WHERE id = ?').get(req.params.id);
  if (!sr) return res.status(404).json({ error: 'Not found' });
  res.json(db.prepare(`
    SELECT u.*, usr.full_name as user_name FROM sr_updates u LEFT JOIN users usr ON usr.id = u.user_id
    WHERE u.sr_id = ? ORDER BY u.created_at DESC, u.id DESC
  `).all(req.params.id));
});
router.post('/:id/updates', (req, res) => {
  const sr = db.prepare('SELECT * FROM service_requests WHERE id = ?').get(req.params.id);
  if (!sr) return res.status(404).json({ error: 'Not found' });
  if (!canLogSrUpdate(req, sr)) return res.status(403).json({ error: 'Only the Service team or the assigned technician can log an update on this SR.' });
  const { note, status_change, action_taken } = req.body;
  if (!String(note || '').trim() && !String(action_taken || '').trim()) {
    return res.status(400).json({ error: 'Enter a note or an action taken.' });
  }
  const info = db.prepare(`
    INSERT INTO sr_updates (sr_id, user_id, note, status_change, action_taken) VALUES (?,?,?,?,?)
  `).run(sr.id, req.user.id, note || null, status_change || null, action_taken || null);
  res.json({ id: info.lastInsertRowid });
});

// Simple reporting view: reopen counts grouped by technician, for spotting
// repeat-reopen patterns per company's 15-day free-service policy.
router.get('/reopenings-report', requirePermission('service_request.manage', 'report.view_all'), (req, res) => {
  const rows = db.prepare(`
    SELECT rr.*, sr.sr_no, e.full_name as technician_name
    FROM service_request_reopenings rr
    LEFT JOIN service_requests sr ON sr.id = rr.sr_id
    LEFT JOIN employees e ON e.id = rr.technician_id
    ORDER BY rr.reopened_at DESC
  `).all();
  const byTech = {};
  rows.forEach(r => {
    const key = r.technician_name || 'Unassigned';
    byTech[key] = (byTech[key] || 0) + 1;
  });
  const summary = Object.entries(byTech).map(([technician_name, count]) => ({ technician_name, count })).sort((a,b)=>b.count-a.count);
  res.json({ rows, summary });
});

// ===================== "My Service Requests" (employee's own queue) =====================
// The employee it's scheduled to (matched via users.employee_id) sees it here.
router.get('/mine', (req, res) => {
  if (!req.user.employee_id) return res.json([]);
  const rows = db.prepare(`
    SELECT sr.*, c.name as client_master_name
    FROM service_requests sr
    LEFT JOIN clients c ON c.id = sr.client_id
    WHERE sr.employee_id = ?
    ORDER BY sr.id DESC
  `).all(req.user.employee_id);
  res.json(rows.map(r => {
    const report = currentReport(r);
    return { ...r, report_id: report ? report.id : null, report_status: report ? report.status : null };
  }));
});

// ===================== Service Reports (Round 3) =====================
// The employee fills this out for a request scheduled to them. Draft is
// editable/re-saveable; on Submit, pending_items routes the flow.
router.get('/:id/report', (req, res) => {
  const sr = db.prepare('SELECT * FROM service_requests WHERE id = ?').get(req.params.id);
  const report = sr && currentReport(sr);
  if (!report) return res.json(null);
  const spares = db.prepare(`
    SELECT s.*, i.name as item_name, i.unit, sc.name as service_center_name
    FROM service_report_spares s JOIN items i ON i.id = s.item_id LEFT JOIN service_centers sc ON sc.id = s.service_center_id
    WHERE s.service_report_id = ?
  `).all(report.id);
  res.json({ ...report, feedback_token: undefined, otp_hash: undefined, visit: visitInfo(report), spares });
});

function canFillReport(req, sr) {
  if (req.user.role_name === 'Admin') return true;
  return req.user.employee_id && req.user.employee_id === sr.employee_id;
}

// SL. No (the printed pad's office-copy serial): the next number, given once when a report is first created.
function nextSlNo() {
  const maxRow = db.prepare(`SELECT MAX(CAST(sl_no AS INTEGER)) as m FROM service_reports WHERE sl_no GLOB '[0-9]*'`).get();
  return String((maxRow && maxRow.m ? maxRow.m : 0) + 1);
}

// ===================== Start / End Visit and customer feedback =====================
const NOT_ACTIVE = ['Closed', 'Rejected', 'PendingApproval', 'PendingSignOff'];
const reportForVisit = (sr) => currentReport(sr) || db.prepare('SELECT * FROM service_reports WHERE id = ?').get(
  db.prepare(`INSERT INTO service_reports (service_request_id, employee_id, status, sl_no) VALUES (?,?,'Draft',?)`)
    .run(sr.id, sr.employee_id, nextSlNo()).lastInsertRowid);

// One tap: server time + the phone's location on the current visit's report. A second tap never moves the start.
router.post('/:id/visit/start', (req, res) => {
  const sr = db.prepare('SELECT * FROM service_requests WHERE id = ?').get(req.params.id);
  if (!sr) return res.status(404).json({ error: 'Not found' });
  if (!canFillReport(req, sr)) return res.status(403).json({ error: 'Only the technician this request is scheduled to can start the visit.' });
  if (!sr.employee_id) return res.status(400).json({ error: 'Assign a technician to this request first.' });
  if (NOT_ACTIVE.includes(sr.status)) return res.status(400).json({ error: `A visit cannot be started on a request that is ${sr.status}.` });
  if (sr.status === 'Pending Items') return res.status(400).json({ error: ON_HOLD });
  const at = geo(req.body.lat, req.body.lng, req.body.accuracy);
  const report = db.transaction(() => {
    const r = reportForVisit(sr);
    if (LOCKED_REPORT.includes(r.status)) return r;
    const now = localDateTimeStr();
    openSegment(r.id, at, now);
    const job = sr.job_status || 'Assigned';
    if (job === 'Assigned' || job === 'OnHold') {
      db.prepare(`UPDATE service_requests SET job_status = 'InProgress', start_lat = ?, start_lng = ?, start_captured_at = ? WHERE id = ?`)
        .run(at.lat, at.lng, now, sr.id);
      db.prepare(`INSERT INTO service_request_status_log (sr_id, from_status, to_status, changed_by, lat, lng) VALUES (?,?,'InProgress',?,?,?)`)
        .run(sr.id, job, req.user.id, at.lat, at.lng);
    }
    return db.prepare('SELECT * FROM service_reports WHERE id = ?').get(r.id);
  })();
  res.json({ report_id: report.id, visit: visitInfo(report) });
});

// Admin / Service HOD only: type the times for a visit on an earlier day (e.g. the technician forgot to tap).
router.post('/:id/visit/times', (req, res) => {
  if (!isServiceHOD(req.user)) return res.status(403).json({ error: 'Only Admin or the Service HOD can edit visit times.' });
  const sr = db.prepare('SELECT * FROM service_requests WHERE id = ?').get(req.params.id);
  if (!sr) return res.status(404).json({ error: 'Not found' });
  const { activity_date: date, start_time: from, end_time: to } = req.body;
  const hm = /^([01]\d|2[0-3]):[0-5]\d$/;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date)) || !hm.test(String(from)) || !hm.test(String(to))) return res.status(400).json({ error: 'Enter the date, start time and end time.' });
  if (date >= localDateStr()) return res.status(400).json({ error: "Manual times are for earlier days only. Use Start Visit for today's visit." });
  if (to <= from) return res.status(400).json({ error: 'End time must be after start time.' });
  const current = currentReport(sr);
  if (current && ['Approved', 'SubmittedToAccounts'].includes(current.status)) return res.status(400).json({ error: 'This report is signed off. Unlock it first.' });
  if (!current && (!sr.employee_id || NOT_ACTIVE.includes(sr.status))) return res.status(400).json({ error: 'There is no report to edit on this request.' });
  db.transaction(() => {
    const r = reportForVisit(sr);
    seedSegment(r);
    const onDay = db.prepare('SELECT * FROM service_visit_segments WHERE service_report_id = ? AND substr(start_at, 1, 10) = ? ORDER BY start_at, id').all(r.id, date);
    const first = onDay[0] || {}, last = onDay[onDay.length - 1] || {};
    // A captured location belongs to its captured moment: it stays only if that time is not being changed.
    const keepStart = String(first.start_at || '').slice(0, 16) === `${date} ${from}`, keepEnd = String(last.end_at || '').slice(0, 16) === `${date} ${to}`;
    db.prepare('DELETE FROM service_visit_segments WHERE service_report_id = ? AND substr(start_at, 1, 10) = ?').run(r.id, date);
    db.prepare(`INSERT INTO service_visit_segments (service_report_id, start_at, start_lat, start_lng, start_accuracy, end_at, end_lat, end_lng, end_accuracy, end_reason, pending_note, manual)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,1)`).run(r.id, `${date} ${from}:00`,
      keepStart ? first.start_lat : null, keepStart ? first.start_lng : null, keepStart ? first.start_accuracy : null,
      `${date} ${to}:00`, keepEnd ? last.end_lat : null, keepEnd ? last.end_lng : null, keepEnd ? last.end_accuracy : null,
      last.end_reason || 'manual', last.pending_note || null);
    syncReport(r.id);
    db.prepare(`UPDATE service_reports SET time_edited_by = ?, time_edited_at = (datetime('now','localtime')) WHERE id = ?`).run(req.user.id, r.id);
    db.prepare('INSERT INTO audit_log (user_id, action, entity_type, entity_id, details) VALUES (?,?,?,?,?)')
      .run(req.user.id, 'service_visit_time_edited', 'service_report', r.id,
        `${onDay.map(s => `${s.start_at} to ${s.end_at || '-'} (GPS ${s.start_lat ?? '-'},${s.start_lng ?? '-'} / ${s.end_lat ?? '-'},${s.end_lng ?? '-'})`).join('; ') || 'no visit'} -> ${date} ${from}-${to}`);
  })();
  res.json({ ok: true });
});

// Visit times, customer feedback and the feedback QR for every report on a request.
router.get('/:id/visit', async (req, res) => {
  const sr = db.prepare('SELECT * FROM service_requests WHERE id = ?').get(req.params.id);
  if (!sr) return res.status(404).json({ error: 'Not found' });
  if (!(canFillReport(req, sr) || canSignOff(req.user) || canVerifyCollection(req.user) || hasPermission(req.user, 'service_request.manage'))) {
    return res.status(403).json({ error: 'You do not have access to this service report.' });
  }
  const origin = String(req.query.origin || '').replace(/\/+$/, '');
  const rows = db.prepare(`SELECT r.*, e.full_name as employee_name FROM service_reports r LEFT JOIN employees e ON e.id = r.employee_id
    WHERE r.service_request_id = ? ORDER BY r.id DESC`).all(sr.id);
  const reports = await Promise.all(rows.map(async (r) => {
    // Reports submitted before this feature get their link the first time they are opened.
    const finished = !['Draft', 'Submitted'].includes(r.status); // a paused visit has nothing to rate yet
    if (!r.feedback_token && finished) {
      r.feedback_token = newToken();
      db.prepare('UPDATE service_reports SET feedback_token = ? WHERE id = ?').run(r.feedback_token, r.id);
    }
    const closed = !r.feedback_submitted_at && (sr.status === 'Closed' || !!r.superseded); // mirrors routes/serviceFeedback.js
    const path = r.feedback_token && finished && !closed ? '/service-feedback/' + r.feedback_token : null;
    return {
      id: r.id, sl_no: r.sl_no, status: r.status, employee_name: r.employee_name, visit: visitInfo(r), link: path, feedback_closed: closed,
      qr: path && !r.feedback_submitted_at && /^https?:\/\/[^\s/]+$/.test(origin) ? await QRCode.toDataURL(origin + path, { margin: 1, width: 260 }) : null,
      feedback: r.feedback_submitted_at ? { at: r.feedback_submitted_at, mobile: r.customer_mobile, verified: r.customer_mobile_verified ? otpBadge(r.otp_channel) : null, name: r.feedback_name, rating: r.feedback_rating, remarks: r.feedback_text, signature: r.feedback_signature_path } : null,
    };
  }));
  res.json({ sr_no: sr.sr_no, can_edit_time: isServiceHOD(req.user), reports });
});

router.post('/:id/report', upload.single('handwritten_report'), (req, res) => {
  const sr = db.prepare('SELECT * FROM service_requests WHERE id = ?').get(req.params.id);
  if (!sr) return res.status(404).json({ error: 'Not found' });
  if (!canFillReport(req, sr)) return res.status(403).json({ error: 'Only the employee this request is scheduled to can fill its report.' });
  if (sr.status === 'Pending Items') return res.status(400).json({ error: ON_HOLD });
  const {
    pending_items, pending_items_comments, amount_travel, amount_service, amount_spares, submit, pause,
    service_center_id, spares,
    customer_name, customer_address, contact_person, contact_no, engineer_name,
    visit_from, visit_to, days_at_site,
    machine_type, machine_capacity, type_of_visit, reason_for_visit, faults_found, action_taken,
    completion_remarks, amount_updown_food, engineer_remarks, engineer_signatory_mobile,
    end_lat, end_lng, end_accuracy, payment_mode, payment_reference,
  } = req.body;
  const existing = currentReport(sr);
  // Editable while Draft, Submitted (pending items) or SentBack; locked while awaiting sign-off and after it.
  if (existing && !['Draft', 'Submitted', 'SentBack'].includes(existing.status)) {
    return res.status(400).json({ error: 'This report has been submitted for sign-off and can no longer be edited.' });
  }
  const sentBack = !!existing && existing.status === 'SentBack';
  // "Pause & Hold" is a submit with pending items: it ends this visit segment and hands the request back to the queue.
  const isPause = pause === '1' || pause === true;
  const pendingFlag = isPause || pending_items === true || pending_items === 'true' || pending_items === '1' || pending_items === 1 ? 1 : 0;
  const isSubmit = isPause || submit === true || submit === 'true' || submit === '1';
  const status = isSubmit ? (pendingFlag ? 'Submitted' : 'Reconciliation') : (sentBack ? 'SentBack' : 'Draft');
  const total = signoff.chargesTotal({ amount_service, amount_travel, amount_spares });
  const mode = total > 0 ? (payment_mode || null) : null;
  const reference = total > 0 ? (String(payment_reference || '').trim() || null) : null;
  if (mode && !signoff.PAYMENT_MODES.includes(mode)) return res.status(400).json({ error: 'Unknown payment mode.' });
  const handwrittenPath = req.file ? '/uploads/service-reports/' + req.file.filename : (existing ? existing.handwritten_report_path : null);

  // Mandatory fields (part D): every field is required on FINAL submission, except the attachment. A draft or a
  // pause is exempt. The customer's mobile, rating, remarks and signature come from the feedback QR, not this form.
  const visit = existing ? visitInfo(existing) : null;
  if (isSubmit && pendingFlag) {
    if (!String(pending_items_comments || '').trim()) return res.status(400).json({ error: 'Say which items are pending.' });
    if (!sentBack && !(visit && visit.open)) return res.status(400).json({ error: 'Tap "Start Visit" before pausing, so the time on site is recorded.' });
  }
  if (isSubmit && !pendingFlag) {
    const required = {
      customer_name, customer_address, contact_person, contact_no, engineer_name,
      visit_from, visit_to, days_at_site,
      machine_type, machine_capacity, type_of_visit, reason_for_visit, faults_found, action_taken,
      completion_remarks, engineer_remarks, engineer_signatory_mobile,
    };
    const missing = Object.entries(required).filter(([k, v]) => v === undefined || v === null || String(v).trim() === '').map(([k]) => k);
    if (total > 0 && !mode) missing.push('payment_mode');
    if (signoff.REFERENCE_MODES.includes(mode) && !reference) missing.push('payment_reference');
    // Times come from Start Visit (or a manager's edit); a draft typed before that existed keeps its own.
    if (!sentBack && !(visit && visit.can_submit)) {
      return res.status(400).json({ error: 'Tap "Start Visit" before submitting. For an earlier day, ask the Service HOD or Admin to enter the visit times.' });
    }
    if (missing.length) {
      return res.status(400).json({ error: `The following field(s) are required to submit the report: ${missing.join(', ')}.` });
    }
  }

  // SL. No (the printed pad's office-copy serial) - auto-generated in
  // sequence the first time a report is created for a request, never
  // editable afterwards.
  let slNo = existing ? existing.sl_no : null;
  if (!existing) slNo = nextSlNo();

  // Spares lines (multipart form field, so JSON-encoded). Draft saves never touch stock. Every Submit reconciles stock
  // with what this report already took: the old lines go back to their center, the new ones come out. Field not sent = unchanged.
  const oldSpares = existing ? db.prepare('SELECT item_id, quantity, unit_rate, service_center_id FROM service_report_spares WHERE service_report_id = ?').all(existing.id) : [];
  let spareLines = null;
  if (isSubmit && spares !== undefined) {
    try { spareLines = JSON.parse(spares); } catch (e) { return res.status(400).json({ error: 'Invalid spares list.' }); }
    spareLines = (Array.isArray(spareLines) ? spareLines : []).filter(l => l && l.item_id && Number(l.quantity) > 0)
      .map(l => ({ item_id: Number(l.item_id), quantity: Number(l.quantity), unit_rate: Number(l.unit_rate) || 0, service_center_id: Number(service_center_id) || null }));
    const key = list => list.map(l => [l.item_id, l.quantity, l.unit_rate || 0, l.service_center_id].join(':')).sort().join();
    if (key(spareLines) === key(oldSpares)) spareLines = null;
  }
  if (spareLines && spareLines.length) {
    const center = db.prepare('SELECT * FROM service_centers WHERE id = ?').get(service_center_id || 0);
    if (!center) return res.status(400).json({ error: 'Pick the service center the spares were drawn from.' });
    const qtyByItem = {};
    spareLines.forEach(l => { qtyByItem[l.item_id] = (qtyByItem[l.item_id] || 0) + l.quantity; });
    for (const itemId of Object.keys(qtyByItem)) {
      const item = db.prepare('SELECT * FROM items WHERE id = ?').get(itemId);
      if (!item) return res.status(400).json({ error: 'One of the spares no longer exists in the Item Master.' });
      const stockRow = db.prepare('SELECT quantity FROM service_center_stock WHERE service_center_id = ? AND item_id = ?').get(center.id, itemId);
      const returning = oldSpares.filter(l => l.service_center_id === center.id && l.item_id === Number(itemId)).reduce((n, l) => n + l.quantity, 0);
      const available = (stockRow ? stockRow.quantity : 0) + returning;
      if (available < qtyByItem[itemId]) {
        return res.status(400).json({ error: `Insufficient stock at ${center.name} for "${item.name}" - only ${available} ${item.unit || ''} available.` });
      }
    }
  }

  const tx = db.transaction(() => {
    let reportId;
    const extra = {
      sl_no: slNo, customer_name: customer_name || null, customer_address: customer_address || null,
      contact_person: contact_person || null, contact_no: contact_no || null, engineer_name: engineer_name || null,
      visit_from: visit_from || null, visit_to: visit_to || null, days_at_site: Number(days_at_site) || null,
      machine_type: machine_type || null, machine_capacity: machine_capacity || null, type_of_visit: type_of_visit || null,
      reason_for_visit: reason_for_visit || null, faults_found: faults_found || null, action_taken: action_taken || null,
      completion_remarks: completion_remarks || null, amount_updown_food: Number(amount_updown_food) || 0,
      engineer_remarks: engineer_remarks || null, engineer_signatory_mobile: engineer_signatory_mobile || null,
    };
    const extraCols = Object.keys(extra);
    if (existing) {
      db.prepare(`
        UPDATE service_reports SET
          pending_items=?, pending_items_comments=?, amount_travel=?, amount_service=?, amount_spares=?,
          handwritten_report_path=?, status=?, updated_at=(datetime('now','localtime')),
          ${extraCols.map(c => `${c}=?`).join(', ')}
        WHERE id=?
      `).run(
        pendingFlag, pending_items_comments||null, Number(amount_travel)||0, Number(amount_service)||0, Number(amount_spares)||0,
        handwrittenPath, status, ...extraCols.map(c => extra[c]), existing.id);
      reportId = existing.id;
    } else {
      const info = db.prepare(`
        INSERT INTO service_reports (service_request_id, employee_id,
          pending_items, pending_items_comments,
          amount_travel, amount_service, amount_spares, handwritten_report_path, status,
          ${extraCols.join(', ')})
        VALUES (?,?,?,?,?,?,?,?,?,${extraCols.map(()=>'?').join(',')})
      `).run(sr.id, sr.employee_id, pendingFlag, pending_items_comments||null,
        Number(amount_travel)||0, Number(amount_service)||0, Number(amount_spares)||0, handwrittenPath, status,
        ...extraCols.map(c => extra[c]));
      reportId = info.lastInsertRowid;
    }
    db.prepare('UPDATE service_reports SET payment_mode = ?, payment_reference = ? WHERE id = ?').run(mode, reference, reportId);
    if (spareLines) {
      const adjustStock = db.prepare('UPDATE service_center_stock SET quantity = quantity + ? WHERE service_center_id = ? AND item_id = ?');
      const insertMove = db.prepare(`INSERT INTO stock_movements (item_id, movement_type, quantity, reference, moved_by, service_center_id) VALUES (?,?,?,?,?,?)`);
      const move = (l, type) => {
        adjustStock.run(type === 'IN' ? l.quantity : -l.quantity, l.service_center_id, l.item_id);
        insertMove.run(l.item_id, type, l.quantity, 'SVC-report-' + reportId, req.user.id, l.service_center_id);
      };
      oldSpares.forEach(l => move(l, 'IN'));
      db.prepare('DELETE FROM service_report_spares WHERE service_report_id = ?').run(reportId);
      const insertSpare = db.prepare('INSERT INTO service_report_spares (service_report_id, item_id, quantity, unit_rate, service_center_id) VALUES (?,?,?,?,?)');
      spareLines.forEach(l => {
        insertSpare.run(reportId, l.item_id, l.quantity, l.unit_rate, l.service_center_id);
        move(l, 'OUT');
      });
    }
    if (isSubmit) {
      // Best-effort end-of-job geolocation (part B) - captured once, on final submit.
      const end = geo(end_lat, end_lng, end_accuracy);
      const endLat = end.lat, endLng = end.lng;
      // A final submit issues the customer's link; either kind ends the running visit segment (a correction has none).
      if (!pendingFlag) db.prepare('UPDATE service_reports SET feedback_token = COALESCE(feedback_token, ?) WHERE id = ?').run(newToken(), reportId);
      // an older draft with a typed start and no end gets the end it would have typed
      db.prepare(`UPDATE service_reports SET activity_end_time = ? WHERE id = ? AND visit_start_at IS NULL AND COALESCE(activity_end_time, '') = ''`).run(localDateTimeStr().slice(11, 16), reportId);
      if (!sentBack) closeSegment(reportId, end, localDateTimeStr(), pendingFlag ? 'pause' : 'submit', pendingFlag ? pending_items_comments : null);
      if (pendingFlag) {
        // Back into the Service HOD's queue, on hold until they resume or reassign it.
        db.prepare(`
          UPDATE service_requests SET status = 'Pending Items', reopen_reason = ?, job_status = 'OnHold',
            end_lat = ?, end_lng = ?, end_captured_at = (datetime('now','localtime'))
          WHERE id = ?
        `).run(pending_items_comments || null, endLat, endLng, sr.id);
      } else if (sentBack) {
        // A paperwork correction: the visit already ended, so keep its end time and location.
        db.prepare(`UPDATE service_requests SET status = 'PendingSignOff', job_status = 'Completed' WHERE id = ?`).run(sr.id);
      } else {
        db.prepare(`
          UPDATE service_requests SET status = 'PendingSignOff', job_status = 'Completed',
            end_lat = ?, end_lng = ?, end_captured_at = (datetime('now','localtime'))
          WHERE id = ?
        `).run(endLat, endLng, sr.id);
      }
      if (pendingFlag || !sentBack) {
        db.prepare(`
          INSERT INTO service_request_status_log (sr_id, from_status, to_status, changed_by, lat, lng)
          VALUES (?, ?, ?, ?, ?, ?)
        `).run(sr.id, sr.job_status || 'InProgress', pendingFlag ? 'OnHold' : 'Completed', req.user.id, endLat, endLng);
      }
    }
    return reportId;
  });
  const reportId = tx();
  if (isSubmit && !pendingFlag) signoff.notifySignoffPending(reportId);
  res.json({ id: reportId });
});

// Generate PDF (part D) - reuses the same puppeteer/Chrome-based pattern as
// PO PDFs (lib/poPdf.js).
router.get('/:id/report/pdf', async (req, res) => {
  const report = db.prepare(`SELECT * FROM service_reports WHERE service_request_id = ? AND id = COALESCE(?, id) ORDER BY id DESC LIMIT 1`)
    .get(req.params.id, Number(req.query.report_id) || null);
  const sr = db.prepare('SELECT * FROM service_requests WHERE id = ?').get(req.params.id);
  if (!report || !sr) return res.status(404).json({ error: 'No service report found for this SR.' });
  const spares = db.prepare(`
    SELECT s.*, i.name as item_name, i.unit FROM service_report_spares s JOIN items i ON i.id = s.item_id
    WHERE s.service_report_id = ?
  `).all(report.id);
  try {
    const gen = await generateServiceReportPdf(report, sr, getCompanySettings(), spares);
    const filename = buildDownloadFilename({
      docType: 'Service_Report',
      reference: sr.sr_no,
      partyName: report.customer_name,
      date: report.activity_date,
      version: buildVersionStamp(),
    });
    res.download(gen.outPath, filename, () => {
      fs.rm(gen.tmpDir, { recursive: true, force: true }, () => {});
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ===================== Sign-off (report status 'Reconciliation' = Pending HOD Sign-Off) =====================
const otpVerified = (r) => !!(r.feedback_submitted_at && r.customer_mobile_verified);
const reconRow = (r) => ({ ...r, feedback_token: undefined, otp_hash: undefined, otp_verified: otpVerified(r) });
router.get('/reconciliation/queue', requirePermission('service_request.manage', 'expense_voucher.approve'), (req, res) => {
  const rows = db.prepare(signoff.REPORT_SQL + " WHERE r.status = 'Reconciliation' ORDER BY r.id DESC").all();
  res.json(rows.map(r => ({ ...reconRow(r), can_sign_off: canSignOff(req.user) })));
});
function pendingReport(req, res) {
  if (!canSignOff(req.user)) { res.status(403).json({ error: 'Only the Service HOD, Management or Admin can sign off a Service Report.' }); return null; }
  const report = db.prepare('SELECT * FROM service_reports WHERE id = ?').get(req.params.reportId);
  if (!report) { res.status(404).json({ error: 'Not found' }); return null; }
  if (report.status !== 'Reconciliation') { res.status(400).json({ error: 'This report is not waiting for sign-off.' }); return null; }
  return report;
}
router.post('/reconciliation/:reportId/approve', (req, res) => {
  const report = pendingReport(req, res);
  if (!report) return;
  const reason = otpVerified(report) ? null : String((req.body || {}).override_reason || '').trim();
  if (reason === '') return res.status(400).json({ error: 'The customer has not submitted OTP feedback yet. Enter a reason to sign off without it.' });
  db.transaction(() => {
    db.prepare(`UPDATE service_reports SET status = 'Approved', signoff_by = ?, signoff_at = (datetime('now','localtime')),
      signoff_remarks = ?, updated_at = (datetime('now','localtime')) WHERE id = ?`).run(req.user.id, reason, report.id);
    if (reason) {
      db.prepare('INSERT INTO audit_log (user_id, action, entity_type, entity_id, details) VALUES (?,?,?,?,?)')
        .run(req.user.id, 'service_signoff_without_otp', 'service_report', report.id, reason);
    }
    if (report.payment_mode !== 'Not collected') signoff.postCollection(report, req.user.id);
    // Signing off closes the request (and starts the 15-day reopen window), unless it was reopened since this report.
    if (!report.superseded) {
      db.prepare(`UPDATE service_requests SET status = 'Closed', closed_at = COALESCE(closed_at, ?) WHERE id = ?`).run(localDateTimeStr(), report.service_request_id);
    }
  })();
  signoff.syncCollectionTodos();
  res.json({ ok: true });
});
router.post('/reconciliation/:reportId/send-back', (req, res) => {
  const report = pendingReport(req, res);
  if (!report) return;
  const remarks = String(req.body.remarks || '').trim();
  if (!remarks) return res.status(400).json({ error: 'Say what needs to be corrected.' });
  db.prepare(`UPDATE service_reports SET status = 'SentBack', signoff_remarks = ?, updated_at = (datetime('now','localtime')) WHERE id = ?`).run(remarks, report.id);
  signoff.notifySentBack(report.id, remarks);
  res.json({ ok: true });
});
// Admin only: undo a sign-off made in error. Not possible once Accounts has verified or the month was submitted.
router.post('/reconciliation/:reportId/unlock', (req, res) => {
  if (req.user.role_name !== 'Admin') return res.status(403).json({ error: 'Admin only.' });
  const report = db.prepare('SELECT * FROM service_reports WHERE id = ?').get(req.params.reportId);
  if (!report) return res.status(404).json({ error: 'Not found' });
  if (report.status !== 'Approved' || !report.signoff_at || report.collection_verified_at || report.superseded) {
    return res.status(400).json({ error: 'Only a signed-off, unverified report that has not been submitted or reopened can be unlocked.' });
  }
  if (db.prepare('SELECT 1 FROM service_reports WHERE service_request_id = ? AND id > ?').get(report.service_request_id, report.id)) {
    return res.status(400).json({ error: 'A later visit report exists for this request, so this earlier report cannot be unlocked.' });
  }
  const reason = String(req.body.reason || '').trim();
  if (!reason) return res.status(400).json({ error: 'A reason is required to unlock.' });
  db.transaction(() => {
    db.prepare(`UPDATE service_reports SET status = 'SentBack', signoff_remarks = ?, signoff_by = NULL, signoff_at = NULL,
      unlocked_by = ?, unlocked_at = (datetime('now','localtime')), updated_at = (datetime('now','localtime')) WHERE id = ?`).run(reason, req.user.id, report.id);
    db.prepare(`DELETE FROM finance_ledger WHERE type = 'ServiceCollection' AND reference_table = 'service_reports' AND reference_id = ?`).run(report.id);
    db.prepare(`UPDATE service_requests SET status = 'PendingSignOff', closed_at = NULL WHERE id = ?`).run(report.service_request_id);
    signoff.voidCollectionTodo(report.id);
  })();
  signoff.notifySentBack(report.id, reason);
  res.json({ ok: true });
});

// ===================== Collection verification (Accounts) =====================
router.get('/reconciliation/collections', requirePermission('service_request.manage', 'expense_voucher.approve'), (req, res) => {
  const rows = db.prepare(signoff.REPORT_SQL + ` WHERE r.signoff_at IS NOT NULL
    AND COALESCE(r.amount_service,0) + COALESCE(r.amount_travel,0) + COALESCE(r.amount_spares,0) > 0
    ORDER BY r.id DESC`).all();
  res.json(rows.map(r => ({ ...reconRow(r), can_verify: canVerifyCollection(req.user), can_unlock: req.user.role_name === 'Admin' && r.status === 'Approved' && !r.superseded })));
});
router.post('/reconciliation/:reportId/verify-collection', requirePermission('expense_voucher.approve'), (req, res) => {
  if (!canVerifyCollection(req.user)) return res.status(403).json({ error: 'Only Accounts or Admin can verify a collection.' });
  const report = db.prepare('SELECT * FROM service_reports WHERE id = ?').get(req.params.reportId);
  if (!report) return res.status(404).json({ error: 'Not found' });
  if (!report.signoff_at || !signoff.chargesTotal(report)) return res.status(400).json({ error: 'There is no signed-off collection to verify on this report.' });
  if (report.collection_verified_at) return res.status(400).json({ error: 'Already verified.' });
  signoff.verifyCollection(report, req.user.id, String(req.body.note || '').trim());
  res.json({ ok: true });
});

// ===================== Monthly Reconciliation (Supervisor/HOD -> Accounts) =====================
router.get('/reconciliation/monthly', requirePermission('service_request.manage', 'expense_voucher.approve'), (req, res) => {
  const month = req.query.month || localMonthStr();
  const rows = db.prepare(`
    SELECT sr.*, e.full_name as employee_name, req.sr_no
    FROM service_reports sr
    LEFT JOIN employees e ON e.id = sr.employee_id
    LEFT JOIN service_requests req ON req.id = sr.service_request_id
    WHERE sr.status IN ('Approved','SubmittedToAccounts') AND sr.updated_at LIKE ?
    ORDER BY sr.id DESC
  `).all(month + '%');
  const total = rows.reduce((s, r) => s + (r.amount_travel||0) + (r.amount_service||0) + (r.amount_spares||0), 0);
  res.json({ month, rows, total, submitted: rows.length > 0 && rows.every(r => r.status === 'SubmittedToAccounts') });
});
router.post('/reconciliation/monthly/:month/submit-to-accounts', requirePermission('service_request.manage', 'expense_voucher.approve'), (req, res) => {
  const month = req.params.month;
  const tx = db.transaction(() => {
    db.prepare(`
      UPDATE service_reports SET status = 'SubmittedToAccounts', submitted_to_accounts_at = (datetime('now','localtime')), submitted_to_accounts_by = ?
      WHERE status = 'Approved' AND updated_at LIKE ?
    `).run(req.user.id, month + '%');
  });
  tx();
  res.json({ ok: true });
});

// ===================== Dashboard / trends =====================
router.get('/dashboard/summary', requirePermission('service_request.manage', 'report.view_all'), (req, res) => {
  const today = localDateStr();
  const all = db.prepare('SELECT * FROM service_requests').all();
  const counts = { pending: 0, delayed: 0, ongoing: 0, held: 0, pendingItems: 0, resolved: 0, closed: 0 };
  all.forEach(r => {
    if (r.status === 'Open' || r.status === 'Scheduled') counts.pending++;
    if (r.status === 'InProgress') counts.ongoing++;
    if (r.status === 'PartsOrdered') counts.held++;
    if (r.status === 'Pending Items') counts.pendingItems++;
    if (r.status === 'Resolved') counts.resolved++;
    if (r.status === 'Closed') counts.closed++;
    if (r.scheduled_date && r.scheduled_date < today && !['Resolved','Closed','PendingSignOff'].includes(r.status)) counts.delayed++;
  });
  const trendRows = db.prepare(`SELECT created_at FROM service_requests`).all();
  const byWeek = {}, byMonth = {}, byYear = {};
  trendRows.forEach(r => {
    const d = new Date(r.created_at);
    const year = d.getFullYear();
    const month = year + '-' + String(d.getMonth() + 1).padStart(2, '0');
    const onejan = new Date(d.getFullYear(), 0, 1);
    const week = year + '-W' + String(Math.ceil((((d - onejan) / 86400000) + onejan.getDay() + 1) / 7));
    byWeek[week] = (byWeek[week] || 0) + 1;
    byMonth[month] = (byMonth[month] || 0) + 1;
    byYear[year] = (byYear[year] || 0) + 1;
  });
  res.json({ counts, total: all.length, byWeek, byMonth, byYear });
});

// ===================== Daily attendance & technician assignments (Service Reports Dashboard) =====================
// Only open SRs. One is active on date D when a report's visit_from..visit_to covers D or it is scheduled for D (unless
// that schedule is already covered by report visit dates), or it is continuing: scheduled / visited before D (D not in
// the future) and not paused or waiting. Every open SR that is not active TODAY is listed as pending closure.
// The site visit rule lives in lib/visitDays.js (shared with the tour-expense compliance summary).
// shortcut: a reschedule overwrites scheduled_date/employee_id, so a past day with no report shows the latest plan; log schedule history if that matters.
const CONTINUING_SR = ['Open', 'Scheduled', 'InProgress'];
const WAITING_SR = { PartsOrdered: 'Parts Ordered', 'Pending Items': 'Pending Items', PendingSignOff: 'Pending Sign-Off', Resolved: 'Resolved' };
const pendingReason = (s) => WAITING_SR[s.status] || (s.job_status === 'OnHold' ? 'On Hold' : s.scheduled_date ? 'Scheduled Later' : 'Unscheduled');
function dailySchedule(date) {
  const today = localDateStr();
  const srs = db.prepare(`
    SELECT s.id, s.sr_no, s.client_id, COALESCE(c.name, s.customer_name) AS customer, c.address AS location,
           s.contact_person, s.contact_phone, s.issue_description, s.status, s.job_status, s.scheduled_date,
           s.employee_id, e.full_name AS employee_name, s.created_at,
           MAX(s.created_at,
               COALESCE((SELECT MAX(created_at) FROM sr_updates WHERE sr_id = s.id), ''),
               COALESCE((SELECT MAX(changed_at) FROM service_request_status_log WHERE sr_id = s.id), ''),
               COALESCE((SELECT MAX(updated_at) FROM service_reports WHERE service_request_id = s.id), '')) AS last_updated
    FROM service_requests s
    LEFT JOIN clients c ON c.id = s.client_id
    LEFT JOIN employees e ON e.id = s.employee_id
    WHERE s.status NOT IN ('Closed','Rejected','PendingApproval')
    ORDER BY customer, s.id
  `).all();
  const reportsBySr = new Map();
  const reportRows = db.prepare(`
    SELECT r.id, r.service_request_id, r.employee_id, re.full_name AS employee_name, r.status, r.visit_from,
           COALESCE(MAX(NULLIF(r.visit_to, ''), r.visit_from), r.visit_from) AS visit_to, r.machine_type, r.machine_capacity,
           COALESCE(r.amount_travel,0) + COALESCE(r.amount_service,0) + COALESCE(r.amount_spares,0) AS amount
    FROM service_reports r LEFT JOIN employees re ON re.id = r.employee_id
    ORDER BY r.id DESC
  `).all();
  splitByVisitDays(reportRows).forEach(r => {
    if (!reportsBySr.has(r.service_request_id)) reportsBySr.set(r.service_request_id, []);
    reportsBySr.get(r.service_request_id).push(r);
  });
  const visits = [], pending = [];
  srs.forEach(s => {
    const reports = reportsBySr.get(s.id) || [];
    const current = currentReport(s);
    const planCovered = (current && current.visit_from && s.scheduled_date <= (current.visit_to || current.visit_from))
      || reports.some(r => r.visit_from && r.visit_from <= s.scheduled_date && s.scheduled_date <= r.visit_to);
    const activeOn = (d) => {
      const covering = reports.filter(r => !!r.visit_from && r.visit_from <= d && d <= r.visit_to);
      const explicit = covering.length > 0 || (s.scheduled_date === d && !planCovered);
      const continuing = d <= today && CONTINUING_SR.includes(s.status) && s.job_status !== 'OnHold' && !(s.scheduled_date > d)
        && ((!!s.scheduled_date && s.scheduled_date < d) || reports.some(r => !!r.visit_from && r.visit_from < d));
      return explicit || continuing ? { covering } : null;
    };
    // The assigned technician: always on today's view and in the pending list, otherwise only when no report names anyone.
    const entry = (covering, forToday) => {
      const techs = new Map();
      covering.forEach(r => { if (r.employee_id) techs.set(r.employee_id, r.employee_name || '-'); });
      if (s.employee_id && (forToday || !techs.size)) techs.set(s.employee_id, s.employee_name || '-');
      const shown = covering[0] || (current && reports.find(r => r.id === current.id));
      return {
        ...s, type: 'sr',
        report_status: shown ? shown.status : null, amount: shown ? shown.amount : null,
        machine_type: (shown || reports[0] || {}).machine_type, machine_capacity: (shown || reports[0] || {}).machine_capacity,
        technicians: [...techs].map(([id, name]) => ({ id, name })),
      };
    };
    const onDate = activeOn(date);
    if (onDate) {
      const startsToday = s.scheduled_date === date || onDate.covering.some(r => r.visit_from === date);
      visits.push({ ...entry(onDate.covering, date === today), timing: startsToday ? 'Scheduled Today' : 'Continuing' });
    }
    if (!activeOn(today)) {
      const age_days = Math.round((new Date(today) - new Date(String(s.created_at).slice(0, 10))) / 86400000);
      pending.push({ ...entry([], true), reason: pendingReason(s), age_days });
    }
  });
  pending.sort((a, b) => b.age_days - a.age_days);

  const engineers = db.prepare(`
    SELECT e.id, e.full_name AS name FROM site_visit_engineers sve JOIN employees e ON e.id = sve.employee_id
    WHERE sve.site_visit_id = ? ORDER BY e.full_name
  `);
  db.prepare(`
    SELECT v.*, c.name AS client_name FROM site_visits v LEFT JOIN clients c ON c.id = v.client_id
    WHERE v.arrival_date <> '' AND v.arrival_date <= ?
    ORDER BY v.site_name, v.id
  `).all(date).forEach(v => {
    if (!siteVisitOn(v, date, today)) return;
    visits.push({ type: 'site', id: v.id, client_id: v.client_id, customer: v.client_name || v.site_name, location: v.site_name,
      timing: v.arrival_date === date ? 'Scheduled Today' : 'Continuing', issue_description: v.purpose, status: v.status, arrival_date: v.arrival_date, close_date: v.close_date,
      expenses_note: v.expenses_note, report_status: null, amount: null, technicians: engineers.all(v.id) });
  });

  const groups = new Map();
  visits.forEach(v => (v.technicians.length ? v.technicians : [{ id: 0, name: 'Unassigned' }]).forEach(t => {
    if (!groups.has(t.id)) groups.set(t.id, { employee_id: t.id, name: t.name, visits: [] });
    groups.get(t.id).visits.push(v);
  }));
  const technicians = [...groups.values()].sort((a, b) => (!a.employee_id) - (!b.employee_id) || a.name.localeCompare(b.name));
  return {
    date,
    summary: {
      visits: visits.length,
      customers: new Set(visits.map(v => v.client_id || String(v.customer || '').trim().toLowerCase())).size,
      technicians: technicians.filter(t => t.employee_id).length,
      unassigned: visits.filter(v => !v.technicians.length).length,
    },
    technicians,
    pending,
  };
}
router.get('/daily-schedule', requirePermission('service_request.manage', 'report.view_all'), (req, res) => {
  const date = String(req.query.date || localDateStr());
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return res.status(400).json({ error: 'Invalid date.' });
  const schedule = dailySchedule(date);
  schedule.pending.forEach(p => { p.can_close = p.status === 'Resolved' && canSignOff(req.user); });
  res.json(schedule);
});

// ===================== Technician performance (Service Reports Dashboard) =====================
// Registered before any '/:id' route. Indian FY quarters: Q1 Apr-Jun, Q2 Jul-Sep, Q3 Oct-Dec, Q4 Jan-Mar; the
// quarter param is "<FY start year>-Q<n>" (2026-Q3 = FY2026-27 Q3 = Oct-Dec 2026).
const pad2 = (n) => String(n).padStart(2, '0');
function periodRange(kind, key) {
  if (kind === 'quarterly') {
    const m = /^(\d{4})-Q([1-4])$/.exec(key); const fy = Number(m[1]), q = Number(m[2]);
    const startMonth = 4 + (q - 1) * 3;                       // 4,7,10,13
    const y0 = startMonth > 12 ? fy + 1 : fy, m0 = ((startMonth - 1) % 12) + 1;
    const endMonth = m0 + 3, y1 = endMonth > 12 ? y0 + 1 : y0, m1 = ((endMonth - 1) % 12) + 1;
    return { key, label: `FY${fy}-${String(fy + 1).slice(2)} Q${q}`, from: `${y0}-${pad2(m0)}-01`, to: `${y1}-${pad2(m1)}-01` };
  }
  const [y, mo] = key.split('-').map(Number);
  const ny = mo === 12 ? y + 1 : y, nm = mo === 12 ? 1 : mo + 1;
  return { key, label: key, from: `${y}-${pad2(mo)}-01`, to: `${ny}-${pad2(nm)}-01` };
}
function prevPeriodKey(kind, key) {
  if (kind === 'quarterly') { const [fy, q] = key.split('-Q').map(Number); return q === 1 ? `${fy - 1}-Q4` : `${fy}-Q${q - 1}`; }
  const [y, mo] = key.split('-').map(Number); return mo === 1 ? `${y - 1}-12` : `${y}-${pad2(mo - 1)}`;
}
function currentPeriodKey(kind) {
  const t = localDateStr(), y = Number(t.slice(0, 4)), mo = Number(t.slice(5, 7));
  if (kind !== 'quarterly') return t.slice(0, 7);
  const fy = mo >= 4 ? y : y - 1, fm = mo >= 4 ? mo - 4 : mo + 8;
  return `${fy}-Q${Math.floor(fm / 3) + 1}`;
}
// Attended + collected: every Approved / SubmittedToAccounts report (a reopen adds a second one), dated by approval (updated_at,
// the same basis as the monthly reconciliation). Timed: requests whose first Start and last Completed log rows both
// exist (finish after start), counted by finish date and credited to the employee on the request's latest report.
function technicianMetricsFor(range) {
  const techs = new Map();
  const get = (id, name) => { if (!techs.has(id)) techs.set(id, { employee_id: id, name: name || '-', schedules: 0, collected: 0, timed_visits: 0, total_minutes: 0 }); return techs.get(id); };
  db.prepare(`
    SELECT r.employee_id, e.full_name AS name, COUNT(*) AS n,
           COALESCE(SUM(CASE WHEN ${signoff.RECEIVED_SQL('r')} THEN COALESCE(r.amount_travel,0) + COALESCE(r.amount_service,0) + COALESCE(r.amount_spares,0) ELSE 0 END), 0) AS collected
    FROM service_reports r LEFT JOIN employees e ON e.id = r.employee_id
    WHERE r.status IN ('Approved','SubmittedToAccounts') AND date(r.updated_at) >= ? AND date(r.updated_at) < ?
    GROUP BY r.employee_id
  `).all(range.from, range.to).forEach(r => { const t = get(r.employee_id, r.name); t.schedules = r.n; t.collected = r.collected; });
  db.prepare(`
    SELECT rep.employee_id, e.full_name AS name, COUNT(*) AS n, SUM(t.mins) AS mins FROM (
      SELECT sr.id AS sr_id,
        (julianday(MAX(CASE WHEN l.to_status = 'Completed' THEN l.changed_at END)) - julianday(MIN(CASE WHEN l.to_status = 'InProgress' THEN l.changed_at END))) * 1440 AS mins,
        date(MAX(CASE WHEN l.to_status = 'Completed' THEN l.changed_at END)) AS fin
      FROM service_requests sr JOIN service_request_status_log l ON l.sr_id = sr.id GROUP BY sr.id
    ) t
    JOIN service_reports rep ON rep.id = (SELECT MAX(x.id) FROM service_reports x WHERE x.service_request_id = t.sr_id)
    LEFT JOIN employees e ON e.id = rep.employee_id
    WHERE t.mins > 0 AND t.fin >= ? AND t.fin < ?
    GROUP BY rep.employee_id
  `).all(range.from, range.to).forEach(r => { const t = get(r.employee_id, r.name); t.timed_visits = r.n; t.total_minutes = r.mins; });
  const rows = [...techs.values()].map(t => ({ ...t, collected: Math.round(t.collected * 100) / 100,
    avg_minutes: t.timed_visits ? Math.round(t.total_minutes / t.timed_visits) : null }));
  const sum = (k) => rows.reduce((a, r) => a + r[k], 0);
  const tv = sum('timed_visits');
  return { rows, totals: { schedules: sum('schedules'), collected: Math.round(sum('collected') * 100) / 100, timed_visits: tv, avg_minutes: tv ? Math.round(sum('total_minutes') / tv) : null } };
}
router.get('/technician-metrics', requirePermission('service_request.manage', 'report.view_all'), (req, res) => {
  const kind = req.query.period === 'quarterly' ? 'quarterly' : 'monthly';
  const key = String(req.query[kind === 'quarterly' ? 'quarter' : 'month'] || currentPeriodKey(kind));
  if (!(kind === 'quarterly' ? /^\d{4}-Q[1-4]$/ : /^\d{4}-(0[1-9]|1[0-2])$/).test(key)) return res.status(400).json({ error: 'Invalid period.' });
  const selected = { ...periodRange(kind, key), ...technicianMetricsFor(periodRange(kind, key)) };
  const trend = [];
  for (let k = key, i = 0; i < (kind === 'quarterly' ? 4 : 6); i++, k = prevPeriodKey(kind, k)) {
    const r = periodRange(kind, k); trend.unshift({ key: k, label: r.label, from: r.from, to: r.to, ...technicianMetricsFor(r).totals });
  }
  res.json({ period: kind, key, label: selected.label, from: selected.from, to: selected.to, to_inclusive: db.prepare("SELECT date(?, '-1 day') AS d").get(selected.to).d, technicians: selected.rows, totals: selected.totals, trend });
});

module.exports = router;
