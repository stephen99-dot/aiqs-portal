const express = require('express');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const multer = require('multer');
const nodemailer = require('nodemailer');
const { v4: uuidv4 } = require('uuid');
const path = require('path');
const fs = require('fs');
const db = require('./database');
const { generateToken, authMiddleware, adminMiddleware } = require('./auth');
const { logActivity } = require('./activityRoutes');
const { getBillingCycleStart } = require('./billingCycle');
const { getBoqBalance } = require('./boqCredits');
const { getMessageBalance } = require('./messageCredits');
const { UNLIMITED_PLAN, UNLIMITED_PLAN_MESSAGES, grantUnlimitedPlan } = require('./unlimitedPlan');
const { claimPendingCredits, absorbPendingCredits } = require('./pendingCredits');
const { grantSignupCredits } = require('./signupCredits');
const { rateLimit } = require('./publicRateLimit');
const { userCountryFields, validateCountryInput, publicCountryList, zaLibraryView, countryForUser } = require('./lib/countries');

const router = express.Router();

const ADMIN_EMAIL = 'hello@crmwizardai.com';
const PORTAL_BASE_URL = process.env.PORTAL_BASE_URL || 'https://aiqs-portal.onrender.com';

const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID;
const GOOGLE_CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET;
const GOOGLE_REDIRECT_URI = `${PORTAL_BASE_URL}/api/auth/google/callback`;

const PLANS = {
  starter:      { label: 'Starter (PAYG)', quota: 0,  boqQuota: 0,  price: 99  },
  professional: { label: 'Professional',   quota: 10, boqQuota: 10, price: 347 },
  premium:      { label: 'Premium',        quota: 20, boqQuota: 20, price: 447 },
  custom:       { label: 'Custom',         quota: 0,  boqQuota: 0,  price: 0   },
  // Unlimited BOQs (never deducted) + UNLIMITED_PLAN_MESSAGES messages granted
  // when the plan is applied. Quotas are 0 because nothing is metered monthly.
  [UNLIMITED_PLAN]: { label: 'Unlimited',  quota: 0,  boqQuota: 0,  price: 0, unlimitedBoqs: true, messageCredits: UNLIMITED_PLAN_MESSAGES },
};

// Ensure new columns exist (safe to run on every start)
try { db.exec('ALTER TABLE users ADD COLUMN monthly_boq_quota INTEGER DEFAULT 0'); } catch(e) {}
try { db.exec('ALTER TABLE users ADD COLUMN bonus_messages INTEGER DEFAULT 0'); } catch(e) {}
try { db.exec('ALTER TABLE users ADD COLUMN bonus_docs INTEGER DEFAULT 0'); } catch(e) {}
try { db.exec('ALTER TABLE users ADD COLUMN suspended INTEGER DEFAULT 0'); } catch(e) {}
try { db.exec('ALTER TABLE users ADD COLUMN suspended_reason TEXT'); } catch(e) {}
try { db.exec('ALTER TABLE users ADD COLUMN force_password_change INTEGER DEFAULT 0'); } catch(e) {}
try { db.exec('ALTER TABLE users ADD COLUMN google_id TEXT'); } catch(e) {}
try { db.exec('ALTER TABLE users ADD COLUMN avatar TEXT'); } catch(e) {}

// ── SMTP Email Setup (Google Workspace) ──────────────────────────────────────
const smtpTransporter = nodemailer.createTransport({
  host: process.env.SMTP_HOST || 'smtp.gmail.com',
  port: parseInt(process.env.SMTP_PORT || '465'),
  secure: true,
  auth: {
    user: process.env.SMTP_EMAIL || 'hello@crmwizardai.com',
    pass: process.env.SMTP_PASSWORD || '',
  },
});

async function sendEmail({ to, subject, html }) {
  if (!process.env.SMTP_PASSWORD) {
    console.log(`[Email] SMTP_PASSWORD not set, skipping email to ${to}`);
    return false;
  }
  try {
    await smtpTransporter.sendMail({
      from: `"AI QS" <${process.env.SMTP_EMAIL || 'hello@crmwizardai.com'}>`,
      to, subject, html,
    });
    console.log(`[Email] Sent to ${to}: ${subject}`);
    return true;
  } catch (err) {
    console.error(`[Email] Failed to send to ${to}:`, err.message);
    return false;
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
// NOTIFICATIONS SYSTEM
// ═══════════════════════════════════════════════════════════════════════════════

try {
  db.exec(`
    CREATE TABLE IF NOT EXISTS notifications (
      id TEXT PRIMARY KEY,
      type TEXT NOT NULL,
      title TEXT NOT NULL,
      detail TEXT,
      icon TEXT DEFAULT 'user',
      read INTEGER DEFAULT 0,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    )
  `);
  // Where the bell takes the admin when a notification is clicked (optional).
  try { db.exec('ALTER TABLE notifications ADD COLUMN link TEXT'); } catch (e) {}
  console.log('[Notifications] Table ready');
} catch (err) {
  console.error('[Notifications] Failed to create table:', err.message);
}

async function notifyAdmin({ type, title, detail, icon }) {
  try {
    const id = uuidv4();
    db.prepare('INSERT INTO notifications (id, type, title, detail, icon) VALUES (?, ?, ?, ?, ?)').run(id, type, title, detail || null, icon || 'user');
    console.log(`[Notification] Created: ${title}`);
  } catch (err) {
    console.error('[Notification] Failed to create:', err.message);
  }
}

async function sendAdminSignupEmail({ fullName, email, company, phone }) {
  const companyLine = company ? `<tr><td style="padding:6px 12px;color:#94A3B8;font-size:13px;">Company</td><td style="padding:6px 12px;font-size:14px;font-weight:600;color:#F1F5F9;">${company}</td></tr>` : '';
  const phoneLine = phone ? `<tr><td style="padding:6px 12px;color:#94A3B8;font-size:13px;">Phone</td><td style="padding:6px 12px;font-size:14px;font-weight:600;color:#F1F5F9;">${phone}</td></tr>` : '';
  await sendEmail({
    to: ADMIN_EMAIL,
    subject: `🆕 New Signup: ${fullName}`,
    html: `
      <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:520px;margin:0 auto;padding:32px 24px;background:#0F172A;border-radius:16px;">
        <div style="text-align:center;margin-bottom:28px;">
          <div style="font-size:28px;font-weight:800;color:#F1F5F9;">AI <span style="color:#F59E0B;">QS</span></div>
          <div style="font-size:10px;letter-spacing:3px;color:#64748B;text-transform:uppercase;margin-top:2px;">New Account Alert</div>
        </div>
        <div style="background:#1E293B;border:1px solid #334155;border-radius:12px;padding:20px;margin-bottom:20px;">
          <div style="font-size:16px;font-weight:700;color:#F59E0B;margin-bottom:16px;">📬 Someone just signed up</div>
          <table style="width:100%;border-collapse:collapse;">
            <tr><td style="padding:6px 12px;color:#94A3B8;font-size:13px;">Name</td><td style="padding:6px 12px;font-size:14px;font-weight:600;color:#F1F5F9;">${fullName}</td></tr>
            <tr><td style="padding:6px 12px;color:#94A3B8;font-size:13px;">Email</td><td style="padding:6px 12px;font-size:14px;font-weight:600;color:#F1F5F9;"><a href="mailto:${email}" style="color:#38BDF8;text-decoration:none;">${email}</a></td></tr>
            ${companyLine}${phoneLine}
            <tr><td style="padding:6px 12px;color:#94A3B8;font-size:13px;">Plan</td><td style="padding:6px 12px;font-size:14px;font-weight:600;color:#10B981;">Free Trial (2 projects)</td></tr>
            <tr><td style="padding:6px 12px;color:#94A3B8;font-size:13px;">Time</td><td style="padding:6px 12px;font-size:14px;color:#F1F5F9;">${new Date().toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}</td></tr>
          </table>
        </div>
        <div style="text-align:center;">
          <a href="https://aiqs-portal.onrender.com/admin" style="display:inline-block;padding:12px 28px;background:#F59E0B;color:#0F172A;font-size:14px;font-weight:700;text-decoration:none;border-radius:8px;">View in Admin Panel</a>
        </div>
        <p style="font-size:11px;color:#475569;text-align:center;margin-top:24px;">AI QS Portal — Automated Quantity Surveying</p>
      </div>
    `,
  });
}

// One row of the "how it works" list: a hosted PNG icon (rendered from the
// SVG source in public/email-icons — see scripts/build-email-icons.js; email
// clients cannot be trusted with SVG) beside a bold lead and a plain line.
function welcomeRow(portalUrl, icon, lead, text, last) {
  return `
            <tr>
              <td width="40" valign="top" style="padding-bottom:${last ? 0 : 18}px;">
                <img src="${portalUrl}/email-icons/${icon}.png" width="40" height="40" alt="" style="display:block;width:40px;height:40px;border:0;" />
              </td>
              <td valign="top" style="padding-bottom:${last ? 0 : 18}px;padding-left:14px;font-size:14px;line-height:1.55;color:#1E293B;">
                <strong style="color:#0F172A;">${lead}</strong><br/>${text}
              </td>
            </tr>`;
}

// The first email a new customer gets. It describes the service as it is:
// they submit drawings, our QS team prices the job, the documents come back
// to the portal, and they turn them into their own client-facing copy. It
// does not point them at the chat, which is not how documents are produced,
// and it does not promise credits the account has not been given.
async function sendClientWelcomeEmail({ fullName, email }) {
  const firstName = (fullName || 'there').split(' ')[0];
  const portalUrl = process.env.PORTAL_URL || 'https://aiqs-portal.onrender.com';
  const rows = [
    welcomeRow(portalUrl, 'upload', 'Submit your drawings',
      'Upload your plans, elevations and specification (PDF, ZIP, images or CAD) and describe the job.'),
    welcomeRow(portalUrl, 'priced', 'Our QS team prices it',
      'You get a priced Bill of Quantities and a Findings Report, typically within 24 hours.'),
    welcomeRow(portalUrl, 'portal', 'It lands in your portal',
      'Every document is on the project page, ready to download, with a record of what was delivered and when.'),
    welcomeRow(portalUrl, 'brand', 'Make it your own',
      'Open the Client Copy: adjust figures, add your margin and put your logo on it.'),
    welcomeRow(portalUrl, 'share', 'Send it to your client',
      'Share a quote from the same figures, and raise a variation when the scope changes.'),
    welcomeRow(portalUrl, 'rates', 'Keep your own rates',
      'Build a rate library under Settings so your pricing carries across jobs.', true),
  ].join('');
  await sendEmail({
    to: email,
    subject: 'Welcome to AI QS',
    html: `
      <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:520px;margin:0 auto;padding:32px 24px;">
        <div style="text-align:center;margin-bottom:32px;">
          <div style="font-size:28px;font-weight:800;color:#0F172A;">AI <span style="color:#F59E0B;">QS</span></div>
          <div style="font-size:10px;letter-spacing:3px;color:#94A3B8;text-transform:uppercase;margin-top:2px;">Quantity Surveying</div>
        </div>
        <h2 style="font-size:20px;color:#0F172A;margin:0 0 12px;">Welcome, ${firstName}</h2>
        <p style="font-size:15px;color:#475569;line-height:1.6;margin:0 0 20px;">Your AI QS account is ready. Here is how it works:</p>
        <div style="background:#F8FAFC;border:1px solid #E2E8F0;border-radius:10px;padding:20px 18px;margin:0 0 24px;">
          <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:collapse;">${rows}
          </table>
        </div>
        <div style="text-align:center;margin:28px 0;">
          <a href="${portalUrl}/submit-drawings" style="display:inline-block;padding:14px 36px;background:#F59E0B;color:#0F172A;font-size:15px;font-weight:700;text-decoration:none;border-radius:10px;">Submit your first drawings</a>
        </div>
        <p style="font-size:13px;color:#94A3B8;line-height:1.5;">Each BOQ uses one credit. Buy a single BOQ or a pack from your dashboard when you are ready to submit. If you have a question, reply to this email and a person will answer.</p>
        <hr style="border:none;border-top:1px solid #E2E8F0;margin:28px 0 16px;" />
        <p style="font-size:11px;color:#CBD5E1;text-align:center;">AI QS — Quantity Surveying<br/><a href="https://theaiqs.co.uk" style="color:#94A3B8;">theaiqs.co.uk</a></p>
      </div>
    `,
  });
}

// ═══════════════════════════════════════════════════════════════════════════════
// OFFICE IN A BOX — interest capture (paid add-on, coming soon)
// ═══════════════════════════════════════════════════════════════════════════════

try {
  db.exec(`
    CREATE TABLE IF NOT EXISTS office_interest (
      user_id TEXT PRIMARY KEY,
      full_name TEXT,
      email TEXT,
      company TEXT,
      status TEXT DEFAULT 'interested',
      source TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    )
  `);
  console.log('[OfficeInterest] Table ready');
} catch (err) {
  console.error('[OfficeInterest] Failed to create table:', err.message);
}

async function sendOfficeInterestEmail({ fullName, email, company, plan, source }) {
  const companyLine = company ? `<tr><td style="padding:6px 12px;color:#94A3B8;font-size:13px;">Company</td><td style="padding:6px 12px;font-size:14px;font-weight:600;color:#F1F5F9;">${company}</td></tr>` : '';
  const planLine = plan ? `<tr><td style="padding:6px 12px;color:#94A3B8;font-size:13px;">Current plan</td><td style="padding:6px 12px;font-size:14px;font-weight:600;color:#F1F5F9;">${plan}</td></tr>` : '';
  await sendEmail({
    to: ADMIN_EMAIL,
    subject: `💡 Office in a Box interest: ${fullName || email}`,
    html: `
      <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:520px;margin:0 auto;padding:32px 24px;background:#0F172A;border-radius:16px;">
        <div style="text-align:center;margin-bottom:28px;">
          <div style="font-size:28px;font-weight:800;color:#F1F5F9;">AI <span style="color:#F59E0B;">QS</span></div>
          <div style="font-size:10px;letter-spacing:3px;color:#64748B;text-transform:uppercase;margin-top:2px;">Office in a Box — Lead</div>
        </div>
        <div style="background:#1E293B;border:1px solid #334155;border-radius:12px;padding:20px;margin-bottom:20px;">
          <div style="font-size:16px;font-weight:700;color:#F59E0B;margin-bottom:16px;">💡 A logged-in client registered interest</div>
          <table style="width:100%;border-collapse:collapse;">
            <tr><td style="padding:6px 12px;color:#94A3B8;font-size:13px;">Name</td><td style="padding:6px 12px;font-size:14px;font-weight:600;color:#F1F5F9;">${fullName || '—'}</td></tr>
            <tr><td style="padding:6px 12px;color:#94A3B8;font-size:13px;">Email</td><td style="padding:6px 12px;font-size:14px;font-weight:600;color:#F1F5F9;"><a href="mailto:${email}" style="color:#38BDF8;text-decoration:none;">${email}</a></td></tr>
            ${companyLine}${planLine}
            <tr><td style="padding:6px 12px;color:#94A3B8;font-size:13px;">Add-on</td><td style="padding:6px 12px;font-size:14px;font-weight:600;color:#10B981;">Office in a Box — £50/month</td></tr>
            <tr><td style="padding:6px 12px;color:#94A3B8;font-size:13px;">Asked from</td><td style="padding:6px 12px;font-size:14px;color:#F1F5F9;">${source === 'popup' ? 'In-portal popup' : 'Coming soon page'}</td></tr>
            <tr><td style="padding:6px 12px;color:#94A3B8;font-size:13px;">Time</td><td style="padding:6px 12px;font-size:14px;color:#F1F5F9;">${new Date().toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}</td></tr>
          </table>
        </div>
        <div style="text-align:center;">
          <a href="mailto:${email}" style="display:inline-block;padding:12px 28px;background:#F59E0B;color:#0F172A;font-size:14px;font-weight:700;text-decoration:none;border-radius:8px;">Reply to ${(fullName || '').split(' ')[0] || 'them'}</a>
        </div>
        <p style="font-size:11px;color:#475569;text-align:center;margin-top:24px;">AI QS Portal — Automated Quantity Surveying</p>
      </div>
    `,
  });
}

// Has the logged-in user already responded? Drives whether the popup shows.
router.get('/office-in-a-box/interest', authMiddleware, (req, res) => {
  try {
    const row = db.prepare('SELECT status, created_at FROM office_interest WHERE user_id = ?').get(req.user.id);
    res.json({ responded: !!row, status: row ? row.status : null });
  } catch (err) {
    res.json({ responded: false, status: null });
  }
});

// Register interest (or "not now"). Idempotent — the team is only emailed the
// first time a user says they're interested, so repeated clicks don't spam.
router.post('/office-in-a-box/interest', authMiddleware, async (req, res) => {
  try {
    const status = req.body && req.body.status === 'not_now' ? 'not_now' : 'interested';
    const source = req.body && req.body.source === 'popup' ? 'popup' : 'page';
    const user = db.prepare('SELECT id, full_name, email, company, plan FROM users WHERE id = ?').get(req.user.id);
    if (!user) return res.status(404).json({ error: 'User not found' });

    const existing = db.prepare('SELECT status FROM office_interest WHERE user_id = ?').get(user.id);
    const alreadyInterested = existing && existing.status === 'interested';

    db.prepare(`
      INSERT INTO office_interest (user_id, full_name, email, company, status, source, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
      ON CONFLICT(user_id) DO UPDATE SET status = excluded.status, source = excluded.source, updated_at = CURRENT_TIMESTAMP
    `).run(user.id, user.full_name || null, user.email, user.company || null, status, source);

    if (status === 'interested' && !alreadyInterested) {
      notifyAdmin({
        type: 'office_interest',
        title: `Office in a Box interest: ${user.full_name || user.email}`,
        detail: [user.email, user.company].filter(Boolean).join(' · '),
        icon: 'sparkles',
      });
      logActivity({ event_type: 'office_interest', title: (user.full_name || user.email) + ' is interested in Office in a Box', detail: user.company || '', user_id: user.id, user_name: user.full_name, user_email: user.email });
      sendOfficeInterestEmail({ fullName: user.full_name, email: user.email, company: user.company, plan: user.plan, source });
    }
    res.json({ ok: true, status });
  } catch (err) {
    console.error('Office interest error:', err);
    res.status(500).json({ error: 'Failed to record interest' });
  }
});

// Verify the logged-in user's Office in a Box subscription straight from Stripe
// and switch on access (has_estimator) if they have an active or trialing one.
// This is the reliable path: it doesn't wait on the async webhook, so a buyer
// returning from checkout is activated immediately. Safe to call repeatedly.
router.post('/office/verify', authMiddleware, async (req, res) => {
  try {
    const STRIPE_SECRET = process.env.STRIPE_SECRET_KEY;
    if (!STRIPE_SECRET) return res.status(500).json({ error: 'Stripe not configured' });
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
    if (!user) return res.status(404).json({ error: 'User not found' });
    if (user.has_estimator) return res.json({ activated: true });

    const stripe = require('stripe')(STRIPE_SECRET);
    const officeIds = (process.env.STRIPE_OFFICE_PRICE_IDS || process.env.STRIPE_OFFICE_PRICE_ID || '')
      .split(',').map(s => s.trim()).filter(Boolean);
    const isOffice = (sub) => {
      const price = sub.items && sub.items.data && sub.items.data[0] && sub.items.data[0].price;
      if (!price) return false;
      // £100 legacy OiB, £199 Unlimited, £249 Bundle (2026-08 repricing).
      return officeIds.length ? officeIds.includes(price.id)
        : [10000, 19900, 24900].includes(price.unit_amount);
    };

    // A user may have more than one Stripe customer record under their email.
    const customers = await stripe.customers.list({ email: user.email, limit: 5 });
    for (const customer of customers.data) {
      const subs = await stripe.subscriptions.list({ customer: customer.id, status: 'all', limit: 20 });
      for (const sub of subs.data) {
        if (!['active', 'trialing', 'past_due'].includes(sub.status)) continue;
        if (!isOffice(sub)) continue;
        db.prepare('UPDATE users SET has_estimator = 1, office_subscription_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?')
          .run(sub.id, user.id);
        logActivity({ event_type: 'estimator_toggled', title: (user.full_name || user.email) + ' — Office in a Box activated (Stripe verify)', user_id: user.id, user_name: user.full_name, user_email: user.email });
        return res.json({ activated: true });
      }
    }
    res.json({ activated: false });
  } catch (err) {
    console.error('Office verify error:', err);
    res.status(500).json({ error: 'Could not verify subscription' });
  }
});

// ── File Upload Config ────────────────────────────────────────────────────────
const DATA_DIR = fs.existsSync('/data') ? '/data' : path.join(__dirname, '..', 'data');
const uploadsDir = path.join(DATA_DIR, 'uploads');
const outputsDir = path.join(DATA_DIR, 'outputs');
if (!fs.existsSync(uploadsDir)) fs.mkdirSync(uploadsDir, { recursive: true });

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, uploadsDir),
  filename: (req, file, cb) => { const ext = path.extname(file.originalname); cb(null, `${uuidv4()}${ext}`); }
});

