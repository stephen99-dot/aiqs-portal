// ═══════════════════════════════════════════════════════════════════════════════
// A2 — MAILER — server/mailer.js
//
// The ONE module that sends Office-in-a-Box email (quote sends, invoice sends,
// variation sends, acceptance notifications, payment reminders). Distinct from
// the platform emails in routes.js: these go out in the BUILDER's branding
// (user_branding logo + colours) with reply-to set to the builder, so to the
// client it reads as mail from their builder, not from AI QS.
//
// Env (matches the existing routes.js conventions, plus the documented names):
//   SMTP_HOST (default smtp.gmail.com), SMTP_PORT (default 465)
//   SMTP_USER | SMTP_EMAIL, SMTP_PASS | SMTP_PASSWORD
//   MAIL_FROM (default the SMTP user), PORTAL_URL (absolute links)
//
// THE RULE: a builder's email to their client goes out ONLY through the
// builder's own connected mailbox (emailConnection.js — Gmail, Outlook or any
// other mailbox by SMTP): their address in "From", replies to them, a copy in
// their Sent folder. It never goes out from the platform's address. With no
// mailbox connected — or when theirs fails — nothing is sent: sendMail()
// returns delivery 'manual' with reason NOT_CONNECTED or SEND_FAILED, and the
// UI says so and offers "copy the link and send it yourself" (WhatsApp, text,
// their own email) — which it offers in all cases anyway.
//
// Platform mail (platform: true) — from AI QS to the builder or the admin:
// reminders, alerts, receipts — uses the platform SMTP account (env above).
//
// Every send (sent / failed / manual) writes a mail_log row.
// ═══════════════════════════════════════════════════════════════════════════════

const nodemailer = require('nodemailer');
const path = require('path');
const fs = require('fs');
const { v4: uuidv4 } = require('uuid');
const db = require('./database');
const emailConnection = require('./emailConnection');

const DATA_DIR = fs.existsSync('/data') ? '/data' : path.join(__dirname, '..', 'data');
const brandingDir = path.join(DATA_DIR, 'branding');

const BASE_URL = process.env.PORTAL_URL || process.env.PORTAL_BASE_URL || 'https://aiqs-portal.onrender.com';

function smtpUser() { return process.env.SMTP_USER || process.env.SMTP_EMAIL || ''; }
function smtpPass() { return process.env.SMTP_PASS || process.env.SMTP_PASSWORD || ''; }

function isConfigured() {
  return !!(smtpUser() && smtpPass());
}

let transporter = null;
function getTransporter() {
  if (!transporter) {
    const port = parseInt(process.env.SMTP_PORT || '465', 10);
    transporter = nodemailer.createTransport({
      host: process.env.SMTP_HOST || 'smtp.gmail.com',
      port,
      secure: port === 465,
      auth: { user: smtpUser(), pass: smtpPass() },
    });
  }
  return transporter;
}

function getBranding(userId) {
  let row = db.prepare('SELECT * FROM user_branding WHERE user_id = ?').get(userId);
  if (!row) {
    row = {
      logo_filename: null, logo_mime: null,
      primary_colour: '#1B2A4A', accent_colour: '#F59E0B',
      company_name: null, company_address: null, footer_text: null,
    };
  }
  return row;
}

function getUser(userId) {
  return db.prepare('SELECT email, full_name, company FROM users WHERE id = ?').get(userId);
}

// The HTML/text rendering lives in mailTemplate.js (pure, testable). Two
// wardrobes on one template: builder branding by default, or the AI QS
// platform look when the caller passes platform: true (mail from the
// platform to the builder or admin — reminders, alerts, receipts).
const { renderHtml, renderText } = require('./mailTemplate');

