// The materials catalogue is shared by every builder, so a builder can only
// change or delete what they added (an admin can change anything), and a
// builder's own price entries never show up as a "live" merchant price for
// anyone else — not in a price, a check date, a count or a product picture.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

process.env.AIQS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'aiqs-matguard-'));
process.env.JWT_SECRET = 'test-secret';
process.env.NODE_ENV = 'test';
process.env.MAX_ROLLOUT = 'all';

const db = require('./database');
const express = require('express');
const { generateToken } = require('./auth');

const app = express();
app.use(express.json());
app.use('/api', require('./routes')); // the user columns the auth check reads
app.use('/api/materials', require('./materialsRoutes')); // seeds the shared catalogue
const server = app.listen(0);
const PORT = server.address().port;
test.after(() => server.close());

for (const [id, role] of [['a', 'client'], ['b', 'client'], ['adm', 'admin']]) {
  db.prepare("INSERT INTO users (id, email, password_hash, full_name, role, country) VALUES (?, ?, 'x', ?, ?, 'GB')").run(id, id + '@t.t', id, role);
}
const tok = (id, role) => generateToken({ id, email: id + '@t.t', role });
const A = tok('a', 'client'); const B = tok('b', 'client'); const ADM = tok('adm', 'admin');

function req(method, url, token, body) {
  return new Promise((resolve, reject) => {
    const data = body !== undefined ? JSON.stringify(body) : null;
    const r = http.request({ port: PORT, path: '/api/materials' + url, method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token, ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {}) } }, (res) => {
      let buf = ''; res.on('data', (c) => (buf += c));
      res.on('end', () => { let p = buf; try { p = JSON.parse(buf); } catch (e) { /* text */ } resolve({ status: res.statusCode, body: p }); });
    });
    r.on('error', reject); if (data) r.write(data); r.end();
  });
}

test('a builder can change and delete only the materials they added; an admin can change any', async () => {
  const made = await req('POST', '/', A, { canonical_name: 'Alice\'s special grout', category: 'Tiling', default_unit: 'tub' });
  assert.equal(made.status, 201);
  const id = made.body.id;
  assert.equal((await req('PATCH', '/' + id, B, { canonical_name: 'Hijacked' })).status, 403);
  assert.equal((await req('DELETE', '/' + id, B)).status, 403);
  assert.equal(db.prepare('SELECT canonical_name FROM materials WHERE id = ?').get(id).canonical_name, 'Alice\'s special grout');
  assert.equal((await req('PATCH', '/' + id, A, { category: 'Adhesives' })).status, 200);
  assert.equal((await req('PATCH', '/' + id, ADM, { category: 'Tiling' })).status, 200);
  assert.equal((await req('DELETE', '/' + id, A)).status, 200);
  assert.equal((await req('DELETE', '/' + id, A)).status, 404);
});

test('nobody but an admin can change a shared catalogue product', async () => {
  const cat = db.prepare("SELECT id, canonical_name FROM materials WHERE created_by = 'catalogue' LIMIT 1").get();
  assert.ok(cat, 'the catalogue is seeded');
  const r = await req('PATCH', '/' + cat.id, A, { canonical_name: 'Renamed' });
  assert.equal(r.status, 403);
  assert.equal(r.body.code, 'NOT_YOURS');
  assert.equal((await req('DELETE', '/' + cat.id, A)).status, 403);
  assert.ok(db.prepare('SELECT id FROM materials WHERE id = ?').get(cat.id));
});

test('price entries: only their author or an admin can change or delete them', async () => {
  const cat = db.prepare("SELECT id FROM materials WHERE created_by = 'catalogue' LIMIT 1").get();
  const pe = await req('POST', '/price-entries', A, { material_id: cat.id, supplier_name: 'Local Merchant Ltd', price: 9.99 });
  assert.equal(pe.status, 201, JSON.stringify(pe.body));
  assert.equal((await req('PATCH', '/price-entries/' + pe.body.id, B, { price: 0.01 })).status, 403);
  assert.equal((await req('DELETE', '/price-entries/' + pe.body.id, B)).status, 403);
  assert.equal(db.prepare('SELECT price FROM price_entries WHERE id = ?').get(pe.body.id).price, 9.99);
  const live = db.prepare("SELECT id FROM price_entries WHERE created_by = 'live' LIMIT 1").get();
  if (live) assert.equal((await req('DELETE', '/price-entries/' + live.id, A)).status, 403, 'a merchant price read by the scraper is not a builder\'s to delete');
  assert.equal((await req('PATCH', '/price-entries/' + pe.body.id, A, { price: 10.5 })).status, 200);
  assert.equal((await req('DELETE', '/price-entries/' + pe.body.id, ADM)).status, 200);
  assert.equal((await req('DELETE', '/price-entries/nope', A)).status, 404);
});

test('a builder\'s own entry marked as a scrape is never a live price for anyone', async () => {
  const mp = require('./materialPrices');
  db.prepare("INSERT INTO materials (id, canonical_name, category, default_unit, created_by) VALUES ('m_quiet', 'Zzyzx Quietboard 15mm', 'Plasterboard', 'sheet', 'catalogue')").run();
  mp.reset();
  const before = mp.status();
  const pe = await req('POST', '/price-entries', A, { material_id: 'm_quiet', supplier_name: 'Wickes', price: 0.5, captured_via: 'scrape', image_url: 'https://evil.example/x.png' });
  assert.equal(pe.status, 201);
  mp.reset();
  const card = mp.search('zzyzx quietboard 15mm')[0];
  assert.equal(card.id, 'm_quiet');
  assert.equal(card.live_prices, 0);
  assert.equal(card.image_url, null);
  assert.equal(card.best, null, 'the builder-typed price is not offered');
  assert.equal(mp.status().live_prices, before.live_prices);
});
