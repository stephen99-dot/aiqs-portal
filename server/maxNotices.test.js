// MAX subscription notices: the admin is emailed when someone starts, cancels,
// resumes or loses MAX; a failed payment reminds the customer (now, +3 days,
// +7 days) until it is paid or the plan ends — through Stripe's webhook, the
// billing routes and Apple's notifications.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'aiqs-notices-'));
process.env.AIQS_DATA_DIR = TMP;
process.env.JWT_SECRET = 'test-secret';
process.env.NODE_ENV = 'test';
process.env.STRIPE_SECRET_KEY = 'sk_test_fake';
process.env.SMTP_USER = 'hello@platform.test';
process.env.SMTP_PASS = 'smtp-pass';
process.env.ADMIN_EMAIL = 'alerts@admin.test';
delete process.env.STRIPE_WEBHOOK_SECRET;
delete process.env.STRIPE_CONNECT_WEBHOOK_SECRET;
delete process.env.STRIPE_MAX_PRICE_IDS;
delete process.env.STRIPE_MAX_VISUALISER_PRICE_IDS;

// Platform mail goes through nodemailer: record it instead.
const nodemailer = require('nodemailer');
const sent = [];
nodemailer.createTransport = () => ({ sendMail: async (m) => { sent.push(m); return { messageId: 'x' }; } });

// ── A pretend Stripe ─────────────────────────────────────────────────────────
const stripeState = { subs: {}, customers: {} };
function price(id, amount, interval) { return { id, unit_amount: amount, currency: 'gbp', recurring: { interval }, active: true, type: 'recurring' }; }
const P_MAX_M = price('p_max_m', 5900, 'month');
function sub(id, extra) {
  return { id, object: 'subscription', status: 'active', customer: 'cus_1', current_period_start: 1760000000, current_period_end: 1762592000, cancel_at_period_end: false, items: { data: [{ id: 'si_' + id, price: P_MAX_M }] }, ...(extra || {}) };
}
const fakeStripe = {
  subscriptions: {
    retrieve: async (id) => { if (!stripeState.subs[id]) throw new Error('No such subscription: ' + id); return stripeState.subs[id]; },
    list: async ({ customer, status }) => ({ data: Object.values(stripeState.subs).filter((s) => (!customer || s.customer === customer) && (!status || s.status === status)) }),
    update: async (id, params) => { const s = stripeState.subs[id]; if (params.cancel_at_period_end !== undefined) s.cancel_at_period_end = params.cancel_at_period_end; return s; },
  },
  customers: { retrieve: async (id) => stripeState.customers[id] || { id, email: null }, list: async () => ({ data: [] }) },
  prices: { list: async () => ({ data: [P_MAX_M] }) },
};
const stripePath = require.resolve('stripe');
require.cache[stripePath] = { id: stripePath, filename: stripePath, loaded: true, exports: () => fakeStripe };

const db = require('./database');
const express = require('express');
const { generateToken } = require('./auth');
const notices = require('./maxNotices');
const appleIap = require('./appleIap');

const app = express();
app.post('/api/stripe/webhook', express.raw({ type: 'application/json' }), require('./stripe-webhook'));
app.use(express.json());
app.use('/api', require('./routes'));
app.use('/api/billing', require('./billingRoutes'));
const server = app.listen(0);
const PORT = server.address().port;
test.after(() => { server.close(); try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (e) { /* tmp */ } });

for (const [id, email, name] of [['a', 'alice@t.t', 'Alice Anderson'], ['b', 'bob@t.t', 'Bob Builder'], ['c', 'cara@t.t', 'Cara Cole']]) {
  db.prepare("INSERT INTO users (id, email, password_hash, full_name, company, role, country) VALUES (?, ?, 'x', ?, 'Co', 'client', 'GB')").run(id, email, name);
}
stripeState.customers.cus_1 = { id: 'cus_1', email: 'alice@t.t' };
const row = (id) => db.prepare('SELECT * FROM users WHERE id = ?').get(id);

