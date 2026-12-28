const { db } = require('../db');

// Resolves the real, human-facing document number for an entity - only for
// the entity types that actually have one distinct from their raw id
// (po_no, pr_no, invoice_no, etc.). Deliberately NOT a full port of
// routes/approvals.js's describeEntity() (200+ lines of summary/label
// formatting per entity type, kept there to avoid duplicating it here and
// risking a require-cycle) - just the one field this notification actually
// needs. An entity type with no separate document number (todo,
// leave_request, salary_advance, salary_schedule, referral_incentive)
// falls through to the generic '#'+id fallback below, same as before - that
// fallback was never wrong for those, only for the ones listed here.
function resolveEntityRef(entityType, entityId) {
  try {
    switch (entityType) {
      case 'purchase_order': {
        const r = db.prepare('SELECT po_no FROM purchase_orders WHERE id = ?').get(entityId);
        return r ? r.po_no : null;
      }
      case 'purchase_request': {
        const r = db.prepare('SELECT pr_no FROM purchase_requests WHERE id = ?').get(entityId);
        return r ? r.pr_no : null;
      }
      case 'grn_reconciliation': {
        const r = db.prepare(`
          SELECT po.po_no, i.name as item_name FROM grn_reconciliations g
          JOIN purchase_orders po ON po.id = g.po_id LEFT JOIN items i ON i.id = po.item_id
          WHERE g.id = ?`).get(entityId);
        return r ? `${r.po_no} / ${r.item_name || 'item'}` : null;
      }
      case 'purchase_invoice': {
        const r = db.prepare('SELECT invoice_no FROM purchase_invoices WHERE id = ?').get(entityId);
        return r ? r.invoice_no : null;
      }
      case 'expense_voucher': {
        const r = db.prepare('SELECT voucher_no FROM expense_vouchers WHERE id = ?').get(entityId);
        return r ? r.voucher_no : null;
      }
      case 'fg_dispatch': {
        const r = db.prepare('SELECT dispatch_no FROM fg_dispatches WHERE id = ?').get(entityId);
        return r ? r.dispatch_no : null;
      }
      case 'sale_rejection_mrn': {
        const r = db.prepare('SELECT mrn_no FROM sale_rejection_mrns WHERE id = ?').get(entityId);
        return r ? r.mrn_no : null;
      }
      case 'service_request': {
        const r = db.prepare('SELECT sr_no FROM service_requests WHERE id = ?').get(entityId);
        return r ? r.sr_no : null;
      }
      case 'foreign_payment': {
        const r = db.prepare('SELECT request_no FROM foreign_payment_requests WHERE id = ?').get(entityId);
        return r ? r.request_no : null;
      }
      case 'salary_hike_cycle': {
        const r = db.prepare('SELECT cycle_name FROM salary_hike_cycles WHERE id = ?').get(entityId);
        return r ? r.cycle_name : null;
      }
      case 'sales_return': {
        const r = db.prepare('SELECT return_no FROM sales_returns WHERE id = ?').get(entityId);
        return r ? r.return_no : null;
      }
      case 'challan_edit': {
        const r = db.prepare('SELECT challan_no FROM challans WHERE id = ?').get(entityId);
        return r ? r.challan_no : null;
      }
      default:
        return null;
    }
  } catch (e) { return null; }
}

// ---- Who can act on a chain step (the ONE resolver) ----
// canAct(), both "awaiting approval" emails, the escalation scan and the
// weekly digest all go through this, so "who is notified" never drifts from
// "who may approve". HOD = users.is_hod (department head); Supervisor =
// users.is_supervisor (team / floor lead).
//   approver_type 'role'                 -> active users of approver_role_id;
//       requires_supervisor (historical name) = HOD only;
//       requires_team_supervisor = Supervisor only, falling back to that role's HOD(s) when it has none
//   approver_type 'requester_hod'        -> the requester's own department HOD(s), never the requester;
//       none there -> the nearest ancestor org_nodes department that has one
//   approver_type 'requester_supervisor' -> the requester's department Supervisor(s), never the requester;
//       none -> falls back to the requester_hod resolution above
//   approver_role_id is ignored for both requester_* types.
const deptName = id => (db.prepare('SELECT name FROM departments WHERE id = ?').get(id) || {}).name || null;

function flaggedUsersOf(flag, departmentId, excludeUserId) {
  // flag is one of two fixed column names, never user input
  return db.prepare(`
    SELECT id, full_name, email FROM users
    WHERE department_id = ? AND ${flag === 'is_hod' ? 'is_hod' : 'is_supervisor'} = 1 AND is_active = 1 AND id != COALESCE(?, 0) ORDER BY id
  `).all(departmentId, excludeUserId);
}

function requesterOf(requesterId) {
  return requesterId ? db.prepare('SELECT id, department_id, is_hod FROM users WHERE id = ?').get(requesterId) : null;
}