const upload = multer({
  storage,
  limits: { fileSize: 50 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const allowed = ['.pdf', '.dwg', '.dxf', '.png', '.jpg', '.jpeg', '.xlsx', '.docx', '.zip'];
    const ext = path.extname(file.originalname).toLowerCase();
    if (allowed.includes(ext)) cb(null, true);
    else cb(new Error(`File type ${ext} not supported. Allowed: ${allowed.join(', ')}`));
  }
});

function getMonthlyUsage(userId, user) {
  const cycleStart = getBillingCycleStart(user);
  return db.prepare('SELECT COUNT(*) as count FROM projects WHERE user_id = ? AND created_at >= ?').get(userId, cycleStart).count;
}

function getUserPlanInfo(user) {
  const plan = user.plan || 'starter';
  const planDef = PLANS[plan] || PLANS.starter;
  const quota = user.monthly_quota > 0 ? user.monthly_quota : planDef.quota;
  const used = getMonthlyUsage(user.id, user);
  return {
    plan, planLabel: planDef.label, quota, used,
    remaining: quota > 0 ? Math.max(0, quota - used) : (plan === 'starter' ? null : 0),
    isPayg: plan === 'starter' && quota === 0,
    atLimit: quota > 0 && used >= quota,
  };
}

// ═══════════════════════════════════════════════════════════════════════════════
// DEFAULT RATE SEEDING
// ═══════════════════════════════════════════════════════════════════════════════

function seedDefaultRates(userId) {
  try {
    // 1. If admin has uploaded a system-default rate library, copy from that.
    const SYSTEM_DEFAULT_USER_ID = '__system_default__';
    const sysCount = db.prepare('SELECT COUNT(*) AS c FROM client_rate_library WHERE user_id = ? AND is_active = 1').get(SYSTEM_DEFAULT_USER_ID).c;
    if (sysCount > 0) {
      const sysRates = db.prepare('SELECT category, item_key, display_name, value, unit, client_note FROM client_rate_library WHERE user_id = ? AND is_active = 1').all(SYSTEM_DEFAULT_USER_ID);
      const insert = db.prepare(`INSERT OR IGNORE INTO client_rate_library (id, user_id, category, item_key, display_name, value, unit, confidence, client_note, is_active) VALUES (?, ?, ?, ?, ?, ?, ?, 0.80, ?, 1)`);
      const tx = db.transaction(() => {
        for (const r of sysRates) insert.run('rl_' + uuidv4().slice(0, 8), userId, r.category, r.item_key, r.display_name, r.value, r.unit, r.client_note);
      });
      tx();
      console.log(`[Rates] Seeded ${sysRates.length} rates from system defaults for user ${userId}`);
      return;
    }

    // 2. Fallback: built-in hardcoded defaults (used until admin uploads a sheet).
    const defaults = [
      { category: 'groundworks',       item_key: 'strip_foundations',    display_name: 'Strip Foundations 600x250mm',         value: 87,    unit: '£/m'    },
      { category: 'groundworks',       item_key: 'concrete_slab_100mm',  display_name: 'Concrete Slab 100mm Reinforced',      value: 50,    unit: '£/m2'   },
      { category: 'groundworks',       item_key: 'dpm',                  display_name: 'DPM 1200g',                           value: 10,    unit: '£/m2'   },
      { category: 'groundworks',       item_key: 'floor_insulation',     display_name: 'Floor Insulation 100mm Celotex',      value: 21,    unit: '£/m2'   },
      { category: 'masonry',           item_key: 'blockwork_below_dpc',  display_name: 'Blockwork Below DPC 440mm',           value: 63,    unit: '£/m2'   },
      { category: 'masonry',           item_key: 'blockwork_inner_leaf', display_name: 'Blockwork Inner Leaf 100mm',          value: 42,    unit: '£/m2'   },
      { category: 'masonry',           item_key: 'brick_outer_leaf',     display_name: 'Brick Outer Leaf Facing',             value: 63,    unit: '£/m2'   },
      { category: 'masonry',           item_key: 'cavity_insulation',    display_name: 'Cavity Insulation 100mm',             value: 14,    unit: '£/m2'   },
      { category: 'masonry',           item_key: 'cavity_wall_ties',     display_name: 'Cavity Wall Ties',                   value: 4,     unit: '£/m2'   },
      { category: 'masonry',           item_key: 'render_monocouche',    display_name: 'Render Monocouche',                  value: 85,    unit: '£/m2'   },
      { category: 'structural_steel',  item_key: 'structural_steel_saf', display_name: 'Structural Steel Supply Fab Install', value: 3500,  unit: '£/T'    },
      { category: 'masonry',           item_key: 'concrete_lintels',     display_name: 'Concrete Lintels',                   value: 35,    unit: '£/ea'   },
      { category: 'masonry',           item_key: 'steel_lintels',        display_name: 'Steel Lintels Catnic',               value: 75,    unit: '£/ea'   },
      { category: 'carpentry',         item_key: 'roof_structure',       display_name: 'Roof Structure Cut Timber',          value: 95,    unit: '£/m2'   },
      { category: 'roofing',           item_key: 'roof_covering_tiles',  display_name: 'Roof Covering Concrete Tiles',       value: 52,    unit: '£/m2'   },
      { category: 'roofing',           item_key: 'breathable_membrane',  display_name: 'Breathable Membrane',                value: 5,     unit: '£/m2'   },
      { category: 'roofing',           item_key: 'tile_battens',         display_name: 'Tile Battens',                       value: 7,     unit: '£/m2'   },
      { category: 'roofing',           item_key: 'lead_flashings',       display_name: 'Lead Flashings',                     value: 55,    unit: '£/m'    },
      { category: 'roofing',           item_key: 'fascia_soffit',        display_name: 'Fascia Soffit uPVC',                 value: 33,    unit: '£/m'    },
      { category: 'roofing',           item_key: 'guttering',            display_name: 'Guttering uPVC',                     value: 22,    unit: '£/m'    },
      { category: 'general',           item_key: 'upvc_windows',         display_name: 'UPVC Windows Standard',              value: 450,   unit: '£/ea'   },
      { category: 'general',           item_key: 'composite_door',       display_name: 'Composite External Door',            value: 1100,  unit: '£/ea'   },
      { category: 'carpentry',         item_key: 'bifold_doors',         display_name: 'Bi-fold Doors Per Leaf',             value: 650,   unit: '£/leaf' },
      { category: 'carpentry',         item_key: 'internal_doors',       display_name: 'Internal Doors Painted Softwood',    value: 330,   unit: '£/ea'   },
      { category: 'plastering',        item_key: 'plasterboard_skim',    display_name: 'Plasterboard and Skim',              value: 22,    unit: '£/m2'   },
      { category: 'plastering',        item_key: 'wall_tiling',          display_name: 'Wall Tiling Ceramic',                value: 55,    unit: '£/m2'   },
      { category: 'flooring',          item_key: 'floor_tiling',         display_name: 'Floor Tiling Porcelain',             value: 65,    unit: '£/m2'   },
      { category: 'decorating',        item_key: 'painting_emulsion',    display_name: 'Painting Emulsion 2 Coats',          value: 15,    unit: '£/m2'   },
      { category: 'decorating',        item_key: 'painting_gloss',       display_name: 'Painting Gloss Woodwork',            value: 12,    unit: '£/m'    },
      { category: 'flooring',          item_key: 'lvt_flooring',         display_name: 'LVT Flooring',                       value: 62,    unit: '£/m2'   },
      { category: 'flooring',          item_key: 'carpet',               display_name: 'Carpet Mid Range',                   value: 28,    unit: '£/m2'   },
      { category: 'flooring',          item_key: 'screed_50mm',          display_name: 'Screed 50mm',                        value: 22,    unit: '£/m2'   },
      { category: 'kitchen',           item_key: 'kitchen_fitout',       display_name: 'Kitchen Fit-out Mid Range',          value: 11000, unit: '£/ea'   },
      { category: 'bathroom',          item_key: 'bathroom_fitout',      display_name: 'Bathroom Fit-out Mid Range',         value: 6000,  unit: '£/ea'   },
      { category: 'electrical',        item_key: 'electrical_1st_fix',   display_name: 'First Fix Electrical',               value: 3500,  unit: '£/item' },
      { category: 'electrical',        item_key: 'electrical_2nd_fix',   display_name: 'Second Fix Electrical',              value: 1500,  unit: '£/item' },
      { category: 'plumbing',          item_key: 'plumbing_1st_fix',     display_name: 'First Fix Plumbing',                 value: 2800,  unit: '£/item' },
      { category: 'plumbing',          item_key: 'plumbing_2nd_fix',     display_name: 'Second Fix Plumbing',                value: 1400,  unit: '£/item' },
      { category: 'plumbing',          item_key: 'radiator',             display_name: 'Radiator Double Panel 600x1000',     value: 230,   unit: '£/ea'   },
      { category: 'preliminaries',     item_key: 'scaffolding',          display_name: 'Scaffolding',                        value: 20,    unit: '£/m2'   },
      { category: 'preliminaries',     item_key: 'skip_hire',            display_name: 'Skip Hire 8yd',                      value: 330,   unit: '£/ea'   },
      { category: 'preliminaries',     item_key: 'site_setup',           display_name: 'Site Setup Welfare Lump Sum',        value: 2000,  unit: '£'      },
      { category: 'preliminaries',     item_key: 'project_management',   display_name: 'Project Management Allowance',       value: 1500,  unit: '£'      },
    ];
    const insert = db.prepare(`INSERT OR IGNORE INTO client_rate_library (id, user_id, category, item_key, display_name, value, unit, confidence, is_active) VALUES (?, ?, ?, ?, ?, ?, ?, 0.75, 1)`);
    const tx = db.transaction(() => { for (const r of defaults) insert.run('rl_' + uuidv4().slice(0, 8), userId, r.category, r.item_key, r.display_name, r.value, r.unit); });
    tx();
    console.log(`[Rates] Seeded ${defaults.length} default rates for user ${userId}`);
  } catch (err) {
    console.error('[Rates] Seed error:', err.message);
  }
}

// A project created on the old New Project page: email the office with the
// drawings attached, as for every other job with drawings (enquiryMail.js).
// This used to start a Pipedream workflow. Never throws.
function emailOfficeAboutProject(project, user, files) {
  const enquiryMail = require('./enquiryMail');
  enquiryMail.emailOffice({
    source: 'portal',
    name: user.full_name,
    email: user.email,
    phone: user.phone || '',
    company: user.company || '',
    projectType: project.project_type,
    siteAddress: project.location || '',
    message: project.description || project.title,
  }, files.map(f => ({ name: f.original_name, path: path.join(uploadsDir, f.filename), size: f.file_size })))
    .then(r => { if (!r.ok) console.error('[Projects] office email not sent:', r.reason, r.error || ''); })
    .catch(() => {});
}

router.get('/files/download/:filename', (req, res) => {
  const filePath = path.join(uploadsDir, req.params.filename);
  if (!fs.existsSync(filePath)) return res.status(404).json({ error: 'File not found' });
  const ext = path.extname(req.params.filename).toLowerCase();
  const mimeTypes = {
    '.pdf': 'application/pdf', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
    '.dwg': 'application/octet-stream', '.dxf': 'application/octet-stream',
    '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    '.zip': 'application/zip',
  };
  res.setHeader('Content-Type', mimeTypes[ext] || 'application/octet-stream');
  res.sendFile(filePath);
});

// ═══════════════════════════════════════════════════════════════════════════════
// AUTH ROUTES
// ═══════════════════════════════════════════════════════════════════════════════

