// Contracts: the wording follows who the client is and where the work is, the
// payments must add up, and the round trip works — start from an estimate,
// fill in the business details, send, the client signs exactly what was sent
// (which accepts the estimate and makes the job), cancels inside 14 days, and
// AI Trades Pilot can collect it. Other accounts can never see it.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

process.env.AIQS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'aiqs-contracts-'));
process.env.JWT_SECRET = 'test-secret';
process.env.NODE_ENV = 'test';
delete process.env.SUPER_BRAIN_KEY; // no outbound nudges from tests

const T = require('./contractTerms');

// ── The wording ──────────────────────────────────────────────────────────────
const PROFILE = { legal_name: 'Joe Bloggs', trading_name: 'Bloggs Building', address: '1 High St\nLeeds LS1 1AA', phone: '0113 000 0000', email: 'joe@bloggs.test', signatory_name: 'Joe Bloggs', insurer: 'Aviva', public_liability: 2000000 };
const QUOTE = { grand_total: 12000, vat_amount: 2000, vat_pct: 20, location: '5 Oak Rd, Leeds LS6 2AB', quote_number: 'Q-0012', project_name: 'Kitchen extension', currency: 'GBP' };
const CLIENT = { name: 'Ann Smith', email: 'ann@client.test', address: '5 Oak Rd, Leeds LS6 2AB' };
const LINES = [{ section: 'Groundworks', item: 'Excavate foundations', qty: 4, unit: 'm3', rate: 120, line_total: 480 }];
const build = (terms, extra = {}) => T.build({ profile: PROFILE, terms, client: CLIENT, quote: { ...QUOTE, ...extra }, lines: LINES, number: 'C-0001' });
const allText = (d) => d.sections.map((s) => s.clauses.map((c) => c.text).join(' ')).join(' ');

test('a homeowner gets the 14-day cancellation and consumer rights, not the Construction Act', () => {
  const d = build({ client_type: 'homeowner', jurisdiction: 'EW' });
  assert.ok(d.applies.cancellation_rights && d.cancellation && d.cancellation.form.lines.length > 4);
  assert.ok(!d.applies.construction_act);
  const text = allText(d);
  assert.match(text, /right to cancel this contract within 14 days without giving any reason/);
  assert.match(text, /in proportion to the work done/);
  assert.match(text, /Consumer Rights Act 2015/);
  assert.match(text, /Party Wall etc\. Act 1996/);
  assert.doesNotMatch(text, /pay less notice|whole agreement|liability under this contract is limited/);
  assert.ok(d.key_facts.some((f) => f.k === 'Your right to cancel'));
});

test('cross-references point at the real section numbers', () => {
  const d = build({ client_type: 'homeowner', jurisdiction: 'EW' });
  const num = (id) => d.sections.find((s) => s.id === id).number;
  const text = allText(d);
  assert.ok(text.includes('(section ' + num('cancel') + ')'), 'the timing clause points at the cancellation section');
  assert.ok(text.includes('clause ' + num('changes') + '.3'), 'unforeseen conditions point at the changes section');
  for (const m of text.matchAll(/section (\d+)/g)) assert.ok(Number(m[1]) <= d.sections.length, 'no dangling section ' + m[1]);
});

