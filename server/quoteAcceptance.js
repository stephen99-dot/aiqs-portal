// ═══════════════════════════════════════════════════════════════════════════════
// QUOTE ACCEPTANCE — server/quoteAcceptance.js
//
// What happens when a client says yes, shared by the two ways they can: the
// public quote page (/q/<token>, quotePublicRoutes.js) and signing a contract
// (/c/<token>, contractRoutes.js). Marks the quote accepted with the signer's
// details and locks it, creates the Finance job (unless the quote already has
// one), seeds the job budget from the quote, and puts a note in the builder's
// notification bell. One transaction; returns the job id.
// ═══════════════════════════════════════════════════════════════════════════════

const { v4: uuidv4 } = require('uuid');
const db = require('./database');

const num = (v, fb = 0) => { const n = parseFloat(v); return Number.isFinite(n) ? n : fb; };
const round2 = (n) => Math.round(n * 100) / 100;

function acceptQuote(q, { name, email, signature, ip, ua, jobNote, budgetNote, message, jobFields }) {
  let jobId = q.job_id || null;
  const txn = db.transaction(() => {
    db.prepare(
      'UPDATE quotes SET status=?, locked=1, acceptance_name=?, acceptance_email=?, '
      + 'acceptance_signature=?, acceptance_ip=?, acceptance_user_agent=?, accepted_at=CURRENT_TIMESTAMP, '
      + 'updated_at=CURRENT_TIMESTAMP WHERE id=?'
    ).run('accepted', name, email || null, signature, ip || null, ua || null, q.id);

    if (!jobId) {
      jobId = uuidv4();
      const f = jobFields || {};
      db.prepare(
        'INSERT INTO estimator_jobs (id, user_id, name, client_name, project_type, status, notes) VALUES (?, ?, ?, ?, ?, ?, ?)'
      ).run(jobId, q.user_id, String(f.name || q.project_name || 'New job').slice(0, 200), f.client_name || q.client_name || name, q.project_type || null, 'planned', jobNote || null);
      // Optional columns (migrated on later releases) — best effort.
      const extra = { location: f.location || q.location, client_id: q.client_id, client_phone: f.client_phone };
      for (const [col, val] of Object.entries(extra)) {
        if (val == null || val === '') continue;
        try { db.prepare('UPDATE estimator_jobs SET ' + col + ' = ? WHERE id = ?').run(val, jobId); } catch (e) { /* column not on this database */ }
      }
      db.prepare('UPDATE quotes SET job_id = ? WHERE id = ?').run(jobId, q.id);

      const lines = db.prepare('SELECT qty, labour, materials FROM quote_lines WHERE quote_id = ?').all(q.id);
      let labour = 0;
      let materials = 0;
      for (const ln of lines) { labour += num(ln.qty) * num(ln.labour); materials += num(ln.qty) * num(ln.materials); }
      db.prepare(
        'INSERT INTO job_budgets (job_id, user_id, planned_labour, planned_materials, planned_margin_pct, planned_revenue, notes) VALUES (?, ?, ?, ?, ?, ?, ?)'
      ).run(jobId, q.user_id, round2(labour), round2(materials), num(q.margin_pct), num(q.grand_total), budgetNote || null);
    }

    if (message) db.prepare('INSERT INTO user_messages (id, user_id, message) VALUES (?, ?, ?)').run(uuidv4(), q.user_id, message);
  });
  txn();
  return jobId;
}

module.exports = { acceptQuote };
