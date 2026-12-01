// ═══════════════════════════════════════════════════════════════════════════════
// CLIENT RATES EXPORT — server/clientRatesExport.js
//
// A client's rate library as an .xlsx, for the admin. The "rates updated"
// email (rateChanges.js) carries it as an attachment, and the client's Rate
// Library card on Admin → Users has a Download button for the same file, so
// the new rates can be pulled into our own pricing without copying them out
// of the portal by hand.
//
//   Rates           every active rate, the client's own (added or edited)
//                   first, rows that moved in the last 30 days highlighted
//                   with what they replaced.
//   Recent changes  what was added, changed or removed in the last 30 days,
//                   newest first — removals included, which the Rates sheet
//                   (active rows only) can't show.
//
// Pure apart from the database it's handed, so tests run it in memory.
// ═══════════════════════════════════════════════════════════════════════════════

const { recentChanges, DEFAULT_DAYS } = require('./rateHistory');
const { countryForUser } = require('./lib/countries');

const SYSTEM_DEFAULT_USER_ID = '__system_default__';
const RECENT_LIMIT = 1000;

const KIND_LABEL = { added: 'Added', updated: 'Changed', removed: 'Removed' };
const KIND_FILL = { added: 'FFE7F7EF', updated: 'FFFFF4DB', removed: 'FFFDE7E7' };
const HEADER_FILL = 'FF1B2A4A';

// SQLite CURRENT_TIMESTAMP is 'YYYY-MM-DD HH:MM:SS' in UTC.
function parseDb(s) {
  if (!s) return null;
  const d = new Date(String(s).replace(' ', 'T') + (/[zZ]$|[+-]\d\d:?\d\d$/.test(String(s)) ? '' : 'Z'));
  return Number.isFinite(d.getTime()) ? d : null;
}

function safeFilePart(s) {
  return String(s || '').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
}

function exportFilename(user, now = Date.now) {
  const who = safeFilePart(user.full_name || user.company || user.email) || 'client';
  return 'Rates - ' + who + ' - ' + new Date(now()).toISOString().slice(0, 10) + '.xlsx';
}

// The client's active library, flagged against the system defaults — the same
// rows, in the same order, as the admin's Rate Library card.
function libraryRows(db, userId) {
  return db.prepare(`
    SELECT r.*,
      CASE WHEN d.id IS NULL THEN 1 ELSE 0 END AS is_custom,
      CASE WHEN d.id IS NOT NULL AND d.value != r.value THEN 1 ELSE 0 END AS is_edited,
      d.value AS default_value
    FROM client_rate_library r
    LEFT JOIN client_rate_library d
      ON d.user_id = ? AND d.is_active = 1
      AND d.category = r.category AND d.item_key = r.item_key
    WHERE r.user_id = ? AND r.is_active = 1
    ORDER BY (CASE WHEN d.id IS NULL OR d.value != r.value THEN 0 ELSE 1 END), r.updated_at DESC, r.category, r.item_key
  `).all(SYSTEM_DEFAULT_USER_ID, userId);
}

function styleHeader(ws) {
  const head = ws.getRow(1);
  head.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  head.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: HEADER_FILL } };
  head.alignment = { vertical: 'middle' };
  head.height = 20;
  ws.views = [{ state: 'frozen', ySplit: 1 }];
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: ws.columns.length } };
}

// Every column, blanks included (eachCell stops at the last filled cell).
function fillRow(ws, row, argb) {
  for (let c = 1; c <= ws.columns.length; c++) {
    row.getCell(c).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb } };
  }
}

/**
 * Build the workbook for one client.
 * @returns {Promise<{ buffer: Buffer, filename: string, user: object,
 *   counts: { rates: number, own: number, recent: number } }>}
 */
