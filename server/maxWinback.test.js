// "Come back on MAX": a one-off invitation to people whose old AI QS plan
// Stripe cancelled for non-payment — one per address, never to anyone already
// paying, and the admin gets a summary.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'aiqs-winback-'));
process.env.AIQS_DATA_DIR = TMP;
process.env.JWT_SECRET = 'test-secret';
process.env.NODE_ENV = 'test';
process.env.SMTP_USER = 'hello@platform.test';
process.env.SMTP_PASS = 'smtp-pass';
process.env.ADMIN_EMAIL = 'alerts@admin.test';
delete process.env.MAX_WINBACK;
delete process.env.STRIPE_MAX_PRICE_IDS;
delete process.env.STRIPE_MAX_VISUALISER_PRICE_IDS;

const nodemailer = require('nodemailer');
const sent = [];
nodemailer.createTransport = () => ({ sendMail: async (m) => { sent.push(m); return { messageId: 'x' }; } });

// ── A pretend Stripe ─────────────────────────────────────────────────────────
const DEC_1 = Date.parse('2026-12-01T00:00:00Z') / 1000;
const MAY_1 = Date.parse('2026-05-01T00:00:00Z') / 1000;
const JUL_20 = Date.parse('2026-07-20T00:00:00Z') / 1000;
const DEC_20 = Date.parse('2026-12-20T00:00:00Z') / 1000;
const PRO = { id: 'price_1T52aREOVz3JQx7Ah7HHz1oh', unit_amount: 34700, currency: 'gbp' };
const PREMIUM = { id: 'price_1T52g5EOVz3JQx7AP7CnGabY', unit_amount: 44700, currency: 'gbp' };
const HONOURED = { id: 'price_1T6phnEOVz3JQx7A08xGJ8er', unit_amount: 29900, currency: 'gbp' };
const ATP = { id: 'price_atp', unit_amount: 99000, currency: 'gbp', metadata: { atp_tier: 'sales' } };
const WHATSAPP = { id: 'price_whatsapp', unit_amount: 1100, currency: 'usd' };
const MAX = { id: 'price_max', unit_amount: 5900, currency: 'gbp', metadata: { aiqs_plan: 'max' } };

let subs = [];
const customers = {};
function sub(id, customer, price, status, extra) {
  return { id, customer, status, items: { data: [{ price }] }, ...(extra || {}) };
}
function lapsed(id, customer, price, at, reason = 'payment_failed') {
  return sub(id, customer, price, 'canceled', { canceled_at: at, cancellation_details: { reason } });
}
const fakeStripe = {
  subscriptions: {
    // Two to a page, so paging is exercised.
    list: async ({ customer, status, starting_after }) => {
      let all = subs.filter((s) => (!customer || s.customer === customer) && (!status || status === 'all' || s.status === status));
      if (customer) return { data: all, has_more: false };
      if (starting_after) all = all.slice(all.findIndex((s) => s.id === starting_after) + 1);
      return { data: all.slice(0, 2), has_more: all.length > 2 };
    },
  },
  customers: {
    retrieve: async (id) => customers[id] || { id, deleted: true },
    list: async ({ email }) => ({ data: Object.values(customers).filter((c) => c.email === email) }),
  },
};
const stripePath = require.resolve('stripe');
require.cache[stripePath] = { id: stripePath, filename: stripePath, loaded: true, exports: () => fakeStripe };

const db = require('./database');
const winback = require('./maxWinback');
test.after(() => { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (e) { /* tmp */ } });

function setUp() {
  db.prepare('DELETE FROM max_winback').run();
  db.prepare('DELETE FROM users').run();
  sent.length = 0;
  Object.keys(customers).forEach((k) => delete customers[k]);
  const add = (id, email, name) => { customers[id] = { id, email, name }; };
  add('cus_neil', 'neil@old.test', 'Neil Brennan');
  add('cus_jo1', 'jo@old.test', 'Jo barrett');
  customers.cus_jo1.address = { country: 'IE' };
  add('cus_jo2', 'Jo@Old.test', 'Jo Barrett');
  add('cus_jo3', 'jo@old.test', 'Jo Barrett');
  add('cus_james', 'james@old.test', 'James Beare');
  add('cus_atp', 'atp@old.test', 'Atp Person');
  add('cus_wa', 'wa@other.test', 'Reseller');
  add('cus_late', 'late@old.test', 'Late Lapse');
  add('cus_quit', 'quit@old.test', 'Chose To Leave');
  add('cus_live', 'live@old.test', 'Still Paying');
  add('cus_live2', 'live@old.test', 'Still Paying');
  add('cus_onmax', 'onmax@old.test', 'Back On Max');
  add('cus_admin', 'alerts@admin.test', 'The Owner');
  subs = [
    lapsed('sub_neil', 'cus_neil', PRO, MAY_1),
    lapsed('sub_jo_premium', 'cus_jo1', PREMIUM, MAY_1),
    lapsed('sub_jo_pro', 'cus_jo2', PRO, JUL_20),
    sub('sub_jo_pack', 'cus_jo3', { id: 'price_pack', unit_amount: 29500, currency: 'gbp' }, 'canceled', { canceled_at: DEC_1, cancellation_details: { reason: 'cancellation_requested' } }),
    lapsed('sub_james', 'cus_james', HONOURED, DEC_1),
    lapsed('sub_atp', 'cus_atp', ATP, DEC_1),
    lapsed('sub_wa', 'cus_wa', WHATSAPP, MAY_1),
    lapsed('sub_late', 'cus_late', PRO, DEC_20),
    lapsed('sub_quit', 'cus_quit', PRO, MAY_1, 'cancellation_requested'),
    lapsed('sub_live_old', 'cus_live', PRO, MAY_1),
    sub('sub_live_now', 'cus_live2', MAX, 'active'),
    lapsed('sub_onmax_old', 'cus_onmax', PREMIUM, MAY_1),
    lapsed('sub_admin', 'cus_admin', PRO, MAY_1),
  ];
  db.prepare("INSERT INTO users (id, email, password_hash, full_name, role, country) VALUES ('u_neil', 'neil@old.test', 'x', 'Neil Brennan', 'client', 'GB')").run();
  db.prepare("INSERT INTO users (id, email, password_hash, full_name, role, country, max_plan, max_plan_status) VALUES ('u_onmax', 'onmax@old.test', 'x', 'Back On Max', 'client', 'GB', 'max', 'active')").run();
}

