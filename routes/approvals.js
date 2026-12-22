const express = require('express');
const { db } = require('../db');
const { authRequired, requirePermission, canViewSoAmounts } = require('../middleware/auth');
const approvalsLib = require('../lib/approvals');
const { departmentIdsUnderNode } = require('../lib/orgHierarchy');
const { sendMail } = require('../lib/mailer');
const { getWorkflowTemplate, renderTemplate } = require('../lib/emailTemplates');
const { markFgDispatchApproved } = require('../lib/soItems');
const { localDateStr, localDateTimeStr } = require('../lib/dateUtil');
const { formatDate } = require('../lib/dateFormat');
const { poReceivedQty } = require('../lib/purchaseOrders');
const router = express.Router();
router.use(authRequired);

// Same "Admin bypasses everything, else check role_permissions" rule as
// middleware/auth.js's requirePermission, but usable inline against an
// arbitrary user object while building the aggregated queue below, rather
// than gating an entire route.
function userHasPermission(user, ...codes) {
  if (user.role_name === 'Admin') return true;
  const rows = db.prepare(`
    SELECT p.code FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id WHERE rp.role_id = ?
  `).all(user.role_id);
  const granted = new Set(rows.map(r => r.code));
  return codes.some(c => granted.has(c));
}

// Human-readable summary + department, so "My Approvals" can group by
// category/department instead of a bare entity id. department_id (distinct
// from department_name) is kept so the org-hierarchy filter below can match
// on it without a second lookup.
function describeEntity(entityType, entityId, viewer) {
  switch (entityType) {
    case 'expense_voucher': {
      const r = db.prepare(`
        SELECT ev.voucher_no as ref, ev.description, ev.department_id as department_id, d.name as department_name, u.full_name as raised_by_name
        FROM expense_vouchers ev LEFT JOIN departments d ON d.id = ev.department_id LEFT JOIN users u ON u.id = ev.raised_by
        WHERE ev.id = ?`).get(entityId);
      if (!r) return {};
      return { ref: r.ref, summary: r.description || 'Expense voucher', department_id: r.department_id, department_name: r.department_name, raised_by_name: r.raised_by_name };
    }
    case 'leave_request': {
      const r = db.prepare(`
        SELECT lr.id as ref, e.full_name as raised_by_name, e.department_id as department_id, d.name as department_name, lt.name as leave_type_name
        FROM leave_requests lr JOIN employees e ON e.id = lr.employee_id LEFT JOIN departments d ON d.id = e.department_id
        LEFT JOIN leave_types lt ON lt.id = lr.leave_type_id WHERE lr.id = ?`).get(entityId);
      if (!r) return {};
      return { ref: 'LR-' + r.ref, summary: (r.leave_type_name || 'Leave') + ' request', department_id: r.department_id, department_name: r.department_name, raised_by_name: r.raised_by_name };
    }
    case 'purchase_request': {
      const r = db.prepare(`
        SELECT pr.pr_no as ref, pr.approval_id as approval_id, u.full_name as raised_by_name, u.department_id as department_id, d.name as department_name
        FROM purchase_requests pr LEFT JOIN users u ON u.id = pr.raised_by
        LEFT JOIN departments d ON d.id = u.department_id WHERE pr.id = ?`).get(entityId);
      if (!r) return {};
      const lines = db.prepare(`
        SELECT COALESCE(i.name, pri.item_text) as name FROM purchase_request_items pri
        LEFT JOIN items i ON i.id = pri.item_id WHERE pri.purchase_request_id = ? AND pri.cancelled_at IS NULL ORDER BY pri.sort_order, pri.id
      `).all(entityId);
      const summary = lines.length > 1 ? `${lines[0].name || 'Item'} +${lines.length - 1} more` : ((lines[0] && lines[0].name) || 'Purchase request');
      // A PR under review right now can still carry a prior rejection from
      // an earlier, already-superseded approval cycle (see
      // POST /requests/:id/resubmit) - the approver reviewing it again
      // benefits from seeing why it bounced last time and who rejected it,
      // without leaving the queue to dig through the PR's own page.
      // Deliberately excludes the CURRENT cycle (r.approval_id) so this
      // only ever shows genuinely prior, closed-out history.
      const prior = db.prepare(`
        SELECT aa.comment, ru.full_name as rejected_by_name
        FROM approval_actions aa
        JOIN approvals ap ON ap.id = aa.approval_id
        LEFT JOIN users ru ON ru.id = aa.actor_user_id
        WHERE ap.entity_type = 'purchase_request' AND ap.entity_id = ? AND aa.action = 'Rejected' AND ap.id != COALESCE(?, 0)
        ORDER BY aa.acted_at DESC LIMIT 1
      `).get(entityId, r.approval_id);
      return {
        ref: r.ref, summary, department_id: r.department_id, department_name: r.department_name, raised_by_name: r.raised_by_name,
        is_resubmission: !!prior, prior_rejection_reason: prior ? prior.comment : null, prior_rejected_by_name: prior ? prior.rejected_by_name : null,
      };
    }
    case 'salary_advance': {
      const r = db.prepare(`
        SELECT sa.id as ref, e.full_name as raised_by_name, e.department_id as department_id, d.name as department_name
        FROM salary_advances sa JOIN employees e ON e.id = sa.employee_id LEFT JOIN departments d ON d.id = e.department_id
        WHERE sa.id = ?`).get(entityId);
      if (!r) return {};
      return { ref: 'SA-' + r.ref, summary: 'Salary advance', department_id: r.department_id, department_name: r.department_name, raised_by_name: r.raised_by_name };
    }
    case 'salary_schedule': {
      return { ref: 'PR-' + entityId, summary: 'Payroll run', department_id: null, department_name: null, raised_by_name: null };
    }
    case 'foreign_payment': {
      const r = db.prepare(`
        SELECT fp.request_no as ref, fp.beneficiary_name, fp.currency, fp.amount, u.full_name as raised_by_name, u.department_id as department_id, d.name as department_name
        FROM foreign_payment_requests fp LEFT JOIN users u ON u.id = fp.created_by
        LEFT JOIN departments d ON d.id = u.department_id WHERE fp.id = ?`).get(entityId);
      if (!r) return {};
      return {
        ref: r.ref, summary: `${r.currency} ${r.amount} to ${r.beneficiary_name}`,
        department_id: r.department_id, department_name: r.department_name, raised_by_name: r.raised_by_name,
      };
    }
    case 'purchase_order': {
      // entityId is always the group's first line (see POST /orders /
      // PUT /orders/:id) - the group total/line summary need every sibling
      // row sharing po_no, not just this one line.
      const r = db.prepare(`
        SELECT po.po_no as ref, po.approval_id as approval_id, v.name as vendor_name, u.full_name as raised_by_name, u.department_id as department_id, d.name as department_name
        FROM purchase_orders po LEFT JOIN vendors v ON v.id = po.vendor_id LEFT JOIN users u ON u.id = po.created_by
        LEFT JOIN departments d ON d.id = u.department_id WHERE po.id = ?`).get(entityId);
      if (!r) return {};
      const group = db.prepare(`
        SELECT COUNT(*) as line_count, COALESCE(SUM(total_value), 0) as total FROM purchase_orders WHERE po_no = ?
      `).get(r.ref);
      const summary = `${group.line_count > 1 ? group.line_count + ' items' : '1 item'} from ${r.vendor_name || 'vendor'} - ₹${group.total}`;
      // Same "show the prior rejection on a resubmission" courtesy
      // purchase_request already gets - here every edit restarts the chain
      // (not just a post-rejection resubmit), so this can surface on any
      // re-edited PO, not only one that was ever actually rejected.
      const prior = db.prepare(`
        SELECT aa.comment, ru.full_name as rejected_by_name
        FROM approval_actions aa
        JOIN approvals ap ON ap.id = aa.approval_id
        LEFT JOIN users ru ON ru.id = aa.actor_user_id
        WHERE ap.entity_type = 'purchase_order' AND ap.entity_id = ? AND aa.action = 'Rejected' AND ap.id != COALESCE(?, 0)
        ORDER BY aa.acted_at DESC LIMIT 1
      `).get(entityId, r.approval_id);
      return {
        ref: r.ref, summary, department_id: r.department_id, department_name: r.department_name, raised_by_name: r.raised_by_name,
        is_resubmission: !!prior, prior_rejection_reason: prior ? prior.comment : null, prior_rejected_by_name: prior ? prior.rejected_by_name : null,
      };
    }
    case 'purchase_invoice': {
      const r = db.prepare(`
        SELECT pi.invoice_no as ref, pi.vendor_invoice_no, pi.net_payable, pi.po_no, v.name as vendor_name,
          u.full_name as raised_by_name, u.department_id as department_id, d.name as department_name
        FROM purchase_invoices pi JOIN vendors v ON v.id = pi.vendor_id LEFT JOIN users u ON u.id = pi.created_by
        LEFT JOIN departments d ON d.id = u.department_id WHERE pi.id = ?`).get(entityId);
      if (!r) return {};
      return {
        ref: r.ref, summary: `${r.vendor_name} bill ${r.vendor_invoice_no} (${r.po_no || 'no PO'}) - ₹${Number(r.net_payable || 0).toFixed(2)}`,
        department_id: r.department_id, department_name: r.department_name, raised_by_name: r.raised_by_name,
      };
    }
    case 'referral_incentive': {
      const r = db.prepare(`
        SELECT ri.id as ref, ri.incentive_amount, e.full_name as employee_name, e.department_id as department_id, d.name as department_name,
          u.full_name as raised_by_name
        FROM referral_incentives ri JOIN employees e ON e.id = ri.employee_id LEFT JOIN departments d ON d.id = e.department_id
        LEFT JOIN users u ON u.id = ri.created_by WHERE ri.id = ?`).get(entityId);
      if (!r) return {};
      return {
        ref: 'RI-' + r.ref, summary: `Referral incentive for ${r.employee_name} - ₹${Number(r.incentive_amount || 0).toFixed(2)}`,
        department_id: r.department_id, department_name: r.department_name, raised_by_name: r.raised_by_name,
      };
    }
    case 'salary_hike_cycle': {
      const r = db.prepare(`
        SELECT shc.cycle_name as ref, u.full_name as raised_by_name,
          (SELECT COUNT(*) FROM salary_hike_cycle_items WHERE cycle_id = shc.id) as item_count,
          (SELECT COALESCE(SUM(proposed_salary - current_salary), 0) FROM salary_hike_cycle_items WHERE cycle_id = shc.id) as total_increase
        FROM salary_hike_cycles shc LEFT JOIN users u ON u.id = shc.created_by WHERE shc.id = ?`).get(entityId);
      if (!r) return {};
      return {
        ref: r.ref, summary: `${r.item_count} employee(s) - total increase ₹${Number(r.total_increase || 0).toFixed(2)}`,
        department_id: null, department_name: null, raised_by_name: r.raised_by_name,
      };
    }
    case 'fg_dispatch': {
      const r = db.prepare(`
        SELECT fd.dispatch_no as ref, COALESCE(so.order_no, 'Pre-ERP SO: ' || COALESCE(fd.external_so_no, '-')) AS order_no, c.name as client_name, u.full_name as raised_by_name, u.department_id as department_id, d.name as department_name,
          (SELECT COUNT(*) FROM fg_dispatch_items WHERE dispatch_id = fd.id) as item_count,
          fd.payment_override_note, fd.dispatch_notes
        FROM fg_dispatches fd LEFT JOIN sales_orders so ON so.id = fd.sales_order_id LEFT JOIN clients c ON c.id = fd.client_id
        LEFT JOIN users u ON u.id = fd.created_by LEFT JOIN departments d ON d.id = u.department_id WHERE fd.id = ?`).get(entityId);
      if (!r) return {};
      const note = String(r.dispatch_notes || '').replace(/\s+/g, ' ').trim();
      return {
        ref: r.ref, summary: `${r.item_count} line(s) - ${r.order_no} for ${r.client_name || 'customer'}${r.payment_override_note ? ' (payment override)' : ''}${note ? ` - Note: ${note.length > 80 ? note.slice(0, 80) + '...' : note}` : ''}`,
        department_id: r.department_id, department_name: r.department_name, raised_by_name: r.raised_by_name,
      };
    }
    case 'service_request': {
      const r = db.prepare(`
        SELECT sr.sr_no as ref, sr.customer_name, sr.issue_description, c.name as client_name
        FROM service_requests sr LEFT JOIN clients c ON c.id = sr.client_id WHERE sr.id = ?`).get(entityId);
      if (!r) return {};
      return {
        ref: r.ref, summary: `${r.client_name || r.customer_name || 'Customer'} - ${r.issue_description || 'Service request'}`,
        department_id: null, department_name: null, raised_by_name: 'Inbound email',
      };
    }
    case 'sale_rejection_mrn': {
      const r = db.prepare(`
        SELECT m.mrn_no as ref, fd.dispatch_no, m.disposition, u.full_name as raised_by_name, u.department_id as department_id, d.name as department_name,
          (SELECT COALESCE(SUM(mi.quantity_rejected * soi.rate), 0) FROM sale_rejection_mrn_items mi
            JOIN fg_dispatch_items fdi ON fdi.id = mi.fg_dispatch_item_id JOIN sales_order_items soi ON soi.id = fdi.sales_order_item_id
            WHERE mi.mrn_id = m.id) as total_value
        FROM sale_rejection_mrns m JOIN fg_dispatches fd ON fd.id = m.fg_dispatch_id
        LEFT JOIN users u ON u.id = m.created_by LEFT JOIN departments d ON d.id = u.department_id WHERE m.id = ?`).get(entityId);
      if (!r) return {};
      return {
        ref: r.ref, summary: `Rejection against ${r.dispatch_no} (${r.disposition})` + (!viewer || canViewSoAmounts(viewer) ? ` - ₹${Number(r.total_value || 0).toFixed(2)}` : ''),
        department_id: r.department_id, department_name: r.department_name, raised_by_name: r.raised_by_name,
      };
    }
    case 'todo': {
      const r = db.prepare(`
        SELECT t.brief_description, t.priority, t.target_date, a.full_name as assigned_to_name,
          h.department_id as department_id, d.name as department_name
        FROM todos t JOIN users a ON a.id = t.assigned_to
        LEFT JOIN users h ON h.id = t.hod_id LEFT JOIN departments d ON d.id = h.department_id
        WHERE t.id = ?`).get(entityId);
      if (!r) return {};
      return {
        ref: `TODO-${entityId}`, summary: `${r.brief_description || 'To-Do'} - ${r.assigned_to_name}${r.priority === 'High' ? ' (High priority)' : ''}`,
        department_id: r.department_id, department_name: r.department_name, raised_by_name: r.assigned_to_name,
      };
    }
    case 'grn_reconciliation': {
      const r = db.prepare(`
        SELECT g.*, b.vendor_invoice_no as b_inv_no, b.vendor_invoice_date as b_inv_date,
          po.po_no, i.name as item_name, v.name as vendor_name, u.full_name as raised_by_name,
          u.department_id as department_id, d.name as department_name, rv.full_name as revoked_by_name
        FROM grn_reconciliations g JOIN purchase_orders po ON po.id = g.po_id
        LEFT JOIN grn_batches b ON b.id = g.grn_batch_id
        LEFT JOIN items i ON i.id = po.item_id LEFT JOIN vendors v ON v.id = po.vendor_id
        LEFT JOIN users u ON u.id = g.created_by LEFT JOIN departments d ON d.id = u.department_id
        LEFT JOIN users rv ON rv.id = g.revoked_by
        WHERE g.id = ?`).get(entityId);
      if (!r) return {};
      const variance = r.vendor_invoiced_qty != null && r.vendor_invoiced_rate != null
        ? ` (vendor bill: ${r.vendor_invoiced_qty} @ ₹${r.vendor_invoiced_rate})` : ' (vendor bill not yet on file)';
      return {
        ref: `${r.po_no} / ${r.item_name || 'item'}`,
        summary: `${r.received_qty} received @ PO rate ₹${r.po_rate} from ${r.vendor_name || 'vendor'}${variance}`,
        department_id: r.department_id, department_name: r.department_name, raised_by_name: r.raised_by_name,
        // Lets My Approvals collapse lines of one consolidated receipt into a single card.
        grn_batch_id: r.grn_batch_id, grn_item_name: r.item_name, grn_vendor_name: r.vendor_name,
        grn_received_qty: r.received_qty, grn_po_rate: r.po_rate, grn_po_no: r.po_no, grn_po_id: r.po_id,
        grn_invoice_no: r.b_inv_no || r.vendor_invoice_no, grn_invoice_date: r.b_inv_date || r.vendor_invoice_date,
        grn_vendor_qty: r.vendor_invoiced_qty, grn_vendor_rate: r.vendor_invoiced_rate,
        // Only set once this GRN has actually been through a Revoke - lets
        // the drilldown show a "this is a revoked re-review" banner above
        // the normal Approve/Reject actions (2026-11-18).
        grn_revoked_by_name: r.revoked_by_name, grn_revoked_at: r.revoked_at, grn_revoke_reason: r.revoke_reason,
      };
    }
    case 'sales_return': {
      const r = db.prepare(`
        SELECT sr.*, c.name as client_name, so.order_no
        FROM sales_returns sr LEFT JOIN clients c ON c.id = sr.client_id
        LEFT JOIN sales_orders so ON so.id = sr.sales_order_id WHERE sr.id = ?`).get(entityId);
      if (!r) return {};
      const items = db.prepare('SELECT item_text, quantity, condition_status FROM sales_return_items WHERE return_id = ? ORDER BY sort_order, id').all(entityId);
      const summary = items.map(it => `${it.item_text} x${it.quantity} (${it.condition_status})`).join(', ');
      return { ref: r.return_no, summary: `${r.client_name || 'Customer'}: ${summary}` };
    }
    case 'challan_edit': {
      const r = db.prepare('SELECT challan_no, challan_type, consignee_name, pending_edit_json FROM challans WHERE id = ?').get(entityId);
      if (!r) return {};
      let n = 0; try { n = (JSON.parse(r.pending_edit_json || '{}').items || []).length; } catch (e) { /* summary only */ }
      return { ref: r.challan_no, summary: `${r.challan_type || 'Challan'}${r.consignee_name ? ' to ' + r.consignee_name : ''}: edit of items / quantities (${n} lines proposed)` };
    }
    default:
      return {};
  }
}

