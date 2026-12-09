// ═══════════════════════════════════════════════════════════════════════════════
// CONNECT YOUR EMAIL — server/emailConnection.js
//
// How a builder emails their clients — quotes, contracts, invoices, variations
// and reminders — from their OWN mailbox (Gmail / Google Workspace, Outlook /
// Microsoft 365, or any mailbox by SMTP). It is the only way: client email
// never goes out from the platform's address. The client sees the builder's
// real address in "From", and the email lands in the builder's Sent folder.
//
// Flow (same shape as the Xero connection in xeroClient.js):
//   1. POST /api/email-connection/connect      → { url } to send the builder to
//                                                 Google / Microsoft
//   2. GET  /api/email-connection/callback/:p  → swap the code for tokens, save
//   3. mailer.sendMail()                        → uses the connected mailbox for
//                                                 every builder-branded email
//
// Scopes are send-only: Gmail `gmail.send`, Microsoft Graph `Mail.Send`. The
// portal can never read the builder's inbox.
//
// Tokens are encrypted at rest (AES-256-GCM, key from EMAIL_TOKEN_KEY, else
// derived from JWT_SECRET). If the key changes, the stored tokens can no longer
// be opened and the connection simply asks to be reconnected.
//
// If a send through the connected mailbox fails, that email is not sent
// (mailer.js never uses the platform's address for client email) and the
// builder is told once to reconnect (see markNeedsReconnect).
//
// Any other mailbox (iCloud, Yahoo, BT, Virgin Media, their own domain at
// IONOS / GoDaddy / Hostinger / Zoho / Fastmail / cPanel hosting, or Gmail
// with an app password): provider 'smtp'. The builder types their address and
// password (an app password where the provider wants one); the server is found
// from the address (presets, then the domain's MX records), the login is
// checked before anything is saved, and the login is sealed the same way as
// the tokens. Microsoft has switched off password sign-in for sending, so
// Outlook / Hotmail / Microsoft 365 addresses are pointed at "Connect Outlook".
// SMTP only ever connects to a public address, over TLS.
// ═══════════════════════════════════════════════════════════════════════════════

const crypto = require('crypto');
const dns = require('dns');
const net = require('net');
const nodemailer = require('nodemailer');
const MailComposer = require('nodemailer/lib/mail-composer');
const db = require('./database'); // table: email_connections (database.js)

function portalBaseUrl() {
  return (process.env.PORTAL_BASE_URL || process.env.PORTAL_URL || 'https://aiqs-portal.onrender.com').replace(/\/+$/, '');
}

const GMAIL_SEND_SCOPE = 'https://www.googleapis.com/auth/gmail.send';

// Env is read when used (not at require time) so tests and a redeploy with new
// keys both behave.
const PROVIDERS = {
  google: {
    label: 'Gmail',
    // A separate Google Cloud client can be used for mail; otherwise the
    // sign-in client (GOOGLE_CLIENT_ID) is reused with one more scope.
    clientId: () => process.env.GMAIL_CLIENT_ID || process.env.GOOGLE_CLIENT_ID || '',
    clientSecret: () => process.env.GMAIL_CLIENT_SECRET || process.env.GOOGLE_CLIENT_SECRET || '',
    authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenUrl: 'https://oauth2.googleapis.com/token',
    scopes: ['openid', 'email', GMAIL_SEND_SCOPE],
    // offline + consent: Google only hands out a refresh token on a forced
    // consent screen, and without one the connection dies after an hour.
    authParams: { access_type: 'offline', prompt: 'consent' },
  },
  microsoft: {
    label: 'Outlook',
    clientId: () => process.env.MICROSOFT_CLIENT_ID || '',
    clientSecret: () => process.env.MICROSOFT_CLIENT_SECRET || '',
    // 'common' accepts work/school (Microsoft 365) and personal
    // (outlook.com / hotmail / live) accounts.
    authorizeUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
    tokenUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
    scopes: ['openid', 'email', 'offline_access', 'https://graph.microsoft.com/Mail.Send', 'https://graph.microsoft.com/User.Read'],
    authParams: { response_mode: 'query', prompt: 'select_account' },
  },
};

function isProvider(p) {
  return Object.prototype.hasOwnProperty.call(PROVIDERS, p);
}

