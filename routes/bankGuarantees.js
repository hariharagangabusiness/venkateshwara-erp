const express = require('express');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { db } = require('../db');
const { localDateStr, localDateTimeStr } = require('../lib/dateUtil');
const { authRequired, requirePermission, requireRole, canViewSoAmounts } = require('../middleware/auth');
const { stripSoAmounts } = require('../lib/soAmountMask');
const { sendMail } = require('../lib/mailer');
const { getWorkflowTemplate, renderTemplate } = require('../lib/emailTemplates');
const { formatDate } = require('../lib/dateFormat');
const { LIVE_BG_SQL, reminderDate } = require('../lib/bgStatus');
const { parseEmailList, getBgLeadDays } = require('../lib/settings');
const { resolveUploadPath } = require('../lib/paths');
const { closeSoBgTodos } = require('../lib/soBgReminders');
const { logBg, rs } = require('../lib/soHistory');
const { makeUpload } = require('../lib/upload');
const proof = require('../lib/proofAttachment');
const { closeClaimTodo } = require('../lib/bgReminderScan');
const uploadProof = makeUpload('attachments', 15);
const RELEASE_PROOF_MISSING = 'Warning: Release proof document is not attached. Please attach the bank release letter/proof (PDF or image) before marking as Released.';
const router = express.Router();
router.use(authRequired);

// Read access: bg.manage (Accounts) or report.view_all (Management/PM etc,
// same OR-list pattern used across the app for view-only roles).
const canView = requirePermission('bg.manage', 'report.view_all');
const canManage = requirePermission('bg.manage');

// ---- Orders picker (for the BG/milestone creation forms) ----
// Combined SO + PO list so one dropdown can point a BG or milestone at
// either kind of order, matching the order_type/order_id polymorphism used
// by bank_guarantees and payment_milestones.
router.get('/orders', canView, (req, res) => {
  const sos = db.prepare(`
    SELECT so.id, so.order_no, c.name as party_name, so.status
    FROM sales_orders so JOIN clients c ON c.id = so.client_id
    ORDER BY so.id DESC
  `).all().map(r => ({ order_type: 'SO', order_id: r.id, label: `${r.order_no} — ${r.party_name}`, status: r.status }));
  const pos = db.prepare(`
    SELECT po.id, po.po_no, v.name as party_name, po.status
    FROM purchase_orders po JOIN vendors v ON v.id = po.vendor_id
    ORDER BY po.id DESC
  `).all().map(r => ({ order_type: 'PO', order_id: r.id, label: `${r.po_no} — ${r.party_name}`, status: r.status }));
  res.json([...sos, ...pos]);
});

// Resolve an order_type/order_id to its linked project_id (best-effort) and
// contact email, so BG creation can auto-fill beneficiary/contact instead of
// asking for them twice.
function resolveOrderContext(orderType, orderId) {
  // LEGACY BGs (migrated historical/manual records - see routes/dataImport.js)
  // have no real Sales/Purchase Order to resolve; their beneficiary/project_id
  // were captured directly on the row at import time instead.
  if (orderType === 'LEGACY') return null;
  if (orderType === 'SO') {
    const so = db.prepare(`
      SELECT so.*, c.name as party_name, c.email as party_email
      FROM sales_orders so JOIN clients c ON c.id = so.client_id WHERE so.id = ?
    `).get(orderId);
    if (!so) return null;
    const project = db.prepare('SELECT id FROM projects WHERE sales_order_id = ?').get(orderId);
    return { orderNo: so.order_no, partyName: so.party_name, partyEmail: so.party_email, projectId: project ? project.id : null, orderValue: so.order_value, clientId: so.client_id,
      poNumber: so.po_number, poDate: so.po_date, prefillEmail: (so.contact_email || '').trim() || so.party_email };
  }
  const po = db.prepare(`
    SELECT po.*, v.name as party_name, v.email as party_email, v.po_email
    FROM purchase_orders po JOIN vendors v ON v.id = po.vendor_id WHERE po.id = ?
  `).get(orderId);
  if (!po) return null;
  let projectId = null;
  if (po.purchase_request_id) {
    const pr = db.prepare('SELECT project_id FROM purchase_requests WHERE id = ?').get(po.purchase_request_id);
    projectId = pr ? pr.project_id : null;
  }
  return { orderNo: po.po_no, partyName: po.party_name, partyEmail: po.po_email || po.party_email, projectId, orderValue: po.total_value };
}
// Where a BG's customer reminder goes: the BG's own address first, else the client / vendor master.
function bgRecipient(bg, ctx = resolveOrderContext(bg.order_type, bg.order_id)) {
  const client = bg.client_id ? db.prepare('SELECT name, email FROM clients WHERE id = ?').get(bg.client_id) : null;
  const email = String(bg.reminder_email || (ctx && ctx.partyEmail) || (client && client.email) || '').trim();
  return { email: email || null, partyName: (ctx && ctx.partyName) || (client && client.name) || bg.beneficiary || 'Sir / Madam' };
}
// Trims the address(es) in f.reminder_email in place; returns an error message for a bad one.
function cleanReminderEmail(f) {
  if (!f.reminder_email) return null;
  const { valid, invalid } = parseEmailList(f.reminder_email);
  if (invalid.length || !valid.length) return 'Reminder email is not a valid email address.';
  f.reminder_email = valid.join(', ');
  return null;
}
// A client with no email on file takes the BG's; an existing one is never overwritten.
function fillBlankClientEmail(bgId) {
  db.prepare(`UPDATE clients SET email = (SELECT reminder_email FROM bank_guarantees WHERE id = ?)
    WHERE id = (SELECT client_id FROM bank_guarantees WHERE id = ?) AND TRIM(COALESCE(email, '')) = ''`).run(bgId, bgId);
}
function logBgIssued(bgId, userId) {
  const bg = db.prepare('SELECT * FROM bank_guarantees WHERE id = ?').get(bgId);
  logBg(userId, 'issued', bg, `${rs(bg.value)}, ${bg.issuing_bank || 'bank not entered'}, valid to ${formatDate(bg.validity_expiry)}`);
}
function saveBGContact(bgId, c) {
  db.prepare('UPDATE bank_guarantees SET customer_po_no = ?, customer_po_date = ?, reminder_email = ? WHERE id = ?')
    .run(c.customer_po_no, c.customer_po_date, c.reminder_email, bgId);
  if (c.reminder_email) fillBlankClientEmail(bgId);
  closeSoBgTodos(); // the ABG / PBG To-Do for this order is done
}
router.get('/orders/:type/:id/context', canView, (req, res) => {
  const ctx = resolveOrderContext(req.params.type, req.params.id);
  if (!ctx) return res.status(404).json({ error: 'Not found' });
  // The order's value is Sales Order money: withheld from users without so.view_amounts.
  res.json(req.params.type === 'SO' && !canViewSoAmounts(req.user) ? { ...ctx, orderValue: null } : ctx);
});

