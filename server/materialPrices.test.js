// Live merchant material prices (server/materialPrices.js): matching a buy list
// to catalogue products, choosing an honest price (live and fresh first, a
// pack price read as a unit price never, a builder's own catalogue rows never),
// ex-VAT costing, merchant baskets on live prices only, and the materials
// check that may only RAISE MAX's own library / estimated rates.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.AIQS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'aiqs-matprices-'));
process.env.NODE_ENV = 'test';

const db = require('./database');
const mp = require('./materialPrices');

// ── A small catalogue we control (non-empty, so nothing is seeded over it) ──
const ago = (days) => new Date(Date.now() - days * 864e5).toISOString().replace(/\.\d+Z$/, 'Z');
const sup = db.prepare('INSERT INTO suppliers (id, name, account_type) VALUES (?, ?, ?)');
[['s_w', 'Wickes', 'retail'], ['s_s', 'Screwfix', 'retail'], ['s_t', 'Toolstation', 'retail']].forEach((r) => sup.run(...r));
const mat = db.prepare('INSERT INTO materials (id, canonical_name, category, default_unit, search_aliases, created_by) VALUES (?, ?, ?, ?, ?, ?)');
mat.run('m_pb', 'Plasterboard 12.5mm 2400 x 1200mm', 'Plasterboard', 'sheet', 'gyproc,sheetrock,drywall', 'catalogue');
mat.run('m_pb9', 'Plasterboard 9.5mm 2400 x 1200mm', 'Plasterboard', 'sheet', 'gyproc', 'catalogue');
mat.run('m_mf', 'Multi-Finish Plaster 25kg', 'Plaster', 'bag', 'skim,multi finish', 'catalogue');
mat.run('m_tile', 'Concrete Roof Tile', 'Roofing', 'each', 'roof tile', 'catalogue');
mat.run('m_timber', 'Treated Sawn Timber 47 x 100mm', 'Timber', 'length', '4x2,4 by 2', 'catalogue');
mat.run('m_mine', 'Unicorn Glitter Grout', 'Tiling', 'tub', '', 'user-a'); // a builder's own row: never shared
let pid = 0;
const price = (material, supplier, p, { unit = null, via = 'scrape', days = 1, stock = 1, by = 'live', url = null } = {}) =>
  db.prepare('INSERT INTO price_entries (id, material_id, supplier_id, price, unit, captured_via, captured_at, in_stock, created_by, source_url) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run('pe' + (++pid), material, supplier, p, unit, via, ago(days), stock, by, url);
// Plasterboard: three live prices (the cheapest out of stock), a guide, and a
// builder's own £1 row that must never be used.
price('m_pb', 's_w', 13.80, { unit: 'sheet', days: 2, url: 'https://www.wickes.co.uk/pb' });
price('m_pb', 's_s', 12.60, { unit: 'sheet', days: 1, url: 'https://www.screwfix.com/pb' });
price('m_pb', 's_t', 11.40, { unit: 'sheet', days: 1, stock: 0 });
price('m_pb', 's_t', 12.00, { unit: 'sheet', via: 'estimate', by: 'catalogue' });
price('m_pb', 's_w', 1.00, { unit: 'sheet', via: 'manual', by: 'user-a' });
price('m_pb9', 's_w', 11.00, { unit: 'sheet', days: 3 });
price('m_mf', 's_w', 10.80, { unit: 'bag', days: 1 });
price('m_mf', 's_s', 9.50, { unit: 'bag', via: 'estimate', by: 'catalogue' });
// Roof tile: the "live" £116 is a pack price read as a unit price.
price('m_tile', 's_w', 116.00, { unit: 'each', days: 1 });
price('m_tile', 's_s', 1.80, { unit: 'each', via: 'estimate', by: 'catalogue' });
// Timber: only an old live price.
price('m_timber', 's_w', 6.00, { unit: 'length', days: 60 });
price('m_timber', 's_t', 5.00, { unit: 'length', via: 'estimate', by: 'catalogue' });
price('m_mine', 's_w', 3.00, { unit: 'tub', via: 'manual', by: 'user-a' });
mp.reset();

const ex = (p) => Math.round((p / 1.2) * 100) / 100;

// ── Matching ─────────────────────────────────────────────────────────────────
test('trade names and sizes find the right product; a different size or nonsense does not', () => {
  assert.equal(mp.matchOne('12.5mm plasterboard').material.id, 'm_pb');
  assert.equal(mp.matchOne('Gyproc 12.5mm board').material.id, 'm_pb');
  assert.equal(mp.matchOne('plasterboard 9.5mm').material.id, 'm_pb9');
  assert.equal(mp.matchOne('multi-finish 25kg').material.id, 'm_mf');
  assert.equal(mp.matchOne('4x2 treated timber').material.id, 'm_timber');
  const m = mp.matchOne('unicorn dust');
  assert.ok(!m || m.confidence === 'low', 'nonsense is not a confident match: ' + JSON.stringify(m));
});

test('a builder\'s own catalogue rows are never searched or priced for anyone', () => {
  assert.ok(!mp.search('unicorn glitter grout').some((p) => p.id === 'm_mine'));
  const offers = mp.offersFor('m_pb');
  assert.ok(!offers.some((o) => o.price === 1), 'the builder-typed £1 price is not an offer');
  assert.equal(offers.length, 4);
});

// ── Choosing a price ─────────────────────────────────────────────────────────
test('the cheapest fresh in-stock live price is chosen, ex VAT is shelf ÷ 1.2, and a preferred merchant is honoured', () => {
  const offers = mp.offersFor('m_pb');
  const best = mp.pickOffer(offers);
  assert.equal(best.supplier, 'Screwfix', 'Toolstation is cheaper but out of stock');
  assert.equal(best.price, 12.6);
  assert.equal(best.price_ex_vat, ex(12.6));
  assert.equal(best.fresh, true);
  assert.equal(mp.pickOffer(offers, { supplier: 'Wickes' }).supplier, 'Wickes');
  assert.equal(mp.pickOffer(offers, { supplier: 'Nobody' }).supplier, 'Screwfix', 'an unknown merchant falls back to the best');
});

test('a live price far from the guide is suspect: shown with the guide, never chosen', () => {
  const offers = mp.offersFor('m_tile');
  const live = offers.find((o) => o.kind === 'live');
  assert.equal(live.suspect, true);
  assert.equal(live.guide_price, 1.8);
  const best = mp.pickOffer(offers);
  assert.equal(best.kind, 'guide');
  assert.equal(best.price, 1.8);
});

test('a live price older than 30 days is not fresh', () => {
  const live = mp.offersFor('m_timber').find((o) => o.kind === 'live');
  assert.equal(live.fresh, false);
  assert.ok(live.age_days >= 59);
});

// ── A buy list, priced ───────────────────────────────────────────────────────
const BUY = [
  { name: 'Plasterboard 12.5mm', qty: 20, unit: 'sheet', for_item: 'Board the walls' },
  { name: 'Multi-finish plaster 25kg', qty: 4, unit: 'bag', for_item: 'Skim the walls' },
  { name: 'Concrete roof tile', qty: 100, unit: 'each', for_item: 'Retile the porch' },
  { name: 'Treated timber 4x2', qty: 10, unit: 'length', for_item: 'Studwork' },
  { name: 'Unicorn dust', qty: 1, unit: 'each', for_item: 'Board the walls' },
];

test('a buy list is priced row by row with where each price came from', () => {
  const s = mp.buildSchedule(BUY);
  const by = Object.fromEntries(s.rows.map((r) => [r.name, r]));
  assert.equal(by['Plasterboard 12.5mm'].status, 'priced');
  assert.equal(by['Plasterboard 12.5mm'].chosen.basis, 'live');
  assert.equal(by['Plasterboard 12.5mm'].cost_ex_vat, Math.round(20 * ex(12.6) * 100) / 100);
  assert.equal(by['Concrete roof tile'].chosen.basis, 'guide');
  assert.equal(by['Concrete roof tile'].suspect_skipped, 1);
  assert.equal(by['Treated timber 4x2'].chosen.basis, 'live_stale');
  assert.equal(by['Unicorn dust'].status, 'unmatched');
  assert.equal(s.summary.items, 5);
  assert.equal(s.summary.priced, 4);
  assert.equal(s.summary.live, 2);
  assert.equal(s.summary.live_stale, 1);
  assert.equal(s.summary.guide, 1);
  assert.equal(s.summary.unmatched, 1);
  assert.equal(s.vat_rate_pct, 20);
  const alt = by['Plasterboard 12.5mm'].alternatives.map((a) => a.supplier);
  assert.ok(alt.includes('Wickes') && alt.includes('Toolstation'));
});

test('merchant baskets use live prices only — never a guide figure or a suspect price', () => {
  const s = mp.buildSchedule(BUY);
  const wickes = s.baskets.find((b) => b.supplier === 'Wickes');
  // Wickes: plasterboard, multi-finish, timber (older live). Not the suspect tile.
  assert.equal(wickes.lines, 3);
  assert.equal(wickes.of_lines, 4);
  assert.equal(wickes.fresh_lines, 2);
  assert.equal(wickes.total_ex_vat, Math.round((20 * ex(13.8) + 4 * ex(10.8) + 10 * ex(6)) * 100) / 100);
  assert.equal(wickes.most_items, true);
  assert.equal(wickes.cheapest, false, 'Wickes has 3 of 4 and nobody else has those 3: not comparable, so not "cheapest"');
  const screwfix = s.baskets.find((b) => b.supplier === 'Screwfix');
  assert.equal(screwfix.lines, 1, 'the Screwfix guide figures are not in its basket');
  const toolstation = s.baskets.find((b) => b.supplier === 'Toolstation');
  assert.equal(toolstation.out_of_stock, 1);
  assert.equal(s.summary.cheapest_supplier, null);
});

test('"cheapest" is only given like for like: same items, or one merchant with the whole list', () => {
  // Plasterboard alone: Wickes, Screwfix and Toolstation all have it.
  const one = mp.buildSchedule([{ name: 'Plasterboard 12.5mm', qty: 10, unit: 'sheet' }]);
  assert.equal(one.summary.cheapest_supplier, 'Toolstation', 'cheapest of three baskets with the same item');
  // Multi-finish (Wickes only live) and timber (Wickes only live): Wickes has the whole list.
  const whole = mp.buildSchedule([{ name: 'Multi-finish plaster 25kg', qty: 2, unit: 'bag' }, { name: 'Treated timber 4x2', qty: 3, unit: 'length' }]);
  assert.equal(whole.summary.cheapest_supplier, 'Wickes');
  assert.equal(whole.baskets[0].lines, whole.baskets[0].of_lines);
});

test('a quantity in a different kind of unit from how it is sold is flagged, not costed', () => {
  const s = mp.buildSchedule([{ name: 'Plasterboard 12.5mm', qty: 30, unit: 'm2' }]);
  assert.equal(s.rows[0].status, 'unit_mismatch');
  assert.equal(s.rows[0].cost_ex_vat, null);
  assert.equal(s.summary.cost_ex_vat, 0);
});

test('pricing at one merchant prices each row there when it can', () => {
  const s = mp.buildSchedule(BUY, { supplier: 'Wickes' });
  const pb = s.rows.find((r) => r.name === 'Plasterboard 12.5mm');
  assert.equal(pb.chosen.supplier, 'Wickes');
  assert.equal(s.summary.supplier, 'Wickes');
});

// ── Do the lines' rates carry today's materials? ─────────────────────────────
const LINES = () => [
  // MAX's library rate, light on materials: £5/sheet-area with £2 materials.
  { item: 'Board the walls', qty: 20, rate: 5, labour: 3, materials: 2, rate_source: 'base_library' },
  // The builder's own rate: compared, never changed.
  { item: 'Skim the walls', qty: 4, rate: 3, labour: 2, materials: 1, rate_source: 'client_library' },
  // Light, but its only price is a guide figure: no top-up.
  { item: 'Retile the porch', qty: 100, rate: 0.5, labour: 0.3, materials: 0.2, rate_source: 'ai_estimated' },
  // Light, but its only live price is older than 30 days: no top-up.
  { item: 'Studwork', qty: 10, rate: 1, labour: 0.5, materials: 0.5, rate_source: 'base_library' },
  // No materials on the list.
  { item: 'Skip hire', qty: 1, rate: 280, rate_source: 'base_library' },
];

test('only a light, fully priced, live-backed library or estimated line gets a top-up', () => {
  const s = mp.buildSchedule(BUY.filter((b) => b.name !== 'Unicorn dust'));
  const chk = mp.checkLines(LINES(), s);
  const by = Object.fromEntries(chk.lines.map((e) => [e.item, e]));
  assert.equal(chk.summary.checked, 4, 'the skip has no materials to check');

  const board = by['Board the walls'];
  assert.equal(board.materials_allowance, 40); // 20 × £5 × 40%
  const cost = Math.round(20 * ex(12.6) * 100) / 100;
  assert.equal(board.needed_ex_vat, Math.round(cost * 1.1 * 100) / 100, 'today\'s cost plus 10% sundries');
  assert.equal(board.status, 'light');
  assert.ok(board.top_up);
  assert.equal(board.top_up.from_rate, 5);
  assert.equal(board.top_up.to_rate, Math.round(((100 + board.gap_ex_vat) / 20) * 100) / 100);

  assert.equal(by['Skim the walls'].status, 'light');
  assert.equal(by['Skim the walls'].own_rate, true);
  assert.ok(!by['Skim the walls'].top_up, 'the builder\'s own rate is never raised');
  assert.ok(!by['Retile the porch'].top_up, 'a guide price never moves an estimate');
  assert.equal(by['Retile the porch'].live_backed, false);
  assert.ok(!by['Studwork'].top_up, 'an older live price never moves an estimate');

  assert.equal(chk.summary.top_ups, 1);
  assert.equal(chk.summary.light_own_rates, 1);
});

test('a line with a material that could not be priced is partial, not topped up', () => {
  const s = mp.buildSchedule(BUY);
  const chk = mp.checkLines(LINES(), s);
  const board = chk.lines.find((e) => e.item === 'Board the walls');
  assert.equal(board.status, 'partial');
  assert.ok(!board.top_up);
});

test('a generous rate is left alone — live prices never lower a rate', () => {
  const s = mp.buildSchedule([{ name: 'Plasterboard 12.5mm', qty: 2, unit: 'sheet', for_item: 'Patch' }]);
  const chk = mp.checkLines([{ item: 'Patch', qty: 1, rate: 500, labour: 250, materials: 250, rate_source: 'base_library' }], s);
  assert.equal(chk.lines[0].status, 'covered');
  assert.ok(!chk.lines[0].top_up);
  assert.equal(chk.summary.top_ups, 0);
});

test('the builder\'s materials markup raises what today\'s prices need', () => {
  const s = mp.buildSchedule(BUY.slice(0, 1));
  const plain = mp.checkLines(LINES(), s).lines[0];
  const marked = mp.checkLines(LINES(), s, { markupPct: 20 }).lines[0];
  assert.equal(marked.needed_ex_vat, Math.round(plain.needed_ex_vat * 1.2 * 100) / 100);
  assert.ok(marked.top_up.to_rate > plain.top_up.to_rate);
});

test('applying a top-up keeps labour and puts the extra on materials, per unit or per line as the line has it', () => {
  const s = mp.buildSchedule(BUY.slice(0, 1));
  const lines = LINES();
  const chk = mp.checkLines(lines, s);
  const out = mp.applyTopUps(lines, chk);
  assert.equal(out.changes.length, 1);
  const board = out.lines[0];
  const to = chk.lines[0].top_up.to_rate;
  assert.equal(board.rate, to);
  assert.equal(board.labour, 3, 'per-unit labour kept');
  assert.equal(board.materials, Math.round((to - 3) * 100) / 100);
  assert.equal(out.added_ex_vat, Math.round((20 * to - 100) * 100) / 100);
  for (let i = 1; i < lines.length; i++) assert.strictEqual(out.lines[i], lines[i], 'other lines untouched');

  // The same line written with line totals (the pricer's shape).
  const totals = [{ item: 'Board the walls', qty: 20, rate: 5, labour: 60, materials: 40, rate_source: 'base_library' }];
  const chk2 = mp.checkLines(totals, s);
  const out2 = mp.applyTopUps(totals, chk2);
  assert.equal(out2.lines[0].labour, 60);
  assert.equal(out2.lines[0].materials, Math.round((20 * out2.lines[0].rate - 60) * 100) / 100);
});

test('a top-up is not applied to a line whose rate has changed since the check', () => {
  const s = mp.buildSchedule(BUY.slice(0, 1));
  const lines = LINES();
  const chk = mp.checkLines(lines, s);
  lines[0] = { ...lines[0], rate: 6 };
  const out = mp.applyTopUps(lines, chk);
  assert.equal(out.changes.length, 0);
  assert.equal(out.lines[0].rate, 6);
});

test('a line with an est_rate and no source counts as MAX\'s estimate; anything else is the builder\'s', () => {
  assert.equal(mp.isToppable({ rate_source: 'base_library' }), true);
  assert.equal(mp.isToppable({ rate_source: 'fallback_corrected' }), true);
  assert.equal(mp.isToppable({ est_rate: 12 }), true);
  assert.equal(mp.isToppable({ rate_source: 'client_library' }), false);
  assert.equal(mp.isToppable({ rate_source: 'stated' }), false);
  assert.equal(mp.isToppable({}), false);
});

// ── Search, browse and the freshness note ────────────────────────────────────
test('search returns product cards with the best price and the live spread', () => {
  const r = mp.search('plasterboard 12.5mm');
  assert.equal(r[0].id, 'm_pb');
  assert.equal(r[0].best.supplier, 'Screwfix');
  assert.equal(r[0].best.basis, 'live');
  assert.equal(r[0].live_low, 11.4);
  assert.equal(r[0].live_high, 13.8);
  assert.ok(r[0].live_suppliers.length >= 3);
  const live = mp.browse({ live: true, limit: 50 });
  assert.ok(live.every((p) => p.live_prices > 0));
  const p = mp.product('m_tile');
  assert.ok(p.offers.some((o) => o.suspect));
  assert.ok(mp.categories().some((c) => c.name === 'Plasterboard' && c.live > 0));
});

test('the freshness status counts live prices and the newest check', () => {
  const st = mp.status();
  assert.equal(st.state, 'live');
  assert.equal(st.live_prices, 7);
  assert.ok(st.fresh_prices >= 6);
  assert.ok(st.days_since_check <= 1);
  assert.ok(st.suppliers.some((x) => x.supplier === 'Wickes'));
});

test('the stored list keeps only what is needed to price it again', () => {
  const s = mp.buildSchedule(BUY);
  const list = mp.storedList(s);
  assert.equal(list.length, 5);
  assert.deepStrictEqual(Object.keys(list[0]).sort(), ['for_item', 'name', 'note', 'qty', 'search', 'unit']);
  assert.deepStrictEqual(mp.buildSchedule(list).summary.cost_ex_vat, s.summary.cost_ex_vat);
});

test('a list is capped and junk rows are dropped', () => {
  const many = Array.from({ length: 60 }, (_, i) => ({ name: 'Item ' + i, qty: 1 }));
  assert.equal(mp.normaliseList(many).length, mp.MAX_MATERIALS);
  assert.equal(mp.normaliseList([null, { name: '' , qty: 1 }, { name: 'x', qty: 0 }, 'str']).length, 0);
});
