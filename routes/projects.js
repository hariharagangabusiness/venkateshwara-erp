const express = require('express');
const fs = require('fs');
const path = require('path');
const multer = require('multer');
const { db } = require('../db');
const { authRequired, requirePermission, requireRole, hasPermission } = require('../middleware/auth');
const { projectDeletePlan, deleteProject, cleanupPreview, cleanupDelete, makeSubProject } = require('../lib/projectDelete');
const { mainProject, takeSubCode } = require('../lib/mainProject');
const { nextMrNo } = require('../lib/materialRequests');
const { getProjectPlanSparesMode } = require('../lib/settings');
const {
  PIPELINE_STAGES, STAGE_LABELS: STAGE_LABELS_SERVER, createJobCardsForProject, combinedStagesForRole,
  NOT_APPLICABLE, excludeJobCard, includeJobCard, advanceProjectStatus, releaseDependents, recallBlocker,
  departmentCapacityByRange, planCapacityConflicts,
} = require('../lib/pipeline');
const { oversightRoleNames } = require('../lib/roleOversight');
const { makeUpload } = require('../lib/upload');
const { localDateStr } = require('../lib/dateUtil');
const { SO_CLOSED_SQL } = require('../lib/soItems');
const router = express.Router();
router.use(authRequired);

const { getUploadsSubdir, resolveUploadPath } = require('../lib/paths');
const uploadDir = getUploadsSubdir('job-cards');
const upload = makeUpload('job-cards', 15);

// A department's HOD/Supervisor (or Admin) can start/complete any card in
// their own department and allocate work within it; a regular team member
// can only act on a card specifically assigned to them. A user granted
// cross-department oversight (role_oversight - see lib/roleOversight.js,
// e.g. a unified Electrical & Service HOD) gets the same supervisor
// authority over that other stage too, without their own role changing.
function isSupervisorOf(user, stage) {
  if (user.role_name === 'Admin') return true;
  if (user.role_name === stage) return !!(user.is_supervisor || user.is_hod);
  // The Manufacturing HOD supervises every sub-process card too (Fitting,
  // Tacking, Welding, BuffingSandblast, Painting) - the combined queue is
  // meant to put them in charge of the whole chain, not just the parent card.
  if (user.role_name === 'Manufacturing' && (user.is_supervisor || user.is_hod) && combinedStagesForRole('Manufacturing').includes(stage)) return true;
  if (oversightRoleNames(db, user.id).includes(stage)) return true;
  return false;
}
function canActOn(user, jc) {
  return isSupervisorOf(user, jc.stage) || jc.assigned_to === user.id;
}

// The four flow gates that can refuse a status change on a card - explicit
// hand-off dependencies, the commercial PO-terms gate, the sequential
// handover rule, and a parent with still-open children - extracted from
// PATCH /job-cards/:id so this ONE helper decides both what that endpoint
// actually enforces and what the Project Detail view shows as a disabled
// button (GET /:id/job-cards), i.e. what the UI claims and what the server
// does can never drift apart. Permission itself (HOD vs assignee) is
// deliberately NOT part of this: PATCH keeps its own 403s for that, and the
// eligibility payload ships can_act/is_supervisor for the same purpose.
//
// Returns { reason, summary }, or null when the transition is allowed:
//   - reason  = the exact message PATCH has always returned (verbatim
//               wording, same order of checks: deps -> PO terms ->
//               handover -> open children), used as the disabled button's
//               tooltip and as the 400 body when the PATCH is attempted.
//   - summary = a one-line label (friendly stage names) for showing inline
//               under the disabled button, where the full sentence would be
//               too wide to read in a table cell.
function jobCardFlowBlockReason(jc, targetStatus) {
  if (!targetStatus) return null;

  // Explicit hand-off dependencies (routed-in cards): can't start until
  // every department this card depends on has completed its part.
  if (targetStatus !== 'Pending') {
    const openDeps = db.prepare(`
      SELECT jc2.stage FROM job_card_dependencies d JOIN job_cards jc2 ON jc2.id = d.depends_on_id
      WHERE d.job_card_id = ? AND jc2.status NOT IN ('Completed', ?) LIMIT 1
    `).get(jc.id, NOT_APPLICABLE);
    if (openDeps) {
      return {
        reason: `Cannot start this yet - still waiting on hand-off from ${openDeps.stage}.`,
        summary: `Waiting on hand-off from ${STAGE_LABELS_SERVER[openDeps.stage] || openDeps.stage}`,
      };
    }
  }

  // Commercial-terms gate (customer PO vs. the SO's own confirmed terms -
  // see lib/poTerms.js): a not-yet-started stage can't begin while there's
  // an unresolved mismatch between what the customer's PO says and what the
  // order itself records. Deliberately narrow - only the Pending ->
  // InProgress transition is blocked; a stage already InProgress runs to
  // completion unaffected, since this is a commercial risk to catch before
  // more work commits against the wrong terms, not something that should
  // interrupt physical work already underway.
  if (targetStatus === 'InProgress' && jc.status === 'Pending') {
    const project = db.prepare('SELECT sales_order_id FROM projects WHERE id = ?').get(jc.project_id);
    const so = project && project.sales_order_id
      ? db.prepare('SELECT order_no, po_terms_status FROM sales_orders WHERE id = ?').get(project.sales_order_id)
      : null;
    if (so && so.po_terms_status === 'MismatchPending') {
      return {
        reason: `Cannot start this stage - Sales Order ${so.order_no}'s customer PO terms don't match the order's own commercial terms. Resolve this on the Sales Orders page (accept the PO's terms or acknowledge the mismatch) before starting new work.`,
        summary: `Customer PO terms mismatch on ${so.order_no}`,
      };
    }
  }

  // Handover gate: within the same level, a stage can only start once every
  // earlier one has finished - this is meant for genuinely sequential chains
  // (top-level departments among themselves, or a department's own defined
  // sub-processes among themselves, e.g. Manufacturing's Fitting must finish
  // before Tacking starts). It must NOT apply to ad-hoc sub-assemblies
  // (is_adhoc=1, created via "Add Sub-Assembly") - those are independent,
  // parallel pieces of work an HOD hands out to different team members, not
  // a fixed hand-off chain, and were previously getting wrongly blocked
  // waiting on a sibling sub-assembly (reported as "waiting on handover from
  // Design" when a second Design sub-assembly was started before the first
  // one finished).
  if (targetStatus !== 'Pending' && jc.sequence != null && !jc.is_adhoc) {
    const blocking = db.prepare(`
      SELECT stage FROM job_cards
      WHERE project_id = ? AND sequence < ? AND status NOT IN ('Completed', ?) AND is_adhoc = 0
        AND parent_job_card_id IS ${jc.parent_job_card_id == null ? 'NULL' : '?'}
      ORDER BY sequence LIMIT 1
    `).get(...(jc.parent_job_card_id == null ? [jc.project_id, jc.sequence, NOT_APPLICABLE] : [jc.project_id, jc.sequence, NOT_APPLICABLE, jc.parent_job_card_id]));
    if (blocking) {
      return {
        reason: `Cannot start this stage yet - waiting on handover from ${blocking.stage}.`,
        summary: `Waiting on handover from ${STAGE_LABELS_SERVER[blocking.stage] || blocking.stage}`,
      };
    }
  }

  // A department with sub-processes (e.g. Manufacturing) can't be marked
  // Completed until every one of its own sub-process/sub-assembly cards is.
  if (targetStatus === 'Completed') {
    const openChildren = db.prepare(`SELECT COUNT(*) as n FROM job_cards WHERE parent_job_card_id = ? AND status NOT IN ('Completed', ?)`).get(jc.id, NOT_APPLICABLE).n;
    if (openChildren > 0) {
      return {
        reason: `Cannot complete this stage yet - ${openChildren} sub-process(es)/sub-assembly(ies) still pending.`,
        summary: `${openChildren} sub-process(es)/sub-assembly(ies) still open`,
      };
    }
  }

  return null;
}

// Per-viewer action eligibility for one card, computed server-side for the
// Project Detail view: which status buttons this viewer may actually see
// live, and - when a gate blocks one - the server's own reason to show
// beside it. The frontend never infers handover/dependency/PO-terms state;
// it only renders what this returns, so a row can't offer a "Start Work"
// the PATCH would then refuse (and a sequential sub-process shows its
// blocker up front instead of failing only after the click).
function jobCardActionEligibility(user, jc) {
  const is_supervisor = isSupervisorOf(user, jc.stage);
  const can_act = canActOn(user, jc);
  const act = (targetStatus) => {
    // No permission, or a finished card, offers nothing: the viewer gets
    // can_act/status for that decision (the UI falls back to Open only, or
    // "Not assigned to you"), so there's no per-gate reason to show.
    if (!can_act || jc.status === 'Completed') return { allowed: false, blocked_reason: null, blocked_summary: null };
    const block = jobCardFlowBlockReason(jc, targetStatus);
    return {
      allowed: !block,
      blocked_reason: block ? block.reason : null,
      blocked_summary: block ? block.summary : null,
    };
  };
  return {
    can_act,
    is_supervisor,
    actions: {
      start: act('InProgress'),    // Pending/OnHold -> InProgress
      complete: act('Completed'),  // InProgress/OnHold -> Completed
      hold: act('OnHold'),
    },
  };
}

router.get('/pipeline-stages', (req, res) => res.json(PIPELINE_STAGES));