// ---- Bank Guarantee Master ----
// A BG's relevant lifetime runs from issuance to release, often spanning
// years, so there's no "current month" to scope this list by the way
// Operating Expenses/Expense Vouchers can. Instead, once a BG is Released
// it's closed history rather than something Accounts needs to see day to
// day, so a plain call (no explicit status filter, and not ?all=1) returns
// only the live ones (Active/PendingRelease) - matching the dashboard's own
// "Live Bank Guarantees" framing. ?all=1 is the explicit opt-out to include
// Released BGs too.
router.get('/', canView, (req, res) => {
  const { bg_type, status, all } = req.query;
  let q = `SELECT bg.*, p.project_code, p.title as project_title, cl.name as client_name FROM bank_guarantees bg LEFT JOIN projects p ON p.id = bg.project_id LEFT JOIN clients cl ON cl.id = bg.client_id WHERE 1=1`;
  const params = [];
  if (bg_type) { q += ' AND bg.bg_type = ?'; params.push(bg_type); }
  if (status) { q += ' AND bg.status = ?'; params.push(status); }
  else if (all !== '1') { q += ` AND bg.status IN ${LIVE_BG_SQL}`; }
  q += ' ORDER BY bg.validity_expiry ASC';
  const rows = db.prepare(q).all(...params);
  // Attach a human label for the linked order (SO/PO no + party) without a
  // UNION join - order_type/order_id is polymorphic so this is simplest as
  // a per-row lookup against the small orders list.
  rows.forEach(r => {
    const ctx = resolveOrderContext(r.order_type, r.order_id);
    r.order_label = ctx ? ctx.partyName : (r.order_type === 'LEGACY' ? (r.legacy_ref || r.beneficiary || 'Legacy / manual record') : null);
    r.recipient_email = bgRecipient(r, ctx).email;
    r.order_no = ctx ? ctx.orderNo : null;
  });
  res.json(rows);
});

// Every tile is a list of ids (the count is its length), so the dashboard filters with exactly what it counted.
router.get('/summary', canView, (req, res) => {
  const today = localDateStr();
  const lead = getBgLeadDays();
  const until = localDateStr(new Date(Date.now() + lead.expiry_days * 86400000));
  const ids = (where, ...p) => db.prepare(`SELECT id FROM bank_guarantees WHERE status IN ${LIVE_BG_SQL} AND ${where}`).all(...p).map(r => r.id);
  const live = ids('1=1');
  const totals = db.prepare(`SELECT COALESCE(SUM(value),0) as live_value FROM bank_guarantees WHERE status IN ${LIVE_BG_SQL}`).get();
  const expiring = ids('validity_expiry >= ? AND validity_expiry <= ?', today, until);
  const overdue = ids("(validity_expiry < ? OR (claim_expiry IS NOT NULL AND claim_expiry != '' AND claim_expiry < ?))", today, today);
  // Same rows the Pending Reminders panel lists (PendingReview + Verified, live BGs only).
  const reminders = db.prepare(`SELECT rl.id FROM bg_reminder_log rl JOIN bank_guarantees bg ON bg.id = rl.bg_id WHERE rl.status IN ('PendingReview','Verified') AND bg.status IN ${LIVE_BG_SQL}`).all().map(r => r.id);
  // One row per live BG with a claim reminder still open, or a claim To-Do still open.
  const openTodo = db.prepare(`SELECT t.target_date, t.status, u.full_name FROM todos t LEFT JOIN users u ON u.id = t.assigned_to
    WHERE t.source_type = 'BG_CLAIM_EXPIRY' AND t.source_id = ? AND t.status != 'Completed' ORDER BY t.id DESC`);
  const openReminder = db.prepare(`SELECT id, status FROM bg_reminder_log WHERE bg_id = ? AND trigger_reason = 'ClaimExpiryApproaching' AND status IN ('PendingReview','Verified') ORDER BY id DESC`);
  const pendingEdit = db.prepare(`SELECT proposed_fields FROM bg_pending_changes WHERE bg_id = ? AND status = 'Pending' AND change_type = 'Edit'`);
  const claimActions = db.prepare(`SELECT * FROM bank_guarantees WHERE status IN ${LIVE_BG_SQL} ORDER BY claim_expiry, id`).all().map(bg => {
    const todo = openTodo.get(bg.id), reminder = openReminder.get(bg.id);
    if (!todo && !reminder) return null;
    const awaiting = pendingEdit.all(bg.id).some(c => { const f = JSON.parse(c.proposed_fields || '{}');
      return ['claim_expiry', 'validity_expiry'].some(k => k in f && f[k] !== bg[k]); });
    return { bg_id: bg.id, bg_no: bg.bg_no || '#' + bg.id, party: bg.beneficiary, claim_expiry: bg.claim_expiry,
      assigned_to_name: todo ? todo.full_name : null, todo_due: todo ? todo.target_date : null, todo_status: todo ? todo.status : null,
      reminder_id: reminder ? reminder.id : null, reminder_status: reminder ? reminder.status : null, awaiting_approval: awaiting };
  }).filter(Boolean);
  // On-time rate: only To-Dos that are done or past due; one not yet due is neither on time nor late.
  const claimHistory = db.prepare(`
    SELECT t.id, t.brief_description, t.target_date, t.status, t.completed_at, u.full_name as assigned_to_name,
      (SELECT note FROM todo_updates x WHERE x.todo_id = t.id ORDER BY x.id DESC LIMIT 1) AS last_note,
      CASE WHEN t.status = 'Completed' AND t.completed_at IS NOT NULL AND date(t.completed_at) <= t.target_date THEN 1 ELSE 0 END AS on_time
    FROM todos t LEFT JOIN users u ON u.id = t.assigned_to
    WHERE t.source_type = 'BG_CLAIM_EXPIRY' AND (t.status = 'Completed' OR t.target_date < ?)
    ORDER BY t.target_date DESC`).all(today);
  const rate = claimHistory.length ? Math.round((claimHistory.filter(t => t.on_time).length / claimHistory.length) * 100) : null;
  res.json({
    tiles: { live, value: live, expiring, overdue, reminders, claim: claimActions.map(c => c.bg_id), ontime: claimHistory.map(t => t.id) },
    live_value: totals.live_value, claim_actions: claimActions, claim_history: claimHistory, claim_compliance_rate: rate, lead_days: lead,
  });
});

