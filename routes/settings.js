const express = require('express');
const fs = require('fs');
const crypto = require('crypto');
const { normaliseMobile, smsReady, deliverOtp } = require('../lib/otp');
const path = require('path');
const multer = require('multer');
const { db } = require('../db');
const { authRequired, requireRole } = require('../middleware/auth');
const { getCompanySettings, setCompanySettings, getEmailSettings, setEmailSettings, getInboundMailSettings, setInboundMailSettings, getPurchaseInboundMailSettings, setPurchaseInboundMailSettings, getPurchaseSettings, setPurchaseSettings, getSidebarGroupOrder, setSidebarGroupOrder, getPaidVia, setPaidVia, getWeeklyDigestSettings, setWeeklyDigestSettings, getDailyPurchaseDigestSettings, setDailyPurchaseDigestSettings, getReturnableChallanDigestSettings, setReturnableChallanDigestSettings, EMAIL_CHANNEL_KEYS, EMAIL_WORKFLOWS, getEmailChannels, setEmailChannels, addEmailChannel, deleteEmailChannel, parseEmailList, workflowAllowsExtras, getEmailWorkflowChannels, setEmailWorkflowChannels, getProjectPlanSparesMode, setProjectPlanSparesMode, getBgLeadDays, setBgLeadDays, getMessagingSettings, setMessagingSettings } = require('../lib/settings');
const { sendMail } = require('../lib/mailer');
const { getEmailTemplateCatalog, renderTemplate, templateTokens, createCustomTemplate, deleteCustomTemplate, getWorkflowTemplateAssignments, setWorkflowTemplateAssignments, validateTemplateAssignment, renderReportEmail, isHtmlTemplate, REPORT_BLOCK_RE } = require('../lib/emailTemplates');
const { testConnection: testInboundMailConnection } = require('../lib/inboundMail');
const { testConnection: testPurchaseInboundMailConnection } = require('../lib/inboundRfqMail');
const { makeUpload } = require('../lib/upload');
const router = express.Router();
router.use(authRequired);

const { auditRoutes, history: settingsHistory } = require('../lib/settingsAudit');
router.use(auditRoutes([
  { re: /^\/company-addresses/, section: 'Company & Letterhead', key: () => 'Company addresses',
    snap: () => db.prepare('SELECT * FROM company_addresses ORDER BY id').all().map(a => `${a.address_type} "${a.label || ''}": ${[a.line1, a.city, a.state, a.gstin].filter(Boolean).join(', ')}${a.is_default ? ' [default]' : ''}`) },
]));
// Settings Change History (Admin): newest first, capped at 500; optional ?section= and ?q= filters.
router.get('/history', requireRole('Admin'), (req, res) => res.json(settingsHistory({ section: req.query.section, q: req.query.q })));

const uploadLogo = makeUpload('company', 5, name => 'logo-' + Date.now() + path.extname(name).replace(/[^a-zA-Z0-9.]/g, ''));

router.get('/company', (req, res) => res.json(getCompanySettings()));
router.put('/company', requireRole('Admin'), (req, res) => {
  setCompanySettings(req.body || {});
  res.json(getCompanySettings());
});
router.post('/company/logo', requireRole('Admin'), uploadLogo.single('logo'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file uploaded.' });
  const relPath = '/uploads/company/' + req.file.filename;
  setCompanySettings({ logo_path: relPath });
  res.json({ logo_path: relPath });
});

