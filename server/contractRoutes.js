// ═══════════════════════════════════════════════════════════════════════════════
// CONTRACTS — server/contractRoutes.js
//
// From an estimate to a signed building contract. The builder fills in their
// business details once, picks who the client is and the job's terms, checks
// the preview and sends it; the client reads it at /c/<token>, signs it online
// and gets the signed PDF by email. Signing accepts the estimate and creates
// a job record, exactly like accepting the quote does, and — when the
// builder's account is linked to AI Trades Pilot — the signed job goes across
// (partnerRoutes.js serves it; AI Trades Pilot is nudged to collect it).
//
// The wording is contractTerms.js (UK consumer and construction law); the PDF
// is contractPdf.js. A contract is a draft until sent; sending freezes the
// document and stores its SHA-256 fingerprint, and the client signs exactly
// that version (the page sends the fingerprint back). Consumers can cancel
// within 14 days of signing, online or any other way the builder records.
//
// Builder (signed in, estimator access):
//   GET  /api/contracts/profile                 business details (+ prefill)
//   PUT  /api/contracts/profile
//   GET  /api/contracts?quote_id=               contracts, newest first (+ job, client, price)
//   POST /api/contracts            {quote_id}   start one (or return the open one)
//   GET  /api/contracts/:id                     contract + preview + checks + trail
//   PUT  /api/contracts/:id        {terms, client, site}  (site → the estimate's location)
//   POST /api/contracts/:id/send   {builder_sign_name}
//   POST /api/contracts/:id/void                withdraw an unsigned contract
//   POST /api/contracts/:id/record-cancellation {note}  client cancelled by email/phone/letter
//   GET  /api/contracts/:id/pdf
// Client (tokened link, rate-limited):
//   GET  /api/public/contracts/:token           the contract to read
//   GET  /api/public/contracts/:token/pdf|logo
//   POST /api/public/contracts/:token/viewed
//   POST /api/public/contracts/:token/sign      {name, signature | drawing, email, agree, esign, early_start, doc_hash}
//   POST /api/public/contracts/:token/cancel    {name, reason}
//
// The client signs by drawing (finger, mouse or stylus — kept as vector
// strokes, drawn into the PDF) or by typing their name. When they sign, the
// PDF is made once, kept on the data disk with its SHA-256, emailed to both,
// and that same file is "the signed copy" from then on.
// ═══════════════════════════════════════════════════════════════════════════════

const express = require('express');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const { v4: uuidv4 } = require('uuid');
const db = require('./database');
const { authMiddleware, requireEstimator } = require('./auth');
const T = require('./contractTerms');
const { renderContractPdf, ukDate } = require('./contractPdf');
const { rateLimit, clientIp } = require('./publicRateLimit');
const mailer = require('./mailer');
const { acceptQuote } = require('./quoteAcceptance');

const DATA_DIR = fs.existsSync('/data') ? '/data' : path.join(__dirname, '..', 'data');
const brandingDir = path.join(DATA_DIR, 'branding');
// Signed copies live next to the database (the persistent disk on Render).
const SIGNED_DIR = path.join(process.env.AIQS_DATA_DIR || DATA_DIR, 'contracts');

// ── Shared helpers ───────────────────────────────────────────────────────────
const parse = (s, fb) => { try { return s ? JSON.parse(s) : fb; } catch (e) { return fb; } };
const clip = (s, n) => String(s == null ? '' : s).trim().slice(0, n);

function newToken() {
  for (;;) {
    const t = crypto.randomBytes(24).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
    if (/[A-Za-z0-9]$/.test(t)) return t;
  }
}
function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  return crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

function getBranding(userId) {
  return db.prepare('SELECT * FROM user_branding WHERE user_id = ?').get(userId) || { primary_colour: '#1B2A4A', accent_colour: '#F59E0B' };
}
function getUser(userId) {
  return db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
}
function getQuote(userId, quoteId) {
  return db.prepare('SELECT * FROM quotes WHERE id = ? AND user_id = ?').get(quoteId, userId);
}
function getLines(quoteId) {
  return db.prepare('SELECT * FROM quote_lines WHERE quote_id = ? ORDER BY sort_order ASC, rowid ASC').all(quoteId);
}

function logEvent(contractId, event, actor, detail, req) {
  db.prepare('INSERT INTO contract_events (contract_id, event, actor, detail, ip, user_agent) VALUES (?, ?, ?, ?, ?, ?)').run(
    contractId, event, actor || null, detail ? String(detail).slice(0, 500) : null,
    req && actor === 'client' ? clientIp(req) : null,
    req && actor === 'client' ? String(req.headers['user-agent'] || '').slice(0, 300) || null : null,
  );
}
function eventsFor(contractId) {
  return db.prepare('SELECT event, actor, detail, ip, created_at FROM contract_events WHERE contract_id = ? ORDER BY id ASC').all(contractId);
}

// The builder's saved business details, with blanks filled from what the
// account already knows (branding, profile, VAT settings), and their defaults.
const DEFAULTS = { guarantee_months: 12, deposit_pct: 20, payment_days: 7, payment_methods: 'Bank transfer', working_hours: T.DEFAULT_TERMS.working_hours };
function loadProfile(userId) {
  const row = db.prepare('SELECT data, updated_at FROM contract_profiles WHERE user_id = ?').get(userId);
  const saved = parse(row && row.data, {});
  const user = getUser(userId) || {};
  const branding = getBranding(userId);
  let vat = null;
  try { vat = db.prepare('SELECT vat_number FROM oib_settings WHERE user_id = ?').get(userId); } catch (e) { vat = null; }
  const prefill = {
    legal_name: user.company || user.full_name || '',
    trading_name: branding.company_name || '',
    address: branding.company_address || '',
    phone: user.phone || '',
    email: user.email || '',
    vat_number: (vat && vat.vat_number) || '',
    signatory_name: user.full_name || '',
  };
  // A name that says what the business is sets the type until they choose.
  const legal = String(prefill.legal_name).trim();
  if (/\bLLP\.?$/i.test(legal)) prefill.business_type = 'llp';
  else if (/\b(ltd|limited|plc)\.?$/i.test(legal)) prefill.business_type = 'limited';
  const profile = T.normaliseProfile({ ...prefill, ...(saved.profile || {}) });
  const defaults = { ...DEFAULTS, ...(saved.defaults || {}) };
  return { profile, defaults, saved: !!row, updated_at: row ? row.updated_at : null };
}
function profileProblems(profile) {
  // The profile half of validate(): run it with a stand-in client and quote.
  const v = T.validate({ profile, terms: {}, client: { name: 'x', email: 'x@x.xx', address: 'x' }, quote: { grand_total: 1, location: 'x', currency: 'GBP' } });
  return v.errors.filter((e) => e.field.startsWith('profile.'));
}

