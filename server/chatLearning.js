// ═══════════════════════════════════════════════════════════════════════════════
// LEARN FROM CHATS — server/chatLearning.js
//
// The assistants get better from what people actually ask the portal's AI
// Chat, with a person in the loop:
//
//   1. COLLECT  After a reply to a question about AI QS itself (products,
//               prices, the account, how to do something in the portal), or a
//               message that says the last reply was wrong, a cheap model
//               check asks: was it answered, was the answer in the facts, did
//               the person correct it? A gap becomes an event. Turns the price
//               filter answered with the canned MAX reply are logged too, so
//               the filter can be seen to be catching the right things.
//   2. GROUP    Weekly, or when an admin asks, the open events are grouped by
//               topic and an answer is drafted for each from the product facts.
//   3. REVIEW   Admin → Chat learning: approve (editing the answer first if
//               need be), reject, or mark as already covered; and choose
//               whether the answer is for the portal chat only or the website
//               chatbot too. A bell notification says when some are waiting.
//   4. USE      Approved answers that match the question are added to the
//               assistant's prompt — a few at a time, each kept short. The
//               website chatbot gets only the ones marked "website too".
//
// Nothing is ever applied without approval. What is stored has personal
// details stripped first (emails, phone numbers, postcodes, street addresses,
// long numbers, and the asking account's own name and company), and who asked
// is kept only as a salted hash — enough to count how many different people
// asked, never enough to say who.
//
// Every step is best-effort: a failure here never fails or slows a chat turn.
// CHAT_LEARNING=0 switches the collecting off.
// ═══════════════════════════════════════════════════════════════════════════════

const crypto = require('crypto');
const facts = require('./productFacts');

// Questions are collected from the portal's AI Chat only. The website chatbot
// is anonymous: it only reads the approved answers marked for it.
const SOURCES = ['portal'];
const KINDS = ['unanswered', 'not_in_facts', 'corrected', 'filtered'];
const STATUSES = ['pending', 'approved', 'rejected', 'covered'];
const AUDIENCES = ['portal', 'both'];

// Limits. The injected answers are capped so a long approved list can never
// crowd the prompt; the checks are capped so a busy hour cannot run up a bill.
const INJECT_MAX = 4;
const ANSWER_MAX_CHARS = 700;
const QUESTION_MAX_CHARS = 400;
const CHECKS_PER_HOUR = Number(process.env.CHAT_LEARNING_CHECKS_PER_HOUR) > 0 ? Number(process.env.CHAT_LEARNING_CHECKS_PER_HOUR) : 120;
const GROUP_BATCH = 200;
const GROUP_EVERY_DAYS = 7;

function enabled() { return process.env.CHAT_LEARNING !== '0'; }

const uid = (p) => p + crypto.randomBytes(8).toString('hex');

// ── Schema ───────────────────────────────────────────────────────────────────
const _ready = new WeakSet();
function ensureSchema(db) {
  if (_ready.has(db)) return;
  db.exec(`
    CREATE TABLE IF NOT EXISTS chat_learning_events (
      id TEXT PRIMARY KEY,
      source TEXT NOT NULL,
      kind TEXT NOT NULL,
      question TEXT NOT NULL,
      reply_excerpt TEXT,
      note TEXT,
      topic TEXT,
      asker_hash TEXT,
      suggestion_id TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_cle_ungrouped ON chat_learning_events(suggestion_id, kind);
    CREATE INDEX IF NOT EXISTS idx_cle_created ON chat_learning_events(created_at);
    CREATE TABLE IF NOT EXISTS chat_learning_suggestions (
      id TEXT PRIMARY KEY,
      topic TEXT NOT NULL,
      question TEXT NOT NULL,
      draft_answer TEXT,
      answer TEXT,
      audience TEXT DEFAULT 'portal',
      status TEXT DEFAULT 'pending',
      keywords TEXT,
      examples TEXT,
      kinds TEXT,
      sources TEXT,
      event_count INTEGER DEFAULT 0,
      asker_count INTEGER DEFAULT 0,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      reviewed_at TEXT,
      reviewed_by TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_cls_status ON chat_learning_suggestions(status);
    CREATE TABLE IF NOT EXISTS chat_learning_runs (
      id TEXT PRIMARY KEY,
      ran_at TEXT DEFAULT CURRENT_TIMESTAMP,
      trigger TEXT,
      events INTEGER DEFAULT 0,
      groups_made INTEGER DEFAULT 0,
      error TEXT
    );
  `);
  _ready.add(db);
}

