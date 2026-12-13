// ═══════════════════════════════════════════════════════════════════════════════
// MAX — server/materialPrices.js
//
// Live merchant material prices for MAX: what a builder would pay today at
// Wickes, Screwfix, Toolstation or B&Q for the materials a job needs, read
// from the shared materials catalogue (materials / suppliers / price_entries).
//
// Where the prices come from:
//   live   captured_via 'scrape' — read from the supplier's own product page by
//          the scheduled scraper (.github/workflows/scrape-materials.yml writes
//          server/materials-live.json; materialsCatalogue.importLivePrices loads
//          it on boot). Each carries the date it was checked.
//   guide  captured_via 'estimate' — representative figures the catalogue ships
//          with. Never presented as a live price, never used to move an
//          estimate, and never put in a supplier basket.
// Only catalogue rows (created_by live / catalogue / seed) are read here: the
// catalogue is shared, so one builder's hand-typed prices never reach another
// builder's estimate.
//
// Honesty rules, all enforced here rather than left to the model:
//   • A live price older than STALE_DAYS is "stale": shown with its date, never
//     used to change an estimate.
//   • A live price far from the guide for the same product (a pack price read
//     as a unit price, say) is "suspect": shown with a warning, never chosen.
//   • Merchant shelf prices include VAT. Everything that touches an estimate is
//     worked ex VAT (÷ 1.2), because estimate lines are ex VAT.
//   • Live prices only ever RAISE a library or estimated rate whose materials
//     allowance is lighter than today's prices (plus sundries and the
//     builder's materials markup). They never lower a rate — a short shopping
//     list leaves out fixings and sundries — and never touch the builder's own
//     rates, which are only compared.
// ═══════════════════════════════════════════════════════════════════════════════

const db = require('./database');

const STALE_DAYS = 30;
const VAT_RATE = 0.2;
const SUNDRIES_PCT = 10;         // fixings, waste and consumables a short list leaves out
const OUTLIER_FACTOR = 3.5;      // live vs guide beyond this ratio = suspect
const MAX_MATERIALS = 40;
const CACHE_MS = 10 * 60 * 1000;
const TRUSTED_SQL = "(pe.created_by IN ('live', 'catalogue', 'seed') OR pe.created_by IS NULL)";
// Rates MAX chose itself — the only ones live prices may top up. Anything
// else (the builder's own rates, a stated sum, a line typed by hand) is the
// builder's price: compared with today's materials, never changed.
const TOPPABLE_SOURCES = new Set(['base_library', 'ai_estimated', 'fallback_estimated', 'fallback_corrected', 'ceiling_clipped']);
const isToppable = (line) => TOPPABLE_SOURCES.has(line.rate_source) || (!!num(line.est_rate) && !line.rate_source);

const num = (v) => { const n = parseFloat(v); return Number.isFinite(n) ? n : 0; };
const round2 = (n) => Math.round(num(n) * 100) / 100;
const clean = (s, n) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, n);
const exVat = (p) => round2(num(p) / (1 + VAT_RATE));

// ── Catalogue on hand ────────────────────────────────────────────────────────
// The routes file seeds the catalogue and loads the live file on boot; a
// process that never loaded it (a script, a test) gets it here on first use.
let loaded = false;
function ensureLoaded() {
  if (loaded) return;
  loaded = true;
  try {
    const n = db.prepare('SELECT COUNT(*) AS c FROM materials').get().c;
    if (!n) {
      const cat = require('./materialsCatalogue');
      cat.ensureCatalogue(db);
      cat.importLivePrices(db);
    }
  } catch (e) { console.warn('[materialPrices] catalogue not ready:', e.message); }
}

// ── Words ────────────────────────────────────────────────────────────────────
const STOP = new Set(['and', 'the', 'of', 'for', 'with', 'to', 'in', 'on', 'an', 'per', 'incl', 'including', 'inc', 'new', 'supply', 'supplied', 'fix', 'fixed', 'fitting', 'fitted', 'or', 'pack', 'packs', 'approx', 'x', 'type', 'standard', 'std', 'quality', 'general', 'purpose']);
const SIZE_RE = /^(\d+(?:\.\d+)?(?:x\d+(?:\.\d+)?)*)(mm|cm|m|kg|g|l|ml|m2|m3|ltr|litre|ft|a|w|v)$/;