router.post('/', canManage, (req, res) => {
  const { bg_no, bg_type, order_type, order_id, issuing_bank, value, issue_date, validity_expiry, claim_expiry, milestone_link } = req.body;
  if (!bg_type || !['Advance', 'Performance'].includes(bg_type)) return res.status(400).json({ error: 'bg_type must be Advance or Performance' });
  // Manual / legacy entry: no system order, just the old order number (legacy_ref) and a client. Same LEGACY shape the data importer writes (order_id 0).
  const manualRef = String(req.body.legacy_ref || req.body.order_no || '').trim();
  const isLegacy = order_type === 'LEGACY' || (!order_id && !!manualRef);
  if (!isLegacy && !order_id) return res.status(400).json({ error: 'Select a system order or enter a manual order number.' });
  if (!isLegacy && !['SO', 'PO'].includes(order_type)) return res.status(400).json({ error: 'order_type must be SO or PO' });
  const contact = {};
  for (const k of ['customer_po_no', 'customer_po_date', 'reminder_email']) contact[k] = String(req.body[k] || '').trim() || null;
  const contactErr = cleanReminderEmail(contact) || checkBGDates({ customer_po_date: contact.customer_po_date });
  if (contactErr) return res.status(400).json({ error: contactErr });
  if (isLegacy) {
    if (!manualRef) return res.status(400).json({ error: 'Select a system order or enter a manual order number.' });
    const client = req.body.client_id ? db.prepare('SELECT id, name FROM clients WHERE id = ?').get(req.body.client_id) : null;
    if (!client) return res.status(400).json({ error: 'Select the client this manual-order Bank Guarantee belongs to.' });
    if (!validity_expiry) return res.status(400).json({ error: 'validity_expiry is required' });
    const dateErr = checkBGDates({ issue_date, validity_expiry, claim_expiry }, value);
    if (dateErr) return res.status(400).json({ error: dateErr });
    const info = db.prepare(`
      INSERT INTO bank_guarantees (bg_no, bg_type, order_type, order_id, project_id, issuing_bank, beneficiary, value, issue_date, validity_expiry, claim_expiry, milestone_link, created_by, legacy_ref, client_id)
      VALUES (?,?,'LEGACY',0,NULL,?,?,?,?,?,?,?,?,?,?)
    `).run(bg_no || null, bg_type, issuing_bank || null, client.name, Number(value) || 0, issue_date || null, validity_expiry, claim_expiry || null, milestone_link || null, req.user.id, manualRef, client.id);
    saveBGContact(info.lastInsertRowid, contact);
    logBgIssued(info.lastInsertRowid, req.user.id);
    return res.json({ id: info.lastInsertRowid });
  }
  if (!validity_expiry) return res.status(400).json({ error: 'validity_expiry is required' });
  const dateErr = checkBGDates({ issue_date, validity_expiry, claim_expiry }, value);
  if (dateErr) return res.status(400).json({ error: dateErr });
  const ctx = resolveOrderContext(order_type, order_id);
  if (!ctx) return res.status(400).json({ error: 'That order no longer exists.' });
  const info = db.prepare(`
    INSERT INTO bank_guarantees (bg_no, bg_type, order_type, order_id, project_id, issuing_bank, beneficiary, value, issue_date, validity_expiry, claim_expiry, milestone_link, created_by, client_id)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
  `).run(bg_no || null, bg_type, order_type, order_id, ctx.projectId, issuing_bank || null, ctx.partyName, Number(value) || 0, issue_date || null, validity_expiry, claim_expiry || null, milestone_link || null, req.user.id, ctx.clientId || null);
  saveBGContact(info.lastInsertRowid, contact);
  logBgIssued(info.lastInsertRowid, req.user.id);
  res.json({ id: info.lastInsertRowid });
});