// Anything mail can go out through: an OAuth provider or the builder's own SMTP login.
const SMTP = 'smtp';
function isSender(p) {
  return isProvider(p) || p === SMTP;
}

function isConfigured(provider) {
  const p = PROVIDERS[provider];
  return !!(p && p.clientId() && p.clientSecret() && tokenKey());
}

function redirectUri(provider) {
  return portalBaseUrl() + '/api/email-connection/callback/' + provider;
}

class EmailConnectionError extends Error {
  constructor(message, code, { reconnect = false } = {}) {
    super(message);
    this.code = code;
    this.reconnect = reconnect;
  }
}

// ─── Token encryption ─────────────────────────────────────────────────────────

function tokenKey() {
  const raw = process.env.EMAIL_TOKEN_KEY || process.env.JWT_SECRET ||
    (process.env.NODE_ENV === 'production' ? '' : 'dev-secret-change-in-production');
  if (!raw) return null;
  return crypto.createHash('sha256').update('aiqs-email-connection:' + raw).digest();
}

function seal(plain) {
  const key = tokenKey();
  if (!key) throw new EmailConnectionError('No encryption key is set on the server.', 'NO_KEY');
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  return ['v1', iv.toString('base64'), cipher.getAuthTag().toString('base64'), ct.toString('base64')].join(':');
}

function unseal(sealed) {
  const key = tokenKey();
  const parts = String(sealed || '').split(':');
  if (!key || parts.length !== 4 || parts[0] !== 'v1') {
    throw new EmailConnectionError('Stored email credentials could not be read.', 'UNREADABLE', { reconnect: true });
  }
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(parts[1], 'base64'));
    decipher.setAuthTag(Buffer.from(parts[2], 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(parts[3], 'base64')), decipher.final()]).toString('utf8');
  } catch (e) {
    throw new EmailConnectionError('Stored email credentials could not be read.', 'UNREADABLE', { reconnect: true });
  }
}

// ─── PKCE ─────────────────────────────────────────────────────────────────────
// The verifier lives in an httpOnly cookie on the browser that started the
// connect (see emailConnectionRoutes.js). Only that browser can finish the
// exchange, so a connect link can't be forwarded to someone else to attach
// THEIR mailbox to the sender's account.

function base64url(buf) {
  return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function newVerifier() {
  return base64url(crypto.randomBytes(32));
}

function challengeFor(verifier) {
  return base64url(crypto.createHash('sha256').update(String(verifier)).digest());
}

function authorizeUrl(provider, { state, verifier }) {
  const p = PROVIDERS[provider];
  const params = {
    client_id: p.clientId(),
    redirect_uri: redirectUri(provider),
    response_type: 'code',
    scope: p.scopes.join(' '),
    state,
    code_challenge: challengeFor(verifier),
    code_challenge_method: 'S256',
    ...p.authParams,
  };
  // encodeURIComponent → spaces as %20, which every provider accepts.
  const qs = Object.entries(params).map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v)).join('&');
  return p.authorizeUrl + '?' + qs;
}

// ─── Token exchange / refresh ─────────────────────────────────────────────────

// Refusals about OUR app, not the builder's grant: a wrong or expired client
// secret, an app that was deleted or disabled. Every builder's connection is
// still good — only the platform's credentials need fixing — so these never
// ask the builder to reconnect; the admin is told instead.
const APP_ERRORS = new Set(['invalid_client', 'unauthorized_client']);
const APP_AADSTS = /AADSTS(7000215|7000222|700016|7000218|700027|50012)\b/;
function isAppProblem(code, description) {
  return APP_ERRORS.has(code) || APP_AADSTS.test(String(description || ''));
}

async function tokenRequest(provider, body) {
  const p = PROVIDERS[provider];
  const res = await fetch(p.tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: p.clientId(), client_secret: p.clientSecret(), ...body }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) {
    const code = data.error || ('http_' + res.status);
    const detail = String(data.error_description || code);
    if (isAppProblem(code, detail)) {
      alertAppProblem(provider, detail);
      const err = new EmailConnectionError(
        p.label + ' sending isn\'t working on our side just now — we\'ve been told and are fixing it. This email was not sent: copy the link and send it yourself for now.',
        'APP_MISCONFIGURED'
      );
      err.detail = detail.slice(0, 300);
      throw err;
    }
    // invalid_grant = the refresh token was revoked, expired, or the password
    // changed. Nothing to retry — the builder has to connect again.
    const reconnect = code === 'invalid_grant';
    throw new EmailConnectionError(
      (p.label + ' sign-in failed: ' + detail).slice(0, 300),
      reconnect ? 'NEEDS_RECONNECT' : 'TOKEN_FAILED',
      { reconnect }
    );
  }
  return data;
}

