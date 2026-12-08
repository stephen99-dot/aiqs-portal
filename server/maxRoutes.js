// ═══════════════════════════════════════════════════════════════════════════════
// MAX — server/maxRoutes.js   (mounted at /api/max)
//
//   GET  /api/max/status            is MAX on for me, the small-job limits, voice, my allowance
//   POST /api/max/chat              { message, messages?, context? }        → SSE
//   POST /api/max/confirm           { token, approve, edits? }              → SSE
//   GET  /api/max/suggestions       ?path=                                  → JSON
//   GET  /api/max/search?q=         find anything the builder has stored
//   GET  /api/max/activity          what MAX did and what the builder approved
//
//   GET  /api/max/settings          admin: rollout mode, thresholds, allowance, usage
//   PUT  /api/max/settings          admin: change them live — no redeploy
//   PUT  /api/max/users/:id/access  admin: { enabled } early access for one client
//   PUT  /api/max/users/:id/visualiser  admin: { enabled } complimentary Visualiser for one client
//
// Both SSE POSTs stream the events described in maxEngine.js, one JSON object
// per `data:` line, and end after the `done` event (a `memories` event may
// follow it). The tools call this same server back over loopback with the
// builder's own credentials, so the request's Authorization header is
// forwarded as-is. Every route runs behind authMiddleware and every query is
// scoped to req.user.id; everything but /status needs MAX switched on for the
// account (maxRollout.js).
// ═══════════════════════════════════════════════════════════════════════════════

const express = require('express');
const db = require('./database');
const { authMiddleware } = require('./auth');
const rollout = require('./maxRollout');
const settings = require('./maxSettings');
const engine = require('./maxEngine');

const router = express.Router();
router.use(authMiddleware);

// ── Fair use ──────────────────────────────────────────────────────────────────
// One usage_log row per model round (action 'max'), so a turn that prices a job
// and reports back counts twice. The daily cap is admin-set (maxSettings) and
// visible to the builder on /status. Admins bypass. The guard never blocks on
// its own failure — a broken limiter must not take out the feature.
function usedToday(userId) {
  try {
    return db.prepare("SELECT COUNT(*) AS c FROM usage_log WHERE user_id = ? AND action = 'max' AND created_at >= datetime('now', '-1 day')").get(userId).c;
  } catch (e) { return 0; }
}
// Finished-room renders this calendar month, and what is left of the allowance.
function rendersThisMonth(userId) {
  try {
    return db.prepare("SELECT COUNT(*) AS c FROM usage_log WHERE user_id = ? AND action = 'render' AND strftime('%Y-%m', created_at) = strftime('%Y-%m', 'now')").get(userId).c;
  } catch (e) { return 0; }
}
// `enabled` is the Visualiser entitlement (maxPlans.js): the MAX + Visualiser
// package, a per-account grant, or an admin. Without it the allowance is
// academic — the render route refuses before counting anything.
function renderAllowance(user) {
  const monthly = settings.rendersPerMonth();
  const used = rendersThisMonth(user.id);
  const admin = user.role === 'admin';
  let enabled = admin;
  try { enabled = require('./maxPlans').entitlements(user).visualiser; } catch (e) { enabled = admin; }
  return { enabled, monthly, used, remaining: admin ? null : Math.max(0, monthly - used), unlimited: admin, configured: (() => { try { return require('./imageRender').isConfigured(); } catch (e) { return false; } })() };
}
function fairUse(req, res, next) {
  try {
    if (!req.user || req.user.role === 'admin') return next();
    const cap = settings.dailyTurns();
    if (usedToday(req.user.id) >= cap) {
      return res.status(429).json({
        error: "You've reached today's MAX allowance (" + cap + ' in 24 hours). It frees up again tomorrow — if you need more for genuine day-to-day work, contact support and we\'ll raise it.',
        code: 'FAIR_USE_DAILY',
      });
    }
    next();
  } catch (err) {
    console.warn('[max] fair-use check failed open:', err.message);
    next();
  }
}

// Admin only. A non-admin sees 404, not a hint.
function requireAdmin(req, res, next) {
  if (req.user && req.user.role === 'admin') return next();
  return res.status(404).json({ error: 'Not found' });
}

// Where the tools reach the app. The request arrived on this very server, so
// its local port is the one to call back on; an env override covers a proxy
// that terminates TLS on another port.
function loopbackBase(req) {
  if (process.env.MAX_LOOPBACK_URL) return process.env.MAX_LOOPBACK_URL;
  const port = (req.socket && req.socket.localPort) || process.env.PORT || 3001;
  return 'http://127.0.0.1:' + port;
}

