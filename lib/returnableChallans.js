// The ONE definition of an "open" returnable challan and of its due date, shared by the Open Returnable report, the
// Saved Challans list and the daily / weekly digests (lib/returnableChallanDigest.js).
const { localDateStr, localDateFromValue } = require('./dateUtil');
const { getReturnableChallanDigestSettings } = require('./settings');

const OPEN_RETURNABLE_SQL = 'c.is_returnable = 1 AND COALESCE(c.received_back, 0) = 0';

// Calendar arithmetic on YYYY-MM-DD strings; done in UTC on both sides so no time zone can shift the day.
const dayNo = (s) => Date.parse(s + 'T00:00:00Z') / 86400000;
const addDays = (s, n) => new Date((dayNo(s) + n) * 86400000).toISOString().slice(0, 10);
const daysBetween = (from, to) => dayNo(to) - dayNo(from);
const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(dayNo(s)) && addDays(s, 0) === s;

// due_date = the entered Expected Return Date, else challan date + the Admin default (due_assumed = true).
// overdue_days > 0 only while the challan is still open.
function withDue(c, today = localDateStr(), defaultDays = getReturnableChallanDigestSettings().default_return_days) {
  if (!c.is_returnable) return { ...c, due_date: null, due_assumed: false, overdue_days: 0, age_days: null };
  const sent = localDateFromValue(c.challan_date) || today;
  const due = c.expected_return_date || addDays(sent, defaultDays);
  return {
    ...c, due_date: due, due_assumed: !c.expected_return_date,
    overdue_days: c.received_back ? 0 : Math.max(0, daysBetween(due, today)),
    age_days: Math.max(0, daysBetween(sent, today)),
  };
}

module.exports = { OPEN_RETURNABLE_SQL, withDue, addDays, daysBetween, isDate };