function quoteClient(q) {
  let c = null;
  if (q.client_id) { try { c = db.prepare('SELECT * FROM estimator_clients WHERE id = ? AND user_id = ?').get(q.client_id, q.user_id); } catch (e) { c = null; } }
  return T.normaliseClient({
    name: q.client_name || (c && c.name) || '',
    email: q.client_email || (c && c.email) || '',
    phone: (c && c.phone) || '',
    address: (c && c.address) || q.location || '',
  });
}

function defaultTerms(q, defaults, client) {
  const meta = parse(q.max_meta, {}) || {};
  const deposit = Math.max(0, Math.min(100, Number(defaults.deposit_pct) || 0));
  return T.normaliseTerms({
    client_type: 'homeowner',
    jurisdiction: T.jurisdictionForPostcode(T.siteOf(q, client)) || 'EW',
    payments: deposit > 0
      ? [{ label: 'Deposit', pct: deposit, due: 'signing' }, { label: 'On completion', pct: 100 - deposit, due: 'completion' }]
      : [{ label: 'On completion', pct: 100, due: 'completion' }],
    payment_days: defaults.payment_days,
    payment_methods: defaults.payment_methods,
    working_hours: defaults.working_hours,
    guarantee_months: defaults.guarantee_months,
    exclusions: Array.isArray(meta.exclusions) ? meta.exclusions : [],
    assumptions: Array.isArray(meta.assumptions) ? meta.assumptions : [],
  });
}

function nextNumber(userId) {
  const rows = db.prepare("SELECT number FROM contracts WHERE user_id = ? AND number LIKE 'C-%'").all(userId);
  let max = 0;
  for (const r of rows) { const n = parseInt(String(r.number).slice(2), 10); if (n > max) max = n; }
  return 'C-' + String(max + 1).padStart(4, '0');
}

// The document: frozen once sent, otherwise built live from today's details.
function documentFor(c) {
  if (c.status !== 'draft' && c.document) return parse(c.document, null);
  const q = db.prepare('SELECT * FROM quotes WHERE id = ?').get(c.quote_id);
  if (!q) return null;
  const { profile } = loadProfile(c.user_id);
  return T.build({ profile, terms: parse(c.terms, {}), client: parse(c.client, {}), quote: q, lines: getLines(q.id), number: c.number, issuedAt: null });
}

// The 14 days run to the end of the 14th day after signing, UK time.
function londonDate(at) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
}
function cancelWindow(c, now = new Date()) {
  const terms = parse(c.terms, {});
  const consumer = !!(T.CLIENT_TYPES[terms.client_type] || {}).consumer;
  if (!consumer || !c.client_signed_at) return { applies: consumer, open: false, last_day: null };
  const signed = new Date(String(c.client_signed_at).replace(' ', 'T') + (String(c.client_signed_at).endsWith('Z') ? '' : 'Z'));
  const last = new Date(Date.UTC(...londonDate(signed).split('-').map((n, i) => (i === 1 ? Number(n) - 1 : Number(n)))) + 14 * 86400000);
  const lastDay = last.toISOString().slice(0, 10);
  return { applies: true, open: c.status === 'signed' && londonDate(now) <= lastDay, last_day: lastDay };
}
const dayText = (ymd) => (ymd ? new Date(ymd + 'T12:00:00Z').toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }) : '');

// Is this account linked to AI Trades Pilot (it has called the partner routes)?
function partnerState(userId, c) {
  const u = db.prepare('SELECT partner_seen_at FROM users WHERE id = ?').get(userId) || {};
  return { linked: !!u.partner_seen_at, last_seen: u.partner_seen_at || null, synced_at: c ? c.aitp_synced_at || null : null };
}

// Did the client's signed copy go by email (from the builder's own mailbox)?
// null while the emails are still going out.
function clientCopyEmailed(id) {
  try {
    const e = db.prepare("SELECT detail FROM contract_events WHERE contract_id = ? AND event = 'emailed' AND detail LIKE 'Signed copy%' ORDER BY rowid DESC LIMIT 1").get(id);
    return e ? /^Signed copy emailed/.test(e.detail) : null;
  } catch (err) { return null; }
}

function ownerShape(c) {
  const terms = parse(c.terms, {});
  return {
    id: c.id, quote_id: c.quote_id, number: c.number, status: c.status,
    client_type: c.client_type, jurisdiction: c.jurisdiction,
    terms, client: parse(c.client, {}),
    doc_hash: c.doc_hash, path: c.public_token && c.status !== 'draft' ? '/c/' + c.public_token : null,
    sent_at: c.sent_at, viewed_at: c.viewed_at,
    builder_sign_name: c.builder_sign_name, builder_signed_at: c.builder_signed_at,
    client_sign_name: c.client_sign_name, client_signed_at: c.client_signed_at, client_sign_email: c.client_sign_email,
    client_signature: c.client_signed_at ? { method: drawingOf(c) ? 'drawn' : 'typed', text: c.client_signature, drawing: drawingOf(c) } : null,
    signed_copy: c.signed_pdf_hash ? { sha256: c.signed_pdf_hash, kept_at: c.signed_pdf_stored_at, client_emailed: clientCopyEmailed(c.id) } : null,
    early_start: !!c.early_start,
    cancelled_at: c.cancelled_at, cancelled_by: c.cancelled_by, cancel_note: c.cancel_note,
    job_id: c.job_id, aitp_synced_at: c.aitp_synced_at,
    cancellation: cancelWindow(c),
    created_at: c.created_at, updated_at: c.updated_at,
  };
}

