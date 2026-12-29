'use strict';
// Admin / Accounts "who has not filled their tour expenses" summary for one month.
const { db } = require('../db');
const { localDateStr } = require('./dateUtil');
const { siteVisitOn, srOngoingOn } = require('./visitDays');
const { splitByVisitDays } = require('./serviceVisit');

// One definition of a month's claimed total, used by the review sheet and this summary.
function claimedTotal(days, monthRow, serviceReports) {
  return days.reduce((s, d) => s + d.claimed_amount, 0)
    + ((monthRow && monthRow.allowance_amount) || 0)
    + serviceReports.reduce((s, r) => s + (r.amount_updown_food || 0), 0);
}

const STATUS_LABEL = { Draft: 'Draft', Submitted: 'Submitted', Closed: 'Finalized' };

function monthDates(month, upTo) {
  const [y, m] = month.split('-').map(Number);
  const out = [];
  for (let d = 1; d <= new Date(y, m, 0).getDate(); d++) {
    const date = `${month}-${String(d).padStart(2, '0')}`;
    if (date <= upTo) out.push(date);
  }
  return out;
}

function tourCompliance(month, today = localDateStr()) {
  const like = month + '%';
  const dates = monthDates(month, today);
  const visitDays = new Map();   // employee_id -> Set of dates on site
  const chargeDays = new Map();  // employee_id -> Set of dates covered by a report's Up/Down & Food charge
  const add = (map, id, date) => {
    if (!id) return;
    if (!map.has(id)) map.set(id, new Set());
    map.get(id).add(date);
  };

  const engineers = db.prepare('SELECT employee_id FROM site_visit_engineers WHERE site_visit_id = ?');
  db.prepare("SELECT id, arrival_date, close_date, status FROM site_visits WHERE arrival_date <> '' AND arrival_date <= ?")
    .all(month + '-31').forEach(v => {
      const on = dates.filter(d => siteVisitOn(v, d, today));
      if (!on.length) return;
      engineers.all(v.id).forEach(e => on.forEach(d => add(visitDays, e.employee_id, d)));
    });

  // Every report counts, not only the latest: a reopened request keeps its earlier visit dates.
  const reports = db.prepare(`
    SELECT r.id, r.service_request_id, r.employee_id, s.employee_id AS sr_employee_id, s.status AS sr_status, r.amount_updown_food,
      COALESCE(NULLIF(r.visit_from, ''), NULLIF(r.activity_date, '')) AS f,
      COALESCE(NULLIF(r.visit_to, ''), NULLIF(r.visit_from, ''), NULLIF(r.activity_date, '')) AS t, r.visit_from, r.visit_to
    FROM service_reports r JOIN service_requests s ON s.id = r.service_request_id
  `).all();
  const reportedSrDays = new Set();
  splitByVisitDays(reports).map(r => (r.visit_from && r.visit_from === r.visit_to ? { ...r, f: r.visit_from, t: r.visit_to } : r)).forEach(r => {
    if (!r.f) return;
    dates.filter(d => r.f <= d && d <= r.t).forEach(d => {
      if (r.amount_updown_food > 0) add(chargeDays, r.employee_id, d);
      if (['PendingApproval', 'Rejected'].includes(r.sr_status)) return;
      reportedSrDays.add(r.service_request_id + '|' + d);
      add(visitDays, r.employee_id || r.sr_employee_id, d);
    });
  });

  db.prepare(`
    SELECT id, employee_id, scheduled_date, job_status, status FROM service_requests
    WHERE job_status = 'InProgress' AND status NOT IN ('PendingApproval','Rejected')
  `).all().forEach(s => dates.forEach(d => {
    if (srOngoingOn(s, d, today) && !reportedSrDays.has(s.id + '|' + d)) add(visitDays, s.employee_id, d);
  }));

  const group = (rows) => rows.reduce((map, r) => map.set(r.employee_id, [...(map.get(r.employee_id) || []), r]), new Map());
  const days = group(db.prepare('SELECT employee_id, entry_date, claimed_amount FROM tour_expense_days WHERE entry_date LIKE ?').all(like));
  const charges = group(db.prepare('SELECT employee_id, amount_updown_food FROM service_reports WHERE activity_date LIKE ? AND amount_updown_food > 0').all(like));
  const months = new Map(db.prepare('SELECT * FROM tour_expense_months WHERE month = ?').all(month).map(r => [r.employee_id, r]));

  const employees = db.prepare(`
    SELECT e.id, e.full_name, e.status,
      (COALESCE(d.name, '') = 'Service & Spare Parts' OR EXISTS (
        SELECT 1 FROM users u JOIN roles ro ON ro.id = u.role_id WHERE u.employee_id = e.id AND ro.name = 'Service')) AS is_service
    FROM employees e LEFT JOIN departments d ON d.id = e.department_id
    ORDER BY e.full_name
  `).all();

  const rows = [];
  employees.forEach(e => {
    const filed = days.get(e.id) || [];
    const monthRow = months.get(e.id);
    const reportCharges = charges.get(e.id) || [];
    const visits = [...(visitDays.get(e.id) || [])].sort();
    const active = e.status === 'active';
    const hasClaim = filed.length || reportCharges.length || (monthRow && monthRow.allowance_amount != null);
    if (!(e.is_service && active) && !hasClaim && !visits.length) return;
    const filedDates = new Set(filed.map(d => d.entry_date));
    const covered = chargeDays.get(e.id) || new Set();
    const unfiled = visits.filter(d => !filedDates.has(d));
    // A month row left behind with nothing on it (its only day was deleted) is not a started claim.
    const started = monthRow && (monthRow.status !== 'Draft' || filed.length || monthRow.allowance_amount != null);
    rows.push({
      employee_id: e.id, name: e.full_name, type: e.is_service ? 'Service' : 'Other', active,
      status: started ? STATUS_LABEL[monthRow.status] : 'Not Started',
      days_filled: filed.length,
      total_claimed: claimedTotal(filed, monthRow, reportCharges),
      site_visit_days: visits.length,
      // Today is not overdue yet.
      missing_dates: unfiled.filter(d => d < today && !covered.has(d)),
      report_claim_dates: unfiled.filter(d => covered.has(d)),
      last_entry_date: filedDates.size ? [...filedDates].sort().pop() : null,
    });
  });
  // Service technicians first, then anyone else; most missing days on top.
  rows.sort((a, b) => (a.type === 'Other') - (b.type === 'Other') || b.missing_dates.length - a.missing_dates.length || a.name.localeCompare(b.name));
  return { month, rows };
}

module.exports = { tourCompliance, claimedTotal };
