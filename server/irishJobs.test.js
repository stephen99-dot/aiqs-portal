// An Irish builder's jobs are in euro. A job's address decides first (a UK
// postcode or UK town stays in pounds, an Irish place is Irish); when the
// address says nothing about the country (none yet, or an Irish town the
// place list doesn't know), the account's country decides. The small-job
// limits are in pounds, so a euro price is weighed at its sterling worth, and
// UK merchant prices are weighed against a euro estimate's lines in euro.
const test = require('node:test');
const assert = require('node:assert');

const countries = require('./lib/countries');
const { priceLockedQuantities, GBP_TO_EUR } = require('./deterministicPricer');
const settings = require('./maxSettings');
const mp = require('./materialPrices');

const IE = { country: 'IE' };
const GB = { country: 'GB' };
const items = () => [{ key: 'skirting_mdf_95mm', qty: 20, unit: 'm', section: 'Joinery', description: 'Skirting' }];
const price = (location, user, opts = {}) => priceLockedQuantities(items(), location, {}, { ...opts, ...countries.pricingOptions(user, location) });

test('an Irish account prices a job with no address in euro at Irish VAT', () => {
  const r = price('', IE);
  assert.strictEqual(r.summary.currency, 'EUR');
  assert.strictEqual(r.summary.vat_rate, 13.5);
  const uk = price('', GB);
  assert.strictEqual(uk.summary.currency, 'GBP');
  assert.strictEqual(uk.summary.vat_rate, 20);
  // The same Ireland uplift and conversion as a job with an Irish address.
  assert.ok(Math.abs(r.summary.grand_total - price('Dublin 8', GB).summary.grand_total) < 0.02);
});

test('an Irish town the place list does not know is Irish on an Irish account', () => {
  const r = price('12 Main Street, Ballyhaunis', IE);
  assert.strictEqual(r.summary.currency, 'EUR');
  assert.strictEqual(price('12 Main Street, Ballyhaunis', GB).summary.currency, 'GBP', 'a UK account is unchanged');
});

test('a UK postcode or UK town still prices in pounds on an Irish account', () => {
  for (const loc of ['1 Park Row, Leeds LS1 5AB', 'Manchester', 'Cardiff']) {
    const r = price(loc, IE);
    assert.strictEqual(r.summary.currency, 'GBP', loc);
    assert.strictEqual(r.summary.vat_rate, 20, loc);
  }
});

test("a caller's own currency still wins", () => {
  assert.strictEqual(price('', IE, { currency: 'GBP' }).summary.currency, 'GBP');
});

test('UK accounts are priced exactly as before', () => {
  const plain = priceLockedQuantities(items(), '', {}, {});
  assert.strictEqual(price('', GB).summary.grand_total, plain.summary.grand_total);
  assert.deepStrictEqual(countries.pricingOptions(GB, ''), {});
  assert.deepStrictEqual(countries.pricingOptions(IE, ''), { accountCountry: 'IE' });
});

test('the small-job limits weigh a euro price at its sterling worth', () => {
  const lim = { notice_gbp: 1000, limit_gbp: 2000 };
  assert.strictEqual(settings.verdictFor(2100, lim).status, 'over_limit');
  const eur = settings.verdictFor(2100, lim, 'EUR'); // ≈ £1,795
  assert.strictEqual(eur.status, 'notice');
  assert.strictEqual(eur.price_ex_vat, 2100, 'the price stays in euro');
  assert.strictEqual(eur.currency, 'EUR');
  assert.strictEqual(settings.verdictFor(2000 * GBP_TO_EUR + 1, lim, 'EUR').status, 'over_limit');
});

test('UK merchant prices are weighed against a euro estimate in euro', () => {
  const schedule = { rows: [{ ref: 'm1', for_item: 'Skirting', status: 'priced', cost_ex_vat: 100, chosen: { basis: 'live' } }] };
  // €100 of materials allowed on the line; the merchants want £100 (≈ €117).
  const lines = [{ item: 'Skirting', qty: 10, rate: 20, labour: 10, materials: 10, rate_source: 'library' }];
  const gbp = mp.checkLines(lines, schedule, { sundriesPct: 0 });
  const eur = mp.checkLines(lines, schedule, { sundriesPct: 0, fx: GBP_TO_EUR });
  assert.strictEqual(gbp.lines[0].status, 'covered');
  assert.strictEqual(eur.lines[0].status, 'light');
  assert.strictEqual(eur.lines[0].needed_ex_vat, Math.round(100 * GBP_TO_EUR * 100) / 100);
});
