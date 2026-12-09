import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useSearchParams, useLocation } from 'react-router-dom';
import { Browser } from '@capacitor/browser';
import { apiFetch, portalOrigin } from '../utils/api';
import { isNative } from '../native/platform';
import { openExternal } from '../native/openExternal';
import { Button, Card, Banner, Badge, Field, Input, Select, useToast } from '../ui';
import { MailIcon } from './Icons';

/**
 * "Send from your own email" — so quotes, contracts, invoices, variations and
 * reminders go out from the builder's own address (server/emailConnection.js).
 * Without a connection NOTHING is emailed to their clients — AI QS never
 * sends a builder's client email from its own address. They share the link
 * themselves (copy, WhatsApp, text) until they connect.
 *
 *  - Gmail / Google Workspace and Outlook / Microsoft 365: one-click sign-in
 *    (when the portal has them switched on).
 *  - Any other mailbox — iCloud, Yahoo, BT, Virgin Media, their own domain —
 *    or Gmail with an app password: address + password, checked with their
 *    provider before it is saved.
 *
 * Inside the iOS / Android app the sign-in buttons open the website instead:
 * Google refuses sign-in inside an app's web view, and the connect has to
 * finish in the same browser that started it. The address + password form
 * works in the app.
 *
 * <EmailSenderCard /> on the Branding page; <SendingFromNote /> in every send
 * dialog ("Sends from … · Change" opens the same card in place);
 * <EmailConnectReturn /> (in Layout) says how a sign-in went when it started
 * from a send dialog rather than the Branding page.
 */

const RESULT_MESSAGES = {
  connected: (label) => ['success', label + ' connected. Your emails now go out from your own email address.'],
  denied: (label) => ['danger', 'The ' + label + ' connection was cancelled. Nothing was changed.' + (label === 'Outlook' ? ' If Microsoft said your organisation needs an admin to approve it, ask your IT admin to approve "The AI QS" — it can only send email, never read it.' : '')],
  admin_approval: (label) => ['warning', 'Your company\'s ' + (label === 'Outlook' ? 'Microsoft 365' : 'Google Workspace') + ' needs your IT admin to approve The AI QS before you can connect. Ask them to approve it — it can only send email for you, never read your inbox — or connect a different address.'],
  unavailable: (label) => ['danger', label + ' sign-in isn\'t working on our side just now — we\'ve been told and are fixing it. Please try again later, or connect a different address.'],
  scope_missing: () => ['danger', 'Please tick the box that lets AI QS send email for you. Without it, emails cannot go out from your address.'],
  badstate: () => ['danger', 'That connection link expired or was opened in a different browser. Please start again.'],
  failed: (label) => ['danger', 'Something went wrong connecting ' + label + '. Please try again.'],
};
const resultLabel = (p) => (p === 'microsoft' ? 'Outlook' : 'Gmail');

const PROVIDER_ORDER = ['google', 'microsoft'];
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

function loadStatus() {
  return apiFetch('/email-connection/status');
}

function ExternalLink({ href, children }) {
  const native = isNative();
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" onClick={native ? (e) => { e.preventDefault(); openExternal(href); } : undefined}>
      {children}
    </a>
  );
}