// Tell the admin that a provider's app credentials were refused — at most
// once every six hours per provider, never per send.
const APP_ALERT_EVERY_MS = 6 * 60 * 60 * 1000;
const lastAppAlert = new Map();
// The same admin address every other platform alert goes to.
function adminAddress() {
  return require('./creditNotifications').ADMIN_EMAIL;
}
function alertAppProblem(provider, detail) {
  const now = Date.now();
  if (now - (lastAppAlert.get(provider) || 0) < APP_ALERT_EVERY_MS) return;
  lastAppAlert.set(provider, now);
  const p = PROVIDERS[provider] || {};
  const fix = provider === 'microsoft'
    ? 'In entra.microsoft.com → App registrations → the AI QS app → Certificates & secrets, make a new client secret and put its Value (not the Secret ID) into MICROSOFT_CLIENT_SECRET on Render. Check MICROSOFT_CLIENT_ID matches the app\'s Application (client) ID.'
    : 'In Google Cloud → APIs & Services → Credentials, check the OAuth client still exists and its secret matches ' + (process.env.GMAIL_CLIENT_ID ? 'GMAIL_CLIENT_SECRET' : 'GOOGLE_CLIENT_SECRET') + ' on Render.';
  console.error('[EmailConnection] ' + provider + ' app credentials refused: ' + detail);
  try {
    const mailer = require('./mailer');
    mailer.sendMail({
      platform: true,
      type: 'email_app_problem',
      to: adminAddress(),
      subject: (p.label || provider) + ' sending is down: the app\'s credentials were refused',
      heading: (p.label || provider) + ' refused the portal\'s app credentials',
      paragraphs: [
        'Builders who connected ' + (p.label || provider) + ' cannot send to their clients until this is fixed. Their connections are fine — nobody needs to reconnect once the app is put right.',
        'What ' + (p.label || provider) + ' said: ' + String(detail).slice(0, 400),
        fix,
        'After changing it on Render, redeploy, then send yourself a test email from Branding → Sending email.',
      ],
    }).catch(() => {});
  } catch (e) { /* the log line above stands */ }
}

function decodeJwtPayload(token) {
  try {
    const part = String(token || '').split('.')[1];
    return JSON.parse(Buffer.from(part.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
  } catch (e) {
    return {};
  }
}

// Which mailbox did they connect? Google: the id_token that came straight
// back from Google's token endpoint over TLS. Microsoft: Graph /me (personal
// accounts often carry no email claim in the id_token).
async function mailboxAddress(provider, data) {
  if (provider === 'google') {
    const claims = decodeJwtPayload(data.id_token);
    if (claims.email && claims.email_verified !== false) return String(claims.email).toLowerCase();
    const res = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
      headers: { Authorization: 'Bearer ' + data.access_token },
    });
    const info = await res.json().catch(() => ({}));
    return info.email ? String(info.email).toLowerCase() : null;
  }
  const res = await fetch('https://graph.microsoft.com/v1.0/me?$select=mail,userPrincipalName', {
    headers: { Authorization: 'Bearer ' + data.access_token },
  });
  const me = await res.json().catch(() => ({}));
  const addr = me.mail || me.userPrincipalName || decodeJwtPayload(data.id_token).email;
  return addr && String(addr).includes('@') ? String(addr).toLowerCase() : null;
}

function grantedSend(provider, data) {
  const granted = String(data.scope || '').toLowerCase();
  // Google lets the user untick individual permissions on the consent screen.
  if (provider === 'google') return granted.split(/\s+/).includes(GMAIL_SEND_SCOPE);
  return /(^|[\s/])mail\.send(\s|$)/.test(granted);
}

