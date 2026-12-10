// MAX with live merchant prices: the take-off lists the materials, they are
// priced at today's merchant prices, light LIBRARY lines are raised (never the
// builder's own rates), the estimate keeps the buy list, and the estimate's
// materials can be viewed, re-priced at one merchant, downloaded, undone and
// re-applied — by its owner only, never on a locked estimate.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

process.env.AIQS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'aiqs-maxmat-'));
process.env.JWT_SECRET = 'test-secret';
process.env.NODE_ENV = 'test';
process.env.MAX_ROLLOUT = 'all';
process.env.ENABLE_WEB_SEARCH = '0';
process.env.ANTHROPIC_API_KEY = 'test-key';
delete process.env.OPENAI_API_KEY;

// ── A scripted model ─────────────────────────────────────────────────────────
const realClient = require('./anthropicClient');
let script = [];
const modelCalls = [];
function reply(blocks) {
  return async (opts) => {
    modelCalls.push(opts);
    return { ok: true, text: blocks.filter((b) => b.type === 'text').map((b) => b.text).join(''), blocks, toolUse: blocks.filter((b) => b.type === 'tool_use'), usage: { tokensIn: 10, tokensOut: 5 }, stopReason: null };
  };
}
function forced(name, json) { return async (opts) => { modelCalls.push(opts); return { ok: true, json, text: '', blocks: [], toolUse: [{ name, input: json }], usage: { tokensIn: 10, tokensOut: 5 } }; }; }
let seq = 0;
const say = (text) => ({ type: 'text', text });
const use = (name, input) => ({ type: 'tool_use', id: 'tu_' + (++seq), name, input });
require.cache[require.resolve('./anthropicClient')].exports = {
  ...realClient,
  callModel: async (opts) => {
    if (/summar|memory|learn/i.test(opts.action || '')) return { ok: false, status: 503 };
    const next = script.shift();
    if (!next) return { ok: false, status: 503, error: { message: 'nothing scripted for ' + (opts.action || '?') } };
    return next(opts);
  },
};
require.cache[require.resolve('./autoLearn')] = { id: require.resolve('./autoLearn'), filename: require.resolve('./autoLearn'), loaded: true, exports: {
  extractAndStore: async () => [], maybeSummariseConversation: async () => null, retrieveRelevantSummaries: async () => [], formatSummariesForPrompt: () => '', ensureSchema() {},
} };

const db = require('./database');
const express = require('express');
const { generateToken, authMiddleware } = require('./auth');
const engine = require('./maxEngine');
const mp = require('./materialPrices');
const playbooks = require('./playbooks');

// ── A small catalogue we control ─────────────────────────────────────────────
const ago = (days) => new Date(Date.now() - days * 864e5).toISOString().replace(/\.\d+Z$/, 'Z');
db.prepare("INSERT INTO suppliers (id, name, account_type) VALUES ('s_w', 'Wickes', 'retail'), ('s_s', 'Screwfix', 'retail')").run();
const mat = db.prepare("INSERT INTO materials (id, canonical_name, category, default_unit, search_aliases, created_by) VALUES (?, ?, ?, ?, ?, 'catalogue')");
mat.run('m_mot', 'MOT Type 1 Sub-base Bulk Bag', 'Aggregates', 'bag', 'type 1,hardcore,sub base');
mat.run('m_slab', 'Paving Slab 600 x 600mm Grey', 'Landscaping', 'each', 'flag,patio slab');
let pid = 0;
const price = (m, s, p, via, days, by) => db.prepare('INSERT INTO price_entries (id, material_id, supplier_id, price, unit, captured_via, captured_at, in_stock, created_by, source_url) VALUES (?, ?, ?, ?, NULL, ?, ?, 1, ?, ?)')
  .run('pe' + (++pid), m, s, p, via, ago(days), by, via === 'scrape' ? 'https://merchant.example/' + m : null);