function normText(s) {
  return String(s || '').toLowerCase()
    .replace(/×/g, 'x').replace(/²/g, '2').replace(/³/g, '3')
    .replace(/(\d)\s*x\s*(?=\d)/g, '$1x')
    .replace(/(\d)\s+(mm|cm|kg|ml|m2|m3|ltr|litre|litres|m|l)\b/g, '$1$2')
    .replace(/(\d)\s*(?:litres|litre|ltr)\b/g, '$1l')
    .replace(/\bby\b/g, 'x');
}
function stem(t) {
  if (/^\d/.test(t)) return t;
  if (t.length > 4 && t.endsWith('ies')) return t.slice(0, -3) + 'y';
  if (t.length > 4 && /(ch|sh|x|ss)es$/.test(t)) return t.slice(0, -2);
  if (t.length > 3 && t.endsWith('s') && !t.endsWith('ss')) return t.slice(0, -1);
  return t;
}
function tokens(s) {
  const out = [];
  for (let t of normText(s).split(/[^a-z0-9.]+/)) {
    t = t.replace(/^\.+|\.+$/g, '');
    if (!t || STOP.has(t)) continue;
    if (t.length < 2 && !/^\d/.test(t)) continue;
    t = stem(t);
    out.push(t);
    const m = t.match(SIZE_RE);
    if (m) out.push(m[1]);
    const dims = (m ? m[1] : t).match(/^\d+(?:\.\d+)?(?:x\d+(?:\.\d+)?)+$/);
    if (dims) for (const p of dims[0].split('x')) if (p.length >= 2) out.push(p);
  }
  return [...new Set(out)];
}
const isNum = (t) => /^\d/.test(t);
// Sizes that tell one product from another: "12.5mm", "25kg", "2400x1200".
const sizeTokens = (toks) => toks.filter((t) => SIZE_RE.test(t) || /^\d+(?:\.\d+)?x\d/.test(t));

// ── The catalogue, tokenised once (refreshed every ten minutes) ──────────────
let cache = { at: 0, list: [], byId: new Map() };
function catalogue() {
  if (cache.list.length && Date.now() - cache.at < CACHE_MS) return cache.list;
  ensureLoaded();
  let mats = [];
  let live = new Map();
  try {
    mats = db.prepare("SELECT id, canonical_name, category, default_unit, search_aliases, image_url FROM materials WHERE created_by IN ('live', 'catalogue', 'seed') OR created_by IS NULL").all();
    // Only catalogue rows: a builder's own entry marked 'scrape' must not add a
    // "live" price, a check date or a product picture for everyone else.
    live = new Map(db.prepare(`SELECT pe.material_id, COUNT(*) AS n, MAX(pe.captured_at) AS newest, MAX(pe.image_url) AS img FROM price_entries pe WHERE pe.captured_via = 'scrape' AND ${TRUSTED_SQL} GROUP BY pe.material_id`).all().map((r) => [r.material_id, r]));
  } catch (e) { mats = []; }
  const list = mats.map((m) => {
    const nameToks = tokens(m.canonical_name);
    const aliasPhrases = String(m.search_aliases || '').split(/[,|]/).map((a) => normText(a).replace(/[^a-z0-9.x ]+/g, ' ').replace(/\s+/g, ' ').trim()).filter((a) => a.length >= 3);
    const l = live.get(m.id);
    return {
      id: m.id, name: m.canonical_name, category: m.category || 'Other', unit: m.default_unit || 'each',
      image_url: m.image_url || (l && l.img) || null,
      nameSet: new Set(nameToks), nameWords: nameToks.filter((t) => !isNum(t)), nameStr: ' ' + nameToks.join(' ') + ' ',
      aliasSet: new Set(tokens(m.search_aliases || '')), aliasPhrases,
      catSet: new Set(tokens(m.category || '')), sizes: sizeTokens(nameToks),
      live_prices: l ? l.n : 0, live_checked_at: l ? l.newest : null,
    };
  });
  cache = { at: Date.now(), list, byId: new Map(list.map((m) => [m.id, m])) };
  return list;
}
function reset() { cache = { at: 0, list: [], byId: new Map() }; loaded = false; }

// Trade words for the same thing, mapped onto the catalogue's word.
const SYNONYMS = { breather: 'breathable', ply: 'plywood', sterling: 'osb', kingspan: 'pir', celotex: 'pir', skim: 'finish', flag: 'paving', sheetrock: 'plasterboard', drylining: 'plasterboard', gyproc: 'plasterboard', hardcore: 'mot', scalping: 'mot', '4x2': '47x100', '3x2': '47x75', '6x2': '47x150', 'dot': 'drywall', dab: 'adhesive' };