test('a private individual (not their home) gets both cancellation and the Construction Act payment rules', () => {
  const d = build({ client_type: 'individual', jurisdiction: 'EW' });
  assert.ok(d.applies.cancellation_rights && d.applies.construction_act && !d.applies.late_payment_act);
  const text = allText(d);
  assert.match(text, /pay less notice no later than 3 days before the final date/);
  assert.match(text, /at least 7 days' written notice/);
  assert.match(text, /Scheme for Construction Contracts \(England and Wales\) Regulations 1998/);
  assert.match(text, /4% a year above the Bank of England base rate/);
});

test('a business gets late payment, the entire-agreement clause and no cancellation', () => {
  const d = build({ client_type: 'business', jurisdiction: 'EW' });
  assert.ok(!d.applies.cancellation_rights && !d.cancellation && d.applies.late_payment_act && d.applies.construction_act);
  const text = allText(d);
  assert.match(text, /Late Payment of Commercial Debts \(Interest\) Act 1998/);
  assert.match(text, /whole agreement/);
  assert.doesNotMatch(text, /right to cancel/);
});

test('Scotland and Northern Ireland use their own law, schemes and building rules', () => {
  const sc = allText(build({ client_type: 'individual', jurisdiction: 'SC' }));
  assert.match(sc, /Scheme for Construction Contracts \(Scotland\) Regulations 1998/);
  assert.match(sc, /governed by Scots law/);
  assert.match(sc, /building warrant/);
  assert.doesNotMatch(sc, /Party Wall/);
  const ni = allText(build({ client_type: 'business', jurisdiction: 'NI' }));
  assert.match(ni, /Construction Contracts \(Northern Ireland\) Order 1997/);
  assert.match(ni, /Building Regulations \(Northern Ireland\) 2012/);
  assert.match(ni, /law of Northern Ireland/);
});

test('postcodes set the jurisdiction', () => {
  assert.strictEqual(T.jurisdictionForPostcode('12 Rose St, Edinburgh EH2 2PR'), 'SC');
  assert.strictEqual(T.jurisdictionForPostcode('Glasgow G1 1AA'), 'SC');
  assert.strictEqual(T.jurisdictionForPostcode('Gloucester GL1 1AA'), 'EW');
  assert.strictEqual(T.jurisdictionForPostcode('Berwick TD15 1AA'), 'EW');
  assert.strictEqual(T.jurisdictionForPostcode('Kelso TD5 7AA'), 'SC');
  assert.strictEqual(T.jurisdictionForPostcode('Belfast BT1 1AA'), 'NI');
  assert.strictEqual(T.jurisdictionForPostcode('no postcode here'), null);
});

test('payments must add up to the price; a big consumer deposit is flagged', () => {
  const ok = T.validate({ profile: PROFILE, terms: { client_type: 'homeowner' }, client: CLIENT, quote: QUOTE });
  assert.ok(ok.ok, JSON.stringify(ok.errors));
  assert.strictEqual(ok.schedule.sum, 12000);
  const short = T.validate({ profile: PROFILE, terms: { payments: [{ label: 'Deposit', pct: 20, due: 'signing' }, { label: 'End', pct: 70, due: 'completion' }] }, client: CLIENT, quote: QUOTE });
  assert.ok(short.errors.some((e) => /90%/.test(e.message)));
  const big = T.validate({ profile: PROFILE, terms: { payments: [{ label: 'Deposit', pct: 50, due: 'signing' }, { label: 'End', pct: 50, due: 'completion' }] }, client: CLIENT, quote: QUOTE });
  assert.ok(big.ok && big.warnings.some((w) => /50% deposit is high/.test(w.message)));
  const thirds = T.paymentSchedule(T.normaliseTerms({ payments: [{ pct: 33.33 }, { pct: 33.33 }, { pct: 33.34 }] }), 1000.01);
  assert.strictEqual(Math.round(thirds.sum * 100), 100001, 'the last stage takes the pennies');
  const noTrader = T.validate({ profile: { legal_name: 'X' }, terms: {}, client: {}, quote: { grand_total: 0 } });
  for (const f of ['profile.address', 'profile.phone', 'profile.email', 'client.email', 'price']) assert.ok(noTrader.errors.some((e) => e.field === f), f);
});

test('the fingerprint is stable and changes with any word', () => {
  const a = build({ client_type: 'homeowner' });
  assert.strictEqual(T.hashDocument(a), T.hashDocument(JSON.parse(JSON.stringify(a))));
  assert.notStrictEqual(T.hashDocument(a), T.hashDocument(build({ client_type: 'homeowner', guarantee_months: 24 })));
});

// ── The round trip ───────────────────────────────────────────────────────────
const db = require('./database');
const express = require('express');
const jwt = require('jsonwebtoken');
const { generateToken } = require('./auth');
const mailer = require('./mailer');
const sent = [];
mailer.sendMail = async (opts) => { sent.push(opts); return { ok: true, delivery: 'email' }; };
const contracts = require('./contractRoutes');
const { createPartnerRouter } = require('./partnerRoutes');

const app = express();
app.use(express.json({ limit: '2mb' }));
app.use('/api', require('./routes')); // adds the user columns the auth check reads
app.use('/api/estimator', require('./estimatorRoutes'));
app.use('/api/public/quotes', require('./quotePublicRoutes'));
app.use('/api/contracts', contracts.router);
app.use('/api/public/contracts', contracts.publicRouter);
app.use('/api', createPartnerRouter({ db, outputsDir: os.tmpdir(), getKey: () => 'peer-key' }));
const server = app.listen(0);
test.after(() => server.close());

for (const [id, email] of [['a', 'alice@t.t'], ['b', 'bob@t.t']]) {
  db.prepare("INSERT INTO users (id, email, password_hash, full_name, company, role, country, has_estimator) VALUES (?, ?, 'x', ?, 'Co', 'client', 'GB', 1)").run(id, email, id.toUpperCase() + ' Builder');
}
const tokA = generateToken({ id: 'a', email: 'alice@t.t' });
const tokB = generateToken({ id: 'b', email: 'bob@t.t' });

function call(method, p, { body, token, headers } = {}) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const req = http.request({ host: '127.0.0.1', port: server.address().port, path: p, method, headers: { 'Content-Type': 'application/json', 'user-agent': 'test-agent', ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(headers || {}) } }, (res) => {
      const chunks = []; res.on('data', (c) => chunks.push(c));
      res.on('end', () => { const buf = Buffer.concat(chunks); let json = null; try { json = JSON.parse(buf.toString()); } catch (e) {} resolve({ status: res.statusCode, json, buf, headers: res.headers }); });
    });
    req.on('error', reject); if (data) req.write(data); req.end();
  });
}

