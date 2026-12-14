// Service Report sign-off (Service HOD / Management / Admin) and the Accounts collection check that follows it.
// report.status: Draft -> Submitted (pending items) | Reconciliation (= Pending HOD Sign-Off) -> Approved | SentBack.
const { db } = require('../db');
const { localDateStr } = require('./dateUtil');
const { getEmailChannel, getWorkflowChannel } = require('./settings');
const { EFFECTIVE_HOD_SQL } = require('./hodDelegation');
const { autoCompleteSystemTodos } = require('./systemTodos');

const PAYMENT_MODES = ['Cash', 'UPI', 'Bank', 'Cheque', 'Not collected'];
const REFERENCE_MODES = ['UPI', 'Bank', 'Cheque']; // these need a reference number
const TODO_TYPE = 'SVC_COLLECTION';
const TODO_DUE_DAYS = 3;

// Customer charges. Up/Down & Food is the technician's own expense, reviewed under Tour Expenses.
const chargesTotal = r => Math.round(((Number(r.amount_service) || 0) + (Number(r.amount_travel) || 0) + (Number(r.amount_spares) || 0)) * 100) / 100;
// Money that actually came in: a 'Not collected' report counts only once Accounts has verified it.
const RECEIVED_SQL = (a) => `(COALESCE(${a}.payment_mode,'') != 'Not collected' OR ${a}.collection_verified_at IS NOT NULL)`;

const REPORT_SQL = `SELECT r.*, q.sr_no, COALESCE(c.name, r.customer_name, q.customer_name) AS customer, e.full_name AS technician,
    so.full_name AS signoff_by_name, cv.full_name AS verified_by_name
  FROM service_reports r JOIN service_requests q ON q.id = r.service_request_id
  LEFT JOIN clients c ON c.id = q.client_id LEFT JOIN employees e ON e.id = r.employee_id
  LEFT JOIN users so ON so.id = r.signoff_by LEFT JOIN users cv ON cv.id = r.collection_verified_by`;
const reportById = id => db.prepare(REPORT_SQL + ' WHERE r.id = ?').get(id);

function details(r) {
  const rs = n => 'Rs. ' + (Number(n) || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 });
  return [
    `SR No: ${r.sr_no}`,
    `Report No: ${r.sl_no || r.id}`,
    `Customer: ${r.customer || '-'}`,
    `Technician: ${r.technician || '-'}`,
    `Service charge: ${rs(r.amount_service)}`,
    `Travel: ${rs(r.amount_travel)}`,
    `Spares: ${rs(r.amount_spares)}`,
    `Total: ${rs(chargesTotal(r))}`,
    `Payment mode: ${r.payment_mode || '-'}`,
    `Payment reference: ${r.payment_reference || '-'}`,
  ].join('\n');
}

const serviceHods = () => db.prepare(`SELECT u.id, u.email FROM users u JOIN roles ro ON ro.id = u.role_id
  WHERE ro.name = 'Service' AND ${EFFECTIVE_HOD_SQL('u')} AND u.is_active = 1`).all();
const accountsHods = () => db.prepare(`SELECT u.id, u.email FROM users u JOIN roles ro ON ro.id = u.role_id
  WHERE ro.name = 'Accounts' AND ${EFFECTIVE_HOD_SQL('u')} AND u.is_active = 1 ORDER BY u.id`).all();

function notify(userId, sourceType, sourceId, message) {
  db.prepare('INSERT INTO notifications (user_id, source_type, source_id, message) VALUES (?,?,?,?)').run(userId, sourceType, sourceId, message);
}

// shortcut: one send attempt, a failed mail is only logged (the To-Do / notification still exists); add a retry stamp if mails get lost.
function email(workflow, users, vars) {
  setImmediate(async () => {
    try {
      const to = users.map(u => String(u.email || '').trim()).filter(Boolean);
      const chan = getEmailChannel(getWorkflowChannel(workflow)) || {};
      if (!to.length && !(chan.extra_recipients || []).length) return;
      const { getWorkflowTemplate, renderTemplate } = require('./emailTemplates');
      const { subject, body } = renderTemplate(getWorkflowTemplate(workflow, workflow), vars);
      await require('./mailer').sendMail({ to: to.join(', '), skipDefaultCc: true, workflow, subject, text: body });
    } catch (e) { console.error(`[${workflow}] email failed:`, e.message); }
  });
}

