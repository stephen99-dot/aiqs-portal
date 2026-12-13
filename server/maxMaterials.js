// ═══════════════════════════════════════════════════════════════════════════════
// MAX — server/maxMaterials.js
//
// Live merchant prices on one estimate. Used by MAX's tools and by the
// estimate page (maxRoutes /api/max/estimates/:id/materials):
//
//   view    the estimate's buy list priced at today's merchant prices, what
//           each merchant's basket comes to, and each line's materials
//           allowance against today's prices
//   build   list the materials for an estimate that has no buy list yet (one
//           made by hand, or before MAX listed materials) — one model call
//   apply   top up the light library / estimated lines on a DRAFT estimate
//   undo    put back the rates a top-up changed (where nobody has since)
//
// Lines, totals and locking go through the quotes API over loopback, with the
// builder's own token, so every rule that API enforces still applies. The
// buy list itself lives in quotes.max_meta.materials and is written here,
// scoped to the builder — it is a note about the estimate, not its price, so
// an accepted (locked) estimate can still get a shopping list.
// ═══════════════════════════════════════════════════════════════════════════════

const db = require('./database');
const mp = require('./materialPrices');

const num = (v) => { const n = parseFloat(v); return Number.isFinite(n) ? n : 0; };
const round2 = (n) => Math.round(num(n) * 100) / 100;

function parseMeta(q) {
  if (!q || !q.max_meta) return {};
  try { const m = typeof q.max_meta === 'string' ? JSON.parse(q.max_meta) : q.max_meta; return m && typeof m === 'object' ? m : {}; } catch (e) { return {}; }
}

function prefsFor(userId) {
  try { return require('./playbooks').getPricingPrefs(db, userId); } catch (e) { return { live_materials: true, materials_markup: 0 }; }
}

// Where each line's rate came from, from MAX's notes on the estimate. A line
// MAX did not price has no source, so it counts as the builder's own price.
function linesWithSources(lines, meta) {
  const rs = Array.isArray(meta.rate_sources) ? meta.rate_sources : [];
  return (lines || []).map((l) => {
    const hit = rs.find((r) => r.item === l.item);
    return { ...l, rate_source: hit ? hit.rate_source : null, key: hit ? hit.key : null };
  });
}
const stripSources = (l) => { const { rate_source, key, ...rest } = l; return rest; };

function head(q) {
  return { id: q.id, quote_number: q.quote_number, project_name: q.project_name, status: q.status, locked: !!q.locked, currency: q.currency || 'GBP', source: q.source || null };
}

// Labour and materials across the whole estimate (net, ex VAT).
function split(lines) {
  let labour = 0; let materials = 0;
  for (const l of lines || []) {
    const total = num(l.qty) * num(l.rate);
    const share = mp.materialsShare(l);
    materials += total * share; labour += total * (1 - share);
  }
  const net = labour + materials;
  return { labour_ex_vat: round2(labour), materials_ex_vat: round2(materials), materials_share_pct: net > 0 ? Math.round((materials / net) * 100) : null };
}

function saveBlock(userId, quoteId, meta, block) {
  const next = { ...meta, materials: block };
  const text = JSON.stringify(next);
  if (text.length > 60000) throw Object.assign(new Error('That list is too long to keep on the estimate.'), { status: 400 });
  db.prepare('UPDATE quotes SET max_meta = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND user_id = ?').run(text, quoteId, userId);
  return next;
}

async function load(api, estimateId) {
  const d = await api.get('/estimator/quotes/' + encodeURIComponent(String(estimateId)));
  const q = d.quote;
  return { q, lines: d.lines || [], meta: parseMeta(q) };
}

function compute(user, q, lines, meta, { supplier } = {}) {
  const block = meta.materials;
  const prefs = prefsFor(user.id);
  const withSrc = linesWithSources(lines, meta);
  const markupPct = block && block.markup_pct != null ? num(block.markup_pct) : num(prefs.materials_markup);
  const schedule = mp.buildSchedule(block.list, { supplier: supplier || null });
  const check = mp.checkLines(withSrc, schedule, { markupPct, fx: q.currency === 'EUR' ? require('./deterministicPricer').GBP_TO_EUR : 1 });
  return { withSrc, schedule, check, markupPct, prefs };
}

