import React, { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useTheme } from '../context/ThemeContext';
import { useAuth } from '../context/AuthContext';
import { apiFetch } from '../utils/api';
import { normaliseCode, rememberRef } from '../utils/referral';
import { isNative } from '../native/platform';

// ═══ /r/CODE — someone's referral link ═══════════════════════════════════════
// "Dave sent you a free BoQ". The code is kept on this device (60 days) so it
// still counts if they sign up later, with Google, or in the app. Two ways in:
// send drawings on the website (the form carries the code) or create an
// account (the register form carries it).

export const SITE_URL = 'https://theaiqs.co.uk';

export default function ReferralLandingPage() {
  const { t } = useTheme();
  const { user } = useAuth();
  const { code: raw } = useParams();
  const code = normaliseCode(raw);
  const [info, setInfo] = useState(null);

  useEffect(() => {
    if (!code) { setInfo({ valid: false }); return; }
    let live = true;
    apiFetch('/public/referrals/' + encodeURIComponent(code))
      .then((r) => { if (!live) return; setInfo(r); if (r.valid) rememberRef(r.code); })
      .catch(() => { if (live) setInfo({ valid: false }); });
    return () => { live = false; };
  }, [code]);

  const primary = { display: 'inline-block', padding: '13px 26px', borderRadius: 10, background: 'linear-gradient(135deg, #F59E0B, #D97706)', color: '#0A0F1C', fontSize: 15, fontWeight: 700, textDecoration: 'none' };
  const secondary = { display: 'inline-block', padding: '13px 24px', borderRadius: 10, border: `1px solid ${t.border}`, color: t.text, fontSize: 15, fontWeight: 600, textDecoration: 'none' };
  const para = { fontSize: 15, color: t.textMuted, lineHeight: 1.7, margin: '0 0 8px' };

  let body;
  if (!info) {
    body = <div className="loading-spinner" style={{ margin: '24px auto' }} />;
  } else if (!info.valid) {
    body = (
      <>
        <h1 style={{ fontSize: 22, fontWeight: 800, color: t.text, margin: '0 0 10px' }}>This link has expired</h1>
        <p style={para}>You can still get your first Bill of Quantities free: send us your drawings or create an account.</p>
        <div style={{ display: 'flex', gap: 10, justifyContent: 'center', marginTop: 22, flexWrap: 'wrap' }}>
          <a href={SITE_URL + '/send-drawings.html'} style={primary}>Send your drawings</a>
          <Link to="/register" style={secondary}>Create an account</Link>
        </div>
      </>
    );
  } else if (user) {
    body = (
      <>
        <h1 style={{ fontSize: 22, fontWeight: 800, color: t.text, margin: '0 0 10px' }}>You're already signed in</h1>
        <p style={para}>This is {info.name}'s referral link for new AI QS customers. If your account is brand new, we'll link it to {info.name} for you.</p>
        <div style={{ marginTop: 22 }}><Link to="/dashboard" style={primary}>Go to your dashboard</Link></div>
      </>
    );
  } else {
    const who = info.name + (info.company ? ' at ' + info.company : '');
    body = (
      <>
        <div style={{ display: 'inline-block', padding: '6px 14px', borderRadius: 999, background: 'rgba(245,158,11,0.12)', color: '#B45309', fontSize: 13, fontWeight: 700, marginBottom: 16 }}>A gift from {info.name}</div>
        <h1 style={{ fontSize: 26, fontWeight: 800, color: t.text, margin: '0 0 12px', lineHeight: 1.25 }}>{info.name} sent you a free BoQ</h1>
        <p style={para}>{who} uses AI QS for their Bills of Quantities and thinks you should too. Send us your drawings and your first one is on us: fully measured and priced, ready to quote from.</p>
        <div style={{ display: 'flex', gap: 10, justifyContent: 'center', marginTop: 24, flexWrap: 'wrap' }}>
          {!isNative() && <a href={SITE_URL + '/send-drawings.html?ref=' + encodeURIComponent(info.code) + '&via=r'} style={primary}>Send your drawings</a>}
          <Link to={'/register?ref=' + encodeURIComponent(info.code)} style={isNative() ? primary : secondary}>Create an account</Link>
        </div>
        <p style={{ ...para, fontSize: 13, marginTop: 20 }}>Already with us? <Link to="/login" style={{ color: '#D97706', fontWeight: 600 }}>Sign in</Link></p>
      </>
    );
  }

  return (
    <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '32px 16px' }}>
      <div style={{ background: t.card, border: `1px solid ${t.border}`, borderRadius: 20, padding: '40px 32px', maxWidth: 540, width: '100%', textAlign: 'center', boxShadow: t.shadow }}>
        <div style={{ fontSize: 22, fontWeight: 800, color: t.text, marginBottom: 24 }}>AI <span style={{ color: '#F59E0B' }}>QS</span></div>
        {body}
      </div>
    </div>
  );
}
