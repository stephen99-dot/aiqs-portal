// ═══════════════════════════════════════════════════════════════════════════════
// PROJECT DELIVERABLES — server/deliverableRoutes.js
//
// The "return leg" of the workflow: once the QS team has priced a job, this
// is where they upload BOQs, marked-up drawings, supplier quotes etc. back
// into the customer's portal. The customer then sees them on the project
// page and can download.
//
// - POST  /api/projects/:projectId/deliverables      (admin) upload one or more files
// - GET   /api/projects/:projectId/deliverables      (owner or admin) list latest + history
// - PATCH /api/deliverables/:id                      (admin) edit notes / kind
// - DELETE /api/deliverables/:id                     (admin) soft-delete (is_latest=0)
//
// Files are stored in the existing outputsDir so the long-standing
// /api/downloads/:filename route can serve them with the same auth rules
// as the BOQ / Findings docs.
// ═══════════════════════════════════════════════════════════════════════════════

const express = require('express');
const fs = require('fs');
const path = require('path');
const multer = require('multer');
const { v4: uuidv4 } = require('uuid');
const db = require('./database');
const { authMiddleware } = require('./auth');

const router = express.Router();

const DATA_DIR = fs.existsSync('/data') ? '/data' : path.join(__dirname, '..', 'data');
const outputsDir = path.join(DATA_DIR, 'outputs');
if (!fs.existsSync(outputsDir)) fs.mkdirSync(outputsDir, { recursive: true });

const ALLOWED_EXT = ['.pdf', '.xlsx', '.xls', '.docx', '.doc', '.png', '.jpg', '.jpeg', '.webp', '.dwg', '.dxf', '.zip'];

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, outputsDir),
  filename: (req, file, cb) => {
    const safe = path.basename(file.originalname).replace(/[^a-zA-Z0-9._-]/g, '_');
    cb(null, 'deliv_' + Date.now() + '_' + uuidv4().slice(0, 8) + '_' + safe);
  },
});
const upload = multer({
  storage,
  limits: { fileSize: 100 * 1024 * 1024, files: 20 },
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    cb(null, ALLOWED_EXT.includes(ext));
  },
});

// Map a free-form "kind" string to a normalised slug — keeps client filtering simple.
function normaliseKind(raw) {
  const k = (raw || '').trim().toLowerCase();
  if (!k) return 'other';
  if (k.includes('boq') || k.includes('quantit')) return 'boq';
  if (k.includes('finding')) return 'findings';
  if (k.includes('drawing') || k.includes('marked') || k.includes('mark')) return 'marked_drawing';
  if (k.includes('quote') || k.includes('supplier')) return 'supplier_quote';
  if (k.includes('schedule')) return 'schedule';
  if (k.includes('client copy') || k.includes('client_copy')) return 'client_copy';
  return k.replace(/[^a-z0-9]+/g, '_').slice(0, 32) || 'other';
}

// Which of a batch's spreadsheets is the bill? A QS sends the BOQ alongside a
// materials list, a labour breakdown or a cost plan, all as .xlsx and all under
// one "BOQ" kind. Taking the first .xlsx wired the labour breakdown up as the
// project's BOQ, and the Builder Pack / Client Copy then re-priced the whole
// job off man-days — a £217k bill came out at £2k. Look inside each candidate
// and choose the one that reads as a bill: a sheet named BOQ first, then any
// sheet with a recognisable header row (Description + Qty), with a filename
// that says "boq"/"bill" breaking ties. A batch with no recognisable bill
// falls back to the old behaviour (first .xlsx) so nothing is left unwired.
async function pickBoqFromBatch(inserted) {
  const candidates = inserted.filter((x) => x.kind === 'boq' && /\.xlsx?$/i.test(x.filename));
  if (candidates.length <= 1) return candidates[0] || null;
  let sniffBOQ;
  try { ({ sniffBOQ } = require('./builderExports')); } catch (e) { return candidates[0]; }
  const scored = [];
  for (const c of candidates) {
    let sniff = null;
    try { sniff = await sniffBOQ(path.join(outputsDir, c.filename)); } catch (e) { sniff = null; }
    const nameSaysBill = /\b(boq|bill|bq)\b|bill[_ -]?of[_ -]?quant/i.test(c.original_name || c.filename || '');
    const score = (sniff && sniff.named_sheet ? 4 : 0) + (sniff && sniff.looks_like_boq ? 2 : 0) + (nameSaysBill ? 1 : 0);
    scored.push({ c, score });
  }
  scored.sort((a, b) => b.score - a.score);
  if (scored[0].score === 0) return candidates[0];
  return scored[0].c;
}

