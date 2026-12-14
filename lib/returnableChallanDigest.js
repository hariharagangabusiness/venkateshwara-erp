// Daily and Weekly Returnable Challan summaries (HTML email + Excel). Daily = what to chase; weekly = the same chase list
// plus the management view and a comparison with last week. On the weekly's day the weekly replaces the daily.
// Same scheduling discipline as lib/purchaseDailyDigest.js: server.js ticks every 5 minutes, last_sent_date is written
// BEFORE the send so a restart never sends twice, and a failed send clears it for a retry at least 30 minutes later.
const XLSX = require('xlsx');
const { db } = require('../db');
const { EFFECTIVE_HOD_SQL } = require('./hodDelegation');
const { localDateStr, localDateTimeStr, localDateFromValue } = require('./dateUtil');
const { formatDate } = require('./dateFormat');
const { esc } = require('./pdfHtml');
const { getReturnableChallanDigestSettings, setReturnableChallanDigestSettings, getEmailChannel, getWorkflowChannel, parseEmailList } = require('./settings');
const { OPEN_RETURNABLE_SQL, withDue, addDays } = require('./returnableChallans');
const { getWorkflowTemplate, renderReportEmail } = require('./emailTemplates');

const PREVIEW_ROWS = 15;
const TOP_PARTIES = 10;
const RETRY_AFTER_FAIL_MIN = 30;
const DUE_SOON_DAYS = 7;
const JOB_WORK_GST_DAYS = 300; // warn ahead of the 1-year GST return limit for job-work inputs
const OVERDUE_BUCKETS = [['1-7 days', 7], ['8-30 days', 30], ['31-90 days', 90], ['Over 90 days', Infinity]];
const AGE_BUCKETS = [['0-30 days', 30], ['31-60 days', 60], ['61-90 days', 90], ['91-180 days', 180], ['Over 180 days', Infinity]];

const money = (n) => Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const qty = (n) => Number(Number(n || 0).toFixed(3));
const round2 = (n) => Math.round(n * 100) / 100;
const bucketOf = (list, days) => list.find(([, max]) => days <= max)[0];
const sum = (rows, key) => rows.reduce((s, r) => s + (r[key] || 0), 0);
const partyOf = (c) => c.consignee_name || c.to_location || '-';
const dueText = (r) => formatDate(r.due_date) + (r.due_assumed ? ' (assumed)' : '');

