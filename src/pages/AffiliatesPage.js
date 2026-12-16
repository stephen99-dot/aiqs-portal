import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Youtube, Store, Users, Calculator, PenTool, HardHat, Link2, QrCode, Share2, LayoutDashboard, Wallet, Send } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { apiFetch } from '../utils/api';
import { money } from '../utils/referral';
import { isNative } from '../native/platform';
import { useTrustpilotReviews } from '../components/TrustpilotReviewCarousel';
import './AffiliatesPage.css';

// ═══ /affiliates — become an affiliate ═══════════════════════════════════════
// Public. Someone with an audience of builders applies; the admin approves.
// Signed out: the form makes their account too (no free BoQ) and signs them
// in. Signed in: just the application questions. Approved affiliates earn a
// share of the cash collected from the builders they send, paid by Stripe Connect.
//
// Every £ figure on this page comes from /api/public/affiliates/info, which
// works it out with the same code that books commission (referrals.js), so the
// page and the payouts cannot disagree. Reviews appear only when Trustpilot
// has real ones.

const SITE = 'https://theaiqs.co.uk';
const pounds = (p) => '£' + Math.round((Number(p) || 0) / 100).toLocaleString('en-GB');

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

const AUDIENCES = [
  [Youtube, 'Trade creators', 'YouTube, TikTok, Instagram or a podcast for builders? Put your link in your bio and under your videos.'],
  [Store, 'Merchants and trade counters', 'Print your QR code for the counter. Builders scan it while their order is picked.'],
  [Users, 'Trade bodies and groups', 'Run a Facebook group, forum or association? Offer members a free Bill of Quantities as a perk.'],
  [Calculator, 'Accountants and bookkeepers', 'Your trade clients price jobs every week. Point them at quicker, properly measured quotes.'],
  [PenTool, 'Architects and designers', 'Your clients need their drawings priced. Send them somewhere that measures and prices them properly.'],
  [HardHat, 'Builders who know builders', 'Already use AI QS? Apply and earn cash on the builders you send, instead of free jobs.'],
];

function useInView(ref) {
  const [inView, setInView] = useState(false);
  useEffect(() => {
    if (!ref.current || typeof IntersectionObserver === 'undefined') return undefined;
    const io = new IntersectionObserver(([e]) => setInView(e.isIntersecting), { threshold: 0.05 });
    io.observe(ref.current);
    return () => io.disconnect();
  }, [ref]);
  return inView;
}