// ---- Centralized queue aggregation ----
// Four independent gates in this ERP feed a person "things waiting on you":
// the formal approval_chains/approvals mechanism (expense vouchers, leave,
// purchase requests, salary advances, payroll runs), FOC material requests
// (their own Pending/Approved/Rejected/Issued status, gated on foc.approve),
// BG expiry/claim reminders needing internal verification (bg_reminder_log,
// gated on bg.manage), and BG claim-expiry Finance-HOD To-Dos (assigned
// directly to a person, not role-gated). None of these share a table, so
// this normalizes all four into one shape the "My Approvals" page can
// render as a single queue instead of four separate screens.
//
// Sales Orders have no credit-limit or approval gate anywhere in this
// codebase today, so - deliberately - nothing is fabricated for them here;
// that gap is real and belongs on the roadmap, not invented as a fake queue.
function unifiedQueueForUser(user) {
  const items = [];

  approvalsLib.pendingForUser(user).forEach(a => {
    const chain = db.prepare('SELECT name, description FROM approval_chains WHERE id = ?').get(a.chain_id);
    const detail = describeEntity(a.entity_type, a.entity_id, user);
    // describeEntity()'s department_name is the RAISER's own department
    // (useful context, kept as department_id for the org-hierarchy filter
    // below) - but on a multi-step chain whose later steps route to a
    // different department than the one that raised it (PurchaseOrder's
    // Purchase->Management, PurchaseInvoice's Accounts->Management, etc),
    // that label is actively misleading once the item has moved past step
    // 1: a Management-held item still read "PURCHASE", so an approver
    // scanning for their own department's bucket could miss it entirely.
    // Overriding the DISPLAY label with the current step's own approving
    // role fixes that for every chain, single- or multi-step alike -
    // department_id itself is left untouched, so the org_node_id filter
    // further down keeps its existing (raiser-scoped) meaning.
    const step = db.prepare('SELECT * FROM approval_chain_steps WHERE chain_id = ? AND step_order = ?').get(a.chain_id, a.current_step);
    let approverRole = null;
    if (step && (step.approver_type === 'requester_hod' || step.approver_type === 'requester_supervisor')) {
      const r = approvalsLib.stepApprovers(step, a.requested_by);
      approverRole = { name: (r.department ? r.department + ' ' : '') + r.level + " (requester's team)" };
    } else if (step) approverRole = db.prepare('SELECT name FROM roles WHERE id = ?').get(step.approver_role_id);
    items.push({
      source: 'ApprovalChain', id: a.id, entity_type: a.entity_type, entity_id: a.entity_id,
      chain_name: chain.name, chain_description: chain.description,
      // The MRN amount is derived from Sales Order rates, so it follows so.view_amounts.
      amount: a.entity_type === 'sale_rejection_mrn' && !canViewSoAmounts(user) ? null : a.amount,
      current_step: a.current_step, created_at: a.created_at, ...detail,
      department_name: approverRole ? approverRole.name : detail.department_name,
    });
  });

  if (userHasPermission(user, 'foc.approve')) {
    // A multi-item FOC request (2026-10-13) is several foc_requests rows
    // sharing one foc_no - one queue entry per foc_no group here, not one
    // per row, since Approve/Reject/Issue act on the whole group at once
    // (see routes/finance.js) and a duplicate row per line would let the
    // second click 400 with "already actioned" the moment the first click
    // resolves the group. entity_id is the group's first (lowest-id) row -
    // every group action resolves the whole foc_no from any id in it, so
    // this is just a stable, deterministic pick, not a meaningful "the"
    // request row.
    const pending = db.prepare(`
      SELECT f.id, f.foc_no, f.item_description, f.quantity, f.unit, f.estimated_value, f.department_id, f.created_at,
        d.name as department_name, u.full_name as raised_by_name
      FROM foc_requests f LEFT JOIN departments d ON d.id = f.department_id LEFT JOIN users u ON u.id = f.requested_by
      WHERE f.status = 'Pending'
      ORDER BY f.id
    `).all();
    const byFocNo = new Map();
    pending.forEach(r => {
      if (!byFocNo.has(r.foc_no)) byFocNo.set(r.foc_no, []);
      byFocNo.get(r.foc_no).push(r);
    });
    byFocNo.forEach(rows => {
      const first = rows[0];
      const summary = rows.length > 1
        ? rows.map(r => `${r.item_description} (Qty: ${r.quantity} ${r.unit})`).join('; ')
        : (first.item_description || 'FOC material request');
      items.push({
        source: 'FOC', id: first.id, entity_type: 'foc_request', entity_id: first.id,
        chain_name: 'FOC Material Requests', chain_description: 'Free-of-cost material issue requests',
        ref: first.foc_no, summary, amount: rows.reduce((s, r) => s + (r.estimated_value || 0), 0),
        department_id: first.department_id, department_name: first.department_name, raised_by_name: first.raised_by_name,
        current_step: null, created_at: first.created_at,
      });
    });
  }

  if (userHasPermission(user, 'bg.manage')) {
    db.prepare(`
      SELECT rl.id, rl.trigger_reason, rl.triggered_at, bg.bg_no, bg.bg_type, bg.value
      FROM bg_reminder_log rl JOIN bank_guarantees bg ON bg.id = rl.bg_id
      WHERE rl.status = 'PendingReview'
    `).all().forEach(r => {
      items.push({
        source: 'BGReminder', id: r.id, entity_type: 'bg_reminder_log', entity_id: r.id,
        chain_name: 'Bank Guarantee Reminders', chain_description: 'BG expiry/claim alerts awaiting internal verification',
        ref: r.bg_no, summary: `${r.trigger_reason} - ${r.bg_type} BG`, amount: r.value,
        department_id: null, department_name: null, raised_by_name: null,
        current_step: null, created_at: r.triggered_at,
      });
    });
  }

  db.prepare(`
    SELECT t.id, t.brief_description, t.target_date, t.created_at, h.full_name as hod_name
    FROM todos t LEFT JOIN users h ON h.id = t.hod_id
    WHERE t.source_type = 'BG_CLAIM_EXPIRY' AND t.status != 'Completed' AND t.assigned_to = ?
  `).all(user.id).forEach(r => {
    items.push({
      source: 'BGClaimTask', id: r.id, entity_type: 'todo', entity_id: r.id,
      chain_name: 'BG Claim Tasks', chain_description: 'BG claim-expiry follow-ups assigned to you',
      ref: 'TODO-' + r.id, summary: r.brief_description, amount: null,
      department_id: null, department_name: null, raised_by_name: r.hod_name,
      current_step: null, created_at: r.created_at, target_date: r.target_date,
    });
  });

  return items;
}

