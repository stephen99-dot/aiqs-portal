// The AI Chat knows AI QS: the shared product facts, a price filter that lets
// questions about the products and the account through, a per-turn note about
// the account (and, inside the app, no prices), and the learn-from-chats queue
// an admin approves before anything is used.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'aiqs-chatknow-'));
process.env.AIQS_DATA_DIR = TMP;
process.env.JWT_SECRET = 'test-secret';
process.env.NODE_ENV = 'test';
process.env.ANTHROPIC_API_KEY = 'test-key';
process.env.ENABLE_WEB_SEARCH = '0';
delete process.env.CHAT_PRICING;
delete process.env.MAX_ROLLOUT;
delete process.env.MAX_TRIAL_DAYS;
delete process.env.CHAT_LEARNING;

// Every model call is captured and answered by `nextCheck` / `nextGroups` for
// the learning calls, or a stub reply for the chat itself.
const realClient = require('./anthropicClient');
const calls = [];
let nextCheck = null;
let nextGroups = null;
const stubCallModel = async (opts) => {
  calls.push(opts);
  if (opts.action === 'chat_learning_check') return nextCheck ? { ok: true, json: nextCheck } : { ok: false, status: 503, error: { message: 'no check' } };
  if (opts.action === 'chat_learning_group') return nextGroups ? { ok: true, json: nextGroups } : { ok: false, status: 503, error: { message: 'no groups' } };
  if (opts.stream) return { ok: true, text: 'Stub reply.', thinking: '', usage: { tokensIn: 1, tokensOut: 1, cacheWrite: 0, cacheRead: 0 }, sources: [] };
  return { ok: false, status: 503, error: { message: 'not stubbed' } };
};
require.cache[require.resolve('./anthropicClient')].exports = { ...realClient, callModel: stubCallModel };
const realFetch = global.fetch;
global.fetch = async (url, opts) => { if (/anthropic|openai/.test(String(url))) throw new Error('no network in tests'); return realFetch(url, opts); };

const db = require('./database');
const express = require('express');
const { generateToken } = require('./auth');
const facts = require('./productFacts');
const chatPricing = require('./chatPricing');
const chatLearning = require('./chatLearning');
const chatAccountNote = require('./chatAccountNote');

const app = express();
app.use(express.json());
app.use('/api', require('./routes'));
app.use('/api', require('./chat'));
app.use('/api', require('./chatLearningRoutes'));
const server = app.listen(0);
const PORT = server.address().port;

db.prepare("INSERT INTO users (id, email, password_hash, full_name, company, role, country, message_credits, free_credits) VALUES ('a', 'alice@t.t', 'x', 'Alice Jones', 'Jones Building Services', 'client', 'GB', 9, 1)").run();
db.prepare("INSERT INTO users (id, email, password_hash, full_name, company, role, country, message_credits, max_plan, max_plan_status, max_plan_interval, max_plan_renews_at) VALUES ('t', 'trial@t.t', 'x', 'Tom Trial', 'Trial Co', 'client', 'GB', 9, 'max', 'trialing', 'month', '2026-12-21T10:00:00Z')").run();
db.prepare("INSERT INTO users (id, email, password_hash, full_name, company, role, country, message_credits) VALUES ('z', 'za@t.t', 'x', 'Zed', 'Zed Co', 'client', 'ZA', 9)").run();
db.prepare("INSERT INTO users (id, email, password_hash, full_name, company, role, country) VALUES ('adm', 'admin@t.t', 'x', 'Admin', 'AI QS', 'admin', 'GB')").run();
db.prepare("INSERT INTO drawing_submissions (id, user_id, submission_id, project_type, site_address, stage, received_at) VALUES ('ds1', 'a', 'SUB-1', 'Rear extension', '12 Acacia Avenue, Leeds', 'in_progress', '2026-12-14 11:05:00')").run();
const tok = (id, role = 'client') => generateToken({ id, email: id + '@t.t', role });

function req(method, url, token, body) {
  return new Promise((resolve, reject) => {
    const data = body !== undefined ? Buffer.from(JSON.stringify(body), 'utf8') : null;
    const r = http.request({ port: PORT, path: '/api' + url, method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(data ? { 'Content-Length': data.length } : {}) } }, (res) => {
      let buf = '';
      res.on('data', (c) => { buf += c; });
      res.on('end', () => { let parsed = null; try { parsed = buf ? JSON.parse(buf) : null; } catch (e) { parsed = buf; } resolve({ status: res.statusCode, body: parsed }); });
    });
    r.on('error', reject); if (data) r.write(data); r.end();
  });
}