function makeQuote(id, extra = {}) {
  db.prepare(`INSERT INTO quotes (id, user_id, client_name, client_email, project_name, project_type, currency, net_total, vat_pct, vat_amount, grand_total, status, quote_number, location, public_token)
    VALUES (?, 'a', 'Ann Smith', 'ann@client.test', 'Kitchen extension', 'extension', 'GBP', 10000, 20, 2000, 12000, 'draft', ?, ?, ?)`)
    .run(id, 'Q-' + id, 'location' in extra ? extra.location : '5 Oak Rd, Leeds LS6 2AB', 'qtok' + id + 'xxxxxxxxxxxxxxxxxxxxxx');
  db.prepare("INSERT INTO quote_lines (id, quote_id, section, item, unit, qty, rate, labour, materials, line_total, sort_order) VALUES (?, ?, 'Groundworks', 'Excavate foundations', 'm3', 4, 2500, 1500, 1000, 10000, 0)").run(id + 'l1', id);
}

test('start, fill in, send, sign, collect, cancel', async () => {
  makeQuote('q1');

  // Business details come prefilled with what the account knows; the gaps are named.
  let r = await call('GET', '/api/contracts/profile', { token: tokA });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.json.profile.email, 'alice@t.t');
  assert.ok(r.json.problems.some((p) => p.field === 'profile.address'));

  r = await call('POST', '/api/contracts', { token: tokA, body: { quote_id: 'q1' } });
  assert.strictEqual(r.status, 201);
  const id = r.json.contract.id;
  assert.strictEqual(r.json.contract.number, 'C-0001');
  assert.strictEqual(r.json.contract.jurisdiction, 'EW');
  assert.strictEqual(r.json.contract.client.email, 'ann@client.test');
  // Starting again returns the same one.
  assert.strictEqual((await call('POST', '/api/contracts', { token: tokA, body: { quote_id: 'q1' } })).json.contract.id, id);

  // Another account sees nothing.
  assert.strictEqual((await call('GET', '/api/contracts/' + id, { token: tokB })).status, 404);
  assert.strictEqual((await call('POST', '/api/contracts', { token: tokB, body: { quote_id: 'q1' } })).status, 404);

  // Sending without business details is refused with the reasons.
  r = await call('POST', '/api/contracts/' + id + '/send', { token: tokA, body: { builder_sign_name: 'Alice' } });
  assert.strictEqual(r.status, 422);
  assert.ok(r.json.errors.some((e) => e.field === 'profile.address'));

  r = await call('PUT', '/api/contracts/profile', { token: tokA, body: { profile: { ...PROFILE, email: 'alice@t.t' }, defaults: { deposit_pct: 10, guarantee_months: 12 } } });
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual(r.json.problems, []);
  r = await call('PUT', '/api/contracts/' + id, { token: tokA, body: { terms: { start_text: 'week commencing 11 January 2027', duration_text: 'six weeks', early_start: true } } });
  assert.strictEqual(r.status, 200);

  r = await call('GET', '/api/contracts/' + id, { token: tokA });
  assert.ok(r.json.check.ok, JSON.stringify(r.json.check.errors));
  assert.strictEqual(r.json.document.parties.builder.name, 'Joe Bloggs trading as Bloggs Building');
  assert.ok(r.json.notes.length >= 2);
  const draftPdf = await call('GET', '/api/contracts/' + id + '/pdf', { token: tokA });
  assert.strictEqual(draftPdf.buf.slice(0, 4).toString(), '%PDF');

  sent.length = 0;
  r = await call('POST', '/api/contracts/' + id + '/send', { token: tokA, body: { builder_sign_name: 'Joe Bloggs' } });
  assert.strictEqual(r.status, 200, JSON.stringify(r.json));
  assert.strictEqual(r.json.contract.status, 'sent');
  const token = r.json.path.slice(3);
  assert.strictEqual(sent[0].to, 'ann@client.test');
  assert.ok(sent[0].ctaUrl.endsWith('/c/' + token));
  assert.strictEqual(db.prepare('SELECT status FROM quotes WHERE id = ?').get('q1').status, 'sent');

  // While it is out, the estimate can't change and its own accept button points at the contract.
  r = await call('PATCH', '/api/estimator/quotes/q1', { token: tokA, body: { notes: 'changed' } });
  assert.strictEqual(r.status, 423);
  assert.strictEqual(r.json.code, 'CONTRACT_SENT');
  r = await call('GET', '/api/public/quotes/qtokq1xxxxxxxxxxxxxxxxxxxxxx');
  assert.strictEqual(r.json.contract.path, '/c/' + token);
  r = await call('POST', '/api/public/quotes/qtokq1xxxxxxxxxxxxxxxxxxxxxx/accept', { body: { name: 'Ann', signature: 'Ann' } });
  assert.strictEqual(r.status, 409);
  assert.strictEqual(r.json.code, 'CONTRACT');

  // The client reads it…
  r = await call('GET', '/api/public/contracts/' + token);
  assert.strictEqual(r.status, 200);
  const hash = r.json.doc_hash;
  assert.strictEqual(hash, T.hashDocument(r.json.document));
  assert.ok(r.json.document.early_start_offered);
  await call('POST', '/api/public/contracts/' + token + '/viewed');
  assert.strictEqual((await call('GET', '/api/public/contracts/nope-nope-nope-nope-nope')).status, 404);

  // …must sign what they read, tick both boxes and type their name…
  assert.strictEqual((await call('POST', '/api/public/contracts/' + token + '/sign', { body: { name: 'Ann Smith', signature: 'Ann Smith', agree: true, esign: true, doc_hash: 'x' } })).json.code, 'CHANGED');
  assert.strictEqual((await call('POST', '/api/public/contracts/' + token + '/sign', { body: { name: 'Ann Smith', signature: 'Ann Smith', esign: true, doc_hash: hash } })).status, 400);
  sent.length = 0;
  r = await call('POST', '/api/public/contracts/' + token + '/sign', { body: { name: 'Ann Smith', signature: 'Ann Smith', email: 'ann@client.test', agree: true, esign: true, early_start: true, doc_hash: hash } });
  assert.strictEqual(r.status, 200, JSON.stringify(r.json));
  assert.ok(r.json.cancellation.open && r.json.cancellation.last_day);
  assert.strictEqual((await call('POST', '/api/public/contracts/' + token + '/sign', { body: { name: 'Ann Smith', signature: 'Ann Smith', agree: true, esign: true, doc_hash: hash } })).status, 409);

  // …which accepts the estimate and makes the job.
  const q = db.prepare('SELECT * FROM quotes WHERE id = ?').get('q1');
  assert.strictEqual(q.status, 'accepted');
  assert.strictEqual(q.locked, 1);
  assert.strictEqual(q.acceptance_signature, 'Ann Smith');
  const c = db.prepare('SELECT * FROM contracts WHERE id = ?').get(id);
  assert.strictEqual(c.status, 'signed');
  assert.strictEqual(c.early_start, 1);
  assert.strictEqual(c.job_id, q.job_id);
  assert.ok(db.prepare('SELECT 1 FROM estimator_jobs WHERE id = ?').get(c.job_id));
  const trail = db.prepare('SELECT event, ip, user_agent FROM contract_events WHERE contract_id = ? ORDER BY id').all(id).map((e) => e.event);
  for (const e of ['created', 'sent', 'viewed', 'signed', 'early_start']) assert.ok(trail.includes(e), e);

  // Both get the signed PDF.
  for (let i = 0; i < 50 && sent.length < 2; i++) await new Promise((res) => setTimeout(res, 50));
  const toClient = sent.find((m) => m.type === 'contract_signed_client');
  const toBuilder = sent.find((m) => m.type === 'contract_signed');
  assert.ok(toClient && toBuilder);
  assert.strictEqual(toClient.attachments[0].content.slice(0, 4).toString(), '%PDF');
  assert.match(toClient.paragraphs.join(' '), /cancel without giving a reason until the end of/);
  const signedPdf = await call('GET', '/api/public/contracts/' + token + '/pdf');
  assert.strictEqual(signedPdf.buf.slice(0, 4).toString(), '%PDF');

  // AI Trades Pilot, linked to this account, collects it with the lines.
  const link = jwt.sign({ sub: 'a', scope: 'partner-link' }, 'peer-key');
  const peer = { 'x-brain-key': 'peer-key', Authorization: 'Bearer ' + link };
  r = await call('GET', '/api/partner/contracts', { headers: peer });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.json.contracts.length, 1);
  const pc = r.json.contracts[0];
  assert.strictEqual(pc.status, 'signed');
  assert.strictEqual(pc.client.email, 'ann@client.test');
  assert.strictEqual(pc.lines[0].item, 'Excavate foundations');
  assert.strictEqual(pc.price.total, 12000);
  assert.strictEqual(pc.payments.reduce((a, p) => a + p.amount, 0), 12000);
  assert.strictEqual(pc.consumer, true);
  assert.match(String(pc.cancel_until), /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(db.prepare("SELECT partner_seen_at FROM users WHERE id = 'a'").get().partner_seen_at);
  r = await call('GET', '/api/partner/contracts/' + id + '/pdf', { headers: peer });
  assert.strictEqual(r.buf.slice(0, 4).toString(), '%PDF');
  r = await call('POST', '/api/partner/contracts/' + id + '/ack', { headers: peer, body: { job_id: 'aitp-job-1' } });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(db.prepare('SELECT aitp_job_id FROM contracts WHERE id = ?').get(id).aitp_job_id, 'aitp-job-1');
  // Another account's link sees none of it.
  const otherLink = jwt.sign({ sub: 'b', scope: 'partner-link' }, 'peer-key');
  r = await call('GET', '/api/partner/contracts', { headers: { 'x-brain-key': 'peer-key', Authorization: 'Bearer ' + otherLink } });
  assert.deepStrictEqual(r.json.contracts, []);
  assert.strictEqual((await call('GET', '/api/partner/contracts/' + id + '/pdf', { headers: { 'x-brain-key': 'peer-key', Authorization: 'Bearer ' + otherLink } })).status, 404);

  // The client cancels inside the 14 days.
  r = await call('POST', '/api/public/contracts/' + token + '/cancel', { body: {} });
  assert.strictEqual(r.status, 400);
  sent.length = 0;
  r = await call('POST', '/api/public/contracts/' + token + '/cancel', { body: { name: 'Ann Smith', reason: 'Changed our minds' } });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(db.prepare('SELECT status FROM contracts WHERE id = ?').get(id).status, 'cancelled');
  assert.strictEqual(db.prepare('SELECT status FROM estimator_jobs WHERE id = ?').get(c.job_id).status, 'cancelled');
  assert.ok(sent.some((m) => m.type === 'contract_cancel_ack' && m.to === 'ann@client.test'), 'the client gets the acknowledgement');
  assert.strictEqual((await call('POST', '/api/public/contracts/' + token + '/cancel', { body: { name: 'Ann' } })).status, 409);
  r = await call('GET', '/api/partner/contracts', { headers: peer });
  assert.strictEqual(r.json.contracts[0].status, 'cancelled');
});