// ---- HOD out-of-office delegation (literal routes, before any /:id) ----
// An HOD manages their own; Admin manages anyone's. Today's live state is the
// active_hod_delegations view (lib/hodDelegation.js).
const isAdmin = u => u.role_name === 'Admin';
function hodFor(req, hodUserId) {
  const id = isAdmin(req.user) ? Number(hodUserId || 0) : req.user.id;
  const hod = db.prepare(`SELECT id, full_name, department_id FROM users WHERE id = ? AND is_hod = 1 AND is_active = 1`).get(id);
  if (!hod) return { error: isAdmin(req.user) ? 'Pick an active HOD.' : 'Only an HOD can delegate.' };
  return { hod };
}
const supervisorsOf = hod => db.prepare(`
  SELECT id, full_name FROM users WHERE department_id = ? AND is_supervisor = 1 AND is_active = 1 AND id != ? ORDER BY full_name
`).all(hod.department_id, hod.id);

router.get('/delegations', (req, res) => {
  if (!isAdmin(req.user) && !req.user.is_hod_own) return res.json({ hods: [], rows: [], active: [] });
  const today = localDateStr();
  const hods = db.prepare(`
    SELECT u.id, u.full_name, u.department_id, u.default_delegate_id, d.name AS department
    FROM users u LEFT JOIN departments d ON d.id = u.department_id
    WHERE u.is_hod = 1 AND u.is_active = 1 ${isAdmin(req.user) ? '' : 'AND u.id = ?'} ORDER BY d.name, u.full_name
  `).all(...(isAdmin(req.user) ? [] : [req.user.id])).map(h => ({ ...h, supervisors: supervisorsOf(h) }));
  const ids = hods.map(h => h.id);
  const inIds = `(${ids.map(() => '?').join(',') || 'NULL'})`;
  // open manual rows (current + upcoming), and everything live today (incl. leave)
  const rows = db.prepare(`
    SELECT g.*, h.full_name AS hod_name, d.full_name AS delegate_name
    FROM hod_delegations g JOIN users h ON h.id = g.hod_user_id JOIN users d ON d.id = g.delegate_user_id
    WHERE g.ended_at IS NULL AND (g.to_date IS NULL OR g.to_date = '' OR g.to_date >= ?) AND g.hod_user_id IN ${inIds}
    ORDER BY g.from_date
  `).all(today, ...ids);
  const active = db.prepare(`
    SELECT a.*, h.full_name AS hod_name, d.full_name AS delegate_name
    FROM active_hod_delegations a JOIN users h ON h.id = a.hod_user_id JOIN users d ON d.id = a.delegate_user_id
    WHERE a.hod_user_id IN ${inIds}
  `).all(...ids);
  res.json({ hods, rows, active, today });
});