// Best-effort parser: pull the narrative out of an uploaded Findings Report
// .docx so the customer can edit it. Splits the document on its section
// headers (Project Description, Scope Summary, Key Findings, Assumptions,
// Exclusions, Recommendations) and seeds project_data.findings_json.
//
// If mammoth fails (e.g. corrupt docx) we just skip — the file is still
// available for download from the Documents from your QS panel.
async function seedFindingsFromDocx(projectId, docxPath) {
  if (!docxPath || !fs.existsSync(docxPath)) return;
  let raw;
  try {
    const mammoth = require('mammoth');
    const result = await mammoth.extractRawText({ path: docxPath });
    raw = (result && result.value) || '';
  } catch (e) {
    console.error('[Findings seed] mammoth error:', e.message);
    return;
  }
  if (!raw) return;

  // Block headings we recognise — case-insensitive, optional leading numbering.
  const SECTIONS = [
    { key: 'description',     match: /project description/i },
    { key: 'scope_summary',   match: /scope summary/i },
    { key: 'key_findings',    match: /key findings/i },
    { key: 'assumptions',     match: /assumptions/i },
    { key: 'exclusions',      match: /exclusions/i },
    { key: 'recommendations', match: /recommendations/i },
  ];

  function isHeading(line) {
    const t = line.trim();
    if (!t) return null;
    // Strip leading "1.", "1.1", etc.
    const stripped = t.replace(/^[\d.)\s]+/, '').trim();
    for (const s of SECTIONS) {
      if (s.match.test(stripped) && stripped.length < 60) return s.key;
    }
    return null;
  }

  const lines = raw.split(/\r?\n/);
  const buckets = {};
  let current = null;
  // The document's closing boilerplate ("Issued by … Estimates are
  // approximate…") sits after the last section heading and would otherwise be
  // swept into that section's bullets.
  const FOOTER_RE = /^(issued by\b|this document is prepared\b|estimates are approximate\b)/i;
  // A numbered heading we DON'T recognise ("4.  Cost summary", "7. Commercial
  // basis and tender summary") starts a section whose content must not leak
  // into the previous bucket — before this guard, every cost-table row was
  // swept into the preceding section as bullets ("• £60,290.00"). The digits +
  // dot + space + short-title shape never matches real content lines.
  const UNKNOWN_HEADING_RE = /^\d{1,2}[.)]\s+\S/;
  for (const line of lines) {
    const t = line.trim();
    if (FOOTER_RE.test(t)) break;
    const head = isHeading(line);
    if (head) { current = head; buckets[current] = buckets[current] || []; continue; }
    if (UNKNOWN_HEADING_RE.test(t) && t.length < 60) { current = null; continue; }
    if (current && t) buckets[current].push(t);
  }

  function collectBullets(arr) {
    return (arr || [])
      .map((s) => s.replace(/^[•\-*•\s]+/, '').trim())
      .filter(Boolean);
  }

  const findings = {
    description: (buckets.description || []).join(' ').trim() || '',
    project_type: '',
    location: '',
    scope_summary: (buckets.scope_summary || []).join(' ').trim() || '',
    key_findings: [],
    assumptions: collectBullets(buckets.assumptions),
    exclusions: collectBullets(buckets.exclusions),
    recommendations: collectBullets(buckets.recommendations),
    cost_summary: null,
    reference: '',
  };

  // For "Key Findings" we treat each bullet as its own finding (title only).
  // The customer can split into title + detail + sub-bullets in the editor.
  findings.key_findings = collectBullets(buckets.key_findings).map((title) => ({
    title, detail: '', items: [],
  }));

  try {
    db.prepare(
      'INSERT OR REPLACE INTO project_data (project_id, data_type, data) VALUES (?, ?, ?)'
    ).run(projectId, 'findings_json', JSON.stringify(findings));
  } catch (e) {
    console.error('[Findings seed] db write error:', e.message);
  }
}