const NOW = Date.parse('2026-12-14T12:00:00Z');
const to = (addr) => sent.filter((m) => m.to === addr);

test('invites each lapsed old-plan customer once, and nobody else', async () => {
  setUp();
  const out = await winback.run({ stripeSecret: 'sk_test_fake', now: NOW });
  assert.deepStrictEqual(out.invited.map((p) => p.email).sort(), ['james@old.test', 'jo@old.test', 'neil@old.test']);
  assert.deepStrictEqual(out.skipped.map((s) => s.email).sort(), ['alerts@admin.test', 'live@old.test', 'onmax@old.test']);

  // Jo has three Stripe customers (two lapsed plans): one email, about the latest.
  assert.strictEqual(to('jo@old.test').length, 1);
  const jo = to('jo@old.test')[0];
  assert.match(jo.subject, /AI QS is now MAX, from £59 a month/);
  assert.match(jo.text, /Hi Jo,/);
  assert.match(jo.text, /Professional plan ended in July 2026/);
  assert.match(jo.text, /£59 a month instead of the £347 you were paying/);
  assert.match(jo.text, /Sign up with this email address/);
  assert.match(jo.text, /\/upgrade\?plan=max/);

  assert.match(jo.text, /today's merchant prices/, 'UK merchants are not named to an Irish customer');
  assert.doesNotMatch(jo.text, /Wickes/);

  const neil = to('neil@old.test')[0];
  assert.match(neil.text, /Your account is still there/);
  assert.match(neil.text, /Wickes, Screwfix, Toolstation and B&Q/);
  assert.match(to('james@old.test')[0].text, /instead of the £299 you were paying/);

  for (const nobody of ['atp@old.test', 'wa@other.test', 'late@old.test', 'quit@old.test', 'live@old.test', 'onmax@old.test']) {
    assert.strictEqual(to(nobody).length, 0, nobody + ' should not be emailed');
  }
  // The admin gets the summary, not the invitation.
  const admin = to('alerts@admin.test');
  assert.strictEqual(admin.length, 1);
  assert.match(admin[0].subject, /Come back on MAX: 3 invited/);
  assert.match(admin[0].text, /Neil Brennan — neil@old.test \(Professional plan, ended May 2026\)/);
  assert.match(admin[0].text, /live@old.test \(has a live Stripe subscription\)/);
  assert.match(admin[0].text, /onmax@old.test \(already on MAX\)/);
});

test('a rerun sends nothing, and skipped people are not reconsidered', async () => {
  setUp();
  await winback.run({ stripeSecret: 'sk_test_fake', now: NOW });
  sent.length = 0;
  subs = subs.filter((s) => s.id !== 'sub_live_now'); // stops paying later
  const again = await winback.run({ stripeSecret: 'sk_test_fake', now: NOW + 86400000 });
  assert.deepStrictEqual(again, { invited: [], skipped: [] });
  assert.strictEqual(sent.length, 0);
});

test('a failed send is retried on the next run', async () => {
  setUp();
  const real = nodemailer.createTransport;
  const mailer = require('./mailer');
  const original = mailer.sendMail;
  mailer.sendMail = async (opts) => (opts.to === 'neil@old.test' ? { ok: false, reason: 'SEND_FAILED' } : original(opts));
  try {
    const first = await winback.run({ stripeSecret: 'sk_test_fake', now: NOW });
    assert.ok(!first.invited.some((p) => p.email === 'neil@old.test'));
  } finally { mailer.sendMail = original; nodemailer.createTransport = real; }
  sent.length = 0;
  const second = await winback.run({ stripeSecret: 'sk_test_fake', now: NOW });
  assert.deepStrictEqual(second.invited.map((p) => p.email), ['neil@old.test']);
  assert.strictEqual(to('neil@old.test').length, 1);
});

test('nothing is sent after the campaign closes, or when switched off', async () => {
  setUp();
  assert.deepStrictEqual(await winback.run({ stripeSecret: 'sk_test_fake', now: winback.CAMPAIGN_ENDS }), { invited: [], skipped: [] });
  process.env.MAX_WINBACK = 'off';
  try {
    assert.deepStrictEqual(await winback.run({ stripeSecret: 'sk_test_fake', now: NOW }), { invited: [], skipped: [] });
  } finally { delete process.env.MAX_WINBACK; }
  assert.strictEqual(sent.length, 0);
});