function parseQuery(q) {
  const toks = [...new Set(tokens(q).map((t) => SYNONYMS[t] || t))];
  return { text: ' ' + normText(q).replace(/[^a-z0-9.x ]+/g, ' ').replace(/\s+/g, ' ').trim() + ' ', words: toks.filter((t) => !isNum(t)), nums: toks.filter(isNum), sizes: sizeTokens(toks) };
}

function scoreMaterial(m, q) {
  let s = 0; let wordHits = 0; let nameWordHits = 0; let numHits = 0; let phrase = false;
  for (const w of q.words) {
    if (m.nameSet.has(w)) { s += 3; wordHits++; nameWordHits++; }
    else if (m.aliasSet.has(w)) { s += 2; wordHits++; }
    else if (w.length >= 5 && m.nameStr.includes(w)) { s += 1.5; wordHits++; nameWordHits++; }
    else if (m.catSet.has(w)) { s += 0.5; }
  }
  for (const n of q.nums) { if (m.nameSet.has(n)) { s += 2; numHits++; } else if (m.aliasSet.has(n)) { s += 1.5; numHits++; } }
  // A trade size alias ("4x2", "8x4") said in full. Word aliases have already
  // scored above, one word at a time; this only adds what the name has not
  // already matched.
  for (const a of m.aliasPhrases) {
    if (!/\d/.test(a) || !q.text.includes(' ' + a + ' ')) continue;
    if (a.split(' ').every((w) => m.nameSet.has(stem(w)))) continue;
    s += 2.5; phrase = true; break;
  }
  if (!wordHits && !phrase) return null;
  // Sizes the product has that nobody asked for ("3m" on one length of a
  // timber, "5L" on one tin size) make it a worse fit than the plain product.
  let extra = 0;
  for (const t of m.sizes) if (SIZE_RE.test(t) && !q.nums.includes(t)) extra += 1;
  s -= Math.min(2, extra) * 1.5;
  const want = q.words.length + q.nums.length * 0.5;
  const coverage = Math.min(1, (wordHits + numHits * 0.5 + (phrase && !wordHits ? 1 : 0)) / Math.max(1, want));
  const conflict = !!(q.sizes.length && m.sizes.length && !q.sizes.some((n) => m.nameSet.has(n)));
  if (conflict) s -= 4;
  const precision = nameWordHits / Math.max(1, m.nameWords.length);
  s += coverage * 3 + precision * 1.5 + (m.live_prices ? 0.4 : 0);
  return { score: s, coverage, precision, conflict };
}

function confidenceOf(r) {
  if (!r || r.conflict) return 'low';
  if (r.coverage >= 0.7) return 'high';
  if (r.coverage >= 0.6 && r.precision >= 0.25) return 'medium';
  return 'low';
}

// Best catalogue products for some words, best first.
function rank(query, { limit = 10, category = null, liveOnly = false } = {}) {
  const q = parseQuery(query);
  if (!q.words.length && !q.nums.length) return [];
  const out = [];
  for (const m of catalogue()) {
    if (category && m.category !== category) continue;
    if (liveOnly && !m.live_prices) continue;
    const r = scoreMaterial(m, q);
    if (r && r.score > 0) out.push({ m, ...r, confidence: confidenceOf(r) });
  }
  out.sort((a, b) => b.score - a.score || (b.m.live_prices ? 1 : 0) - (a.m.live_prices ? 1 : 0) || a.m.name.length - b.m.name.length);
  return out.slice(0, Math.max(1, Math.min(60, limit)));
}

function matchOne(query) {
  const r = rank(query, { limit: 3 });
  if (!r.length) return null;
  return { material: materialOut(r[0].m), confidence: r[0].confidence, score: round2(r[0].score), runner_up: r[1] ? r[1].m.name : null };
}

function materialOut(m) {
  return { id: m.id, name: m.name, category: m.category, unit: m.unit, image_url: m.image_url, live_prices: m.live_prices, live_checked_at: m.live_checked_at };
}

