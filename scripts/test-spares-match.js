// Run: node scripts/test-spares-match.js  (pure compare() cases + check() through the exported API)
const assert = require('node:assert');
const { compare, check } = require('../lib/sparesMatch');
const lvl = (a, b) => (compare(a, b) || {}).level || null;
const t = (title, extra = {}) => ({ title, ...extra });

assert.strictEqual(lvl(t('Ball Bearing 6205'), t('Ball Bearing 6305')), null);
assert.strictEqual(lvl(t('Gate Valve 25mm'), t('Gate Valve 50mm')), null);
assert.strictEqual(lvl(t('Pump 3HP'), t('Pump 5HP')), null);
assert.strictEqual(lvl(t('Bal Bearing 6205'), t('Ball Bearing 6205')), 'near');
assert.strictEqual(lvl(t('Bearing, Ball 6205'), t('Ball Bearing 6205')), 'exact');
assert.strictEqual(lvl(t('Seal 35 x 52 x 7'), t('seal 35x52x7')), 'exact');
assert.strictEqual(lvl(t('Ball Bearings 6205'), t('Ball Bearing 6205')), 'exact');
assert.strictEqual(lvl(t('Completely different thing', { part_code: 'AB-12' }), t('Other name', { part_code: 'ab12' })), 'near');
assert.strictEqual(lvl(t('Ball Bearing 6205', { hsn_code: '8482' }), t('Ball Bearing 6305', { hsn_code: '8482' })), null);
assert.strictEqual(lvl(t('Hex Bolt Washer'), t('Hex Bolt Washers Set')), 'near'); // no digits: old rules intact
const long1 = 'Heavy duty mechanical shaft seal assembly with spring 35x52x7 for pump';
assert.strictEqual(lvl(t(long1), t(long1.replace('35x52x7', '35x52x8'))), 'near'); // long title override
assert.deepStrictEqual(check(t('Ball Bearing 6205'), { candidates: [{ id: 1, source: 'library', title: 'Ball Bearing 6305' }] }), { exact: [], near: [] });
console.log('sparesMatch: all assertions passed');