// Company Bill-To/Ship-To address profiles (Round 25) - separate from the
// single flat registered_address/factory_address on the company blob above,
// so the company can have more than one of each (e.g. per-factory), same as
// a client already can via client_addresses. Any authenticated user can
// read the list (it feeds the Purchase Order form's address picker); only
// Admin manages it, same as the rest of Company Settings.
router.get('/company-addresses', (req, res) => {
  res.json(db.prepare('SELECT * FROM company_addresses ORDER BY address_type, is_default DESC, id').all());
});
router.post('/company-addresses', requireRole('Admin'), (req, res) => {
  const { address_type, label, line1, line2, city, state, state_code, pincode, gstin, is_default } = req.body;
  if (!['Billing', 'Shipping'].includes(address_type)) return res.status(400).json({ error: 'address_type must be Billing or Shipping' });
  if (!String(line1 || '').trim()) return res.status(400).json({ error: 'Address line 1 is required' });
  const tx = db.transaction(() => {
    if (is_default) db.prepare('UPDATE company_addresses SET is_default = 0 WHERE address_type = ?').run(address_type);
    return db.prepare(`
      INSERT INTO company_addresses (address_type, label, line1, line2, city, state, state_code, pincode, gstin, is_default)
      VALUES (?,?,?,?,?,?,?,?,?,?)
    `).run(address_type, label || null, line1.trim(), line2 || null, city || null, state || null, state_code || null, pincode || null, gstin || null, is_default ? 1 : 0);
  });
  const info = tx();
  res.json({ id: info.lastInsertRowid });
});
router.put('/company-addresses/:id', requireRole('Admin'), (req, res) => {
  const existing = db.prepare('SELECT * FROM company_addresses WHERE id = ?').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Not found' });
  const { label, line1, line2, city, state, state_code, pincode, gstin, is_default } = req.body;
  const tx = db.transaction(() => {
    if (is_default) db.prepare('UPDATE company_addresses SET is_default = 0 WHERE address_type = ? AND id != ?').run(existing.address_type, existing.id);
    db.prepare(`
      UPDATE company_addresses SET label=?, line1=?, line2=?, city=?, state=?, state_code=?, pincode=?, gstin=?, is_default=? WHERE id=?
    `).run(
      label !== undefined ? label : existing.label, line1 !== undefined ? line1 : existing.line1,
      line2 !== undefined ? line2 : existing.line2, city !== undefined ? city : existing.city,
      state !== undefined ? state : existing.state, state_code !== undefined ? state_code : existing.state_code,
      pincode !== undefined ? pincode : existing.pincode, gstin !== undefined ? gstin : existing.gstin,
      is_default !== undefined ? (is_default ? 1 : 0) : existing.is_default, existing.id
    );
  });
  tx();
  res.json({ ok: true });
});
router.delete('/company-addresses/:id', requireRole('Admin'), (req, res) => {
  const existing = db.prepare('SELECT * FROM company_addresses WHERE id = ?').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Not found' });
  const refCount = db.prepare('SELECT COUNT(*) as n FROM purchase_orders WHERE company_address_id = ?').get(existing.id).n;
  if (refCount > 0) return res.status(400).json({ error: `This address is used on ${refCount} Purchase Order(s) and can't be deleted.` });
  db.prepare('DELETE FROM company_addresses WHERE id = ?').run(existing.id);
  res.json({ ok: true });
});

// Email settings - SMTP + default CC list. smtp_pass is never sent back to the client.
router.get('/email', requireRole('Admin'), (req, res) => {
  const cfg = getEmailSettings();
  res.json(Object.assign({}, cfg, { smtp_pass: cfg.smtp_pass ? '••••••••' : '' }));
});
router.put('/email', requireRole('Admin'), (req, res) => {
  const body = Object.assign({}, req.body);
  // Don't overwrite a real password with the masked placeholder if the form was submitted unchanged.
  if (body.smtp_pass === '••••••••') delete body.smtp_pass;
  if (typeof body.cc_list === 'string') {
    body.cc_list = body.cc_list.split(',').map(s => s.trim()).filter(Boolean);
  }
  setEmailSettings(body);
  const cfg = getEmailSettings();
  res.json(Object.assign({}, cfg, { smtp_pass: cfg.smtp_pass ? '••••••••' : '' }));
});

// Fires a one-off email against whatever SMTP config is currently in
// effect (saved settings first, env vars as fallback - same resolution
// lib/mailer.js always uses) so an Admin can confirm delivery actually
// works without needing a real PO/invoice to trigger one.
router.post('/email/test', requireRole('Admin'), async (req, res) => {
  const to = String((req.body && req.body.to) || '').trim();
  if (!to) return res.status(400).json({ error: 'Enter an email address to send the test to.' });
  const result = await sendMail({
    to,
    subject: 'Venkateshwara ERP - Test Email',
    text: `This is a test email from the Venkateshwara Engineers ERP, confirming SMTP is configured correctly.\n\nSent by: ${req.user.full_name || req.user.username}\nSent at: ${new Date().toLocaleString()}`,
  });
  res.json(result);
});

