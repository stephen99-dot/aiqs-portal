// ═══════════════════════════════════════════════════════════════════════════════
// PRODUCT FACTS — server/productFacts.js
//
// What AI QS sells, where each thing lives in the portal, how fast the QS team
// turns work round, and how to reach a person. Both assistants read from here
// — the AI Chat inside the portal (chat.js) and the chatbot on theaiqs.co.uk
// (siteChat.js) — so a change to a price, a feature or the contact details is
// made once and both say the same thing.
//
// Pure: no database, no network. The MAX package prices and the trial come
// from maxPlans.js, the same numbers checkout charges.
//
// Prices are kept apart from the feature text on purpose. The portal chat's
// persona carries no £ figures at all (chatPricing.test.js holds it to that);
// the portal adds the product prices per turn, and only where the account may
// be shown them (never inside the iOS or Android app: App Store guideline 3.1.1
// and Google Play's payments policy).
// ═══════════════════════════════════════════════════════════════════════════════

const maxPlans = require('./maxPlans');

const CONTACT = {
  email: 'hello@theaiqs.com',
  phone: '07446 901398',
};

// Keep these in step with the pricing section of the homepage. They are quoted
// verbatim, so a drift here is a drift in what we sell.
const BOQ_PRICING = {
  single: { price: 150, label: 'Single BOQ, pay as you go' },
  bundle5: { price: 349, perBoq: 69.8, label: '5 BOQ bundle' },
  bundle10: { price: 580, perBoq: 58, label: '10 BOQ bundle' },
  bundle20: { price: 980, perBoq: 49, label: '20 BOQ bundle' },
};

// Pack sizes in the order the homepage sends local prices: [single, 5, 10, 20].
const PACK_SIZES = [1, 5, 10, 20];

// One free BOQ for a first-time customer. Claimed by sending drawings.
const FREE_OFFER = {
  headline: 'the first job free',
  detail: 'New customers get their first Bill of Quantities done free — one job, no card needed.',
  claimUrl: '/send-drawings.html?offer=free-first-boq',
};

// The QS team's turnaround on a Submit Drawings job.
const TURNAROUND = {
  cutoff: '4pm',
  text: 'Turnaround is same day: drawings in by 4pm UK time on a working day come back the same day; drawings that arrive after 4pm come back the next working day.',
};

function trialDays() { return maxPlans.trialDays(); }

// The MAX packages, from the plan definitions checkout uses.
function maxPackages() {
  const out = {};
  for (const key of maxPlans.PLAN_KEYS) {
    const p = maxPlans.PLANS[key];
    out[key] = { name: p.name, monthly: p.monthly_gbp, yearly: p.yearly_gbp, visualiser: !!p.visualiser };
  }
  return out;
}

const bullets = (lines) => lines.map((l) => `- ${l}`).join('\n');

// ── The QS service (Submit Drawings) ────────────────────────────────────────
function serviceLines() {
  return [
    'Takes construction drawings (plans, elevations, sections — sketches, photos or a written brief also work) and produces a professionally formatted Bill of Quantities.',
    'Every job comes back as an Excel BOQ (.xlsx) plus a Word findings report (.docx) covering scope, assumptions, exclusions and risks. Annotated take-off references are included so each line can be traced back to the drawing.',
    'Rates are local market rates for the country the project is in, adjusted for location, measured to the rules that market uses, checked against its building codes, and benchmarked against live supplier pricing and a rate library built from real projects.',
    'AI does the measuring, rate matching and document generation; a human with construction experience reviews every BOQ before it goes out.',
    `${TURNAROUND.text} Revisions are included.`,
    'Project types: residential extensions, new builds, loft conversions, commercial fit-outs, refurbishments, structural steelwork, metalwork fabrication, heritage conversions and similar. If someone describes something unusual, say it is worth asking rather than guessing yes or no.',
  ];
}

function whereWeWorkLines({ who = 'anyone' } = {}) {
  return [
    'We price projects worldwide: the UK and Ireland, the rest of Europe (Italy, Spain, France, Germany and so on), the US and Canada, Australia and New Zealand, South Africa, the Gulf and elsewhere.',
    `Never tell ${who} we do not work in their country. If they ask about a country, confirm we price jobs there, in their local currency with local rates.`,
  ];
}

// ── MAX ─────────────────────────────────────────────────────────────────────
function maxFeatureLines() {
  return [
    'MAX is the AI estimator inside the AI QS portal and app. A builder describes a small job ("price a 20 m² patio, taking up the old slabs") and MAX prices it in minutes from the builder\'s own rates, with every quantity, rate and assumption shown. The estimate can be edited and sent to the customer as a quote. MAX is for small jobs; a full take-off from drawings is still the Submit Drawings service.',
    'Scan a room: on site the builder walks a room with their phone — photos, sizes, doors and windows, finishes and notes are kept per room, the quantities are worked out, and MAX prices it. On an iPhone Pro the LiDAR scanner measures the room and the plan draws itself, with a 3D view. A branded survey report (PDF) and Excel schedule come out of it.',
    'The Visualiser (in the MAX + Visualiser package): take a photo of the room, say what the customer wants, and it paints the finished room onto the photo — new tiles, a new bath, the walls done — as a before-and-after, in the app and in the report. Marked as an AI concept, not to scale.',
    'Live material prices: today\'s shelf prices at Wickes, Screwfix, Toolstation and B&Q, read from the merchants\' own product pages and checked twice a week. Every MAX estimate\'s materials are priced at them, with what each merchant\'s basket comes to and a shopping list, and a line whose rate no longer covers today\'s materials is flagged. There is a Material prices page to search any product.',
    'Sending from your own email: quotes, contracts, invoices and reminders go to the builder\'s customers from the builder\'s own mailbox (Gmail, Outlook, iCloud, BT, their own domain), so replies go straight to them. AI QS never emails a builder\'s customers from its own address: until the builder connects their email they get a link to share themselves. AI QS can only send, never read, the mailbox.',
    'Contracts and e-signing: when the customer says yes, the quote becomes a written UK building contract in a minute, with the work, price and payment stages filled in; the law follows the site\'s postcode (England & Wales, Scotland, Northern Ireland), and homeowners get their 14-day right to cancel with the cancellation form. The builder signs and sends it; the customer reads it and signs on their phone, drawing their signature with a finger or typing it. Electronic signatures are valid in UK law; the contract ends with a signing certificate (who signed, when, and a fingerprint of the exact wording). The exact signed PDF is kept, every contract is on a Contracts page, and if the builder uses AI Trades Pilot the signed job goes across with the price and payment stages. For an unusual or very large job, a solicitor should look at the contract. Contracts, live material prices and sending from your own email come with the MAX packages.',
    'Talk to MAX: dictate the job or a site note with the mic (the iPhone\'s own speech recognition in the app); MAX answers in writing.',
    'The app is on the App Store (iPhone) and Google Play.',
    'The BOQ service and MAX are separate: a MAX package does not include BOQs from drawings, and BOQ credits do not include MAX.',
  ];
}