router.post('/auth/register', async (req, res) => {
  try {
    const { email, password, fullName, company, phone } = req.body;
    if (!email || !password || !fullName) return res.status(400).json({ error: 'Email, password and full name are required' });
    // Country is optional here (older clients don't send it) — anyone who
    // signs up without one is asked on their first visit.
    let countryInput = null;
    if (req.body.country) {
      countryInput = validateCountryInput(req.body);
      if (countryInput.error) return res.status(400).json({ error: countryInput.error });
    }
    if (password.length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters' });
    const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(email.toLowerCase());
    if (existing) return res.status(409).json({ error: 'An account with this email already exists' });

    const emailDomain = email.toLowerCase().split('@')[1];
    const freeProviders = ['gmail.com','googlemail.com','outlook.com','hotmail.com','hotmail.co.uk','live.com','live.co.uk','yahoo.com','yahoo.co.uk','icloud.com','me.com','aol.com','protonmail.com','proton.me','btinternet.com','sky.com','virginmedia.com','talktalk.net','mail.com','zoho.com','gmx.com'];
    if (!freeProviders.includes(emailDomain)) {
      const domainUser = db.prepare("SELECT id, full_name, email FROM users WHERE LOWER(email) LIKE ? LIMIT 1").get(`%@${emailDomain}`);
      if (domainUser) {
        notifyAdmin({ type: 'blocked_signup', title: `Blocked signup: ${fullName}`, detail: `${email.toLowerCase()} — domain already registered by ${domainUser.full_name} (${domainUser.email})`, icon: 'user-blocked' });
        return res.status(409).json({ error: 'An account already exists for your organisation. Please contact your colleague or reach out to us for access.' });
      }
    }

    const id = uuidv4();
    const passwordHash = await bcrypt.hash(password, 12);
    const role = email.toLowerCase() === ADMIN_EMAIL.toLowerCase() ? 'admin' : 'client';
    db.prepare("INSERT INTO users (id, email, password_hash, full_name, company, phone, role, plan, monthly_quota, monthly_boq_quota, free_credits, message_credits) VALUES (?, ?, ?, ?, ?, ?, ?, 'starter', 0, 0, 0, 0)").run(id, email.toLowerCase(), passwordHash, fullName, company || null, phone || null, role);
    if (countryInput) {
      db.prepare('UPDATE users SET country = ?, region = ?, country_name = ? WHERE id = ?').run(countryInput.country, countryInput.region, countryInput.countryName, id);
    }
    // The default rate sheet is UK £; a Rand account starts from the SA library.
    if (!countryInput || countryInput.country !== 'ZA') seedDefaultRates(id);
    // 150 message credits, plus 1 free BOQ credit unless they bought a pack first.
    grantSignupCredits({ id, email: email.toLowerCase(), role });
    // Came through someone's referral link: link the two before any pack
    // bought ahead of the account is claimed, so that purchase counts.
    if (req.body.referral_code) {
      try { require('./referrals').attach({ userId: id, code: req.body.referral_code, source: req.body.referral_source === 'app' ? 'app' : 'register' }); }
      catch (e) { console.warn('[signup] referral not attached:', e.message); }
    }

    // If they paid for a BOQ pack before creating their account, grant it now.
    claimPendingCredits({ id, email: email.toLowerCase(), full_name: fullName });
    // Someone who bought a MAX package on the website before creating the
    // account: the subscription is at Stripe under this email, so attach it
    // (best effort, in the background — the sign-up never waits on Stripe).
    try {
      const u0 = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
      require('./billingRoutes').attachByEmail(u0).catch((e) => console.warn('[signup] MAX attach skipped:', e.message));
    } catch (e) { /* best effort */ }
    const newUser = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
    const token = generateToken(newUser);
    const planInfo = getUserPlanInfo(newUser);

    logActivity({ event_type: 'signup', title: fullName + ' signed up', detail: company ? company + ' — ' + email.toLowerCase() : email.toLowerCase(), user_id: id, user_name: fullName, user_email: email.toLowerCase() });

    if (role !== 'admin') {
      notifyAdmin({ type: 'new_signup', title: `New signup: ${fullName}`, detail: [email.toLowerCase(), company, phone].filter(Boolean).join(' · '), icon: 'user-plus' });
      sendAdminSignupEmail({ fullName, email: email.toLowerCase(), company, phone });
      sendClientWelcomeEmail({ fullName, email: email.toLowerCase() }).catch(err => console.error('[Welcome email] Failed:', err.message));
    }

    res.status(201).json({ token, user: { id: newUser.id, email: newUser.email, fullName: newUser.full_name, company: newUser.company, phone: newUser.phone, role: newUser.role, plan: planInfo.plan, planLabel: planInfo.planLabel, quota: planInfo.quota, used: planInfo.used, remaining: planInfo.remaining, isPayg: planInfo.isPayg, atLimit: planInfo.atLimit, hasEstimator: !!newUser.has_estimator, hasPassword: !!newUser.password_hash, ...userCountryFields(newUser) } });
  } catch (err) {
    console.error('Register error:', err);
    res.status(500).json({ error: 'Registration failed' });
  }
});

// An authorized email (added on the admin Users page) signs in with its own
// credentials but resolves to the account owner's user row — everything after
// authentication behaves exactly as if the owner logged in.
function findDelegate(email) {
  try {
    return db.prepare('SELECT * FROM authorized_emails WHERE email = ?').get(email.toLowerCase());
  } catch (e) { return null; }
}

// Every rejected login is logged with WHY, so "people can't log in" can be
// answered from the logs instead of guessed at. The password is never logged.
// The generic message is kept for the two cases where a specific one would
// confirm whether an email has an account (unknown email, wrong password);
// the others are accounts that genuinely have no password to type, where
// "Invalid email or password" only sends people round in circles.
function rejectLogin(res, email, reason, message, code) {
  console.log(`[Login] rejected ${email}: ${reason}`);
  const body = { error: message || 'Invalid email or password' };
  if (code) body.code = code;
  return res.status(401).json(body);
}

router.post('/auth/login', async (req, res) => {
  try {
    const { email, password } = req.body;
    if (!email || !password) return res.status(400).json({ error: 'Email and password are required' });
    const normEmail = String(email).trim().toLowerCase();
    let user = db.prepare('SELECT * FROM users WHERE email = ?').get(normEmail);
    let delegate = null;
    if (!user) {
      // Not a primary account — check the authorized sign-in emails.
      delegate = findDelegate(normEmail);
      if (!delegate) return rejectLogin(res, normEmail, 'no_account');
      if (!delegate.password_hash) {
        return rejectLogin(res, normEmail, 'delegate_no_password',
          'This email hasn\'t set a password yet. Use "Forgot password?" below and we\'ll email you a new set-up link, or sign in with Google.', 'NO_PASSWORD');
      }
      const delegateValid = await bcrypt.compare(password, delegate.password_hash);
      if (!delegateValid) return rejectLogin(res, normEmail, 'delegate_wrong_password');
      user = db.prepare('SELECT * FROM users WHERE id = ?').get(delegate.user_id);
      if (!user) return rejectLogin(res, normEmail, 'delegate_owner_missing');
      db.prepare('UPDATE authorized_emails SET last_login_at = CURRENT_TIMESTAMP WHERE id = ?').run(delegate.id);
    } else {
      if (!user.password_hash) {
        // Google sign-ups are stored with an empty hash — no password exists
        // to compare against, so say so rather than "wrong password".
        if (user.google_id) {
          return rejectLogin(res, normEmail, 'google_only',
            'This account signs in with Google. Use the "Continue with Google" button above.', 'GOOGLE_ONLY');
        }
        return rejectLogin(res, normEmail, 'no_password',
          'This account doesn\'t have a password yet. Use "Forgot password?" below and we\'ll email you a sign-in link.', 'NO_PASSWORD');
      }
      const valid = await bcrypt.compare(password, user.password_hash);
      if (!valid) return rejectLogin(res, normEmail, 'wrong_password');
    }
    if (user.suspended) {
      console.log(`[Login] rejected ${normEmail}: suspended`);
      return res.status(403).json({ error: 'Your account has been suspended. Contact support for assistance.', suspended: true, reason: user.suspended_reason || null });
    }
    // Claim any BOQ credits paid for under this email but not matched to an
    // account at webhook time (e.g. paid via Payment Link with a different email).
    claimPendingCredits(user);
    const token = generateToken(user);
    const planInfo = getUserPlanInfo(user);
    if (delegate) {
      logActivity({ event_type: 'login', title: (delegate.full_name || delegate.email) + ' logged in to ' + (user.full_name || user.email) + "'s account", detail: 'Authorized email: ' + delegate.email, user_id: user.id, user_name: user.full_name, user_email: user.email });
    } else {
      logActivity({ event_type: 'login', title: (user.full_name || email) + ' logged in', user_id: user.id, user_name: user.full_name, user_email: user.email });
    }
    res.json({ token, user: { id: user.id, email: user.email, fullName: user.full_name, company: user.company, phone: user.phone, role: user.role, plan: planInfo.plan, planLabel: planInfo.planLabel, quota: planInfo.quota, used: planInfo.used, remaining: planInfo.remaining, isPayg: planInfo.isPayg, atLimit: planInfo.atLimit, forcePasswordChange: user.force_password_change === 1, hasEstimator: !!user.has_estimator, hasPassword: !!user.password_hash, ...userCountryFields(user) } });
  } catch (err) {
    console.error('Login error:', err);
    res.status(500).json({ error: 'Login failed' });
  }
});

// The "What's new in MAX" card, once per account per release (whatsNew.js).
function whatsNewDue(user) { try { return require('./whatsNew').dueFor(user); } catch (e) { return null; } }

router.get('/auth/me', authMiddleware, (req, res) => {
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  if (!user) return res.status(404).json({ error: 'User not found' });
  const planInfo = getUserPlanInfo(user);
  // MAX: whether this account can use it, and the small-job thresholds the
  // panel and the estimate page quote back to the builder.
  let maxEnabled = false; let maxLimits = null; let visualiserEnabled = false; let maxPlan = null;
  try {
    maxEnabled = require('./maxRollout').isEnabledFor(user);
    if (maxEnabled) { const l = require('./maxSettings').limits(); maxLimits = { noticeGbp: l.notice_gbp, limitGbp: l.limit_gbp }; }
    // The MAX package on the account (maxPlans.js): which plan, from where
    // (subscription, early access, admin), and whether the Visualiser is on.
    const e = require('./maxPlans').entitlements(user);
    visualiserEnabled = e.visualiser;
    maxPlan = { plan: e.plan, planName: e.plan_name, source: e.source, status: e.status, interval: e.interval, renewsAt: e.renews_at, cancelsAt: e.cancels_at, visualiserSource: e.visualiser_source, billedBy: e.billed_by };
  } catch (e) { maxEnabled = false; }
  // The BOQ balance, so an open tab notices credits the office adds (the
  // portal re-reads /auth/me in the background; AuthContext.js).
  let boqUnlimited = false; let boqBalance = null;
  try {
    const b = getBoqBalance(user.id);
    boqUnlimited = !!b.unlimited;
    boqBalance = b.unlimited ? null : b.total;
  } catch (e) { /* the balance is a nicety here */ }
  // Where the account stands with the affiliate programme, for the sidebar:
  // "Become an affiliate" before they apply, their dashboard once they have.
  let affiliate = null;
  if (user.role !== 'admin') {
    try {
      const r = require('./referrals');
      const a = r.affiliateRow(user.id);
      const status = a ? a.status : 'none';
      affiliate = { status, pct: r.commissionPct(user.id) };
      if (status === 'approved' || status === 'suspended') {
        const bal = r.balances(user.id);
        affiliate.earnedPence = bal.held + bal.payable + bal.paid;
      }
    } catch (e) { affiliate = null; }
  }
  res.json({ id: user.id, email: user.email, fullName: user.full_name, company: user.company, phone: user.phone, role: user.role, plan: planInfo.plan, planLabel: planInfo.planLabel, quota: planInfo.quota, used: planInfo.used, remaining: planInfo.remaining, isPayg: planInfo.isPayg, atLimit: planInfo.atLimit, hasEstimator: !!user.has_estimator || maxEnabled, hasPassword: !!user.password_hash, maxEnabled, maxLimits, visualiserEnabled, maxPlan, boqUnlimited, boqBalance, affiliate, whatsNew: whatsNewDue(user), ...userCountryFields(user) });
});

// Delete my own account. App Store Review Guideline 5.1.1(v) requires any
// app with sign-up to offer this in-app, and it is the right thing to have
// anyway. Password accounts confirm with the password; Google-only accounts
// (no password) type DELETE. Admin accounts are removed by another admin from
// Users, never from here. Uploaded drawings are unlinked from disk, the
// Stripe subscription (if any) is cancelled, then the same cascade the admin
// delete uses removes every row that references the user.
router.delete('/auth/me', authMiddleware, async (req, res) => {
  try {
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
    if (!user) return res.status(404).json({ error: 'User not found' });
    if (user.role === 'admin') return res.status(400).json({ error: 'Admin accounts cannot be deleted from here — ask another admin to remove it from Users.' });
    const { password, confirm } = req.body || {};
    if (user.password_hash) {
      const ok = typeof password === 'string' && password.length > 0 && await bcrypt.compare(password, user.password_hash);
      if (!ok) return res.status(400).json({ error: 'That password is not right.' });
    } else if (confirm !== 'DELETE') {
      return res.status(400).json({ error: 'Type DELETE to confirm.' });
    }

    // Stop billing before the row goes (best effort — never blocks the deletion).
    if (user.stripe_subscription_id && process.env.STRIPE_SECRET_KEY) {
      try { await require('stripe')(process.env.STRIPE_SECRET_KEY).subscriptions.cancel(user.stripe_subscription_id); }
      catch (e) { console.error('[account delete] Stripe cancel failed for', user.email, e.message); }
    }

    // Uploaded files for this user's projects.
    try {
      const rows = db.prepare('SELECT f.filename FROM files f JOIN projects p ON p.id = f.project_id WHERE p.user_id = ?').all(user.id);
      for (const row of rows) {
        const fp = path.join(uploadsDir, path.basename(String(row.filename || '')));
        try { if (row.filename && fs.existsSync(fp)) fs.unlinkSync(fp); } catch (e) { /* leave it; the DB rows still go */ }
      }
    } catch (e) { console.error('[account delete] file cleanup:', e.message); }

    // The documents delivered to them (BOQs, findings reports, marked-up
    // drawings) are theirs too — remove the files, not just the rows, so the
    // public "what is deleted" page is true.
    try {
      const rows = db.prepare('SELECT d.filename FROM project_deliverables d JOIN projects p ON p.id = d.project_id WHERE p.user_id = ?').all(user.id);
      for (const row of rows) {
        const fp = path.join(outputsDir, path.basename(String(row.filename || '')));
        try { if (row.filename && fs.existsSync(fp)) fs.unlinkSync(fp); } catch (e) { /* leave it; the DB rows still go */ }
      }
    } catch (e) { console.error('[account delete] deliverable cleanup:', e.message); }

    cascadeDeleteUser(user.id);
    logActivity({ event_type: 'user_deleted', title: (user.full_name || user.email) + ' deleted their account', detail: user.email, user_id: null, user_name: user.full_name, user_email: user.email });
    notifyAdmin({ type: 'account_deleted', title: 'Account deleted: ' + (user.full_name || user.email), detail: user.email, icon: 'user-blocked' }).catch(() => {});
    res.json({ success: true });
  } catch (err) {
    console.error('Delete own account error:', err);
    res.status(500).json({ error: 'Could not delete the account: ' + (err.message || err) });
  }
});

// The countries we price for, with their regions — drives the country picker.
router.get('/countries', (req, res) => {
  res.json({ countries: publicCountryList() });
});

// The rate library the signed-in user's jobs are priced from, in full detail.
// South Africa: the SA-RL library with every rate's build-up (gang, materials,
// sundries, plant), resource lists and R/m2 benchmarks, adjusted to the chosen
// region (?region=, else the account's). Elsewhere: the UK base library.
router.get('/rates/library', authMiddleware, (req, res) => {
  try {
    const c = countryForUser(req.user);
    if (c.code === 'ZA') return res.json(zaLibraryView(req.query.region || req.user.region));
    const { BASE_RATES } = require('./deterministicPricer');
    const rates = Object.entries(BASE_RATES).map(([key, r]) => ({
      code: key, description: r.description, unit: r.unit, sell: r.rate,
      labour: Math.round(r.rate * r.labour * 100) / 100, materials: Math.round(r.rate * r.materials * 100) / 100, plant: 0,
    }));
    res.json({
      country: c.code, currency: 'GBP', symbol: '£', ref: 'AI QS UK base library', region: null, regions: [],
      note: c.code === 'GB' ? 'UK average rates. A London / regional factor is applied from each job\'s address.'
        : c.code === 'IE' ? 'UK base rates in GBP. Irish jobs are converted to euro (x1.17) with a +10% Ireland factor at pricing.'
        : 'We do not hold a local library for ' + c.name + ' yet: these are UK benchmark rates in GBP.',
      sections: [{ name: 'All rates', rates }],
    });
  } catch (e) {
    console.error('[Rates] library error:', e.message);
    res.status(500).json({ error: 'Failed to load rate library' });
  }
});

// Self-service: set the country (and region) this account works in. Changes
// currency, VAT, rate library and the assistant's assumptions from the next
// quote on; documents already produced keep the currency they were priced in.
router.put('/auth/me/country', authMiddleware, (req, res) => {
  const v = validateCountryInput(req.body || {});
  if (v.error) return res.status(400).json({ error: v.error });
  db.prepare('UPDATE users SET country = ?, region = ?, country_name = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?')
    .run(v.country, v.region, v.countryName, req.user.id);
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  logActivity({ event_type: 'profile', title: (user.full_name || user.email) + ' set country: ' + (v.countryName || v.country) + (v.region ? ' (' + v.region + ')' : ''), user_id: user.id, user_name: user.full_name, user_email: user.email });
  res.json(userCountryFields(user));
});

router.put('/auth/change-password', authMiddleware, async (req, res) => {
  try {
    const { password } = req.body;
    if (!password || password.length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters' });
    const passwordHash = await bcrypt.hash(password, 12);
    db.prepare('UPDATE users SET password_hash = ?, force_password_change = 0, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(passwordHash, req.user.id);
    res.json({ success: true });
  } catch (err) {
    console.error('Change password error:', err);
    res.status(500).json({ error: 'Failed to change password' });
  }
});

// ── Magic links ──────────────────────────────────────────────────────────────
// One-shot sign-in tokens. The table has been created with two shapes over
// time (database.js keys it by token; the older routes.js shape by id), so
// the column every path relies on is guaranteed here and rows are always
// addressed by token, which is unique in both.
try { db.exec('ALTER TABLE magic_links ADD COLUMN id TEXT'); } catch (e) {}

function issueMagicLink(userId, ttlMs) {
  const token = crypto.randomBytes(32).toString('hex');
  const expiresAt = new Date(Date.now() + ttlMs).toISOString();
  db.exec('CREATE TABLE IF NOT EXISTS magic_links (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, token TEXT NOT NULL UNIQUE, expires_at TEXT NOT NULL, used INTEGER DEFAULT 0, created_at TEXT DEFAULT CURRENT_TIMESTAMP)');
  // Sweep dead rows; live links for other purposes (e.g. a "project ready"
  // link) are left alone.
  db.prepare('DELETE FROM magic_links WHERE used = 1 OR expires_at < ?').run(new Date().toISOString());
  db.prepare('INSERT INTO magic_links (id, user_id, token, expires_at) VALUES (?, ?, ?, ?)').run(uuidv4(), userId, token, expiresAt);
  const portalUrl = process.env.PORTAL_URL || PORTAL_BASE_URL;
  return { token, expiresAt, url: `${portalUrl}/magic?token=${token}` };
}

function magicLinkEmailHtml({ firstName, intro, buttonLabel, url, expiryText }) {
  return `
    <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:520px;margin:0 auto;padding:32px 24px;">
      <div style="text-align:center;margin-bottom:32px;">
        <div style="font-size:28px;font-weight:800;color:#0F172A;">AI <span style="color:#F59E0B;">QS</span></div>
        <div style="font-size:10px;letter-spacing:3px;color:#94A3B8;text-transform:uppercase;margin-top:2px;">Quantity Surveying</div>
      </div>
      <h2 style="font-size:20px;color:#0F172A;margin:0 0 12px;">Hi ${firstName},</h2>
      ${intro}
      <div style="text-align:center;margin:32px 0;">
        <a href="${url}" style="display:inline-block;padding:14px 36px;background:#F59E0B;color:#0F172A;font-size:15px;font-weight:700;text-decoration:none;border-radius:10px;">${buttonLabel}</a>
      </div>
      <p style="font-size:13px;color:#94A3B8;line-height:1.5;">${expiryText}</p>
      <hr style="border:none;border-top:1px solid #E2E8F0;margin:28px 0 16px;" />
      <p style="font-size:11px;color:#CBD5E1;text-align:center;">AI QS — Automated Quantity Surveying<br/><a href="https://theaiqs.co.uk" style="color:#94A3B8;">theaiqs.co.uk</a></p>
    </div>
  `;
}

// Self-service "Forgot password?". Always answers the same way whether or not
// the email is known, so it can't be used to check who has an account. A
// primary account gets a one-hour sign-in link (the magic page then asks
// them to set a new password); an authorized sign-in email gets a fresh
// set-your-password invite, since their password lives on their own row and
// a magic link would sign them into the owner's account without one.
const forgotPasswordLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 5 });
router.post('/auth/forgot-password', forgotPasswordLimiter, async (req, res) => {
  const generic = { success: true, message: 'If that email has an account, a sign-in link is on its way. Check your spam folder if it hasn\'t arrived in a few minutes.' };
  try {
    const email = String(req.body.email || '').trim().toLowerCase();
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'Enter the email address you signed up with' });

    const user = db.prepare('SELECT id, email, full_name, google_id, password_hash, suspended FROM users WHERE email = ?').get(email);
    if (user) {
      if (user.suspended) {
        console.log(`[ForgotPassword] ${email}: account suspended — no link sent`);
        return res.json(generic);
      }
      const link = issueMagicLink(user.id, 60 * 60 * 1000);
      const firstName = (user.full_name || 'there').split(' ')[0];
      const googleNote = (user.google_id && !user.password_hash)
        ? '<p style="font-size:15px;color:#475569;line-height:1.6;margin:0 0 8px;">This account was created with Google sign-in, so it never had a password. You can keep using <strong>Continue with Google</strong> on the login page, or use the link below to set a password as well.</p>'
        : '';
      const sent = await sendEmail({
        to: user.email,
        subject: 'Reset your AI QS Portal password',
        html: magicLinkEmailHtml({
          firstName,
          intro: googleNote + '<p style="font-size:15px;color:#475569;line-height:1.6;margin:0 0 24px;">Click the button below to sign in without a password. Once you\'re in, you\'ll be asked to set a new one.</p>',
          buttonLabel: 'Sign In & Set a New Password',
          url: link.url,
          expiryText: 'This link expires in 1 hour and can only be used once. If you didn\'t ask for it, you can ignore this email — your account is unchanged.',
        }),
      });
      if (sent) console.log(`[ForgotPassword] ${email}: sign-in link emailed`);
      else console.log(`[ForgotPassword] ${email}: email not sent — link: ${link.url}`);
      return res.json(generic);
    }

    const delegate = findDelegate(email);
    if (delegate) {
      const owner = db.prepare('SELECT id, email, full_name, company FROM users WHERE id = ?').get(delegate.user_id);
      if (!owner) {
        console.log(`[ForgotPassword] ${email}: authorized email with no owner account — no link sent`);
        return res.json(generic);
      }
      const inviteToken = crypto.randomBytes(32).toString('hex');
      const inviteExpires = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
      db.prepare('UPDATE authorized_emails SET invite_token = ?, invite_expires_at = ? WHERE id = ?').run(inviteToken, inviteExpires, delegate.id);
      const portalUrl = process.env.PORTAL_URL || PORTAL_BASE_URL;
      const inviteUrl = `${portalUrl}/team-invite?token=${inviteToken}`;
      const firstName = (delegate.full_name || 'there').split(' ')[0];
      const ownerLabel = owner.company || owner.full_name || owner.email;
      const sent = await sendEmail({
        to: delegate.email,
        subject: 'Reset your AI QS Portal password',
        html: magicLinkEmailHtml({
          firstName,
          intro: `<p style="font-size:15px;color:#475569;line-height:1.6;margin:0 0 24px;">Your email (${delegate.email}) has access to <strong>${ownerLabel}</strong>'s account on the AI QS Portal. Click the button below to choose a new password — you'll be signed straight in afterwards.</p>`,
          buttonLabel: 'Set a New Password',
          url: inviteUrl,
          expiryText: 'This link expires in 24 hours. If you didn\'t ask for it, you can ignore this email — your access is unchanged.',
        }),
      });
      if (sent) console.log(`[ForgotPassword] ${email}: set-password link emailed (authorized email on ${owner.email})`);
      else console.log(`[ForgotPassword] ${email}: email not sent — link: ${inviteUrl}`);
      return res.json(generic);
    }

    console.log(`[ForgotPassword] ${email}: no account with that email — nothing sent`);
    return res.json(generic);
  } catch (err) {
    console.error('Forgot password error:', err);
    res.status(500).json({ error: 'Could not send a sign-in link right now. Please try again in a minute.' });
  }
});