// System Outbound Channels - per-purpose sender identity (daily reports, weekly summary, escalations, user accounts).
// Admin-only like the rest of Email Settings; smtp_pass is masked and a masked value on save means "keep the stored one".
const maskChannels = (all) => Object.fromEntries(Object.entries(all).map(([k, c]) => [k, { ...c, smtp_pass: c.smtp_pass ? '••••••••' : '' }]));
router.get('/email-channels', requireRole('Admin'), (req, res) => res.json(maskChannels(getEmailChannels())));
router.put('/email-channels', requireRole('Admin'), (req, res) => {
  const body = (req.body && req.body.channels) || {};
  const patch = {};
  const known = getEmailChannels();
  for (const k of Object.keys(known)) {
    const c = body[k];
    if (!c) continue;
    const from_address = String(c.from_address || '').trim();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(from_address)) return res.status(400).json({ error: 'Enter a valid From address for ' + k + '.' });
    patch[k] = { from_address, from_name: String(c.from_name || '').trim(), smtp_user: String(c.smtp_user || '').trim() };
    if (c.smtp_pass !== '••••••••') patch[k].smtp_pass = String(c.smtp_pass || '');
    if (!patch[k].smtp_user) patch[k].smtp_pass = ''; // a password without a username can't be used
    if (c.extra_recipients !== undefined) {
      const p = parseEmailList(c.extra_recipients);
      if (p.invalid.length) return res.status(400).json({ error: `Not a valid email address (${known[k].label} extra recipients): ${p.invalid.join(', ')}` });
      patch[k].extra_recipients = p.valid;
    }
    if (c.include_default_recipients !== undefined) patch[k].include_default_recipients = !!c.include_default_recipients;
  }
  setEmailChannels(patch);
  res.json(maskChannels(getEmailChannels()));
});
// Admin-created channel. Key is a lowercase slug and must be new; the 5 built-ins can't be re-created or deleted.
router.post('/email-channels', requireRole('Admin'), (req, res) => {
  const b = req.body || {};
  const label = String(b.label || '').trim();
  const key = String(b.key || label).trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  const from_address = String(b.from_address || '').trim();
  if (!key) return res.status(400).json({ error: 'Enter a channel name.' });
  if (getEmailChannels()[key]) return res.status(400).json({ error: 'A channel with that name already exists.' });
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(from_address)) return res.status(400).json({ error: 'Enter a valid From address.' });
  const smtp_user = String(b.smtp_user || '').trim();
  const extras = parseEmailList(b.extra_recipients);
  if (extras.invalid.length) return res.status(400).json({ error: 'Not a valid email address (extra recipients): ' + extras.invalid.join(', ') });
  addEmailChannel(key, { label: label || key, from_address, from_name: String(b.from_name || '').trim(), smtp_user, smtp_pass: smtp_user ? String(b.smtp_pass || '') : '', extra_recipients: extras.valid, include_default_recipients: b.include_default_recipients !== false });
  res.json(maskChannels(getEmailChannels()));
});
router.delete('/email-channels/:key', requireRole('Admin'), (req, res) => {
  const ch = getEmailChannels()[req.params.key];
  if (!ch) return res.status(404).json({ error: 'Unknown channel.' });
  if (EMAIL_CHANNEL_KEYS.includes(req.params.key)) return res.status(400).json({ error: 'Built-in channels cannot be deleted.' });
  const inUse = Object.entries(getEmailWorkflowChannels()).filter(([, c]) => c === req.params.key).map(([w]) => EMAIL_WORKFLOWS[w].label);
  if (inUse.length) return res.status(400).json({ error: 'Reassign these workflows to another channel first: ' + inUse.join(', ') + '.' });
  deleteEmailChannel(req.params.key);
  res.json(maskChannels(getEmailChannels()));
});
// ---- Custom email templates (Admin only). Built-in templates are only ever Reset (routes/admin.js), never deleted here. ----
router.post('/email-templates', requireRole('Admin'), (req, res) => {
  try {
    const key = createCustomTemplate(req.body || {}, req.user.id);
    res.json({ ok: true, key });
  } catch (e) { res.status(400).json({ error: e.message }); }
});
router.delete('/email-templates/:key', requireRole('Admin'), (req, res) => {
  try {
    deleteCustomTemplate(req.params.key);
    res.json({ ok: true });
  } catch (e) { res.status(e.status || 400).json({ error: e.message }); }
});
// Manual dispatch of any template through one channel: that channel's From address (and own SMTP login), the typed To, the
// channel's extra recipients in Cc. Placeholders are filled with "[name]" samples. Never falls back to the global sender.
router.post('/email-channels/:key/send-template', requireRole('Admin'), async (req, res) => {
  if (!getEmailChannels()[req.params.key]) return res.status(404).json({ error: 'Unknown channel.' });
  const catalog = getEmailTemplateCatalog();
  const tpl = catalog.find(t => t.key === String((req.body && req.body.template) || ''));
  if (!tpl) return res.status(400).json({ error: 'Pick a template to send.' });
  const to = parseEmailList((req.body && req.body.to) || '');
  if (to.invalid.length) return res.status(400).json({ error: 'Not a valid email address: ' + to.invalid.join(', ') });
  if (!to.valid.length) return res.status(400).json({ error: 'Enter an email address to send to.' });
  const vars = {};
  templateTokens(tpl).forEach(t => { vars[t] = '[' + t + ']'; });
  let content;
  if (!isHtmlTemplate(tpl)) {
    const { subject, body } = renderTemplate(tpl, vars);
    content = { subject, text: body };
  } else if (REPORT_BLOCK_RE.test(tpl.body)) {
    const blocks = Object.fromEntries(['header_html', 'report_html', 'footer_html'].map(k => [k, `<tr><td style="padding:8px 4px;">[${k}]</td></tr>`]));
    content = renderReportEmail(tpl, vars, blocks, (rows) => `<!doctype html><html><body><table role="presentation" width="680" style="max-width:100%;">${rows}</table></body></html>`);
  } else {
    const { subject, body } = renderTemplate(tpl, vars);
    content = { subject, html: body };
  }
  const result = await sendMail({ to: to.valid.join(', '), channel: req.params.key, noFallback: true, ccChannelExtras: true, skipDefaultCc: true, ...content });
  res.json(result);
});
// Which channel each automated-email workflow sends through (+ the editable email templates it uses, for the Edit Email Content link).
router.get('/email-workflows', requireRole('Admin'), (req, res) => {
  const assigned = getEmailWorkflowChannels();
  const tplAssign = getWorkflowTemplateAssignments();
  res.json(Object.entries(EMAIL_WORKFLOWS).map(([key, w]) => ({
    key, label: w.label, channel: assigned[key], templates: w.templates, applies_extras: workflowAllowsExtras(key),
    template_assignments: Object.fromEntries(w.templates.map(t => [t, tplAssign[key + '|' + t] || ''])),
  })));
});
router.put('/email-workflows', requireRole('Admin'), (req, res) => {
  const map = (req.body && req.body.workflows) || {};
  const chans = getEmailChannels();
  for (const [w, c] of Object.entries(map)) {
    if (!EMAIL_WORKFLOWS[w]) return res.status(400).json({ error: 'Unknown workflow ' + w + '.' });
    if (!chans[c]) return res.status(400).json({ error: 'Unknown channel ' + c + '.' });
  }
  // Template assignments: { 'workflow|builtInTemplateKey': customKey | '' } - a custom template may only use placeholders that send site fills in.
  const tplMap = (req.body && req.body.templates) || {};
  for (const [pair, customKey] of Object.entries(tplMap)) {
    if (!customKey) continue;
    const [wf, tpl] = pair.split('|');
    const err = validateTemplateAssignment(wf, tpl, customKey);
    if (err) return res.status(400).json({ error: err });
  }
  setWorkflowTemplateAssignments(tplMap);
  setEmailWorkflowChannels(map);
  res.json({ ok: true });
});
// One-off test through a single channel - never falls back to the global sender, so a rejected alias shows its real error.
router.post('/email-channels/:key/test', requireRole('Admin'), async (req, res) => {
  if (!getEmailChannels()[req.params.key]) return res.status(404).json({ error: 'Unknown channel.' });
  const to = String((req.body && req.body.to) || '').trim();
  if (!to) return res.status(400).json({ error: 'Enter an email address to send the test to.' });
  const result = await sendMail({
    to, channel: req.params.key, noFallback: true,
    subject: 'Venkateshwara ERP - Test Email (' + getEmailChannels()[req.params.key].label + ')',
    text: 'This is a test email sent through the "' + getEmailChannels()[req.params.key].label + '" outbound channel, confirming the sender address and SMTP login work. Sent by: ' + (req.user.full_name || req.user.username),
  });
  res.json(result);
});