function forwardedHeaders(req) {
  const h = {};
  if (req.headers.authorization) h.Authorization = req.headers.authorization;
  else if (req.headers.cookie) h.Cookie = req.headers.cookie;
  if (req.headers['x-estimator-key']) h['x-estimator-key'] = req.headers['x-estimator-key'];
  return h;
}

// Who is asking, for the audit trail.
function auditInfo(req) {
  return { ip: req.ip || null, userAgent: String(req.headers['user-agent'] || '').slice(0, 300) };
}

function cleanContext(b) {
  const c = b.context && typeof b.context === 'object' ? b.context : {};
  return {
    path: String(c.path || '').slice(0, 300),
    threadId: c.threadId ? String(c.threadId).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 60) : undefined,
    voice: c.voice === true,
  };
}

function openStream(res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  if (typeof res.flushHeaders === 'function') res.flushHeaders();
  const heartbeat = setInterval(() => { if (!res.writableEnded) res.write(': ping\n\n'); }, 15000);
  const emit = (evt) => {
    if (res.writableEnded) return;
    res.write('data: ' + JSON.stringify(evt) + '\n\n');
  };
  const close = () => { clearInterval(heartbeat); if (!res.writableEnded) res.end(); };
  return { emit, close };
}

// ── Status: open to every signed-in user (it says whether MAX is on) ─────────
router.get('/status', (req, res) => {
  const enabled = rollout.isEnabledFor(req.user);
  const lim = settings.limits();
  let stt = false;
  try { stt = require('./stt').isConfigured(); } catch (e) { stt = false; }
  const cap = settings.dailyTurns();
  const used = enabled && req.user.role !== 'admin' ? usedToday(req.user.id) : 0;
  let plan = null;
  try { plan = require('./maxPlans').entitlements(req.user); } catch (e) { plan = null; }
  res.json({
    enabled,
    reason: enabled ? null : 'MAX is part of the AI QS MAX package.',
    limits: { notice_gbp: lim.notice_gbp, limit_gbp: lim.limit_gbp },
    voice: { stt: enabled && stt },
    allowance: { daily_turns: cap, used_today: used, remaining_today: req.user.role === 'admin' ? null : Math.max(0, cap - used) },
    renders: enabled ? renderAllowance(req.user) : null,
    plan,
    ai_configured: !!process.env.ANTHROPIC_API_KEY,
  });
});

// ── Admin: who MAX is on for, the thresholds, the allowance ──────────────────
function adminSnapshot() {
  const snap = settings.snapshot();
  let usage = { turns_24h: 0, turns_30d: 0, cost_30d_usd: 0, estimates_30d: 0, over_limit_30d: 0, early_access: 0 };
  try {
    usage.turns_24h = db.prepare("SELECT COUNT(*) AS c FROM usage_log WHERE action IN ('max', 'max_takeoff') AND created_at >= datetime('now', '-1 day')").get().c;
    usage.turns_30d = db.prepare("SELECT COUNT(*) AS c FROM usage_log WHERE action IN ('max', 'max_takeoff') AND created_at >= datetime('now', '-30 days')").get().c;
    usage.cost_30d_usd = Math.round((db.prepare("SELECT COALESCE(SUM(cost_estimate), 0) AS s FROM usage_log WHERE action IN ('max', 'max_takeoff', 'dictation_stt') AND created_at >= datetime('now', '-30 days')").get().s) * 100) / 100;
    usage.estimates_30d = db.prepare("SELECT COUNT(*) AS c FROM quotes WHERE source = 'max' AND created_at >= datetime('now', '-30 days')").get().c;
    usage.over_limit_30d = db.prepare("SELECT COUNT(*) AS c FROM activity_log WHERE event_type = 'max_over_limit' AND created_at >= datetime('now', '-30 days')").get().c;
    usage.early_access = db.prepare("SELECT COUNT(*) AS c FROM users WHERE feature_overrides LIKE '%\"max\":true%'").get().c;
  } catch (e) { /* counters only */ }
  let stt = null;
  try { stt = require('./stt').provider(); } catch (e) { stt = null; }
  let renders = false;
  try { renders = require('./imageRender').isConfigured(); } catch (e) { renders = false; }
  try { usage.renders_30d = db.prepare("SELECT COUNT(*) AS c FROM usage_log WHERE action = 'render' AND created_at >= datetime('now', '-30 days')").get().c; } catch (e) { usage.renders_30d = 0; }
  // The packages: who pays for what, and whether Stripe is wired up for them.
  let plansOut = null;
  try {
    const P = require('./maxPlans');
    plansOut = {
      subscribers: P.subscriberCounts(),
      catalogue: P.catalogue().map((p) => ({ key: p.key, name: p.name, monthly_gbp: p.monthly_gbp, yearly_gbp: p.yearly_gbp })),
      stripe: !!process.env.STRIPE_SECRET_KEY,
      links: P.linksConfigured(),
      price_ids: Object.keys(P.configuredPriceIds()).length,
    };
  } catch (e) { plansOut = null; }
  return { rollout: rollout.mode(), rollout_source: rollout.storedMode() ? 'setting' : 'env', env_default: rollout.envMode(), ...snap, usage, plans: plansOut, voice: { stt: !!stt, provider: stt, ai_configured: !!process.env.ANTHROPIC_API_KEY, renders } };
}