// ── Privacy ──────────────────────────────────────────────────────────────────
function escapeRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

// Words that stay even when they are part of the account's own name or company
// name: a builder called Max, or "Smith Building Services Ltd", must not turn
// "How much is MAX?" or "building regs" into "[name]".
const KEEP_WORDS = new Set(['max', 'visualiser', 'visualizer', 'boq', 'boqs', 'the', 'and', 'ltd', 'limited', 'plc', 'llp', 'inc', 'group', 'company',
  'builders', 'builder', 'building', 'build', 'construction', 'contractors', 'contractor', 'services', 'service', 'developments', 'homes',
  'roofing', 'plumbing', 'electrical', 'joinery', 'carpentry', 'plastering', 'decorating', 'landscaping', 'kitchens', 'bathrooms', 'property', 'properties',
  'trades', 'trade', 'solutions', 'projects', 'design', 'surveying', 'surveyors', 'renovations', 'extensions', 'lofts', 'loft', 'brickwork']);

// Strip personal details from text before it is stored. `names` are the asking
// account's own name, company and email, which are replaced wherever they
// appear (whole words, any case).
function scrub(text, { names = [] } = {}) {
  let s = String(text || '');
  s = s.replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[email]');
  s = s.replace(/\b(?:https?:\/\/|www\.)\S+/gi, '[link]');
  // UK postcodes and Irish Eircodes.
  s = s.replace(/\b[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}\b/gi, '[postcode]');
  s = s.replace(/\b[AC-FHKNPRTV-Y]\d{2}\s?[AC-FHKNPRTV-Y0-9]{4}\b/g, '[postcode]');
  // House number + street.
  s = s.replace(/\b\d{1,4}[a-z]?,?\s+(?:[A-Za-z'-]+\s+){0,3}(?:road|rd|street|st|avenue|ave|lane|ln|close|drive|dr|way|crescent|cres|place|pl|court|ct|gardens|gdns|terrace|grove|hill|park|square|sq|mews|row|walk|green|view|rise)\b\.?/gi, '[address]');
  // Phone numbers and other long numbers (card, account, order numbers): any
  // run with nine or more digits.
  s = s.replace(/\+?\d[\d\s().-]{7,}\d/g, (m) => ((m.match(/\d/g) || []).length >= 9 ? '[number]' : m));
  const parts = [];
  for (const n of names) {
    const v = String(n || '').trim();
    if (!v) continue;
    parts.push(v);
    if (!v.includes('@')) for (const w of v.split(/\s+/)) if (w.length >= 3 && !KEEP_WORDS.has(w.toLowerCase())) parts.push(w);
  }
  parts.sort((a, b) => b.length - a.length);
  for (const p of parts) {
    if (p.length < 3) continue;
    s = s.replace(new RegExp(`(^|[^A-Za-z0-9])${escapeRe(p)}(?=$|[^A-Za-z0-9])`, 'gi'), '$1[name]');
  }
  return s.replace(/\s+/g, ' ').trim();
}

// Who asked, as a salted hash: the same person twice counts once, and the
// hash cannot be turned back into the account or the IP address.
function askerHash(id) {
  if (!id) return null;
  const salt = process.env.CHAT_LEARNING_SALT || process.env.JWT_SECRET || 'aiqs-chat-learning';
  return crypto.createHmac('sha256', salt).update(String(id)).digest('hex').slice(0, 20);
}

// ── Collect ─────────────────────────────────────────────────────────────────
function recordEvent(db, { source, kind, question, reply, note, topic, askerId, names = [] }) {
  if (!SOURCES.includes(source) || !KINDS.includes(kind)) return null;
  const q = scrub(question, { names }).slice(0, QUESTION_MAX_CHARS);
  if (!q) return null;
  ensureSchema(db);
  const id = uid('cle_');
  db.prepare(`INSERT INTO chat_learning_events (id, source, kind, question, reply_excerpt, note, topic, asker_hash)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(
    id, source, kind, q,
    reply ? scrub(reply, { names }).slice(0, 300) : null,
    note ? scrub(note, { names }).slice(0, 300) : null,
    topic ? scrub(topic, { names }).slice(0, 80) : null,
    askerHash(askerId),
  );
  return id;
}

// A message saying the last answer was wrong.
const CORRECTION_RE = /\b(?:that'?s|that is|you'?re|you are|it'?s|its|this is)\s+(?:wrong|not right|incorrect|not true|out of date|outdated|not correct)\b|\bthat'?s not (?:how|what|right|true)\b|\bnot what i (?:asked|meant)\b|\b(?:there is|there'?s) no\b.{0,30}\b(?:button|page|menu|tab|option|setting)\b|\bcan'?t find\b|\bdoesn'?t (?:exist|work like that)\b|\bwrong (?:answer|price|page|menu)\b|\bactually,? (?:it|the|you|max|there)\b|^no[,.!]? /i;

function looksLikeCorrection(message) { return CORRECTION_RE.test(String(message || '')); }

// Worth a check: a question about AI QS itself, or a correction.
function shouldCheck(message) {
  const m = String(message || '');
  if (!m.trim()) return false;
  if (looksLikeCorrection(m)) return true;
  try { return require('./chatPricing').aboutUs(m); } catch (e) { return false; }
}

// What the assistants are told about AI QS — the checker and the drafter work
// from the same facts, prices included.
function factsDigest() {
  return [
    'THE QS SERVICE (Submit Drawings):', facts.bullets(facts.serviceLines()), facts.bullets(facts.whereWeWorkLines()),
    'MAX:', facts.bullets(facts.maxFeatureLines()), `- ${facts.maxPriceText()}`,
    'BOQ PRICES:', facts.bullets(facts.boqPriceLines()), `- ${facts.FREE_OFFER.detail}`,
    'AI TRADES PILOT:', facts.bullets(facts.tradesPilotLines()),
    'WHERE THINGS ARE IN THE PORTAL:', facts.bullets(facts.portalGuideLines()),
    `CONTACT: ${facts.CONTACT.email}, ${facts.CONTACT.phone}`,
  ].join('\n');
}

const CHECK_TOOL = {
  name: 'record_check',
  description: 'Record whether this chat turn shows a gap in what the assistant knows about AI QS.',
  input_schema: {
    type: 'object',
    properties: {
      about_ai_qs: { type: 'boolean', description: 'The question is about AI QS itself: its products, prices, the account, the portal or app, or how to do something in them. False for construction, specification, regulation or method questions.' },
      answered: { type: 'boolean', description: 'The reply actually answered the question (not "I don\'t know", not a deflection to email when the facts had the answer).' },
      in_facts: { type: 'boolean', description: 'What the question needs is covered by the FACTS.' },
      corrected: { type: 'boolean', description: 'The user\'s message says the assistant\'s previous reply was wrong.' },
      topic: { type: 'string', description: 'Three to six words naming the topic, e.g. "cancelling a MAX trial".' },
      note: { type: 'string', description: 'One line: what was missing, or what the user says is right. No personal details.' },
    },
    required: ['about_ai_qs', 'answered', 'in_facts', 'corrected', 'topic', 'note'],
  },
};

// The rolling hour's check budget, per process.
let _window = { start: 0, count: 0 };
function takeBudget(now = Date.now()) {
  if (now - _window.start > 60 * 60 * 1000) _window = { start: now, count: 0 };
  if (_window.count >= CHECKS_PER_HOUR) return false;
  _window.count += 1;
  return true;
}

function classify(json) {
  if (!json || json.about_ai_qs !== true) return null;
  if (json.corrected === true) return 'corrected';
  if (json.answered === false) return 'unanswered';
  if (json.in_facts === false) return 'not_in_facts';
  return null;
}

// Run the check on one answered turn and record a gap if there is one.
// Returns the event id, or null. Never throws.
async function checkTurn(db, { source, question, reply, previousReply, askerId, names = [], apiKey, callModel } = {}) {
  try {
    if (!enabled() || !SOURCES.includes(source) || !shouldCheck(question)) return null;
    if (!takeBudget()) return null;
    const client = callModel ? { callModel, MODELS: require('./anthropicClient').MODELS } : require('./anthropicClient');
    const turn = [
      previousReply ? `ASSISTANT'S PREVIOUS REPLY:\n${String(previousReply).slice(0, 1500)}\n` : '',
      `USER:\n${String(question).slice(0, 1500)}\n`,
      `ASSISTANT'S REPLY:\n${String(reply || '').slice(0, 2000)}`,
    ].join('\n');
    const res = await client.callModel({
      model: client.MODELS.FAST, apiKey, maxTokens: 300, maxAttempts: 1, cacheSystem: true,
      system: `You review one turn of the AI QS portal help chat to find gaps in what the assistant knows about AI QS itself. Be strict and literal. Construction, specification, regulation and method questions are not about AI QS.\n\nFACTS THE ASSISTANT HAD:\n${factsDigest()}`,
      messages: [{ role: 'user', content: turn }],
      tools: [CHECK_TOOL], toolChoice: { type: 'tool', name: 'record_check' },
      action: 'chat_learning_check',
    });
    const kind = res && res.ok ? classify(res.json) : null;
    if (!kind) return null;
    return recordEvent(db, { source, kind, question, reply, note: res.json.note, topic: res.json.topic, askerId, names });
  } catch (e) {
    console.error('[ChatLearning] check failed:', e.message);
    return null;
  }
}

// ── Group and draft ──────────────────────────────────────────────────────────
const GROUP_TOOL = {
  name: 'record_groups',
  description: 'Group the questions by topic and draft one answer per group.',
  input_schema: {
    type: 'object',
    properties: {
      groups: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            existing_id: { type: 'string', description: 'The id of an OPEN SUGGESTION this group belongs to, or empty for a new one.' },
            topic: { type: 'string', description: 'Three to six words.' },
            question: { type: 'string', description: 'The question in one plain sentence, as a customer would ask it.' },
            draft_answer: { type: 'string', description: 'The answer the assistant should give: plain British English, one to four sentences, only from the FACTS. If the FACTS do not cover it, start with "NEEDS INPUT:" and say what the team must fill in.' },
            keywords: { type: 'array', items: { type: 'string' }, description: 'Four to ten words someone asking this would use.' },
            event_ids: { type: 'array', items: { type: 'string' } },
          },
          required: ['topic', 'question', 'draft_answer', 'keywords', 'event_ids'],
        },
      },
    },
    required: ['groups'],
  },
};