// Inbound Service mailbox (IMAP) settings - read-side counterpart to Email
// Settings above. imap_pass is never sent back to the client, same masking
// convention as smtp_pass.
router.get('/inbound-mail', requireRole('Admin'), (req, res) => {
  const cfg = getInboundMailSettings();
  const st = db.prepare("SELECT value FROM settings WHERE key = 'inbound_mail_status'").get();
  res.json(Object.assign({}, cfg, { imap_pass: cfg.imap_pass ? '••••••••' : '', last_poll: st ? JSON.parse(st.value) : null }));
});
router.put('/inbound-mail', requireRole('Admin'), (req, res) => {
  const body = Object.assign({}, req.body);
  if (body.imap_pass === '••••••••') delete body.imap_pass;
  setInboundMailSettings(body);
  const cfg = getInboundMailSettings();
  res.json(Object.assign({}, cfg, { imap_pass: cfg.imap_pass ? '••••••••' : '' }));
});
// Confirms the saved IMAP credentials actually connect - mirrors /email/test's
// role for the read side, but doesn't send anything, just logs in and out.
router.post('/inbound-mail/test', requireRole('Admin'), async (req, res) => {
  const result = await testInboundMailConnection();
  res.json(result);
});

// Inbound Purchase/RFQ mailbox (IMAP) settings - a separate mailbox from
// Service's above (see lib/inboundRfqMail.js). Same masking convention.
router.get('/purchase-inbound-mail', requireRole('Admin'), (req, res) => {
  const cfg = getPurchaseInboundMailSettings();
  res.json(Object.assign({}, cfg, { imap_pass: cfg.imap_pass ? '••••••••' : '' }));
});
router.put('/purchase-inbound-mail', requireRole('Admin'), (req, res) => {
  const body = Object.assign({}, req.body);
  if (body.imap_pass === '••••••••') delete body.imap_pass;
  setPurchaseInboundMailSettings(body);
  const cfg = getPurchaseInboundMailSettings();
  res.json(Object.assign({}, cfg, { imap_pass: cfg.imap_pass ? '••••••••' : '' }));
});
router.post('/purchase-inbound-mail/test', requireRole('Admin'), async (req, res) => {
  const result = await testPurchaseInboundMailConnection();
  res.json(result);
});