// ---- Data ----
function collectData(today = localDateStr()) {
  const { default_return_days } = getReturnableChallanDigestSettings();
  const open = db.prepare(`SELECT c.*, u.full_name as created_by_name, p.project_code FROM challans c
    LEFT JOIN users u ON u.id = c.created_by LEFT JOIN projects p ON p.id = c.project_id
    WHERE ${OPEN_RETURNABLE_SQL}`).all().map((c) => withDue(c, today, default_return_days));
  const itemStmt = db.prepare('SELECT * FROM challan_items WHERE challan_id = ? ORDER BY sort_order, id');
  const lines = [];
  for (const c of open) {
    const items = itemStmt.all(c.id);
    c.partial = items.some((i) => i.returned_qty > 0);
    c.pending_qty = 0; c.pending_value = 0; c.lines_pending = 0;
    for (const it of items) {
      const pending = qty(Number(it.quantity) - (Number(it.returned_qty) || 0));
      if (pending <= 0) continue;
      const value = pending * (Number(it.rate) || 0); // excluding GST
      c.pending_qty += pending; c.pending_value += value; c.lines_pending += 1;
      lines.push({ ...c, description: it.description, unit: it.unit, sent_qty: Number(it.quantity), returned_qty: Number(it.returned_qty) || 0, line_pending: pending, rate: Number(it.rate) || 0, line_value: value });
    }
  }
  const byOverdue = (a, b) => b.overdue_days - a.overdue_days || b.age_days - a.age_days;
  lines.sort(byOverdue);
  const overdue = open.filter((c) => c.overdue_days > 0).sort(byOverdue);
  const soonEnd = addDays(today, DUE_SOON_DAYS);
  const dueSoon = open.filter((c) => c.due_date >= today && c.due_date <= soonEnd).sort((a, b) => a.due_date.localeCompare(b.due_date));

  const weekStart = addDays(today, -6); // last 7 calendar days, today included
  const inWeek = (v) => { const d = localDateFromValue(v); return !!d && d >= weekStart && d <= today; };
  const returnables = db.prepare('SELECT * FROM challans WHERE is_returnable = 1').all();
  const receipts = db.prepare(`SELECT e.created_at, e.notes, u.full_name as received_by, c.challan_no, c.consignee_name, c.to_location, ci.description, ci.unit, ei.qty_received
    FROM challan_receive_events e JOIN challans c ON c.id = e.challan_id
    JOIN challan_receive_event_items ei ON ei.event_id = e.id JOIN challan_items ci ON ci.id = ei.challan_item_id
    LEFT JOIN users u ON u.id = e.created_by WHERE substr(e.created_at, 1, 10) >= ? ORDER BY e.created_at DESC`).all(weekStart);

  const group = (rows, keyFn) => {
    const m = new Map();
    for (const c of rows) {
      const k = keyFn(c);
      const g = m.get(k) || { name: k, challans: 0, overdue: 0, pending_value: 0, oldest: 0 };
      g.challans += 1; g.overdue += c.overdue_days > 0 ? 1 : 0; g.pending_value += c.pending_value; g.oldest = Math.max(g.oldest, c.age_days);
      m.set(k, g);
    }
    return [...m.values()].sort((a, b) => b.pending_value - a.pending_value || b.challans - a.challans);
  };
  const bucketRows = (list, rows, daysKey) => list.map(([label]) => {
    const hit = rows.filter((c) => bucketOf(list, c[daysKey]) === label);
    return { name: label, challans: hit.length, pending_value: sum(hit, 'pending_value') };
  });

  // The same figures as they stood a week ago, rebuilt from today's records.
  // shortcut: a deleted challan or a later edit of a due date / rate changes "last week" too; store a weekly snapshot if exact history matters.
  const prevDay = addDays(today, -7), prevStart = addDays(today, -13);
  const inPrevWeek = (v) => { const d = localDateFromValue(v); return !!d && d >= prevStart && d <= prevDay; };
  const returnedSince = new Map(db.prepare(`SELECT ei.challan_item_id AS id, SUM(ei.qty_received) AS q FROM challan_receive_event_items ei
    JOIN challan_receive_events e ON e.id = ei.event_id WHERE substr(e.created_at, 1, 10) > ? GROUP BY ei.challan_item_id`).all(prevDay).map((r) => [r.id, r.q]));
  const openThen = returnables.filter((c) => (localDateFromValue(c.challan_date) || today) <= prevDay
    && (!c.received_back || (localDateFromValue(c.received_at) || '') > prevDay));
  const lastWeek = {
    day: prevDay,
    open: openThen.length,
    overdue: openThen.filter((c) => withDue({ ...c, received_back: 0 }, prevDay, default_return_days).overdue_days > 0).length,
    sent: returnables.filter((c) => inPrevWeek(c.challan_date)).length,
    closed: returnables.filter((c) => c.received_back && inPrevWeek(c.received_at)).length,
    pendingValue: openThen.reduce((total, c) => total + itemStmt.all(c.id).reduce((s, it) =>
      s + Math.max(0, qty(Number(it.quantity) - (Number(it.returned_qty) || 0) + (returnedSince.get(it.id) || 0))) * (Number(it.rate) || 0), 0), 0),
  };

  return {
    lastWeek,
    today, weekStart, defaultDays: default_return_days, open, lines, overdue, dueSoon, receipts,
    dueToday: open.filter((c) => c.due_date === today).length,
    dueNext7: dueSoon.filter((c) => c.due_date > today).length,
    partial: open.filter((c) => c.partial).length,
    pendingValue: sum(open, 'pending_value'),
    assumed: open.filter((c) => c.due_assumed).length,
    overdueBuckets: bucketRows(OVERDUE_BUCKETS, overdue, 'overdue_days'),
    ageBuckets: bucketRows(AGE_BUCKETS, open, 'age_days'),
    parties: group(open, partyOf),
    types: group(open, (c) => c.challan_type || '(no type)'),
    oldest: [...open].sort((a, b) => b.age_days - a.age_days),
    jobWorkAlert: open.filter((c) => c.challan_type === 'Job Work' && c.age_days > JOB_WORK_GST_DAYS).sort((a, b) => b.age_days - a.age_days),
    sentThisWeek: returnables.filter((c) => inWeek(c.challan_date)).length,
    closedThisWeek: returnables.filter((c) => c.received_back && inWeek(c.received_at)).length,
    receiptEvents: db.prepare('SELECT COUNT(*) n FROM challan_receive_events e WHERE substr(e.created_at, 1, 10) >= ?').get(weekStart).n,
  };
}

