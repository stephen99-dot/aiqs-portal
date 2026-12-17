// ═══════════════════════════════════════════════════════════════════════════════
// ANNOUNCEMENTS — server/announcements.js
//
// Popups the admin writes in Admin → Announcements and switches on and off,
// with no code change: a title, a short message, an optional big highlight
// ("Earn 20%") and one button that opens a portal page or a website.
//
// A customer sees each live announcement on the dashboard until they close it
// (the button or "Not now"), at most MAX_SHOWS times, on whichever device —
// it is recorded against the account, not the browser. Admins never get one
// (they preview it from the admin tab). Accounts younger than the
// announcement's min_account_days are skipped, so nobody is greeted by a promo
// on their first day.
//
//   GET  /api/announcements/next?placement=web|app   the one to show now, or null
//   POST /api/announcements/:id/seen    { placement }   it was put on screen
//   POST /api/announcements/:id/close   { outcome: clicked|dismissed }
//
//   GET    /api/admin/announcements                 list with numbers
//   POST   /api/admin/announcements                 create (always as a draft)
//   PUT    /api/admin/announcements/:id             edit the words and rules
//   POST   /api/admin/announcements/:id/live        { live: true|false }
//   DELETE /api/admin/announcements/:id             only if nobody has seen it
// ═══════════════════════════════════════════════════════════════════════════════

const express = require('express');
const crypto = require('crypto');
const db = require('./database');
const { authMiddleware, adminMiddleware } = require('./auth');
require('./referrals'); // makes the affiliates table the audience rule reads

const MAX_SHOWS = 3;
const AUDIENCES = {
  all: 'Every customer',
  not_affiliates: 'Customers who have not applied to be affiliates',
};
const PLACEMENTS = { both: 'Website and app', web: 'Website only', app: 'App only' };
const LIMITS = { title: 90, body: 400, highlight: 24, button_label: 30, button_link: 300 };

db.exec(`
  CREATE TABLE IF NOT EXISTS announcements (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    body TEXT NOT NULL DEFAULT '',
    highlight TEXT,
    button_label TEXT,
    button_link TEXT,
    audience TEXT NOT NULL DEFAULT 'all',
    placement TEXT NOT NULL DEFAULT 'both',
    min_account_days INTEGER NOT NULL DEFAULT 1,
    ends_at DATETIME,
    active INTEGER NOT NULL DEFAULT 0,
    went_live_at DATETIME,
    created_by TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS announcement_views (
    announcement_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    placement TEXT,
    shows INTEGER NOT NULL DEFAULT 0,
    first_shown_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    last_shown_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    closed_at DATETIME,
    outcome TEXT,
    PRIMARY KEY (announcement_id, user_id)
  );
`);

// ── The first one: the affiliate programme, as a draft ──────────────────────
// Added once (remembered in app_settings, so deleting it does not bring it
// back). It stays off until the admin switches it on.
const SEED_KEY = 'announcements_seeded_affiliates_2026_12';
function seed() {
  try {
    if (db.prepare('SELECT 1 FROM app_settings WHERE key = ?').get(SEED_KEY)) return;
    db.prepare(`INSERT INTO announcements (id, title, body, highlight, button_label, button_link, audience, placement, min_account_days, active)
      VALUES (?, ?, ?, ?, ?, ?, 'not_affiliates', 'both', 1, 0)`).run(
      'affiliates-2026-12',
      'Get paid for every builder you send us',
      'Become an AI QS affiliate and earn 20% of what each builder you send pays us for their first 12 months, paid straight to your bank. They get their first Bill of Quantities free.',
      'Earn 20%',
      'See how it works',
      '/affiliates',
    );
    db.prepare('INSERT INTO app_settings (key, value) VALUES (?, ?)').run(SEED_KEY, new Date().toISOString());
  } catch (e) {
    console.error('[Announcements] seed failed:', e.message);
  }
}
seed();

// ── Rules ────────────────────────────────────────────────────────────────────

