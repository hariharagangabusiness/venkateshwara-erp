// Generic key-value settings store (db/schema `settings` table via migration).
// Company Settings / Email Settings are stored as JSON blobs under fixed keys.
const { db } = require('../db');

function getSetting(key, fallback) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  if (!row) return fallback;
  try { return JSON.parse(row.value); } catch (e) { return fallback; }
}

function setSetting(key, value) {
  const json = JSON.stringify(value);
  const prev = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  let old; try { old = prev ? JSON.parse(prev.value) : undefined; } catch (e) { old = prev && prev.value; }
  if (old === undefined) { // never saved: diff against the shipped default so the first save isn't all noise
    const d = { company: DEFAULT_COMPANY, email: DEFAULT_EMAIL, purchase: DEFAULT_PURCHASE, service: DEFAULT_SERVICE, inbound_mail: DEFAULT_INBOUND_MAIL, service_ack_mail: DEFAULT_SERVICE_ACK_MAIL, purchase_inbound_mail: DEFAULT_PURCHASE_INBOUND_MAIL, offer_pdf_template: DEFAULT_OFFER_PDF_TEMPLATE, offer_governance: DEFAULT_OFFER_GOVERNANCE, bg_lead_days: DEFAULT_BG_LEAD_DAYS, weekly_digest: DEFAULT_WEEKLY_DIGEST, daily_purchase_digest: DEFAULT_DAILY_PURCHASE_DIGEST, returnable_challan_digest: DEFAULT_RETURNABLE_CHALLAN_DIGEST, workdrive: DEFAULT_WORKDRIVE, messaging: DEFAULT_MESSAGING, operating_expense_paid_via: DEFAULT_PAID_VIA, sidebar_group_order: DEFAULT_SIDEBAR_GROUP_ORDER, project_plan_spares_mode: DEFAULT_PROJECT_PLAN_SPARES_MODE };
    old = d[key];
  }
  require('./settingsAudit').logSettingChange(key, old, value);
  db.prepare(`
    INSERT INTO settings (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `).run(key, json);
}

const DEFAULT_COMPANY = {
  legal_name: 'Venkateshwara Engineers',
  trade_name: 'Venkateshwara Engineers',
  gstin: '',
  pan: '',
  cin: '',
  registered_address: 'Faridabad, Haryana, India',
  factory_address: '',
  state: 'Haryana',
  state_code: '06',
  default_place_of_supply: 'Haryana',
  bank_name: '',
  bank_account_number: '',
  bank_ifsc: '',
  bank_branch: '',
  // Per-document signatory designation (2026-10-09) - every signed document
  // now prints the literal "Authorized Signatory" as line 1 and this
  // document-specific designation (e.g. "Head of Purchase") as line 2,
  // replacing the single shared person's-name field that used to feed all 6
  // documents identically - a departmental designation, not a named person,
  // stays correct across staff changes without anyone having to remember to
  // update Company Settings.
  po_signatory_designation: '',
  sales_invoice_signatory_designation: '',
  proforma_signatory_designation: '',
  order_confirmation_signatory_designation: '',
  foreign_payment_signatory_designation: '',
  logo_path: '',
  default_gst_rate: 18,
};

const DEFAULT_EMAIL = {
  smtp_host: '',
  smtp_port: 587,
  smtp_user: '',
  smtp_pass: '',
  smtp_secure: false,
  from_name: 'Venkateshwara Engineers',
  from_address: '',
  cc_list: [], // array of email strings, always CC'd on automated emails
};

function getCompanySettings() {
  return Object.assign({}, DEFAULT_COMPANY, getSetting('company', {}));
}
function setCompanySettings(v) {
  setSetting('company', Object.assign({}, DEFAULT_COMPANY, getCompanySettings(), v));
}
const DEFAULT_PURCHASE = {
  rfq_default_expiry_days: 14, // vendor-portal link lifetime when a Purchase user doesn't pick a date
  quote_threshold: 200000, // estimated_value at/above this requires >=2 vendor quotes before approval starts
  // Admin-editable list backing the Payment Terms dropdown on the Purchase
  // Order form (routes/purchase.js's POST /orders and PATCH
  // /orders/:id/commercial-terms just store whatever string is picked, so
  // editing this list never touches an order that already picked a value -
  // same "picked value is a free copy, not a live reference" reasoning as
  // the Section Title library).
  payment_terms_options: ['100% Advance', '50% Advance + 50% Against Delivery', 'Net 30', 'Net 45', 'Net 60', 'Against Delivery'],
  // A PO still PendingApproval is hard-blocked from PDF/Word download and
  // emailing the vendor by default - this lets an Admin lift that block
  // (e.g. a genuinely urgent order) without disabling the approval gate
  // itself. When lifted, the generated document carries a visible "Pending
  // Approval" banner (see lib/poPdf.js/lib/poDocx.js) so a vendor never
  // mistakes it for an authorized commitment.
  allow_pending_po_email: false,
  // PO document template (2026-10-09) - everything about what the generated
  // PO PDF/Word actually shows lives here, one place, per the owner's "all
  // the items related to PO template should be in one settings" ask.
  // default_po_terms pre-fills a new PO's own Terms & Conditions field and
  // is what lib/poPdf.js/lib/poDocx.js fall back to when a PO's own `terms`
  // is blank - replaces the previously hardcoded "Standard terms apply..."
  // sentence, which was never Admin-editable.
  default_po_terms: '',
  // Delivery Guidelines (2026-10-09) - a global, Admin-only standing
  // instruction (packaging/labeling/delivery-slip requirements etc.), not a
  // per-PO field like `terms` - every PO prints the same text, appended
  // after Terms & Conditions on both lib/poPdf.js/lib/poDocx.js.
  delivery_guidelines: '',
  // Which of the PO document's optional/supplementary blocks actually print
  // - the line-item table and grand total are never optional (the document
  // has no purpose without them), everything here is. ld_terms defaults true
  // because its absence (LD rate/cap/trigger notes captured on the order but
  // never shown to the vendor) was the actual bug report that prompted this
  // whole settings group.
  po_visible_fields: {
    delivery_date: true,
    payment_terms: true,
    ld_terms: true,
    freight: true,
    status: true,
    vendor_contact: true,
    terms: true,
    delivery_guidelines: true,
  },
};