// Tell AI Trades Pilot a signed contract is waiting (best effort; it also
// checks on its own). Only for accounts that have linked.
function nudgePartner(userId) {
  const key = process.env.SUPER_BRAIN_KEY;
  if (!key || typeof fetch !== 'function') return;
  const u = db.prepare('SELECT partner_seen_at FROM users WHERE id = ?').get(userId);
  if (!u || !u.partner_seen_at) return;
  const base = (process.env.AITP_URL || 'https://app.aitradespilot.com').replace(/\/+$/, '');
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 6000);
  fetch(base + '/api/aiqs/peer/contracts-changed', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-brain-key': key, 'x-brain-app': process.env.SUPER_BRAIN_APP_ID || 'aiqs-portal' },
    body: JSON.stringify({ aiqs_user_id: userId }),
    signal: ctl.signal,
  }).catch(() => {}).finally(() => clearTimeout(timer));
}

// ── A drawn signature ─────────────────────────────────────────────────────────
// Strokes of x,y pairs in a 1000×400 box, as the signing page records them.
// Checked and rounded here, so the PDF and the pages only ever draw numbers.
const DRAW_W = 1000;
const DRAW_H = 400;
function readDrawing(raw) {
  if (raw == null || raw === '') return { strokes: null };
  if (!Array.isArray(raw) || !raw.length || raw.length > 80) return { error: true };
  let points = 0;
  let ink = 0;
  const strokes = [];
  for (const s of raw) {
    if (!Array.isArray(s) || s.length < 2 || s.length % 2 || s.length > 3000) return { error: true };
    const out = [];
    for (let i = 0; i < s.length; i += 2) {
      const x = Number(s[i]);
      const y = Number(s[i + 1]);
      if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x > DRAW_W || y > DRAW_H) return { error: true };
      const rx = Math.round(x * 10) / 10;
      const ry = Math.round(y * 10) / 10;
      if (out.length) ink += Math.hypot(rx - out[out.length - 2], ry - out[out.length - 1]);
      out.push(rx, ry);
    }
    points += out.length / 2;
    strokes.push(out);
  }
  if (points > 5000) return { error: true };
  if (ink < 120) return { tooSmall: true }; // a dot or a tick, not a signature
  return { strokes };
}
const drawingOf = (c) => {
  const s = parse(c && c.client_signature_drawing, null);
  return Array.isArray(s) && s.length ? s : null;
};

// ── The signed copy ───────────────────────────────────────────────────────────
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
function signedFilePath(rel) {
  if (!rel) return null;
  const file = path.resolve(SIGNED_DIR, rel);
  return file.startsWith(path.resolve(SIGNED_DIR) + path.sep) ? file : null;
}
// The stored PDF, only if it is still byte-for-byte what was stored.
function storedCopy(c) {
  const file = signedFilePath(c.signed_pdf_file);
  if (!file || !c.signed_pdf_hash) return null;
  try {
    const buf = fs.readFileSync(file);
    if (sha256(buf) === c.signed_pdf_hash) return buf;
    console.error('[contracts] signed copy of ' + c.id + ' does not match its fingerprint');
  } catch (e) {
    if (e.code !== 'ENOENT') console.error('[contracts] signed copy:', e.message);
  }
  return null;
}
function storeSignedCopy(c, buf) {
  const rel = path.join(String(c.user_id).replace(/[^A-Za-z0-9_-]/g, '_'), c.id.replace(/[^A-Za-z0-9_-]/g, '_') + '-signed.pdf');
  const file = signedFilePath(rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file + '.tmp', buf);
  fs.renameSync(file + '.tmp', file);
  const hash = sha256(buf);
  db.prepare('UPDATE contracts SET signed_pdf_file = ?, signed_pdf_hash = ?, signed_pdf_stored_at = CURRENT_TIMESTAMP WHERE id = ?').run(rel, hash, c.id);
  logEvent(c.id, 'stored', 'system', 'Signed copy kept · SHA-256 ' + hash.slice(0, 16) + '…');
  return hash;
}

// A signed contract's PDF is the copy kept when it was signed; anything else
// (a draft, one out for signature, a cancelled one) is drawn as it is now.
async function pdfFor(c, doc) {
  if (c.status === 'signed') {
    const kept = storedCopy(c);
    if (kept) return kept;
  }
  return renderContractPdf({ doc, contract: { ...c, client_signature_drawing: drawingOf(c) }, branding: getBranding(c.user_id), events: eventsFor(c.id) });
}

// ═══ Builder routes ══════════════════════════════════════════════════════════
const router = express.Router();
router.use(authMiddleware, requireEstimator);

router.get('/profile', (req, res) => {
  const p = loadProfile(req.user.id);
  res.json({ ...p, problems: profileProblems(p.profile), business_types: T.BUSINESS_TYPES });
});

router.put('/profile', (req, res) => {
  try {
    const b = req.body || {};
    const profile = T.normaliseProfile(b.profile || {});
    const d = b.defaults || {};
    const defaults = {
      guarantee_months: Math.max(0, Math.min(120, Math.round(Number(d.guarantee_months) || 0))),
      deposit_pct: Math.max(0, Math.min(100, Number(d.deposit_pct) || 0)),
      payment_days: Math.max(1, Math.min(60, Math.round(Number(d.payment_days) || 7))),
      payment_methods: clip(d.payment_methods, 160) || DEFAULTS.payment_methods,
      working_hours: clip(d.working_hours, 160) || DEFAULTS.working_hours,
    };
    db.prepare(`INSERT INTO contract_profiles (user_id, data, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(user_id) DO UPDATE SET data = excluded.data, updated_at = CURRENT_TIMESTAMP`).run(req.user.id, JSON.stringify({ profile, defaults }));
    const p = loadProfile(req.user.id);
    res.json({ ...p, problems: profileProblems(p.profile), business_types: T.BUSINESS_TYPES });
  } catch (err) {
    console.error('[contracts] profile save:', err);
    res.status(500).json({ error: 'Could not save your business details.' });
  }
});

