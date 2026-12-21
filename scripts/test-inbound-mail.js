// Run: DATA_DIR=<scratch> node scripts/test-inbound-mail.js
// Stubs IMAP + mailparser + classifier to check the scan's routing rules.
const assert = require('assert');
const os = require('os'), path = require('path'), fs = require('fs');
process.env.DATA_DIR = process.env.DATA_DIR || fs.mkdtempSync(path.join(os.tmpdir(), 'inb-'));
const stub = (id, exp) => { const p = require.resolve(id); require.cache[p] = { id: p, filename: p, loaded: true, exports: exp }; };

let mails = [], verdict = 'SERVICE', flagged = [];
stub('imapflow', { ImapFlow: class {
  async connect() {} async logout() {}
  async getMailboxLock() { return { release() {} }; }
  async search() { return mails.map((_, i) => i + 1); }
  async fetchOne(uid) { return { source: Buffer.from(String(uid)), internalDate: mails[uid - 1].internalDate }; }
  async messageFlagsAdd(uid) { flagged.push(uid); }
} });
stub('mailparser', { simpleParser: async (buf) => mails[Number(buf.toString()) - 1].parsed });
stub(require.resolve('../lib/emailClassifier'), { classifyServiceEmail: async () => verdict });

const dbm = require('../db'); const { db } = dbm;
if (dbm.bootstrapServiceRequestApproval) dbm.bootstrapServiceRequestApproval();
const settings = require('../lib/settings');
const inbound = require('../lib/inboundMail');
settings.setInboundMailSettings({ enabled: true, imap_host: 'h', imap_user: 'u', imap_pass: 'p' });
const put = (k, v) => db.prepare('INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(k, JSON.stringify(v));
const mk = (id, date, internalDate) => ({ internalDate, parsed: { messageId: id, date, subject: 'Pump leaking', text: 'please repair', from: { value: [{ address: 'cust@acme-pumps.com', name: 'Cust' }] }, to: { value: [] }, headers: new Map() } });
const status = (id) => db.prepare('SELECT status, quarantine_reason r FROM incoming_service_emails WHERE message_id = ?').get(id);

(async () => {
  put('inbound_mail_created_after', '2026-12-19 10:00:00');
  mails = [mk('<new>', new Date('2026-12-20T10:00:00+05:30')), mk('<old>', new Date('2026-12-15T10:00:00+05:30')),
    mk('<nodate>', undefined, undefined), mk('<baddate>', new Date('x'), new Date('2026-12-20T10:00:00+05:30'))];
  let r = await inbound.runInboundMailScan();
  assert.equal(status('<new>').status, 'AutoCreated');
  assert.equal(status('<old>').r, 'Received before auto-create cutoff');
  assert.equal(status('<nodate>').status, 'Quarantined');
  assert.equal(status('<baddate>').status, 'AutoCreated', 'invalid Date falls back to IMAP internalDate');
  assert.equal(flagged.length, 4);

  verdict = null; mails = [mk('<noai>', new Date('2026-12-20T11:00:00+05:30'))];
  const srBefore = db.prepare('SELECT COUNT(*) c FROM service_requests').get().c;
  await inbound.runInboundMailScan();
  assert.equal(status('<noai>').r, 'AI classifier unavailable - needs manual review');
  assert.equal(db.prepare('SELECT COUNT(*) c FROM service_requests').get().c, srBefore);

  settings.setInboundMailSettings({ enabled: false });
  r = await inbound.runInboundMailScan();
  assert.equal(r.notRunning, true);
  assert.equal(JSON.parse(db.prepare("SELECT value FROM settings WHERE key='inbound_mail_status'").get().value).notRunning, true);
  console.log('inbound mail checks passed'); process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
