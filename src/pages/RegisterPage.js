import React, { useState, useEffect } from 'react';
import { useCountries } from '../components/CountryPicker';
import { Link, useNavigate } from 'react-router-dom';
import { rememberNext } from '../utils/next';
import { useAuth } from '../context/AuthContext';
import { isNative } from '../native/platform';
import { resolveUrl } from '../utils/api';
import AuthMaxPanel from '../components/AuthMaxPanel';
import { apiFetch } from '../utils/api';
import { normaliseCode, pendingRef, rememberRef, clearRef } from '../utils/referral';

const GoogleIcon = () => (
  <svg width="18" height="18" viewBox="0 0 48 48">
    <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/>
    <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/>
    <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/>
    <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/>
  </svg>
);

export default function RegisterPage() {
  const { register } = useAuth();
  const navigate = useNavigate();
  // A buyer who paid before signing up arrives from the "create your account"
  // email with their address in the URL — pre-fill it so the credits match.
  const [form, setForm] = useState(() => ({
    fullName: '', password: '', company: '', phone: '',
    email: new URLSearchParams(window.location.search).get('email') || '',
    // From someone's referral link (/r/CODE or ?ref=CODE), or typed below.
    referral_code: normaliseCode(new URLSearchParams(window.location.search).get('ref')) || pendingRef(),
  }));
  const [referrer, setReferrer] = useState(null);
  // '' nothing typed, 'checking', 'ok' or 'bad' (no such code).
  const [codeState, setCodeState] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  // Started MAX on the website first: the plan is waiting for this email.
  const fromMax = new URLSearchParams(window.location.search).get('from') === 'max';
  const countries = useCountries();
  const chosenCountry = countries.find(c => c.code === form.country);

  function updateField(field, value) {
    setForm(prev => ({ ...prev, [field]: value }));
  }

  // A destination from the website ("Start with MAX" → /upgrade) is kept
  // through registration and onboarding.
  useEffect(() => { try { rememberNext(new URLSearchParams(window.location.search).get('next')); } catch (e) { /* no url */ } }, []);

  // Who sent them, for the "Dave sent you a free BoQ" line. A link's code is
  // also kept for Google sign-in, which leaves this page.
  useEffect(() => {
    const code = normaliseCode(form.referral_code);
    if (!code || code.length < 4) { setReferrer(null); setCodeState(''); return undefined; }
    let live = true;
    setCodeState('checking');
    const timer = setTimeout(() => {
      apiFetch('/public/referrals/' + encodeURIComponent(code) + '?visit=0')
        .then((r) => { if (!live) return; setReferrer(r.valid ? r : null); setCodeState(r.valid ? 'ok' : 'bad'); if (r.valid) rememberRef(r.code); })
        .catch(() => { if (live) { setReferrer(null); setCodeState(''); } });
    }, 350);
    return () => { live = false; clearTimeout(timer); };
  }, [form.referral_code]);

  async function handleSubmit(e) {
    e.preventDefault(); setError(''); setLoading(true);
    try {
      await register({ ...form, referral_code: normaliseCode(form.referral_code) || undefined, referral_source: isNative() ? 'app' : 'register' });
      clearRef();
      // Straight into onboarding — new signups tell us their trade before
      // they see the dashboard or the tour. Skippable from there.
      navigate('/onboarding');
    } catch (err) { setError(err.message); }
    finally { setLoading(false); }
  }

  return (
    <>
      <style>{`
        .auth-shell { display: flex; min-height: 100vh; min-height: 100dvh; width: 100%; }
        .auth-left-panel {
          flex: 1 1 50%;
          background: linear-gradient(135deg, #0d1b2e 0%, #1B2A4A 55%, #0f2340 100%);
          position: relative; display: flex; flex-direction: column;
          justify-content: center; padding: 48px 52px; overflow: hidden;
        }
        .auth-right-panel {
          flex: 1 1 50%;
          display: flex; align-items: center; justify-content: center;
          padding: 48px 40px;
        }
        @media (max-width: 768px) {
          .auth-left-panel { display: none !important; }
          .auth-right-panel { flex: 1 1 100% !important; padding: 32px 24px; }
        }
      `}</style>

      <div className="auth-shell">

        {/* LEFT PANEL: MAX */}
        <AuthMaxPanel />

        {/* RIGHT PANEL */}
        <div className="auth-right-panel">
          <div style={styles.formWrap}>
            <div className="auth-header" style={{ marginBottom: 24 }}>
              <div className="auth-logo-mark">AI <span>QS</span></div>
              <h1>Create your account</h1>
              <p>Start getting professional BOQs in hours</p>
            </div>
            {fromMax && (
              <div style={{ margin: '0 0 18px', padding: '12px 14px', borderRadius: 10, background: 'rgba(245,158,11,0.1)', border: '1px solid rgba(245,158,11,0.35)', fontSize: 14, lineHeight: 1.55 }}>
                <strong>Your MAX plan is waiting.</strong> Create your account with the email you used at checkout and it switches on straight away.
              </div>
            )}
            {referrer && (
              <div style={{ margin: '0 0 18px', padding: '12px 14px', borderRadius: 10, background: 'rgba(245,158,11,0.1)', border: '1px solid rgba(245,158,11,0.35)', fontSize: 14, lineHeight: 1.55 }}>
                <strong>{referrer.name} sent you a free BoQ.</strong> Create your account and your first Bill of Quantities is on us.
              </div>
            )}
            {error && <div className="auth-error">{error}</div>}
            {!isNative() && (<>
              <a href={resolveUrl('/api/auth/google')} style={styles.googleBtn}>
                <GoogleIcon />
                Sign up with Google
              </a>
              <div style={styles.divider}>
                <span style={styles.dividerLine} />
                <span style={styles.dividerText}>or</span>
                <span style={styles.dividerLine} />
              </div>
            </>)}
            <form onSubmit={handleSubmit} className="auth-form">
              <div className="form-row">
                <div className="form-field">
                  <label>Full Name *</label>
                  <input type="text" value={form.fullName} onChange={e => updateField('fullName', e.target.value)} placeholder="John Smith" required autoFocus />
                </div>
                <div className="form-field">
                  <label>Company</label>
                  <input type="text" value={form.company} onChange={e => updateField('company', e.target.value)} placeholder="Smith Building Ltd" />
                </div>
              </div>
              <div className="form-field">
                <label>Email *</label>
                <input type="email" value={form.email} onChange={e => updateField('email', e.target.value)} placeholder="john@smithbuilding.com" required />
              </div>
              <div className="form-row">
                <div className="form-field">
                  <label>Country *</label>
                  <select value={form.country || ''} onChange={e => { updateField('country', e.target.value); updateField('region', ''); }} required>
                    <option value="">Where do you work?</option>
                    {countries.map(c => <option key={c.code} value={c.code}>{c.name}</option>)}
                  </select>
                </div>
                {chosenCountry && chosenCountry.regions && chosenCountry.regions.length > 0 && (
                  <div className="form-field">
                    <label>Region / province</label>
                    <select value={form.region || ''} onChange={e => updateField('region', e.target.value)}>
                      <option value="">Choose…</option>
                      {chosenCountry.regions.map(r => <option key={r} value={r}>{r}</option>)}
                    </select>
                  </div>
                )}
                {form.country === 'OTHER' && (
                  <div className="form-field">
                    <label>Which country? *</label>
                    <input type="text" value={form.countryName || ''} onChange={e => updateField('countryName', e.target.value)} placeholder="e.g. Kenya" required />
                  </div>
                )}
              </div>
              <div className="form-row">
                <div className="form-field">
                  <label>Phone</label>
                  <input type="tel" value={form.phone} onChange={e => updateField('phone', e.target.value)} placeholder="Mobile number" />
                </div>
                <div className="form-field">
                  <label>Password *</label>
                  <input type="password" value={form.password} onChange={e => updateField('password', e.target.value)} placeholder="Min 8 characters" required minLength={8} />
                </div>
              </div>
              <div className="form-field">
                <label htmlFor="reg-ref">Referral code <span style={{ fontWeight: 400, color: 'var(--text-muted)' }}>(optional)</span></label>
                <input id="reg-ref" type="text" value={form.referral_code} onChange={e => updateField('referral_code', normaliseCode(e.target.value))} placeholder="Got a code from someone? Type it here" autoCapitalize="characters" autoComplete="off" aria-describedby="reg-ref-note" />
                <div id="reg-ref-note" aria-live="polite" style={{ fontSize: 12.5, marginTop: 5, minHeight: 16, color: codeState === 'bad' ? 'var(--danger)' : codeState === 'ok' ? 'var(--success)' : 'var(--text-muted)' }}>
                  {codeState === 'ok' && referrer ? '✓ ' + referrer.name + "'s code. Your first BoQ is on us." : null}
                  {codeState === 'bad' ? "We don't recognise that code. Check it, or leave it blank." : null}
                </div>
              </div>
              <button type="submit" className="btn-primary full-width" disabled={loading}>
                {loading ? 'Creating account...' : 'Create Account'}
              </button>
            </form>
            <div className="auth-footer">
              Already have an account? <Link to="/login">Sign in</Link>
            </div>
          </div>
        </div>

      </div>
    </>
  );
}

const styles = {
  formWrap: { width: '100%', maxWidth: 420 },
  googleBtn: { display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 10, padding: '11px 14px', borderRadius: 10, border: '1.5px solid var(--border-input)', background: 'var(--bg-input)', color: 'var(--text-primary)', fontSize: 14, fontWeight: 600, textDecoration: 'none', width: '100%', boxSizing: 'border-box', transition: 'opacity 0.2s' },
  divider: { display: 'flex', alignItems: 'center', gap: 10, margin: '16px 0' },
  dividerLine: { flex: 1, height: 1, background: 'var(--border)' },
  dividerText: { color: 'var(--text-muted)', fontSize: 12 },
};