// ── Prices for one product ───────────────────────────────────────────────────
function offersFor(materialId) {
  let rows = [];
  try {
    rows = db.prepare(
      `SELECT pe.id, pe.price, pe.unit, pe.source_url, pe.captured_at, pe.captured_via, pe.in_stock, pe.image_url,
              s.name AS supplier, s.account_type, (julianday('now') - julianday(pe.captured_at)) AS age_days
         FROM price_entries pe JOIN suppliers s ON s.id = pe.supplier_id
        WHERE pe.material_id = ? AND pe.price > 0 AND ${TRUSTED_SQL}
        ORDER BY pe.price ASC`
    ).all(materialId);
  } catch (e) { rows = []; }
  const guide = rows.filter((r) => r.captured_via !== 'scrape').map((r) => num(r.price)).sort((a, b) => a - b);
  const median = guide.length ? guide[Math.floor(guide.length / 2)] : null;
  return rows.map((r) => {
    const live = r.captured_via === 'scrape';
    const age = live && r.age_days != null ? Math.max(0, Math.floor(r.age_days)) : null;
    const suspect = !!(live && median && (r.price > median * OUTLIER_FACTOR || r.price < median / OUTLIER_FACTOR));
    return {
      id: r.id, supplier: r.supplier, trade: r.account_type === 'trade',
      price: round2(r.price), price_ex_vat: exVat(r.price), unit: r.unit || null,
      kind: live ? 'live' : 'guide', in_stock: !!r.in_stock,
      checked_at: live ? r.captured_at : null, age_days: age, fresh: live && age != null && age <= STALE_DAYS,
      suspect, guide_price: suspect ? round2(median) : undefined,
      url: r.source_url || null, image_url: r.image_url || null,
    };
  });
}

// Which price to use: a fresh in-stock live price first, then fresh out of
// stock, then a stale live price, then the guide. A suspect price is never
// chosen. A preferred supplier is honoured when it has a usable price.
const TIERS = [
  (o) => o.kind === 'live' && o.fresh && o.in_stock && !o.suspect,
  (o) => o.kind === 'live' && o.fresh && !o.suspect,
  (o) => o.kind === 'live' && !o.suspect,
  (o) => o.kind === 'guide',
];
function pickOffer(offers, { supplier } = {}) {
  const pools = [];
  if (supplier) pools.push(offers.filter((o) => o.supplier.toLowerCase() === String(supplier).toLowerCase()));
  pools.push(offers);
  for (const pool of pools) {
    for (const t of TIERS) {
      const hit = pool.filter(t).sort((a, b) => a.price - b.price)[0];
      if (hit) return hit;
    }
  }
  return null;
}
const basisOf = (o) => (!o ? null : o.kind === 'guide' ? 'guide' : o.fresh ? 'live' : 'live_stale');

// ── Units: is the builder's quantity in the same kind of unit as the price? ──
const UNIT_GROUP = {};
for (const u of ['each', 'ea', 'nr', 'no', 'item', 'piece', 'pc', 'pcs', 'unit', 'set', 'pair', 'sheet', 'board', 'bag', 'sack', 'tin', 'tub', 'can', 'tube', 'bottle', 'bucket', 'cartridge', 'roll', 'coil', 'box', 'pack', 'packet', 'length', 'bar', 'tile', 'brick', 'block', 'kit', 'door', 'bundle', 'pallet', 'bulk bag', 'tonne bag', 'jar', 'pot']) UNIT_GROUP[u] = 'count';
for (const u of ['m', 'lm', 'metre', 'meter', 'lin m', 'linear m', 'linear metre', 'l/m', 'm run']) UNIT_GROUP[u] = 'length';
for (const u of ['m2', 'sqm', 'sq m', 'square metre', 'sq.m', 'm sq']) UNIT_GROUP[u] = 'area';
for (const u of ['m3', 'cu m', 'cubic metre']) UNIT_GROUP[u] = 'volume';
for (const u of ['t', 'tonne', 'ton']) UNIT_GROUP[u] = 'weight';
function unitGroup(u) {
  let k = normText(u).replace(/[.]$/, '').trim();
  if (UNIT_GROUP[k]) return UNIT_GROUP[k];
  k = k.replace(/(es|s)$/, '');
  return UNIT_GROUP[k] || UNIT_GROUP[k + 'e'] || k || 'count';
}
const unitsMatch = (a, b) => unitGroup(a) === unitGroup(b || 'each');

// ── A materials list, priced ─────────────────────────────────────────────────
// items: [{ name, qty, unit, for_item?, search?, note? }] — the buy list (qty in
// purchase units). Returns rows, live supplier baskets and a summary.
function normaliseList(items) {
  const out = [];
  for (const raw of (Array.isArray(items) ? items : [])) {
    if (!raw || typeof raw !== 'object') continue;
    const name = clean(raw.name, 120);
    const qty = round2(num(raw.qty));
    if (!name || !(qty > 0)) continue;
    out.push({ name, qty: Math.min(qty, 100000), unit: clean(raw.unit, 16) || 'each', for_item: clean(raw.for_item, 120) || null, search: clean(raw.search, 120) || null, note: clean(raw.note, 160) || null });
    if (out.length >= MAX_MATERIALS) break;
  }
  return out;
}