function getPurchaseSettings() {
  return Object.assign({}, DEFAULT_PURCHASE, getSetting('purchase', {}));
}
function setPurchaseSettings(v) {
  setSetting('purchase', Object.assign({}, DEFAULT_PURCHASE, getPurchaseSettings(), v));
}

const DEFAULT_SERVICE = {
  reopen_window_days: 15, // free-of-charge SR reopen window from the technician's closure date
};

function getServiceSettings() {
  return Object.assign({}, DEFAULT_SERVICE, getSetting('service', {}));
}
function setServiceSettings(v) {
  setSetting('service', Object.assign({}, DEFAULT_SERVICE, getServiceSettings(), v));
}

function getEmailSettings() {
  return Object.assign({}, DEFAULT_EMAIL, getSetting('email', {}));
}
function setEmailSettings(v) {
  setSetting('email', Object.assign({}, DEFAULT_EMAIL, getEmailSettings(), v));
}

// Inbound Service Request mailbox (IMAP) - the read-side counterpart to
// Email Settings above. Polled by lib/inboundMail.js on a timer from
// server.js when enabled. A new, non-thread-matched email auto-creates a
// real service request (PendingApproval, routed through the ServiceRequest
// approval chain for the Service HOD/Supervisor to sign off) - see
// lib/inboundMail.js's header comment for the full pipeline (thread
// stitching, quarantine, 2026-10-11). scan_window_days bounds how far back
// the IMAP search looks for unseen mail, so turning this on for the first
// time (or after an extended outage) doesn't flood the approval queue with
// a mailbox's entire unread backlog.
const DEFAULT_INBOUND_MAIL = {
  enabled: false,
  imap_host: '',
  imap_port: 993,
  imap_user: '',
  imap_pass: '',
  imap_secure: true,
  mailbox: 'INBOX',
  poll_minutes: 5,
  scan_window_days: 14,
};
function getInboundMailSettings() {
  return Object.assign({}, DEFAULT_INBOUND_MAIL, getSetting('inbound_mail', {}));
}
function setInboundMailSettings(v) {
  setSetting('inbound_mail', Object.assign({}, DEFAULT_INBOUND_MAIL, getInboundMailSettings(), v));
}

// The auto-acknowledgement sent to a customer the moment their email
// auto-creates a new service request (first contact only - never resent on
// a thread-matched follow-up, so a customer's own out-of-office/auto-reply
// can't loop with ours). Deliberately a separate settings key from
// DEFAULT_INBOUND_MAIL above, since who may edit it differs: the IMAP
// connection fields are Admin-only (credentials), but the subject/body here
// are business content the Service HOD/Supervisor should be able to edit
// too - see routes/service.js's GET/PUT /ack-template. {{sr_no}},
// {{customer_name}}, {{subject}} are merge fields, filled in by
// lib/inboundMail.js's sendAcknowledgement().
const DEFAULT_SERVICE_ACK_MAIL = {
  enabled: true,
  subject: 'Your service request has been received - {{sr_no}}',
  body: 'Dear {{customer_name}},\n\nThank you for contacting us. Our team has registered your Service Request ({{sr_no}}) and will respond within 24 hours.\n\nSubject: {{subject}}\n\nRegards,\nVenkateshwara Engineers - Service Team',
};
function getServiceAckMailSettings() {
  return Object.assign({}, DEFAULT_SERVICE_ACK_MAIL, getSetting('service_ack_mail', {}));
}
function setServiceAckMailSettings(v) {
  setSetting('service_ack_mail', Object.assign({}, DEFAULT_SERVICE_ACK_MAIL, getServiceAckMailSettings(), v));
}

