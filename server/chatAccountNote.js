// ═══════════════════════════════════════════════════════════════════════════════
// AI CHAT — WHO IS ASKING — server/chatAccountNote.js
//
// The per-turn notes the portal's AI Chat gets about the account it is talking
// to, so "how many credits have I got", "when does my trial end" and "where is
// my BOQ" have true answers instead of guesses:
//
//   accountNote()  plan, trial and renewal dates, BOQ and message credits, and
//                  the latest jobs with the QS team. Read-only.
//   pricesNote()   the prices of AI QS's own products, where the account may be
//                  shown them — or, inside the iOS / Android app, the rule that
//                  no price is quoted and nothing is sold outside the app (App
//                  Store guideline 3.1.1, Google Play's payments policy).
//
// Both go AFTER the cached system prompt (chat.js, below stableSystemBase):
// they change from turn to turn, and per-account text in the cached prefix
// would break prompt caching for every account.
// ═══════════════════════════════════════════════════════════════════════════════

const facts = require('./productFacts');

const PLATFORMS = ['web', 'ios', 'android'];

// Where the chat page is running. The page says (ChatPage.js sends `platform`);
// anything else is the website.
function platformOf(req) {
  const raw = (req && req.body && req.body.platform) || (req && req.headers && req.headers['x-aiqs-platform']) || '';
  const p = String(raw).trim().toLowerCase();
  return PLATFORMS.includes(p) ? p : 'web';
}

const inApp = (platform) => platform === 'ios' || platform === 'android';

function parseWhen(raw) {
  if (!raw) return null;
  const s = String(raw);
  const d = new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s : s.replace(' ', 'T') + 'Z');
  return Number.isNaN(d.getTime()) ? null : d;
}

function fmtDate(raw) {
  const d = parseWhen(raw);
  if (!d) return null;
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Europe/London' });
}

function fmtDateTime(raw) {
  const d = parseWhen(raw);
  if (!d) return null;
  const date = fmtDate(raw);
  const time = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/London' });
  return `${date}, ${time} UK time`;
}

function maxLine(ents, user) {
  if (!ents || !ents.max) return 'MAX: not on this account.';
  if (ents.source === 'admin') return 'MAX: on (staff account).';
  if (ents.source === 'early_access') return 'MAX: on (early access, no package needed).';
  if (ents.source === 'rollout') return 'MAX: on for every account at the moment (no package needed).';
  const name = ents.plan_name || 'AI QS MAX';
  const how = ents.billed_by === 'apple' ? ', billed through the App Store'
    : ents.billed_by === 'google' ? ', billed through Google Play' : '';
  const interval = ents.interval === 'year' ? 'paid yearly' : ents.interval === 'month' ? 'paid monthly' : '';
  const renews = fmtDate(ents.renews_at);
  const cancels = fmtDate(ents.cancels_at);
  const status = ents.status || (user && user.max_plan_status) || 'active';
  let when = '';
  if (cancels) when = `cancelled, access ends ${cancels}`;
  else if (status === 'trialing') when = renews ? `free trial, the first payment is on ${renews}` : 'free trial';
  else if (status === 'past_due') when = 'the last payment failed and the card is being retried — they should update their card under Settings → My plan';
  else if (renews) when = `renews ${renews}`;
  return `MAX: on — ${name}${interval ? ', ' + interval : ''}${how}${when ? '; ' + when : ''}.`;
}

function boqLine(bal) {
  if (!bal) return null;
  if (bal.unlimited) return 'BOQ credits: unlimited on this account.';
  return `BOQ credits: ${bal.total}${bal.free ? ` (${bal.free} of them free)` : ''}. One is used per job sent through Submit Drawings.`;
}

function messageLine(bal) {
  if (!bal) return null;
  if (bal.isAdmin || bal.total === Infinity) return 'Message credits: unlimited (staff account).';
  return `Message credits: ${bal.total} left (one per message in this chat; when they run out, they contact us to top up).`;
}

// The client's own words for where a job is up to.
const STAGE_WORDS = {
  new: 'received, in the queue',
  in_progress: 'being worked on by the QS team',
  on_hold: 'on hold — waiting on something from them (more information or drawings); they should check their email or contact us',
  delivered: 'delivered — the documents are on the job in My Projects',
};

