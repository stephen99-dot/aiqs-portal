const express = require('express');
const path = require('path');
const fs = require('fs');
const { v4: uuidv4 } = require('uuid');
const multer = require('multer');
const { authMiddleware } = require('./auth');
const db = require('./database');
const rateOnboarding = require('./rateOnboarding');

const router = express.Router();

const DATA_DIR = fs.existsSync('/data') ? '/data' : path.join(__dirname, '..', 'data');
const uploadsDir = path.join(DATA_DIR, 'uploads');
if (!fs.existsSync(uploadsDir)) fs.mkdirSync(uploadsDir, { recursive: true });

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, uploadsDir),
  filename: (req, file, cb) => cb(null, `import-${uuidv4()}${path.extname(file.originalname)}`)
});
const upload = multer({ storage, limits: { fileSize: 10 * 1024 * 1024 } });

// Add a new rate manually
router.post('/my-rates/add', authMiddleware, (req, res) => {
  try {
    const userId = req.user.id;
    const { category, display_name, value, unit, note } = req.body;
    if (!category || !display_name || value === undefined || !unit) {
      return res.status(400).json({ error: 'category, display_name, value, and unit are required' });
    }
    const item_key = display_name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
    const existing = db.prepare('SELECT id FROM client_rate_library WHERE user_id = ? AND category = ? AND item_key = ? AND is_active = 1').get(userId, category, item_key);
    if (existing) return res.status(409).json({ error: 'Rate already exists in that category. Edit it instead.' });
    const id = 'rl_' + uuidv4().slice(0, 8);
    db.prepare('INSERT INTO client_rate_library (id, user_id, category, item_key, display_name, value, unit, confidence, client_note) VALUES (?, ?, ?, ?, ?, ?, ?, 0.80, ?)').run(id, userId, category, item_key, display_name, parseFloat(value), unit, note || null);
    rateOnboarding.recordRateChange(req.user, { source: 'manual', added: 1 });
    res.json({ success: true, id, message: 'Added: ' + display_name + ' = ' + value + ' ' + unit });
  } catch(e) { console.error('[Rates] Add:', e); res.status(500).json({ error: 'Failed to add rate' }); }
});

// Dedupe the caller's own rate library. Near-duplicates accumulate because rates
// are auto-captured from the model's free-text names (each phrasing → a new row).
// GET  = dry-run report (default, changes nothing) — shows conservative vs moderate.
// POST = apply. Pass ?aggressive=1 to also merge same-concept rows with differing
// values (keeping the highest-confidence value); otherwise only identical-value rows
// are merged. Retired rows are soft-deleted (is_active=0), so it's reversible.
const dedupeRates = require('./dedupeRates');

router.get('/my-rates/dedupe', authMiddleware, (req, res) => {
  try {
    const report = dedupeRates.analyze(db, req.user.id);
    // Trim the group detail so the payload stays small but reviewable.
    res.json({
      dryRun: true,
      ...report.summary,
      conservativeSample: report.conservative.slice(0, 30).map((g) => ({
        keep: g.survivor.display_name, value: g.survivor.value, unit: g.survivor.unit,
        retiring: g.retire.map((r) => r.display_name),
      })),
      moderateSample: report.moderate.slice(0, 30).map((g) => ({
        keep: g.survivor.display_name,
        differingValues: g.values.map((v) => `${v.display_name}: ${v.value} ${v.unit}`),
      })),
    });
  } catch (e) { console.error('[DedupeRates] analyze:', e); res.status(500).json({ error: 'Dedupe analysis failed' }); }
});

router.post('/my-rates/dedupe', authMiddleware, (req, res) => {
  try {
    const aggressive = req.query.aggressive === '1' || req.body.aggressive === true;
    const result = dedupeRates.apply(db, req.user.id, { aggressive });
    console.log(`[DedupeRates] user=${req.user.email} aggressive=${aggressive} merged=${result.groupsMerged} retired=${result.rowsRetired} ${result.activeBefore}->${result.activeAfter}`);
    res.json(result);
  } catch (e) { console.error('[DedupeRates] apply:', e); res.status(500).json({ error: 'Dedupe failed' }); }
});

// Delete a rate (soft delete)
router.delete('/my-rates/:rateId', authMiddleware, (req, res) => {
  try {
    const result = db.prepare('UPDATE client_rate_library SET is_active = 0, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND user_id = ?').run(req.params.rateId, req.user.id);
    if (result.changes === 0) return res.status(404).json({ error: 'Rate not found' });
    rateOnboarding.recordRateChange(req.user, { source: 'manual', removed: 1 });
    res.json({ success: true });
  } catch(e) { res.status(500).json({ error: 'Failed to delete rate' }); }
});

