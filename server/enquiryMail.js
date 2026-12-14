// ═══════════════════════════════════════════════════════════════════════════════
// NEW DRAWINGS EMAIL — server/enquiryMail.js
//
// Every job that arrives with drawings — from the theaiqs.co.uk "Send your
// drawings" form (enquiryRoutes.js) or the portal's Submit Drawings form
// (submissionRoutes.js) — is emailed to the office with the drawings attached,
// reply-to set to the customer, so answering the email answers the customer.
// It replaces the Pipedream workflows that used to send these emails.
//
// The job is also in the Submissions inbox, with the files kept on the
// server; the email's button opens it there.
//
// Size: Gmail refuses a message over 25 MB, and attachments grow by a third
// when encoded, so attachments are capped at ENQUIRY_ATTACH_LIMIT_MB (17 MB by
// default) in all. Files past the cap are listed in the email as "too big to
// attach" and stay downloadable from the inbox.
//
// Env:
//   ENQUIRY_EMAIL            where the emails go; comma-separate for several.
//                            Default: submissions@theaiqs.com.
//   ENQUIRY_ATTACH_LIMIT_MB  total attachment size per email. Default 17.
// ═══════════════════════════════════════════════════════════════════════════════

const fs = require('fs');
const path = require('path');

const MB = 1024 * 1024;

const DEFAULT_OFFICE_EMAIL = 'submissions@theaiqs.com';

function officeAddress() {
  return (process.env.ENQUIRY_EMAIL || '').trim() || DEFAULT_OFFICE_EMAIL;
}

function attachLimitBytes() {
  const mb = Number(process.env.ENQUIRY_ATTACH_LIMIT_MB);
  return (mb > 0 ? mb : 17) * MB;
}

// The name each uploaded file is stored under in submission-store/<id>/.
// Pure, so the inbox can find a stored file again from the names on the row:
// it must stay in step with how saveFilesLocally names them (submissionRoutes).
function safeName(name) {
  return String(name || 'file').replace(/[^a-zA-Z0-9._-]/g, '_');
}

function uniqueName(name, used) {
  if (!used.has(name)) { used.add(name); return name; }
  const ext = path.extname(name);
  const stem = name.slice(0, name.length - ext.length);
  for (let n = 2; ; n++) {
    const candidate = stem + '-' + n + ext;
    if (!used.has(candidate)) { used.add(candidate); return candidate; }
  }
}

function storedNames(originalNames) {
  const used = new Set();
  return (originalNames || []).map(n => uniqueName(safeName(n), used));
}

function fmtSize(bytes) {
  if (!(bytes >= 0)) return '';
  if (bytes < 1024) return bytes + ' B';
  if (bytes < MB) return (bytes / 1024).toFixed(0) + ' KB';
  return (bytes / MB).toFixed(1) + ' MB';
}

function fileSize(f) {
  if (f.size >= 0) return f.size;
  try { return fs.statSync(f.path).size; } catch (e) { return 0; }
}

// Attach files in the order they were sent until the next one would take the
// email over the limit; everything else is listed instead. A file that fits
// is still attached after a bigger one was skipped, so one huge ZIP does not
// cost the office every drawing behind it.
function splitAttachments(files, limit = attachLimitBytes()) {
  const attached = [];
  const tooBig = [];
  let total = 0;
  for (const f of files) {
    const size = fileSize(f);
    if (f.path && fs.existsSync(f.path) && total + size <= limit) {
      attached.push({ ...f, size });
      total += size;
    } else {
      tooBig.push({ ...f, size });
    }
  }
  return { attached, tooBig, total };
}

const SOURCE_LABEL = {
  website: 'the website (theaiqs.co.uk/send-drawings)',
  portal: 'the portal (Submit Drawings)',
};

// Email the office about one job. Never throws.
//   job: { rowId, submissionId, source, name, email, phone, company,
//          projectType, siteAddress, message, credits }
//   files: [{ name, path, size? }]
// Returns { ok, attached, tooBig, reason?, error? }.
async function emailOffice(job, files) {
  try {
    const mailer = require('./mailer');
    const { attached, tooBig } = splitAttachments(files || []);
    const who = job.name || job.email || 'a customer';
    const subject = 'New drawings: ' + (job.projectType || 'Enquiry') + ' — ' + who
      + (job.siteAddress ? ' — ' + job.siteAddress : '');

    const lines = [
      'New drawings from ' + who + (job.company ? ' (' + job.company + ')' : '')
        + ', sent through ' + (SOURCE_LABEL[job.source] || job.source || 'the portal') + '.',
      'Email: ' + (job.email || '—'),
    ];
    if (job.phone) lines.push('Phone: ' + job.phone);
    lines.push('Project type: ' + (job.projectType || '—'));
    if (job.siteAddress) lines.push('Site address: ' + job.siteAddress);
    if (job.credits != null) lines.push('BOQ credits left after this job: ' + job.credits);
    lines.push('Project details:\n' + (job.message || '—'));

    const fileLines = [];
    if (attached.length) {
      fileLines.push('Attached (' + attached.length + '):\n' + attached.map(f => '• ' + f.name + ' — ' + fmtSize(f.size)).join('\n'));
    }
    if (tooBig.length) {
      fileLines.push('Too big to attach (' + tooBig.length + ') — download from the Submissions inbox:\n'
        + tooBig.map(f => '• ' + f.name + ' — ' + fmtSize(f.size)).join('\n'));
    }
    if (!fileLines.length) fileLines.push('No files.');
    lines.push(...fileLines);
    lines.push('Reply to this email to answer ' + (job.name || 'the customer') + ' directly.');

    const result = await mailer.sendMail({
      platform: true,
      type: 'new_drawings',
      to: officeAddress(),
      replyTo: job.email || undefined,
      subject,
      heading: 'New drawings from ' + who,
      paragraphs: lines,
      preserveLines: true,
      ctaText: 'Open in the Submissions inbox',
      ctaUrl: mailer.BASE_URL + '/admin/submissions',
      attachments: attached.map(f => ({ filename: f.name, path: f.path })),
    });
    if (!result.ok) {
      return { ok: false, attached: 0, tooBig: files.length, reason: result.reason, error: result.error };
    }
    return { ok: true, attached: attached.length, tooBig: tooBig.length };
  } catch (err) {
    console.error('[NewDrawingsEmail] failed:', err.message);
    return { ok: false, attached: 0, tooBig: (files || []).length, reason: 'SEND_FAILED', error: err.message };
  }
}

// What goes in drawing_submissions.pipedream_status once the email has been
// tried. The column keeps its old name; diskUsage.js treats 'ok' — and only
// 'ok' — as "the drawings are safe somewhere else too", which is now true
// only when every file went out attached.
function deliveryStatus(result) {
  if (!result.ok) {
    const why = result.reason === 'NOT_CONFIGURED' ? 'email is not set up (SMTP)' : (result.error || result.reason || 'unknown error');
    return 'failed: email not sent — ' + String(why).slice(0, 200);
  }
  if (result.tooBig) return 'emailed: ' + result.tooBig + ' file(s) only on the server';
  return 'ok';
}

module.exports = {
  emailOffice,
  deliveryStatus,
  storedNames,
  safeName,
  uniqueName,
  splitAttachments,
  officeAddress,
  attachLimitBytes,
};