// The estimate's materials at today's prices.
async function view(api, user, estimateId, { supplier } = {}) {
  const { q, lines, meta } = await load(api, estimateId);
  const status = mp.status();
  const block = meta.materials;
  const base = { estimate: head(q), status, split: split(linesWithSources(lines, meta)), can_build: lines.length > 0 };
  if (!block || !Array.isArray(block.list) || !block.list.length) return { ...base, has_list: false };
  const { schedule, check, markupPct, prefs } = compute(user, q, lines, meta, { supplier });
  const undoable = undoPlan(lines, block.top_ups || []);
  return {
    ...base, has_list: true, list_source: block.source || 'takeoff', listed_at: block.priced_at || null,
    schedule, check, markup_pct: markupPct, sundries_pct: mp.SUNDRIES_PCT, top_ups_on: prefs.live_materials !== false,
    top_ups: block.top_ups || [], can_undo: !q.locked && undoable.length > 0,
  };
}

// A buy list for an estimate that has none (or a fresh one when asked).
async function build(api, user, estimateId, { force = false, supplier } = {}) {
  const { q, lines, meta } = await load(api, estimateId);
  if (meta.materials && Array.isArray(meta.materials.list) && meta.materials.list.length && !force) return view(api, user, estimateId, { supplier });
  const list = await require('./maxPricing').materialsFromLines(user, lines, { description: q.input_text || q.project_name });
  if (!list.length) throw Object.assign(new Error('These lines don\'t need materials buying — labour, plant or sums only.'), { status: 422, code: 'NO_MATERIALS' });
  const prefs = prefsFor(user.id);
  saveBlock(user.id, q.id, meta, { v: 1, list, top_ups: (meta.materials && meta.materials.top_ups) || [], top_ups_on: prefs.live_materials !== false, markup_pct: num(prefs.materials_markup), source: 'lines', priced_at: new Date().toISOString() });
  return view(api, user, estimateId, { supplier });
}

// Top up the light library / estimated lines on a draft estimate.
async function apply(api, user, estimateId, { supplier } = {}) {
  const { q, lines, meta } = await load(api, estimateId);
  if (q.locked) throw Object.assign(new Error('Estimate ' + (q.quote_number || '') + ' has been accepted and is locked — duplicate it to reprice.'), { status: 409, code: 'LOCKED' });
  if (!meta.materials || !Array.isArray(meta.materials.list) || !meta.materials.list.length) throw Object.assign(new Error('This estimate has no materials list yet — list the materials first.'), { status: 400, code: 'NO_LIST' });
  const { withSrc, check } = compute(user, q, lines, meta, { supplier });
  if (!check.summary.top_ups) return { ...(await view(api, user, estimateId, { supplier })), applied: { changes: [], added_ex_vat: 0 } };
  const applied = mp.applyTopUps(withSrc, check);
  await api.put('/estimator/quotes/' + q.id + '/lines', { lines: applied.lines.map(stripSources) });
  const fresh = (await load(api, estimateId));
  const priceExVat = round2(num(fresh.q.net_total) + num(fresh.q.ohp_amount) + num(fresh.q.contingency_amount));
  const verdict = require('./maxSettings').verdictFor(priceExVat, null, fresh.q.currency);
  const prior = (meta.materials.top_ups || []).filter((t) => !applied.changes.some((c) => c.item === t.item));
  saveBlock(user.id, q.id, { ...fresh.meta, verdict }, { ...fresh.meta.materials, top_ups: [...prior, ...applied.changes.map((c) => ({ ...c, at: new Date().toISOString() }))] });
  return { ...(await view(api, user, estimateId, { supplier })), applied: { changes: applied.changes, added_ex_vat: applied.added_ex_vat }, price_ex_vat: priceExVat, verdict };
}