function jsonArr(raw) { try { const v = JSON.parse(raw || '[]'); return Array.isArray(v) ? v : []; } catch (e) { return []; } }
function jsonObj(raw) { try { const v = JSON.parse(raw || '{}'); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; } catch (e) { return {}; } }

// Recount a suggestion's events, examples, kinds, sources and askers.
function refreshCounts(db, suggestionId) {
  const evs = db.prepare('SELECT kind, source, question, asker_hash FROM chat_learning_events WHERE suggestion_id = ? ORDER BY created_at DESC').all(suggestionId);
  const kinds = {}; const sources = {};
  for (const e of evs) { kinds[e.kind] = (kinds[e.kind] || 0) + 1; sources[e.source] = (sources[e.source] || 0) + 1; }
  const askers = new Set(evs.map((e) => e.asker_hash).filter(Boolean)).size;
  const examples = [...new Set(evs.map((e) => e.question))].slice(0, 5);
  db.prepare(`UPDATE chat_learning_suggestions SET event_count = ?, asker_count = ?, kinds = ?, sources = ?, examples = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`)
    .run(evs.length, askers, JSON.stringify(kinds), JSON.stringify(sources), JSON.stringify(examples), suggestionId);
}

// Group the open events into suggestions with drafted answers. Returns
// { events, groups } or { error }.
async function groupPending(db, { apiKey, callModel, trigger = 'manual' } = {}) {
  ensureSchema(db);
  const runId = uid('clr_');
  const events = db.prepare(`SELECT id, source, kind, question, note, topic FROM chat_learning_events
    WHERE suggestion_id IS NULL AND kind != 'filtered' ORDER BY created_at ASC LIMIT ?`).all(GROUP_BATCH);
  if (!events.length) {
    db.prepare('INSERT INTO chat_learning_runs (id, trigger, events, groups_made) VALUES (?, ?, 0, 0)').run(runId, trigger);
    return { events: 0, groups: 0 };
  }
  const open = db.prepare("SELECT id, topic, question FROM chat_learning_suggestions WHERE status = 'pending' ORDER BY updated_at DESC LIMIT 60").all();
  const client = callModel ? { callModel, MODELS: require('./anthropicClient').MODELS } : require('./anthropicClient');
  let res;
  try {
    res = await client.callModel({
      model: client.MODELS.STANDARD, apiKey, maxTokens: 6000, maxAttempts: 2,
      system: `You maintain the help answers for AI QS's chat assistants. You get questions the assistants could not answer well (personal details already removed). Group questions that need the same answer, attach a group to an OPEN SUGGESTION when it is the same topic, and draft the answer from the FACTS only. Never put customer details in an answer. Never promise a discount, a date or a feature that is not in the FACTS.\n\nFACTS:\n${factsDigest()}`,
      messages: [{ role: 'user', content: `OPEN SUGGESTIONS:\n${open.length ? open.map((o) => `${o.id} | ${o.topic} | ${o.question}`).join('\n') : '(none)'}\n\nQUESTIONS:\n${events.map((e) => `${e.id} | ${e.kind} | ${e.source} | ${e.question}${e.note ? ' | note: ' + e.note : ''}`).join('\n')}` }],
      tools: [GROUP_TOOL], toolChoice: { type: 'tool', name: 'record_groups' },
      action: 'chat_learning_group',
    });
  } catch (e) { res = { ok: false, error: { message: e.message } }; }
  if (!res || !res.ok || !res.json || !Array.isArray(res.json.groups)) {
    const msg = (res && res.error && (res.error.message || (res.error.error && res.error.error.message))) || 'no groups returned';
    db.prepare('INSERT INTO chat_learning_runs (id, trigger, events, groups_made, error) VALUES (?, ?, ?, 0, ?)').run(runId, trigger, events.length, String(msg).slice(0, 300));
    return { error: msg };
  }

  const known = new Set(events.map((e) => e.id));
  const openIds = new Set(open.map((o) => o.id));
  const assign = db.prepare('UPDATE chat_learning_events SET suggestion_id = ? WHERE id = ? AND suggestion_id IS NULL');
  const touched = new Set();
  let made = 0;
  db.transaction(() => {
    for (const g of res.json.groups) {
      const ids = (Array.isArray(g.event_ids) ? g.event_ids : []).filter((id) => known.has(id));
      if (!ids.length) continue;
      const topic = scrub(g.topic).slice(0, 80) || 'Untitled';
      const question = scrub(g.question).slice(0, QUESTION_MAX_CHARS) || topic;
      const draft = scrub(g.draft_answer).slice(0, ANSWER_MAX_CHARS * 2);
      const keywords = JSON.stringify((Array.isArray(g.keywords) ? g.keywords : []).map((k) => String(k).toLowerCase().trim()).filter(Boolean).slice(0, 12));
      let sid = g.existing_id && openIds.has(g.existing_id) ? g.existing_id : null;
      if (sid) {
        db.prepare('UPDATE chat_learning_suggestions SET draft_answer = COALESCE(NULLIF(?, \'\'), draft_answer), keywords = ? WHERE id = ?').run(draft, keywords, sid);
      } else {
        sid = uid('cls_');
        db.prepare('INSERT INTO chat_learning_suggestions (id, topic, question, draft_answer, keywords) VALUES (?, ?, ?, ?, ?)').run(sid, topic, question, draft, keywords);
        made += 1;
      }
      for (const id of ids) { assign.run(sid, id); known.delete(id); }
      touched.add(sid);
    }
    // Events the grouping left out are not sent again and again.
    for (const id of known) assign.run('none', id);
    for (const sid of touched) refreshCounts(db, sid);
  })();
  db.prepare('INSERT INTO chat_learning_runs (id, trigger, events, groups_made) VALUES (?, ?, ?, ?)').run(runId, trigger, events.length, made);
  if (touched.size) notifyAdmins(db);
  return { events: events.length, groups: touched.size, new_groups: made };
}

