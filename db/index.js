const { DatabaseSync } = require('node:sqlite');
const fs = require('fs');
const path = require('path');

const dataDir = process.env.DATA_DIR || __dirname;
if (process.env.DATA_DIR) {
  fs.mkdirSync(dataDir, { recursive: true });
}
const dbPath = path.join(dataDir, 'erp.db');
const isNew = !fs.existsSync(dbPath);
const raw = new DatabaseSync(dbPath);
raw.exec('PRAGMA journal_mode = WAL');
raw.exec('PRAGMA foreign_keys = ON');

const schema = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
raw.exec(schema);

// Additive migrations - `CREATE TABLE IF NOT EXISTS` in schema.sql handles new
// tables safely, but new columns on existing tables need ALTER TABLE, which
// has no "IF NOT EXISTS" for columns in SQLite. Try each; ignore "duplicate
// column" errors so this stays safe to run against an already-migrated DB.
const MIGRATIONS = [
  `ALTER TABLE sales_orders ADD COLUMN annexure_path TEXT`,
  `ALTER TABLE job_cards ADD COLUMN planned_start TEXT`,
  `ALTER TABLE job_cards ADD COLUMN planned_end TEXT`,
  `ALTER TABLE job_cards ADD COLUMN duration_days INTEGER DEFAULT 7`,
  `ALTER TABLE job_cards ADD COLUMN sequence INTEGER`,
  `ALTER TABLE job_cards ADD COLUMN parent_job_card_id INTEGER`,
  `ALTER TABLE job_cards ADD COLUMN title TEXT`,
  `ALTER TABLE job_cards ADD COLUMN is_adhoc INTEGER DEFAULT 0`,
  `ALTER TABLE users ADD COLUMN is_supervisor INTEGER DEFAULT 0`,
  `ALTER TABLE service_requests ADD COLUMN employee_id INTEGER REFERENCES employees(id)`,
  `ALTER TABLE service_requests ADD COLUMN scheduled_date TEXT`,
  `ALTER TABLE service_requests ADD COLUMN customer_name TEXT`,
  `ALTER TABLE service_requests ADD COLUMN contact_person TEXT`,
  `ALTER TABLE service_requests ADD COLUMN contact_phone TEXT`,
  `ALTER TABLE items ADD COLUMN barcode TEXT`,
  `ALTER TABLE items ADD COLUMN hsn_code TEXT`,
  `ALTER TABLE items ADD COLUMN location TEXT`,
  `ALTER TABLE items ADD COLUMN status TEXT DEFAULT 'Approved'`,
  `ALTER TABLE items ADD COLUMN submitted_by INTEGER REFERENCES users(id)`,
  `ALTER TABLE items ADD COLUMN created_from_pr_id INTEGER`,
  `ALTER TABLE purchase_requests ADD COLUMN item_text TEXT`,
  `ALTER TABLE approval_chain_steps ADD COLUMN requires_supervisor INTEGER DEFAULT 0`,
  // 'role' (approver_role_id [+ HOD]) or 'requester_hod' (the requester's own department HOD,
  // walking up org_nodes; approver_role_id ignored). See lib/approvals.js stepApprovers().
  `ALTER TABLE approval_chain_steps ADD COLUMN approver_type TEXT DEFAULT 'role'`,
  // HOD vs Supervisor split (2026-12-07): users.is_hod = department head; is_supervisor = team/floor lead.
  // approval_chain_steps.requires_supervisor keeps its historical meaning "HOD only" (every bootstrap
  // writes it); requires_team_supervisor = "Supervisor only" (falls back to HOD). See lib/approvals.js.
  `ALTER TABLE users ADD COLUMN is_hod INTEGER DEFAULT 0`,
  `ALTER TABLE users ADD COLUMN default_delegate_id INTEGER REFERENCES users(id)`,
  `ALTER TABLE approval_chain_steps ADD COLUMN requires_team_supervisor INTEGER DEFAULT 0`,
  `ALTER TABLE employees ADD COLUMN employment_type TEXT DEFAULT 'Full-time'`,
  `ALTER TABLE employees ADD COLUMN permanent_address TEXT`,
  `ALTER TABLE employees ADD COLUMN temporary_address TEXT`,
  `ALTER TABLE employees ADD COLUMN pan_number TEXT`,
  `ALTER TABLE employees ADD COLUMN blood_group TEXT`,
  `ALTER TABLE employees ADD COLUMN emergency_contact_name TEXT`,
  `ALTER TABLE employees ADD COLUMN emergency_contact_phone TEXT`,
  `ALTER TABLE employees ADD COLUMN exit_date TEXT`,
  `ALTER TABLE leave_types ADD COLUMN is_paid INTEGER DEFAULT 1`,
  `ALTER TABLE leave_types ADD COLUMN probation_months INTEGER DEFAULT 0`,
  `ALTER TABLE leave_types ADD COLUMN accrual TEXT DEFAULT 'Annual'`,
  `ALTER TABLE leave_types ADD COLUMN carry_forward INTEGER DEFAULT 0`,
  `ALTER TABLE leave_types ADD COLUMN max_carry_forward REAL DEFAULT 0`,
  `ALTER TABLE salary_advances ADD COLUMN installments INTEGER DEFAULT 1`,
  `ALTER TABLE salary_advances ADD COLUMN installment_amount REAL DEFAULT 0`,
  `ALTER TABLE salary_advances ADD COLUMN installments_paid INTEGER DEFAULT 0`,
  `ALTER TABLE salary_schedule ADD COLUMN leave_deduction REAL DEFAULT 0`,
  `ALTER TABLE salary_schedule ADD COLUMN advance_deduction_detail TEXT`,
  // ---- Round 3 ----
  `ALTER TABLE service_requests ADD COLUMN reopen_reason TEXT`,
  // ---- Round 3 fixes ----
  `ALTER TABLE employees ADD COLUMN bank_name TEXT`,
  `ALTER TABLE employees ADD COLUMN account_number TEXT`,
  `ALTER TABLE employees ADD COLUMN ifsc_code TEXT`,
  `ALTER TABLE employees ADD COLUMN aadhaar_number TEXT`,
  `ALTER TABLE employees ADD COLUMN passport_number TEXT`,
  `ALTER TABLE employees ADD COLUMN visa_availability TEXT`,
  `ALTER TABLE employees ADD COLUMN driving_license_number TEXT`,
  `CREATE TABLE IF NOT EXISTS attachments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    entity_type TEXT NOT NULL,
    entity_id INTEGER NOT NULL,
    file_path TEXT NOT NULL,
    original_name TEXT,
    uploaded_by INTEGER REFERENCES users(id),
    uploaded_at TEXT DEFAULT (datetime('now','localtime'))
  )`,
  // ---- Round 5: Vendor Master expansion ----
  `ALTER TABLE vendors ADD COLUMN legal_name TEXT`,
  `ALTER TABLE vendors ADD COLUMN trade_name TEXT`,
  `ALTER TABLE vendors ADD COLUMN gstin TEXT`,
  `ALTER TABLE vendors ADD COLUMN pan TEXT`,
  `ALTER TABLE vendors ADD COLUMN vendor_type TEXT`,
  `ALTER TABLE vendors ADD COLUMN is_msme INTEGER DEFAULT 0`,
  `ALTER TABLE vendors ADD COLUMN msme_number TEXT`,
  `ALTER TABLE vendors ADD COLUMN state TEXT`,
  `ALTER TABLE vendors ADD COLUMN state_code TEXT`,
  `ALTER TABLE vendors ADD COLUMN address_line1 TEXT`,
  `ALTER TABLE vendors ADD COLUMN address_line2 TEXT`,
  `ALTER TABLE vendors ADD COLUMN city TEXT`,
  `ALTER TABLE vendors ADD COLUMN pincode TEXT`,
  `ALTER TABLE vendors ADD COLUMN country TEXT DEFAULT 'India'`,
  `ALTER TABLE vendors ADD COLUMN bank_name TEXT`,
  `ALTER TABLE vendors ADD COLUMN bank_account_number TEXT`,
  `ALTER TABLE vendors ADD COLUMN bank_ifsc TEXT`,
  `ALTER TABLE vendors ADD COLUMN bank_account_holder TEXT`,
  `ALTER TABLE vendors ADD COLUMN payment_terms TEXT`,
  `ALTER TABLE vendors ADD COLUMN payment_terms_days INTEGER DEFAULT 0`,
  `ALTER TABLE vendors ADD COLUMN status TEXT DEFAULT 'Active'`,
  `ALTER TABLE vendors ADD COLUMN po_email TEXT`,
  // ---- Round 5: Purchase orders GST fields ----
  `ALTER TABLE purchase_orders ADD COLUMN hsn_code TEXT`,
  `ALTER TABLE purchase_orders ADD COLUMN gst_rate REAL DEFAULT 18`,
  `ALTER TABLE purchase_orders ADD COLUMN gst_amount REAL DEFAULT 0`,
  `ALTER TABLE purchase_orders ADD COLUMN terms TEXT`,
  `ALTER TABLE purchase_orders ADD COLUMN delivery_date TEXT`,
  // ---- Round 5: Settings (generic key-value) ----
  `CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT
  )`,
  // ---- Round 5: Finance - Sales Invoices ----
  `CREATE TABLE IF NOT EXISTS sales_invoices (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    invoice_no TEXT UNIQUE,
    sales_order_id INTEGER REFERENCES sales_orders(id),
    client_id INTEGER REFERENCES clients(id),
    invoice_date TEXT DEFAULT (datetime('now','localtime')),
    place_of_supply TEXT,
    buyer_gstin TEXT,
    buyer_state TEXT,
    taxable_value REAL DEFAULT 0,
    cgst REAL DEFAULT 0,
    sgst REAL DEFAULT 0,
    igst REAL DEFAULT 0,
    total_value REAL DEFAULT 0,
    status TEXT DEFAULT 'Draft',
    created_by INTEGER REFERENCES users(id),
    created_at TEXT DEFAULT (datetime('now','localtime'))
  )`,
  `CREATE TABLE IF NOT EXISTS sales_invoice_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    invoice_id INTEGER NOT NULL REFERENCES sales_invoices(id),
    description TEXT NOT NULL,
    hsn_code TEXT,
    quantity REAL DEFAULT 1,
    unit TEXT DEFAULT 'Nos',
    rate REAL DEFAULT 0,
    taxable_value REAL DEFAULT 0,
    gst_rate REAL DEFAULT 18,
    sort_order INTEGER DEFAULT 0
  )`,
  // ---- Round 5: Operating Expenses ----
  `CREATE TABLE IF NOT EXISTS operating_expenses (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    expense_date TEXT DEFAULT (datetime('now','localtime')),
    category TEXT,
    description TEXT,
    amount REAL NOT NULL,
    paid_via TEXT DEFAULT 'Bank',
    created_by INTEGER REFERENCES users(id),
    created_at TEXT DEFAULT (datetime('now','localtime'))
  )`,
  // ---- Round 5: Asset Management ----
  `CREATE TABLE IF NOT EXISTS assets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    asset_code TEXT UNIQUE,
    name TEXT NOT NULL,
    category TEXT,
    purchase_date TEXT,
    purchase_value REAL DEFAULT 0,
    vendor_id INTEGER REFERENCES vendors(id),
    department_id INTEGER REFERENCES departments(id),
    custodian_id INTEGER REFERENCES employees(id),
    useful_life_years REAL DEFAULT 5,
    depreciation_method TEXT DEFAULT 'StraightLine',
    salvage_value REAL DEFAULT 0,
    status TEXT DEFAULT 'Active',
    disposal_date TEXT,
    disposal_value REAL,
    created_by INTEGER REFERENCES users(id),
    created_at TEXT DEFAULT (datetime('now','localtime'))
  )`,
  `CREATE TABLE IF NOT EXISTS asset_maintenance_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    asset_id INTEGER NOT NULL REFERENCES assets(id),
    log_date TEXT DEFAULT (datetime('now','localtime')),
    type TEXT DEFAULT 'Preventive',
    description TEXT,
    cost REAL DEFAULT 0,
    performed_by TEXT,
    next_due_date TEXT,
    created_by INTEGER REFERENCES users(id),
    created_at TEXT DEFAULT (datetime('now','localtime'))
  )`,
  // ---- Round 5: Ticketing ----
  `CREATE TABLE IF NOT EXISTS tickets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ticket_no TEXT UNIQUE,
    subject TEXT NOT NULL,
    description TEXT,
    category TEXT,
    priority TEXT DEFAULT 'Medium',
    department_id INTEGER REFERENCES departments(id),
    raised_by INTEGER REFERENCES users(id),
    assigned_to INTEGER REFERENCES users(id),
    status TEXT DEFAULT 'Open',
    created_at TEXT DEFAULT (datetime('now','localtime')),
    updated_at TEXT DEFAULT (datetime('now','localtime'))
  )`,
  `CREATE TABLE IF NOT EXISTS ticket_comments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ticket_id INTEGER NOT NULL REFERENCES tickets(id),
    user_id INTEGER REFERENCES users(id),
    comment TEXT NOT NULL,
    created_at TEXT DEFAULT (datetime('now','localtime'))
  )`,
  // ---- Round 6: Sales & Marketing upgrade ----
  `ALTER TABLE leads ADD COLUMN lead_source TEXT`,
  `ALTER TABLE leads ADD COLUMN lost_reason TEXT`,
  `ALTER TABLE leads ADD COLUMN lost_reason_detail TEXT`,
  `ALTER TABLE leads ADD COLUMN stage_changed_at TEXT`,
  `ALTER TABLE offers ADD COLUMN parent_offer_id INTEGER REFERENCES offers(id)`,
  // ---- Round 7: Time & Motion tracking ----
  `ALTER TABLE job_cards ADD COLUMN allocated_at TEXT`,
  `CREATE TABLE IF NOT EXISTS lead_activities (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lead_id INTEGER NOT NULL REFERENCES leads(id),
    activity_type TEXT NOT NULL,        -- Call, Email, Meeting, Site Visit, Demo, Note
    notes TEXT,
    due_date TEXT,
    completed_at TEXT,
    created_by INTEGER REFERENCES users(id),
    created_at TEXT DEFAULT (datetime('now','localtime'))
  )`,
  // ---- Round 7: Service Centers ----
  `ALTER TABLE stock_movements ADD COLUMN service_center_id INTEGER REFERENCES service_centers(id)`,
  `CREATE TABLE IF NOT EXISTS sales_targets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    period TEXT NOT NULL,               -- YYYY-MM
    owner_id INTEGER REFERENCES users(id),   -- NULL = company-wide target
    target_value REAL NOT NULL DEFAULT 0,
    created_by INTEGER REFERENCES users(id),
    created_at TEXT DEFAULT (datetime('now','localtime'))
  )`,
  // ---- Round 9: Service Report - replicate the printed field-service form ----
  `ALTER TABLE service_reports ADD COLUMN sl_no TEXT`,
  `ALTER TABLE service_reports ADD COLUMN customer_name TEXT`,
  `ALTER TABLE service_reports ADD COLUMN customer_address TEXT`,
  `ALTER TABLE service_reports ADD COLUMN contact_person TEXT`,
  `ALTER TABLE service_reports ADD COLUMN contact_no TEXT`,
  `ALTER TABLE service_reports ADD COLUMN engineer_name TEXT`,
  `ALTER TABLE service_reports ADD COLUMN visit_from TEXT`,
  `ALTER TABLE service_reports ADD COLUMN visit_to TEXT`,
  `ALTER TABLE service_reports ADD COLUMN days_at_site REAL`,
  `ALTER TABLE service_reports ADD COLUMN activity_date TEXT`,
  `ALTER TABLE service_reports ADD COLUMN activity_start_time TEXT`,
  `ALTER TABLE service_reports ADD COLUMN activity_end_time TEXT`,
  `ALTER TABLE service_reports ADD COLUMN machine_type TEXT`,
  `ALTER TABLE service_reports ADD COLUMN machine_capacity TEXT`,
  `ALTER TABLE service_reports ADD COLUMN type_of_visit TEXT`,
  `ALTER TABLE service_reports ADD COLUMN reason_for_visit TEXT`,
  `ALTER TABLE service_reports ADD COLUMN faults_found TEXT`,
  `ALTER TABLE service_reports ADD COLUMN action_taken TEXT`,
  `ALTER TABLE service_reports ADD COLUMN completion_remarks TEXT`,
  `ALTER TABLE service_reports ADD COLUMN amount_updown_food REAL DEFAULT 0`,
  `ALTER TABLE service_reports ADD COLUMN machine_working_satisfactorily TEXT`,
  `ALTER TABLE service_reports ADD COLUMN visit_rating TEXT`,
  `ALTER TABLE service_reports ADD COLUMN overall_feedback TEXT`,
  `ALTER TABLE service_reports ADD COLUMN customer_remarks TEXT`,
  `ALTER TABLE service_reports ADD COLUMN customer_signatory_mobile TEXT`,
  `ALTER TABLE service_reports ADD COLUMN engineer_remarks TEXT`,
  `ALTER TABLE service_reports ADD COLUMN engineer_signatory_mobile TEXT`,
  // ---- Round 10: signature capture, service center address already exists ----
  `ALTER TABLE service_reports ADD COLUMN customer_signature_path TEXT`,
  // ---- Round 13: Purchase multi-vendor quotes for high-value PRs ----
  `ALTER TABLE purchase_requests ADD COLUMN quotes_required INTEGER DEFAULT 0`,
  // ---- Round 15: Service Request Queue enhancements (job-state, geolocation, 15-day reopen) ----
  `ALTER TABLE service_requests ADD COLUMN job_status TEXT DEFAULT 'Assigned'`,
  `ALTER TABLE service_requests ADD COLUMN closed_at TEXT`,
  `ALTER TABLE service_requests ADD COLUMN start_lat REAL`,
  `ALTER TABLE service_requests ADD COLUMN start_lng REAL`,
  `ALTER TABLE service_requests ADD COLUMN start_captured_at TEXT`,
  `ALTER TABLE service_requests ADD COLUMN end_lat REAL`,
  `ALTER TABLE service_requests ADD COLUMN end_lng REAL`,
  `ALTER TABLE service_requests ADD COLUMN end_captured_at TEXT`,
  // ---- Round 16: PO/SO commercial terms (LD clause + promised delivery) and Bank Guarantee tracking ----
  `ALTER TABLE sales_orders ADD COLUMN promised_delivery_date TEXT`,
  `ALTER TABLE sales_orders ADD COLUMN ld_percentage REAL`,
  `ALTER TABLE sales_orders ADD COLUMN ld_cap_percentage REAL`,
  `ALTER TABLE sales_orders ADD COLUMN ld_trigger_notes TEXT`,
  `ALTER TABLE purchase_orders ADD COLUMN ld_percentage REAL`,
  `ALTER TABLE purchase_orders ADD COLUMN ld_cap_percentage REAL`,
  `ALTER TABLE purchase_orders ADD COLUMN ld_trigger_notes TEXT`,
  `CREATE TABLE IF NOT EXISTS payment_milestones (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_type TEXT NOT NULL,              -- 'SO' or 'PO'
    order_id INTEGER NOT NULL,
    milestone_name TEXT NOT NULL,
    due_type TEXT NOT NULL DEFAULT 'Date', -- 'Date' or 'Event'
    due_date TEXT,
    linked_event TEXT,
    percentage REAL,
    amount REAL,
    status TEXT DEFAULT 'Pending',         -- Pending, Invoiced, Received, Overdue
    created_by INTEGER REFERENCES users(id),
    created_at TEXT DEFAULT (datetime('now','localtime'))
  )`,
  `CREATE TABLE IF NOT EXISTS bank_guarantees (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    bg_no TEXT UNIQUE,
    bg_type TEXT NOT NULL,                 -- 'Advance' or 'Performance'
    order_type TEXT NOT NULL,              -- 'SO' or 'PO'
    order_id INTEGER NOT NULL,
    project_id INTEGER REFERENCES projects(id),
    issuing_bank TEXT,
    beneficiary TEXT,
    value REAL NOT NULL DEFAULT 0,
    issue_date TEXT,
    validity_expiry TEXT NOT NULL,
    claim_expiry TEXT,
    milestone_link TEXT,
    status TEXT DEFAULT 'Active',          -- Active, PendingRelease, Released, Expired, Extended, Invoked
    released_at TEXT,
    released_by INTEGER REFERENCES users(id),
    created_by INTEGER REFERENCES users(id),
    created_at TEXT DEFAULT (datetime('now','localtime'))
  )`,
  `CREATE TABLE IF NOT EXISTS notifications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER REFERENCES users(id),
    source_type TEXT NOT NULL,             -- BG_EXPIRY, PO_DELIVERY_OVERDUE, SO_DELIVERY_OVERDUE, PAYMENT_MILESTONE_DUE
    source_id INTEGER NOT NULL,
    message TEXT NOT NULL,
    is_read INTEGER DEFAULT 0,
    created_at TEXT DEFAULT (datetime('now','localtime'))
  )`,
  // ---- Round 17: parallel department scheduling on the Targets sheet ----
  // A stage marked parallel_with_previous starts on the same day as the
  // stage immediately above it in the plan, instead of waiting for that
  // stage to finish - see the date-math in PUT /projects/:id/plan.
  `ALTER TABLE job_cards ADD COLUMN parallel_with_previous INTEGER DEFAULT 0`,
  `CREATE TABLE IF NOT EXISTS bg_reminder_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    bg_id INTEGER NOT NULL REFERENCES bank_guarantees(id),
    trigger_reason TEXT NOT NULL,          -- ExpiryApproaching, ProjectCompleted, MilestoneReached, ClaimExpiryApproaching
    triggered_at TEXT DEFAULT (datetime('now','localtime')),
    status TEXT DEFAULT 'PendingReview',   -- PendingReview, Verified, EmailSent, Dismissed
    reviewed_by INTEGER REFERENCES users(id),
    reviewed_at TEXT,
    email_sent_to TEXT,
    email_sent_at TEXT
  )`,
  // ---- Round 18: historical/manual Bank Guarantees with no matching SO/PO
  // in this system (data migration). order_type gains a third value, 'LEGACY'
  // - order_id is stored as 0 (there's no real FK on this polymorphic column
  // to violate) and legacy_ref carries the old system's/paper record's own
  // reference number as plain audit text. See routes/dataImport.js.
  `ALTER TABLE bank_guarantees ADD COLUMN legacy_ref TEXT`,
  // 2026-12-09: a manually entered (LEGACY) BG is tied to a real client; SO-linked BGs carry their order's client. Nullable (PO BGs have none).
  `ALTER TABLE bank_guarantees ADD COLUMN client_id INTEGER REFERENCES clients(id)`,
  `UPDATE bank_guarantees SET client_id = (SELECT so.client_id FROM sales_orders so WHERE so.id = bank_guarantees.order_id) WHERE order_type = 'SO' AND client_id IS NULL`,
  // 2026-12-13: customer PO reference and reminder address on the BG; closed_for_date = the BG date a reminder was dismissed / sent against.
  `ALTER TABLE bank_guarantees ADD COLUMN customer_po_no TEXT`,
  `ALTER TABLE bank_guarantees ADD COLUMN customer_po_date TEXT`,
  `ALTER TABLE bank_guarantees ADD COLUMN reminder_email TEXT`,
  `ALTER TABLE bg_reminder_log ADD COLUMN closed_for_date TEXT`,
  // ABG / PBG "apply now" reminders, once per Sales Order and type (lib/soBgReminders.js). No FK, so it never blocks an order delete.
  `CREATE TABLE IF NOT EXISTS so_bg_reminders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sales_order_id INTEGER NOT NULL,
    bg_type TEXT NOT NULL,
    triggered_at TEXT,
    todo_created_at TEXT,
    notified_at TEXT,
    UNIQUE (sales_order_id, bg_type)
  )`,
  // ---- Round 19: To-Do List (action items logged against a department HOD
  // and handed to whoever actually has the action) - see routes/todos.js.
  `CREATE TABLE IF NOT EXISTS todos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    hod_id INTEGER REFERENCES users(id),
    assigned_to INTEGER NOT NULL REFERENCES users(id),
    start_date TEXT NOT NULL,
    target_date TEXT NOT NULL,
    brief_description TEXT NOT NULL,
    details TEXT,
    status TEXT DEFAULT 'Pending',         -- Pending, InProgress, Completed, OnHold
    created_by INTEGER REFERENCES users(id),
    completed_at TEXT,
    created_at TEXT DEFAULT (datetime('now','localtime'))
  )`,
  // ---- Round 20: FOC customer capture independent of an SO, auto-generated
  // Client ID, and structured Bill-to/Ship-to addresses per client.
  `ALTER TABLE foc_requests ADD COLUMN client_id INTEGER REFERENCES clients(id)`,
  `ALTER TABLE foc_requests ADD COLUMN customer_name TEXT`,
  `ALTER TABLE foc_requests ADD COLUMN contact_person TEXT`,
  `ALTER TABLE foc_requests ADD COLUMN contact_phone TEXT`,
  // FOC department routing: the approver must pick which department will
  // physically issue the material as part of approving it (not a separate
  // step afterward), so the department, the printable Annexure, and the
  // in-app to-do it fires are all in place the moment a request goes
  // Approved. issued_by/issued_at give the same audit trail Mark Issued
  // already had for approved_by/approved_at, just never actually recorded.
  `ALTER TABLE foc_requests ADD COLUMN fulfilling_department_id INTEGER REFERENCES departments(id)`,
  `ALTER TABLE foc_requests ADD COLUMN issued_by INTEGER REFERENCES users(id)`,
  `ALTER TABLE foc_requests ADD COLUMN issued_at TEXT`,
  `ALTER TABLE clients ADD COLUMN client_code TEXT`,
  `CREATE TABLE IF NOT EXISTS client_addresses (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    client_id INTEGER NOT NULL REFERENCES clients(id),
    address_type TEXT NOT NULL,        -- 'Billing' or 'Shipping'
    label TEXT,                        -- e.g. "Head Office", "Plant 2 - Manesar"
    line1 TEXT NOT NULL,
    line2 TEXT,
    city TEXT,
    state TEXT,
    state_code TEXT,                   -- drives CGST/SGST vs IGST on invoices/proforma
    pincode TEXT,
    gstin TEXT,
    is_default INTEGER DEFAULT 0,
    created_at TEXT DEFAULT (datetime('now','localtime'))
  )`,
  // ---- Round 21: admin-editable dropdown options for the Offers/Quotations
  // form's Application / Type of System / Material of Construction fields -
  // one generic table for all three (same shape), see routes/offers.js.
  `CREATE TABLE IF NOT EXISTS offer_field_options (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    field_name TEXT NOT NULL,     -- 'application' | 'type_of_system' | 'material_of_construction'
    value TEXT NOT NULL,
    sort_order INTEGER DEFAULT 0,
    active INTEGER DEFAULT 1,
    UNIQUE(field_name, value)
  )`,
  // ---- Round 22: Proforma Invoices (Advance / Pre-Dispatch) - separate from
  // sales_invoices since a proforma is not a fiscal tax document, doesn't
  // consume the tax-invoice-number sequence, and doesn't push the SO to
  // Invoiced. One SO can have several (one Advance, one PreDispatch) plus
  // exactly one eventual tax invoice - see routes/finance.js.
  `CREATE TABLE IF NOT EXISTS proforma_invoices (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    proforma_no TEXT UNIQUE,
    sales_order_id INTEGER NOT NULL REFERENCES sales_orders(id),
    client_id INTEGER REFERENCES clients(id),
    milestone_id INTEGER REFERENCES payment_milestones(id),
    invoice_type TEXT NOT NULL,        -- 'Advance' or 'PreDispatch'
    proforma_date TEXT DEFAULT (datetime('now','localtime')),
    place_of_supply TEXT,
    buyer_gstin TEXT,
    buyer_state TEXT,
    taxable_value REAL DEFAULT 0,
    cgst REAL DEFAULT 0,
    sgst REAL DEFAULT 0,
    igst REAL DEFAULT 0,
    total_value REAL DEFAULT 0,
    status TEXT DEFAULT 'Draft',       -- Draft, Sent, Received, Cancelled
    created_by INTEGER REFERENCES users(id),
    created_at TEXT DEFAULT (datetime('now','localtime'))
  )`,
  `CREATE TABLE IF NOT EXISTS proforma_invoice_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    proforma_id INTEGER NOT NULL REFERENCES proforma_invoices(id),
    description TEXT NOT NULL,
    taxable_value REAL DEFAULT 0,
    gst_rate REAL DEFAULT 18,
    sort_order INTEGER DEFAULT 0
  )`,
  // ---- Round 23: To-Do activity log - notes the assignee (or the logging
  // HOD/Admin) attaches to a To-Do over its life, plus an auto-logged entry
  // per status change, so the two merge into one timeline. See routes/todos.js.
  `CREATE TABLE IF NOT EXISTS todo_updates (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    todo_id INTEGER NOT NULL REFERENCES todos(id),
    user_id INTEGER REFERENCES users(id),
    note TEXT NOT NULL,
    status_at_update TEXT,
    created_at TEXT DEFAULT (datetime('now','localtime'))
  )`,
  // ---- Round 24: BG claim-expiry compliance workflow - a system-generated
  // To-Do needs a priority to flag urgency, and a source_type/source_id
  // pointer (same polymorphic pattern as `notifications`) so the scan job
  // can tell "is there already an open To-Do for this BG's claim deadline"
  // without fragile text matching. See lib/bgReminderScan.js.
  `ALTER TABLE todos ADD COLUMN priority TEXT DEFAULT 'Normal'`,
  `ALTER TABLE todos ADD COLUMN source_type TEXT`,
  `ALTER TABLE todos ADD COLUMN source_id INTEGER`,
  // ---- Round 25: Organizational Hierarchy - a self-referential rollup tree
  // (Region -> Unit -> Department -> Team) that sits ABOVE the existing
  // departments/roles/is_supervisor model for reporting purposes only. A
  // leaf node optionally maps to a real `departments` row via department_id,
  // which is how the rollup report aggregates real data (headcount, salary
  // cost) up the tree. Deliberately additive: no existing permission check,
  // HOD flag, or department itself is touched by this table's existence.
  // See routes/orgHierarchy.js.
  `CREATE TABLE IF NOT EXISTS org_nodes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    node_type TEXT NOT NULL,           -- Region, Unit, Department, Team
    parent_id INTEGER REFERENCES org_nodes(id),
    department_id INTEGER REFERENCES departments(id),
    sort_order INTEGER DEFAULT 0,
    created_at TEXT DEFAULT (datetime('now','localtime'))
  )`,
  // ---- Round 26: Offer version-control gaps closed - an offer's iteration
  // history had no link back to the enquiry/RFQ that started it (only to the
  // client), and no note of *why* a version was revised. See lib/offerVersioning.js.
  `ALTER TABLE offers ADD COLUMN lead_id INTEGER REFERENCES leads(id)`,
  `ALTER TABLE offers ADD COLUMN revision_reason TEXT`,
  // ---- Round 27: Automated Statement of Accounts. sales_invoices.mark-paid
  // only ever flipped a whole invoice to Paid with no record of when/how much/
  // by what mode money actually arrived - not enough to build a real
  // per-client running balance. payment_receipts is the missing credit side;
  // a Statement of Accounts is (non-cancelled sales_invoices as debits) +
  // (payment_receipts as credits), sorted by date. See lib/soaLedger.js.
  `CREATE TABLE IF NOT EXISTS payment_receipts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    receipt_no TEXT UNIQUE,
    client_id INTEGER NOT NULL REFERENCES clients(id),
    sales_invoice_id INTEGER REFERENCES sales_invoices(id),
    amount REAL NOT NULL,
    receipt_date TEXT NOT NULL,
    mode TEXT NOT NULL,                -- Cash, Cheque, NEFT, RTGS, UPI, Other
    reference_no TEXT,
    notes TEXT,
    created_by INTEGER REFERENCES users(id),
    created_at TEXT DEFAULT (datetime('now','localtime'))
  )`,
  // SOA dispatch cadence config: one row with client_id NULL is the org-wide
  // default; a row with client_id set overrides it for that client only
  // (enforced application-side for the NULL row, and by a partial unique
  // index below for client rows - see routes/soa.js).
  `CREATE TABLE IF NOT EXISTS soa_settings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    client_id INTEGER REFERENCES clients(id),
    frequency TEXT NOT NULL DEFAULT 'Off',   -- Off, Monthly, Quarterly
    enabled INTEGER NOT NULL DEFAULT 0,
    updated_by INTEGER REFERENCES users(id),
    updated_at TEXT DEFAULT (datetime('now','localtime'))
  )`,
  // A generated-but-not-yet-emailed statement, mirroring bg_reminder_log's
  // internal-verify-then-email pattern so no statement reaches a customer's
  // inbox without a human checking it first. See lib/soaScan.js.
  `CREATE TABLE IF NOT EXISTS soa_dispatch_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    client_id INTEGER NOT NULL REFERENCES clients(id),
    period_start TEXT NOT NULL,
    period_end TEXT NOT NULL,
    closing_balance REAL,
    status TEXT DEFAULT 'PendingReview',     -- PendingReview, Verified, EmailSent, Dismissed
    generated_at TEXT DEFAULT (datetime('now','localtime')),
    reviewed_by INTEGER REFERENCES users(id),
    reviewed_at TEXT,
    email_sent_to TEXT,
    email_sent_at TEXT
  )`,
  // ---- Round 28: Order Confirmation & Annexure Dual-Approval. Confirming an
  // offer still creates the Sales Order/Project/job cards instantly (never
  // gated - production isn't delayed), but the two customer/execution-facing
  // documents it produces now each need their own review -> approve -> lock
  // before being considered final. See lib/reviewWorkflow.js and
  // routes/orderConfirmation.js.
  `CREATE TABLE IF NOT EXISTS order_confirmations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sales_order_id INTEGER NOT NULL UNIQUE REFERENCES sales_orders(id),
    delivery_terms TEXT,
    payment_terms TEXT,
    special_instructions TEXT,
    status TEXT DEFAULT 'Draft',       -- Draft, PendingApproval, Approved, Rejected
    submitted_by INTEGER REFERENCES users(id),
    submitted_at TEXT,
    approved_by INTEGER REFERENCES users(id),
    approved_at TEXT,
    rejection_reason TEXT,
    locked INTEGER DEFAULT 0,
    created_at TEXT DEFAULT (datetime('now','localtime')),
    updated_at TEXT DEFAULT (datetime('now','localtime'))
  )`,
  // The annexure's actual technical content still comes from its sales
  // order's (frozen, version-controlled) offer - this row is the review
  // wrapper around that generated document: notes, an optional manually
  // revised file, and the approve/lock state. Regenerating or reuploading
  // the underlying file is blocked once locked (see routes/sales.js and
  // routes/orderConfirmation.js).
  `CREATE TABLE IF NOT EXISTS annexure_reviews (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sales_order_id INTEGER NOT NULL UNIQUE REFERENCES sales_orders(id),
    review_notes TEXT,
    status TEXT DEFAULT 'Draft',       -- Draft, PendingApproval, Approved, Rejected
    submitted_by INTEGER REFERENCES users(id),
    submitted_at TEXT,
    approved_by INTEGER REFERENCES users(id),
    approved_at TEXT,
    rejection_reason TEXT,
    locked INTEGER DEFAULT 0,
    unlocked_by INTEGER REFERENCES users(id),   -- Admin who reopened an Approved review for revision (2026-10-09) - approved_by/approved_at stay untouched as the original approval's own record
    unlocked_at TEXT,
    created_at TEXT DEFAULT (datetime('now','localtime')),
    updated_at TEXT DEFAULT (datetime('now','localtime'))
  )`,
  // ---- Round 29: Password reset + welcome email + SR activity log.
  // users had no email at all - it's needed both to look someone up for a
  // password reset and to send the welcome email on account creation.
  // Nullable/unenforced-unique on purpose: many existing accounts (and
  // Admin/demo logins) will never have one set, and that's fine - reset-by-
  // email and the welcome email simply don't apply to them.
  `ALTER TABLE users ADD COLUMN email TEXT`,
  // Set on any account whose current password was auto-generated (welcome
  // email) or reset via a token, rather than chosen by the person - checked
  // at login to force a change before they can use the app with a password
  // that passed through an email inbox.
  `ALTER TABLE users ADD COLUMN must_change_password INTEGER DEFAULT 0`,
  // One reset/activation flow, not two - setting a first password on a new
  // account and resetting a forgotten one are the same operation
  // (token proves "this really is that email's owner", then set a password),
  // so `purpose` is a label for the email copy, not a fork in the logic.
  // Only the token's hash is ever stored, never the raw token itself (same
  // reasoning as a password hash) - see lib/passwordReset.js.
  `CREATE TABLE IF NOT EXISTS password_reset_tokens (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id),
    token_hash TEXT NOT NULL,
    purpose TEXT NOT NULL DEFAULT 'PasswordReset',   -- PasswordReset, AccountActivation
    expires_at TEXT NOT NULL,
    used_at TEXT,
    created_at TEXT DEFAULT (datetime('now','localtime'))
  )`,
  // Free-form activity log for a Service Request, independent of the
  // formal status/job-status state machines already in service_requests -
  // support/ops can log "called customer, waiting on part" without that
  // being a status transition. Same shape as todo_updates (the same need,
  // solved once before for To-Dos): a note plus an optional status_change/
  // action_taken pair, so a real transition (including a reopen) can be
  // annotated in the same timeline as pure commentary. See routes/service.js.
  `CREATE TABLE IF NOT EXISTS sr_updates (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sr_id INTEGER NOT NULL REFERENCES service_requests(id),
    user_id INTEGER REFERENCES users(id),
    note TEXT,
    status_change TEXT,
    action_taken TEXT,
    created_at TEXT DEFAULT (datetime('now','localtime'))
  )`,
  // ---- Round 22: Cross-department oversight (e.g. one HOD covering both
  // Electrical and Service without merging the two departments/roles - see
  // lib/roleOversight.js) and Daily Work Log entries becoming assignable
  // (status + who assigned it) instead of pure free-text.
  `CREATE TABLE IF NOT EXISTS role_oversight (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id),
    oversees_role_id INTEGER NOT NULL REFERENCES roles(id),
    granted_by INTEGER REFERENCES users(id),
    created_at TEXT DEFAULT (datetime('now','localtime'))
  )`,
  `ALTER TABLE daily_work_logs ADD COLUMN status TEXT`,
  `ALTER TABLE daily_work_logs ADD COLUMN assigned_by INTEGER REFERENCES users(id)`,
  // ---- Round 23: Item Master edit/delete approval gate. Editing or
  // deleting an item already in the (Approved) master doesn't touch the
  // live row directly for a non-Admin - it's queued here and only applied
  // once approved, so nothing changes underneath a transaction already in
  // flight against that item. Admin edits/deletes apply immediately (same
  // "Admin bypasses the gate" convention used throughout this app). See
  // routes/masters.js.
  `CREATE TABLE IF NOT EXISTS item_pending_changes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    item_id INTEGER NOT NULL REFERENCES items(id),
    change_type TEXT NOT NULL,          -- Edit, Delete
    proposed_fields TEXT,               -- JSON of {field: value} - null for Delete
    status TEXT DEFAULT 'Pending',      -- Pending, Approved, Rejected
    requested_by INTEGER REFERENCES users(id),
    requested_at TEXT DEFAULT (datetime('now','localtime')),
    reviewed_by INTEGER REFERENCES users(id),
    reviewed_at TEXT,
    review_note TEXT
  )`,
  // ---- Round 24: Purchase Requests become multi-line-item. Each PR can now
  // carry more than one item/qty/value line, mirroring the challan_items
  // child-table pattern. purchase_requests keeps its own item_id/quantity/
  // estimated_value columns as a mirror of the first line (+ the summed
  // value) so any read path not yet updated for multi-line still works.
  `CREATE TABLE IF NOT EXISTS purchase_request_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    purchase_request_id INTEGER NOT NULL REFERENCES purchase_requests(id),
    item_id INTEGER REFERENCES items(id),
    item_text TEXT,
    quantity REAL NOT NULL,
    estimated_value REAL DEFAULT 0,
    sort_order INTEGER DEFAULT 0
  )`,
  // Tracks which PR line a PO was raised against, since Purchase Orders stay
  // single-item even though a PR can now have several lines.
  `ALTER TABLE purchase_orders ADD COLUMN purchase_request_item_id INTEGER REFERENCES purchase_request_items(id)`,
  // ---- Round 25: multiple company Bill-To/Ship-To address profiles (e.g.
  // separate factory/office locations), mirroring the existing
  // client_addresses pattern but with no parent - there's only ever one
  // company. A PO can pick which one applies instead of the single flat
  // registered_address on lib/settings.js's company blob.
  `CREATE TABLE IF NOT EXISTS company_addresses (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    address_type TEXT NOT NULL,        -- 'Billing' or 'Shipping'
    label TEXT,                        -- e.g. "Head Office", "Factory - Faridabad"
    line1 TEXT NOT NULL,
    line2 TEXT,
    city TEXT,
    state TEXT,
    state_code TEXT,
    pincode TEXT,
    gstin TEXT,
    is_default INTEGER DEFAULT 0,
    created_at TEXT DEFAULT (datetime('now','localtime'))
  )`,
  `ALTER TABLE purchase_orders ADD COLUMN company_address_id INTEGER REFERENCES company_addresses(id)`,
  // ---- Round 26: per-offer section include/exclude toggles for the
  // generated PDF (Technical Specifications, Make of Bought-Out Items,
  // Inclusions/Exclusions/Utilities+Instrument Air as one group, since the
  // Offer Builder already edits all four of those fields together on one
  // tab). NULL on a pre-existing row (ALTER TABLE doesn't backfill it here)
  // is treated as "show" in lib/offerPdf.js, same as a fresh DEFAULT 1 row -
  // no existing offer's PDF changes until someone explicitly unchecks a box.
  `ALTER TABLE offers ADD COLUMN show_tech_specs INTEGER DEFAULT 1`,
  `ALTER TABLE offers ADD COLUMN show_bought_out INTEGER DEFAULT 1`,
  `ALTER TABLE offers ADD COLUMN show_inclusions_exclusions INTEGER DEFAULT 1`,
  // ---- Round 27: Section Title library - an admin-managed catalog of named
  // machinery/scope lines (title + description + summary + picture) that the
  // Offer Builder's "Add Machinery / Scope Line" form can pick from to
  // auto-fill the description/image instead of retyping them on every
  // offer. offer_items.section_title/description/image_path stay plain
  // copied values (same as before) rather than FKs into this table, so
  // deleting or editing a library entry never touches any offer already
  // built from it.
  `CREATE TABLE IF NOT EXISTS section_title_library (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL UNIQUE,
    description TEXT,
    summary TEXT,
    image_path TEXT,
    created_by INTEGER REFERENCES users(id),
    created_at TEXT DEFAULT (datetime('now','localtime'))
  )`,
  // ---- Round 28: Sales Order Bank Guarantee terms. bank_guarantees (Round
  // 17-ish) already tracks an actual BG once someone creates one, but
  // nothing on the SO itself declares that an ABG/PBG is owed in the first
  // place - creating one has been a fully manual, disconnected step. These
  // columns are the SO-side "this order requires a BG" declaration; the
  // actual BG record it's satisfied by is still resolved at read time via
  // bank_guarantees WHERE order_type='SO' AND order_id=<so>, same
  // polymorphic link every other BG consumer already uses (no new FK).
  `ALTER TABLE sales_orders ADD COLUMN abg_required INTEGER DEFAULT 0`,
  `ALTER TABLE sales_orders ADD COLUMN order_type TEXT NOT NULL DEFAULT 'Standard'`,
  // Inventory upload batches + per-row before-images (2026-11-30) - see lib/inventoryImport.js
  `CREATE TABLE IF NOT EXISTS inventory_import_batches (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    status TEXT NOT NULL DEFAULT 'Previewed',
    filename TEXT,
    create_missing INTEGER DEFAULT 0,
    plan_json TEXT,
    created_by INTEGER REFERENCES users(id),
    created_at TEXT,
    applied_by INTEGER REFERENCES users(id),
    applied_at TEXT,
    snapshot_path TEXT,
    start_movement_id INTEGER,
    updated_count INTEGER DEFAULT 0,
    created_count INTEGER DEFAULT 0,
    rolled_back_by INTEGER REFERENCES users(id),
    rolled_back_at TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS inventory_import_rows (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    batch_id INTEGER NOT NULL REFERENCES inventory_import_batches(id),
    item_id INTEGER NOT NULL,
    item_code TEXT,
    created INTEGER DEFAULT 0,
    before_json TEXT,
    new_stock REAL,
    movement_id INTEGER
  )`,
  // Sales Order's own editable copy of Offer content (2026-11-30) - see lib/soContent.js
  `ALTER TABLE sales_orders ADD COLUMN contact_person TEXT`,
  `ALTER TABLE sales_orders ADD COLUMN contact_phone TEXT`,
  `ALTER TABLE sales_orders ADD COLUMN contact_email TEXT`,
  `ALTER TABLE sales_orders ADD COLUMN subject TEXT`,
  `ALTER TABLE sales_orders ADD COLUMN customer_reference TEXT`,
  `ALTER TABLE sales_orders ADD COLUMN drawing_no TEXT`,
  `ALTER TABLE sales_orders ADD COLUMN application TEXT`,
  `ALTER TABLE sales_orders ADD COLUMN type_of_system TEXT`,
  `ALTER TABLE sales_orders ADD COLUMN material_of_construction TEXT`,
  `ALTER TABLE sales_orders ADD COLUMN inclusions TEXT`,
  `ALTER TABLE sales_orders ADD COLUMN exclusions TEXT`,
  `ALTER TABLE sales_orders ADD COLUMN utilities_requirement TEXT`,
  `ALTER TABLE sales_orders ADD COLUMN instrument_air_supply TEXT`,
  `ALTER TABLE sales_orders ADD COLUMN show_tech_specs INTEGER DEFAULT 1`,
  `ALTER TABLE sales_orders ADD COLUMN show_bought_out INTEGER DEFAULT 1`,
  `ALTER TABLE sales_orders ADD COLUMN show_inclusions_exclusions INTEGER DEFAULT 1`,
  `ALTER TABLE sales_orders ADD COLUMN content_copied INTEGER DEFAULT 0`,
  `CREATE TABLE IF NOT EXISTS sales_order_tech_specs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sales_order_id INTEGER NOT NULL REFERENCES sales_orders(id),
    spec_key TEXT NOT NULL,
    spec_value TEXT,
    sort_order INTEGER DEFAULT 0
  )`,
  `CREATE TABLE IF NOT EXISTS sales_order_bought_out_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sales_order_id INTEGER NOT NULL REFERENCES sales_orders(id),
    component TEXT NOT NULL,
    make TEXT,
    sort_order INTEGER DEFAULT 0
  )`,
  `CREATE TABLE IF NOT EXISTS sales_order_annexure_rows (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sales_order_id INTEGER NOT NULL REFERENCES sales_orders(id),
    description TEXT,
    qty TEXT,
    unit TEXT,
    remarks TEXT,
    sort_order INTEGER DEFAULT 0
  )`,
  `ALTER TABLE sales_orders ADD COLUMN abg_percentage REAL`,
  `ALTER TABLE sales_orders ADD COLUMN abg_amount REAL`,
  `ALTER TABLE sales_orders ADD COLUMN abg_validity_days INTEGER`,
  `ALTER TABLE sales_orders ADD COLUMN pbg_required INTEGER DEFAULT 0`,
  `ALTER TABLE sales_orders ADD COLUMN pbg_percentage REAL`,
  `ALTER TABLE sales_orders ADD COLUMN pbg_amount REAL`,
  `ALTER TABLE sales_orders ADD COLUMN pbg_validity_days INTEGER`,
  `ALTER TABLE sales_orders ADD COLUMN bg_terms_notes TEXT`,
  // ---- Round 40: Offer immutability. Set once an offer is converted to a
  // Sales Order (routes/offers.js POST /:id/confirm) - the schema.sql
  // triggers below (and the app-level guard in lib/offerVersioning.js) both
  // refuse any further UPDATE/DELETE/INSERT against a locked offer or its
  // items/tech-specs/bought-out/terms, short of an Admin-only, audited
  // unlock (POST /:id/unlock). Whether conversion sets this flag at all is
  // itself an admin-editable, easily reversible setting - see
  // lib/settings.js's getOfferGovernanceSettings().
  `ALTER TABLE offers ADD COLUMN locked INTEGER DEFAULT 0`,
  `ALTER TABLE offers ADD COLUMN locked_at TEXT`,
  `ALTER TABLE offers ADD COLUMN locked_reason TEXT`,
  // ---- RFQ workflow: a quote can now optionally be tied to one specific PR
  // line item (purchase_request_item_id) instead of only ever being a
  // whole-PR lump sum - NULL keeps the original behavior (whole-PR quote)
  // so the existing 2-quotes-required threshold flow is untouched. The
  // payment_terms/delivery_commit_date/quoted_qty columns capture what the
  // RFQ actually asked vendors for; rfq_request_id is a soft trace back to
  // the rfq_requests row that prompted this quote, when there was one (a
  // quote can still be entered by hand with no RFQ ever sent, same as today).
  `ALTER TABLE purchase_request_quotes ADD COLUMN purchase_request_item_id INTEGER REFERENCES purchase_request_items(id)`,
  `ALTER TABLE purchase_request_quotes ADD COLUMN payment_terms TEXT`,
  `ALTER TABLE purchase_request_quotes ADD COLUMN delivery_commit_date TEXT`,
  `ALTER TABLE purchase_request_quotes ADD COLUMN quoted_qty REAL`,
  `ALTER TABLE purchase_request_quotes ADD COLUMN rfq_request_id INTEGER REFERENCES rfq_requests(id)`,
  // ---- Optional additional offsite copy of each backup, uploaded to Zoho
  // WorkDrive by lib/zohoWorkdrive.js alongside the existing email option -
  // see the Backups & migration section of README.md for setup.
  `ALTER TABLE backup_runs ADD COLUMN zoho_uploaded INTEGER DEFAULT 0`,
  `ALTER TABLE backup_runs ADD COLUMN zoho_file_id TEXT`,
  `ALTER TABLE backup_runs ADD COLUMN zoho_error TEXT`,
  `ALTER TABLE backup_runs ADD COLUMN zoho_source TEXT`, // which credentials uploaded: .env or Company Settings
  // ---- Foreign Payments: lets an uploaded attachment declare which of the
  // ARIM-style document categories it is (Payment Advice, Bill of Entry,
  // Bill of Lading, Vendor Invoice, Proforma Invoice, Other) - optional and
  // NULL for every attachment type that existed before this (BG scans,
  // expense voucher receipts, etc.), which just never show a category.
  `ALTER TABLE attachments ADD COLUMN document_type TEXT`,
  // ---- Per-department outgoing email identity ----
  // Lets a department's own name/address show as the "From" on the mail it
  // sends (PO/RFQ emails from Purchase, Invoice/Proforma emails from Sales,
  // SOA/BG reminder emails from Accounts) while still relaying through the
  // one shared SMTP account in lib/settings.js - NULL (the default) falls
  // back to that global From Name/Address, so this is opt-in per department.
  `ALTER TABLE departments ADD COLUMN email_from_name TEXT`,
  `ALTER TABLE departments ADD COLUMN email_from_address TEXT`,
  // ---- Backup resilience: a single unreadable file under uploads (a
  // corrupted volume block, a broken symlink) used to abort the whole
  // backup via fs.cpSync. The copy is now per-file and skips a bad file
  // instead of failing the run - this records which files it had to skip
  // (JSON array of {path, error}) so an Admin can see what's actually
  // missing from a given backup's artifact.
  `ALTER TABLE backup_runs ADD COLUMN skipped_files TEXT`,
  // ---- Equipment Description summary text ----
  // section_title_library already had a `summary` field, but nothing ever
  // copied it onto an offer item or rendered it - picking a library section
  // title only ever carried over title/description/image. This is that
  // missing piece, copied at use time same as description/image_path (see
  // section_title_library's own comment) so editing the library later never
  // changes an offer already built from it.
  `ALTER TABLE offer_items ADD COLUMN summary TEXT`,
  // ---- Section Title suggestions ----
  // A user typing a brand-new section title directly on an offer item (the
  // "type a new one" path, bypassing the library dropdown) never reached
  // section_title_library - the next person quoting similar equipment had
  // no way to find it and just retyped it again. This is a lightweight
  // review queue: the typed title/description/summary/picture is recorded
  // here (never touching the offer item itself, which saves normally
  // either way) and every Admin gets a To-Do to approve it into the real
  // library or reject it - see routes/offers.js's item create/update.
  `CREATE TABLE IF NOT EXISTS section_title_suggestions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    description TEXT,
    summary TEXT,
    image_path TEXT,
    offer_id INTEGER REFERENCES offers(id),
    offer_item_id INTEGER REFERENCES offer_items(id),
    suggested_by INTEGER REFERENCES users(id),
    status TEXT DEFAULT 'Pending',
    reviewed_by INTEGER REFERENCES users(id),
    reviewed_at TEXT,
    created_at TEXT DEFAULT (datetime('now','localtime'))
  )`,
  // ---- Per-user page access overrides ----
  // The role matrix (role_page_access) and Extra Page Access are additive
  // only - neither can take a page away from one specific person without
  // reconfiguring their whole role. This is the missing subtractive half:
  // one row per (user, page) that either adds a page the role/extra grants
  // don't cover, or removes one they do - see lib/pageAccess.js's
  // computeAllowedPages(), the single place all of role_page_access,
  // extra_page_access and this table are merged into the page list a user
  // actually sees (routes/auth.js's /my-pages, and the Admin-only
  // per-user preview in routes/admin.js).
  `CREATE TABLE IF NOT EXISTS user_page_overrides (
    user_id INTEGER NOT NULL REFERENCES users(id),
    page_id TEXT NOT NULL,
    access TEXT NOT NULL CHECK (access IN ('granted', 'revoked')),
    granted_by INTEGER REFERENCES users(id),
    created_at TEXT DEFAULT (datetime('now','localtime')),
    PRIMARY KEY (user_id, page_id)
  )`,
  // ---- Extra permission grants (2026-11-17) ----
  // Extra Page Access (extra_page_access) only ever grants page VISIBILITY -
  // a page whose actions are gated by requirePermission still 403s for
  // someone who can only see it, unless their whole role also holds the
  // underlying code. This is the missing other half: the identical
  // Department/User one-off-exception shape, but for an actual permission
  // code, so Admin can grant e.g. store.manage to one specific person
  // without widening it to their whole role. Checked by middleware/auth.js's
  // hasPermission() alongside the normal role_permissions lookup.
  `CREATE TABLE IF NOT EXISTS extra_permission_access (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    scope TEXT NOT NULL,                -- 'Department' or 'User'
    department_id INTEGER REFERENCES departments(id),
    user_id INTEGER REFERENCES users(id),
    permission_code TEXT NOT NULL,
    granted_at TEXT DEFAULT (datetime('now','localtime'))
  )`,
  // ---- Per-project pipeline stage exclusion ----
  // Every project got the exact same fixed 10-stage (+5 Manufacturing
  // sub-stage) job-card tree, unconditionally - a purely bought-out/trading
  // order still got Design, Electrical, Manufacturing and every one of its
  // sub-processes stamped out alongside Purchase and Store, all sitting
  // there Pending forever. Worse, "just leave it unplanned" doesn't work as
  // a workaround: the handover gate and the project-completion check in
  // routes/projects.js only ever tested status != 'Completed', so an
  // unplanned stage would silently block every later stage from ever
  // starting and the project from ever completing. job_cards.status can now
  // also be 'NotApplicable' (see lib/pipeline.js's excludeJobCard/
  // includeJobCard) - these two columns are just the audit trail of who
  // excluded a stage and when, cleared again on re-include.
  `ALTER TABLE job_cards ADD COLUMN excluded_at TEXT`,
  `ALTER TABLE job_cards ADD COLUMN excluded_by INTEGER REFERENCES users(id)`,

  // Offer commercial terms (delivery/LD/BG) - the same fields sales_orders
  // already has (Round 16/28's commercial-terms form), now also on the
  // offer itself. Today these are only ever typed in manually on the SO
  // after conversion, with nothing on the Offer to originate them from; an
  // offer that never gets a customer PO back has no fallback "what did we
  // commit to" record at all. Copied into the new sales_orders row at
  // confirm time (routes/offers.js POST /:id/confirm) as its starting
  // terms - still independently editable afterward, same as before.
  `ALTER TABLE offers ADD COLUMN promised_delivery_date TEXT`,
  `ALTER TABLE offers ADD COLUMN ld_percentage REAL`,
  `ALTER TABLE offers ADD COLUMN ld_cap_percentage REAL`,
  `ALTER TABLE offers ADD COLUMN ld_trigger_notes TEXT`,
  `ALTER TABLE offers ADD COLUMN abg_required INTEGER DEFAULT 0`,
  `ALTER TABLE offers ADD COLUMN abg_percentage REAL`,
  `ALTER TABLE offers ADD COLUMN abg_amount REAL`,
  `ALTER TABLE offers ADD COLUMN abg_validity_days INTEGER`,
  `ALTER TABLE offers ADD COLUMN pbg_required INTEGER DEFAULT 0`,
  `ALTER TABLE offers ADD COLUMN pbg_percentage REAL`,
  `ALTER TABLE offers ADD COLUMN pbg_amount REAL`,
  `ALTER TABLE offers ADD COLUMN pbg_validity_days INTEGER`,
  `ALTER TABLE offers ADD COLUMN bg_terms_notes TEXT`,

  // Customer PO capture + cross-check against the SO's own commercial terms.
  // po_status: Pending (not yet decided), NotProvided (customer never sent
  // a formal PO - the SO's own terms, which trace back to the Offer, govern
  // instead), Received (a PO was logged below). po_terms_status is the
  // auto-computed comparison result once Received: Matched, MismatchPending
  // (blocks any not-yet-started job card on this project - see
  // routes/projects.js PATCH /job-cards/:id), or MismatchAcknowledged (a
  // human explicitly accepted the discrepancy - see /po/acknowledge-mismatch).
  // Recomputed by lib/poTerms.js's recomputePoTermsStatus() any time either
  // side's terms change, not just when the PO is first logged.
  `ALTER TABLE sales_orders ADD COLUMN po_status TEXT DEFAULT 'Pending'`,
  `ALTER TABLE sales_orders ADD COLUMN po_number TEXT`,
  `ALTER TABLE sales_orders ADD COLUMN po_date TEXT`,
  `ALTER TABLE sales_orders ADD COLUMN po_delivery_date TEXT`,
  `ALTER TABLE sales_orders ADD COLUMN po_ld_percentage REAL`,
  `ALTER TABLE sales_orders ADD COLUMN po_ld_cap_percentage REAL`,
  `ALTER TABLE sales_orders ADD COLUMN po_abg_required INTEGER DEFAULT 0`,
  `ALTER TABLE sales_orders ADD COLUMN po_abg_percentage REAL`,
  `ALTER TABLE sales_orders ADD COLUMN po_abg_amount REAL`,
  `ALTER TABLE sales_orders ADD COLUMN po_abg_validity_days INTEGER`,
  `ALTER TABLE sales_orders ADD COLUMN po_pbg_required INTEGER DEFAULT 0`,
  `ALTER TABLE sales_orders ADD COLUMN po_pbg_percentage REAL`,
  `ALTER TABLE sales_orders ADD COLUMN po_pbg_amount REAL`,
  `ALTER TABLE sales_orders ADD COLUMN po_pbg_validity_days INTEGER`,
  `ALTER TABLE sales_orders ADD COLUMN po_terms_status TEXT DEFAULT 'NotApplicable'`,
  `ALTER TABLE sales_orders ADD COLUMN po_mismatch_fields TEXT`,
  `ALTER TABLE sales_orders ADD COLUMN po_terms_resolution_notes TEXT`,
  `ALTER TABLE sales_orders ADD COLUMN po_terms_resolved_by INTEGER REFERENCES users(id)`,
  `ALTER TABLE sales_orders ADD COLUMN po_terms_resolved_at TEXT`,

  // RFQ vendor-response mailbox scan: captures the outbound RFQ email's
  // Message-ID at send time, so an inbound reply's In-Reply-To/References
  // header can be matched back to the exact RFQ+vendor it's replying to
  // (see lib/inboundRfqMail.js) - a vendor can easily have more than one
  // open RFQ from us at once, so matching by sender address alone isn't
  // reliable enough on its own.
  `ALTER TABLE rfq_request_vendors ADD COLUMN sent_message_id TEXT`,
  `ALTER TABLE rfq_request_emails ADD COLUMN sent_message_id TEXT`,

  // ---- Offer Equipment Description references (customer-reference-only,
  // decoupled from pricing): lets an offer show a library item's picture and
  // summary on the PDF's Equipment Description page purely for the
  // customer's reference, without adding it as a priced Scope-of-Supply
  // line - e.g. a related product a customer would recognize even though
  // it's not part of what's being quoted. Deliberately its own table rather
  // than a "reference only" flag on offer_items, so it can never affect
  // pricing/grand-total logic anywhere that reads offer_items. title/summary/
  // image_path are copied from the library entry at the moment it's picked
  // (section_title_library_id is kept only as a soft trace of where it came
  // from, same as offer_items' relationship to the library) - NOT resolved
  // live at PDF render time, so editing or deleting the library entry later
  // never changes what an already-generated/sent offer shows, consistent
  // with this app's offer-immutability rules.
  `CREATE TABLE IF NOT EXISTS offer_equipment_references (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    offer_id INTEGER NOT NULL REFERENCES offers(id),
    section_title_library_id INTEGER REFERENCES section_title_library(id),
    title TEXT NOT NULL,
    summary TEXT,
    image_path TEXT,
    sort_order INTEGER DEFAULT 0,
    created_at TEXT DEFAULT (datetime('now','localtime'))
  )`,

  // Purchase Order line items (Round: PO multi-line items): payment_terms is
  // a header-level field, same as delivery_date/ld_*/terms - a multi-item PO
  // is still stored as one purchase_orders row per line item (see
  // routes/purchase.js's POST /orders `lines` support), all sharing one
  // po_no, so this column is duplicated onto every line's row and kept in
  // sync across them by PATCH /orders/:id/commercial-terms.
  `ALTER TABLE purchase_orders ADD COLUMN payment_terms TEXT`,

  // Stock In/Out redesign (Round: tabbed Receive/Issue panel): an OUT
  // movement can now record which department the material was issued to
  // (Store fulfills requests from every other department and needs to
  // record whose request it was) and, separately from project_id, which
  // client it was issued against - a quick customer-facing issue that
  // isn't tracked as a formal Project. Both nullable: neither applies to
  // an IN movement, and an OUT movement not tied to either still works
  // exactly as before.
  `ALTER TABLE stock_movements ADD COLUMN department_id INTEGER REFERENCES departments(id)`,
  `ALTER TABLE stock_movements ADD COLUMN client_id INTEGER REFERENCES clients(id)`,

  // Purchase Order approval gate (Purchase HOD -> Management, value-gated) -
  // same approval_id-on-the-entity pattern purchase_requests already uses,
  // so the PR resubmit/"prior rejection" UX conventions carry straight over.
  // See bootstrapPurchaseOrderApproval() below for the chain/steps themselves.
  `ALTER TABLE purchase_orders ADD COLUMN approval_id INTEGER REFERENCES approvals(id)`,

  // ---- Accounts Payable: Purchase Invoices (vendor bills) + vendor Credit
  // Notes. Separate from purchase_orders (a commitment, already approved on
  // its own) - a Purchase Invoice is booking what the vendor actually
  // billed, which can only ever be for quantity already received (see
  // purchase_order_line_id below, checked against poReceivedQty() at
  // booking time in routes/finance.js). Own invoice_no sequence (our
  // internal booking reference) alongside the vendor's own bill number/date,
  // which is what GST return matching actually needs. See
  // bootstrapPurchaseInvoiceApproval() for the approval chain.
  `CREATE TABLE IF NOT EXISTS purchase_invoices (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    invoice_no TEXT UNIQUE,              -- our internal booking reference, e.g. PINV/2026-27/0001
    po_no TEXT,                          -- the PO group this bill is against
    vendor_id INTEGER NOT NULL REFERENCES vendors(id),
    vendor_invoice_no TEXT NOT NULL,     -- the vendor's own bill number - needed for GSTR-2B matching
    vendor_invoice_date TEXT NOT NULL,   -- date printed on the vendor's bill
    booking_date TEXT DEFAULT (datetime('now','localtime')),
    vendor_gstin TEXT,
    vendor_state TEXT,
    taxable_value REAL DEFAULT 0,
    cgst REAL DEFAULT 0,
    sgst REAL DEFAULT 0,
    igst REAL DEFAULT 0,
    total_value REAL DEFAULT 0,
    tds_rate REAL DEFAULT 0,
    tds_amount REAL DEFAULT 0,
    net_payable REAL DEFAULT 0,          -- total_value - tds_amount - what's actually transferred to the vendor
    status TEXT DEFAULT 'PendingApproval', -- PendingApproval, Approved, Rejected, InfoRequested, PartiallyPaid, Paid, Cancelled
    approval_id INTEGER REFERENCES approvals(id),
    created_by INTEGER REFERENCES users(id),
    created_at TEXT DEFAULT (datetime('now','localtime'))
  )`,
  `CREATE TABLE IF NOT EXISTS purchase_invoice_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    invoice_id INTEGER NOT NULL REFERENCES purchase_invoices(id),
    purchase_order_line_id INTEGER REFERENCES purchase_orders(id), -- which PO line this bills against
    item_id INTEGER REFERENCES items(id),
    description TEXT NOT NULL,
    hsn_code TEXT,
    quantity REAL DEFAULT 1,
    unit TEXT DEFAULT 'Nos',
    rate REAL DEFAULT 0,
    taxable_value REAL DEFAULT 0,
    gst_rate REAL DEFAULT 18,
    sort_order INTEGER DEFAULT 0
  )`,
  // Payments themselves are NOT a column on purchase_invoices - each one is
  // its own finance_ledger row (type='PurchaseInvoice', direction='Outflow',
  // reference_id=invoice id), same ledger every other outflow already uses.
  // paid/due is always computed by summing those rows, so there's no running
  // total that can drift out of sync with the ledger.
  `CREATE TABLE IF NOT EXISTS vendor_credit_notes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    credit_note_no TEXT UNIQUE,          -- our internal reference
    vendor_credit_note_no TEXT,          -- the vendor's own CN number, if they gave one
    purchase_invoice_id INTEGER NOT NULL REFERENCES purchase_invoices(id),
    vendor_id INTEGER NOT NULL REFERENCES vendors(id),
    reason TEXT,
    taxable_value REAL DEFAULT 0,
    cgst REAL DEFAULT 0,
    sgst REAL DEFAULT 0,
    igst REAL DEFAULT 0,
    total_value REAL DEFAULT 0,
    status TEXT DEFAULT 'Active',        -- Active, Cancelled
    created_by INTEGER REFERENCES users(id),
    created_at TEXT DEFAULT (datetime('now','localtime'))
  )`,
  // The original `company_address_id` only ever let a PO carry ONE of our
  // addresses, printed as a single "Our Address" box regardless of whether
  // the admin had tagged it Billing or Shipping in Company Settings - a
  // vendor PO commonly needs both, and they're often different (Head
  // Office for billing, a factory for delivery). `company_address_id` now
  // means Bill-To specifically; this new column is Ship-To. Both stay
  // optional and independent, same as the single field was before.
  `ALTER TABLE purchase_orders ADD COLUMN company_ship_address_id INTEGER REFERENCES company_addresses(id)`,
  // ---- HR: employee referral incentives + annual salary hike cycles ----
  // referred_by_employee_id/referral_incentive_amount/probation_end_date are
  // set at hire time on the Add Employee form; exit_reason/exit_recommendation
  // are set on the Edit Employee form only when status moves to
  // resigned/terminated (same optional-until-relevant pattern as the
  // pre-existing exit_date column).
  `ALTER TABLE employees ADD COLUMN referred_by_employee_id INTEGER REFERENCES employees(id)`,
  `ALTER TABLE employees ADD COLUMN referral_incentive_amount REAL DEFAULT 0`,
  `ALTER TABLE employees ADD COLUMN probation_end_date TEXT`,
  `ALTER TABLE employees ADD COLUMN exit_reason TEXT`,
  `ALTER TABLE employees ADD COLUMN exit_recommendation TEXT`,
  // One row per referred hire (not per referrer - a referrer can refer many
  // people over time, each tracked independently). Status flow:
  // PendingProbation (just hired, probation_end_date snapshotted from the
  // referred employee's own row at creation time) -> Eligible (the daily
  // scan in lib/referralIncentiveScan.js flips this once probation_end_date
  // has passed and the referred employee is still active) -> PendingApproval
  // (HR explicitly submits an Eligible row - this isn't automatic, since HR
  // should confirm the referral terms still hold before starting a payout
  // approval) -> Approved/Rejected via the generic approval engine ('HR'
  // HOD only - see bootstrapHrCompensationApprovals()) -> Paid (HR marks
  // manually with a payment reference, same explicit-payment pattern as
  // Purchase Invoice's record-payment action). Forfeited short-circuits
  // PendingProbation/Eligible/PendingApproval the moment the REFERRED
  // employee's own status is set to resigned/terminated before their
  // probation completed (routes/hr.js's employee PUT route checks this
  // inline - not left to the scan, so it's immediate, not next-scan-cycle).
  `CREATE TABLE IF NOT EXISTS referral_incentives (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    employee_id INTEGER NOT NULL REFERENCES employees(id),
    referred_by_employee_id INTEGER NOT NULL REFERENCES employees(id),
    incentive_amount REAL DEFAULT 0,
    probation_end_date TEXT,
    status TEXT DEFAULT 'PendingProbation',
    approval_id INTEGER REFERENCES approvals(id),
    payment_reference TEXT,
    paid_date TEXT,
    created_by INTEGER REFERENCES users(id),
    created_at TEXT DEFAULT (datetime('now','localtime'))
  )`,
  // Permanent hike history, one row per actual raise - exists independently
  // of salary_hike_cycles so a manually-entered historical hike (from before
  // this system, backfilled via bulk-upload) and a hike produced by a Cycle
  // both live in the same place and show up identically in an employee's
  // history. cycle_id is NULL for a Manual-source row.
  `CREATE TABLE IF NOT EXISTS salary_hikes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    employee_id INTEGER NOT NULL REFERENCES employees(id),
    previous_salary REAL DEFAULT 0,
    hike_type TEXT DEFAULT 'Percent',
    hike_value REAL DEFAULT 0,
    new_salary REAL DEFAULT 0,
    effective_year INTEGER,
    effective_date TEXT,
    source TEXT DEFAULT 'Manual',
    cycle_id INTEGER REFERENCES salary_hike_cycles(id),
    created_by INTEGER REFERENCES users(id),
    created_at TEXT DEFAULT (datetime('now','localtime'))
  )`,
  // The annual planning run itself. Draft (HR builds/edits
  // salary_hike_cycle_items below) -> PendingApproval (HR submits - starts
  // the 'SalaryHikeCycle' chain, HR HOD then Management) -> Approved, at
  // which point routes/approvals.js's syncEntityStatus atomically writes one
  // salary_hikes row per item and updates each employee's monthly_salary,
  // then flips this to Applied in the same transaction -> or Rejected,
  // which (like a Purchase Request) can be edited and resubmitted rather
  // than needing a brand new cycle.
  `CREATE TABLE IF NOT EXISTS salary_hike_cycles (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    cycle_name TEXT NOT NULL,
    effective_year INTEGER,
    status TEXT DEFAULT 'Draft',
    approval_id INTEGER REFERENCES approvals(id),
    created_by INTEGER REFERENCES users(id),
    created_at TEXT DEFAULT (datetime('now','localtime')),
    applied_at TEXT
  )`,
  // current_salary is a snapshot taken when the item is added/edited (not
  // read live from employees at Approved-time) so what the approver actually
  // reviewed is what gets applied, even if someone edits the employee's
  // salary elsewhere in the gap between submission and approval.
  `CREATE TABLE IF NOT EXISTS salary_hike_cycle_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    cycle_id INTEGER NOT NULL REFERENCES salary_hike_cycles(id),
    employee_id INTEGER NOT NULL REFERENCES employees(id),
    current_salary REAL DEFAULT 0,
    hike_type TEXT DEFAULT 'Percent',
    hike_value REAL DEFAULT 0,
    proposed_salary REAL DEFAULT 0,
    notes TEXT
  )`,
  // ---- Sales fulfillment: Sales Order line items, FG Packing/Dispatch,
  // Sale Rejection MRN, Sales Credit Notes ----
  // Sales Orders never had line items before this - a single row with
  // order_value/description. This table is purely additive: an SO with no
  // rows here keeps behaving exactly as before (manual order_value), so
  // nothing existing breaks. A new SO built with lines has its order_value
  // computed as the sum of its lines instead. item_id is optional - most
  // lines are custom-fabricated equipment, not a stocked Items Master row
  // (per the owner's own confirmation: Items Master has no Finished-Goods
  // concept), but a line selling an actual stocked/catalog item can still
  // link one.
  `CREATE TABLE IF NOT EXISTS sales_order_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sales_order_id INTEGER NOT NULL REFERENCES sales_orders(id),
    item_id INTEGER REFERENCES items(id),
    description TEXT NOT NULL,
    hsn_code TEXT,
    quantity REAL DEFAULT 1,
    unit TEXT DEFAULT 'Nos',
    rate REAL DEFAULT 0,
    value REAL DEFAULT 0,
    gst_rate REAL DEFAULT 18,
    sort_order INTEGER DEFAULT 0
  )`,
  // A dispatch event against one or more sales_order_items lines - a big
  // project ships in several of these over time, each covering part of a
  // line's ordered quantity (see lib/soItems.js's soLineDispatchableQty(),
  // same "billable qty" discipline Purchase Invoices already use against PO
  // lines). Starts PendingApproval and only becomes Dispatched once BOTH
  // Accounts and Management have signed off - see
  // bootstrapSalesFulfillmentApprovals() below. payment_override_by/_note
  // record when Management pushed a dispatch through despite an unpaid
  // Pre-Dispatch proforma invoice (see routes/sales.js's dispatch hard-gate)
  // - left NULL on the normal, non-overridden path.
  `CREATE TABLE IF NOT EXISTS fg_dispatches (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    dispatch_no TEXT UNIQUE,
    sales_order_id INTEGER NOT NULL REFERENCES sales_orders(id),
    project_id INTEGER REFERENCES projects(id),
    client_id INTEGER REFERENCES clients(id),
    dispatch_date TEXT DEFAULT (datetime('now','localtime')),
    vehicle_no TEXT,
    transporter_name TEXT,
    eway_bill_no TEXT,
    sales_invoice_id INTEGER REFERENCES sales_invoices(id),
    status TEXT DEFAULT 'PendingApproval',
    approval_id INTEGER REFERENCES approvals(id),
    payment_override_by INTEGER REFERENCES users(id),
    payment_override_note TEXT,
    created_by INTEGER REFERENCES users(id),
    created_at TEXT DEFAULT (datetime('now','localtime'))
  )`,
  // Log of every FG Dispatch emailed from the ERP (Send Email); deleted with the dispatch.
  `CREATE TABLE IF NOT EXISTS fg_dispatch_emails (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    dispatch_id INTEGER NOT NULL REFERENCES fg_dispatches(id),
    sent_by INTEGER REFERENCES users(id),
    sent_at TEXT DEFAULT (datetime('now','localtime')),
    to_addrs TEXT, cc_addrs TEXT, bcc_addrs TEXT, subject TEXT, attachments TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS fg_dispatch_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    dispatch_id INTEGER NOT NULL REFERENCES fg_dispatches(id),
    sales_order_item_id INTEGER NOT NULL REFERENCES sales_order_items(id),
    quantity REAL DEFAULT 0,
    sort_order INTEGER DEFAULT 0
  )`,
  // A customer rejecting/returning goods from a SPECIFIC prior dispatch -
  // can't reject what was never dispatched, so this always points at an
  // fg_dispatch (and the specific dispatched line(s) within it, via
  // sale_rejection_mrn_items below), not the sales order in the abstract.
  // `resolution` is deliberately never set automatically on Approved - the
  // owner wants a human choice afterwards (Generate Credit Note, or Create
  // FOC Replacement Request riding the existing FOC feature's own approval
  // flow) rather than the system picking one. The linked credit note/FOC
  // request is found by querying sales_credit_notes/foc_requests for a row
  // pointing back at this mrn (derive, don't duplicate the link both ways).
  `CREATE TABLE IF NOT EXISTS sale_rejection_mrns (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    mrn_no TEXT UNIQUE,
    fg_dispatch_id INTEGER NOT NULL REFERENCES fg_dispatches(id),
    sales_order_id INTEGER NOT NULL REFERENCES sales_orders(id),
    project_id INTEGER REFERENCES projects(id),
    client_id INTEGER REFERENCES clients(id),
    rejection_date TEXT DEFAULT (datetime('now','localtime')),
    reason TEXT,
    description TEXT,
    disposition TEXT DEFAULT 'Rework',
    resolution TEXT DEFAULT 'Unresolved',
    status TEXT DEFAULT 'PendingApproval',
    approval_id INTEGER REFERENCES approvals(id),
    created_by INTEGER REFERENCES users(id),
    created_at TEXT DEFAULT (datetime('now','localtime'))
  )`,
  `CREATE TABLE IF NOT EXISTS sale_rejection_mrn_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    mrn_id INTEGER NOT NULL REFERENCES sale_rejection_mrns(id),
    fg_dispatch_item_id INTEGER NOT NULL REFERENCES fg_dispatch_items(id),
    quantity_rejected REAL DEFAULT 0,
    sort_order INTEGER DEFAULT 0
  )`,
  // Customer-side mirror of vendor_credit_notes (Accounts Payable, 2026-10-02)
  // - reduces what's receivable against the original sales_invoice, same
  // shape just the other direction of the relationship. Created manually
  // from an Approved MRN (never automatically), one per MRN at most in
  // practice though nothing enforces that.
  `CREATE TABLE IF NOT EXISTS sales_credit_notes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    credit_note_no TEXT UNIQUE,
    sale_rejection_mrn_id INTEGER NOT NULL REFERENCES sale_rejection_mrns(id),
    sales_invoice_id INTEGER REFERENCES sales_invoices(id),
    client_id INTEGER NOT NULL REFERENCES clients(id),
    reason TEXT,
    taxable_value REAL DEFAULT 0,
    cgst REAL DEFAULT 0,
    sgst REAL DEFAULT 0,
    igst REAL DEFAULT 0,
    total_value REAL DEFAULT 0,
    status TEXT DEFAULT 'Active',
    created_by INTEGER REFERENCES users(id),
    created_at TEXT DEFAULT (datetime('now','localtime'))
  )`,
  // Traces a replacement FOC request back to the MRN that caused it - the
  // existing foc_requests table already carries everything else needed
  // (sales_order_id, project_id, reason free text), this is the one new
  // link.
  `ALTER TABLE foc_requests ADD COLUMN source_mrn_id INTEGER REFERENCES sale_rejection_mrns(id)`,
  // Purchase Order: Unit of Measurement, Discount %, and Freight (2026-10-06).
  // unit/discount_percent are genuinely per-line (same granularity as
  // hsn_code/gst_rate) - unit defaults 'Nos' to match items.unit's own
  // default. freight/freight_gst_rate are header-level (one charge for the
  // whole shipment, not per item) - duplicated onto every line sharing a
  // po_no the same way payment_terms/LD terms already are (see POST /orders
  // and PATCH /orders/:id/commercial-terms in routes/purchase.js), and added
  // once - not per line - into the PDF/Word/drilldown grand total.
  `ALTER TABLE purchase_orders ADD COLUMN unit TEXT DEFAULT 'Nos'`,
  `ALTER TABLE purchase_orders ADD COLUMN discount_percent REAL DEFAULT 0`,
  `ALTER TABLE purchase_orders ADD COLUMN freight REAL DEFAULT 0`,
  `ALTER TABLE purchase_orders ADD COLUMN freight_gst_rate REAL DEFAULT 18`,
  // Offer Templates (2026-10-06) - a Standard Template is an offer not tied
  // to any real customer, so it needs its own flag; client_id itself has to
  // become nullable too, handled separately below by
  // migrateOffersClientIdNullable() since SQLite can't ALTER a NOT NULL
  // constraint away in place.
  `ALTER TABLE offers ADD COLUMN is_template INTEGER DEFAULT 0`,
  // Purchase Request/Order "Draft before submit" + per-line Additional
  // Details (2026-10-07) - a free-text note next to the item picker, for
  // specification info (grade, size, drawing ref, ...) that doesn't fit any
  // existing column; purely optional, never validated. The Draft lifecycle
  // stage itself needs no schema change - both status columns are plain
  // TEXT with no CHECK constraint, see routes/purchase.js.
  `ALTER TABLE purchase_request_items ADD COLUMN details TEXT`,
  `ALTER TABLE purchase_request_items ADD COLUMN unit TEXT`,
  `ALTER TABLE purchase_orders ADD COLUMN details TEXT`,
  // Admin-only "Unlock for Revision" on an Approved+locked annexure review
  // (2026-10-09) - reject() only ever worked from PendingApproval, so an
  // already-Approved review had no way back; see lib/reviewWorkflow.js's
  // unlock().
  `ALTER TABLE annexure_reviews ADD COLUMN unlocked_by INTEGER REFERENCES users(id)`,
  `ALTER TABLE annexure_reviews ADD COLUMN unlocked_at TEXT`,
  // Free-text notes printed ON the Annexure document itself (2026-11-21) -
  // deliberately separate from review_notes above, which is a reviewer-only
  // remark never printed anywhere; this one is business content ("see
  // drawing rev 3", a scope caveat, etc.) shown near the end of both the
  // PDF and Word Annexure. Lives on its own column so regenerating the
  // document (ensureAnnexureForOrder) never wipes it.
  `ALTER TABLE annexure_reviews ADD COLUMN notes TEXT`,
  // Admin-manageable Expense Voucher category list (2026-10-09) - mirrors
  // operating_expense_categories' own sort_order/active columns, which the
  // New Expense Voucher form's category list never had; previously the only
  // 8 values that existed were whatever db/seed.js inserted once, with no
  // way to add, rename, or retire one short of direct DB access.
  `ALTER TABLE expense_categories ADD COLUMN sort_order INTEGER DEFAULT 0`,
  `ALTER TABLE expense_categories ADD COLUMN active INTEGER DEFAULT 1`,
  // Inbound Service mail: automatic SR creation + approval, thread
  // stitching, and quarantine (2026-10-11). An inbound email no longer sits
  // in incoming_service_emails waiting for a human Confirm - it either
  // starts a brand new SR (status='PendingApproval', source='Email',
  // routed through the new single-step ServiceRequest approval chain below)
  // or, if it's a reply/follow-up in a thread that already has one, gets
  // linked to that existing SR instead (no new SR, no new approval) via
  // linked_sr_id/thread_root_message_id - see lib/inboundMail.js.
  // source distinguishes an email-originated SR from one logged by hand via
  // POST /service (which still goes straight to 'Open', no approval gate -
  // this round's gate is scoped to the inbound-mail path only).
  `ALTER TABLE service_requests ADD COLUMN source TEXT DEFAULT 'Manual'`,
  `ALTER TABLE incoming_service_emails ADD COLUMN in_reply_to TEXT`,
  `ALTER TABLE incoming_service_emails ADD COLUMN references_text TEXT`,
  `ALTER TABLE incoming_service_emails ADD COLUMN thread_root_message_id TEXT`,
  `ALTER TABLE incoming_service_emails ADD COLUMN linked_sr_id INTEGER REFERENCES service_requests(id)`,
  `ALTER TABLE incoming_service_emails ADD COLUMN quarantine_reason TEXT`,
  `ALTER TABLE incoming_service_emails ADD COLUMN ack_sent_at TEXT`,
  // Per-department SMTP credentials (2026-10-12) - a genuine separate
  // authenticated mailbox per department, not just a "From" display name
  // riding on the one shared Email Settings account (which is what
  // email_from_name/email_from_address above actually are, and which is
  // exactly why a department whose mail provider hadn't granted the shared
  // account Send-As rights for that address got "550 5.7.1 Sender is not
  // allowed to relay emails"). NULL/blank smtp_host or smtp_user means "not
  // configured" and falls back to the global Email Settings account, same
  // opt-in-per-department shape as the From-only fields - see
  // lib/departmentEmail.js's getDepartmentEmailIdentity().
  `ALTER TABLE departments ADD COLUMN smtp_host TEXT`,
  `ALTER TABLE departments ADD COLUMN smtp_port INTEGER`,
  `ALTER TABLE departments ADD COLUMN smtp_user TEXT`,
  `ALTER TABLE departments ADD COLUMN smtp_pass TEXT`,
  `ALTER TABLE departments ADD COLUMN smtp_secure INTEGER`,
  // Offer Format: Standard vs Spares (2026-10-12) - a Spares/quick-quote
  // offer skips the sales-pitch pages (Cover Page, Company Profile,
  // Project Data Sheet, Equipment Description) that make sense for a full
  // machinery offer but not for a short spares quote - see lib/offerPdf.js's
  // bodyHtml(). Scope Of Supply and Terms & Conditions always render either
  // way (the actual quote + its terms); the pre-existing show_bought_out/
  // show_inclusions_exclusions toggles stay independent of this, unrelated
  // to what was asked. Defaults 'Standard' so every existing offer renders
  // exactly as before.
  `ALTER TABLE offers ADD COLUMN offer_format TEXT DEFAULT 'Standard'`,
  // Service inbound-mail follow-up (2026-10-12): an auto-created SR's
  // issue_description was always just the email subject (see
  // lib/inboundMail.js's autoCreateServiceRequest()) - often not enough for
  // an approver/HOD to judge what's actually wrong. email_excerpt holds the
  // first few lines of the email body separately, so the subject stays what
  // it's always meant (a short label) while this gives real content without
  // needing to go find the original email. NULL for a manually-logged SR.
  `ALTER TABLE service_requests ADD COLUMN email_excerpt TEXT`,
  // Linked Sales Order (2026-12-18): optional; order number / status are joined on read.
  `ALTER TABLE service_requests ADD COLUMN sales_order_id INTEGER REFERENCES sales_orders(id)`,
  `CREATE INDEX IF NOT EXISTS idx_service_requests_sales_order ON service_requests(sales_order_id)`,
  // Expense Voucher follow-up (2026-10-12): Mark Paid previously took no
  // input at all and had no linkage to Operating Expenses - see the
  // one-time approval-chain migration below (Management -> Accounts) and
  // routes/finance.js's rewritten Mark Paid route for how these three
  // fields get used together.
  `ALTER TABLE expense_vouchers ADD COLUMN payment_reference TEXT`,
  `ALTER TABLE expense_vouchers ADD COLUMN paid_at TEXT`,
  `ALTER TABLE expense_vouchers ADD COLUMN operating_expense_id INTEGER REFERENCES operating_expenses(id)`,
  // Admin-maintained mapping from an Expense Voucher category to an
  // Operating Expense category, since the two category lists are
  // independent (different tables, different values) - Mark Paid uses this
  // to know which Operating Expense category the auto-created entry should
  // land in. One row per Expense Voucher category (PRIMARY KEY), so mapping
  // it again just overwrites the previous choice rather than accumulating
  // duplicates.
  `CREATE TABLE IF NOT EXISTS expense_category_oe_map (
    expense_category_id INTEGER PRIMARY KEY REFERENCES expense_categories(id),
    operating_expense_category_id INTEGER NOT NULL REFERENCES operating_expense_categories(id)
  )`,

  // Store & Inventory GRN reconciliation (2026-10-13): one row per receiving
  // event against a PO line (same one-line-at-a-time shape POST
  // /store/receive already uses, per the owner's own confirmed choice over
  // batching several lines into one GRN). `received_qty`/`po_rate` snapshot
  // what the PO line looked like at the moment of receipt - a PO can be
  // edited later (see routes/purchase.js's unconditional resubmit-on-edit),
  // so this is what Store's HOD is actually reconciling against, not
  // whatever the PO happens to say today. vendor_invoiced_qty/rate are what
  // the receiving clerk typed off the vendor's own bill (optional - it may
  // not have arrived yet); comparing these against received_qty/po_rate is
  // the whole point of this table. Starts PendingApproval and only counts
  // toward a PO line's billable quantity once Approved - see
  // routes/finance.js's poLineReconciledQty(), which Purchase Invoice
  // booking is now gated on instead of raw received quantity. See
  // bootstrapGrnReconciliationApproval() below for the approval chain
  // (Store department's own HOD/Supervisor, single step).
  `CREATE TABLE IF NOT EXISTS grn_reconciliations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    po_id INTEGER NOT NULL REFERENCES purchase_orders(id),
    stock_movement_id INTEGER REFERENCES stock_movements(id),
    received_qty REAL NOT NULL,
    po_rate REAL NOT NULL,
    vendor_invoice_no TEXT,
    vendor_invoice_date TEXT,
    vendor_invoiced_qty REAL,
    vendor_invoiced_rate REAL,
    status TEXT DEFAULT 'PendingApproval', -- PendingApproval, Approved, Rejected, InfoRequested
    approval_id INTEGER REFERENCES approvals(id),
    created_by INTEGER REFERENCES users(id),
    created_at TEXT DEFAULT (datetime('now','localtime'))
  )`,
  // Supports both the "how much of this PO line is reconciled" rollup
  // (routes/finance.js's poLineReconciledQty()) and the Stock In/Out page's
  // own per-line reconciliation-status lookup.
  `CREATE INDEX IF NOT EXISTS idx_grn_reconciliations_po_id ON grn_reconciliations(po_id)`,
  // One consolidated receipt (2026-10-21): a single master vendor-invoice file
  // shared by every GRN line received in the same submit.
  `CREATE TABLE IF NOT EXISTS grn_batches (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    po_id INTEGER REFERENCES purchase_orders(id),
    invoice_attachment_path TEXT NOT NULL,
    uploaded_by INTEGER REFERENCES users(id),
    created_at TEXT DEFAULT (datetime('now','localtime'))
  )`,
  `ALTER TABLE grn_batches ADD COLUMN is_placeholder INTEGER DEFAULT 0`,
  // Invoice no/date live once on the batch header (2026-10-22); line-level copies stay for unbatched legacy rows.
  `ALTER TABLE grn_batches ADD COLUMN vendor_invoice_no TEXT`,
  `ALTER TABLE grn_batches ADD COLUMN vendor_invoice_date TEXT`,
  `ALTER TABLE grn_reconciliations ADD COLUMN grn_batch_id INTEGER REFERENCES grn_batches(id)`,
  `ALTER TABLE stock_movements ADD COLUMN grn_batch_id INTEGER REFERENCES grn_batches(id)`,
  // Performance fix (2026-10-13): GET /orders (routes/purchase.js) computes
  // every PO line's received_qty via a correlated subquery on
  // stock_movements.reference ('PO#'+id) - with no index on that column,
  // this was a full table scan per PO row, the primary driver of the
  // reported "huge lag" reloading the page after receiving stock, worse the
  // more movements accumulate over time.
  `CREATE INDEX IF NOT EXISTS idx_stock_movements_reference ON stock_movements(reference)`,
  // Purchase Order: Freight Notes + General Notes (2026-10-14). Both
  // header-level (one value for the whole order, not per line) and
  // duplicated onto every sibling line the same way freight/LD terms
  // already are - see POST /orders, PATCH /orders/:id/commercial-terms,
  // and POST /orders/:id/add-line in routes/purchase.js.
  `ALTER TABLE purchase_orders ADD COLUMN freight_notes TEXT`,
  `ALTER TABLE purchase_orders ADD COLUMN general_notes TEXT`,
  // Customer Group (2026-10-14) - a business group/conglomerate commonly
  // spans several separate `clients` rows (each its own company, its own
  // GSTIN/address), with nothing today tying them together. This is a pure
  // rollup layer sitting ABOVE `clients` - same "additive, touches nothing
  // about how the underlying rows already work" shape as `org_nodes` (the
  // Region->Unit->Department rollup tree) - a client with no group is
  // completely unaffected. See routes/masters.js, and the Offers/Sales
  // Orders list grouping in public/js/app.js.
  `CREATE TABLE IF NOT EXISTS client_groups (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    created_at TEXT DEFAULT (datetime('now','localtime'))
  )`,
  `ALTER TABLE clients ADD COLUMN group_id INTEGER REFERENCES client_groups(id)`,
  // Offer Scope Of Supply: Unit of Measurement + flat Discount Amount,
  // Spares-format offers only (2026-10-15) - offer_items never had either
  // field (unlike purchase_orders' own unit/discount_percent); the Offer
  // Builder's item form and lib/offerPdf.js's Spares-mode Scope Of Supply
  // table only show/use these for an offer_format='Spares' offer, but the
  // columns exist unconditionally so switching an offer's format later
  // never loses data already entered. discount_amount is a flat ₹ figure
  // (not a percent like purchase_orders.discount_percent) per the owner's
  // own wording of the ask - total_price keeps meaning "this line's taxable
  // value" (qty*unit_price - discount_amount, clamped to >=0), so GST
  // applied downstream (once this flows into sales_order_items.value at
  // offer-confirm time) is already computed on the post-discount figure
  // with no further change needed there.
  `ALTER TABLE offer_items ADD COLUMN unit TEXT DEFAULT 'Nos'`,
  `ALTER TABLE offer_items ADD COLUMN discount_amount REAL DEFAULT 0`,
  // Offer Builder additions (2026-10-22): a free-text customer reference
  // (their email/RFQ no) printed under the addressee's GSTIN; a per-line
  // Remarks (Spares-format only, shown only when at least one line has one,
  // same column-level gating as discount_amount); and offer_annexures, an
  // Excel-pasted appendix grid printed as the offer PDF's last page. Separate
  // from the post-order Annexure .docx (annexure_reviews), which is unrelated.
  `ALTER TABLE offers ADD COLUMN customer_reference TEXT`,
  `ALTER TABLE offer_items ADD COLUMN remarks TEXT`,
  // FG Dispatch post-departure info (2026-10-23): vehicle_no / transporter_name
  // / eway_bill_no already exist on fg_dispatches and are reused as-is; only
  // the externally-issued invoice number and the insurance reference are new.
  `ALTER TABLE fg_dispatches ADD COLUMN invoice_number TEXT`,
  // 2026-12-22: a shipment that already left before / outside the ERP, recorded directly as Dispatched (no approval chain).
  `ALTER TABLE fg_dispatches ADD COLUMN is_historical INTEGER DEFAULT 0`,
  `ALTER TABLE fg_dispatches ADD COLUMN historical_reason TEXT`,
  // 2026-12-22: a dispatch for an old order that is not in the ERP (sales_order_id NULL; see migrateFgDispatchesPreErp below)
  `ALTER TABLE fg_dispatches ADD COLUMN external_so_no TEXT`,
  `ALTER TABLE fg_dispatches ADD COLUMN external_so_date TEXT`,
  `ALTER TABLE fg_dispatch_items ADD COLUMN description TEXT`,
  `ALTER TABLE fg_dispatch_items ADD COLUMN unit TEXT`,
  `ALTER TABLE fg_dispatch_items ADD COLUMN hsn_code TEXT`,
  `ALTER TABLE fg_dispatch_items ADD COLUMN rate REAL`,
  `ALTER TABLE fg_dispatches ADD COLUMN insurance_number TEXT`,
  // Dispatcher's internal remarks for approvers - never printed or sent to the customer.
  `ALTER TABLE fg_dispatches ADD COLUMN dispatch_notes TEXT`,
  // Step 2 loading measurements (mm / kg), nullable: filled after the truck is loaded.
  `ALTER TABLE fg_dispatches ADD COLUMN load_length_mm REAL`,
  `ALTER TABLE fg_dispatches ADD COLUMN load_width_mm REAL`,
  `ALTER TABLE fg_dispatches ADD COLUMN load_height_mm REAL`,
  `ALTER TABLE fg_dispatches ADD COLUMN load_weight_kg REAL`,
  // Multiple trucks per dispatch: Truck #1 mirrors the legacy single-truck columns above (lib/dispatchTrucks.js syncTruck1).
  `CREATE TABLE IF NOT EXISTS fg_dispatch_vehicles (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    dispatch_id INTEGER NOT NULL REFERENCES fg_dispatches(id),
    truck_seq INTEGER NOT NULL DEFAULT 1,
    vehicle_no TEXT, transporter_name TEXT, driver_name TEXT, driver_phone TEXT,
    lr_no TEXT, lr_date TEXT, eway_bill_no TEXT,
    load_length_mm REAL, load_width_mm REAL, load_height_mm REAL, load_weight_kg REAL,
    packing_notes TEXT,
    created_at TEXT DEFAULT (datetime('now','localtime'))
  )`,
  `CREATE INDEX IF NOT EXISTS idx_fg_dispatch_vehicles_dispatch ON fg_dispatch_vehicles(dispatch_id)`,
  `ALTER TABLE attachments ADD COLUMN truck_id INTEGER`,
  // Existing dispatches with any vehicle / loading data get Truck #1 (idempotent: only dispatches with no truck row yet).
  `INSERT INTO fg_dispatch_vehicles (dispatch_id, truck_seq, vehicle_no, transporter_name, eway_bill_no, load_length_mm, load_width_mm, load_height_mm, load_weight_kg)
    SELECT fd.id, 1, fd.vehicle_no, fd.transporter_name, fd.eway_bill_no, fd.load_length_mm, fd.load_width_mm, fd.load_height_mm, fd.load_weight_kg
    FROM fg_dispatches fd
    WHERE NOT EXISTS (SELECT 1 FROM fg_dispatch_vehicles v WHERE v.dispatch_id = fd.id)
      AND (COALESCE(fd.vehicle_no,'') != '' OR COALESCE(fd.transporter_name,'') != '' OR COALESCE(fd.eway_bill_no,'') != ''
        OR fd.load_length_mm IS NOT NULL OR fd.load_width_mm IS NOT NULL OR fd.load_height_mm IS NOT NULL OR fd.load_weight_kg IS NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS offer_annexures (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    offer_id INTEGER NOT NULL REFERENCES offers(id),
    description TEXT,
    qty TEXT,
    unit TEXT,
    remarks TEXT,
    sort_order INTEGER DEFAULT 0
  )`,
  // Sales Invoice: editable buyer details defaulting from the order/client
  // master (2026-10-17) - sales_invoices previously had buyer_gstin/
  // buyer_state only, with name/contact/address/phone always joined live
  // from `clients` at render time. These let the invoice capture a one-off
  // override (e.g. billing to a different site contact than the client
  // master's own) without touching the Client Master, same reasoning
  // buyer_gstin/buyer_state already use. routes/finance.js's
  // POST /invoices/from-sales-order/:soId defaults them from the order's
  // client when not explicitly supplied; lib/invoicePdf.js prefers these
  // over the live client join when set.
  `ALTER TABLE sales_invoices ADD COLUMN buyer_name TEXT`,
  `ALTER TABLE sales_invoices ADD COLUMN buyer_contact_person TEXT`,
  `ALTER TABLE sales_invoices ADD COLUMN buyer_address TEXT`,
  `ALTER TABLE sales_invoices ADD COLUMN buyer_phone TEXT`,
  // RFQ Dashboard: Draft/Sent/Closed status (2026-10-19) - rfq_requests
  // previously had no status column at all (creating one always meant
  // sending immediately). A Draft hasn't been sent yet, so it has no real
  // rfq_request_vendors/rfq_request_emails rows yet either - its intended
  // recipients are kept here as JSON (same convention item_ids already
  // uses) until an explicit Send materializes real send-attempt rows.
  // Existing rows (all of which were already sent under the old one-step
  // flow) default to 'Sent', not 'Draft', so nothing already sent looks
  // unsent after this migration.
  `ALTER TABLE rfq_requests ADD COLUMN status TEXT DEFAULT 'Sent'`,
  `ALTER TABLE rfq_requests ADD COLUMN vendor_ids TEXT`,
  `ALTER TABLE rfq_requests ADD COLUMN extra_emails TEXT`,
  `ALTER TABLE rfq_requests ADD COLUMN closed_by INTEGER REFERENCES users(id)`,
  `ALTER TABLE rfq_requests ADD COLUMN closed_at TEXT`,
  // Email Template Customizer (2026-10-19) - see lib/emailTemplates.js.
  // One row per template key; a key with no row here falls back to
  // DEFAULT_TEMPLATES in code, so an install that's never touched this
  // screen keeps sending exactly the same text as before this round.
  `CREATE TABLE IF NOT EXISTS email_templates (
    template_key TEXT PRIMARY KEY,
    subject TEXT NOT NULL,
    body TEXT NOT NULL,
    updated_by INTEGER REFERENCES users(id),
    updated_at TEXT DEFAULT (datetime('now','localtime'))
  )`,
  // Vendor web portal (2026-10-20): one hashed, expiring link per (RFQ, vendor).
  `CREATE TABLE IF NOT EXISTS rfq_tokens (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    rfq_request_id INTEGER NOT NULL REFERENCES rfq_requests(id),
    vendor_id INTEGER NOT NULL REFERENCES vendors(id),
    token_hash TEXT NOT NULL UNIQUE,
    expires_at TEXT NOT NULL,
    revoked INTEGER DEFAULT 0,
    created_at TEXT DEFAULT (datetime('now','localtime')),
    last_opened_at TEXT,
    UNIQUE (rfq_request_id, vendor_id)
  )`,
  `CREATE TABLE IF NOT EXISTS vendor_responses (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    rfq_token_id INTEGER NOT NULL UNIQUE REFERENCES rfq_tokens(id),
    remarks TEXT,
    submitted_at TEXT DEFAULT (datetime('now','localtime'))
  )`,
  `CREATE TABLE IF NOT EXISTS vendor_response_lines (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    vendor_response_id INTEGER NOT NULL REFERENCES vendor_responses(id),
    purchase_request_item_id INTEGER NOT NULL REFERENCES purchase_request_items(id),
    unit_rate REAL NOT NULL,
    lead_days INTEGER NOT NULL
  )`,
  // Vendor portal "decline" option (2026-11-05) - a vendor who can't supply
  // a specific line (out of stock, discontinued) can mark it declined
  // instead of being forced to either type a fake rate or abandon the
  // whole submission. Kept as plain ALTER TABLE ADD COLUMN rather than
  // relaxing unit_rate/lead_days's NOT NULL (which would need a full table
  // rebuild on SQLite) - a declined line stores 0/0 for both, a sentinel
  // that's otherwise already disallowed by the real-quote validation below,
  // so it can never be confused with a genuine (if improbable) zero quote.
  `ALTER TABLE vendor_response_lines ADD COLUMN declined INTEGER DEFAULT 0`,
  `ALTER TABLE vendor_response_lines ADD COLUMN decline_reason TEXT`,
  // Proforma Invoice redesign (2026-10-27): Ship To (auto-resolved from the
  // client's default Shipping address, same lookup routes/sales.js's own
  // dispatchParty() uses for FG Dispatch - snapshotted as text at creation
  // time rather than a live join, same "don't let a later client-master
  // edit silently change what was already printed" reasoning sales_invoices'
  // buyer_* columns already use), Packing & Forwarding (% and/or a flat ₹
  // override), and Advance Received (a deduction against the total payable).
  `ALTER TABLE proforma_invoices ADD COLUMN ship_to_address TEXT`,
  `ALTER TABLE proforma_invoices ADD COLUMN packing_forwarding_percent REAL DEFAULT 0`,
  `ALTER TABLE proforma_invoices ADD COLUMN packing_forwarding_amount REAL DEFAULT 0`,
  `ALTER TABLE proforma_invoices ADD COLUMN advance_received REAL DEFAULT 0`,
  // Line items gain real quantity/unit/rate (mirroring sales_invoice_items)
  // instead of only a flat taxable_value, so the PDF can print Units/Unit
  // Price as their own columns rather than folding the quantity into the
  // Description text.
  `ALTER TABLE proforma_invoice_items ADD COLUMN quantity REAL DEFAULT 1`,
  `ALTER TABLE proforma_invoice_items ADD COLUMN unit TEXT DEFAULT 'Nos'`,
  `ALTER TABLE proforma_invoice_items ADD COLUMN rate REAL DEFAULT 0`,
  // GRN follow-up round (2026-10-27):
  // (1) Transportation/Packing & Forwarding as separate charges, entered by
  // the Store HOD/Supervisor on a GRN still PendingApproval (before they
  // Approve it) via PATCH /store/grn-reconciliations/:id/charges, and
  // surfaced for Accounts to add as their own line items when booking a
  // Purchase Invoice (see purchase_invoice_items.source_grn_id below).
  `ALTER TABLE grn_reconciliations ADD COLUMN transportation_amount REAL DEFAULT 0`,
  `ALTER TABLE grn_reconciliations ADD COLUMN packing_forwarding_amount REAL DEFAULT 0`,
  // Admin "Revoke" on an Approved GRN (2026-11-18) - sends it back for a
  // fresh Store HOD decision without touching stock (stock was credited at
  // Receive time, never conditional on GRN approval - see POST
  // /store/receive). status='Revoked' is its own real status, distinct from
  // Rejected, so the GRN panel and drilldown can show it was specifically
  // revoked rather than freshly rejected; these 3 columns are the audit
  // trail of who/when/why, kept forever even once a later Approve/Reject
  // overwrites status again.
  `ALTER TABLE grn_reconciliations ADD COLUMN revoked_by INTEGER REFERENCES users(id)`,
  `ALTER TABLE grn_reconciliations ADD COLUMN revoked_at TEXT`,
  `ALTER TABLE grn_reconciliations ADD COLUMN revoke_reason TEXT`,
  // (2) A Purchase Invoice line can now represent one of the above charges
  // instead of an item - source_grn_id + charge_type identify which GRN and
  // which of the two charges it bills, so "how much of this GRN's
  // Transportation charge is still billable" can be computed the same
  // not-already-invoiced-twice way poLineBillableQty() already does for
  // item quantity (see grnChargeBillable() in routes/finance.js).
  `ALTER TABLE purchase_invoice_items ADD COLUMN source_grn_id INTEGER REFERENCES grn_reconciliations(id)`,
  `ALTER TABLE purchase_invoice_items ADD COLUMN charge_type TEXT`,
  // New Sales Order follow-up (2026-10-27): Advance % / Payment-Before-
  // Dispatch % captured once on the order itself, so generating either
  // Proforma type can default its amount to order_value * the matching
  // percent instead of Accounts retyping a figure that was already agreed at
  // order time - still fully editable before booking, this is a default, not
  // a lock. po_number/po_date already existed (the post-creation "Customer
  // PO" panel) - New Sales Order just gained its own fields writing the same
  // columns at creation time, no new columns needed for those two.
  `ALTER TABLE sales_orders ADD COLUMN advance_percent REAL DEFAULT 0`,
  `ALTER TABLE sales_orders ADD COLUMN predispatch_percent REAL DEFAULT 0`,
  // Annexure/Proforma follow-up round (2026-10-29):
  // (1) offer_annexures was built around a 5-column assumption (S.No/
  // Description/Qty/Unit/Remarks) that never matched the real-world file
  // the owner actually pastes/uploads (S.no/Item Code/HSN Code/Description/
  // Qty/Uom/Rate/Amount/Remarks, confirmed against a real sample file) -
  // Item Code/HSN Code/Rate/Amount were silently dropped by both the paste
  // and upload parsers with no indication anywhere. Amount is always
  // recomputed as Qty x Rate (locked answer), so it's not a separately
  // user-editable input, but is still stored so it doesn't need
  // recomputing on every read/PDF render.
  `ALTER TABLE offer_annexures ADD COLUMN item_code TEXT`,
  `ALTER TABLE offer_annexures ADD COLUMN hsn_code TEXT`,
  `ALTER TABLE offer_annexures ADD COLUMN rate REAL DEFAULT 0`,
  `ALTER TABLE offer_annexures ADD COLUMN amount REAL DEFAULT 0`,
  // (2) Sales Orders have no Terms & Conditions/Payment Terms concept at
  // all (confirmed during the 2026-10-27 Proforma redesign) - captured once
  // here per the locked answer ("once on SO, reused everywhere") rather
  // than retyped per-Proforma, so New Sales Order and every future
  // Proforma/Invoice for that order can read the same value.
  `ALTER TABLE sales_orders ADD COLUMN payment_terms TEXT`,
  // (3) Courier Charges on the Proforma - built exactly like the existing
  // Packing & Forwarding pair (percent-or-flat-₹, GST-taxable per the
  // locked answer, omitted from the PDF when zero).
  `ALTER TABLE proforma_invoices ADD COLUMN courier_charges_percent REAL DEFAULT 0`,
  `ALTER TABLE proforma_invoices ADD COLUMN courier_charges_amount REAL DEFAULT 0`,
  // (4) Proforma line items can now be picked straight off the Sales
  // Order's own sales_order_items (so the real ordered quantity - e.g. 3,
  // not always 1 - and a per-line GST% the user can override at generation
  // time both flow through correctly) - this column just traces which SO
  // line a proforma line came from, for display/audit; nothing reads it
  // back for any billable-quantity math (unlike Purchase Invoice's
  // consumption tracking, a Proforma is a payment-request document, not a
  // billing-against-receipt one, so the same SO line can be picked again
  // on a later Proforma with no gate).
  `ALTER TABLE proforma_invoice_items ADD COLUMN sales_order_item_id INTEGER REFERENCES sales_order_items(id)`,
  // Spares Library (2026-11-01) - "Section Title Library" (renamed in the
  // UI to "Machine Library") stays untouched; a Spares-format offer's
  // picker now reads a sibling library instead, so entries never mix
  // between a full-machinery reference and a reusable spare part. Shaped
  // like section_title_library (title/description/summary/picture) plus a
  // default rate/unit so picking a spare can pre-fill the line, not just
  // its text/picture.
  `CREATE TABLE IF NOT EXISTS spares_library (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL UNIQUE,
    description TEXT,
    summary TEXT,
    image_path TEXT,
    rate REAL,
    unit TEXT DEFAULT 'Nos',
    created_by INTEGER REFERENCES users(id),
    created_at TEXT DEFAULT (datetime('now','localtime'))
  )`,
  // A spare typed directly on a Spares offer line (not picked from
  // spares_library) goes through the identical Admin-review queue
  // section_title_suggestions already provides for Machine Library -
  // reused via this same table rather than a duplicate one, distinguished
  // by library_type so the two review queues never mix.
  `ALTER TABLE section_title_suggestions ADD COLUMN library_type TEXT DEFAULT 'Machine'`,
  `ALTER TABLE section_title_suggestions ADD COLUMN rate REAL`,
  `ALTER TABLE section_title_suggestions ADD COLUMN unit TEXT`,
  // Spares Price Comparison (2026-11-01) - a line picked from spares_library
  // needs its own stable identity recorded on the offer line itself (the
  // library id can be reused across any number of future offers/orders),
  // so the same real-world spare can be grouped across customers/time
  // without relying purely on a fuzzy description match. Nullable - a line
  // typed fresh (not picked from the library) simply has none, and falls
  // back to the description-match path in lib/sparesComparison.js.
  `ALTER TABLE offer_items ADD COLUMN spares_library_id INTEGER REFERENCES spares_library(id)`,
  // Approval escalation (2026-11-02) - step_started_at tracks when the
  // approval last landed at its CURRENT step (set on chain start, on every
  // step advance, and on an InfoRequested review resuming - see
  // lib/approvals.js), so lib/approvalEscalationScan.js can measure how
  // long it's genuinely been sitting there, not just since it was first
  // raised. last_escalated_at tracks the most recent escalation email sent
  // for that same sitting-at-this-step period; reset to NULL whenever
  // step_started_at itself resets, so a new step/resume gets a fresh 24h
  // grace period before it can escalate again.
  `ALTER TABLE approvals ADD COLUMN step_started_at TEXT`,
  `ALTER TABLE approvals ADD COLUMN last_escalated_at TEXT`,
  // Challan Type (2026-11-11) - a required-going-forward category (Job Work/
  // Stock Transfer/Delivery Challan/Purchase Return/Sales Return), separate
  // from the existing free-text "reason" field. Nullable here since an
  // already-saved challan predates this column - routes/purchase.js enforces
  // "must pick one" only on a new save (create or edit), never retroactively.
  `ALTER TABLE challans ADD COLUMN challan_type TEXT`,
  // Challan line-item GST + returnable tracking (2026-11-11). GST is per
  // line (gst_rate the picked %, gst_amount the server-computed amount on
  // that line's taxable value) - challans.total_value keeps including it,
  // same as the pre-existing computeChallanTotal() already summed qty*rate.
  // Returnable is an explicit per-challan Yes/No (not inferred from Challan
  // Type), defaulting No so every pre-existing challan reads as non-
  // returnable until someone marks one otherwise; received_back/received_at/
  // received_notes record the single "received back" action (whole-challan,
  // no partial-quantity tracking) that closes a returnable challan out.
  `ALTER TABLE challan_items ADD COLUMN gst_rate REAL DEFAULT 0`,
  `ALTER TABLE challan_items ADD COLUMN gst_amount REAL DEFAULT 0`,
  `ALTER TABLE challans ADD COLUMN is_returnable INTEGER DEFAULT 0`,
  `ALTER TABLE challans ADD COLUMN received_back INTEGER DEFAULT 0`,
  `ALTER TABLE challans ADD COLUMN received_at TEXT`,
  `ALTER TABLE challans ADD COLUMN received_notes TEXT`,
  // Manually-uploaded Annexure marker (2026-11-13) - a reviewer can replace
  // the auto-generated annexure_path with their own file (POST
  // /annexure-reviews/:soId/upload, after unlocking an Approved review for
  // revision). Without this flag, the very next incidental order edit
  // (Customer PO save, a line-item change, the Admin Sales Order Edit) would
  // silently regenerate annexure_path from live data via
  // regenerateAnnexureIfUnlocked() and discard the manual upload with no
  // warning - set true by the manual-upload route, cleared by
  // ensureAnnexureForOrder() whenever it genuinely auto-generates.
  `ALTER TABLE sales_orders ADD COLUMN annexure_is_manual INTEGER DEFAULT 0`,
  // Free-text Internal Notes (2026-12-01), edited on the Sales Order and printed on the generated Annexure (PDF + Word).
  `ALTER TABLE sales_orders ADD COLUMN internal_notes TEXT`,
  // Offer-level free-text Notes printed right after the Scope of Supply table on the Offer PDF (2026-12-01).
  `ALTER TABLE offers ADD COLUMN scope_notes TEXT`,
  // Technician Tour Advance/Expense Ledger (2026-11-15) - the Service Report's
  // own amount_updown_food figure is reviewed independently of the report's
  // main status (which still governs the amount_travel/service/spares
  // ServiceCollection reconciliation), so it can be approved/adjusted/
  // rejected into the technician's monthly ledger without disturbing that
  // separate workflow.
  `ALTER TABLE service_reports ADD COLUMN updown_food_status TEXT DEFAULT 'Pending'`,
  `ALTER TABLE service_reports ADD COLUMN updown_food_approved_amount REAL`,
  `ALTER TABLE service_reports ADD COLUMN updown_food_reason TEXT`,
  `ALTER TABLE service_reports ADD COLUMN updown_food_reviewed_by INTEGER`,
  `ALTER TABLE service_reports ADD COLUMN updown_food_reviewed_at TEXT`,
  // 2026-12-14: Service Report sign-off and Accounts collection check (lib/serviceSignoff.js). superseded = replaced by a 15-day reopen.
  `ALTER TABLE service_reports ADD COLUMN payment_mode TEXT`,
  `ALTER TABLE service_reports ADD COLUMN payment_reference TEXT`,
  `ALTER TABLE service_reports ADD COLUMN signoff_by INTEGER`,
  `ALTER TABLE service_reports ADD COLUMN signoff_at TEXT`,
  `ALTER TABLE service_reports ADD COLUMN signoff_remarks TEXT`,
  `ALTER TABLE service_reports ADD COLUMN unlocked_by INTEGER`,
  `ALTER TABLE service_reports ADD COLUMN unlocked_at TEXT`,
  `ALTER TABLE service_reports ADD COLUMN collection_verified_by INTEGER`,
  `ALTER TABLE service_reports ADD COLUMN collection_verified_at TEXT`,
  `ALTER TABLE service_reports ADD COLUMN collection_verify_note TEXT`,
  `ALTER TABLE service_reports ADD COLUMN superseded INTEGER NOT NULL DEFAULT 0`,

  // Sales Return (2026-11-16) - a customer sending goods back, standalone
  // or tied to a Sale Rejection MRN for context (both supported, per the
  // owner's explicit locked answer, not MRN-only). Gated by a new
  // single-step 'SalesReturn' approval chain (Store department's own
  // HOD/Supervisor, always required - see bootstrapSalesReturnApproval()
  // below) that confirms physical receipt before anything touches real
  // stock; a 'Good' line only credits items.current_stock once Approved,
  // a 'Damaged' line never does (logged for traceability only). On
  // Approve, one paperwork-only Sales Return Challan is auto-generated
  // (challan_type='Sales Return', the pre-existing-but-unused Challan
  // Type value) - GST stays entirely on the separate Sales Credit Note
  // path, per the owner's locked answer; this challan carries no GST.
  `CREATE TABLE IF NOT EXISTS sales_returns (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    return_no TEXT UNIQUE,
    client_id INTEGER NOT NULL REFERENCES clients(id),
    sales_order_id INTEGER REFERENCES sales_orders(id),
    fg_dispatch_id INTEGER REFERENCES fg_dispatches(id),
    mrn_id INTEGER REFERENCES sale_rejection_mrns(id),
    reason TEXT,
    status TEXT DEFAULT 'Draft',
    approval_id INTEGER REFERENCES approvals(id),
    challan_id INTEGER REFERENCES challans(id),
    created_by INTEGER REFERENCES users(id),
    created_at TEXT DEFAULT (datetime('now','localtime'))
  )`,
  `CREATE TABLE IF NOT EXISTS sales_return_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    return_id INTEGER NOT NULL REFERENCES sales_returns(id),
    item_id INTEGER REFERENCES items(id),
    item_text TEXT NOT NULL,
    quantity REAL NOT NULL,
    unit TEXT DEFAULT 'Nos',
    condition_status TEXT DEFAULT 'Good',
    stock_movement_id INTEGER REFERENCES stock_movements(id),
    sort_order INTEGER DEFAULT 0
  )`,
  // Sales Return follow-up: a third condition value, 'Repair' (alongside
  // Good/Damaged) - like Damaged, it never credits stock on approval, but
  // is tracked through to a "Send Back to Customer" logistics record (a
  // Damaged line can go through this too - e.g. returned to the customer
  // as-is rather than scrapped). No new approval step: this is a plain
  // logistics note on the line, same lightweight spirit as GRN's own
  // "Receive Back" quick action.
  `ALTER TABLE sales_return_items ADD COLUMN sent_back_at TEXT`,
  `ALTER TABLE sales_return_items ADD COLUMN sent_back_ref TEXT`,
  `ALTER TABLE sales_return_items ADD COLUMN sent_back_notes TEXT`,
  // Challan GST type (2026-11-18) - a required-going-forward Place of
  // Supply choice (Intra = Within State -> CGST+SGST, Inter = Outside State
  // -> IGST), manually picked per challan since challans have no structured
  // state field anywhere to auto-derive it from (only free-text consignor/
  // consignee name+GSTIN). cgst_amount/sgst_amount/igst_amount are header-
  // level totals computed server-side from the sum of every line's own
  // gst_amount, split per supply_type - same "header totals, not a per-line
  // CGST%/SGST% column" convention Sales/Purchase Invoice already use.
  // Nullable here since an already-saved challan predates this column, same
  // "must pick one" rule applying only to a new save as challan_type itself.
  `ALTER TABLE challans ADD COLUMN supply_type TEXT`,
  `ALTER TABLE challans ADD COLUMN cgst_amount REAL DEFAULT 0`,
  `ALTER TABLE challans ADD COLUMN sgst_amount REAL DEFAULT 0`,
  `ALTER TABLE challans ADD COLUMN igst_amount REAL DEFAULT 0`,
  // Stock ledger (2026-11-30): challan lines may name an Item Master item; a new Job Work / Delivery / Purchase Return challan posts OUT on
  // item-linked lines (challans.stock_posted = 1) and a returnable receipt posts IN. sub_type / challan_id tag the movement rows.
  `ALTER TABLE challan_items ADD COLUMN item_id INTEGER REFERENCES items(id)`,
  `ALTER TABLE challans ADD COLUMN stock_posted INTEGER DEFAULT 0`,
  `ALTER TABLE stock_movements ADD COLUMN sub_type TEXT`,
  `ALTER TABLE stock_movements ADD COLUMN challan_id INTEGER`,
  // Returnable Challan: incremental partial receipts (2026-11-18) - the
  // 2026-11-11 "Receive Back" was deliberately a single whole-challan
  // boolean; this revisits that on the owner's explicit ask for a real
  // partial/short receipt. challan_items.returned_qty is the cumulative
  // quantity actually received back so far on that line (never exceeding
  // its own quantity - enforced in the route, not the DB). Each "Record
  // Receipt" action is logged as its own event (challan_receive_events +
  // one challan_receive_event_items row per line that received something
  // that time) so a challan can be received back in several real-world
  // batches over time with a full history, rather than one single action.
  // challans.received_back/received_at keep their existing meaning (the
  // challan reaching FULLY received) - they're now derived from whether
  // every line's returned_qty has reached its quantity, recomputed after
  // every event, rather than a bare manual flag.
  `ALTER TABLE challan_items ADD COLUMN returned_qty REAL DEFAULT 0`,
  // Returnable challan due date (YYYY-MM-DD); NULL = challan date + the Admin default (lib/returnableChallans.js).
  `ALTER TABLE challans ADD COLUMN expected_return_date TEXT`,
  // Challan party details (2026-12-11). vendor_id has no FK on purpose: it only records which vendor pre-filled the consignee.
  `ALTER TABLE challans ADD COLUMN consignor_address TEXT`,
  `ALTER TABLE challans ADD COLUMN consignor_phone TEXT`,
  `ALTER TABLE challans ADD COLUMN consignor_state TEXT`,
  `ALTER TABLE challans ADD COLUMN consignor_state_code TEXT`,
  `ALTER TABLE challans ADD COLUMN consignee_address TEXT`,
  `ALTER TABLE challans ADD COLUMN consignee_phone TEXT`,
  `ALTER TABLE challans ADD COLUMN consignee_state TEXT`,
  `ALTER TABLE challans ADD COLUMN consignee_state_code TEXT`,
  `ALTER TABLE challans ADD COLUMN vendor_id INTEGER`,
  // Consignee source. The SO link has a real FK on purpose: a challan means goods may have left, so DELETE /orders/:id must block on it.
  `ALTER TABLE challans ADD COLUMN sales_order_id INTEGER REFERENCES sales_orders(id)`,
  `ALTER TABLE challans ADD COLUMN client_id INTEGER`,
  `CREATE TABLE IF NOT EXISTS challan_receive_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    challan_id INTEGER NOT NULL REFERENCES challans(id),
    created_by INTEGER REFERENCES users(id),
    created_at TEXT DEFAULT (datetime('now','localtime')),
    notes TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS challan_receive_event_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    event_id INTEGER NOT NULL REFERENCES challan_receive_events(id),
    challan_item_id INTEGER NOT NULL REFERENCES challan_items(id),
    qty_received REAL NOT NULL
  )`,
  `ALTER TABLE challans ADD COLUMN return_comments TEXT`,
  // Structural edit of a stock-moved challan waits here for approval (chain 'ChallanEdit'); the live rows stay untouched until approved.
  `ALTER TABLE challans ADD COLUMN pending_edit_json TEXT`,
  `ALTER TABLE challans ADD COLUMN edit_approval_status TEXT`,
  `ALTER TABLE challans ADD COLUMN edit_requested_by INTEGER`,
  `ALTER TABLE challans ADD COLUMN edit_requested_at TEXT`,
  `ALTER TABLE bank_guarantees ADD COLUMN release_comments TEXT`,
  `ALTER TABLE bank_guarantees ADD COLUMN released_date TEXT`,
  `CREATE TABLE IF NOT EXISTS settings_audit_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    section TEXT NOT NULL,
    setting_key TEXT,
    summary TEXT NOT NULL,
    changed_by INTEGER,
    changed_by_name TEXT,
    changed_at TEXT
  )`,
  `ALTER TABLE settings_audit_log ADD COLUMN changed_by_username TEXT`,
  // Fold the old umbrella section into the split sections (idempotent).
  `UPDATE settings_audit_log SET section = 'Roles' WHERE section = 'User Access / Role Permissions' AND setting_key = 'Role oversight'`,
  `UPDATE settings_audit_log SET section = 'User Access' WHERE section = 'User Access / Role Permissions'`,
  // Annexure quantity-edit bug (2026-11-19) - for an offer-based order, the
  // Annexure's Scope Of Supply table was always sourced from offer_items (a
  // frozen copy made once at offer-confirm time), never from the order's own
  // live sales_order_items - so editing a line's quantity via the Sales
  // Order Items panel correctly regenerated the stored .docx, but from the
  // unchanged offer_items data, silently never reflecting the edit. This
  // column lets a sales_order_items row remember which offer_items row it
  // was copied from at confirm time (routes/offers.js's offer-confirm
  // transaction, which already copies offer_items into sales_order_items),
  // so routes/sales.js's loadAnnexureData() can source the Scope Of Supply
  // table from the live sales_order_items rows (always correct for an edit,
  // add, or delete) while still enriching each row with its linked
  // offer_items row's section_title/image_path - the two fields only an
  // offer item carries, needed for a Standard offer's section headings and
  // a Spares offer's per-item picture. Nullable - a line added directly via
  // the Items panel (no offer counterpart) simply has none.
  `ALTER TABLE sales_order_items ADD COLUMN source_offer_item_id INTEGER REFERENCES offer_items(id)`,
  // set when the line came from an Annexure-only Spares offer (no FK: a plain back-reference)
  `ALTER TABLE sales_order_items ADD COLUMN source_annexure_id INTEGER`,
  // Offer-style line extras (2026-11-30) - must come after sales_order_items is created above (a fresh install has no such table earlier in this list)
  `ALTER TABLE sales_order_items ADD COLUMN item_code TEXT`,
  `ALTER TABLE sales_order_items ADD COLUMN section_title TEXT`,
  `ALTER TABLE sales_order_items ADD COLUMN summary TEXT`,
  `ALTER TABLE sales_order_items ADD COLUMN image_path TEXT`,
  `ALTER TABLE sales_order_items ADD COLUMN unit_price REAL`,
  `ALTER TABLE sales_order_items ADD COLUMN discount_amount REAL DEFAULT 0`,
  `ALTER TABLE sales_order_items ADD COLUMN remarks TEXT`,
  // Order Confirmation letter had no Unlock-for-Revision escape hatch at
  // all - annexure_reviews got one on 2026-10-09 (lib/reviewWorkflow.js's
  // unlock(), gated on the table actually having these two columns), but
  // order_confirmations was explicitly left out of that round ("worth a
  // follow-up if the owner hits the same wall there") despite sharing the
  // identical Draft/PendingApproval/Approved/Rejected schema. An Admin who
  // approved an Order Confirmation letter - even by mistake, or before
  // later deciding the whole Sales Order itself needs deleting - had no way
  // back to an editable state short of direct DB surgery, and DELETE
  // /orders/:id correctly (by design) still treats an Approved/locked
  // Order Confirmation as real activity worth blocking delete over - so
  // this was a genuine dead end, reported directly against
  // SO-1794373108479.
  `ALTER TABLE order_confirmations ADD COLUMN unlocked_by INTEGER REFERENCES users(id)`,
  `ALTER TABLE order_confirmations ADD COLUMN unlocked_at TEXT`,
  // Insurance charge on the Proforma Invoice (2026-11-23) - built exactly
  // like the existing Packing & Forwarding/Courier Charges pair (percent-or-
  // flat-amount-overrides-percent, GST-taxable, omitted from the PDF when
  // zero) - see computeProformaCharges() in routes/finance.js.
  `ALTER TABLE proforma_invoices ADD COLUMN insurance_percent REAL DEFAULT 0`,
  `ALTER TABLE proforma_invoices ADD COLUMN insurance_amount REAL DEFAULT 0`,
  // Payment Terms snapshot + Advance to be Claimed (2026-12-03). NULL claim = the proforma asks for Grand Total less advance received.
  `ALTER TABLE proforma_invoices ADD COLUMN payment_terms TEXT`,
  `ALTER TABLE proforma_invoices ADD COLUMN advance_claim_percent REAL`,
  `ALTER TABLE proforma_invoices ADD COLUMN advance_claim_amount REAL`,
  `ALTER TABLE proforma_invoices ADD COLUMN advance_claim_mode TEXT`,
  // 'Included' | 'Excluded'; NULL (proformas from before the field) prints as Included.
  `ALTER TABLE proforma_invoices ADD COLUMN freight_terms TEXT`,
  // Sub-Projects: one level under a Main Project; sub_seq is the Main Project's next-code counter.
  `ALTER TABLE projects ADD COLUMN parent_project_id INTEGER REFERENCES projects(id)`,
  `ALTER TABLE projects ADD COLUMN sub_seq INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE store_material_requests ADD COLUMN request_no TEXT`,
  // Item name / section printed with the description (lib/lineItemName.js)
  `ALTER TABLE proforma_invoice_items ADD COLUMN item_name TEXT`,
  `ALTER TABLE sales_invoice_items ADD COLUMN item_name TEXT`,
  // Spares offer Machine Type (Admin-managed list: offer_field_options 'spares_machine_type')
  `ALTER TABLE offer_items ADD COLUMN machine_type TEXT`,
  `ALTER TABLE spares_library ADD COLUMN machine_type TEXT`,
  // Spares duplicate cross-check + review gate: codes for matching, the match result frozen on the queued row,
  // and where a merged suggestion went. machine_type rides along because Admin direct adds / bulk rows are queued too.
  `ALTER TABLE spares_library ADD COLUMN part_code TEXT`,
  `ALTER TABLE spares_library ADD COLUMN hsn_code TEXT`,
  `ALTER TABLE spares_library ADD COLUMN make TEXT`,
  `ALTER TABLE section_title_suggestions ADD COLUMN part_code TEXT`,
  `ALTER TABLE section_title_suggestions ADD COLUMN hsn_code TEXT`,
  `ALTER TABLE section_title_suggestions ADD COLUMN machine_type TEXT`,
  `ALTER TABLE section_title_suggestions ADD COLUMN match_json TEXT`,
  `ALTER TABLE section_title_suggestions ADD COLUMN merged_into_id INTEGER`,
  `ALTER TABLE section_title_suggestions ADD COLUMN merge_note TEXT`,
  // Store Item link (2026-12-18): the Store Inventory item a spare is the same part as. Id only - the code is joined on read.
  `ALTER TABLE spares_library ADD COLUMN store_item_id INTEGER REFERENCES items(id)`,
  `ALTER TABLE section_title_suggestions ADD COLUMN store_item_id INTEGER REFERENCES items(id)`,
  `CREATE INDEX IF NOT EXISTS idx_spares_library_store_item ON spares_library(store_item_id)`,
  // BG reminder scan email: stamped once the internal Finance email covering this reminder was sent
  `ALTER TABLE bg_reminder_log ADD COLUMN notified_at TEXT`,
  // Admin cancel of a single PR line (the line stays visible with its reason; excluded from RFQ / quotes / PO pickers)
  `ALTER TABLE purchase_request_items ADD COLUMN cancelled_at TEXT`,
  `ALTER TABLE purchase_request_items ADD COLUMN cancelled_by INTEGER REFERENCES users(id)`,
  `ALTER TABLE purchase_request_items ADD COLUMN cancel_reason TEXT`,
  // Admin-created custom email templates live in email_templates beside the built-in overrides
  `ALTER TABLE email_templates ADD COLUMN is_custom INTEGER DEFAULT 0`,
  `ALTER TABLE email_templates ADD COLUMN label TEXT`,
  `ALTER TABLE email_templates ADD COLUMN description TEXT`,
  `ALTER TABLE email_templates ADD COLUMN variables TEXT`,
  // Zoho WorkDrive customer folders + upload queue. The queue deliberately has NO foreign keys: it must never block a delete.
  `ALTER TABLE clients ADD COLUMN workdrive_folder_id TEXT`,
  `ALTER TABLE clients ADD COLUMN workdrive_folder_name TEXT`,
  `ALTER TABLE clients ADD COLUMN workdrive_folders TEXT`,
  `ALTER TABLE clients ADD COLUMN workdrive_folder_url TEXT`,
  `CREATE TABLE IF NOT EXISTS workdrive_sync_queue (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    job_type TEXT NOT NULL,
    entity_type TEXT NOT NULL,
    entity_id INTEGER NOT NULL,
    client_id INTEGER,
    status TEXT NOT NULL DEFAULT 'Pending',  -- Pending / Running / Done / Failed / Skipped
    attempts INTEGER NOT NULL DEFAULT 0,
    next_attempt_at INTEGER NOT NULL,        -- epoch ms
    last_error TEXT,
    file_name TEXT,
    remote_file_id TEXT,
    created_at TEXT,
    updated_at TEXT,
    done_at TEXT
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS ux_workdrive_queue_pending ON workdrive_sync_queue(job_type, entity_id) WHERE status = 'Pending'`,
  `CREATE INDEX IF NOT EXISTS ix_workdrive_queue_due ON workdrive_sync_queue(status, next_attempt_at)`,
  // what each customer document looked like when last uploaded; dirty = edited since
  `CREATE TABLE IF NOT EXISTS workdrive_synced_files (
    job_type TEXT NOT NULL,
    entity_id INTEGER NOT NULL,
    content_hash TEXT,
    file_name TEXT,
    parent_id TEXT,
    remote_file_id TEXT,
    synced_at TEXT,
    dirty INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (job_type, entity_id)
  )`,
  // uploads made before this table existed count as synced (no hash: the next change uploads)
  `INSERT OR IGNORE INTO workdrive_synced_files (job_type, entity_id, file_name, remote_file_id, synced_at)
    SELECT job_type, entity_id, file_name, remote_file_id, done_at FROM workdrive_sync_queue
    WHERE id IN (SELECT MAX(id) FROM workdrive_sync_queue WHERE status = 'Done' AND job_type <> 'folder_rename' GROUP BY job_type, entity_id)`,
  // uploaded attachments already copied off-site, per destination folder
  `CREATE TABLE IF NOT EXISTS backup_uploaded_files (
    folder_id TEXT NOT NULL,
    rel_path TEXT NOT NULL,
    size INTEGER NOT NULL,
    mtime_ms INTEGER NOT NULL,
    uploaded_at TEXT,
    PRIMARY KEY (folder_id, rel_path)
  )`,
  // 2026-12-29: GRN receipt lots (lib/grnLots.js). lot_tracked = 0 on every earlier receipt.
  `ALTER TABLE grn_reconciliations ADD COLUMN lot_code TEXT`,
  `ALTER TABLE grn_reconciliations ADD COLUMN lot_tracked INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE grn_reconciliations ADD COLUMN bin_location TEXT`,
  `ALTER TABLE stock_movements ADD COLUMN lot_id INTEGER`,
  `CREATE INDEX IF NOT EXISTS idx_stock_movements_lot ON stock_movements(lot_id)`,
  `CREATE INDEX IF NOT EXISTS idx_grn_reconciliations_lot_code ON grn_reconciliations(lot_code)`,
  // 2026-12-29: Item Master / Stock In/Out speed.
  `CREATE INDEX IF NOT EXISTS idx_items_barcode ON items(barcode)`,
  `CREATE INDEX IF NOT EXISTS idx_items_name ON items(name)`,
  `CREATE INDEX IF NOT EXISTS idx_items_status ON items(status)`,
  `CREATE INDEX IF NOT EXISTS idx_stock_movements_item ON stock_movements(item_id)`,
  // 2026-12-29: one-tap Start / End Visit with GPS, and the customer feedback link (lib/serviceVisit.js).
  `ALTER TABLE service_reports ADD COLUMN visit_start_at TEXT`,
  `ALTER TABLE service_reports ADD COLUMN start_lat REAL`,
  `ALTER TABLE service_reports ADD COLUMN start_lng REAL`,
  `ALTER TABLE service_reports ADD COLUMN start_accuracy REAL`,
  `ALTER TABLE service_reports ADD COLUMN visit_end_at TEXT`,
  `ALTER TABLE service_reports ADD COLUMN end_lat REAL`,
  `ALTER TABLE service_reports ADD COLUMN end_lng REAL`,
  `ALTER TABLE service_reports ADD COLUMN end_accuracy REAL`,
  `ALTER TABLE service_reports ADD COLUMN time_edited_by INTEGER`,
  `ALTER TABLE service_reports ADD COLUMN time_edited_at TEXT`,
  `ALTER TABLE service_reports ADD COLUMN feedback_token TEXT`,
  `ALTER TABLE service_reports ADD COLUMN customer_mobile TEXT`,
  `ALTER TABLE service_reports ADD COLUMN feedback_name TEXT`,
  `ALTER TABLE service_reports ADD COLUMN feedback_rating INTEGER`,
  `ALTER TABLE service_reports ADD COLUMN feedback_text TEXT`,
  `ALTER TABLE service_reports ADD COLUMN feedback_signature_path TEXT`,
  `ALTER TABLE service_reports ADD COLUMN feedback_submitted_at TEXT`,
  `ALTER TABLE service_reports ADD COLUMN customer_mobile_verified INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE service_reports ADD COLUMN otp_channel TEXT`,
  `ALTER TABLE service_reports ADD COLUMN otp_hash TEXT`,
  `ALTER TABLE service_reports ADD COLUMN otp_expires_at INTEGER`,
  `ALTER TABLE service_reports ADD COLUMN otp_sent_at INTEGER`,
  `ALTER TABLE service_reports ADD COLUMN otp_sends INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE service_reports ADD COLUMN otp_attempts INTEGER NOT NULL DEFAULT 0`,
  `CREATE UNIQUE INDEX IF NOT EXISTS ux_service_reports_feedback_token ON service_reports(feedback_token)`,
  // One row per on-site stretch of a report: Start Visit -> Pause / Hold / Submit. Time on hold between rows is not work.
  `CREATE TABLE IF NOT EXISTS service_visit_segments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    service_report_id INTEGER NOT NULL REFERENCES service_reports(id),
    start_at TEXT NOT NULL, start_lat REAL, start_lng REAL, start_accuracy REAL,
    end_at TEXT, end_lat REAL, end_lng REAL, end_accuracy REAL,
    end_reason TEXT, pending_note TEXT, manual INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE INDEX IF NOT EXISTS idx_service_visit_segments_report ON service_visit_segments(service_report_id)`,
];
for (const stmt of MIGRATIONS) {
  try { raw.exec(stmt); } catch (e) {
    if (!/duplicate column/i.test(e.message)) throw e;
  }
}