router.get('/settings', requireAdmin, (req, res) => {
  try { res.json(adminSnapshot()); } catch (err) { res.status(500).json({ error: 'Could not load MAX settings.' }); }
});

router.put('/settings', requireAdmin, (req, res) => {
  try {
    const b = req.body || {};
    const changes = [];
    if (b.rollout !== undefined) {
      const wanted = String(b.rollout || '').trim().toLowerCase();
      if (!rollout.MODES.includes(wanted)) return res.status(400).json({ error: 'rollout must be "admin" or "all".' });
      const before = rollout.mode();
      rollout.setMode(wanted, req.user.id);
      if (before !== wanted) changes.push('rollout ' + before + ' → ' + wanted);
    }
    const numeric = {};
    for (const k of ['notice_gbp', 'limit_gbp', 'daily_turns', 'renders_per_month']) {
      if (b[k] !== undefined && b[k] !== null && b[k] !== '') {
        if (!Number.isFinite(Number(b[k]))) return res.status(400).json({ error: k + ' must be a number.' });
        numeric[k] = Number(b[k]);
      }
    }
    if (numeric.notice_gbp !== undefined && numeric.limit_gbp !== undefined && numeric.notice_gbp > numeric.limit_gbp) {
      return res.status(400).json({ error: 'The notice level cannot be above the limit.' });
    }
    if (Object.keys(numeric).length) {
      const before = settings.snapshot();
      settings.update(numeric, req.user.id);
      const after = settings.snapshot();
      for (const k of Object.keys(numeric)) if (before[k] !== after[k]) changes.push(k + ' ' + before[k] + ' → ' + after[k]);
    }
    if (changes.length) {
      try {
        require('./activityRoutes').logActivity({ event_type: 'max_settings', title: 'MAX settings changed', detail: changes.join('; '), user_id: req.user.id, user_name: req.user.full_name, user_email: req.user.email });
      } catch (e) { /* audit only */ }
    }
    res.json({ ...adminSnapshot(), changes });
  } catch (err) {
    console.error('[max] settings change failed:', err);
    res.status(500).json({ error: err.message || 'Could not save MAX settings.' });
  }
});

router.put('/users/:id/access', requireAdmin, (req, res) => {
  try {
    const enabled = req.body && (req.body.enabled === true || req.body.enabled === 'true');
    const out = rollout.setUserAccess(req.params.id, enabled, req.user.id);
    if (!out) return res.status(404).json({ error: 'User not found' });
    const u = db.prepare('SELECT id, email, full_name FROM users WHERE id = ?').get(req.params.id);
    try {
      require('./activityRoutes').logActivity({ event_type: 'max_access', title: (u.full_name || u.email) + (enabled ? ' — MAX early access on' : ' — MAX early access off'), user_id: u.id, user_name: u.full_name, user_email: u.email });
    } catch (e) { /* audit only */ }
    res.json({ id: req.params.id, maxAccess: enabled, maxEnabled: rollout.isEnabledFor(db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id)) });
  } catch (err) {
    console.error('[max] access change failed:', err);
    res.status(500).json({ error: 'Could not change MAX access.' });
  }
});