// One bell notification while suggestions are waiting; not a new one per run.
function notifyAdmins(db) {
  try {
    const waiting = db.prepare("SELECT COUNT(*) AS c FROM chat_learning_suggestions WHERE status = 'pending'").get().c;
    if (!waiting) return;
    const title = `${waiting} chat question${waiting === 1 ? '' : 's'} waiting for an answer`;
    const detail = 'Questions the assistants could not answer well, grouped with a drafted answer. Approve, edit or reject them in Admin → Chat learning.';
    const existing = db.prepare("SELECT id FROM notifications WHERE type = 'chat_learning' AND read = 0 LIMIT 1").get();
    if (existing) db.prepare('UPDATE notifications SET title = ?, detail = ?, created_at = CURRENT_TIMESTAMP WHERE id = ?').run(title, detail, existing.id);
    else {
      try {
        db.prepare('INSERT INTO notifications (id, type, title, detail, icon, link) VALUES (?, ?, ?, ?, ?, ?)').run(uid('n_'), 'chat_learning', title, detail, 'chat', '/admin?tab=chat-learning');
      } catch (e) {
        db.prepare('INSERT INTO notifications (id, type, title, detail, icon) VALUES (?, ?, ?, ?, ?)').run(uid('n_'), 'chat_learning', title, detail, 'chat');
      }
    }
  } catch (e) { console.error('[ChatLearning] notification failed:', e.message); }
}