router.get('/auth/magic', (req, res) => {
  try {
    const { token } = req.query;
    if (!token) return res.status(400).json({ error: 'Token is required' });
    try { db.prepare('SELECT 1 FROM magic_links LIMIT 1').get(); } catch (e) { return res.status(400).json({ error: 'Invalid or expired magic link' }); }
    const link = db.prepare('SELECT * FROM magic_links WHERE token = ? AND used = 0').get(token);
    if (!link) return res.status(400).json({ error: 'Invalid or expired magic link' });
    const now = new Date().toISOString();
    if (now > link.expires_at) return res.status(400).json({ error: 'Magic link has expired' });
    db.prepare('UPDATE magic_links SET used = 1 WHERE token = ?').run(token);
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(link.user_id);
    if (!user) return res.status(404).json({ error: 'User not found' });
    if (user.suspended) return res.status(403).json({ error: 'Your account has been suspended. Contact support for assistance.', suspended: true, reason: user.suspended_reason || null });
    claimPendingCredits(user);
    const authToken = generateToken(user);
    const planInfo = getUserPlanInfo(user);
    logActivity({ event_type: 'login', title: (user.full_name || user.email) + ' logged in via magic link', user_id: user.id, user_name: user.full_name, user_email: user.email });
    res.json({ token: authToken, user: { id: user.id, email: user.email, fullName: user.full_name, company: user.company, phone: user.phone, role: user.role, plan: planInfo.plan, planLabel: planInfo.planLabel, quota: planInfo.quota, used: planInfo.used, remaining: planInfo.remaining, isPayg: planInfo.isPayg, atLimit: planInfo.atLimit, hasEstimator: !!user.has_estimator, hasPassword: !!user.password_hash, ...userCountryFields(user) } });
  } catch (err) {
    console.error('Magic link login error:', err);
    res.status(500).json({ error: 'Failed to process magic link' });
  }
});

// ── Authorized email invites — a colleague invited from the admin Users page
// opens /team-invite?token=..., sets their own password, and is signed straight
// in to the account they've been given access to. ──────────────────────────────

router.get('/auth/team-invite', (req, res) => {
  try {
    const { token } = req.query;
    if (!token) return res.status(400).json({ error: 'Token is required' });
    const delegate = db.prepare('SELECT * FROM authorized_emails WHERE invite_token = ?').get(token);
    if (!delegate) return res.status(400).json({ error: 'Invalid or expired invite link' });
    if (delegate.invite_expires_at && new Date().toISOString() > delegate.invite_expires_at) {
      return res.status(400).json({ error: 'This invite link has expired — ask for a new one' });
    }
    const owner = db.prepare('SELECT full_name, company, email FROM users WHERE id = ?').get(delegate.user_id);
    if (!owner) return res.status(400).json({ error: 'Invalid or expired invite link' });
    res.json({ email: delegate.email, fullName: delegate.full_name, ownerName: owner.full_name, ownerCompany: owner.company });
  } catch (err) {
    console.error('Team invite lookup error:', err);
    res.status(500).json({ error: 'Failed to load invite' });
  }
});

router.post('/auth/team-invite', async (req, res) => {
  try {
    const { token, password } = req.body;
    if (!token) return res.status(400).json({ error: 'Token is required' });
    if (!password || password.length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters' });
    const delegate = db.prepare('SELECT * FROM authorized_emails WHERE invite_token = ?').get(token);
    if (!delegate) return res.status(400).json({ error: 'Invalid or expired invite link' });
    if (delegate.invite_expires_at && new Date().toISOString() > delegate.invite_expires_at) {
      return res.status(400).json({ error: 'This invite link has expired — ask for a new one' });
    }
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(delegate.user_id);
    if (!user) return res.status(400).json({ error: 'Invalid or expired invite link' });
    if (user.suspended) return res.status(403).json({ error: 'This account has been suspended. Contact support for assistance.', suspended: true });

    const passwordHash = await bcrypt.hash(password, 12);
    db.prepare('UPDATE authorized_emails SET password_hash = ?, invite_token = NULL, invite_expires_at = NULL, last_login_at = CURRENT_TIMESTAMP WHERE id = ?')
      .run(passwordHash, delegate.id);

    claimPendingCredits(user);
    const authToken = generateToken(user);
    const planInfo = getUserPlanInfo(user);
    logActivity({ event_type: 'login', title: (delegate.full_name || delegate.email) + ' accepted team access to ' + (user.full_name || user.email) + "'s account", detail: 'Authorized email: ' + delegate.email, user_id: user.id, user_name: user.full_name, user_email: user.email });
    res.json({ token: authToken, user: { id: user.id, email: user.email, fullName: user.full_name, company: user.company, phone: user.phone, role: user.role, plan: planInfo.plan, planLabel: planInfo.planLabel, quota: planInfo.quota, used: planInfo.used, remaining: planInfo.remaining, isPayg: planInfo.isPayg, atLimit: planInfo.atLimit, hasEstimator: !!user.has_estimator, hasPassword: !!user.password_hash, ...userCountryFields(user) } });
  } catch (err) {
    console.error('Team invite accept error:', err);
    res.status(500).json({ error: 'Failed to accept invite' });
  }
});

// ═══════════════════════════════════════════════════════════════════════════════
// GOOGLE OAUTH
// ═══════════════════════════════════════════════════════════════════════════════

// Step 1: Redirect to Google
router.get('/auth/google', (req, res) => {
  if (!GOOGLE_CLIENT_ID) return res.status(500).json({ error: 'Google OAuth not configured' });
  const params = new URLSearchParams({
    client_id: GOOGLE_CLIENT_ID,
    redirect_uri: GOOGLE_REDIRECT_URI,
    response_type: 'code',
    scope: 'openid email profile',
    access_type: 'online',
    prompt: 'select_account',
  });
  res.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${params}`);
});

// Step 2: Google redirects back here with a code
router.get('/auth/google/callback', async (req, res) => {
  try {
    const { code, error } = req.query;
    if (error || !code) return res.redirect(`/login?error=google_denied`);

    // Exchange code for tokens
    const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: GOOGLE_CLIENT_ID,
        client_secret: GOOGLE_CLIENT_SECRET,
        redirect_uri: GOOGLE_REDIRECT_URI,
        grant_type: 'authorization_code',
      }),
    });

    const tokenData = await tokenRes.json();
    if (!tokenData.access_token) return res.redirect(`/login?error=google_token_failed`);

    // Get user info from Google
    const profileRes = await fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
      headers: { Authorization: `Bearer ${tokenData.access_token}` },
    });
    const profile = await profileRes.json();
    if (!profile.email) return res.redirect(`/login?error=google_no_email`);

    const email = profile.email.toLowerCase();
    const fullName = profile.name || email.split('@')[0];
    const googleId = profile.id;
    const avatar = profile.picture || null;

    // Find or create user
    let user = db.prepare('SELECT * FROM users WHERE email = ?').get(email);

    // Authorized sign-in email? Google has verified they own the address, so
    // send them into the account they're authorized on instead of creating a
    // fresh empty one.
    if (!user) {
      const delegate = findDelegate(email);
      if (delegate) {
        user = db.prepare('SELECT * FROM users WHERE id = ?').get(delegate.user_id);
        if (user) {
          if (user.suspended) return res.redirect(`/login?error=account_suspended`);
          db.prepare('UPDATE authorized_emails SET last_login_at = CURRENT_TIMESTAMP WHERE id = ?').run(delegate.id);
          logActivity({ event_type: 'login', title: (delegate.full_name || delegate.email) + ' logged in to ' + (user.full_name || user.email) + "'s account via Google", detail: 'Authorized email: ' + delegate.email, user_id: user.id, user_name: user.full_name, user_email: user.email });
          claimPendingCredits(user);
          const delegateToken = generateToken(user);
          return res.redirect(`/auth/google/success?token=${delegateToken}`);
        }
      }
    }

    if (!user) {
      // New user — create account
      const id = uuidv4();
      const role = email === ADMIN_EMAIL.toLowerCase() ? 'admin' : 'client';
      db.prepare("INSERT INTO users (id, email, password_hash, full_name, google_id, avatar, role, plan, monthly_quota, monthly_boq_quota, free_credits, message_credits) VALUES (?, ?, '', ?, ?, ?, ?, 'starter', 0, 0, 0, 0)")
        .run(id, email, fullName, googleId, avatar, role);
      seedDefaultRates(id);
      grantSignupCredits({ id, email, role });
      user = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
      // A MAX package bought on the website under this email switches on now,
      // as it does for an email sign-up.
      require('./billingRoutes').attachByEmail(user).catch((e) => console.warn('[signup] MAX attach skipped:', e.message));

      logActivity({ event_type: 'signup', title: fullName + ' signed up via Google', detail: email, user_id: id, user_name: fullName, user_email: email });
      if (role !== 'admin') {
        notifyAdmin({ type: 'new_signup', title: `New signup (Google): ${fullName}`, detail: email, icon: 'user-plus' });
        sendAdminSignupEmail({ fullName, email, company: null, phone: null });
        sendClientWelcomeEmail({ fullName, email }).catch(err => console.error('[Welcome email] Failed:', err.message));
      }
    } else {
      // Existing user — update google_id and avatar if not set
      db.prepare('UPDATE users SET google_id = COALESCE(google_id, ?), avatar = COALESCE(avatar, ?), updated_at = CURRENT_TIMESTAMP WHERE id = ?')
        .run(googleId, avatar, user.id);
      logActivity({ event_type: 'login', title: fullName + ' logged in via Google', user_id: user.id, user_name: user.full_name, user_email: user.email });
    }

    if (user.suspended) return res.redirect(`/login?error=account_suspended`);

    claimPendingCredits(user);
    const authToken = generateToken(user);
    // Redirect to frontend with token in query param — frontend will store it
    res.redirect(`/auth/google/success?token=${authToken}`);
  } catch (err) {
    console.error('Google OAuth callback error:', err);
    res.redirect(`/login?error=google_failed`);
  }
});

// ═══════════════════════════════════════════════════════════════════════════════
// NOTIFICATIONS API
// ═══════════════════════════════════════════════════════════════════════════════

router.get('/notifications', authMiddleware, adminMiddleware, (req, res) => {
  try {
    const notifications = db.prepare('SELECT * FROM notifications ORDER BY created_at DESC LIMIT 50').all();
    const unreadCount = db.prepare('SELECT COUNT(*) as count FROM notifications WHERE read = 0').get().count;
    res.json({ notifications, unreadCount });
  } catch (err) {
    console.error('Get notifications error:', err);
    res.json({ notifications: [], unreadCount: 0 });
  }
});

router.put('/notifications/:id/read', authMiddleware, adminMiddleware, (req, res) => {
  try {
    db.prepare('UPDATE notifications SET read = 1 WHERE id = ?').run(req.params.id);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: 'Failed to mark as read' });
  }
});

router.put('/notifications/read-all', authMiddleware, adminMiddleware, (req, res) => {
  try {
    db.prepare('UPDATE notifications SET read = 1 WHERE read = 0').run();
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: 'Failed to mark all as read' });
  }
});

// ═══════════════════════════════════════════════════════════════════════════════
// ACTIVITY FEED
// ═══════════════════════════════════════════════════════════════════════════════

router.get('/admin/activity', authMiddleware, adminMiddleware, (req, res) => {
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS activity_log (
        id TEXT PRIMARY KEY,
        event_type TEXT NOT NULL,
        title TEXT NOT NULL,
        detail TEXT,
        user_id TEXT,
        user_name TEXT,
        user_email TEXT,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP
      )
    `);

    const limit = Math.min(parseInt(req.query.limit) || 50, 200);
    const offset = parseInt(req.query.offset) || 0;
    const filter = req.query.filter || 'all';

    const events = filter !== 'all'
      ? db.prepare('SELECT * FROM activity_log WHERE event_type = ? ORDER BY created_at DESC LIMIT ? OFFSET ?').all(filter, limit, offset)
      : db.prepare('SELECT * FROM activity_log ORDER BY created_at DESC LIMIT ? OFFSET ?').all(limit, offset);

    const total = filter !== 'all'
      ? db.prepare('SELECT COUNT(*) as c FROM activity_log WHERE event_type = ?').get(filter).c
      : db.prepare('SELECT COUNT(*) as c FROM activity_log').get().c;

    const now = new Date();
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString();
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1).toISOString();

    const summary = {
      total_users:         db.prepare("SELECT COUNT(*) as c FROM users WHERE role = 'client'").get().c,
      signups_this_month:  db.prepare("SELECT COUNT(*) as c FROM users WHERE role = 'client' AND created_at >= ?").get(monthStart).c,
      logins_today:        (() => { try { return db.prepare("SELECT COUNT(*) as c FROM activity_log WHERE event_type = 'login' AND created_at >= ?").get(todayStart).c; } catch(e) { return 0; } })(),
      projects_this_month: db.prepare('SELECT COUNT(*) as c FROM projects WHERE created_at >= ?').get(monthStart).c,
      docs_generated:      (() => { try { return db.prepare("SELECT COUNT(*) as c FROM usage_log WHERE action = 'doc_generated'").get().c; } catch(e) { return 0; } })(),
    };

    res.json({ events, activities: events, total, summary });
  } catch (err) {
    console.error('Activity feed error:', err);
    res.status(500).json({ error: 'Failed to load activity', events: [], activities: [], total: 0, summary: {} });
  }
});

