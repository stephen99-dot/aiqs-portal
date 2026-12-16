import React, { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useTheme } from '../context/ThemeContext';
import { useAuth } from '../context/AuthContext';
import { apiFetch } from '../utils/api';
import { money } from '../utils/referral';
import { isNative } from '../native/platform';

// ═══ /affiliates — become an affiliate ═══════════════════════════════════════
// Public. Someone with an audience of builders applies; the admin approves.
// Signed out: the form makes their account too (no free BoQ) and signs them
// in. Signed in: just the application questions. Approved affiliates earn a
// share of the cash collected from the builders they send, paid by Stripe Connect.

export function AffiliateTerms({ info }) {
  const pct = info ? info.commission_pct : 20;
  const months = info ? info.months : 12;
  const hold = info ? info.hold_days : 30;
  const min = info ? money(info.min_payout_pence) : '£25.00';
  return (
    <ul style={{ margin: '0 0 0 18px', padding: 0, lineHeight: 1.7, fontSize: 14 }}>
      <li>You earn {pct}% of the cash AI QS collects from each builder you refer (job packs and MAX packages) for their first {months} months after they join. Cash collected is what we keep after VAT and the payment provider's fee: the VAT and card fee on payments made on our website, or the VAT and App Store or Google Play commission on payments made in the app.</li>
      <li>A builder counts for you only if they are new to AI QS and join with your link or code. Referring yourself or your own business does not count.</li>
      <li>Commission is held for {hold} days and cancelled if the payment is refunded or disputed. A refund after you have been paid is taken off your next payout.</li>
      <li>We pay by Stripe to your own connected Stripe account once at least {min} is payable. You are responsible for your own tax.</li>
      <li>No spam, no misleading claims, and no paid search ads on the AI QS name. Promote us honestly.</li>
      <li>We may change or end the programme with 30 days' notice, and suspend an affiliate who breaks these terms.</li>
    </ul>
  );
}

