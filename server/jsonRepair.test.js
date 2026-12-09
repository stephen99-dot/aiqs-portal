// Rescuing a cut-off tool call: finished entries survive, half-written ones
// never get through, and whole documents pass untouched.
const test = require('node:test');
const assert = require('node:assert');
const { repairJson } = require('./jsonRepair');

const doc = {
  project_name: 'House, 3 Main St', confidence: 'medium',
  items: [
    { section: 'Substructure', item: 'Strip foundations', unit: 'm3', qty: 12.5, working: '25 × 0.6 × 0.8, plus 4%' },
    { section: 'Frame', item: 'Blockwork "inner" leaf, 7N', unit: 'm2', qty: 180 },
    { section: 'Roof', item: 'Concrete tiles', unit: 'm2', qty: 95 },
  ],
  materials: [{ name: 'Facing brick 65mm', qty: 6000, unit: 'each' }],
  assumptions: ['Level site, good access', 'Mains on the road'],
};
const full = JSON.stringify(doc);

test('a whole document passes untouched', () => {
  assert.deepEqual(repairJson(full), doc);
});

test('cut part-way through a line: the finished lines are kept, the half-written one dropped', () => {
  const cut = full.slice(0, full.indexOf('Concrete tiles') + 4);
  const r = repairJson(cut);
  assert.equal(r.items.length, 2);
  assert.deepEqual(r.items[1], doc.items[1], 'quotes and commas inside strings are handled');
  assert.equal(r.project_name, doc.project_name);
});

test('cut inside a later list: every line survives', () => {
  const r = repairJson(full.slice(0, full.indexOf('Mains')));
  assert.equal(r.items.length, 3);
  assert.deepEqual(r.assumptions, ['Level site, good access']);
});

test('at every cut point the result is valid and never holds a half-written line', () => {
  for (let n = 1; n < full.length; n++) {
    const r = repairJson(full.slice(0, n));
    if (r == null) continue;
    for (const it of r.items || []) assert.ok(doc.items.some((d) => JSON.stringify(d) === JSON.stringify(it)), 'cut at ' + n + ' kept a partial line: ' + JSON.stringify(it));
  }
});

test('nothing to rescue gives null', () => {
  assert.equal(repairJson(''), null);
  assert.equal(repairJson('{"proj'), null);
  assert.equal(repairJson(null), null);
});