router.get('/', (req, res) => {
  res.json(db.prepare(`
    SELECT p.*, so.order_no, so.order_no as sales_order_no, so.annexure_path, c.name as client_name, u.full_name as pm_name,
      (SELECT 1 FROM attachments a WHERE a.entity_type = 'sales_order' AND a.entity_id = p.sales_order_id AND a.document_type = 'approved_ga_drawing' LIMIT 1) IS NOT NULL AS has_approved_ga,
      COALESCE(so.order_type, 'Standard') = 'Spares' AS is_spares,
      (SELECT 1 FROM fg_dispatches fd WHERE fd.sales_order_id = p.sales_order_id AND fd.status = 'Dispatched' LIMIT 1) IS NOT NULL AS is_dispatched,
      COALESCE(so.status, '') = 'Cancelled' AS order_cancelled,
      COALESCE(so.status, '') IN (${SO_CLOSED_SQL}) AS order_closed
    FROM projects p
    LEFT JOIN sales_orders so ON so.id = p.sales_order_id
    LEFT JOIN clients c ON c.id = so.client_id
    LEFT JOIN users u ON u.id = p.pm_id
    ORDER BY p.id DESC
  `).all());
});

// Manual creation only. Projects raised by a Sales Order / Offer confirmation do not come through here.
router.post('/', requirePermission('project.create'), (req, res) => {
  const { sales_order_id, start_date, target_date } = req.body;
  const title = String(req.body.title || '').trim();
  if (!title) return res.status(400).json({ error: 'Enter a project title.' });
  if (sales_order_id) {
    if (!db.prepare('SELECT 1 FROM sales_orders WHERE id = ?').get(sales_order_id)) return res.status(400).json({ error: 'That Sales Order does not exist.' });
    const existing = mainProject(sales_order_id);
    if (existing) return res.status(409).json({ error: `This Sales Order already has its Main Project ${existing.project_code}. Add a Sub-Project under it instead.` });
  }
  const code = 'PRJ-' + Date.now();
  const info = db.prepare(`
    INSERT INTO projects (project_code, sales_order_id, title, pm_id, start_date, target_date)
    VALUES (?,?,?,?,?,?)
  `).run(code, sales_order_id || null, title, req.user.id, start_date, target_date);
  // auto-create the full two-level job-card tree (top-level departments,
  // plus nested sub-process cards for any department that has them)
  createJobCardsForProject(db, info.lastInsertRowid);
  res.json({ id: info.lastInsertRowid, project_code: code });
});

// Sub-Project: same order (so same client) as its parent, its own pipeline; unticked departments are Not Applicable.
router.post('/:id/sub-projects', requirePermission('project.create'), (req, res) => {
  const parent = db.prepare('SELECT * FROM projects WHERE id = ?').get(req.params.id);
  if (!parent) return res.status(404).json({ error: 'Not found' });
  if (parent.parent_project_id) return res.status(400).json({ error: 'A Sub-Project cannot have its own Sub-Projects.' });
  const title = String(req.body.title || '').trim();
  if (!title) return res.status(400).json({ error: 'Enter a Sub-Project title.' });
  const excluded = Array.isArray(req.body.excluded_stages) ? req.body.excluded_stages : [];
  if (PIPELINE_STAGES.every(s => excluded.includes(s))) return res.status(400).json({ error: 'Tick at least one department.' });
  const result = db.transaction(() => {
    const code = takeSubCode(parent);
    const id = db.prepare(`INSERT INTO projects (project_code, parent_project_id, sales_order_id, title, pm_id, start_date) VALUES (?,?,?,?,?,?)`)
      .run(code, parent.id, parent.sales_order_id, title, req.user.id, localDateStr()).lastInsertRowid;
    createJobCardsForProject(db, id);
    return { id, project_code: code };
  })();
  // Outside the transaction above: excludeJobCard opens its own, and they cannot nest.
  db.prepare('SELECT id, stage FROM job_cards WHERE project_id = ? AND parent_job_card_id IS NULL').all(result.id)
    .filter(c => excluded.includes(c.stage)).forEach(c => excludeJobCard(db, c.id, req.user.id));
  res.json(result);
});

// ---- Admin cleanup of blank / duplicate projects (literal routes: keep above /:id ones) ----
router.get('/cleanup', requireRole('Admin'), (req, res) => res.json(cleanupPreview()));
router.post('/cleanup/delete', requireRole('Admin'), (req, res) => {
  const reason = String(req.body.reason || '').trim();
  if (!reason) return res.status(400).json({ error: 'Give a reason for the cleanup.' });
  if (!Array.isArray(req.body.ids) || !req.body.ids.length) return res.status(400).json({ error: 'Tick at least one project.' });
  res.json(cleanupDelete(req.body.ids, req.user.id, reason));
});
router.patch('/:id/title', requireRole('Admin'), (req, res) => {
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(req.params.id);
  if (!project) return res.status(404).json({ error: 'Not found' });
  const title = String(req.body.title || '').trim();
  if (!title) return res.status(400).json({ error: 'Enter a project title.' });
  db.prepare('UPDATE projects SET title = ? WHERE id = ?').run(title, project.id);
  db.prepare('INSERT INTO audit_log (user_id, action, entity_type, entity_id, details) VALUES (?,?,?,?,?)').run(req.user.id, 'project_renamed', 'project', project.id, `${project.title || '(blank)'} -> ${title}`);
  res.json({ ok: true });
});
router.post('/:id/make-sub', requireRole('Admin'), (req, res) => {
  const reason = String(req.body.reason || '').trim();
  if (!reason) return res.status(400).json({ error: 'Give a reason.' });
  const result = makeSubProject(req.params.id, req.body.parent_id, req.user.id, reason);
  if (result.error) return res.status(400).json(result);
  res.json(result);
});

router.get('/:id/delete-check', requireRole('Admin'), (req, res) => {
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(req.params.id);
  if (!project) return res.status(404).json({ error: 'Not found' });
  res.json(projectDeletePlan(project));
});
router.delete('/:id', requireRole('Admin'), (req, res) => {
  const reason = String((req.body && req.body.reason) || '').trim();
  if (!reason) return res.status(400).json({ error: 'Give a reason for deleting this project.' });
  if (!db.prepare('SELECT 1 FROM projects WHERE id = ?').get(req.params.id)) return res.status(404).json({ error: 'Not found' });
  const result = deleteProject(req.params.id, req.user.id, reason);
  if (result.blockers.length) return res.status(409).json({ error: 'This project cannot be deleted: ' + result.blockers.map(([l, n]) => `${l}: ${n}`).join(', ') + '.', blockers: result.blockers });
  res.json({ ok: true });
});

router.patch('/:id/status', requirePermission('project.manage'), (req, res) => {
  db.prepare('UPDATE projects SET status = ? WHERE id = ?').run(req.body.status, req.params.id);
  res.json({ ok: true });
});

// ===================== Targets sheet (PM top-level planning) =====================
router.get('/by-sales-order/:soId', (req, res) => {
  const project = db.prepare(`
    SELECT p.*, so.order_no, so.annexure_path, c.name as client_name,
      (SELECT 1 FROM attachments a WHERE a.entity_type = 'sales_order' AND a.entity_id = p.sales_order_id AND a.document_type = 'approved_ga_drawing' LIMIT 1) IS NOT NULL AS has_approved_ga
    FROM projects p
    JOIN sales_orders so ON so.id = p.sales_order_id
    LEFT JOIN clients c ON c.id = so.client_id
    WHERE p.sales_order_id = ? AND p.parent_project_id IS NULL ORDER BY p.id LIMIT 1
  `).get(req.params.soId);
  if (!project) return res.json({ project: null, jobCards: [] });
  const jobCards = db.prepare(`
    SELECT jc.*, u.full_name as assigned_to_name FROM job_cards jc LEFT JOIN users u ON u.id = jc.assigned_to
    WHERE jc.project_id = ? AND jc.parent_job_card_id IS NULL ORDER BY COALESCE(jc.sequence, jc.id)
  `).all(project.id);
  res.json({ project, jobCards });
});

// Pure date-cascade math, pulled out of PUT /:id/plan's transaction so the
// capacity-conflict check below can see each stage's proposed window before
// anything is written. stages: [{id, duration_days, parallel_with_previous}]
// in the order the user wants them to run. A stage with
// parallel_with_previous=true starts on the same day as the stage
// immediately above it (instead of waiting for it to finish) - the two run
// as one "group"; the next stage that is NOT marked parallel starts the day
// after the latest of that group's end dates, whichever ran longest. The
// first stage can never be parallel (there's nothing above it to run
// alongside).
function cascadePlanDates(startDate, stages) {
  let groupStart = new Date(startDate + 'T00:00:00'); // start date of the current parallel group
  let groupEnd = null;                                 // latest end date reached within that group
  const computed = stages.map((s, i) => {
    const days = Math.max(1, Number(s.duration_days) || 1);
    const isParallel = !!s.parallel_with_previous && i > 0;
    if (!isParallel) {
      if (groupEnd) {
        groupStart = new Date(groupEnd);
        groupStart.setDate(groupStart.getDate() + 1);
      }
      groupEnd = null; // starting a fresh group
    }
    const plannedStart = localDateStr(groupStart);
    const end = new Date(groupStart);
    end.setDate(end.getDate() + days - 1);
    const plannedEnd = localDateStr(end);
    if (!groupEnd || end > groupEnd) groupEnd = end;
    return { id: s.id, duration_days: days, parallel_with_previous: isParallel, planned_start: plannedStart, planned_end: plannedEnd, sequence: i + 1 };
  });
  return { computed, targetDate: localDateStr(groupEnd) };
}