// ---- Excel ----
function addSheet(wb, name, header, rows, widths) {
  const ws = XLSX.utils.aoa_to_sheet([header, ...rows]);
  ws['!cols'] = widths.map((wch) => ({ wch }));
  XLSX.utils.book_append_sheet(wb, ws, name);
}
function buildWorkbookBuffer(kind, data) {
  const wb = XLSX.utils.book_new();
  if (kind === 'weekly') {
    const rows = [];
    const block = (title, list) => { rows.push([title, 'Open Challans', 'Pending Value']); list.forEach((g) => rows.push([g.name, g.challans, round2(g.pending_value)])); rows.push([]); };
    block('By Age Since Dispatch', data.ageBuckets);
    block('By Days Overdue', data.overdueBuckets);
    block('By Party', data.parties);
    block('By Challan Type', data.types);
    addSheet(wb, 'Summary', [`Returnable Challans as of ${formatDate(data.today)}`], rows, [34, 14, 16]);
  }
  addSheet(wb, 'Open Lines',
    ['Challan No', 'Challan Date', 'Type', 'Party', 'From', 'To', 'Project', 'Description', 'Unit', 'Sent Qty', 'Received Qty', 'Pending Qty', 'Rate', 'Pending Value (excl GST)', 'Return Due', 'Due Date Assumed', 'Days Since Dispatch', 'Days Overdue', 'Overdue Bucket', 'Created By'],
    data.lines.map((r) => [r.challan_no, formatDate(r.challan_date), r.challan_type || '', partyOf(r), r.from_location, r.to_location, r.project_code || '', r.description, r.unit || '', r.sent_qty, r.returned_qty, r.line_pending, r.rate, round2(r.line_value),
      dueText(r), r.due_assumed ? `Yes (+${data.defaultDays} days)` : 'No', r.age_days, r.overdue_days, r.overdue_days > 0 ? bucketOf(OVERDUE_BUCKETS, r.overdue_days) : 'Not overdue', r.created_by_name || '']),
    [20, 13, 16, 28, 20, 20, 14, 36, 7, 10, 12, 12, 10, 22, 24, 18, 18, 13, 15, 22]);
  if (kind === 'weekly') {
    addSheet(wb, 'Receipts Last 7 Days', ['Received On', 'Challan No', 'Party', 'Description', 'Qty Received', 'Unit', 'Received By', 'Notes'],
      data.receipts.map((r) => [formatDate(r.created_at), r.challan_no, partyOf(r), r.description, r.qty_received, r.unit || '', r.received_by || '', r.notes || '']),
      [13, 20, 28, 36, 13, 7, 22, 30]);
  }
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
}
const fileNameFor = (kind, today) => `Returnable_Challans_${kind === 'weekly' ? 'Weekly' : 'Daily'}_${today}.xlsx`;