price('m_mot', 's_w', 60, 'scrape', 1, 'live');
price('m_mot', 's_s', 66, 'scrape', 2, 'live');
price('m_mot', 's_s', 55, 'estimate', 0, 'catalogue');
price('m_slab', 's_w', 24, 'scrape', 1, 'live');
price('m_slab', 's_s', 20, 'estimate', 0, 'catalogue');
mp.reset();

const app = express();
app.use(express.json({ limit: '5mb' }));
app.use('/api', require('./routes')); // also adds the user columns the auth check reads
app.use('/api', require('./memoryRoutes'));
app.use('/api', require('./activityRoutes').router);
app.use('/api/estimator', require('./estimatorRoutes'));
app.use('/api/max', require('./maxRoutes'));
const server = app.listen(0);
const PORT = server.address().port;
test.after(() => server.close());

for (const [id, email] of [['a', 'alice@t.t'], ['b', 'bob@t.t']]) {
  db.prepare("INSERT INTO users (id, email, password_hash, full_name, company, role, country) VALUES (?, ?, 'x', ?, 'Co', 'client', 'GB')").run(id, email, id.toUpperCase());
}
db.prepare("INSERT INTO client_rate_library (id, user_id, category, item_key, display_name, value, unit) VALUES ('r1', 'a', 'landscaping', 'paving_slabs_600x600', 'Paving slabs 600x600 laid', 95, 'm²')").run();
const tokenA = generateToken({ id: 'a', email: 'alice@t.t', role: 'client' });
const tokenB = generateToken({ id: 'b', email: 'bob@t.t', role: 'client' });
const userA = () => db.prepare('SELECT * FROM users WHERE id = ?').get('a');
const apiA = engine.makeApi({ baseUrl: 'http://127.0.0.1:' + PORT, headers: { Authorization: 'Bearer ' + tokenA } });

function req(method, url, token, body) {
  return new Promise((resolve, reject) => {
    const data = body !== undefined ? JSON.stringify(body) : null;
    const r = http.request({ port: PORT, path: '/api' + url, method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token, ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {}) } }, (res) => {
      let buf = '';
      res.on('data', (c) => (buf += c));
      res.on('end', () => { let parsed = buf; try { parsed = buf ? JSON.parse(buf) : null; } catch (e) { /* text */ } resolve({ status: res.statusCode, body: parsed, headers: res.headers }); });
    });
    r.on('error', reject); if (data) r.write(data); r.end();
  });
}
function collect() { const events = []; return { events, emit: (e) => events.push(e), of: (t) => events.filter((e) => e.type === t) }; }
const lastToolResult = (messages) => {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role === 'user' && Array.isArray(m.content)) { const tr = m.content.find((b) => b.type === 'tool_result'); if (tr) return JSON.parse(tr.content); }
  }
  return null;
};
const linesOf = (id) => db.prepare('SELECT * FROM quote_lines WHERE quote_id = ? ORDER BY sort_order').all(id);
const metaOf = (id) => JSON.parse(db.prepare('SELECT max_meta FROM quotes WHERE id = ?').get(id).max_meta);

const patio = {
  project_name: 'Patio, 4 Elm Road', project_type: 'Landscaping', confidence: 'high', location: 'Manchester M1 1AA',
  items: [
    { section: 'External Works', item: 'Sub-base', description: 'Excavate and lay compacted MOT type 1', unit: 'm2', qty: 20, key: 'hardcore_fill' },
    { section: 'External Works', item: 'Lay slabs', description: 'Lay 600×600 slabs on a full mortar bed', unit: 'm2', qty: 20, key: 'paving_slabs_600x600' },
  ],
  materials: [
    { name: 'MOT Type 1 bulk bag', qty: 5, unit: 'bag', for_item: 'Sub-base' },
    { name: 'Paving slab 600x600 grey', qty: 60, unit: 'each', for_item: 'Lay slabs' },
    { name: 'Mortar mix', qty: 4, unit: 'bag', for_item: 'Not a line on this job' },
  ],
  assumptions: [], exclusions: [], missing_info: [],
};