test('a business contract has no 14-day cancellation; editing a sent contract takes it back to draft; withdrawing', async () => {
  makeQuote('q2', { location: 'Unit 4, Glasgow G2 1AA' });
  const other = { 'x-forwarded-for': '10.0.0.2' }; // a different client, so a different rate-limit bucket
  let r = await call('POST', '/api/contracts', { token: tokA, body: { quote_id: 'q2' } });
  const id = r.json.contract.id;
  assert.strictEqual(r.json.contract.jurisdiction, 'SC');
  assert.strictEqual(r.json.contract.number, 'C-0002');
  r = await call('PUT', '/api/contracts/' + id, { token: tokA, body: { terms: { client_type: 'business', start_text: 'Monday', duration_text: 'two weeks' }, client: { company: 'Acme Lettings Ltd' } } });
  assert.strictEqual(r.json.contract.terms.payment_days, 7, 'keeps what was set');
  r = await call('POST', '/api/contracts/' + id + '/send', { token: tokA, body: { builder_sign_name: 'Joe Bloggs' } });
  assert.strictEqual(r.status, 200, JSON.stringify(r.json));
  const token = r.json.path.slice(3);
  r = await call('GET', '/api/public/contracts/' + token);
  assert.strictEqual(r.json.document.applies.cancellation_rights, false);
  assert.match(r.json.document.parties.client.display, /Acme Lettings Ltd/);

  // Edit after sending: the link says it is being updated until sent again.
  await call('PUT', '/api/contracts/' + id, { token: tokA, body: { terms: { guarantee_months: 24 } } });
  r = await call('GET', '/api/public/contracts/' + token);
  assert.strictEqual(r.status, 409);
  assert.strictEqual(r.json.code, 'UPDATING');
  r = await call('POST', '/api/contracts/' + id + '/send', { token: tokA, body: { builder_sign_name: 'Joe Bloggs' } });
  assert.strictEqual(r.json.path.slice(3), token, 'same link');
  r = await call('GET', '/api/public/contracts/' + token);
  const hash = r.json.doc_hash;
  r = await call('POST', '/api/public/contracts/' + token + '/sign', { headers: other, body: { name: 'Bob Acme', signature: 'Bob Acme', agree: true, esign: true, early_start: true, doc_hash: hash } });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(db.prepare('SELECT early_start FROM contracts WHERE id = ?').get(id).early_start, 0, 'no early-start request on a business contract');
  r = await call('POST', '/api/public/contracts/' + token + '/cancel', { headers: other, body: { name: 'Bob' } });
  assert.strictEqual(r.status, 409);
  assert.match(r.json.error, /business contract/);
  assert.strictEqual((await call('POST', '/api/contracts/' + id + '/void', { token: tokA })).status, 409, 'a signed contract cannot be withdrawn');

  // Withdrawing an unsent one.
  makeQuote('q3');
  r = await call('POST', '/api/contracts', { token: tokA, body: { quote_id: 'q3' } });
  r = await call('POST', '/api/contracts/' + r.json.contract.id + '/void', { token: tokA });
  assert.strictEqual(r.json.contract.status, 'void');
});

