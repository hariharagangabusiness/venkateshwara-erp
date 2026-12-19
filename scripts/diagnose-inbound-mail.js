#!/usr/bin/env node
// Read-only diagnostic for the Service inbound mailbox. Prints masked settings, incoming_service_emails
// counts, and IMAP counts (search only: mailbox opened read-only, no body fetch, no flag changes).
// Usage: DATA_DIR=<dir containing erp.db> node scripts/diagnose-inbound-mail.js   (HAS_ANTHROPIC=1|0 optional)
'use strict';
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') }); // same .env the service loads
const { DatabaseSync } = require('node:sqlite');
const dbPath = path.join(process.env.DATA_DIR || path.join(__dirname, '..', 'db'), 'erp.db');
const db = new DatabaseSync(dbPath, { readOnly: true });
const row = db.prepare("SELECT value FROM settings WHERE key = 'inbound_mail'").get();
const cfg = row ? JSON.parse(row.value) : {};
const days = Number(cfg.scan_window_days || 14);
console.log('DB:', dbPath);
console.log('ANTHROPIC_API_KEY set in .env:', process.env.ANTHROPIC_API_KEY ? 'yes' : 'NO');
console.log('Settings:', JSON.stringify({
  enabled: !!cfg.enabled, imap_host: cfg.imap_host || '', imap_port: cfg.imap_port, imap_user: cfg.imap_user || '',
  imap_pass: cfg.imap_pass ? '(set)' : '(EMPTY)', imap_secure: cfg.imap_secure, mailbox: cfg.mailbox, poll_minutes: cfg.poll_minutes, scan_window_days: days,
}));
console.log('\nincoming_service_emails by status:');
console.table(db.prepare('SELECT status, COUNT(*) n, MAX(received_at) latest FROM incoming_service_emails GROUP BY status').all());
console.log('Quarantine reasons (all time):');
console.table(db.prepare("SELECT quarantine_reason reason, COUNT(*) n FROM incoming_service_emails WHERE quarantine_reason IS NOT NULL GROUP BY 1 ORDER BY n DESC").all());
console.log('Latest 15 rows (no bodies):');
console.table(db.prepare('SELECT id, received_at, status, substr(from_address,1,40) from_addr, substr(subject,1,50) subject, substr(quarantine_reason,1,50) reason FROM incoming_service_emails ORDER BY id DESC LIMIT 15').all());
console.log('Email-sourced service requests:', JSON.stringify(db.prepare("SELECT COUNT(*) n, MAX(created_at) latest FROM service_requests WHERE source = 'Email'").get()));
const ack = db.prepare("SELECT value FROM settings WHERE key = 'service_ack_mail'").get();
console.log('Ack mail enabled:', ack ? !!JSON.parse(ack.value).enabled : '(no setting row)');

(async () => {
  if (!(cfg.imap_host && cfg.imap_user && cfg.imap_pass)) { console.log('\nIMAP: not configured, skipping.'); return; }
  const { ImapFlow } = require('imapflow');
  const client = new ImapFlow({ host: cfg.imap_host, port: Number(cfg.imap_port || 993), secure: cfg.imap_secure !== false, auth: { user: cfg.imap_user, pass: cfg.imap_pass }, logger: false });
  client.on('error', () => {});
  try { await client.connect(); } catch (e) { console.log('\nIMAP connect FAILED:', e.message, e.responseText || ''); return; }
  try {
    const lock = await client.getMailboxLock(cfg.mailbox || 'INBOX', { readOnly: true });
    try {
      const since = new Date(Date.now() - days * 86400000);
      const n = async (q) => (await client.search(q, { uid: true })).length;
      console.log(`\nIMAP ${cfg.mailbox || 'INBOX'} (read-only): total=${client.mailbox.exists}`);
      console.log(`  last ${days}d: total=${await n({ since })} UNSEEN=${await n({ since, seen: false })} SEEN=${await n({ since, seen: true })}`);
      console.log(`  UNSEEN all time=${await n({ seen: false })}`);
    } finally { lock.release(); }
  } catch (e) { console.log('\nIMAP search FAILED:', e.message); }
  await client.logout().catch(() => {});
})();