// True when a project's own Sales Order was confirmed from a Spares-format
// Offer (offers.offer_format) - the project row itself carries no flag of
// its own, so this traces projects.sales_order_id -> the offer that
// confirmed it. A project with no linked Sales Order, or an SO with no
// linked Offer (e.g. created directly), is never Spares.
function isSparesProject(projectId) {
  const row = db.prepare(`
    SELECT so.id FROM projects p
    JOIN sales_orders so ON so.id = p.sales_order_id
    WHERE p.id = ? AND so.order_type = 'Spares'
  `).get(projectId);
  return !!row;
}

// Gates Plan/Edit Department Targets (the save route and its dry-run
// preview). project.manage (PM/Admin) always passes, unchanged. A holder
// of the newer project.plan_spares permission (2026-11-14, Admin-grantable
// via Role Permissions, for team members who need to plan Spares orders
// specifically without full project.manage) passes too, but only when
// either the Admin-configured scope is 'same_as_manage' (full reach, same
// as project.manage) or the project being planned is actually Spares-type -
// a Standard project still 403s for a plan_spares-only holder either way.
function requirePlanAccess(req, res, next) {
  if (hasPermission(req.user, 'project.manage')) return next();
  if (hasPermission(req.user, 'project.plan_spares')) {
    if (getProjectPlanSparesMode() === 'same_as_manage' || isSparesProject(req.params.id)) return next();
  }
  return res.status(403).json({ error: 'Access denied: missing permission project.manage,project.plan_spares' });
}

// Same rule as requirePlanAccess, but for a route whose :id is a job
// card's own id, not a project id (Exclude/Include below) - resolves the
// job card's project first, then applies the identical check.
function requirePlanAccessForJobCard(req, res, next) {
  const jc = db.prepare('SELECT project_id FROM job_cards WHERE id = ?').get(req.params.id);
  if (!jc) return res.status(404).json({ error: 'Job card not found' });
  if (hasPermission(req.user, 'project.manage')) return next();
  if (hasPermission(req.user, 'project.plan_spares')) {
    if (getProjectPlanSparesMode() === 'same_as_manage' || isSparesProject(jc.project_id)) return next();
  }
  return res.status(403).json({ error: 'Access denied: missing permission project.manage,project.plan_spares' });
}

router.put('/:id/plan', requirePlanAccess, (req, res) => {
  const { start_date, stages, confirm } = req.body;
  if (!start_date || !Array.isArray(stages) || !stages.length) {
    return res.status(400).json({ error: 'start_date and a non-empty stages array are required' });
  }
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(req.params.id);
  if (!project) return res.status(404).json({ error: 'Project not found' });

  const { computed, targetDate } = cascadePlanDates(start_date, stages);

  // Soft capacity warning (never a hard block): if any stage's proposed
  // window would bring its department to 3+ overlapping projects, let the
  // PM confirm before actually saving rather than silently overloading a
  // department. `confirm: true` on the request is what a resubmit-after-
  // the-warning looks like.
  if (!confirm) {
    const stageById = {};
    db.prepare('SELECT id, stage FROM job_cards WHERE project_id = ? AND parent_job_card_id IS NULL').all(project.id)
      .forEach(r => { stageById[r.id] = r.stage; });
    const stagePlans = computed.map(c => ({ stage: stageById[c.id], planned_start: c.planned_start, planned_end: c.planned_end }));
    const conflicts = planCapacityConflicts(db, project.id, stagePlans);
    if (conflicts.length) {
      const byStage = {};
      conflicts.forEach(c => {
        (byStage[c.stage] = byStage[c.stage] || { stage: c.stage, stageLabel: STAGE_LABELS_SERVER[c.stage] || c.stage, dates: [] })
          .dates.push({ date: c.date, existingCount: c.existingCount, existingProjects: c.existingProjects });
      });
      return res.status(409).json({ conflict: true, conflicts: Object.values(byStage) });
    }
  }

  const tx = db.transaction(() => {
    computed.forEach(c => {
      db.prepare(`UPDATE job_cards SET duration_days = ?, planned_start = ?, planned_end = ?, sequence = ?, parallel_with_previous = ? WHERE id = ? AND project_id = ? AND parent_job_card_id IS NULL`)
        .run(c.duration_days, c.planned_start, c.planned_end, c.sequence, c.parallel_with_previous ? 1 : 0, c.id, project.id);
    });
    db.prepare('UPDATE projects SET target_date = ? WHERE id = ?').run(targetDate, project.id);
  });
  tx();

  const jobCards = db.prepare(`
    SELECT jc.*, u.full_name as assigned_to_name FROM job_cards jc LEFT JOIN users u ON u.id = jc.assigned_to
    WHERE jc.project_id = ? AND jc.parent_job_card_id IS NULL ORDER BY COALESCE(jc.sequence, jc.id)
  `).all(project.id);
  res.json({ ok: true, targetDate, jobCards });
});

// Department capacity calendar - how many projects a department has
// scheduled on each date over [from, to]. Backs both the Targets sheet's
// plan editor (one department/date-range at a time, derived from the plan
// currently being drafted) and the standalone Department Capacity page
// (every department, a chosen month). Gated the same as planning itself -
// this exists for Project Management, same as the Targets sheet it serves.
router.get('/capacity-calendar', requirePermission('project.manage'), (req, res) => {
  const { from, to, stage } = req.query;
  if (!from || !to) return res.status(400).json({ error: 'from and to query params are required' });
  const stages = stage ? [stage] : PIPELINE_STAGES;
  const result = {};
  stages.forEach(s => { result[s] = departmentCapacityByRange(db, s, from, to); });
  res.json(result);
});

// Dry-run of PUT /:id/plan's own date cascade (writes nothing) - lets the
// plan editor show each department's real availability over the exact
// window this draft plan would actually produce, before the PM commits to
// it. Same request shape as the save ({start_date, stages}).
router.post('/:id/plan/preview', requirePlanAccess, (req, res) => {
  const { start_date, stages } = req.body;
  if (!start_date || !Array.isArray(stages) || !stages.length) {
    return res.status(400).json({ error: 'start_date and a non-empty stages array are required' });
  }
  const project = db.prepare('SELECT id FROM projects WHERE id = ?').get(req.params.id);
  if (!project) return res.status(404).json({ error: 'Project not found' });

  const { computed, targetDate } = cascadePlanDates(start_date, stages);
  const stageById = {};
  db.prepare('SELECT id, stage FROM job_cards WHERE project_id = ? AND parent_job_card_id IS NULL').all(project.id)
    .forEach(r => { stageById[r.id] = r.stage; });

  const departments = computed.map(c => {
    const stage = stageById[c.id];
    return {
      stage, stageLabel: STAGE_LABELS_SERVER[stage] || stage,
      planned_start: c.planned_start, planned_end: c.planned_end,
      days: departmentCapacityByRange(db, stage, c.planned_start, c.planned_end, project.id),
    };
  });
  res.json({ targetDate, departments });
});

// Handover-gate preview for the UI: same rule PATCH /job-cards/:id enforces
// (earlier same-level sequential card not Completed/NotApplicable, is_adhoc=0),
// so a button can be disabled up front instead of failing on click.
const blockingStmt = db.prepare(`
  SELECT stage, title FROM job_cards
  WHERE project_id = ? AND sequence < ? AND status NOT IN ('Completed', ?) AND is_adhoc = 0
    AND parent_job_card_id IS ? ORDER BY sequence LIMIT 1
`);
function withBlockedBy(cards) {
  return cards.map(c => {
    if (c.is_adhoc || c.sequence == null) return c;
    const b = blockingStmt.get(c.project_id, c.sequence, NOT_APPLICABLE, c.parent_job_card_id ?? null);
    return b ? { ...c, blocked_by: b.stage, blocked_by_task_name: b.title || b.stage } : c;
  });
}