// ---- HTML (table layout + inline CSS only: Gmail/Outlook strip <style>/flex/grid) ----
const NAVY = '#1e3a5f', PAPER = '#f4f6f8', RULE = '#dde3e8', INK = '#1a202c', PENCIL = '#6b7686', AMBER_BG = '#fef3cd', AMBER_FG = '#b7791f';
const FONT = "font-family:'Segoe UI',Arial,Helvetica,sans-serif;";

function cards(list) {
  const rows = [];
  for (let i = 0; i < list.length; i += 3) rows.push(list.slice(i, i + 3));
  return rows.map((r) => `<table role="presentation" width="100%" cellpadding="0" cellspacing="8"><tr>${r.map(([label, value]) => `<td width="33%" valign="top" style="background:#ffffff;border:1px solid ${RULE};border-radius:8px;padding:12px;${FONT}"><div style="font-size:12px;color:${PENCIL};">${esc(label)}</div><div style="font-size:22px;font-weight:700;color:${NAVY};">${esc(value)}</div></td>`).join('')}</tr></table>`).join('');
}
// cols: [label, htmlFn, rightAligned]
function table(title, cols, rows, empty, limit = PREVIEW_ROWS) {
  const align = (c) => (c[2] ? 'right' : 'left');
  const shown = rows.slice(0, limit);
  const body = shown.length
    ? shown.map((r) => `<tr>${cols.map((c) => `<td align="${align(c)}" style="padding:6px 8px;border-bottom:1px solid #edf1f4;font-size:12px;color:${INK};${FONT}">${c[1](r)}</td>`).join('')}</tr>`).join('')
    : `<tr><td colspan="${cols.length}" style="padding:10px 8px;font-size:12px;color:${PENCIL};${FONT}">${esc(empty)}</td></tr>`;
  return `<div style="font-size:14px;font-weight:700;color:${NAVY};margin:16px 0 6px;${FONT}">${esc(title)}</div>
    <div style="overflow-x:auto;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:1px solid ${RULE};border-collapse:separate;border-radius:6px;background:#ffffff;"><thead><tr>${cols.map((c) => `<th align="${align(c)}" style="padding:6px 8px;background:#f7f9fb;border-bottom:1px solid ${RULE};font-size:11px;color:${PENCIL};${FONT}">${esc(c[0])}</th>`).join('')}</tr></thead><tbody>${body}</tbody></table></div>
    ${rows.length > shown.length ? `<div style="font-size:11px;color:${PENCIL};margin-top:4px;${FONT}">Showing ${shown.length} of ${rows.length}. Full list attached in Excel.</div>` : ''}`;
}
const challanCols = [
  ['Challan No', (r) => `<b>${esc(r.challan_no)}</b>`], ['Date', (r) => esc(formatDate(r.challan_date))], ['Party', (r) => esc(partyOf(r))],
  ['Type', (r) => esc(r.challan_type || '-')], ['Return Due', (r) => esc(dueText(r))],
  ['Pending Value (Rs)', (r) => money(r.pending_value), true], ['Days Out', (r) => r.age_days, true], ['Overdue', (r) => r.overdue_days || '-', true],
];
const bucketCols = (label) => [[label, (r) => esc(r.name)], ['Challans', (r) => r.challans, true], ['Pending Value (Rs)', (r) => money(r.pending_value), true]];
const groupCols = (label) => [[label, (r) => esc(r.name)], ['Open', (r) => r.challans, true], ['Overdue', (r) => r.overdue, true], ['Oldest (days)', (r) => r.oldest, true], ['Pending Value (Rs)', (r) => money(r.pending_value), true]];

