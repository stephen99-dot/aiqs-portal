// Referrals and affiliates: a link brings a friend in once, the referrer earns
// free jobs (or, as an approved affiliate, commission on the cash collected
// from the friend, after card and app store fees),
// held first and voided by a refund, and the sign-up, claim, website-enquiry,
// Stripe and App Store paths all reach the same engine.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'aiqs-referrals-'));
process.env.AIQS_DATA_DIR = TMP;
process.env.JWT_SECRET = 'test-secret';
process.env.NODE_ENV = 'test';
process.env.STRIPE_SECRET_KEY = 'sk_test_fake';
delete process.env.STRIPE_WEBHOOK_SECRET;
delete process.env.STRIPE_CONNECT_WEBHOOK_SECRET;

const db = require('./database');
require('./routes');
const express = require('express');
const { generateToken, authMiddleware } = require('./auth');
const referrals = require('./referrals');
// Commission is worked on the cash collected ex VAT (prices include 20% VAT).
const vatIn = (a) => Math.round(a * 20 / 120);
const cardEstimate = (a) => a - (Math.round(a * 0.015) + 20) - vatIn(a);
const pct20 = (b) => Math.round(b * 0.2);

const app = express();
app.post('/api/stripe/webhook', express.raw({ type: '*/*' }), require('./stripe-webhook'));
app.use(express.json());
app.use('/api/public', require('./referralRoutes').publicRouter);
app.use('/api/referrals', authMiddleware, require('./referralRoutes').router);
app.use('/api/submissions', authMiddleware, require('./submissionRoutes'));
app.use('/api', require('./routes'));
const server = app.listen(0);
const BASE = 'http://127.0.0.1:' + server.address().port;
test.after(() => server.close());

let n = 0;
function makeUser({ name = 'Test User', email, company = null, phone = null, role = 'client', createdAt = null } = {}) {
  n += 1;
  const id = 'u-' + n + '-' + Math.random().toString(36).slice(2, 8);
  db.prepare("INSERT INTO users (id, email, password_hash, full_name, company, phone, role, free_credits, bonus_docs) VALUES (?, ?, 'x', ?, ?, ?, ?, 0, 0)")
    .run(id, email || ('user' + n + '@example' + n + '.test'), name, company, phone, role);
  if (createdAt) db.prepare('UPDATE users SET created_at = ? WHERE id = ?').run(createdAt, id);
  return db.prepare('SELECT * FROM users WHERE id = ?').get(id);
}
const user = (id) => db.prepare('SELECT * FROM users WHERE id = ?').get(id);
const rewardsOf = (id) => db.prepare('SELECT * FROM referral_rewards WHERE referrer_id = ? ORDER BY created_at, rowid').all(id);
const later = (days) => new Date(Date.now() + days * 86400000).toISOString();
async function call(method, url, body, token) {
  const r = await fetch(BASE + url, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, body: await r.json().catch(() => null) };
}

test('codes: one per account, looked up by first name only, visits counted', () => {
  const dave = makeUser({ name: 'Dave Smith', company: 'Smith Build' });
  const code = referrals.codeFor(dave.id);
  assert.match(code, /^[A-Z0-9]{4,}$/);
  assert.strictEqual(referrals.codeFor(dave.id), code, 'the same code every time');
  const out = referrals.lookup(code.toLowerCase());
  assert.deepStrictEqual(out, { valid: true, code, name: 'Dave', company: 'Smith Build' });
  assert.strictEqual(referrals.lookup('NOPE123').valid, false);
  referrals.recordVisit(code); referrals.recordVisit(code);
  assert.strictEqual(referrals.summaryFor(dave.id).visits, 2);
  assert.ok(referrals.linkFor(code).endsWith('/r/' + code));
});

test('attach: refuses self, gmail variants, repeats, old accounts and paying customers', () => {
  const ref = makeUser({ name: 'Rita Ref', email: 'rita.ref@gmail.com' });
  const code = referrals.codeFor(ref.id);
  assert.strictEqual(referrals.attach({ userId: ref.id, code, source: 'register' }).reason, 'self');
  const alias = makeUser({ email: 'ritaref+test@googlemail.com' });
  assert.strictEqual(referrals.attach({ userId: alias.id, code, source: 'register' }).reason, 'self');

  const friend = makeUser({ name: 'Fred Friend' });
  const ok = referrals.attach({ userId: friend.id, code, source: 'register' });
  assert.ok(ok.ok);
  assert.strictEqual(ok.referral.reward_type, 'jobs');
  assert.strictEqual(ok.referral.status, 'active');
  assert.strictEqual(referrals.attach({ userId: friend.id, code, source: 'claim' }).reason, 'already_referred');
  // Fred cannot now refer Rita back.
  assert.strictEqual(referrals.attach({ userId: ref.id, code: referrals.codeFor(friend.id), source: 'claim' }).reason, 'circular');

  const old = makeUser({ createdAt: '2020-01-01 10:00:00' });
  assert.strictEqual(referrals.attach({ userId: old.id, code, source: 'claim' }).reason, 'too_late');
  const payer = makeUser();
  db.prepare("INSERT INTO usage_log (id, user_id, action, detail) VALUES ('ul_t1', ?, 'doc_paid', 'Stripe checkout cs_x')").run(payer.id);
  assert.strictEqual(referrals.attach({ userId: payer.id, code, source: 'claim' }).reason, 'already_customer');
  assert.strictEqual(referrals.attach({ userId: makeUser().id, code: '!!', source: 'claim' }).reason, 'no_code');
});

test('attach: same company domain or phone is flagged for review, not refused', () => {
  const boss = makeUser({ email: 'boss@acmebuild.co.uk', phone: '07700 900123' });
  const mate = makeUser({ email: 'mate@acmebuild.co.uk' });
  const r = referrals.attach({ userId: mate.id, code: referrals.codeFor(boss.id), source: 'register' });
  assert.ok(r.ok);
  assert.strictEqual(r.referral.status, 'flagged');
  assert.match(r.referral.flag_reason, /same company email domain/);
  const phoneMate = makeUser({ email: 'other@elsewhere.test', phone: '+44 7700 900123' });
  const r2 = referrals.attach({ userId: phoneMate.id, code: referrals.codeFor(boss.id), source: 'register' });
  assert.match(r2.referral.flag_reason, /same phone/);
  // A reward on a flagged referral waits for the admin.
  referrals.recordPayment({ userId: mate.id, ref: 'stripe:cs:flag1', kind: 'pack', credits: 5, amountPence: 34900, currency: 'gbp', source: 'stripe' });
  const [rw] = rewardsOf(boss.id);
  assert.strictEqual(rw.status, 'review');
  assert.ok(referrals.decideReferral(r.referral.id, 'clear', 'admin').ok);
  assert.strictEqual(db.prepare('SELECT status FROM referral_rewards WHERE id = ?').get(rw.id).status, 'held');
});