// Inbound Purchase/RFQ mailbox (IMAP) - separate mailbox from Service's
// above, since these are typically different team aliases (e.g.
// purchase@... vs service@...). Polled by lib/inboundRfqMail.js, dropping
// parsed vendor replies into incoming_rfq_responses for a Purchase
// Executive to confirm into a real quote (purchase_request_quotes) - never
// auto-created, same reasoning as the Service inbox.
const DEFAULT_PURCHASE_INBOUND_MAIL = {
  enabled: false,
  imap_host: '',
  imap_port: 993,
  imap_user: '',
  imap_pass: '',
  imap_secure: true,
  mailbox: 'INBOX',
  poll_minutes: 5,
};
function getPurchaseInboundMailSettings() {
  return Object.assign({}, DEFAULT_PURCHASE_INBOUND_MAIL, getSetting('purchase_inbound_mail', {}));
}
function setPurchaseInboundMailSettings(v) {
  setSetting('purchase_inbound_mail', Object.assign({}, DEFAULT_PURCHASE_INBOUND_MAIL, getPurchaseInboundMailSettings(), v));
}

// Optional admin-uploaded override for the Offer PDF's cover page / header /
// footer images. Each of the three is independently toggleable and OFF by
// default - lib/offerPdf.js falls back to its hand-tuned, pixel-matched
// default letterhead (header1.xml/footer1.xml-derived text header/footer,
// static brand photo-collage cover) unless an admin has both uploaded an
// image AND explicitly switched that piece on, so nothing regresses for an
// installation that never touches this page. See lib/offerPdf.js's
// coverPage()/headerTemplate()/footerTemplate() for the precedence order
// each piece resolves through against the Offer PDF Layout Designer below.
const DEFAULT_OFFER_PDF_TEMPLATE = {
  header_image_path: '', header_active: false,
  footer_image_path: '', footer_active: false,
  cover_image_path: '', cover_active: false,
  // Full custom body template, sourced from an uploaded Word doc converted
  // to HTML (routes/offers.js POST /pdf-template/convert-docx, mammoth) and
  // then hand-edited by an Admin to place {{token}} merge fields and a
  // {{#offer_items}}...{{/offer_items}} repeat block for the scope-of-supply
  // rows - see lib/offerPdf.js's bodyHtml() and expandRepeatBlocks(). When
  // active, this REPLACES the built-in body content entirely (still inside
  // the same header/footer/cover/watermark - those stay independent, see
  // the three pieces above). Off by default, same "never regress an
  // installation that hasn't touched this" rule as the rest of this object.
  custom_body_active: false,
  custom_body_html: '',
};
function getOfferPdfTemplate() {
  return Object.assign({}, DEFAULT_OFFER_PDF_TEMPLATE, getSetting('offer_pdf_template', {}));
}
function setOfferPdfTemplate(v) {
  setSetting('offer_pdf_template', Object.assign({}, DEFAULT_OFFER_PDF_TEMPLATE, getOfferPdfTemplate(), v));
}

// Offer PDF Layout Designer (visual drag-and-drop builder, routes/offers.js's
// /pdf-layout, public/js/app.js's 'offer-pdf-designer' page) - a newer,
// higher-precedence alternative to the override pieces above. Each of the
// three pieces (header/footer/cover) is independent and inactive by default,
// same opt-in-per-piece rule as DEFAULT_OFFER_PDF_TEMPLATE: designing one
// piece here never touches the other two, and an installation that has
// never opened this designer keeps the exact same default/override letterhead
// it already had. `html`/`css` are GrapesJS's own exported strings (what
// lib/offerPdf.js actually renders, after {{token}} substitution) - `project`
// is GrapesJS's full project data (components/styles/pages), kept only so
// the designer can re-open a piece for further editing; lib/offerPdf.js
// never reads it.
const DEFAULT_OFFER_PDF_LAYOUT_PIECE = { active: false, html: '', css: '', project: null };
const DEFAULT_OFFER_PDF_LAYOUT = {
  header: Object.assign({}, DEFAULT_OFFER_PDF_LAYOUT_PIECE),
  footer: Object.assign({}, DEFAULT_OFFER_PDF_LAYOUT_PIECE),
  cover: Object.assign({}, DEFAULT_OFFER_PDF_LAYOUT_PIECE),
};
function getOfferPdfLayout() {
  const stored = getSetting('offer_pdf_layout', {});
  return {
    header: Object.assign({}, DEFAULT_OFFER_PDF_LAYOUT_PIECE, stored.header),
    footer: Object.assign({}, DEFAULT_OFFER_PDF_LAYOUT_PIECE, stored.footer),
    cover: Object.assign({}, DEFAULT_OFFER_PDF_LAYOUT_PIECE, stored.cover),
  };
}
// Merges into just the one named piece - routes/offers.js always calls this
// with a single piece's full replacement fields, never the other two, so a
// plain top-level Object.assign (like setOfferPdfTemplate's) would silently
// wipe them; this keeps them untouched.
function setOfferPdfLayoutPiece(piece, v) {
  const current = getOfferPdfLayout();
  current[piece] = Object.assign({}, DEFAULT_OFFER_PDF_LAYOUT_PIECE, current[piece], v);
  setSetting('offer_pdf_layout', current);
  return current;
}

