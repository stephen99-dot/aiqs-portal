// ═══════════════════════════════════════════════════════════════════════════════
// AI Chat — server/chatPricing.js
//
// AI Chat no longer prices work. Pricing is MAX's job (the AI QS MAX package:
// small jobs priced from the builder's own rates) and the QS team's (Submit
// Drawings). The chat stays for specs, methods, regulations and questions
// about a job — anything but money.
//
// So, unless CHAT_PRICING=1 is set on the server (the old behaviour, kept for
// a rainy day), a chat turn that asks for a price, a cost, an estimate, a
// quote, a rate, a budget or a bill of quantities — or that uploads drawings
// to be measured — gets a short reply pointing at MAX, with no model call and
// no message credit spent. The chat's own persona carries no rate library and
// no cost benchmarks, so it has nothing to quote even when a question slips
// past the pattern, and it is told plainly not to.
// ═══════════════════════════════════════════════════════════════════════════════

function enabled() {
  return process.env.CHAT_PRICING === '1';
}

// What counts as asking for money. Deliberately broad: "how much", "£",
// "per m²", "budget", "quote", "estimate", "BOQ", "tender", "rate"…
const ASK_RE = /pric|cost|\bquot(e|es|ed|ing|ation)\b|estimat|\brates?\b|budget|how much|what would .{0,20}(be|come to)|\bboq\b|bill of quant|take-?off|tender|valuation|per\s*(m2|m²|sqm|metre|meter|square)|[£€$R]\s*\d|expensive|cheap|afford|allowance|conting|oh&p|\bohp\b|mark-?up|\bmargin\b|\bspend\b|\bfee\b|day rate|labour rate|material cost|generate\s*(the\s*)?(document|boq|report|excel)/i;

// The things AI QS itself sells, which a money word can be about without the
// question being a job to price: "how much is MAX", "what does a BOQ cost".
const OUR_PRODUCTS = '(?:ai\\s*qs\\s+)?(?:max|plans?|packages?|subscriptions?|visuali[sz]er|credits?|bundles?|boqs?|bills? of quantities|single boq|the app|app|service|portal|trial|membership)';
const ARTICLE = '(?:(?:a|an|my|our|this|that|the|these|those|your|their|one|each)\\s+)?';

// A job being priced: figures, quantities with units, "price this up", "the
// cost of a loft conversion", "how much would … cost". Always the MAX reply,
// whatever else the message mentions.
const JOB_RE = new RegExp([
  '[£€$]\\s*\\d', '\\bR\\s?\\d{3,}', '\\d[\\d,.]*\\s*(?:k|grand|quid)\\b',
  '\\d+(?:\\.\\d+)?\\s*(?:m2|m²|m\\^2|sqm|sq\\.?\\s?m\\b|square\\s*met|m3|m³|lm\\b|lin(?:ear)?\\s*m|metres?\\b|meters?\\b|mm\\b|cm\\b|ft\\b|feet\\b|sq\\.?\\s?ft)',
  '\\bper\\s*(?:m2|m²|sqm|metre|meter|square|lin)',
  '\\bgoing rate', '\\bday rate', '\\blabour rate', '\\bmaterial costs?\\b', '\\bballpark',
  '\\brough(?:ly)?\\b.{0,25}\\b(?:cost|price|figure|estimate|idea|budget|quote)',
  '\\b(?:cost|price|figure|estimate|budget|quote)\\b.{0,25}\\brough(?:ly)?\\b',
  '\\bprice (?:this|that|it|these|those|them|up)\\b', '\\bprice (?:this|it|them) up\\b',
  '\\bgive me (?:a|an|the) (?:quote|price|figure|estimate|rate|budget|cost)',
  '\\bgenerate\\s*(?:the\\s*)?(?:document|boq|report|excel)',
  '\\bwhat would (?:it|this|that|they)\\b.{0,25}\\b(?:be|come to|cost)',
  '\\b(?:cost|costs|price|prices|estimate|budget|quote|rates?|valuation)\\s+(?:for|of|on)\\s+(?!' + ARTICLE + OUR_PRODUCTS + '\\b)\\w',
  '\\bhow much (?:would|will|should|does|do|did|to|for|is it|are|might|could)\\b(?!.{0,30}\\b' + OUR_PRODUCTS + '\\b)',
  '\\bhow much (?:is|are) (?:a|an|the)\\s+(?!' + OUR_PRODUCTS + '\\b)\\w',
].join('|'), 'i');