// A complimentary Visualiser for one account — on top of whatever plan it
// has, or none. The demo account for App Review needs this, for instance.
router.put('/users/:id/visualiser', requireAdmin, (req, res) => {
  try {
    const P = require('./maxPlans');
    const enabled = req.body && (req.body.enabled === true || req.body.enabled === 'true');
    const out = P.setVisualiserGrant(req.params.id, enabled);
    if (!out) return res.status(404).json({ error: 'User not found' });
    const u = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id);
    try {
      require('./activityRoutes').logActivity({ event_type: 'visualiser_grant', title: (u.full_name || u.email) + (enabled ? ' — Visualiser switched on (complimentary)' : ' — complimentary Visualiser turned off'), user_id: u.id, user_name: u.full_name, user_email: u.email });
    } catch (e) { /* audit only */ }
    res.json({ id: req.params.id, visualiserGrant: enabled, visualiserEnabled: P.entitlements(u).visualiser });
  } catch (err) {
    console.error('[max] visualiser change failed:', err);
    res.status(500).json({ error: 'Could not change the Visualiser.' });
  }
});

// ── Everything below needs MAX on for the account ────────────────────────────
router.use(rollout.requireMax);

// No model key on the server: say so plainly instead of streaming a generic failure.
function requireAi(req, res, next) {
  if (process.env.ANTHROPIC_API_KEY) return next();
  return res.status(503).json({ error: "MAX isn't connected to the AI service on this server yet (ANTHROPIC_API_KEY is not set).", code: 'AI_NOT_CONFIGURED' });
}

router.post('/chat', requireAi, fairUse, async (req, res) => {
  const b = req.body || {};
  const text = String(b.message || '').trim();
  if (!text) return res.status(400).json({ error: 'Say what you need.' });
  const { emit, close } = openStream(res);
  try {
    await engine.runTurn({
      user: req.user,
      text,
      messages: b.messages,
      context: cleanContext(b),
      api: engine.makeApi({ baseUrl: loopbackBase(req), headers: forwardedHeaders(req) }),
      emit,
      audit: auditInfo(req),
    });
  } catch (err) {
    console.error('[max] chat failed:', err);
    emit({ type: 'error', message: 'Something went wrong on our side. Try that again.' });
    emit({ type: 'done', messages: null, awaiting: false });
  } finally {
    close();
  }
});

// The approval card's answer. `approve` is only ever true from the Approve
// button's own click (the panel never sets it from a transcript); `edits`
// carries the fields the card marked editable (the customer's email).
router.post('/confirm', requireAi, fairUse, async (req, res) => {
  const b = req.body || {};
  if (!b.token || typeof b.token !== 'string') return res.status(400).json({ error: 'Missing approval token.' });
  const { emit, close } = openStream(res);
  try {
    await engine.resumeTurn({
      user: req.user,
      token: b.token,
      approve: b.approve === true || b.approve === 'true',
      edits: b.edits && typeof b.edits === 'object' ? b.edits : null,
      api: engine.makeApi({ baseUrl: loopbackBase(req), headers: forwardedHeaders(req) }),
      emit,
      audit: auditInfo(req),
    });
  } catch (err) {
    console.error('[max] confirm failed:', err);
    emit({ type: 'error', message: 'Something went wrong on our side. Try that again.' });
    emit({ type: 'done', messages: null, awaiting: false });
  } finally {
    close();
  }
});

router.get('/suggestions', (req, res) => {
  res.json({ suggestions: engine.suggestionsFor({ path: String(req.query.path || '') }).slice(0, 4) });
});

// GET /api/max/search?q=anderson%20drawings&type=drawing,boq&limit=12
router.get('/search', (req, res) => {
  try {
    const q = String(req.query.q || '').slice(0, 200);
    if (!q.trim()) return res.json({ query: q, results: [], total: 0 });
    const types = String(req.query.type || '').split(',').map((t) => t.trim()).filter(Boolean);
    const out = require('./maxSearch').search(req.user.id, q, { types, limit: parseInt(req.query.limit, 10) || 12 });
    res.json(out);
  } catch (err) {
    console.error('[max] search failed:', err);
    res.status(500).json({ error: 'Search failed.' });
  }
});

// ── Live merchant material prices (part of the MAX package) ───────────────────
// The shared catalogue is read-only here: search, browse, one product's
// prices, and how current they are. See materialPrices.js for the rules.
router.get('/materials/status', (req, res) => {
  try { res.json(require('./materialPrices').status()); } catch (err) { res.status(500).json({ error: 'Could not load material prices.' }); }
});

router.get('/materials/search', (req, res) => {
  try {
    const mp = require('./materialPrices');
    const q = String(req.query.q || '').slice(0, 120);
    const category = req.query.category ? String(req.query.category).slice(0, 80) : null;
    const live = req.query.live === '1' || req.query.live === 'true';
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 24, 1), 60);
    const results = q.trim() ? mp.search(q, { limit, category, live }) : mp.browse({ category, limit, live: live || !category });
    res.json({ query: q, results, categories: q.trim() ? undefined : mp.categories(), status: mp.status() });
  } catch (err) {
    console.error('[max] materials search failed:', err);
    res.status(500).json({ error: 'Material search failed.' });
  }
});