function jobWorkWarning(data) {
  if (!data.jobWorkAlert.length) return '';
  return `<div style="background:${AMBER_BG};color:${AMBER_FG};border-radius:8px;padding:12px 14px;margin-top:12px;font-size:12px;${FONT}"><b>GST warning: ${data.jobWorkAlert.length} Job Work challan(s) open for more than ${JOB_WORK_GST_DAYS} days.</b> Inputs sent for job work generally have to return within one year. Please confirm the position with Accounts.</div>`
    + table(`Job Work open over ${JOB_WORK_GST_DAYS} days`, challanCols, data.jobWorkAlert, '');
}

// What to chase: in the daily, and in the weekly too since the weekly replaces the daily on its day.
function chaseTables(data) {
  return table('Aging of overdue challans', bucketCols('Days Overdue'), data.overdueBuckets, '')
    + table('Overdue - worst first', challanCols, data.overdue, 'Nothing is overdue.')
    + table(`Due today and in the next ${DUE_SOON_DAYS} days`, challanCols, data.dueSoon, 'Nothing falls due.');
}

// [label, last week, this week, formatter]
function trendRows(data) {
  const then = data.lastWeek;
  return [
    ['open', 'Open challans', then.open, data.open.length], ['overdue', 'Overdue', then.overdue, data.overdue.length],
    ['sent', 'Sent out (7 days)', then.sent, data.sentThisWeek], ['closed', 'Closed (7 days)', then.closed, data.closedThisWeek],
    ['pending_value', 'Pending value excl. GST (Rs)', then.pendingValue, data.pendingValue, money],
  ].map(([key, name, before, now, format = String]) => {
    const diff = round2(now - before);
    return { key, name, before: format(before), now: format(now), change: diff ? (diff > 0 ? '+' : '-') + format(Math.abs(diff)) : '\u00b10' };
  });
}
const trendTable = (data) => table(`vs. last week (as of ${formatDate(data.lastWeek.day)})`,
  [['Measure', (r) => esc(r.name)], ['Last week', (r) => r.before, true], ['This week', (r) => r.now, true], ['Change', (r) => `<b>${r.change}</b>`, true]],
  trendRows(data), '');