// Offer governance (Round 40) - admin-editable kill switches for the
// immutability/compliance behavior in routes/offers.js. Every flag here
// exists so a change in that behavior is a checkbox, not a code deploy:
// flipping lock_on_so_conversion off, for instance, reverts SO conversion
// to its pre-Round-40 behavior (never sets offers.locked) instantly, with
// no migration rollback needed - an offer already locked stays locked
// (see routes/offers.js's Admin-only /unlock for reversing that one by one).
const DEFAULT_OFFER_GOVERNANCE = {
  lock_on_so_conversion: true,
  require_library_clauses: false,
  // Offers visibility restriction (2026-10-07) - off by default, so nothing
  // changes for an install that's never touched this. ON scopes GET /offers
  // (list), GET /offers/:id (detail), and the Client 360 panel's offer
  // history to whoever raised the offer in the first place (see
  // lib/offerVisibility.js) - Admin/Management stay unrestricted, a
  // department HOD/supervisor additionally sees their own department's
  // (oversight-scoped) offers, everyone else sees only their own. Mutation
  // routes are deliberately untouched by this flag - it's about who can see
  // an offer, not who can act on one they already know the id of.
  restrict_offers_to_creator: false,
};
function getOfferGovernanceSettings() {
  return Object.assign({}, DEFAULT_OFFER_GOVERNANCE, getSetting('offer_governance', {}));
}
function setOfferGovernanceSettings(v) {
  setSetting('offer_governance', Object.assign({}, DEFAULT_OFFER_GOVERNANCE, getOfferGovernanceSettings(), v));
}

// Admin-configurable global sidebar group order (2026-10-14) - overrides
// the alphabetical default `NAV` order in public/js/app.js for every user.
// Stored as a plain array of group labels in the Admin's chosen order; an
// empty array (the default, nothing configured yet) means "use the
// alphabetical default, unchanged". Deliberately just a list of labels, not
// ids or indices - renderSidebar() matches by label and appends any group
// (including a brand-new one added in a later round, or a per-login
// dynamic group like a department's own Job Cards tab) that isn't in this
// list to the end in its own natural order, so a stale/incomplete saved
// order can never make a real group silently disappear from the sidebar.
const DEFAULT_SIDEBAR_GROUP_ORDER = [];
function getSidebarGroupOrder() {
  const v = getSetting('sidebar_group_order', DEFAULT_SIDEBAR_GROUP_ORDER);
  return Array.isArray(v) ? v : DEFAULT_SIDEBAR_GROUP_ORDER;
}
function setSidebarGroupOrder(v) {
  setSetting('sidebar_group_order', Array.isArray(v) ? v.map(String) : DEFAULT_SIDEBAR_GROUP_ORDER);
}

// Operating Expenses "Paid via" options, in the Admin-chosen order (2026-11-29). Existing operating_expenses.paid_via values are never
// rewritten, so removing an option here only stops it being offered for new rows. Always at least one option.
const DEFAULT_PAID_VIA = ['Bank', 'Cash'];
function cleanPaidVia(v) {
  const out = [];
  for (const x of Array.isArray(v) ? v : []) {
    const t = String(x == null ? '' : x).trim();
    if (t && !out.some(o => o.toLowerCase() === t.toLowerCase())) out.push(t);
  }
  return out;
}
function getPaidVia() {
  const v = cleanPaidVia(getSetting('operating_expense_paid_via', DEFAULT_PAID_VIA));
  return v.length ? v : DEFAULT_PAID_VIA.slice();
}
function setPaidVia(v) {
  const c = cleanPaidVia(v);
  if (!c.length) throw new Error('Keep at least one Paid via option.');
  setSetting('operating_expense_paid_via', c);
}

// Bank Guarantee reminder lead times in days (Admin-edited on the BG Dashboard), read by lib/bgReminderScan.js.
const DEFAULT_BG_LEAD_DAYS = { expiry_days: 30, claim_days: 7 };
function getBgLeadDays() {
  return { ...DEFAULT_BG_LEAD_DAYS, ...getSetting('bg_lead_days', {}) };
}
function setBgLeadDays(v) {
  const out = {};
  for (const k of Object.keys(DEFAULT_BG_LEAD_DAYS)) {
    const n = Number(v && v[k]);
    if (!Number.isInteger(n) || n < 1 || n > 365) throw new Error('Lead times must be whole numbers from 1 to 365 days.');
    out[k] = n;
  }
  setSetting('bg_lead_days', out);
}