// Called by the OAuth callback. Saves (or replaces) the builder's connection.
async function connect(userId, provider, code, verifier) {
  if (!isProvider(provider)) throw new EmailConnectionError('Unknown email provider.', 'BAD_PROVIDER');
  const data = await tokenRequest(provider, {
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirectUri(provider),
    code_verifier: verifier,
  });
  if (!grantedSend(provider, data)) {
    throw new EmailConnectionError('Permission to send email was not granted.', 'SCOPE_MISSING');
  }
  if (!data.refresh_token) {
    throw new EmailConnectionError('No long-term access was granted. Please try connecting again.', 'NO_REFRESH_TOKEN');
  }
  const email = await mailboxAddress(provider, data);
  if (!email) throw new EmailConnectionError('Could not read the email address of that account.', 'NO_EMAIL');

  const expiry = Date.now() + (Number(data.expires_in) || 3600) * 1000;
  db.prepare(`
    INSERT INTO email_connections (user_id, provider, email, refresh_token, access_token, token_expiry, status, last_error, connected_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, 'active', NULL, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
    ON CONFLICT(user_id) DO UPDATE SET
      provider = excluded.provider, email = excluded.email,
      refresh_token = excluded.refresh_token, access_token = excluded.access_token,
      token_expiry = excluded.token_expiry, status = 'active', last_error = NULL,
      connected_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
  `).run(userId, provider, email, seal(data.refresh_token), seal(data.access_token), expiry);
  return { provider, email };
}

function getConnection(userId) {
  if (!userId) return null;
  return db.prepare('SELECT * FROM email_connections WHERE user_id = ?').get(userId) || null;
}

// The connection mailer.js sends a builder's client email through, or null —
// in which case that email is not sent (never from the platform's address).
function getActive(userId) {
  const row = getConnection(userId);
  return row && row.status === 'active' && isSender(row.provider) ? row : null;
}

// Returns true when this call flipped a working connection to broken, so the
// caller tells the builder once rather than on every failed send.
function markNeedsReconnect(userId, reason) {
  const r = db.prepare(
    "UPDATE email_connections SET status = 'needs_reconnect', last_error = ?, access_token = NULL, updated_at = CURRENT_TIMESTAMP WHERE user_id = ? AND status = 'active'"
  ).run(String(reason || '').slice(0, 300) || null, userId);
  return r.changes > 0;
}

const refreshing = new Map(); // userId → Promise<string>, so parallel sends refresh once

async function accessToken(conn, { force = false } = {}) {
  if (!force && conn.access_token && Number(conn.token_expiry) > Date.now() + 60 * 1000) {
    return unseal(conn.access_token);
  }
  if (refreshing.has(conn.user_id)) return refreshing.get(conn.user_id);
  const job = (async () => {
    const body = { grant_type: 'refresh_token', refresh_token: unseal(conn.refresh_token) };
    if (conn.provider === 'microsoft') body.scope = PROVIDERS.microsoft.scopes.join(' ');
    const data = await tokenRequest(conn.provider, body);
    const expiry = Date.now() + (Number(data.expires_in) || 3600) * 1000;
    const sealedAccess = seal(data.access_token);
    // Microsoft rotates the refresh token on every refresh; Google usually
    // keeps the old one and sends none back.
    const sealedRefresh = data.refresh_token ? seal(data.refresh_token) : conn.refresh_token;
    db.prepare(
      'UPDATE email_connections SET access_token = ?, refresh_token = ?, token_expiry = ?, updated_at = CURRENT_TIMESTAMP WHERE user_id = ?'
    ).run(sealedAccess, sealedRefresh, expiry, conn.user_id);
    conn.access_token = sealedAccess;
    conn.refresh_token = sealedRefresh;
    conn.token_expiry = expiry;
    return data.access_token;
  })();
  refreshing.set(conn.user_id, job);
  try {
    return await job;
  } finally {
    refreshing.delete(conn.user_id);
  }
}

// ─── Sending ──────────────────────────────────────────────────────────────────

// Nodemailer-style message → RFC 822 bytes. Same composer nodemailer's SMTP
// transport uses, so attachments, the inline logo (cid) and the text/html
// alternative come out exactly as before.
function buildMime(mail) {
  return new Promise((resolve, reject) => {
    new MailComposer(mail).compile().build((err, message) => (err ? reject(err) : resolve(message)));
  });
}

