'use strict';
// "Was someone on site on date D" rules, shared by the Service daily schedule and the tour-expense compliance summary.

// A site visit runs arrival..close; open ones: Working = arrival up to today, Hold = never, otherwise arrival date only.
function siteVisitOn(v, date, today) {
  if (!v.arrival_date || v.arrival_date > date) return false;
  if (v.close_date) return date <= v.close_date;
  return v.status !== 'Hold' && (v.arrival_date === date || (v.status === 'Working' && date <= today));
}

// A service request still in progress counts from its scheduled date up to today.
function srOngoingOn(s, date, today) {
  return s.job_status === 'InProgress' && !['Resolved', 'Closed', 'PendingSignOff'].includes(s.status)
    && !!s.scheduled_date && s.scheduled_date <= date && date <= today;
}

module.exports = { siteVisitOn, srOngoingOn };
