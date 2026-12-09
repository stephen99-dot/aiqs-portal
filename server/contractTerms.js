// ═══════════════════════════════════════════════════════════════════════════════
// CONTRACTS — server/contractTerms.js
//
// Builds the building contract a builder sends their client to sign, from the
// estimate, the builder's business details and the job's terms. Plain English,
// "we" = the builder, "you" = the client. Pure: no database, no I/O — the
// routes pass everything in and store what comes out.
//
// The contract changes with WHO the client is and WHERE the work is:
//
//   client_type  homeowner   a consumer having work done on the home they live
//                            in (or will live in) — a "residential occupier"
//                individual  a consumer, but not their own home (a relative's
//                            house, a second home they don't occupy)
//                business    a company, landlord, charity or other organisation
//   jurisdiction EW (England & Wales) · SC (Scotland) · NI (Northern Ireland)
//
// What that switches on (each rule is in code below, with its source):
//
//   Consumers (homeowner, individual)
//     • Consumer Contracts (Information, Cancellation and Additional Charges)
//       Regulations 2013 — the pre-contract information (Schedule 2), the
//       14-day right to cancel with the statutory instructions and the model
//       cancellation form (Schedule 3), and the express request to start inside
//       the cancellation period (reg. 36) with its acknowledgement. A contract
//       signed through a link is a distance contract, so this always applies.
//     • Consumer Rights Act 2015 — reasonable care and skill (s.49), what we
//       said is binding (s.50), reasonable time (s.52), remedies; no term may
//       take those away (s.57), and terms must be fair and prominent (Part 2):
//       so no "entire agreement" clause and no liability cap for consumers.
//     • ADR for Consumer Disputes Regulations 2015 — the ADR body, or what we
//       will do if a complaint cannot be settled.
//   Anyone who is not a residential occupier (individual, business)
//     • Housing Grants, Construction and Regeneration Act 1996 Part II (as
//       amended by the Local Democracy, Economic Development and Construction
//       Act 2009) / Construction Contracts (Northern Ireland) Order 1997 —
//       payment due and final dates, payment and pay less notices, the right
//       to suspend, adjudication at any time, no pay-when-paid. (s.106 excludes
//       contracts with residential occupiers.)
//   Businesses
//     • Late Payment of Commercial Debts (Interest) Act 1998 — statutory
//       interest and compensation (business to business only).
//   Everyone
//     • CDM 2015 (domestic clients' duties pass to the contractor), Building
//       Regulations / Building (Scotland) Act 2003 / NI Building Regulations,
//       the Party Wall etc. Act 1996 (England & Wales only), the waste duty of
//       care, asbestos, insurance, guarantee, variations, UK GDPR, electronic
//       signatures (Electronic Communications Act 2000).
//
// This is a template for the builder, not legal advice; the builder sees that
// note, the client does not. validate() returns errors that stop a contract
// being sent (no trader address, payments that don't add up…) and warnings
// (a deposit over 25%, no ADR body, no insurance…).
// ═══════════════════════════════════════════════════════════════════════════════

const crypto = require('crypto');

const TEMPLATE_VERSION = '2026-12';

const CLIENT_TYPES = {
  homeowner: { consumer: true, residentialOccupier: true, label: 'Homeowner — work on the home they live in', short: 'Homeowner' },
  individual: { consumer: true, residentialOccupier: false, label: 'Private individual — not their own home', short: 'Private individual' },
  business: { consumer: false, residentialOccupier: false, label: 'Business, landlord or organisation', short: 'Business' },
};

const JURISDICTIONS = {
  EW: { name: 'England and Wales', law: 'the law of England and Wales', courts: 'the courts of England and Wales' },
  SC: { name: 'Scotland', law: 'Scots law', courts: 'the Scottish courts' },
  NI: { name: 'Northern Ireland', law: 'the law of Northern Ireland', courts: 'the courts of Northern Ireland' },
};

const BUSINESS_TYPES = { sole_trader: 'Sole trader', partnership: 'Partnership', limited: 'Limited company', llp: 'LLP' };

const BUILDING_CONTROL = {
  builder: 'We will make the Building Regulations application (or notify the work through a competent person scheme) and arrange the inspections.',
  client: 'You will make the Building Regulations application and arrange the inspections. We will build to the approved plans and give the inspector access.',
  competent_person: 'We will self-certify the work through a competent person scheme and give you the certificate when the work is finished.',
  not_needed: 'We do not believe this work needs Building Regulations approval. If it turns out that it does, we will tell you and agree how it is handled before going on.',
};

const DEFAULT_TERMS = {
  client_type: 'homeowner',
  jurisdiction: 'EW',
  start_text: '',
  duration_text: '',
  working_hours: '8am to 5pm, Monday to Friday (not bank holidays)',
  payments: [
    { label: 'Deposit', pct: 20, due: 'signing' },
    { label: 'On completion', pct: 80, due: 'completion' },
  ],
  payment_days: 7,
  payment_methods: 'Bank transfer',
  retention_pct: 0,
  guarantee_months: 12,
  building_control: 'not_needed',
  planning_by: 'client',
  party_wall_by: 'client',
  waste_included: true,
  client_supplied: '',
  exclusions: [],
  assumptions: [],
  extra_terms: '',
  early_start: true,
};

