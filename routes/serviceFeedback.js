// Public (no login) customer feedback for one service report, reached from the QR code on it. Mounted after
// vendorPortal at /api/public, so its per-IP rate limit covers these too. No money or phone numbers go out.
const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { db } = require('../db');
const { getUploadsSubdir } = require('../lib/paths');
const { getCompanySettings } = require('../lib/settings');
const { visitInfo } = require('../lib/serviceVisit');

const router = express.Router();
const NOT_FOUND = { error: 'This link is invalid or has expired.' };

const reportByToken = (token) => (/^[\w-]{24}$/.test(String(token)) ? db.prepare(`
  SELECT r.*, q.sr_no, COALESCE(NULLIF(r.customer_name, ''), c.name, q.customer_name) AS customer,
    COALESCE(NULLIF(r.engineer_name, ''), e.full_name) AS technician
  FROM service_reports r JOIN service_requests q ON q.id = r.service_request_id
  LEFT JOIN clients c ON c.id = q.client_id LEFT JOIN employees e ON e.id = r.employee_id
  WHERE r.feedback_token = ?`).get(token) : null);

router.get('/:token', (req, res) => {
  const r = reportByToken(req.params.token);
  if (!r) return res.status(404).json(NOT_FOUND);
  const v = visitInfo(r);
  const company = getCompanySettings() || {};
  res.json({
    company: company.company_name || company.name || '', sr_no: r.sr_no, customer: r.customer, technician: r.technician,
    date: v.date || r.visit_from, start_time: v.start_time, end_time: v.end_time, duration: v.duration,
    visits: v.segments.map((s) => ({ start_at: s.start_at, end_at: s.end_at })),
    faults_found: r.faults_found, action_taken: r.action_taken, submitted: !!r.feedback_at,
  });
});

router.post('/:token', (req, res) => {
  const r = reportByToken(req.params.token);
  if (!r) return res.status(404).json(NOT_FOUND);
  const b = req.body || {};
  const mobile = String(b.mobile || '').replace(/[\s()-]/g, '');
  const name = String(b.name || '').trim();
  const remarks = String(b.remarks || '').trim();
  const rating = Number(b.rating);
  if (!/^\+?\d{10,15}$/.test(mobile)) return res.status(400).json({ error: 'Enter a valid mobile number (10 digits).' });
  if (![1, 2, 3, 4, 5].includes(rating)) return res.status(400).json({ error: 'Choose a rating from 1 to 5.' });
  if (!remarks) return res.status(400).json({ error: 'Add a few words of feedback.' });
  if (remarks.length > 2000 || name.length > 100) return res.status(400).json({ error: 'That text is too long.' });
  const png = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(String(b.signature || ''));
  const file = png ? `fb-${crypto.randomBytes(12).toString('hex')}.png` : null;
  // One submission per link: the WHERE decides, so two quick taps cannot both win.
  const done = db.prepare(`UPDATE service_reports SET feedback_mobile = ?, feedback_name = ?, feedback_rating = ?, feedback_remarks = ?,
    feedback_signature_path = ?, feedback_at = (datetime('now','localtime')) WHERE id = ? AND feedback_at IS NULL`)
    .run(mobile, name || null, rating, remarks, file ? '/uploads/service-reports/signatures/' + file : null, r.id);
  if (!done.changes) return res.status(409).json({ error: 'Feedback for this visit has already been submitted.' });
  if (file) fs.writeFileSync(path.join(getUploadsSubdir('service-reports', 'signatures'), file), Buffer.from(png[1], 'base64'));
  res.json({ ok: true });
});

module.exports = router;
