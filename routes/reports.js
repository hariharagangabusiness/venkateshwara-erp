const express = require('express');
const { db } = require('../db');
const { authRequired, requirePermission, canViewSoAmounts } = require('../middleware/auth');
const { combinedStagesForRole } = require('../lib/pipeline');
const { listExportableTables, exportTableXlsx } = require('../lib/tableExport');
const { localDateStr } = require('../lib/dateUtil');
const { getOverdueItems } = require('../lib/overdueItems');
const XLSX = require('xlsx');
const router = express.Router();
router.use(authRequired);

// ===================== ERP-wide overdue items =====================
// Every entity type with a genuine, already-stored target date (not a mere
// approval-queue-age SLA, which the approval engine's own SLA_DAYS map /
// escalation scan already cover) that's still open/pending and whose own
// target date has already passed - see lib/overdueItems.js for the full
// per-entity registry and why e.g. Purchase Requests/Leave Requests/RFQ
// have no entry here (no real due-date field exists on those rows at all).
router.get('/overdue-items', requirePermission('report.view_all'), (req, res) => {
  res.json(getOverdueItems({ soAmounts: canViewSoAmounts(req.user) }));
});
router.get('/overdue-items/export.xlsx', requirePermission('report.view_all'), (req, res) => {
  const { bySource } = getOverdueItems({ soAmounts: canViewSoAmounts(req.user) });
  const wb = XLSX.utils.book_new();
  const allRows = [];
  for (const [source, rows] of Object.entries(bySource)) {
    for (const r of rows) allRows.push({ Source: source, Reference: r.ref, Label: r.label, 'Target Date': r.target_date, 'Days Overdue': r.days_overdue, Detail: r.detail });
  }
  const ws = allRows.length ? XLSX.utils.json_to_sheet(allRows) : XLSX.utils.aoa_to_sheet([['(nothing overdue)']]);
  XLSX.utils.book_append_sheet(wb, ws, 'Overdue Items');
  const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  res.setHeader('Content-Disposition', `attachment; filename="Overdue_Items_${localDateStr()}.xlsx"`);
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.send(buf);
});

// ===================== Full-field table export =====================
// Every raw column of any whitelisted table, straight to xlsx, for external
// deep-dive analysis (Power BI, Python/pandas) - see lib/tableExport.js for
// what's excluded and why. Admin-only by default (a raw dump includes
// internal FKs and audit columns not normally shown on any screen), but
// gated by a real permission code (not a hardcoded role) so Admin can
// extend it to another role - e.g. Management - via Role Permissions,
// same as every other admin-grantable permission in this app.
router.get('/export/tables', requirePermission('data.export'), (req, res) => {
  res.json(listExportableTables());
});
router.get('/export/:table', requirePermission('data.export'), (req, res) => {
  exportTableXlsx(res, req.params.table, { soAmounts: canViewSoAmounts(req.user) });
});

function isDeptSupervisor(user, stage) {
  if (user.role_name === 'Admin') return true;
  if (user.role_name === stage) return !!(user.is_supervisor || user.is_hod);
  if (user.role_name === 'Manufacturing' && (user.is_supervisor || user.is_hod) && combinedStagesForRole('Manufacturing').includes(stage)) return true;
  return false;
}

// Department reporting: counts by status, average cycle time, active job
// cards with days-in-stage. Gated to that department's HOD/Supervisor (or Admin).
router.get('/department/:stage', (req, res) => {
  const stage = req.params.stage;
  if (!isDeptSupervisor(req.user, stage)) {
    return res.status(403).json({ error: `Only the ${stage} HOD/Supervisor (or Admin) can view this report.` });
  }
  const stages = combinedStagesForRole(stage);
  const placeholders = stages.map(() => '?').join(',');
  const cards = db.prepare(`
    SELECT jc.*, p.project_code, p.title as project_title, c.name as client_name
    FROM job_cards jc JOIN projects p ON p.id = jc.project_id
    LEFT JOIN sales_orders so ON so.id = p.sales_order_id
    LEFT JOIN clients c ON c.id = so.client_id
    WHERE jc.stage IN (${placeholders}) AND jc.status != 'NotApplicable'
  `).all(...stages);

  const today = localDateStr();
  const counts = { Pending: 0, InProgress: 0, Completed: 0, OnHold: 0, Delayed: 0 };
  let cycleDaysSum = 0, cycleCount = 0;
  const active = [];
  cards.forEach(c => {
    if (c.status === 'Completed') {
      counts.Completed++;
      if (c.started_at && c.completed_at) {
        const days = (new Date(c.completed_at) - new Date(c.started_at)) / 86400000;
        cycleDaysSum += days; cycleCount++;
      }
    } else {
      const isDelayed = c.planned_end && c.planned_end < today;
      if (isDelayed) counts.Delayed++;
      else counts[c.status] = (counts[c.status] || 0) + 1;
      if (c.planned_start) {
        const daysInStage = Math.floor((new Date() - new Date(c.started_at || c.planned_start)) / 86400000);
        active.push({ ...c, days_in_stage: Math.max(0, daysInStage), delayed: isDelayed });
      }
    }
  });
  res.json({
    stage, total: cards.length, counts,
    avg_cycle_days: cycleCount ? Math.round((cycleDaysSum / cycleCount) * 10) / 10 : null,
    active,
  });
});

module.exports = router;