router.post('/delegations', (req, res) => {
  const { hod, error } = hodFor(req, req.body.hod_user_id);
  if (error) return res.status(400).json({ error });
  const delegate = supervisorsOf(hod).find(u => u.id === Number(req.body.delegate_user_id));
  if (!delegate) return res.status(400).json({ error: "Pick an active Supervisor from the HOD's department." });
  const today = localDateStr();
  const from = String(req.body.from_date || '').trim() || today;
  const to = String(req.body.to_date || '').trim() || null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || (to && !/^\d{4}-\d{2}-\d{2}$/.test(to))) return res.status(400).json({ error: 'Dates must be YYYY-MM-DD.' });
  if (to && to < from) return res.status(400).json({ error: 'End date is before the start date.' });
  if (to && to < today) return res.status(400).json({ error: 'End date is already past.' });
  const now = localDateTimeStr();
  db.transaction(() => {
    // one open manual delegation per HOD: a new one replaces the old
    db.prepare(`UPDATE hod_delegations SET ended_at = ?, ended_by = ? WHERE hod_user_id = ? AND ended_at IS NULL`).run(now, req.user.id, hod.id);
    const info = db.prepare(`INSERT INTO hod_delegations (hod_user_id, delegate_user_id, from_date, to_date, created_by) VALUES (?,?,?,?,?)`)
      .run(hod.id, delegate.id, from, to, req.user.id);
    db.prepare(`INSERT INTO audit_log (user_id, action, entity_type, entity_id, details) VALUES (?, 'hod_delegation_started', 'hod_delegation', ?, ?)`)
      .run(req.user.id, info.lastInsertRowid, `${hod.full_name} -> ${delegate.full_name}, ${from} to ${to || 'until ended'}`);
  })();
  res.json({ ok: true });
});