function buildSchedule(items, { supplier = null } = {}) {
  const list = normaliseList(items);
  const rows = [];
  const offerCache = new Map();
  for (const it of list) {
    const row = { ref: 'm' + (rows.length + 1), name: it.name, qty: it.qty, unit: it.unit, for_item: it.for_item, note: it.note, search: it.search };
    const m = matchOne(it.search || it.name);
    if (!m || m.confidence === 'low') { rows.push({ ...row, status: 'unmatched', suggestion: m ? m.material.name : null }); continue; }
    let offers = offerCache.get(m.material.id);
    if (!offers) { offers = offersFor(m.material.id); offerCache.set(m.material.id, offers); }
    const chosen = pickOffer(offers, { supplier });
    const unitOk = chosen ? unitsMatch(it.unit, chosen.unit || m.material.unit) : false;
    const status = !chosen ? 'no_price' : unitOk ? 'priced' : 'unit_mismatch';
    const bySupplier = new Map();
    for (const o of offers) {
      if (o.suspect || (chosen && o.id === chosen.id)) continue;
      const prev = bySupplier.get(o.supplier);
      const better = !prev || (o.kind === 'live' && prev.kind !== 'live') || (o.kind === prev.kind && o.price < prev.price);
      if (better) bySupplier.set(o.supplier, o);
    }
    rows.push({
      ...row, status, material: m.material, confidence: m.confidence,
      chosen: chosen ? { ...chosen, basis: basisOf(chosen) } : null,
      cost_ex_vat: status === 'priced' ? round2(it.qty * chosen.price_ex_vat) : null,
      cost_inc_vat: status === 'priced' ? round2(it.qty * chosen.price) : null,
      alternatives: [...bySupplier.values()].sort((a, b) => (a.kind === 'live' ? 0 : 1) - (b.kind === 'live' ? 0 : 1) || a.price - b.price).slice(0, 5)
        .map((o) => ({ supplier: o.supplier, price: o.price, price_ex_vat: o.price_ex_vat, kind: o.kind, fresh: o.fresh, age_days: o.age_days, in_stock: o.in_stock, url: o.url })),
      suspect_skipped: offers.filter((o) => o.suspect).length,
    });
  }

  // What the list costs at each merchant, on LIVE prices only (guide figures
  // would make every basket look complete and cheap).
  const priced = rows.filter((r) => r.status === 'priced');
  const baskets = new Map();
  for (const r of priced) {
    const offers = offerCache.get(r.material.id) || [];
    const best = new Map();
    for (const o of offers) {
      if (o.kind !== 'live' || o.suspect || !unitsMatch(r.unit, o.unit || r.material.unit)) continue;
      const prev = best.get(o.supplier);
      if (!prev || (o.fresh && !prev.fresh) || (o.fresh === prev.fresh && o.price < prev.price)) best.set(o.supplier, o);
    }
    for (const [name, o] of best) {
      const b = baskets.get(name) || { supplier: name, lines: 0, fresh_lines: 0, out_of_stock: 0, total_ex_vat: 0, total_inc_vat: 0, oldest_days: 0, refs: [] };
      b.lines += 1; b.refs.push(r.ref); if (o.fresh) b.fresh_lines += 1; if (!o.in_stock) b.out_of_stock += 1;
      b.total_ex_vat = round2(b.total_ex_vat + r.qty * o.price_ex_vat);
      b.total_inc_vat = round2(b.total_inc_vat + r.qty * o.price);
      b.oldest_days = Math.max(b.oldest_days, o.age_days || 0);
      baskets.set(name, b);
    }
  }
  const basketList = [...baskets.values()].sort((a, b) => b.lines - a.lines || a.total_ex_vat - b.total_ex_vat);
  // "Cheapest" only like for like: among the merchants that have the most of
  // the list, and only when they have the SAME items (two merchants with two
  // different items each are not comparable), or one merchant has it all.
  const most = basketList.length ? basketList[0].lines : 0;
  const top = basketList.filter((b) => b.lines === most);
  const sameItems = top.every((b) => b.refs.join() === top[0].refs.join());
  const comparable = top.length && sameItems && (top.length > 1 || most === priced.length);
  const cheapestFull = comparable ? top.slice().sort((a, b) => a.total_ex_vat - b.total_ex_vat)[0] : null;
  for (const b of basketList) {
    b.of_lines = priced.length;
    b.cheapest = !!(cheapestFull && b.supplier === cheapestFull.supplier);
    b.most_items = b.lines === most && most > 0;
    delete b.refs;
  }

  const chosenLive = priced.filter((r) => r.chosen.kind === 'live');
  const ages = chosenLive.map((r) => r.chosen.age_days).filter((a) => a != null);
  const summary = {
    items: rows.length,
    priced: priced.length,
    live: priced.filter((r) => r.chosen.basis === 'live').length,
    live_stale: priced.filter((r) => r.chosen.basis === 'live_stale').length,
    guide: priced.filter((r) => r.chosen.basis === 'guide').length,
    unmatched: rows.filter((r) => r.status === 'unmatched' || r.status === 'no_price').length,
    unit_mismatch: rows.filter((r) => r.status === 'unit_mismatch').length,
    cost_ex_vat: round2(priced.reduce((a, r) => a + r.cost_ex_vat, 0)),
    cost_inc_vat: round2(priced.reduce((a, r) => a + r.cost_inc_vat, 0)),
    live_cost_ex_vat: round2(priced.filter((r) => r.chosen.basis === 'live').reduce((a, r) => a + r.cost_ex_vat, 0)),
    newest_days: ages.length ? Math.min(...ages) : null,
    oldest_days: ages.length ? Math.max(...ages) : null,
    supplier: supplier || null,
    cheapest_supplier: cheapestFull ? cheapestFull.supplier : null,
  };
  return { rows, baskets: basketList, summary, stale_after_days: STALE_DAYS, vat_rate_pct: VAT_RATE * 100, priced_at: new Date().toISOString() };
}