export default function AffiliatesPage() {
  const { user, loginWithToken } = useAuth();
  const navigate = useNavigate();
  const [info, setInfo] = useState(null);
  const [status, setStatus] = useState(null);
  const [form, setForm] = useState({ fullName: '', email: '', password: '', company: '', phone: '', website: '', audience: '', how_promote: '', terms: false, website_url: '' });
  const [more, setMore] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [perMonth, setPerMonth] = useState(3);
  const [pick, setPick] = useState('pack10');
  const reviews = useTrustpilotReviews();
  const applyRef = useRef(null);
  const applyInView = useInView(applyRef);

  useEffect(() => { apiFetch('/public/affiliates/info').then(setInfo).catch(() => {}); }, []);
  useEffect(() => {
    if (!user) { setStatus(null); return; }
    apiFetch('/referrals/me').then((r) => setStatus((r.affiliate && r.affiliate.status) || 'none')).catch(() => setStatus('none'));
  }, [user]);
  useEffect(() => {
    const before = document.title;
    document.title = 'Become an AI QS affiliate: earn ' + (info ? info.commission_pct : 20) + '% for ' + (info ? info.months : 12) + ' months';
    return () => { document.title = before; };
  }, [info]);

  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));
  const pct = info ? info.commission_pct : 20;
  const months = info ? info.months : 12;
  const ex = useMemo(() => Object.fromEntries(((info && info.examples) || []).map((e) => [e.key, e])), [info]);
  const chosen = ex[pick];
  const freeBoq = info ? pounds(info.free_boq_pence) : '£150';

  async function submit(e) {
    e.preventDefault();
    setError('');
    if (!user && (!form.fullName.trim() || !form.email.trim())) { setError('Please give your name and email address.'); return; }
    if (!user && form.password.length < 8) { setError('Please choose a password of at least 8 characters.'); return; }
    if (!form.terms) { setError('Please tick to accept the affiliate terms.'); return; }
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

  // ── The apply panel, by where they are ────────────────────────────────────
  let panel;
  if (isNative()) {
    panel = <p style={{ color: 'var(--text-secondary)', lineHeight: 1.7, margin: 0 }}>The affiliate programme is run from the AI QS website. Sign in there on a computer to apply.</p>;
  } else if (done || status === 'pending') {
    panel = (
      <>
        <h3 style={{ margin: '0 0 10px', fontSize: 22 }}>Application received</h3>
        <p style={{ color: 'var(--text-secondary)', lineHeight: 1.7 }}>Thanks. We'll look at it and email you within two working days. While you wait, your referral link already works: builders you send get their first BoQ free.</p>
        <Link to="/refer" className="aff-btn aff-btn--primary">See your referral link</Link>
      </>
    );
  } else if (status === 'approved') {
    panel = (
      <>
        <h3 style={{ margin: '0 0 14px', fontSize: 22 }}>You're already an affiliate</h3>
        <button type="button" className="aff-btn aff-btn--primary" onClick={() => navigate('/affiliate')}>Open your affiliate dashboard</button>
      </>
    );
  } else if (status === 'suspended') {
    panel = <p style={{ color: 'var(--text-secondary)', margin: 0 }}>Your affiliate account is on hold. Please contact us.</p>;
  } else {
    panel = (
      <form onSubmit={submit} noValidate className="aff-form">
        <h3 style={{ margin: '0 0 4px', fontSize: 22 }}>Apply in two minutes</h3>
        <p style={{ margin: 0, color: 'var(--text-muted)', fontSize: 14 }}>
          {user ? 'Signed in as ' + user.email + '.' : <>Already have an account? <Link to="/login?next=/affiliates" style={{ color: 'var(--accent)', fontWeight: 600 }}>Sign in</Link> first.</>}
        </p>
        <div style={{ position: 'absolute', left: -10000, width: 1, height: 1, overflow: 'hidden' }} aria-hidden="true">
          <label>Leave this empty <input type="text" tabIndex={-1} autoComplete="off" value={form.website_url} onChange={(e) => set('website_url', e.target.value)} /></label>
        </div>
        {!user && (
          <>
            <div className="aff-row2">
              <div><label className="aff-f" htmlFor="aff-name">Your name *</label><input id="aff-name" type="text" autoComplete="name" value={form.fullName} onChange={(e) => set('fullName', e.target.value)} required /></div>
              <div><label className="aff-f" htmlFor="aff-email">Email *</label><input id="aff-email" type="email" autoComplete="email" value={form.email} onChange={(e) => set('email', e.target.value)} required /></div>
            </div>
            <label className="aff-f" htmlFor="aff-pass">Choose a password *</label>
            <input id="aff-pass" type="password" autoComplete="new-password" value={form.password} onChange={(e) => set('password', e.target.value)} minLength={8} placeholder="At least 8 characters" required />
          </>
        )}
        <label className="aff-f" htmlFor="aff-web">Where do you reach builders?</label>
        <input id="aff-web" type="text" value={form.website} onChange={(e) => set('website', e.target.value)} placeholder="Your website, channel or social profile" />
        <label className="aff-f" htmlFor="aff-aud">Tell us about your audience</label>
        <textarea id="aff-aud" value={form.audience} onChange={(e) => set('audience', e.target.value)} placeholder="e.g. 8,000 builders and roofers on Instagram, a trade counter in Leeds, a Facebook group for extension builders" />
        {!more ? (
          <button type="button" className="aff-more" onClick={() => setMore(true)}>+ Add how you'd promote us{user ? '' : ', company and phone'} (optional)</button>
        ) : (
          <>
            {!user && (
              <div className="aff-row2">
                <div><label className="aff-f" htmlFor="aff-co">Company</label><input id="aff-co" type="text" autoComplete="organization" value={form.company} onChange={(e) => set('company', e.target.value)} /></div>
                <div><label className="aff-f" htmlFor="aff-ph">Phone</label><input id="aff-ph" type="tel" autoComplete="tel" value={form.phone} onChange={(e) => set('phone', e.target.value)} /></div>
              </div>
            )}
            <label className="aff-f" htmlFor="aff-how">How would you promote AI QS?</label>
            <textarea id="aff-how" value={form.how_promote} onChange={(e) => set('how_promote', e.target.value)} placeholder="e.g. a video review, a link in my newsletter, QR codes at the counter" />
          </>
        )}
        <details className="aff-terms">
          <summary>Read the affiliate terms</summary>
          <div className="aff-terms-box"><AffiliateTerms info={info} /></div>
        </details>
        <label className="aff-agree">
          <input type="checkbox" checked={form.terms} onChange={(e) => set('terms', e.target.checked)} />
          <span>I agree to the affiliate terms.</span>
        </label>
        {error && <div className="aff-error" role="alert">{error}</div>}
        <button type="submit" className="aff-btn aff-btn--primary" style={{ width: '100%', opacity: busy ? 0.7 : 1 }} disabled={busy}>{busy ? 'Sending…' : 'Apply now'}</button>
        <p style={{ margin: '12px 0 0', fontSize: 13, color: 'var(--text-muted)', textAlign: 'center' }}>Free to join. No obligation.</p>
      </form>
    );
  }

  // ── Calculator ─────────────────────────────────────────────────────────────
  const calc = chosen ? {
    perBuilder: chosen.per_builder_pence,
    perMonth: perMonth * chosen.per_builder_pence,
    perYear: perMonth * 12 * chosen.per_builder_pence,
  } : null;

  const tp = reviews && reviews.reviews && reviews.reviews.length ? reviews : null;
  const showSticky = !applyInView && !isNative() && status !== 'approved';

  return (
    <div className="aff">
      {/* Top bar */}
      <header className="aff-top">
        <div className="aff-wrap">
          {user
            ? <Link to="/dashboard" className="aff-logo">AI <span>QS</span></Link>
            : <a href={SITE} className="aff-logo">AI <span>QS</span></a>}
          <nav>
            <a href="#earnings" className="aff-hide-sm">Earnings</a>
            <a href="#how" className="aff-hide-sm">How it works</a>
            <a href="#faq" className="aff-hide-sm">FAQ</a>
            {user ? <Link to="/dashboard" className="aff-hide-sm">Dashboard</Link> : <Link to="/login?next=/affiliates">Sign in</Link>}
            <a href="#apply" className="aff-btn aff-btn--primary aff-btn--small">Apply</a>
          </nav>
        </div>
      </header>

      {/* Hero */}
      <section className="aff-hero">
        <div className="aff-wrap">
          <div>
            <div className="aff-eyebrow">AI QS affiliate programme</div>
            <h1>Send builders our way. <em>Earn {pct}%</em> for {months} months.</h1>
            <p>Your link gives builders their first Bill of Quantities free (worth {freeBoq}). Every time they buy a job pack or MAX in their first {months} months, you get {pct}% of what we collect, paid straight to your bank.</p>
            <div className="aff-hero-ctas">
              <a href="#apply" className="aff-btn aff-btn--primary">Apply in 2 minutes</a>
              <a href="#earnings" className="aff-btn aff-btn--ghost">Work out your earnings</a>
            </div>
            {ex.pack20 && (
              <div className="aff-chips">
                <span className="aff-chip"><strong>{money(ex.pack20.commission_pence)}</strong> from one 20-job pack</span>
                <span className="aff-chip"><strong>{money(ex.max_month.per_builder_pence)}</strong> from a year of MAX monthly</span>
                <span className="aff-chip"><strong>£0</strong> to join</span>
              </div>
            )}
          </div>
          {ex.pack20 && (
            <div className="aff-demo" aria-label="Example of the affiliate dashboard">
              <div className="aff-demo-head"><span>Your affiliate dashboard</span><span className="aff-demo-tag">Example</span></div>
              <div className="aff-demo-stats">
                <div className="aff-demo-stat"><b>3</b><span>Builders</span></div>
                <div className="aff-demo-stat"><b>{pounds(ex.pack20.commission_pence + ex.max_year.commission_pence + ex.max_month.commission_pence * 3)}</b><span>Earned</span></div>
                <div className="aff-demo-stat"><b>{pounds(ex.pack20.commission_pence)}</b><span>Paid out</span></div>
              </div>
              <div className="aff-demo-row"><div>Builder 1 · 20-job pack<small>{pct}% of {money(ex.pack20.collected_pence)} collected</small></div><span className="aff-demo-amt">+{money(ex.pack20.commission_pence)}</span></div>
              <div className="aff-demo-row"><div>Builder 2 · MAX yearly<small>{pct}% of {money(ex.max_year.collected_pence)} collected</small></div><span className="aff-demo-amt">+{money(ex.max_year.commission_pence)}</span></div>
              <div className="aff-demo-row"><div>Builder 3 · MAX monthly<small>every month for {months} months</small></div><span className="aff-demo-amt">+{money(ex.max_month.commission_pence)}/mo</span></div>
            </div>
          )}
        </div>
      </section>

      {/* Trust strip */}
      <div className="aff-strip">
        <div className="aff-wrap">
          <span>Free to join</span>
          <span>Paid to your bank by Stripe</span>
          <span>Live dashboard of every sign-up and payment</span>
          <span>{months} months on every builder</span>
          {info && <span>Payouts from {money(info.min_payout_pence)}</span>}
        </div>
      </div>

      {/* Earnings */}
      <section className="aff-section" id="earnings">
        <div className="aff-wrap">
          <div className="aff-eyebrow">Your earnings</div>
          <h2 className="aff-h2">What could you earn?</h2>
          <p className="aff-lead">Move the slider to the number of builders you'd send each month who go on to buy, and pick what they'd mostly buy.</p>
          <div className="aff-calc">
            <div className="aff-card">
              <label className="aff-label" htmlFor="aff-slider">Builders you send each month who buy</label>
              <div className="aff-range-row">
                <input id="aff-slider" className="aff-range" type="range" min="1" max="30" value={perMonth} onChange={(e) => setPerMonth(Number(e.target.value))} />
                <div className="aff-range-val" aria-live="polite">{perMonth}</div>
              </div>
              <div className="aff-label">What they mostly buy</div>
              <div className="aff-picks" role="group" aria-label="What they mostly buy">
                {((info && info.examples) || []).map((e) => (
                  <button key={e.key} type="button" className="aff-pick" aria-pressed={pick === e.key} onClick={() => setPick(e.key)}>
                    {e.label}<small>{money(e.price_pence)}{e.monthly ? ' a month' : ''}</small>
                  </button>
                ))}
              </div>
            </div>
            <div className="aff-card aff-result">
              <div style={{ fontSize: 14, color: '#94A3B8' }}>A year of referrals could earn you</div>
              <div className="aff-result-big">{calc ? pounds(calc.perYear) : '—'}</div>
              <div className="aff-result-sub">{perMonth * 12} builders over a year{chosen ? ', each on ' + (chosen.label.startsWith('MAX') ? '' : 'a ') + chosen.label : ''}</div>
              <div className="aff-result-grid">
                <div><b>{calc ? money(calc.perBuilder) : '—'}</b><span>per builder{chosen && chosen.monthly ? ' over ' + months + ' months' : ''}</span></div>
                <div><b>{calc ? pounds(calc.perMonth) : '—'}</b><span>from each month's {perMonth} builder{perMonth === 1 ? '' : 's'}</span></div>
              </div>
              <p className="aff-fine">An estimate from today's prices for builders who pay by card: {pct}% of the payment less VAT and the card fee. Monthly plans count for {months} months while the builder stays subscribed, so their commission reaches you month by month. App Store payments earn a little less. What you really earn depends on what each builder buys.</p>
            </div>
          </div>
          {info && info.examples && (
            <table className="aff-table">
              <thead><tr><th>When a builder you send buys</th><th>They pay</th><th>You get</th></tr></thead>
              <tbody>
                {info.examples.map((e) => (
                  <tr key={e.key}>
                    <td>{e.label}</td>
                    <td>{money(e.price_pence)}{e.monthly ? ' a month' : ''}</td>
                    <td><strong>{money(e.commission_pence)}</strong>{e.monthly ? ' a month, up to ' + money(e.per_builder_pence) : ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </section>

      {/* The offer */}
      <section className="aff-section aff-section--alt">
        <div className="aff-wrap aff-offer">
          <div className="aff-ticket">
            <small>What your link gives them</small>
            <b>First BoQ free</b>
            <p>A full Bill of Quantities, measured and priced from their drawings, worth {freeBoq}. On you, through your link.</p>
            <div className="aff-ticket-code">YOUR-CODE</div>
          </div>
          <div>
            <div className="aff-eyebrow">An easy yes</div>
            <h2 className="aff-h2">Something builders actually want</h2>
            <p className="aff-lead" style={{ marginBottom: 18 }}>You're not asking anyone to buy anything. You're handing them a free, professionally priced bill for their next job.</p>
            <ul className="aff-list">
              <li><span><strong>Measured and priced from their drawings</strong> at current UK rates, back the same day: an Excel BoQ plus a Word findings report.</span></li>
              <li><span><strong>MAX, the AI estimator</strong>, prices small jobs from the builder's own rates in minutes.</span></li>
              <li><span><strong>No catch for them.</strong> After the free BoQ they pay normal prices; your link never costs them more.</span></li>
            </ul>
          </div>
        </div>
      </section>

      {/* Who it's for */}
      <section className="aff-section">
        <div className="aff-wrap">
          <div className="aff-eyebrow">Who it's for</div>
          <h2 className="aff-h2">Anyone builders listen to</h2>
          <p className="aff-lead">You don't need to be a builder or an AI QS customer. If builders know you, you can earn.</p>
          <div className="aff-grid">
            {AUDIENCES.map(([Icon, h, p]) => (
              <div className="aff-tile" key={h}>
                <div className="aff-icon"><Icon size={20} color="#D97706" /></div>
                <h3>{h}</h3>
                <p>{p}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* How it works */}
      <section className="aff-section aff-section--alt" id="how">
        <div className="aff-wrap">
          <div className="aff-eyebrow">How it works</div>
          <h2 className="aff-h2">Three steps, then it runs itself</h2>
          <div className="aff-grid" style={{ marginTop: 28 }}>
            {[
              ['Apply', 'Two minutes. We review every application, usually within two working days, and email you.'],
              ['Share your link', 'You get your own link, code and QR. Builders who use any of them get their first BoQ free.'],
              ['Get paid', 'Every sign-up and payment shows on your dashboard. Connect Stripe once and payouts go to your bank.'],
            ].map(([h, p], i) => (
              <div className="aff-tile" key={h}>
                <div className="aff-step-num">{i + 1}</div>
                <h3>{h}</h3>
                <p>{p}</p>
              </div>
            ))}
          </div>
          <div className="aff-grid" style={{ marginTop: 18 }}>
            {[
              [Link2, 'Your link and code', 'One short link for bios and messages, and a code builders can type in when they sign up.'],
              [QrCode, 'A QR code', 'For the counter, the van, site boards and flyers. Scanning it opens your link.'],
              [Share2, 'One-tap sharing', 'Send it by WhatsApp or email, with a message ready to go.'],
              [LayoutDashboard, 'Live dashboard', 'Link opens, sign-ups, paying builders, and every commission as it lands.'],
              [Wallet, 'Payouts by Stripe', 'Commission is held for ' + (info ? info.hold_days : 30) + ' days, then paid to your bank once at least ' + (info ? money(info.min_payout_pence) : '£25.00') + ' is due.'],
              [Send, 'Website too', 'Builders who send drawings through our website from your link count for you as well.'],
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

      {/* Reviews, only when Trustpilot has real ones */}
      {tp && (
        <section className="aff-section">
          <div className="aff-wrap">
            <div className="aff-eyebrow">What builders say</div>
            <h2 className="aff-h2">Builders rate us on Trustpilot</h2>
            {tp.business && tp.business.trust_score != null && (
              <p className="aff-lead">TrustScore {tp.business.trust_score}{tp.business.number_of_reviews ? ' from ' + tp.business.number_of_reviews + ' reviews' : ''}.</p>
            )}
            <div className="aff-grid">
              {tp.reviews.slice(0, 3).map((r, i) => (
                <div className="aff-review" key={r.id || i}>
                  <div className="aff-stars" aria-label={(r.rating || 5) + ' out of 5 stars'}>{'★'.repeat(Math.max(1, Math.min(5, Math.round(r.rating || 5))))}</div>
                  {r.title && <strong>{r.title}</strong>}
                  <p>{String(r.text || r.body || '').slice(0, 240)}{String(r.text || r.body || '').length > 240 ? '…' : ''}</p>
                  <small>{r.author || r.consumer_name || r.name || 'Trustpilot reviewer'}</small>
                </div>
              ))}
            </div>
            <p style={{ marginTop: 18 }}><a href={(tp.business && tp.business.url) || 'https://uk.trustpilot.com/review/theaiqs.co.uk'} target="_blank" rel="noopener noreferrer" style={{ color: 'var(--accent)', fontWeight: 600 }}>Read every review on Trustpilot →</a></p>
          </div>
        </section>
      )}

      {/* FAQ */}
      <section className="aff-section" id="faq">
        <div className="aff-wrap">
          <div className="aff-eyebrow">Questions</div>
          <h2 className="aff-h2">Good to know</h2>
          <div className="aff-faq">
            {[
              ['How much will I earn?', `${pct}% of the cash we collect from each builder you send, for their first ${months} months: every job pack and MAX payment, not just the first. Cash collected is the payment less VAT and the card fee (or less VAT and the App Store or Google Play cut when they pay in the app).${ex.pack20 ? ' For example, a ' + money(ex.pack20.price_pence) + ' 20-job pack paid by card earns you ' + money(ex.pack20.commission_pence) + '.' : ''}`],
              ['Who can join?', "Anyone builders listen to: trade creators, merchants, trade bodies, accountants, designers, and builders themselves. You don't have to be an AI QS customer. We review every application, usually within two working days."],
              ['Does it cost anything?', 'No. Joining is free and there is nothing to buy.'],
              ['When and how do I get paid?', `Commission is held for ${info ? info.hold_days : 30} days in case of refunds, then it becomes payable. We pay by Stripe straight to your bank once at least ${info ? money(info.min_payout_pence) : '£25.00'} is payable. You connect your own Stripe account from your dashboard; it takes a few minutes.`],
              ['What do the builders I send get?', `Their first Bill of Quantities free (normally ${freeBoq}). After that they pay our normal prices. Your link never costs them more.`],
              ['How do you know a builder came from me?', `They open your link or scan your QR code, which is remembered on their device so they can sign up later. Or they type your code in the Referral code box when they sign up, or on our website's Send Drawings form. If they forget, they can add it from Refer a builder in their account in their first ${info ? info.attach_days : 30} days, before they buy anything.`],
              ['What if a builder asks for a refund?', "The commission on that payment is cancelled. If you've already been paid it, it comes off your next payout."],
              ['Does my link work before I am approved?', 'Yes. Builders who join while your application is being reviewed still get their free BoQ, and count as a normal customer referral (free jobs for you when they buy). Everyone who joins after you are approved earns you commission.'],
              ['Can I refer myself or my own company?', 'No. Only builders who are new to AI QS count, and referring yourself or your own business does not.'],
              ['What about tax?', "You're responsible for your own tax on what you earn. Your dashboard keeps a record of every payout."],
            ].map(([q, a]) => (
              <details key={q}><summary>{q}</summary><p>{a}</p></details>
            ))}
          </div>
        </div>
      </section>

      {/* Apply */}
      <section className="aff-section aff-section--alt" id="apply" ref={applyRef}>
        <div className="aff-wrap aff-apply">
          <div>
            <div className="aff-eyebrow">Apply</div>
            <h2 className="aff-h2">Start earning from the builders you know</h2>
            <p className="aff-lead" style={{ marginBottom: 0 }}>{pct}% of what we collect, for {months} months, on every builder you send.</p>
            <ol className="aff-next">
              <li><span>Apply here. It takes two minutes and makes your account.</span></li>
              <li><span>We review it, usually within two working days, and email you.</span></li>
              <li><span>Share your link, connect Stripe, and watch the commission land.</span></li>
            </ol>
          </div>
          <div className="aff-card" style={{ padding: 28 }}>{panel}</div>
        </div>
      </section>

      {/* Closing band */}
      <section className="aff-band">
        <div className="aff-wrap">
          <h2 className="aff-h2">Know builders? Start earning.</h2>
          <p>Give them a free Bill of Quantities. Get {pct}% of what they spend with us for {months} months.</p>
          <a href="#apply" className="aff-btn aff-btn--primary">Apply in 2 minutes</a>
        </div>
      </section>

      <footer className="aff-foot">
        <div className="aff-wrap">
          <span>© {new Date().getFullYear()} TheAIQS Ltd</span>
          <nav>
            <a href={SITE}>theaiqs.co.uk</a>
            <a href={SITE + '/privacy.html'}>Privacy</a>
            <a href={SITE + '/terms.html'}>Terms</a>
            <a href="mailto:hello@theaiqs.com">hello@theaiqs.com</a>
          </nav>
        </div>
      </footer>

      {/* Phone: apply bar until the form is on screen */}
      <div className="aff-sticky" data-hidden={showSticky ? 'false' : 'true'}>
        <span>Earn <b>{pct}%</b> for {months} months</span>
        <a href="#apply" className="aff-btn aff-btn--primary aff-btn--small">Apply now</a>
      </div>
    </div>
  );
}