function logMail({ userId, type, recipient, subject, status, error, via }) {
  try {
    db.prepare(
      'INSERT INTO mail_log (id, user_id, type, recipient, subject, status, error, sent_via) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(uuidv4(), userId || null, type || null, recipient || null, subject || null, status, error || null, via || null);
  } catch (e) {
    console.warn('[Mailer] mail_log insert failed:', e.message);
  }
}

function quoteName(name) {
  return '"' + String(name || 'AI QS').replace(/["\\\r\n]/g, '') + '"';
}

// The builder's connected mailbox stopped working: tell them once (the
// connection only flips to 'needs_reconnect' on the first failure).
function notifyReconnect(userId, conn, reason) {
  const user = getUser(userId);
  if (!user || !user.email) return;
  const label = (emailConnection.PROVIDERS[conn.provider] || {}).label || 'email';
  sendMail({
    userId,
    platform: true,
    type: 'email_connection_broken',
    to: user.email,
    subject: 'Reconnect your ' + label + ' to keep sending from ' + conn.email,
    heading: 'Your ' + label + ' connection needs reconnecting',
    paragraphs: [
      'AI QS could not send an email through ' + conn.email + (reason ? ' (' + reason + ')' : '') + ', so it was not sent.',
      'Until you reconnect, nothing is emailed to your clients for you — quotes, contracts, invoices and reminders only ever go out from your own address. You can still copy each link and send it yourself.',
      'Reconnecting takes a few seconds on the Branding page; then send it again.',
    ],
    ctaText: 'Reconnect your email',
    ctaUrl: BASE_URL + '/branding',
  }).catch(() => {});
}

// Send one email: the builder's, to their client (through their own mailbox
// only), or the platform's (platform: true) to a builder or the admin.
//   { userId, type, to, subject, heading, paragraphs, ctaText, ctaUrl,
//     attachments?: [{ filename, content }], replyTo?, platform? }
// Returns { ok, delivery: 'email' | 'manual', via?, from?, reason?, error? } — never throws.
//   via: 'google' | 'microsoft' | 'smtp' (the builder's own mailbox) | 'platform'
//   reason (not sent): NO_RECIPIENT | NOT_CONNECTED (builder mail, no mailbox
//   connected or it needs reconnecting) | SEND_FAILED | NOT_CONFIGURED (platform)
async function sendMail(opts) {
  const { userId, type, to, subject } = opts;
  const platform = !!opts.platform;
  const branding = getBranding(userId);
  const user = getUser(userId);
  const companyName = platform ? 'AI QS' : (branding.company_name || user?.company || user?.full_name || '');

  let conn = null;
  if (!platform) {
    try { conn = emailConnection.getActive(userId); } catch (e) { conn = null; }
  }

  const notSent = (reason) => {
    logMail({ userId, type, recipient: to, subject, status: 'manual', error: reason });
    return { ok: false, delivery: 'manual', reason };
  };
  if (!to) return notSent('NO_RECIPIENT');
  if (!platform && !conn) return notSent('NOT_CONNECTED');
  if (platform && !isConfigured()) return notSent('NOT_CONFIGURED');

  const attachments = [...(opts.attachments || [])];
  let hasLogo = false;
  // Platform mail wears the AI QS wordmark, never the recipient's own logo.
  if (!platform && branding.logo_filename) {
    const logoPath = path.join(brandingDir, branding.logo_filename);
    if (fs.existsSync(logoPath)) {
      attachments.push({ filename: branding.logo_filename, path: logoPath, cid: 'brandlogo' });
      hasLogo = true;
    }
  }

  const html = renderHtml({ ...opts, branding, companyName, hasLogo, platform });
  const text = renderText(opts);

  // The builder's own mailbox. Replies go to that mailbox naturally, so
  // reply-to is only set when the caller asks for one. If it fails, the email
  // is NOT sent another way — the builder is told to reconnect.
  if (!platform) {
    try {
      await emailConnection.sendViaConnection(conn, {
        // Name + address as an object: the composer quotes / encodes the name
        // itself (ampersands, accents, emoji in a company name).
        from: { name: String(companyName || user?.full_name || '').replace(/[\r\n]/g, ''), address: conn.email },
        to,
        replyTo: opts.replyTo || undefined,
        subject,
        html,
        text,
        attachments,
      });
      logMail({ userId, type, recipient: to, subject, status: 'sent', via: conn.provider });
      return { ok: true, delivery: 'email', via: conn.provider, from: conn.email };
    } catch (err) {
      const reason = String(err.message || err).slice(0, 300);
      console.error('[Mailer] connected mailbox send failed (' + type + ' -> ' + to + '):', reason);
      if (err.reconnect && emailConnection.markNeedsReconnect(userId, reason)) {
        notifyReconnect(userId, conn, reason);
      }
      logMail({ userId, type, recipient: to, subject, status: 'failed', error: reason, via: conn.provider });
      return { ok: false, delivery: 'manual', via: conn.provider, reason: err.reconnect ? 'NOT_CONNECTED' : 'SEND_FAILED', error: reason };
    }
  }

  // Platform mail: AI QS to a builder or the admin.
  const from = quoteName(companyName) + ' <' + (process.env.MAIL_FROM || smtpUser()) + '>';
  try {
    await getTransporter().sendMail({
      from,
      to,
      replyTo: opts.replyTo || undefined,
      subject,
      html,
      text,
      attachments,
    });
    logMail({ userId, type, recipient: to, subject, status: 'sent', via: 'platform' });
    return { ok: true, delivery: 'email', via: 'platform' };
  } catch (err) {
    console.error('[Mailer] send failed (' + type + ' -> ' + to + '):', err.message);
    logMail({ userId, type, recipient: to, subject, status: 'failed', error: String(err.message || err).slice(0, 500), via: 'platform' });
    return { ok: false, delivery: 'manual', reason: 'SEND_FAILED', error: err.message };
  }
}

// Can this builder email their clients? Only through their own connected
// mailbox — never the platform's address.
function canSend(userId) {
  try { return !!emailConnection.getActive(userId); } catch (e) { return false; }
}

module.exports = { sendMail, isConfigured, canSend, BASE_URL };