// ---- Job cards (per-department work items) ----
// Top-level stage cards for a project, each with its children (sub-processes
// and HOD-created sub-assemblies) nested under it - who allocated/started/
// completed what, at a glance, from the project's own detail view, instead
// of only being visible inside that department's own Job Cards workbench.
// Every card (parent AND child) also carries its per-viewer action
// eligibility (can_act/is_supervisor + actions.start/complete/hold with the
// server's own blocked reason) so the Project Detail view can render
// handover/dependency/PO-terms-aware disabled buttons instead of guessing -
// see jobCardActionEligibility() above.
router.get('/:id/job-cards', (req, res) => {
  const cards = db.prepare(`
    SELECT jc.*, u.full_name as assigned_to_name, c.name as client_name,
      (SELECT COUNT(*) FROM job_cards child WHERE child.parent_job_card_id = jc.id AND child.status != 'NotApplicable') as child_count
    FROM job_cards jc LEFT JOIN users u ON u.id = jc.assigned_to
    LEFT JOIN projects p ON p.id = jc.project_id
    LEFT JOIN sales_orders so ON so.id = p.sales_order_id
    LEFT JOIN clients c ON c.id = so.client_id
    WHERE jc.project_id = ? AND jc.parent_job_card_id IS NULL ORDER BY COALESCE(jc.sequence, jc.id)
  `).all(req.params.id);
  const children = db.prepare(`
    SELECT jc.*, u.full_name as assigned_to_name, c.name as client_name
    FROM job_cards jc LEFT JOIN users u ON u.id = jc.assigned_to
    LEFT JOIN projects p ON p.id = jc.project_id
    LEFT JOIN sales_orders so ON so.id = p.sales_order_id
    LEFT JOIN clients c ON c.id = so.client_id
    WHERE jc.project_id = ? AND jc.parent_job_card_id IS NOT NULL ORDER BY COALESCE(jc.sequence, jc.id)
  `).all(req.params.id);
  const byParent = {};
  children.forEach(c => { (byParent[c.parent_job_card_id] = byParent[c.parent_job_card_id] || []).push(c); });
  // withBlockedBy first (blocked_by metadata), then this viewer's own action
  // eligibility - both ride on the same payload: blocked_by says WHICH stage
  // is ahead in the handover chain, actions.* says which buttons may be
  // shown live for this particular viewer and why not when they can't.
  const withEligibility = c => ({ ...c, ...jobCardActionEligibility(req.user, c) });
  res.json(withBlockedBy(cards).map(c => ({
    ...withEligibility(c),
    children: withBlockedBy(byParent[c.id] || []).map(withEligibility),
  })));
});

router.get('/job-cards/mine', (req, res) => {
  // Department-scoped work queue (this doubles as "each department's own
  // tab" - a department's users only ever see their own department's
  // cards here). Includes: the department's regular pipeline stage(s) -
  // for Manufacturing, that means the parent stage AND every sub-process
  // (Fitting/Tacking/Welding/BuffingSandblast/Painting) combined into one
  // queue, so a sub-process login isn't limited to a narrow sliver - plus
  // any stage(s) belonging to a role this user has been granted
  // cross-department oversight of (role_oversight - e.g. a unified
  // Electrical & Service HOD also sees Electrical's queue here), plus
  // HOD-created sub-assemblies within it, and hand-off cards routed in from
  // another department. Only surfaced once released (planned_start set).
  const stages = combinedStagesForRole(req.user.role_name)
    .concat(oversightRoleNames(db, req.user.id).flatMap(combinedStagesForRole));
  const placeholders = stages.map(() => '?').join(',');
  const cards = db.prepare(`
    SELECT jc.*, p.project_code, p.title as project_title, c.name as client_name,
      (SELECT COUNT(*) FROM job_cards child WHERE child.parent_job_card_id = jc.id AND child.status != 'NotApplicable') as child_count
    FROM job_cards jc JOIN projects p ON p.id = jc.project_id
    LEFT JOIN sales_orders so ON so.id = p.sales_order_id
    LEFT JOIN clients c ON c.id = so.client_id
    WHERE (jc.stage IN (${placeholders}) OR jc.assigned_to = ?) AND jc.planned_start IS NOT NULL AND jc.status != 'NotApplicable'
    ORDER BY COALESCE(jc.sequence, jc.id) ASC
  `).all(...stages, req.user.id);
  const withPerms = withBlockedBy(cards).map(c => ({ ...c, can_act: canActOn(req.user, c), is_supervisor: isSupervisorOf(req.user, c.stage) }));
  res.json(withPerms);
});

// Sidebar "pending count" badge (2026-10-14) - mirrors job-cards/mine's own
// WHERE clause exactly (same department-scoped queue), just a COUNT and
// excluding Completed, so the figure always matches what that page itself
// would show once expanded.
router.get('/job-cards/my-pending-count', (req, res) => {
  const stages = combinedStagesForRole(req.user.role_name)
    .concat(oversightRoleNames(db, req.user.id).flatMap(combinedStagesForRole));
  const placeholders = stages.map(() => '?').join(',');
  const row = db.prepare(`
    SELECT COUNT(*) as count FROM job_cards jc
    WHERE (jc.stage IN (${placeholders}) OR jc.assigned_to = ?) AND jc.planned_start IS NOT NULL
      AND jc.status NOT IN ('NotApplicable', 'Completed')
  `).get(...stages, req.user.id);
  res.json({ count: row.count });
});

// One department's full queue, across every project - not filtered down to
// "assigned to me". Backs the separate per-department Job Cards tabs that
// Admin/PM see (one tab per department, so they can watch every
// department's work without switching logins), same shape as job-cards/mine.
router.get('/job-cards/by-stage/:stage', requirePermission('project.manage'), (req, res) => {
  const stages = combinedStagesForRole(req.params.stage);
  const placeholders = stages.map(() => '?').join(',');
  const cards = db.prepare(`
    SELECT jc.*, p.project_code, p.title as project_title, c.name as client_name,
      (SELECT COUNT(*) FROM job_cards child WHERE child.parent_job_card_id = jc.id AND child.status != 'NotApplicable') as child_count
    FROM job_cards jc JOIN projects p ON p.id = jc.project_id
    LEFT JOIN sales_orders so ON so.id = p.sales_order_id
    LEFT JOIN clients c ON c.id = so.client_id
    WHERE jc.stage IN (${placeholders}) AND jc.planned_start IS NOT NULL AND jc.status != 'NotApplicable'
    ORDER BY COALESCE(jc.sequence, jc.id) ASC
  `).all(...stages);
  const withPerms = withBlockedBy(cards).map(c => ({ ...c, can_act: canActOn(req.user, c), is_supervisor: isSupervisorOf(req.user, c.stage) }));
  res.json(withPerms);
});

// ===================== Department HOD workbench =====================

// Full detail for one job card: parent info, children, attachments, comments.
router.get('/job-cards/:id/detail', (req, res) => {
  const jc = db.prepare(`
    SELECT jc.*, u.full_name as assigned_to_name, c.name as client_name,
      so.id as so_id, so.annexure_path as so_annexure_path, so.order_no as so_order_no,
      (SELECT 1 FROM attachments a WHERE a.entity_type = 'sales_order' AND a.entity_id = so.id AND a.document_type = 'approved_ga_drawing' LIMIT 1) IS NOT NULL AS has_approved_ga
    FROM job_cards jc LEFT JOIN users u ON u.id = jc.assigned_to
    LEFT JOIN projects p ON p.id = jc.project_id
    LEFT JOIN sales_orders so ON so.id = p.sales_order_id
    LEFT JOIN clients c ON c.id = so.client_id
    WHERE jc.id = ?
  `).get(req.params.id);
  if (!jc) return res.status(404).json({ error: 'Not found' });
  const children = db.prepare(`
    SELECT jc.*, u.full_name as assigned_to_name FROM job_cards jc LEFT JOIN users u ON u.id = jc.assigned_to
    WHERE jc.parent_job_card_id = ? ORDER BY COALESCE(jc.sequence, jc.id)
  `).all(jc.id);
  const attachments = db.prepare(`
    SELECT a.*, u.full_name as uploaded_by_name FROM job_card_attachments a LEFT JOIN users u ON u.id = a.uploaded_by
    WHERE a.job_card_id = ? ORDER BY a.id DESC
  `).all(jc.id);
  const comments = db.prepare(`
    SELECT c.*, u.full_name as user_name FROM job_card_comments c LEFT JOIN users u ON u.id = c.user_id
    WHERE c.job_card_id = ? ORDER BY c.id ASC
  `).all(jc.id);
  const dependsOn = db.prepare(`
    SELECT jc.id, jc.stage, jc.title, jc.status FROM job_card_dependencies d
    JOIN job_cards jc ON jc.id = d.depends_on_id WHERE d.job_card_id = ?
  `).all(jc.id);
  // For each department this card was routed from, pull that source card's
  // own comment trail too - so whoever picks this up downstream can see
  // what the previous department actually noted/actioned, not just that a
  // handoff happened. Carries the full trail across a chain of hand-offs
  // (A routes to B, B routes to C) since each hop's detail call re-derives
  // it the same way.
  dependsOn.forEach(d => {
    d.comments = db.prepare(`
      SELECT c.*, u.full_name as user_name FROM job_card_comments c LEFT JOIN users u ON u.id = c.user_id
      WHERE c.job_card_id = ? ORDER BY c.id ASC
    `).all(d.id);
  });
  const routedTo = db.prepare(`
    SELECT jc.id, jc.stage, jc.title, jc.status FROM job_card_dependencies d
    JOIN job_cards jc ON jc.id = d.job_card_id WHERE d.depends_on_id = ?
  `).all(jc.id);
  // The project's own planned top-level sequence (2026-10-16) - shown as a
  // "Pipeline view" in the Route to Department form, so whoever's about to
  // manually route a card can see at a glance who's already in line to get
  // this department's work through the normal flow, before picking a target
  // the server would reject anyway (see POST /job-cards/:id/route-to).
  const plannedSequence = db.prepare(`
    SELECT stage, status, sequence FROM job_cards
    WHERE project_id = ? AND parent_job_card_id IS NULL AND is_adhoc = 0
    ORDER BY COALESCE(sequence, id)
  `).all(jc.project_id);
  res.json({
    jobCard: jc, children, attachments, comments, dependsOn, routedTo, plannedSequence,
    canAct: canActOn(req.user, jc), isSupervisor: isSupervisorOf(req.user, jc.stage),
  });
});