function jobLines(db, userId) {
  let rows = [];
  try {
    rows = db.prepare(`SELECT project_type, site_address, stage, created_at, received_at, delivered_at
      FROM drawing_submissions WHERE user_id = ?
      ORDER BY COALESCE(received_at, created_at) DESC LIMIT 5`).all(userId);
  } catch (e) { return null; }
  if (!rows.length) return ['  (none yet)'];
  return rows.map((r) => {
    const stage = r.delivered_at ? 'delivered' : (r.stage || 'new');
    const what = String(r.project_type || 'Job').replace(/\s+/g, ' ').trim().slice(0, 60);
    const site = r.site_address ? String(r.site_address).split(/[,\n]/)[0].trim().slice(0, 40) : '';
    const received = fmtDateTime(r.received_at || r.created_at);
    const words = r.delivered_at
      ? `delivered on ${fmtDate(r.delivered_at)} — the documents are on the job in My Projects`
      : (STAGE_WORDS[stage] || stage);
    return `  - ${what}${site ? ' at ' + site : ''}: received ${received || 'date not recorded'}; ${words}.`;
  });
}

// `user` is the users row. Every part is best-effort: a lookup that fails is
// left out rather than failing the chat turn.
function accountNote(db, user, { platform = 'web' } = {}) {
  if (!user) return '';
  const lines = [];
  lines.push(`Using: ${platform === 'ios' ? 'the AI QS app on iPhone' : platform === 'android' ? 'the AI QS app on Android' : 'the website'}.`);
  if (user.country) lines.push(`Country on the account: ${String(user.country).slice(0, 2).toUpperCase()}.`);
  let ents = null;
  try { ents = require('./maxPlans').entitlements(user); } catch (e) { ents = null; }
  if (ents) {
    lines.push(maxLine(ents, user));
    lines.push(`Visualiser: ${ents.visualiser ? 'on' : 'not on this account'}.`);
  }
  try { const l = boqLine(require('./boqCredits').getBoqBalance(user.id, { db })); if (l) lines.push(l); } catch (e) { /* best-effort */ }
  try { const l = messageLine(require('./messageCredits').getMessageBalance(user.id)); if (l) lines.push(l); } catch (e) { /* best-effort */ }
  const jobs = jobLines(db, user.id);
  if (jobs) lines.push('Jobs sent to the QS team (latest first):', ...jobs);

  return `\n\n═══ ABOUT THIS ACCOUNT (live from the portal, read-only) ═══
Use this to answer questions about their own plan, credits and jobs. Do not recite it unprompted. If they ask about something that is not here, say you cannot see it from the chat and tell them where in the portal it is, or to email ${facts.CONTACT.email}.
For when a job will be back: ${facts.TURNAROUND.text} Work it out from the time the job was received; do not promise a time beyond that.
${lines.map((l) => (l.startsWith('  ') ? l : '- ' + l)).join('\n')}
═══`;
}

function pricesNote(user, { platform = 'web' } = {}) {
  if (inApp(platform)) {
    return `\n\n═══ IN THE APP — NO PRICES ═══
They are using the AI QS app. Do not quote the price of any MAX package, BOQ, bundle or credit, and do not tell them to buy anything on the website, by email, through Stripe or anywhere else outside the app. If they ask what something costs or how to get it, tell them what their account has now (above) and that Settings → My plan in the app shows their plan.
═══`;
  }
  const country = String((user && user.country) || 'GB').toUpperCase();
  const boq = country === 'GB'
    ? facts.bullets(facts.boqPriceLines({ inPortal: true }))
    : `- BOQ prices for their country are shown in their own currency on the BOQ credits card on My Projects and on theaiqs.co.uk; do not quote the pound prices to this account. For higher volume or bespoke work, point them at ${facts.CONTACT.email}.`;
  return `\n\n═══ AI QS PRICES (what AI QS's own products cost) ═══
These are the prices of AI QS's own products, not prices for building work. Quote them exactly when asked; never invent another figure, discount or offer.
- MAX packages: ${facts.maxPriceText()} Bought from Upgrade to MAX in the menu, or Settings → My plan.
BOQs from drawings (Submit Drawings):
${boq}
- BOQ packs are bought from the BOQ credits card on My Projects, or on Submit Drawings when credits run out.
═══`;
}

module.exports = { PLATFORMS, platformOf, inApp, accountNote, pricesNote, fmtDate, fmtDateTime };