router.post('/delegations/:id/end', (req, res) => {
  const row = db.prepare(`SELECT g.*, h.full_name AS hod_name FROM hod_delegations g JOIN users h ON h.id = g.hod_user_id WHERE g.id = ?`).get(req.params.id);
  if (!row || row.ended_at) return res.status(404).json({ error: 'No open delegation with that id.' });
  if (!isAdmin(req.user) && row.hod_user_id !== req.user.id) return res.status(403).json({ error: 'Only the HOD or Admin can end this delegation.' });
  db.prepare(`UPDATE hod_delegations SET ended_at = ?, ended_by = ? WHERE id = ?`).run(localDateTimeStr(), req.user.id, row.id);
  db.prepare(`INSERT INTO audit_log (user_id, action, entity_type, entity_id, details) VALUES (?, 'hod_delegation_ended', 'hod_delegation', ?, ?)`)
    .run(req.user.id, row.id, `Delegation for ${row.hod_name} ended`);
  res.json({ ok: true });
});

// Default delegate = who covers the HOD automatically during Approved leave.
router.put('/delegations/default', (req, res) => {
  const { hod, error } = hodFor(req, req.body.hod_user_id);
  if (error) return res.status(400).json({ error });
  const id = req.body.default_delegate_id ? Number(req.body.default_delegate_id) : null;
  if (id && !supervisorsOf(hod).some(u => u.id === id)) return res.status(400).json({ error: "Pick an active Supervisor from the HOD's department." });
  db.prepare(`UPDATE users SET default_delegate_id = ? WHERE id = ?`).run(id, hod.id);
  db.prepare(`INSERT INTO audit_log (user_id, action, entity_type, entity_id, details) VALUES (?, 'hod_default_delegate_set', 'user', ?, ?)`)
    .run(req.user.id, hod.id, `Leave delegate for ${hod.full_name}: ${id ? supervisorsOf(hod).find(u => u.id === id).full_name : 'none'}`);
  res.json({ ok: true });
});

// List everything pending on the current user, across every module that
// gates on approval - optionally scoped to one part of the org hierarchy.
// Items with no natural department (salary_advance/salary_schedule, BG
// items) always pass an org filter rather than being hidden incorrectly.
router.get('/pending', (req, res) => {
  let items = unifiedQueueForUser(req.user);
  if (req.query.org_node_id) {
    const deptIds = new Set(departmentIdsUnderNode(req.query.org_node_id));
    items = items.filter(i => i.department_id == null || deptIds.has(i.department_id));
  }
  res.json(items);
});

router.get('/:id/history', (req, res) => {
  const actions = db.prepare(`
    SELECT aa.*, u.full_name as actor_name FROM approval_actions aa
    LEFT JOIN users u ON u.id = aa.actor_user_id
    WHERE aa.approval_id = ? ORDER BY aa.acted_at
  `).all(req.params.id);
  res.json(actions);
});