function notifySignoffPending(reportId) {
  const r = reportById(reportId);
  const hods = serviceHods();
  hods.forEach(u => notify(u.id, 'SERVICE_SIGNOFF', r.id, `Service Report for ${r.sr_no} (${r.customer || '-'}) is waiting for your sign-off.`));
  email('service_signoff_pending', hods, { sr_no: r.sr_no, customer_name: r.customer || '-', technician_name: r.technician || '-', report_details: details(r) });
}

function notifySentBack(reportId, remarks) {
  const r = reportById(reportId);
  db.prepare('SELECT id FROM users WHERE employee_id = ? AND is_active = 1').all(r.employee_id)
    .forEach(u => notify(u.id, 'SERVICE_SENTBACK', r.id, `Service Report for ${r.sr_no} was sent back: ${remarks}`));
}

// State based: run after a sign-off and on the 6-hourly scan, so a missing Accounts HOD is picked up later.
function syncCollectionTodos() {
  const hod = accountsHods()[0];
  if (!hod) return;
  const due = db.prepare(REPORT_SQL + ` WHERE r.signoff_at IS NOT NULL AND r.status IN ('Approved','SubmittedToAccounts')
    AND r.collection_verified_at IS NULL
    AND COALESCE(r.amount_service,0) + COALESCE(r.amount_travel,0) + COALESCE(r.amount_spares,0) > 0
    AND NOT EXISTS (SELECT 1 FROM todos t WHERE t.source_type = '${TODO_TYPE}' AND t.source_id = r.id)`).all();
  for (const r of due) {
    const brief = `Verify collection - ${r.sr_no} (${r.customer || 'customer'})${r.payment_mode === 'Not collected' ? ' - NOT COLLECTED' : ''}`;
    const info = db.prepare(`INSERT INTO todos (hod_id, assigned_to, start_date, target_date, brief_description, details, priority, source_type, source_id)
      VALUES (?,?,?,?,?,?,'High',?,?)`).run(hod.id, hod.id, localDateStr(), localDateStr(new Date(Date.now() + TODO_DUE_DAYS * 86400000)),
      brief, `${details(r)}\nMark it Verified on the Reconciliation page.`, TODO_TYPE, r.id);
    notify(hod.id, 'TODO_ASSIGNED', info.lastInsertRowid, `New To-Do assigned to you: ${brief}`);
    email('service_collection_due', accountsHods(), { sr_no: r.sr_no, customer_name: r.customer || '-', technician_name: r.technician || '-', report_details: details(r) });
  }
}

// ServiceCollection inflow, at most once per report.
function postCollection(report, userId) {
  const total = chargesTotal(report);
  if (!total || db.prepare(`SELECT 1 FROM finance_ledger WHERE type = 'ServiceCollection' AND reference_table = 'service_reports' AND reference_id = ?`).get(report.id)) return;
  const emp = db.prepare('SELECT department_id FROM employees WHERE id = ?').get(report.employee_id);
  db.prepare(`INSERT INTO finance_ledger (type, reference_table, reference_id, department_id, amount, direction, description, created_by)
    VALUES ('ServiceCollection', 'service_reports', ?, ?, ?, 'Inflow', 'Service report amount approved', ?)`)
    .run(report.id, emp ? emp.department_id : null, total, userId);
}

function verifyCollection(report, userId, note) {
  db.transaction(() => {
    db.prepare(`UPDATE service_reports SET collection_verified_by = ?, collection_verified_at = (datetime('now','localtime')), collection_verify_note = ? WHERE id = ?`)
      .run(userId, note || null, report.id);
    postCollection(report, userId); // a 'Not collected' report has no inflow until now
    autoCompleteSystemTodos(TODO_TYPE, report.id);
  })();
}

// Unlock: close the open To-Do and detach it, so the next sign-off raises a fresh one.
function voidCollectionTodo(reportId) {
  autoCompleteSystemTodos(TODO_TYPE, reportId);
  db.prepare(`UPDATE todos SET source_type = 'SVC_COLLECTION_VOID' WHERE source_type = ? AND source_id = ?`).run(TODO_TYPE, reportId);
}

module.exports = {
  PAYMENT_MODES, REFERENCE_MODES, REPORT_SQL, RECEIVED_SQL, chargesTotal, reportById,
  notifySignoffPending, notifySentBack, syncCollectionTodos, postCollection, verifyCollection, voidCollectionTodo,
};