router.get('/materials/product/:id', (req, res) => {
  try {
    const p = require('./materialPrices').product(String(req.params.id));
    if (!p) return res.status(404).json({ error: 'Product not found.' });
    res.json({ product: p, stale_after_days: require('./materialPrices').STALE_DAYS });
  } catch (err) { res.status(500).json({ error: 'Could not load that product.' }); }
});

// One estimate's materials. GET prices the buy list today; POST acts on it:
//   { action: 'build', force? }   list the materials from the lines (model)
//   { action: 'apply' }           top up light library / estimated lines
//   { action: 'undo' }            put back what a top-up changed
// ?supplier= / { supplier } prices everything at one merchant where it can.
function materialsError(res, err) {
  const status = err.status && err.status >= 400 && err.status < 600 ? err.status : 500;
  if (status >= 500) console.error('[max] estimate materials failed:', err);
  return res.status(status).json({ error: err.message || 'Could not work out the materials.', code: err.code || (err.body && err.body.code) || null });
}
function maxApi(req) { return engine.makeApi({ baseUrl: loopbackBase(req), headers: forwardedHeaders(req) }); }

router.get('/estimates/:id/materials', async (req, res) => {
  try {
    const v = await require('./maxMaterials').view(maxApi(req), req.user, req.params.id, { supplier: req.query.supplier ? String(req.query.supplier).slice(0, 60) : null });
    if (req.query.format === 'csv') {
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="' + String(v.estimate.quote_number || 'estimate').replace(/[^A-Za-z0-9_-]/g, '') + '-materials.csv"');
      return res.send(require('./maxMaterials').toCsv(v));
    }
    res.json(v);
  } catch (err) { materialsError(res, err); }
});

router.post('/estimates/:id/materials', async (req, res) => {
  const b = req.body || {};
  const action = String(b.action || '');
  const supplier = b.supplier ? String(b.supplier).slice(0, 60) : null;
  const M = require('./maxMaterials');
  try {
    let out;
    if (action === 'build') {
      if (!process.env.ANTHROPIC_API_KEY) return res.status(503).json({ error: "MAX isn't connected to the AI service on this server yet.", code: 'AI_NOT_CONFIGURED' });
      out = await M.build(maxApi(req), req.user, req.params.id, { force: b.force === true, supplier });
    } else if (action === 'apply') out = await M.apply(maxApi(req), req.user, req.params.id, { supplier });
    else if (action === 'undo') out = await M.undo(maxApi(req), req.user, req.params.id);
    else return res.status(400).json({ error: 'action must be build, apply or undo.' });
    if (action !== 'build') {
      try {
        require('./activityRoutes').logActivity({ event_type: 'max_action', title: action === 'apply' ? 'Topped up material costs to today\'s merchant prices on ' + (out.estimate.quote_number || 'an estimate') : 'Undid the material top-ups on ' + (out.estimate.quote_number || 'an estimate'), detail: JSON.stringify({ estimate: req.params.id, changes: out.applied ? out.applied.changes : out.undone }).slice(0, 4000), user_id: req.user.id, user_name: req.user.full_name || null, user_email: req.user.email || null });
      } catch (e) { /* audit only */ }
    }
    res.json(out);
  } catch (err) { materialsError(res, err); }
});

// Only this builder's rows.
router.get('/activity', (req, res) => {
  try {
    const limit = Math.min(parseInt(req.query.limit, 10) || 50, 200);
    const rows = db.prepare(
      "SELECT id, event_type, title, detail, created_at FROM activity_log WHERE user_id = ? AND event_type LIKE 'max_%' ORDER BY created_at DESC, id DESC LIMIT ?"
    ).all(req.user.id, limit);
    res.json({ activities: rows.map((r) => { let d = null; try { d = r.detail ? JSON.parse(r.detail) : null; } catch (e) { d = { text: r.detail }; } return { ...r, detail: d }; }) });
  } catch (err) {
    console.error('[max] activity failed:', err);
    res.status(500).json({ error: 'Could not load MAX activity.' });
  }
});

module.exports = router;
module.exports._internals = { fairUse, usedToday, rendersThisMonth, renderAllowance, cleanContext, loopbackBase, forwardedHeaders };
