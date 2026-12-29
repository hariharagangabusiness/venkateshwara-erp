// Start / End Visit (time + GPS) and the customer feedback link on a service report.
// Times are IST strings stamped by the server. activity_date / activity_start_time / activity_end_time stay the fields
// every older reader uses; a tapped or manager-edited visit fills them too. Older reports have only those three.
const crypto = require('crypto');
const { db } = require('../db');

// Browser coordinates are untrusted: anything out of range is stored as "not captured".
function geo(lat, lng, accuracy) {
  const n = (v) => (v === undefined || v === null || v === '' ? NaN : Number(v));
  const la = n(lat), ln = n(lng), ac = n(accuracy);
  if (!(Math.abs(la) <= 90 && Math.abs(ln) <= 180)) return { lat: null, lng: null, accuracy: null };
  return { lat: la, lng: ln, accuracy: ac >= 0 ? Math.round(ac) : null };
}
const mapLink = (lat, lng) => (lat == null || lng == null ? null : `https://maps.google.com/?q=${lat},${lng}`);

const minutesBetween = (start, end) => Math.round((Date.parse(String(end).replace(' ', 'T') + 'Z') - Date.parse(String(start).replace(' ', 'T') + 'Z')) / 60000); // both IST
function formatMinutes(min) {
  if (!(min >= 0)) return null;
  const d = Math.floor(min / 1440), h = Math.floor(min / 60) % 24;
  return [d ? d + ' d' : '', h ? h + ' h' : '', `${min % 60} min`].filter(Boolean).join(' ');
}

const segmentsOf = (reportId) => db.prepare('SELECT * FROM service_visit_segments WHERE service_report_id = ? ORDER BY start_at, id').all(reportId);
const openSegmentOf = (reportId) => db.prepare('SELECT * FROM service_visit_segments WHERE service_report_id = ? AND end_at IS NULL ORDER BY id DESC').get(reportId);

// The report's own time columns summarise its segments: first start, last end.
function syncReport(reportId) {
  const segs = segmentsOf(reportId);
  if (!segs.length) return;
  const a = segs[0], z = segs[segs.length - 1];
  db.prepare(`UPDATE service_reports SET visit_start_at = ?, start_lat = ?, start_lng = ?, start_accuracy = ?, visit_end_at = ?, end_lat = ?, end_lng = ?, end_accuracy = ?,
    activity_date = ?, activity_start_time = ?, activity_end_time = ?, visit_from = COALESCE(NULLIF(visit_from, ''), ?),
    visit_to = MAX(COALESCE(NULLIF(visit_to, ''), ?), ?) WHERE id = ?`)
    .run(a.start_at, a.start_lat, a.start_lng, a.start_accuracy, z.end_at, z.end_lat, z.end_lng, z.end_accuracy,
      a.start_at.slice(0, 10), a.start_at.slice(11, 16), z.end_at ? z.end_at.slice(11, 16) : null, a.start_at.slice(0, 10),
      z.start_at.slice(0, 10), z.start_at.slice(0, 10), reportId);
}

// A report with times but no segment rows (typed before this feature) keeps them as its first segment.
function seedSegment(r) {
  if (segmentsOf(r.id).length || !r.activity_date || !r.activity_start_time) return;
  db.prepare(`INSERT INTO service_visit_segments (service_report_id, start_at, end_at, manual) VALUES (?,?,?,1)`)
    .run(r.id, `${r.activity_date} ${r.activity_start_time}:00`, `${r.activity_date} ${r.activity_end_time || r.activity_start_time}:00`);
}

// Open a segment unless one is already running (a second tap never moves the start).
function openSegment(reportId, at, now) {
  seedSegment(db.prepare('SELECT * FROM service_reports WHERE id = ?').get(reportId));
  if (openSegmentOf(reportId)) return;
  db.prepare('INSERT INTO service_visit_segments (service_report_id, start_at, start_lat, start_lng, start_accuracy) VALUES (?,?,?,?,?)')
    .run(reportId, now, at.lat, at.lng, at.accuracy);
  syncReport(reportId);
}

function closeSegment(reportId, at, now, reason, note) {
  const open = openSegmentOf(reportId);
  if (!open) return false;
  db.prepare('UPDATE service_visit_segments SET end_at = ?, end_lat = ?, end_lng = ?, end_accuracy = ?, end_reason = ?, pending_note = ? WHERE id = ?')
    .run(now, at.lat, at.lng, at.accuracy, reason, note || null, open.id);
  syncReport(reportId);
  return true;
}

// Reports paused and resumed count only the days actually worked, not every day from visit_from to visit_to.
function splitByVisitDays(rows) {
  const days = db.prepare('SELECT DISTINCT substr(start_at, 1, 10) AS d FROM service_visit_segments WHERE service_report_id = ?');
  const several = db.prepare('SELECT COUNT(*) AS n FROM service_visit_segments WHERE service_report_id = ?');
  return rows.flatMap((r) => (several.get(r.id).n < 2 ? [r] : days.all(r.id).map(({ d }) => ({ ...r, visit_from: d, visit_to: d }))));
}

function visitInfo(r) {
  const editor = r.time_edited_by ? db.prepare('SELECT full_name FROM users WHERE id = ?').get(r.time_edited_by) : null;
  const rows = segmentsOf(r.id);
  const segments = rows.map((s) => ({
    start_at: s.start_at, end_at: s.end_at, duration: s.end_at ? formatMinutes(minutesBetween(s.start_at, s.end_at)) : null,
    start_map: mapLink(s.start_lat, s.start_lng), end_map: mapLink(s.end_lat, s.end_lng), start_accuracy: s.start_accuracy, end_accuracy: s.end_accuracy,
    end_reason: s.end_reason, pending_note: s.pending_note,
  }));
  const open = rows.some((s) => !s.end_at), last = rows[rows.length - 1];
  const worked = rows.filter((s) => s.end_at).reduce((n, s) => n + minutesBetween(s.start_at, s.end_at), 0);
  return {
    date: r.activity_date, start_time: r.activity_start_time, end_time: r.activity_end_time,
    segments, open,
    // may be submitted now: a visit is running, a manager typed the last one, or the report only has old typed times
    can_submit: open || (last ? !!last.manual : !!(r.activity_date && r.activity_start_time)),
    duration: rows.some((s) => s.end_at) ? formatMinutes(worked) : null,
    edited_by: editor ? editor.full_name : null, edited_at: r.time_edited_at,
  };
}

const newToken = () => crypto.randomBytes(18).toString('base64url');

module.exports = { geo, mapLink, visitInfo, newToken, openSegment, closeSegment, openSegmentOf, seedSegment, syncReport, splitByVisitDays };