// "AI QS MAX is £59 a month or £590 a year; …" — the package prices, the trial
// and the cancel terms in one sentence block.
function maxPriceText() {
  const p = maxPackages();
  const days = trialDays();
  const trial = days > 0
    ? ` Every MAX package starts with a ${days}-day free trial: the card is taken at checkout but nothing is charged until the trial ends, and cancelling from the Plans page (Settings → My plan in the portal) before then means paying nothing.`
    : '';
  return `AI QS MAX is £${p.max.monthly} a month or £${p.max.yearly} a year; AI QS MAX + Visualiser is £${p.max_visualiser.monthly} a month or £${p.max_visualiser.yearly} a year. Paying yearly is two months free.${trial} Cancel any time.`;
}

// `inPortal` leaves out the website's "chatting is free" line: inside the
// portal the AI Chat spends message credits.
function boqPriceLines({ inPortal = false } = {}) {
  return [
    `Single BOQ, pay as you go: £${BOQ_PRICING.single.price} per BOQ.${inPortal ? '' : ' Chatting and measurements are free — you only pay when documents are generated.'}`,
    `5 BOQ bundle: £${BOQ_PRICING.bundle5.price}, which works out at £${BOQ_PRICING.bundle5.perBoq} per BOQ.`,
    `10 BOQ bundle: £${BOQ_PRICING.bundle10.price}, which works out at £${BOQ_PRICING.bundle10.perBoq} per BOQ.`,
    `20 BOQ bundle: £${BOQ_PRICING.bundle20.price}, which works out at £${BOQ_PRICING.bundle20.perBoq} per BOQ. Bundle credits never expire and include unlimited revisions, your own logo on documents, client copies and priority support.`,
    `For higher volume or bespoke work, point them at ${CONTACT.email}.`,
  ];
}

// ── AI Trades Pilot ─────────────────────────────────────────────────────────
function tradesPilotLines() {
  return [
    'AI Trades Pilot is the sister app for running the work once it is won: jobs and clients, programmes, RAMS and compliance documents, and sending work out to subcontractors to price.',
    'The two connect: the builder connects their AI QS account from inside AI Trades Pilot, and from then on signed contracts become jobs there automatically, with the client, price, payment stages and the contract.',
    'Programmes, RAMS and tendering to subcontractors are done in AI Trades Pilot, not in the AI QS portal.',
  ];
}

// ── Where things are in the portal (the logged-in chat only) ─────────────────
function portalGuideLines() {
  return [
    'Submit Drawings (main menu): upload drawings for a full priced BOQ from the QS team. One BOQ credit per job; a new account starts with one free. Progress shows on My Projects under "Drawings with our QS team".',
    'My Projects (main menu): every job, its status, and the finished documents to download (the Excel BOQ and the findings report). On a finished job, "Amend numbers & generate your Client Copy" opens the Builder Pack: adjust quantities and rates, add their margin, and download a copy with their own logo, plus a trade rollup and materials and labour schedules.',
    'Price a job and Ask MAX (main menu, MAX accounts): describe a small job or walk the rooms with the phone, and MAX prices it. Ask MAX is also the mic button.',
    'Jobs (main menu): every job priced through Price a job, with its rooms, scans and estimate.',
    'Estimates (main menu, MAX accounts): every MAX estimate — edit it, send it to the customer as a quote, and turn an accepted quote into a contract.',
    'Contracts (main menu, MAX accounts): every contract sent, its signing status, and the signed copies.',
    'Material prices (main menu, MAX accounts): search today\'s merchant prices.',
    'How-to videos (main menu): short videos of the portal doing each thing.',
    'Settings → My Rates: their own rates, which MAX prices from. Settings → AI Memory: what this assistant remembers about them, which they can edit or delete. Settings → Branding & Logo: the logo and company details that go on their documents. Settings → My plan: their MAX package, its renewal, and cancelling.',
    'BOQ credits pay for Submit Drawings jobs. Message credits pay for this chat, one per message; when they run out the person contacts us to top up.',
  ];
}

module.exports = {
  CONTACT, BOQ_PRICING, PACK_SIZES, FREE_OFFER, TURNAROUND,
  trialDays, maxPackages, bullets,
  serviceLines, whereWeWorkLines, maxFeatureLines, maxPriceText, boqPriceLines,
  tradesPilotLines, portalGuideLines,
};