// ── Does each line's rate carry enough for its materials? ────────────────────
// The materials share of a line: its own labour / materials split when it has
// one (per unit or per line, the ratio is the same), else the library key's,
// else a typical 45%.
function materialsShare(line) {
  const l = num(line.labour); const m = num(line.materials);
  if (l + m > 0) return m / (l + m);
  try {
    const base = line.key && require('./deterministicPricer').BASE_RATES[line.key];
    if (base && base.materials != null) return num(base.materials);
  } catch (e) { /* fine */ }
  return 0.45;
}
const sameItem = (a, b) => normText(a).replace(/[^a-z0-9]+/g, ' ').trim() === normText(b).replace(/[^a-z0-9]+/g, ' ').trim();

// lines: [{ item, qty, rate, labour, materials, rate_source?, key?, est_rate? }]
// fx: the estimate's currency per pound. Merchant prices are UK, in pounds; a
// euro estimate's lines are weighed against them at their euro worth.
function checkLines(lines, schedule, { markupPct = 0, sundriesPct = SUNDRIES_PCT, fx = 1 } = {}) {
  const rate$ = Number(fx) > 0 ? Number(fx) : 1;
  const rows = (schedule && schedule.rows) || [];
  const out = [];
  (lines || []).forEach((line, index) => {
    const linked = rows.filter((r) => r.for_item && sameItem(r.for_item, line.item));
    if (!linked.length) return;
    const qty = num(line.qty); const rate = num(line.rate);
    const lineTotal = round2(qty * rate);
    const share = materialsShare(line);
    const allowance = round2(lineTotal * share);
    const pricedRows = linked.filter((r) => r.status === 'priced');
    const cost = round2(pricedRows.reduce((a, r) => a + r.cost_ex_vat, 0) * rate$);
    const liveCost = round2(pricedRows.filter((r) => r.chosen.basis === 'live').reduce((a, r) => a + r.cost_ex_vat, 0) * rate$);
    const needed = round2(cost * (1 + num(sundriesPct) / 100) * (1 + Math.max(0, num(markupPct)) / 100));
    const own = !isToppable(line);
    const complete = pricedRows.length === linked.length;
    const liveBacked = cost > 0 && liveCost / cost >= 0.5;
    const gap = round2(needed - allowance);
    const light = gap > Math.max(5, allowance * 0.05);
    let status = 'covered';
    if (!complete) status = 'partial';
    else if (light) status = 'light';
    const entry = {
      index, item: line.item, qty, rate, line_total: lineTotal, rate_source: line.rate_source || null, own_rate: own,
      materials_allowance: allowance, materials_share_pct: Math.round(share * 100),
      materials_cost_ex_vat: cost, live_cost_ex_vat: liveCost, needed_ex_vat: needed, gap_ex_vat: gap,
      rows: linked.map((r) => r.ref), status, live_backed: liveBacked,
    };
    // A top-up: a light, fully priced, live-backed library or estimated line.
    if (status === 'light' && liveBacked && !own && qty > 0) {
      entry.top_up = { from_rate: round2(rate), to_rate: round2((lineTotal + gap) / qty), add_ex_vat: gap };
    }
    out.push(entry);
  });
  const topUps = out.filter((e) => e.top_up);
  return {
    lines: out,
    summary: {
      checked: out.length,
      light: out.filter((e) => e.status === 'light').length,
      light_own_rates: out.filter((e) => e.status === 'light' && e.own_rate).length,
      top_ups: topUps.length,
      top_up_ex_vat: round2(topUps.reduce((a, e) => a + e.top_up.add_ex_vat, 0)),
      allowance_ex_vat: round2(out.reduce((a, e) => a + e.materials_allowance, 0)),
      needed_ex_vat: round2(out.reduce((a, e) => a + e.needed_ex_vat, 0)),
      markup_pct: round2(markupPct), sundries_pct: round2(sundriesPct),
    },
  };
}