function deliver(provider, token, raw) {
  if (provider === 'google') {
    // The media-upload endpoint takes the raw message (up to 35 MB) without
    // base64-wrapping it in JSON. Gmail files it in the builder's Sent folder.
    return fetch('https://gmail.googleapis.com/upload/gmail/v1/users/me/messages/send?uploadType=media', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'message/rfc822' },
      body: raw,
    });
  }
  // Graph accepts a whole MIME message as base64 text and saves it to Sent Items.
  return fetch('https://graph.microsoft.com/v1.0/me/sendMail', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'text/plain' },
    body: raw.toString('base64'),
  });
}

async function errorDetail(res) {
  const text = await res.text().catch(() => '');
  try {
    const j = JSON.parse(text);
    const e = j.error || {};
    return String(e.message || e.code || j.error_description || text).slice(0, 300);
  } catch (_) {
    return text.slice(0, 300) || ('HTTP ' + res.status);
  }
}

// Throws EmailConnectionError; err.reconnect says whether the builder needs to
// connect again (revoked / permission removed) or it was a passing failure.
async function sendViaConnection(conn, mail) {
  if (conn.provider === SMTP) return sendViaSmtp(conn, mail);
  const label = (PROVIDERS[conn.provider] || {}).label || 'Email';
  const raw = await buildMime(mail);
  let token = await accessToken(conn);
  let res = await deliver(conn.provider, token, raw);
  if (res.status === 401) {
    // The token can be revoked before it expires — refresh once and retry.
    token = await accessToken(conn, { force: true });
    res = await deliver(conn.provider, token, raw);
  }
  if (res.ok) {
    db.prepare('UPDATE email_connections SET last_sent_at = CURRENT_TIMESTAMP WHERE user_id = ?').run(conn.user_id);
    return;
  }
  const detail = await errorDetail(res);
  const throttled = res.status === 429 || /rate ?limit|limitexceeded|quota|throttl/i.test(detail);
  const reconnect = !throttled && (res.status === 401 || res.status === 403);
  throw new EmailConnectionError(label + ' refused the email: ' + detail, reconnect ? 'NEEDS_RECONNECT' : 'SEND_FAILED', { reconnect });
}


// ─── Any other mailbox: the builder's own SMTP login ──────────────────────────

const SMTP_PORTS = [465, 587, 2525, 25];
const MICROSOFT_DOMAINS = new Set(['outlook.com', 'outlook.co.uk', 'hotmail.com', 'hotmail.co.uk', 'live.com', 'live.co.uk', 'msn.com', 'windowslive.com']);
const MICROSOFT_MESSAGE = 'Microsoft (Outlook, Hotmail and Microsoft 365) no longer lets apps send with a password. Use "Connect Outlook" instead.';

// By the address itself, then by where the domain's mail goes (MX).
const SMTP_PRESETS = [
  { name: 'Gmail', host: 'smtp.gmail.com', port: 465, domains: ['gmail.com', 'googlemail.com'], mx: ['google.com', 'googlemail.com'], appPassword: 'https://myaccount.google.com/apppasswords', savesSent: true },
  { name: 'iCloud Mail', host: 'smtp.mail.me.com', port: 587, domains: ['icloud.com', 'me.com', 'mac.com'], mx: ['icloud.com'], appPassword: 'https://account.apple.com/account/manage' },
  { name: 'Yahoo Mail', host: 'smtp.mail.yahoo.com', port: 465, domains: ['yahoo.com', 'yahoo.co.uk', 'ymail.com', 'rocketmail.com'], mx: ['yahoodns.net'], appPassword: 'https://login.yahoo.com/account/security' },
  { name: 'AOL Mail', host: 'smtp.aol.com', port: 465, domains: ['aol.com', 'aol.co.uk', 'aim.com'], appPassword: 'https://login.aol.com/account/security' },
  { name: 'BT Mail', host: 'mail.btinternet.com', port: 465, domains: ['btinternet.com', 'btopenworld.com', 'talk21.com'] },
  { name: 'Virgin Media Mail', host: 'smtp.virginmedia.com', port: 465, domains: ['virginmedia.com', 'ntlworld.com', 'blueyonder.co.uk', 'virgin.net'] },
  { name: 'Zoho Mail', host: 'smtp.zoho.eu', port: 465, domains: ['zoho.eu', 'zohomail.eu'], mx: ['zoho.eu'] },
  { name: 'Zoho Mail', host: 'smtp.zoho.com', port: 465, domains: ['zoho.com', 'zohomail.com'], mx: ['zoho.com'] },
  { name: 'Fastmail', host: 'smtp.fastmail.com', port: 465, domains: ['fastmail.com', 'fastmail.fm'], mx: ['messagingengine.com'], appPassword: 'https://app.fastmail.com/settings/security/apps' },
  { name: 'IONOS', host: 'smtp.ionos.co.uk', port: 465, mx: ['ionos.co.uk'] },
  { name: 'IONOS', host: 'smtp.ionos.com', port: 465, mx: ['ionos.com', 'ionos.de'] },
  { name: 'GoDaddy', host: 'smtpout.secureserver.net', port: 465, mx: ['secureserver.net'] },
  { name: 'Hostinger', host: 'smtp.hostinger.com', port: 465, mx: ['hostinger.com'] },
];