function syncEntityStatus(entityType, entityId, result, actorId) {
  // A multi-item PO is several purchase_orders rows sharing one po_no (see
  // POST /orders), but the approval is one per po_no group - its outcome
  // has to apply to every sibling row, not just the one entity_id the
  // approval happened to be started against, so this can't go through the
  // generic single-row `WHERE id = ?` map below.
  if (entityType === 'purchase_order') {
    const po = db.prepare('SELECT po_no FROM purchase_orders WHERE id = ?').get(entityId);
    if (!po) return;
    // Only ever touch a line that's actually mid-cycle for THIS approval
    // round (PendingApproval, or already InfoRequested going back into one)
    // - a sibling that's already live (Open/PartiallyReceived/Received) or
    // already closed out (Closed/Cancelled) must never be swept along by
    // another line's approval outcome (2026-10-16).
    if (result === 'Approved') {
      // Recompute each such line's own real status from what's actually
      // been received, rather than blanket-resetting every line to 'Open' -
      // a line that already had PartiallyReceived/Received history (from
      // before this group was last resubmitted) must keep reflecting that,
      // not revert to a flat 'Open' that hides real stock already in.
      const lines = db.prepare(`SELECT id, quantity FROM purchase_orders WHERE po_no = ? AND status IN ('PendingApproval', 'InfoRequested')`).all(po.po_no);
      const update = db.prepare('UPDATE purchase_orders SET status = ? WHERE id = ?');
      lines.forEach(l => {
        const received = poReceivedQty(l.id);
        const newStatus = received <= 0 ? 'Open' : (received >= l.quantity ? 'Received' : 'PartiallyReceived');
        update.run(newStatus, l.id);
      });
      return;
    }
    const statusByResult = { Rejected: 'Rejected', InfoRequested: 'InfoRequested', Pending: 'PendingApproval' };
    const newStatus = statusByResult[result];
    if (!newStatus) return;
    db.prepare(`UPDATE purchase_orders SET status = ? WHERE po_no = ? AND status IN ('PendingApproval', 'InfoRequested')`).run(newStatus, po.po_no);
    return;
  }
  // A single row (no po_no-style grouping) - the only reason this isn't
  // just another row in the generic map below is 'PendingApproval' as the
  // "back to pending" label (matching the PO status naming convention the
  // user already sees), not the generic map's hardcoded literal 'Pending'.
  if (entityType === 'purchase_invoice') {
    const statusByResult = { Approved: 'Approved', Rejected: 'Rejected', InfoRequested: 'InfoRequested', Pending: 'PendingApproval' };
    const newStatus = statusByResult[result];
    if (newStatus) db.prepare('UPDATE purchase_invoices SET status = ? WHERE id = ?').run(newStatus, entityId);
    return;
  }
  // Same single-row shape as purchase_invoice above, except 'Pending' maps
  // back to 'Eligible' (the entity's own pre-approval status word) rather
  // than a generic 'PendingApproval' - an "Ask for More Info" round-trip on
  // a referral incentive should read as "still Eligible, under review", not
  // regress it to looking like it hasn't been submitted yet.
  if (entityType === 'referral_incentive') {
    const statusByResult = { Approved: 'Approved', Rejected: 'Rejected', InfoRequested: 'InfoRequested', Pending: 'PendingApproval' };
    const newStatus = statusByResult[result];
    if (newStatus) db.prepare('UPDATE referral_incentives SET status = ? WHERE id = ?').run(newStatus, entityId);
    return;
  }
  // On final Approved, atomically writes one salary_hikes row per item and
  // updates each employee's monthly_salary, then flips the cycle straight
  // to 'Applied' in the same transaction - there's no separate manual
  // "apply" action, since by the time Management has signed off there's
  // nothing left for a human to decide. Rejected/InfoRequested/Pending all
  // behave like any other single-row chain (see salary_hike_cycles' own
  // reopen route in routes/hr.js for how a Rejected cycle gets edited and
  // resubmitted afterwards).
  if (entityType === 'salary_hike_cycle') {
    if (result === 'Approved') {
      const items = db.prepare('SELECT * FROM salary_hike_cycle_items WHERE cycle_id = ?').all(entityId);
      const insertHike = db.prepare(`
        INSERT INTO salary_hikes (employee_id, previous_salary, hike_type, hike_value, new_salary, effective_year, effective_date, source, cycle_id, created_by)
        VALUES (?,?,?,?,?,?,?,'Cycle',?,?)
      `);
      const updateSalary = db.prepare('UPDATE employees SET monthly_salary = ? WHERE id = ?');
      const cycle = db.prepare('SELECT * FROM salary_hike_cycles WHERE id = ?').get(entityId);
      const today = localDateStr();
      const tx = db.transaction(() => {
        items.forEach(item => {
          insertHike.run(item.employee_id, item.current_salary, item.hike_type, item.hike_value, item.proposed_salary,
            cycle.effective_year || new Date().getFullYear(), today, entityId, cycle.created_by);
          updateSalary.run(item.proposed_salary, item.employee_id);
        });
        db.prepare(`UPDATE salary_hike_cycles SET status = 'Applied', applied_at = ? WHERE id = ?`).run(today, entityId);
      });
      tx();
      return;
    }
    const statusByResult = { Rejected: 'Rejected', InfoRequested: 'InfoRequested', Pending: 'PendingApproval' };
    const newStatus = statusByResult[result];
    if (newStatus) db.prepare('UPDATE salary_hike_cycles SET status = ? WHERE id = ?').run(newStatus, entityId);
    return;
  }
  // On final Approved (both Accounts and Management steps cleared) the
  // dispatch goes 'Dispatched', its Sales Order status follows and the
  // Packing/Shipping job cards complete - see markFgDispatchApproved().
  if (entityType === 'fg_dispatch') {
    if (result === 'Approved') {
      markFgDispatchApproved(entityId, actorId);
      return;
    }
    const statusByResult = { Rejected: 'Rejected', InfoRequested: 'InfoRequested', Pending: 'PendingApproval' };
    const newStatus = statusByResult[result];
    if (newStatus) db.prepare('UPDATE fg_dispatches SET status = ? WHERE id = ?').run(newStatus, entityId);
    return;
  }
  // Single-row, same shape as purchase_invoice/service_request. Rejected
  // stays a visible, numbered record (never deleted) - same "honest audit
  // trail" convention every other approval-gated entity in this app
  // follows; the receipt itself already happened (stock is already in),
  // this is only reconciliation status.
  if (entityType === 'grn_reconciliation') {
    const statusByResult = { Approved: 'Approved', Rejected: 'Rejected', InfoRequested: 'InfoRequested', Pending: 'PendingApproval' };
    const newStatus = statusByResult[result];
    if (newStatus) db.prepare('UPDATE grn_reconciliations SET status = ? WHERE id = ?').run(newStatus, entityId);
    return;
  }
  // Store HOD's approval is the single gate that confirms physical receipt -
  // only once Approved does a 'Good' line actually credit real stock (a
  // 'Damaged' line never does, logged only), and a paperwork-only Sales
  // Return Challan (no GST - that stays on the separate Sales Credit Note
  // path) is auto-generated for the whole return, mirroring the existing
  // 'Sales Return' Challan Type that previously had no workflow behind it.
  if (entityType === 'challan_edit') {
    require('./purchase').applyChallanEdit(entityId, result, actorId);
    return;
  }
  if (entityType === 'sales_return') {
    if (result === 'Approved') {
      const ret = db.prepare('SELECT * FROM sales_returns WHERE id = ?').get(entityId);
      if (!ret) return;
      const items = db.prepare('SELECT * FROM sales_return_items WHERE return_id = ? ORDER BY sort_order, id').all(entityId);
      const client = db.prepare('SELECT * FROM clients WHERE id = ?').get(ret.client_id);
      db.transaction(() => {
        for (const it of items) {
          if (it.condition_status === 'Good' && it.item_id) {
            const mv = db.prepare(`
              INSERT INTO stock_movements (item_id, movement_type, quantity, reference, client_id, moved_by)
              VALUES (?, 'IN', ?, ?, ?, ?)
            `).run(it.item_id, it.quantity, 'SalesReturn#' + ret.id, ret.client_id, ret.created_by);
            db.prepare('UPDATE items SET current_stock = current_stock + ? WHERE id = ?').run(it.quantity, it.item_id);
            db.prepare('UPDATE sales_return_items SET stock_movement_id = ? WHERE id = ?').run(mv.lastInsertRowid, it.id);
          }
        }
        const challanNo = 'CH-' + Date.now();
        const challanInfo = db.prepare(`
          INSERT INTO challans (challan_no, challan_type, from_location, to_location, consignee_name, reason, total_value, created_by)
          VALUES (?, 'Sales Return', ?, 'Main Store', ?, ?, 0, ?)
        `).run(challanNo, client ? client.name : 'Customer', client ? client.name : null, 'Goods returned by customer' + (ret.reason ? ': ' + ret.reason : ''), ret.created_by);
        const challanId = challanInfo.lastInsertRowid;
        const insertLine = db.prepare(`
          INSERT INTO challan_items (challan_id, description, quantity, unit, rate, gst_rate, gst_amount, value, sort_order)
          VALUES (?,?,?,?,0,0,0,0,?)
        `);
        items.forEach((it, i) => insertLine.run(challanId, it.item_text, it.quantity, it.unit, i));
        db.prepare('UPDATE sales_returns SET status = ?, challan_id = ? WHERE id = ?').run('Approved', challanId, entityId);
      })();
      return;
    }
    const statusByResult = { Rejected: 'Rejected', InfoRequested: 'InfoRequested', Pending: 'PendingApproval' };
    const newStatus = statusByResult[result];
    if (newStatus) db.prepare('UPDATE sales_returns SET status = ? WHERE id = ?').run(newStatus, entityId);
    return;
  }
  // Single-row, same shape as purchase_invoice. Rejected stays a visible,
  // numbered record (never deleted) - same "honest audit trail" convention
  // every other approval-gated entity in this app follows.
  if (entityType === 'service_request') {
    const statusByResult = { Approved: 'Open', Rejected: 'Rejected', InfoRequested: 'InfoRequested', Pending: 'PendingApproval' };
    const newStatus = statusByResult[result];
    if (newStatus) db.prepare('UPDATE service_requests SET status = ? WHERE id = ?').run(newStatus, entityId);
    return;
  }
  // Single-row, same shape as purchase_invoice - 'Pending' maps back to
  // 'PendingApproval' (the entity's own pre-approval status word).
  if (entityType === 'sale_rejection_mrn') {
    const statusByResult = { Approved: 'Approved', Rejected: 'Rejected', InfoRequested: 'InfoRequested', Pending: 'PendingApproval' };
    const newStatus = statusByResult[result];
    if (newStatus) db.prepare('UPDATE sale_rejection_mrns SET status = ? WHERE id = ?').run(newStatus, entityId);
    return;
  }
  // Not the generic single-row map below: Rejected maps back to 'InProgress'
  // (not a literal 'Rejected', which isn't a real To-Do status) and Pending
  // maps to 'PendingReview' (not the generic literal 'Pending', which would
  // collide with a To-Do's own never-started state). On Approved, this is
  // the one place a To-Do ever actually becomes 'Completed' - PATCH /:id
  // (routes/todos.js) only ever routes a completion request here via
  // PendingReview, never writing 'Completed' directly.
  if (entityType === 'todo') {
    if (result === 'Approved') {
      db.prepare(`UPDATE todos SET status = 'Completed', completed_at = (datetime('now','localtime')) WHERE id = ?`).run(entityId);
      return;
    }
    const statusByResult = { Rejected: 'InProgress', InfoRequested: 'InfoRequested', Pending: 'PendingReview' };
    const newStatus = statusByResult[result];
    if (newStatus) db.prepare(`UPDATE todos SET status = ?, completed_at = NULL WHERE id = ?`).run(newStatus, entityId);
    return;
  }
  const map = {
    expense_voucher: { table: 'expense_vouchers', approved: 'Approved', rejected: 'Rejected', infoRequested: 'InfoRequested' },
    leave_request: { table: 'leave_requests', approved: 'Approved', rejected: 'Rejected', infoRequested: 'InfoRequested' },
    purchase_request: { table: 'purchase_requests', approved: 'Approved', rejected: 'Rejected', infoRequested: 'InfoRequested' },
    salary_advance: { table: 'salary_advances', approved: 'Approved', rejected: 'Rejected', infoRequested: 'InfoRequested' },
    salary_schedule: { table: 'salary_schedule', approved: 'Approved', rejected: 'Draft', infoRequested: 'InfoRequested' },
    foreign_payment: { table: 'foreign_payment_requests', approved: 'Approved', rejected: 'Rejected', infoRequested: 'InfoRequested' },
  };
  const m = map[entityType];
  if (!m) return;
  if (result === 'Approved') {
    db.prepare(`UPDATE ${m.table} SET status = ? WHERE id = ?`).run(m.approved, entityId);
  } else if (result === 'Rejected') {
    db.prepare(`UPDATE ${m.table} SET status = ? WHERE id = ?`).run(m.rejected, entityId);
  } else if (result === 'InfoRequested' || result === 'Pending') {
    db.prepare(`UPDATE ${m.table} SET status = ? WHERE id = ?`).run(result === 'InfoRequested' ? m.infoRequested : 'Pending', entityId);
  }
}