test('the site is the client\'s address until another is typed; the law follows its postcode', async () => {
  makeQuote('q5', { location: null });
  let r = await call('POST', '/api/contracts', { token: tokA, body: { quote_id: 'q5' } });
  const id = r.json.contract.id;
  assert.strictEqual(r.json.contract.jurisdiction, 'EW', 'no postcode anywhere yet');
  r = await call('GET', '/api/contracts/' + id, { token: tokA });
  assert.deepStrictEqual(r.json.site, { address: '', from: 'client' });
  assert.ok(r.json.check.errors.some((e) => e.field === 'site'));

  // The client's address fills in where the work is, and sets the law.
  r = await call('PUT', '/api/contracts/' + id, { token: tokA, body: { client: { address: '270A Cumbernauld Road, Glasgow G31 2UL' } } });
  assert.strictEqual(r.json.contract.jurisdiction, 'SC');
  r = await call('GET', '/api/contracts/' + id, { token: tokA });
  assert.deepStrictEqual(r.json.site, { address: '270A Cumbernauld Road, Glasgow G31 2UL', from: 'client' });
  assert.strictEqual(r.json.document.site, '270A Cumbernauld Road, Glasgow G31 2UL');
  assert.ok(!r.json.check.errors.some((e) => e.field === 'site'));
  assert.ok(r.json.document.key_facts.some((f) => f.k === 'The work' && /Cumbernauld Road/.test(f.v)));

  // A different site goes on the estimate and moves the law with it.
  r = await call('PUT', '/api/contracts/' + id, { token: tokA, body: { site: '9 Mill Lane\nBelfast BT1 1AA' } });
  assert.strictEqual(r.json.contract.jurisdiction, 'NI');
  assert.strictEqual(db.prepare('SELECT location FROM quotes WHERE id = ?').get('q5').location, '9 Mill Lane\nBelfast BT1 1AA');
  r = await call('GET', '/api/contracts/' + id, { token: tokA });
  assert.strictEqual(r.json.site.from, 'estimate');
  assert.strictEqual(r.json.contract.client.address, '270A Cumbernauld Road, Glasgow G31 2UL', 'the client keeps their own address');

  // Once the builder picks the law by hand, the postcode no longer changes it.
  r = await call('PUT', '/api/contracts/' + id, { token: tokA, body: { terms: { jurisdiction: 'SC', jurisdiction_set: true } } });
  assert.strictEqual(r.json.contract.jurisdiction, 'SC');
  r = await call('PUT', '/api/contracts/' + id, { token: tokA, body: { site: '5 Oak Rd, Leeds LS6 2AB' } });
  assert.strictEqual(r.json.contract.jurisdiction, 'SC');

  // Nobody else can move it.
  assert.strictEqual((await call('PUT', '/api/contracts/' + id, { token: tokB, body: { site: 'Elsewhere EH1 1AA' } })).status, 404);
  assert.strictEqual(db.prepare('SELECT location FROM quotes WHERE id = ?').get('q5').location, '5 Oak Rd, Leeds LS6 2AB');
});

