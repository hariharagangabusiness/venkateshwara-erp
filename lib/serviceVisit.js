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

function duration(start, end) {
  const ms = (s) => Date.parse(String(s).replace(' ', 'T') + 'Z'); // both IST, so any one zone gives the difference
  const min = Math.round((ms(end) - ms(start)) / 60000);
  if (!(min >= 0)) return null;
  const d = Math.floor(min / 1440), h = Math.floor(min / 60) % 24;
  return [d ? d + ' d' : '', h ? h + ' h' : '', `${min % 60} min`].filter(Boolean).join(' ');
}

function visitInfo(r) {
  const editor = r.time_edited_by ? db.prepare('SELECT full_name FROM users WHERE id = ?').get(r.time_edited_by) : null;
  return {
    date: r.activity_date, start_time: r.activity_start_time, end_time: r.activity_end_time,
    start_at: r.visit_start_at, end_at: r.visit_end_at,
    duration: r.visit_start_at && r.visit_end_at ? duration(r.visit_start_at, r.visit_end_at) : null,
    start_map: mapLink(r.start_lat, r.start_lng), end_map: mapLink(r.end_lat, r.end_lng),
    start_accuracy: r.start_accuracy, end_accuracy: r.end_accuracy,
    edited_by: editor ? editor.full_name : null, edited_at: r.time_edited_at,
  };
}

const newToken = () => crypto.randomBytes(18).toString('base64url');

module.exports = { geo, mapLink, duration, visitInfo, newToken };