const ENTITY_LABELS = {
  expense_voucher: 'Expense Voucher',
  leave_request: 'Leave Request',
  purchase_request: 'Purchase Request',
  salary_advance: 'Salary Advance',
  salary_schedule: 'Salary Schedule',
  foreign_payment: 'Foreign Payment Request',
  purchase_order: 'Purchase Order',
  purchase_invoice: 'Purchase Invoice (Vendor Bill)',
  referral_incentive: 'Referral Incentive',
  salary_hike_cycle: 'Salary Hike Cycle',
  fg_dispatch: 'FG Dispatch',
  sale_rejection_mrn: 'Sale Rejection MRN',
  service_request: 'Service Request (Inbound Email)',
  grn_reconciliation: 'GRN Reconciliation (Store)',
  todo: 'To-Do Completion',
  sales_return: 'Sales Return',
  challan_edit: 'Challan Edit (Store)',
};

// Best-effort email to whoever originally raised the request, telling them
// the outcome - never blocks or fails the approval action itself (SMTP not
// configured and the requester having no email on file are both silent
// no-ops, same as lib/mailer.js's own guarantee elsewhere). Deliberately
// generic across every entity_type this approval engine handles, not just
// Purchase Requests, since approvals.requested_by already exists precisely
// for this on every row regardless of entity type.
// Purchase Request rejection: tell the person who RAISED the PR (raised_by - an Admin/Management submitter may differ
// from it), with the reason, as an in-app notification (always) and an email (skipped quietly if no address / no SMTP).
async function notifyPurchaseRequestRejected(approval, comment, actor) {
  const pr = db.prepare(`
    SELECT pr.id, pr.pr_no, pr.created_at, pr.raised_by, u.full_name, u.email, d.name as department
    FROM purchase_requests pr LEFT JOIN users u ON u.id = COALESCE(pr.raised_by, ?) LEFT JOIN departments d ON d.id = u.department_id
    WHERE pr.id = ?`).get(approval.requested_by, approval.entity_id);
  if (!pr) return;
  const targetId = pr.raised_by || approval.requested_by;
  const reason = String(comment || '').trim();
  const prNo = pr.pr_no || ('#' + pr.id);
  if (targetId) {
    db.prepare('INSERT INTO notifications (user_id, source_type, source_id, message) VALUES (?,?,?,?)')
      .run(targetId, 'PR_REJECTED', pr.id, `Purchase Request ${prNo} was rejected by ${actor.full_name}. Reason: ${reason}`);
  }
  if (!pr.email) return;
  const items = db.prepare(`SELECT COALESCE(i.name, pri.item_text) as name FROM purchase_request_items pri LEFT JOIN items i ON i.id = pri.item_id WHERE pri.purchase_request_id = ? AND pri.cancelled_at IS NULL ORDER BY pri.sort_order, pri.id`).all(pr.id).map(r => r.name || 'Item');
  const { subject, body } = renderTemplate(getWorkflowTemplate('approval_alerts', 'purchase_request_rejected'), {
    requester_name: pr.full_name, pr_no: prNo, pr_date: formatDate(String(pr.created_at || '').slice(0, 10)), department: pr.department || '-',
    items: items.length ? items.join(', ') : '-', actor_name: actor.full_name, actor_role: actor.role_name || '-', rejected_at: localDateTimeStr(), reason,
  });
  await sendMail({ to: pr.email, subject, text: body, skipDefaultCc: true, workflow: 'approval_alerts' });
}

async function notifyRequesterOfOutcome(approval, result, comment, actorName, actor) {
  if (result !== 'Approved' && result !== 'Rejected') return;
  if (result === 'Rejected' && approval.entity_type === 'purchase_request' && actor) {
    try { await notifyPurchaseRequestRejected(approval, comment, actor); } catch (e) { console.error('[pr-reject-notify] failed:', e.message); }
    return;
  }
  try {
    const requester = approval.requested_by ? db.prepare('SELECT full_name, email FROM users WHERE id = ?').get(approval.requested_by) : null;
    if (!requester || !requester.email) return;
    const label = ENTITY_LABELS[approval.entity_type] || approval.entity_type;
    const info = describeEntity(approval.entity_type, approval.entity_id);
    const ref = info.ref || ('#' + approval.entity_id);
    const tplKey = result === 'Approved' ? 'approval_outcome_approved' : 'approval_outcome_rejected';
    const tpl = getWorkflowTemplate('approval_alerts', tplKey);
    const { subject, body } = renderTemplate(tpl, {
      requester_name: requester.full_name,
      entity_label: label,
      ref,
      summary: info.summary ? ' (' + info.summary + ')' : '',
      actor_name: actorName,
      reason: result === 'Rejected' && comment ? 'Reason: ' + comment : '',
    });
    // 2026-11-13: no Company Settings Email Settings CC list on this one
    // either - same as the "awaiting your approval" notification. The CC
    // list now lives only on the weekly department digest
    // (lib/weeklyApprovalDigest.js).
    await sendMail({ to: requester.email, subject, text: body, skipDefaultCc: true, workflow: 'approval_alerts' });
  } catch (e) { /* best-effort - never let a notification failure affect the approval action itself */ }
}

// Fired the moment an approval sits at `Pending` on a given step - a brand
// new chain starting, a step advancing to the next approver, or an
// InfoRequested review resuming - so whoever can act on it right now
// actually knows it's there, rather than only discovering it on their next
// visit to My Approvals. Resolves the same way lib/approvals.js's canAct()
// does (stepApprovers(): role / HOD / Supervisor / requester's team), so "who gets notified" can never
// drift from "who's actually allowed to act."
async function notifyApproversPending(approval) {
  try {
    const step = db.prepare(`
      SELECT * FROM approval_chain_steps WHERE chain_id = ? AND step_order = ?
    `).get(approval.chain_id, approval.current_step);
    if (!step) return;
    const approvers = approvalsLib.stepApprovers(step, approval.requested_by).users.filter(u => u.email);
    if (!approvers.length) return;
    const label = ENTITY_LABELS[approval.entity_type] || approval.entity_type;
    const info = describeEntity(approval.entity_type, approval.entity_id);
    const ref = info.ref || ('#' + approval.entity_id);
    const tpl = getWorkflowTemplate('approval_alerts', 'action_pending');
    const approverName = approvers.length === 1 ? approvers[0].full_name : 'Team';
    const { subject, body } = renderTemplate(tpl, {
      approver_name: approverName,
      entity_label: label,
      ref,
      summary: info.summary ? ' (' + info.summary + ')' : '',
    });
    const emails = approvers.map(u => u.email);
    await sendMail({ to: emails[0], cc: emails.slice(1), subject, text: body, skipDefaultCc: true, workflow: 'approval_alerts' });
  } catch (e) { /* best-effort - never let a notification failure affect the approval itself */ }
}