raw.exec(require('../lib/grnLots').LOT_CODE_SQL); // codes for older receipts, so their labels can be printed

// Backfill step_started_at for already-live Pending/InfoRequested approvals
// that predate this column (every row on an existing database) - falls back
// to the approval's own created_at (when it started the chain) rather than
// CURRENT_TIMESTAMP, which would make every pre-existing approval escalate
// simultaneously the moment this feature ships, as if they'd all just this
// second landed at their current step. A fresh install has no rows here to
// backfill. Idempotent - only ever touches rows still NULL.
try {
  raw.exec(`UPDATE approvals SET step_started_at = created_at WHERE step_started_at IS NULL AND status IN ('Pending', 'InfoRequested')`);
} catch (e) { /* best-effort */ }

// purchase_orders.po_no was originally UNIQUE (one row = one PO = one item),
// but a multi-item PO (Round: PO multi-line items) is now several rows
// sharing one po_no by design (see routes/purchase.js's POST /orders) - the
// old UNIQUE constraint blocks exactly that. SQLite has no ALTER TABLE DROP
// CONSTRAINT, so this rebuilds the table (the standard SQLite technique for
// dropping a column constraint), preserving every existing row - guarded so
// it only ever runs once, by checking the live table's own CREATE SQL for
// the constraint before doing anything. schema.sql's own CREATE TABLE
// already omits UNIQUE, so this only fires against a database created
// before this change; a brand-new database never sees po_no as UNIQUE in
// the first place and this is a same-boot no-op for it.
function migratePurchaseOrdersDropPoNoUnique() {
  const row = raw.prepare(`SELECT sql FROM sqlite_master WHERE type='table' AND name='purchase_orders'`).get();
  if (!row || !/po_no\s+TEXT\s+UNIQUE/i.test(row.sql)) return;
  raw.exec(`
    BEGIN;
    CREATE TABLE purchase_orders_new (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      po_no TEXT,
      purchase_request_id INTEGER REFERENCES purchase_requests(id),
      vendor_id INTEGER NOT NULL REFERENCES vendors(id),
      item_id INTEGER REFERENCES items(id),
      quantity REAL NOT NULL,
      rate REAL NOT NULL,
      total_value REAL,
      status TEXT DEFAULT 'Open',
      created_by INTEGER REFERENCES users(id),
      created_at TEXT DEFAULT (datetime('now','localtime')),
      hsn_code TEXT,
      gst_rate REAL DEFAULT 18,
      gst_amount REAL DEFAULT 0,
      terms TEXT,
      delivery_date TEXT,
      ld_percentage REAL,
      ld_cap_percentage REAL,
      ld_trigger_notes TEXT,
      purchase_request_item_id INTEGER REFERENCES purchase_request_items(id),
      company_address_id INTEGER REFERENCES company_addresses(id),
      payment_terms TEXT
    );
    INSERT INTO purchase_orders_new (id, po_no, purchase_request_id, vendor_id, item_id, quantity, rate, total_value,
      status, created_by, created_at, hsn_code, gst_rate, gst_amount, terms, delivery_date, ld_percentage,
      ld_cap_percentage, ld_trigger_notes, purchase_request_item_id, company_address_id)
    SELECT id, po_no, purchase_request_id, vendor_id, item_id, quantity, rate, total_value,
      status, created_by, created_at, hsn_code, gst_rate, gst_amount, terms, delivery_date, ld_percentage,
      ld_cap_percentage, ld_trigger_notes, purchase_request_item_id, company_address_id
    FROM purchase_orders;
    DROP TABLE purchase_orders;
    ALTER TABLE purchase_orders_new RENAME TO purchase_orders;
    COMMIT;
  `);
}
migratePurchaseOrdersDropPoNoUnique();

