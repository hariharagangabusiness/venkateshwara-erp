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
const { normaliseMobile, smsReady, testMode, deliverOtp } = require('../lib/otp');

const router = express.Router();
const NOT_FOUND = { error: 'This link is invalid or has expired.' };
const ALREADY = { error: 'Feedback for this visit has already been submitted.' };
const CLOSED = { error: 'This service request is closed, so feedback can no longer be submitted.' };
const isClosed = (r) => r.sr_status === 'Closed' || !!r.superseded;
const OTP_MINUTES = 5, MAX_ATTEMPTS = 5, MAX_SENDS = 3, COOLDOWN_SECONDS = 60;
// Bound to the link and the number: a code sent to one mobile cannot verify another.
const otpHash = (token, mobile, otp) => crypto.createHash('sha256').update(`${token}|${mobile}|${otp}`).digest('hex');

const reportByToken = (token) => (/^[\w-]{24}$/.test(String(token)) ? db.prepare(`
  SELECT r.*, q.sr_no, q.status AS sr_status, COALESCE(NULLIF(r.customer_name, ''), c.name, q.customer_name) AS customer,
    COALESCE(NULLIF(r.engineer_name, ''), e.full_name) AS technician
  FROM service_reports r JOIN service_requests q ON q.id = r.service_request_id
  LEFT JOIN clients c ON c.id = q.client_id LEFT JOIN employees e ON e.id = r.employee_id
  WHERE r.feedback_token = ?`).get(token) : null);

router.get('/:token', (req, res) => {
  const r = reportByToken(req.params.token);
  if (!r) return res.status(404).json(NOT_FOUND);
  if (!r.feedback_submitted_at && isClosed(r)) return res.status(410).json(CLOSED);
  const v = visitInfo(r);
  const company = getCompanySettings() || {};
  res.json({
    company: company.company_name || company.name || '', sr_no: r.sr_no, customer: r.customer, technician: r.technician,
    date: v.date || r.visit_from, start_time: v.start_time, end_time: v.end_time, duration: v.duration,
    visits: v.segments.map((s) => ({ start_at: s.start_at, end_at: s.end_at })),
    faults_found: r.faults_found, action_taken: r.action_taken, submitted: !!r.feedback_submitted_at, otp: { ready: smsReady() || testMode(), test_mode: testMode() },
  });
});

router.post('/:token/send-otp', async (req, res) => {
  const r = reportByToken(req.params.token);
  if (!r) return res.status(404).json(NOT_FOUND);
  if (r.feedback_submitted_at) return res.status(409).json(ALREADY);
  if (isClosed(r)) return res.status(410).json(CLOSED);
  const mobile = normaliseMobile((req.body || {}).mobile);
  if (!mobile) return res.status(400).json({ error: 'Enter a valid mobile number: 10 digits, or + and the country code.' });
  const test = testMode();
  if (!test && !smsReady()) return res.status(503).json({ error: 'Mobile verification is not set up yet. Please contact us.' });
  const now = Date.now(), wait = Math.ceil(((r.otp_sent_at || 0) + COOLDOWN_SECONDS * 1000 - now) / 1000);
  if (wait > 0) return res.status(429).json({ error: `Wait ${wait} seconds before asking for another code.`, wait });
  if (r.otp_sends >= MAX_SENDS) return res.status(429).json({ error: 'The limit of 3 codes for this visit has been reached. Please contact us.' });
  // The send is counted before the await, so parallel taps cannot slip past the limit.
  db.prepare('UPDATE service_reports SET otp_sends = otp_sends + 1, otp_sent_at = ? WHERE id = ?').run(now, r.id);
  const otp = String(crypto.randomInt(1000000)).padStart(6, '0');
  if (test) console.log(`[otp] TEST MODE ${r.sr_no} ${mobile}: ${otp}`);
  else {
    try { await deliverOtp(mobile, otp); } catch (e) {
      console.error(`[otp] SMS send failed: ${e.message}`);
      db.prepare('UPDATE service_reports SET otp_sends = otp_sends - 1 WHERE id = ?').run(r.id);
      return res.status(502).json({ error: `The code could not be sent: ${e.reason || 'the SMS gateway could not be reached'}` });
    }
  }
  const channel = test ? 'test' : 'sms';
  db.prepare('UPDATE service_reports SET otp_hash = ?, otp_expires_at = ?, otp_attempts = 0, otp_channel = ? WHERE id = ?')
    .run(otpHash(r.feedback_token, mobile, otp), Date.now() + OTP_MINUTES * 60000, channel, r.id);
  res.json({ ok: true, channel, wait: COOLDOWN_SECONDS, sends_left: MAX_SENDS - r.otp_sends - 1, ...(test ? { test_otp: otp } : {}) });
});

router.post('/:token/submit', (req, res) => {
  const r = reportByToken(req.params.token);
  if (!r) return res.status(404).json(NOT_FOUND);
  if (r.feedback_submitted_at) return res.status(409).json(ALREADY);
  if (isClosed(r)) return res.status(410).json(CLOSED);
  const b = req.body || {};
  const mobile = normaliseMobile(b.mobile);
  const otp = String(b.otp || '').trim();
  const name = String(b.name || '').trim();
  const remarks = String(b.remarks || '').trim();
  const rating = Number(b.rating);
  if (!mobile) return res.status(400).json({ error: 'Enter a valid mobile number: 10 digits, or + and the country code.' });
  if (![1, 2, 3, 4, 5].includes(rating)) return res.status(400).json({ error: 'Choose a rating from 1 to 5.' });
  if (!remarks) return res.status(400).json({ error: 'Add a few words of feedback.' });
  if (remarks.length > 2000 || name.length > 100) return res.status(400).json({ error: 'That text is too long.' });
  if (!/^\d{6}$/.test(otp)) return res.status(400).json({ error: 'Enter the 6-digit OTP sent to your mobile.' });
  if (!r.otp_hash || Date.now() > r.otp_expires_at) return res.status(400).json({ error: 'That OTP has expired or was not sent. Tap Send OTP.' });
  if (r.otp_attempts >= MAX_ATTEMPTS) return res.status(429).json({ error: 'Too many wrong attempts. Tap Send OTP for a new code.' });
  if (otpHash(r.feedback_token, mobile, otp) !== r.otp_hash) {
    db.prepare('UPDATE service_reports SET otp_attempts = otp_attempts + 1 WHERE id = ?').run(r.id);
    return res.status(400).json({ error: `Wrong OTP for this mobile number. ${MAX_ATTEMPTS - r.otp_attempts - 1} attempt(s) left.` });
  }
  const png = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(String(b.signature || ''));
  const file = png ? `fb-${crypto.randomBytes(12).toString('hex')}.png` : null;
  // One submission per link: the WHERE decides, so two quick taps cannot both win.
  const done = db.prepare(`UPDATE service_reports SET customer_mobile = ?, customer_mobile_verified = 1, otp_hash = NULL, feedback_name = ?, feedback_rating = ?,
    feedback_text = ?, feedback_signature_path = ?, feedback_submitted_at = (datetime('now','localtime')) WHERE id = ? AND feedback_submitted_at IS NULL`)
    .run(mobile, name || null, rating, remarks, file ? '/uploads/service-reports/signatures/' + file : null, r.id);
  if (!done.changes) return res.status(409).json(ALREADY);
  if (file) fs.writeFileSync(path.join(getUploadsSubdir('service-reports', 'signatures'), file), Buffer.from(png[1], 'base64'));
  res.json({ ok: true });
});

module.exports = router;