// Purchase settings - currently just the vendor-quote threshold (Round 13).
router.get('/purchase', (req, res) => res.json(getPurchaseSettings()));
router.put('/purchase', requireRole('Admin'), (req, res) => {
  setPurchaseSettings(req.body || {});
  res.json(getPurchaseSettings());
});
// Convenience single-value endpoint for the frontend, per the task spec.
router.get('/purchase-quote-threshold', (req, res) => res.json({ quote_threshold: getPurchaseSettings().quote_threshold }));

// Admin-configurable global sidebar group order (2026-10-14) - any
// authenticated user can read it (every login's sidebar needs it), only
// Admin can change it. See lib/settings.js for the storage shape.
router.get('/paid-via', (req, res) => res.json({ options: getPaidVia() }));
router.put('/paid-via', requireRole('Admin'), (req, res) => {
  try { setPaidVia(req.body && req.body.options); } catch (e) { return res.status(400).json({ error: e.message }); }
  res.json({ options: getPaidVia() });
});
router.get('/bg-lead-days', (req, res) => res.json(getBgLeadDays()));
router.put('/bg-lead-days', requireRole('Admin'), (req, res) => {
  try { setBgLeadDays(req.body); } catch (e) { return res.status(400).json({ error: e.message }); }
  res.json(getBgLeadDays());
});
router.get('/sidebar-group-order', (req, res) => res.json({ order: getSidebarGroupOrder() }));
router.put('/sidebar-group-order', requireRole('Admin'), (req, res) => {
  setSidebarGroupOrder((req.body && req.body.order) || []);
  res.json({ order: getSidebarGroupOrder() });
});