function buildDigestEmail(kind, data) {
  const weekly = kind === 'weekly';
  let body;
  if (weekly && !data.open.length) {
    body = `<div style="background:#dcf3e6;color:#2f855a;border-radius:8px;padding:14px;margin-top:12px;font-size:13px;${FONT}"><b>All clear.</b> No returnable challan is open.</div>`
      + cards([['Sent out (last 7 days)', data.sentThisWeek], ['Receipts recorded (last 7 days)', data.receiptEvents], ['Closed (last 7 days)', data.closedThisWeek]])
      + trendTable(data);
  } else if (weekly) {
    body = cards([['Open returnable challans', data.open.length], ['Pending value excl. GST (Rs)', money(data.pendingValue)], ['Overdue', data.overdue.length],
      ['Due today', data.dueToday], [`Due in next ${DUE_SOON_DAYS} days`, data.dueNext7], ['Partially received', data.partial],
      ['Sent out (last 7 days)', data.sentThisWeek], ['Receipts recorded (last 7 days)', data.receiptEvents], ['Closed (last 7 days)', data.closedThisWeek]])
      + trendTable(data)
      + jobWorkWarning(data)
      + chaseTables(data)
      + table('Aging since dispatch', bucketCols('Age'), data.ageBuckets, '')
      + table(`Top ${TOP_PARTIES} parties by pending value`, groupCols('Party'), data.parties.slice(0, TOP_PARTIES), 'None.')
      + table('By challan type', groupCols('Challan Type'), data.types, 'None.')
      + table('Oldest open challans', challanCols, data.oldest, 'None.');
  } else {
    body = cards([['Open returnable challans', data.open.length], ['Overdue', data.overdue.length], ['Due today', data.dueToday],
      [`Due in next ${DUE_SOON_DAYS} days`, data.dueNext7], ['Partially received', data.partial], ['Pending value excl. GST (Rs)', money(data.pendingValue)]])
      + jobWorkWarning(data)
      + chaseTables(data);
  }
  const header_html = `
    <tr><td style="background:${NAVY};border-radius:8px 8px 0 0;padding:16px 18px;${FONT}">
      <div style="font-size:18px;font-weight:700;color:#ffffff;">Venkateshwara Engineers &mdash; ${weekly ? 'Weekly' : 'Daily'} Returnable Challan Summary</div>
      <div style="font-size:12px;color:#c9d6e6;margin-top:2px;">${esc(formatDate(data.today))}${weekly ? ` &middot; week from ${esc(formatDate(data.weekStart))}` : ''}</div>
    </td></tr>`;
  const report_html = `
    <tr><td>${body}</td></tr>`;
  const footer_html = `
    <tr><td style="padding:16px 4px;font-size:11px;color:${PENCIL};${FONT}">${data.assumed} open challan(s) have no Expected Return Date; their due date is marked "(assumed)" = challan date + ${data.defaultDays} days. The attached workbook is <b>${esc(fileNameFor(kind, data.today))}</b>. Sent automatically by the Venkateshwara Engineers ERP.</td></tr>`;
  const vars = {
    report_date: formatDate(data.today), week_start: formatDate(data.weekStart), open_count: data.open.length, overdue_count: data.overdue.length,
    pending_value: money(data.pendingValue), job_work_alert_count: data.jobWorkAlert.length, due_today_count: data.dueToday, due_soon_count: data.dueNext7,
    partial_count: data.partial, sent_count: data.sentThisWeek, receipt_count: data.receiptEvents, closed_count: data.closedThisWeek,
    ...Object.fromEntries(trendRows(data).map((r) => [`${r.key}_change`, r.change])),
  };
  const key = workflowKey(kind); // template key = workflow key
  return renderReportEmail(getWorkflowTemplate(key, key), vars, { header_html, report_html, footer_html }, (rows) => `<!doctype html><html><body style="margin:0;padding:0;background:${PAPER};">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${PAPER};"><tr><td align="center" style="padding:16px 8px;">
  <table role="presentation" width="680" cellpadding="0" cellspacing="0" style="width:680px;max-width:100%;">${rows}
  </table></td></tr></table></body></html>`);
}
const buildDigestHtml = (kind, data) => buildDigestEmail(kind, data).html;

// ---- Recipients ----
// This digest's own list. lib/mailer.js then applies the outbound channel's extras / "default recipients" switch.
function ownRecipients(cfg, kind) {
  const emails = [...parseEmailList(cfg[kind].recipients).valid];
  if (cfg.include_hod_management) {
    emails.push(...db.prepare(`SELECT u.email FROM users u JOIN roles r ON r.id = u.role_id
      WHERE u.is_active = 1 AND TRIM(COALESCE(u.email, '')) <> '' AND (r.name = 'Management' OR (r.name IN ('Store','Purchase') AND ${EFFECTIVE_HOD_SQL('u')}))`).all().map((r) => r.email.trim()));
  }
  return parseEmailList(emails).valid;
}
const workflowKey = (kind) => `returnable_challan_${kind}`;
// Who the mail will really reach once the channel rules are applied (for the response, the audit row and the empty check).
function effectiveRecipients(cfg, kind) {
  const chan = getEmailChannel(getWorkflowChannel(workflowKey(kind))) || {};
  const extras = chan.extra_recipients || [];
  return parseEmailList(chan.include_default_recipients === false ? extras : [...ownRecipients(cfg, kind), ...extras]).valid;
}

// On its day an enabled weekly replaces the daily.
const isWeeklyDay = (cfg, now) => cfg.weekly.enabled && now.getDay() === Number(cfg.weekly.day_of_week);