router.put('/job-cards/:id/subplan', requirePermission('job_card.manage'), (req, res) => {
  const parent = db.prepare('SELECT * FROM job_cards WHERE id = ?').get(req.params.id);
  if (!parent) return res.status(404).json({ error: 'Not found' });
  if (req.user.role_name !== parent.stage && req.user.role_name !== 'Admin') {
    return res.status(403).json({ error: `Only the ${parent.stage} department can plan its own sub-processes.` });
  }
  if (!parent.planned_start) {
    return res.status(400).json({ error: 'The Project Manager has not released this department yet - it has no target window set.' });
  }
  const { start_date, stages } = req.body; // stages: [{id, duration_days}]
  if (!start_date || !Array.isArray(stages) || !stages.length) {
    return res.status(400).json({ error: 'start_date and a non-empty stages array are required' });
  }

  const tx = db.transaction(() => {
    let cursor = new Date(start_date + 'T00:00:00');
    stages.forEach((s, i) => {
      const days = Math.max(1, Number(s.duration_days) || 1);
      const plannedStart = localDateStr(cursor);
      const end = new Date(cursor);
      end.setDate(end.getDate() + days - 1);
      const plannedEnd = localDateStr(end);
      db.prepare(`UPDATE job_cards SET duration_days = ?, planned_start = ?, planned_end = ?, sequence = ? WHERE id = ? AND parent_job_card_id = ?`)
        .run(days, plannedStart, plannedEnd, i + 1, s.id, parent.id);
      cursor = new Date(end);
      cursor.setDate(cursor.getDate() + 1);
    });
    const overallEnd = new Date(cursor);
    overallEnd.setDate(overallEnd.getDate() - 1);
    return localDateStr(overallEnd);
  });
  const subTargetDate = tx();

  const children = db.prepare(`
    SELECT jc.*, u.full_name as assigned_to_name FROM job_cards jc LEFT JOIN users u ON u.id = jc.assigned_to
    WHERE jc.parent_job_card_id = ? ORDER BY COALESCE(jc.sequence, jc.id)
  `).all(parent.id);
  res.json({ ok: true, subTargetDate, children });
});

// Parent + its sub-process children, for the sub-plan screen to render
// before anything's been scheduled yet (openSubPlan in public/js/app.js -
// it needs this before the PUT above has ever run for this parent, e.g. to
// show/exclude sub-stages before the Manufacturing HOD has planned dates).
router.get('/job-cards/:id/children', (req, res) => {
  const parent = db.prepare('SELECT * FROM job_cards WHERE id = ?').get(req.params.id);
  if (!parent) return res.status(404).json({ error: 'Not found' });
  const children = db.prepare(`
    SELECT jc.*, u.full_name as assigned_to_name FROM job_cards jc LEFT JOIN users u ON u.id = jc.assigned_to
    WHERE jc.parent_job_card_id = ? ORDER BY COALESCE(jc.sequence, jc.id)
  `).all(parent.id);
  res.json({ parent, children });
});