function resolveRequesterHods(requesterId) {
  const requester = requesterOf(requesterId);
  if (!requester || !requester.department_id) return { users: [], department: null, reason: 'requester has no department' };
  const own = flaggedUsersOf('is_hod', requester.department_id, requester.id);
  if (own.length) return { users: own, department: deptName(requester.department_id), reason: null };
  // Walk up org_nodes from every node mapped to the requester's department; nearest ancestor wins.
  const ancestors = db.prepare(`
    WITH RECURSIVE up(id, parent_id, department_id, depth) AS (
      SELECT id, parent_id, department_id, 0 FROM org_nodes WHERE department_id = ?
      UNION ALL
      SELECT o.id, o.parent_id, o.department_id, up.depth + 1 FROM org_nodes o JOIN up ON o.id = up.parent_id
      WHERE up.depth < 50
    )
    SELECT department_id FROM up WHERE depth > 0 AND department_id IS NOT NULL AND department_id != ? ORDER BY depth
  `).all(requester.department_id, requester.department_id);
  for (const a of ancestors) {
    const users = flaggedUsersOf('is_hod', a.department_id, requester.id);
    if (users.length) return { users, department: deptName(a.department_id), reason: null };
  }
  return {
    users: [], department: deptName(requester.department_id),
    reason: requester.is_hod ? 'requester is their own department HOD and no parent HOD is configured' : "no HOD configured for the requester's department or any parent",
  };
}

function resolveRequesterSupervisors(requesterId) {
  const requester = requesterOf(requesterId);
  if (requester && requester.department_id) {
    const own = flaggedUsersOf('is_supervisor', requester.department_id, requester.id);
    if (own.length) return { users: own, department: deptName(requester.department_id), reason: null, level: 'Supervisor' };
  }
  return { ...resolveRequesterHods(requesterId), level: 'HOD' };
}

// HOD out-of-office: each HOD in a resolved set brings today's delegate
// Supervisor(s) along (tagged acting_for), never the requester themselves.
// The HOD stays in the set too (both may act).
function withDelegates(r, requestedBy) {
  const { delegatesOf } = require('./hodDelegation');
  const users = [...r.users];
  for (const u of r.users) {
    for (const d of delegatesOf(u.id)) {
      if (d.id === requestedBy || users.some(x => x.id === d.id)) continue;
      users.push({ id: d.id, full_name: d.full_name, email: d.email, acting_for: u.full_name });
    }
  }
  return { ...r, users };
}

function stepApprovers(step, requestedBy) {
  return withDelegates(baseStepApprovers(step, requestedBy), requestedBy);
}

function baseStepApprovers(step, requestedBy) {
  if (step.approver_type === 'requester_hod') return { ...resolveRequesterHods(requestedBy), level: 'HOD' };
  if (step.approver_type === 'requester_supervisor') return resolveRequesterSupervisors(requestedBy);
  const ofRole = extra => db.prepare(`SELECT id, full_name, email FROM users WHERE role_id = ? AND is_active = 1 ${extra} ORDER BY id`).all(step.approver_role_id);
  if (step.requires_supervisor) return { users: ofRole('AND is_hod = 1'), department: null, reason: null, level: 'HOD' };
  if (step.requires_team_supervisor) {
    const sup = ofRole('AND is_supervisor = 1');
    return sup.length ? { users: sup, department: null, reason: null, level: 'Supervisor' } : { users: ofRole('AND is_hod = 1'), department: null, reason: null, level: 'HOD' };
  }
  return { users: ofRole(''), department: null, reason: null, level: null };
}

const isRequesterStep = s => s.approver_type === 'requester_hod' || s.approver_type === 'requester_supervisor';

function moveToStep(approvalId, stepOrder) {
  db.prepare(`UPDATE approvals SET current_step = ?, step_started_at = (datetime('now','localtime')), last_escalated_at = NULL WHERE id = ?`).run(stepOrder, approvalId);
}
function logSkip(approvalId, stepOrder, comment) {
  db.prepare(`INSERT INTO approval_actions (approval_id, step_order, actor_user_id, action, comment) VALUES (?, ?, NULL, 'Skipped', ?)`).run(approvalId, stepOrder, comment);
}

// From the approval's current step, skip forward past every requester-team
// step that resolves to nobody, logging a 'Skipped' action with the reason.
// The LAST step is never skipped: it stays Pending for Admin only, so a
// request is never auto-approved by a skip.
function settleUnresolvableSteps(approvalId) {
  const approval = db.prepare('SELECT * FROM approvals WHERE id = ?').get(approvalId);
  if (!approval || approval.status !== 'Pending') return;
  const steps = qualifyingSteps(approval);
  let idx = steps.findIndex(s => s.step_order === approval.current_step);
  while (idx >= 0 && idx < steps.length - 1 && isRequesterStep(steps[idx])) {
    const r = stepApprovers(steps[idx], approval.requested_by);
    if (r.users.length) break;
    logSkip(approvalId, steps[idx].step_order, 'Requester team step skipped: ' + r.reason);
    idx++;
  }
  if (idx >= 0 && steps[idx].step_order !== approval.current_step) moveToStep(approvalId, steps[idx].step_order);
}