// Status-lifecycle transitions only (currently just "Mark Released" from
// the BG Dashboard) - NOT a general field editor. Editing the BG's own
// details (bg_no/issuing_bank/value/dates/milestone_link) goes exclusively
// through PUT /:id below, which is approval-gated; this route used to also
// accept those same fields with no such gate, which would have let anyone
// with bg.manage bypass that gate entirely by calling PATCH instead of PUT.
router.patch('/:id', canManage, uploadProof.single('file'), async (req, res) => {
  const fail = (code, error) => { proof.discard(req.file); return res.status(code).json({ error }); };
  const bg = db.prepare('SELECT * FROM bank_guarantees WHERE id = ?').get(req.params.id);
  if (!bg) return fail(404, 'Not found');
  const { status } = req.body;
  if (status === undefined) { proof.discard(req.file); return res.json({ ok: true }); }
  if (!['Active', 'PendingRelease', 'Released'].includes(status)) return fail(400, 'Invalid status.');
  if (bg.status === 'Released' && status !== 'Released') return fail(400, 'A released Bank Guarantee is closed and cannot be reopened.');
  if (status === 'Released') {
    const releaseDate = req.body.release_date || localDateStr();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(releaseDate) || isNaN(new Date(releaseDate).getTime())) return fail(400, 'Release date is not a valid date.');
    if (!req.file && !proof.hasAttachment('bank_guarantee', bg.id, 'release_letter')) return fail(400, RELEASE_PROOF_MISSING);
    if (req.file && proof.badType(req.file)) return fail(400, 'Release proof must be a PDF or an image.');
    const stored = req.file ? await proof.prepare(req.file) : null;
    db.transaction(() => {
      db.prepare(`UPDATE bank_guarantees SET status = ?, released_at = ?, released_by = ?, released_date = ?, release_comments = ? WHERE id = ?`)
        .run(status, localDateTimeStr(), req.user.id, releaseDate, req.body.release_comments || null, req.params.id);
      if (req.file) proof.insert(req.file, stored, 'bank_guarantee', bg.id, 'release_letter', req.user.id);
    })();
    // A released BG has nothing left to remind about; leaving these open kept it in Pending Reminders and the tile count.
    db.prepare(`UPDATE bg_reminder_log SET status = 'Dismissed', reviewed_by = ?, reviewed_at = ? WHERE bg_id = ? AND status IN ('PendingReview','Verified')`).run(req.user.id, localDateTimeStr(), req.params.id);
    logBg(req.user.id, 'closed', bg, `released on ${formatDate(releaseDate)}`);
    closeClaimTodo(bg.id, req.user.id, 'BG released');
  } else {
    proof.discard(req.file);
    db.prepare(`UPDATE bank_guarantees SET status = ? WHERE id = ?`).run(status, req.params.id);
    if (status !== bg.status) logBg(req.user.id, 'status_changed', bg, `${bg.status} → ${status}`);
  }
  res.json({ ok: true });
});

// ---- Edit / Delete, with an approval-gated access-control restriction ----
// A bg.manage holder (Accounts) can always REQUEST an edit or delete, but
// only an Admin's own request applies immediately - anyone else's is
// queued in bg_pending_changes and only takes effect once an Admin reviews
// it, so the live record (and its role in the claim/reminder compliance
// workflow) can't change out from under an in-flight reminder or email.
// Same convention as Item Master's edit/delete gate (routes/masters.js).
// Dates must be real YYYY-MM-DD, value not negative, and the BG cannot expire before it was issued.
function checkBGDates(f, value) {
  const ok = d => /^\d{4}-\d{2}-\d{2}$/.test(d) && !isNaN(new Date(d).getTime());
  for (const [k, label] of [['issue_date', 'Issue date'], ['validity_expiry', 'Validity expiry'], ['claim_expiry', 'Claim expiry'], ['customer_po_date', 'Customer PO date']]) {
    if (f[k] && !ok(f[k])) return label + ' is not a valid date.';
  }
  if (f.issue_date && f.validity_expiry && f.validity_expiry < f.issue_date) return 'Validity expiry cannot be before the issue date.';
  if (value !== undefined && value !== null && value !== '' && !(Number(value) >= 0)) return 'Value cannot be negative.';
  return null;
}
// legacy_ref + client_id are only editable on a manual-order (LEGACY) BG; a system order's number and client come from the order itself.
const BG_EDIT_FIELDS = ['bg_no', 'issuing_bank', 'value', 'issue_date', 'validity_expiry', 'claim_expiry', 'milestone_link', 'legacy_ref', 'client_id', 'customer_po_no', 'customer_po_date', 'reminder_email'];

