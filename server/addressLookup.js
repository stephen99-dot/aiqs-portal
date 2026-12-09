// ═══════════════════════════════════════════════════════════════════════════════
// ADDRESS FINDER — server/addressLookup.js   (mounted at /api/address)
//
//   GET /api/address/lookup?postcode=G31 2UL   (signed in, rate-limited)
//     → { postcode, found, town, area, country, jurisdiction, addresses: [{ id, label, address }], list_available, source }
//
// Type a postcode, pick the house. The list of addresses at a postcode comes
// from Royal Mail's address file, which is paid for per lookup: set
// IDEAL_POSTCODES_API_KEY (ideal-postcodes.co.uk) to switch it on. Without a
// key — or if the key runs out of credit — the postcode is still checked
// against postcodes.io (free, no key), which gives the town and the country,
// so the builder types the street and the contract still knows which law
// applies.
//
// Results are kept in memory for a day: a builder looking up the same
// postcode for the client and the site pays once.
// ═══════════════════════════════════════════════════════════════════════════════

const express = require('express');
const { authMiddleware } = require('./auth');
const { rateLimit } = require('./publicRateLimit');

const IDEAL_URL = 'https://api.ideal-postcodes.co.uk/v1/postcodes/';
const POSTCODES_IO_URL = 'https://api.postcodes.io/postcodes/';
const TIMEOUT_MS = 6000;
const DAY = 24 * 60 * 60 * 1000;
const CACHE_MAX = 1000;

class LookupError extends Error {
  constructor(message, status) { super(message); this.status = status; }
}

// 'g312ul', 'G31 2UL', ' g31  2ul ' → 'G31 2UL'; anything else → null.
function normalisePostcode(raw) {
  const t = String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const m = t.match(/^([A-Z]{1,2}\d[A-Z\d]?)(\d[A-Z]{2})$/);
  return m ? m[1] + ' ' + m[2] : null;
}

// Which law a building contract there falls under (contractTerms.js keys).
function lawFor(country, postcode) {
  if (country === 'Scotland') return 'SC';
  if (country === 'Northern Ireland') return 'NI';
  if (country === 'England' || country === 'Wales') return 'EW';
  return require('./contractTerms').jurisdictionForPostcode(postcode);
}

// Royal Mail towns come in capitals: 'NEWCASTLE UPON TYNE' → 'Newcastle upon Tyne'.
const SMALL = new Set(['upon', 'on', 'in', 'under', 'by', 'the', 'le', 'de', 'super', 'sur', 'next', 'cum', 'with', 'and', 'of', 'en']);
function townCase(s) {
  let first = true;
  return String(s || '').toLowerCase().replace(/[a-z']+/g, (w) => {
    const out = !first && SMALL.has(w) ? w : w.charAt(0).toUpperCase() + w.slice(1);
    first = false;
    return out;
  });
}

function oneLine(parts) {
  return parts.map((p) => String(p || '').trim()).filter(Boolean).join(', ');
}

async function getJson(url) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, { headers: { Accept: 'application/json' }, signal: ctl.signal });
    const body = await res.json().catch(() => ({}));
    return { status: res.status, body };
  } finally {
    clearTimeout(timer);
  }
}

function idealKey() { return String(process.env.IDEAL_POSTCODES_API_KEY || '').trim(); }

// Every address at the postcode. Returns null when the key cannot be used
// (no credit, bad key, service down) so the caller falls back.
async function fromIdeal(postcode, key) {
  let r;
  try {
    r = await getJson(IDEAL_URL + encodeURIComponent(postcode) + '?api_key=' + encodeURIComponent(key));
  } catch (e) {
    console.warn('[address] Ideal Postcodes unreachable:', e.message);
    return null;
  }
  if (r.status === 404) return { postcode, found: false, addresses: [], source: 'ideal' };
  const rows = r.status === 200 && Array.isArray(r.body && r.body.result) ? r.body.result : null;
  if (!rows) {
    // 402 = no lookups left, 401 = bad key; 4040-style codes come in the body.
    console.warn('[address] Ideal Postcodes refused the lookup:', r.status, (r.body && (r.body.code + ' ' + r.body.message)) || '');
    return null;
  }
  const first = rows[0] || {};
  const town = townCase(first.post_town);
  return {
    postcode: first.postcode || postcode,
    found: rows.length > 0,
    town,
    area: first.district || first.county || town,
    country: first.country || null,
    addresses: rows.map((a, i) => {
      const street = oneLine([a.line_1, a.line_2, a.line_3]);
      const address = oneLine([street, townCase(a.post_town) || town, a.postcode || postcode]);
      return { id: String(a.udprn || a.uprn || i), label: street || address, address };
    }),
    source: 'ideal',
  };
}

// The postcode's town and country (no house list).
async function fromPostcodesIo(postcode) {
  let r;
  try {
    r = await getJson(POSTCODES_IO_URL + encodeURIComponent(postcode));
  } catch (e) {
    throw new LookupError('The address finder is not available right now — type the address instead.', 502);
  }
  if (r.status === 404) return { postcode, found: false, addresses: [], source: 'postcodes.io' };
  const p = r.status === 200 && r.body && r.body.result;
  if (!p) throw new LookupError('The address finder is not available right now — type the address instead.', 502);
  // postcodes.io has no Royal Mail post town; the council area is the
  // nearest thing ('Glasgow City', 'Leeds').
  const area = p.admin_district || p.admin_county || '';
  return {
    postcode: p.postcode || postcode,
    found: true,
    town: area.replace(/\s+City$/, ''),
    area,
    country: p.country || null,
    addresses: [],
    source: 'postcodes.io',
  };
}

const cache = new Map(); // postcode → { at, ttl, value }

async function lookup(raw) {
  const postcode = normalisePostcode(raw);
  if (!postcode) throw new LookupError('That does not look like a UK postcode.', 400);
  const key = idealKey();
  const cacheKey = (key ? 'list:' : 'area:') + postcode;
  const hit = cache.get(cacheKey);
  if (hit && Date.now() - hit.at < hit.ttl) return hit.value;

  let result = key ? await fromIdeal(postcode, key) : null;
  if (!result) result = await fromPostcodesIo(postcode);
  const value = {
    postcode: result.postcode,
    found: !!result.found,
    town: result.town || '',
    area: result.area || '',
    country: result.country || null,
    jurisdiction: result.found ? lawFor(result.country, result.postcode) : null,
    addresses: result.addresses || [],
    list_available: !!key && result.source === 'ideal',
    source: result.source,
  };
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
  cache.set(cacheKey, { at: Date.now(), ttl: value.found ? DAY : DAY / 24, value });
  return value;
}

const router = express.Router();
router.use(authMiddleware);

router.get('/lookup', rateLimit({ windowMs: 60_000, max: 30 }), async (req, res) => {
  try {
    res.json(await lookup(req.query.postcode));
  } catch (err) {
    if (err instanceof LookupError) return res.status(err.status).json({ error: err.message });
    console.error('[address] lookup:', err);
    res.status(500).json({ error: 'Could not look up that postcode.' });
  }
});

module.exports = { router, lookup, normalisePostcode, townCase, lawFor, _cache: cache };