// Tests swap DNS and allow a local server; nothing else touches these.
const hooks = { resolveMx: (d) => dns.promises.resolveMx(d), lookup: (h) => dns.promises.lookup(h, { all: true }), allowPrivate: false };

function withTimeout(promise, ms) {
  let t;
  return Promise.race([promise, new Promise((_, reject) => { t = setTimeout(() => reject(Object.assign(new Error('timed out'), { code: 'ETIMEOUT' })), ms); })])
    .finally(() => clearTimeout(t));
}

function under(host, suffix) {
  const h = String(host || '').toLowerCase().replace(/\.$/, '');
  return h === suffix || h.endsWith('.' + suffix);
}

function domainOf(email) {
  return String(email || '').split('@').pop().trim().toLowerCase();
}

// What we know about sending from this address: a preset, Microsoft, or a guess.
async function detectSmtp(email) {
  const domain = domainOf(email);
  if (!domain || !domain.includes('.')) return { name: null, host: '', port: 465, guessed: true };
  if (MICROSOFT_DOMAINS.has(domain)) return { microsoft: true, name: 'Outlook' };
  let preset = SMTP_PRESETS.find((p) => (p.domains || []).includes(domain));
  if (!preset) {
    let mx = [];
    try { mx = (await withTimeout(hooks.resolveMx(domain), 4000)).sort((a, b) => a.priority - b.priority).map((r) => r.exchange); } catch (e) { mx = []; }
    if (mx.some((h) => under(h, 'protection.outlook.com') || under(h, 'outlook.com'))) return { microsoft: true, name: 'Microsoft 365' };
    preset = SMTP_PRESETS.find((p) => (p.mx || []).some((m) => mx.some((h) => under(h, m))));
  }
  if (preset) return { name: preset.name, host: preset.host, port: preset.port, app_password: preset.appPassword || null, guessed: false };
  // Most web hosts (cPanel, Plesk) answer at mail.<domain>.
  return { name: null, host: 'mail.' + domain, port: 465, guessed: true };
}

const blocked = new net.BlockList();
for (const [a, p] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3]]) blocked.addSubnet(a, p, 'ipv4');
for (const [a, p] of [['::', 127], ['fc00::', 7], ['fe80::', 10], ['64:ff9b::', 96]]) blocked.addSubnet(a, p, 'ipv6');
function isPrivateAddress(ip) {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped) return blocked.check(mapped[1], 'ipv4');
  return blocked.check(ip, net.isIPv6(ip) ? 'ipv6' : 'ipv4');
}

// The server's public address, looked up once and used for the connection
// (so a name that changes to an internal address between check and use
// cannot reach inside the network). TLS still checks the certificate against
// the name.
async function publicAddress(host) {
  const h = String(host || '').trim().toLowerCase();
  if (!/^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(h)) {
    throw new EmailConnectionError('That mail server name does not look right (e.g. smtp.example.co.uk).', 'BAD_HOST');
  }
  let found = [];
  try { found = await withTimeout(hooks.lookup(h), 5000); } catch (e) { found = []; }
  if (!found.length) throw new EmailConnectionError('Could not find the mail server ' + h + '. Check the server name.', 'NO_CONNECTION');
  const usable = found.filter((a) => hooks.allowPrivate || !isPrivateAddress(a.address));
  if (!usable.length) throw new EmailConnectionError('That mail server is not on the public internet.', 'BAD_HOST');
  return (usable.find((a) => a.family === 4) || usable[0]).address;
}