// ── Review ───────────────────────────────────────────────────────────────────
function listSuggestions(db, { status = 'pending' } = {}) {
  ensureSchema(db);
  const rows = status === 'all'
    ? db.prepare('SELECT * FROM chat_learning_suggestions ORDER BY updated_at DESC LIMIT 300').all()
    : db.prepare('SELECT * FROM chat_learning_suggestions WHERE status = ? ORDER BY event_count DESC, updated_at DESC LIMIT 300').all(status);
  return rows.map((r) => ({ ...r, keywords: jsonArr(r.keywords), examples: jsonArr(r.examples), kinds: jsonObj(r.kinds), sources: jsonObj(r.sources) }));
}

function overview(db) {
  ensureSchema(db);
  const counts = {};
  for (const s of STATUSES) counts[s] = 0;
  for (const r of db.prepare('SELECT status, COUNT(*) AS c FROM chat_learning_suggestions GROUP BY status').all()) counts[r.status] = r.c;
  const ungrouped = db.prepare("SELECT COUNT(*) AS c FROM chat_learning_events WHERE suggestion_id IS NULL AND kind != 'filtered'").get().c;
  const filtered = db.prepare("SELECT id, source, question, created_at FROM chat_learning_events WHERE kind = 'filtered' ORDER BY created_at DESC LIMIT 50").all();
  const filteredWeek = db.prepare("SELECT COUNT(*) AS c FROM chat_learning_events WHERE kind = 'filtered' AND created_at >= datetime('now','-7 days')").get().c;
  const lastRun = db.prepare('SELECT ran_at, trigger, events, groups_made, error FROM chat_learning_runs ORDER BY ran_at DESC LIMIT 1').get() || null;
  return { counts, ungrouped, filtered, filtered_week: filteredWeek, last_run: lastRun, enabled: enabled() };
}