// Import rates from Excel/CSV
router.post('/my-rates/import', authMiddleware, upload.single('file'), async (req, res) => {
  try {
    const userId = req.user.id;
    if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
    const ext = path.extname(req.file.originalname).toLowerCase();
    if (!['.xlsx', '.xls', '.csv'].includes(ext)) return res.status(400).json({ error: 'Upload .xlsx or .csv' });

    let ExcelJS;
    try { ExcelJS = require('exceljs'); } catch(e) { return res.status(500).json({ error: 'Excel not available' }); }

    const wb = new ExcelJS.Workbook();
    if (ext === '.csv') await wb.csv.readFile(req.file.path);
    else await wb.xlsx.readFile(req.file.path);

    var imported = [];
    var skipped = [];
    var sheetsProcessed = [];

    // Helper: detect headers in a worksheet
    function detectColumns(ws) {
      var colMap = {};
      var headerRow = null;
      for (var r = 1; r <= Math.min(5, ws.rowCount); r++) {
        var row = ws.getRow(r);
        var vals = [];
        row.eachCell({ includeEmpty: true }, function(cell, col) {
          vals.push({ col: col, val: String(cell.value || '').toLowerCase().trim() });
        });
        var hasRate = vals.some(function(v) { return /\b(rate|value|price|cost|amount|total)\b/i.test(v.val); });
        var hasDesc = vals.some(function(v) { return /\b(desc|name|item|trade|element)\b/i.test(v.val); });
        if (hasRate || hasDesc) {
          headerRow = r;
          for (var i = 0; i < vals.length; i++) {
            var v = vals[i];
            // Match "Total Rate" before plain "Item" to avoid "Item" grabbing the wrong column
            if (/total\s*rate|total\s*cost|all[\-\s]*in|combined/i.test(v.val) && !colMap.value) colMap.value = v.col;
            else if (/^(desc|name|trade|element|display)/i.test(v.val) && !colMap.name) colMap.name = v.col;
            else if (/categor|section|group/i.test(v.val) && !colMap.category) colMap.category = v.col;
            else if (/\b(rate|value|price|cost|amount)\b/i.test(v.val) && !colMap.value) colMap.value = v.col;
            else if (/\b(unit|uom|measure)\b/i.test(v.val) && !colMap.unit) colMap.unit = v.col;
            else if (/\b(note|comment|remark)\b/i.test(v.val) && !colMap.note) colMap.note = v.col;
            else if (/\blabour\b/i.test(v.val) && !colMap.labour) colMap.labour = v.col;
            else if (/\bmateria/i.test(v.val) && !colMap.materials) colMap.materials = v.col;
          }
          // If we found "Description" but colMap.name ended up with "Item" column, prefer Description
          // Also handle case where "Item" is a code column and "Description" is the name
          if (!colMap.name) {
            for (var i2 = 0; i2 < vals.length; i2++) {
              if (/\bitem\b/i.test(vals[i2].val)) { colMap.item_code = vals[i2].col; }
              if (/\bdesc/i.test(vals[i2].val)) { colMap.name = vals[i2].col; }
            }
            // Fallback: use Item column as name if no Description found
            if (!colMap.name && colMap.item_code) colMap.name = colMap.item_code;
          }
          break;
        }
      }
      // Fallback for headerless sheets
      if (!headerRow) {
        headerRow = 0;
        var cc = ws.getRow(1).cellCount;
        if (cc >= 2) { colMap.name = 1; colMap.value = 2; if (cc >= 3) colMap.unit = 3; }
      }
      return { headerRow: headerRow, colMap: colMap };
    }

    // Process all worksheets (skip INDEX/summary sheets)
    var skipSheets = ['index', 'summary', 'contents', 'cover', 'location factors'];
    
    var tx = db.transaction(function() {
      for (var si = 0; si < wb.worksheets.length; si++) {
        var ws = wb.worksheets[si];
        var sheetName = ws.name || 'Sheet ' + (si + 1);
        
        // Skip non-data sheets
        if (skipSheets.indexOf(sheetName.toLowerCase().trim()) >= 0) continue;
        if (ws.rowCount < 2) continue;

        var detected = detectColumns(ws);
        var headerRow = detected.headerRow;
        var colMap = detected.colMap;

        if (!colMap.name && !colMap.value) continue; // Skip sheets we can't parse

        // Use sheet name as category (cleaned up)
        var sheetCategory = sheetName.toLowerCase()
          .replace(/&/g, '_and_')
          .replace(/[^a-z0-9]+/g, '_')
          .replace(/^_|_$/g, '')
          .substring(0, 50) || 'general';

        sheetsProcessed.push(sheetName);

        for (var r2 = (headerRow || 0) + 1; r2 <= ws.rowCount; r2++) {
          var dataRow = ws.getRow(r2);
          var name = colMap.name ? String(dataRow.getCell(colMap.name).value || '').trim() : '';
          
          // Skip section header rows (all caps, no value, no unit)
          var rawVal = colMap.value ? String(dataRow.getCell(colMap.value).value || '') : '';
          var value = parseFloat(String(rawVal).replace(/[^0-9.\-]/g, ''));
          
          // If no total rate, try to compute from labour + materials
          if ((isNaN(value) || value <= 0) && colMap.labour && colMap.materials) {
            var lab = parseFloat(String(dataRow.getCell(colMap.labour).value || '').replace(/[^0-9.\-]/g, '')) || 0;
            var mat = parseFloat(String(dataRow.getCell(colMap.materials).value || '').replace(/[^0-9.\-]/g, '')) || 0;
            if (lab + mat > 0) value = lab + mat;
          }

          var unit = colMap.unit ? String(dataRow.getCell(colMap.unit).value || '').trim() || 'unit' : 'unit';
          var category = colMap.category ? String(dataRow.getCell(colMap.category).value || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '_') || sheetCategory : sheetCategory;
          var note = colMap.note ? String(dataRow.getCell(colMap.note).value || '').trim() : null;

          if (!name || isNaN(value) || value <= 0) { if (name && name.length > 2) skipped.push(name); continue; }

          var item_key = name.toLowerCase().replace(/[^a-z0-9]+/g, '_').substring(0, 100);
          var existing = db.prepare('SELECT id FROM client_rate_library WHERE user_id = ? AND category = ? AND item_key = ? AND is_active = 1').get(userId, category, item_key);

          if (existing) {
            db.prepare('UPDATE client_rate_library SET value = ?, unit = ?, confidence = 0.85, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(value, unit, existing.id);
            imported.push({ name: name, value: value, unit: unit, category: category, action: 'updated' });
          } else {
            db.prepare('INSERT INTO client_rate_library (id, user_id, category, item_key, display_name, value, unit, confidence, client_note, is_active) VALUES (?, ?, ?, ?, ?, ?, ?, 0.85, ?, 1)')
              .run('rl_' + uuidv4().slice(0, 8), userId, category, item_key, name, value, unit, note);
            imported.push({ name: name, value: value, unit: unit, category: category, action: 'created' });
          }
        }
      }
    });
    tx();

    try { fs.unlinkSync(req.file.path); } catch(e) {}
    console.log('[Import] ' + imported.length + ' rates from ' + sheetsProcessed.length + ' sheets imported for ' + req.user.email);
    if (imported.length > 0) {
      rateOnboarding.recordRateChange(req.user, {
        source: 'import',
        added: imported.filter((r) => r.action === 'created').length,
        updated: imported.filter((r) => r.action === 'updated').length,
      });
    }
    res.json({ success: true, imported: imported.length, skipped: skipped.length, sheets: sheetsProcessed, skipped_items: skipped.slice(0, 10), rates: imported.slice(0, 20) });
  } catch(e) {
    console.error('[Import]', e);
    res.status(500).json({ error: 'Import failed: ' + e.message });
  }
});

// Admin: import rates for a specific client
router.post('/admin/import-rates/:clientId', authMiddleware, upload.single('file'), async function(req, res) {
  try {
    if (req.user.role !== 'admin') return res.status(403).json({ error: 'Admin only' });
    var targetUserId = req.params.clientId;
    var targetUser = db.prepare('SELECT id, email, full_name FROM users WHERE id = ?').get(targetUserId);
    if (!targetUser) return res.status(404).json({ error: 'Client not found' });
    if (!req.file) return res.status(400).json({ error: 'No file' });
    var ext = path.extname(req.file.originalname).toLowerCase();
    if (!['.xlsx','.xls','.csv'].includes(ext)) return res.status(400).json({ error: 'Upload .xlsx or .csv' });
    var ExcelJS; try { ExcelJS = require('exceljs'); } catch(e) { return res.status(500).json({ error: 'Excel not available' }); }
    var wb = new ExcelJS.Workbook();
    if (ext === '.csv') await wb.csv.readFile(req.file.path); else await wb.xlsx.readFile(req.file.path);

    var imported = [];
    var skipped = [];
    var sheetsProcessed = [];
    var unchanged = 0;
    var skipSheets = ['index', 'summary', 'contents', 'cover', 'location factors',
      // The admin rates download's second tab (clientRatesExport.js): a change log, not rates.
      'recent changes'];

    function detectColumnsAdmin(ws) {
      var colMap = {};
      var headerRow = null;
      for (var r = 1; r <= Math.min(5, ws.rowCount); r++) {
        var row = ws.getRow(r);
        var vals = [];
        row.eachCell({ includeEmpty: true }, function(cell, col) {
          vals.push({ col: col, val: String(cell.value || '').toLowerCase().trim() });
        });
        var hasRate = vals.some(function(v) { return /\b(rate|value|price|cost|amount|total)\b/i.test(v.val); });
        var hasDesc = vals.some(function(v) { return /\b(desc|name|item|trade|element)\b/i.test(v.val); });
        if (hasRate || hasDesc) {
          headerRow = r;
          for (var i = 0; i < vals.length; i++) {
            var v = vals[i];
            if (/total\s*rate|total\s*cost|all[\-\s]*in|combined/i.test(v.val) && !colMap.value) colMap.value = v.col;
            else if (/^(desc|name|trade|element|display)/i.test(v.val) && !colMap.name) colMap.name = v.col;
            else if (/categor|section|group/i.test(v.val) && !colMap.category) colMap.category = v.col;
            else if (/\b(rate|value|price|cost|amount)\b/i.test(v.val) && !colMap.value) colMap.value = v.col;
            else if (/\b(unit|uom|measure)\b/i.test(v.val) && !colMap.unit) colMap.unit = v.col;
            else if (/\b(note|comment|remark)\b/i.test(v.val) && !colMap.note) colMap.note = v.col;
            // The admin rates download carries each rate's own key, so a marked-up
            // copy updates those rows instead of adding look-alike duplicates.
            else if (/^(code|item\s*key)$/i.test(v.val) && !colMap.code) colMap.code = v.col;
            else if (/\blabour\b/i.test(v.val) && !colMap.labour) colMap.labour = v.col;
            else if (/\bmateria/i.test(v.val) && !colMap.materials) colMap.materials = v.col;
          }
          if (!colMap.name) {
            for (var i2 = 0; i2 < vals.length; i2++) {
              if (/\bitem\b/i.test(vals[i2].val)) colMap.item_code = vals[i2].col;
              if (/\bdesc/i.test(vals[i2].val)) colMap.name = vals[i2].col;
            }
            if (!colMap.name && colMap.item_code) colMap.name = colMap.item_code;
          }
          break;
        }
      }
      if (!headerRow) {
        headerRow = 0;
        var cc = ws.getRow(1).cellCount;
        if (cc >= 2) { colMap.name = 1; colMap.value = 2; if (cc >= 3) colMap.unit = 3; }
      }
      return { headerRow: headerRow, colMap: colMap };
    }

    var tx = db.transaction(function() {
      for (var si = 0; si < wb.worksheets.length; si++) {
        var ws = wb.worksheets[si];
        var sheetName = ws.name || 'Sheet ' + (si + 1);
        if (skipSheets.indexOf(sheetName.toLowerCase().trim()) >= 0) continue;
        if (ws.rowCount < 2) continue;

        var detected = detectColumnsAdmin(ws);
        var headerRow = detected.headerRow;
        var colMap = detected.colMap;
        if (!colMap.name && !colMap.value) continue;

        var sheetCategory = sheetName.toLowerCase().replace(/&/g, '_and_').replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').substring(0, 50) || 'general';
        sheetsProcessed.push(sheetName);

        for (var r2 = (headerRow || 0) + 1; r2 <= ws.rowCount; r2++) {
          var dataRow = ws.getRow(r2);
          var name = colMap.name ? String(dataRow.getCell(colMap.name).value || '').trim() : '';
          var rawVal = colMap.value ? String(dataRow.getCell(colMap.value).value || '') : '';
          var value = parseFloat(String(rawVal).replace(/[^0-9.\-]/g, ''));

          if ((isNaN(value) || value <= 0) && colMap.labour && colMap.materials) {
            var lab = parseFloat(String(dataRow.getCell(colMap.labour).value || '').replace(/[^0-9.\-]/g, '')) || 0;
            var mat = parseFloat(String(dataRow.getCell(colMap.materials).value || '').replace(/[^0-9.\-]/g, '')) || 0;
            if (lab + mat > 0) value = lab + mat;
          }

          var unit = colMap.unit ? String(dataRow.getCell(colMap.unit).value || '').trim() || 'unit' : 'unit';
          var category = colMap.category ? String(dataRow.getCell(colMap.category).value || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '_') || sheetCategory : sheetCategory;
          var note = colMap.note ? String(dataRow.getCell(colMap.note).value || '').trim() : null;

          if (!name || isNaN(value) || value <= 0) { if (name && name.length > 2) skipped.push(name); continue; }

          var code = colMap.code ? String(dataRow.getCell(colMap.code).value || '').trim() : '';
          var ik = /^[a-z0-9_]{1,100}$/.test(code) ? code : name.toLowerCase().replace(/[^a-z0-9]+/g, '_').substring(0, 100);
          var ex = db.prepare('SELECT id, value, unit FROM client_rate_library WHERE user_id=? AND category=? AND item_key=? AND is_active=1').get(targetUserId, category, ik);
          // A row whose figure and unit already match is left alone, so loading
          // back a marked-up copy of their whole library only touches what moved.
          if (ex && Number(ex.value) === value && String(ex.unit || '') === unit) { unchanged++; continue; }
          if (ex) {
            db.prepare('UPDATE client_rate_library SET value=?,unit=?,confidence=0.85,updated_at=CURRENT_TIMESTAMP WHERE id=?').run(value, unit, ex.id);
            imported.push({ name: name, value: value, action: 'updated' });
          } else {
            db.prepare('INSERT INTO client_rate_library(id,user_id,category,item_key,display_name,value,unit,confidence,client_note,is_active)VALUES(?,?,?,?,?,?,?,0.85,?,1)')
              .run('rl_' + uuidv4().slice(0, 8), targetUserId, category, ik, name, value, unit, note);
            imported.push({ name: name, value: value, action: 'created' });
          }
        }
      }
    });
    tx();

    try { fs.unlinkSync(req.file.path); } catch(e) {}
    console.log('[AdminImport] ' + imported.length + ' rates from ' + sheetsProcessed.length + ' sheets for ' + targetUser.email);
    // We loaded these ourselves — stop the reminders, but no admin alert needed.
    if (imported.length > 0) rateOnboarding.markOwnRatesAdded(targetUser, { source: 'admin_import', count: imported.length, silent: true });
    res.json({ success: true, client: targetUser.full_name || targetUser.email, imported: imported.length, unchanged: unchanged, skipped: skipped.length, sheets: sheetsProcessed, rates: imported.slice(0, 20) });
  } catch(e) { console.error('[AdminImport]',e); res.status(500).json({error:'Import failed: '+e.message}); }
});

// Admin: get clients list for dropdown
router.get('/admin/clients-list', authMiddleware, function(req, res) {
  if (req.user.role !== 'admin') return res.status(403).json({error:'Admin only'});
  res.json({clients: db.prepare("SELECT id,email,full_name,company FROM users WHERE role NOT IN ('admin','system') ORDER BY full_name").all()});
});

// Admin: view a client's rate library. The "client added their rates" alert
// links the admin to user management — this is the endpoint that actually
// shows what they added. Each rate is flagged against the system defaults:
//   is_custom  — the client added this line themselves (no matching default)
//   is_edited  — a seeded default whose value the client changed
// so the admin can see the client's own numbers at a glance. `recent` is the
// answer to the alert itself — the rates that changed lately (added, updated,
// removed), newest first, with the value each replaced (rateHistory.js) — so
// one corrected rate is findable without scrolling the whole library.
router.get('/admin/users/:id/rates', authMiddleware, function(req, res) {
  if (req.user.role !== 'admin') return res.status(403).json({ error: 'Admin only' });
  try {
    const user = db.prepare('SELECT id, email, full_name, own_rates_added_at FROM users WHERE id = ?').get(req.params.id);
    if (!user) return res.status(404).json({ error: 'User not found' });
    const rates = db.prepare(`
      SELECT r.*,
        CASE WHEN d.id IS NULL THEN 1 ELSE 0 END AS is_custom,
        CASE WHEN d.id IS NOT NULL AND d.value != r.value THEN 1 ELSE 0 END AS is_edited,
        d.value AS default_value
      FROM client_rate_library r
      LEFT JOIN client_rate_library d
        ON d.user_id = '__system_default__' AND d.is_active = 1
        AND d.category = r.category AND d.item_key = r.item_key
      WHERE r.user_id = ? AND r.is_active = 1
      ORDER BY (CASE WHEN d.id IS NULL OR d.value != r.value THEN 0 ELSE 1 END), r.updated_at DESC, r.category, r.item_key
    `).all(user.id);
    const corrections = db.prepare(`
      SELECT c.*, r.display_name FROM rate_corrections_log c
      LEFT JOIN client_rate_library r ON r.id = c.rate_id
      WHERE c.user_id = ? ORDER BY c.created_at DESC LIMIT 20
    `).all(user.id);
    // The recent-changes list is a nicety on top of the library: if it
    // fails for any reason the library still comes back, with a flag.
    let recent = { changes: [], truncated: false, days: 30 }; let recentError = null;
    try { recent = require('./rateHistory').recentChanges(db, user.id); } catch (e) { recentError = e.message; console.error('[AdminRates] recent changes failed for ' + user.id + ':', e); }
    res.json({
      user: { id: user.id, email: user.email, full_name: user.full_name, own_rates_added_at: user.own_rates_added_at || null },
      rates,
      stats: {
        total: rates.length,
        custom: rates.filter(r => r.is_custom).length,
        edited: rates.filter(r => r.is_edited).length,
        last_updated: rates.reduce((m, r) => (r.updated_at > m ? r.updated_at : m), '') || null,
      },
      corrections,
      recent: recent.changes,
      recent_truncated: recent.truncated,
      recent_days: recent.days,
      recent_error: recentError,
    });
  } catch (e) {
    console.error('[AdminRates] view error:', e);
    res.status(500).json({ error: 'Failed to load rate library' });
  }
});

// Admin: the same library as an .xlsx — the Download button on the client's
// Rate Library card. The "rates updated" email attaches the same file.
router.get('/admin/users/:id/rates/export', authMiddleware, async function(req, res) {
  if (req.user.role !== 'admin') return res.status(403).json({ error: 'Admin only' });
  try {
    const out = await require('./clientRatesExport').buildClientRatesWorkbook(db, req.params.id);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="' + out.filename.replace(/[^\x20-\x7e]/g, '_') + '"; filename*=UTF-8\'\'' + encodeURIComponent(out.filename));
    res.setHeader('Cache-Control', 'no-store');
    res.send(out.buffer);
  } catch (e) {
    if (e.status === 404) return res.status(404).json({ error: 'User not found' });
    console.error('[AdminRates] export error:', e);
    res.status(500).json({ error: 'Could not build the rates spreadsheet' });
  }
});