// Best-effort "something is awaiting your approval" email, fired at every
// point an approval becomes actionable at its current step (a chain
// starting here; a step advancing or an InfoRequested review resuming are
// handled separately in routes/approvals.js, which already has the richer
// per-entity describeEntity()/ENTITY_LABELS this file deliberately doesn't
// duplicate - 200+ lines covering every entity type). This chokepoint
// version uses resolveEntityRef() above for the real document number where
// one exists, falling back to a plain '#'+id for the entity types that
// genuinely have no separate document number.
function notifyNewPendingStep(chainId, entityType, entityId, stepOrder, requestedBy) {
  try {
    const { sendMail } = require('./mailer');
    const { getWorkflowTemplate, renderTemplate } = require('./emailTemplates');
    const step = db.prepare(`SELECT * FROM approval_chain_steps WHERE chain_id = ? AND step_order = ?`).get(chainId, stepOrder);
    if (!step) return;
    const approvers = stepApprovers(step, requestedBy).users.filter(u => u.email);
    if (!approvers.length) return;
    const label = entityType.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
    const realRef = resolveEntityRef(entityType, entityId);
    const ref = realRef ? realRef : '#' + entityId;
    const tpl = getWorkflowTemplate('approval_alerts', 'action_pending');
    const approverName = approvers.length === 1 ? approvers[0].full_name : 'Team';
    const { subject, body } = renderTemplate(tpl, { approver_name: approverName, entity_label: label, ref, summary: '' });
    const emails = approvers.map(u => u.email);
    sendMail({ to: emails[0], cc: emails.slice(1), subject, text: body, skipDefaultCc: true, workflow: 'approval_alerts' }).catch(() => {});
  } catch (e) { /* best-effort - never let a notification failure affect the approval itself */ }
}

// Start an approval workflow for an entity. Looks up the chain by name,
// filters steps whose min_amount <= amount, and creates an `approvals` row
// at step 1 (lowest qualifying step_order).
function startApproval(chainName, entityType, entityId, amount, requestedBy) {
  const chain = db.prepare('SELECT * FROM approval_chains WHERE name = ?').get(chainName);
  if (!chain) throw new Error('Unknown approval chain: ' + chainName);
  const steps = db.prepare(`
    SELECT * FROM approval_chain_steps WHERE chain_id = ? AND min_amount <= ?
    ORDER BY step_order ASC
  `).all(chain.id, amount || 0);
  if (steps.length === 0) {
    // No approval needed - auto approve
    const info = db.prepare(`
      INSERT INTO approvals (chain_id, entity_type, entity_id, amount, current_step, status, requested_by)
      VALUES (?, ?, ?, ?, 0, 'Approved', ?)
    `).run(chain.id, entityType, entityId, amount || 0, requestedBy);
    return info.lastInsertRowid;
  }
  const info = db.prepare(`
    INSERT INTO approvals (chain_id, entity_type, entity_id, amount, current_step, status, requested_by, step_started_at)
    VALUES (?, ?, ?, ?, ?, 'Pending', ?, (datetime('now','localtime')))
  `).run(chain.id, entityType, entityId, amount || 0, steps[0].step_order, requestedBy);
  settleUnresolvableSteps(info.lastInsertRowid);
  const started = db.prepare('SELECT current_step FROM approvals WHERE id = ?').get(info.lastInsertRowid);
  notifyNewPendingStep(chain.id, entityType, entityId, started.current_step, requestedBy);
  return info.lastInsertRowid;
}

// Returns the qualifying steps (amount-filtered) for an approval's chain.
function qualifyingSteps(approval) {
  return db.prepare(`
    SELECT * FROM approval_chain_steps WHERE chain_id = ? AND min_amount <= ?
    ORDER BY step_order ASC
  `).all(approval.chain_id, approval.amount || 0);
}

function canAct(approval, user) {
  if (approval.status !== 'Pending') return false;
  const steps = qualifyingSteps(approval);
  const step = steps.find(s => s.step_order === approval.current_step);
  if (!step) return false;
  if (user.role_name === 'Admin') return true;
  return stepApprovers(step, approval.requested_by).users.some(u => u.id === user.id);
}