// Apply the top-ups in a check to the lines: a new rate, the extra on the
// materials part, labour unchanged. Returns new line objects and what changed.
function applyTopUps(lines, check) {
  const changes = [];
  const byIndex = new Map(((check && check.lines) || []).filter((e) => e.top_up).map((e) => [e.index, e]));
  const next = (lines || []).map((line, i) => {
    const e = byIndex.get(i);
    if (!e || !sameItem(e.item, line.item) || Math.abs(num(line.rate) - e.top_up.from_rate) > 0.005) return line;
    const qty = num(line.qty);
    const oldTotal = round2(qty * num(line.rate));
    const share = materialsShare(line);
    const labourTotal = round2(oldTotal * (1 - share));
    const newRate = e.top_up.to_rate;
    const newTotal = round2(qty * newRate);
    const l = num(line.labour); const m = num(line.materials);
    const perUnit = l + m > 0 && Math.abs((l + m) - num(line.rate)) < Math.abs((l + m) - oldTotal);
    const matTotal = round2(newTotal - labourTotal);
    changes.push({ item: line.item, from_rate: round2(line.rate), to_rate: newRate, add_ex_vat: round2(newTotal - oldTotal) });
    return {
      ...line, rate: newRate, line_total: newTotal,
      labour: perUnit && qty ? round2(labourTotal / qty) : labourTotal,
      materials: perUnit && qty ? round2(matTotal / qty) : matTotal,
    };
  });
  return { lines: next, changes, added_ex_vat: round2(changes.reduce((a, c) => a + c.add_ex_vat, 0)) };
}

// ── Search and browse (the Materials page and MAX's material_prices tool) ───
function productCard(m, { offers: withOffers = false } = {}) {
  const offers = offersFor(m.id);
  const best = pickOffer(offers);
  const live = offers.filter((o) => o.kind === 'live' && !o.suspect);
  const liveFresh = live.filter((o) => o.fresh);
  const out = {
    ...materialOut(m),
    best: best ? { supplier: best.supplier, price: best.price, price_ex_vat: best.price_ex_vat, unit: best.unit, basis: basisOf(best), age_days: best.age_days, checked_at: best.checked_at, in_stock: best.in_stock, url: best.url } : null,
    live_low: live.length ? Math.min(...live.map((o) => o.price)) : null,
    live_high: live.length ? Math.max(...live.map((o) => o.price)) : null,
    live_suppliers: [...new Set(live.map((o) => o.supplier))],
    fresh_count: liveFresh.length,
    guide_low: (() => { const g = offers.filter((o) => o.kind === 'guide'); return g.length ? Math.min(...g.map((o) => o.price)) : null; })(),
    image_url: m.image_url || (live.find((o) => o.image_url) || {}).image_url || null,
  };
  if (withOffers) out.offers = offers;
  return out;
}

function search(query, { limit = 12, category = null, live = false } = {}) {
  const hits = rank(query, { limit, category, liveOnly: !!live });
  return hits.filter((h) => h.confidence !== 'low' || hits.length <= 3).map((h) => ({ ...productCard(h.m), match: h.confidence }));
}

function product(id) {
  catalogue();
  const m = cache.byId.get(id);
  if (!m) return null;
  return productCard(m, { offers: true });
}

function categories() {
  const counts = new Map();
  for (const m of catalogue()) {
    const c = counts.get(m.category) || { name: m.category, count: 0, live: 0 };
    c.count += 1; if (m.live_prices) c.live += 1;
    counts.set(m.category, c);
  }
  return [...counts.values()].sort((a, b) => b.live - a.live || a.name.localeCompare(b.name));
}

