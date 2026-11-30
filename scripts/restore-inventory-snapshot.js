#!/usr/bin/env node
// Disaster restore of the whole database from the snapshot an Inventory Upload took just before it applied (<backupDir>/inventory-imports/<stamp>-batch<N>/erp.db).
// THIS DISCARDS EVERYTHING ELSE THAT WAS DONE SINCE THAT SNAPSHOT (receipts, issues, approvals ...) - to undo only one upload, use "Rollback" on the
// Inventory Upload page instead. Stop the ERP server first. Dry run by default; --apply backs the live DB up next to itself, then replaces it.
//
// Usage: node scripts/restore-inventory-snapshot.js <snapshot-erp.db> <live-erp.db> [--apply]
'use strict';
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const [snap, live] = process.argv.slice(2).filter(a => !a.startsWith('--'));
const apply = process.argv.includes('--apply');
if (!snap || !live) { console.error('Usage: node scripts/restore-inventory-snapshot.js <snapshot-erp.db> <live-erp.db> [--apply]'); process.exit(1); }
for (const f of [snap, live]) if (!fs.existsSync(f)) { console.error('Not found: ' + f); process.exit(1); }

const count = (file) => {
  const d = new DatabaseSync(file, { readOnly: true });
  const r = { items: d.prepare('SELECT COUNT(*) n FROM items').get().n, movements: d.prepare('SELECT COUNT(*) n FROM stock_movements').get().n, last_movement: d.prepare('SELECT COALESCE(MAX(id),0) n FROM stock_movements').get().n };
  d.close();
  return r;
};
console.log('snapshot:', JSON.stringify(count(snap)));
console.log('live    :', JSON.stringify(count(live)));
if (!apply) { console.log('\nDry run only. Re-run with --apply (server stopped) to replace the live database with the snapshot.'); process.exit(0); }

const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const safety = `${live}.before-restore-${stamp}`;
fs.copyFileSync(live, safety);
for (const ext of ['-wal', '-shm']) if (fs.existsSync(live + ext)) fs.rmSync(live + ext); // a stale WAL would be replayed over the restored file
fs.copyFileSync(snap, live);
console.log(`Restored. The previous live database was kept at ${path.resolve(safety)}`);