function req(method, url, token, body) {
  return new Promise((resolve, reject) => {
    const data = body !== undefined ? Buffer.from(JSON.stringify(body), 'utf8') : null;
    const r = http.request({ port: PORT, path: '/api' + url, method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(data ? { 'Content-Length': data.length } : {}) } }, (res) => {
      let buf = '';
      res.on('data', (c) => { buf += c; });
      res.on('end', () => { let parsed = null; try { parsed = buf ? JSON.parse(buf) : null; } catch (e) { parsed = buf; } resolve({ status: res.statusCode, body: parsed }); });
    });
    r.on('error', reject); if (data) r.write(data); r.end();
  });
}
const event = (type, object) => req('POST', '/stripe/webhook', null, { id: 'evt_' + Math.random().toString(36).slice(2), type, data: { object } });
const settle = () => new Promise((r) => setTimeout(r, 30));
const toAdmin = () => sent.filter((m) => m.to === 'alerts@admin.test');
const to = (addr) => sent.filter((m) => m.to === addr);
const text = (m) => String(m.text || '') + String(m.html || '');

test('a website MAX checkout emails the admin, with the plan and the subscriber count', async () => {
  sent.length = 0;
  stripeState.subs.sub_a = sub('sub_a');
  await event('checkout.session.completed', { id: 'cs_1', mode: 'subscription', subscription: 'sub_a', client_reference_id: 'a', customer_details: { email: 'alice@t.t' } });
  await settle();
  const m = toAdmin().find((x) => /New MAX subscriber: Alice Anderson \(Co\)/.test(x.subject));
  assert.ok(m, 'admin told: ' + sent.map((x) => x.subject).join(' | '));
  assert.match(text(m), /£59 a month/);
  assert.match(text(m), /on the website/);
  assert.match(text(m), /1 paying MAX subscriber/);

  // Bought with an email that has no account yet: still told, and why.
  sent.length = 0;
  stripeState.subs.sub_x = sub('sub_x', { customer: 'cus_9' });
  await event('checkout.session.completed', { id: 'cs_2', mode: 'subscription', subscription: 'sub_x', customer_details: { email: 'newbie@t.t' } });
  await settle();
  const n = toAdmin().find((x) => /New MAX subscriber: newbie@t\.t/.test(x.subject));
  assert.ok(n);
  assert.match(text(n), /no AI QS account with that email yet/);
});

test('cancelling from the plan page emails the admin once, with the end date; resuming says so', async () => {
  sent.length = 0;
  const token = generateToken({ id: 'a', email: 'alice@t.t', role: 'client' });
  let r = await req('POST', '/billing/max/cancel', token);
  assert.equal(r.status, 200);
  // Stripe then sends the matching update: no second email.
  await event('customer.subscription.updated', stripeState.subs.sub_a);
  await settle();
  const c = toAdmin().filter((x) => /MAX cancelled: Alice Anderson/.test(x.subject));
  assert.equal(c.length, 1);
  assert.match(text(c[0]), /MAX stays on until \d+ November 2025/);

  sent.length = 0;
  r = await req('POST', '/billing/max/resume', token);
  assert.equal(r.status, 200);
  await event('customer.subscription.updated', stripeState.subs.sub_a);
  await settle();
  assert.equal(toAdmin().filter((x) => /MAX back on: Alice Anderson/.test(x.subject)).length, 1);
});

test('a cancellation made in the Stripe customer portal arrives by webhook and is emailed', async () => {
  sent.length = 0;
  stripeState.subs.sub_a.cancel_at_period_end = true;
  await event('customer.subscription.updated', stripeState.subs.sub_a);
  await settle();
  assert.equal(toAdmin().filter((x) => /MAX cancelled/.test(x.subject)).length, 1);
  // When it actually ends, nothing more: they were already told.
  sent.length = 0;
  await event('customer.subscription.deleted', { ...stripeState.subs.sub_a, status: 'canceled' });
  await settle();
  assert.equal(row('a').max_plan, null);
  assert.equal(toAdmin().length, 0);
});