// Weekly, department-wise pending-approvals digest (2026-11-13) - see
// lib/weeklyApprovalDigest.js for the send logic. day_of_week follows
// JS Date's own convention (0=Sunday..6=Saturday); hour is 0-23, server
// local time - this app has no per-user timezone concept anywhere else
// either, so "Admin-configurable day/time" means the server's own clock.
// bucket1_max_days/bucket2_max_days are the inclusive upper bound of the
// green/amber buckets (0..bucket1 = green, bucket1+1..bucket2 = amber,
// beyond = red). last_sent_at is written by the digest itself after a
// successful run, purely to stop an hourly scheduler tick from re-sending
// within the same week - never hand-edited.
const DEFAULT_WEEKLY_DIGEST = {
  enabled: true,
  day_of_week: 1, // Monday
  hour: 9,
  bucket1_max_days: 3,
  bucket2_max_days: 7,
  last_sent_at: null,
};
function getWeeklyDigestSettings() {
  return Object.assign({}, DEFAULT_WEEKLY_DIGEST, getSetting('weekly_digest', {}));
}
function setWeeklyDigestSettings(v) {
  setSetting('weekly_digest', Object.assign({}, DEFAULT_WEEKLY_DIGEST, getWeeklyDigestSettings(), v));
}

// System Outbound Channels (2026-11-24): one dedicated sender identity per automated-email PURPOSE, so daily/weekly
// reports, escalations and account emails each come from their own @venkateshwaraengineers.com address instead of the
// one global sender. Host/port/TLS always come from the global Email Settings; a channel may also carry its own SMTP
// username + password (needed when the mail server only lets a mailbox send as itself), otherwise it authenticates
// with the global account and sends AS the channel address (the server must allow that alias). smtp_pass is stored
// like the global smtp_pass and masked by the API.
const EMAIL_CHANNEL_KEYS = ['daily_reports', 'weekly_summary', 'escalations', 'approval_notifications', 'app_user', 'order_annexure', 'bank_guarantee', 'sales_offers']; // built-ins (never deletable)
const DEFAULT_EMAIL_CHANNELS = {
  approval_notifications: { label: 'Approval Alerts', from_address: 'Notification@venkateshwaraengineers.com', from_name: 'VE ERP Notifications', smtp_user: '', smtp_pass: '' },
  daily_reports: { label: 'Daily Reports', from_address: 'Daily_Reports@venkateshwaraengineers.com', from_name: 'VE ERP Daily Reports', smtp_user: '', smtp_pass: '' },
  weekly_summary: { label: 'Weekly Summary Report', from_address: 'Weekly_Summary_Report@venkateshwaraengineers.com', from_name: 'VE ERP Weekly Summary', smtp_user: '', smtp_pass: '' },
  escalations: { label: 'Escalations', from_address: 'Escalation@venkateshwaraengineers.com', from_name: 'VE ERP Escalations', smtp_user: '', smtp_pass: '' },
  app_user: { label: 'User Accounts / Password Reset', from_address: 'appuser@venkateshwaraengineers.com', from_name: 'VE ERP User Accounts', smtp_user: '', smtp_pass: '' },
  order_annexure: { label: 'Sales Order Annexure', from_address: 'Annexure_Order@venkateshwaraengineers.com', from_name: 'VE ERP Order Annexure', smtp_user: '', smtp_pass: '' },
  sales_offers: { label: 'Sales (Offers & Dispatch)', from_address: 'Sales@venkateshwaraengineers.com', from_name: 'Venkateshwara Engineers Sales', smtp_user: '', smtp_pass: '' },
  bank_guarantee: { label: 'Bank Guarantee', from_address: 'Bank_Guarantee@venkateshwaraengineers.com', from_name: 'VE ERP Bank Guarantee', smtp_user: '', smtp_pass: '' },
};
// Extra recipients on a channel (see lib/mailer.js sendMail({ workflow })): valid, case-insensitively de-duplicated addresses.
const EMAIL_ADDRESS_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
function parseEmailList(input) {
  const raw = Array.isArray(input) ? input : String(input || '').split(/[,;\s]+/);
  const seen = new Set(), valid = [], invalid = [];
  for (const r of raw) {
    const e = String(r || '').trim();
    if (!e) continue;
    if (!EMAIL_ADDRESS_RE.test(e)) { invalid.push(e); continue; }
    const k = e.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k); valid.push(e);
  }
  return { valid, invalid };
}
// One-time: the Daily Purchase Digest's own extra recipients / HOD toggle now live on the daily_reports channel (single source of truth).
let CHANNEL_EXTRAS_MIGRATED = false;
function migrateChannelExtras() {
  if (CHANNEL_EXTRAS_MIGRATED) return;
  CHANNEL_EXTRAS_MIGRATED = true;
  if (getSetting('email_channel_extras_migrated', false)) return;
  const dpd = getSetting('daily_purchase_digest', {});
  const saved = getSetting('email_channels', {});
  const prior = saved.daily_reports || {};
  saved.daily_reports = Object.assign({}, prior, {
    extra_recipients: parseEmailList([...(prior.extra_recipients || []), ...String(dpd.recipients || '').split(/[,;\s]+/)]).valid,
    include_default_recipients: dpd.include_hod_management !== false,
  });
  setSetting('email_channels', saved);
  setSetting('email_channel_extras_migrated', true);
}
function getEmailChannels() {
  migrateChannelExtras();
  const saved = getSetting('email_channels', {});
  const out = {};
  for (const k of EMAIL_CHANNEL_KEYS) out[k] = Object.assign({}, DEFAULT_EMAIL_CHANNELS[k], saved[k] || {});
  // Admin-created channels live in the same blob, flagged custom:true.
  for (const k of Object.keys(saved)) if (!out[k] && saved[k] && saved[k].custom) out[k] = Object.assign({ label: k, from_address: '', from_name: '', smtp_user: '', smtp_pass: '' }, saved[k]);
  for (const c of Object.values(out)) {
    c.extra_recipients = parseEmailList(c.extra_recipients).valid;
    c.include_default_recipients = c.include_default_recipients !== false;
  }
  return out;
}
function getEmailChannel(key) { return getEmailChannels()[key] || null; }
// patch = { key: { from_address, from_name, smtp_user, smtp_pass } } - only the keys/fields given are changed.
function setEmailChannels(patch) {
  const cur = getEmailChannels();
  for (const k of Object.keys(cur)) if (patch && patch[k]) cur[k] = Object.assign({}, cur[k], patch[k]);
  setSetting('email_channels', cur);
}
function addEmailChannel(key, chan) { const cur = getEmailChannels(); cur[key] = Object.assign({}, chan, { custom: true }); setSetting('email_channels', cur); }
function deleteEmailChannel(key) { const cur = getEmailChannels(); delete cur[key]; setSetting('email_channels', cur); }