// A BG that already has real activity against it - a reminder ever raised,
// a notification, a Finance claim-filing to-do, or a scanned document -
// can't be deleted outright. Unlike vendor/item delete, there's no
// "Discontinued"-style soft fallback state for a BG, so this blocks the
// delete entirely rather than downgrading it, on the same "protect the
// audit trail" reasoning.
function bgHasActivity(bgId) {
  const counts = [
    db.prepare(`SELECT COUNT(*) as n FROM bg_reminder_log WHERE bg_id = ?`).get(bgId).n,
    db.prepare(`SELECT COUNT(*) as n FROM notifications WHERE source_type IN ('BG_EXPIRY','BG_CLAIM_EXPIRY') AND source_id = ?`).get(bgId).n,
    db.prepare(`SELECT COUNT(*) as n FROM todos WHERE source_type = 'BG_CLAIM_EXPIRY' AND source_id = ?`).get(bgId).n,
    db.prepare(`SELECT COUNT(*) as n FROM attachments WHERE entity_type = 'bank_guarantee' AND entity_id = ?`).get(bgId).n,
  ];
  return counts.some(n => n > 0);
}
// "value ₹1 → ₹2, valid to a → b" for the fields an edit changes.
function bgChanges(bg, fields) {
  const show = { value: rs, validity_expiry: (v) => (v ? formatDate(v) : '-'), claim_expiry: (v) => (v ? formatDate(v) : '-') };
  const label = { bg_no: 'BG number', issuing_bank: 'bank', value: 'value', validity_expiry: 'valid to', claim_expiry: 'claim by' };
  return Object.entries(label).filter(([k]) => fields[k] !== undefined && String(fields[k] ?? '') !== String(bg[k] ?? ''))
    .map(([k, l]) => `${l} ${(show[k] || ((v) => v || '-'))(bg[k])} → ${(show[k] || ((v) => v || '-'))(fields[k])}`).join(', ') || 'details updated';
}
function applyBGEdit(bgId, fields, userId, approved) {
  const existing = db.prepare('SELECT * FROM bank_guarantees WHERE id = ?').get(bgId);
  const sets = BG_EDIT_FIELDS.map(c => `${c}=?`).join(',');
  const values = BG_EDIT_FIELDS.map(c => (fields[c] !== undefined ? fields[c] : existing[c]));
  db.prepare(`UPDATE bank_guarantees SET ${sets} WHERE id=?`).run(...values, bgId);
  // Keep the denormalised beneficiary name in step with the client on a manual-order BG.
  if (existing.order_type === 'LEGACY' && fields.client_id) {
    const c = db.prepare('SELECT name FROM clients WHERE id = ?').get(fields.client_id);
    if (c) db.prepare('UPDATE bank_guarantees SET beneficiary = ? WHERE id = ?').run(c.name, bgId);
  }
  if (fields.reminder_email) fillBlankClientEmail(bgId);
  // A later claim date settles the old deadline; the scan raises a fresh reminder and To-Do when the new one is near.
  if (fields.claim_expiry && existing.claim_expiry && fields.claim_expiry > existing.claim_expiry) {
    closeClaimReminders(bgId, existing.claim_expiry, userId);
    closeClaimTodo(bgId, userId, `Claim date extended to ${formatDate(fields.claim_expiry)}`);
  }
  const now = db.prepare('SELECT * FROM bank_guarantees WHERE id = ?').get(bgId);
  const extended = existing.validity_expiry && now.validity_expiry > existing.validity_expiry;
  logBg(userId, approved ? 'edit_approved' : extended ? 'extended' : 'edited', now, bgChanges(existing, fields));
  if (approved && extended) logBg(userId, 'extended', now, `valid to ${formatDate(existing.validity_expiry)} → ${formatDate(now.validity_expiry)}`);
}
function closeClaimReminders(bgId, claimDate, userId) {
  db.prepare(`UPDATE bg_reminder_log SET status = 'Dismissed', reviewed_by = ?, reviewed_at = ?, closed_for_date = ?
    WHERE bg_id = ? AND trigger_reason = 'ClaimExpiryApproaching' AND status IN ('PendingReview','Verified')`).run(userId, localDateTimeStr(), claimDate, bgId);
}
// Dismissing a claim action closes the reminder and the To-Do together, and needs a note. History gets no note text (it may quote money).
function dismissClaim(req, res, bgId) {
  const bg = db.prepare('SELECT * FROM bank_guarantees WHERE id = ?').get(bgId);
  if (!bg) return res.status(404).json({ error: 'Not found' });
  const note = String((req.body && req.body.note) || '').trim();
  if (!note) return res.status(400).json({ error: 'Enter a note saying why this claim action is being dismissed.' });
  const open = db.prepare(`SELECT 1 FROM bg_reminder_log WHERE bg_id = ? AND trigger_reason = 'ClaimExpiryApproaching' AND status IN ('PendingReview','Verified')
    UNION ALL SELECT 1 FROM todos WHERE source_type = 'BG_CLAIM_EXPIRY' AND source_id = ? AND status != 'Completed'`).get(bg.id, bg.id);
  if (!open) return res.status(400).json({ error: 'There is no open claim action on this Bank Guarantee.' });
  db.transaction(() => {
    closeClaimReminders(bg.id, bg.claim_expiry, req.user.id);
    closeClaimTodo(bg.id, req.user.id, 'Dismissed: ' + note);
    db.prepare('INSERT INTO audit_log (user_id, action, entity_type, entity_id, details) VALUES (?,?,?,?,?)').run(req.user.id, 'bg_claim_dismissed', 'bank_guarantee', bg.id, note);
  })();
  logBg(req.user.id, 'claim_dismissed', bg, 'claim reminder dismissed (note on file)');
  res.json({ ok: true });
}
router.post('/:id/claim-dismiss', canManage, (req, res) => dismissClaim(req, res, req.params.id));

function canDeleteBG(bg) {
  return bg.status === 'Active' && !bgHasActivity(bg.id);
}
// bg_pending_changes.bg_id is a hard FK (no ON DELETE CASCADE), so any row
// referencing this BG - including past Approved/Rejected requests kept
// only as history - would otherwise block the delete outright. Once the
// BG itself is actually gone there's nothing left for those rows to be
// history of, so they're cleared in the same transaction.
function deleteBGCompletely(bgId) {
  const tx = db.transaction(() => {
    db.prepare('DELETE FROM bg_pending_changes WHERE bg_id = ?').run(bgId);
    db.prepare('DELETE FROM bank_guarantees WHERE id = ?').run(bgId);
  });
  tx();
}

router.put('/:id', canManage, (req, res) => {
  const existing = db.prepare('SELECT * FROM bank_guarantees WHERE id = ?').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Not found' });
  if (existing.status === 'Released') return res.status(400).json({ error: 'This Bank Guarantee has been released and is closed - it can no longer be edited.' });
  const fields = {};
  BG_EDIT_FIELDS.forEach(c => { if (req.body[c] !== undefined) fields[c] = req.body[c] || null; });
  if (existing.order_type !== 'LEGACY') { delete fields.legacy_ref; delete fields.client_id; }
  else {
    if ('legacy_ref' in fields) { fields.legacy_ref = String(fields.legacy_ref || '').trim(); if (!fields.legacy_ref) return res.status(400).json({ error: 'Enter the manual order number.' }); }
    if ('client_id' in fields && !db.prepare('SELECT 1 FROM clients WHERE id = ?').get(fields.client_id)) return res.status(400).json({ error: 'Select a valid client.' });
  }
  if ('validity_expiry' in fields && !fields.validity_expiry) return res.status(400).json({ error: 'validity_expiry is required' });
  if ('value' in fields) fields.value = Number(fields.value) || 0;
  const emailErr = cleanReminderEmail(fields);
  if (emailErr) return res.status(400).json({ error: emailErr });
  const dateErr = checkBGDates({
    issue_date: 'issue_date' in fields ? fields.issue_date : existing.issue_date,
    validity_expiry: 'validity_expiry' in fields ? fields.validity_expiry : existing.validity_expiry,
    claim_expiry: 'claim_expiry' in fields ? fields.claim_expiry : existing.claim_expiry,
    customer_po_date: fields.customer_po_date,
  }, 'value' in fields ? fields.value : undefined);
  if (dateErr) return res.status(400).json({ error: dateErr });
  if (req.user.role_name === 'Admin') {
    applyBGEdit(existing.id, fields, req.user.id);
    return res.json({ ok: true, applied: true });
  }
  db.prepare(`INSERT INTO bg_pending_changes (bg_id, change_type, proposed_fields, requested_by) VALUES (?,'Edit',?,?)`)
    .run(existing.id, JSON.stringify(fields), req.user.id);
  logBg(req.user.id, 'edit_requested', existing, bgChanges(existing, fields));
  res.json({ ok: true, applied: false, message: 'Change submitted for approval - the Bank Guarantee stays as-is until an Admin reviews it.' });
});