// One category: its products, live and most recently checked first.
// "All" (no category): a spread across every category, taking turns, so the
// page shows the whole range. Sorting everything by "last checked" let one
// merchant batch fill the page — the price checker works through a category
// at a time, so "All" was 36 tins of paint.
function browse({ category = null, limit = 24, live = true } = {}) {
  const lim = Math.max(1, Math.min(120, limit));
  const list = catalogue().filter((m) => (!category || m.category === category) && (!live || m.live_prices));
  const byRecent = (a, b) => (b.live_prices ? 1 : 0) - (a.live_prices ? 1 : 0)
    || String(b.live_checked_at || '').localeCompare(String(a.live_checked_at || ''))
    || a.name.localeCompare(b.name);
  if (category) return list.sort(byRecent).slice(0, lim).map((m) => productCard(m));
  const groups = new Map();
  for (const m of list) {
    if (!groups.has(m.category)) groups.set(m.category, []);
    groups.get(m.category).push(m);
  }
  const liveCount = (g) => g.filter((m) => m.live_prices).length;
  const order = [...groups.entries()].sort((a, b) => liveCount(b[1]) - liveCount(a[1]) || a[0].localeCompare(b[0])).map(([, g]) => g.sort(byRecent));
  const out = [];
  for (let i = 0; out.length < lim; i++) {
    let any = false;
    for (const g of order) {
      if (!g[i]) continue;
      any = true;
      out.push(g[i]);
      if (out.length >= lim) break;
    }
    if (!any) break;
  }
  // Live prices ahead of guide-only ones, keeping the spread within each.
  out.sort((a, b) => (b.live_prices ? 1 : 0) - (a.live_prices ? 1 : 0));
  return out.map((m) => productCard(m));
}

// How current the live prices are, overall and per merchant.
function status() {
  ensureLoaded();
  try {
    const fresh = `SUM(CASE WHEN julianday('now') - julianday(pe.captured_at) <= ${STALE_DAYS} THEN 1 ELSE 0 END)`;
    const r = db.prepare(`SELECT COUNT(*) AS prices, COUNT(DISTINCT pe.material_id) AS products, MAX(pe.captured_at) AS newest, ${fresh} AS fresh FROM price_entries pe WHERE pe.captured_via = 'scrape' AND ${TRUSTED_SQL}`).get();
    const sup = db.prepare(`SELECT s.name AS supplier, COUNT(*) AS prices, MAX(pe.captured_at) AS newest, ${fresh} AS fresh FROM price_entries pe JOIN suppliers s ON s.id = pe.supplier_id WHERE pe.captured_via = 'scrape' AND ${TRUSTED_SQL} GROUP BY s.name ORDER BY prices DESC`).all();
    const newest = r.newest || null;
    const asUtc = (t) => (/[zZ]|[+-]\d\d:?\d\d$/.test(t) ? t : String(t).replace(' ', 'T') + 'Z');
    const days = newest ? Math.max(0, Math.floor((Date.now() - Date.parse(asUtc(newest))) / 86400000)) : null;
    const state = !r.prices ? 'none' : !r.fresh ? 'stale' : days <= 7 ? 'live' : 'ageing';
    return {
      state, live_prices: r.prices || 0, live_products: r.products || 0, fresh_prices: r.fresh || 0,
      newest_check: newest, days_since_check: days, stale_after_days: STALE_DAYS,
      suppliers: sup.map((s) => ({ supplier: s.supplier, prices: s.prices, fresh: s.fresh || 0, newest_check: s.newest })),
      note: 'Shelf prices from the merchants\' own product pages, including VAT. Estimates use them ex VAT.',
    };
  } catch (e) {
    return { state: 'none', live_prices: 0, live_products: 0, fresh_prices: 0, newest_check: null, days_since_check: null, stale_after_days: STALE_DAYS, suppliers: [] };
  }
}

// The compact form kept on the estimate (quotes.max_meta.materials): enough to
// redraw the list and re-price it later without the model.
function storedList(schedule) {
  return ((schedule && schedule.rows) || []).map((r) => ({ name: r.name, qty: r.qty, unit: r.unit, for_item: r.for_item || null, search: r.search || null, note: r.note || null }));
}

module.exports = {
  TOPPABLE_SOURCES, isToppable,
  STALE_DAYS, VAT_RATE, SUNDRIES_PCT, OUTLIER_FACTOR, MAX_MATERIALS,
  ensureLoaded, reset, search, product, categories, browse, status, matchOne, rank, offersFor, pickOffer,
  buildSchedule, checkLines, applyTopUps, normaliseList, storedList, materialsShare, unitGroup, unitsMatch,
  _internals: { tokens, normText, parseQuery, scoreMaterial, confidenceOf, sameItem, exVat },
};