// Weekly, department-wise pending-approvals digest (2026-11-13) - GET open
// to any authenticated user so the Company Settings page can always show
// the current schedule, PUT Admin-only. See lib/weeklyApprovalDigest.js.
router.get('/weekly-digest', (req, res) => res.json(getWeeklyDigestSettings()));
router.put('/weekly-digest', requireRole('Admin'), (req, res) => {
  const b = req.body || {};
  const dayOfWeek = Math.min(6, Math.max(0, parseInt(b.day_of_week, 10) || 0));
  const hour = Math.min(23, Math.max(0, parseInt(b.hour, 10) || 0));
  const bucket1 = Math.max(0, parseInt(b.bucket1_max_days, 10) || 0);
  const bucket2 = Math.max(bucket1 + 1, parseInt(b.bucket2_max_days, 10) || bucket1 + 1);
  setWeeklyDigestSettings({
    enabled: !!b.enabled,
    day_of_week: dayOfWeek,
    hour,
    bucket1_max_days: bucket1,
    bucket2_max_days: bucket2,
  });
  res.json(getWeeklyDigestSettings());
});

// Daily Purchase Digest (Purchase Velocity + open PO/PR aging, with an Excel attachment) - GET open to any authenticated
// user so Company Settings can always show the schedule, PUT and the manual send Admin-only. See lib/purchaseDailyDigest.js.
router.get('/daily-purchase-digest', (req, res) => res.json(getDailyPurchaseDigestSettings()));
router.put('/daily-purchase-digest', requireRole('Admin'), (req, res) => {
  const b = req.body || {};
  const send_time = String(b.send_time || '').trim();
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(send_time)) return res.status(400).json({ error: 'Send time must be HH:MM (24-hour).' });
  const list = String(b.recipients || '').split(/[,;\s]+/).map((e) => e.trim()).filter(Boolean);
  const bad = list.filter((e) => !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e));
  if (bad.length) return res.status(400).json({ error: 'Not a valid email address: ' + bad.join(', ') });
  setDailyPurchaseDigestSettings({
    enabled: !!b.enabled, recipients: [...new Map(list.map((e) => [e.toLowerCase(), e])).values()].join(', '), include_hod_management: !!b.include_hod_management, send_time,
  });
  res.json(getDailyPurchaseDigestSettings());
});
// Manual "Send Daily Purchase Report Now" - sends immediately, ignoring enabled/schedule/last-sent, and does not
// consume today's scheduled send. Returns the recipients on success or the SMTP/config reason on failure.
router.post('/daily-purchase-digest/send', requireRole('Admin'), async (req, res) => {
  try {
    const { sendDailyPurchaseDigest } = require('../lib/purchaseDailyDigest');
    const r = await sendDailyPurchaseDigest({ userId: req.user.id, manual: true });
    if (!r.sent) return res.status(r.status || 502).json({ error: r.reason });
    res.json({ ok: true, recipients: r.recipients, open_pos: r.openPoCount, open_prs: r.openPrCount, over_5_pos: r.poOver5, over_5_prs: r.prOver5 });
  } catch (e) {
    console.error('[daily-purchase-digest] manual send failed:', e);
    res.status(500).json({ error: e.message });
  }
});