test('jobs: a single BoQ earns nothing, the first pack earns once, held then landed', () => {
  const ref = makeUser({ name: 'Paula Pack' });
  const friend = makeUser({ name: 'Sam Builder' });
  referrals.attach({ userId: friend.id, code: referrals.codeFor(ref.id), source: 'register' });

  referrals.recordPayment({ userId: friend.id, ref: 'stripe:cs:single', kind: 'pack', credits: 1, amountPence: 15000, currency: 'gbp', source: 'stripe' });
  assert.strictEqual(rewardsOf(ref.id).length, 0, 'single BoQ: nothing');

  const first = referrals.recordPayment({ userId: friend.id, ref: 'stripe:cs:ten', kind: 'pack', credits: 10, amountPence: 58000, currency: 'gbp', source: 'stripe' });
  assert.ok(first.recorded);
  assert.strictEqual(first.reward.jobs, 2);
  assert.strictEqual(first.reward.status, 'held');
  assert.strictEqual(referrals.recordPayment({ userId: friend.id, ref: 'stripe:cs:ten', kind: 'pack', credits: 10, amountPence: 58000, source: 'stripe' }).recorded, false, 'a repeat webhook counts once');
  referrals.recordPayment({ userId: friend.id, ref: 'stripe:cs:twenty', kind: 'pack', credits: 20, amountPence: 98000, currency: 'gbp', source: 'stripe' });
  assert.strictEqual(rewardsOf(ref.id).length, 1, 'only the first qualifying purchase earns');

  referrals.release();
  assert.strictEqual(user(ref.id).bonus_docs, 0, 'still held');
  referrals.release({ now: later(15) });
  assert.strictEqual(user(ref.id).bonus_docs, 2);
  assert.strictEqual(rewardsOf(ref.id)[0].status, 'granted');
  referrals.release({ now: later(16) });
  assert.strictEqual(user(ref.id).bonus_docs, 2, 'lands once');

  const s = referrals.summaryFor(ref.id);
  assert.strictEqual(s.joined, 1);
  assert.strictEqual(s.paying, 1);
  assert.strictEqual(s.jobs_earned, 2);
  assert.strictEqual(s.people[0].name, 'Sam B.');
  assert.strictEqual(s.people[0].state, 'earned');
});

test('jobs: monthly MAX earns after the 2nd payment, yearly at once; a free trial is not a payment', () => {
  const ref = makeUser();
  const monthly = makeUser();
  referrals.attach({ userId: monthly.id, code: referrals.codeFor(ref.id), source: 'register' });
  assert.strictEqual(referrals.recordPayment({ userId: monthly.id, ref: 'stripe:inv:trial', kind: 'subscription', plan: 'max', interval: 'month', amountPence: 0, source: 'stripe' }).recorded, false);
  referrals.recordPayment({ userId: monthly.id, ref: 'stripe:inv:m1', kind: 'subscription', plan: 'max', interval: 'month', amountPence: 5900, currency: 'gbp', source: 'stripe' });
  assert.strictEqual(rewardsOf(ref.id).length, 0);
  referrals.recordPayment({ userId: monthly.id, ref: 'stripe:inv:m2', kind: 'subscription', plan: 'max', interval: 'month', amountPence: 5900, currency: 'gbp', source: 'stripe' });
  assert.strictEqual(rewardsOf(ref.id).length, 1);
  assert.strictEqual(rewardsOf(ref.id)[0].jobs, 1);

  const ref2 = makeUser();
  const yearly = makeUser();
  referrals.attach({ userId: yearly.id, code: referrals.codeFor(ref2.id), source: 'register' });
  referrals.recordPayment({ userId: yearly.id, ref: 'stripe:inv:y1', kind: 'subscription', plan: 'max_visualiser', interval: 'year', amountPence: 79000, currency: 'gbp', source: 'stripe' });
  assert.strictEqual(rewardsOf(ref2.id)[0].jobs, 3);
});

test('refunds: a held reward is voided; landed jobs go to the admin', () => {
  const ref = makeUser();
  const friend = makeUser();
  referrals.attach({ userId: friend.id, code: referrals.codeFor(ref.id), source: 'register' });
  referrals.recordPayment({ userId: friend.id, ref: 'stripe:cs:r1', refundRef: 'pi_r1', kind: 'pack', credits: 5, amountPence: 34900, currency: 'gbp', source: 'stripe' });
  const out = referrals.voidPayment({ refundRef: 'pi_r1' });
  assert.strictEqual(out.voided, 1);
  assert.strictEqual(rewardsOf(ref.id)[0].status, 'void');
  referrals.release({ now: later(30) });
  assert.strictEqual(user(ref.id).bonus_docs, 0);
  // The voided reward does not block the next qualifying purchase.
  referrals.recordPayment({ userId: friend.id, ref: 'stripe:cs:r2', refundRef: 'pi_r2', kind: 'pack', credits: 5, amountPence: 34900, currency: 'gbp', source: 'stripe' });
  referrals.release({ now: later(30) });
  assert.strictEqual(user(ref.id).bonus_docs, 1);
  const late = referrals.voidPayment({ refundRef: 'pi_r2' });
  assert.strictEqual(late.review, 1);
  assert.strictEqual(user(ref.id).bonus_docs, 1, 'landed jobs are not taken back automatically');
});