async function priceIt(user, api) {
  script = [reply([use('price_small_job', { description: 'Price a 20 square metre patio', location: 'Manchester M1 1AA', price_now: true })]), forced('submit_takeoff', patio), reply([say('Done.')])];
  const c = collect();
  const out = await engine.runTurn({ user, text: 'price a 20 m² patio', messages: [], context: { path: '/dashboard', threadId: 't' + (++seq) }, api, emit: c.emit });
  const card = c.of('cards')[0].items[0];
  return { out, card, c };
}

let estimateId = null;
let subBaseFrom = null;

test('pricing a job lists its materials, prices them live, and raises only the light library line', async () => {
  const { out, card } = await priceIt(userA(), apiA);
  assert.equal(card.type, 'estimate');
  assert.ok(card.materials, 'the estimate card carries the materials');
  assert.equal(card.materials.priced, 3 - 1, 'the mortar matched nothing in this catalogue');
  assert.equal(card.materials.cheapest_supplier, 'Wickes');
  assert.equal(card.materials.top_ups, 1);
  estimateId = card.id;

  const meta = metaOf(estimateId);
  assert.equal(meta.materials.v, 1);
  assert.equal(meta.materials.list.length, 3);
  assert.equal(meta.materials.list.find((l) => l.name === 'Mortar mix').for_item, null, 'a for_item that is not a line is dropped');
  assert.equal(meta.materials.top_ups.length, 1);
  assert.equal(meta.materials.top_ups[0].item, 'Sub-base');
  assert.ok(JSON.stringify(meta).length < 60000);

  const lines = linesOf(estimateId);
  const slabs = lines.find((l) => l.item === 'Lay slabs');
  const sub = lines.find((l) => l.item === 'Sub-base');
  assert.equal(slabs.rate, 95, 'the builder\'s own rate is never raised, even though it is light on today\'s slab price');
  assert.equal(sub.rate, meta.materials.top_ups[0].to_rate);
  assert.ok(sub.rate > meta.materials.top_ups[0].from_rate);
  subBaseFrom = meta.materials.top_ups[0].from_rate;

  const result = lastToolResult(out.messages);
  assert.ok(result.materials, 'the model is told about the materials');
  const flags = meta.flags || {};
  if (flags.material_top_ups != null) assert.equal(flags.material_top_ups, 1);
});

test('the estimate\'s materials: today\'s prices, baskets, and the check — for its owner only', async () => {
  const r = await req('GET', '/max/estimates/' + estimateId + '/materials', tokenA);
  assert.equal(r.status, 200);
  assert.equal(r.body.has_list, true);
  assert.equal(r.body.schedule.summary.priced, 2);
  assert.equal(r.body.schedule.summary.cheapest_supplier, 'Wickes');
  const mot = r.body.schedule.rows.find((x) => x.name === 'MOT Type 1 bulk bag');
  assert.equal(mot.chosen.supplier, 'Wickes');
  assert.equal(mot.chosen.basis, 'live');
  assert.equal(mot.cost_ex_vat, 250, '5 × £60 inc VAT = £250 ex VAT');
  const slabCheck = r.body.check.lines.find((e) => e.item === 'Lay slabs');
  assert.equal(slabCheck.own_rate, true);
  assert.equal(r.body.can_undo, true);
  assert.equal(r.body.top_ups.length, 1);

  const other = await req('GET', '/max/estimates/' + estimateId + '/materials', tokenB);
  assert.ok(other.status === 404 || other.status === 403, 'another builder cannot see it: ' + other.status);
  const otherUndo = await req('POST', '/max/estimates/' + estimateId + '/materials', tokenB, { action: 'undo' });
  assert.ok(otherUndo.status === 404 || otherUndo.status === 403);

  const at = await req('GET', '/max/estimates/' + estimateId + '/materials?supplier=Screwfix', tokenA);
  assert.equal(at.body.schedule.rows.find((x) => x.name === 'MOT Type 1 bulk bag').chosen.supplier, 'Screwfix');
});