function act(approvalId, user, action, comment) {
  const approval = db.prepare('SELECT * FROM approvals WHERE id = ?').get(approvalId);
  if (!approval) throw new Error('Approval not found');
  if (!canAct(approval, user)) throw new Error('Not authorized to act on this approval at its current step');
  // A reviewer can pause the chain instead of approving/rejecting outright -
  // validated before anything is written, so a rejected (e.g. blank-note)
  // attempt never leaves a stray approval_actions row behind.
  if (action === 'InfoRequested' && (!comment || !comment.trim())) {
    throw new Error('Add a note describing what information is needed.');
  }

  // Maker-checker: approving a Sales Return credits stock, so its creator / submitter cannot approve it (Admin included).
  if (action === 'Approved' && approval.entity_type === 'sales_return') {
    const ret = db.prepare('SELECT created_by FROM sales_returns WHERE id = ?').get(approval.entity_id);
    if (user.id === approval.requested_by || user.id === ret?.created_by) {
      throw new Error('You created or submitted this Sales Return, so another Store HOD or Admin must approve it.');
    }
  }

  // A delegate acting for an away HOD: the action stays theirs (their own
  // user id) but says so. Admin is never a delegate entry.
  const steps = qualifyingSteps(approval);
  const asEntry = (stepRow) => user.role_name === 'Admin' ? null
    : stepApprovers(stepRow, approval.requested_by).users.find(u => u.id === user.id && u.acting_for);
  const cur = asEntry(steps.find(s => s.step_order === approval.current_step));
  const note = cur ? `Acting as delegate for ${cur.acting_for}` : null;
  db.prepare(`
    INSERT INTO approval_actions (approval_id, step_order, actor_user_id, action, comment)
    VALUES (?, ?, ?, ?, ?)
  `).run(approvalId, approval.current_step, user.id, action, note ? (comment ? `${note}: ${comment}` : note) : (comment || null));

  if (action === 'Rejected') {
    db.prepare(`UPDATE approvals SET status = 'Rejected' WHERE id = ?`).run(approvalId);
    return 'Rejected';
  }

  // The approval sits at its current step with status 'InfoRequested' (so it
  // drops out of pendingForUser() until the requester responds) rather than
  // moving forward or restarting the chain like a rejection does.
  if (action === 'InfoRequested') {
    db.prepare(`UPDATE approvals SET status = 'InfoRequested' WHERE id = ?`).run(approvalId);
    return 'InfoRequested';
  }

  let idx = steps.findIndex(s => s.step_order === approval.current_step) + 1;
  // Nobody approves twice in a row: a later step this same user would act on
  // again (e.g. a Supervisor step that fell back to the HOD, followed by the
  // HOD step) is logged as Skipped. Admin is never in a resolved set.
  while (idx < steps.length && stepApprovers(steps[idx], approval.requested_by).users.some(u => u.id === user.id)) {
    const d = asEntry(steps[idx]);
    logSkip(approvalId, steps[idx].step_order, `Already approved by ${user.full_name} at step ${approval.current_step}` + (d ? ` (acting as delegate for ${d.acting_for})` : ''));
    idx++;
  }
  const next = steps[idx];
  if (next) {
    moveToStep(approvalId, next.step_order);
    settleUnresolvableSteps(approvalId);
    return 'Pending';
  } else {
    db.prepare(`UPDATE approvals SET status = 'Approved' WHERE id = ?`).run(approvalId);
    return 'Approved';
  }
}

// The original requester answers a reviewer's InfoRequested note - resumes
// the SAME approval at the SAME step (unlike a rejection, which needs a
// brand new approval to be restarted from step 1), so it reappears in
// pendingForUser() for whoever had paused it.
function provideMoreInfo(approvalId, user, comment) {
  const approval = db.prepare('SELECT * FROM approvals WHERE id = ?').get(approvalId);
  if (!approval) throw new Error('Approval not found');
  if (approval.status !== 'InfoRequested') throw new Error('This request is not awaiting more information.');
  if (approval.requested_by !== user.id && user.role_name !== 'Admin') {
    throw new Error('Only the original requester can respond to this.');
  }
  db.prepare(`
    INSERT INTO approval_actions (approval_id, step_order, actor_user_id, action, comment)
    VALUES (?, ?, ?, 'InfoProvided', ?)
  `).run(approvalId, approval.current_step, user.id, comment || null);
  db.prepare(`UPDATE approvals SET status = 'Pending', step_started_at = (datetime('now','localtime')), last_escalated_at = NULL WHERE id = ?`).run(approvalId);
}

// List approvals currently awaiting action from this user's role
function pendingForUser(user) {
  const all = db.prepare(`SELECT * FROM approvals WHERE status = 'Pending'`).all();
  return all.filter(a => canAct(a, user));
}

module.exports = { stepApprovers, resolveRequesterHods, resolveRequesterSupervisors, startApproval, act, provideMoreInfo, canAct, pendingForUser, qualifyingSteps, resolveEntityRef };