export default function EmailSenderCard({ returnTo = '/branding', bare = false, onChange }) {
  const toast = useToast();
  const [searchParams, setSearchParams] = useSearchParams();
  const [st, setSt] = useState(null);
  const [hidden, setHidden] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [busy, setBusy] = useState(null);
  const [notice, setNotice] = useState(null);
  const [form, setForm] = useState(null); // the address + password form, when open
  const [detect, setDetect] = useState(null);
  const [formError, setFormError] = useState(null);
  const detectFor = useRef('');
  const native = isNative();
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const changed = useCallback((d) => {
    setSt(d);
    if (onChangeRef.current) onChangeRef.current(d);
  }, []);

  const load = useCallback(() => {
    return loadStatus()
      .then((d) => { changed(d); setLoadError(''); })
      .catch((err) => {
        // No estimator / MAX on this account: it never sends client email.
        if (err.status === 403) setHidden(true);
        else setLoadError(err.message || 'Could not check your email connection.');
      });
  }, [changed]);

  useEffect(() => { load(); }, [load]);

  // Back from Google / Microsoft: /branding?email=<result>&provider=<p>
  // (EmailConnectReturn handles it when the sign-in began somewhere else.)
  useEffect(() => {
    if (bare) return;
    const result = searchParams.get('email');
    if (!result || !RESULT_MESSAGES[result]) return;
    const [tone, text] = RESULT_MESSAGES[result](resultLabel(searchParams.get('provider')));
    setNotice({ tone, text });
    const next = new URLSearchParams(searchParams);
    next.delete('email');
    next.delete('provider');
    setSearchParams(next, { replace: true });
  }, [bare, searchParams, setSearchParams]);

  // In the app the connect happens in the in-app browser; re-check when it closes.
  useEffect(() => {
    if (!native) return undefined;
    let handle = null;
    Browser.addListener('browserFinished', () => { load(); }).then((h) => { handle = h; }).catch(() => {});
    return () => { if (handle) handle.remove(); };
  }, [native, load]);

  async function connect(provider) {
    if (native) {
      await openExternal(portalOrigin() + '/branding');
      return;
    }
    setBusy(provider);
    try {
      const r = await apiFetch('/email-connection/connect', {
        method: 'POST',
        body: JSON.stringify({ provider, return_to: returnTo }),
      });
      window.location.href = r.url;
    } catch (err) {
      toast.error(err.message || 'Could not start the connection.');
      setBusy(null);
    }
  }

  async function runDetect(email) {
    const e = String(email || '').trim();
    if (!EMAIL_RE.test(e) || detectFor.current === e.toLowerCase()) return;
    detectFor.current = e.toLowerCase();
    try {
      const d = await apiFetch('/email-connection/smtp/detect?email=' + encodeURIComponent(e));
      if (detectFor.current !== e.toLowerCase()) return;
      setDetect(d);
      setForm((f) => (f && !f.advanced ? { ...f, host: d.host || '', port: String(d.port || 465) } : f));
    } catch (err) { /* the form still works without the hint */ }
  }

  function openForm(email) {
    const start = email || (st && st.account_email) || '';
    setForm({ email: start, password: '', host: '', port: '465', username: '', advanced: false });
    setFormError(null);
    setDetect(null);
    detectFor.current = '';
    if (start) runDetect(start);
  }

  async function submitSmtp() {
    if (!form) return;
    setFormError(null);
    setBusy('smtp');
    try {
      const body = { email: form.email.trim(), password: form.password };
      if (form.advanced) Object.assign(body, { host: form.host.trim(), port: form.port, username: form.username.trim() || undefined });
      const r = await apiFetch('/email-connection/smtp', { method: 'POST', body: JSON.stringify(body) });
      changed(r);
      setForm(null);
      setNotice(null);
      toast.success('Connected. Your emails now come from ' + r.connection.email + '.');
    } catch (err) {
      const d = err.data || {};
      setFormError({ text: err.message || 'Could not connect that email.', help: d.help || null, code: d.code || null, microsoft: d.code === 'USE_MICROSOFT' });
      // A refused login with guessed settings: show the server box so they can fix it.
      if (d.code === 'NO_CONNECTION' || d.code === 'NO_TLS' || d.code === 'BAD_HOST') setForm((f) => (f ? { ...f, advanced: true } : f));
    } finally {
      setBusy(null);
    }
  }

  async function sendTest() {
    setBusy('test');
    try {
      const r = await apiFetch('/email-connection/test', { method: 'POST' });
      toast.success('Test email sent to ' + r.to + '. Check your inbox.');
    } catch (err) {
      toast.error(err.message || 'The test email could not be sent.');
    } finally {
      setBusy(null);
      load();
    }
  }

  async function disconnect() {
    const c = st && st.connection;
    if (!c) return;
    if (!window.confirm('Stop sending from ' + c.email + '? Until you connect an email again, nothing is emailed to your clients — you share the links yourself.')) return;
    setBusy('disconnect');
    try {
      await apiFetch('/email-connection/disconnect', { method: 'POST' });
      setNotice(null);
      toast.success('Disconnected ' + c.email);
      await load();
    } catch (err) {
      toast.error(err.message || 'Could not disconnect.');
    } finally {
      setBusy(null);
    }
  }

  if (hidden) return null;

  const c = st && st.connection;
  const providers = (st && st.providers) || {};
  const available = PROVIDER_ORDER.filter((p) => providers[p] && providers[p].configured);
  const smtpOn = !!(providers.smtp && providers.smtp.configured);
  const broken = c && c.status !== 'active';

  let badge = null;
  if (c && !broken) badge = <Badge tone="success" size="sm">Connected</Badge>;
  else if (broken) badge = <Badge tone="danger" size="sm">Needs reconnecting</Badge>;

  const muted = { fontSize: '0.78rem', color: 'var(--text-muted)', margin: 0, lineHeight: 1.5 };
  const body = { fontSize: '0.84rem', color: 'var(--text-secondary)', margin: '0 0 12px', lineHeight: 1.55 };
  const row = { display: 'flex', gap: 8, flexWrap: 'wrap' };

  // Reconnecting offers the same way in; a fresh connect offers every one
  // that is set up on the server.
  const connectButtons = (verb, only) => {
    const list = only ? available.filter((p) => p === only) : available;
    if (!list.length) return null;
    if (native) {
      return <Button size="sm" onClick={() => connect(null)}>{verb} {list.map((p) => providers[p].label).join(' or ')} on the website</Button>;
    }
    return list.map((p) => (
      <Button key={p} size="sm" onClick={() => connect(p)} disabled={!!busy} busyLabel="Opening…">
        {verb + ' ' + providers[p].label}
      </Button>
    ));
  };

  const smtpForm = form && (
    <div style={{ marginTop: 4 }}>
      <div style={{ display: 'grid', gap: 10 }}>
        <Field label="Email address to send from">
          <Input
            type="email" autoComplete="email" value={form.email}
            onChange={(e) => { setForm({ ...form, email: e.target.value }); setFormError(null); }}
            onBlur={() => runDetect(form.email)}
          />
        </Field>
        {detect && detect.microsoft && (
          <Banner tone="info">
            <span style={{ fontSize: '0.8rem', lineHeight: 1.5 }}>
              {detect.name === 'Microsoft 365' ? 'This address is on Microsoft 365. ' : ''}Microsoft no longer lets apps send with a password.
              {available.includes('microsoft') ? ' Use Connect Outlook instead — it takes a few seconds.' : ' Use a different address here.'}
            </span>
            {available.includes('microsoft') && <div style={{ marginTop: 8 }}>{connectButtons('Connect', 'microsoft')}</div>}
          </Banner>
        )}
        {!(detect && detect.microsoft) && (
          <Field
            label={detect && detect.app_password ? (detect.name || 'Your provider') + ' app password' : 'Email password'}
            hint={detect && detect.app_password
              ? <>{detect.name} needs an app password, not the one you sign in with. <ExternalLink href={detect.app_password}>Make one here</ExternalLink>, then paste it in.</>
              : detect && detect.name ? 'Your ' + detect.name + ' password.' : 'The password you use for this mailbox.'}
          >
            <Input
              type="password" autoComplete="current-password" value={form.password}
              onChange={(e) => { setForm({ ...form, password: e.target.value }); setFormError(null); }}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); submitSmtp(); } }}
            />
          </Field>
        )}
        {!(detect && detect.microsoft) && (form.advanced ? (
          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 2fr) minmax(0, 1fr)', gap: 10 }}>
            <Field label="Outgoing (SMTP) server"><Input value={form.host} onChange={(e) => setForm({ ...form, host: e.target.value })} placeholder="smtp.example.co.uk" autoCapitalize="none" spellCheck={false} /></Field>
            <Field label="Port">
              <Select value={form.port} onChange={(e) => setForm({ ...form, port: e.target.value })}>
                <option value="465">465 (SSL)</option>
                <option value="587">587 (STARTTLS)</option>
                <option value="2525">2525</option>
                <option value="25">25</option>
              </Select>
            </Field>
            <Field label="Username (if not the email address)" style={{ gridColumn: '1 / -1' }}><Input value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value })} autoCapitalize="none" spellCheck={false} /></Field>
          </div>
        ) : (
          <p style={muted}>
            {detect && detect.host ? (detect.guessed ? 'We\'ll try ' + detect.host + '. ' : 'Server: ' + detect.host + '. ') : ''}
            <button type="button" className="ui-linkbtn" onClick={() => setForm({ ...form, advanced: true, host: form.host || (detect && detect.host) || '', port: form.port || '465' })}>Change server settings</button>
          </p>
        ))}
      </div>
      {formError && !formError.microsoft && (
        <Banner tone="danger" style={{ marginTop: 10 }}>
          <span style={{ fontSize: '0.8rem', color: 'var(--danger)', lineHeight: 1.5 }}>
            {formError.text}{formError.help ? <> <ExternalLink href={formError.help}>Make an app password</ExternalLink>.</> : null}
          </span>
        </Banner>
      )}
      {formError && formError.microsoft && !(detect && detect.microsoft) && (
        <Banner tone="info" style={{ marginTop: 10 }}><span style={{ fontSize: '0.8rem', lineHeight: 1.5 }}>{formError.text}</span></Banner>
      )}
      {!(detect && detect.microsoft) && (
        <div style={{ ...row, marginTop: 12 }}>
          <Button size="sm" onClick={submitSmtp} disabled={busy === 'smtp' || !EMAIL_RE.test(form.email.trim()) || !form.password} busyLabel="Checking…">
            {busy === 'smtp' ? 'Checking…' : 'Connect'}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setForm(null)} disabled={busy === 'smtp'}>Cancel</Button>
        </div>
      )}
      <p style={{ ...muted, marginTop: 10 }}>We sign in once to check it works. Your password is stored encrypted and only used to send your emails.</p>
    </div>
  );

  const content = (
    <>
      {notice && (
        <Banner tone={notice.tone} style={{ marginBottom: 12 }}>
          <span style={{ fontSize: '0.8rem', color: notice.tone === 'success' ? 'var(--success)' : notice.tone === 'warning' ? 'var(--text)' : 'var(--danger)', fontWeight: 600 }}>
            {notice.text}
          </span>
        </Banner>
      )}

      {!st && !loadError && <p style={muted}>Checking…</p>}
      {loadError && <p style={{ ...muted, color: 'var(--danger)' }}>{loadError}</p>}

      {st && c && !broken && !form && (
        <>
          <p style={body}>
            Your quotes, contracts, invoices, variations and payment reminders go out from{' '}
            <strong style={{ color: 'var(--text-primary)' }}>{c.email}</strong>. Clients see your
            address and replies come straight to you{c.saves_sent ? <>, and a copy of each one is in your {c.label} Sent folder</> : null}.
          </p>
          <div style={row}>
            <Button size="sm" onClick={sendTest} disabled={!!busy && busy !== 'test'} busyLabel="Sending…">
              Send a test email
            </Button>
            {smtpOn && <Button size="sm" variant="secondary" onClick={() => openForm('')} disabled={!!busy}>Use a different email</Button>}
            <Button size="sm" variant="secondary" onClick={disconnect} disabled={!!busy}>Disconnect</Button>
          </div>
        </>
      )}

      {st && broken && !form && (
        <>
          <Banner tone="danger" style={{ marginBottom: 12 }}>
            <span style={{ fontSize: '0.8rem', color: 'var(--danger)', lineHeight: 1.5 }}>
              {c.label} stopped accepting emails from AI QS for <strong>{c.email}</strong>
              {c.last_error ? ' (' + c.last_error.replace(/[.\s]+$/, '') + ')' : ''}. Until you reconnect, nothing is
              emailed to your clients — copy the link and send it yourself.
            </span>
          </Banner>
          <div style={row}>
            {c.provider === 'smtp'
              ? <Button size="sm" onClick={() => openForm(c.email)}>Reconnect</Button>
              : connectButtons('Reconnect', c.provider)}
            <Button size="sm" variant="secondary" onClick={disconnect} disabled={!!busy}>Disconnect</Button>
          </div>
        </>
      )}

      {st && !c && !form && (
        <>
          <p style={body}>
            Connect your email to send quotes, contracts, invoices and reminders to your clients. They come
            from <strong style={{ color: 'var(--text-primary)' }}>your own address</strong> and replies come straight to you.
          </p>
          <Banner tone="warning" style={{ marginBottom: 12 }}>
            <span style={{ fontSize: '0.8rem', lineHeight: 1.5 }}>
              Not connected yet — nothing is emailed to your clients. When you send something you get a link to
              share yourself by WhatsApp, text or your own email.
            </span>
          </Banner>
          {available.length > 0 || smtpOn ? (
            <div style={row}>
              {connectButtons('Connect')}
              {smtpOn && (
                <Button size="sm" variant={available.length ? 'secondary' : 'primary'} onClick={() => openForm('')} disabled={!!busy}>
                  {available.length ? 'Use another email' : 'Connect your email'}
                </Button>
              )}
            </div>
          ) : (
            <p style={muted}>Sending from your own email isn't switched on for this portal yet.</p>
          )}
        </>
      )}

      {smtpForm}

      {st && (!c || broken) && !form && (available.length > 0 || smtpOn) && (
        <p style={{ ...muted, marginTop: 10 }}>
          AI QS can only send email for you. It can't read your inbox.
          Works with {available.map((p) => (p === 'google' ? 'Gmail and Google Workspace' : 'Outlook and Microsoft 365')).concat(smtpOn ? ['iCloud, Yahoo, BT, Virgin Media and your own domain'] : []).join(', ')}.
          {native && available.length ? " Google and Microsoft don't allow signing in inside apps, so those open the website." : ''}
        </p>
      )}
    </>
  );

  if (bare) {
    return (
      <div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10 }}>
          <strong style={{ fontSize: '0.9rem', color: 'var(--text-primary)' }}>Send from your own email</strong>
          {badge}
        </div>
        {content}
      </div>
    );
  }
  return (
    <Card>
      <Card.Header title="Sending email" extra={badge} />
      <Card.Body>{content}</Card.Body>
    </Card>
  );
}