router.delete('/:id', canManage, (req, res) => {
  const existing = db.prepare('SELECT * FROM bank_guarantees WHERE id = ?').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Not found' });
  if (!canDeleteBG(existing)) {
    return res.status(400).json({ error: 'This Bank Guarantee has activity on file (a reminder, notification, to-do, or scanned document) or is past its initial Active status, so it can no longer be deleted - it can still be edited or marked Released.' });
  }
  if (req.user.role_name === 'Admin') {
    deleteBGCompletely(existing.id);
    logBg(req.user.id, 'deleted', existing);
    return res.json({ ok: true, applied: true, deleted: true });
  }
  db.prepare(`INSERT INTO bg_pending_changes (bg_id, change_type, requested_by) VALUES (?,'Delete',?)`).run(existing.id, req.user.id);
  logBg(req.user.id, 'edit_requested', existing, 'delete requested');
  res.json({ ok: true, applied: false, message: 'Delete request submitted for approval.' });
});

// Returns the BG's full current row (bg.*) alongside proposed_fields, so the
// review UI can show a before/after comparison, not just the terse "field:
// value" list of what changed. c.id is aliased to change_id - bare c.*
// followed by bg.* would let bg.id silently overwrite the pending-change id.
router.get('/pending-changes', canManage, (req, res) => {
  const rows = db.prepare(`
    SELECT c.id as change_id, c.change_type, c.proposed_fields, c.requested_by, c.requested_at, c.bg_id,
      bg.*, p.project_code, p.title as project_title, u.full_name as requested_by_name
    FROM bg_pending_changes c JOIN bank_guarantees bg ON bg.id = c.bg_id
    LEFT JOIN projects p ON p.id = bg.project_id LEFT JOIN users u ON u.id = c.requested_by
    WHERE c.status = 'Pending' ORDER BY c.id DESC
  `).all();
  // Same order-context lookup GET / already uses for its own list, so the
  // approver sees which real order this BG is against without having to
  // leave the review queue and cross-reference the main BG list by bg_no.
  rows.forEach(r => {
    const ctx = resolveOrderContext(r.order_type, r.order_id);
    r.order_label = ctx ? ctx.partyName : (r.order_type === 'LEGACY' ? (r.legacy_ref || r.beneficiary || 'Legacy / manual record') : null);
    // Approvers read names, not ids: the current and proposed client are resolved here for the comparison table.
    r.client_name = r.client_id ? (db.prepare('SELECT name FROM clients WHERE id = ?').get(r.client_id) || {}).name || null : null;
    const proposed = r.change_type === 'Edit' ? JSON.parse(r.proposed_fields || '{}') : {};
    r.proposed_client_name = proposed.client_id ? (db.prepare('SELECT name FROM clients WHERE id = ?').get(proposed.client_id) || {}).name || null : null;
  });
  res.json(rows);
});
router.post('/pending-changes/:id/approve', requireRole('Admin'), (req, res) => {
  const change = db.prepare('SELECT * FROM bg_pending_changes WHERE id = ?').get(req.params.id);
  if (!change) return res.status(404).json({ error: 'Not found' });
  if (change.status !== 'Pending') return res.status(400).json({ error: 'Already reviewed.' });
  if (change.change_type === 'Delete') {
    const bg = db.prepare('SELECT * FROM bank_guarantees WHERE id = ?').get(change.bg_id);
    if (!bg) return res.status(400).json({ error: 'This Bank Guarantee no longer exists.' });
    if (!canDeleteBG(bg)) {
      return res.status(400).json({ error: 'This Bank Guarantee now has activity on file and can no longer be deleted - reject this request instead.' });
    }
    // deleteBGCompletely() also removes this very change_type='Delete' row
    // (bg_pending_changes.bg_id is a hard FK) - there's nothing left to
    // mark Approved afterward, so return here instead of falling through
    // to the shared "mark Approved" update below.
    deleteBGCompletely(change.bg_id);
    logBg(req.user.id, 'deleted', bg, 'delete request approved');
    return res.json({ ok: true });
  }
  const bg = db.prepare('SELECT * FROM bank_guarantees WHERE id = ?').get(change.bg_id);
  if (!bg) return res.status(400).json({ error: 'This Bank Guarantee no longer exists.' });
  if (bg.status === 'Released') return res.status(400).json({ error: 'This Bank Guarantee has since been released and is closed - reject this request instead.' });
  applyBGEdit(change.bg_id, JSON.parse(change.proposed_fields || '{}'), req.user.id, true);
  db.prepare(`UPDATE bg_pending_changes SET status='Approved', reviewed_by=?, reviewed_at=(datetime('now','localtime')) WHERE id=?`).run(req.user.id, change.id);
  res.json({ ok: true });
});
router.post('/pending-changes/:id/reject', requireRole('Admin'), (req, res) => {
  const change = db.prepare('SELECT * FROM bg_pending_changes WHERE id = ?').get(req.params.id);
  if (!change) return res.status(404).json({ error: 'Not found' });
  if (change.status !== 'Pending') return res.status(400).json({ error: 'Already reviewed.' });
  db.prepare(`UPDATE bg_pending_changes SET status='Rejected', reviewed_by=?, reviewed_at=(datetime('now','localtime')), review_note=? WHERE id=?`)
    .run(req.user.id, (req.body && req.body.review_note) || null, change.id);
  const rejected = db.prepare('SELECT * FROM bank_guarantees WHERE id = ?').get(change.bg_id);
  if (rejected) logBg(req.user.id, 'edit_rejected', rejected, `${change.change_type} request rejected`);
  res.json({ ok: true });
});

