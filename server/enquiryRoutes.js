// ═══════════════════════════════════════════════════════════════════════════════
// WEBSITE ENQUIRIES — server/enquiryRoutes.js
//
//   POST /api/public/enquiries   (no sign-in; multipart form)
//
// The theaiqs.co.uk "Send your drawings" form posts here. It used to go to two
// Pipedream workflows; now the portal takes it end to end:
//   1. the drawings are kept on the server (submission-store/<sub id>),
//   2. the job lands in the Submissions inbox, marked "Website",
//   3. the office is emailed with the drawings attached and reply-to set to
//      the sender (enquiryMail.js), and the admin bell rings,
//   4. the sender is emailed a thank-you (replies go to the office).
//
// When the office presses "Create job" on it, the sender gets a portal
// account (or their existing one is used) and the job goes into it; uploading
// the priced documents then emails them that their job is ready, with a
// sign-in link if they have never set a password (deliverableRoutes.js).
//
// Fields: name*, email*, project_type*, message* (20+ characters), phone,
// company, site_address, files* (field name "files", up to MAX_FILES files of
// MAX_FILE_MB each), and "website" — a honeypot the real form keeps empty.
//
// Website senders have no portal account. The row belongs to the
// '__website_enquiries__' system user (drawing_submissions.user_id is NOT
// NULL), with the sender's details in its contact_* columns; it costs nobody a
// BOQ credit.
// ═══════════════════════════════════════════════════════════════════════════════

const express = require('express');
const { v4: uuidv4 } = require('uuid');
const db = require('./database');
const { rateLimit } = require('./publicRateLimit');
const { DEFAULT_STAGE, defaultDueAt } = require('./jobStages');
const { logEvent } = require('./jobTracker');
const submissions = require('./submissionRoutes');

const router = express.Router();

const WEBSITE_USER_ID = '__website_enquiries__';
const MIN_MESSAGE = 20;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// drawing_submissions.user_id has a foreign key to users, so the website's
// jobs need an owner row. role 'system' keeps it out of every customer list
// and every reminder email (those all pick role = 'client').
function ensureWebsiteUser() {
  try {
    const existing = db.prepare('SELECT id FROM users WHERE id = ?').get(WEBSITE_USER_ID);
    if (existing) return;
    db.prepare(
      "INSERT INTO users (id, email, password_hash, full_name, role, plan, monthly_quota) VALUES (?, ?, '', ?, 'system', 'starter', 0)"
    ).run(WEBSITE_USER_ID, WEBSITE_USER_ID + '@aiqs.internal', 'Website enquiry');
  } catch (e) {
    console.error('[Enquiries] could not create the website placeholder user:', e.message);
  }
}
ensureWebsiteUser();

function field(body, key, max) {
  return String((body && body[key]) || '').trim().slice(0, max);
}

// Ten submissions per address per ten minutes: plenty for a customer who
// retries, little use to a spammer.
const limiter = rateLimit({ windowMs: 10 * 60_000, max: 10 });

router.post('/public/enquiries', limiter, submissions.uploadFiles, async (req, res) => {
  // Temp files go when the response does, whichever way it goes; files moved
  // into the durable store are kept.
  res.on('finish', () => submissions.cleanupUploads(req));
  res.on('close', () => submissions.cleanupUploads(req));
  try {
    const files = req.files || [];

    // A bot that filled the hidden field gets a normal-looking answer and
    // nothing is kept.
    if (field(req.body, 'website', 200)) {
      return res.json({ success: true });
    }

    const name = field(req.body, 'name', 200);
    const email = field(req.body, 'email', 254);
    const phone = field(req.body, 'phone', 60);
    const company = field(req.body, 'company', 200);
    const projectType = field(req.body, 'project_type', 120);
    const siteAddress = field(req.body, 'site_address', 300);
    const message = field(req.body, 'message', 20000);
    // From a referral link (?ref=CODE), kept by the page for 60 days.
    const referralCode = require('./referrals').normaliseCode(field(req.body, 'ref', 40)) || null;

    if (!name || !email || !projectType) {
      return res.status(400).json({ error: 'Please fill in all required fields (Name, Email, Project Type).' });
    }
    if (!EMAIL_RE.test(email)) return res.status(400).json({ error: 'Please enter a valid email address.' });
    if (message.length < MIN_MESSAGE) {
      return res.status(400).json({ error: 'Please describe your project (at least ' + MIN_MESSAGE + ' characters).' });
    }
    if (!files.length) return res.status(400).json({ error: 'Please upload at least one drawing or document.' });

    ensureWebsiteUser();
    const submissionId = 'sub_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);

    // The server's copy is what the inbox downloads and the email attaches.
    // Without it there is nothing to fall back on, so say so plainly.
    try {
      await submissions.saveFilesLocally(files, submissionId);
    } catch (err) {
      console.error('[Enquiries] could not keep the files:', err.message);
      return res.status(500).json({
        error: 'Sorry — we could not save your drawings just now. Please try again, or email them to ' + submissions.OVERSIZE_EMAIL + '.',
      });
    }

    const rowId = uuidv4();
    const receivedAt = new Date().toISOString();
    db.prepare(`
      INSERT INTO drawing_submissions
        (id, user_id, submission_id, project_type, site_address, message, file_count, file_names,
         pipedream_status, contact_name, contact_email, contact_phone, contact_company,
         stage, source, received_at, due_at, referral_code)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, 'website', ?, ?, ?)
    `).run(
      rowId, WEBSITE_USER_ID, submissionId, projectType, siteAddress || null, message,
      files.length, JSON.stringify(files.map(f => f.originalname)),
      name, email, phone || null, company || null,
      DEFAULT_STAGE, receivedAt, defaultDueAt(receivedAt), referralCode
    );

    logEvent({
      submission_id: rowId,
      event_type: 'created',
      detail: `Sent from the website — ${files.length} file${files.length === 1 ? '' : 's'}`,
      actor: email,
    });

    try {
      require('./routes').notifyAdmin({
        type: 'new_enquiry',
        title: 'New website enquiry: ' + name,
        detail: projectType + ' — ' + files.length + ' file' + (files.length === 1 ? '' : 's'),
        icon: 'folder-plus',
      });
    } catch (e) { /* the bell is a nicety; the inbox row and email are what matter */ }

    const job = {
      rowId,
      submissionId,
      source: 'website',
      name, email, phone, company, projectType, siteAddress, message,
      // Who sent them, so the office knows the job is a free referral BoQ.
      referral: referralCode ? require('./referrals').quietly('enquiry email', () => require('./referrals').referralForJob({ code: referralCode, email })) : null,
    };
    submissions.emailOfficeInBackground(job, submissions.mailFiles(files), rowId);
    // "Thank you, we've got your drawings" to the sender.
    submissions.thankCustomerInBackground(job, submissions.mailFiles(files), rowId);

    res.json({ success: true, submission_id: submissionId });
  } catch (err) {
    console.error('[Enquiries] error:', err);
    res.status(500).json({
      error: 'Something went wrong — please try again or email your drawings to ' + submissions.OVERSIZE_EMAIL + '.',
    });
  }
});

module.exports = router;
module.exports.WEBSITE_USER_ID = WEBSITE_USER_ID;
