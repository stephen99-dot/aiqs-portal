// Address finder: postcodes are tidied and checked, the house list comes from
// Ideal Postcodes when a key is set, the town and the law come from
// postcodes.io without one (or when the key runs dry), and a repeat lookup is
// served from memory. No real network: fetch is replaced.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

process.env.AIQS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'aiqs-address-'));
process.env.JWT_SECRET = 'test-secret';
process.env.NODE_ENV = 'test';
delete process.env.IDEAL_POSTCODES_API_KEY;

const A = require('./addressLookup');

const calls = [];
let reply = () => ({ status: 500, body: {} });
const realFetch = global.fetch;
global.fetch = async (url) => {
  calls.push(String(url));
  const r = reply(String(url));
  return { status: r.status, ok: r.status < 300, json: async () => r.body };
};
test.after(() => { global.fetch = realFetch; });
test.beforeEach(() => { calls.length = 0; A._cache.clear(); delete process.env.IDEAL_POSTCODES_API_KEY; });

const IO_G31 = { status: 200, body: { status: 200, result: { postcode: 'G31 2UL', country: 'Scotland', admin_district: 'Glasgow City' } } };
const IDEAL_G31 = {
  status: 200,
  body: {
    code: 2000,
    result: [
      { postcode: 'G31 2UL', post_town: 'GLASGOW', line_1: '270A Cumbernauld Road', line_2: '', line_3: '', country: 'Scotland', district: 'Glasgow City', udprn: 111 },
      { postcode: 'G31 2UL', post_town: 'GLASGOW', line_1: 'Flat 1/2', line_2: '272 Cumbernauld Road', line_3: '', country: 'Scotland', district: 'Glasgow City', udprn: 112 },
    ],
  },
};

test('postcodes are tidied, and nonsense is refused', async () => {
  assert.strictEqual(A.normalisePostcode('g312ul'), 'G31 2UL');
  assert.strictEqual(A.normalisePostcode('  Ls6  2ab '), 'LS6 2AB');
  assert.strictEqual(A.normalisePostcode('EC1A1BB'), 'EC1A 1BB');
  assert.strictEqual(A.normalisePostcode('W1A 0AX'), 'W1A 0AX');
  assert.strictEqual(A.normalisePostcode('12345'), null);
  assert.strictEqual(A.normalisePostcode(''), null);
  await assert.rejects(A.lookup('not a postcode'), (e) => e.status === 400);
  assert.strictEqual(calls.length, 0, 'nothing is looked up for a bad postcode');
  assert.strictEqual(A.townCase('NEWCASTLE UPON TYNE'), 'Newcastle upon Tyne');
  assert.strictEqual(A.townCase('STOCKTON-ON-TEES'), 'Stockton-on-Tees');
  assert.strictEqual(A.townCase("BISHOP'S STORTFORD"), "Bishop's Stortford");
});

test('without a key: the town and the law from postcodes.io, no house list', async () => {
  reply = (url) => (url.startsWith('https://api.postcodes.io/postcodes/G31%202UL') ? IO_G31 : { status: 500, body: {} });
  const r = await A.lookup('g31 2ul');
  assert.deepStrictEqual(r, { postcode: 'G31 2UL', found: true, town: 'Glasgow', area: 'Glasgow City', country: 'Scotland', jurisdiction: 'SC', addresses: [], list_available: false, source: 'postcodes.io' });
  await A.lookup('G312UL');
  assert.strictEqual(calls.length, 1, 'the second lookup comes from memory');

  reply = () => ({ status: 404, body: { status: 404, error: 'Postcode not found' } });
  const none = await A.lookup('ZZ1 1ZZ');
  assert.strictEqual(none.found, false);
  assert.strictEqual(none.jurisdiction, null);

  reply = () => ({ status: 200, body: { result: { postcode: 'BT1 1AA', country: 'Northern Ireland', admin_district: 'Belfast' } } });
  assert.strictEqual((await A.lookup('BT1 1AA')).jurisdiction, 'NI');
  reply = () => ({ status: 200, body: { result: { postcode: 'CF10 1AA', country: 'Wales', admin_district: 'Cardiff' } } });
  assert.strictEqual((await A.lookup('CF10 1AA')).jurisdiction, 'EW');
});