// One-shot backfill: walk users, usage_log, variations, projects and populate
// activity_log with historical events so the feed doesn't look empty for
// deployments that existed before we started logging these event types.
// Idempotent — can be re-run safely; dedupes on (event_type, user_id, created_at).
router.post('/admin/backfill-activity', authMiddleware, adminMiddleware, (req, res) => {
  try {
    const { backfill } = require('./backfillActivity');
    const counts = backfill(db);
    const total = counts.signup + counts.chat + counts.doc_generated + counts.variation + counts.project;
    console.log('[Backfill] counts:', counts);
    res.json({ success: true, counts, inserted: total });
  } catch (err) {
    console.error('[Backfill] error:', err);
    res.status(500).json({ error: 'Backfill failed: ' + err.message });
  }
});

// ═══════════════════════════════════════════════════════════════════════════════
// USAGE
// ═══════════════════════════════════════════════════════════════════════════════

router.get('/usage', authMiddleware, (req, res) => {
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  if (!user) return res.status(404).json({ error: 'User not found' });
  const planInfo = getUserPlanInfo(user);
  const cycleStart = getBillingCycleStart(user);
  const monthProjects = db.prepare('SELECT id, title, project_type, status, created_at FROM projects WHERE user_id = ? AND created_at >= ? ORDER BY created_at DESC').all(req.user.id, cycleStart);

  // Message credits — a persistent admin-set balance (no monthly reset).
  // `messagesRemaining` is the live balance; `used` is lifetime; `limit` is
  // used + remaining so the dashboard bar reads e.g. 3 / 100.
  const msgBalance = getMessageBalance(req.user.id);
  const messagesRemaining = msgBalance.isAdmin ? 999 : msgBalance.total;
  const messagesUsed = msgBalance.isAdmin ? 0 : msgBalance.used;
  const messagesLimit = msgBalance.isAdmin ? 999 : (messagesUsed + messagesRemaining);
  const plan = user.plan || 'starter';

  // BOQ credits — the single spendable balance shared by the chatbot and the
  // Submit-Drawings page. `boqLimit` is the effective granted total (used +
  // remaining) so the dashboard bar reads e.g. 1 / 5 after one BOQ. Admins
  // and Unlimited-plan clients never run out: `boqUnlimited` tells the
  // dashboard to show "Unlimited" instead of a bar (the 999s are a fallback
  // for older clients that only read the numbers).
  const balance = getBoqBalance(req.user.id);
  const boqUnlimited = !!balance.unlimited;
  const boqUsed = balance.isAdmin ? 0 : balance.used;
  const boqRemaining = boqUnlimited ? 999 : balance.total;
  const boqLimit = boqUnlimited ? 999 : (boqUsed + boqRemaining);

  // Calculate cycle dates for display
  const cycleStartDate = new Date(cycleStart);
  const cycleEndDate = new Date(cycleStartDate);
  cycleEndDate.setMonth(cycleEndDate.getMonth() + 1);

  res.json({
    ...planInfo, monthProjects,
    monthName: cycleStartDate.toLocaleString('en-GB', { day: 'numeric', month: 'long' }) + ' – ' + cycleEndDate.toLocaleString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }),
    billingCycleStart: cycleStart,
    billingCycleEnd: cycleEndDate.toISOString(),
    messagesUsed, messagesLimit, messagesRemaining,
    messagesAtLimit: messagesLimit > 0 && messagesUsed >= messagesLimit,
    boqUsed, boqLimit, boqRemaining, boqUnlimited,
    boqAtLimit: !boqUnlimited && boqLimit > 0 && boqUsed >= boqLimit,
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// ADMIN — USER MANAGEMENT
// ═══════════════════════════════════════════════════════════════════════════════

router.get('/admin/users', authMiddleware, adminMiddleware, (req, res) => {
  const users = db.prepare("SELECT * FROM users WHERE role != 'system' ORDER BY created_at DESC").all();
  res.json({ users: users.map(u => {
    const planInfo = getUserPlanInfo(u);
    const plan = u.plan || 'starter';
    // BOQ + message balances are persistent admin-set top-ups (no monthly
    // reset). `used` is lifetime; `*_limit` is used + remaining so the Users
    // area bars read e.g. 2 / 5. `boq_remaining` / `message_credits` are the
    // live spendable balances that tick down on use and up on top-up/purchase.
    // `boq_unlimited` marks admins and Unlimited-plan clients, whose BOQs are
    // never deducted (boq_remaining / docs_limit are null for them).
    const boqBal = u.role === 'admin' ? { total: Infinity, used: 0, unlimited: true } : getBoqBalance(u.id);
    const msgBal = u.role === 'admin' ? { total: Infinity, used: 0 } : getMessageBalance(u.id);
    const docsUsed = boqBal.used;
    const docsLimit = boqBal.total === Infinity ? null : docsUsed + boqBal.total;
    const msgsUsed = msgBal.used;
    const msgsLimit = msgBal.total === Infinity ? null : msgsUsed + msgBal.total;
    return {
      id: u.id, email: u.email, full_name: u.full_name, fullName: u.full_name,
      company: u.company, phone: u.phone, role: u.role,
      plan: plan, planLabel: planInfo.planLabel,
      quota: planInfo.quota, used: planInfo.used, remaining: planInfo.remaining,
      messages_used: msgsUsed, messages_limit: msgsLimit,
      message_credits: u.role === 'admin' ? null : (u.message_credits || 0),
      monthly_quota: u.monthly_quota || 0,
      atLimit: planInfo.atLimit,
      suspended: u.suspended || 0, suspended_reason: u.suspended_reason,
      bonus_messages: u.bonus_messages || 0, bonus_docs: u.bonus_docs || 0,
      monthly_boq_quota: u.monthly_boq_quota || 0,
      free_credits: u.free_credits || 0,
      docs_used: docsUsed, docs_limit: docsLimit,
      boq_remaining: boqBal.total === Infinity ? null : boqBal.total,
      boq_unlimited: !!boqBal.unlimited,
      has_estimator: u.has_estimator ? 1 : 0,
      // MAX early access while the rollout is admins-only (maxRollout.js).
      max_access: (() => { try { const o = JSON.parse(u.feature_overrides || '{}'); return o && o.max === true ? 1 : 0; } catch (e) { return 0; } })(),
      // The paid MAX package (maxPlans.js) and a complimentary Visualiser grant.
      max_plan: u.max_plan || null, max_plan_status: u.max_plan_status || null, max_plan_interval: u.max_plan_interval || null,
      max_plan_renews_at: u.max_plan_renews_at || null, max_plan_cancels_at: u.max_plan_cancels_at || null,
      visualiser_grant: (() => { try { const o = JSON.parse(u.feature_overrides || '{}'); return o && o.visualiser === true ? 1 : 0; } catch (e) { return 0; } })(),
      country: u.country || null, region: u.region || null, country_name: u.country_name || null,
      onboarding_completed_at: u.onboarding_completed_at || null,
      onboarding_reset_at: u.onboarding_reset_at || null,
      created_at: u.created_at, project_count: 0,
    };
  }) });
});

// A customer account the office makes on someone's behalf — today, for a
// website enquiry whose job is being put into a portal (submissionRoutes.js
// create-project). Made like an admin-added account: a random password nobody
// knows and force_password_change set, so the first sign-in is by the link in
// the "your job is ready" email (deliverableRoutes.js), which asks them to
// choose a password. Default rates and signup credits (messages, no free BOQ
// — the job being delivered is their free one) as for any new account. No
// email is sent here. Returns the users row.
// With `password` (the affiliate application form) the account is theirs to
// sign in to straight away; without it they choose one from the email.
async function createClientAccount({ email, fullName, company, phone, via, password }) {
  const addr = String(email || '').trim().toLowerCase();
  const id = uuidv4();
  const passwordHash = await bcrypt.hash(password || crypto.randomBytes(24).toString('hex'), 12);
  const name = String(fullName || '').trim() || addr.split('@')[0];
  db.prepare("INSERT INTO users (id, email, password_hash, full_name, company, phone, role, plan, monthly_quota, monthly_boq_quota, force_password_change) VALUES (?, ?, ?, ?, ?, ?, 'client', 'starter', 0, 0, ?)")
    .run(id, addr, passwordHash, name, company || null, phone || null, password ? 0 : 1);
  seedDefaultRates(id);
  grantSignupCredits({ id, email: addr, role: 'client' }, { freeBoq: false });
  logActivity({ event_type: 'signup', title: name + ' — account made ' + (via || 'by the office'), detail: company ? company + ' — ' + addr : addr, user_id: id, user_name: name, user_email: addr });
  return db.prepare('SELECT * FROM users WHERE id = ?').get(id);
}

router.post('/admin/users', authMiddleware, adminMiddleware, async (req, res) => {
  try {
    const { email, fullName, company, phone, role, sendInvite } = req.body;
    if (!email || !fullName) return res.status(400).json({ error: 'Email and full name are required' });
    const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(email.toLowerCase());
    if (existing) return res.status(409).json({ error: 'A user with this email already exists' });
    const id = uuidv4();
    // Generate a random temporary password — user will set their own via magic link
    const tempPassword = crypto.randomBytes(24).toString('hex');
    const passwordHash = await bcrypt.hash(tempPassword, 12);
    db.prepare("INSERT INTO users (id, email, password_hash, full_name, company, phone, role, plan, monthly_quota, monthly_boq_quota, force_password_change) VALUES (?, ?, ?, ?, ?, ?, ?, 'starter', 0, 0, 1)").run(id, email.toLowerCase(), passwordHash, fullName, company || null, phone || null, role || 'client');
    seedDefaultRates(id);
    grantSignupCredits({ id, email: email.toLowerCase(), role: role || 'client' }, { freeBoq: false });
    const newUser = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
    logActivity({ event_type: 'signup', title: fullName + ' added by admin', detail: company ? company + ' — ' + email.toLowerCase() : email.toLowerCase(), user_id: id, user_name: fullName, user_email: email.toLowerCase() });

    // Auto-send welcome email with magic link
    let emailSent = false;
    let magicUrl = null;
    if (sendInvite !== false) {
      try {
        const token = crypto.randomBytes(32).toString('hex');
        const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(); // 7 days for new user invite
        db.exec('CREATE TABLE IF NOT EXISTS magic_links (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, token TEXT NOT NULL UNIQUE, expires_at TEXT NOT NULL, used INTEGER DEFAULT 0, created_at TEXT DEFAULT CURRENT_TIMESTAMP)');
        db.prepare('INSERT INTO magic_links (id, user_id, token, expires_at) VALUES (?, ?, ?, ?)').run(uuidv4(), id, token, expiresAt);
        const portalUrl = process.env.PORTAL_URL || 'https://aiqs-portal.onrender.com';
        magicUrl = `${portalUrl}/magic?token=${token}`;
        const firstName = (fullName || 'there').split(' ')[0];
        emailSent = await sendEmail({
          to: email.toLowerCase(),
          subject: 'Welcome to AI QS — Set Up Your Account',
          html: `
            <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:520px;margin:0 auto;padding:32px 24px;">
              <div style="text-align:center;margin-bottom:32px;">
                <div style="font-size:28px;font-weight:800;color:#0F172A;">AI <span style="color:#F59E0B;">QS</span></div>
                <div style="font-size:10px;letter-spacing:3px;color:#94A3B8;text-transform:uppercase;margin-top:2px;">Quantity Surveying</div>
              </div>
              <h2 style="font-size:20px;color:#0F172A;margin:0 0 12px;">Hi ${firstName},</h2>
              <p style="font-size:15px;color:#475569;line-height:1.6;margin:0 0 8px;">You've been signed up to the <strong>AI QS Portal</strong> — automated quantity surveying powered by AI.</p>
              <p style="font-size:15px;color:#475569;line-height:1.6;margin:0 0 24px;">Click the button below to set your password and get started.</p>
              <div style="text-align:center;margin:32px 0;">
                <a href="${magicUrl}" style="display:inline-block;padding:14px 36px;background:#F59E0B;color:#0F172A;font-size:15px;font-weight:700;text-decoration:none;border-radius:10px;">Set Up Your Account</a>
              </div>
              <p style="font-size:13px;color:#94A3B8;line-height:1.5;">This link expires in 7 days. If it expires, ask your administrator to send a new one.</p>
              <hr style="border:none;border-top:1px solid #E2E8F0;margin:28px 0 16px;" />
              <p style="font-size:11px;color:#CBD5E1;text-align:center;">AI QS — Automated Quantity Surveying<br/><a href="https://theaiqs.co.uk" style="color:#94A3B8;">theaiqs.co.uk</a></p>
            </div>
          `,
        });
        if (emailSent) console.log(`[Invite] Welcome email sent to ${email}`);
        else console.log(`[Invite] Email not configured — magic link: ${magicUrl}`);
      } catch (inviteErr) {
        console.error('[Invite] Failed to send welcome email:', inviteErr.message);
      }
    }

    res.status(201).json({ id: newUser.id, email: newUser.email, fullName: newUser.full_name, company: newUser.company, phone: newUser.phone, role: newUser.role, createdAt: newUser.created_at, emailSent, magicUrl: emailSent ? null : magicUrl });
  } catch (err) {
    console.error('Add user error:', err);
    res.status(500).json({ error: 'Failed to add user' });
  }
});

// Delete a user and everything they own. Rather than a hardcoded list of child
// tables (which silently rots every time a feature adds a new table and then
// fails with "FOREIGN KEY constraint failed"), this walks the actual foreign-key
// graph from the users row downward — projects→files/deliverables,
// estimator_jobs→invoices→invoice_lines, quotes→quote_lines, and so on — then
// sweeps any table that tracks the user via a plain user_id column without a
// formal FK (memory, chat sessions, office interest, …).
function cascadeDeleteUser(uid) {
  const plainTables = db.prepare(
    "SELECT name FROM sqlite_master WHERE type='table' AND sql LIKE 'CREATE TABLE%' AND name NOT LIKE 'sqlite_%'"
  ).all().map(r => r.name);

  const childrenOf = {};   // referenced table -> [{ table, from, to }]
  const colsCache = {};
  for (const tbl of plainTables) {
    let fks = [];
    try { fks = db.prepare(`PRAGMA foreign_key_list("${tbl}")`).all(); } catch (e) { /* skip */ }
    for (const fk of fks) {
      (childrenOf[fk.table] = childrenOf[fk.table] || []).push({ table: tbl, from: fk.from, to: fk.to });
    }
    try { colsCache[tbl] = db.prepare(`PRAGMA table_info("${tbl}")`).all().map(c => c.name); } catch (e) { colsCache[tbl] = []; }
  }

  const chunk = (arr, n) => { const out = []; for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n)); return out; };

  const toDelete = {};   // table -> Set(rowid)
  const visited = {};    // table -> Set(rowid)
  function queue(table, rowids, collect) {
    visited[table] = visited[table] || new Set();
    if (collect) toDelete[table] = toDelete[table] || new Set();
    const fresh = [];
    for (const r of rowids) {
      if (visited[table].has(r)) continue;
      visited[table].add(r);
      if (collect) toDelete[table].add(r);
      fresh.push(r);
    }
    return fresh;
  }

  const seed = db.prepare('SELECT rowid AS rid FROM users WHERE id = ?').get(uid);
  if (!seed) return false;

  let frontier = [{ table: 'users', rowids: queue('users', [seed.rid], false) }];
  while (frontier.length) {
    const next = [];
    for (const { table, rowids } of frontier) {
      const kids = childrenOf[table];
      if (!kids || !kids.length || !rowids.length) continue;
      const byTo = {};
      for (const k of kids) (byTo[k.to] = byTo[k.to] || []).push(k);
      for (const toCol of Object.keys(byTo)) {
        const vals = new Set();
        for (const part of chunk(rowids, 400)) {
          const ph = part.map(() => '?').join(',');
          for (const row of db.prepare(`SELECT DISTINCT "${toCol}" AS v FROM "${table}" WHERE rowid IN (${ph})`).all(...part)) {
            if (row.v !== null && row.v !== undefined) vals.add(row.v);
          }
        }
        if (!vals.size) continue;
        const valArr = [...vals];
        for (const k of byTo[toCol]) {
          const childRowids = [];
          for (const part of chunk(valArr, 400)) {
            const ph = part.map(() => '?').join(',');
            for (const row of db.prepare(`SELECT rowid AS rid FROM "${k.table}" WHERE "${k.from}" IN (${ph})`).all(...part)) {
              childRowids.push(row.rid);
            }
          }
          const fresh = queue(k.table, childRowids, true);
          if (fresh.length) next.push({ table: k.table, rowids: fresh });
        }
      }
    }
    frontier = next;
  }

  const run = db.transaction(() => {
    // Defer FK checks to commit so delete order within the txn doesn't matter.
    try { db.pragma('defer_foreign_keys = ON'); } catch (e) {}
    for (const tbl of Object.keys(toDelete)) {
      const ids = [...toDelete[tbl]];
      for (const part of chunk(ids, 400)) {
        const ph = part.map(() => '?').join(',');
        db.prepare(`DELETE FROM "${tbl}" WHERE rowid IN (${ph})`).run(...part);
      }
    }
    // Belt-and-braces: clear tables that reference the user by a plain user_id
    // column but declare no formal FK (so they're not in the graph above).
    for (const tbl of plainTables) {
      if (tbl === 'users') continue;
      if ((colsCache[tbl] || []).includes('user_id')) {
        try { db.prepare(`DELETE FROM "${tbl}" WHERE user_id = ?`).run(uid); } catch (e) {}
      }
    }
    db.prepare('DELETE FROM users WHERE id = ?').run(uid);
  });
  run();
  return true;
}