function smtpTransport(creds, address) {
  return nodemailer.createTransport({
    host: address,
    port: creds.port,
    secure: creds.port === 465,
    requireTLS: creds.port !== 465, // never send the password unencrypted
    auth: { user: creds.user, pass: creds.pass },
    tls: { servername: creds.host, minVersion: 'TLSv1.2' },
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 30000,
  });
}

function smtpError(err, creds, detected = {}) {
  const where = creds.name || creds.host;
  const code = String((err && err.code) || '');
  const said = String((err && (err.response || err.message)) || '').replace(/\s+/g, ' ').slice(0, 200);
  if (code === 'EAUTH' || err.responseCode === 534 || err.responseCode === 535) {
    const appPw = detected.app_password || (SMTP_PRESETS.find((p) => p.host === creds.host) || {}).appPassword;
    const e = new EmailConnectionError(
      appPw
        ? where + ' turned down the password. It needs an app password — a special password just for AI QS, not the one you sign in with.'
        : where + ' turned down that email address and password.' + (/app.?specific|application.?specific/i.test(said) ? ' It wants an app password.' : ''),
      'AUTH_FAILED',
      { reconnect: true }
    );
    e.help = appPw || null;
    return e;
  }
  if (/^(ETIMEDOUT|ETIMEOUT|ECONNECTION|ECONNREFUSED|ECONNRESET|ESOCKET|EDNS|ENOTFOUND|EHOSTUNREACH|ENETUNREACH)$/.test(code)) {
    return new EmailConnectionError('Could not connect to ' + creds.host + ' on port ' + creds.port + '. Check the server settings (your email provider lists them).', 'NO_CONNECTION');
  }
  if (code === 'ETLS' || /certificate|TLS|SSL/i.test(said)) {
    return new EmailConnectionError(creds.host + ' did not offer a secure connection on port ' + creds.port + '. Try port ' + (creds.port === 465 ? 587 : 465) + '.', 'NO_TLS');
  }
  return new EmailConnectionError(where + ' refused the email: ' + (said || code || 'unknown error'), 'SEND_FAILED');
}

function readSmtp(conn) {
  try {
    const c = JSON.parse(unseal(conn.refresh_token));
    if (c && c.host && c.port && c.user && c.pass) return c;
  } catch (e) { /* fall through */ }
  throw new EmailConnectionError('Stored email login could not be read.', 'UNREADABLE', { reconnect: true });
}

// Checks the login with the server, then saves it (sealed). Throws
// EmailConnectionError (code, message, help) for the form to show.
async function connectSmtp(userId, input = {}) {
  const email = String(input.email || '').trim().toLowerCase().slice(0, 160);
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new EmailConnectionError('Enter the email address you want to send from.', 'BAD_EMAIL');
  const pass = String(input.password || '');
  if (!pass.trim() || pass.length > 256) throw new EmailConnectionError('Enter the password for ' + email + '.', 'NO_PASSWORD');
  if (!tokenKey()) throw new EmailConnectionError('No encryption key is set on the server.', 'NO_KEY');
  const detected = await detectSmtp(email);
  const manualHost = String(input.host || '').trim().toLowerCase();
  if (detected.microsoft && !manualHost) {
    const e = new EmailConnectionError(MICROSOFT_MESSAGE, 'USE_MICROSOFT');
    e.microsoft = true;
    throw e;
  }
  const host = manualHost || detected.host;
  const port = input.port ? Number(input.port) : detected.port;
  if (!SMTP_PORTS.includes(port)) throw new EmailConnectionError('Use port 465 or 587 — your email provider says which.', 'BAD_PORT');
  const user = String(input.username || '').trim().slice(0, 160) || email;
  const preset = SMTP_PRESETS.find((p) => p.host === host);
  const creds = { host, port, user, pass, name: (preset && preset.name) || (manualHost ? null : detected.name) || null };

  const address = await publicAddress(host);
  const transport = smtpTransport(creds, address);
  try {
    await transport.verify();
  } catch (err) {
    throw smtpError(err, creds, detected);
  } finally {
    if (transport.close) transport.close();
  }

  db.prepare(`
    INSERT INTO email_connections (user_id, provider, email, refresh_token, access_token, token_expiry, status, last_error, connected_at, updated_at)
    VALUES (?, 'smtp', ?, ?, NULL, NULL, 'active', NULL, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
    ON CONFLICT(user_id) DO UPDATE SET
      provider = 'smtp', email = excluded.email,
      refresh_token = excluded.refresh_token, access_token = NULL,
      token_expiry = NULL, status = 'active', last_error = NULL,
      connected_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
  `).run(userId, email, seal(JSON.stringify(creds)));
  return { provider: SMTP, email, name: creds.name, host: creds.host };
}