// A button link is a portal page ("/affiliates") or a full https:// address.
function validLink(link) {
  if (!link) return true;
  if (/^\/(?!\/)[^\s]*$/.test(link)) return true;
  try { const u = new URL(link); return u.protocol === 'https:' && !/\s/.test(link); } catch (e) { return false; }
}

// Clean an admin's input → { value } or { error }.
function validate(input = {}) {
  const s = (k) => String(input[k] == null ? '' : input[k]).trim();
  const v = {
    title: s('title'),
    body: s('body'),
    highlight: s('highlight') || null,
    button_label: s('button_label') || null,
    button_link: s('button_link') || null,
    audience: s('audience') || 'all',
    placement: s('placement') || 'both',
    min_account_days: input.min_account_days === '' || input.min_account_days == null ? 1 : Number(input.min_account_days),
    ends_at: s('ends_at') || null,
  };
  if (!v.title) return { error: 'Give it a title.' };
  for (const [k, max] of Object.entries(LIMITS)) {
    if (v[k] && v[k].length > max) return { error: `Keep the ${k.replace('_', ' ')} under ${max} characters.` };
  }
  if (!AUDIENCES[v.audience]) return { error: 'Choose who sees it.' };
  if (!PLACEMENTS[v.placement]) return { error: 'Choose where it shows.' };
  if (!Number.isInteger(v.min_account_days) || v.min_account_days < 0 || v.min_account_days > 365) return { error: 'Account age must be a whole number of days, 0 to 365.' };
  if (v.button_link && !v.button_label) return { error: 'Give the button some text, or clear the link.' };
  if (v.button_label && !v.button_link) return { error: 'Give the button a link: a portal page like /affiliates, or an https:// address.' };
  if (!validLink(v.button_link)) return { error: 'The link must be a portal page starting with / (like /affiliates) or an https:// address.' };
  if (v.ends_at) {
    const d = new Date(v.ends_at.length === 10 ? v.ends_at + 'T23:59:59Z' : v.ends_at);
    if (isNaN(d)) return { error: 'That end date is not a date.' };
    v.ends_at = d.toISOString();
  }
  return { value: v };
}

const isAffiliateApplicant = (userId) => !!db.prepare('SELECT 1 FROM affiliates WHERE user_id = ?').get(userId);

// SQLite's CURRENT_TIMESTAMP ("2026-12-17 10:00:00", UTC) or an ISO string → ms.
const ms = (raw) => {
  if (!raw) return NaN;
  const t = String(raw);
  return Date.parse(t.includes('T') ? t : t.replace(' ', 'T') + 'Z');
};

// Should this user be shown this announcement here, now?
function eligible(user, a, placement, now = Date.now()) {
  if (!user || !a || !a.active) return false;
  if (user.role === 'admin') return false;
  if (a.placement !== 'both' && a.placement !== placement) return false;
  if (a.ends_at && ms(a.ends_at) <= now) return false;
  const created = ms(user.created_at);
  if (a.min_account_days > 0 && (isNaN(created) || now - created < a.min_account_days * 86400000)) return false;
  if (a.audience === 'not_affiliates' && isAffiliateApplicant(user.id)) return false;
  const view = db.prepare('SELECT shows, closed_at FROM announcement_views WHERE announcement_id = ? AND user_id = ?').get(a.id, user.id);
  if (view && (view.closed_at || view.shows >= MAX_SHOWS)) return false;
  return true;
}

// What the customer's screen needs (no rules, no numbers).
const publicShape = (a) => ({
  id: a.id, title: a.title, body: a.body, highlight: a.highlight,
  button_label: a.button_label, button_link: a.button_link,
});

function nextFor(userId, placement, now = Date.now()) {
  const user = db.prepare('SELECT id, role, created_at FROM users WHERE id = ?').get(userId);
  if (!user) return null;
  const live = db.prepare('SELECT * FROM announcements WHERE active = 1 ORDER BY went_live_at, created_at').all();
  const a = live.find((x) => eligible(user, x, placement, now));
  return a ? publicShape(a) : null;
}