// ─── SYSTEM DEFAULT RATES — seed every new signup with these ────────────────
// Stored as rows in client_rate_library under the synthetic user_id below.
// New signups copy these rows into their own library via seedDefaultRates().
const SYSTEM_DEFAULT_USER_ID = '__system_default__';

// client_rate_library has a FK on user_id → users.id, so we need a placeholder
// row in users for the synthetic id. The role 'system' keeps it out of admin
// lists (which filter role != 'admin' for clients, so it shows nowhere meaningful).
function ensureSystemDefaultUser() {
  try {
    const existing = db.prepare('SELECT id FROM users WHERE id = ?').get(SYSTEM_DEFAULT_USER_ID);
    if (existing) return;
    db.prepare(
      "INSERT INTO users (id, email, password_hash, full_name, role, plan, monthly_quota) VALUES (?, ?, '', ?, 'system', 'starter', 0)"
    ).run(SYSTEM_DEFAULT_USER_ID, '__system_default__@aiqs.internal', 'System Default Rates');
  } catch (e) {
    console.error('[SystemDefaults] Could not ensure placeholder user:', e.message);
  }
}
// Run once on module load so the placeholder exists before any rate insert.
ensureSystemDefaultUser();

router.get('/admin/system-default-rates', authMiddleware, function(req, res) {
  if (req.user.role !== 'admin') return res.status(403).json({ error: 'Admin only' });
  try {
    const count = db.prepare('SELECT COUNT(*) AS c FROM client_rate_library WHERE user_id = ? AND is_active = 1').get(SYSTEM_DEFAULT_USER_ID).c;
    const sample = db.prepare('SELECT category, display_name, value, unit FROM client_rate_library WHERE user_id = ? AND is_active = 1 ORDER BY category, display_name LIMIT 12').all(SYSTEM_DEFAULT_USER_ID);
    const lastUpdated = db.prepare('SELECT MAX(updated_at) AS u FROM client_rate_library WHERE user_id = ?').get(SYSTEM_DEFAULT_USER_ID).u;
    res.json({ count, sample, lastUpdated });
  } catch (e) {
    console.error('[SystemDefaultRates] List error:', e);
    res.status(500).json({ error: 'Failed to load system default rates' });
  }
});

