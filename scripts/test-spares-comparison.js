// Self-check for lib/sparesComparison.js on a throwaway database: node scripts/test-spares-comparison.js
const assert = require('assert');
const fs = require('fs'), os = require('os'), path = require('path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'spares-'));
const { db } = require('../db');
const sc = require('../lib/sparesComparison');

const run = (sql, ...a) => Number(db.prepare(sql).run(...a).lastInsertRowid);
const client = run("INSERT INTO clients (name) VALUES ('C')");
const offer = (no, status) => run("INSERT INTO offers (offer_no, client_id, offer_format, status) VALUES (?,?,'Spares',?)", no, client, status);
const line = (o, title) => run("INSERT INTO offer_items (offer_id, item_code, section_title, description, qty, unit_price, discount_amount, total_price) VALUES (?,'A',?,'same text',2,500,100,900)", o, title);

line(offer('1', 'Sent'), 'Bearing 6205');
line(offer('2', 'Sent'), 'Bearing 6310');
line(offer('3', 'Draft'), 'Draft only');

const rows = sc.perCustomer(client);
assert.deepStrictEqual(rows.map(r => r.spare).sort(), ['Bearing 6205', 'Bearing 6310']); // same line letter and description stay apart
assert.strictEqual(rows[0].last_quoted_rate, 450);
assert.strictEqual(sc.searchBySpare('6310 bearing').length, 1);
console.log('sparesComparison: all assertions passed');