async function sendViaSmtp(conn, mail) {
  const creds = readSmtp(conn);
  const address = await publicAddress(creds.host);
  const transport = smtpTransport(creds, address);
  try {
    await transport.sendMail(mail);
  } catch (err) {
    throw smtpError(err, creds);
  } finally {
    if (transport.close) transport.close();
  }
  db.prepare('UPDATE email_connections SET last_sent_at = CURRENT_TIMESTAMP WHERE user_id = ?').run(conn.user_id);
}

// The name the builder knows the mailbox by ('Gmail', 'iCloud Mail', or the
// server), and whether their provider keeps a copy in Sent.
function smtpSummary(row) {
  try {
    const c = JSON.parse(unseal(row.refresh_token));
    const preset = SMTP_PRESETS.find((p) => p.host === c.host) || {};
    return { label: c.name || c.host, host: c.host, saves_sent: !!preset.savesSent };
  } catch (e) {
    return { label: 'your email', host: null, saves_sent: false };
  }
}

// ─── Status / disconnect ──────────────────────────────────────────────────────

function status(userId) {
  const row = getConnection(userId);
  const providers = {};
  for (const [key, p] of Object.entries(PROVIDERS)) providers[key] = { label: p.label, configured: isConfigured(key) };
  // Needs nothing set up beyond the key the tokens are sealed with.
  providers[SMTP] = { label: 'Other email', configured: !!tokenKey() };
  const smtp = row && row.provider === SMTP ? smtpSummary(row) : null;
  return {
    providers,
    connection: row ? {
      provider: row.provider,
      label: smtp ? smtp.label : (PROVIDERS[row.provider] || {}).label || row.provider,
      server: smtp ? smtp.host : null,
      saves_sent: smtp ? smtp.saves_sent : true,
      email: row.email,
      status: row.status,
      last_error: row.last_error || null,
      connected_at: row.connected_at || null,
      last_sent_at: row.last_sent_at || null,
    } : null,
  };
}

async function disconnect(userId) {
  const row = getConnection(userId);
  if (!row) return { ok: true };
  db.prepare('DELETE FROM email_connections WHERE user_id = ?').run(userId);
  // Best effort: tell Google to drop the grant too. Microsoft has no revoke
  // endpoint for a single app grant; the builder can remove it at
  // account.microsoft.com → Privacy → Apps and services.
  if (row.provider === 'google') {
    try {
      await fetch('https://oauth2.googleapis.com/revoke', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ token: unseal(row.refresh_token) }),
      });
    } catch (e) { /* already gone, or unreadable — the row is deleted either way */ }
  }
  return { ok: true };
}

module.exports = {
  PROVIDERS,
  EmailConnectionError,
  SMTP,
  isProvider,
  isSender,
  isConfigured,
  detectSmtp,
  connectSmtp,
  redirectUri,
  newVerifier,
  challengeFor,
  authorizeUrl,
  connect,
  getConnection,
  getActive,
  markNeedsReconnect,
  sendViaConnection,
  buildMime,
  status,
  disconnect,
  isAppProblem,
  // exposed for tests
  _resetAppAlerts: () => lastAppAlert.clear(),
  _seal: seal,
  _unseal: unseal,
  _hooks: hooks,
  _isPrivateAddress: isPrivateAddress,
};
