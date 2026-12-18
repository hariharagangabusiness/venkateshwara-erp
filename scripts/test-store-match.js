// Run: node scripts/test-store-match.js   (pure matcher cases; no rows are written)
const assert = require('node:assert');
const { matchStoreItems } = require('../lib/storeMatch');
const items = [
  { id: 1, item_code: 'I-08037', name: 'Ball Bearing 6205', unit: 'Nos', hsn_code: '8482' },
  { id: 2, item_code: 'I-08038', name: 'Ball Bearing 6305', unit: 'Nos', hsn_code: '8482' },
  { id: 3, item_code: 'ITM-1001', name: 'Gate Valve 25mm', unit: 'Nos', hsn_code: '8481' },
  { id: 4, item_code: 'I-08040', name: 'Gate Valve 50mm', unit: 'Nos', hsn_code: '8481' },
];
const m = (t, x = {}) => matchStoreItems({ title: t, ...x }, items);
const ids = (a) => a.map(i => i.id);

assert.deepStrictEqual(ids(m('Bearing, Ball 6205').high), [1]);                  // word order
assert.deepStrictEqual(ids(m('Gate Valve 25 mm').high), [3]);                    // spaced number+unit
assert.deepStrictEqual(ids(m('Ball Bearing 6205', { hsn_code: '8482' }).high), [1]);
assert.deepStrictEqual(m('Ball Bearing 6205', { hsn_code: '9999' }).high, []);   // exact name, different HSN -> candidate only
assert.deepStrictEqual(ids(m('Ball Bearing 6205', { hsn_code: '9999' }).near), [1]);
assert.deepStrictEqual(ids(m('Bal Bearing 6205').near), [1]);                    // typo is a candidate, never auto
assert.deepStrictEqual(m('Bal Bearing 6205').high, []);
assert.deepStrictEqual(m('Ball Bearing 6405'), { high: [], near: [] });          // different model number
assert.deepStrictEqual(m('Gate Valve 80mm'), { high: [], near: [] });
assert.deepStrictEqual(ids(m('Anything', { part_code: 'itm-1001' }).high), [3]); // part code = item code
assert.strictEqual(matchStoreItems({ title: 'Ball Bearing 6205' }, items.concat({ id: 9, item_code: 'X', name: 'ball bearing 6205' })).high.length, 2); // ambiguous
console.log('storeMatch: all assertions passed');