// user_dashboard_layout (Dashboard-only, one row per user) was generalized
// into user_page_layout (one row per user+page - see the table's own
// comment in schema.sql) so the same drag-to-reorder mechanism could extend
// to the Purchase and Store & Inventory pages. schema.sql's own CREATE
// TABLE IF NOT EXISTS above already brings a database up to the new table;
// this only needs to carry over an existing database's saved Dashboard
// layouts (as page_key='dashboard') before dropping the old table - a
// fresh database never had the old table and this is a no-op for it.
function migrateUserDashboardLayoutToPageLayout() {
  const oldTable = raw.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name='user_dashboard_layout'`).get();
  if (!oldTable) return;
  raw.exec(`
    INSERT INTO user_page_layout (user_id, page_key, panel_order, updated_at)
    SELECT user_id, 'dashboard', panel_order, updated_at FROM user_dashboard_layout
    WHERE true
    ON CONFLICT(user_id, page_key) DO UPDATE SET panel_order = excluded.panel_order, updated_at = excluded.updated_at;
    DROP TABLE user_dashboard_layout;
  `);
}
migrateUserDashboardLayoutToPageLayout();

// One-time (settings flag): before the HOD/Supervisor split, is_supervisor meant both, so every
// existing supervisor becomes HOD too - nothing loses access on upgrade. Admin unticks floor
// supervisors afterwards; the flag stops this from ever overwriting those edits.
function migrateCopySupervisorToHod() {
  if (raw.prepare(`SELECT value FROM settings WHERE key = 'hod_split_backfilled'`).get()) return;
  raw.exec(`UPDATE users SET is_hod = 1 WHERE is_supervisor = 1`);
  raw.prepare(`INSERT INTO settings (key, value) VALUES ('hod_split_backfilled', 'true') ON CONFLICT(key) DO UPDATE SET value = 'true'`).run();
}
migrateCopySupervisorToHod();

// Who is acting for which HOD TODAY (lib/hodDelegation.js is the only reader).
// Rebuilt every boot so a definition change always lands. 'localtime' = IST
// (server.js sets TZ first). Only an active Supervisor of the HOD's current
// department counts, so stale rows go inert without a scheduler.
raw.exec(`DROP VIEW IF EXISTS active_hod_delegations`);
raw.exec(`
  CREATE VIEW active_hod_delegations AS
  SELECT x.hod_user_id, x.delegate_user_id, x.source, x.ref_id, x.to_date
  FROM (
    SELECT hod_user_id, delegate_user_id, 'manual' AS source, id AS ref_id, to_date FROM hod_delegations
    WHERE ended_at IS NULL AND from_date <= date('now','localtime')
      AND (to_date IS NULL OR to_date = '' OR to_date >= date('now','localtime'))
    UNION ALL
    SELECT u.id, u.default_delegate_id, 'leave', lr.id, lr.to_date
    FROM users u JOIN leave_requests lr ON lr.employee_id = u.employee_id
    WHERE u.default_delegate_id IS NOT NULL AND lr.status = 'Approved'
      AND lr.from_date <= date('now','localtime') AND lr.to_date >= date('now','localtime')
  ) x
  JOIN users h ON h.id = x.hod_user_id AND h.is_hod = 1 AND h.is_active = 1
  JOIN users d ON d.id = x.delegate_user_id AND d.is_supervisor = 1 AND d.is_active = 1
    AND d.department_id = h.department_id AND d.id != h.id
`);

// ---- Round 40: Offer immutability - child-table triggers ----
// offers' own two triggers live in schema.sql; these four child tables all
// follow the exact same shape (block UPDATE/DELETE on an existing row, and
// INSERT of a new one, once the parent offer is locked), so they're
// generated here instead of hand-repeating 12 near-identical blocks of SQL.
// Placed after the MIGRATIONS loop above (not immediately after schema.sql)
// because these triggers' bodies reference offers.locked, which the
// migration just added - CREATE TRIGGER resolves that column reference at
// creation time, so the column must already exist. Pulled out into a named,
// idempotent (CREATE TRIGGER IF NOT EXISTS) function - also called by
// migrateOffersClientIdNullable() above, which has to drop every trigger
// referencing `offers` before rebuilding that table and recreate them
// afterward in the same transaction.
const OFFER_CHILD_LOCK_TABLES = ['offer_items', 'offer_tech_specs', 'offer_bought_out_items', 'offer_terms', 'offer_equipment_references', 'offer_annexures'];
function createOfferChildLockTriggers() {
  for (const table of OFFER_CHILD_LOCK_TABLES) {
    raw.exec(`
      CREATE TRIGGER IF NOT EXISTS trg_${table}_locked_update
      BEFORE UPDATE ON ${table}
      WHEN (SELECT locked FROM offers WHERE id = OLD.offer_id) = 1
      BEGIN SELECT RAISE(ABORT, 'OFFER_LOCKED: this offer is locked and cannot be modified'); END;
    `);
    raw.exec(`
      CREATE TRIGGER IF NOT EXISTS trg_${table}_locked_delete
      BEFORE DELETE ON ${table}
      WHEN (SELECT locked FROM offers WHERE id = OLD.offer_id) = 1
      BEGIN SELECT RAISE(ABORT, 'OFFER_LOCKED: this offer is locked and cannot be modified'); END;
    `);
    raw.exec(`
      CREATE TRIGGER IF NOT EXISTS trg_${table}_locked_insert
      BEFORE INSERT ON ${table}
      WHEN (SELECT locked FROM offers WHERE id = NEW.offer_id) = 1
      BEGIN SELECT RAISE(ABORT, 'OFFER_LOCKED: this offer is locked and cannot be modified'); END;
    `);
  }
}
createOfferChildLockTriggers();

// offers.client_id was NOT NULL (every offer always belonged to a real
// customer) - a Standard Template (2026-10-06, see is_template above) needs
// a row that isn't tied to any customer, so this relaxes that constraint
// the same way migratePurchaseOrdersDropPoNoUnique() above relaxed po_no's
// UNIQUE constraint (SQLite has no ALTER TABLE DROP CONSTRAINT, so the
// table has to be rebuilt). Built from the live table's own PRAGMA
// table_info()/foreign_key_list() rather than a hand-transcribed column
// list - offers has picked up roughly 20 ALTER TABLE ADD COLUMNs since the
// base schema, and hand-copying them here would only need one typo to
// silently drop a column - so this reads whatever columns/foreign keys the
// table actually has right now and reproduces them exactly, just without
// NOT NULL on client_id. Guarded so it only ever fires once, against a
// database where client_id is still NOT NULL; schema.sql's own CREATE
// TABLE already omits the constraint for a brand-new database. Placed after
// createOfferChildLockTriggers() (not immediately after
// migratePurchaseOrdersDropPoNoUnique(), its closest sibling) because it
// needs that function and OFFER_CHILD_LOCK_TABLES to already exist - see
// the trigger-drop/recreate comment inside this function for why.
function migrateOffersClientIdNullable() {
  const cols = raw.prepare(`PRAGMA table_info(offers)`).all();
  const clientCol = cols.find(c => c.name === 'client_id');
  if (!clientCol || !clientCol.notnull) return;
  const fks = raw.prepare(`PRAGMA foreign_key_list(offers)`).all();
  const fkTableByColumn = new Map(fks.map(fk => [fk.from, fk.table]));
  const colDefs = cols.map(c => {
    if (c.pk) return `${c.name} INTEGER PRIMARY KEY AUTOINCREMENT`;
    let def = `${c.name} ${c.type}`;
    if (c.name !== 'client_id' && c.notnull) def += ' NOT NULL';
    if (fkTableByColumn.has(c.name)) def += ` REFERENCES ${fkTableByColumn.get(c.name)}(id)`;
    if (c.dflt_value !== null && c.dflt_value !== undefined) def += ` DEFAULT ${c.dflt_value}`;
    return def;
  });
  const colNames = cols.map(c => c.name).join(', ');
  // The offer-immutability triggers (schema.sql's trg_offers_locked_* on
  // offers itself, plus createOfferChildLockTriggers()'s per-child-table
  // ones above) all reference `offers` in their trigger body - SQLite
  // refuses to drop/rebuild a table another trigger still references, so
  // every one of them has to be dropped first and recreated afterward, in
  // the same transaction (schema.sql's own CREATE TRIGGER IF NOT EXISTS
  // already ran once this boot before this function does, so re-running it
  // here is a safe, cheap no-op for every other statement in it - it's pure
  // DDL, no seed data).
  const dropLockTriggers = ['trg_offers_locked_update', 'trg_offers_locked_delete',
    ...OFFER_CHILD_LOCK_TABLES.flatMap(t => [`trg_${t}_locked_update`, `trg_${t}_locked_delete`, `trg_${t}_locked_insert`]),
  ].map(name => `DROP TRIGGER IF EXISTS ${name};`).join('\n    ');
  // offers has a self-referential FK (parent_offer_id REFERENCES offers(id))
  // plus every child-lock table's offer_id FK pointing at it, so the rename
  // step trips `PRAGMA foreign_keys=ON` (set globally at the top of this
  // file) even though the data itself never actually violates any
  // constraint - this is SQLite's own documented procedure for rebuilding a
  // table with foreign keys: turn enforcement off for the rebuild, verify
  // with foreign_key_check once it's back in its final shape, then turn it
  // back on. Must sit outside the BEGIN/COMMIT - this pragma is a no-op
  // inside a transaction.
  raw.exec('PRAGMA foreign_keys = OFF');
  raw.exec(`
    BEGIN;
    ${dropLockTriggers}
    CREATE TABLE offers_new (${colDefs.join(',\n      ')});
    INSERT INTO offers_new (${colNames}) SELECT ${colNames} FROM offers;
    DROP TABLE offers;
    ALTER TABLE offers_new RENAME TO offers;
    COMMIT;
  `);
  const violations = raw.prepare(`PRAGMA foreign_key_check(offers)`).all();
  if (violations.length) {
    throw new Error('migrateOffersClientIdNullable: foreign_key_check failed after rebuild: ' + JSON.stringify(violations));
  }
  raw.exec('PRAGMA foreign_keys = ON');
  raw.exec(schema);
  createOfferChildLockTriggers();
}
migrateOffersClientIdNullable();

// Pre-ERP dispatch (2026-12-22): fg_dispatches.sales_order_id and fg_dispatch_items.sales_order_item_id were NOT NULL. A dispatch for an old
// order that never entered the ERP has neither, so both become nullable (its lines carry their own description / unit / rate). Rebuilt off the
// live table, like the migrations above; dispatch_no keeps UNIQUE (table_info does not report it). Self-detecting, so idempotent on fresh and
// upgraded databases. Children (MRNs, returns, vehicles, attachments) keep pointing at the same ids.
function migrateFgDispatchesPreErp() {
  const rebuild = (table, col, uniqueCols) => {
    const cols = raw.prepare(`PRAGMA table_info(${table})`).all();
    const target = cols.find(c => c.name === col);
    if (!target || !target.notnull) return false;
    const fkTableByColumn = new Map(raw.prepare(`PRAGMA foreign_key_list(${table})`).all().map(fk => [fk.from, fk.table]));
    const colDefs = cols.map(c => {
      if (c.pk) return `${c.name} INTEGER PRIMARY KEY AUTOINCREMENT`;
      let def = `${c.name} ${c.type}`;
      if (c.name !== col && c.notnull) def += ' NOT NULL';
      if (uniqueCols.includes(c.name)) def += ' UNIQUE';
      if (fkTableByColumn.has(c.name)) def += ` REFERENCES ${fkTableByColumn.get(c.name)}(id)`;
      if (c.dflt_value !== null && c.dflt_value !== undefined) def += ` DEFAULT (${c.dflt_value})`;
      return def;
    });
    const names = cols.map(c => c.name).join(', ');
    raw.exec('PRAGMA foreign_keys = OFF');
    raw.exec(`
      BEGIN;
      CREATE TABLE ${table}_new (${colDefs.join(',\n        ')});
      INSERT INTO ${table}_new (${names}) SELECT ${names} FROM ${table};
      DROP TABLE ${table};
      ALTER TABLE ${table}_new RENAME TO ${table};
      COMMIT;
    `);
    return true;
  };
  const a = rebuild('fg_dispatches', 'sales_order_id', ['dispatch_no']);
  const b = rebuild('fg_dispatch_items', 'sales_order_item_id', []);
  if (a || b) {
    const violations = raw.prepare('PRAGMA foreign_key_check').all().filter(v => ['fg_dispatches', 'fg_dispatch_items'].includes(v.table) || ['fg_dispatches', 'fg_dispatch_items'].includes(v.parent));
    raw.exec('PRAGMA foreign_keys = ON');
    if (violations.length) throw new Error('migrateFgDispatchesPreErp: foreign_key_check failed: ' + JSON.stringify(violations.slice(0, 5)));
  }
}
migrateFgDispatchesPreErp();

// Project-level material requests (2026-12-16): store_material_requests.job_card_id was NOT NULL; a request raised against a
// project (no job card) leaves it NULL. SQLite cannot drop NOT NULL in place, so rebuild off the live table (nothing has an FK into it).
// Self-detecting (only runs while the column is still NOT NULL), so it is idempotent on fresh and upgraded databases.
function migrateStoreMaterialRequestsJobCardNullable() {
  const cols = raw.prepare(`PRAGMA table_info(store_material_requests)`).all();
  const jc = cols.find(c => c.name === 'job_card_id');
  if (!jc || !jc.notnull) return;
  const fkTableByColumn = new Map(raw.prepare(`PRAGMA foreign_key_list(store_material_requests)`).all().map(fk => [fk.from, fk.table]));
  const colDefs = cols.map(c => {
    if (c.pk) return `${c.name} INTEGER PRIMARY KEY AUTOINCREMENT`;
    let def = `${c.name} ${c.type}`;
    if (c.name !== 'job_card_id' && c.notnull) def += ' NOT NULL';
    if (fkTableByColumn.has(c.name)) def += ` REFERENCES ${fkTableByColumn.get(c.name)}(id)`;
    if (c.dflt_value !== null && c.dflt_value !== undefined) def += ` DEFAULT (${c.dflt_value})`; // expression defaults need the parentheses; harmless on a literal;
    return def;
  });
  const colNames = cols.map(c => c.name).join(', ');
  raw.exec('PRAGMA foreign_keys = OFF');
  raw.exec(`
    BEGIN;
    CREATE TABLE store_material_requests_new (${colDefs.join(',\n      ')});
    INSERT INTO store_material_requests_new (${colNames}) SELECT ${colNames} FROM store_material_requests;
    DROP TABLE store_material_requests;
    ALTER TABLE store_material_requests_new RENAME TO store_material_requests;
    COMMIT;
  `);
  const violations = raw.prepare(`PRAGMA foreign_key_check(store_material_requests)`).all();
  raw.exec('PRAGMA foreign_keys = ON');
  if (violations.length) throw new Error('migrateStoreMaterialRequestsJobCardNullable: foreign_key_check failed: ' + JSON.stringify(violations));
}
migrateStoreMaterialRequestsJobCardNullable();


// FOC Material Request: multi-line items (2026-10-13, requested directly by
// the owner) - foc_requests.foc_no was originally UNIQUE (one row = one
// request = one item), but a multi-item FOC request is now several rows
// sharing one foc_no by design (see routes/finance.js's POST /foc), the
// exact same "several rows, one shared document number" shape
// migratePurchaseOrdersDropPoNoUnique() above already established for
// purchase_orders.po_no. Built generically off the live table's own PRAGMA
// table_info()/foreign_key_list() (mirroring migrateOffersClientIdNullable()
// just above) rather than a hand-transcribed column list, since foc_requests
// has picked up 8 ALTER TABLE ADD COLUMNs since the base schema and
// hand-copying them risked silently dropping one. No triggers reference
// foc_requests and nothing else has a foreign key into it, so this is a
// plain rebuild - no trigger drop/recreate or self-referential FK concern
// like offers needed. Guarded so it only ever fires once, against a
// database where foc_no is still UNIQUE; schema.sql's own CREATE TABLE
// already omits the constraint for a brand-new database.
function migrateFocRequestsDropFocNoUnique() {
  const row = raw.prepare(`SELECT sql FROM sqlite_master WHERE type='table' AND name='foc_requests'`).get();
  if (!row || !/foc_no\s+TEXT\s+UNIQUE/i.test(row.sql)) return;
  const cols = raw.prepare(`PRAGMA table_info(foc_requests)`).all();
  const fks = raw.prepare(`PRAGMA foreign_key_list(foc_requests)`).all();
  const fkTableByColumn = new Map(fks.map(fk => [fk.from, fk.table]));
  const colDefs = cols.map(c => {
    if (c.pk) return `${c.name} INTEGER PRIMARY KEY AUTOINCREMENT`;
    let def = `${c.name} ${c.type}`;
    if (c.notnull) def += ' NOT NULL';
    if (fkTableByColumn.has(c.name)) def += ` REFERENCES ${fkTableByColumn.get(c.name)}(id)`;
    if (c.dflt_value !== null && c.dflt_value !== undefined) def += ` DEFAULT ${c.dflt_value}`;
    return def;
  });
  const colNames = cols.map(c => c.name).join(', ');
  raw.exec(`
    BEGIN;
    CREATE TABLE foc_requests_new (${colDefs.join(',\n      ')});
    INSERT INTO foc_requests_new (${colNames}) SELECT ${colNames} FROM foc_requests;
    DROP TABLE foc_requests;
    ALTER TABLE foc_requests_new RENAME TO foc_requests;
    COMMIT;
  `);
}
migrateFocRequestsDropFocNoUnique();

// ---- Round 14: Duplicate-prevention UNIQUE indexes ----
// SQLite has no "ALTER TABLE ... ADD UNIQUE" for an existing column, so these
// are enforced as CREATE UNIQUE INDEX (idempotent via IF NOT EXISTS) rather
// than inline in schema.sql. A regular (non-partial) unique index treats
// every NULL as distinct, so optional columns that may be genuinely unset
// stay safe automatically; where the app stores an *empty string* instead of
// NULL for "not entered" (clients/vendors.gstin, service_reports.sl_no on
// legacy/never-generated rows), a partial index (`WHERE col IS NOT NULL AND
// col <> ''`) is used instead so multiple blanks don't collide.
const UNIQUE_INDEXES = [
  // A GSTIN is a government-issued tax ID - genuinely unique per legal
  // entity per state. Two different client/vendor records sharing one GSTIN
  // is always a data-entry error (duplicate master), never a legitimate
  // real-world case - unlike the name field, which two branches of the same
  // company can legitimately share.
  `CREATE UNIQUE INDEX IF NOT EXISTS ux_clients_gstin ON clients(gstin) WHERE gstin IS NOT NULL AND gstin <> ''`,
  `CREATE UNIQUE INDEX IF NOT EXISTS ux_vendors_gstin ON vendors(gstin) WHERE gstin IS NOT NULL AND gstin <> ''`,
  // service_reports.sl_no is the printed pad's office-copy serial, auto-
  // generated in sequence (MAX+1) the first time a report is created and
  // never edited afterwards (see routes/service.js). Concurrent saves could
  // in theory compute the same MAX+1 before either commits; this index turns
  // that race into a clean constraint failure instead of a silent duplicate
  // serial. Partial (excludes NULL/'') because Draft rows created before
  // Round 9 introduced sl_no may still have none.
  `CREATE UNIQUE INDEX IF NOT EXISTS ux_service_reports_sl_no ON service_reports(sl_no) WHERE sl_no IS NOT NULL AND sl_no <> ''`,
  // Client ID is a customer-facing reference number - genuinely unique once
  // assigned. Partial (excludes NULL) so clients created before Round 20 are
  // backfilled below without a transient collision window.
  `CREATE UNIQUE INDEX IF NOT EXISTS ux_clients_client_code ON clients(client_code) WHERE client_code IS NOT NULL`,
  // At most one SOA settings override per client - the NULL-client_id org
  // default row is deliberately excluded (and kept singular by application
  // logic in routes/soa.js) since a partial index can't cover it the same way.
  `CREATE UNIQUE INDEX IF NOT EXISTS ux_soa_settings_client ON soa_settings(client_id) WHERE client_id IS NOT NULL`,
  // A login's email must resolve to exactly one account for password-reset
  // lookup to be unambiguous. Partial (excludes NULL/'') since most existing
  // accounts predate this column and many will never have one set.
  `CREATE UNIQUE INDEX IF NOT EXISTS ux_users_email ON users(email) WHERE email IS NOT NULL AND email <> ''`,
  // A user is granted oversight of a given other role at most once - granting
  // it again is a no-op, not a second row.
  `CREATE UNIQUE INDEX IF NOT EXISTS ux_role_oversight ON role_oversight(user_id, oversees_role_id)`,
];
for (const stmt of UNIQUE_INDEXES) {
  try { raw.exec(stmt); } catch (e) { throw e; }
}
// One Main Project per Sales Order, enforced by the database. Not in the list above: a database that still holds duplicates
// must start, so the index waits until Admin has cleaned them up (called again after each cleanup action).
function ensureMainProjectIndex() {
  const dup = raw.prepare(`SELECT COUNT(*) n FROM (SELECT 1 FROM projects WHERE sales_order_id IS NOT NULL AND parent_project_id IS NULL GROUP BY sales_order_id HAVING COUNT(*) > 1)`).get().n;
  if (dup) { console.warn(`[db] ${dup} Sales Order(s) still have more than one Main Project - see Projects > Cleanup. The unique index is not in place yet.`); return false; }
  raw.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_projects_unique_so_main ON projects(sales_order_id) WHERE sales_order_id IS NOT NULL AND parent_project_id IS NULL');
  return true;
}
ensureMainProjectIndex();
// Plain (non-unique) lookup indexes for hot filter columns - the To-Do List's
// role-based scoping (routes/todos.js `/mine`) now filters every request by
// assigned_to and, via a join, by the hod's department, so both need to stay
// fast as the table grows rather than falling back to a full scan.
const PERFORMANCE_INDEXES = [
  `CREATE INDEX IF NOT EXISTS idx_todos_assigned_to ON todos(assigned_to)`,
  `CREATE INDEX IF NOT EXISTS idx_todos_hod_id ON todos(hod_id)`,
  `CREATE INDEX IF NOT EXISTS idx_users_department_id ON users(department_id)`,
];
for (const stmt of PERFORMANCE_INDEXES) {
  try { raw.exec(stmt); } catch (e) { throw e; }
}
// Existing rows on a carried-forward DB predate the `status` column and got
// NULL from the ALTER TABLE above (not the 'Approved' default, which only
// applies to rows inserted after the column exists) - backfill them so old
// items don't silently vanish from the "approved" Item Master view.
try { raw.exec(`UPDATE items SET status = 'Approved' WHERE status IS NULL`); } catch (e) {}
// Existing salary_advances predate installment_amount - without a backfill
// they'd compute a 0 monthly due and never actually get recovered.
// Default them to "recover the whole thing in one shot", same as the old
// hardcoded behavior these replace.
try { raw.exec(`UPDATE salary_advances SET installment_amount = amount WHERE installment_amount IS NULL OR installment_amount = 0`); } catch (e) {}
// Round 5: backfill legal_name/status for vendors created before these columns existed.
try { raw.exec(`UPDATE vendors SET legal_name = name WHERE legal_name IS NULL`); } catch (e) {}
try { raw.exec(`UPDATE vendors SET status = 'Active' WHERE status IS NULL`); } catch (e) {}
try { raw.exec(`UPDATE vendors SET country = 'India' WHERE country IS NULL`); } catch (e) {}
try { raw.exec(`UPDATE purchase_orders SET gst_rate = 18 WHERE gst_rate IS NULL`); } catch (e) {}
// Round 6: leads created before stage_changed_at existed - seed it from
// created_at so "days in stage" degrades to "days since created" for them
// instead of showing garbage.
try { raw.exec(`UPDATE leads SET stage_changed_at = created_at WHERE stage_changed_at IS NULL`); } catch (e) {}
// Round 20: clients created before client_code existed - assign each one a
// stable code derived from its own id, so every client ends up with one
// without a separate running counter to maintain.
try { raw.exec(`UPDATE clients SET client_code = 'CLI-' || printf('%06d', id) WHERE client_code IS NULL`); } catch (e) {}
// Round 21: every value already typed into an offer's Application/Type of
// System/Material of Construction becomes a valid dropdown option from day
// one - no existing offer's value becomes "invalid" once these go live.
for (const col of ['application', 'type_of_system', 'material_of_construction']) {
  try {
    raw.exec(`
      INSERT OR IGNORE INTO offer_field_options (field_name, value)
      SELECT DISTINCT '${col}', ${col} FROM offers WHERE ${col} IS NOT NULL AND TRIM(${col}) <> ''
    `);
  } catch (e) {}
}
// Admin-managed Unit list for Spares offer lines (2026-10-22), seeded with
// the same three presets the Purchase Order unit picker offers.
for (const [i, u] of ['Nos', 'KGS', 'Meters'].entries()) {
  try { raw.prepare(`INSERT OR IGNORE INTO offer_field_options (field_name, value, sort_order) VALUES ('unit', ?, ?)`).run(u, i); } catch (e) {}
}

for (const [i, v] of ['Conveyor Spares', 'Bagging Machine Spares', 'Stitching Machine Spares'].entries()) {
  try { raw.prepare(`INSERT OR IGNORE INTO offer_field_options (field_name, value, sort_order) VALUES ('spares_machine_type', ?, ?)`).run(v, i); } catch (e) {}
}

// Round 24: every pre-existing single-item purchase_requests row becomes its
// PR's first (and only) line in purchase_request_items, so nothing already
// raised loses its item/quantity/value once PRs read from the child table.
// Guarded by NOT EXISTS so this is safe to re-run on an already-migrated DB.
try {
  raw.exec(`
    INSERT INTO purchase_request_items (purchase_request_id, item_id, item_text, quantity, estimated_value, sort_order)
    SELECT pr.id, pr.item_id, pr.item_text, pr.quantity, pr.estimated_value, 0
    FROM purchase_requests pr
    WHERE NOT EXISTS (SELECT 1 FROM purchase_request_items pri WHERE pri.purchase_request_id = pr.id)
  `);
} catch (e) {}

// Backfill `sequence` for any job cards created before that column existed,
// using their insertion order (id) within each project as the sequence -
// this preserves each project's original pipeline order exactly.
raw.exec(`
  UPDATE job_cards SET sequence = (
    SELECT COUNT(*) FROM job_cards jc2 WHERE jc2.project_id = job_cards.project_id AND jc2.id <= job_cards.id
  ) WHERE sequence IS NULL
`);

// Nest pre-existing Manufacturing sub-process cards (created back when they
// were flat siblings in the top-level pipeline) under their project's
// Manufacturing job card, so older projects pick up the new two-level
// Targets-sheet / department-HOD-workbench planning model automatically.
{
  const SUB_STAGE_NAMES = ['Fitting', 'Tacking', 'Welding', 'BuffingSandblast', 'Painting'];
  const projects = raw.prepare(`
    SELECT DISTINCT project_id FROM job_cards
    WHERE stage IN (${SUB_STAGE_NAMES.map(() => '?').join(',')}) AND parent_job_card_id IS NULL
  `).all(...SUB_STAGE_NAMES);
  for (const { project_id } of projects) {
    const parent = raw.prepare(`SELECT id FROM job_cards WHERE project_id = ? AND stage = 'Manufacturing'`).get(project_id);
    if (!parent) continue;
    const children = raw.prepare(`
      SELECT id FROM job_cards WHERE project_id = ? AND stage IN (${SUB_STAGE_NAMES.map(() => '?').join(',')}) AND parent_job_card_id IS NULL
      ORDER BY sequence, id
    `).all(project_id, ...SUB_STAGE_NAMES);
    children.forEach((c, i) => {
      raw.prepare(`UPDATE job_cards SET parent_job_card_id = ?, sequence = ? WHERE id = ?`).run(parent.id, i + 1, c.id);
    });
    // renumber the remaining top-level cards for this project contiguously
    const topLevel = raw.prepare(`
      SELECT id FROM job_cards WHERE project_id = ? AND parent_job_card_id IS NULL ORDER BY sequence, id
    `).all(project_id);
    topLevel.forEach((c, i) => {
      raw.prepare(`UPDATE job_cards SET sequence = ? WHERE id = ?`).run(i + 1, c.id);
    });
  }
}

// Round 40: offer_options.manage (Section Title library images/descriptions,
// dropdown field options) used to be granted to Sales, letting a non-admin
// edit master template controls - db/seed.js only runs on a brand-new
// database, so a carried-forward DB needs this explicit one-time revoke to
// actually lose the grant. Deleting an already-absent row is a harmless
// no-op, so this is safe to run on every boot.
try {
  raw.exec(`
    DELETE FROM role_permissions WHERE role_id = (SELECT id FROM roles WHERE name = 'Sales')
      AND permission_id = (SELECT id FROM permissions WHERE code = 'offer_options.manage')
  `);
} catch (e) {}

// Operating Expenses category list default values - self-contained (no
// role/permission dependency, unlike the Foreign Payments bootstrap below),
// so this is safe to seed directly here on every boot. INSERT OR IGNORE
// against the UNIQUE(name) means an Admin's own additions/renames/removals
// afterwards are never stomped on a later boot.
try {
  const insertOeCat = raw.prepare(`INSERT OR IGNORE INTO operating_expense_categories (name, sort_order) VALUES (?, ?)`);
  [
    'Conv & Maint', 'Courier & Freight', 'Construction Work', 'Crane Charges', 'Daily Labour / Wages',
    'Diesel', 'Loan & Advance', 'Mask & Sanitisation', 'Misc Exp. (Non-Regular)', 'Mobile Exp',
    'Consumable Items', 'Office Exp.', 'Printing & Stationery', 'Repair & Maintenance', 'Stamping Charges',
    'Sweeper', 'Tour Exp', 'Water Tank', 'Weighing Exp', "Worker's Welfare",
    // Folded in from the Monthly Expense Tracker's "Fixed & Overhead
    // Expenses" section (Round: Expense Tracker consolidation) - same 25
    // names db/seed.js originally seeded as expense_tracker_categories'
    // kind='Fixed' rows, now living in this one unified list instead.
    'Salary (VE) - Axis', 'Salary (VE) - Cash', 'OT (VE)', 'Salary - Others', 'PF (VE)', 'ESIC (VE)',
    'Electricity - Plot 222', 'Electricity - Plot 221', 'Electricity - Plot 219', 'Electricity - Plot 217',
    'Electricity - Plot 123-124', 'Electricity - Plot 213', 'Electricity - Plot 23', 'Misc Basket Exp.',
    'Mediclaim & Other Policies', 'Holi', 'Diwali', 'Sri Vishwakarma Pooja', 'New Year', 'LTA',
    'Miryalguda Office', 'Karimnagar Office', 'Factory Anniversary', 'Rent - Plot 218', 'Rent - Plot 219',
    'Sand Blasting',
  ].forEach((name, i) => insertOeCat.run(name, i));
} catch (e) { console.error('[db] Operating Expense categories seed failed:', e.message); }

// One-time historical migration: every existing Monthly Expense Tracker
// entry becomes a real Operating Expense transaction, so Operating
// Expenses becomes the single continuous record (old + new) once the
// Expense Tracker pages are retired - see the settings flag guard below,
// which makes this run exactly once ever, regardless of how many times
// the server boots afterward. Never touches/deletes the source tables
// (expense_tracker_entries/_categories) - they stay exactly as they were,
// just no longer written to going forward.
try {
  const MIGRATION_FLAG = 'expense_tracker_migrated_to_operating_expenses';
  const alreadyMigrated = raw.prepare(`SELECT value FROM settings WHERE key = ?`).get(MIGRATION_FLAG);
  if (!alreadyMigrated) {
    const entries = raw.prepare(`
      SELECT e.entry_date, e.amount, e.notes, e.created_by, c.name as category_name
      FROM expense_tracker_entries e JOIN expense_tracker_categories c ON c.id = e.category_id
    `).all();
    const insertOe = raw.prepare(`
      INSERT INTO operating_expenses (expense_date, category, description, amount, paid_via, created_by)
      VALUES (?, ?, ?, ?, 'Bank', ?)
    `);
    entries.forEach(e => {
      const description = e.notes ? `${e.notes} (Migrated from Monthly Expense Tracker)` : 'Migrated from Monthly Expense Tracker';
      insertOe.run(e.entry_date, e.category_name, description, e.amount, e.created_by);
    });
    raw.prepare(`INSERT INTO settings (key, value) VALUES (?, 'true') ON CONFLICT(key) DO UPDATE SET value = 'true'`).run(MIGRATION_FLAG);
    if (entries.length) console.log(`[db] Migrated ${entries.length} Monthly Expense Tracker entries into Operating Expenses.`);
  }
} catch (e) { console.error('[db] Expense Tracker -> Operating Expenses migration failed:', e.message); }

// Sales order Standard/Spares type (2026-11-29): now a stored, editable column. One-time backfill from the old derived rule (a linked
// Spares offer) so no existing order changes label; settings-flag guarded so it never overwrites a later manual edit.
try {
  const FLAG = 'sales_order_type_backfilled';
  if (!raw.prepare(`SELECT value FROM settings WHERE key = ?`).get(FLAG)) {
    raw.prepare(`UPDATE sales_orders SET order_type = 'Spares' WHERE EXISTS (SELECT 1 FROM offers o WHERE o.sales_order_id = sales_orders.id AND o.offer_format = 'Spares')`).run();
    raw.prepare(`INSERT INTO settings (key, value) VALUES (?, 'true') ON CONFLICT(key) DO UPDATE SET value = 'true'`).run(FLAG);
  }
} catch (e) { console.error('[db] Sales order type backfill failed:', e.message); }

// Proforma Payment Terms are now stored on the proforma. One-time copy of each order's CURRENT terms onto existing proformas
// (earlier wording was never saved); flag-guarded so a deliberately blank value is never refilled.
try {
  const FLAG = 'proforma_payment_terms_backfilled';
  if (!raw.prepare(`SELECT value FROM settings WHERE key = ?`).get(FLAG)) {
    raw.prepare(`UPDATE proforma_invoices SET payment_terms = (SELECT so.payment_terms FROM sales_orders so WHERE so.id = proforma_invoices.sales_order_id) WHERE payment_terms IS NULL`).run();
    raw.prepare(`INSERT INTO settings (key, value) VALUES (?, 'true') ON CONFLICT(key) DO UPDATE SET value = 'true'`).run(FLAG);
  }
} catch (e) { console.error('[db] Proforma payment terms backfill failed:', e.message); }

// Sales order own-content backfill (2026-11-30): copy each confirmed offer's content onto its order once, so outputs can read the order's
// editable copy. Flag-guarded so it never overwrites a later in-place edit; one transaction.
try {
  const FLAG = 'sales_order_content_backfilled';
  if (!raw.prepare(`SELECT value FROM settings WHERE key = ?`).get(FLAG)) {
    const { copyOfferContentToOrder } = require('../lib/soContent');
    raw.exec('BEGIN');
    try {
      for (const r of raw.prepare('SELECT o.id AS offer_id, o.sales_order_id FROM offers o JOIN sales_orders so ON so.id = o.sales_order_id WHERE o.sales_order_id IS NOT NULL').all()) {
        copyOfferContentToOrder(raw, r.offer_id, r.sales_order_id);
      }
      raw.prepare(`INSERT INTO settings (key, value) VALUES (?, 'true') ON CONFLICT(key) DO UPDATE SET value = 'true'`).run(FLAG);
      raw.exec('COMMIT');
    } catch (e) { raw.exec('ROLLBACK'); throw e; }
  }
} catch (e) { console.error('[db] Sales order content backfill failed:', e.message); }

// One-time: reports replaced by an earlier reopen are superseded, and requests whose report still awaits review move to PendingSignOff.
try {
  if (!raw.prepare(`SELECT 1 FROM settings WHERE key = 'service_signoff_upgraded'`).get()) {
    raw.exec(`UPDATE service_reports SET superseded = 1 WHERE EXISTS (SELECT 1 FROM service_request_reopenings o
      WHERE o.sr_id = service_reports.service_request_id AND o.reopened_at >= service_reports.updated_at)`);
    raw.exec(`UPDATE service_requests SET status = 'PendingSignOff' WHERE status = 'Resolved' AND EXISTS (SELECT 1 FROM service_reports r
      WHERE r.service_request_id = service_requests.id AND r.status = 'Reconciliation' AND r.superseded = 0)`);
    raw.prepare(`INSERT INTO settings (key, value) VALUES ('service_signoff_upgraded', 'true')`).run();
  }
} catch (e) { console.error('[db] Service sign-off upgrade failed:', e.message); }

// ABG / PBG reminders only look at proformas and dispatch approvals from the first boot with this feature onwards.
try {
  raw.prepare(`INSERT OR IGNORE INTO settings (key, value) VALUES ('so_bg_due_since', json_quote(datetime('now','localtime')))`).run();
} catch (e) { console.error('[db] ABG / PBG go-live stamp failed:', e.message); }

// Bank Guarantee one-time upgrade: copy the customer PO onto existing SO BGs, and stamp already dismissed / sent reminders with the
// BG date they were closed against so the scan does not raise them again. Flag-guarded so a later blank stays blank.
try {
  const FLAG = 'bg_po_and_closed_date_backfilled';
  if (!raw.prepare(`SELECT value FROM settings WHERE key = ?`).get(FLAG)) {
    raw.prepare(`UPDATE bank_guarantees SET
      customer_po_no = COALESCE(NULLIF(customer_po_no, ''), (SELECT so.po_number FROM sales_orders so WHERE so.id = bank_guarantees.order_id)),
      customer_po_date = COALESCE(NULLIF(customer_po_date, ''), (SELECT so.po_date FROM sales_orders so WHERE so.id = bank_guarantees.order_id))
      WHERE order_type = 'SO'`).run();
    raw.prepare(`UPDATE bg_reminder_log SET closed_for_date = (SELECT CASE WHEN bg_reminder_log.trigger_reason = 'ClaimExpiryApproaching' THEN bg.claim_expiry ELSE bg.validity_expiry END
      FROM bank_guarantees bg WHERE bg.id = bg_reminder_log.bg_id) WHERE status IN ('Dismissed', 'EmailSent') AND closed_for_date IS NULL`).run();
    raw.prepare(`INSERT INTO settings (key, value) VALUES (?, 'true') ON CONFLICT(key) DO UPDATE SET value = 'true'`).run(FLAG);
  }
} catch (e) { console.error('[db] Bank Guarantee backfill failed:', e.message); }

// Expense Voucher approval chain: one-time change from Accounts (any amount)
// -> Admin (>=Rs 25,000) to Management -> Accounts, both unconditional
// (2026-10-12, requested directly by the owner). This is a ONE-TIME data
// migration, not a boot-time bootstrap - the chain's two steps already
// exist (seeded long ago), and an Admin can retune them afterward from the
// Approval Matrix page, so this must never re-run and silently stomp a
// later admin customization. Guarded by the same settings-flag pattern as
// the Expense Tracker migration just above, so it fires exactly once ever,
// however many times the server boots afterward.
try {
  const EV_CHAIN_MIGRATION_FLAG = 'expense_voucher_chain_management_accounts_v1';
  const alreadyMigrated = raw.prepare(`SELECT value FROM settings WHERE key = ?`).get(EV_CHAIN_MIGRATION_FLAG);
  if (!alreadyMigrated) {
    const chainRow = raw.prepare(`SELECT id FROM approval_chains WHERE name = 'ExpenseVoucher'`).get();
    const managementRoleId = raw.prepare(`SELECT id FROM roles WHERE name = 'Management'`).get()?.id;
    const accountsRoleId = raw.prepare(`SELECT id FROM roles WHERE name = 'Accounts'`).get()?.id;
    if (chainRow && managementRoleId && accountsRoleId) {
      const updateStep = raw.prepare(`
        UPDATE approval_chain_steps SET approver_role_id = ?, min_amount = 0, requires_supervisor = 0
        WHERE chain_id = ? AND step_order = ?
      `);
      updateStep.run(managementRoleId, chainRow.id, 1);
      updateStep.run(accountsRoleId, chainRow.id, 2);
      console.log('[db] Expense Voucher approval chain updated: Management -> Accounts.');
    }
    raw.prepare(`INSERT INTO settings (key, value) VALUES (?, 'true') ON CONFLICT(key) DO UPDATE SET value = 'true'`).run(EV_CHAIN_MIGRATION_FLAG);
  }
} catch (e) { console.error('[db] Expense Voucher approval chain migration failed:', e.message); }

// Expense Voucher's Accounts step (2026-11-05) - reported directly by the
// owner: a plain Account Executive (role Accounts, not the department's own
// supervisor) was both acting on and getting notified about vouchers that
// should only ever reach the Accounts HOD/supervisor. The step above left
// requires_supervisor=0 on the Accounts step, so any active Accounts-role
// user qualified in both canAct()'s own role_id match and
// notifyNewPendingStep()'s recipient query - not a notification bug, a
// chain-configuration one. One-time migration, same settings-flag-guarded
// shape as the migration above, so it fires exactly once and never stomps a
// later Admin customization via the Approval Matrix page. The Management
// step (step 1) is deliberately left at requires_supervisor=0, per the
// owner's own confirmed answer - only Accounts is tightened here.
try {
  const EV_ACCOUNTS_SUPERVISOR_FLAG = 'expense_voucher_accounts_step_supervisor_only_v1';
  const alreadyMigrated = raw.prepare(`SELECT value FROM settings WHERE key = ?`).get(EV_ACCOUNTS_SUPERVISOR_FLAG);
  if (!alreadyMigrated) {
    const chainRow = raw.prepare(`SELECT id FROM approval_chains WHERE name = 'ExpenseVoucher'`).get();
    if (chainRow) {
      raw.prepare(`UPDATE approval_chain_steps SET requires_supervisor = 1 WHERE chain_id = ? AND step_order = 2`).run(chainRow.id);
      console.log('[db] Expense Voucher approval chain: Accounts step restricted to supervisor/HOD only.');
    }
    raw.prepare(`INSERT INTO settings (key, value) VALUES (?, 'true') ON CONFLICT(key) DO UPDATE SET value = 'true'`).run(EV_ACCOUNTS_SUPERVISOR_FLAG);
  }
} catch (e) { console.error('[db] Expense Voucher Accounts-supervisor migration failed:', e.message); }

// Server timezone switched from UTC to IST (Asia/Kolkata) (2026-11-20),
// requested directly by the owner - the server had no TZ set at all, so
// every stored CURRENT_TIMESTAMP default (and every hand-written
// new Date().toISOString() timestamp) was written in UTC wall-clock time,
// not IST. This one-time migration shifts every already-stored
// datetime-WITH-TIME value by the fixed UTC->IST offset (+5 hours 30
// minutes) - both SQLite's own space-separated 'YYYY-MM-DD HH:MM:SS'
// format, and the handful of hand-written 'YYYY-MM-DDTHH:MM:SS[.sss]Z' ISO
// timestamps a few routes used - normalizing the ISO ones onto the same
// space-separated format everything else already uses, so the whole
// database settles on one consistent IST wall-clock convention. Skipped
// entirely on a brand-new database (isNew) - there's nothing to shift yet
// (seed.js hasn't run), and running it there would be pure wasted work, not
// a correctness risk either way since a fresh table has zero rows.
//
// Deliberately generic (introspects every real table/column via PRAGMA at
// migration time, rather than a hand-maintained column list) - this
// codebase's own history (lib/pageCatalog.js falling behind NAV,
// lib/permissionCatalog.js missing real permission codes, the Sales Order
// delete route's original hand-maintained FK-blocker list) shows a
// hand-typed "every timestamp column in the app" list would go stale the
// moment a future feature adds one. A plain date-only value ('YYYY-MM-DD',
// from an <input type="date">) is left completely untouched by both GLOB
// patterns below (neither matches a bare 10-character date) - shifting a
// calendar date by a clock offset would silently inject a spurious
// time-of-day, and a date-only field carries no timezone ambiguity to
// begin with. Runs exactly once, guarded by the same settings-flag pattern
// as every other one-time migration in this file.
// SQLite's CURRENT_TIMESTAMP keyword default is ALWAYS computed in UTC,
// completely independent of the process's own TZ env var (confirmed
// directly - only datetime('now','localtime') reads the process timezone,
// which is why db/schema.sql's own column defaults were changed to that
// form). But editing schema.sql alone does nothing for a column on a table
// that ALREADY EXISTS on a deployed database - `CREATE TABLE IF NOT EXISTS`
// is a no-op against an existing table, and SQLite has no `ALTER TABLE
// ... ALTER COLUMN ... SET DEFAULT` at all - a column's default expression
// is baked into the table's own stored definition (sqlite_master.sql) at
// the moment the table was first created, and stays exactly what it was
// until the table itself is rebuilt. Left alone, every INSERT in the app
// that relies on this implicit default (the entire reason the default
// exists) would keep silently writing UTC on an already-existing database,
// forever, even after every other part of this fix landed.
//
// Rebuilds every such table using SQLite's own documented procedure for
// this exact situation (rename the old table out of the way, recreate it
// fresh under the real name, copy the data across, drop the old copy,
// restore whatever indexes/triggers were bound to it) - generically, by
// regex-replacing the single CURRENT_TIMESTAMP token directly in the
// table's own verbatim, already-stored CREATE TABLE text (not by
// reconstructing column definitions from PRAGMA table_info(), which would
// silently drop any inline UNIQUE/CHECK constraint PRAGMA table_info()
// doesn't report at all - confirmed 17 of these tables have one). This
// also means the single flag below genuinely has two jobs: fix the
// schema's own stored defaults once, then fix the historical data once.
// `ALTER TABLE x RENAME TO y` doesn't just rename x - SQLite also walks
// every OTHER schema object and textually rewrites any reference to the
// OLD name it finds (confirmed the hard way, twice: a trigger bound to a
// completely different table but whose body names the renamed table, AND a
// completely unrelated table's own FK column referencing it, e.g. offers'
// `lead_id INTEGER REFERENCES leads(id)` silently became
// `REFERENCES "leads__ist_rebuild_tmp"(id)` the moment `leads` was renamed
// away - and since plenty of tables that are NOT even rebuild targets
// themselves still have an FK pointing at one that IS, e.g. clients'/items'
// own created_by -> users, that corruption would stick forever on every
// such table, not just the ones in this migration's own rebuild list).
// Avoided entirely by never renaming the REAL table name away in the first
// place: build the new structure under a disposable temp name, copy the
// data across, THEN drop the original (a plain DROP, not a rename, carries
// no such side effect), and only then rename the temp table INTO the real
// name - by which point nothing else in the database was ever touched.
// Must also drop every cross-referencing trigger (see the batch-level
// caller) before any of this, not just after - SQLite tries to validate a
// trigger's own table reference as part of the final rename step, and
// fails if that trigger is still live and its target doesn't exist at that
// exact instant (also confirmed the hard way).
function rebuildTableWithLocaltimeDefault(table, originalSql) {
  if (!originalSql || !originalSql.includes('CURRENT_TIMESTAMP')) return false;
  const tmp = `${table}__ist_rebuild_tmp`;
  const nameRe = new RegExp(`^(CREATE TABLE\\s+(?:IF NOT EXISTS\\s+)?)(["\`]?)${table}\\2`, 'i');
  if (!nameRe.test(originalSql)) { console.error(`[db] Timezone migration: could not locate ${table}'s own name in its captured CREATE TABLE text - skipped.`); return false; }
  const tmpCreateSql = originalSql.replace(nameRe, `$1$2${tmp}$2`).replace(/CURRENT_TIMESTAMP/g, "(datetime('now','localtime'))");
  const indexDeps = raw.prepare(`SELECT sql FROM sqlite_master WHERE tbl_name = ? AND type = 'index' AND sql IS NOT NULL`).all(table);
  const colList = raw.prepare(`PRAGMA table_info("${table}")`).all().map(c => `"${c.name}"`).join(', ');
  raw.exec(tmpCreateSql);
  raw.exec(`INSERT INTO "${tmp}" (${colList}) SELECT ${colList} FROM "${table}"`);
  raw.exec(`DROP TABLE "${table}"`);
  raw.exec(`ALTER TABLE "${tmp}" RENAME TO "${table}"`);
  for (const dep of indexDeps) {
    try { raw.exec(dep.sql); } catch (e) { console.error(`[db] Timezone migration: failed to recreate an index on ${table}:`, e.message); }
  }
  return true;
}

try {
  const TZ_MIGRATION_FLAG = 'timestamps_shifted_to_ist_v1';
  const alreadyMigrated = raw.prepare(`SELECT value FROM settings WHERE key = ?`).get(TZ_MIGRATION_FLAG);
  if (!isNew && !alreadyMigrated) {
    // Same FK-disable/rebuild/foreign_key_check/re-enable procedure
    // migrateOffersClientIdNullable() above already established for a
    // single table - applied here across every affected table in one
    // transaction, since many of them reference each other (e.g. most
    // tables' created_by/user_id FKs point at `users`, which is itself one
    // of the 44 tables being rebuilt).
    const rebuildRows = raw.prepare(`SELECT name, sql FROM sqlite_master WHERE type='table' AND sql LIKE '%CURRENT_TIMESTAMP%'`).all();
    const rebuildTargets = rebuildRows.map(r => r.name);
    // Captured ONCE, before any rename in the whole batch starts - every
    // table's own pristine original text, so a later table's rebuild never
    // has to (and never does) re-query sqlite_master mid-batch, where an
    // earlier sibling's rename could already have silently rewritten this
    // table's own FK references to it (see rebuildTableWithLocaltimeDefault's
    // own comment).
    const originalSqlByTable = new Map(rebuildRows.map(r => [r.name, r.sql]));
    if (rebuildTargets.length) {
      // Every trigger anywhere in the database whose own SQL text names one
      // of the tables about to be rebuilt - bound to it (tbl_name match) or
      // merely referencing it in a subquery - captured and dropped BEFORE
      // any rename happens, so the captured text still names the real
      // table, then recreated once every rebuild is done.
      const nameBoundary = n => new RegExp(`\\b${n}\\b`, 'i');
      const allTriggers = raw.prepare(`SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND sql IS NOT NULL`).all();
      const triggerDeps = allTriggers.filter(t => rebuildTargets.some(n => nameBoundary(n).test(t.sql)));
      raw.exec('PRAGMA foreign_keys = OFF');
      raw.exec('BEGIN');
      let committed = false;
      try {
        let rebuilt = 0;
        for (const t of triggerDeps) raw.exec(`DROP TRIGGER IF EXISTS "${t.name}"`);
        for (const table of rebuildTargets) { if (rebuildTableWithLocaltimeDefault(table, originalSqlByTable.get(table))) rebuilt++; }
        for (const t of triggerDeps) {
          try { raw.exec(t.sql); } catch (e) { console.error(`[db] Timezone migration: failed to recreate trigger ${t.name}:`, e.message); }
        }
        raw.exec('COMMIT');
        committed = true;
        const violations = raw.prepare('PRAGMA foreign_key_check').all();
        if (violations.length) throw new Error('foreign_key_check failed after timestamp-default rebuild: ' + JSON.stringify(violations));
        console.log(`[db] Timezone migration: rebuilt ${rebuilt} table(s) so their CURRENT_TIMESTAMP column defaults now compute in IST going forward.`);
      } finally {
        // Only roll back if the transaction never actually committed - a
        // violation caught AFTER a successful COMMIT has nothing left to
        // roll back (and attempting one would itself error, since no
        // transaction would be open at that point).
        if (!committed) { try { raw.exec('ROLLBACK'); } catch (e) { /* nothing to roll back */ } }
        raw.exec('PRAGMA foreign_keys = ON');
      }
    }
    const tables = raw.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`).all();
    let shifted = 0;
    for (const { name: table } of tables) {
      let cols;
      try { cols = raw.prepare(`PRAGMA table_info("${table}")`).all(); } catch (e) { continue; }
      for (const col of cols) {
        const c = col.name;
        try {
          const r1 = raw.prepare(`
            UPDATE "${table}" SET "${c}" = strftime('%Y-%m-%d %H:%M:%S', datetime("${c}", '+5 hours', '+30 minutes'))
            WHERE "${c}" GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9] [0-9][0-9]:[0-9][0-9]:[0-9][0-9]'
          `).run();
          shifted += r1.changes || 0;
        } catch (e) { /* column type mismatch or similar - skip */ }
        try {
          const r2 = raw.prepare(`
            UPDATE "${table}" SET "${c}" = strftime('%Y-%m-%d %H:%M:%S', datetime("${c}", '+5 hours', '+30 minutes'))
            WHERE "${c}" GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9]*Z'
          `).run();
          shifted += r2.changes || 0;
        } catch (e) { /* skip */ }
      }
    }
    console.log(`[db] Timezone migration: shifted ${shifted} stored timestamp value(s) from UTC to IST.`);
  }
  if (!alreadyMigrated) {
    raw.prepare(`INSERT INTO settings (key, value) VALUES (?, 'true') ON CONFLICT(key) DO UPDATE SET value = 'true'`).run(TZ_MIGRATION_FLAG);
  }
} catch (e) { console.error('[db] Timezone (UTC->IST) migration failed:', e.message); }

// Thin wrapper so the rest of the app can keep using the better-sqlite3-style
// db.prepare(sql).run/get/all(...) API, plus a db.transaction(fn) helper
// (node:sqlite's DatabaseSync has no built-in transaction wrapper).
// node:sqlite (unlike better-sqlite3) throws if a bound parameter is
// `undefined` instead of `null` - which happens whenever an optional field
// is omitted from a request body. Sanitize on every call so route code
// doesn't need to remember `|| null` everywhere.
function sanitize(args) {
  return args.map(a => (a === undefined ? null : a));
}

function wrapStatement(stmt) {
  return {
    run: (...args) => stmt.run(...sanitize(args)),
    get: (...args) => stmt.get(...sanitize(args)),
    all: (...args) => stmt.all(...sanitize(args)),
  };
}

const db = {
  raw, // for node:sqlite's online backup
  raw,
  prepare(sql) {
    return wrapStatement(raw.prepare(sql));
  },
  exec(sql) {
    return raw.exec(sql);
  },
  transaction(fn) {
    return (...args) => {
      raw.exec('BEGIN');
      try {
        const result = fn(...args);
        raw.exec('COMMIT');
        return result;
      } catch (e) {
        raw.exec('ROLLBACK');
        throw e;
      }
    };
  }
};

// Foreign Payments module: db/seed.js only runs on a brand-new database, so
// a carried-forward one needs this explicit bootstrap for the new permission
// code, its grant to Accounts (the role that already owns bg.manage/
// payment_receipt.manage/soa.manage - the same finance-ops role), and the
// 'ForeignPayment' approval chain (Accounts signs off any amount; above
// 500000 [INR-equivalent] Management also has to) - all guarded by
// INSERT OR IGNORE / ON CONFLICT so re-running this on every boot is safe,
// and an Admin can still retune the chain afterwards from the Approval
// Matrix page without this stomping their changes on the next boot.
// Must run AFTER db/seed.js on a brand-new database (roles/permissions don't
// exist yet at require('./db') time), so server.js calls this itself right
// after its own isNew-gated seed step, on every boot either way.
function bootstrapForeignPayments() {
  try {
    raw.exec(`INSERT OR IGNORE INTO permissions (code) VALUES ('foreign_payment.manage')`);
    raw.exec(`
      INSERT OR IGNORE INTO role_permissions (role_id, permission_id)
      SELECT (SELECT id FROM roles WHERE name = 'Accounts'), (SELECT id FROM permissions WHERE code = 'foreign_payment.manage')
    `);
    raw.exec(`INSERT OR IGNORE INTO approval_chains (name, description) VALUES ('ForeignPayment', 'Foreign advance remittance approval')`);
    const chainId = raw.prepare(`SELECT id FROM approval_chains WHERE name = 'ForeignPayment'`).get().id;
    const accountsRoleId = raw.prepare(`SELECT id FROM roles WHERE name = 'Accounts'`).get()?.id;
    const managementRoleId = raw.prepare(`SELECT id FROM roles WHERE name = 'Management'`).get()?.id;
    const upsertFpStep = raw.prepare(`
      INSERT INTO approval_chain_steps (chain_id, step_order, approver_role_id, min_amount, requires_supervisor)
      VALUES (?, ?, ?, ?, 0)
      ON CONFLICT(chain_id, step_order) DO NOTHING
    `);
    if (accountsRoleId) upsertFpStep.run(chainId, 1, accountsRoleId, 0);
    if (managementRoleId) upsertFpStep.run(chainId, 2, managementRoleId, 500000);
  } catch (e) { console.error('[db] Foreign Payments bootstrap failed:', e.message); }
}

// Defensive re-grant: 'Accounts' owning 'bg.manage' has been in db/seed.js
// since this repo's very first commit, so a database seeded from this
// codebase already has the role_permissions row - but a database migrated
// in from an older/external system (this app's own README/prior work
// describes bulk-migrated legacy Bank Guarantee records) may have had its
// Accounts role and permission rows created some other way, without this
// specific grant ever being applied. Cheap and idempotent (INSERT OR
// IGNORE) to just re-assert it on every boot rather than rely on trusting
// how a given production database originally came to exist. Same ordering
// requirement as bootstrapForeignPayments() above: must run AFTER
// db/seed.js on a brand-new database, so server.js calls it right after
// its own isNew-gated seed step.
// stock.view_valuation (2026-11-30): who may see stock Unit Rate / Value. The code row is backfilled and granted to Accounts + Management
// exactly ONCE (settings flag) - unlike the re-grants above - so an Admin who revokes it on the Role Permissions screen is not overridden on the next boot.
function bootstrapStockValuationGrant() {
  try {
    raw.exec(`INSERT OR IGNORE INTO permissions (code) VALUES ('stock.view_valuation')`);
    if (raw.prepare(`SELECT value FROM settings WHERE key = 'stock_view_valuation_granted'`).get()) return;
    raw.exec(`
      INSERT OR IGNORE INTO role_permissions (role_id, permission_id)
      SELECT r.id, (SELECT id FROM permissions WHERE code = 'stock.view_valuation') FROM roles r WHERE r.name IN ('Accounts', 'Management')
    `);
    raw.prepare(`INSERT INTO settings (key, value) VALUES ('stock_view_valuation_granted', 'true') ON CONFLICT(key) DO UPDATE SET value = 'true'`).run();
  } catch (e) { console.error('[db] stock.view_valuation grant failed:', e.message); }
}

// project.create: manual "New Project" only. Granted once to ProjectManager (Admin bypasses), so a later revocation sticks.
function bootstrapProjectCreateGrant() {
  try {
    raw.exec(`INSERT OR IGNORE INTO permissions (code) VALUES ('project.create')`);
    if (raw.prepare(`SELECT value FROM settings WHERE key = 'project_create_granted'`).get()) return;
    raw.exec(`
      INSERT OR IGNORE INTO role_permissions (role_id, permission_id)
      SELECT r.id, (SELECT id FROM permissions WHERE code = 'project.create') FROM roles r WHERE r.name = 'ProjectManager'
    `);
    raw.prepare(`INSERT INTO settings (key, value) VALUES ('project_create_granted', 'true') ON CONFLICT(key) DO UPDATE SET value = 'true'`).run();
  } catch (e) { console.error('[db] project.create grant failed:', e.message); }
}

// so.view_amounts (2026-12-09): who may see / enter Sales Order money (rate, value, order value, BG amounts, pending value). Same flagged
// one-time grant as stock.view_valuation above, so Admin's later revocation on Role Permissions sticks.
function bootstrapSoViewAmountsGrant() {
  try {
    raw.exec(`INSERT OR IGNORE INTO permissions (code) VALUES ('so.view_amounts')`);
    if (raw.prepare(`SELECT value FROM settings WHERE key = 'so_view_amounts_granted'`).get()) return;
    raw.exec(`
      INSERT OR IGNORE INTO role_permissions (role_id, permission_id)
      SELECT r.id, (SELECT id FROM permissions WHERE code = 'so.view_amounts') FROM roles r WHERE r.name IN ('Accounts', 'Management')
    `);
    raw.prepare(`INSERT INTO settings (key, value) VALUES ('so_view_amounts_granted', 'true') ON CONFLICT(key) DO UPDATE SET value = 'true'`).run();
  } catch (e) { console.error('[db] so.view_amounts grant failed:', e.message); }
}

// Optional delegated reviewer for the Spares Library queue + duplicate cleanup; Admin always has it. No role is granted
// by default (Admin assigns it on Role Permissions), so this only makes sure the permission code row exists.
function bootstrapSparesLibraryReviewPermission() {
  try { raw.exec(`INSERT OR IGNORE INTO permissions (code) VALUES ('spares_library.review')`); }
  catch (e) { console.error('[db] spares_library.review permission failed:', e.message); }
}

function bootstrapBgManageGrant() {
  try {
    // 2026-10-08: on a database whose `permissions` table predates 'bg.manage'
    // (db/seed.js only ever creates permission codes once, on a brand-new DB),
    // the grant below's WHERE clause silently evaluated to false forever -
    // backfill the code row itself first, same as bootstrapForeignPayments().
    raw.exec(`INSERT OR IGNORE INTO permissions (code) VALUES ('bg.manage')`);
    raw.exec(`
      INSERT OR IGNORE INTO role_permissions (role_id, permission_id)
      SELECT (SELECT id FROM roles WHERE name = 'Accounts'), (SELECT id FROM permissions WHERE code = 'bg.manage')
      WHERE (SELECT id FROM roles WHERE name = 'Accounts') IS NOT NULL
        AND (SELECT id FROM permissions WHERE code = 'bg.manage') IS NOT NULL
    `);
  } catch (e) { console.error('[db] bg.manage grant backfill failed:', e.message); }
}

// Purchase Order approval gate: every PO now needs the Purchase department's
// own HOD to sign off (step 1, always required - there's no separate
// "Purchase HOD" role, just a Purchase-role user flagged is_supervisor=1,
// same model every other HOD check in this app already uses), then
// Management above a value threshold (step 2) that an Admin can retune any
// time from the Approval Matrix page - this bootstrap only ever sets the
// *default* (Rs 50,000, same default PurchaseRequest's own Management step
// already uses) and never overwrites it once the chain exists, same
// ON CONFLICT DO NOTHING guarantee bootstrapForeignPayments() relies on.
// Same ordering requirement as the bootstraps above: must run AFTER
// db/seed.js on a brand-new database, so server.js calls it right after its
// own isNew-gated seed step - and safe to re-run on every boot either way.
function bootstrapPurchaseOrderApproval() {
  try {
    raw.exec(`INSERT OR IGNORE INTO approval_chains (name, description) VALUES ('PurchaseOrder', 'Purchase order approval (Purchase HOD -> Management)')`);
    const chainId = raw.prepare(`SELECT id FROM approval_chains WHERE name = 'PurchaseOrder'`).get().id;
    const purchaseRoleId = raw.prepare(`SELECT id FROM roles WHERE name = 'Purchase'`).get()?.id;
    const managementRoleId = raw.prepare(`SELECT id FROM roles WHERE name = 'Management'`).get()?.id;
    const upsertPoStep = raw.prepare(`
      INSERT INTO approval_chain_steps (chain_id, step_order, approver_role_id, min_amount, requires_supervisor)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(chain_id, step_order) DO NOTHING
    `);
    if (purchaseRoleId) upsertPoStep.run(chainId, 1, purchaseRoleId, 0, 1);
    if (managementRoleId) upsertPoStep.run(chainId, 2, managementRoleId, 50000, 0);
  } catch (e) { console.error('[db] Purchase Order approval bootstrap failed:', e.message); }
}

// Creator-vs-approver PR/PO edit gating (2026-10-07, routes/purchase.js's
// isPurchaseApprover()) lets Management keep editing a PO/PR once it's
// approved, but that check only runs INSIDE the route handlers - which sit
// behind requirePermission('purchase_order.manage')/('purchase_request.create',
// ...) at the router level. Management was never granted either permission
// (only the Purchase role was, in db/seed.js), so the route-level gate
// rejected Management before the new in-route logic could even run -
// the exact same "correct application-code check, unreachable because the
// route-level permission gate stands in front of it" bug already hit and
// fixed once for Accounts/bg.manage (bootstrapBgManageGrant()) and again for
// Management/sales_order.manage (bootstrapSalesFulfillmentApprovals()).
// Idempotent INSERT OR IGNORE, same pattern as both of those.
// Backfills the 'job_card.recall' permission code row itself (2026-10-16) -
// no default grant to any role, deliberately: Admin always bypasses
// requirePermission() checks, and the whole point of this permission is
// that Admin alone decides, later, whether to extend recall access to a
// department's own HOD via the Role Permissions screen - a boot-time
// bootstrap grant would re-apply on every restart and make that revocable
// choice impossible, same reasoning already documented on
// bootstrapBgManageGrant() above.
function bootstrapJobCardRecallPermission() {
  try {
    raw.exec(`INSERT OR IGNORE INTO permissions (code) VALUES ('job_card.recall')`);
  } catch (e) { console.error('[db] job_card.recall permission backfill failed:', e.message); }
}

// Backfills the project.plan_spares permission code (2026-11-14) - no
// default grant to any role, deliberately: Admin decides via the Role
// Permissions screen who gets it, same reasoning as job_card.recall above.
function bootstrapProjectPlanSparesPermission() {
  try {
    raw.exec(`INSERT OR IGNORE INTO permissions (code) VALUES ('project.plan_spares')`);
  } catch (e) { console.error('[db] project.plan_spares permission backfill failed:', e.message); }
}

function bootstrapPurchaseApproverGrants() {
  try {
    const managementRoleId = raw.prepare(`SELECT id FROM roles WHERE name = 'Management'`).get()?.id;
    if (!managementRoleId) return;
    raw.exec(`
      INSERT OR IGNORE INTO role_permissions (role_id, permission_id)
      SELECT ${managementRoleId}, id FROM permissions WHERE code IN ('purchase_order.manage', 'purchase_request.create')
    `);
  } catch (e) { console.error('[db] Purchase approver permission grant backfill failed:', e.message); }
}

// Full Data Export (routes/reports.js's GET /export/tables, /export/:table)
// was hardcoded requireRole('Admin') with no permission-code path at all -
// Management's own "admin module" access (User Access page visibility) had
// no effect on it, since page visibility and backend route gating are two
// separate mechanisms. Owner's explicit, narrowed ask (2026-10-28): open
// Full Data Export only to Management - not Backups, not Data Import, and
// not User Access/Role Permissions, all of which stay requireRole('Admin')
// exactly as before - and auto-grant it to Management now rather than just
// making it available for an Admin to tick on. Backfills the 'data.export'
// permission code row itself first (the bg.manage lesson - a grant without
// first inserting the code row silently no-ops forever on a database where
// the code wasn't seeded), then grants it. Idempotent INSERT OR IGNORE,
// same pattern as every other bootstrap grant in this file - safe on every
// boot, and still freely revocable afterward via the Role Permissions screen
// since the code is in lib/permissionCatalog.js's catalog.
function bootstrapDataExportGrant() {
  try {
    raw.exec(`INSERT OR IGNORE INTO permissions (code) VALUES ('data.export')`);
    raw.exec(`
      INSERT OR IGNORE INTO role_permissions (role_id, permission_id)
      SELECT (SELECT id FROM roles WHERE name = 'Management'), (SELECT id FROM permissions WHERE code = 'data.export')
      WHERE (SELECT id FROM roles WHERE name = 'Management') IS NOT NULL
        AND (SELECT id FROM permissions WHERE code = 'data.export') IS NOT NULL
    `);
  } catch (e) { console.error('[db] data.export permission grant backfill failed:', e.message); }
}

// Technician Tour Advance/Expense Ledger (2026-11-15) - reviewing a
// technician's daily travel/lodging/food claims, their Service Report
// Up/Down & Food figure, and issuing/settling the Tour Advance is an
// Accounts function, same reasoning as every other finance-review
// permission already defaulted to Accounts in this file - still freely
// revocable afterward via the Role Permissions screen since it's in the
// catalog, unlike a plain backfill-with-no-grant (job_card.recall,
// project.plan_spares) where Admin alone decides who gets it.
function bootstrapTourExpenseGrant() {
  try {
    raw.exec(`INSERT OR IGNORE INTO permissions (code) VALUES ('tour_expense.manage')`);
    raw.exec(`
      INSERT OR IGNORE INTO role_permissions (role_id, permission_id)
      SELECT (SELECT id FROM roles WHERE name = 'Accounts'), (SELECT id FROM permissions WHERE code = 'tour_expense.manage')
      WHERE (SELECT id FROM roles WHERE name = 'Accounts') IS NOT NULL
        AND (SELECT id FROM permissions WHERE code = 'tour_expense.manage') IS NOT NULL
    `);
  } catch (e) { console.error('[db] tour_expense.manage permission grant backfill failed:', e.message); }
}

// Accounts Payable: booking a Purchase Invoice (vendor bill) starts this
// chain immediately, same shape as ExpenseVoucher - step 1 is the Accounts
// department's own HOD (always required), step 2 is Management above a
// value threshold (default Rs 50,000, admin-editable from the Approval
// Matrix page, same as every other chain). Only once Approved can a payment
// actually be recorded against the invoice - this is how "payment needs
// sign-off" is enforced, without a second approval cycle per payment
// instalment. Same idempotent INSERT OR IGNORE / ON CONFLICT DO NOTHING
// guarantee as the other bootstraps - safe on every boot.
function bootstrapPurchaseInvoiceApproval() {
  try {
    raw.exec(`INSERT OR IGNORE INTO permissions (code) VALUES ('purchase_invoice.manage')`);
    raw.exec(`
      INSERT OR IGNORE INTO role_permissions (role_id, permission_id)
      SELECT (SELECT id FROM roles WHERE name = 'Accounts'), (SELECT id FROM permissions WHERE code = 'purchase_invoice.manage')
      WHERE (SELECT id FROM roles WHERE name = 'Accounts') IS NOT NULL
        AND (SELECT id FROM permissions WHERE code = 'purchase_invoice.manage') IS NOT NULL
    `);
    raw.exec(`INSERT OR IGNORE INTO approval_chains (name, description) VALUES ('PurchaseInvoice', 'Vendor bill payment approval (Accounts HOD -> Management)')`);
    const chainId = raw.prepare(`SELECT id FROM approval_chains WHERE name = 'PurchaseInvoice'`).get().id;
    const accountsRoleId = raw.prepare(`SELECT id FROM roles WHERE name = 'Accounts'`).get()?.id;
    const managementRoleId = raw.prepare(`SELECT id FROM roles WHERE name = 'Management'`).get()?.id;
    const upsertPiStep = raw.prepare(`
      INSERT INTO approval_chain_steps (chain_id, step_order, approver_role_id, min_amount, requires_supervisor)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(chain_id, step_order) DO NOTHING
    `);
    if (accountsRoleId) upsertPiStep.run(chainId, 1, accountsRoleId, 0, 1);
    if (managementRoleId) upsertPiStep.run(chainId, 2, managementRoleId, 50000, 0);
  } catch (e) { console.error('[db] Purchase Invoice approval bootstrap failed:', e.message); }
}

// Referral incentive payouts and annual salary hike cycles both route
// through the HR department's own HOD first (role 'HR' + requires_supervisor
// = 1, same is_supervisor-flag HOD model every other chain in this app uses)
// - HR already owns and builds both of these (same as how Accounts owns and
// books every Purchase Invoice), so "HOD" here means HR's HOD specifically,
// not each individual employee's own department HOD (this codebase's
// existing cross-department chains - ExpenseVoucher/Leave/PurchaseInvoice -
// all route to one fixed owning department's HOD, never to "whichever
// department the entity happens to belong to"; a per-raiser-department HOD
// step isn't something the generic engine supports, and would be a much
// larger change to lib/approvals.js's role-based canAct() for comparatively
// little benefit here). ReferralIncentive is a single step (a referral
// payout is a modest, routine amount) - SalaryHikeCycle adds a Management
// step after, unconditionally (min_amount 0, not value-gated like
// PurchaseOrder/PurchaseInvoice's step 2) since an annual compensation
// decision affects the whole org regardless of its total value. Same
// idempotent INSERT OR IGNORE / ON CONFLICT DO NOTHING guarantee as every
// other bootstrap here - safe on every boot, never overwrites an
// admin-retuned step once the chain exists.
function bootstrapHrCompensationApprovals() {
  try {
    const hrRoleId = raw.prepare(`SELECT id FROM roles WHERE name = 'HR'`).get()?.id;
    const managementRoleId = raw.prepare(`SELECT id FROM roles WHERE name = 'Management'`).get()?.id;
    const upsertStep = raw.prepare(`
      INSERT INTO approval_chain_steps (chain_id, step_order, approver_role_id, min_amount, requires_supervisor)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(chain_id, step_order) DO NOTHING
    `);

    raw.exec(`INSERT OR IGNORE INTO approval_chains (name, description) VALUES ('ReferralIncentive', 'Employee referral incentive payout approval (HR HOD)')`);
    const riChainId = raw.prepare(`SELECT id FROM approval_chains WHERE name = 'ReferralIncentive'`).get().id;
    if (hrRoleId) upsertStep.run(riChainId, 1, hrRoleId, 0, 1);

    raw.exec(`INSERT OR IGNORE INTO approval_chains (name, description) VALUES ('SalaryHikeCycle', 'Annual salary hike cycle approval (HR HOD -> Management)')`);
    const shChainId = raw.prepare(`SELECT id FROM approval_chains WHERE name = 'SalaryHikeCycle'`).get().id;
    if (hrRoleId) upsertStep.run(shChainId, 1, hrRoleId, 0, 1);
    if (managementRoleId) upsertStep.run(shChainId, 2, managementRoleId, 0, 0);
  } catch (e) { console.error('[db] HR compensation approval bootstrap failed:', e.message); }
}

// FG Dispatch and Sale Rejection MRN (Phases E/D, 2026-10). Dispatch is a
// two-step chain, Accounts then Management, BOTH always required
// (min_amount 0 - goods physically leaving the building isn't a
// value-threshold policy the way PO/PI's step 2 is). The hard block for an
// unpaid Pre-Dispatch proforma invoice lives in routes/sales.js's dispatch
// creation route itself, not in this chain - by the time a dispatch reaches
// this approval, payment is either already confirmed or was explicitly
// overridden by Management, so these two steps are a normal "does this
// shipment look right" sign-off, not a second payment check.
// SaleRejectionMRN is a single step, the Sales department's own HOD - the
// rejection record itself isn't a financial release event (unlike its two
// optional follow-ups, Credit Note / FOC Replacement, which ride their own
// existing gates - see db/index.js's sales_credit_notes/foc_requests
// comments). Same idempotent bootstrap guarantee as every chain above.
function bootstrapSalesFulfillmentApprovals() {
  try {
    const accountsRoleId = raw.prepare(`SELECT id FROM roles WHERE name = 'Accounts'`).get()?.id;
    const managementRoleId = raw.prepare(`SELECT id FROM roles WHERE name = 'Management'`).get()?.id;
    const salesRoleId = raw.prepare(`SELECT id FROM roles WHERE name = 'Sales'`).get()?.id;
    // Management needs to actually be able to raise a dispatch to exercise
    // the owner-confirmed "unpaid Pre-Dispatch proforma override" on
    // POST /sales/dispatches - that route is gated by sales_order.manage
    // like every other Sales Order route, and Management doesn't carry it
    // by default (same gap bootstrapBgManageGrant() fixed for Accounts/
    // bg.manage). Idempotent, same as every grant in this app.
    if (managementRoleId) {
      raw.exec(`
        INSERT OR IGNORE INTO role_permissions (role_id, permission_id)
        SELECT ${managementRoleId}, id FROM permissions WHERE code = 'sales_order.manage'
      `);
    }
    const upsertStep = raw.prepare(`
      INSERT INTO approval_chain_steps (chain_id, step_order, approver_role_id, min_amount, requires_supervisor)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(chain_id, step_order) DO NOTHING
    `);

    raw.exec(`INSERT OR IGNORE INTO approval_chains (name, description) VALUES ('FgDispatch', 'Finished goods dispatch approval (Accounts -> Management)')`);
    const fgChainId = raw.prepare(`SELECT id FROM approval_chains WHERE name = 'FgDispatch'`).get().id;
    if (accountsRoleId) upsertStep.run(fgChainId, 1, accountsRoleId, 0, 1);
    if (managementRoleId) upsertStep.run(fgChainId, 2, managementRoleId, 0, 0);

    raw.exec(`INSERT OR IGNORE INTO approval_chains (name, description) VALUES ('SaleRejectionMRN', 'Customer goods rejection/return approval (Sales HOD)')`);
    const mrnChainId = raw.prepare(`SELECT id FROM approval_chains WHERE name = 'SaleRejectionMRN'`).get().id;
    if (salesRoleId) upsertStep.run(mrnChainId, 1, salesRoleId, 0, 1);
  } catch (e) { console.error('[db] Sales fulfillment approval bootstrap failed:', e.message); }
}

// Inbound-email Service Requests (2026-10-11) - single step, the Service
// department's own HOD/Supervisor (role 'Service' + requires_supervisor),
// same shape as SaleRejectionMRN above. A manually-logged SR (POST
// /service) is untouched by this - only an SR auto-created from an inbound
// email (lib/inboundMail.js's autoCreateServiceRequest()) starts this
// chain.
function bootstrapServiceRequestApproval() {
  try {
    const serviceRoleId = raw.prepare(`SELECT id FROM roles WHERE name = 'Service'`).get()?.id;
    const upsertStep = raw.prepare(`
      INSERT INTO approval_chain_steps (chain_id, step_order, approver_role_id, min_amount, requires_supervisor)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(chain_id, step_order) DO NOTHING
    `);
    raw.exec(`INSERT OR IGNORE INTO approval_chains (name, description) VALUES ('ServiceRequest', 'Inbound-email service request approval (Service HOD/Supervisor)')`);
    const chainId = raw.prepare(`SELECT id FROM approval_chains WHERE name = 'ServiceRequest'`).get().id;
    if (serviceRoleId) upsertStep.run(chainId, 1, serviceRoleId, 0, 1);
  } catch (e) { console.error('[db] Service request approval bootstrap failed:', e.message); }
}

// GRN reconciliation (2026-10-13) - single step, the Store department's own
// HOD/Supervisor (role 'Store' + requires_supervisor), same shape as
// ServiceRequest/SaleRejectionMRN above. Every PO-line receipt starts this
// chain (see routes/purchase.js's POST /store/receive) - min_amount=0 so
// it's always required regardless of the line's value, matching the
// "always goes to Store HOD" ask rather than a value-gated step.
function bootstrapGrnReconciliationApproval() {
  try {
    const storeRoleId = raw.prepare(`SELECT id FROM roles WHERE name = 'Store'`).get()?.id;
    const upsertStep = raw.prepare(`
      INSERT INTO approval_chain_steps (chain_id, step_order, approver_role_id, min_amount, requires_supervisor)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(chain_id, step_order) DO NOTHING
    `);
    raw.exec(`INSERT OR IGNORE INTO approval_chains (name, description) VALUES ('GrnReconciliation', 'Store & Inventory HOD review - PO vs vendor invoice reconciliation at receiving')`);
    const chainId = raw.prepare(`SELECT id FROM approval_chains WHERE name = 'GrnReconciliation'`).get().id;
    if (storeRoleId) upsertStep.run(chainId, 1, storeRoleId, 0, 1);
  } catch (e) { console.error('[db] GRN reconciliation approval bootstrap failed:', e.message); }
}

// To-Do completion -> Management review (2026-10-14) - marking a To-Do
// Completed now routes through this single-step chain instead of writing
// Completed directly; same "always goes straight to Management, no value
// threshold" shape as FgDispatch's/SalaryHikeCycle's own Management step.
function bootstrapTodoCompletionApproval() {
  try {
    const mgmtRoleId = raw.prepare(`SELECT id FROM roles WHERE name = 'Management'`).get()?.id;
    const upsertStep = raw.prepare(`
      INSERT INTO approval_chain_steps (chain_id, step_order, approver_role_id, min_amount, requires_supervisor)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(chain_id, step_order) DO NOTHING
    `);
    raw.exec(`INSERT OR IGNORE INTO approval_chains (name, description) VALUES ('TodoCompletion', 'Management review before a To-Do is marked Completed')`);
    const chainId = raw.prepare(`SELECT id FROM approval_chains WHERE name = 'TodoCompletion'`).get().id;
    if (mgmtRoleId) upsertStep.run(chainId, 1, mgmtRoleId, 0, 0);
  } catch (e) { console.error('[db] To-Do completion approval bootstrap failed:', e.message); }
}

// One-time (but safe to re-run every boot) data repair: PUT /employees/:id
// used to write `monthly_salary`/`referral_incentive_amount` straight
// through from the request body without the same `|| 0` fallback
// POST /employees already applied, so saving the Edit Employee form with
// either field left blank (e.g. opening Edit on a row whose value was NULL,
// which a `type="number"` input renders as empty) sent an empty string -
// not a well-formed numeric literal, so SQLite's REAL-affinity conversion
// left it stored as literal TEXT ''. A single such row then poisoned any
// JS `reduce((s, v) => s + v, 0)` over the column (e.g. the Salary Report's
// department totals - `number + '' ` silently becomes string concatenation,
// not addition, visible in the UI as an absurd digit-string total).
// Both write sites are now fixed to never write that, but any row already
// corrupted on an existing database needs fixing too - `typeof(col) = 'text'`
// only ever matches a non-numeric value like this (a real number stored in
// a REAL-affinity column always reads back as 'integer'/'real'), so this
// can't touch a legitimate figure. Reset to 0, the same fallback the write
// paths themselves use for "no value given".
function repairCorruptedEmployeeNumericFields() {
  try {
    raw.exec(`UPDATE employees SET monthly_salary = 0 WHERE typeof(monthly_salary) IN ('text', 'blob')`);
    raw.exec(`UPDATE employees SET referral_incentive_amount = 0 WHERE typeof(referral_incentive_amount) IN ('text', 'blob')`);
    // legacy single `address` becomes the Permanent Address where none is set yet (idempotent)
    raw.exec(`UPDATE employees SET permanent_address = address WHERE permanent_address IS NULL AND address IS NOT NULL AND address <> ''`);
  } catch (e) { console.error('[db] employee numeric-field repair failed:', e.message); }
}

// Creates the vendor-portal link for one (RFQ, vendor). Returns the RAW token
// (put it in the emailed link) - only its SHA-256 hash is stored, so a DB
// leak yields no usable links. expiresAt defaults to 14 days out.
function issueRfqToken(rfqId, vendorId, expiresAt) {
  const crypto = require('crypto');
  const token = crypto.randomBytes(32).toString('hex');
  const hash = crypto.createHash('sha256').update(token).digest('hex');
  // Explicit override wins; otherwise Purchase Settings' rfq_default_expiry_days (14 if missing/invalid).
  // Lazy require: lib/settings depends on this module.
  let days = Number(require('../lib/settings').getPurchaseSettings().rfq_default_expiry_days);
  if (!(days >= 1 && days <= 365)) days = 14;
  const d = expiresAt ? new Date(expiresAt) : new Date(Date.now() + Math.round(days) * 86400000);
  if (isNaN(d)) throw new Error('Invalid expiresAt');
  const exp = require('../lib/dateUtil').localDateTimeStr(d); // same format as SQLite datetime('now')
  db.prepare('INSERT INTO rfq_tokens (rfq_request_id, vendor_id, token_hash, expires_at) VALUES (?,?,?,?)')
    .run(rfqId, vendorId, hash, exp);
  return token;
}

// Sales Return (2026-11-16) - single step, the Store department's own
// HOD/Supervisor (role 'Store' + requires_supervisor), same shape as
// GrnReconciliation above - confirms physical receipt before a 'Good' line
// is credited to real stock. min_amount=0 so it's always required
// regardless of value.
function bootstrapSalesReturnApproval() {
  try {
    const storeRoleId = raw.prepare(`SELECT id FROM roles WHERE name = 'Store'`).get()?.id;
    const upsertStep = raw.prepare(`
      INSERT INTO approval_chain_steps (chain_id, step_order, approver_role_id, min_amount, requires_supervisor)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(chain_id, step_order) DO NOTHING
    `);
    raw.exec(`INSERT OR IGNORE INTO approval_chains (name, description) VALUES ('SalesReturn', 'Store & Inventory HOD confirms physical receipt of goods returned by a customer')`);
    const chainId = raw.prepare(`SELECT id FROM approval_chains WHERE name = 'SalesReturn'`).get().id;
    if (storeRoleId) upsertStep.run(chainId, 1, storeRoleId, 0, 1);
  } catch (e) { console.error('[db] Sales Return approval bootstrap failed:', e.message); }
  // Flagged one-time grant, so Admin's later revocation on Role Permissions sticks.
  try {
    raw.exec(`INSERT OR IGNORE INTO permissions (code) VALUES ('sales_return.manage')`);
    if (raw.prepare(`SELECT value FROM settings WHERE key = 'sales_return_manage_granted'`).get()) return;
    raw.exec(`
      INSERT OR IGNORE INTO role_permissions (role_id, permission_id)
      SELECT r.id, (SELECT id FROM permissions WHERE code = 'sales_return.manage') FROM roles r WHERE r.name = 'Store'
    `);
    raw.prepare(`INSERT INTO settings (key, value) VALUES ('sales_return_manage_granted', 'true') ON CONFLICT(key) DO UPDATE SET value = 'true'`).run();
  } catch (e) { console.error('[db] sales_return.manage grant failed:', e.message); }
}

// Structural edits (items / quantities / type / returnable) of a stock-moved challan: Store HOD, then Management when the extra
// stock going out is worth more than the step's min_amount (Admin edits both in the Approval Matrix). Same idempotent shape as SalesReturn.
function bootstrapChallanEditApproval() {
  try {
    const storeRoleId = raw.prepare(`SELECT id FROM roles WHERE name = 'Store'`).get()?.id;
    const managementRoleId = raw.prepare(`SELECT id FROM roles WHERE name = 'Management'`).get()?.id;
    const upsertStep = raw.prepare(`
      INSERT INTO approval_chain_steps (chain_id, step_order, approver_role_id, min_amount, requires_supervisor)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(chain_id, step_order) DO NOTHING
    `);
    raw.exec(`INSERT OR IGNORE INTO approval_chains (name, description) VALUES ('ChallanEdit', 'Edit of items / quantities / type of a Store challan that already moved stock (Store HOD -> Management above the amount)')`);
    const chainId = raw.prepare(`SELECT id FROM approval_chains WHERE name = 'ChallanEdit'`).get().id;
    if (storeRoleId) upsertStep.run(chainId, 1, storeRoleId, 0, 1);
    if (managementRoleId) upsertStep.run(chainId, 2, managementRoleId, 50000, 0);
  } catch (e) { console.error('[db] Challan edit approval bootstrap failed:', e.message); }
}

// Number Material Requests raised before request_no existed (no-op once done).
raw.exec('BEGIN');
try { require('../lib/materialRequests').backfillMrNumbers(raw); raw.exec('COMMIT'); } catch (e) { raw.exec('ROLLBACK'); throw e; }

module.exports = { ensureMainProjectIndex, bootstrapProjectCreateGrant, bootstrapStockValuationGrant, bootstrapSoViewAmountsGrant, bootstrapSparesLibraryReviewPermission,
  db, isNew, issueRfqToken, dataDir, dbPath, bootstrapForeignPayments, bootstrapBgManageGrant,
  bootstrapPurchaseOrderApproval, bootstrapPurchaseInvoiceApproval, bootstrapHrCompensationApprovals,
  bootstrapSalesFulfillmentApprovals, bootstrapPurchaseApproverGrants, bootstrapDataExportGrant, repairCorruptedEmployeeNumericFields,
  bootstrapServiceRequestApproval, bootstrapGrnReconciliationApproval,
  bootstrapTodoCompletionApproval, bootstrapJobCardRecallPermission,
  bootstrapProjectPlanSparesPermission, bootstrapTourExpenseGrant, bootstrapSalesReturnApproval, bootstrapChallanEditApproval,
};
