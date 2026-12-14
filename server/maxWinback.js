// ═══════════════════════════════════════════════════════════════════════════════
// Come back on MAX — server/maxWinback.js
//
// A one-off email inviting back the people whose old AI QS plan (Professional,
// Premium or the honoured £299 a month: the prices in stripe-webhook.js
// PRICE_TO_PLAN) Stripe cancelled because the payment kept failing.
//
// Who gets it is worked out from Stripe each time it runs, never written down
// here:
//   - a subscription on one of those old prices, cancelled by Stripe for
//     non-payment (cancellation_details.reason 'payment_failed') before the
//     campaign date, so later cancellations are not swept in;
//   - one email per address, ever (max_winback), however many Stripe
//     customers the address has;
//   - nobody already on MAX, nobody with any live Stripe subscription, and
//     never the admin's own address. Those are recorded as skipped, so they
//     are not reconsidered later.
// The admin gets one summary of who was invited. It runs a couple of minutes
// after boot until the campaign closes; a rerun sends nothing new.
// MAX_WINBACK=off on Render stops it.
// ═══════════════════════════════════════════════════════════════════════════════

const db = require('./database');
const plans = require('./maxPlans');

// Cancellations from before this date are invited…
const CANCELLED_BEFORE = Date.parse('2026-12-15T00:00:00Z');
// …and nothing is sent after this one, however late it is deployed.
const CAMPAIGN_ENDS = Date.parse('2027-01-31T00:00:00Z');
const LIVE = ['active', 'trialing', 'past_due', 'unpaid'];

function portalUrl() {
  return String(process.env.PORTAL_URL || 'https://aiqs-portal.onrender.com').replace(/\/+$/, '');
}
function adminAddress() { return String(require('./creditNotifications').ADMIN_EMAIL || '').trim().toLowerCase(); }

function legacyPlan(sub) {
  const table = require('./stripe-webhook').PRICE_TO_PLAN || {};
  const item = sub && sub.items && sub.items.data && sub.items.data[0];
  const price = item && item.price;
  if (!price || !table[price.id]) return null;
  const key = table[price.id].plan;
  return { key, name: key.charAt(0).toUpperCase() + key.slice(1), amount: price.unit_amount, currency: price.currency };
}
function pounds(minor, currency) {
  const n = Number(minor);
  if (!Number.isFinite(n) || n <= 0) return null;
  const digits = n % 100 ? 2 : 0;
  try { return new Intl.NumberFormat('en-GB', { style: 'currency', currency: String(currency || 'gbp').toUpperCase(), minimumFractionDigits: digits, maximumFractionDigits: digits }).format(n / 100); } catch (e) { return null; }
}
function monthYear(sec) {
  return new Date(sec * 1000).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'Europe/London' });
}
function firstName(user, customerName) {
  const raw = String((user && user.full_name) || customerName || '').trim().split(/\s+/)[0];
  return raw ? raw.charAt(0).toUpperCase() + raw.slice(1) : 'there';
}

// The UK merchants are only named to UK customers.
function ukCustomer(person) {
  const c = String((person.user && person.user.country) || person.country || 'GB').toUpperCase();
  return c === 'GB' || c === 'UK';
}