router.post('/admin/import-system-default-rates', authMiddleware, upload.single('file'), async function(req, res) {
  try {
    if (req.user.role !== 'admin') return res.status(403).json({ error: 'Admin only' });
    if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
    const ext = path.extname(req.file.originalname).toLowerCase();
    if (!['.xlsx', '.xls', '.csv'].includes(ext)) return res.status(400).json({ error: 'Upload .xlsx or .csv' });

    let ExcelJS;
    try { ExcelJS = require('exceljs'); } catch (e) { return res.status(500).json({ error: 'Excel not available' }); }

    const wb = new ExcelJS.Workbook();
    if (ext === '.csv') await wb.csv.readFile(req.file.path);
    else await wb.xlsx.readFile(req.file.path);

    const skipSheets = ['index', 'summary', 'contents', 'cover', 'location factors'];
    const imported = [];
    const skipped = [];
    const sheetsProcessed = [];

    function detectCols(ws) {
      const colMap = {};
      let headerRow = null;
      for (let r = 1; r <= Math.min(5, ws.rowCount); r++) {
        const row = ws.getRow(r);
        const vals = [];
        row.eachCell({ includeEmpty: true }, function (cell, col) {
          vals.push({ col, val: String(cell.value || '').toLowerCase().trim() });
        });
        const hasRate = vals.some(v => /\b(rate|value|price|cost|amount|total)\b/i.test(v.val));
        const hasDesc = vals.some(v => /\b(desc|name|item|trade|element)\b/i.test(v.val));
        if (hasRate || hasDesc) {
          headerRow = r;
          for (const v of vals) {
            if (/total\s*rate|total\s*cost|all[\-\s]*in|combined/i.test(v.val) && !colMap.value) colMap.value = v.col;
            else if (/^(desc|name|trade|element|display)/i.test(v.val) && !colMap.name) colMap.name = v.col;
            else if (/categor|section|group/i.test(v.val) && !colMap.category) colMap.category = v.col;
            else if (/\b(rate|value|price|cost|amount)\b/i.test(v.val) && !colMap.value) colMap.value = v.col;
            else if (/\b(unit|uom|measure)\b/i.test(v.val) && !colMap.unit) colMap.unit = v.col;
            else if (/\b(note|comment|remark)\b/i.test(v.val) && !colMap.note) colMap.note = v.col;
            else if (/\blabour\b/i.test(v.val) && !colMap.labour) colMap.labour = v.col;
            else if (/\bmateria/i.test(v.val) && !colMap.materials) colMap.materials = v.col;
          }
          if (!colMap.name) {
            for (const v of vals) {
              if (/\bitem\b/i.test(v.val)) colMap.item_code = v.col;
              if (/\bdesc/i.test(v.val)) colMap.name = v.col;
            }
            if (!colMap.name && colMap.item_code) colMap.name = colMap.item_code;
          }
          break;
        }
      }
      if (!headerRow) {
        headerRow = 0;
        const cc = ws.getRow(1).cellCount;
        if (cc >= 2) { colMap.name = 1; colMap.value = 2; if (cc >= 3) colMap.unit = 3; }
      }
      return { headerRow, colMap };
    }

    const tx = db.transaction(function () {
      // Replace semantics: wipe existing system defaults so the upload is the
      // new source of truth (no stale rows from a previous upload).
      db.prepare('DELETE FROM client_rate_library WHERE user_id = ?').run(SYSTEM_DEFAULT_USER_ID);

      for (let si = 0; si < wb.worksheets.length; si++) {
        const ws = wb.worksheets[si];
        const sheetName = ws.name || 'Sheet ' + (si + 1);
        if (skipSheets.indexOf(sheetName.toLowerCase().trim()) >= 0) continue;
        if (ws.rowCount < 2) continue;

        const { headerRow, colMap } = detectCols(ws);
        if (!colMap.name && !colMap.value) continue;

        const sheetCategory = sheetName.toLowerCase().replace(/&/g, '_and_').replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').substring(0, 50) || 'general';
        sheetsProcessed.push(sheetName);

        for (let r2 = (headerRow || 0) + 1; r2 <= ws.rowCount; r2++) {
          const dataRow = ws.getRow(r2);
          const name = colMap.name ? String(dataRow.getCell(colMap.name).value || '').trim() : '';
          const rawVal = colMap.value ? String(dataRow.getCell(colMap.value).value || '') : '';
          let value = parseFloat(String(rawVal).replace(/[^0-9.\-]/g, ''));

          if ((isNaN(value) || value <= 0) && colMap.labour && colMap.materials) {
            const lab = parseFloat(String(dataRow.getCell(colMap.labour).value || '').replace(/[^0-9.\-]/g, '')) || 0;
            const mat = parseFloat(String(dataRow.getCell(colMap.materials).value || '').replace(/[^0-9.\-]/g, '')) || 0;
            if (lab + mat > 0) value = lab + mat;
          }

          const unit = colMap.unit ? String(dataRow.getCell(colMap.unit).value || '').trim() || 'unit' : 'unit';
          const category = colMap.category ? String(dataRow.getCell(colMap.category).value || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '_') || sheetCategory : sheetCategory;
          const note = colMap.note ? String(dataRow.getCell(colMap.note).value || '').trim() : null;

          if (!name || isNaN(value) || value <= 0) { if (name && name.length > 2) skipped.push(name); continue; }

          const ik = name.toLowerCase().replace(/[^a-z0-9]+/g, '_').substring(0, 100);
          db.prepare('INSERT INTO client_rate_library(id,user_id,category,item_key,display_name,value,unit,confidence,client_note,is_active)VALUES(?,?,?,?,?,?,?,0.85,?,1)')
            .run('rl_' + uuidv4().slice(0, 8), SYSTEM_DEFAULT_USER_ID, category, ik, name, value, unit, note);
          imported.push({ name, value, category });
        }
      }
    });
    tx();

    try { fs.unlinkSync(req.file.path); } catch (e) {}
    console.log('[SystemDefaults] ' + imported.length + ' rates from ' + sheetsProcessed.length + ' sheet(s). Future signups will receive these.');
    res.json({ success: true, imported: imported.length, skipped: skipped.length, sheets: sheetsProcessed, rates: imported.slice(0, 20) });
  } catch (e) {
    console.error('[SystemDefaults]', e);
    res.status(500).json({ error: 'Import failed: ' + e.message });
  }
});