// Which channel each automated-email WORKFLOW goes out through (Admin-assignable). `templates` are the Admin-editable
// email templates (lib/emailTemplates.js) that workflow uses; a workflow listing none shows "Built into the report".
const EMAIL_WORKFLOWS = {
  daily_purchase_digest: { label: 'Daily Purchase Digest', default_channel: 'daily_reports', templates: ['daily_purchase_digest'] },
  weekly_approval_digest: { label: 'Weekly Approval Digest', default_channel: 'weekly_summary', templates: ['weekly_approval_summary'] },
  returnable_challan_daily: { label: 'Daily Returnable Challan Summary', default_channel: 'daily_reports', templates: ['returnable_challan_daily'] },
  returnable_challan_weekly: { label: 'Weekly Returnable Challan Summary', default_channel: 'weekly_summary', templates: ['returnable_challan_weekly'] },
  approval_alerts: { label: 'Approval Alerts', default_channel: 'approval_notifications', templates: ['action_pending', 'approval_outcome_approved', 'approval_outcome_rejected', 'purchase_request_rejected', 'purchase_request_cancelled', 'purchase_request_line_cancelled'] },
  approval_escalations: { label: 'Approval Escalations (overdue steps)', default_channel: 'escalations', templates: ['action_escalation'] },
  // extras:false = channel extra recipients are NEVER added (the mail carries a plaintext password / goes to a client or vendor).
  user_accounts: { label: 'User Accounts / Password Reset', default_channel: 'app_user', templates: [], extras: false },
  so_annexure_hods: { label: 'Sales Order Annexure to HODs', default_channel: 'order_annexure', templates: ['so_annexure_hods'] },
  so_bg_due: { label: 'ABG / PBG to apply for (internal, to Finance)', default_channel: 'bank_guarantee', templates: ['so_bg_due'] },
  service_signoff_pending: { label: 'Service Report waiting for sign-off (internal, to Service HOD)', default_channel: 'approval_notifications', templates: ['service_signoff_pending'] },
  service_collection_due: { label: 'Service collection to verify (internal, to Accounts)', default_channel: 'approval_notifications', templates: ['service_collection_due'] },
  bg_reminders: { label: 'Bank Guarantee Pending / Expiry Reminders (internal, to Finance)', default_channel: 'bank_guarantee', templates: ['bg_internal_reminders'] },
  offer_send: { label: 'Offer / Quotation emailed to Client (manual)', default_channel: 'sales_offers', templates: ['offer_send'] },
  fg_dispatch_send: { label: 'FG Dispatch emailed to Client (manual)', default_channel: 'sales_offers', templates: ['fg_dispatch_send'] },
  bg_customer_followup: { label: 'Bank Guarantee Follow-up to Client / Vendor (manual)', default_channel: 'bank_guarantee', templates: ['bg_customer_followup'], extras: false },
};
// workflow key -> channel key; an assignment to a channel that no longer exists falls back to the default.
// One-time (flagged): installs that saved approval_alerts -> escalations (the old default) move to approval_notifications;
// a custom third channel chosen by an Admin is left alone. Runs before getEmailChannels so the new built-in exists.
let ALERTS_SPLIT_DONE = false;
function migrateApprovalAlertsSplit() {
  if (ALERTS_SPLIT_DONE) return;
  ALERTS_SPLIT_DONE = true;
  if (getSetting('approval_alerts_channel_split', false)) return;
  const saved = getSetting('email_workflows', {});
  if (saved.approval_alerts === 'escalations') { saved.approval_alerts = 'approval_notifications'; setSetting('email_workflows', saved); }
  // an Admin's custom escalation template was assigned under the old workflow key; carry it over
  const tpls = getSetting('email_workflow_templates', {});
  if (tpls['approval_alerts|action_escalation']) {
    tpls['approval_escalations|action_escalation'] = tpls['approval_alerts|action_escalation'];
    delete tpls['approval_alerts|action_escalation'];
    setSetting('email_workflow_templates', tpls);
  }
  setSetting('approval_alerts_channel_split', true);
}
function getEmailWorkflowChannels() {
  migrateApprovalAlertsSplit();
  const saved = getSetting('email_workflows', {});
  const chans = getEmailChannels();
  const out = {};
  for (const [k, w] of Object.entries(EMAIL_WORKFLOWS)) out[k] = chans[saved[k]] ? saved[k] : w.default_channel;
  return out;
}
function getWorkflowChannel(key) { return getEmailWorkflowChannels()[key]; }
function workflowAllowsExtras(key) { return !(EMAIL_WORKFLOWS[key] && EMAIL_WORKFLOWS[key].extras === false); }
function setEmailWorkflowChannels(map) {
  const saved = Object.assign({}, getSetting('email_workflows', {}));
  const chans = getEmailChannels();
  for (const k of Object.keys(EMAIL_WORKFLOWS)) if (map && map[k] && chans[map[k]]) saved[k] = map[k];
  setSetting('email_workflows', saved);
}