test('a drawn signature is checked, kept as strokes and named on the record', () => {
  const zig = []; for (let x = 100; x <= 900; x += 20) zig.push(x, x % 40 ? 120 : 260);
  assert.deepStrictEqual(contracts.readDrawing(null), { strokes: null });
  assert.deepStrictEqual(contracts.readDrawing([zig]).strokes, [zig]);
  assert.ok(contracts.readDrawing([[1, 2, 'x', 4]]).error, 'not numbers');
  assert.ok(contracts.readDrawing([[0, 0, 2000, 10]]).error, 'outside the box');
  assert.ok(contracts.readDrawing([[1, 2, 3]]).error, 'odd count');
  assert.ok(contracts.readDrawing('M0 0 L10 10').error, 'not strokes');
  assert.ok(contracts.readDrawing(Array.from({ length: 81 }, () => [10, 10])).error, 'too many strokes');
  assert.ok(contracts.readDrawing([[10, 10, 14, 10]]).tooSmall, 'a dot is not a signature');
  assert.deepStrictEqual(contracts.readDrawing([[10.04, 20.06, 300, 200]]).strokes, [[10, 20.1, 300, 200]], 'rounded to a tenth');
});

test('signing by drawing: the signed copy is made once, kept, emailed and served as those exact bytes', async () => {
  makeQuote('qd');
  const ip = { 'x-forwarded-for': '10.0.0.7' };
  await call('PUT', '/api/contracts/profile', { token: tokA, body: { profile: { ...PROFILE, email: 'alice@t.t' } } });
  let r = await call('POST', '/api/contracts', { token: tokA, body: { quote_id: 'qd' } });
  const id = r.json.contract.id;
  r = await call('POST', '/api/contracts/' + id + '/send', { token: tokA, body: { builder_sign_name: 'Joe Bloggs' } });
  assert.strictEqual(r.status, 200, JSON.stringify(r.json));
  const token = r.json.path.slice(3);
  const hash = (await call('GET', '/api/public/contracts/' + token, { headers: ip })).json.doc_hash;
  const zig = []; for (let x = 100; x <= 900; x += 20) zig.push(x, x % 40 ? 120 : 260);
  const drawing = [zig, [450, 300, 520, 310, 600, 305]];
  const body = { name: 'Ann Smith', email: 'ann@client.test', agree: true, esign: true, doc_hash: hash };

  // A scribble that isn't strokes, or a dot, is refused; nothing at all is too.
  assert.strictEqual((await call('POST', '/api/public/contracts/' + token + '/sign', { headers: ip, body: { ...body, drawing: [[0, 0, 5000, 1]] } })).status, 400);
  r = await call('POST', '/api/public/contracts/' + token + '/sign', { headers: ip, body: { ...body, drawing: [[10, 10, 12, 10]] } });
  assert.strictEqual(r.status, 400);
  assert.match(r.json.error, /draw your full signature/);
  r = await call('POST', '/api/public/contracts/' + token + '/sign', { headers: ip, body });
  assert.strictEqual(r.status, 400);
  assert.match(r.json.error, /sign in the box, or type your name/);

  sent.length = 0;
  r = await call('POST', '/api/public/contracts/' + token + '/sign', { headers: ip, body: { ...body, drawing } });
  assert.strictEqual(r.status, 200, JSON.stringify(r.json));
  let row = db.prepare('SELECT * FROM contracts WHERE id = ?').get(id);
  assert.deepStrictEqual(JSON.parse(row.client_signature_drawing), drawing);
  assert.strictEqual(row.client_signature, 'Ann Smith', 'the name stands in as the signature text');
  assert.ok(db.prepare("SELECT 1 FROM contract_events WHERE contract_id = ? AND event = 'signed' AND detail LIKE 'Ann Smith drew their signature%'").get(id));

  // The copy is kept on the data disk with its fingerprint…
  for (let i = 0; i < 60 && !(row.signed_pdf_hash && sent.length >= 2); i++) { await new Promise((res) => setTimeout(res, 50)); row = db.prepare('SELECT * FROM contracts WHERE id = ?').get(id); }
  assert.ok(row.signed_pdf_hash && row.signed_pdf_file && row.signed_pdf_stored_at);
  const file = path.join(contracts.SIGNED_DIR, row.signed_pdf_file);
  assert.ok(file.startsWith(path.join(process.env.AIQS_DATA_DIR, 'contracts')), 'kept next to the database');
  const kept = fs.readFileSync(file);
  assert.strictEqual(kept.slice(0, 4).toString(), '%PDF');
  assert.strictEqual(require('crypto').createHash('sha256').update(kept).digest('hex'), row.signed_pdf_hash);
  assert.ok(db.prepare("SELECT 1 FROM contract_events WHERE contract_id = ? AND event = 'stored'").get(id));

  // …and it is the very file both were emailed and every download returns.
  const toClient = sent.find((m) => m.type === 'contract_signed_client');
  const toBuilder = sent.find((m) => m.type === 'contract_signed');
  assert.ok(toClient && toBuilder);
  assert.ok(toClient.attachments[0].content.equals(kept));
  assert.ok(toBuilder.attachments[0].content.equals(kept));
  assert.ok((await call('GET', '/api/contracts/' + id + '/pdf', { token: tokA })).buf.equals(kept));
  assert.ok((await call('GET', '/api/public/contracts/' + token + '/pdf', { headers: ip })).buf.equals(kept));
  const link = jwt.sign({ sub: 'a', scope: 'partner-link' }, 'peer-key');
  assert.ok((await call('GET', '/api/partner/contracts/' + id + '/pdf', { headers: { 'x-brain-key': 'peer-key', Authorization: 'Bearer ' + link } })).buf.equals(kept));
  assert.strictEqual((await call('GET', '/api/contracts/' + id + '/pdf', { token: tokB })).status, 404);

  // The builder and the client both see the drawn signature.
  r = await call('GET', '/api/contracts/' + id, { token: tokA });
  assert.strictEqual(r.json.contract.client_signature.method, 'drawn');
  assert.deepStrictEqual(r.json.contract.client_signature.drawing, drawing);
  assert.strictEqual(r.json.contract.signed_copy.sha256, row.signed_pdf_hash);
  r = await call('GET', '/api/public/contracts/' + token, { headers: ip });
  assert.deepStrictEqual(r.json.signed.drawing, drawing);

  // The list has the job, client, price and signature for the Contracts page.
  r = await call('GET', '/api/contracts', { token: tokA });
  const listed = r.json.contracts.find((c) => c.id === id);
  assert.strictEqual(listed.project_name, 'Kitchen extension');
  assert.strictEqual(listed.total, 12000);
  assert.strictEqual(listed.currency, 'GBP');
  assert.strictEqual(listed.client_display, 'Ann Smith');
  assert.strictEqual(listed.quote_number, 'Q-qd');
  assert.ok(listed.signed_copy);
  assert.ok(!(await call('GET', '/api/contracts', { token: tokB })).json.contracts.some((c) => c.id === id), 'never another account\'s');

  // A kept copy that has been altered is not served; the PDF is made afresh.
  fs.writeFileSync(file, Buffer.concat([kept, Buffer.from('tampered')]));
  const fresh = (await call('GET', '/api/contracts/' + id + '/pdf', { token: tokA })).buf;
  assert.strictEqual(fresh.slice(0, 4).toString(), '%PDF');
  assert.ok(!fresh.equals(fs.readFileSync(file)));
});