// The system blocks the chat model was sent on its last call.
function lastChatSystem() {
  const call = [...calls].reverse().find((c) => c.stream);
  assert.ok(call, 'the chat model was called');
  const blocks = Array.isArray(call.system) ? call.system : [{ text: call.system }];
  return { base: blocks[0].text, tail: blocks.slice(1).map((b) => b.text).join('\n') };
}
const settle = () => new Promise((r) => setTimeout(r, 50));

test.after(() => { server.close(); global.fetch = realFetch; try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (e) { /* tmp */ } });

// ── The facts ───────────────────────────────────────────────────────────────

test('the product facts come from the plans checkout uses', () => {
  const plans = require('./maxPlans');
  const p = facts.maxPackages();
  assert.equal(p.max.monthly, plans.PLANS.max.monthly_gbp);
  assert.equal(p.max_visualiser.yearly, plans.PLANS.max_visualiser.yearly_gbp);
  const text = facts.maxPriceText();
  assert.ok(text.includes('£' + plans.PLANS.max.monthly_gbp) && text.includes('£' + plans.PLANS.max_visualiser.yearly_gbp), text);
  assert.ok(text.includes(plans.trialDays() + '-day free trial'));
  assert.ok(/by 4pm UK time/.test(facts.TURNAROUND.text) && /same day/.test(facts.TURNAROUND.text));
  assert.equal(facts.CONTACT.email, 'hello@theaiqs.com');
  const guide = facts.portalGuideLines().join(' ');
  for (const place of ['Submit Drawings', 'My Projects', 'Client Copy', 'Estimates', 'Contracts', 'My Rates', 'Branding & Logo', 'My plan']) assert.ok(guide.includes(place), place);
  assert.ok(facts.tradesPilotLines().join(' ').includes('Programmes, RAMS and tendering to subcontractors are done in AI Trades Pilot'));
});

// ── The filter ──────────────────────────────────────────────────────────────

test('questions about AI QS reach the assistant; asks to price a job do not', () => {
  const through = [
    'How much is MAX?', 'How do I send a quote to my customer?', 'Can MAX do estimates?', 'How do I upload my rates?',
    'Where is my BOQ?', 'When will my BOQ be ready?', 'Whats the difference between MAX and a full take-off?',
    'What is MAX?', 'How many credits do I have left?', 'What does the findings report cover?', 'How do I make a client copy with my logo?',
    'Does MAX do contracts?', 'How do I scan a room?', 'Can I change my plan?', 'What spec of DPC should I use under a sill?',
    'how much does MAX cost', 'what does a BOQ cost', 'what are your prices', 'is the yearly plan cheaper', 'How long does a BOQ take?',
  ];
  for (const m of through) assert.ok(!chatPricing.asksForPrice(m), 'should reach the assistant: ' + m);
  const blocked = [
    'How much would a 20m2 extension cost?', 'can you price this up', 'rough estimate for a loft conversion', 'what are your rates for plastering',
    "what's the going rate per m² for render", 'give me a quote', 'generate the BOQ', 'budget for a new kitchen', 'is £45,000 reasonable for this',
    'what would it come to roughly', 'Can MAX price a 20m2 patio for me?', 'how much does a loft conversion cost', 'what is the cost of a rear extension',
    'How much should I charge for a bathroom refit?', 'how much would MAX charge for a 30m2 extension',
  ];
  for (const m of blocked) assert.ok(chatPricing.asksForPrice(m), 'should get the MAX reply: ' + m);
});

test('the canned reply gives the 4pm turnaround, not 24 hours', () => {
  const r = chatPricing.reply({ hasMax: false, hasFiles: true });
  assert.ok(/by 4pm UK time on a working day/.test(r) && !/24 hours/.test(r), r);
});

// ── The account note and the app ────────────────────────────────────────────