router.delete('/admin/users/:id', authMiddleware, adminMiddleware, (req, res) => {
  try {
    if (req.params.id === req.user.id) return res.status(400).json({ error: 'Cannot delete your own account' });
    const user = db.prepare('SELECT id, full_name, email FROM users WHERE id = ?').get(req.params.id);
    if (!user) return res.status(404).json({ error: 'User not found' });
    const uid = req.params.id;
    cascadeDeleteUser(uid);
    logActivity({ event_type: 'user_deleted', title: (user.full_name || user.email) + ' deleted by admin', detail: user.email, user_id: null, user_name: 'Admin', user_email: null });
    res.json({ success: true });
  } catch (err) {
    console.error('Delete user error:', err);
    res.status(500).json({ error: 'Failed to delete user: ' + (err.message || err) });
  }
});

router.put('/admin/users/:id/plan', authMiddleware, adminMiddleware, (req, res) => {
  try {
    const { plan, monthlyQuota, boqQuota } = req.body;
    const validPlans = Object.keys(PLANS);
    if (!plan || !validPlans.includes(plan)) return res.status(400).json({ error: 'Invalid plan. Must be one of: ' + validPlans.join(', ') });
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id);
    if (!user) return res.status(404).json({ error: 'User not found' });
    const quota = monthlyQuota !== undefined ? parseInt(monthlyQuota) : (PLANS[plan]?.quota || 0);
    const boq   = boqQuota    !== undefined ? parseInt(boqQuota)     : (PLANS[plan]?.boqQuota || 0);
    db.prepare('UPDATE users SET plan = ?, monthly_quota = ?, monthly_boq_quota = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?')
      .run(plan, quota, boq, req.params.id);

    // Unlimited plan: BOQs stop being deducted from here on, and the plan's
    // message allowance is granted the first time the plan is applied (the
    // balance is topped UP to it, never reduced). Re-saving the plan on
    // someone already on it leaves their messages alone.
    let unlimitedGrant = null;
    if (plan === UNLIMITED_PLAN) {
      unlimitedGrant = grantUnlimitedPlan(req.params.id);
    }

    const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id);
    const planInfo = getUserPlanInfo(updated);
    const boqBal = getBoqBalance(updated.id);
    const detail = plan === UNLIMITED_PLAN
      ? 'Unlimited BOQs' + (unlimitedGrant && unlimitedGrant.messagesGranted > 0
          ? ', +' + unlimitedGrant.messagesGranted + ' messages (balance now ' + unlimitedGrant.messagesAfter + ')'
          : ', message balance unchanged (' + (unlimitedGrant ? unlimitedGrant.messagesAfter : updated.message_credits || 0) + ')')
      : quota + ' msgs, ' + boq + ' BOQs/month';
    logActivity({ event_type: 'plan_changed', title: (user.full_name || user.email) + ' plan changed to ' + plan, detail, user_id: user.id, user_name: user.full_name, user_email: user.email });
    res.json({
      id: updated.id, email: updated.email, fullName: updated.full_name,
      plan: planInfo.plan, planLabel: planInfo.planLabel, quota: planInfo.quota, used: planInfo.used, remaining: planInfo.remaining,
      message_credits: updated.role === 'admin' ? null : (updated.message_credits || 0),
      boq_unlimited: !!boqBal.unlimited,
      boq_remaining: boqBal.total === Infinity ? null : boqBal.total,
      unlimited_grant: unlimitedGrant,
    });
  } catch (err) {
    console.error('Update plan error:', err);
    res.status(500).json({ error: 'Failed to update plan' });
  }
});

// Toggle estimator add-on for a user (admin only).
// TODO: wire to billing — when the £50/mo estimator add-on price ID is provisioned
// in Stripe, set this flag from the customer.subscription.updated webhook instead of
// (or alongside) the manual admin toggle.
// Admin: set a user's country / region (same rules as the user's own picker).
router.put('/admin/users/:id/country', authMiddleware, adminMiddleware, (req, res) => {
  const v = validateCountryInput(req.body || {});
  if (v.error) return res.status(400).json({ error: v.error });
  const r = db.prepare('UPDATE users SET country = ?, region = ?, country_name = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?')
    .run(v.country, v.region, v.countryName, req.params.id);
  if (!r.changes) return res.status(404).json({ error: 'User not found' });
  res.json({ id: req.params.id, ...userCountryFields(db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id)) });
});

// Admin: send a user back through onboarding — optionally setting their
// country first, so the rates they re-enter are in the right currency and the
// ones in the old currency are set aside (see onboardingReset.js).
router.post('/admin/users/:id/reset-onboarding', authMiddleware, adminMiddleware, (req, res) => {
  try {
    const target = db.prepare('SELECT id, email, full_name FROM users WHERE id = ?').get(req.params.id);
    if (!target) return res.status(404).json({ error: 'User not found' });
    if (req.body && req.body.country) {
      const v = validateCountryInput(req.body);
      if (v.error) return res.status(400).json({ error: v.error });
      db.prepare('UPDATE users SET country = ?, region = ?, country_name = ? WHERE id = ?').run(v.country, v.region, v.countryName, target.id);
    }
    const out = require('./onboardingReset').resetOnboarding(db, target.id);
    logActivity({ event_type: 'admin', title: 'Onboarding reset for ' + (target.full_name || target.email), detail: `${out.memoriesCleared} onboarding memories and ${out.ratesCleared} rates in another currency set aside; account currency ${out.currency}`, user_id: target.id, user_name: target.full_name, user_email: target.email });
    res.json({ success: true, ...out, ...userCountryFields(db.prepare('SELECT * FROM users WHERE id = ?').get(target.id)) });
  } catch (e) {
    console.error('[Admin] reset onboarding error:', e.message);
    res.status(500).json({ error: 'Failed to reset onboarding' });
  }
});

router.put('/admin/users/:id/estimator', authMiddleware, adminMiddleware, (req, res) => {
  try {
    const { enabled } = req.body;
    const user = db.prepare('SELECT id, email, full_name FROM users WHERE id = ?').get(req.params.id);
    if (!user) return res.status(404).json({ error: 'User not found' });
    const value = enabled ? 1 : 0;
    db.prepare('UPDATE users SET has_estimator = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(value, req.params.id);
    logActivity({ event_type: 'estimator_toggled', title: (user.full_name || user.email) + (value ? ' — estimator enabled' : ' — estimator disabled'), user_id: user.id, user_name: user.full_name, user_email: user.email });
    res.json({ id: user.id, hasEstimator: !!value });
  } catch (err) {
    console.error('Toggle estimator error:', err);
    res.status(500).json({ error: 'Failed to update estimator access' });
  }
});

// Sync a user's subscription from Stripe (for fixing missed webhooks)
router.post('/admin/users/:id/sync-stripe', authMiddleware, adminMiddleware, async (req, res) => {
  try {
    const STRIPE_SECRET = process.env.STRIPE_SECRET_KEY;
    if (!STRIPE_SECRET) return res.status(500).json({ error: 'Stripe not configured' });
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id);
    if (!user) return res.status(404).json({ error: 'User not found' });

    const stripe = require('stripe')(STRIPE_SECRET);
    // Search for customer by email
    const customers = await stripe.customers.list({ email: user.email, limit: 1 });
    if (customers.data.length === 0) return res.status(404).json({ error: 'No Stripe customer found for ' + user.email });

    const customer = customers.data[0];
    const subscriptions = await stripe.subscriptions.list({ customer: customer.id, status: 'active', limit: 1 });
    if (subscriptions.data.length === 0) return res.status(404).json({ error: 'No active subscription for ' + user.email });

    const sub = subscriptions.data[0];
    const priceId = sub.items.data[0]?.price?.id;
    const PRICE_TO_PLAN = {
      'price_1T52aREOVz3JQx7Ah7HHz1oh': { plan: 'professional', msgQuota: 100, boqQuota: 10 },
      'price_1T6phnEOVz3JQx7A08xGJ8er': { plan: 'professional', msgQuota: 100, boqQuota: 10 },
      'price_1T52g5EOVz3JQx7AP7CnGabY': { plan: 'premium', msgQuota: 200, boqQuota: 20 },
    };
    const planInfo = PRICE_TO_PLAN[priceId];
    if (!planInfo) return res.status(400).json({ error: 'Unknown price ID: ' + priceId });

    const cycleStart = new Date(sub.current_period_start * 1000).toISOString();
    db.prepare('UPDATE users SET plan = ?, monthly_quota = ?, monthly_boq_quota = ?, stripe_subscription_id = ?, billing_cycle_start = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?')
      .run(planInfo.plan, planInfo.msgQuota, planInfo.boqQuota, sub.id, cycleStart, user.id);

    // Recalculate usage with the new billing cycle (include drawing_submissions)
    const docsGen = db.prepare("SELECT COUNT(*) as c FROM usage_log WHERE user_id=? AND action='doc_generated' AND created_at>=?").get(user.id, cycleStart);
    const docsRev = db.prepare("SELECT COUNT(*) as c FROM usage_log WHERE user_id=? AND action='doc_revision' AND created_at>=?").get(user.id, cycleStart);
    let dlSubs = 0;
    try {
      dlSubs = db.prepare('SELECT COUNT(*) AS c FROM drawing_submissions WHERE user_id = ? AND created_at >= ?').get(user.id, cycleStart).c || 0;
    } catch(e) {}
    const docsUsed = Math.max(0, (docsGen?.c || 0) - (docsRev?.c || 0)) + dlSubs;
    const msgsUsed = db.prepare("SELECT COUNT(*) as c FROM usage_log WHERE user_id=? AND action='chat_message' AND created_at>=?").get(user.id, cycleStart)?.c || 0;

    console.log(`[Admin] Stripe sync for ${user.email}: ${planInfo.plan}, cycle start: ${cycleStart}, docs reset: ${docsUsed}/${planInfo.boqQuota}, msgs reset: ${msgsUsed}/${planInfo.msgQuota}`);
    res.json({
      success: true, plan: planInfo.plan, billing_cycle_start: cycleStart, subscription_id: sub.id,
      monthly_quota: planInfo.msgQuota, monthly_boq_quota: planInfo.boqQuota,
      docs_used: docsUsed, messages_used: msgsUsed,
    });
  } catch (err) {
    console.error('[Admin] Stripe sync error:', err);
    res.status(500).json({ error: 'Stripe sync failed: ' + err.message });
  }
});

router.put('/admin/users/:id/credits', authMiddleware, adminMiddleware, (req, res) => {
  try {
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id);
    if (!user) return res.status(404).json({ error: 'User not found' });
    const bonus_messages = parseInt(req.body.bonus_messages) || 0;
    const bonus_docs     = parseInt(req.body.bonus_docs)     || 0;
    // free_credits is the never-expiring purchased/granted bucket. Only touch it
    // when the caller explicitly sends it, so older callers that omit it don't
    // wipe a user's purchased credits. When present, it lets an admin set the
    // true spendable balance (e.g. zero a test account).
    const hasFree = req.body.free_credits !== undefined && req.body.free_credits !== null && req.body.free_credits !== '';
    const free_credits = Math.max(0, parseInt(req.body.free_credits) || 0);
    if (hasFree) {
      db.prepare('UPDATE users SET bonus_messages = ?, bonus_docs = ?, free_credits = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?')
        .run(bonus_messages, bonus_docs, free_credits, req.params.id);
      // The admin has declared the true balance — retire any unclaimed Stripe
      // payment sitting against this email, otherwise the user's next login
      // auto-claims it on top and the balance doubles.
      const absorbed = absorbPendingCredits(user, req.user.id);
      if (absorbed > 0) console.log(`[Admin] set-credits for ${user.email} absorbed ${absorbed} pending credit(s) — auto-claim on next login suppressed`);
    } else {
      db.prepare('UPDATE users SET bonus_messages = ?, bonus_docs = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?')
        .run(bonus_messages, bonus_docs, req.params.id);
    }
    // Message balance — only touched when explicitly sent, so callers that omit
    // it don't wipe a user's messages. Lets an admin set the spendable count.
    const hasMsgCredits = req.body.message_credits !== undefined && req.body.message_credits !== null && req.body.message_credits !== '';
    const message_credits = Math.max(0, parseInt(req.body.message_credits) || 0);
    if (hasMsgCredits) {
      db.prepare('UPDATE users SET message_credits = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?')
        .run(message_credits, req.params.id);
    }
    const balance = getBoqBalance(req.params.id);
    const msgBalance = getMessageBalance(req.params.id);
    // Infinity does not survive JSON — report unlimited balances as null plus a flag.
    const boqBalanceOut = balance.unlimited ? null : balance.total;
    const msgBalanceOut = Number.isFinite(msgBalance.total) ? msgBalance.total : null;
    logActivity({ event_type: 'plan_changed', title: (user.full_name || user.email) + ' credits updated by admin', detail: bonus_docs + ' bonus docs' + (hasFree ? ', ' + free_credits + ' free credits' : '') + ' → ' + (balance.unlimited ? 'unlimited' : balance.total) + ' BOQ balance' + (hasMsgCredits ? ', ' + message_credits + ' message credits' : ''), user_id: user.id, user_name: user.full_name, user_email: user.email });
    res.json({ success: true, bonus_messages, bonus_docs, free_credits: hasFree ? free_credits : (user.free_credits || 0), boq_balance: boqBalanceOut, boq_unlimited: !!balance.unlimited, message_credits: msgBalanceOut, breakdown: { ...balance, total: boqBalanceOut } });
  } catch (err) {
    console.error('Set credits error:', err);
    res.status(500).json({ error: 'Failed to update credits' });
  }
});

router.post('/admin/users/:id/grant-doc', authMiddleware, adminMiddleware, (req, res) => {
  try {
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id);
    if (!user) return res.status(404).json({ error: 'User not found' });
    const amount   = Math.max(1, parseInt(req.body.amount) || 1);
    const newBonus = (user.bonus_docs || 0) + amount;
    db.prepare('UPDATE users SET bonus_docs = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?')
      .run(newBonus, req.params.id);
    try {
      db.prepare("INSERT INTO usage_log (id, user_id, action, detail, model_used, tokens_in, tokens_out, cost_estimate) VALUES (?, ?, 'admin_credit', ?, 'admin', 0, 0, 0)")
        .run('ul_' + uuidv4().slice(0, 8), req.params.id, amount + ' paid BOQ credit(s) granted by admin');
    } catch(e) {}
    logActivity({ event_type: 'plan_changed', title: (user.full_name || user.email) + ' granted ' + amount + ' BOQ credit(s)', detail: 'bonus_docs: ' + (user.bonus_docs || 0) + ' → ' + newBonus, user_id: user.id, user_name: user.full_name, user_email: user.email });
    res.json({ success: true, bonus_docs: newBonus });
  } catch (err) {
    console.error('Grant doc error:', err);
    res.status(500).json({ error: 'Failed to grant doc credit' });
  }
});

router.post('/admin/grant-doc/:id', authMiddleware, adminMiddleware, (req, res) => {
  try {
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id);
    if (!user) return res.status(404).json({ error: 'User not found' });
    const newBonus = (user.bonus_docs || 0) + 1;
    db.prepare('UPDATE users SET bonus_docs = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(newBonus, req.params.id);
    res.json({ success: true, bonus_docs: newBonus });
  } catch (err) {
    res.status(500).json({ error: 'Failed to grant doc credit' });
  }
});