// action: approve (with the answer as it should be given, and an audience),
// reject, covered (the facts already answer it), or reopen.
function review(db, id, { action, answer, audience, reviewer } = {}) {
  ensureSchema(db);
  const row = db.prepare('SELECT * FROM chat_learning_suggestions WHERE id = ?').get(id);
  if (!row) return { error: 'not_found' };
  if (action === 'approve') {
    const text = String(answer != null ? answer : (row.answer || row.draft_answer || '')).trim();
    if (!text) return { error: 'answer_required' };
    if (/^NEEDS INPUT:/i.test(text)) return { error: 'answer_needs_input' };
    if (text.length > ANSWER_MAX_CHARS) return { error: 'answer_too_long', max: ANSWER_MAX_CHARS };
    const aud = AUDIENCES.includes(audience) ? audience : (row.audience || 'portal');
    db.prepare("UPDATE chat_learning_suggestions SET status = 'approved', answer = ?, audience = ?, reviewed_at = CURRENT_TIMESTAMP, reviewed_by = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?")
      .run(text, aud, reviewer || null, id);
  } else if (action === 'reject' || action === 'covered') {
    db.prepare("UPDATE chat_learning_suggestions SET status = ?, reviewed_at = CURRENT_TIMESTAMP, reviewed_by = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?")
      .run(action === 'reject' ? 'rejected' : 'covered', reviewer || null, id);
  } else if (action === 'reopen') {
    db.prepare("UPDATE chat_learning_suggestions SET status = 'pending', reviewed_at = NULL, reviewed_by = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(id);
  } else {
    return { error: 'bad_action' };
  }
  // The bell follows what is still waiting.
  try {
    const waiting = db.prepare("SELECT COUNT(*) AS c FROM chat_learning_suggestions WHERE status = 'pending'").get().c;
    if (!waiting) db.prepare("UPDATE notifications SET read = 1 WHERE type = 'chat_learning' AND read = 0").run();
  } catch (e) { /* bell is best-effort */ }
  return { ok: true, suggestion: listSuggestions(db, { status: 'all' }).find((s) => s.id === id) };
}

// ── Use ─────────────────────────────────────────────────────────────────────
const STOP = new Set('a an and are as at be but by can do does for from have how i if in is it me my of on or our so that the their them there this to we what when where which who why will with you your yours ai qs aiqs'.split(' '));
function words(text) {
  return String(text || '').toLowerCase().replace(/[^a-z0-9£ ]+/g, ' ').split(/\s+/).filter((w) => w.length > 1 && !STOP.has(w));
}

// The approved answers that match this question, best first. `audience` is
// which assistant is asking: 'portal' gets portal-only and shared answers,
// 'website' only the shared ones. Inside the app, answers with a price in them
// are left out (App Store guideline 3.1.1).
function approvedFor(db, { audience = 'portal', query = '', inApp = false, limit = INJECT_MAX } = {}) {
  ensureSchema(db);
  const q = new Set(words(query));
  if (!q.size) return [];
  const rows = db.prepare(`SELECT id, question, answer, keywords, examples, audience FROM chat_learning_suggestions
    WHERE status = 'approved' AND answer IS NOT NULL ${audience === 'website' ? "AND audience = 'both'" : ''}`).all();
  const scored = [];
  for (const r of rows) {
    if (inApp && /[£€$]\s*\d|\b\d+\s*(?:pounds|quid|euros?)\b/i.test(r.answer)) continue;
    const bag = new Set([...words(r.question), ...jsonArr(r.keywords).flatMap(words), ...jsonArr(r.examples).flatMap(words)]);
    let hits = 0;
    for (const w of q) if (bag.has(w)) hits += 1;
    if (hits >= Math.min(2, q.size)) scored.push({ r, score: hits / Math.sqrt(bag.size || 1) });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, Math.max(0, Math.min(limit, INJECT_MAX))).map(({ r }) => ({
    id: r.id, question: r.question.slice(0, QUESTION_MAX_CHARS), answer: r.answer.slice(0, ANSWER_MAX_CHARS),
  }));
}

function approvedNote(list, { plain = false } = {}) {
  if (!Array.isArray(list) || !list.length) return '';
  return `\n\n═══ APPROVED ANSWERS (written by the AI QS team for questions like this one — use the one that fits, in your own words${plain ? ', plain text' : ''}) ═══\n${list.map((a) => `Q: ${a.question}\nA: ${a.answer}`).join('\n\n')}\n═══`;
}

// ── Schedule ─────────────────────────────────────────────────────────────────
function due(db, now = Date.now()) {
  ensureSchema(db);
  const last = db.prepare("SELECT ran_at FROM chat_learning_runs WHERE trigger = 'weekly' ORDER BY ran_at DESC LIMIT 1").get();
  const lastAt = last ? Date.parse(String(last.ran_at).replace(' ', 'T') + (/[zZ]$/.test(last.ran_at) ? '' : 'Z')) : 0;
  if (lastAt && now - lastAt < GROUP_EVERY_DAYS * 24 * 60 * 60 * 1000) return false;
  return db.prepare("SELECT COUNT(*) AS c FROM chat_learning_events WHERE suggestion_id IS NULL AND kind != 'filtered'").get().c > 0;
}

function start() {
  if (process.env.NODE_ENV === 'test' || !enabled()) return;
  const tick = () => {
    try {
      const db = require('./database');
      if (!process.env.ANTHROPIC_API_KEY || !due(db)) return;
      groupPending(db, { apiKey: process.env.ANTHROPIC_API_KEY, trigger: 'weekly' })
        .then((r) => console.log('[ChatLearning] weekly grouping:', JSON.stringify(r)))
        .catch((e) => console.error('[ChatLearning] weekly grouping failed:', e.message));
    } catch (e) { console.error('[ChatLearning] schedule error:', e.message); }
  };
  const boot = setTimeout(tick, 5 * 60 * 1000);
  if (boot.unref) boot.unref();
  const timer = setInterval(tick, 6 * 60 * 60 * 1000);
  if (timer.unref) timer.unref();
}

module.exports = {
  SOURCES, KINDS, STATUSES, AUDIENCES, INJECT_MAX, ANSWER_MAX_CHARS,
  enabled, ensureSchema, scrub, askerHash, recordEvent, looksLikeCorrection, shouldCheck, factsDigest,
  checkTurn, classify, groupPending, notifyAdmins, listSuggestions, overview, review,
  approvedFor, approvedNote, due, start,
  _internals: { takeBudget, resetBudget: () => { _window = { start: 0, count: 0 }; }, words },
};