router.post('/:id/act', (req, res) => {
  const { action, comment } = req.body; // action: 'Approved' | 'Rejected' | 'InfoRequested'
  try {
    const approval = db.prepare('SELECT * FROM approvals WHERE id = ?').get(req.params.id);
    if (!approval) return res.status(404).json({ error: 'Not found' });
    if (approval.entity_type === 'purchase_request' && action === 'Rejected' && !String(comment || '').trim()) {
      return res.status(400).json({ error: 'A rejection reason is required.' });
    }
    // A stock shortage must refuse the approval itself, not leave it Approved with nothing applied.
    if (approval.entity_type === 'challan_edit' && action === 'Approved' && approvalsLib.canAct(approval, req.user)) require('./purchase').checkChallanEditApprovable(approval.entity_id);
    const result = approvalsLib.act(req.params.id, req.user, action, comment);
    syncEntityStatus(approval.entity_type, approval.entity_id, result, req.user.id);
    db.prepare(`INSERT INTO audit_log (user_id, action, entity_type, entity_id, details) VALUES (?,?,?,?,?)`)
      .run(req.user.id, 'approval_action:' + action, approval.entity_type, approval.entity_id, comment || null);
    notifyRequesterOfOutcome(approval, result, comment, req.user.full_name, req.user).catch(() => {});
    // result === 'Pending' here means it advanced to the NEXT step (not the
    // one `req.user` just acted on) - that next approver hasn't been told
    // yet, so notify them the same way a brand-new chain's first step does.
    if (result === 'Pending') {
      const advanced = db.prepare('SELECT * FROM approvals WHERE id = ?').get(req.params.id);
      notifyApproversPending(advanced).catch(() => {});
    }
    res.json({ status: result });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// The original requester answers a reviewer's "ask for more information" -
// resumes the same approval at the same step.
router.post('/:id/provide-info', (req, res) => {
  const { comment } = req.body;
  try {
    const approval = db.prepare('SELECT * FROM approvals WHERE id = ?').get(req.params.id);
    if (!approval) return res.status(404).json({ error: 'Not found' });
    approvalsLib.provideMoreInfo(req.params.id, req.user, comment);
    syncEntityStatus(approval.entity_type, approval.entity_id, 'Pending');
    db.prepare(`INSERT INTO audit_log (user_id, action, entity_type, entity_id, details) VALUES (?,?,?,?,?)`)
      .run(req.user.id, 'approval_action:InfoProvided', approval.entity_type, approval.entity_id, comment || null);
    notifyApproversPending(approval).catch(() => {});
    res.json({ status: 'Pending' });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// ---- Diagnostics ----
// Per-entity-type SLA, in days, before a Pending item counts as "stale" -
// rough targets a Finance/Management reviewer would recognize (leave moves
// fastest since it blocks someone's calendar, payroll/purchase are the
// slowest since they usually need supporting paperwork first).
const SLA_DAYS = {
  expense_voucher: 3, leave_request: 2, purchase_request: 5, salary_advance: 3,
  salary_schedule: 5, foc_request: 3, bg_reminder_log: 2, purchase_order: 3, purchase_invoice: 3,
  referral_incentive: 5, salary_hike_cycle: 5, fg_dispatch: 2, sale_rejection_mrn: 3, service_request: 1,
  grn_reconciliation: 3, todo: 2, sales_return: 3, challan_edit: 2,
};
const ENTITY_TABLE = {
  expense_voucher: 'expense_vouchers', leave_request: 'leave_requests', purchase_request: 'purchase_requests',
  salary_advance: 'salary_advances', salary_schedule: 'salary_schedule', foreign_payment: 'foreign_payment_requests',
  purchase_order: 'purchase_orders', purchase_invoice: 'purchase_invoices',
  referral_incentive: 'referral_incentives', salary_hike_cycle: 'salary_hike_cycles',
  fg_dispatch: 'fg_dispatches', sale_rejection_mrn: 'sale_rejection_mrns', service_request: 'service_requests',
  grn_reconciliation: 'grn_reconciliations', todo: 'todos', sales_return: 'sales_returns', challan_edit: 'challans',
};
function ageDays(isoTs) {
  return (Date.now() - new Date(isoTs).getTime()) / 86400000;
}

// Queue health check: how many items are waiting in each source, which ones
// have sat past their SLA, and any approvals row left pointing at a record
// that no longer exists (deleted out from under it, or a data-import glitch)
// so those don't silently disappear from every user's queue forever.
router.get('/check', requirePermission('report.view_all'), (req, res) => {
  const allApprovals = db.prepare(`SELECT * FROM approvals WHERE status = 'Pending'`).all();
  const focPending = db.prepare(`SELECT * FROM foc_requests WHERE status = 'Pending'`).all();
  const bgPending = db.prepare(`SELECT * FROM bg_reminder_log WHERE status = 'PendingReview'`).all();
  const bgClaimTasks = db.prepare(`SELECT * FROM todos WHERE source_type = 'BG_CLAIM_EXPIRY' AND status != 'Completed'`).all();

  const queue_counts = {
    ApprovalChain: allApprovals.length, FOC: focPending.length,
    BGReminder: bgPending.length, BGClaimTask: bgClaimTasks.length,
    total: allApprovals.length + focPending.length + bgPending.length + bgClaimTasks.length,
  };

  const stale_items = [];
  allApprovals.forEach(a => {
    const sla = SLA_DAYS[a.entity_type];
    const age = ageDays(a.created_at);
    if (sla && age > sla) {
      stale_items.push({ source: 'ApprovalChain', entity_type: a.entity_type, entity_id: a.entity_id, age_days: Math.round(age * 10) / 10, sla_days: sla });
    }
  });
  focPending.forEach(f => {
    const age = ageDays(f.created_at);
    if (age > SLA_DAYS.foc_request) stale_items.push({ source: 'FOC', entity_type: 'foc_request', entity_id: f.id, age_days: Math.round(age * 10) / 10, sla_days: SLA_DAYS.foc_request });
  });
  bgPending.forEach(r => {
    const age = ageDays(r.triggered_at);
    if (age > SLA_DAYS.bg_reminder_log) stale_items.push({ source: 'BGReminder', entity_type: 'bg_reminder_log', entity_id: r.id, age_days: Math.round(age * 10) / 10, sla_days: SLA_DAYS.bg_reminder_log });
  });
  bgClaimTasks.forEach(t => {
    if (t.target_date && new Date(t.target_date) < new Date()) {
      stale_items.push({ source: 'BGClaimTask', entity_type: 'todo', entity_id: t.id, age_days: Math.round(ageDays(t.target_date) * 10) / 10, sla_days: 0 });
    }
  });

  const orphaned = [];
  allApprovals.forEach(a => {
    const table = ENTITY_TABLE[a.entity_type];
    if (!table) return; // unknown entity_type - not our concern here, not an orphan
    const row = db.prepare(`SELECT id FROM ${table} WHERE id = ?`).get(a.entity_id);
    if (!row) orphaned.push({ entity_type: a.entity_type, entity_id: a.entity_id, approval_id: a.id });
  });

  res.json({ queue_counts, stale_items, orphaned });
});

module.exports = router;