// Questions about AI QS itself — its products, the account, where things are
// in the portal, how to do something. These carry money words ("credits",
// "quote", "BOQ", "rates") but are not asking for a job to be priced, so they
// go to the model, which knows the products and is still told never to price
// work.
const ABOUT_US_RE = new RegExp([
  '\\bmax\\b', 'visuali[sz]er', '\\bpackages?\\b', 'subscri', '\\btrial\\b', '\\bcancel', '\\bcredits?\\b', '\\bbundles?\\b',
  '\\b(?:my|our) (?:account|plan|subscription|balance|invoice|payment)', '\\bthe app\\b', '\\bportal\\b', '\\bai\\s*qs\\b',
  '\\bmy rates\\b', '\\b(?:upload|add|change|edit|import|set up|update|enter|load) (?:my |our |the )?(?:own )?rates\\b',
  'ai memory', '\\bbranding\\b', '\\blogo\\b', 'client copy', 'builder pack', 'findings', 'trades pilot', 'submit drawings',
  '\\b(?:my|our) (?:boq|bill|project|job|drawings|quote|estimate|contract|customer|client)s?\\b',
  '\\byour (?:service|prices|pricing|packages?|plans?|boq|bills?)\\b',
  '\\bhow (?:do|can|should|would) (?:i|we)\\b', '\\bwhere (?:is|are|do|can|does)\\b', '\\bwhen will\\b', '\\bhow long\\b', 'turnaround',
  '\\bready\\b', 'difference between', '\\bsend (?:a|the|my|our) (?:quote|estimate|contract|invoice)',
  '\\b(?:yearly|monthly|annual|which|max|cheapest|that) plans?\\b', '\\b(?:pay|paying) (?:yearly|monthly|annually)',
  '\\bsingle boq\\b', '\\b(?:a|the|one|each|per|every)\\s+(?:boq|bill of quantities)\\b', '\\bfree (?:boq|job|bill)', '\\bfirst (?:boq|job) free',
].join('|'), 'i');

// A turn the canned MAX reply answers: a money word, and either a job being
// priced or nothing to say it is about AI QS's own products or account.
function asksForPrice(message) {
  const m = String(message || '');
  if (!ASK_RE.test(m)) return false;
  if (JOB_RE.test(m)) return true;
  return !ABOUT_US_RE.test(m);
}

// About AI QS itself (products, account, how-to) — used to decide which
// answered turns are worth checking for gaps in what the assistant knows.
function aboutUs(message) {
  return ABOUT_US_RE.test(String(message || ''));
}

// The reply, which the chat page follows with a MAX card (or, inside the iOS
// app, a plain notice). `hasMax` is whether MAX is already on for the account.
function reply({ hasMax, hasFiles }) {
  if (hasFiles) {
    return (hasMax
      ? "I don't measure or price drawings in this chat any more. For a priced bill of quantities from drawings, use **Submit Drawings** — the AI QS team measures and prices it and it comes back to your portal the same day if it reaches us by 4pm UK time on a working day. For a small job, **Ask MAX** and it prices from your rates in minutes."
      : "I don't measure or price drawings in this chat any more. For a priced bill of quantities from drawings, use **Submit Drawings** — the AI QS team measures and prices it and it comes back to your portal the same day if it reaches us by 4pm UK time on a working day. For small jobs there is **MAX**, the AI estimator in the AI QS MAX package, which prices from your own rates in minutes.")
      + '\n\nDescribe what is on the drawings in words and I can still help with the specification, the method or the regulations.';
  }
  return (hasMax
    ? "I don't price work in this chat any more — that's **MAX**'s job. Open **Ask MAX** from the menu (or the button at the bottom right) and say the same thing there: MAX prices small jobs from your own rates in minutes, with every quantity, rate and assumption shown, and the estimate is yours to edit and send."
    : "I don't price work in this chat any more. Pricing is done by **MAX**, the AI estimator in the AI QS MAX package: describe a small job and MAX prices it from your own rates in minutes, with every quantity, rate and assumption shown, and the estimate is yours to edit and send.")
    + '\n\nFor a full take-off from drawings, use **Submit Drawings** and the AI QS team prices it. I can still help with specifications, methods, building regulations and what a job involves — just not the money.';
}

// A 403 for the routes that price or re-price a take-off.
function refuse(res) {
  return res.status(403).json({
    error: 'Pricing has moved to MAX. Ask MAX to price a small job from your rates, or use Submit Drawings for a priced bill of quantities.',
    code: 'PRICING_MOVED',
  });
}

module.exports = { enabled, asksForPrice, aboutUs, reply, refuse, ASK_RE, JOB_RE, ABOUT_US_RE };