function markSeen(id, userId, placement) {
  db.prepare(`INSERT INTO announcement_views (announcement_id, user_id, placement, shows) VALUES (?, ?, ?, 1)
    ON CONFLICT(announcement_id, user_id) DO UPDATE SET shows = shows + 1, last_shown_at = CURRENT_TIMESTAMP, placement = excluded.placement`)
    .run(id, userId, placement === 'app' ? 'app' : 'web');
}

function close(id, userId, outcome) {
  db.prepare(`INSERT INTO announcement_views (announcement_id, user_id, shows, closed_at, outcome) VALUES (?, ?, 1, CURRENT_TIMESTAMP, ?)
    ON CONFLICT(announcement_id, user_id) DO UPDATE SET closed_at = COALESCE(closed_at, CURRENT_TIMESTAMP), outcome = COALESCE(outcome, excluded.outcome)`)
    .run(id, userId, outcome);
}

// How many customers would see it now (ignoring web/app, which depends on
// where they sign in next).
function reachNow(a, now = Date.now()) {
  const cutoff = new Date(now - (a.min_account_days || 0) * 86400000).toISOString().replace('T', ' ').slice(0, 19);
  return db.prepare(`
    SELECT COUNT(*) AS n FROM users u
    WHERE u.role != 'admin'
      AND (? = 0 OR u.created_at <= ?)
      AND (? != 'not_affiliates' OR NOT EXISTS (SELECT 1 FROM affiliates f WHERE f.user_id = u.id))
      AND NOT EXISTS (SELECT 1 FROM announcement_views v WHERE v.announcement_id = ? AND v.user_id = u.id AND (v.closed_at IS NOT NULL OR v.shows >= ?))
  `).get(a.min_account_days || 0, cutoff, a.audience, a.id, MAX_SHOWS).n;
}

function adminList(now = Date.now()) {
  const rows = db.prepare('SELECT * FROM announcements ORDER BY created_at DESC').all();
  return rows.map((a) => {
    const s = db.prepare(`SELECT COUNT(*) AS seen,
        SUM(CASE WHEN outcome = 'clicked' THEN 1 ELSE 0 END) AS clicked,
        SUM(CASE WHEN outcome = 'dismissed' THEN 1 ELSE 0 END) AS dismissed,
        SUM(CASE WHEN placement = 'app' THEN 1 ELSE 0 END) AS in_app
      FROM announcement_views WHERE announcement_id = ?`).get(a.id);
    const ended = !!(a.ends_at && ms(a.ends_at) <= now);
    return {
      ...a,
      active: !!a.active,
      state: a.active ? (ended ? 'ended' : 'live') : 'off',
      stats: { seen: s.seen || 0, clicked: s.clicked || 0, dismissed: s.dismissed || 0, in_app: s.in_app || 0 },
      reach: a.active && !ended ? reachNow(a, now) : null,
      would_reach: reachNow(a, now),
    };
  });
}

function create(input, adminId) {
  const r = validate(input);
  if (r.error) return r;
  const id = crypto.randomUUID();
  const v = r.value;
  db.prepare(`INSERT INTO announcements (id, title, body, highlight, button_label, button_link, audience, placement, min_account_days, ends_at, active, created_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`)
    .run(id, v.title, v.body, v.highlight, v.button_label, v.button_link, v.audience, v.placement, v.min_account_days, v.ends_at, adminId || null);
  return { id };
}

function update(id, input) {
  if (!db.prepare('SELECT 1 FROM announcements WHERE id = ?').get(id)) return { error: 'not_found' };
  const r = validate(input);
  if (r.error) return r;
  const v = r.value;
  db.prepare(`UPDATE announcements SET title = ?, body = ?, highlight = ?, button_label = ?, button_link = ?, audience = ?, placement = ?,
      min_account_days = ?, ends_at = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`)
    .run(v.title, v.body, v.highlight, v.button_label, v.button_link, v.audience, v.placement, v.min_account_days, v.ends_at, id);
  return { id };
}