export default function AffiliatesPage() {
  const { t } = useTheme();
  const { user, loginWithToken } = useAuth();
  const navigate = useNavigate();
  const [info, setInfo] = useState(null);
  const [status, setStatus] = useState(null);
  const [form, setForm] = useState({ fullName: '', email: '', password: '', company: '', phone: '', website: '', audience: '', how_promote: '', terms: false, website_url: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  useEffect(() => { apiFetch('/public/affiliates/info').then(setInfo).catch(() => {}); }, []);
  useEffect(() => {
    if (!user) { setStatus(null); return; }
    apiFetch('/referrals/me').then((r) => setStatus((r.affiliate && r.affiliate.status) || 'none')).catch(() => setStatus('none'));
  }, [user]);

  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));

  async function submit(e) {
    e.preventDefault();
    setError('');
    if (!form.terms) { setError('Please accept the affiliate terms.'); return; }
    setBusy(true);
    try {
      if (user) {
        await apiFetch('/referrals/affiliate/apply', { method: 'POST', body: JSON.stringify({ website: form.website, audience: form.audience, how_promote: form.how_promote, terms: true }) });
        setDone(true);
      } else {
        const r = await apiFetch('/public/affiliates/apply', { method: 'POST', body: JSON.stringify(form) });
        if (r.token) {
          loginWithToken(r.token, r.user);
          try { const me = await apiFetch('/auth/me'); loginWithToken(r.token, me); } catch (e2) { /* keep the short user */ }
        }
        setDone(true);
      }
    } catch (err) {
      setError(err.message);
    } finally { setBusy(false); }
  }

  const card = { background: t.card, border: `1px solid ${t.border}`, borderRadius: 18, padding: '32px 28px', boxShadow: t.shadow };
  const label = { display: 'block', fontSize: 13, fontWeight: 600, color: t.text, margin: '14px 0 6px' };
  const input = { width: '100%', boxSizing: 'border-box', padding: '11px 12px', borderRadius: 10, border: '1.5px solid var(--border-input)', background: 'var(--bg-input)', color: 'var(--text-primary)', fontSize: 14, fontFamily: 'inherit' };
  const primary = { display: 'inline-block', padding: '13px 26px', borderRadius: 10, background: 'linear-gradient(135deg, #F59E0B, #D97706)', color: '#0A0F1C', fontSize: 15, fontWeight: 700, textDecoration: 'none', border: 'none', cursor: 'pointer' };
  const pct = info ? info.commission_pct : 20;
  const months = info ? info.months : 12;

  let right;
  if (isNative()) {
    right = <p style={{ color: t.textMuted, lineHeight: 1.7 }}>The affiliate programme is run from the AI QS website. Sign in there on a computer to apply.</p>;
  } else if (done || status === 'pending') {
    right = (
      <>
        <h2 style={{ margin: '0 0 10px', color: t.text }}>Application received</h2>
        <p style={{ color: t.textMuted, lineHeight: 1.7 }}>Thanks. We'll look at it and email you within two working days. While you wait, your referral link already works: builders you send get their first BoQ free.</p>
        <div style={{ marginTop: 18 }}><Link to="/refer" style={primary}>See your referral link</Link></div>
      </>
    );
  } else if (status === 'approved') {
    right = (
      <>
        <h2 style={{ margin: '0 0 10px', color: t.text }}>You're already an affiliate</h2>
        <div style={{ marginTop: 18 }}><button type="button" style={primary} onClick={() => navigate('/affiliate')}>Open your affiliate dashboard</button></div>
      </>
    );
  } else if (status === 'suspended') {
    right = <p style={{ color: t.textMuted }}>Your affiliate account is on hold. Please contact us.</p>;
  } else {
    right = (
      <form onSubmit={submit} noValidate>
        <h2 style={{ margin: '0 0 4px', color: t.text }}>Apply to join</h2>
        <p style={{ margin: 0, color: t.textMuted, fontSize: 14 }}>{user ? 'Signed in as ' + user.email + '.' : <>Already have an account? <Link to="/login?next=/affiliates" style={{ color: '#D97706', fontWeight: 600 }}>Sign in</Link> first.</>}</p>
        <div style={{ position: 'absolute', left: -10000, width: 1, height: 1, overflow: 'hidden' }} aria-hidden="true">
          <label>Leave this empty <input type="text" tabIndex={-1} autoComplete="off" value={form.website_url} onChange={(e) => set('website_url', e.target.value)} /></label>
        </div>
        {!user && (
          <>
            <label style={label}>Your name *</label>
            <input style={input} value={form.fullName} onChange={(e) => set('fullName', e.target.value)} required />
            <label style={label}>Email *</label>
            <input style={input} type="email" value={form.email} onChange={(e) => set('email', e.target.value)} required />
            <label style={label}>Password *</label>
            <input style={input} type="password" value={form.password} onChange={(e) => set('password', e.target.value)} minLength={8} placeholder="Min 8 characters" required />
            <label style={label}>Company</label>
            <input style={input} value={form.company} onChange={(e) => set('company', e.target.value)} />
            <label style={label}>Phone</label>
            <input style={input} type="tel" value={form.phone} onChange={(e) => set('phone', e.target.value)} />
          </>
        )}
        <label style={label}>Website or social profile</label>
        <input style={input} value={form.website} onChange={(e) => set('website', e.target.value)} placeholder="https://" />
        <label style={label}>Who is your audience?</label>
        <textarea style={{ ...input, minHeight: 70 }} value={form.audience} onChange={(e) => set('audience', e.target.value)} placeholder="e.g. 8,000 builders and roofers on Instagram, a trade suppliers' newsletter" />
        <label style={label}>How would you promote AI QS?</label>
        <textarea style={{ ...input, minHeight: 70 }} value={form.how_promote} onChange={(e) => set('how_promote', e.target.value)} />
        <div style={{ margin: '18px 0 8px', padding: '14px 16px', borderRadius: 10, border: `1px solid ${t.border}`, color: t.text }}>
          <div style={{ fontWeight: 700, marginBottom: 6, fontSize: 14 }}>Affiliate terms</div>
          <AffiliateTerms info={info} />
        </div>
        <label style={{ display: 'flex', gap: 10, alignItems: 'flex-start', fontSize: 14, color: t.text, margin: '10px 0 16px' }}>
          <input type="checkbox" checked={form.terms} onChange={(e) => set('terms', e.target.checked)} style={{ marginTop: 3 }} />
          <span>I agree to the affiliate terms above.</span>
        </label>
        {error && <div className="auth-error" style={{ marginBottom: 12 }}>{error}</div>}
        <button type="submit" style={{ ...primary, width: '100%', opacity: busy ? 0.7 : 1 }} disabled={busy}>{busy ? 'Sending…' : 'Apply'}</button>
      </form>
    );
  }

  return (
    <div style={{ minHeight: '100vh', padding: '40px 16px' }}>
      <div style={{ maxWidth: 1040, margin: '0 auto' }}>
        <div style={{ fontSize: 22, fontWeight: 800, color: t.text, marginBottom: 28 }}>
          <Link to={user ? '/dashboard' : '/login'} style={{ color: 'inherit', textDecoration: 'none' }}>AI <span style={{ color: '#F59E0B' }}>QS</span></Link>
        </div>
        <div style={{ display: 'flex', gap: 28, flexWrap: 'wrap', alignItems: 'flex-start' }}>
          <div style={{ flex: '1 1 380px' }}>
            <div style={{ display: 'inline-block', padding: '6px 14px', borderRadius: 999, background: 'rgba(245,158,11,0.12)', color: '#B45309', fontSize: 13, fontWeight: 700, marginBottom: 14 }}>Affiliate programme</div>
            <h1 style={{ fontSize: 34, lineHeight: 1.15, fontWeight: 800, color: t.text, margin: '0 0 14px' }}>Earn {pct}% for {months} months on every builder you send us</h1>
            <p style={{ fontSize: 16, color: t.textMuted, lineHeight: 1.7, margin: '0 0 22px' }}>
              Talk to builders? Share your link. They get their first Bill of Quantities free. You get {pct}% of the cash we collect from them (after VAT and card or app store fees), on job packs and MAX packages, for their first {months} months, paid straight to your bank through Stripe.
            </p>
            {[
              ['Apply', 'Tell us who you reach and how. We review every application, usually within two working days.'],
              ['Share your link', 'One link and code, with a QR for site visits and trade counters. Builders you send get a free first BoQ.'],
              ['Get paid', 'See every sign-up and payment on your dashboard. Connect Stripe once and payouts go to your bank.'],
            ].map(([h, p], i) => (
              <div key={h} style={{ display: 'flex', gap: 14, marginBottom: 16 }}>
                <div style={{ flex: '0 0 32px', height: 32, borderRadius: 999, background: '#F59E0B', color: '#0A0F1C', fontWeight: 800, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>{i + 1}</div>
                <div><div style={{ fontWeight: 700, color: t.text }}>{h}</div><div style={{ color: t.textMuted, fontSize: 14, lineHeight: 1.6 }}>{p}</div></div>
              </div>
            ))}
          </div>
          <div style={{ flex: '1 1 380px', maxWidth: 480, ...card }}>{right}</div>
        </div>
      </div>
    </div>
  );
}
