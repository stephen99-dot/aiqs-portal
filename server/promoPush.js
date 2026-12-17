// ═══════════════════════════════════════════════════════════════════════════════
// NEWS AND OFFERS BY PUSH — server/promoPush.js
//
// Apple (App Review Guideline 4.5.4) allows push notifications for promotions
// only to people who have explicitly said yes in the app, with a way in the
// app to say no again. So promotional pushes are separate from job alerts:
//
//   • the app asks once, on the dashboard ("Tips and offers on your phone?"),
//     and the menu has a switch (src/components/PromoPush.js). The answer is
//     kept here per account, with when and where it was given;
//   • Admin → Announcements → Push notifications writes one notification and
//     sends it to every phone of every account that said yes — nobody else.
//     A test to the admin's own phones comes first.
//
// Job alerts (pushNotifications.js) are not affected by any of this. On
// Android, news goes to its own "News and offers" channel, which the user can
// also mute in the phone's settings.
//
//   GET  /api/push/promo                  { consent: true | false | null }
//   PUT  /api/push/promo                  { consent: bool, source: 'card'|'menu' }
//   GET  /api/admin/push/promo            reach, set-up and the sends so far
//   POST /api/admin/push/promo/test       { title, body, path } → admin's phones
//   POST /api/admin/push/promo/send       { title, body, path, expected } → everyone who said yes
// ═══════════════════════════════════════════════════════════════════════════════

const express = require('express');
const crypto = require('crypto');
const db = require('./database');
const { authMiddleware, adminMiddleware } = require('./auth');
const push = require('./pushNotifications');

const LIMITS = { title: 60, body: 180, path: 200 };
// Two sends this close together are almost certainly a double press.
const MIN_GAP_HOURS = 12;

db.exec(`
  CREATE TABLE IF NOT EXISTS promo_push_consent (
    user_id TEXT PRIMARY KEY,
    consent INTEGER NOT NULL,
    source TEXT,
    answered_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS promo_push_sends (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    path TEXT,
    created_by TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    finished_at DATETIME,
    status TEXT NOT NULL DEFAULT 'sending',
    accounts INTEGER DEFAULT 0,
    devices INTEGER DEFAULT 0,
    sent INTEGER DEFAULT 0,
    dropped INTEGER DEFAULT 0,
    failed INTEGER DEFAULT 0
  );
`);

// Swappable so tests can send without Apple or Google.
let sender = push.sendToUser;
function setSenderForTests(fn) { sender = fn || push.sendToUser; }

function consentOf(userId) {
  const r = db.prepare('SELECT consent FROM promo_push_consent WHERE user_id = ?').get(userId);
  return r ? !!r.consent : null;
}

function setConsent(userId, consent, source) {
  db.prepare(`INSERT INTO promo_push_consent (user_id, consent, source) VALUES (?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET consent = excluded.consent, source = excluded.source, answered_at = CURRENT_TIMESTAMP`)
    .run(userId, consent ? 1 : 0, source === 'menu' ? 'menu' : 'card');
  return consentOf(userId);
}

// Clean the admin's notification → { value } or { error }.
function validate(input = {}) {
  const v = {
    title: String(input.title || '').trim(),
    body: String(input.body || '').trim(),
    path: String(input.path || '').trim() || '/dashboard',
  };
  if (!v.title) return { error: 'Give the notification a title.' };
  if (!v.body) return { error: 'Write the message.' };
  for (const [k, max] of Object.entries(LIMITS)) {
    if (v[k].length > max) return { error: `Keep the ${k === 'path' ? 'page' : k} under ${max} characters, or the phone cuts it off.` };
  }
  if (!/^\/(?!\/)\S*$/.test(v.path)) return { error: 'A tap opens a page in the app: give one starting with /, like /affiliates.' };
  return { value: v };
}

// Who a send would reach right now.
function audience() {
  const row = db.prepare(`
    SELECT COUNT(DISTINCT d.user_id) AS accounts, COUNT(*) AS devices,
      SUM(CASE WHEN d.platform = 'android' THEN 1 ELSE 0 END) AS android
    FROM push_devices d JOIN promo_push_consent c ON c.user_id = d.user_id AND c.consent = 1`).get();
  const answers = db.prepare(`SELECT
      SUM(CASE WHEN consent = 1 THEN 1 ELSE 0 END) AS yes,
      SUM(CASE WHEN consent = 0 THEN 1 ELSE 0 END) AS no
    FROM promo_push_consent`).get();
  const appAccounts = db.prepare('SELECT COUNT(DISTINCT user_id) AS n FROM push_devices').get().n;
  const notAsked = db.prepare(`SELECT COUNT(DISTINCT d.user_id) AS n FROM push_devices d
    WHERE NOT EXISTS (SELECT 1 FROM promo_push_consent c WHERE c.user_id = d.user_id)`).get().n;
  return {
    accounts: row.accounts || 0,
    devices: row.devices || 0,
    iphone: (row.devices || 0) - (row.android || 0),
    android: row.android || 0,
    said_yes: answers.yes || 0,
    said_no: answers.no || 0,
    app_accounts: appAccounts,
    not_asked: notAsked,
  };
}

function setup() {
  const ios = push.readConfig();
  const android = push.readFcmConfig();
  return { iphone: ios.configured, android: android.configured };
}