// The list: each contract with the job, client and price it is for — from the
// frozen document once sent, from the estimate while it is a draft.
router.get('/', (req, res) => {
  const cols = `c.*, q.project_name AS q_project, q.quote_number AS q_number, q.grand_total AS q_total, q.currency AS q_currency, q.location AS q_location`;
  const rows = req.query.quote_id
    ? db.prepare(`SELECT ${cols} FROM contracts c LEFT JOIN quotes q ON q.id = c.quote_id WHERE c.user_id = ? AND c.quote_id = ? ORDER BY c.created_at DESC`).all(req.user.id, String(req.query.quote_id))
    : db.prepare(`SELECT ${cols} FROM contracts c LEFT JOIN quotes q ON q.id = c.quote_id WHERE c.user_id = ? ORDER BY COALESCE(c.client_signed_at, c.sent_at, c.created_at) DESC LIMIT 300`).all(req.user.id);
  const contracts = rows.map((c) => {
    const doc = c.status !== 'draft' ? parse(c.document, null) : null;
    const client = parse(c.client, {});
    return {
      ...ownerShape(c),
      project_name: (doc && doc.project_name) || c.q_project || null,
      quote_number: c.q_number || null,
      site: (doc && doc.site) || c.q_location || null,
      client_display: (doc && doc.parties.client.display) || client.company || client.name || null,
      total: doc ? doc.price.total : c.q_total,
      currency: (doc && doc.price.currency) || c.q_currency || 'GBP',
    };
  });
  res.json({ contracts, partner: partnerState(req.user.id) });
});

router.post('/', (req, res) => {
  try {
    const q = getQuote(req.user.id, String((req.body || {}).quote_id || ''));
    if (!q) return res.status(404).json({ error: 'Estimate not found.' });
    const open = db.prepare("SELECT * FROM contracts WHERE user_id = ? AND quote_id = ? AND status IN ('draft','sent','signed') ORDER BY created_at DESC LIMIT 1").get(req.user.id, q.id);
    if (open) return res.json({ contract: ownerShape(open), existing: true });
    const { defaults } = loadProfile(req.user.id);
    const client = quoteClient(q);
    const terms = defaultTerms(q, defaults, client);
    const id = uuidv4();
    db.prepare(`INSERT INTO contracts (id, user_id, quote_id, number, status, client_type, jurisdiction, terms, client)
      VALUES (?, ?, ?, ?, 'draft', ?, ?, ?, ?)`).run(id, req.user.id, q.id, nextNumber(req.user.id), terms.client_type, terms.jurisdiction, JSON.stringify(terms), JSON.stringify(client));
    logEvent(id, 'created', 'builder', 'From ' + (q.quote_number || 'the estimate'));
    res.status(201).json({ contract: ownerShape(db.prepare('SELECT * FROM contracts WHERE id = ?').get(id)) });
  } catch (err) {
    console.error('[contracts] create:', err);
    res.status(500).json({ error: 'Could not start the contract.' });
  }
});