router.post('/admin/suspend/:id', authMiddleware, adminMiddleware, (req, res) => {
  try {
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id);
    if (!user) return res.status(404).json({ error: 'User not found' });
    const reason = req.body.reason || 'Suspended by admin';
    db.prepare('UPDATE users SET suspended = 1, suspended_reason = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?')
      .run(reason, req.params.id);
    logActivity({ event_type: 'plan_changed', title: (user.full_name || user.email) + ' account suspended', detail: reason, user_id: user.id, user_name: user.full_name, user_email: user.email });
    res.json({ success: true });
  } catch (err) {
    console.error('Suspend error:', err);
    res.status(500).json({ error: 'Failed to suspend account' });
  }
});

router.post('/admin/unsuspend/:id', authMiddleware, adminMiddleware, (req, res) => {
  try {
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id);
    if (!user) return res.status(404).json({ error: 'User not found' });
    db.prepare('UPDATE users SET suspended = 0, suspended_reason = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ?')
      .run(req.params.id);
    logActivity({ event_type: 'plan_changed', title: (user.full_name || user.email) + ' account reactivated', user_id: user.id, user_name: user.full_name, user_email: user.email });
    res.json({ success: true });
  } catch (err) {
    console.error('Unsuspend error:', err);
    res.status(500).json({ error: 'Failed to reactivate account' });
  }
});

router.put('/admin/users/:id/role', authMiddleware, adminMiddleware, (req, res) => {
  try {
    const { role } = req.body;
    if (!['admin', 'client'].includes(role)) return res.status(400).json({ error: 'Role must be admin or client' });
    if (req.params.id === req.user.id) return res.status(400).json({ error: 'Cannot change your own role' });
    db.prepare('UPDATE users SET role = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(role, req.params.id);
    res.json({ success: true });
  } catch (err) {
    console.error('Update role error:', err);
    res.status(500).json({ error: 'Failed to update role' });
  }
});

router.put('/admin/users/:id/password', authMiddleware, adminMiddleware, async (req, res) => {
  try {
    const { password } = req.body;
    if (!password || password.length < 6) return res.status(400).json({ error: 'Password must be at least 6 characters' });
    const user = db.prepare('SELECT id FROM users WHERE id = ?').get(req.params.id);
    if (!user) return res.status(404).json({ error: 'User not found' });
    const passwordHash = await bcrypt.hash(password, 12);
    db.prepare('UPDATE users SET password_hash = ?, force_password_change = 1, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(passwordHash, req.params.id);
    res.json({ success: true });
  } catch (err) {
    console.error('Reset password error:', err);
    res.status(500).json({ error: 'Failed to reset password' });
  }
});

// Amend a user's login email — e.g. fixing a typo made at signup. The new
// address becomes their sign-in email immediately; everything else (projects,
// credits, rates) is keyed by user id so nothing else moves.
router.put('/admin/users/:id/email', authMiddleware, adminMiddleware, (req, res) => {
  try {
    const email = String(req.body.email || '').trim().toLowerCase();
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ error: 'A valid email address is required' });
    }
    const user = db.prepare('SELECT id, email, full_name FROM users WHERE id = ?').get(req.params.id);
    if (!user) return res.status(404).json({ error: 'User not found' });
    if (email === user.email) return res.json({ success: true, email });

    const clash = db.prepare('SELECT id FROM users WHERE email = ? AND id != ?').get(email, user.id);
    if (clash) return res.status(409).json({ error: 'Another account already uses that email' });
    const aeClash = db.prepare('SELECT id FROM authorized_emails WHERE email = ?').get(email);
    if (aeClash) return res.status(409).json({ error: 'That email is already an authorized sign-in on another account' });

    db.prepare('UPDATE users SET email = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(email, user.id);
    logActivity({
      event_type: 'account_updated',
      title: (user.full_name || user.email) + ' email changed to ' + email,
      detail: 'Previous email: ' + user.email,
      user_id: user.id, user_name: user.full_name, user_email: email,
    });
    // A payment made under the corrected email may be waiting in pending
    // credits — apply it now rather than on their next login.
    const claimed = claimPendingCredits({ id: user.id, email, full_name: user.full_name });
    res.json({ success: true, email, claimedCredits: claimed || 0 });
  } catch (err) {
    console.error('Change email error:', err);
    res.status(500).json({ error: 'Failed to change email' });
  }
});

router.post('/admin/users/:id/magic-link', authMiddleware, adminMiddleware, async (req, res) => {
  try {
    const user = db.prepare('SELECT id, email, full_name FROM users WHERE id = ?').get(req.params.id);
    if (!user) return res.status(404).json({ error: 'User not found' });
    const magicUrl = issueMagicLink(user.id, 24 * 60 * 60 * 1000).url;
    const firstName = (user.full_name || 'there').split(' ')[0];
    const emailSent = await sendEmail({
      to: user.email,
      subject: 'Your AI QS Portal Login Link',
      html: `
        <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:520px;margin:0 auto;padding:32px 24px;">
          <div style="text-align:center;margin-bottom:32px;">
            <div style="font-size:28px;font-weight:800;color:#0F172A;">AI <span style="color:#F59E0B;">QS</span></div>
            <div style="font-size:10px;letter-spacing:3px;color:#94A3B8;text-transform:uppercase;margin-top:2px;">Quantity Surveying</div>
          </div>
          <h2 style="font-size:20px;color:#0F172A;margin:0 0 12px;">Hi ${firstName},</h2>
          <p style="font-size:15px;color:#475569;line-height:1.6;margin:0 0 24px;">You've been invited to access the AI QS Portal. Click the button below to log in instantly — no password needed.</p>
          <div style="text-align:center;margin:32px 0;">
            <a href="${magicUrl}" style="display:inline-block;padding:14px 36px;background:#F59E0B;color:#0F172A;font-size:15px;font-weight:700;text-decoration:none;border-radius:10px;">Log In to AI QS Portal</a>
          </div>
          <p style="font-size:13px;color:#94A3B8;line-height:1.5;">This link expires in 24 hours and can only be used once.</p>
          <hr style="border:none;border-top:1px solid #E2E8F0;margin:28px 0 16px;" />
          <p style="font-size:11px;color:#CBD5E1;text-align:center;">AI QS — Automated Quantity Surveying<br/><a href="https://theaiqs.co.uk" style="color:#94A3B8;">theaiqs.co.uk</a></p>
        </div>
      `,
    });
    res.json({ success: true, email: user.email, magicUrl, magicLink: magicUrl, emailSent, message: emailSent ? `Magic link emailed to ${user.email}` : `Magic link generated (email not configured).` });
  } catch (err) {
    console.error('Magic link error:', err);
    res.status(500).json({ error: 'Failed to generate magic link' });
  }
});

// ── Authorized sign-in emails — admin panel on the Users page. Each row lets a
// colleague sign in with their own email/password (or Google) and land in this
// user's account with full access. ─────────────────────────────────────────────

function sendTeamInviteEmail({ delegate, owner, inviteUrl }) {
  const firstName = (delegate.full_name || 'there').split(' ')[0];
  const ownerLabel = owner.company || owner.full_name || owner.email;
  return sendEmail({
    to: delegate.email,
    subject: `You've been given access to ${ownerLabel}'s AI QS Portal`,
    html: `
      <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:520px;margin:0 auto;padding:32px 24px;">
        <div style="text-align:center;margin-bottom:32px;">
          <div style="font-size:28px;font-weight:800;color:#0F172A;">AI <span style="color:#F59E0B;">QS</span></div>
          <div style="font-size:10px;letter-spacing:3px;color:#94A3B8;text-transform:uppercase;margin-top:2px;">Quantity Surveying</div>
        </div>
        <h2 style="font-size:20px;color:#0F172A;margin:0 0 12px;">Hi ${firstName},</h2>
        <p style="font-size:15px;color:#475569;line-height:1.6;margin:0 0 8px;">You've been given access to <strong>${ownerLabel}</strong>'s account on the <strong>AI QS Portal</strong>.</p>
        <p style="font-size:15px;color:#475569;line-height:1.6;margin:0 0 24px;">Click the button below to set your own password — you'll then sign in with this email address (${delegate.email}).</p>
        <div style="text-align:center;margin:32px 0;">
          <a href="${inviteUrl}" style="display:inline-block;padding:14px 36px;background:#F59E0B;color:#0F172A;font-size:15px;font-weight:700;text-decoration:none;border-radius:10px;">Set Up Your Access</a>
        </div>
        <p style="font-size:13px;color:#94A3B8;line-height:1.5;">This link expires in 7 days. If it expires, ask for a new invite.</p>
        <hr style="border:none;border-top:1px solid #E2E8F0;margin:28px 0 16px;" />
        <p style="font-size:11px;color:#CBD5E1;text-align:center;">AI QS — Automated Quantity Surveying<br/><a href="https://theaiqs.co.uk" style="color:#94A3B8;">theaiqs.co.uk</a></p>
      </div>
    `,
  });
}

router.get('/admin/users/:id/authorized-emails', authMiddleware, adminMiddleware, (req, res) => {
  try {
    const rows = db.prepare('SELECT id, email, full_name, last_login_at, created_at, password_hash IS NOT NULL AND password_hash != \'\' AS has_password, invite_token IS NOT NULL AS invite_pending, invite_expires_at FROM authorized_emails WHERE user_id = ? ORDER BY created_at DESC').all(req.params.id);
    res.json({ emails: rows.map(r => ({ id: r.id, email: r.email, fullName: r.full_name, hasPassword: !!r.has_password, invitePending: !!r.invite_pending, inviteExpiresAt: r.invite_expires_at, lastLoginAt: r.last_login_at, createdAt: r.created_at })) });
  } catch (err) {
    console.error('List authorized emails error:', err);
    res.status(500).json({ error: 'Failed to load authorized emails' });
  }
});

router.post('/admin/users/:id/authorized-emails', authMiddleware, adminMiddleware, async (req, res) => {
  try {
    const owner = db.prepare('SELECT id, email, full_name, company FROM users WHERE id = ?').get(req.params.id);
    if (!owner) return res.status(404).json({ error: 'User not found' });
    const email = String(req.body.email || '').trim().toLowerCase();
    const fullName = String(req.body.fullName || '').trim() || null;
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'A valid email is required' });
    if (email === owner.email) return res.status(400).json({ error: 'That is already the account\'s own login email' });
    if (db.prepare('SELECT id FROM users WHERE email = ?').get(email)) {
      return res.status(409).json({ error: 'That email already has its own portal account — it can\'t also be an authorized email' });
    }
    const existing = db.prepare('SELECT * FROM authorized_emails WHERE email = ?').get(email);
    if (existing) {
      return res.status(409).json({ error: existing.user_id === owner.id ? 'That email is already authorized on this account' : 'That email is already authorized on another account' });
    }

    const id = uuidv4();
    const inviteToken = crypto.randomBytes(32).toString('hex');
    const inviteExpires = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
    db.prepare('INSERT INTO authorized_emails (id, user_id, email, full_name, invite_token, invite_expires_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, owner.id, email, fullName, inviteToken, inviteExpires);

    const portalUrl = process.env.PORTAL_URL || PORTAL_BASE_URL;
    const inviteUrl = `${portalUrl}/team-invite?token=${inviteToken}`;
    let emailSent = false;
    try {
      emailSent = await sendTeamInviteEmail({ delegate: { email, full_name: fullName }, owner, inviteUrl });
    } catch (mailErr) {
      console.error('[Team invite] Failed to send:', mailErr.message);
    }

    logActivity({ event_type: 'admin', title: 'Authorized email added to ' + (owner.full_name || owner.email) + "'s account", detail: email, user_id: owner.id, user_name: owner.full_name, user_email: owner.email });
    res.status(201).json({ id, email, fullName, hasPassword: false, invitePending: true, inviteExpiresAt: inviteExpires, emailSent, inviteUrl: emailSent ? null : inviteUrl });
  } catch (err) {
    console.error('Add authorized email error:', err);
    res.status(500).json({ error: 'Failed to add authorized email' });
  }
});

// Re-issue the set-password invite (new token, 7 days).
router.post('/admin/users/:id/authorized-emails/:aeId/invite', authMiddleware, adminMiddleware, async (req, res) => {
  try {
    const owner = db.prepare('SELECT id, email, full_name, company FROM users WHERE id = ?').get(req.params.id);
    if (!owner) return res.status(404).json({ error: 'User not found' });
    const delegate = db.prepare('SELECT * FROM authorized_emails WHERE id = ? AND user_id = ?').get(req.params.aeId, owner.id);
    if (!delegate) return res.status(404).json({ error: 'Authorized email not found' });

    const inviteToken = crypto.randomBytes(32).toString('hex');
    const inviteExpires = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
    db.prepare('UPDATE authorized_emails SET invite_token = ?, invite_expires_at = ? WHERE id = ?').run(inviteToken, inviteExpires, delegate.id);

    const portalUrl = process.env.PORTAL_URL || PORTAL_BASE_URL;
    const inviteUrl = `${portalUrl}/team-invite?token=${inviteToken}`;
    let emailSent = false;
    try {
      emailSent = await sendTeamInviteEmail({ delegate, owner, inviteUrl });
    } catch (mailErr) {
      console.error('[Team invite] Failed to send:', mailErr.message);
    }
    res.json({ success: true, emailSent, inviteUrl: emailSent ? null : inviteUrl, inviteExpiresAt: inviteExpires });
  } catch (err) {
    console.error('Resend team invite error:', err);
    res.status(500).json({ error: 'Failed to resend invite' });
  }
});

router.delete('/admin/users/:id/authorized-emails/:aeId', authMiddleware, adminMiddleware, (req, res) => {
  try {
    const delegate = db.prepare('SELECT * FROM authorized_emails WHERE id = ? AND user_id = ?').get(req.params.aeId, req.params.id);
    if (!delegate) return res.status(404).json({ error: 'Authorized email not found' });
    db.prepare('DELETE FROM authorized_emails WHERE id = ?').run(delegate.id);
    const owner = db.prepare('SELECT id, email, full_name FROM users WHERE id = ?').get(req.params.id);
    logActivity({ event_type: 'admin', title: 'Authorized email removed from ' + (owner ? (owner.full_name || owner.email) : 'account'), detail: delegate.email, user_id: req.params.id, user_name: owner && owner.full_name, user_email: owner && owner.email });
    res.json({ success: true });
  } catch (err) {
    console.error('Remove authorized email error:', err);
    res.status(500).json({ error: 'Failed to remove authorized email' });
  }
});

router.get('/admin/projects', authMiddleware, adminMiddleware, (req, res) => {
  const projects = db.prepare('SELECT p.*, u.full_name as client_name, u.email as client_email, COUNT(f.id) as file_count FROM projects p LEFT JOIN users u ON u.id = p.user_id LEFT JOIN files f ON f.project_id = p.id GROUP BY p.id ORDER BY p.created_at DESC').all();
  res.json(projects.map(p => ({ id: p.id, title: p.title, projectType: p.project_type, description: p.description, location: p.location, status: p.status, clientName: p.client_name, clientEmail: p.client_email, fileCount: p.file_count, createdAt: p.created_at })));
});