// Which top-ups can still be undone: the line is there and still at the rate
// the top-up set (nobody has changed it since).
function undoPlan(lines, topUps) {
  const out = [];
  for (const t of topUps || []) {
    const i = (lines || []).findIndex((l) => l.item === t.item && Math.abs(num(l.rate) - num(t.to_rate)) < 0.005);
    if (i >= 0) out.push({ index: i, ...t });
  }
  return out;
}

async function undo(api, user, estimateId) {
  const { q, lines, meta } = await load(api, estimateId);
  if (q.locked) throw Object.assign(new Error('Estimate ' + (q.quote_number || '') + ' has been accepted and is locked.'), { status: 409, code: 'LOCKED' });
  const block = meta.materials || {};
  const plan = undoPlan(lines, block.top_ups || []);
  if (!plan.length) throw Object.assign(new Error('Nothing to undo — the topped-up lines have been changed since.'), { status: 400, code: 'NOTHING_TO_UNDO' });
  const next = lines.map((l) => ({ ...l }));
  const restored = [];
  for (const p of plan) {
    const l = next[p.index];
    const qty = num(l.qty);
    const newTotal = round2(qty * num(p.from_rate));
    const removed = round2(qty * num(l.rate) - newTotal);
    const lab = num(l.labour); const mat = num(l.materials);
    const perUnit = lab + mat > 0 && Math.abs((lab + mat) - num(l.rate)) < Math.abs((lab + mat) - qty * num(l.rate));
    // The top-up went on the materials part; take it off there.
    l.materials = perUnit && qty ? round2(mat - removed / qty) : round2(mat - removed);
    l.rate = round2(p.from_rate);
    l.line_total = newTotal;
    restored.push({ item: l.item, rate: l.rate });
  }
  await api.put('/estimator/quotes/' + q.id + '/lines', { lines: next });
  const fresh = await load(api, estimateId);
  const left = (block.top_ups || []).filter((t) => !plan.some((p) => p.item === t.item));
  const priceExVat = round2(num(fresh.q.net_total) + num(fresh.q.ohp_amount) + num(fresh.q.contingency_amount));
  saveBlock(user.id, q.id, { ...fresh.meta, verdict: require('./maxSettings').verdictFor(priceExVat, null, fresh.q.currency) }, { ...fresh.meta.materials, top_ups: left });
  return { ...(await view(api, user, estimateId)), undone: restored, price_ex_vat: priceExVat };
}

// The buy list as a CSV shopping list (one row per material, merchant prices).
function toCsv(v) {
  // Text that a spreadsheet would run as a formula (=, +, -, @) is quoted with
  // a leading apostrophe; numbers are left as numbers.
  const esc = (x) => {
    let s = x == null ? '' : String(x);
    if (typeof x === 'string' && /^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  const rows = [['Material', 'Qty', 'Unit', 'For', 'Product', 'Merchant', 'Price inc VAT', 'Price ex VAT', 'Line ex VAT', 'Price type', 'Checked', 'In stock', 'Link']];
  for (const r of (v.schedule && v.schedule.rows) || []) {
    const c = r.chosen;
    rows.push([r.name, r.qty, r.unit, r.for_item || '', r.material ? r.material.name : '', c ? c.supplier : '', c ? c.price : '', c ? c.price_ex_vat : '', r.cost_ex_vat != null ? r.cost_ex_vat : '',
      !c ? (r.status === 'unmatched' ? 'not found' : '') : c.basis === 'live' ? 'live' : c.basis === 'live_stale' ? 'live (older than ' + mp.STALE_DAYS + ' days)' : 'guide',
      c && c.checked_at ? String(c.checked_at).slice(0, 10) : '', c ? (c.in_stock ? 'yes' : 'no') : '', c && c.url ? c.url : '']);
  }
  if (v.schedule) rows.push(['Total ex VAT', '', '', '', '', '', '', '', v.schedule.summary.cost_ex_vat]);
  return rows.map((r) => r.map(esc).join(',')).join('\n') + '\n';
}

module.exports = { view, build, apply, undo, undoPlan, split, toCsv, linesWithSources, parseMeta };
