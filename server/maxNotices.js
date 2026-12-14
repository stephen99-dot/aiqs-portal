// ═══════════════════════════════════════════════════════════════════════════════
// MAX subscription notices — server/maxNotices.js
//
// To the admin (ADMIN_EMAIL), by email:
//   started    someone subscribed on the website (App Store starts are emailed
//              by appleIap.js already)
//   cancelled  they turned renewal off: MAX stays on until the date given
//   resumed    they turned it back on before it ended
//   ended      MAX came off without a cancellation first: a payment that never
//              went through, a refund, or a cancellation made in Stripe
//   payment failed / payment recovered
//
// To the customer, when a MAX payment fails: up to three reminders — at once,
// after 3 days, and a last one after 7 — until the payment goes through or the
// plan ends. MAX stays on meanwhile (Stripe keeps a past_due subscription live
// while it retries). Stripe: a button to Manage billing to update the card, and
// the invoice's own pay page. Apple bills App Store subscriptions itself, so
// those reminders say where to update the payment method on the iPhone.
// When it is sorted they get a short thank-you; if the plan ends unpaid they
// are told it is off and how to restart it.
//
// State: max_payment_issues (database.js). A sweep twice a day sends the
// follow-ups (start(), called from index.js). Never throws into a webhook.
// ═══════════════════════════════════════════════════════════════════════════════

const db = require('./database');
const plans = require('./maxPlans');

const DAY = 24 * 60 * 60 * 1000;
// When each reminder is due, counted from the failed payment.
const REMINDER_AFTER_DAYS = [0, 3, 7];

function portalUrl() {
  return String(process.env.PORTAL_URL || 'https://aiqs-portal.onrender.com').replace(/\/+$/, '');
}
function adminAddress() { return require('./creditNotifications').ADMIN_EMAIL; }
function userById(id) { try { return db.prepare('SELECT * FROM users WHERE id = ?').get(id) || null; } catch (e) { return null; } }

function longDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return isNaN(d) ? '' : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/London' });
}
function firstName(user) {
  const n = String((user && user.full_name) || '').trim().split(/\s+/)[0];
  return n || 'there';
}
function who(user, email) {
  if (!user) return email || 'someone';
  return (user.full_name || user.email) + (user.company ? ' (' + user.company + ')' : '');
}
function money(minor, currency) {
  const n = Number(minor);
  if (!Number.isFinite(n) || n <= 0) return null;
  try { return new Intl.NumberFormat('en-GB', { style: 'currency', currency: String(currency || 'gbp').toUpperCase() }).format(n / 100); } catch (e) { return null; }
}
function planText(sub) {
  const plan = sub && plans.PLANS[sub.plan];
  if (!plan) return 'MAX';
  if (sub.billed_by === 'apple') return plan.name + (sub.interval === 'year' ? ', yearly' : ', monthly') + ', billed by Apple';
  if (sub.billed_by === 'google') return plan.name + (sub.interval === 'year' ? ', yearly' : ', monthly') + ', billed by Google Play';
  return plan.name + (sub.interval === 'year' ? ` — £${plan.yearly_gbp} a year` : ` — £${plan.monthly_gbp} a month`);
}
function userPlan(user) {
  if (!user) return null;
  return { plan: user.max_plan, interval: user.max_plan_interval, billed_by: plans.billedBy(user) || 'stripe' };
}
function countLine() {
  const c = plans.subscriberCounts();
  const total = (c.max || 0) + (c.max_visualiser || 0);
  return `You now have ${total} paying MAX subscriber${total === 1 ? '' : 's'} (${c.max || 0} MAX, ${c.max_visualiser || 0} MAX + Visualiser${c.trialing ? ', ' + c.trialing + ' on a free trial' : ''}${c.cancelling ? ', ' + c.cancelling + ' cancelling' : ''}).`;
}
const tag = (o) => (o && o.sandbox ? ' [sandbox]' : '');

function mail(opts) {
  try {
    const mailer = require('./mailer');
    return Promise.resolve(mailer.sendMail({ platform: true, ...opts })).catch((e) => console.error('[MAX notices] email failed:', e.message));
  } catch (e) {
    console.error('[MAX notices] email failed:', e.message);
    return Promise.resolve();
  }
}
function mailAdmin(type, subject, paragraphs, extra = {}) {
  const to = adminAddress();
  if (!to) return Promise.resolve();
  return mail({ type, to, subject, heading: subject, paragraphs: paragraphs.filter(Boolean), ...extra });
}

// ── To the admin ─────────────────────────────────────────────────────────────