test('a product question reaches the model with the account and the prices after the cached prompt', async () => {
  calls.length = 0;
  const r = await req('POST', '/chat', tok('a'), { message: 'How much is MAX?' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(!r.body.max_upsell, 'not the canned reply');
  const { base, tail } = lastChatSystem();
  assert.ok(/ABOUT AI QS — ITS PRODUCTS AND THE PORTAL/.test(base) && /hello@theaiqs\.com/.test(base));
  assert.ok(!/£\d/.test(base), 'no prices in the cached prompt');
  assert.ok(!/Alice|BOQ credits: /.test(base), 'nothing about the account in the cached prompt');
  assert.ok(/ABOUT THIS ACCOUNT/.test(tail) && /Using: the website/.test(tail));
  assert.ok(/MAX: not on this account/.test(tail), tail);
  assert.ok(/BOQ credits: 1 \(1 of them free\)/.test(tail), tail);
  assert.ok(/Message credits: 9 left/.test(tail), tail);
  assert.ok(/Rear extension at 12 Acacia Avenue: received 14 Dec 2026, 11:05 UK time; being worked on/.test(tail), tail);
  assert.ok(/AI QS PRICES/.test(tail) && tail.includes('£' + facts.maxPackages().max.monthly) && /£150 per BOQ/.test(tail), 'prices on the website');
});

test('inside the iPhone app no price is given and nothing is sold outside the app', async () => {
  calls.length = 0;
  const r = await req('POST', '/chat', tok('a'), { message: 'How much is MAX?', platform: 'ios' });
  assert.equal(r.status, 200);
  const { tail } = lastChatSystem();
  assert.ok(/Using: the AI QS app on iPhone/.test(tail));
  assert.ok(/IN THE APP — NO PRICES/.test(tail));
  assert.ok(!/£\d/.test(tail) && !/AI QS PRICES/.test(tail), 'no prices in the app');
  assert.equal(chatAccountNote.platformOf({ body: { platform: 'android' } }), 'android');
  assert.equal(chatAccountNote.platformOf({ body: { platform: 'something' } }), 'web');
});

test('a trial shows its first payment date; a South African account gets no pound BOQ prices', async () => {
  calls.length = 0;
  await req('POST', '/chat', tok('t'), { message: 'When does my trial end?' });
  let { tail } = lastChatSystem();
  assert.ok(/MAX: on — AI QS MAX, paid monthly; free trial, the first payment is on 21 Dec 2026/.test(tail), tail);
  calls.length = 0;
  await req('POST', '/chat', tok('z'), { message: 'What does a BOQ cost?' });
  ({ tail } = lastChatSystem());
  assert.ok(!/£150/.test(tail) && /in their own currency/.test(tail), tail);
});

// ── Learning ────────────────────────────────────────────────────────────────

test('personal details are stripped and the asker is a hash', () => {
  const s = chatLearning.scrub('I am Max Payne of Payne Building Services, max@payne.co.uk, 07446 901398, 12 Acacia Avenue SW1A 1AA. How much is MAX?', { names: ['Max Payne', 'Payne Building Services', 'max@payne.co.uk'] });
  assert.equal(s, 'I am [name] of [name], [email], [number], [address] [postcode]. How much is MAX?');
  assert.ok(chatLearning.scrub('a 20m2 patio, 4.5 x 3.2').includes('20m2') && chatLearning.scrub('a 20m2 patio, 4.5 x 3.2').includes('4.5 x 3.2'));
  const h = chatLearning.askerHash('a');
  assert.ok(h && h === chatLearning.askerHash('a') && h !== chatLearning.askerHash('b') && !h.includes('a@'));
});

test('a job-pricing ask is logged as caught by the filter, without the user id', async () => {
  const r = await req('POST', '/chat', tok('a'), { message: 'how much does a loft conversion cost, call me on 07446 901398' });
  assert.equal(r.body.max_upsell, true);
  const ev = db.prepare("SELECT * FROM chat_learning_events WHERE kind = 'filtered' ORDER BY created_at DESC").get();
  assert.ok(ev && /loft conversion/.test(ev.question) && /\[number\]/.test(ev.question) && !/07446/.test(ev.question));
  assert.ok(ev.asker_hash && ev.asker_hash !== 'a');
});

test('an unanswered product question becomes an event; a building question is not checked', async () => {
  calls.length = 0;
  chatLearning._internals.resetBudget();
  nextCheck = { about_ai_qs: true, answered: false, in_facts: false, corrected: false, topic: 'pausing a MAX plan', note: 'No facts on pausing a plan.' };
  await req('POST', '/chat', tok('a'), { message: 'Can I pause my MAX plan over Christmas, Alice Jones here?' });
  await settle();
  assert.ok(calls.some((c) => c.action === 'chat_learning_check'), 'the check ran');
  const ev = db.prepare("SELECT * FROM chat_learning_events WHERE kind = 'unanswered' ORDER BY created_at DESC").get();
  assert.ok(ev && /pause my MAX plan/.test(ev.question) && !/Alice|Jones/.test(ev.question), ev && ev.question);
  calls.length = 0;
  await req('POST', '/chat', tok('a'), { message: 'What spec of DPC should I use under a sill?' });
  await settle();
  assert.ok(!calls.some((c) => c.action === 'chat_learning_check'), 'not a question about AI QS');
  assert.ok(chatLearning.looksLikeCorrection("that's wrong, there is no button called that on the page"));
  nextCheck = null;
});

test('grouping drafts an answer, rings the bell, and nothing is used until approved', async () => {
  const evId = db.prepare("SELECT id FROM chat_learning_events WHERE kind = 'unanswered' ORDER BY created_at DESC").get().id;
  nextGroups = { groups: [{ existing_id: '', topic: 'Pausing a MAX plan', question: 'Can I pause my MAX plan?', draft_answer: 'NEEDS INPUT: whether plans can be paused.', keywords: ['pause', 'plan', 'max', 'holiday'], event_ids: [evId, 'made_up_id'] }] };
  const out = await chatLearning.groupPending(db, { apiKey: 'k' });
  nextGroups = null;
  assert.equal(out.events, 1); assert.equal(out.groups, 1);
  const [s] = chatLearning.listSuggestions(db, { status: 'pending' });
  assert.equal(s.question, 'Can I pause my MAX plan?'); assert.equal(s.event_count, 1); assert.deepEqual(s.kinds, { unanswered: 1 });
  const bell = db.prepare("SELECT * FROM notifications WHERE type = 'chat_learning'").get();
  assert.ok(bell && /1 chat question waiting/.test(bell.title));
  assert.equal(chatLearning.approvedFor(db, { query: 'can I pause my plan' }).length, 0, 'not used while pending');

  // The admin screen: clients are refused; a NEEDS INPUT draft cannot be approved as it stands.
  assert.equal((await req('GET', '/admin/chat-learning', tok('a'))).status, 403);
  const list = await req('GET', '/admin/chat-learning', tok('adm', 'admin'));
  assert.equal(list.status, 200); assert.equal(list.body.suggestions.length, 1); assert.ok(list.body.filtered.length >= 1);
  let r = await req('POST', `/admin/chat-learning/${s.id}/review`, tok('adm', 'admin'), { action: 'approve' });
  assert.equal(r.status, 400); assert.equal(r.body.code, 'answer_needs_input');
  r = await req('POST', `/admin/chat-learning/${s.id}/review`, tok('adm', 'admin'), { action: 'approve', answer: 'x'.repeat(chatLearning.ANSWER_MAX_CHARS + 1) });
  assert.equal(r.body.code, 'answer_too_long');
  r = await req('POST', `/admin/chat-learning/${s.id}/review`, tok('adm', 'admin'), { action: 'approve', answer: 'A MAX plan cannot be paused, but you can cancel from Settings → My plan and come back any time.', audience: 'portal' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(db.prepare("SELECT read FROM notifications WHERE type = 'chat_learning'").get().read, 1, 'the bell clears when nothing is waiting');

  // Used by the portal chat for a matching question, after the cached prompt.
  const hits = chatLearning.approvedFor(db, { audience: 'portal', query: 'can I pause my MAX plan for a month?' });
  assert.equal(hits.length, 1);
  assert.equal(chatLearning.approvedFor(db, { audience: 'portal', query: 'what is a cavity tray' }).length, 0, 'only when it matches');
  assert.equal(chatLearning.approvedFor(db, { audience: 'website', query: 'can I pause my MAX plan' }).length, 0, 'portal only');
  calls.length = 0;
  await req('POST', '/chat', tok('a'), { message: 'Can I pause my MAX plan?' });
  const { base, tail } = lastChatSystem();
  assert.ok(/APPROVED ANSWERS/.test(tail) && /cannot be paused/.test(tail) && !/cannot be paused/.test(base));
});

test('website-too answers reach the website chatbot; priced answers stay out of the app', () => {
  const id = 'cls_test_price';
  db.prepare("INSERT INTO chat_learning_suggestions (id, topic, question, answer, audience, status, keywords) VALUES (?, 'yearly price', 'Is paying yearly cheaper?', ?, 'both', 'approved', ?)")
    .run(id, 'Yes — yearly is £590 for MAX, two months free.', JSON.stringify(['yearly', 'cheaper', 'annual', 'price']));
  assert.equal(chatLearning.approvedFor(db, { audience: 'website', query: 'is paying yearly cheaper' }).length, 1);
  assert.equal(chatLearning.approvedFor(db, { audience: 'portal', query: 'is paying yearly cheaper', inApp: true }).length, 0);
  const note = chatLearning.approvedNote(chatLearning.approvedFor(db, { audience: 'website', query: 'is paying yearly cheaper' }), { plain: true });
  assert.ok(/Q: Is paying yearly cheaper\?\nA: Yes/.test(note));
  assert.ok(chatLearning.approvedFor(db, { audience: 'portal', query: 'yearly cheaper annual price plan pause max' }).length <= chatLearning.INJECT_MAX);
});
