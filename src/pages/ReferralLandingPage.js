import React, { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { FileUp, Ruler, FileSpreadsheet, Copy, Check } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { apiFetch } from '../utils/api';
import { normaliseCode, rememberRef } from '../utils/referral';
import { isNative } from '../native/platform';
import './AffiliatesPage.css';
import './ReferralLandingPage.css';

// ═══ /r/CODE — someone's referral link ═══════════════════════════════════════
// Where a builder lands from a shared link or a scanned QR code: "Dave sent
// you a free BoQ". The code is kept on this device (60 days) so it still
// counts if they sign up later, with Google, or in the app, and it is shown
// big so they can type it on another device. Two ways in: send drawings on
// the website (the form carries the code) or create an account (the register
// form carries it). Claims match the website's own copy: same-day turnaround,
// Excel BoQ plus a Word findings report.

export const SITE_URL = 'https://theaiqs.co.uk';
const pounds = (p) => '£' + Math.round((Number(p) || 0) / 100).toLocaleString('en-GB');

export default function ReferralLandingPage() {
  const { user } = useAuth();
  const { code: raw } = useParams();
  const code = normaliseCode(raw);
  const [info, setInfo] = useState(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!code) { setInfo({ valid: false }); return undefined; }
    let live = true;
    apiFetch('/public/referrals/' + encodeURIComponent(code))
      .then((r) => { if (!live) return; setInfo(r); if (r.valid) rememberRef(r.code); })
      .catch(() => { if (live) setInfo({ valid: false }); });
    return () => { live = false; };
  }, [code]);

  useEffect(() => {
    if (!info || !info.valid) return undefined;
    const before = document.title;
    document.title = info.name + ' sent you a free Bill of Quantities | AI QS';
    return () => { document.title = before; };
  }, [info]);

  async function copyCode() {
    try { await navigator.clipboard.writeText(info.code); setCopied(true); setTimeout(() => setCopied(false), 2000); }
    catch (e) { window.prompt('Your code', info.code); }
  }

  const top = (
    <header className="aff-top">
      <div className="aff-wrap">
        <a href={SITE_URL} className="aff-logo">AI <span>QS</span></a>
        <nav>
          {user ? <Link to="/dashboard">Dashboard</Link> : <Link to="/login">Sign in</Link>}
        </nav>
      </div>
    </header>
  );

  // Loading, a dead link, or someone already signed in: a short card.
  if (!info || !info.valid || user) {
    let body;
    if (!info) body = <div className="loading-spinner" style={{ margin: '24px auto' }} />;
    else if (!info.valid) {
      body = (
        <>
          <h1>This link has expired</h1>
          <p>You can still get your first Bill of Quantities free: send us your drawings or create an account.</p>
          <div className="rl-ctas">
            {!isNative() && <a href={SITE_URL + '/send-drawings.html'} className="aff-btn aff-btn--primary">Send your drawings</a>}
            <Link to="/register" className="aff-btn rl-btn-plain">Create an account</Link>
          </div>
        </>
      );
    } else {
      body = (
        <>
          <h1>You're already signed in</h1>
          <p>This is {info.name}'s link for builders new to AI QS. If your account is brand new and you haven't bought anything yet, you can add their code <strong>{info.code}</strong> from Refer a builder in your account.</p>
          <div className="rl-ctas"><Link to="/refer" className="aff-btn aff-btn--primary">Add the code</Link><Link to="/dashboard" className="aff-btn rl-btn-plain">Go to your dashboard</Link></div>
        </>
      );
    }
    return (
      <div className="aff">
        {top}
        <div className="rl-simple"><div className="aff-card rl-simple-card">{body}</div></div>
      </div>
    );
  }

  const company = String(info.company || '').trim();
  const who = info.name + (company.length >= 2 ? ' at ' + company : '');
  const worth = info.free_boq_pence ? pounds(info.free_boq_pence) : null;
  const sendHref = SITE_URL + '/send-drawings.html?ref=' + encodeURIComponent(info.code) + '&via=r';
  const registerHref = '/register?ref=' + encodeURIComponent(info.code);

  return (
    <div className="aff">
      {top}

      <section className="aff-hero rl-hero">
        <div className="aff-wrap">
          <div>
            <div className="aff-eyebrow">A gift from {info.name}</div>
            <h1>{info.name} sent you a <em>free Bill of Quantities</em></h1>
            <p>{who} uses AI QS to price their jobs. Send us your drawings and your first BoQ is on us: every item measured and priced at current UK rates, back the same day{worth ? '. Normally ' + worth : ''}.</p>
            <div className="aff-hero-ctas">
              {!isNative() && <a href={sendHref} className="aff-btn aff-btn--primary">Send your drawings</a>}
              <Link to={registerHref} className={'aff-btn ' + (isNative() ? 'aff-btn--primary' : 'aff-btn--ghost')}>Create a free account</Link>
            </div>
            <div className="rl-signin">Already with us? <Link to="/login">Sign in</Link></div>
          </div>

          <div className="aff-ticket rl-ticket">
            <small>Your code from {info.name}</small>
            <b>{info.code}</b>
            <p>Saved on this {isNative() ? 'device' : 'phone'} already. Signing up on a different device? Type it in the <strong>Referral code</strong> box.</p>
            <button type="button" className="rl-copy" onClick={copyCode}>
              {copied ? <Check size={16} /> : <Copy size={16} />}{copied ? 'Copied' : 'Copy code'}
            </button>
          </div>
        </div>
      </section>

      <div className="aff-strip">
        <div className="aff-wrap">
          <span>First BoQ free{worth ? ' (worth ' + worth + ')' : ''}</span>
          <span>Back the same day</span>
          <span>Excel BoQ plus a Word findings report</span>
          <span>Plans, sketches or photos</span>
        </div>
      </div>

      <section className="aff-section">
        <div className="aff-wrap">
          <div className="aff-eyebrow">How it works</div>
          <h2 className="aff-h2">From drawings to a priced bill, the same day</h2>
          <div className="aff-grid" style={{ marginTop: 28 }}>
            {[
              [FileUp, '1. Send your drawings', "Plans, elevations and sections are ideal, but sketches, photos or a written brief work too. We'll flag anything we need to ask before pricing."],
              [Ruler, '2. We measure and price it', 'Our QS team measures every item from your drawings and prices it at current UK rates.'],
              [FileSpreadsheet, '3. Quote with confidence', 'You get an Excel Bill of Quantities and a Word findings report. Edit them, add your branding, or send them straight to your client.'],
            ].map(([Icon, h, p]) => (
              <div className="aff-tile" key={h}>
                <div className="aff-icon"><Icon size={20} color="#D97706" /></div>
                <h3>{h}</h3>
                <p>{p}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="aff-section aff-section--alt">
        <div className="aff-wrap">
          <div className="aff-eyebrow">Questions</div>
          <h2 className="aff-h2">Good to know</h2>
          <div className="aff-faq">
            {[
              ['Is my first BoQ really free?', "Yes. Your first Bill of Quantities is on us, fully measured and priced. After that you only pay if you want more, per job or with a job pack."],
              ['Do I need an account first?', "No. Send your drawings on our website and we'll set your account up with the job. Or create an account now and upload them from there."],
              ['Does ' + info.name + ' see my job?', 'No. ' + info.name + ' sees your first name and initial, and what you buy from us, so they can be thanked for sending you. Never your drawings, your jobs or your BoQs.'],
              ['Can I use the code on another device?', 'Yes. Type ' + info.code + ' in the Referral code box when you sign up, or on the Send Drawings form on our website.'],
            ].map(([q, a]) => (
              <details key={q}><summary>{q}</summary><p>{a}</p></details>
            ))}
          </div>
        </div>
      </section>

      <section className="aff-band">
        <div className="aff-wrap">
          <h2 className="aff-h2">Ready when you are</h2>
          <p>Send your drawings now and your first Bill of Quantities is free.</p>
          <div className="rl-ctas" style={{ justifyContent: 'center' }}>
            {!isNative() && <a href={sendHref} className="aff-btn aff-btn--primary">Send your drawings</a>}
            <Link to={registerHref} className={'aff-btn ' + (isNative() ? 'aff-btn--primary' : 'aff-btn--ghost')}>Create a free account</Link>
          </div>
        </div>
      </section>

      <footer className="aff-foot">
        <div className="aff-wrap">
          <span>© {new Date().getFullYear()} TheAIQS Ltd</span>
          <nav>
            <a href={SITE_URL}>theaiqs.co.uk</a>
            {!isNative() && <Link to="/affiliates">Earn by sharing AI QS</Link>}
            <a href={SITE_URL + '/privacy.html'}>Privacy</a>
            <a href={SITE_URL + '/terms.html'}>Terms</a>
          </nav>
        </div>
      </footer>
    </div>
  );
}
