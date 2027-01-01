// Tells Accounts to apply for the ABG / PBG agreed on a Sales Order once its trigger event happens: an Advance Proforma (ABG) or an
// approved FG Dispatch (PBG). Once per order and BG type (so_bg_reminders); only events after go-live (setting 'so_bg_due_since').
// State based, so the event hooks and the 6-hourly BG scan run the same sync and late-added terms are picked up.
const { db } = require('../db');
const { localDateStr, localDateTimeStr } = require('./dateUtil');
const { formatDate } = require('./dateFormat');
const { getSetting, getEmailChannel, getWorkflowChannel } = require('./settings');
const { autoCompleteSystemTodos } = require('./systemTodos');
const { EFFECTIVE_HOD_SQL } = require('./hodDelegation');
const { logSo, rs } = require('./soHistory');

const TODO_DUE_DAYS = 3;
const TYPES = {
  Advance: {
    p: 'abg', label: 'ABG', name: 'Advance Bank Guarantee', todo: 'SO_ABG_DUE', event: 'an Advance Proforma Invoice was raised',
    eventSql: `EXISTS (SELECT 1 FROM proforma_invoices pf WHERE pf.sales_order_id = so.id AND pf.invoice_type = 'Advance' AND pf.status != 'Cancelled' AND pf.created_at >= ?)`,
  },
  Performance: {
    p: 'pbg', label: 'PBG', name: 'Performance Bank Guarantee', todo: 'SO_PBG_DUE', event: 'an FG Dispatch was approved',
    // Approval time = the last approval action; a chain that auto-approves has none, so the dispatch's own creation time.
    eventSql: `EXISTS (SELECT 1 FROM fg_dispatches d WHERE d.sales_order_id = so.id AND d.status = 'Dispatched' AND COALESCE(d.is_historical, 0) = 0
      AND COALESCE((SELECT MAX(a.acted_at) FROM approval_actions a WHERE a.approval_id = d.approval_id), d.created_at) >= ?)`,
  },
};

// Any BG of that type counts, Released included; also a manual-order BG typed against this order number for the same client.
function hasBg(so, bgType) {
  return !!db.prepare(`SELECT 1 FROM bank_guarantees WHERE bg_type = ? AND ((order_type = 'SO' AND order_id = ?)
    OR (order_type = 'LEGACY' AND client_id = ? AND LOWER(TRIM(legacy_ref)) = LOWER(?)))`).get(bgType, so.id, so.client_id, so.order_no || '');
}
const orderById = id => db.prepare(`SELECT so.*, c.name AS client_name FROM sales_orders so LEFT JOIN clients c ON c.id = so.client_id WHERE so.id = ?`).get(id);
const stillDue = (so, bgType) => !!so && so.status !== 'Cancelled' && !hasBg(so, bgType);

// Closes the To-Do once the BG is on file, or the order is cancelled or deleted.
function closeSoBgTodos() {
  for (const [bgType, t] of Object.entries(TYPES)) {
    const done = db.prepare(`SELECT source_id FROM todos WHERE source_type = ? AND status != 'Completed'`).all(t.todo)
      .filter(r => !stillDue(orderById(r.source_id), bgType)).map(r => r.source_id);
    autoCompleteSystemTodos(t.todo, done);
  }
}

function bgAmount(so, p) {
  const flat = Number(so[p + '_amount']) || 0, pct = Number(so[p + '_percentage']) || 0, value = Number(so.order_value) || 0;
  return { flat, pct, value, amount: flat || Math.round(pct * value) / 100 };
}
function details(so, bgType) {
  const { p, label } = TYPES[bgType];
  const { flat, pct, value, amount } = bgAmount(so, p);
  const rs = n => 'Rs. ' + n.toLocaleString('en-IN', { maximumFractionDigits: 2 });
  return [
    `Sales Order: ${so.order_no}`,
    `Client: ${so.client_name || '-'}`,
    `Customer PO: ${so.po_number || '-'}${so.po_date ? ' dated ' + formatDate(so.po_date) : ''}`,
    `${label} percentage: ${pct ? pct + '%' : '-'}`,
    `${label} amount: ${amount ? rs(amount) + (flat ? ' (flat amount on the order)' : ` (${pct}% of order value ${rs(value)}, before GST)`) : 'not set on the order'}`,
    `Validity: ${so[p + '_validity_days'] ? so[p + '_validity_days'] + ' days from issue' : 'not set on the order'}`,
    `BG terms / claim notes: ${so.bg_terms_notes || '-'}`,
    `Payment terms: ${so.payment_terms || '-'}`,
  ].join('\n');
}