/**
 * One line for send dialogs: which address this email will come from, with
 * "Change" to connect or switch mailbox right there (the card opens in place).
 */
export function SendingFromNote({ style }) {
  const location = useLocation();
  const [st, setSt] = useState(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    let cancelled = false;
    loadStatus().then((d) => { if (!cancelled) setSt(d); }).catch(() => {});
    return () => { cancelled = true; };
  }, []);

  if (!st) return null;
  const c = st.connection;
  const wrap = { fontSize: '0.8rem', color: 'var(--text-muted)', lineHeight: 1.45, ...style };
  const line = { display: 'flex', gap: 6, alignItems: 'flex-start' };
  const icon = <MailIcon size={13} color="currentColor" style={{ flexShrink: 0, marginTop: 2 }} />;
  const toggle = (text) => <button type="button" className="ui-linkbtn" onClick={() => setOpen((o) => !o)}>{open ? 'Close' : text}</button>;

  let text;
  if (c && c.status === 'active') text = <>From <strong>{c.email}</strong> · {toggle('Change')}</>;
  else if (c) text = <><strong style={{ color: 'var(--danger)' }}>Not emailed</strong> — your {c.label} needs reconnecting. You'll get a link to send yourself. {toggle('Reconnect')}</>;
  else text = <><strong style={{ color: 'var(--warning)' }}>Not emailed</strong> — connect your email to send it from your own address. You'll get a link to share yourself. {toggle('Connect your email')}</>;

  return (
    <div style={wrap}>
      <div style={line}>{icon}<span>{text}</span></div>
      {open && (
        <div style={{ marginTop: 10, padding: 14, borderRadius: 12, border: '1px solid var(--border)', background: 'var(--bg-card)', color: 'var(--text-primary)' }}>
          <EmailSenderCard bare returnTo={location.pathname} onChange={(d) => setSt(d)} />
        </div>
      )}
    </div>
  );
}