// ---- Exclude / re-include a stage from a project's flow ----
// A project doesn't necessarily need every one of the fixed pipeline's
// stages (a bought-out/trading order only needs Purchase + Store), and
// Manufacturing doesn't necessarily need all 5 of its sub-processes either.
// See lib/pipeline.js's excludeJobCard/includeJobCard for the actual rules
// (only while still Pending, cascades to a still-Pending stage's own
// children, reversible any time). Works on either a top-level stage id or
// an individual sub-stage id - the same two routes cover both, since the
// Targets sheet and the sub-plan screen both just pass a job_cards.id.
router.put('/job-cards/:id/exclude', requirePlanAccessForJobCard, (req, res) => {
  try {
    excludeJobCard(db, req.params.id, req.user.id);
    res.json({ ok: true });
  } catch (e) { res.status(400).json({ error: e.message }); }
});
router.put('/job-cards/:id/include', requirePlanAccessForJobCard, (req, res) => {
  try {
    includeJobCard(db, req.params.id);
    res.json({ ok: true });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

// HOD/Supervisor adds an ad-hoc sub-assembly under their own department's
// card for this project (e.g. "Hopper Sub-Assembly", "Frame Sub-Assembly"),
// released immediately (it's created mid-flight, after the department was
// already released, so there's no PM step to wait on).
router.post('/job-cards/:id/subassemblies', requirePermission('job_card.manage'), (req, res) => {
  const parent = db.prepare('SELECT * FROM job_cards WHERE id = ?').get(req.params.id);
  if (!parent) return res.status(404).json({ error: 'Not found' });
  if (!isSupervisorOf(req.user, parent.stage)) {
    return res.status(403).json({ error: `Only the ${parent.stage} HOD/Supervisor can add sub-assemblies here.` });
  }
  const { title, duration_days } = req.body;
  if (!title) return res.status(400).json({ error: 'title is required' });
  const nextSeq = (db.prepare('SELECT MAX(sequence) as m FROM job_cards WHERE parent_job_card_id = ?').get(parent.id).m || 0) + 1;
  const today = localDateStr();
  const days = Math.max(1, Number(duration_days) || 7);
  const end = new Date(today + 'T00:00:00');
  end.setDate(end.getDate() + days - 1);
  const info = db.prepare(`
    INSERT INTO job_cards (project_id, stage, status, parent_job_card_id, title, is_adhoc, sequence, planned_start, planned_end, duration_days)
    VALUES (?, ?, 'Pending', ?, ?, 1, ?, ?, ?, ?)
  `).run(parent.project_id, parent.stage, parent.id, title, nextSeq, today, localDateStr(end), days);
  res.json({ id: info.lastInsertRowid });
});

// HOD/Supervisor hands off completed work to one or more OTHER departments
// at once (e.g. Design finishing releases BOM to Purchase, cut/bend files
// to Laser & Bending, and drawings to Electrical, all in parallel) - not
// limited to "the next stage in sequence". Creates a new card in the
// target department for the same project, linked as depending on the
// source card; it auto-releases once the source card is Completed.
router.post('/job-cards/:id/route-to', requirePermission('job_card.manage'), (req, res) => {
  const source = db.prepare('SELECT * FROM job_cards WHERE id = ?').get(req.params.id);
  if (!source) return res.status(404).json({ error: 'Not found' });
  if (!canActOn(req.user, source)) {
    return res.status(403).json({ error: 'Only this card\'s HOD/Supervisor or assignee can route it to another department.' });
  }
  const { stage, duration_days } = req.body;
  if (!stage) return res.status(400).json({ error: 'stage is required' });
  // Hard-blocked against a department that's already part of this project's
  // own planned sequence (2026-10-16) - routing there manually would create
  // a duplicate delivery path for the same information (once via this
  // manual route, once via the PM's normal planned hand-off reaching that
  // department later), which is exactly the confusion this restriction
  // exists to prevent. Only the PM's planned top-level cards count (is_adhoc
  // = 0, not NotApplicable/excluded) - an earlier ad hoc routed-to card in
  // the same stage doesn't block a second manual route to it, since that's
  // not "the sequence", it's itself a manual route.
  const plannedStage = db.prepare(`
    SELECT id FROM job_cards WHERE project_id = ? AND parent_job_card_id IS NULL AND is_adhoc = 0 AND status != ? AND stage = ?
  `).get(source.project_id, NOT_APPLICABLE, stage);
  if (plannedStage) {
    return res.status(400).json({ error: `${STAGE_LABELS_SERVER[stage] || stage} is already part of this project's planned sequence - it will receive this department's work through the normal flow. Manual routing is only for departments outside the planned sequence.` });
  }
  // The sub-assembly/sub-process name carries forward automatically instead
  // of being retyped at every hop - the destination department sees exactly
  // what the source called it. An explicit title still overrides this (e.g.
  // routing "BOM for X" out of a source card literally titled "X").
  const title = (req.body.title && req.body.title.trim()) || source.title || STAGE_LABELS_SERVER[source.stage] || source.stage;

  const tx = db.transaction(() => {
    const info = db.prepare(`
      INSERT INTO job_cards (project_id, stage, status, title, is_adhoc, duration_days)
      VALUES (?, ?, 'Pending', ?, 1, ?)
    `).run(source.project_id, stage, title, Math.max(1, Number(duration_days) || 7));
    db.prepare(`INSERT OR IGNORE INTO job_card_dependencies (job_card_id, depends_on_id) VALUES (?, ?)`).run(info.lastInsertRowid, source.id);
    // Seed the new card's own comment trail with whatever the source
    // department left behind (its notes/comments), so the handover's
    // context is visible right there in this card's own Comments list -
    // not only by clicking through to the source card - for trackability.
    const sourceComments = db.prepare(`
      SELECT c.*, u.full_name as user_name FROM job_card_comments c LEFT JOIN users u ON u.id = c.user_id
      WHERE c.job_card_id = ? ORDER BY c.id ASC
    `).all(source.id);
    const sourceLabel = STAGE_LABELS_SERVER[source.stage] || source.stage;
    const handoverLines = [`Routed from ${sourceLabel} (${source.title || sourceLabel}).`];
    if (source.notes) handoverLines.push(`${sourceLabel} notes: ${source.notes}`);
    sourceComments.forEach(c => handoverLines.push(`${sourceLabel} — ${c.user_name || 'system'}: ${c.comment}`));
    db.prepare(`INSERT INTO job_card_comments (job_card_id, user_id, comment) VALUES (?, NULL, ?)`)
      .run(info.lastInsertRowid, handoverLines.join('\n'));
    // Carry the source card's own attachments forward too (2026-10-16) -
    // previously only comments crossed a manual hand-off, so the target
    // department never actually received whatever files the source card had
    // attached, even though the comment trail talked about them. Physically
    // duplicated on disk (never a shared path) - same convention this app
    // already uses for offer cloning - so the new card's own Delete action
    // can never remove the source department's copy, or vice versa.
    const sourceAttachments = db.prepare('SELECT * FROM job_card_attachments WHERE job_card_id = ?').all(source.id);
    if (sourceAttachments.length) {
      const insertAttachment = db.prepare(`
        INSERT INTO job_card_attachments (job_card_id, file_path, file_name, uploaded_by) VALUES (?, ?, ?, ?)
      `);
      sourceAttachments.forEach(a => {
        try {
          const srcAbs = resolveUploadPath(a.file_path);
          const ext = path.extname(a.file_name) || path.extname(srcAbs);
          const newFilename = Date.now() + '-' + Math.round(Math.random() * 1e9) + ext;
          const destAbs = path.join(uploadDir, newFilename);
          fs.copyFileSync(srcAbs, destAbs);
          insertAttachment.run(info.lastInsertRowid, '/uploads/job-cards/' + newFilename, a.file_name, a.uploaded_by);
        } catch (e) {
          console.error('[route-to] failed to copy attachment ' + a.id + ':', e.message);
        }
      });
    }
    // if the source is already Completed, release the new card immediately
    if (source.status === 'Completed') {
      const today = localDateStr();
      db.prepare(`UPDATE job_cards SET planned_start = ? WHERE id = ?`).run(today, info.lastInsertRowid);
    }
    return info.lastInsertRowid;
  });
  res.json({ id: tx() });
});

// Team members in a given department/stage, for the HOD/Supervisor's
// "allocate to" dropdown when assigning a job card.
router.get('/department-users/:stage', requirePermission('job_card.manage'), (req, res) => {
  if (!isSupervisorOf(req.user, req.params.stage)) {
    return res.status(403).json({ error: `Only the ${req.params.stage} HOD/Supervisor can see its team list.` });
  }
  res.json(db.prepare(`
    SELECT u.id, u.full_name, u.is_supervisor, u.is_hod FROM users u
    JOIN roles r ON r.id = u.role_id
    WHERE r.name = ? AND u.is_active = 1
    ORDER BY u.is_hod DESC, u.is_supervisor DESC, u.full_name
  `).all(req.params.stage));
});

// ---- Attachments ----
router.get('/job-cards/:id/attachments', (req, res) => {
  res.json(db.prepare(`
    SELECT a.*, u.full_name as uploaded_by_name FROM job_card_attachments a LEFT JOIN users u ON u.id = a.uploaded_by
    WHERE a.job_card_id = ? ORDER BY a.id DESC
  `).all(req.params.id));
});
router.post('/job-cards/:id/attachments', requirePermission('job_card.manage'), upload.single('file'), (req, res) => {
  const jc = db.prepare('SELECT * FROM job_cards WHERE id = ?').get(req.params.id);
  if (!jc) return res.status(404).json({ error: 'Not found' });
  if (!canActOn(req.user, jc)) return res.status(403).json({ error: 'Not authorized for this job card.' });
  if (!req.file) return res.status(400).json({ error: 'file is required' });
  const info = db.prepare(`
    INSERT INTO job_card_attachments (job_card_id, file_path, file_name, uploaded_by)
    VALUES (?, ?, ?, ?)
  `).run(jc.id, '/uploads/job-cards/' + req.file.filename, req.file.originalname, req.user.id);
  res.json({ id: info.lastInsertRowid });
});
// Delete a Job Card attachment (2026-10-16) - there was no way to remove
// one at all before this, only add. Gated to whoever uploaded it, or this
// card's own HOD/Supervisor (which already includes Admin via
// isSupervisorOf) - deliberately not the same broad "any authenticated
// user" gate the generic routes/attachments.js DELETE route uses, since
// job-card files can carry real engineering/commercial content a random
// team member in another department shouldn't be able to remove. Deletes
// the physical file too (the generic attachments system never did).
router.delete('/job-cards/:id/attachments/:attachmentId', requirePermission('job_card.manage'), (req, res) => {
  const jc = db.prepare('SELECT * FROM job_cards WHERE id = ?').get(req.params.id);
  if (!jc) return res.status(404).json({ error: 'Not found' });
  const att = db.prepare('SELECT * FROM job_card_attachments WHERE id = ? AND job_card_id = ?').get(req.params.attachmentId, jc.id);
  if (!att) return res.status(404).json({ error: 'Attachment not found' });
  if (att.uploaded_by !== req.user.id && !isSupervisorOf(req.user, jc.stage)) {
    return res.status(403).json({ error: 'Only who uploaded this file, or this card\'s HOD/Supervisor, can delete it.' });
  }
  db.prepare('DELETE FROM job_card_attachments WHERE id = ?').run(att.id);
  try { fs.unlinkSync(resolveUploadPath(att.file_path)); } catch (e) { /* file already gone - the DB row is still the source of truth */ }
  res.json({ ok: true });
});

// ---- Project-level material request + Material Issued summary (2026-12-16) ----
// A request raised straight against a project (no job card) lands in the same Store Q queue (store_material_requests,
// job_card_id NULL); Store's Issue / Reject (routes/purchase.js) treat it exactly like a job-card one. Gated on job_card.manage
// alone so every shop-floor department can request long-lead material without project.manage.
router.post('/:id/request-material', requirePermission('job_card.manage'), (req, res) => {
  const p = db.prepare(`SELECT p.*, COALESCE(so.status, '') IN (${SO_CLOSED_SQL}) AS order_closed, COALESCE(so.status, '') = 'Cancelled' AS order_cancelled
    FROM projects p LEFT JOIN sales_orders so ON so.id = p.sales_order_id WHERE p.id = ?`).get(req.params.id);
  if (!p) return res.status(404).json({ error: 'Not found' });
  if (p.status === 'Completed' || p.status === 'Cancelled' || p.order_closed || p.order_cancelled) return res.status(400).json({ error: 'This project is closed - material can no longer be requested against it.' });
  const departmentId = Number(req.body.department_id) || req.user.department_id;
  if (!departmentId || !db.prepare('SELECT id FROM departments WHERE id = ?').get(departmentId)) return res.status(400).json({ error: 'Pick which department the material is for.' });
  const lines = Array.isArray(req.body.lines) ? req.body.lines : [];
  if (!lines.length) return res.status(400).json({ error: 'Add at least one line item.' });
  const remarks = String(req.body.notes || '').trim();
  const resolved = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i], prefix = lines.length > 1 ? `Line ${i + 1}: ` : '';
    const item = l.item_id ? db.prepare('SELECT * FROM items WHERE id = ?').get(l.item_id) : null;
    if (!item) return res.status(400).json({ error: `${prefix}pick an item from Item Master.` });
    const qty = Number(l.quantity_requested);
    if (!(qty > 0)) return res.status(400).json({ error: `${prefix}enter a quantity greater than 0.` });
    resolved.push({ item, qty, notes: [remarks, String(l.request_notes || '').trim()].filter(Boolean).join(' - ') || null });
  }
  const insert = db.prepare(`INSERT INTO store_material_requests (request_no, job_card_id, project_id, department_id, item_id, item_name, quantity_requested, unit, requested_by, request_notes)
    VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const out = db.transaction(() => {
    const request_no = nextMrNo(db, localDateStr());
    return { request_no, ids: resolved.map(r => insert.run(request_no, p.id, departmentId, r.item.id, r.item.name, r.qty, r.item.unit || 'Nos', req.user.id, r.notes).lastInsertRowid) };
  })();
  res.json(out);
});
// Net material issued: OUT (job-card / store issue, challan out, manual out) minus challan RETURNS only. GRN receipts and manual IN against a
// project are procurement, not returns, so they are left out. Value only for stock.view_valuation holders (the ledger never creates it otherwise).
router.get('/:id/material-issued', (req, res) => {
  const p = db.prepare('SELECT id FROM projects WHERE id = ?').get(req.params.id);
  if (!p) return res.status(404).json({ error: 'Not found' });
  const v = hasPermission(req.user, 'stock.view_valuation');
  const { consolidated } = require('../lib/stockLedger');
  const out = consolidated(db, { projectId: p.id, type: 'OUT', subType: 'ISSUE,CHALLAN_OUT,MANUAL_OUT' }, v).itemSummary;
  const ret = consolidated(db, { projectId: p.id, type: 'IN', subType: 'CHALLAN_RETURN' }, v).itemSummary;
  const byItem = new Map();
  const row = (r) => { if (!byItem.has(r.item_id)) byItem.set(r.item_id, { item_id: r.item_id, item_code: r.item_code, item_name: r.item_name, unit: r.unit, issued: 0, returned: 0, issued_value: 0, returned_value: 0 }); return byItem.get(r.item_id); };
  out.forEach(r => { const x = row(r); x.issued = r.total_out; x.issued_value = r.out_value || 0; });
  ret.forEach(r => { const x = row(r); x.returned = r.total_in; x.returned_value = r.in_value || 0; });
  const items = [...byItem.values()].map(x => {
    const o = { item_id: x.item_id, item_code: x.item_code, item_name: x.item_name, unit: x.unit, issued: x.issued, returned: x.returned, net: Math.round((x.issued - x.returned) * 1e6) / 1e6 };
    if (v) o.net_value = Math.round((x.issued_value - x.returned_value) * 100) / 100;
    return o;
  }).sort((a, b) => String(a.item_code || '').localeCompare(String(b.item_code || '')));
  const res_ = { items, can_see_value: v };
  if (v) res_.total_value = Math.round(items.reduce((s, i) => s + (i.net_value || 0), 0) * 100) / 100;
  res.json(res_);
});

// ---- Material Requisition (Store Q) ----
// A shop-floor department's request for raw material against this job card,
// routed to Store for direct issue - same "Store acts directly, no approval
// chain" shape as the Issue tab's own POST /store/issue, just request-then-
// issue instead of issue-only. project_id/department_id are denormalized
// from the job card at request time so an issued request's stock_movements
// row carries them regardless of what happens to the job card afterward.
router.get('/job-cards/:id/material-requests', (req, res) => {
  res.json(db.prepare(`
    SELECT smr.*, i.name as item_master_name, i.unit as item_master_unit, u.full_name as requested_by_name
    FROM store_material_requests smr
    LEFT JOIN items i ON i.id = smr.item_id
    LEFT JOIN users u ON u.id = smr.requested_by
    WHERE smr.job_card_id = ? ORDER BY smr.id DESC
  `).all(req.params.id));
});
// Accepts either the original single-item shape or a `lines: [...]` array
// (2026-10-26, per the owner's ask for multiple items per request) - same
// dual-shape convention POST /orders, POST /foc and POST /store/issue
// already use. Every line is validated before anything is written, so a
// bad line in a multi-item request 400s the whole thing rather than
// creating a partial set of rows.
router.post('/job-cards/:id/request-material', requirePermission('job_card.manage'), (req, res) => {
  const jc = db.prepare('SELECT * FROM job_cards WHERE id = ?').get(req.params.id);
  if (!jc) return res.status(404).json({ error: 'Not found' });
  if (!canActOn(req.user, jc)) return res.status(403).json({ error: 'Not authorized for this job card.' });
  const lines = Array.isArray(req.body.lines) ? req.body.lines
    : [{ item_id: req.body.item_id, quantity_requested: req.body.quantity_requested, request_notes: req.body.request_notes }];
  if (!lines.length) return res.status(400).json({ error: 'Add at least one line item.' });
  const resolved = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    const prefix = lines.length > 1 ? `Line ${i + 1}: ` : '';
    if (!l.item_id) return res.status(400).json({ error: `${prefix}pick an item from Item Master.` });
    const item = db.prepare('SELECT * FROM items WHERE id = ?').get(l.item_id);
    if (!item) return res.status(400).json({ error: `${prefix}that item no longer exists - refresh and pick an item again.` });
    const qty = Number(l.quantity_requested);
    if (!qty || qty <= 0) return res.status(400).json({ error: `${prefix}enter a quantity greater than 0.` });
    resolved.push({ item, qty, notes: l.request_notes || null });
  }
  const insert = db.prepare(`
    INSERT INTO store_material_requests (request_no, job_card_id, project_id, department_id, item_id, item_name, quantity_requested, unit, requested_by, request_notes)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const ids = [];
  let request_no;
  const tx = db.transaction(() => {
    request_no = nextMrNo(db, localDateStr());
    resolved.forEach(r => {
      const info = insert.run(request_no, jc.id, jc.project_id || null, jc.department_id || null, r.item.id, r.item.name, r.qty, r.item.unit || 'Nos', req.user.id, r.notes);
      ids.push(info.lastInsertRowid);
    });
  });
  tx();
  res.json({ ids, request_no });
});

// ---- Comments / handover notes ----
router.get('/job-cards/:id/comments', (req, res) => {
  res.json(db.prepare(`
    SELECT c.*, u.full_name as user_name FROM job_card_comments c LEFT JOIN users u ON u.id = c.user_id
    WHERE c.job_card_id = ? ORDER BY c.id ASC
  `).all(req.params.id));
});
router.post('/job-cards/:id/comments', requirePermission('job_card.manage'), (req, res) => {
  const jc = db.prepare('SELECT * FROM job_cards WHERE id = ?').get(req.params.id);
  if (!jc) return res.status(404).json({ error: 'Not found' });
  if (!canActOn(req.user, jc)) return res.status(403).json({ error: 'Not authorized for this job card.' });
  const { comment } = req.body;
  if (!comment || !comment.trim()) return res.status(400).json({ error: 'comment is required' });
  const info = db.prepare(`INSERT INTO job_card_comments (job_card_id, user_id, comment) VALUES (?, ?, ?)`).run(jc.id, req.user.id, comment.trim());
  res.json({ id: info.lastInsertRowid });
});

// Time & Motion report: per-card allocation->start->completion durations,
// plus aggregates by department (stage) and by assignee. Filters are all
// optional and combine with AND.
router.get('/time-motion-report', (req, res) => {
  const { stage, project_id, assignee, date_from, date_to } = req.query;
  const where = [`jc.status != 'NotApplicable'`];
  const params = [];
  if (stage) { where.push('jc.stage = ?'); params.push(stage); }
  if (project_id) { where.push('jc.project_id = ?'); params.push(project_id); }
  if (assignee) { where.push('jc.assigned_to = ?'); params.push(assignee); }
  if (date_from) { where.push('date(jc.created_at) >= date(?)'); params.push(date_from); }
  if (date_to) { where.push('date(jc.created_at) <= date(?)'); params.push(date_to); }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const rows = db.prepare(`
    SELECT jc.id, jc.stage, jc.title, jc.project_id, p.title as project_name,
      jc.status, jc.assigned_to, u.full_name as assignee_name,
      jc.allocated_at, jc.started_at, jc.completed_at,
      (julianday(jc.started_at) - julianday(jc.allocated_at)) * 24 as alloc_to_start_hrs,
      (julianday(jc.completed_at) - julianday(jc.started_at)) * 24 as start_to_complete_hrs,
      (julianday(jc.completed_at) - julianday(jc.allocated_at)) * 24 as alloc_to_complete_hrs
    FROM job_cards jc
    LEFT JOIN users u ON u.id = jc.assigned_to
    LEFT JOIN projects p ON p.id = jc.project_id
    ${whereSql}
    ORDER BY jc.id DESC
  `).all(...params);

  const num = (v) => (v === null || v === undefined || isNaN(v)) ? null : v;
  const cards = rows.map(r => ({
    ...r,
    alloc_to_start_hrs: num(r.alloc_to_start_hrs),
    start_to_complete_hrs: num(r.start_to_complete_hrs),
    alloc_to_complete_hrs: num(r.alloc_to_complete_hrs),
  }));

  function aggregate(list, keyFn) {
    const groups = {};
    list.forEach(r => {
      const key = keyFn(r);
      if (key == null) return;
      if (!groups[key]) groups[key] = { key, count: 0, allocStart: [], startComplete: [], allocComplete: [] };
      groups[key].count++;
      if (r.alloc_to_start_hrs != null) groups[key].allocStart.push(r.alloc_to_start_hrs);
      if (r.start_to_complete_hrs != null) groups[key].startComplete.push(r.start_to_complete_hrs);
      if (r.alloc_to_complete_hrs != null) groups[key].allocComplete.push(r.alloc_to_complete_hrs);
    });
    const stat = (arr) => arr.length ? {
      avg: arr.reduce((a, b) => a + b, 0) / arr.length,
      min: Math.min(...arr), max: Math.max(...arr), n: arr.length,
    } : { avg: null, min: null, max: null, n: 0 };
    return Object.values(groups).map(g => ({
      key: g.key, count: g.count,
      alloc_to_start: stat(g.allocStart),
      start_to_complete: stat(g.startComplete),
      alloc_to_complete: stat(g.allocComplete),
    }));
  }

  const byDepartment = aggregate(cards, r => r.stage);
  const byAssignee = aggregate(cards, r => r.assignee_name);
  const overall = aggregate(cards, () => 'overall')[0] || null;

  res.json({ cards, byDepartment, byAssignee, overall });
});

router.patch('/job-cards/:id', requirePermission('job_card.manage'), (req, res) => {
  const { status, notes, assigned_to } = req.body;
  const jc = db.prepare('SELECT * FROM job_cards WHERE id = ?').get(req.params.id);
  if (!jc) return res.status(404).json({ error: 'Not found' });

  const supervisor = isSupervisorOf(req.user, jc.stage);

  // Allocating work (setting/changing who it's assigned to) is a
  // HOD/Supervisor-only action.
  if (assigned_to !== undefined && !supervisor) {
    return res.status(403).json({ error: `Only the ${jc.stage} HOD/Supervisor can allocate work to a team member.` });
  }

  // Starting or completing the job is restricted to the department's
  // HOD/Supervisor, or the specific team member it's been assigned to.
  if (status && !canActOn(req.user, jc)) {
    return res.status(403).json({ error: `Only the ${jc.stage} HOD/Supervisor, or whoever this card is assigned to, can update its status.` });
  }

  // Flow gates (hand-off dependencies, the PO-terms gate, the sequential
  // handover rule, open children) live in jobCardFlowBlockReason() - the
  // SAME helper GET /:id/job-cards uses to compute the Project Detail
  // view's per-row eligibility (actions.start/complete/hold), so what that
  // view shows as a disabled button and what this endpoint actually
  // refuses are one code path and can't drift apart. Order and wording of
  // every message below are unchanged from the inline checks this
  // replaces; the two permission checks above stay here because they're
  // per-action 403s, not per-transition flow gates.
  if (status) {
    const blocked = jobCardFlowBlockReason(jc, status);
    if (blocked) return res.status(400).json({ error: blocked.reason });
  }

  const updates = [];
  const params = [];
  if (status) {
    updates.push('status = ?'); params.push(status);
    if (status === 'InProgress' && !jc.started_at) { updates.push(`started_at = (datetime('now','localtime'))`); }
    if (status === 'Completed') { updates.push(`completed_at = (datetime('now','localtime'))`); }
  }
  if (notes !== undefined) { updates.push('notes = ?'); params.push(notes); }
  if (assigned_to !== undefined) {
    updates.push('assigned_to = ?'); params.push(assigned_to);
    // Stamp allocation time whenever the assignee actually changes (new
    // assignment or reassignment to someone else) - not on a no-op write of
    // the same value. On reassignment we deliberately RESET the clock: the
    // metric "how long did THIS assignee sit on it before starting" should
    // start fresh for the new person, not carry over the old assignee's wait.
    if (assigned_to !== jc.assigned_to) {
      updates.push(`allocated_at = (datetime('now','localtime'))`);
    }
  }
  params.push(req.params.id);
  db.prepare(`UPDATE job_cards SET ${updates.join(', ')} WHERE id = ?`).run(...params);

  if (status === 'Completed') {
    // advance project.status to next incomplete top-level stage automatically
    // (or to 'Completed' once no stage remains) - shared with excludeJobCard,
    // since excluding a project's current stage needs to advance it the
    // exact same way finishing that stage would.
    advanceProjectStatus(db, jc.project_id);
    // release any cards that were routed to other departments depending on
    // this one, once ALL of their dependencies are now satisfied
    releaseDependents(db, jc.id);
  }
  res.json({ ok: true });
});

// Recall/reopen a Completed job card (2026-10-16) - there was no way to pull
// a project back to an earlier stage once a department marked its card
// Completed; even Admin had no UI path to it (every status-changing control
// disappears once a card is Completed). Admin can always recall; a non-
// Admin needs the job_card.recall permission (Admin-grantable via the Role
// Permissions screen - deliberately not a boot-time bootstrap, so Admin can
// revoke it later) - isSupervisorOf() itself already short-circuits true for
// Admin, so this one check covers both "Admin, any stage" and "a granted
// HOD, only their own stage".
router.post('/job-cards/:id/recall', requirePermission('job_card.recall'), (req, res) => {
  const jc = db.prepare('SELECT * FROM job_cards WHERE id = ?').get(req.params.id);
  if (!jc) return res.status(404).json({ error: 'Not found' });
  if (!isSupervisorOf(req.user, jc.stage)) {
    return res.status(403).json({ error: `Only Admin or the ${jc.stage} HOD/Supervisor can recall this stage.` });
  }
  if (jc.status !== 'Completed') {
    return res.status(400).json({ error: 'Only a Completed stage can be recalled.' });
  }
  const reason = (req.body && req.body.reason && String(req.body.reason).trim()) || '';
  if (!reason) return res.status(400).json({ error: 'A reason is required to recall a completed stage.' });

  // Refuse if real work has already started on either path this card's
  // completion unblocked: a later-sequence sibling in the same planned
  // chain, or a card this one was manually routed to. Pulling this stage
  // back while either has already begun would orphan real work against
  // input that's since been withdrawn - that needs the Admin/HOD to sort out
  // directly, not something this action should silently paper over. This
  // does NOT cascade onto this card's own children (sub-processes/sub-
  // assemblies) - a parent sitting InProgress with Completed children is a
  // completely normal state, the same one it was in right before it itself
  // completed.
  const blocker = recallBlocker(db, jc);
  if (blocker) {
    const label = STAGE_LABELS_SERVER[blocker.stage] || blocker.stage;
    return res.status(400).json({ error: blocker.kind === 'later'
      ? `Cannot recall this stage - ${label} has already started working off it.`
      : `Cannot recall this stage - ${label}, which this was routed to, has already started working off it.` });
  }

  const tx = db.transaction(() => {
    db.prepare(`UPDATE job_cards SET status = 'InProgress', completed_at = NULL WHERE id = ?`).run(jc.id);
    // Recorded as an ordinary comment rather than a new audit table - same
    // "derive, don't duplicate" reasoning used throughout this app, and it
    // puts the recall reason right where everyone already looks for this
    // card's history (Comments / Handover Notes).
    db.prepare(`INSERT INTO job_card_comments (job_card_id, user_id, comment) VALUES (?, ?, ?)`)
      .run(jc.id, req.user.id, `Recalled from Completed: ${reason}`);
    // Re-derives projects.status from scratch, the same as every other
    // status-changing action - this stage is no longer Completed, so it
    // becomes the "next in line" again automatically, no separate reversal
    // logic needed.
    advanceProjectStatus(db, jc.project_id);
  });
  tx();
  res.json({ ok: true });
});

// ===================== Customer communications =====================
// A note/change/revised-drawing from the customer, logged once against a
// project and pushed to whichever departments the PM/Sales person picks -
// there's no fixed rule for which departments matter for a given
// communication, so it's a manual pick each time. Each pick resolves to
// that department's HOD/Supervisor (same role_name-equals-department-name +
// is_hod (Head of Department) convention used everywhere else in this app - see
// isDeptSupervisor in routes/reports.js), and gets a todos row that must be
// marked done as the acknowledgment record, plus a notification for
// immediate visibility. A department with no HOD/Supervisor configured is
// skipped (not errored) and named back in the response's `skipped` list, so
// the sender knows to follow up with that department some other way.
router.post('/:id/communications', requirePermission('project.manage'), (req, res) => {
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(req.params.id);
  if (!project) return res.status(404).json({ error: 'Not found' });
  const subject = String((req.body && req.body.subject) || '').trim();
  const message = String((req.body && req.body.message) || '').trim();
  const departmentIds = Array.isArray(req.body && req.body.department_ids) ? req.body.department_ids : [];
  if (!subject) return res.status(400).json({ error: 'Enter a subject.' });
  if (!message) return res.status(400).json({ error: 'Enter the communication.' });
  if (!departmentIds.length) return res.status(400).json({ error: 'Pick at least one department to notify.' });

  const departments = db.prepare(`SELECT * FROM departments WHERE id IN (${departmentIds.map(() => '?').join(',')})`).all(...departmentIds);
  const skipped = [];
  const tx = db.transaction(() => {
    const commInfo = db.prepare(`INSERT INTO customer_communications (project_id, subject, message, created_by) VALUES (?,?,?,?)`)
      .run(project.id, subject, message, req.user.id);
    const communicationId = commInfo.lastInsertRowid;
    departments.forEach(dept => {
      const hod = db.prepare(`
        SELECT u.id FROM users u JOIN roles r ON r.id = u.role_id
        WHERE r.name = ? AND u.is_hod = 1 AND u.is_active = 1 ORDER BY u.id LIMIT 1
      `).get(dept.name);
      if (!hod) {
        db.prepare(`INSERT INTO customer_communication_recipients (communication_id, department_id, user_id, todo_id) VALUES (?,?,?,?)`)
          .run(communicationId, dept.id, null, null);
        skipped.push(dept.name);
        return;
      }
      const brief = `Customer communication on ${project.project_code}: ${subject}`;
      const todoInfo = db.prepare(`
        INSERT INTO todos (hod_id, assigned_to, start_date, target_date, brief_description, details, priority, source_type, source_id)
        VALUES (?,?, date('now'), date('now'), ?, ?, 'High', 'CUSTOMER_COMMUNICATION', ?)
      `).run(req.user.id, hod.id, brief, message, communicationId);
      db.prepare(`INSERT INTO notifications (user_id, source_type, source_id, message) VALUES (?,?,?,?)`)
        .run(hod.id, 'CUSTOMER_COMMUNICATION', communicationId, brief);
      db.prepare(`INSERT INTO customer_communication_recipients (communication_id, department_id, user_id, todo_id) VALUES (?,?,?,?)`)
        .run(communicationId, dept.id, hod.id, todoInfo.lastInsertRowid);
    });
    return communicationId;
  });
  const communicationId = tx();
  res.json({ id: communicationId, skipped });
});

router.get('/:id/communications', (req, res) => {
  const project = db.prepare('SELECT id FROM projects WHERE id = ?').get(req.params.id);
  if (!project) return res.status(404).json({ error: 'Not found' });
  const comms = db.prepare(`
    SELECT cc.*, u.full_name as created_by_name FROM customer_communications cc
    LEFT JOIN users u ON u.id = cc.created_by WHERE cc.project_id = ? ORDER BY cc.id DESC
  `).all(project.id);
  const withRecipients = comms.map(c => ({
    ...c,
    recipients: db.prepare(`
      SELECT ccr.*, d.name as department_name, u.full_name as user_name, t.status as ack_status, t.completed_at as ack_at
      FROM customer_communication_recipients ccr
      JOIN departments d ON d.id = ccr.department_id
      LEFT JOIN users u ON u.id = ccr.user_id
      LEFT JOIN todos t ON t.id = ccr.todo_id
      WHERE ccr.communication_id = ?
    `).all(c.id),
  }));
  res.json(withRecipients);
});

module.exports = router;