function createTodo(row, so, hod) {
  const t = TYPES[row.bg_type];
  const brief = `Apply for ${t.label} - ${so.order_no} (${so.client_name || 'client'})`;
  const today = localDateStr();
  const info = db.prepare(`INSERT INTO todos (hod_id, assigned_to, start_date, target_date, brief_description, details, priority, source_type, source_id)
    VALUES (?,?,?,?,?,?,'High',?,?)`).run(hod.id, hod.id, today, localDateStr(new Date(Date.now() + TODO_DUE_DAYS * 86400000)), brief,
    `${t.name} is due because ${t.event}.\n${details(so, row.bg_type)}`, t.todo, so.id);
  db.prepare(`INSERT INTO notifications (user_id, source_type, source_id, message) VALUES (?,?,?,?)`)
    .run(hod.id, 'TODO_ASSIGNED', info.lastInsertRowid, `New To-Do assigned to you: ${brief}`);
  db.prepare('UPDATE so_bg_reminders SET todo_created_at = ? WHERE id = ?').run(localDateTimeStr(), row.id);
}

// Who in Sales hears about it: the order's creator plus every active Sales HOD and anyone covering one. `exclude` = ids already told in full.
function salesPeople(so, exclude = new Set()) {
  return db.prepare(`SELECT DISTINCT u.id, u.full_name, TRIM(COALESCE(u.email, '')) AS email FROM users u LEFT JOIN roles r ON r.id = u.role_id
    WHERE u.is_active = 1 AND (u.id = ?
      OR (r.name = 'Sales' AND u.is_hod = 1)
      OR u.id IN (SELECT a.delegate_user_id FROM active_hod_delegations a JOIN users h ON h.id = a.hod_user_id JOIN roles hr ON hr.id = h.role_id WHERE hr.name = 'Sales'))
    ORDER BY u.full_name`).all(so.created_by).filter(u => !exclude.has(u.id));
}
const names = (list) => list.map(u => u.full_name).join(', ') || 'nobody';
// History never shows addresses: ERP users by name, everything else as a count.
function describeRecipients(addresses) {
  const find = db.prepare('SELECT full_name FROM users WHERE LOWER(TRIM(email)) = ? ORDER BY is_active DESC, id LIMIT 1');
  const found = new Set();
  let outside = 0;
  for (const a of addresses) { const u = find.get(a); if (u) found.add(u.full_name); else outside++; }
  return [...found, ...(outside ? [`${outside} outside address${outside > 1 ? 'es' : ''}`] : [])].join(', ') || 'nobody';
}

// First time a reminder is raised: the History entry and the in-app notice to Sales. No amounts in the notice.
function announce(so, bgType) {
  const t = TYPES[bgType], { pct, amount } = bgAmount(so, t.p);
  const hod = require('./bgReminderScan').financeHOD();
  const hodName = hod && db.prepare('SELECT full_name FROM users WHERE id = ?').get(hod.id).full_name;
  const sales = salesPeople(so, new Set(hod ? [hod.id] : []));
  const note = db.prepare('INSERT INTO notifications (user_id, source_type, source_id, message) VALUES (?,?,?,?)');
  sales.forEach(u => note.run(u.id, 'SO_BG_DUE', so.id, `${t.label} is due on ${so.order_no} (${so.client_name || 'client'}): ${t.event}. Accounts has been asked to apply.`));
  logSo(null, `${t.p}_reminder_raised`, so.id, `${t.name} due because ${t.event}. ${pct ? pct + '% = ' : ''}${amount ? rs(amount) : 'amount not set on the order'}. To-Do: ${hodName || 'no Accounts HOD configured'}. Sales told: ${names(sales)}.`);
}

// A failing mail is retried at every scan: write History only when the outcome or reason differs from the last entry.
function logMail(so, p, ok, text) {
  const action = `${p}_reminder_${ok ? 'emailed' : 'email_failed'}`;
  const last = db.prepare(`SELECT action, details FROM audit_log WHERE entity_type = 'sales_order' AND entity_id = ? AND action IN (?, ?) ORDER BY id DESC LIMIT 1`)
    .get(so.id, `${p}_reminder_emailed`, `${p}_reminder_email_failed`);
  if (!last || last.action !== action || last.details !== text) logSo(null, action, so.id, text);
}