// sub: { plan, interval, status, trial_ends_at, renews_at, billed_by? }
function started({ user, email, sub, source = 'website', noAccount = false, sandbox = false }) {
  if (!sub || !plans.PLANS[sub.plan]) return Promise.resolve();
  const trial = sub.status === 'trialing';
  const name = who(user, email);
  return mailAdmin('max_admin_started', `New MAX subscriber: ${name}${tag({ sandbox })}`, [
    `${name} subscribed to ${planText(sub)}${source === 'app' ? ' in the iPhone app' : ' on the website'}.`,
    trial ? `Free trial until ${longDate(sub.trial_ends_at || sub.renews_at)} — the first payment is taken then.` : (sub.renews_at ? `Next payment: ${longDate(sub.renews_at)}.` : ''),
    user ? `Account email: ${user.email}` : `Email: ${email}`,
    noAccount ? 'They have no AI QS account with that email yet. They have been emailed a link to create one; MAX switches on when they do.' : '',
    countLine(),
  ], { ctaText: 'Open the admin MAX tab', ctaUrl: portalUrl() + '/admin' });
}

function cancelled({ user, endsAt, source = 'website', sandbox = false }) {
  if (!user) return Promise.resolve();
  const sub = userPlan(user);
  return mailAdmin('max_admin_cancelled', `MAX cancelled: ${who(user)}${tag({ sandbox })}`, [
    `${who(user)} cancelled ${planText(sub)}${source === 'app' ? ' (in their iPhone settings)' : source === 'google' ? ' (in Google Play)' : ''}.`,
    endsAt ? `MAX stays on until ${longDate(endsAt)}, then comes off. Nothing more is taken.` : 'Nothing more will be taken.',
    `Account email: ${user.email}`,
    'If they turn it back on before then, you will get another email.',
    countLine(),
  ]);
}

function resumed({ user, sandbox = false }) {
  if (!user) return Promise.resolve();
  return mailAdmin('max_admin_resumed', `MAX back on: ${who(user)}${tag({ sandbox })}`, [
    `${who(user)} turned ${planText(userPlan(user))} back on, so it renews as normal.`,
    `Account email: ${user.email}`,
  ]);
}

// why: 'payment' | 'refund' | 'cancelled' | a Stripe status
function ended({ user, why, sandbox = false }) {
  if (!user) return Promise.resolve();
  const reason = why === 'payment' || why === 'unpaid' || why === 'incomplete_expired'
    ? 'the payment never went through'
    : why === 'refund' ? 'the subscription was refunded' : 'the subscription was cancelled';
  return mailAdmin('max_admin_ended', `MAX ended: ${who(user)}${tag({ sandbox })}`, [
    `${who(user)} no longer has MAX: ${reason}.`,
    `Account email: ${user.email}`,
    countLine(),
  ]);
}

// ── Failed payments ──────────────────────────────────────────────────────────

function openIssues(userId) {
  return db.prepare('SELECT * FROM max_payment_issues WHERE user_id = ? AND resolved_at IS NULL ORDER BY failed_at').all(userId);
}

function reminderEmail(user, issue, n) {
  const last = n >= REMINDER_AFTER_DAYS.length;
  const apple = issue.provider === 'apple';
  const google = issue.provider === 'google';
  const store = apple || google;
  const what = issue.amount_text ? `the ${issue.amount_text} payment for AI QS MAX` : 'the payment for your AI QS MAX subscription';
  const subject = n === 1
    ? (apple ? 'Apple couldn\'t renew your AI QS MAX subscription' : google ? 'Google Play couldn\'t renew your AI QS MAX subscription' : 'Your AI QS MAX payment didn\'t go through')
    : last ? 'Last reminder: your AI QS MAX payment is still outstanding' : 'Reminder: your AI QS MAX payment is still outstanding';
  const heading = n === 1 ? 'We couldn\'t take your MAX payment' : last ? 'Your MAX payment is still outstanding' : 'A reminder about your MAX payment';
  const fix = apple
    ? 'Apple bills this subscription. On your iPhone go to Settings → your name → Payment & Shipping and update your payment method. Apple will try again by itself.'
    : google
      ? 'Google Play bills this subscription. In the Play Store app tap your profile picture → Payments & subscriptions → Payment methods and update it. Google will try again by itself.'
      : 'Update your card from Manage billing on your plan page and the payment is taken automatically. It takes a minute.';
  const paragraphs = [
    `Hi ${firstName(user)},`,
    n === 1
      ? `${apple ? 'Apple' : google ? 'Google Play' : 'Your bank'} declined ${what} on ${longDate(issue.failed_at)}. It is usually an expired card or a new card number.`
      : `${what.charAt(0).toUpperCase() + what.slice(1)} from ${longDate(issue.failed_at)} still hasn't gone through.`,
    last
      ? 'MAX is still on for now, but if the payment can\'t be taken it will be switched off. Your estimates, contracts and rates stay saved either way.'
      : 'MAX stays on while it is retried, so you can keep working.',
    fix,
    !store && issue.pay_url ? { button: true, label: 'Or pay this invoice now', url: issue.pay_url } : null,
    'If you meant to stop MAX, you can cancel from the same page and nothing more is taken. Any questions, just reply to this email.',
  ].filter(Boolean);
  return {
    type: 'max_payment_reminder_' + n, to: user.email, subject, heading, paragraphs,
    ...(store ? {} : { ctaText: 'Update my card', ctaUrl: portalUrl() + '/upgrade' }),
  };
}