test('the shopping list downloads as a CSV', async () => {
  const r = await req('GET', '/max/estimates/' + estimateId + '/materials?format=csv', tokenA);
  assert.equal(r.status, 200);
  assert.match(r.headers['content-type'], /text\/csv/);
  assert.match(r.body, /MOT Type 1 bulk bag,5,bag,Sub-base/);
  assert.match(r.body, /Total ex VAT/);
});

test('undo puts the rate back; applying raises it again; both re-total the estimate', async () => {
  const before = db.prepare('SELECT net_total FROM quotes WHERE id = ?').get(estimateId).net_total;
  const u = await req('POST', '/max/estimates/' + estimateId + '/materials', tokenA, { action: 'undo' });
  assert.equal(u.status, 200, JSON.stringify(u.body));
  const sub = linesOf(estimateId).find((l) => l.item === 'Sub-base');
  assert.equal(sub.rate, subBaseFrom);
  const afterUndo = db.prepare('SELECT net_total FROM quotes WHERE id = ?').get(estimateId).net_total;
  assert.ok(afterUndo < before);
  assert.equal(metaOf(estimateId).materials.top_ups.length, 0);
  assert.equal(linesOf(estimateId).find((l) => l.item === 'Lay slabs').rate, 95);

  const again = await req('POST', '/max/estimates/' + estimateId + '/materials', tokenA, { action: 'undo' });
  assert.equal(again.status, 400, 'nothing left to undo');

  const a = await req('POST', '/max/estimates/' + estimateId + '/materials', tokenA, { action: 'apply' });
  assert.equal(a.status, 200, JSON.stringify(a.body));
  assert.equal(a.body.applied.changes.length, 1);
  assert.ok(a.body.verdict && a.body.verdict.status);
  assert.ok(Math.abs(db.prepare('SELECT net_total FROM quotes WHERE id = ?').get(estimateId).net_total - before) < 0.02);
  assert.ok(db.prepare("SELECT COUNT(*) AS n FROM activity_log WHERE event_type = 'max_action' AND user_id = 'a'").get().n >= 2, 'both are on the activity log');
});

test('a rate the builder changed after the top-up is not undone', async () => {
  const lines = linesOf(estimateId).map((l) => ({ ...l }));
  const sub = lines.find((l) => l.item === 'Sub-base');
  sub.rate = 30;
  await apiA.put('/estimator/quotes/' + estimateId + '/lines', { lines });
  const u = await req('POST', '/max/estimates/' + estimateId + '/materials', tokenA, { action: 'undo' });
  assert.equal(u.status, 400);
  assert.equal(linesOf(estimateId).find((l) => l.item === 'Sub-base').rate, 30);
});

test('MAX\'s tools: a material\'s price, an estimate\'s materials, and updating material costs', async () => {
  script = [reply([use('material_prices', { materials: ['MOT type 1 bulk bag'] })]), reply([say('£60 at Wickes.')])];
  let c = collect();
  await engine.runTurn({ user: userA(), text: 'how much is a bulk bag of type 1?', messages: [], context: { path: '/dashboard', threadId: 'tm1' }, api: apiA, emit: c.emit });
  const priceCard = c.of('cards')[0].items[0];
  assert.equal(priceCard.type, 'material');
  assert.equal(priceCard.supplier, 'Wickes');
  assert.equal(priceCard.price, 60);
  assert.equal(priceCard.basis, 'live');
  assert.match(priceCard.open_path, /^\/materials\?product=m_mot$/);

  const quoteNumber = db.prepare('SELECT quote_number FROM quotes WHERE id = ?').get(estimateId).quote_number;
  script = [reply([use('estimate_materials', { estimate: quoteNumber })]), reply([say('Here they are.')])];
  c = collect();
  const out = await engine.runTurn({ user: userA(), text: 'what will the materials cost?', messages: [], context: { path: '/estimates/' + estimateId, threadId: 'tm2' }, api: apiA, emit: c.emit });
  const matCard = c.of('cards')[0].items[0];
  assert.equal(matCard.type, 'materials');
  assert.equal(matCard.open_path, '/estimates/' + estimateId + '#materials');
  assert.equal(matCard.priced, 2);
  const res = lastToolResult(out.messages);
  assert.ok(res.materials_cost_ex_vat > 0);
  assert.ok(res.prices_checked);

  // Put the sub-base back on the library rate so it is light again, then let MAX update it.
  const lines = linesOf(estimateId).map((l) => ({ ...l }));
  lines.find((l) => l.item === 'Sub-base').rate = subBaseFrom;
  await apiA.put('/estimator/quotes/' + estimateId + '/lines', { lines });
  script = [reply([use('update_material_costs', { estimate: quoteNumber })]), reply([say('Raised one line.')])];
  c = collect();
  await engine.runTurn({ user: userA(), text: 'update the material costs', messages: [], context: { path: '/estimates/' + estimateId, threadId: 'tm3' }, api: apiA, emit: c.emit });
  assert.ok(c.of('tool_done')[0].ok);
  assert.ok(linesOf(estimateId).find((l) => l.item === 'Sub-base').rate > subBaseFrom);
  assert.equal(linesOf(estimateId).find((l) => l.item === 'Lay slabs').rate, 95);
});