test('builder email not connected: the client is not emailed, the builder is told to pass the copy on', async () => {
  makeQuote('qe');
  const ip = { 'x-forwarded-for': '10.0.0.8' };
  let r = await call('POST', '/api/contracts', { token: tokA, body: { quote_id: 'qe' } });
  const id = r.json.contract.id;
  // The real rule: builder->client mail only goes through their own mailbox.
  const keep = mailer.sendMail;
  mailer.sendMail = async (opts) => { sent.push(opts); return opts.platform ? { ok: true, delivery: 'email', via: 'platform' } : { ok: false, delivery: 'manual', reason: 'NOT_CONNECTED' }; };
  try {
    r = await call('POST', '/api/contracts/' + id + '/send', { token: tokA, body: { builder_sign_name: 'Joe Bloggs' } });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.json.emailed_to, null);
    assert.strictEqual(r.json.email_problem, 'NOT_CONNECTED');
    const token = r.json.path.slice(3);
    const pub = (await call('GET', '/api/public/contracts/' + token, { headers: ip })).json;
    assert.strictEqual(pub.copy_by_email, false, 'the page does not promise an emailed copy');
    sent.length = 0;
    r = await call('POST', '/api/public/contracts/' + token + '/sign', { headers: ip, body: { name: 'Bob Jones', email: 'bob@client.test', signature: 'Bob Jones', agree: true, esign: true, doc_hash: pub.doc_hash } });
    assert.strictEqual(r.status, 200, JSON.stringify(r.json));
    assert.strictEqual(r.json.copy_by_email, false);
    let toBuilder = null;
    for (let i = 0; i < 60 && !toBuilder; i++) { await new Promise((res) => setTimeout(res, 50)); toBuilder = sent.find((m) => m.type === 'contract_signed'); }
    assert.ok(toBuilder && toBuilder.platform, 'the builder still hears, from AI QS');
    assert.ok(toBuilder.paragraphs.some((p) => /has NOT been emailed their signed copy/.test(p) && /not connected/.test(p)));
    assert.ok(toBuilder.attachments && toBuilder.attachments.length === 1, 'with the copy to pass on');
    await new Promise((res) => setTimeout(res, 30));
    assert.ok(db.prepare("SELECT 1 FROM contract_events WHERE contract_id = ? AND event = 'emailed' AND detail LIKE 'Signed copy not emailed to the client%'").get(id));
  } finally {
    mailer.sendMail = keep;
  }
});

test('the 14 days run to the end of the 14th day after signing, UK time', () => {
  const c = { status: 'signed', terms: JSON.stringify({ client_type: 'homeowner' }), client_signed_at: '2027-03-01 23:30:00' }; // still 1 March in London (GMT)
  const w = contracts.cancelWindow(c, new Date('2027-03-15T23:00:00Z'));
  assert.strictEqual(w.last_day, '2027-03-15');
  assert.ok(w.open);
  assert.ok(!contracts.cancelWindow(c, new Date('2027-03-16T00:30:00Z')).open);
  const summer = { ...c, client_signed_at: '2027-06-30 23:30:00' }; // 1 July 00:30 in London (BST)
  assert.strictEqual(contracts.cancelWindow(summer).last_day, '2027-07-15');
  assert.strictEqual(contracts.cancelWindow({ ...c, terms: JSON.stringify({ client_type: 'business' }) }).applies, false);
});