// Builds and sends now (no schedule checks). kind = 'daily' | 'weekly'.
async function sendReturnableChallanDigest(kind, { userId = null, manual = false, now = new Date() } = {}) {
  const { sendMail } = require('./mailer');
  const cfg = getReturnableChallanDigestSettings();
  const data = collectData();
  if (kind === 'daily' && !data.open.length) return { sent: false, status: 400, nothingOpen: true, reason: 'No returnable challan is open, so there is nothing to send in the daily summary.' };
  // The weekly that stands in for the daily also goes to everyone the daily would have reached.
  const both = kind === 'weekly' && cfg.daily.enabled && isWeeklyDay(cfg, now);
  const recipients = both ? parseEmailList([...effectiveRecipients(cfg, 'weekly'), ...effectiveRecipients(cfg, 'daily')]).valid : effectiveRecipients(cfg, kind);
  if (!recipients.length) return { sent: false, status: 400, reason: 'No recipients: add an email address, tick "Include Store / Purchase HOD(s) and Management" (those users need an email on file), or check the outbound channel\'s recipients.' };
  const { subject, html } = buildDigestEmail(kind, data);
  // With both lists already merged, only the channel's sender identity is wanted (a workflow send would re-apply its recipient rules).
  const route = both ? { to: recipients.join(', '), channel: getWorkflowChannel(workflowKey(kind)) }
    : { to: ownRecipients(cfg, kind).join(', '), workflow: workflowKey(kind) };
  const mail = await sendMail({
    ...route, subject, html,
    attachments: [{ filename: fileNameFor(kind, data.today), content: buildWorkbookBuffer(kind, data), contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }],
    skipDefaultCc: true,
  });
  if (!mail.sent) return { sent: false, status: 502, reason: mail.reason || 'Email could not be sent.' };
  db.prepare('INSERT INTO audit_log (user_id, action, entity_type, entity_id, details) VALUES (?,?,?,?,?)')
    .run(userId, `${workflowKey(kind)}_digest_${manual ? 'manual' : 'sent'}`, 'returnable_challan_digest', null, `${subject} -> ${recipients.join(', ')}`);
  return { sent: true, recipients, openCount: data.open.length, overdueCount: data.overdue.length };
}

// ---- Schedule ----
const running = { daily: false, weekly: false };
async function runReturnableChallanDigest(kind, now = new Date()) {
  const cfg = getReturnableChallanDigestSettings();
  const s = cfg[kind];
  if (!s.enabled) return { sent: false, skipped: 'disabled' };
  if (kind === 'weekly' && now.getDay() !== Number(s.day_of_week)) return { sent: false, skipped: 'not the scheduled day' };
  if (kind === 'daily' && isWeeklyDay(cfg, now)) return { sent: false, skipped: 'replaced by the weekly today' };
  const today = localDateStr(now);
  if (localDateTimeStr(now).slice(11, 16) < s.send_time) return { sent: false, skipped: 'before send time' };
  if (s.last_sent_date === today) return { sent: false, skipped: 'already handled today' };
  if (s.last_failed_at && now - new Date(s.last_failed_at.replace(' ', 'T')) < RETRY_AFTER_FAIL_MIN * 60000) return { sent: false, skipped: 'recent failure, waiting to retry' };
  if (running[kind]) return { sent: false, skipped: 'already running' };
  running[kind] = true;
  const mark = (v) => setReturnableChallanDigestSettings({ [kind]: v });
  mark({ last_sent_date: today }); // guard first
  const failed = () => mark({ last_sent_date: null, last_failed_at: localDateTimeStr(now) });
  try {
    const r = await sendReturnableChallanDigest(kind, { now });
    if (r.sent) mark({ last_sent_at: localDateTimeStr(now), last_failed_at: null });
    else if (!r.nothingOpen) { failed(); console.error(`[returnable-challan-${kind}] not sent:`, r.reason); }
    return r;
  } catch (e) {
    failed();
    throw e;
  } finally { running[kind] = false; }
}

module.exports = { runReturnableChallanDigest, sendReturnableChallanDigest, collectData, buildDigestHtml, buildWorkbookBuffer, ownRecipients, effectiveRecipients };