// ---- Payment Milestones ----
router.get('/milestones', canView, (req, res) => {
  const { order_type, order_id } = req.query;
  if (!order_type || !order_id) return res.status(400).json({ error: 'order_type and order_id are required' });
  const rows = db.prepare('SELECT * FROM payment_milestones WHERE order_type = ? AND order_id = ? ORDER BY id').all(order_type, order_id);
  // A Sales Order milestone amount is SO money (a bypass via the Proforma / Milestone SO dropdown otherwise).
  res.json(order_type === 'SO' && !canViewSoAmounts(req.user) ? stripSoAmounts(rows) : rows);
});
router.post('/milestones', canManage, (req, res) => {
  const { order_type, order_id, milestone_name, due_type, due_date, linked_event, percentage, amount } = req.body;
  if (!order_type || !order_id) return res.status(400).json({ error: 'order_type and order_id are required' });
  if (!milestone_name) return res.status(400).json({ error: 'milestone_name is required' });
  if (order_type === 'SO' && !canViewSoAmounts(req.user)) return res.status(403).json({ error: 'Access denied: Sales Order amounts are restricted (missing permission so.view_amounts)' });
  const info = db.prepare(`
    INSERT INTO payment_milestones (order_type, order_id, milestone_name, due_type, due_date, linked_event, percentage, amount, created_by)
    VALUES (?,?,?,?,?,?,?,?,?)
  `).run(order_type, order_id, milestone_name, due_type || 'Date', due_date || null, linked_event || null, percentage || null, amount || null, req.user.id);
  res.json({ id: info.lastInsertRowid });
});
router.patch('/milestones/:id', canManage, (req, res) => {
  const m = db.prepare('SELECT id FROM payment_milestones WHERE id = ?').get(req.params.id);
  if (!m) return res.status(404).json({ error: 'Not found' });
  const { status } = req.body;
  if (status) db.prepare('UPDATE payment_milestones SET status = ? WHERE id = ?').run(status, req.params.id);
  res.json({ ok: true });
});

// ---- Reminders (two-step: internal verify, then customer email) ----
router.get('/reminders', canView, (req, res) => {
  const { status } = req.query;
  let q = `
    SELECT rl.*, bg.bg_no, bg.bg_type, bg.value, bg.validity_expiry, bg.claim_expiry, bg.issue_date, bg.issuing_bank, bg.order_type, bg.order_id, bg.beneficiary,
      bg.client_id, bg.legacy_ref, bg.customer_po_no, bg.customer_po_date, bg.reminder_email
    FROM bg_reminder_log rl JOIN bank_guarantees bg ON bg.id = rl.bg_id WHERE bg.status IN ${LIVE_BG_SQL}
  `;
  const params = [];
  if (status) { q += ' AND rl.status = ?'; params.push(status); }
  q += ' ORDER BY rl.triggered_at DESC';
  const rows = db.prepare(q).all(...params);
  rows.forEach(r => { const ctx = resolveOrderContext(r.order_type, r.order_id); r.order_label = ctx ? ctx.partyName : null; r.recipient_email = bgRecipient(r, ctx).email; });
  res.json(rows);
});

// Step 1: internal verification by a finance team member.
router.post('/reminders/:id/verify', canManage, (req, res) => {
  const log = db.prepare('SELECT * FROM bg_reminder_log WHERE id = ?').get(req.params.id);
  if (!log) return res.status(404).json({ error: 'Not found' });
  if (log.status !== 'PendingReview') return res.status(400).json({ error: `Already ${log.status}` });
  db.prepare(`UPDATE bg_reminder_log SET status = 'Verified', reviewed_by = ?, reviewed_at = ? WHERE id = ?`)
    .run(req.user.id, localDateTimeStr(), req.params.id);
  db.prepare(`UPDATE notifications SET is_read = 1 WHERE source_type = 'BG_EXPIRY' AND source_id = ?`).run(log.bg_id);
  res.json({ ok: true });
});