test('a failed payment reminds the customer now, at 3 days and at 7, then stops; paying says thanks', async () => {
  sent.length = 0;
  stripeState.subs.sub_b = sub('sub_b', { customer: 'cus_2' });
  stripeState.customers.cus_2 = { id: 'cus_2', email: 'bob@t.t' };
  await event('checkout.session.completed', { id: 'cs_3', mode: 'subscription', subscription: 'sub_b', client_reference_id: 'b', customer_details: { email: 'bob@t.t' } });
  stripeState.subs.sub_b.status = 'past_due';
  await event('customer.subscription.updated', stripeState.subs.sub_b);
  sent.length = 0;

  const invoice = { id: 'in_fail_1', subscription: 'sub_b', customer: 'cus_2', amount_due: 5900, currency: 'gbp', attempt_count: 1, hosted_invoice_url: 'https://invoice.stripe.test/in_fail_1' };
  await event('invoice.payment_failed', invoice);
  await settle();
  const first = to('bob@t.t');
  assert.equal(first.length, 1, 'one reminder to the customer');
  assert.match(first[0].subject, /didn't go through/);
  assert.match(text(first[0]), /£59\.00/);
  assert.match(text(first[0]), /Update my card/);
  assert.match(text(first[0]), /\/upgrade/);
  assert.match(text(first[0]), /invoice\.stripe\.test\/in_fail_1/);
  assert.match(text(first[0]), /MAX stays on/);
  assert.equal(toAdmin().filter((x) => /MAX payment failed: Bob Builder \(Co\) \(£59\.00\)/.test(x.subject)).length, 1);
  assert.equal(row('b').max_plan, 'max', 'still on while it is retried');

  // Stripe's own retry of the same invoice: nobody is emailed again.
  sent.length = 0;
  await event('invoice.payment_failed', { ...invoice, attempt_count: 2 });
  await settle();
  assert.equal(sent.length, 0);

  // The sweep: nothing before day 3, the second at day 3, the last at day 7.
  const failedAt = Date.parse(db.prepare("SELECT failed_at FROM max_payment_issues WHERE id = 'stripe:in_fail_1'").get().failed_at);
  const day = 24 * 60 * 60 * 1000;
  assert.equal((await notices.runReminders(failedAt + 2 * day)).sent, 0);
  await notices.runReminders(failedAt + 3 * day + 1000);
  await settle();
  assert.equal(to('bob@t.t').length, 1);
  assert.match(to('bob@t.t')[0].subject, /^Reminder:/);
  assert.equal((await notices.runReminders(failedAt + 4 * day)).sent, 0, 'once per stage');
  await notices.runReminders(failedAt + 7 * day + 1000);
  await settle();
  assert.equal(to('bob@t.t').length, 2);
  assert.match(to('bob@t.t')[1].subject, /^Last reminder:/);
  assert.match(text(to('bob@t.t')[1]), /switched off/);
  assert.equal((await notices.runReminders(failedAt + 30 * day)).sent, 0, 'three at most');

  // It goes through: the customer is thanked, the admin told, it is closed.
  sent.length = 0;
  stripeState.subs.sub_b.status = 'active';
  await event('invoice.paid', { id: 'in_fail_1', subscription: 'sub_b', customer: 'cus_2', customer_email: 'bob@t.t' });
  await settle();
  assert.equal(to('bob@t.t').filter((m) => /went through/.test(m.subject)).length, 1);
  assert.equal(toAdmin().filter((m) => /MAX payment recovered: Bob Builder/.test(m.subject)).length, 1);
  assert.equal(db.prepare("SELECT resolution FROM max_payment_issues WHERE id = 'stripe:in_fail_1'").get().resolution, 'paid');

  // An ordinary renewal later sends nothing.
  sent.length = 0;
  await event('invoice.paid', { id: 'in_ok_2', subscription: 'sub_b', customer: 'cus_2', customer_email: 'bob@t.t' });
  await settle();
  assert.equal(sent.length, 0);
});

test('when Stripe gives up on the card, MAX ends: the customer is told how to restart, the admin why', async () => {
  stripeState.subs.sub_b.status = 'past_due';
  await event('customer.subscription.updated', stripeState.subs.sub_b);
  await event('invoice.payment_failed', { id: 'in_fail_2', subscription: 'sub_b', customer: 'cus_2', amount_due: 5900, currency: 'gbp', attempt_count: 1 });
  await settle();
  sent.length = 0;
  await event('customer.subscription.deleted', { ...stripeState.subs.sub_b, status: 'canceled' });
  await settle();
  assert.equal(row('b').max_plan, null);
  const off = to('bob@t.t').find((m) => /switched off/.test(m.subject));
  assert.ok(off);
  assert.match(text(off), /still saved/);
  assert.match(text(off), /Restart MAX/);
  const admin = toAdmin().find((m) => /MAX ended: Bob Builder/.test(m.subject));
  assert.ok(admin);
  assert.match(text(admin), /payment never went through/);
  // And the sweep has nothing left to chase.
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM max_payment_issues WHERE resolved_at IS NULL').get().c, 0);
});

test('App Store: renewal off and on, a failed renewal and its recovery are told the same way', async () => {
  sent.length = 0;
  const cara = row('c');
  const subId = 'apple:2000000111';
  db.prepare("UPDATE users SET max_plan = 'max', max_plan_status = 'active', max_plan_interval = 'month', max_subscription_id = ? WHERE id = 'c'").run(subId);
  const tx = { originalTransactionId: '2000000111', transactionId: '2000000999', expiresDate: Date.now() + 20 * 86400000, environment: 'Production' };
  const tell = appleIap._tellPeople;
  assert.equal(typeof tell, 'function');

  tell('DID_CHANGE_RENEWAL_STATUS', 'AUTO_RENEW_DISABLED', tx, row('c'), { state: 'renewed' });
  await settle();
  const c = toAdmin().find((m) => /MAX cancelled: Cara Cole/.test(m.subject));
  assert.ok(c);
  assert.match(text(c), /iPhone settings/);

  sent.length = 0;
  tell('DID_FAIL_TO_RENEW', null, tx, row('c'), { state: 'renewed' });
  await settle();
  const r = to(cara.email);
  assert.equal(r.length, 1);
  assert.match(r[0].subject, /Apple couldn't renew/);
  assert.match(text(r[0]), /Settings → your name → Payment & Shipping/);
  assert.doesNotMatch(text(r[0]), /Update my card/, 'no Stripe link for an Apple subscription');

  sent.length = 0;
  tell('DID_RENEW', 'BILLING_RECOVERY', tx, row('c'), { state: 'renewed' });
  await settle();
  assert.equal(to(cara.email).filter((m) => /went through/.test(m.subject)).length, 1);

  // Sandbox purchases never email the customer.
  sent.length = 0;
  tell('DID_FAIL_TO_RENEW', null, { ...tx, expiresDate: tx.expiresDate + 1, environment: 'Sandbox' }, row('c'), { state: 'renewed' });
  await settle();
  assert.equal(to(cara.email).length, 0);
  assert.ok(toAdmin().some((m) => /\[sandbox\]/.test(m.subject)));
});

// ── Catch-up: failures the webhook never delivered ───────────────────────────
// The live endpoint wasn't subscribed to invoice.payment_failed for a while, so
// failures sat in Stripe unseen. The catch-up finds them and does what the
// webhook would have, once.
const catchUp = require('./stripe-webhook').catchUpFailedPayments;
const DAY = 24 * 60 * 60 * 1000;
for (const [id, email, name, cus] of [['d', 'dan@t.t', 'Dan Doyle', 'cus_d'], ['e', 'eve@t.t', 'Eve Egan', 'cus_e'], ['f', 'fin@t.t', 'Fin Flynn', 'cus_f']]) {
  db.prepare("INSERT INTO users (id, email, password_hash, full_name, company, role, country) VALUES (?, ?, 'x', ?, 'Co', 'client', 'IE')").run(id, email, name);
  stripeState.customers[cus] = { id: cus, email };
}

test('catch-up: a MAX payment failing in Stripe that we never heard about starts the reminders, once', async () => {
  // Signed up on a trial; the card failed when it ended; no webhook reached us.
  stripeState.subs.sub_d = sub('sub_d', { customer: 'cus_d', status: 'trialing' });
  await event('checkout.session.completed', { id: 'cs_d', mode: 'subscription', subscription: 'sub_d', client_reference_id: 'd', customer_details: { email: 'dan@t.t' } });
  await settle();
  assert.equal(row('d').max_plan_status, 'trialing');
  stripeState.subs.sub_d.status = 'past_due';
  stripeState.subs.sub_d.latest_invoice = { id: 'in_d1', status: 'open', attempt_count: 8, amount_due: 7900, currency: 'gbp', hosted_invoice_url: 'https://invoice.stripe.test/in_d1' };
  // Not MAX (an old plan) and failing too: left alone.
  stripeState.subs.sub_old = { ...sub('sub_old', { customer: 'cus_e', status: 'past_due' }), items: { data: [{ id: 'si_old', price: price('p_legacy', 34700, 'month') }] }, latest_invoice: { id: 'in_old', status: 'open', attempt_count: 3, amount_due: 34700, currency: 'gbp' } };
  sent.length = 0;

  const now = Date.now();
  const r = await catchUp({ stripeSecret: 'sk_test_fake', now });
  await settle();
  assert.deepEqual(r, { reminded: 1, ended: 0 });
  const mail = to('dan@t.t');
  assert.equal(mail.length, 1);
  assert.match(mail[0].subject, /didn't go through/);
  assert.match(text(mail[0]), /£79\.00/);
  assert.match(text(mail[0]), /invoice\.stripe\.test\/in_d1/);
  assert.equal(toAdmin().filter((m) => /MAX payment failed: Dan Doyle/.test(m.subject)).length, 1);
  assert.equal(to('eve@t.t').length, 0, 'an old plan is not sent MAX reminders');
  // Stripe's status is taken, so the sweep doesn't mistake the stale 'trialing' for paid.
  assert.equal(row('d').max_plan_status, 'past_due');

  // Again: nobody hears twice. The webhook arriving late changes nothing either.
  sent.length = 0;
  assert.deepEqual(await catchUp({ stripeSecret: 'sk_test_fake', now: now + 1000 }), { reminded: 0, ended: 0 });
  await event('invoice.payment_failed', { id: 'in_d1', subscription: 'sub_d', customer: 'cus_d', amount_due: 7900, currency: 'gbp', attempt_count: 8 });
  await settle();
  assert.equal(sent.length, 0);

  // The follow-ups run from today, as for any failure.
  await notices.runReminders(now + 3 * DAY + 1000);
  await settle();
  assert.equal(to('dan@t.t').filter((m) => /^Reminder:/.test(m.subject)).length, 1);
});

test('catch-up: MAX that Stripe ended for non-payment in the last 30 days is told once that it is off', async () => {
  const now = Date.now();
  const canceledAt = Math.floor((now - 2 * DAY) / 1000);
  stripeState.subs.sub_e = sub('sub_e', { customer: 'cus_e' });
  await event('checkout.session.completed', { id: 'cs_e', mode: 'subscription', subscription: 'sub_e', client_reference_id: 'e', customer_details: { email: 'eve@t.t' } });
  await settle();
  Object.assign(stripeState.subs.sub_e, { status: 'canceled', canceled_at: canceledAt, cancellation_details: { reason: 'payment_failed' }, latest_invoice: { id: 'in_e1', status: 'open', amount_due: 5900, currency: 'gbp' } });
  // Ended by their own cancellation, or for non-payment long ago: not chased.
  stripeState.subs.sub_f1 = sub('sub_f1', { customer: 'cus_f', status: 'canceled', canceled_at: canceledAt, cancellation_details: { reason: 'cancellation_requested' }, latest_invoice: { id: 'in_f1' } });
  stripeState.subs.sub_f2 = sub('sub_f2', { customer: 'cus_f', status: 'canceled', canceled_at: Math.floor((now - 60 * DAY) / 1000), cancellation_details: { reason: 'payment_failed' }, latest_invoice: { id: 'in_f2' } });
  sent.length = 0;

  const r = await catchUp({ stripeSecret: 'sk_test_fake', now });
  await settle();
  assert.equal(r.ended, 1);
  const off = to('eve@t.t');
  assert.equal(off.length, 1);
  assert.match(off[0].subject, /switched off/);
  assert.match(text(off[0]), /Restart MAX/);
  assert.equal(to('fin@t.t').length, 0);
  assert.equal(toAdmin().filter((m) => /MAX ended unpaid: Eve Egan/.test(m.subject)).length, 1);
  assert.equal(row('e').max_plan, null, 'and the plan is off here too');

  sent.length = 0;
  assert.equal((await catchUp({ stripeSecret: 'sk_test_fake', now: now + 1000 })).ended, 0);
  assert.equal(sent.length, 0);
});

test('a webhook saying Stripe gave up on the card tells the customer even if no failure was recorded', async () => {
  stripeState.subs.sub_f = sub('sub_f', { customer: 'cus_f' });
  await event('checkout.session.completed', { id: 'cs_f', mode: 'subscription', subscription: 'sub_f', client_reference_id: 'f', customer_details: { email: 'fin@t.t' } });
  await settle();
  sent.length = 0;
  await event('customer.subscription.deleted', { ...stripeState.subs.sub_f, status: 'canceled', cancellation_details: { reason: 'payment_failed' }, latest_invoice: 'in_f9' });
  await settle();
  assert.equal(row('f').max_plan, null);
  assert.equal(to('fin@t.t').filter((m) => /switched off/.test(m.subject)).length, 1);
  const admin = toAdmin().find((m) => /MAX ended: Fin Flynn/.test(m.subject));
  assert.ok(admin);
  assert.match(text(admin), /payment never went through/);
});