// Apply the current system defaults to every existing client user. INSERT-only
// — never touches a user's existing rate (so customisations are preserved).
// Use the optional ?force=1 flag to also UPDATE existing rates' values to match
// the system default (still preserves rates a user has that the defaults don't).
router.post('/admin/reseed-all-clients', authMiddleware, function(req, res) {
  try {
    if (req.user.role !== 'admin') return res.status(403).json({ error: 'Admin only' });

    const force = req.query.force === '1' || req.body.force === true;
    const sysRates = db.prepare('SELECT category, item_key, display_name, value, unit, client_note FROM client_rate_library WHERE user_id = ? AND is_active = 1').all(SYSTEM_DEFAULT_USER_ID);
    if (sysRates.length === 0) return res.status(400).json({ error: 'No system default rates uploaded yet' });

    const clients = db.prepare("SELECT id, email, full_name FROM users WHERE role NOT IN ('admin','system')").all();
    if (clients.length === 0) return res.json({ success: true, users: 0, added: 0, updated: 0 });

    let totalAdded = 0;
    let totalUpdated = 0;
    const perUser = [];

    const tx = db.transaction(() => {
      for (const u of clients) {
        let added = 0;
        let updated = 0;
        for (const r of sysRates) {
          const existing = db.prepare('SELECT id, value FROM client_rate_library WHERE user_id = ? AND category = ? AND item_key = ? AND is_active = 1').get(u.id, r.category, r.item_key);
          if (existing) {
            if (force && existing.value !== r.value) {
              db.prepare('UPDATE client_rate_library SET value = ?, unit = ?, display_name = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?')
                .run(r.value, r.unit, r.display_name, existing.id);
              updated++;
            }
          } else {
            db.prepare('INSERT INTO client_rate_library (id, user_id, category, item_key, display_name, value, unit, confidence, client_note, is_active) VALUES (?, ?, ?, ?, ?, ?, ?, 0.80, ?, 1)')
              .run('rl_' + uuidv4().slice(0, 8), u.id, r.category, r.item_key, r.display_name, r.value, r.unit, r.client_note);
            added++;
          }
        }
        totalAdded += added;
        totalUpdated += updated;
        perUser.push({ email: u.email, added, updated });
      }
    });
    tx();

    console.log('[SystemDefaults] Reseed: ' + clients.length + ' users, ' + totalAdded + ' rates added' + (force ? ', ' + totalUpdated + ' updated' : ''));
    res.json({
      success: true,
      users: clients.length,
      added: totalAdded,
      updated: totalUpdated,
      force,
      per_user: perUser.slice(0, 30),
    });
  } catch (e) {
    console.error('[SystemDefaults] Reseed error:', e);
    res.status(500).json({ error: 'Reseed failed: ' + e.message });
  }
});

module.exports = router;