function sendReminder(issue, now) {
  const user = userById(issue.user_id);
  if (!user || !user.email) return Promise.resolve(false);
  const n = (issue.reminders_sent || 0) + 1;
  db.prepare('UPDATE max_payment_issues SET reminders_sent = ?, last_reminder_at = ? WHERE id = ?').run(n, new Date(now).toISOString(), issue.id);
  return mail(reminderEmail(user, { ...issue, reminders_sent: n }, n)).then(() => true);
}

// A MAX payment failed. Stripe sends this on every retry of the same invoice:
// only the first one for an invoice emails anybody; the sweep does the rest.
// { user, provider: 'stripe'|'apple'|'google', key, subscriptionId, amountMinor, currency, payUrl, sandbox, now }
function paymentFailed({ user, provider = 'stripe', key, subscriptionId, amountMinor, currency, payUrl, sandbox = false, now = Date.now() }) {
  if (!user || !key) return Promise.resolve({ state: 'skipped' });
  const id = provider + ':' + key;
  const existing = db.prepare('SELECT * FROM max_payment_issues WHERE id = ?').get(id);
  if (existing) {
    if (payUrl && !existing.pay_url) db.prepare('UPDATE max_payment_issues SET pay_url = ? WHERE id = ?').run(payUrl, id);
    return Promise.resolve({ state: 'known' });
  }
  const amountText = money(amountMinor, currency);
  db.prepare('INSERT INTO max_payment_issues (id, user_id, provider, subscription_id, amount_text, pay_url, failed_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(id, user.id, provider, subscriptionId || null, amountText, payUrl || null, new Date(now).toISOString());
  const issue = db.prepare('SELECT * FROM max_payment_issues WHERE id = ?').get(id);
  const jobs = [mailAdmin('max_admin_payment_failed', `MAX payment failed: ${who(user)}${amountText ? ' (' + amountText + ')' : ''}${tag({ sandbox })}`, [
    `${provider === 'apple' ? 'Apple' : provider === 'google' ? 'Google Play' : 'Stripe'} could not take ${who(user)}'s ${planText(userPlan(user))} payment${amountText ? ' of ' + amountText : ''}.`,
    sandbox ? 'Sandbox purchase: the customer is not emailed.' : `They have been emailed to update their payment method, and will be reminded again after ${REMINDER_AFTER_DAYS[1]} and ${REMINDER_AFTER_DAYS[2]} days unless it goes through. MAX stays on meanwhile.`,
    `Account email: ${user.email}`,
    provider === 'apple' ? 'Apple retries the payment itself.' : provider === 'google' ? 'Google Play retries the payment itself.' : 'Stripe retries the card on its own schedule (Settings → Billing → Revenue recovery).',
  ])];
  if (!sandbox) jobs.push(sendReminder(issue, now));
  return Promise.all(jobs).then(() => ({ state: 'reminded', id }));
}

// The payment went through (a renewal paid, or Apple recovered the billing).
function paymentRecovered({ user, sandbox = false, now = Date.now() }) {
  if (!user) return Promise.resolve({ state: 'none' });
  const open = openIssues(user.id);
  if (!open.length) return Promise.resolve({ state: 'none' });
  db.prepare("UPDATE max_payment_issues SET resolved_at = ?, resolution = 'paid' WHERE user_id = ? AND resolved_at IS NULL").run(new Date(now).toISOString(), user.id);
  const jobs = [mailAdmin('max_admin_payment_recovered', `MAX payment recovered: ${who(user)}${tag({ sandbox })}`, [
    `${who(user)}'s MAX payment has now gone through. The reminders have stopped.`,
    `Account email: ${user.email}`,
  ])];
  if (!sandbox && open.some((i) => i.reminders_sent > 0)) {
    jobs.push(mail({
      type: 'max_payment_sorted', to: user.email,
      subject: 'Thanks — your AI QS MAX payment went through',
      heading: 'All sorted',
      paragraphs: [`Hi ${firstName(user)},`, 'Your MAX payment has gone through, so there is nothing more to do. Thanks for sorting it.'],
    }));
  }
  return Promise.all(jobs).then(() => ({ state: 'recovered' }));
}

// The plan has come off. Open payment issues close; if one was open, the
// customer is told MAX is off and how to restart it.
function planEnded({ user, sandbox = false, now = Date.now() }) {
  if (!user) return Promise.resolve({ state: 'none' });
  const open = openIssues(user.id);
  if (!open.length) return Promise.resolve({ state: 'none' });
  db.prepare("UPDATE max_payment_issues SET resolved_at = ?, resolution = 'ended' WHERE user_id = ? AND resolved_at IS NULL").run(new Date(now).toISOString(), user.id);
  if (sandbox) return Promise.resolve({ state: 'closed' });
  return mail(switchedOffEmail(user, open)).then(() => ({ state: 'ended_told' }));
}

// Stripe ended the plan for non-payment but no failure was ever recorded
// (the webhook missed it): close it off under the invoice, so this happens
// once, and tell the customer MAX is off and how to restart it.
function endedUnpaid({ user, key, subscriptionId, amountMinor, currency, sandbox = false, now = Date.now() }) {
  if (!user || !key) return Promise.resolve({ state: 'skipped' });
  const id = 'stripe:' + key;
  if (db.prepare('SELECT 1 FROM max_payment_issues WHERE id = ?').get(id)) return Promise.resolve({ state: 'known' });
  const at = new Date(now).toISOString();
  db.prepare("INSERT INTO max_payment_issues (id, user_id, provider, subscription_id, amount_text, failed_at, resolved_at, resolution) VALUES (?, ?, 'stripe', ?, ?, ?, ?, 'ended')")
    .run(id, user.id, subscriptionId || null, money(amountMinor, currency), at, at);
  if (sandbox) return Promise.resolve({ state: 'closed' });
  return Promise.all([
    mailAdmin('max_admin_ended', `MAX ended unpaid: ${who(user)}`, [
      `Stripe ended ${who(user)}'s MAX after the payment kept failing. They have been emailed that MAX is off, with a button to restart it.`,
      `Account email: ${user.email}`,
      countLine(),
    ]),
    mail(switchedOffEmail(user, [])),
  ]).then(() => ({ state: 'ended_told' }));
}

function switchedOffEmail(user, issues) {
  const apple = issues.some((i) => i.provider === 'apple');
  const google = issues.some((i) => i.provider === 'google');
  return {
    type: 'max_payment_ended', to: user.email,
    subject: 'AI QS MAX has been switched off',
    heading: 'MAX has been switched off',
    paragraphs: [
      `Hi ${firstName(user)},`,
      'We couldn\'t take the payment for your MAX subscription, so it has now ended and nothing more will be taken.',
      'Your estimates, contracts, rates and jobs are all still saved. Restart MAX whenever you like and everything is there.',
      apple ? 'To restart it, subscribe again in the AI QS app on your iPhone.' : google ? 'To restart it, subscribe again in the AI QS app on your Android phone.' : null,
    ].filter(Boolean),
    ...(apple || google ? {} : { ctaText: 'Restart MAX', ctaUrl: portalUrl() + '/upgrade' }),
  };
}

// ── The sweep: follow-up reminders ───────────────────────────────────────────
async function runReminders(now = Date.now()) {
  let sent = 0;
  let rows = [];
  try { rows = db.prepare('SELECT * FROM max_payment_issues WHERE resolved_at IS NULL AND reminders_sent > 0 AND reminders_sent < ?').all(REMINDER_AFTER_DAYS.length); } catch (e) { return { sent: 0 }; }
  for (const issue of rows) {
    const user = userById(issue.user_id);
    // Nothing to chase if the plan has gone or moved to another subscription,
    // or the account is back in good standing without us hearing about it.
    if (!user || !plans.isSubscribed(user) || (issue.subscription_id && user.max_subscription_id && user.max_subscription_id !== issue.subscription_id)) {
      db.prepare("UPDATE max_payment_issues SET resolved_at = ?, resolution = 'ended' WHERE id = ?").run(new Date(now).toISOString(), issue.id);
      continue;
    }
    if (user.max_plan_status === 'active' || user.max_plan_status === 'trialing') {
      db.prepare("UPDATE max_payment_issues SET resolved_at = ?, resolution = 'paid' WHERE id = ?").run(new Date(now).toISOString(), issue.id);
      continue;
    }
    const dueAt = Date.parse(issue.failed_at) + REMINDER_AFTER_DAYS[issue.reminders_sent] * DAY;
    if (now < dueAt) continue;
    await sendReminder(issue, now);
    sent += 1;
  }
  return { sent };
}

function start() {
  const boot = setTimeout(() => runReminders().catch(() => {}), 60 * 1000);
  if (boot.unref) boot.unref();
  const timer = setInterval(() => runReminders().catch(() => {}), 12 * 60 * 60 * 1000);
  if (timer.unref) timer.unref();
}

module.exports = {
  started, cancelled, resumed, ended,
  paymentFailed, paymentRecovered, planEnded, endedUnpaid, runReminders, start,
  REMINDER_AFTER_DAYS,
  _internals: { reminderEmail, money, planText },
};