function setLive(id, live) {
  const a = db.prepare('SELECT * FROM announcements WHERE id = ?').get(id);
  if (!a) return { error: 'not_found' };
  db.prepare(`UPDATE announcements SET active = ?, went_live_at = CASE WHEN ? = 1 AND went_live_at IS NULL THEN CURRENT_TIMESTAMP ELSE went_live_at END,
      updated_at = CURRENT_TIMESTAMP WHERE id = ?`).run(live ? 1 : 0, live ? 1 : 0, id);
  return { id, active: !!live };
}

function remove(id) {
  if (!db.prepare('SELECT 1 FROM announcements WHERE id = ?').get(id)) return { error: 'not_found' };
  if (db.prepare('SELECT 1 FROM announcement_views WHERE announcement_id = ?').get(id)) return { error: 'seen' };
  db.prepare('DELETE FROM announcements WHERE id = ?').run(id);
  return { id };
}

// ── Routes ───────────────────────────────────────────────────────────────────
const router = express.Router();
const guard = [authMiddleware, adminMiddleware];
const placementOf = (req) => (String((req.query && req.query.placement) || (req.body && req.body.placement) || '') === 'app' ? 'app' : 'web');
const ERRORS = {
  not_found: [404, 'That announcement no longer exists.'],
  seen: [409, 'Customers have already seen this one, so it is kept for its numbers. Switch it off instead.'],
};
function reply(res, r) {
  if (r && r.error) {
    const [code, text] = ERRORS[r.error] || [400, r.error];
    return res.status(code).json({ error: text });
  }
  return res.json({ ok: true, ...r });
}

router.get('/announcements/next', authMiddleware, (req, res) => {
  try { res.json({ announcement: nextFor(req.user.id, placementOf(req)) }); } catch (e) {
    console.error('[Announcements] next failed:', e.message);
    res.json({ announcement: null });
  }
});

router.post('/announcements/:id/seen', authMiddleware, (req, res) => {
  try {
    if (!db.prepare('SELECT 1 FROM announcements WHERE id = ?').get(req.params.id)) return res.status(404).json({ error: 'Not found' });
    markSeen(req.params.id, req.user.id, placementOf(req));
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: 'Could not save' }); }
});

router.post('/announcements/:id/close', authMiddleware, (req, res) => {
  try {
    const outcome = String((req.body && req.body.outcome) || '');
    if (!['clicked', 'dismissed'].includes(outcome)) return res.status(400).json({ error: 'outcome must be clicked or dismissed' });
    if (!db.prepare('SELECT 1 FROM announcements WHERE id = ?').get(req.params.id)) return res.status(404).json({ error: 'Not found' });
    close(req.params.id, req.user.id, outcome);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: 'Could not save' }); }
});

router.get('/admin/announcements', ...guard, (req, res) => {
  try { res.json({ announcements: adminList(), audiences: AUDIENCES, placements: PLACEMENTS, limits: LIMITS, max_shows: MAX_SHOWS }); } catch (e) {
    console.error('[Announcements] list failed:', e.message);
    res.status(500).json({ error: 'Could not load the announcements' });
  }
});
router.post('/admin/announcements', ...guard, (req, res) => reply(res, create(req.body || {}, req.user.id)));
router.put('/admin/announcements/:id', ...guard, (req, res) => reply(res, update(req.params.id, req.body || {})));
router.post('/admin/announcements/:id/live', ...guard, (req, res) => reply(res, setLive(req.params.id, !!(req.body && req.body.live))));
router.delete('/admin/announcements/:id', ...guard, (req, res) => reply(res, remove(req.params.id)));

module.exports = {
  router,
  // for tests and other modules
  validate, validLink, eligible, nextFor, markSeen, close, adminList, create, update, setLive, remove, reachNow,
  MAX_SHOWS, AUDIENCES, PLACEMENTS,
};