// ── Small helpers ────────────────────────────────────────────────────────────
const num = (v) => { const n = parseFloat(v); return Number.isFinite(n) ? n : 0; };
const round2 = (n) => Math.round(num(n) * 100) / 100;
const clean = (s, n = 2000) => String(s == null ? '' : s).replace(/\r/g, '').replace(/[ \t]+/g, ' ').trim().slice(0, n);
const oneLine = (s, n = 300) => clean(s, n).replace(/\s*\n+\s*/g, ', ');
const list = (a, n = 40, len = 300) => (Array.isArray(a) ? a : String(a || '').split(/\n+/)).map((x) => clean(x, len)).filter(Boolean).slice(0, n);
function money(n, currency = 'GBP') {
  const sym = currency === 'EUR' ? '€' : '£';
  return sym + round2(n).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
const plural = (n, w) => n + ' ' + w + (n === 1 ? '' : 's');

// Scotland's postcode areas (TD15 is Berwick, in England); BT is Northern Ireland.
const SCOTTISH_AREAS = new Set(['AB', 'DD', 'DG', 'EH', 'FK', 'G', 'HS', 'IV', 'KA', 'KW', 'KY', 'ML', 'PA', 'PH', 'TD', 'ZE']);
function jurisdictionForPostcode(text) {
  const m = String(text || '').toUpperCase().match(/\b([A-Z]{1,2})(\d{1,2})[A-Z]?\s*\d[A-Z]{2}\b/);
  if (!m) return null;
  if (m[1] === 'BT') return 'NI';
  if (m[1] === 'TD' && m[2] === '15') return 'EW';
  if (SCOTTISH_AREAS.has(m[1])) return 'SC';
  return 'EW';
}

// Where the work is: the estimate's site address, else the client's own
// address (most domestic work is at the client's home). The contract editor
// shows which, and the builder can type a different one.
function siteOf(quote, client) {
  const q = quote || {};
  const c = client || {};
  return clean(q.location || q.site_address || c.address, 400);
}

// ── Terms: fill gaps with defaults, coerce types, cap lengths ────────────────
function normaliseTerms(raw) {
  const t = { ...DEFAULT_TERMS, ...(raw && typeof raw === 'object' ? raw : {}) };
  const out = {
    client_type: CLIENT_TYPES[t.client_type] ? t.client_type : 'homeowner',
    jurisdiction: JURISDICTIONS[t.jurisdiction] ? t.jurisdiction : 'EW',
    // true once the builder picks the law by hand; until then it follows the
    // site's postcode (contractRoutes.js).
    jurisdiction_set: t.jurisdiction_set === true,
    start_text: oneLine(t.start_text, 160),
    duration_text: oneLine(t.duration_text, 160),
    working_hours: oneLine(t.working_hours, 160) || DEFAULT_TERMS.working_hours,
    payments: (Array.isArray(t.payments) ? t.payments : []).slice(0, 12).map((p) => ({
      label: oneLine(p && p.label, 80) || 'Payment',
      pct: p && p.amount != null && p.pct == null ? null : round2(p && p.pct),
      amount: p && p.amount != null && p.pct == null ? round2(p.amount) : null,
      due: ['signing', 'start', 'milestone', 'completion', 'date'].includes(p && p.due) ? p.due : 'milestone',
      milestone: oneLine(p && p.milestone, 160),
      date: p && /^\d{4}-\d{2}-\d{2}$/.test(String(p.date || '')) ? p.date : null,
    })),
    payment_days: Math.max(0, Math.min(60, Math.round(num(t.payment_days)) || 0)),
    payment_methods: oneLine(t.payment_methods, 160) || 'Bank transfer',
    retention_pct: Math.max(0, Math.min(10, round2(t.retention_pct))),
    guarantee_months: Math.max(0, Math.min(120, Math.round(num(t.guarantee_months)))),
    building_control: BUILDING_CONTROL[t.building_control] ? t.building_control : 'not_needed',
    planning_by: ['client', 'builder', 'not_needed'].includes(t.planning_by) ? t.planning_by : 'client',
    party_wall_by: ['client', 'builder', 'not_needed'].includes(t.party_wall_by) ? t.party_wall_by : 'client',
    waste_included: t.waste_included !== false,
    client_supplied: clean(t.client_supplied, 1000),
    exclusions: list(t.exclusions, 30),
    assumptions: list(t.assumptions, 30),
    extra_terms: clean(t.extra_terms, 4000),
    early_start: t.early_start !== false,
  };
  if (!out.payments.length) out.payments = DEFAULT_TERMS.payments.map((p) => ({ ...p, amount: null, milestone: '', date: null }));
  // Retention is a business-contract device; consumers get the guarantee instead.
  if (CLIENT_TYPES[out.client_type].consumer) out.retention_pct = 0;
  if (!out.payment_days) out.payment_days = CLIENT_TYPES[out.client_type].consumer ? 7 : 14;
  return out;
}

// The builder's business details (contract_profiles), cleaned.
function normaliseProfile(raw) {
  const p = raw && typeof raw === 'object' ? raw : {};
  return {
    legal_name: oneLine(p.legal_name, 160),
    trading_name: oneLine(p.trading_name, 160),
    business_type: BUSINESS_TYPES[p.business_type] ? p.business_type : 'sole_trader',
    company_number: oneLine(p.company_number, 20).toUpperCase(),
    address: clean(p.address, 400),
    registered_address: clean(p.registered_address, 400),
    phone: oneLine(p.phone, 40),
    email: oneLine(p.email, 160),
    vat_number: oneLine(p.vat_number, 30).toUpperCase(),
    insurer: oneLine(p.insurer, 120),
    public_liability: Math.max(0, Math.round(num(p.public_liability))),
    employers_liability: !!p.employers_liability,
    trade_bodies: oneLine(p.trade_bodies, 240),
    adr_body: oneLine(p.adr_body, 160),
    adr_url: oneLine(p.adr_url, 200),
    complaints_contact: oneLine(p.complaints_contact, 200),
    signatory_name: oneLine(p.signatory_name, 120),
    signatory_role: oneLine(p.signatory_role, 80),
  };
}

function normaliseClient(raw) {
  const c = raw && typeof raw === 'object' ? raw : {};
  return {
    name: oneLine(c.name, 160),
    company: oneLine(c.company, 160),
    email: oneLine(c.email, 160).toLowerCase(),
    phone: oneLine(c.phone, 40),
    address: clean(c.address, 400),
  };
}

// ── Payments: amounts of the total (inc VAT), last stage takes the pennies ──
function paymentSchedule(terms, total) {
  const rows = terms.payments.map((p) => ({ ...p, amount_inc_vat: p.amount != null ? round2(p.amount) : round2(total * num(p.pct) / 100) }));
  const pctTotal = round2(terms.payments.reduce((a, p) => a + (p.pct != null ? num(p.pct) : 0), 0));
  const allPct = terms.payments.every((p) => p.pct != null);
  if (allPct && Math.abs(pctTotal - 100) < 0.001 && rows.length) {
    const others = round2(rows.slice(0, -1).reduce((a, r) => a + r.amount_inc_vat, 0));
    rows[rows.length - 1].amount_inc_vat = round2(total - others);
  }
  const sum = round2(rows.reduce((a, r) => a + r.amount_inc_vat, 0));
  return { rows, sum, pctTotal, allPct };
}
function dueText(p) {
  if (p.due === 'signing') return 'when the contract is signed';
  if (p.due === 'start') return 'when work starts on site';
  if (p.due === 'completion') return 'when the work is finished';
  if (p.due === 'date') return p.date ? 'on ' + new Date(p.date + 'T12:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }) : 'on the agreed date';
  return p.milestone ? 'when ' + p.milestone.replace(/^when\s+/i, '') : 'at the agreed stage';
}

// ── Checks before a contract can be sent ─────────────────────────────────────
// errors stop the send; warnings are shown to the builder only.
function validate({ profile, terms, client, quote }) {
  const P = normaliseProfile(profile);
  const T = normaliseTerms(terms);
  const C = normaliseClient(client);
  const type = CLIENT_TYPES[T.client_type];
  const errors = [];
  const warnings = [];
  const total = round2(quote && quote.grand_total);

  // Who the trader is — required pre-contract information (CCR Sch. 2 (b)–(d)).
  if (!P.legal_name) errors.push({ field: 'profile.legal_name', message: 'Add your legal business name (your own name if you are a sole trader).' });
  if (!P.address) errors.push({ field: 'profile.address', message: 'Add your business address — the law requires a geographic address on a consumer contract.' });
  if (!P.phone) errors.push({ field: 'profile.phone', message: 'Add a phone number for the contract.' });
  if (!P.email) errors.push({ field: 'profile.email', message: 'Add an email address for the contract and for cancellations.' });
  if ((P.business_type === 'limited' || P.business_type === 'llp') && !P.company_number) errors.push({ field: 'profile.company_number', message: 'A limited company or LLP must show its company number.' });
  if ((P.business_type === 'limited' || P.business_type === 'llp') && !P.registered_address && !P.address) errors.push({ field: 'profile.registered_address', message: 'Add your registered office address.' });
  if (!P.signatory_name) errors.push({ field: 'profile.signatory_name', message: 'Add the name of the person who signs contracts for the business.' });

  // Who the client is and where the work is.
  if (!C.name) errors.push({ field: 'client.name', message: 'Add the client\'s name.' });
  if (!C.address) errors.push({ field: 'client.address', message: 'Add the client\'s address.' });
  if (!C.email) errors.push({ field: 'client.email', message: 'Add the client\'s email — the signed contract and the cancellation notice are sent there.' });
  else if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(C.email)) errors.push({ field: 'client.email', message: 'That client email does not look right.' });
  if (T.client_type === 'business' && !C.company) warnings.push({ field: 'client.company', message: 'Add the client\'s company or organisation name, so the contract is with the business, not the person.' });
  if (!quote || !siteOf(quote, C)) errors.push({ field: 'site', message: 'Add the address where the work is.' });

  // The money.
  if (!(total > 0)) errors.push({ field: 'price', message: 'The estimate has no total yet.' });
  if (quote && (quote.currency || 'GBP') !== 'GBP') errors.push({ field: 'currency', message: 'Contracts are for UK work priced in pounds.' });
  const sched = paymentSchedule(T, total);
  if (total > 0 && Math.abs(sched.sum - total) > 0.01) {
    errors.push({ field: 'terms.payments', message: 'The payments come to ' + money(sched.sum) + ' but the contract price is ' + money(total) + (sched.allPct ? ' — the percentages add up to ' + sched.pctTotal + '%, not 100%.' : '.') });
  }
  if (sched.rows.some((r) => !(r.amount_inc_vat > 0))) errors.push({ field: 'terms.payments', message: 'Every payment needs an amount.' });
  const upfront = sched.rows.filter((r) => r.due === 'signing').reduce((a, r) => a + r.amount_inc_vat, 0);
  const upfrontPct = total > 0 ? Math.round((upfront / total) * 100) : 0;
  if (type.consumer && upfrontPct > 25) warnings.push({ field: 'terms.payments', message: 'A ' + upfrontPct + '% deposit is high for a consumer. Trade guidance (TrustMark, the FMB) is 25% or less, and more can be challenged as unfair unless it pays for materials ordered specially for the job — say so in the stage name.' });
  if (type.consumer && sched.rows.some((r) => r.due === 'signing') && T.early_start === false) warnings.push({ field: 'terms.early_start', message: 'You take a deposit on signing but the client cannot ask to start early: if they cancel within 14 days you must refund it in full.' });

  // Things worth having.
  if (!P.insurer || !P.public_liability) warnings.push({ field: 'profile.insurer', message: 'Add your public liability insurer and cover — clients look for it and it goes in the contract.' });
  if (type.consumer && !P.adr_body) warnings.push({ field: 'profile.adr_body', message: 'No dispute resolution (ADR) body named. That is allowed — the contract then says you will name one if a complaint cannot be settled — but trade bodies such as TrustMark require one.' });
  if (!T.start_text) warnings.push({ field: 'terms.start_text', message: 'Give a start date or window (e.g. "week commencing 11 January 2027" or "within 4 weeks of signing").' });
  if (!T.duration_text) warnings.push({ field: 'terms.duration_text', message: 'Say how long the work should take.' });
  if (T.extra_terms) warnings.push({ field: 'terms.extra_terms', message: 'Your extra terms are added as written. For a consumer they must be fair and plain — no taking away legal rights, no one-sided penalties.' });
  if (P.vat_number && quote && num(quote.vat_pct) === 0) warnings.push({ field: 'price', message: 'You are VAT registered but the estimate charges no VAT — check the rate (some work is 0% or 5%).' });
  if (!P.vat_number && quote && num(quote.vat_pct) > 0) warnings.push({ field: 'price', message: 'The estimate charges VAT but there is no VAT number in your business details.' });

  return { ok: errors.length === 0, errors, warnings, schedule: sched, upfront_pct: upfrontPct };
}

// ── The contract ─────────────────────────────────────────────────────────────
// Returns the full document as data: key facts, numbered sections of clauses,
// the schedule of works, payments, cancellation notice and form. The same
// object is rendered to the signing page and the PDF, and hashed.
function build({ profile, terms, client, quote, lines, number, issuedAt }) {
  const P = normaliseProfile(profile);
  const T = normaliseTerms(terms);
  const C = normaliseClient(client);
  const type = CLIENT_TYPES[T.client_type];
  const J = JURISDICTIONS[T.jurisdiction];
  const constructionAct = !type.residentialOccupier;
  const currency = (quote && quote.currency) || 'GBP';
  const m = (n) => money(n, currency);
  const total = round2(quote.grand_total);
  const net = round2(num(quote.grand_total) - num(quote.vat_amount));
  const sched = paymentSchedule(T, total);
  const trader = P.trading_name && P.trading_name !== P.legal_name ? P.legal_name + ' trading as ' + P.trading_name : P.legal_name;
  const traderShort = P.trading_name || P.legal_name;
  const site = siteOf(quote, C);
  const clientName = T.client_type === 'business' && C.company ? C.company + (C.name ? ' (contact: ' + C.name + ')' : '') : C.name;
  const contactLine = [P.address.replace(/\n+/g, ', '), P.phone, P.email].filter(Boolean).join(' · ');

  // Schedule of works: the estimate's lines by section, with the client-facing
  // figures only (no labour / materials split, no internal flags).
  const sections = [];
  for (const l of lines || []) {
    const name = clean(l.section, 120) || 'Works';
    let s = sections.find((x) => x.name === name);
    if (!s) { s = { name, items: [], total: 0 }; sections.push(s); }
    const lt = round2(l.line_total != null ? l.line_total : num(l.qty) * num(l.rate));
    s.items.push({ item: clean(l.item, 200), description: clean(l.description, 600), qty: round2(l.qty), unit: clean(l.unit, 16), rate: round2(l.rate), total: lt });
    s.total = round2(s.total + lt);
  }

  const S = []; // sections of clauses
  const add = (id, title, clauses) => S.push({ id, title, clauses: clauses.filter(Boolean) });

  add('parties', 'The parties and the work', [
    'This contract is between ' + trader + (P.business_type === 'limited' || P.business_type === 'llp' ? ' (company number ' + P.company_number + (P.registered_address ? ', registered office ' + P.registered_address.replace(/\n+/g, ', ') : '') + ')' : '') + ' ("we", "us") and ' + clientName + ' ("you"), for building work at ' + site + ' (the "site").',
    'The work is described in Schedule 1 (the schedule of works), which comes from our ' + (quote.quote_number ? 'quote ' + quote.quote_number : 'quote') + '. If anything in Schedule 1 conflicts with these terms, these terms apply.',
    T.client_supplied ? 'You will supply: ' + T.client_supplied + '. You are responsible for these items being suitable and arriving on time; we will fit them with reasonable care and skill.' : null,
    T.exclusions.length ? 'Not included: ' + T.exclusions.join('; ') + '.' : null,
    T.assumptions.length ? 'The price is based on: ' + T.assumptions.join('; ') + '. If any of these turns out not to be true, clause 5.3 applies.' : null,
  ]);

  add('price', 'The price', [
    'The price for the work in Schedule 1 is ' + m(total) + (num(quote.vat_amount) > 0 ? ', made up of ' + m(net) + ' plus VAT at ' + num(quote.vat_pct) + '% of ' + m(quote.vat_amount) : P.vat_number ? ' (no VAT is charged on this work)' : ' (we are not registered for VAT, so no VAT is added)') + '.',
    'This is a fixed price for the work described. It only changes for variations you agree under section 5, or as set out in clause 5.3.',
    T.waste_included ? 'The price includes taking away the waste from the work, using a registered waste carrier.' : 'Taking waste away is not included unless Schedule 1 says so.',
  ]);

  const payClauses = [
    'You will pay us in these stages: ' + sched.rows.map((r) => r.label + ' ' + m(r.amount_inc_vat) + ' ' + dueText(r)).join('; ') + '.',
    'We will send you an invoice for each stage when it falls due. Please pay within ' + plural(T.payment_days, 'day') + ' of the invoice, by ' + T.payment_methods + '.',
  ];
  if (constructionAct) {
    const actName = T.jurisdiction === 'NI'
      ? 'the Construction Contracts (Northern Ireland) Order 1997'
      : 'the Housing Grants, Construction and Regeneration Act 1996';
    const scheme = T.jurisdiction === 'NI' ? 'the Scheme for Construction Contracts in Northern Ireland Regulations (Northern Ireland) 1999'
      : T.jurisdiction === 'SC' ? 'the Scheme for Construction Contracts (Scotland) Regulations 1998' : 'the Scheme for Construction Contracts (England and Wales) Regulations 1998';
    payClauses.push(
      'Construction payment rules (' + actName + ', as amended). The due date for each payment is the date the stage is reached. We will give you our invoice as the payment notice, no later than 5 days after the due date, showing the sum we consider due and how it is worked out. The final date for payment is ' + plural(T.payment_days, 'day') + ' after the due date.',
      'If you intend to pay less than the sum in our invoice, you must give us a written pay less notice no later than 3 days before the final date for payment, saying the sum you consider due and how it is worked out. Otherwise you must pay the sum in our invoice by the final date.',
      'If a sum due is not paid in full by the final date for payment (and no valid pay less notice has been given), we may suspend all or part of the work after giving you at least 7 days\' written notice of our intention and why. We are then entitled to a reasonable extension of time and our reasonable costs of suspending and starting again.',
      'Our payment does not depend on any payment you receive from anyone else.',
      T.retention_pct > 0 ? 'You may keep back ' + T.retention_pct + '% of each payment as retention. Half is due at completion and the rest at the end of the guarantee period in clause 8.1, less the reasonable cost of putting right any defect we have been told about and not put right.' : null,
      'Either of us may refer a dispute to adjudication at any time. ' + scheme.charAt(0).toUpperCase() + scheme.slice(1) + ' (as amended) apply to the adjudication.',
    );
  }
  if (T.client_type === 'business') {
    payClauses.push('If you pay late, we may claim statutory interest and compensation under the Late Payment of Commercial Debts (Interest) Act 1998.');
  } else {
    payClauses.push('If you pay late, we may charge interest on the late amount at 4% a year above the Bank of England base rate, from the date it was due until it is paid. We will not charge interest on an amount you have reasonably disputed in writing while the dispute is being settled.');
  }
  add('payment', 'Paying us', payClauses);

  add('timing', 'When the work happens', [
    'We will start ' + (T.start_text || 'on a date we agree with you') + (T.duration_text ? ', and expect the work to take ' + T.duration_text : '') + '. ' + (type.consumer ? 'Work will not start inside your 14-day cancellation period unless you ask us to (section 11).' : ''),
    'We will work ' + T.working_hours + ', unless we agree otherwise with you.',
    'If we are going to be late, we will tell you as soon as we know, with the reason and a new date. If the delay is caused by you, by a variation, by something found under clause 5.3, or by events outside our reasonable control (such as severe weather, a supplier failing to deliver, or illness), we will have a reasonable extension of time.',
    type.consumer ? 'We will finish within a reasonable time. If we are late for a reason within our control, you have your legal rights.' : null,
  ]);

  add('changes', 'Changes to the work', [
    'Either of us may ask for a change (a "variation"). We will tell you in writing — by email, or through our portal — what it will cost and how it affects the timing, and we will only do it once you have agreed in writing.',
    'We will not charge for extra work you have not agreed, unless it is urgent to prevent damage or danger; then we will tell you straight away and charge a fair price.',
    'If we find something that could not reasonably have been seen or expected when we priced the work — for example hidden rot or damp, unrecorded pipes or cables, poor ground, or a structural problem — we will stop that part of the work, tell you, and agree with you what to do and what it costs before going on.',
  ]);

  const regsLine = T.jurisdiction === 'SC'
    ? (T.building_control === 'client' ? 'You will obtain any building warrant needed and the completion certificate. We will build to the warrant drawings.' : T.building_control === 'not_needed' ? 'We do not believe this work needs a building warrant. If it does, we will tell you and agree how it is handled before going on.' : 'We will apply for any building warrant needed and help you obtain the completion certificate.')
    : BUILDING_CONTROL[T.building_control];
  add('ours', 'What we will do', [
    'Carry out the work with reasonable care and skill, using materials of satisfactory quality and fit for their purpose, and to the standard of a competent builder.',
    'Build to the relevant Building Regulations' + (T.jurisdiction === 'SC' ? ' (Building (Scotland) Act 2003)' : T.jurisdiction === 'NI' ? ' (Building Regulations (Northern Ireland) 2012)' : '') + ' and the manufacturers\' instructions. ' + regsLine,
    'Keep the site safe and reasonably tidy, protect your property and belongings from damage by our work, and leave the site clean when we finish.',
    'Use competent people. We may use subcontractors; we stay responsible for their work.',
    type.consumer
      ? 'Health and safety: as you are a domestic client, your duties under the Construction (Design and Management) Regulations 2015' + (T.jurisdiction === 'EW' ? ', and, where they apply, your duties as a client under the Building Regulations dutyholder rules,' : '') + ' pass to us while we are the only contractor, unless you appoint someone else in writing.'
      : 'Health and safety: you are the client under the Construction (Design and Management) Regulations 2015. We will plan, manage and monitor our work safely and co-operate with any principal designer or principal contractor you appoint.',
    'If we find material we suspect contains asbestos, we will stop work in that area and tell you. Testing and removal are not included unless Schedule 1 says so.',
  ]);

  const permissions = [];
  if (T.planning_by === 'client') permissions.push('obtain any planning permission, listed building consent or landlord, freeholder or lender consent the work needs before it starts');
  if (T.planning_by === 'builder') permissions.push('give us the information we need to apply for the planning permission we have agreed to obtain');
  if (T.jurisdiction === 'EW' && T.party_wall_by === 'client') permissions.push('serve any notices needed under the Party Wall etc. Act 1996 and reach agreement with your neighbours before work that affects a shared wall or boundary starts');
  add('yours', 'What you will do', [
    'Give us safe access to the site during our working hours, and the use of water and electricity.',
    'Clear the work areas of furniture and belongings (or let us know in advance if you need help with this), and keep children and pets away from the work.',
    permissions.length ? 'Before the work starts: ' + permissions.join('; ') + '.' : null,
    T.jurisdiction === 'EW' && T.party_wall_by === 'builder' ? 'We will serve any Party Wall etc. Act 1996 notices on your behalf; any surveyors\' fees are payable by you unless Schedule 1 says otherwise.' : null,
    'Tell us about anything you know of that could affect the work — such as asbestos, hidden services, previous problems with the building, or restrictions on the property.',
    'Tell your home or buildings insurer about the work before it starts.',
    'Pay us as set out in section 3.',
  ]);

  add('insurance', 'Insurance', [
    P.insurer && P.public_liability ? 'We hold public liability insurance with ' + P.insurer + ' for ' + money(P.public_liability, 'GBP').replace(/\.00$/, '') + ' for any one claim' + (P.employers_liability ? ', and employers\' liability insurance' : '') + '. We will show you the certificate on request.' : 'We hold public liability insurance' + (P.employers_liability ? ' and employers\' liability insurance' : '') + ' and will show you the certificate on request.',
    'Your existing building and contents remain covered by your own insurance; please check your policy covers building work.',
  ]);

  add('guarantee', 'Finishing, defects and our guarantee', [
    'When we finish, we will walk round the work with you and agree a list of anything to put right ("snagging"). We will put those things right within a reasonable time.',
    T.guarantee_months > 0
      ? 'We guarantee our workmanship, and the materials we supply, for ' + plural(T.guarantee_months, 'month') + ' from completion. If a defect caused by our work or materials appears in that time, tell us and we will put it right at no cost to you. This does not cover fair wear and tear, misuse, items you supplied, or work altered by others.'
      : 'If a defect caused by our work or materials appears after completion, tell us and we will put it right.',
    type.consumer ? 'This guarantee is in addition to your legal rights: you are entitled to have the work done with reasonable care and skill, and if it is not, to have it put right or, if that is not possible, a price reduction (Consumer Rights Act 2015). Nothing in this contract affects those rights.' : null,
    'We will give you any certificates, guarantees and manuals for the work and products when the work is finished and paid for.',
  ]);

  const liability = type.consumer
    ? [
      'We are responsible for loss or damage you suffer that is a foreseeable result of our breaking this contract or our failing to use reasonable care and skill. We are not responsible for loss that was not foreseeable when the contract was made.',
      'Nothing in this contract limits our liability for death or personal injury caused by our negligence, for fraud, or for anything else the law does not allow us to limit.',
      'What we told you about ourselves or the work, in writing or in person, which you took into account in deciding to go ahead, forms part of this contract.',
    ]
    : [
      'Our total liability under this contract is limited to the contract price, except for death or personal injury caused by our negligence, fraud, damage to property covered by our public liability insurance (up to the insured amount), or anything else the law does not allow us to limit.',
      'Neither of us is liable for loss of profit or indirect loss.',
    ];
  add('liability', 'Responsibility for loss', liability);

  add('ending', 'Ending the contract', [
    'Either of us may end this contract by written notice if the other seriously breaks it and does not put it right within 14 days of being asked to in writing — for example, if you do not pay a sum that is due, or if we stop work without good reason.',
    'If the contract ends, you will pay for the work done and for materials ordered for the job that cannot be returned or used elsewhere (less anything already paid), and we will leave the site safe. If it ends because we broke it, we will refund anything you have paid for work not done, and you may claim your reasonable extra costs of finishing it.',
    type.consumer ? 'This does not affect your right to cancel in section 11, or your other legal rights.' : null,
  ]);

  const complaints = [
    'If you are unhappy with anything, please tell us first' + (P.complaints_contact ? ' (' + P.complaints_contact + ')' : ' using the contact details above') + '. We will acknowledge your complaint within 5 working days and try to settle it within 28 days.',
  ];
  if (type.consumer) {
    complaints.push(P.adr_body
      ? 'If we cannot settle it, you can refer it to ' + P.adr_body + (P.adr_url ? ' (' + P.adr_url + ')' : '') + ', an alternative dispute resolution body we use. You can also go to court.'
      : 'If we cannot settle it, we will tell you in writing, give you the details of an alternative dispute resolution body that could deal with it, and say whether we are willing to use it. You can also go to court.');
  }
  if (P.trade_bodies) complaints.push('We are members of, or registered with: ' + P.trade_bodies + '. We follow their codes of practice.');
  add('complaints', 'Complaints and disputes', complaints);

  if (type.consumer) {
    add('cancel', 'Your right to cancel', [
      'You have the right to cancel this contract within 14 days without giving any reason. The cancellation period ends 14 days after the day the contract is signed (the day you sign it here).',
      'To cancel, tell us of your decision by a clear statement — by email to ' + P.email + ', by phone on ' + P.phone + ', by letter to ' + P.address.replace(/\n+/g, ', ') + ', or using the "Cancel this contract" button on the page where you signed. You may use the model cancellation form below, but you do not have to. To meet the deadline, it is enough to send your message before the 14 days end. If you cancel online, we will acknowledge it by email straight away.',
      'If you cancel, we will refund all payments received from you without undue delay, and no later than 14 days after the day we are told of your decision, using the same payment method you used unless you expressly agree otherwise. You will not pay any fees for the refund.',
      T.early_start
        ? 'Work will not start within the 14 days unless you ask us to in writing (you can do this when you sign). If you ask us to start within the 14 days and then cancel, you will pay an amount in proportion to the work done up to the time you tell us you are cancelling, compared with the whole contract. If the work is completely finished within the 14 days at your request, you will no longer be able to cancel.'
        : 'We will not start work until the 14-day cancellation period has ended.',
    ]);
  }

  add('data', 'Your information', [
    'We use your personal information to carry out this contract, to keep records the law requires, and to contact you about the work. We keep it securely, share it only with those who need it for the work (such as our suppliers, subcontractors, building control and our accountant), and handle it in line with UK data protection law (UK GDPR and the Data Protection Act 2018).',
  ]);

  add('general', 'General', [
    'Notices under this contract can be given by email to the addresses in it, or by post. An email notice counts as given on the day it is sent if sent during working hours, otherwise the next working day.',
    'You and we agree to sign this contract electronically. Typing your name and confirming is your signature (Electronic Communications Act 2000), and an electronic copy is as valid as a paper one. We keep a record of when, how and from where it was signed, and a fingerprint of the exact document signed.',
    'No one else has any rights under this contract, and neither of us may transfer it to anyone else without the other\'s written agreement (we may still use subcontractors under clause 6.4).',
    T.client_type === 'business' ? 'This contract, with Schedule 1, is the whole agreement between us about the work.' : null,
    'This contract is governed by ' + J.law + '. ' + (type.consumer ? 'You can bring legal proceedings about it in ' + J.courts + ', or, if you live elsewhere in the UK, in the courts where you live.' : 'Subject to adjudication under section 3, ' + J.courts + ' have exclusive jurisdiction.'),
  ]);

  if (T.extra_terms) add('extra', 'Additional terms', T.extra_terms.split(/\n{2,}|\n(?=\s*[-•*\d])/).map((x) => x.replace(/^\s*[-•*]\s*/, '').trim()).filter(Boolean));

  // Number every clause "section.clause" for reference (clause 5.3 etc.).
  S.forEach((s, i) => { s.number = i + 1; s.clauses = s.clauses.map((text, j) => ({ ref: (i + 1) + '.' + (j + 1), text })); });
  const refOf = (id) => { const s = S.find((x) => x.id === id); return s ? s.number : null; };
  // Fix the cross-references to their real numbers (they are written for the
  // default order; sections are only ever added in this order).
  const xref = { 'section 3': 'section ' + refOf('payment'), 'section 5': 'section ' + refOf('changes'), 'clause 5.3': 'clause ' + refOf('changes') + '.3', 'section 11': 'section ' + refOf('cancel'), 'clause 6.4': 'clause ' + refOf('ours') + '.4', 'clause 8.1': 'clause ' + refOf('guarantee') + '.2' };
  for (const s of S) if (s.id !== 'extra') for (const c of s.clauses) c.text = c.text.replace(/\b(section \d+|clause \d+\.\d+)\b/g, (k) => xref[k] || k);

  // Pre-contract information — the key facts shown first (CCR Sch. 2).
  const keyFacts = [
    { k: 'Who we are', v: [trader, P.address.replace(/\n+/g, ', '), P.phone, P.email, P.company_number ? 'Company no. ' + P.company_number : null, P.vat_number ? 'VAT no. ' + P.vat_number : null].filter(Boolean).join(' · ') },
    { k: 'The work', v: (quote.project_name ? quote.project_name + ' — ' : '') + 'as listed in Schedule 1, at ' + site },
    { k: 'Total price', v: m(total) + (num(quote.vat_amount) > 0 ? ' including VAT (' + m(net) + ' + ' + m(quote.vat_amount) + ' VAT)' : '') },
    { k: 'Payments', v: sched.rows.map((r) => r.label + ' ' + m(r.amount_inc_vat) + ' ' + dueText(r)).join('; ') },
    { k: 'Timing', v: [T.start_text ? 'Start ' + T.start_text : 'Start date to be agreed', T.duration_text ? 'expected to take ' + T.duration_text : null].filter(Boolean).join(', ') },
    type.consumer ? { k: 'Your right to cancel', v: '14 days from signing, without giving a reason — see section ' + refOf('cancel') + ' and the cancellation form.' } : null,
    { k: 'Guarantee', v: T.guarantee_months > 0 ? plural(T.guarantee_months, 'month') + ' on workmanship and materials' + (type.consumer ? ', on top of your legal rights' : '') : 'Defects put right as set out in section ' + refOf('guarantee') },
    { k: 'Insurance', v: P.insurer ? 'Public liability with ' + P.insurer + (P.public_liability ? ' (' + money(P.public_liability, 'GBP').replace(/\.00$/, '') + ')' : '') : 'Public liability insurance held' },
    { k: 'Complaints', v: P.complaints_contact || P.email },
    type.consumer && P.adr_body ? { k: 'Dispute resolution', v: P.adr_body + (P.adr_url ? ' — ' + P.adr_url : '') } : null,
    P.trade_bodies ? { k: 'Trade bodies', v: P.trade_bodies } : null,
  ].filter(Boolean);

  const cancellation = type.consumer ? {
    deadline_days: 14,
    form: {
      title: 'Model cancellation form',
      intro: 'Complete and return this form only if you wish to cancel the contract.',
      lines: [
        'To: ' + trader + ', ' + P.address.replace(/\n+/g, ', ') + ', ' + P.email,
        'I/We hereby give notice that I/We cancel my/our contract for the supply of the following service: building work at ' + site + (number ? ' (contract ' + number + ')' : ''),
        'Ordered on: ____________',
        'Name of consumer(s): ____________',
        'Address of consumer(s): ____________',
        'Signature of consumer(s) (only if this form is sent on paper): ____________',
        'Date: ____________',
      ],
    },
  } : null;

  return {
    template: TEMPLATE_VERSION,
    number: number || null,
    issued_at: issuedAt || null,
    title: type.consumer ? 'Building contract for home improvement work' : 'Building contract',
    client_type: T.client_type,
    client_type_label: type.short,
    jurisdiction: T.jurisdiction,
    jurisdiction_name: J.name,
    applies: {
      consumer: type.consumer,
      cancellation_rights: type.consumer,
      construction_act: constructionAct,
      late_payment_act: T.client_type === 'business',
      party_wall_act: T.jurisdiction === 'EW',
    },
    parties: {
      builder: { name: trader, short: traderShort, address: P.address, registered_address: P.registered_address || null, phone: P.phone, email: P.email, company_number: P.company_number || null, vat_number: P.vat_number || null, signatory: P.signatory_name, signatory_role: P.signatory_role || null, contact: contactLine },
      client: { name: C.name, company: C.company || null, address: C.address, email: C.email, phone: C.phone || null, display: clientName },
    },
    site,
    project_name: clean(quote.project_name, 200) || null,
    quote_number: quote.quote_number || null,
    price: { net, vat_pct: num(quote.vat_pct), vat: round2(quote.vat_amount), total, currency },
    payments: sched.rows.map((r) => ({ label: r.label, amount: r.amount_inc_vat, due: r.due, due_text: dueText(r), pct: r.pct, date: r.due === 'date' ? r.date || null : null })),
    early_start_offered: type.consumer && T.early_start,
    key_facts: keyFacts,
    sections: S,
    schedule: { sections, total: round2(sections.reduce((a, s) => a + s.total, 0)) },
    cancellation,
  };
}

// The fingerprint of exactly what was signed: SHA-256 of the document with
// its keys in a fixed order, so the same contract always hashes the same.
function canonical(v) {
  if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
  if (v && typeof v === 'object') return '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + canonical(v[k])).join(',') + '}';
  return JSON.stringify(v === undefined ? null : v);
}
function hashDocument(doc) { return crypto.createHash('sha256').update(canonical(doc)).digest('hex'); }

// What the builder needs to know about the contract they are about to send
// (shown in the editor, never to the client).
function builderNotes(doc) {
  const notes = [];
  if (doc.applies.cancellation_rights) notes.push('Consumer contract: your client has 14 days to cancel. Do not start work in that time unless they ticked "start within 14 days" when signing — otherwise they can cancel and owe nothing, even for work done.');
  if (doc.applies.construction_act) notes.push('The Construction Act payment rules apply (your client is not living in the property): payment notices, pay less notices, suspension and adjudication are written in.');
  if (doc.applies.late_payment_act) notes.push('Business client: statutory late payment interest and compensation apply.');
  notes.push('This contract is generated from a template written to UK consumer and construction law as at ' + TEMPLATE_VERSION + '. It is not legal advice — for unusual or large jobs, have a solicitor check it.');
  return notes;
}

module.exports = {
  TEMPLATE_VERSION, CLIENT_TYPES, JURISDICTIONS, BUSINESS_TYPES, BUILDING_CONTROL, DEFAULT_TERMS,
  normaliseTerms, normaliseProfile, normaliseClient, paymentSchedule, jurisdictionForPostcode, siteOf,
  validate, build, hashDocument, canonical, builderNotes, money,
};