// Daily + Weekly Returnable Challan digests (lib/returnableChallanDigest.js) - GET open to any authenticated user,
// PUT and the manual sends Admin-only.
router.get('/returnable-challan-digest', (req, res) => res.json(getReturnableChallanDigestSettings()));
router.put('/returnable-challan-digest', requireRole('Admin'), (req, res) => {
  const b = req.body || {};
  const days = Number(b.default_return_days);
  if (!Number.isInteger(days) || days < 1 || days > 365) return res.status(400).json({ error: 'Default return period must be a whole number of days, 1 to 365.' });
  const next = { default_return_days: days, include_hod_management: !!b.include_hod_management };
  for (const kind of ['daily', 'weekly']) {
    const k = b[kind] || {};
    const label = kind === 'daily' ? 'Daily' : 'Weekly';
    const send_time = String(k.send_time || '').trim();
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(send_time)) return res.status(400).json({ error: label + ' send time must be HH:MM (24-hour).' });
    const list = parseEmailList(k.recipients);
    if (list.invalid.length) return res.status(400).json({ error: label + ' recipients - not a valid email address: ' + list.invalid.join(', ') });
    next[kind] = { enabled: !!k.enabled, send_time, recipients: list.valid.join(', ') };
  }
  const day = Number((b.weekly || {}).day_of_week);
  if (!Number.isInteger(day) || day < 0 || day > 6) return res.status(400).json({ error: 'Pick a day of the week.' });
  next.weekly.day_of_week = day;
  setReturnableChallanDigestSettings(next);
  res.json(getReturnableChallanDigestSettings());
});
router.post('/returnable-challan-digest/send/:kind', requireRole('Admin'), async (req, res) => {
  const { kind } = req.params;
  if (kind !== 'daily' && kind !== 'weekly') return res.status(404).json({ error: 'Not found' });
  try {
    const { sendReturnableChallanDigest } = require('../lib/returnableChallanDigest');
    const r = await sendReturnableChallanDigest(kind, { userId: req.user.id, manual: true });
    if (!r.sent) return res.status(r.status || 502).json({ error: r.reason });
    res.json({ ok: true, recipients: r.recipients, open: r.openCount, overdue: r.overdueCount });
  } catch (e) {
    console.error('[returnable-challan-digest] manual send failed:', e);
    res.status(500).json({ error: e.message });
  }
});

// Scope for the project.plan_spares permission (2026-11-14) - GET open to
// any authenticated user (the Role Permissions screen and the Targets
// sheet's own access check both need to read it), PUT Admin-only.
router.get('/project-plan-spares-mode', (req, res) => res.json({ mode: getProjectPlanSparesMode() }));
router.put('/project-plan-spares-mode', requireRole('Admin'), (req, res) => {
  setProjectPlanSparesMode(req.body && req.body.mode);
  res.json({ mode: getProjectPlanSparesMode() });
});

// SMS gateway for customer OTPs. Secrets go out masked; a masked value coming back keeps the stored one.
const MSG_FIELDS = ['provider', 'msg91_api_key', 'msg91_template_id', 'fast2sms_api_key', 'fast2sms_sender_id', 'fast2sms_dlt_id', 'secret_url', 'secret_header', 'http_body'];
const MSG_SECRETS = ['msg91_api_key', 'fast2sms_api_key', 'secret_header'];
const maskMessaging = (cfg) => Object.fromEntries(MSG_FIELDS.map((k) => [k, MSG_SECRETS.includes(k) && cfg[k] ? '••••••••' : cfg[k] || '']));
router.get('/messaging', requireRole('Admin'), (req, res) => res.json(maskMessaging(getMessagingSettings())));
router.put('/messaging', requireRole('Admin'), (req, res) => {
  const current = getMessagingSettings(), body = req.body || {};
  const next = Object.fromEntries(MSG_FIELDS.map((k) => [k, String((body[k] === undefined || body[k] === '••••••••' ? current[k] : body[k]) || '').trim()]));
  if (!['msg91', 'fast2sms', 'http'].includes(next.provider)) next.provider = 'none';
  if (next.secret_url && !/^https?:\/\//i.test(next.secret_url)) return res.status(400).json({ error: 'The gateway URL must start with http:// or https://' });
  setMessagingSettings(next);
  res.json(maskMessaging(getMessagingSettings()));
});

// Sends a real OTP with the saved gateway and returns what the gateway answered.
router.post('/sms-otp/test', requireRole('Admin'), async (req, res) => {
  const mobile = normaliseMobile((req.body || {}).mobile);
  if (!mobile) return res.status(400).json({ error: 'Enter a valid mobile number: 10 digits, or + and the country code.' });
  if (!smsReady()) return res.status(400).json({ error: 'Choose a provider, fill in its details and save first.' });
  const otp = String(crypto.randomInt(1000000)).padStart(6, '0');
  try {
    res.json({ ok: true, otp, response: await deliverOtp(mobile, otp) });
  } catch (e) {
    // 502, never the gateway's own status: a 401 here would sign the Admin out.
    res.status(502).json({ error: `Send failed: ${e.response || e.reason || e.message}` });
  }
});

module.exports = router;