function decided(email) {
  try { return !!db.prepare('SELECT 1 FROM max_winback WHERE email = ?').get(email); } catch (e) { return true; }
}
function record(person, status, reason, now) {
  db.prepare('INSERT OR IGNORE INTO max_winback (email, status, reason, customer_ids, subscription_ids, at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(person.email, status, reason || null, [...person.customers].join(','), person.subs.map((s) => s.id).join(','), new Date(now).toISOString());
}

// Every subscription Stripe ended for non-payment on an old AI QS price.
async function lapsedLegacy(stripe) {
  const found = [];
  let after = null;
  for (let page = 0; page < 50; page += 1) {
    const res = await stripe.subscriptions.list({ status: 'canceled', limit: 100, ...(after ? { starting_after: after } : {}) });
    const data = (res && res.data) || [];
    for (const sub of data) {
      if (!legacyPlan(sub)) continue;
      if (!sub.cancellation_details || sub.cancellation_details.reason !== 'payment_failed') continue;
      if (!sub.canceled_at || sub.canceled_at * 1000 >= CANCELLED_BEFORE) continue;
      found.push(sub);
    }
    if (!res || !res.has_more || !data.length) break;
    after = data[data.length - 1].id;
  }
  return found;
}

// Is this address paying for anything on Stripe right now (any customer)?
async function liveOnStripe(stripe, addresses) {
  for (const email of addresses) {
    const customers = await stripe.customers.list({ email, limit: 100 });
    for (const c of (customers && customers.data) || []) {
      const subs = await stripe.subscriptions.list({ customer: c.id, status: 'all', limit: 100 });
      if (((subs && subs.data) || []).some((s) => LIVE.includes(s.status))) return true;
    }
  }
  return false;
}

function inviteEmail(person) {
  const max = plans.PLANS.max;
  const vis = plans.PLANS.max_visualiser;
  const last = person.subs[0];
  const old = legacyPlan(last);
  const oldPrice = old && pounds(old.amount, old.currency);
  const trial = plans.trialDays();
  return {
    type: 'max_winback', to: person.email,
    subject: `AI QS is now MAX, from £${max.monthly_gbp} a month`,
    heading: 'Come back to AI QS on MAX',
    paragraphs: [
      `Hi ${firstName(person.user, person.customerName)},`,
      `Your AI QS ${old ? old.name + ' ' : ''}plan ended in ${monthYear(last.canceled_at)} when the card payment didn't go through, and nothing has been taken since.`,
      `A lot has changed. AI QS is now MAX: an AI estimator that prices your jobs from your own rates, for £${max.monthly_gbp} a month${oldPrice ? ` instead of the ${oldPrice} you were paying` : ''}.`,
      '✓ Describe the job, measure the rooms or scan them with LiDAR on an iPhone Pro, and MAX prices it from your rates.',
      ukCustomer(person)
        ? '✓ Materials priced at today\'s Wickes, Screwfix, Toolstation and B&Q prices.'
        : '✓ Materials priced at today\'s merchant prices.',
      '✓ Send the quote, then the contract, and your client signs it online.',
      `✓ MAX + Visualiser (£${vis.monthly_gbp} a month) also paints the finished room onto your photo, so the client sees it before you start.`,
      trial > 0 ? `Start with ${trial} days free. Cancel before then and nothing is taken.` : null,
      person.user
        ? 'Your account is still there with everything you saved. Sign in with this email address and choose MAX.'
        : 'Sign up with this email address and choose MAX.',
      'Any questions, just reply to this email.',
    ].filter(Boolean),
    ctaText: 'Come back on MAX',
    ctaUrl: portalUrl() + '/upgrade?plan=max',
  };
}

async function run({ stripeSecret = process.env.STRIPE_SECRET_KEY, now = Date.now() } = {}) {
  const out = { invited: [], skipped: [] };
  if (!stripeSecret || now >= CAMPAIGN_ENDS || String(process.env.MAX_WINBACK || '').toLowerCase() === 'off') return out;
  const stripe = require('stripe')(stripeSecret);

  // Group by email address, newest cancellation first.
  const people = new Map();
  for (const sub of await lapsedLegacy(stripe)) {
    let customer = null;
    try { customer = await stripe.customers.retrieve(sub.customer); } catch (e) { customer = null; }
    if (!customer || customer.deleted || !customer.email) continue;
    const email = String(customer.email).trim().toLowerCase();
    if (!people.has(email)) people.set(email, { email, addresses: new Set(), customers: new Set(), subs: [], customerName: customer.name || '', country: (customer.address && customer.address.country) || '' });
    const p = people.get(email);
    p.addresses.add(String(customer.email).trim());
    p.addresses.add(email);
    p.customers.add(customer.id);
    p.subs.push(sub);
  }

  const admin = adminAddress();
  const mailer = require('./mailer');
  for (const person of people.values()) {
    if (decided(person.email)) continue;
    person.subs.sort((a, b) => b.canceled_at - a.canceled_at);
    person.user = db.prepare('SELECT * FROM users WHERE lower(email) = ?').get(person.email) || null;
    let reason = null;
    if (admin && person.email === admin) reason = 'the admin address';
    else if (person.user && plans.isSubscribed(person.user)) reason = 'already on MAX';
    else if (await liveOnStripe(stripe, person.addresses)) reason = 'has a live Stripe subscription';
    if (reason) {
      record(person, 'skipped', reason, now);
      out.skipped.push({ email: person.email, reason });
      continue;
    }
    let result = null;
    try { result = await mailer.sendMail({ platform: true, ...inviteEmail(person) }); } catch (e) { result = { ok: false, error: e.message }; }
    if (!result || !result.ok) {
      // Not recorded, so the next boot tries again.
      console.error(`[MAX win-back] email to ${person.email} not sent: ${(result && (result.reason || result.error)) || 'unknown'}`);
      continue;
    }
    record(person, 'sent', null, now);
    const old = legacyPlan(person.subs[0]);
    out.invited.push({ email: person.email, name: (person.user && person.user.full_name) || person.customerName || '', plan: old ? old.name : '', endedAt: person.subs[0].canceled_at });
    console.log(`[MAX win-back] invited ${person.email} back on MAX`);
  }

  if (out.invited.length && admin) {
    const lines = out.invited.map((p) => `${p.name ? p.name + ' — ' : ''}${p.email} (${p.plan || 'old'} plan, ended ${monthYear(p.endedAt)})`);
    try {
      await mailer.sendMail({
        platform: true, type: 'max_admin_winback', to: admin,
        subject: `Come back on MAX: ${out.invited.length} invited`,
        heading: 'Come back on MAX: sent',
        paragraphs: [
          `These ${out.invited.length === 1 ? 'person' : out.invited.length + ' people'} lost an old AI QS plan when Stripe gave up on the payment, and have now been invited back on MAX, with a button to the plans page:`,
          ...lines,
          out.skipped.length ? `Left out: ${out.skipped.map((s) => `${s.email} (${s.reason})`).join('; ')}.` : null,
          'Each address only ever gets this once.',
        ].filter(Boolean),
      });
    } catch (e) { console.error('[MAX win-back] admin summary failed:', e.message); }
  }
  return out;
}

function start() {
  if (Date.now() >= CAMPAIGN_ENDS) return;
  const t = setTimeout(() => run().catch((e) => console.error('[MAX win-back] failed:', e.message)), 2 * 60 * 1000);
  if (t.unref) t.unref();
}

module.exports = { run, start, CANCELLED_BEFORE, CAMPAIGN_ENDS, _internals: { inviteEmail, legacyPlan } };
