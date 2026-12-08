// The live-price scraper and the scraping API key. A dead key (cancelled, out
// of credits, mistyped) once made a whole run come back 565 × HTTP 403. Now a
// refused request is retried direct, and after three refusals in a row the API
// is left alone for the rest of the run. A working key is used as before; with
// no key every page is fetched direct and robots.txt is honoured.
const test = require('node:test');
const assert = require('node:assert');

const realFetch = global.fetch;
const PAGE = '<html><head><script type="application/ld+json">{"@type":"Product","image":"https://img.example/p.jpg","offers":{"price":"12.50","priceCurrency":"GBP","availability":"https://schema.org/InStock"}}</script></head></html>';
const URLS = [
  'https://www.screwfix.com/p/thing/1',
  'https://www.toolstation.com/thing/p2',
  'https://www.wickes.co.uk/Thing/p/3',
  'https://www.diy.com/departments/thing/4_BQ.prd',
];

// Load a fresh copy of the scraper with a key (or none) and a fake internet.
function load({ key, api, site, robots }) {
  const calls = { api: 0, direct: 0, robots: 0 };
  global.fetch = async (url) => {
    const u = String(url);
    const reply = (status, body) => ({ ok: status >= 200 && status < 300, status, text: async () => body || '' });
    if (u.startsWith('http://api.scraperapi.com/')) { calls.api++; return api(); }
    if (u.endsWith('/robots.txt')) { calls.robots++; return robots ? reply(200, robots) : reply(404); }
    calls.direct++; return site(u, reply);
  };
  if (key) process.env.SCRAPER_API_KEY = key; else delete process.env.SCRAPER_API_KEY;
  delete require.cache[require.resolve('./materialsScrapers')];
  const mod = require('./materialsScrapers');
  return { mod, calls };
}
const ok = (status, body) => ({ ok: true, status, text: async () => body });
const refused = (status) => ({ ok: false, status, text: async () => 'You have exhausted the API credits' });
const quiet = () => { const w = console.warn; console.warn = () => {}; return () => { console.warn = w; }; };

test('a refused key falls back to direct, and stops being tried after three refusals in a row', async () => {
  const restore = quiet();
  const { mod, calls } = load({ key: 'dead-key', api: () => refused(403), site: (u, reply) => reply(200, PAGE) });
  try {
    for (const u of URLS) {
      const r = await mod.scrapeUrl(u);
      assert.equal(r.price, 12.5, 'priced direct: ' + u);
    }
    assert.equal(calls.api, 3, 'the API is tried three times, then left alone');
    assert.equal(calls.direct, 4, 'every page was fetched direct');
    const st = mod.scraperApiState();
    assert.equal(st.gaveUp, true);
    assert.equal(st.on, false);
    assert.equal(st.lastStatus, 403);
    assert.ok(calls.robots >= 1, 'direct fetches honour robots.txt');
  } finally { restore(); }
});

test('a working key is used, with no direct fetches and no robots.txt fetches', async () => {
  const { mod, calls } = load({ key: 'good-key', api: () => ok(200, PAGE), site: () => { throw new Error('should not go direct'); } });
  const r = await mod.scrapeUrl(URLS[0]);
  assert.equal(r.price, 12.5);
  assert.equal(calls.api, 1);
  assert.equal(calls.direct, 0);
  assert.equal(calls.robots, 0);
  assert.equal(mod.scraperApiState().ok, 1);
  assert.equal(mod.scraperApiState().gaveUp, false);
});

test('a key that runs out mid-run keeps the earlier good pages and carries on direct', async () => {
  const restore = quiet();
  let n = 0;
  const { mod, calls } = load({ key: 'some-credits', api: () => (++n <= 1 ? ok(200, PAGE) : refused(403)), site: (u, reply) => reply(200, PAGE) });
  try {
    for (const u of URLS) assert.equal((await mod.scrapeUrl(u)).price, 12.5);
    const st = mod.scraperApiState();
    assert.equal(st.ok, 1);
    assert.equal(st.gaveUp, true);
    assert.equal(calls.direct, 3);
  } finally { restore(); }
});

test('a page the merchant does not have is a failure for that page, not a reason to drop the key', async () => {
  const { mod } = load({ key: 'good-key', api: () => refused(404), site: () => { throw new Error('should not go direct'); } });
  await assert.rejects(mod.scrapeUrl(URLS[0]), /HTTP 404/);
  assert.equal(mod.scraperApiState().on, true);
});

test('with no key every page is fetched direct and robots.txt is honoured', async () => {
  const { mod, calls } = load({ key: '', api: () => { throw new Error('no key: no API'); }, site: (u, reply) => reply(200, PAGE), robots: 'User-agent: *\nDisallow: /p/\n' });
  await assert.rejects(mod.scrapeUrl(URLS[0]), (e) => e.code === 'ROBOTS_DISALLOWED' && /Screwfix robots\.txt/.test(e.message));
  assert.equal(calls.direct, 0, 'a disallowed page is not fetched');
  assert.equal(calls.api, 0);
});

test.after(() => { global.fetch = realFetch; delete process.env.SCRAPER_API_KEY; });