test('with a key: every address at the postcode, ready to drop into the form', async () => {
  process.env.IDEAL_POSTCODES_API_KEY = 'ak_test';
  reply = (url) => (url.startsWith('https://api.ideal-postcodes.co.uk/v1/postcodes/G31%202UL?api_key=ak_test') ? IDEAL_G31 : { status: 500, body: {} });
  const r = await A.lookup('G31 2UL');
  assert.strictEqual(r.source, 'ideal');
  assert.strictEqual(r.list_available, true);
  assert.strictEqual(r.jurisdiction, 'SC');
  assert.strictEqual(r.town, 'Glasgow');
  assert.deepStrictEqual(r.addresses, [
    { id: '111', label: '270A Cumbernauld Road', address: '270A Cumbernauld Road, Glasgow, G31 2UL' },
    { id: '112', label: 'Flat 1/2, 272 Cumbernauld Road', address: 'Flat 1/2, 272 Cumbernauld Road, Glasgow, G31 2UL' },
  ]);
  await A.lookup('g31 2ul');
  assert.strictEqual(calls.length, 1, 'paid once');

  reply = () => ({ status: 404, body: { code: 4040, message: 'Postcode Not Found' } });
  assert.strictEqual((await A.lookup('ZZ9 9ZZ')).found, false);
});

test('a key with no credit left falls back to the town and the law', async () => {
  process.env.IDEAL_POSTCODES_API_KEY = 'ak_empty';
  reply = (url) => (url.includes('ideal-postcodes') ? { status: 402, body: { code: 4020, message: 'Token balance depleted' } } : IO_G31);
  const r = await A.lookup('G31 2UL');
  assert.strictEqual(r.source, 'postcodes.io');
  assert.strictEqual(r.list_available, false);
  assert.strictEqual(r.jurisdiction, 'SC');
  assert.strictEqual(calls.length, 2);
});

test('the route needs a sign-in and answers in plain words', async () => {
  const express = require('express');
  const { generateToken } = require('./auth');
  const db = require('./database');
  const app = express();
  app.use(express.json());
  app.use('/api', require('./routes'));
  app.use('/api/address', A.router);
  const server = app.listen(0);
  try {
    db.prepare("INSERT INTO users (id, email, password_hash, full_name, role) VALUES ('u1', 'u1@t.t', 'x', 'U One', 'client')").run();
    const tok = generateToken({ id: 'u1', email: 'u1@t.t' });
    const get = (p, token) => new Promise((resolve, reject) => {
      http.get({ host: '127.0.0.1', port: server.address().port, path: p, headers: token ? { Authorization: 'Bearer ' + token } : {} }, (res) => {
        let s = ''; res.on('data', (c) => { s += c; }); res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(s || '{}') }));
      }).on('error', reject);
    });
    assert.strictEqual((await get('/api/address/lookup?postcode=G312UL')).status, 401);
    const bad = await get('/api/address/lookup?postcode=hello', tok);
    assert.strictEqual(bad.status, 400);
    assert.match(bad.json.error, /UK postcode/);
    reply = () => IO_G31;
    const ok = await get('/api/address/lookup?postcode=G31%202UL', tok);
    assert.strictEqual(ok.status, 200);
    assert.strictEqual(ok.json.town, 'Glasgow');
    reply = () => { throw new Error('offline'); };
    A._cache.clear();
    const down = await get('/api/address/lookup?postcode=LS6%202AB', tok);
    assert.strictEqual(down.status, 502);
    assert.match(down.json.error, /type the address/);
  } finally {
    server.close();
  }
});