test('jobs: over the monthly cap goes to review', () => {
  referrals.writeSetting('ref_jobs_monthly_cap', 3, 'admin');
  try {
    const ref = makeUser();
    for (let i = 0; i < 2; i++) {
      const f = makeUser();
      referrals.attach({ userId: f.id, code: referrals.codeFor(ref.id), source: 'register' });
      referrals.recordPayment({ userId: f.id, ref: 'stripe:cs:cap' + i, kind: 'pack', credits: 10, amountPence: 58000, currency: 'gbp', source: 'stripe' });
    }
    const rows = rewardsOf(ref.id);
    assert.deepStrictEqual(rows.map((r) => r.status), ['held', 'review']);
    assert.match(rows[1].review_reason, /monthly limit/);
    assert.ok(referrals.decideReward(rows[1].id, 'void', 'admin').ok);
  } finally {
    db.prepare("DELETE FROM app_settings WHERE key = 'ref_jobs_monthly_cap'").run();
  }
});

test('affiliates: apply, approve, earn 20% of cash collected for 12 months, clawback after payout', async () => {
  const aff = makeUser({ name: 'Alice Affiliate', email: 'alice@promo.test' });
  assert.strictEqual(referrals.apply(aff.id, { website: 'https://promo.test', terms: false }).ok, false, 'terms needed');
  assert.strictEqual(referrals.apply(aff.id, { website: 'https://promo.test', audience: 'roofers', terms: true }).status, 'pending');
  // Pending: a friend joining now still earns jobs, not cash.
  const early = makeUser();
  referrals.attach({ userId: early.id, code: referrals.codeFor(aff.id), source: 'register' });
  assert.strictEqual(db.prepare('SELECT reward_type FROM referrals WHERE referred_id = ?').get(early.id).reward_type, 'jobs');

  assert.strictEqual(referrals.review(aff.id, 'approve', 'admin').status, 'approved');
  const friend = makeUser();
  referrals.attach({ userId: friend.id, code: referrals.codeFor(aff.id), source: 'register' });
  const p1 = referrals.recordPayment({ userId: friend.id, ref: 'stripe:cs:a1', refundRef: 'pi_a1', kind: 'pack', credits: 5, amountPence: 34900, currency: 'gbp', source: 'stripe' });
  assert.strictEqual(p1.reward.type, 'cash');
  // £349 by card: the VAT in it (£58.17) and Stripe's fee estimate (1.5% +
  // 20p = £5.44) come off first, £285.39 collected, 20% = £57.08.
  assert.strictEqual(cardEstimate(34900), 28539);
  assert.strictEqual(p1.reward.amount_pence, 5708);
  assert.match(p1.reward.reason, /^20% of £285\.39 collected from .+'s 5-job pack$/);
  // Every payment earns, not just the first. £59 less VAT and fee = £48.08, 20% = £9.62.
  const p2 = referrals.recordPayment({ userId: friend.id, ref: 'stripe:inv:a2', kind: 'subscription', plan: 'max', interval: 'month', amountPence: 5900, currency: 'gbp', source: 'stripe' });
  assert.strictEqual(p2.reward.amount_pence, pct20(cardEstimate(5900)));
  assert.strictEqual(p2.reward.amount_pence, 962);
  // An App Store sale paid in dollars is worked on the GBP list price, less
  // the VAT Apple deducts and Apple's commission: 5900 / 1.2 x 85% = 4179.
  const p3 = referrals.recordPayment({ userId: friend.id, ref: 'apple:tx3', kind: 'subscription', plan: 'max', interval: 'month', amountPence: 699, currency: 'USD', source: 'apple' });
  assert.strictEqual(p3.reward.amount_pence, Math.round(Math.round(5900 / 1.2 * 0.85) * 0.2));
  assert.strictEqual(p3.reward.amount_pence, 836);
  assert.deepStrictEqual(referrals.balances(aff.id), { held: 5708 + 962 + 836, payable: 0, paid: 0 });

  // A payment more than 12 months after the referral earns nothing.
  const p4 = referrals.recordPayment({ userId: friend.id, ref: 'stripe:inv:late', kind: 'subscription', plan: 'max', interval: 'month', amountPence: 5900, currency: 'gbp', source: 'stripe', paidAt: later(400) });
  assert.ok(p4.recorded);
  assert.strictEqual(p4.reward, null);

  referrals.release({ now: later(31) });
  assert.strictEqual(referrals.balances(aff.id).payable, 5708 + 962 + 836);
  // Pretend the first commission was paid out, then the pack is refunded in
  // part. Stripe keeps its fee; £174.50 back is £145.42 ex VAT, so £139.97 is
  // left collected: commission should have been £27.99, so £29.09 comes back.
  db.prepare("UPDATE referral_rewards SET status = 'paid' WHERE referrer_id = ? AND payment_ref = 'stripe:cs:a1'").run(aff.id);
  const out = referrals.voidPayment({ refundRef: 'pi_a1' }, { refundedPence: 17450 });
  assert.strictEqual(out.clawed, 1);
  const claw = rewardsOf(aff.id).find((r) => r.amount_pence < 0);
  assert.strictEqual(claw.amount_pence, -(5708 - pct20(28539 - (17450 - vatIn(17450)))));
  assert.strictEqual(claw.amount_pence, -2909);
  assert.strictEqual(claw.status, 'payable');

  // A per-affiliate rate overrides the default.
  assert.strictEqual(referrals.setCommission(aff.id, 25).commission_pct, 25);
  assert.strictEqual(referrals.affiliateSummary(aff.id).commission_pct, 25);
});

test('cash collected: card fee, app store commission and VAT come off first', () => {
  const cc = referrals.cashCollected;
  // Card, estimated until Stripe says: less the VAT in it, less 1.5% + 20p.
  assert.deepStrictEqual(cc({ source: 'stripe', kind: 'pack', credits: 5, amount: 34900, currency: 'gbp' }), { base: 34900 - 5817 - 544, net_source: 'estimate' });
  // Card, Stripe's own net, less the VAT in the payment.
  assert.deepStrictEqual(cc({ source: 'stripe', kind: 'pack', credits: 5, amount: 34900, currency: 'gbp', netPence: 34100 }), { base: 34100 - 5817, net_source: 'stripe' });
  // App Store in pounds: the price paid, less 20% VAT, less Apple's 15%.
  assert.deepStrictEqual(cc({ source: 'apple', kind: 'pack', credits: 5, amount: 34900, currency: 'GBP' }), { base: Math.round(34900 / 1.2 * 0.85), net_source: 'apple_estimate' });
  assert.strictEqual(cc({ source: 'apple', kind: 'pack', credits: 5, amount: 34900, currency: 'GBP' }).base, 24721);
  // App Store in another currency, and Google Play: the GBP list price.
  assert.strictEqual(cc({ source: 'apple', kind: 'pack', credits: 10, amount: 69900, currency: 'USD' }).base, Math.round(58000 / 1.2 * 0.85));
  assert.strictEqual(cc({ source: 'google', kind: 'subscription', plan: 'max_visualiser', interval: 'year', amount: 0 }).base, Math.round(79000 / 1.2 * 0.85));
  // The rates are admin settings: Apple at 30% (outside the Small Business Program).
  referrals.writeSetting('ref_apple_keep_pct', 70, 'admin');
  try {
    assert.strictEqual(cc({ source: 'apple', kind: 'pack', credits: 5, amount: 34900, currency: 'GBP' }).base, Math.round(34900 / 1.2 * 0.7));
  } finally { db.prepare("DELETE FROM app_settings WHERE key = 'ref_apple_keep_pct'").run(); }
  // Decimals are kept for percentages.
  assert.strictEqual(referrals.writeSetting('ref_stripe_fee_pct', 1.75, 'admin'), 1.75);
  try {
    assert.strictEqual(cc({ source: 'stripe', kind: 'pack', credits: 5, amount: 34900, currency: 'gbp' }).base, 34900 - Math.round(34900 * 0.0175) - 20 - vatIn(34900));
  } finally { db.prepare("DELETE FROM app_settings WHERE key = 'ref_stripe_fee_pct'").run(); }
  // VAT at 0: nothing taken off for VAT.
  referrals.writeSetting('ref_vat_pct', 0, 'admin');
  try {
    assert.strictEqual(cc({ source: 'stripe', kind: 'pack', credits: 5, amount: 34900, currency: 'gbp' }).base, 34900 - 544);
    assert.strictEqual(cc({ source: 'apple', kind: 'pack', credits: 5, amount: 34900, currency: 'GBP' }).base, Math.round(34900 * 0.85));
  } finally { db.prepare("DELETE FROM app_settings WHERE key = 'ref_vat_pct'").run(); }
});

test("cash collected: Stripe's real fee replaces the estimate before payout", async () => {
  const aff = makeUser({ name: 'Sam Settle', email: 'sam@settle.test' });
  referrals.apply(aff.id, { terms: true });
  referrals.review(aff.id, 'approve', 'admin');
  const friend = makeUser({ name: 'Fred Friend' });
  referrals.attach({ userId: friend.id, code: referrals.codeFor(aff.id), source: 'register' });
  const calls = [];
  const fakeStripe = {
    checkout: { sessions: { retrieve: async (id) => { calls.push('cs:' + id); return { id, payment_intent: 'pi_s1' }; } } },
    invoices: { retrieve: async (id) => { calls.push('inv:' + id); return { id, charge: id === 's2' ? 'ch_s2' : null }; } },
    paymentIntents: { retrieve: async (id) => { calls.push('pi:' + id); return { id, latest_charge: { balance_transaction: { currency: 'gbp', net: 34000 } } }; } },
    charges: { retrieve: async (id) => { calls.push('ch:' + id); return { id, balance_transaction: { currency: 'gbp', net: id === 'ch_s3' ? 500 : 5700 } }; } },
  };

  // A pack: the session leads to the payment intent and its balance transaction.
  const p1 = referrals.recordPayment({ userId: friend.id, ref: 'stripe:cs:s1', kind: 'pack', credits: 5, amountPence: 34900, currency: 'gbp', source: 'stripe' });
  assert.strictEqual(p1.reward.amount_pence, 5708);
  // Stripe's net £340.00 still has the £58.17 VAT in it: £281.83 collected.
  assert.strictEqual(await referrals.settleStripePayment(fakeStripe, 'stripe:cs:s1'), 34000 - 5817);
  let rw = db.prepare('SELECT * FROM referral_rewards WHERE id = ?').get(p1.reward.id);
  assert.strictEqual(rw.amount_pence, pct20(28183));
  assert.match(rw.reason, /^20% of £281\.83 collected from Fred F\.'s 5-job pack$/);
  assert.strictEqual(db.prepare("SELECT net_source FROM referral_payments WHERE payment_ref = 'stripe:cs:s1'").get().net_source, 'stripe');
  // Settled once: Stripe is not asked again.
  const before = calls.length;
  assert.strictEqual(await referrals.settleStripePayment(fakeStripe, 'stripe:cs:s1'), null);
  assert.strictEqual(calls.length, before);

  // A MAX invoice: the sweep finds it, the invoice leads to the charge.
  const p2 = referrals.recordPayment({ userId: friend.id, ref: 'stripe:inv:s2', kind: 'subscription', plan: 'max', interval: 'month', amountPence: 5900, currency: 'gbp', source: 'stripe' });
  assert.strictEqual(p2.reward.amount_pence, 962);
  // Commission already paid out is left alone.
  const p3 = referrals.recordPayment({ userId: friend.id, ref: 'stripe:inv:s3', refundRef: 'ch_s3', kind: 'subscription', plan: 'max', interval: 'month', amountPence: 5900, currency: 'gbp', source: 'stripe' });
  db.prepare("UPDATE referral_rewards SET status = 'paid' WHERE id = ?").run(p3.reward.id);
  assert.strictEqual(await referrals.settleStripeEstimates(fakeStripe), 1);
  assert.ok(calls.includes('inv:s2') && calls.includes('ch:ch_s2'));
  assert.ok(!calls.includes('ch:ch_s3'));
  assert.strictEqual(db.prepare('SELECT amount_pence FROM referral_rewards WHERE id = ?').get(p2.reward.id).amount_pence, pct20(5700 - vatIn(5900)));
  assert.strictEqual(db.prepare('SELECT amount_pence FROM referral_rewards WHERE id = ?').get(p3.reward.id).amount_pence, 962);

  // Stripe settling in another currency: the estimate stands.
  const euro = { ...fakeStripe, charges: { retrieve: async (id) => ({ id, balance_transaction: { currency: 'eur', net: 6000 } }) } };
  const p4 = referrals.recordPayment({ userId: friend.id, ref: 'stripe:inv:s4', refundRef: 'ch_s4', kind: 'subscription', plan: 'max', interval: 'month', amountPence: 5900, currency: 'gbp', source: 'stripe' });
  assert.strictEqual(await referrals.settleStripePayment(euro, 'stripe:inv:s4'), null);
  assert.strictEqual(db.prepare('SELECT amount_pence FROM referral_rewards WHERE id = ?').get(p4.reward.id).amount_pence, 962);
});

test('refunds: worked from the running total, so repeats and second refunds are not counted twice', () => {
  const aff = makeUser({ name: 'Rae Refund', email: 'rae@refund.test' });
  referrals.apply(aff.id, { terms: true });
  referrals.review(aff.id, 'approve', 'admin');
  const friend = makeUser({ name: 'Tom Twice' });
  referrals.attach({ userId: friend.id, code: referrals.codeFor(aff.id), source: 'register' });
  // £980 by card, Stripe's net £966.08 less £163.33 VAT = £802.75: commission £160.55.
  const base = 96608 - vatIn(98000);
  const after = (refunded) => pct20(base - (refunded - vatIn(refunded)));
  const held = referrals.recordPayment({ userId: friend.id, ref: 'stripe:cs:t1', refundRef: 'pi_t1', kind: 'pack', credits: 20, amountPence: 98000, currency: 'gbp', source: 'stripe', netPence: 96608 }).reward;
  assert.strictEqual(held.amount_pence, 16055);
  // While held: £200 refunded, then Stripe resends the same event.
  referrals.voidPayment({ refundRef: 'pi_t1' }, { refundedPence: 20000 });
  const once = db.prepare('SELECT amount_pence, reason FROM referral_rewards WHERE id = ?').get(held.id);
  assert.strictEqual(once.amount_pence, after(20000));
  assert.match(once.reason, /^20% of £636\.08 collected from Tom T\.'s 20-job pack \(after a £200\.00 refund\)$/);
  referrals.voidPayment({ refundRef: 'pi_t1' }, { refundedPence: 20000 });
  assert.strictEqual(db.prepare('SELECT amount_pence FROM referral_rewards WHERE id = ?').get(held.id).amount_pence, once.amount_pence, 'a resent event changes nothing');
  // Still a paying customer after a part refund.
  const me = referrals.summaryFor(aff.id);
  assert.strictEqual(me.paying, 1);

  // Paid out, then a second refund (running total £500): only the new part comes back.
  db.prepare("UPDATE referral_rewards SET status = 'paid' WHERE id = ?").run(held.id);
  referrals.voidPayment({ refundRef: 'pi_t1' }, { refundedPence: 50000 });
  let claws = rewardsOf(aff.id).filter((r) => r.amount_pence < 0);
  assert.strictEqual(claws.length, 1);
  assert.strictEqual(claws[0].amount_pence, -(once.amount_pence - after(50000)));
  assert.strictEqual(claws[0].reason, "Tom T.'s 20-job pack was part refunded (£500.00)");
  referrals.voidPayment({ refundRef: 'pi_t1' }, { refundedPence: 50000 });
  assert.strictEqual(rewardsOf(aff.id).filter((r) => r.amount_pence < 0).length, 1, 'a resent event books no second clawback');
  // Then refunded in full: the rest of the paid commission comes back, once.
  referrals.voidPayment({ refundRef: 'pi_t1' }, { refundedPence: 98000 });
  claws = rewardsOf(aff.id).filter((r) => r.amount_pence < 0);
  assert.strictEqual(claws.reduce((n, r) => n + r.amount_pence, 0), -once.amount_pence);
  assert.strictEqual(claws[1].reason, "Tom T.'s 20-job pack was refunded");
  referrals.voidPayment({ refundRef: 'pi_t1' }, { refundedPence: 98000 });
  assert.strictEqual(rewardsOf(aff.id).filter((r) => r.amount_pence < 0).length, 2);
  assert.strictEqual(referrals.summaryFor(aff.id).paying, 0);
});

test('payouts: refused on live keys, in test mode, below the minimum, or without Stripe', async () => {
  const aff = makeUser({ email: 'payme@promo.test' });
  referrals.apply(aff.id, { terms: true });
  referrals.review(aff.id, 'approve', 'admin');
  // On a test key real commission is never paid.
  let out = await referrals.payout(aff.id, 'admin');
  assert.strictEqual(out.code, 'TEST_MODE');
  const before = process.env.STRIPE_SECRET_KEY;
  process.env.STRIPE_SECRET_KEY = 'sk_live_fake';
  try {
    out = await referrals.payout(aff.id, 'admin');
    assert.strictEqual(out.code, 'LIVE_BLOCKED');
    const link = await referrals.connectLink(aff.id);
    assert.strictEqual(link.code, 'LIVE_BLOCKED');
    assert.match(link.error, /opens soon/, 'affiliates get a plain message, not the server setting');
    process.env.REFERRAL_PAYOUTS_LIVE = '1';
    out = await referrals.payout(aff.id, 'admin');
    assert.match(out.error, /connecting Stripe/);
    db.prepare("UPDATE affiliates SET stripe_account_id = 'acct_test', stripe_ready = 1 WHERE user_id = ?").run(aff.id);
    out = await referrals.payout(aff.id, 'admin');
    assert.match(out.error, /minimum payout/);
  } finally { process.env.STRIPE_SECRET_KEY = before; delete process.env.REFERRAL_PAYOUTS_LIVE; }
});

test('Stripe Connect: a separate test key, testers only, £1 test transfers, never live money to a test account', async () => {
  const calls = [];
  let n = 0;
  const fake = (key) => ({
    accounts: {
      create: async (a) => { calls.push(['accounts.create', key, a]); n += 1; return { id: 'acct_' + n }; },
      retrieve: async (id) => { calls.push(['accounts.retrieve', key, id]); return { id, details_submitted: true, payouts_enabled: true }; },
    },
    accountLinks: { create: async (a) => { calls.push(['accountLinks.create', key, a]); return { url: 'https://connect.stripe.test/' + a.account }; } },
    transfers: { create: async (a, o) => { calls.push(['transfers.create', key, a, o]); return { id: 'tr_' + calls.length }; } },
  });
  const mod = require.cache[require.resolve('stripe')];
  const realStripe = mod.exports;
  const saved = { main: process.env.STRIPE_SECRET_KEY, connect: process.env.STRIPE_CONNECT_SECRET_KEY, testers: process.env.REFERRAL_CONNECT_TESTERS, live: process.env.REFERRAL_PAYOUTS_LIVE };
  mod.exports = fake;
  try {
    const aff = makeUser({ name: 'Connie Connect', email: 'connie@connect-test.co.uk' });
    referrals.apply(aff.id, { terms: true });
    referrals.review(aff.id, 'approve', 'admin');
    db.prepare("INSERT INTO referral_rewards (id, referral_id, referrer_id, type, amount_pence, status) VALUES ('rw_conn_1', 'rf_conn', ?, 'cash', 5000, 'payable')").run(aff.id);

    // The portal on a live key, nothing else set: affiliates get a plain message.
    process.env.STRIPE_SECRET_KEY = 'sk_live_main';
    delete process.env.STRIPE_CONNECT_SECRET_KEY; delete process.env.REFERRAL_CONNECT_TESTERS; delete process.env.REFERRAL_PAYOUTS_LIVE;
    let out = await referrals.connectLink(aff.id);
    assert.strictEqual(out.ok, false);
    assert.match(out.error, /opens soon/);
    assert.match(referrals.adminOverview().payouts_blocked, /STRIPE_CONNECT_SECRET_KEY/);
    assert.strictEqual(referrals.affiliateSummary(aff.id).connect_open, false);

    // A separate test key: test mode, but only for listed testers.
    process.env.STRIPE_CONNECT_SECRET_KEY = 'sk_test_connect';
    assert.strictEqual(referrals.connectMode(), 'test');
    assert.strictEqual(referrals.adminOverview().payouts_blocked, null);
    out = await referrals.connectLink(aff.id);
    assert.strictEqual(out.code, 'NOT_OPEN');
    process.env.REFERRAL_CONNECT_TESTERS = 'someone@else.co.uk, CONNIE@connect-test.co.uk';
    out = await referrals.connectLink(aff.id);
    assert.strictEqual(out.ok, true);
    assert.strictEqual(out.url, 'https://connect.stripe.test/acct_1');
    assert.ok(calls.every((c) => c[1] === 'sk_test_connect'), 'Connect never uses the live payments key');
    assert.strictEqual(referrals.affiliateRow(aff.id).stripe_mode, 'test');
    await referrals.refreshConnect(aff.id);
    let sum = referrals.affiliateSummary(aff.id);
    assert.strictEqual(sum.stripe_ready, true);
    assert.strictEqual(sum.connect_test, true);
    assert.deepStrictEqual(referrals.adminOverview().connect, { mode: 'test', separate_key: true, testers: ['someone@else.co.uk', 'connie@connect-test.co.uk'] });

    // Real commission can't be paid with test money; the £1 test leaves it alone.
    out = await referrals.payout(aff.id, 'admin');
    assert.strictEqual(out.code, 'TEST_MODE');
    out = await referrals.testTransfer(aff.id, 'admin');
    assert.strictEqual(out.ok, true);
    assert.strictEqual(out.amount_pence, 100);
    const t = calls.filter((c) => c[0] === 'transfers.create');
    assert.strictEqual(t.length, 1);
    assert.strictEqual(t[0][2].destination, 'acct_1');
    assert.strictEqual(db.prepare("SELECT status FROM referral_rewards WHERE id = 'rw_conn_1'").get().status, 'payable');
    const po = db.prepare('SELECT * FROM affiliate_payouts WHERE id = ?').get(out.payout_id);
    assert.strictEqual(po.status, 'test'); assert.strictEqual(po.mode, 'test');
    assert.deepStrictEqual(referrals.balances(aff.id), { held: 0, payable: 5000, paid: 0 });

    // Going live: the test account is ignored, so they connect again with a live one.
    process.env.STRIPE_CONNECT_SECRET_KEY = 'sk_live_connect';
    process.env.REFERRAL_PAYOUTS_LIVE = '1';
    sum = referrals.affiliateSummary(aff.id);
    assert.strictEqual(sum.stripe_connected, false);
    assert.strictEqual(sum.stripe_ready, false);
    assert.strictEqual(sum.connect_open, true);
    out = await referrals.payout(aff.id, 'admin');
    assert.match(out.error, /not finished connecting/);
    assert.strictEqual((await referrals.testTransfer(aff.id, 'admin')).ok, false);
    out = await referrals.connectLink(aff.id);
    assert.strictEqual(out.url, 'https://connect.stripe.test/acct_2');
    assert.strictEqual(referrals.affiliateRow(aff.id).stripe_mode, 'live');
    await referrals.refreshConnect(aff.id);
    out = await referrals.payout(aff.id, 'admin');
    assert.strictEqual(out.ok, true);
    assert.strictEqual(calls.filter((c) => c[0] === 'transfers.create').pop()[2].destination, 'acct_2');
    assert.strictEqual(db.prepare('SELECT mode FROM affiliate_payouts WHERE id = ?').get(out.payout_id).mode, 'live');
  } finally {
    mod.exports = realStripe;
    for (const [k, env] of [['main', 'STRIPE_SECRET_KEY'], ['connect', 'STRIPE_CONNECT_SECRET_KEY'], ['testers', 'REFERRAL_CONNECT_TESTERS'], ['live', 'REFERRAL_PAYOUTS_LIVE']]) {
      if (saved[k] === undefined) delete process.env[env]; else process.env[env] = saved[k];
    }
  }
});

test('HTTP: register with a code, the landing lookup, claim and the referral page', async () => {
  const ref = makeUser({ name: 'Harry Host' });
  const code = referrals.codeFor(ref.id);
  const look = await call('GET', '/api/public/referrals/' + code);
  assert.strictEqual(look.body.name, 'Harry');

  const reg = await call('POST', '/api/auth/register', { email: 'newbie@freshco.test', password: 'password123', fullName: 'New Bie', company: 'Fresh Co', referral_code: code });
  assert.strictEqual(reg.status, 201);
  const row = db.prepare('SELECT * FROM referrals WHERE referred_id = ?').get(reg.body.user.id);
  assert.strictEqual(row.referrer_id, ref.id);
  assert.strictEqual(row.source, 'register');
  // Their free first BoQ is still there.
  assert.strictEqual(require('./boqCredits').getBoqBalance(reg.body.user.id).total, 1);

  const google = makeUser({ name: 'Gina Google' });
  const tok = generateToken(google);
  const claim = await call('POST', '/api/referrals/claim', { code, source: 'google' }, tok);
  assert.strictEqual(claim.status, 200);
  assert.strictEqual(claim.body.name, 'Harry');
  const again = await call('POST', '/api/referrals/claim', { code }, tok);
  assert.strictEqual(again.status, 409);
  assert.match(again.body.error, /already has a referral code/);

  const me = await call('GET', '/api/referrals/me', null, generateToken(ref));
  assert.strictEqual(me.body.code, code);
  assert.strictEqual(me.body.joined, 2);
  assert.ok(Array.isArray(me.body.rewards) && me.body.rewards.length === 7);
  assert.strictEqual(me.body.affiliate.status, 'none');

  const notAdmin = await call('GET', '/api/referrals/admin', null, generateToken(ref));
  assert.strictEqual(notAdmin.status, 403);
});

test('add a code later: open while new, unpaid and unreferred; shut once linked, old or paying', async () => {
  const ref = makeUser({ name: 'Lena Later' });
  const code = referrals.codeFor(ref.id);
  const fresh = makeUser({ name: 'Fred Fresh' });
  const tok = generateToken(fresh);
  let me = await call('GET', '/api/referrals/me', null, tok);
  assert.strictEqual(me.body.add_code.open, true);
  assert.ok(Date.parse(me.body.add_code.until) > Date.now());
  const claim = await call('POST', '/api/referrals/claim', { code }, tok);
  assert.strictEqual(claim.status, 200);
  me = await call('GET', '/api/referrals/me', null, tok);
  assert.deepStrictEqual(me.body.add_code, { open: false, referred_by: 'Lena' });

  const old = makeUser({ name: 'Olly Old', createdAt: '2020-01-01 10:00:00' });
  assert.strictEqual(referrals.addCodeState(old.id).open, false);
  const payer = makeUser({ name: 'Pam Payer' });
  db.prepare("INSERT INTO usage_log (id, user_id, action, detail) VALUES ('ul_later', ?, 'doc_paid', 'Stripe checkout cs_later')").run(payer.id);
  assert.strictEqual(referrals.addCodeState(payer.id).open, false);
  // Never offered where attach() would refuse.
  assert.strictEqual(referrals.attach({ userId: payer.id, code, source: 'claim' }).ok, false);
  assert.strictEqual(referrals.attach({ userId: old.id, code, source: 'claim' }).ok, false);
});

test('HTTP: public affiliate application makes an account with no free BoQ and signs them in', async () => {
  const r = await call('POST', '/api/public/affiliates/apply', { fullName: 'Pat Promoter', email: 'pat@promoter.test', password: 'password123', website: 'https://pat.test', audience: 'builders on TikTok', how_promote: 'videos', terms: true });
  assert.strictEqual(r.status, 201);
  assert.ok(r.body.token);
  assert.strictEqual(r.body.status, 'pending');
  const u = db.prepare("SELECT * FROM users WHERE email = 'pat@promoter.test'").get();
  assert.strictEqual(u.force_password_change, 0);
  assert.strictEqual(require('./boqCredits').getBoqBalance(u.id).total, 0);
  assert.strictEqual(referrals.affiliateRow(u.id).status, 'pending');
  const dup = await call('POST', '/api/public/affiliates/apply', { fullName: 'Pat', email: 'pat@promoter.test', password: 'password123', terms: true });
  assert.strictEqual(dup.status, 409);

  const adminUser = makeUser({ role: 'admin', email: 'boss@aiqs.test' });
  const adminTok = generateToken(adminUser);
  const ov = await call('GET', '/api/referrals/admin', null, adminTok);
  assert.strictEqual(ov.status, 200);
  assert.ok(ov.body.affiliates.some((a) => a.user_id === u.id && a.status === 'pending'));
  const ok = await call('POST', '/api/referrals/admin/affiliates/' + u.id, { decision: 'approve' }, adminTok);
  assert.strictEqual(ok.body.status, 'approved');
  const set = await call('PUT', '/api/referrals/admin/settings', { ref_jobs_pack5: 2, bogus: 9 }, adminTok);
  assert.strictEqual(set.body.saved.ref_jobs_pack5, 2);
  assert.strictEqual(referrals.setting('ref_jobs_pack5'), 2);
  db.prepare("DELETE FROM app_settings WHERE key = 'ref_jobs_pack5'").run();
});

test('website enquiry: the ref travels to the account the office makes', async () => {
  require('./enquiryRoutes'); // makes the website system user
  const ref = makeUser({ name: 'Wendy Web' });
  const code = referrals.codeFor(ref.id);
  const subId = 'sub-ref-' + Date.now();
  db.prepare(`INSERT INTO drawing_submissions (id, user_id, submission_id, project_type, message, file_count, file_names, contact_name, contact_email, source, referral_code)
    VALUES (?, '__website_enquiries__', ?, 'Extension', 'A rear extension please', 1, '[]', 'Eddie Enquirer', 'eddie@enquiry.test', 'website', ?)`).run(subId, subId, code);
  const adminUser = makeUser({ role: 'admin', email: 'office@aiqs.test' });
  const adminTok = generateToken(adminUser);
  // The office sees who sent it before anything is linked.
  const inboxRow = async () => (await call('GET', '/api/submissions/admin/all', null, adminTok)).body.submissions.find((x) => x.id === subId);
  let seen = await inboxRow();
  assert.deepStrictEqual(seen.referral, { code, kind: 'customer', name: 'Wendy Web', email: ref.email, linked: false, already_customer: false });
  const r = await call('POST', '/api/submissions/admin/' + subId + '/create-project', {}, adminTok);
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.strictEqual(r.body.account_created, true);
  const eddie = db.prepare("SELECT id FROM users WHERE email = 'eddie@enquiry.test'").get();
  const row = db.prepare('SELECT * FROM referrals WHERE referred_id = ?').get(eddie.id);
  assert.strictEqual(row.referrer_id, ref.id);
  assert.strictEqual(row.source, 'website');
  seen = await inboxRow();
  assert.strictEqual(seen.referral.linked, true);
  assert.strictEqual(seen.referral.name, 'Wendy Web');
});

test('office email: says who referred a job, and what not to charge', () => {
  const { referralLines } = require('./enquiryMail');
  const ref = makeUser({ name: 'Rita Referrer', email: 'rita@ref.test' });
  const code = referrals.codeFor(ref.id);
  const fresh = referrals.referralForJob({ code, email: 'new@builder.test' });
  assert.strictEqual(fresh.kind, 'customer');
  assert.strictEqual(fresh.linked, false);
  const lines = referralLines(fresh, { source: 'website', email: 'new@builder.test' }).join(' ');
  assert.match(lines, /REFERRAL: sent by Rita Referrer \(customer\), code /);
  assert.match(lines, /do not charge for this job/);
  assert.match(lines, /Create portal account & job/);

  // Typed codes that credit no one.
  assert.strictEqual(referrals.referralForJob({ code: 'NOPE999', email: 'x@y.test' }).kind, 'unknown');
  assert.match(referralLines(referrals.referralForJob({ code: 'NOPE999' }), {}).join(' '), /not a code we know/);
  assert.strictEqual(referrals.referralForJob({ code, email: 'Rita+site@ref.test' }).kind, 'own_code');
  assert.strictEqual(referrals.referralForJob({ code: '', email: 'x@y.test' }), null);
  assert.strictEqual(referrals.referralForJob({}), null);

  // Someone who has paid before: the code will not link.
  const payer = makeUser({ name: 'Paid Before', email: 'paid@before.test' });
  db.prepare("INSERT INTO usage_log (id, user_id, action, detail) VALUES ('ul_office', ?, 'doc_paid', 'Stripe checkout cs_office')").run(payer.id);
  const paid = referrals.referralForJob({ code, email: 'paid@before.test' });
  assert.strictEqual(paid.already_customer, true);
  assert.match(referralLines(paid, { email: 'paid@before.test' }).join(' '), /has paid us before/);

  // A portal account already linked: found by the account, with no code.
  const friend = makeUser({ name: 'Frank Friend' });
  assert.strictEqual(referrals.attach({ userId: friend.id, code, source: 'register' }).ok, true);
  const linked = referrals.referralForJob({ userId: friend.id });
  assert.strictEqual(linked.linked, true);
  assert.strictEqual(linked.code, code);
  assert.match(referralLines(linked, { source: 'portal' }).join(' '), /Their account is linked, so Rita Referrer earns/);
  assert.strictEqual(referrals.referralForJob({ userId: makeUser().id }), null);
});

test('Stripe webhook: a pack checkout counts for the referrer, a refund voids it', async () => {
  const ref = makeUser();
  const friend = makeUser({ email: 'buyer@stripe.test' });
  referrals.attach({ userId: friend.id, code: referrals.codeFor(ref.id), source: 'register' });
  const post = (event) => fetch(BASE + '/api/stripe/webhook', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(event) });
  await post({ type: 'checkout.session.completed', data: { object: { id: 'cs_test_ref1', mode: 'payment', payment_status: 'paid', amount_total: 98000, currency: 'gbp', client_reference_id: friend.id, customer_email: 'buyer@stripe.test', payment_intent: 'pi_test_ref1' } } });
  assert.strictEqual(user(friend.id).free_credits, 20);
  const [rw] = rewardsOf(ref.id);
  assert.strictEqual(rw.jobs, 4);
  assert.strictEqual(rw.status, 'held');
  await post({ type: 'charge.refunded', data: { object: { id: 'ch_1', payment_intent: 'pi_test_ref1', amount: 98000, amount_refunded: 98000, refunded: true } } });
  assert.strictEqual(rewardsOf(ref.id)[0].status, 'void');
});

test('App Store: a paid pack counts, a sandbox one does not', () => {
  const apple = require('./appleIap');
  const ref = makeUser();
  const friend = makeUser();
  referrals.attach({ userId: friend.id, code: referrals.codeFor(ref.id), source: 'app' });
  const p = { id: 'uk.co.theaiqs.portal.boq5', kind: 'credits', credits: 5, name: '5 BOQ credits' };
  apple.grantCredits({ transactionId: 'sbx1', originalTransactionId: 'sbx1', environment: 'Sandbox', price: 349000, currency: 'GBP', purchaseDate: Date.now() }, friend, p, 'test');
  assert.strictEqual(rewardsOf(ref.id).length, 0);
  apple.grantCredits({ transactionId: 'prod1', originalTransactionId: 'prod1', environment: 'Production', price: 349000, currency: 'GBP', purchaseDate: Date.now() }, friend, p, 'test');
  const [rw] = rewardsOf(ref.id);
  assert.strictEqual(rw.jobs, 1);
  apple.refundCredits({ transactionId: 'prod1', revocationDate: Date.now() });
  assert.strictEqual(rewardsOf(ref.id)[0].status, 'void');
});

test('account call: the sidebar sees where each account stands with the affiliate programme', async () => {
  const cust = makeUser({ name: 'Sid Sidebar' });
  const tok = generateToken(cust);
  let me = await call('GET', '/api/auth/me', null, tok);
  assert.deepStrictEqual(me.body.affiliate, { status: 'none', pct: 20 });

  const applied = await call('POST', '/api/referrals/affiliate/apply', { website: '', audience: 'Builders', how_promote: 'Word of mouth', terms: true }, tok);
  assert.strictEqual(applied.status, 200);
  me = await call('GET', '/api/auth/me', null, tok);
  assert.strictEqual(me.body.affiliate.status, 'pending');
  assert.strictEqual(me.body.affiliate.earnedPence, undefined);

  referrals.review(cust.id, 'approve', 'admin');
  referrals.setCommission(cust.id, 25);
  me = await call('GET', '/api/auth/me', null, tok);
  assert.deepStrictEqual(me.body.affiliate, { status: 'approved', pct: 25, earnedPence: 0 });
  db.prepare("INSERT INTO referral_rewards (id, referral_id, referrer_id, type, amount_pence, status, created_at) VALUES ('rw_side_1', 'rf_side_1', ?, 'cash', 1250, 'held', CURRENT_TIMESTAMP)").run(cust.id);
  me = await call('GET', '/api/auth/me', null, tok);
  assert.strictEqual(me.body.affiliate.earnedPence, 1250);

  referrals.review(cust.id, 'reject', 'admin');
  me = await call('GET', '/api/auth/me', null, tok);
  assert.strictEqual(me.body.affiliate.status, 'rejected');

  // Staff accounts are not offered the programme.
  const admin = makeUser({ name: 'Ada Admin', role: 'admin' });
  me = await call('GET', '/api/auth/me', null, generateToken(admin));
  assert.strictEqual(me.body.affiliate, null);
});