/**
 * The toast after a send. Client email only ever goes from the builder's own
 * mailbox, so when it isn't connected (or it refused) say so plainly — the
 * builder must share the link themselves.
 */
export function sentToast(toast, r, readyText) {
  if (r && r.emailed_to) return toast.success('Sent from your email to ' + r.emailed_to);
  if (r && r.email_problem === 'NOT_CONNECTED') return toast.error('Not emailed — your email isn\'t connected (Settings → Branding). ' + readyText);
  if (r && r.email_problem) return toast.error('Your email couldn\'t send it. ' + readyText);
  return toast.success(readyText);
}

/**
 * Back from Google / Microsoft to a page other than Branding (the sign-in
 * began in a send dialog): say how it went and tidy the address bar.
 */
export function EmailConnectReturn() {
  const toast = useToast();
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const result = searchParams.get('email');
  useEffect(() => {
    if (location.pathname === '/branding' || !result || !RESULT_MESSAGES[result]) return;
    const [tone, text] = RESULT_MESSAGES[result](resultLabel(searchParams.get('provider')));
    if (tone === 'success') toast.success(text); else toast.error(text);
    const next = new URLSearchParams(searchParams);
    next.delete('email');
    next.delete('provider');
    setSearchParams(next, { replace: true });
  }, [location.pathname, result, searchParams, setSearchParams, toast]);
  return null;
}