// Daily Purchase Digest (Purchase Velocity + open PO/PR aging email) - Admin-editable. send_time is HH:MM in IST
// (the server runs in Asia/Kolkata). last_sent_date (YYYY-MM-DD) is written by the digest itself BEFORE sending, so a
// restart or an overlapping timer tick can never send twice in one day - never hand-edited.
const DEFAULT_DAILY_PURCHASE_DIGEST = {
  enabled: false,
  recipients: '', // comma-separated extra addresses
  include_hod_management: true, // also send to active Purchase HOD(s) and Management users with an email
  send_time: '08:30',
  last_sent_date: null,
  last_sent_at: null,
  last_failed_at: null, // set by a failed send so a retry waits 30 minutes; cleared on success
};
// `recipients` (extra addresses) and `include_hod_management` are the daily_reports outbound channel's extra_recipients /
// include_default_recipients - one list, edited from either Company Settings panel.
function getDailyPurchaseDigestSettings() {
  const base = Object.assign({}, DEFAULT_DAILY_PURCHASE_DIGEST, getSetting('daily_purchase_digest', {}));
  const ch = getEmailChannels().daily_reports;
  base.recipients = ch.extra_recipients.join(', ');
  base.include_hod_management = ch.include_default_recipients;
  return base;
}
function setDailyPurchaseDigestSettings(v) {
  migrateChannelExtras();
  const { recipients, include_hod_management, ...rest } = v || {};
  const stored = getSetting('daily_purchase_digest', {});
  delete stored.recipients; delete stored.include_hod_management;
  setSetting('daily_purchase_digest', Object.assign({}, DEFAULT_DAILY_PURCHASE_DIGEST, stored, rest));
  const patch = {};
  if (recipients !== undefined) patch.extra_recipients = parseEmailList(recipients).valid;
  if (include_hod_management !== undefined) patch.include_default_recipients = !!include_hod_management;
  if (Object.keys(patch).length) setEmailChannels({ daily_reports: patch });
}

// Daily + Weekly Returnable Challan digests (lib/returnableChallanDigest.js). Each has its own extra recipients;
// the HOD / Management switch and the default return period are shared. last_* fields are written by the digest itself.
const DEFAULT_RETURNABLE_CHALLAN_DIGEST = {
  default_return_days: 30, // due date = challan date + this, when no Expected Return Date is entered
  include_hod_management: true,
  daily: { enabled: false, send_time: '09:00', recipients: '', last_sent_date: null, last_sent_at: null, last_failed_at: null },
  weekly: { enabled: false, day_of_week: 1, send_time: '09:00', recipients: '', last_sent_date: null, last_sent_at: null, last_failed_at: null },
};
function getReturnableChallanDigestSettings() {
  const saved = getSetting('returnable_challan_digest', {});
  const d = DEFAULT_RETURNABLE_CHALLAN_DIGEST;
  return { ...d, ...saved, daily: { ...d.daily, ...saved.daily }, weekly: { ...d.weekly, ...saved.weekly } };
}
function setReturnableChallanDigestSettings(v) {
  const cur = getReturnableChallanDigestSettings();
  setSetting('returnable_challan_digest', { ...cur, ...v, daily: { ...cur.daily, ...v.daily }, weekly: { ...cur.weekly, ...v.weekly } });
}