const history = () => db.prepare('SELECT * FROM promo_push_sends ORDER BY created_at DESC LIMIT 20').all();

// Send one notification to every phone of every account that said yes.
// Returns at once with the send's id; the phones are worked through after.
function startSend(input, adminId) {
  const r = validate(input);
  if (r.error) return r;
  const last = db.prepare("SELECT created_at FROM promo_push_sends ORDER BY created_at DESC LIMIT 1").get();
  if (last) {
    const age = Date.now() - Date.parse(String(last.created_at).replace(' ', 'T') + 'Z');
    if (age < MIN_GAP_HOURS * 3600000) return { error: 'too_soon' };
  }
  if (db.prepare("SELECT 1 FROM promo_push_sends WHERE status = 'sending'").get()) return { error: 'busy' };
  const users = db.prepare(`SELECT DISTINCT d.user_id FROM push_devices d
    JOIN promo_push_consent c ON c.user_id = d.user_id AND c.consent = 1`).all().map((x) => x.user_id);
  if (!users.length) return { error: 'nobody' };
  if (input.expected != null && Number(input.expected) !== users.length) return { error: 'changed', accounts: users.length };
  const id = crypto.randomUUID();
  const v = r.value;
  db.prepare('INSERT INTO promo_push_sends (id, title, body, path, created_by, accounts) VALUES (?, ?, ?, ?, ?, ?)')
    .run(id, v.title, v.body, v.path, adminId || null, users.length);
  const done = (async () => {
    const tally = { devices: 0, sent: 0, dropped: 0, failed: 0 };
    for (const userId of users) {
      // Someone may have said no while the send was going out.
      if (consentOf(userId) !== true) continue;
      const out = await sender(userId, { title: v.title, body: v.body, path: v.path, channel: 'news' });
      tally.devices += out.devices || 0;
      tally.sent += out.sent || 0;
      tally.dropped += out.dropped || 0;
      tally.failed += out.failed || 0;
      db.prepare('UPDATE promo_push_sends SET devices = ?, sent = ?, dropped = ?, failed = ? WHERE id = ?')
        .run(tally.devices, tally.sent, tally.dropped, tally.failed, id);
    }
    db.prepare("UPDATE promo_push_sends SET status = 'sent', finished_at = CURRENT_TIMESTAMP WHERE id = ?").run(id);
  })().catch((e) => {
    console.error('[PromoPush] send failed:', e.message);
    db.prepare("UPDATE promo_push_sends SET status = 'failed', finished_at = CURRENT_TIMESTAMP WHERE id = ?").run(id);
  });
  return { id, accounts: users.length, done };
}

// ── Routes ───────────────────────────────────────────────────────────────────
const router = express.Router();
const guard = [authMiddleware, adminMiddleware];
const ERRORS = {
  too_soon: [429, `A notification went out less than ${MIN_GAP_HOURS} hours ago. Wait before sending another.`],
  busy: [409, 'A notification is still going out. Wait for it to finish.'],
  nobody: [400, 'Nobody has said yes to news and offers in the app yet, so there is no one to send to.'],
  changed: [409, 'The number of people who said yes has changed since the page loaded. Check the new number and send again.'],
};

router.get('/push/promo', authMiddleware, (req, res) => {
  res.json({ consent: consentOf(req.user.id) });
});

router.put('/push/promo', authMiddleware, (req, res) => {
  const b = req.body || {};
  if (typeof b.consent !== 'boolean') return res.status(400).json({ error: 'consent must be true or false' });
  res.json({ consent: setConsent(req.user.id, b.consent, b.source) });
});

router.get('/admin/push/promo', ...guard, (req, res) => {
  try { res.json({ audience: audience(), setup: setup(), sends: history(), limits: LIMITS, min_gap_hours: MIN_GAP_HOURS }); } catch (e) {
    console.error('[PromoPush] overview failed:', e.message);
    res.status(500).json({ error: 'Could not load push notifications' });
  }
});

router.post('/admin/push/promo/test', ...guard, async (req, res) => {
  const r = validate(req.body || {});
  if (r.error) return res.status(400).json({ error: r.error });
  const out = await sender(req.user.id, { ...r.value, channel: 'news' });
  let message;
  if (!out.configured) message = 'Push is not set up on the server yet (' + (out.reasons || []).join('; ') + ').';
  else if (out.sent) message = 'Sent to your ' + out.sent + ' phone' + (out.sent === 1 ? '' : 's') + '. It should arrive within a few seconds.';
  else if (!out.devices) message = 'No phone is registered for your account. Sign in to the app on your phone and allow notifications.';
  else message = 'It did not go through: ' + ((out.reasons || []).join(', ') || 'unknown reason') + '.';
  res.json({ ok: out.sent > 0, message });
});

router.post('/admin/push/promo/send', ...guard, (req, res) => {
  const r = startSend(req.body || {}, req.user.id);
  if (r.error) {
    const [code, text] = ERRORS[r.error] || [400, r.error];
    return res.status(code).json({ error: text, accounts: r.accounts });
  }
  res.json({ ok: true, id: r.id, accounts: r.accounts });
});

module.exports = { router, consentOf, setConsent, validate, audience, startSend, setSenderForTests, MIN_GAP_HOURS };