// Step 2: 1-click email to the customer/vendor, only reachable after Verified.
router.post('/reminders/:id/send-email', canManage, async (req, res) => {
  const log = db.prepare('SELECT * FROM bg_reminder_log WHERE id = ?').get(req.params.id);
  if (!log) return res.status(404).json({ error: 'Not found' });
  if (log.status !== 'Verified') return res.status(400).json({ error: 'This reminder must be internally verified before an email can be sent.' });
  const bg = db.prepare('SELECT * FROM bank_guarantees WHERE id = ?').get(log.bg_id);
  const { email: toAddress, partyName } = bgRecipient(bg);
  if (!toAddress) return res.status(400).json({ error: 'No email on file. Edit this Bank Guarantee and add a Reminder Email.' });
  const bgNo = bg.bg_no || '#' + bg.id;
  const { subject, body } = renderTemplate(getWorkflowTemplate('bg_customer_followup', 'bg_customer_followup'), {
    party_name: partyName, bg_no: bgNo, bg_type: bg.bg_type, bg_value: bg.value, validity_expiry: formatDate(bg.validity_expiry),
    claim_expiry: formatDate(bg.claim_expiry) || '-', issue_date: formatDate(bg.issue_date) || '-', issuing_bank: bg.issuing_bank || '-', beneficiary: bg.beneficiary || '-',
    release_condition: bg.milestone_link || '-', release_condition_block: bg.milestone_link ? `Release condition on file: ${bg.milestone_link}.\n\n` : '',
  });
  const result = await sendMail({
    to: toAddress,
    subject, text: body,
    workflow: 'bg_customer_followup',
  });
  if (!result.sent) return res.json({ ok: false, sent: false, message: result.reason });
  db.prepare(`UPDATE bg_reminder_log SET status = 'EmailSent', email_sent_to = ?, email_sent_at = ?, closed_for_date = ? WHERE id = ?`)
    .run(toAddress, localDateTimeStr(), reminderDate(bg, log.trigger_reason), req.params.id);
  db.prepare(`UPDATE bank_guarantees SET status = 'PendingRelease' WHERE id = ? AND status = 'Active'`).run(bg.id);
  if (bg.status === 'Active') logBg(req.user.id, 'status_changed', bg, 'Active → PendingRelease (release reminder emailed to the customer)');
  res.json({ ok: true, sent: true, to: toAddress });
});

router.post('/reminders/:id/dismiss', canManage, (req, res) => {
  const log = db.prepare('SELECT bg_id, trigger_reason FROM bg_reminder_log WHERE id = ?').get(req.params.id);
  if (!log) return res.status(404).json({ error: 'Not found' });
  if (log.trigger_reason === 'ClaimExpiryApproaching') return dismissClaim(req, res, log.bg_id);
  const bg = db.prepare('SELECT validity_expiry, claim_expiry FROM bank_guarantees WHERE id = ?').get(log.bg_id);
  db.prepare(`UPDATE bg_reminder_log SET status = 'Dismissed', reviewed_by = ?, reviewed_at = ?, closed_for_date = ? WHERE id = ?`)
    .run(req.user.id, localDateTimeStr(), reminderDate(bg, log.trigger_reason), req.params.id);
  res.json({ ok: true });
});

// ---- In-app notifications (generic - also carries PO/SO delivery alerts) ----
router.get('/notifications', authRequired, (req, res) => {
  const rows = db.prepare(`
    SELECT * FROM notifications WHERE (user_id IS NULL OR user_id = ?) ORDER BY created_at DESC LIMIT 50
  `).all(req.user.id);
  res.json(rows);
});
// Own (or broadcast) notifications only - mark-read used to accept any id from any user.
router.post('/notifications/read-all', authRequired, (req, res) => {
  db.prepare('UPDATE notifications SET is_read = 1 WHERE (user_id IS NULL OR user_id = ?) AND is_read = 0').run(req.user.id);
  res.json({ ok: true });
});
router.post('/notifications/:id/read', authRequired, (req, res) => {
  db.prepare('UPDATE notifications SET is_read = 1 WHERE id = ? AND (user_id IS NULL OR user_id = ?)').run(req.params.id, req.user.id);
  res.json({ ok: true });
});

// Manual trigger for the scan job (also run on a timer from server.js) -
// lets Finance force a re-scan instead of waiting for the next 6-hour tick.
router.post('/scan', canManage, async (req, res) => {
  const { runScan } = require('../lib/bgReminderScan');
  const { emailPromise, ...result } = runScan();
  result.email = await emailPromise;
  res.json(result);
});

// ---- One-time migration helper: export just the BG attachments ----
// A full server backup (whole DB via VACUUM INTO + the entire uploads
// folder) can need more free disk than a host actually has just to recover
// a handful of Bank Guarantee scans from an old environment - this exports
// only the attachment rows for entity_type='bank_guarantee' plus their
// physical files, as a small tar.gz. Pair with
// scripts/import-bg-attachments-bundle.js on the destination server.
router.get('/export-attachments', requireRole('Admin'), (req, res) => {
  const rows = db.prepare(`
    SELECT a.file_path, a.original_name, a.uploaded_at, bg.bg_no
    FROM attachments a JOIN bank_guarantees bg ON bg.id = a.entity_id
    WHERE a.entity_type = 'bank_guarantee'
  `).all();

  const slug = 'bg-attachments-' + Date.now();
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), slug + '-'));
  const filesDir = path.join(workDir, 'files');
  fs.mkdirSync(filesDir, { recursive: true });

  const manifest = [];
  const skipped = [];
  for (const row of rows) {
    const abs = resolveUploadPath(row.file_path);
    if (!fs.existsSync(abs)) { skipped.push({ bg_no: row.bg_no, original_name: row.original_name, error: 'file missing on disk' }); continue; }
    const storedFilename = path.basename(abs);
    try {
      fs.copyFileSync(abs, path.join(filesDir, storedFilename));
      manifest.push({ bg_no: row.bg_no, original_name: row.original_name, uploaded_at: row.uploaded_at, stored_filename: storedFilename });
    } catch (e) {
      skipped.push({ bg_no: row.bg_no, original_name: row.original_name, error: e.message });
    }
  }
  fs.writeFileSync(path.join(workDir, 'manifest.json'), JSON.stringify({ manifest, skipped }, null, 2));

  const archivePath = workDir + '.tar.gz';
  try {
    // relative names: GNU tar (Git Bash on Windows) reads "C:\..." as a remote host
    execFileSync('tar', ['-czf', path.basename(archivePath), path.basename(workDir)], { cwd: path.dirname(workDir) });
  } catch (e) {
    fs.rmSync(workDir, { recursive: true, force: true });
    return res.status(500).json({ error: 'Could not create export archive: ' + e.message });
  }
  fs.rmSync(workDir, { recursive: true, force: true });

  res.download(archivePath, 'bg-attachments-export.tar.gz', () => {
    fs.rm(archivePath, { force: true }, () => {});
  });
});

module.exports = router;