// "View as customer" — returns the exact project list the customer would see
// on their dashboard. Admin uses this to verify a freshly-uploaded job
// actually reaches the customer's portal (mirrors the GET /projects shape so
// the same UI can render it).
router.get('/admin/users/:userId/projects', authMiddleware, adminMiddleware, (req, res) => {
  const user = db.prepare('SELECT id, full_name, email, company FROM users WHERE id = ?').get(req.params.userId);
  if (!user) return res.status(404).json({ error: 'User not found' });
  const projects = db.prepare(`
    SELECT p.*,
           COUNT(DISTINCT f.id) AS file_count,
           COUNT(DISTINCT CASE WHEN d.is_latest = 1 THEN d.id END) AS deliverable_count
      FROM projects p
      LEFT JOIN files f ON f.project_id = p.id
      LEFT JOIN project_deliverables d ON d.project_id = p.id
     WHERE p.user_id = ?
     GROUP BY p.id
     ORDER BY COALESCE(p.updated_at, p.created_at) DESC
  `).all(user.id);
  res.json({
    user: { id: user.id, fullName: user.full_name, email: user.email, company: user.company },
    projects: projects.map(p => ({
      ...p,
      fullName: undefined,
      fileCount: p.file_count,
      deliverableCount: p.deliverable_count,
    })),
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// PROJECT ROUTES
// ═══════════════════════════════════════════════════════════════════════════════

router.get('/projects', authMiddleware, (req, res) => {
  // Order by most recent activity (deliverable upload bumps updated_at) so a
  // freshly-delivered job appears at the top of the customer's list instead of
  // being buried below older ones. deliverable_count exposes how many
  // current-version files the QS has sent back, so the dashboard can show a
  // "documents ready" indicator without a second round-trip per project.
  const projects = db.prepare(`
    SELECT p.*,
           COUNT(DISTINCT f.id) AS file_count,
           COUNT(DISTINCT CASE WHEN d.is_latest = 1 THEN d.id END) AS deliverable_count,
           (SELECT d2.filename
              FROM project_deliverables d2
             WHERE d2.project_id = p.id
               AND d2.kind = 'boq'
               AND d2.is_latest = 1
               AND (d2.filename LIKE '%.xlsx' OR d2.filename LIKE '%.xls')
             ORDER BY d2.version DESC, d2.created_at DESC
             LIMIT 1) AS boq_deliverable_filename
      FROM projects p
      LEFT JOIN files f ON f.project_id = p.id
      LEFT JOIN project_deliverables d ON d.project_id = p.id
     WHERE p.user_id = ?
     GROUP BY p.id
     ORDER BY COALESCE(p.updated_at, p.created_at) DESC
  `).all(req.user.id);
  res.json(projects.map(p => ({
    ...p,
    // Surface a delivered BOQ even when projects.boq_filename was never synced
    // (older uploads, or a BOQ sent alongside other docs). The "Got a BOQ?"
    // quote starter keys off this, so falling back to the delivered .xlsx keeps
    // the picker visible for every project that actually has a BOQ.
    boq_filename: p.boq_filename || p.boq_deliverable_filename || null,
    boq_deliverable_filename: undefined,
    fullName: undefined,
    fileCount: p.file_count,
    deliverableCount: p.deliverable_count,
  })));
});

router.get('/projects/:id', authMiddleware, (req, res) => {
  // Admins can view any project; customers only their own.
  const project = req.user.role === 'admin'
    ? db.prepare('SELECT * FROM projects WHERE id = ?').get(req.params.id)
    : db.prepare('SELECT * FROM projects WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id);
  if (!project) return res.status(404).json({ error: 'Project not found' });
  const files = db.prepare('SELECT * FROM files WHERE project_id = ? ORDER BY created_at DESC').all(project.id);
  // Include the owner's contact info so admins see exactly which customer
  // they're working on / sending docs to.
  const owner = db.prepare('SELECT full_name, email, company, phone FROM users WHERE id = ?').get(project.user_id);
  res.json({
    ...project,
    files,
    owner_name:    owner ? owner.full_name : null,
    owner_email:   owner ? owner.email     : null,
    owner_company: owner ? owner.company   : null,
    owner_phone:   owner ? owner.phone     : null,
  });
});

// PATCH /api/projects/:id — edit the project's own details after submission.
// The project type entered at submission (often just "Other") is what every
// downstream document prints — the Client Copy, the quote/estimate PDF and its
// public acceptance page — so the owner needs to be able to correct it without
// re-submitting the job. Only these plain text fields are editable here; the
// priced content lives elsewhere.
router.patch('/projects/:id', authMiddleware, (req, res) => {
  try {
    const project = req.user.role === 'admin'
      ? db.prepare('SELECT * FROM projects WHERE id = ?').get(req.params.id)
      : db.prepare('SELECT * FROM projects WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id);
    if (!project) return res.status(404).json({ error: 'Project not found' });

    const updates = [];
    const params = [];
    for (const field of ['title', 'project_type', 'location', 'description']) {
      if (!Object.prototype.hasOwnProperty.call(req.body, field)) continue;
      const raw = req.body[field];
      const value = raw == null ? '' : String(raw).trim().slice(0, field === 'description' ? 5000 : 200);
      // The title is what the documents are headed with — never blank it.
      if (field === 'title' && !value) return res.status(400).json({ error: 'Project title cannot be empty' });
      updates.push(field + ' = ?');
      params.push(value || null);
    }
    if (updates.length === 0) return res.json(project);

    params.push(project.id);
    db.prepare('UPDATE projects SET ' + updates.join(', ') + ', updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(...params);
    res.json(db.prepare('SELECT * FROM projects WHERE id = ?').get(project.id));
  } catch (err) {
    console.error('Update project error:', err);
    res.status(500).json({ error: 'Failed to update project' });
  }
});

router.post('/projects', authMiddleware, upload.array('drawings', 10), (req, res) => {
  try {
    const { title, projectType, description, location } = req.body;
    if (!title || !projectType) return res.status(400).json({ error: 'Project title and type are required' });
    // Legal gate — same as /submissions: acceptance is mandatory and recorded.
    if (req.body.terms_accepted !== 'true') {
      return res.status(400).json({ error: 'Please tick the box to accept the Terms & Conditions before submitting.' });
    }
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
    const planInfo = getUserPlanInfo(user);
    if (planInfo.atLimit) return res.status(403).json({ error: 'Monthly project limit reached', code: 'LIMIT_REACHED', usage: planInfo });
    const isPayg = req.body.payg === 'true' || planInfo.isPayg;
    const initialStatus = isPayg ? 'awaiting_payment' : 'submitted';
    const projectId = uuidv4();
    db.prepare('INSERT INTO projects (id, user_id, title, project_type, description, location, status, terms_accepted_at, terms_version) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(projectId, req.user.id, title, projectType, description || null, location || null, initialStatus, new Date().toISOString(), '2026-03-23');
    if (req.files && req.files.length > 0) {
      const insertFile = db.prepare('INSERT INTO files (id, project_id, filename, original_name, file_type, file_size) VALUES (?, ?, ?, ?, ?, ?)');
      for (const file of req.files) insertFile.run(uuidv4(), projectId, file.filename, file.originalname, path.extname(file.originalname).toLowerCase(), file.size);
    }
    const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId);
    const files = db.prepare('SELECT * FROM files WHERE project_id = ?').all(projectId);
    if (!isPayg && files.length > 0) emailOfficeAboutProject(project, user, files);
    const updatedPlanInfo = getUserPlanInfo(user);
    logActivity({ event_type: 'project_created', title: (user.full_name || user.email) + ' submitted a project', detail: title + (location ? ' — ' + location : '') + ' (' + (files.length || 0) + ' files)', user_id: user.id, user_name: user.full_name, user_email: user.email });
    notifyAdmin({ type: 'new_project', title: `New project: ${title}`, detail: (user.full_name || user.email) + (location ? ' — ' + location : '') + ' (' + (files.length || 0) + ' files)', icon: 'folder-plus' });
    res.status(201).json({ ...project, files, usage: updatedPlanInfo });
  } catch (err) {
    console.error('Create project error:', err);
    res.status(500).json({ error: 'Failed to create project' });
  }
});

router.post('/projects/:id/files', authMiddleware, upload.array('drawings', 10), (req, res) => {
  const project = db.prepare('SELECT * FROM projects WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id);
  if (!project) return res.status(404).json({ error: 'Project not found' });
  if (!req.files || req.files.length === 0) return res.status(400).json({ error: 'No files uploaded' });
  const insertFile = db.prepare('INSERT INTO files (id, project_id, filename, original_name, file_type, file_size) VALUES (?, ?, ?, ?, ?, ?)');
  const newFiles = [];
  for (const file of req.files) {
    const fileId = uuidv4();
    insertFile.run(fileId, project.id, file.filename, file.originalname, path.extname(file.originalname).toLowerCase(), file.size);
    newFiles.push({ id: fileId, filename: file.filename, originalName: file.originalname });
  }
  res.status(201).json({ files: newFiles });
});

router.post('/projects/:id/activate', authMiddleware, (req, res) => {
  try {
    const project = db.prepare('SELECT * FROM projects WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id);
    if (!project) return res.status(404).json({ error: 'Project not found' });
    if (project.status !== 'awaiting_payment') return res.json(project);
    db.prepare('UPDATE projects SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run('submitted', project.id);
    const updated = db.prepare('SELECT * FROM projects WHERE id = ?').get(project.id);
    const files = db.prepare('SELECT * FROM files WHERE project_id = ?').all(project.id);
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
    if (files.length > 0) emailOfficeAboutProject(updated, user, files);
    res.json({ ...updated, files });
  } catch (err) {
    console.error('Activate project error:', err);
    res.status(500).json({ error: 'Failed to activate project' });
  }
});

// ═══════════════════════════════════════════════════════════════════════════════
// USER MESSAGES (admin + client)
// ═══════════════════════════════════════════════════════════════════════════════

// Admin: send a message to a user
router.post('/admin/users/:id/message', authMiddleware, adminMiddleware, (req, res) => {
  try {
    const { id } = req.params;
    const { message } = req.body;
    if (!message || !message.trim()) {
      return res.status(400).json({ error: 'Message is required' });
    }
    const existing = db.prepare('SELECT id FROM users WHERE id = ?').get(id);
    if (!existing) return res.status(404).json({ error: 'User not found' });

    const msgId = uuidv4();
    db.prepare('INSERT INTO user_messages (id, user_id, message) VALUES (?, ?, ?)').run(msgId, id, message.trim());
    res.json({ id: msgId, message: message.trim() });
  } catch (err) {
    console.error('Send user message error:', err);
    res.status(500).json({ error: 'Failed to send message' });
  }
});

// Admin: get all messages for a user
router.get('/admin/users/:id/messages', authMiddleware, adminMiddleware, (req, res) => {
  try {
    const messages = db.prepare('SELECT * FROM user_messages WHERE user_id = ? ORDER BY created_at DESC').all(req.params.id);
    res.json({ messages });
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch messages' });
  }
});

// Admin: delete a message
router.delete('/admin/users/:id/messages/:msgId', authMiddleware, adminMiddleware, (req, res) => {
  try {
    db.prepare('DELETE FROM user_messages WHERE id = ? AND user_id = ?').run(req.params.msgId, req.params.id);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: 'Failed to delete message' });
  }
});

// Client: fetch active messages
router.get('/my-messages', authMiddleware, (req, res) => {
  try {
    const messages = db.prepare(
      'SELECT id, message, created_at FROM user_messages WHERE user_id = ? AND dismissed = 0 ORDER BY created_at DESC'
    ).all(req.user.id);
    res.json({ messages });
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch messages', messages: [] });
  }
});

router.put('/my-messages/:id/dismiss', authMiddleware, (req, res) => {
  try {
    db.prepare('UPDATE user_messages SET dismissed = 1 WHERE id = ? AND user_id = ?').run(req.params.id, req.user.id);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: 'Failed to dismiss message' });
  }
});

// ── Admin cost dashboard (Phase 7) ─────────────────────────────────────────
// Spend by model / action / user, cache hit-rate, and per-drawing-job cost,
// all derived from usage_log. No new infrastructure.
router.get('/admin/costs', authMiddleware, adminMiddleware, (req, res) => {
  try {
    const num = (v) => Number(v || 0);
    const day = "created_at >= date('now')";
    const month = "created_at >= date('now','start of month')";

    const period = (where) => db.prepare(
      `SELECT COALESCE(SUM(cost_estimate),0) AS cost, COUNT(*) AS calls FROM usage_log WHERE ${where}`
    ).get();

    const byModel = db.prepare(
      `SELECT COALESCE(model_used,'(unknown)') AS model, COALESCE(model_tier,'') AS tier,
              COUNT(*) AS calls, COALESCE(SUM(cost_estimate),0) AS cost,
              COALESCE(SUM(tokens_in),0) AS tokens_in, COALESCE(SUM(tokens_out),0) AS tokens_out
       FROM usage_log WHERE ${month} GROUP BY model_used, model_tier ORDER BY cost DESC`
    ).all();

    const byAction = db.prepare(
      `SELECT COALESCE(action,'(none)') AS action, COUNT(*) AS calls, COALESCE(SUM(cost_estimate),0) AS cost
       FROM usage_log WHERE ${month} GROUP BY action ORDER BY cost DESC`
    ).all();

    const byUser = db.prepare(
      `SELECT u.id AS user_id, COALESCE(u.email,'(unknown)') AS email, COALESCE(u.full_name,'') AS name,
              COUNT(*) AS calls, COALESCE(SUM(ul.cost_estimate),0) AS cost
       FROM usage_log ul LEFT JOIN users u ON u.id = ul.user_id
       WHERE ul.${month} GROUP BY ul.user_id ORDER BY cost DESC LIMIT 20`
    ).all();

    // Cache hit-rate = cached reads / total input tokens billed (read + write + uncached).
    const c = db.prepare(
      `SELECT COALESCE(SUM(cache_read_input_tokens),0) AS read,
              COALESCE(SUM(cache_creation_input_tokens),0) AS write,
              COALESCE(SUM(tokens_in),0) AS uncached
       FROM usage_log WHERE ${month}`
    ).get();
    const totalIn = num(c.read) + num(c.write) + num(c.uncached);
    const cache = {
      read_tokens: num(c.read), write_tokens: num(c.write), uncached_tokens: num(c.uncached),
      hit_rate: totalIn ? num(c.read) / totalIn : 0,
    };

    // Per-drawing-job: the deterministic pipeline cost (extraction + validation +
    // findings) divided by the number of jobs (one extraction_pass per job).
    const jobActions = "('extraction_pass','validation_pass','findings_pass')";
    const jobAgg = db.prepare(
      `SELECT COALESCE(SUM(cost_estimate),0) AS cost FROM usage_log WHERE ${month} AND action IN ${jobActions}`
    ).get();
    const jobCount = db.prepare(
      `SELECT COUNT(*) AS n FROM usage_log WHERE ${month} AND action='extraction_pass'`
    ).get().n;
    const perDrawingJob = {
      jobs: num(jobCount),
      estimate: jobCount ? num(jobAgg.cost) / num(jobCount) : 0,
    };

    res.json({
      today: period(day),
      month: period(month),
      byModel, byAction, byUser, cache, perDrawingJob,
      currency: 'USD',
    });
  } catch (err) {
    console.error('[admin/costs] error:', err.message);
    res.status(500).json({ error: 'Failed to load cost data' });
  }
});

// ── Client playbooks (Phase 10) ────────────────────────────────────────────
const playbooks = require('./playbooks');

// Get a user's playbook (migrating from legacy insights/rates on first access).
router.get('/admin/playbooks/:userId', authMiddleware, adminMiddleware, (req, res) => {
  try {
    let pb = playbooks.getPlaybook(db, req.params.userId);
    if (!pb) { playbooks.migrateFromLegacy(db, req.params.userId); pb = playbooks.getPlaybook(db, req.params.userId); }
    const row = db.prepare('SELECT version, updated_at FROM client_playbooks WHERE user_id=? ORDER BY version DESC LIMIT 1').get(req.params.userId);
    res.json({ playbook: pb || playbooks.defaultPlaybook(), version: row ? row.version : 0, updated_at: row ? row.updated_at : null });
  } catch (err) {
    console.error('[admin/playbooks] get error:', err.message);
    res.status(500).json({ error: 'Failed to load playbook' });
  }
});

// Save a corrected playbook as a new version.
router.put('/admin/playbooks/:userId', authMiddleware, adminMiddleware, (req, res) => {
  try {
    const pb = req.body && req.body.playbook;
    if (!pb || typeof pb !== 'object') return res.status(400).json({ error: 'playbook object required' });
    const saved = playbooks.savePlaybook(db, req.params.userId, pb);
    res.json({ ok: true, version: saved.version });
  } catch (err) {
    console.error('[admin/playbooks] save error:', err.message);
    res.status(500).json({ error: 'Failed to save playbook' });
  }
});

// ── Quality flywheel (Phase 11) ────────────────────────────────────────────
const flywheel = require('./flywheel');
const benchmarkStore = require('./benchmarkStore');

// Promote a delivered takeoff to a golden eval fixture (one click).
router.post('/admin/promote-fixture/:takeoffId', authMiddleware, adminMiddleware, (req, res) => {
  try {
    const tk = benchmarkStore.getTakeoffById(db, req.params.takeoffId);
    if (!tk) return res.status(404).json({ error: 'Takeoff not found' });
    const out = flywheel.promoteToFixture({
      jobId: tk.id, projectType: tk.project_type, location: tk.location,
      options: {}, items: tk.items || [],
    });
    res.json({ ok: true, ...out });
  } catch (err) {
    console.error('[admin/promote-fixture] error:', err.message);
    res.status(500).json({ error: 'Failed to promote fixture' });
  }
});

// Approval queue for nightly suggestions.
router.get('/admin/flywheel/suggestions', authMiddleware, adminMiddleware, (req, res) => {
  try { res.json({ suggestions: flywheel.listSuggestions(db, req.query.status || 'pending') }); }
  catch (err) { res.status(500).json({ error: 'Failed to load suggestions' }); }
});
router.post('/admin/flywheel/suggestions/:id/:action', authMiddleware, adminMiddleware, (req, res) => {
  try {
    const action = req.params.action === 'approve' ? 'approved' : 'rejected';
    flywheel.setSuggestionStatus(db, req.params.id, action);
    res.json({ ok: true, status: action });
  } catch (err) { res.status(500).json({ error: 'Failed to update suggestion' }); }
});

// Manually trigger the nightly suggestion run (also call from a scheduler).
router.post('/admin/flywheel/run', authMiddleware, adminMiddleware, async (req, res) => {
  try { res.json(await flywheel.generateSuggestions(db, {})); }
  catch (err) { res.status(500).json({ error: 'Failed to run flywheel' }); }
});

module.exports = router;
// Portal-branded transactional mail ("AI QS" sender) — reused by other route
// modules (e.g. the suitability-survey trial invite) so there's one SMTP path.
module.exports.sendEmail = sendEmail;
// Admin bell notifications, same table the header bell reads — reused by other
// route modules (e.g. the suitability-survey completion alert).
module.exports.notifyAdmin = notifyAdmin;
// One-shot sign-in links (the "your job is ready" email for an account that
// has never set a password) and accounts made for website enquiries.
module.exports.issueMagicLink = issueMagicLink;
module.exports.createClientAccount = createClientAccount;