function ownContract(req, res) {
  const c = db.prepare('SELECT * FROM contracts WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id);
  if (!c) { res.status(404).json({ error: 'Contract not found.' }); return null; }
  return c;
}

router.get('/:id', (req, res) => {
  try {
    const c = ownContract(req, res);
    if (!c) return;
    const q = db.prepare('SELECT * FROM quotes WHERE id = ?').get(c.quote_id);
    const { profile } = loadProfile(req.user.id);
    const doc = documentFor(c);
    const check = q ? T.validate({ profile, terms: parse(c.terms, {}), client: parse(c.client, {}), quote: q }) : { ok: false, errors: [{ field: 'quote', message: 'The estimate this contract came from has been deleted.' }], warnings: [] };
    res.json({
      contract: ownerShape(c),
      document: doc,
      check: { ok: check.ok, errors: check.errors, warnings: check.warnings, upfront_pct: check.upfront_pct },
      notes: doc ? T.builderNotes(doc) : [],
      events: eventsFor(c.id),
      quote: q ? { id: q.id, quote_number: q.quote_number, project_name: q.project_name, grand_total: q.grand_total, status: q.status, location: q.location, client_email: q.client_email } : null,
      // Where the work is, and where that came from: the estimate's site
      // address, or (none given) the client's own address.
      site: q ? { address: T.siteOf(q, parse(c.client, {})), from: String(q.location || '').trim() ? 'estimate' : 'client' } : null,
      partner: partnerState(req.user.id, c),
      options: { client_types: T.CLIENT_TYPES, jurisdictions: T.JURISDICTIONS, building_control: Object.keys(T.BUILDING_CONTROL) },
    });
  } catch (err) {
    console.error('[contracts] get:', err);
    res.status(500).json({ error: 'Could not load the contract.' });
  }
});

router.put('/:id', (req, res) => {
  try {
    const c = ownContract(req, res);
    if (!c) return;
    if (!['draft', 'sent'].includes(c.status)) return res.status(409).json({ error: 'A ' + c.status + ' contract cannot be changed.' });
    const b = req.body || {};
    const terms = T.normaliseTerms({ ...parse(c.terms, {}), ...(b.terms || {}) });
    const client = T.normaliseClient({ ...parse(c.client, {}), ...(b.client || {}) });
    // The site address lives on the estimate (one place for the estimate,
    // the contract and the job it becomes).
    const q = getQuote(req.user.id, c.quote_id);
    if (q && typeof b.site === 'string') {
      const site = T.normaliseClient({ address: b.site }).address;
      if (site !== String(q.location || '')) {
        db.prepare('UPDATE quotes SET location = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(site || null, q.id);
        q.location = site;
      }
    }
    // The law follows the site's postcode until the builder picks it by hand.
    if (!terms.jurisdiction_set) {
      const law = T.jurisdictionForPostcode(T.siteOf(q, client));
      if (law) terms.jurisdiction = law;
    }
    db.prepare(`UPDATE contracts SET terms = ?, client = ?, client_type = ?, jurisdiction = ?, status = 'draft', document = NULL, doc_hash = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ?`)
      .run(JSON.stringify(terms), JSON.stringify(client), terms.client_type, terms.jurisdiction, c.id);
    if (c.status === 'sent') logEvent(c.id, 'edited', 'builder', 'Changed after sending — the link shows it is being updated until it is sent again');
    res.json({ contract: ownerShape(db.prepare('SELECT * FROM contracts WHERE id = ?').get(c.id)) });
  } catch (err) {
    console.error('[contracts] update:', err);
    res.status(500).json({ error: 'Could not save the contract.' });
  }
});

router.post('/:id/send', async (req, res) => {
  try {
    const c = ownContract(req, res);
    if (!c) return;
    if (!['draft', 'sent'].includes(c.status)) return res.status(409).json({ error: 'This contract is ' + c.status + '.' });
    const q = db.prepare('SELECT * FROM quotes WHERE id = ?').get(c.quote_id);
    if (!q) return res.status(404).json({ error: 'The estimate this contract came from has been deleted.' });
    const { profile } = loadProfile(req.user.id);
    const terms = parse(c.terms, {});
    const client = parse(c.client, {});
    const check = T.validate({ profile, terms, client, quote: q });
    if (!check.ok) return res.status(422).json({ error: 'Some details are missing.', errors: check.errors, warnings: check.warnings });
    const signName = clip((req.body || {}).builder_sign_name, 120);
    if (!signName) return res.status(400).json({ error: 'Type your name to sign for the business.' });

    const issuedAt = new Date().toISOString();
    const doc = T.build({ profile, terms, client, quote: q, lines: getLines(q.id), number: c.number, issuedAt });
    const hash = T.hashDocument(doc);
    const token = c.public_token || newToken();
    const resend = !!c.sent_at;
    db.prepare(`UPDATE contracts SET status = 'sent', document = ?, doc_hash = ?, public_token = ?, sent_at = CURRENT_TIMESTAMP,
      builder_sign_name = ?, builder_signed_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = ?`)
      .run(JSON.stringify(doc), hash, token, signName, c.id);
    if (q.status === 'draft') db.prepare("UPDATE quotes SET status = 'sent', sent_at = COALESCE(sent_at, CURRENT_TIMESTAMP), updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(q.id);
    // The site came from the client's address: put it on the estimate too.
    if (!String(q.location || '').trim() && doc.site) db.prepare('UPDATE quotes SET location = ? WHERE id = ?').run(doc.site, q.id);
    logEvent(c.id, resend ? 'resent' : 'sent', 'builder', 'Signed for the business by ' + signName + ' and sent to ' + client.email);

    const link = mailer.BASE_URL + '/c/' + token;
    const who = doc.parties.builder.short || doc.parties.builder.name;
    const mail = await mailer.sendMail({
      userId: req.user.id,
      type: 'contract_send',
      to: client.email,
      subject: 'Your building contract from ' + who + (doc.project_name ? ' — ' + doc.project_name : ''),
      heading: 'Your contract is ready to sign',
      paragraphs: [
        who + ' has sent you the contract for ' + (doc.project_name ? '"' + doc.project_name + '"' : 'your building work') + ' at ' + doc.site + '.',
        'Contract price: ' + T.money(doc.price.total, doc.price.currency) + '. Please read it carefully — the key information is at the top — then sign it online. You can download a copy first.',
        doc.applies.cancellation_rights ? 'You will have 14 days after signing to change your mind and cancel, without giving a reason.' : null,
      ].filter(Boolean),
      ctaText: 'Read and sign the contract',
      ctaUrl: link,
    });
    const fresh = db.prepare('SELECT * FROM contracts WHERE id = ?').get(c.id);
    res.json({ contract: ownerShape(fresh), path: '/c/' + token, url: link, delivery: mail.delivery, emailed_to: mail.delivery === 'email' ? client.email : null, email_problem: client.email && mail.delivery !== 'email' ? mail.reason || 'SEND_FAILED' : null, warnings: check.warnings });
  } catch (err) {
    console.error('[contracts] send:', err);
    res.status(500).json({ error: 'Could not send the contract.' });
  }
});

router.post('/:id/void', (req, res) => {
  const c = ownContract(req, res);
  if (!c) return;
  if (!['draft', 'sent'].includes(c.status)) return res.status(409).json({ error: 'Only an unsigned contract can be withdrawn.' });
  db.prepare("UPDATE contracts SET status = 'void', updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(c.id);
  logEvent(c.id, 'void', 'builder', clip((req.body || {}).note, 300) || null);
  res.json({ contract: ownerShape(db.prepare('SELECT * FROM contracts WHERE id = ?').get(c.id)) });
});

// The client cancelled another way (email, phone, letter) — record it.
router.post('/:id/record-cancellation', (req, res) => {
  const c = ownContract(req, res);
  if (!c) return;
  if (c.status !== 'signed') return res.status(409).json({ error: 'Only a signed contract can be cancelled.' });
  const note = clip((req.body || {}).note, 500) || 'Recorded by the builder';
  cancelContract(c, 'builder', note);
  res.json({ contract: ownerShape(db.prepare('SELECT * FROM contracts WHERE id = ?').get(c.id)) });
});

router.get('/:id/pdf', async (req, res) => {
  try {
    const c = ownContract(req, res);
    if (!c) return;
    const doc = documentFor(c);
    if (!doc) return res.status(404).json({ error: 'The estimate this contract came from has been deleted.' });
    const buf = await pdfFor(c, doc);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'attachment; filename="Contract ' + (c.number || '') + '.pdf"');
    res.end(buf);
  } catch (err) {
    console.error('[contracts] pdf:', err);
    if (!res.headersSent) res.status(500).json({ error: 'Could not make the PDF.' });
  }
});

// Cancelling: the contract, the job it made (if nothing has happened on it),
// the builder's bell, and emails to both — the client's is the acknowledgement
// the law asks for, on a durable medium, straight away.
function cancelContract(c, by, note, req) {
  db.prepare("UPDATE contracts SET status = 'cancelled', cancelled_at = CURRENT_TIMESTAMP, cancelled_by = ?, cancel_note = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?")
    .run(by === 'client' ? 'client' : 'builder', note || null, c.id);
  logEvent(c.id, 'cancelled', by === 'client' ? 'client' : 'builder', (by === 'client' ? 'Cancelled by the client online' : 'Client cancellation recorded by the builder') + (note ? ': ' + note : ''), req);
  if (c.job_id) { try { db.prepare("UPDATE estimator_jobs SET status = 'cancelled', updated_at = CURRENT_TIMESTAMP WHERE id = ? AND status = 'planned'").run(c.job_id); } catch (e) { /* keep going */ } }
  const doc = parse(c.document, null);
  const client = parse(c.client, {});
  const who = doc ? doc.parties.builder.short || doc.parties.builder.name : 'Your builder';
  db.prepare('INSERT INTO user_messages (id, user_id, message) VALUES (?, ?, ?)').run(uuidv4(), c.user_id,
    'Contract ' + (c.number || '') + (doc && doc.project_name ? ' ("' + doc.project_name + '")' : '') + ' was cancelled' + (by === 'client' ? ' by your client within the 14-day cancellation period' : '') + '. Any money paid must be refunded within 14 days.');
  const owner = getUser(c.user_id);
  // The client's acknowledgement first (from the builder's own mailbox, or
  // not at all), then the builder's note, which says whether it went.
  (async () => {
    let ack = null;
    if (client.email && by === 'client') {
      ack = await mailer.sendMail({
        userId: c.user_id, type: 'contract_cancel_ack', to: client.email,
        subject: 'We have received your cancellation — contract ' + (c.number || ''),
        heading: 'Your contract is cancelled',
        paragraphs: [
          'This confirms that we received your cancellation of contract ' + (c.number || '') + (doc ? ' for building work at ' + doc.site : '') + ' on ' + ukDate(new Date().toISOString()) + '.',
          'We will refund any payment you have made within 14 days, using the same payment method unless you agree otherwise.' + (c.early_start ? ' As you asked us to start work within the cancellation period, we may deduct a fair amount for any work done up to today.' : ''),
          'Please keep this email for your records. — ' + who,
        ],
      }).catch(() => null);
    }
    const ackMissing = by === 'client' && !(ack && ack.delivery === 'email');
    await mailer.sendMail({
      userId: c.user_id, platform: true, type: 'contract_cancelled', to: owner && owner.email,
      subject: 'Contract ' + (c.number || '') + ' was cancelled',
      heading: 'A contract was cancelled',
      paragraphs: [
        (client.name || 'Your client') + ' cancelled contract ' + (c.number || '') + (doc && doc.project_name ? ' for "' + doc.project_name + '"' : '') + (note ? ' (' + note + ')' : '') + '.',
        'Under the cancellation rules, refund anything they have paid within 14 days of today. If you started work at their request within the 14 days, you can keep or charge a fair amount for the work done up to now.',
        ackMissing ? 'We have not emailed them a confirmation, because ' + (client.email ? 'your own email is not connected (Settings → Branding)' : 'there is no email address for them') + '. Please confirm the cancellation to them yourself today, in writing they can keep.' : null,
      ].filter(Boolean),
      ctaText: 'Open the contract', ctaUrl: mailer.BASE_URL + '/estimates/' + c.quote_id + '/contract',
    }).catch(() => {});
    if (by === 'client') logEvent(c.id, 'emailed', 'system', ackMissing ? 'Cancellation confirmation not emailed to the client — the builder was asked to confirm it themselves' : 'Cancellation confirmation emailed to ' + client.email);
  })().catch(() => {});
  nudgePartner(c.user_id);
}

// ═══ Client routes (tokened) ═════════════════════════════════════════════════
const publicRouter = express.Router();
publicRouter.use(rateLimit({ windowMs: 60_000, max: 60 }));
const postLimit = rateLimit({ windowMs: 60_000, max: 10 });

function findByToken(token) {
  if (!token || typeof token !== 'string' || token.length < 16) return null;
  const c = db.prepare('SELECT * FROM contracts WHERE public_token = ?').get(token);
  if (!c || !safeEqual(c.public_token || '', token)) return null;
  return c;
}
function gone(c, res) {
  if (!c) { res.status(404).json({ error: 'This link is not valid.' }); return true; }
  if (c.status === 'void') { res.status(410).json({ error: 'This contract has been withdrawn by the builder.', code: 'VOID' }); return true; }
  if (c.status === 'draft') { res.status(409).json({ error: 'The builder is updating this contract. You will get a new email when it is ready to sign.', code: 'UPDATING' }); return true; }
  return false;
}

publicRouter.get('/:token', (req, res) => {
  try {
    const c = findByToken(req.params.token);
    if (gone(c, res)) return;
    const doc = parse(c.document, null);
    const b = getBranding(c.user_id);
    res.json({
      status: c.status, number: c.number, doc_hash: c.doc_hash, document: doc,
      sent_at: c.sent_at,
      builder: { sign_name: c.builder_sign_name, signed_at: c.builder_signed_at },
      signed: c.client_signed_at ? { name: c.client_sign_name, signature: c.client_signature, drawing: drawingOf(c), at: c.client_signed_at, early_start: !!c.early_start } : null,
      cancellation: cancelWindow(c),
      cancelled: c.cancelled_at ? { at: c.cancelled_at, by: c.cancelled_by } : null,
      branding: { primary_colour: b.primary_colour || '#1B2A4A', accent_colour: b.accent_colour || '#F59E0B', has_logo: !!b.logo_filename, company_name: b.company_name || (doc && doc.parties.builder.short) },
      // Copies are emailed only from the builder's own mailbox; when it isn't
      // connected the page says "download your copy" instead.
      copy_by_email: mailer.canSend(c.user_id),
    });
  } catch (err) {
    console.error('[contracts] public get:', err);
    res.status(500).json({ error: 'Could not load the contract.' });
  }
});

publicRouter.get('/:token/logo', (req, res) => {
  const c = findByToken(req.params.token);
  if (!c) return res.status(404).end();
  const b = getBranding(c.user_id);
  if (!b.logo_filename) return res.status(404).end();
  const file = path.join(brandingDir, path.basename(b.logo_filename));
  if (!fs.existsSync(file)) return res.status(404).end();
  res.setHeader('Content-Type', b.logo_mime || 'image/png');
  res.setHeader('Cache-Control', 'public, max-age=3600');
  fs.createReadStream(file).pipe(res);
});

publicRouter.get('/:token/pdf', async (req, res) => {
  try {
    const c = findByToken(req.params.token);
    if (gone(c, res)) return;
    const buf = await pdfFor(c, parse(c.document, null));
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'attachment; filename="Contract ' + (c.number || '') + '.pdf"');
    res.end(buf);
  } catch (err) {
    console.error('[contracts] public pdf:', err);
    if (!res.headersSent) res.status(500).json({ error: 'Could not make the PDF.' });
  }
});

publicRouter.post('/:token/viewed', postLimit, (req, res) => {
  const c = findByToken(req.params.token);
  if (!c || c.status !== 'sent') return res.json({ ok: true });
  if (!c.viewed_at) {
    db.prepare('UPDATE contracts SET viewed_at = CURRENT_TIMESTAMP WHERE id = ?').run(c.id);
    logEvent(c.id, 'viewed', 'client', null, req);
  }
  res.json({ ok: true });
});

publicRouter.post('/:token/sign', postLimit, async (req, res) => {
  try {
    const c = findByToken(req.params.token);
    if (gone(c, res)) return;
    if (c.status !== 'sent') return res.status(409).json({ error: c.status === 'signed' ? 'This contract has already been signed.' : 'This contract can no longer be signed.' });
    const b = req.body || {};
    if (!b.doc_hash || b.doc_hash !== c.doc_hash) return res.status(409).json({ error: 'The contract has changed since you opened it. Please reload the page and read the new version.', code: 'CHANGED' });
    const name = clip(b.name, 160);
    const email = clip(b.email, 160).toLowerCase() || null;
    if (!name) return res.status(400).json({ error: 'Please enter your full name.' });
    // Drawn or typed. A drawn one keeps the name as its text, for anything
    // that shows a signature as words (the job record, AI Trades Pilot).
    const drawn = readDrawing(b.drawing);
    if (drawn.error) return res.status(400).json({ error: 'Your signature could not be read. Please clear it and sign again.' });
    if (drawn.tooSmall) return res.status(400).json({ error: 'Please draw your full signature in the box.' });
    const signature = drawn.strokes ? name : clip(b.signature, 160);
    if (!signature) return res.status(400).json({ error: 'Please sign in the box, or type your name to sign.' });
    if (b.agree !== true) return res.status(400).json({ error: 'Please tick to confirm you have read and agree to the contract.' });
    if (b.esign !== true) return res.status(400).json({ error: 'Please tick to agree to sign electronically.' });
    const doc = parse(c.document, null);
    const earlyStart = !!(doc && doc.early_start_offered && b.early_start === true);
    const ip = clientIp(req);
    const ua = String(req.headers['user-agent'] || '').slice(0, 500) || null;

    const q = db.prepare('SELECT * FROM quotes WHERE id = ?').get(c.quote_id);
    let jobId = q ? q.job_id || null : null;
    const sign = db.transaction(() => {
      const r = db.prepare(`UPDATE contracts SET status = 'signed', client_sign_name = ?, client_signature = ?, client_signature_drawing = ?, client_sign_email = ?, client_signed_at = CURRENT_TIMESTAMP,
        client_ip = ?, client_user_agent = ?, early_start = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND status = 'sent'`)
        .run(name, signature, drawn.strokes ? JSON.stringify(drawn.strokes) : null, email || (parse(c.client, {}).email || null), ip, ua, earlyStart ? 1 : 0, c.id);
      if (!r.changes) throw Object.assign(new Error('already signed'), { code: 'RACE' });
      logEvent(c.id, 'signed', 'client', name + (drawn.strokes ? ' drew their signature' : ' typed "' + signature + '"') + (email ? ' (' + email + ')' : '') + '; fingerprint ' + c.doc_hash.slice(0, 16) + '…', req);
      if (doc && doc.applies.cancellation_rights) logEvent(c.id, earlyStart ? 'early_start' : 'no_early_start', 'client', earlyStart ? 'Asked for work to start within the 14 days and acknowledged they will pay for work done if they cancel' : 'Work will not start until the 14 days have passed', req);
    });
    sign();

    if (q && q.status !== 'accepted') {
      jobId = acceptQuote(q, {
        name, email, signature, ip, ua,
        jobFields: { name: q.project_name || (doc && doc.project_name) || 'Job from contract ' + c.number, location: doc && doc.site, client_name: q.client_name || name, client_phone: parse(c.client, {}).phone },
        jobNote: 'Created when contract ' + c.number + ' was signed.',
        budgetNote: 'Seeded from the estimate signed under contract ' + c.number + '.',
        message: name + ' signed contract ' + c.number + (doc && doc.project_name ? ' for "' + doc.project_name + '"' : '') + ' (' + T.money(doc ? doc.price.total : q.grand_total) + ').'
          + (partnerState(c.user_id).linked ? ' It is on its way to your jobs in AI Trades Pilot.' : '')
          + (doc && doc.applies.cancellation_rights ? (earlyStart ? ' They asked you to start within the 14-day cancellation period.' : ' Do not start before ' + dayText(cancelWindow({ ...c, client_signed_at: new Date().toISOString(), status: 'signed' }).last_day) + ' — the 14-day cancellation period.') : ''),
      });
    } else {
      db.prepare('INSERT INTO user_messages (id, user_id, message) VALUES (?, ?, ?)').run(uuidv4(), c.user_id, name + ' signed contract ' + c.number + '.');
    }
    if (jobId) db.prepare('UPDATE contracts SET job_id = ? WHERE id = ?').run(jobId, c.id);

    const fresh = db.prepare('SELECT * FROM contracts WHERE id = ?').get(c.id);
    const win = cancelWindow(fresh);
    res.json({ ok: true, signed_at: fresh.client_signed_at, cancellation: win, copy_by_email: !!((email || parse(c.client, {}).email) && mailer.canSend(c.user_id)) });

    // After the response: make the signed copy once and keep it, then send
    // those same bytes to both (the client's is the confirmation on a durable
    // medium), and tell AI Trades Pilot.
    (async () => {
      try {
        const pdf = await pdfFor(fresh, doc);
        try { storeSignedCopy(fresh, pdf); } catch (e) { console.error('[contracts] keeping the signed copy:', e.message); logEvent(c.id, 'store_failed', 'system', 'The signed copy could not be kept on the server; it is rebuilt from the record when downloaded.'); }
        const file = { filename: 'Contract ' + c.number + ' (signed).pdf', content: pdf, contentType: 'application/pdf' };
        const who = doc.parties.builder.short || doc.parties.builder.name;
        const to = email || parse(c.client, {}).email;
        const r1 = await mailer.sendMail({
          userId: c.user_id, type: 'contract_signed_client', to,
          subject: 'Your signed contract with ' + who + ' — ' + c.number,
          heading: 'Thank you — your contract is signed',
          paragraphs: [
            'Your signed copy of contract ' + c.number + (doc.project_name ? ' for "' + doc.project_name + '"' : '') + ' is attached. Please keep it.',
            win.applies ? 'Your right to cancel: you can cancel without giving a reason until the end of ' + dayText(win.last_day) + '. Reply to this email, use the link below, or use the cancellation form in the contract.' : null,
            win.applies ? (earlyStart ? 'You asked us to start work within those 14 days. If you then cancel, you will pay for the work done up to the time you tell us.' : 'We will not start work until the 14 days have passed.') : null,
          ].filter(Boolean),
          ctaText: 'View your contract', ctaUrl: mailer.BASE_URL + '/c/' + c.public_token,
          attachments: [file],
        });
        const copyMissing = r1.delivery !== 'email';
        const missingWhy = !to ? 'there is no email address for them'
          : r1.reason === 'NOT_CONNECTED' ? 'your own email is not connected (Settings → Branding)'
          : 'your email could not send it';
        const owner = getUser(c.user_id);
        await mailer.sendMail({
          userId: c.user_id, platform: true, type: 'contract_signed', to: owner && owner.email,
          subject: name + ' signed contract ' + c.number,
          heading: 'Your contract has been signed',
          paragraphs: [
            name + ' signed contract ' + c.number + (doc.project_name ? ' for "' + doc.project_name + '"' : '') + ' — ' + T.money(doc.price.total, doc.price.currency) + '. The signed copy is attached.'
              + (partnerState(c.user_id).linked ? ' The job will appear in AI Trades Pilot shortly, with the client, the price, the payment stages and this contract.' : ''),
            win.applies ? (earlyStart ? 'They asked you to start within the 14-day cancellation period. They can still cancel until the end of ' + dayText(win.last_day) + ', paying for work done up to then.' : 'Do not start work before the cancellation period ends (the end of ' + dayText(win.last_day) + ') — if they cancel in that time they owe nothing.') : null,
            copyMissing ? 'Your client has NOT been emailed their signed copy, because ' + missingWhy + '. Please send them the attached copy today — they are entitled to a copy they can keep. (They can also download it from the signing page.)' : null,
          ].filter(Boolean),
          ctaText: 'Open the contract', ctaUrl: mailer.BASE_URL + '/estimates/' + c.quote_id + '/contract',
          attachments: [file],
        });
        logEvent(c.id, 'emailed', 'system', copyMissing ? 'Signed copy not emailed to the client (' + missingWhy + ') — the builder was sent it to pass on' : 'Signed copy emailed to ' + to);
      } catch (e) {
        console.error('[contracts] signed emails:', e.message);
      }
      nudgePartner(c.user_id);
    })();
  } catch (err) {
    if (err && err.code === 'RACE') return res.status(409).json({ error: 'This contract has already been signed.' });
    console.error('[contracts] sign:', err);
    if (!res.headersSent) res.status(500).json({ error: 'Could not record your signature. Please try again.' });
  }
});

publicRouter.post('/:token/cancel', postLimit, (req, res) => {
  try {
    const c = findByToken(req.params.token);
    if (gone(c, res)) return;
    if (c.status !== 'signed') return res.status(409).json({ error: c.status === 'cancelled' ? 'This contract has already been cancelled.' : 'This contract has not been signed.' });
    const win = cancelWindow(c);
    if (!win.applies) return res.status(409).json({ error: 'This is a business contract, so there is no 14-day right to cancel. Please contact the builder.' });
    if (!win.open) return res.status(409).json({ error: 'The 14-day cancellation period ended on ' + dayText(win.last_day) + '. Please contact the builder.' });
    const name = clip((req.body || {}).name, 160);
    if (!name) return res.status(400).json({ error: 'Please enter your name.' });
    const reason = clip((req.body || {}).reason, 400);
    cancelContract(c, 'client', name + (reason ? ' — ' + reason : ''), req);
    res.json({ ok: true, cancelled_at: new Date().toISOString() });
  } catch (err) {
    console.error('[contracts] cancel:', err);
    res.status(500).json({ error: 'Could not record the cancellation. Please email the builder instead.' });
  }
});

// The open (sent or signed) contract for a quote, for the quote page and the
// estimate editor.
function liveContractForQuote(quoteId) {
  return db.prepare("SELECT * FROM contracts WHERE quote_id = ? AND status IN ('sent','signed') ORDER BY created_at DESC LIMIT 1").get(quoteId);
}

module.exports = { router, publicRouter, liveContractForQuote, cancelWindow, documentFor, ownerShape, nudgePartner, pdfFor, readDrawing, SIGNED_DIR };