// Fixed typography for the offer PDF's hand-tuned default letterhead - every
// value below is copied exactly from what used to be (and, before that, was
// once again) hardcoded literal in lib/offerPdf.js, so its default output
// never changes. Not admin-editable (that settings panel was removed) -
// lib/offerPdf.js imports this constant directly. show_page_numbers is off -
// Puppeteer's built-in pageNumber/totalPages footer classes were misaligning
// the footer's flex layout, so the "Page X of Y" line is dropped rather than
// fixed in place, per the repo owner's request (2026-09-30).
const DEFAULT_OFFER_DESIGN_TOKENS = {
  body_font_family: "'Calibri', Arial, sans-serif",
  body_font_size_px: 13.3,
  body_line_height: 1.5,
  body_color: '#111111',
  heading_color: '#111111',
  header_title_color: '#0000FF',
  header_title_size_px: 34.5,
  header_subtitle_color: '#808080',
  header_subtitle_size_px: 13.3,
  footer_font_size_px: 13.3,
  footer_color: '#000000',
  show_page_numbers: false,
  legal_notice_text: '',
};

// Admin-configurable scope for the project.plan_spares permission
// (2026-11-14) - a holder of that permission can Plan/Edit Department
// Targets without project.manage; this toggle decides whether that access
// is restricted to Spares-type projects only (traced via the project's own
// Sales Order -> the Offer that confirmed it -> offers.offer_format) or
// widened to the same reach project.manage already has (any project).
// Default is the narrower 'spares_only' - granting the permission at all
// is already an explicit Admin action, so the default shouldn't also
// silently hand out full planning access.
const DEFAULT_PROJECT_PLAN_SPARES_MODE = 'spares_only';
function getProjectPlanSparesMode() {
  const v = getSetting('project_plan_spares_mode', DEFAULT_PROJECT_PLAN_SPARES_MODE);
  return v === 'same_as_manage' ? 'same_as_manage' : 'spares_only';
}
function setProjectPlanSparesMode(v) {
  setSetting('project_plan_spares_mode', v === 'same_as_manage' ? 'same_as_manage' : 'spares_only');
}

// Zoho WorkDrive customer-document sync (lib/workdrive.js). Off until an Admin connects and enables it.
const DEFAULT_WORKDRIVE = { dc: 'zoho.com', client_id: '', client_secret: '', refresh_token: '', root_folder_id: '0t70sf01ceb71cd5a4a82b3e27ba378026c54', backup_folder_id: 'm2wnt3ed4ac3d5e84420abced16738c1783ff', enabled: false, connected_at: null };
// WhatsApp / SMS gateways for customer OTPs (lib/otp.js). Nothing is sent until a provider is filled in.
const DEFAULT_MESSAGING = { primary: 'whatsapp', whatsapp: { provider: 'none' }, sms: { provider: 'none' } };
function getMessagingSettings() { return Object.assign({}, DEFAULT_MESSAGING, getSetting('messaging', {})); }
function setMessagingSettings(v) { setSetting('messaging', v); }
function getWorkdriveSettings() { return Object.assign({}, DEFAULT_WORKDRIVE, getSetting('workdrive', {})); }
function setWorkdriveSettings(v) { setSetting('workdrive', Object.assign({}, getWorkdriveSettings(), v)); }

module.exports = { getMessagingSettings, setMessagingSettings, getBgLeadDays, setBgLeadDays, getWorkdriveSettings, setWorkdriveSettings, getSetting, setSetting, getCompanySettings, setCompanySettings, getEmailSettings, setEmailSettings, getInboundMailSettings, setInboundMailSettings, getPurchaseInboundMailSettings, setPurchaseInboundMailSettings, getServiceAckMailSettings, setServiceAckMailSettings, getPurchaseSettings, setPurchaseSettings, getServiceSettings, setServiceSettings, getOfferPdfTemplate, setOfferPdfTemplate, getOfferGovernanceSettings, setOfferGovernanceSettings, getOfferPdfLayout, setOfferPdfLayoutPiece, getSidebarGroupOrder, setSidebarGroupOrder, getPaidVia, setPaidVia, DEFAULT_PAID_VIA, getWeeklyDigestSettings, setWeeklyDigestSettings, getDailyPurchaseDigestSettings, setDailyPurchaseDigestSettings, getReturnableChallanDigestSettings, setReturnableChallanDigestSettings, EMAIL_CHANNEL_KEYS, EMAIL_WORKFLOWS, getEmailChannels, getEmailChannel, setEmailChannels, addEmailChannel, deleteEmailChannel, getEmailWorkflowChannels, getWorkflowChannel, workflowAllowsExtras, parseEmailList, setEmailWorkflowChannels, getProjectPlanSparesMode, setProjectPlanSparesMode, DEFAULT_COMPANY, DEFAULT_EMAIL, DEFAULT_INBOUND_MAIL, DEFAULT_PURCHASE_INBOUND_MAIL, DEFAULT_SERVICE_ACK_MAIL, DEFAULT_PURCHASE, DEFAULT_SERVICE, DEFAULT_OFFER_PDF_TEMPLATE, DEFAULT_OFFER_GOVERNANCE, DEFAULT_OFFER_DESIGN_TOKENS, DEFAULT_OFFER_PDF_LAYOUT, DEFAULT_SIDEBAR_GROUP_ORDER, DEFAULT_WEEKLY_DIGEST, DEFAULT_PROJECT_PLAN_SPARES_MODE };