const sending = new Set(); // an event hook and the scan can overlap on the same row
async function emailDue(row, so) {
  if (sending.has(row.id)) return;
  sending.add(row.id);
  try {
    const { financeRecipients } = require('./bgReminderScan');
    const to = financeRecipients();
    const channel = getWorkflowChannel('so_bg_due');
    const chan = getEmailChannel(channel) || {};
    const t = TYPES[row.bg_type];
    if (!to.length && !(chan.extra_recipients || []).length) return logMail(so, t.p, false, 'failed: no Accounts recipient has an email address');
    const { getWorkflowTemplate, renderTemplate } = require('./emailTemplates');
    const { subject, body } = renderTemplate(getWorkflowTemplate('so_bg_due', 'so_bg_due'), {
      bg_type: t.label, bg_name: t.name, order_no: so.order_no, client_name: so.client_name || '-', trigger_event: t.event, bg_details: details(so, row.bg_type),
    });
    const { sendMail, workflowRecipients } = require('./mailer');
    const mail = await sendMail({ to: to.join(', '), skipDefaultCc: true, workflow: 'so_bg_due', subject, text: body });
    // SMTP errors can quote addresses; History shows names only.
    if (!mail.sent) return logMail(so, t.p, false, 'failed: ' + String(mail.reason || 'not sent').replace(/\S+@\S+/g, '(address)'));
    db.prepare('UPDATE so_bg_reminders SET notified_at = ? WHERE id = ?').run(localDateTimeStr(), row.id);
    const sent = new Set(workflowRecipients('so_bg_due', to.join(', ')).map(a => a.toLowerCase()));
    // Sales gets its own mail with no amounts (they lack so.view_amounts): never a Cc of the one above, and no channel extras.
    const sales = chan.include_default_recipients === false ? [] : salesPeople(so).filter(u => u.email && !sent.has(u.email.toLowerCase()));
    let salesNote = 'nobody';
    if (sales.length) {
      const r = await sendMail({ channel, to: [...new Set(sales.map(u => u.email))].join(', '), skipDefaultCc: true,
        subject: `${t.label} is due - ${so.order_no} (${so.client_name || '-'})`,
        text: `A ${t.name} agreed on Sales Order ${so.order_no} (${so.client_name || '-'}) is now due, because ${t.event}.\n\nCustomer PO: ${so.po_number || '-'}\n\nAccounts has been asked to apply for it.\n\nVenkateshwara Engineers ERP` });
      salesNote = r.sent ? names(sales) : `${names(sales)} (failed)`;
    }
    logMail(so, t.p, true, `sent. To: ${describeRecipients(sent)}. Sales copy without amounts: ${salesNote}.`);
  } finally { sending.delete(row.id); }
}

// Records newly due reminders, then raises whatever To-Do / email is still outstanding (no Finance HOD yet, mail failed).
async function syncSoBgReminders(soId = null) {
  closeSoBgTodos();
  const since = getSetting('so_bg_due_since', null);
  if (!since) return 0;
  const one = soId ? ' AND so.id = ' + Number(soId) : '';
  let created = 0;
  for (const [bgType, t] of Object.entries(TYPES)) {
    const due = db.prepare(`SELECT so.id, so.order_no, so.client_id FROM sales_orders so WHERE so.${t.p}_required = 1 AND so.status != 'Cancelled' AND ${t.eventSql}
      AND NOT EXISTS (SELECT 1 FROM so_bg_reminders r WHERE r.sales_order_id = so.id AND r.bg_type = ?)${one}`).all(since, bgType);
    for (const so of due) {
      if (hasBg(so, bgType)) continue;
      db.prepare('INSERT INTO so_bg_reminders (sales_order_id, bg_type, triggered_at) VALUES (?,?,?)').run(so.id, bgType, localDateTimeStr());
      created++;
      announce(orderById(so.id), bgType);
    }
  }
  const { financeHOD } = require('./bgReminderScan');
  const pending = db.prepare(`SELECT * FROM so_bg_reminders WHERE todo_created_at IS NULL OR notified_at IS NULL ORDER BY id`).all();
  const mails = [];
  for (const row of pending) {
    if (soId && row.sales_order_id !== Number(soId)) continue;
    const so = orderById(row.sales_order_id);
    if (!stillDue(so, row.bg_type)) continue;
    const hod = !row.todo_created_at && financeHOD();
    if (hod) createTodo(row, so, hod);
    if (!row.notified_at) mails.push(emailDue(row, so));
  }
  await Promise.all(mails);
  return created;
}

const logError = e => console.error('[so-bg] reminder failed:', e.message);
// Event hook: deferred so the caller's writes are committed first, and it can never fail the proforma / dispatch approval.
function soBgEvent(soId) {
  setImmediate(() => { syncSoBgReminders(soId).catch(logError); });
}

module.exports = { syncSoBgReminders, soBgEvent, closeSoBgTodos, hasBg, logError };
