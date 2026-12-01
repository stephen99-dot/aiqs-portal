// The rates spreadsheet the admin downloads (and the "rates updated" email
// attaches): every active rate, the client's own first, what moved this month
// highlighted with the figure it replaced, and removals on their own tab.
const test = require('node:test');
const assert = require('node:assert');
const Database = require('better-sqlite3');
const ExcelJS = require('exceljs');
const { sqliteTimestamp } = require('./rateHistory');
const { buildClientRatesWorkbook, exportFilename } = require('./clientRatesExport');

const NOW = Date.parse('2026-12-01T15:00:00Z');
const at = (hoursAgo) => sqliteTimestamp(NOW - hoursAgo * 3600000);

function harness({ country = null } = {}) {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT, full_name TEXT, company TEXT, role TEXT, country TEXT, region TEXT, country_name TEXT);
    CREATE TABLE client_rate_library (
      id TEXT PRIMARY KEY, user_id TEXT, category TEXT, item_key TEXT, display_name TEXT,
      value REAL, unit TEXT, client_note TEXT, is_active INTEGER DEFAULT 1,
      created_at TEXT, updated_at TEXT
    );
    CREATE TABLE rate_corrections_log (
      id TEXT PRIMARY KEY, rate_id TEXT, user_id TEXT, old_value REAL, new_value REAL,
      correction_source TEXT, raw_message TEXT, created_at TEXT
    );
  `);
  db.prepare('INSERT INTO users VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run('u1', 'jo@builder.co.uk', 'Jo Builder', 'Builder Ltd', 'client', country, null, null);
  const rate = (id, user, key, value, { created, updated = created, active = 1, note = null, category = 'labour', name = key } = {}) =>
    db.prepare('INSERT INTO client_rate_library VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, user, category, key, name, value, 'per day', note, active, created, updated);
  const correction = (id, rateId, old, next, source, msg, created) =>
    db.prepare('INSERT INTO rate_corrections_log VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, rateId, 'u1', old, next, source, msg, created);
  return { db, rate, correction };
}

async function read(buffer) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer);
  const sheet = (name) => {
    const ws = wb.getWorksheet(name);
    const head = ws.getRow(1).values.slice(1);
    const rows = [];
    for (let r = 2; r <= ws.rowCount; r++) {
      const vals = ws.getRow(r).values;
      const o = {};
      head.forEach((h, i) => { o[h] = vals[i + 1] == null ? null : vals[i + 1]; });
      o._row = ws.getRow(r);
      rows.push(o);
    }
    return { ws, head, rows };
  };
  return { wb, sheet };
}

test('the Rates sheet lists every active rate, their own first, recent changes highlighted', async () => {
  const h = harness();
  // Seeded defaults
  h.rate('sys1', '__system_default__', 'electrician_day', 280, { created: at(24 * 90) });
  h.rate('sys2', '__system_default__', 'plasterer_day', 200, { created: at(24 * 90) });
  // The client's library
  h.rate('r1', 'u1', 'electrician_day', 320, { created: at(24 * 60), updated: at(2), name: 'Electrician day rate' });
  h.correction('c1', 'r1', 280, 320, 'chat', 'my sparky is 320 a day', at(2));
  h.rate('r2', 'u1', 'plasterer_day', 200, { created: at(24 * 60), name: 'Plasterer day rate' });        // untouched default
  h.rate('r3', 'u1', 'drone_survey', 450, { created: at(5), name: 'Drone survey', category: 'prelims', note: 'own kit' }); // added
  h.rate('r4', 'u1', 'tiler_m2', 45, { created: at(24 * 60), updated: at(1), active: 0, name: 'Tiling' }); // removed

  const out = await buildClientRatesWorkbook(h.db, 'u1', { now: () => NOW });
  assert.strictEqual(out.filename, 'Rates - Jo Builder - 2026-12-01.xlsx');
  assert.deepStrictEqual(out.counts, { rates: 3, own: 2, recent: 3 });

  const x = await read(out.buffer);
  assert.deepStrictEqual(x.wb.worksheets.map((w) => w.name), ['Rates', 'Recent changes']);

  const rates = x.sheet('Rates');
  assert.deepStrictEqual(rates.head, ['Category', 'Description', 'Rate', 'Unit', 'Status', 'Default rate', 'Recent change', 'Was', 'Last updated', 'Note', 'Code']);
  // Their own (added / edited) first, newest first; the removed rate isn't in the library.
  assert.deepStrictEqual(rates.rows.map((r) => r.Description), ['Electrician day rate', 'Drone survey', 'Plasterer day rate']);

  const [sparky, drone, plasterer] = rates.rows;
  assert.strictEqual(drone.Status, 'Client added');
  assert.strictEqual(drone['Recent change'], 'Added');
  assert.strictEqual(drone.Note, 'own kit');
  assert.strictEqual(drone.Rate, 450);

  assert.strictEqual(sparky.Status, 'Client edited');
  assert.strictEqual(sparky['Recent change'], 'Changed');
  assert.strictEqual(sparky.Was, 280);
  assert.strictEqual(sparky.Rate, 320);
  assert.strictEqual(sparky['Default rate'], 280);
  assert.strictEqual(sparky.Code, 'electrician_day');
  assert.ok(sparky['Last updated'] instanceof Date);
  assert.strictEqual(sparky['Last updated'].toISOString(), new Date(NOW - 2 * 3600000).toISOString());

  assert.strictEqual(plasterer.Status, 'Default');
  assert.strictEqual(plasterer['Recent change'], null);

  // Changed rows are filled across the whole row, blank cells included; untouched rows aren't.
  const fill = (row, col) => row._row.getCell(col).fill;
  assert.ok(fill(sparky, 1) && fill(sparky, 1).fgColor.argb, 'changed row is highlighted');
  assert.ok(fill(drone, 11) && fill(drone, 11).fgColor.argb, 'highlight runs to the last column');
  assert.ok(!fill(plasterer, 1) || !fill(plasterer, 1).fgColor, 'untouched row is plain');

  // Money is formatted in the client's currency (UK by default).
  assert.match(rates.ws.getColumn(3).numFmt, /£/);
});

test('Recent changes lists removals too, with what was said', async () => {
  const h = harness();
  h.rate('sys1', '__system_default__', 'electrician_day', 280, { created: at(24 * 90) });
  h.rate('r1', 'u1', 'electrician_day', 320, { created: at(24 * 60), updated: at(2), name: 'Electrician day rate' });
  h.correction('c1', 'r1', 280, 320, 'chat', 'my sparky is 320 a day', at(2));
  h.rate('r4', 'u1', 'tiler_m2', 45, { created: at(24 * 60), updated: at(1), active: 0, name: 'Tiling' });

  const x = await read((await buildClientRatesWorkbook(h.db, 'u1', { now: () => NOW })).buffer);
  const recent = x.sheet('Recent changes');
  assert.deepStrictEqual(recent.head, ['When', 'Change', 'Description', 'Category', 'Was', 'Now', 'Unit', 'How', 'Their note / message']);
  assert.deepStrictEqual(recent.rows.map((r) => [r.Change, r.Description]), [['Removed', 'Tiling'], ['Changed', 'Electrician day rate']]);

  const [removed, changed] = recent.rows;
  assert.strictEqual(removed.Was, 45, 'a removed rate shows its last figure under Was');
  assert.strictEqual(removed.Now, null);
  assert.strictEqual(changed.Was, 280);
  assert.strictEqual(changed.Now, 320);
  assert.strictEqual(changed.How, 'chat / My Rates edit');
  assert.match(changed['Their note / message'], /my sparky is 320 a day/);
});

test('a quiet month says so; South African clients get rand formatting; unknown clients 404', async () => {
  const h = harness({ country: 'ZA' });
  h.rate('r1', 'u1', 'labourer_day', 150, { created: at(24 * 60), name: 'Labourer' });
  const x = await read((await buildClientRatesWorkbook(h.db, 'u1', { now: () => NOW })).buffer);
  const recent = x.sheet('Recent changes');
  assert.strictEqual(recent.rows.length, 1);
  assert.match(recent.rows[0].Description, /Nothing added, changed or removed in the last 30 days/);
  assert.match(x.sheet('Rates').ws.getColumn(3).numFmt, /"R"/);

  await assert.rejects(() => buildClientRatesWorkbook(h.db, 'nobody', { now: () => NOW }), (e) => e.status === 404);
});

test('the filename falls back to company then email, and stays a safe filename', () => {
  const now = () => NOW;
  assert.strictEqual(exportFilename({ full_name: null, company: 'Roofs & Co', email: 'sam@roofs.co.uk' }, now), 'Rates - Roofs & Co - 2026-12-01.xlsx');
  assert.strictEqual(exportFilename({ email: 'sam@roofs.co.uk' }, now), 'Rates - sam@roofs.co.uk - 2026-12-01.xlsx');
  assert.strictEqual(exportFilename({ full_name: 'A/B: "Builders"' }, now), 'Rates - A B Builders - 2026-12-01.xlsx');
});