async function buildClientRatesWorkbook(db, userId, { now = Date.now, days = DEFAULT_DAYS } = {}) {
  const ExcelJS = require('exceljs');
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
  if (!user) { const e = new Error('User not found'); e.status = 404; throw e; }

  const rates = libraryRows(db, userId);
  const recent = recentChanges(db, userId, { days, limit: RECENT_LIMIT, now });
  const recentById = new Map(recent.changes.map((c) => [c.id, c]));

  const symbol = String(countryForUser(user).symbol || '£').replace(/"/g, '');
  const moneyFmt = '"' + symbol + '"#,##0.00';
  const dateFmt = 'dd mmm yyyy hh:mm';

  const wb = new ExcelJS.Workbook();
  wb.creator = 'AI QS';
  wb.created = new Date(now());

  // ── Rates ────────────────────────────────────────────────────────────────
  const ws = wb.addWorksheet('Rates');
  ws.columns = [
    { header: 'Category', key: 'category', width: 20 },
    { header: 'Description', key: 'description', width: 46 },
    { header: 'Rate', key: 'rate', width: 13, style: { numFmt: moneyFmt } },
    { header: 'Unit', key: 'unit', width: 10 },
    { header: 'Status', key: 'status', width: 14 },
    { header: 'Default rate', key: 'default_rate', width: 13, style: { numFmt: moneyFmt } },
    { header: 'Recent change', key: 'recent', width: 16 },
    { header: 'Was', key: 'was', width: 13, style: { numFmt: moneyFmt } },
    { header: 'Last updated', key: 'updated', width: 18, style: { numFmt: dateFmt } },
    { header: 'Note', key: 'note', width: 36 },
    { header: 'Code', key: 'code', width: 32 },
  ];
  for (const r of rates) {
    const ch = recentById.get(r.id);
    const row = ws.addRow({
      category: r.category,
      description: r.display_name || r.item_key,
      rate: Number(r.value),
      unit: r.unit || '',
      status: r.is_custom ? 'Client added' : r.is_edited ? 'Client edited' : 'Default',
      default_rate: r.default_value != null ? Number(r.default_value) : null,
      recent: ch ? KIND_LABEL[ch.kind] : null,
      was: ch && ch.old_value != null ? Number(ch.old_value) : null,
      updated: parseDb(r.updated_at),
      note: r.client_note || '',
      code: r.item_key,
    });
    if (ch) fillRow(ws, row, KIND_FILL[ch.kind] || KIND_FILL.updated);
    if (r.is_custom || r.is_edited) row.getCell('description').font = { bold: true };
  }
  styleHeader(ws);

  // ── Recent changes ───────────────────────────────────────────────────────
  const wc = wb.addWorksheet('Recent changes');
  wc.columns = [
    { header: 'When', key: 'when', width: 18, style: { numFmt: dateFmt } },
    { header: 'Change', key: 'change', width: 11 },
    { header: 'Description', key: 'description', width: 46 },
    { header: 'Category', key: 'category', width: 20 },
    { header: 'Was', key: 'was', width: 13, style: { numFmt: moneyFmt } },
    { header: 'Now', key: 'now', width: 13, style: { numFmt: moneyFmt } },
    { header: 'Unit', key: 'unit', width: 10 },
    { header: 'How', key: 'how', width: 22 },
    { header: 'Their note / message', key: 'note', width: 60 },
  ];
  if (recent.changes.length === 0) {
    wc.addRow({ description: 'Nothing added, changed or removed in the last ' + days + ' days.' });
  }
  for (const c of recent.changes) {
    const row = wc.addRow({
      when: parseDb(c.changed_at),
      change: KIND_LABEL[c.kind] || c.kind,
      description: c.display_name,
      category: c.category,
      was: c.old_value != null ? Number(c.old_value) : null,
      // A removed rate is gone: its last figure goes under "Was", not "Now".
      now: c.kind === 'removed' ? null : Number(c.value),
      unit: c.unit || '',
      how: c.source || '',
      note: [c.client_note, c.raw_message ? '“' + c.raw_message + '”' : null].filter(Boolean).join(' · '),
    });
    if (c.kind === 'removed' && c.old_value == null) row.getCell('was').value = Number(c.value);
    row.getCell('change').font = { bold: true };
  }
  if (recent.truncated) {
    wc.addRow({ description: 'Only the latest ' + RECENT_LIMIT + ' changes are listed.' }).font = { italic: true };
  }
  styleHeader(wc);

  const buffer = Buffer.from(await wb.xlsx.writeBuffer());
  return {
    buffer,
    filename: exportFilename(user, now),
    user,
    counts: {
      rates: rates.length,
      own: rates.filter((r) => r.is_custom || r.is_edited).length,
      recent: recent.changes.length,
    },
  };
}

module.exports = { buildClientRatesWorkbook, exportFilename, libraryRows };