function loadProject(projectId, user) {
  if (!projectId) return null;
  const proj = user.role === 'admin'
    ? db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId)
    : db.prepare('SELECT * FROM projects WHERE id = ? AND user_id = ?').get(projectId, user.id);
  return proj;
}

// ─── POST upload ──────────────────────────────────────────────────────────────
router.post('/projects/:projectId/deliverables', authMiddleware, upload.array('files', 20), async (req, res) => {
  if (req.user.role !== 'admin') return res.status(403).json({ error: 'Admin access required' });

  try {
    const { projectId } = req.params;
    const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId);
    if (!project) return res.status(404).json({ error: 'Project not found' });

    const files = req.files || [];
    if (files.length === 0) return res.status(400).json({ error: 'No files uploaded' });

    const kind = normaliseKind(req.body.kind);
    const notes = (req.body.notes || '').trim() || null;
    const submissionId = req.body.submission_id || null;

    // Sanity check: if this upload is tied to a submission, the project we're
    // uploading to had better belong to the same customer. Otherwise the files
    // land in someone else's portal and the intended recipient sees nothing.
    if (submissionId) {
      const sub = db.prepare('SELECT user_id, contact_email FROM drawing_submissions WHERE id = ? OR submission_id = ?').get(submissionId, submissionId);
      // A website enquiry belongs to the '__website_enquiries__' system user;
      // its customer is the portal account with the sender's email.
      const projOwner = db.prepare('SELECT email FROM users WHERE id = ?').get(project.user_id);
      const websiteCustomer = !!(sub && sub.contact_email && projOwner && projOwner.email
        && projOwner.email.toLowerCase() === String(sub.contact_email).trim().toLowerCase());
      if (sub && sub.user_id && sub.user_id !== project.user_id && !websiteCustomer) {
        return res.status(409).json({
          error: 'Recipient mismatch: this project belongs to a different customer than the submission. Re-link the submission and try again.',
          submission_user_id: sub.user_id,
          project_user_id: project.user_id,
        });
      }
    }

    // Mark previous latest of the same kind as superseded
    db.prepare(
      'UPDATE project_deliverables SET is_latest = 0 WHERE project_id = ? AND kind = ?'
    ).run(projectId, kind);

    // Compute next version per (project, kind)
    const lastVer = db.prepare(
      'SELECT MAX(version) AS v FROM project_deliverables WHERE project_id = ? AND kind = ?'
    ).get(projectId, kind);
    let nextVer = (lastVer && lastVer.v ? lastVer.v : 0) + 1;

    const inserted = [];
    const insertStmt = db.prepare(`
      INSERT INTO project_deliverables
        (id, project_id, submission_id, kind, filename, original_name, file_size, mime_type,
         version, notes, uploaded_by, is_latest)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
    `);
    const insertMany = db.transaction((arr) => {
      for (const row of arr) insertStmt.run(...row);
    });

    const rows = files.map((f) => {
      const id = uuidv4();
      inserted.push({
        id,
        project_id: projectId,
        kind,
        filename: f.filename,
        original_name: f.originalname,
        file_size: f.size,
        mime_type: f.mimetype,
        version: nextVer,
        notes,
        uploaded_by: req.user.email || req.user.id,
        is_latest: 1,
        created_at: new Date().toISOString(),
      });
      return [
        id, projectId, submissionId, kind, f.filename, f.originalname,
        f.size, f.mimetype || null, nextVer, notes, req.user.email || req.user.id,
      ];
    });

    insertMany(rows);

    // Wire the upload back into the project so the Builder Pack and the
    // Findings editor work for manually-sent docs (i.e. when the QS uploads
    // a hand-built BOQ.xlsx instead of generating one through the chat).
    // Scan the WHOLE batch — not just the last file — so a BOQ that was
    // uploaded alongside other docs (findings, drawings) still gets wired up.
    // Relying on inserted[last] silently dropped boq_filename whenever the
    // .xlsx wasn't the final file, which then hid the "Got a BOQ?" quote
    // starter from the customer even though the BOQ had been delivered.
    let boqCheck = null;
    try {
      const boqXlsx = await pickBoqFromBatch(inserted);
      if (boqXlsx) {
        db.prepare(
          'UPDATE projects SET boq_filename = ?, status = CASE WHEN status IN (?, ?) THEN ? ELSE status END, updated_at = CURRENT_TIMESTAMP WHERE id = ?'
        ).run(boqXlsx.filename, 'submitted', 'in_review', 'completed', projectId);
        // A new BOQ supersedes any saved Builder Pack working state edited
        // against an older delivery. States stamped with _boq_source die on
        // read once boq_filename changes, but LEGACY unstamped states (saved
        // before stamping existed) would shadow the reissued document forever
        // — that's the "reissued BOQ but the portal still shows the old lines"
        // report. Clear the state here unless it was saved against this very
        // file.
        try {
          const row = db.prepare('SELECT builder_pack_state FROM projects WHERE id = ?').get(projectId);
          let keep = false;
          if (row && row.builder_pack_state) {
            try {
              const st = JSON.parse(row.builder_pack_state);
              keep = !!(st && st._boq_source && st._boq_source === boqXlsx.filename);
            } catch (e) { /* corrupt state — clear it */ }
            if (!keep) {
              db.prepare('UPDATE projects SET builder_pack_state = NULL WHERE id = ?').run(projectId);
            }
          }
        } catch (stateErr) {
          console.error('[Deliverables] builder-pack state reset error:', stateErr);
        }
        // Verify the bill NOW, before the customer can open it: the lines the
        // parser reads must add up to the total the bill prints. A bill that
        // fails is locked (the customer sees "being checked") and the admin is
        // emailed the reason — the check result also comes back in this
        // response so the uploader sees it immediately.
        try {
          const fresh = db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId);
          boqCheck = await require('./boqVerify').ensureBoqVerified(fresh, { force: true });
        } catch (verifyErr) {
          console.error('[Deliverables] BOQ verification error:', verifyErr);
          boqCheck = { ok: false, status: 'unreadable', message: 'Verification crashed: ' + verifyErr.message };
        }
      }
      const findingsDoc = inserted.find((x) => x.kind === 'findings' && /\.docx?$/i.test(x.filename));
      if (findingsDoc) {
        db.prepare(
          'UPDATE projects SET findings_filename = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?'
        ).run(findingsDoc.filename, projectId);

        // Best-effort: extract the narrative from the .docx so the customer
        // can edit it on the Findings page. If parsing fails we still leave
        // the file in place and the editor will show "no findings stored".
        await seedFindingsFromDocx(projectId, path.join(outputsDir, findingsDoc.filename));
      }
    } catch (syncErr) {
      console.error('[Deliverables] sync to project error:', syncErr);
    }

    // Flip project status to delivered (don't downgrade if it's already there)
    db.prepare(`
      UPDATE projects
      SET status = CASE WHEN status IN ('completed', 'delivered') THEN 'delivered' ELSE 'delivered' END,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(projectId);

    // The documents have gone out, so the job in the queue is Delivered — set
    // here, automatically, rather than left for somebody to press Done later.
    // Matched by the submission this upload was tied to, else by the project
    // the documents landed in (the usual case when uploading from the
    // project page).
    try {
      const { markDelivered } = require('./jobTracker');
      const actor = req.user.email || req.user.id;
      let subRow = null;
      if (submissionId) {
        db.prepare('UPDATE drawing_submissions SET project_id = COALESCE(project_id, ?) WHERE submission_id = ? OR id = ?')
          .run(projectId, submissionId, submissionId);
        subRow = markDelivered(submissionId, actor, 'documents uploaded');
      }
      if (!subRow) {
        const linked = db.prepare('SELECT id FROM drawing_submissions WHERE project_id = ?').all(projectId);
        for (const l of linked) markDelivered(l.id, actor, 'documents uploaded');
      }
    } catch (trackErr) {
      console.error('[Deliverables] queue stage update error:', trackErr);
    }

    // Tell the customer their job has landed in the portal. Fire-and-forget —
    // a mail hiccup never fails the delivery itself. Skipped when the QS is
    // uploading into their own account (no point emailing yourself).
    try {
      const owner = db.prepare('SELECT id, email, full_name, force_password_change FROM users WHERE id = ?').get(project.user_id);
      if (owner && owner.email && owner.id !== req.user.id) {
        const KIND_WORDS = {
          boq: 'Bill of Quantities', findings: 'Findings Report', marked_drawing: 'Marked-up drawings',
          supplier_quote: 'Supplier quote', schedule: 'Build schedule', client_copy: 'Client copy',
        };
        const docNames = [...new Set(inserted.map((x) => KIND_WORDS[x.kind] || 'Documents'))];
        const docList = docNames.join(', ');
        const title = project.title || 'your project';
        // Every re-delivery of the same kind bumps the stored version, so
        // version > 1 on this batch means the job was UPDATED (a reissue),
        // not delivered for the first time — say so, and name the version.
        const ver = Math.max(1, ...inserted.map((x) => x.version || 1));
        const isUpdate = ver > 1;
        // An account the office made for them (a website enquiry, or added on
        // the Users page) has a password nobody knows until they choose one.
        // Their email carries a one-time sign-in link instead of a plain
        // "open your project" — it signs them in and asks for a password.
        let signIn = null;
        if (owner.force_password_change) {
          try {
            signIn = require('./routes').issueMagicLink(owner.id, 7 * 24 * 60 * 60 * 1000);
          } catch (e) { console.error('[Deliverables] sign-in link error:', e.message); }
        }
        const signInParas = signIn
          ? [
            'We\'ve set up your AI QS portal account for ' + owner.email + '. The button below signs you straight in and asks you to choose a password, so you can log in any time after.',
            'The link works once, for 7 days. After that, use "Forgot password" on the login page with this email address.',
          ]
          : [];
        // One line about their referral link, on a first delivery only. It is
        // in this email to the builder, never on the documents themselves.
        let referralParas = [];
        if (!isUpdate) {
          try {
            const referrals = require('./referrals');
            const link = referrals.linkFor(referrals.codeFor(owner.id));
            referralParas = ['Know another builder who needs a BoQ? Send them your link and their first one is free. You get free jobs when they buy: ' + link];
          } catch (e) { referralParas = []; }
        }
        require('./mailer').sendMail({
          platform: true,
          type: isUpdate ? 'deliverables_updated' : 'deliverables_ready',
          to: owner.email,
          subject: isUpdate
            ? 'Job updated — ' + title + ' (V' + ver + ') is in your portal'
            : 'Your job is ready — ' + title + ' is now in your portal',
          heading: isUpdate ? 'Your job has been updated' : 'Your documents are ready',
          paragraphs: isUpdate
            ? [
              '"' + title + '" has been revised and the updated documents (V' + ver + ') are now in your portal.',
              'Updated: ' + docList + '. The previous versions have been superseded — please work from the latest documents.',
              'Open the project to download the revised documents; your Builder Pack will pick up the new figures automatically.',
              ...signInParas,
            ]
            : [
              'Good news — "' + title + '" has been priced and delivered to your portal.',
              'Now available to download: ' + docList + '.',
              'Open the project to download your documents, build the client copy, or share the quote with your client.',
              ...signInParas,
              ...referralParas,
            ],
          ctaText: signIn ? 'Sign in & see your documents' : (isUpdate ? 'See what changed' : 'Open your project'),
          ctaUrl: signIn ? signIn.url : require('./mailer').BASE_URL + '/project/' + project.id,
        }).catch(() => {});
        // The same news to their iPhone, if they use the app. An extra to the
        // email, never instead of it; does nothing when push is not set up.
        require('./pushNotifications').sendToUser(owner.id, {
          title: isUpdate ? 'Your job has been updated' : 'Your job is ready',
          body: isUpdate
            ? title + ' (V' + ver + ') — revised documents are in your portal.'
            : title + ' — ' + docList + ' now in your portal.',
          path: '/project/' + project.id,
        }).catch(() => {});
      }
    } catch (mailErr) {
      console.error('[Deliverables] delivery email error:', mailErr.message);
    }

    res.json({ ok: true, deliverables: inserted, boq_check: boqCheck });
  } catch (err) {
    console.error('[Deliverables] upload error:', err);
    res.status(500).json({ error: 'Upload failed: ' + err.message });
  }
});

// ─── GET list ────────────────────────────────────────────────────────────────
router.get('/projects/:projectId/deliverables', authMiddleware, (req, res) => {
  try {
    const project = loadProject(req.params.projectId, req.user);
    if (!project) return res.status(404).json({ error: 'Project not found' });

    const rows = db.prepare(`
      SELECT * FROM project_deliverables
      WHERE project_id = ?
      ORDER BY created_at DESC
    `).all(req.params.projectId);

    const latest = rows.filter((r) => r.is_latest === 1);
    const history = rows.filter((r) => r.is_latest !== 1);
    res.json({ latest, history });
  } catch (err) {
    console.error('[Deliverables] list error:', err);
    res.status(500).json({ error: 'Failed to list deliverables' });
  }
});

// ─── PATCH (admin only) ───────────────────────────────────────────────────────
router.patch('/deliverables/:id', authMiddleware, (req, res) => {
  if (req.user.role !== 'admin') return res.status(403).json({ error: 'Admin access required' });
  try {
    const existing = db.prepare('SELECT * FROM project_deliverables WHERE id = ?').get(req.params.id);
    if (!existing) return res.status(404).json({ error: 'Deliverable not found' });

    const updates = [];
    const params = [];
    if (Object.prototype.hasOwnProperty.call(req.body, 'notes')) {
      updates.push('notes = ?');
      params.push(req.body.notes || null);
    }
    if (Object.prototype.hasOwnProperty.call(req.body, 'kind')) {
      updates.push('kind = ?');
      params.push(normaliseKind(req.body.kind));
    }
    if (updates.length === 0) return res.json({ ok: true, unchanged: true });
    params.push(req.params.id);
    db.prepare(`UPDATE project_deliverables SET ${updates.join(', ')} WHERE id = ?`).run(...params);
    const updated = db.prepare('SELECT * FROM project_deliverables WHERE id = ?').get(req.params.id);
    res.json({ ok: true, deliverable: updated });
  } catch (err) {
    console.error('[Deliverables] patch error:', err);
    res.status(500).json({ error: 'Update failed' });
  }
});

// ─── DELETE (admin only) ──────────────────────────────────────────────────────
router.delete('/deliverables/:id', authMiddleware, (req, res) => {
  if (req.user.role !== 'admin') return res.status(403).json({ error: 'Admin access required' });
  try {
    const row = db.prepare('SELECT * FROM project_deliverables WHERE id = ?').get(req.params.id);
    if (!row) return res.status(404).json({ error: 'Deliverable not found' });
    db.prepare('UPDATE project_deliverables SET is_latest = 0 WHERE id = ?').run(req.params.id);
    // Promote the previous version of the same kind back to latest if there is one
    const prev = db.prepare(`
      SELECT id FROM project_deliverables
      WHERE project_id = ? AND kind = ? AND id != ?
      ORDER BY version DESC, created_at DESC LIMIT 1
    `).get(row.project_id, row.kind, row.id);
    if (prev) {
      db.prepare('UPDATE project_deliverables SET is_latest = 1 WHERE id = ?').run(prev.id);
    }
    res.json({ ok: true });
  } catch (err) {
    console.error('[Deliverables] delete error:', err);
    res.status(500).json({ error: 'Delete failed' });
  }
});

module.exports = router;
// Reused by findingsRoutes as a lazy fallback: a project whose findings .docx
// arrived without the editable JSON gets seeded on first open of the editor.
module.exports.seedFindingsFromDocx = seedFindingsFromDocx;