test('a locked estimate keeps its rates: apply and undo are refused', async () => {
  db.prepare("UPDATE quotes SET status = 'accepted', locked = 1 WHERE id = ?").run(estimateId);
  const a = await req('POST', '/max/estimates/' + estimateId + '/materials', tokenA, { action: 'apply' });
  assert.equal(a.status, 409);
  const v = await req('GET', '/max/estimates/' + estimateId + '/materials', tokenA);
  assert.equal(v.status, 200, 'the shopping list still shows');
  assert.equal(v.body.can_undo, false);
  db.prepare("UPDATE quotes SET status = 'draft', locked = 0 WHERE id = ?").run(estimateId);
});

test('with live top-ups switched off the materials are listed and compared, and no rate moves', async () => {
  playbooks.setPricingPrefs(db, 'a', { live_materials: false });
  const { card } = await priceIt(userA(), apiA);
  const meta = metaOf(card.id);
  assert.equal(meta.materials.top_ups_on, false);
  assert.equal(meta.materials.top_ups.length, 0);
  assert.equal(card.materials.top_ups, 0);
  const v = await req('GET', '/max/estimates/' + card.id + '/materials', tokenA);
  assert.equal(v.body.top_ups_on, false);
  assert.ok(v.body.check.summary.top_ups >= 1, 'the light line is still shown, so the builder can choose');
  playbooks.setPricingPrefs(db, 'a', { live_materials: true });
});

test('the materials search and status routes', async () => {
  const s = await req('GET', '/max/materials/search?q=' + encodeURIComponent('paving slab 600x600'), tokenA);
  assert.equal(s.status, 200);
  assert.equal(s.body.results[0].id, 'm_slab');
  assert.equal(s.body.results[0].best.supplier, 'Wickes');
  const b = await req('GET', '/max/materials/search?live=1', tokenA);
  assert.ok(Array.isArray(b.body.categories));
  assert.ok(b.body.results.every((p) => p.live_prices > 0));
  // "All" is a spread across the categories, not one merchant batch (it was
  // every tin of paint, the category checked last).
  const liveCats = b.body.categories.filter((c) => c.live > 0).length;
  const seen = new Set(b.body.results.map((p) => p.category));
  assert.equal(seen.size, Math.min(liveCats, b.body.results.length), 'every category with live prices appears');
  const all = await req('GET', '/max/materials/search', tokenA);
  assert.ok(all.body.results.some((p) => !p.live_prices) || all.body.categories.every((c) => c.live === c.count), 'unticking "live only" shows guide-priced products too');
  const p = await req('GET', '/max/materials/product/m_mot', tokenA);
  assert.equal(p.status, 200);
  assert.equal(p.body.product.offers.length, 3);
  const st = await req('GET', '/max/materials/status', tokenA);
  assert.equal(st.body.state || (st.body.status && st.body.status.state), 'live');
});
