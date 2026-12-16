import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { apiFetch } from '../utils/api';
import { Button, Card, Banner, Badge, Stat, PageHeader, SkeletonCard, Input, useToast } from '../ui';
import QrCode from '../components/QrCode';
import { isNative } from '../native/platform';
import { normaliseCode } from '../utils/referral';

// ═══ Settings → Refer a builder ══════════════════════════════════════════════
// Your link, ways to share it, what you earn and who has joined. Free jobs for
// customers; an approved affiliate's link earns commission instead (/affiliate).
// No prices here: the app shows this page too.

const STATE = {
  joined: { label: 'Joined', tone: 'neutral' },
  customer: { label: 'Customer', tone: 'info' },
  on_the_way: { label: 'Free jobs on the way', tone: 'warning' },
  earned: { label: 'Free jobs earned', tone: 'success' },
};

export function shareText(link) {
  return 'I use AI QS for my Bills of Quantities. Your first one is free with my link: ' + link;
}

export function ShareButtons({ link, size = 'sm' }) {
  const toast = useToast();
  const text = shareText(link);
  async function copy() {
    try { await navigator.clipboard.writeText(link); toast.success('Link copied'); }
    catch (e) { window.prompt('Copy your link', link); }
  }
  async function shareNative() {
    try { await navigator.share({ title: 'Your first BoQ is free', text, url: link }); } catch (e) { /* cancelled */ }
  }
  return (
    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
      <Button size={size} onClick={copy}>Copy link</Button>
      {typeof navigator !== 'undefined' && navigator.share && <Button size={size} variant="secondary" onClick={shareNative}>Share…</Button>}
      <Button size={size} variant="secondary" href={'https://wa.me/?text=' + encodeURIComponent(text)} target="_blank" rel="noopener noreferrer">WhatsApp</Button>
      <Button size={size} variant="secondary" href={'mailto:?subject=' + encodeURIComponent('Your first BoQ is free') + '&body=' + encodeURIComponent(text)}>Email</Button>
    </div>
  );
}

function fmt(iso) {
  if (!iso) return '';
  const d = new Date(String(iso).replace(' ', 'T') + (/[zZ]|[+-]\d\d:?\d\d$/.test(iso) ? '' : 'Z'));
  return isNaN(d) ? '' : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

// "Did someone send you?" A new account that missed the code at sign-up can
// type it here, for as long as the server would still accept it (new, not yet
// paid, no referrer). It credits whoever sent them.
function AddCodeCard({ until, onAdded }) {
  const toast = useToast();
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function add(e) {
    e.preventDefault();
    setError('');
    const c = normaliseCode(code);
    if (c.length < 4) { setError('Please type the code you were given.'); return; }
    setBusy(true);
    try {
      const out = await apiFetch('/referrals/claim', { method: 'POST', body: JSON.stringify({ code: c, source: isNative() ? 'app' : 'claim' }) });
      toast.success(out.name ? 'Code added. ' + out.name + ' gets the credit.' : 'Code added.');
      onAdded();
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }
  return (
    <Card style={{ marginBottom: 20 }} id="add-code">
      <Card.Body>
        <form onSubmit={add} style={{ display: 'flex', gap: 16, flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <div style={{ flex: '1 1 260px', minWidth: 0 }}>
            <div style={{ fontWeight: 700, marginBottom: 4 }}>Did someone send you to AI QS?</div>
            <div style={{ fontSize: '0.88rem', color: 'var(--text-muted)', lineHeight: 1.55 }}>
              Type the code they gave you so they get the credit.{until ? ' You can add one until ' + fmt(until) + '.' : ''}
            </div>
          </div>
          <div style={{ display: 'flex', gap: 8, flex: '0 1 320px' }}>
            <Input value={code} onChange={(e) => setCode(normaliseCode(e.target.value))} placeholder="e.g. DAVE42" aria-label="Referral code" autoCapitalize="characters" style={{ minWidth: 0 }} />
            <Button type="submit" disabled={busy}>{busy ? 'Adding…' : 'Add code'}</Button>
          </div>
        </form>
        {error && <div role="alert" style={{ marginTop: 10, color: 'var(--danger)', fontSize: '0.88rem' }}>{error}</div>}
      </Card.Body>
    </Card>
  );
}

export default function ReferPage() {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');

  function load() { apiFetch('/referrals/me').then(setData).catch((e) => setError(e.message)); }
  useEffect(load, []);

  if (error) return <div className="page" style={{ maxWidth: 900 }}><PageHeader title="Refer a builder" /><Banner tone="danger">{error}</Banner></div>;
  if (!data) return <div className="page" style={{ maxWidth: 900 }}><PageHeader title="Refer a builder" /><SkeletonCard /></div>;

  const aff = data.affiliate || { status: 'none' };
  const cash = aff.status === 'approved';

  return (
    <div className="page" style={{ maxWidth: 900 }}>
      <PageHeader
        title="Refer a builder"
        subtitle={cash
          ? 'Builders you send get their first BoQ free. As an affiliate, you earn commission on the cash we collect from them, after VAT and card or app store fees.'
          : 'Builders you send get their first BoQ free. When they buy, you get free jobs.'}
      />

      {data.add_code && data.add_code.open && <AddCodeCard until={data.add_code.until} onAdded={load} />}

      <Card style={{ marginBottom: 20 }}>
        <Card.Body>
        <div style={{ display: 'flex', gap: 24, flexWrap: 'wrap', alignItems: 'center' }}>
          <div style={{ flex: '1 1 320px', minWidth: 0 }}>
            <div style={{ fontSize: '0.8rem', fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: 6 }}>Your link</div>
            <div style={{ fontSize: '1.05rem', fontWeight: 700, wordBreak: 'break-all', marginBottom: 6 }}>{data.link}</div>
            <div style={{ fontSize: '0.85rem', color: 'var(--text-muted)', marginBottom: 14, lineHeight: 1.55 }}>Or they can type your code <strong style={{ color: 'var(--text-primary)' }}>{data.code}</strong> in the <em>Referral code</em> box when they sign up, or on our website's Send Drawings form.</div>
            <ShareButtons link={data.link} />
          </div>
          <div style={{ flex: '0 0 auto' }}>
            <QrCode value={data.link} size={150} title="QR code for your referral link" />
            <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)', textAlign: 'center', marginTop: 6 }}>Show it on site</div>
          </div>
        </div>
        </Card.Body>
      </Card>

      <div className="ui-grid" style={{ '--grid-min': '150px', marginBottom: 20 }}>
        <Stat value={data.visits} label="Link opens" />
        <Stat value={data.joined} label="Joined" />
        <Stat value={data.paying} label="Customers" />
        {!cash && <Stat value={data.jobs_earned} label="Free jobs earned" accent />}
        {!cash && data.jobs_on_the_way > 0 && <Stat value={data.jobs_on_the_way} label="On the way" />}
      </div>

      {!cash && (
        <Card style={{ marginBottom: 20 }}>
          <Card.Header title="What you get" />
          <Card.Body>
          <p style={{ margin: '0 0 12px', color: 'var(--text-muted)', fontSize: '0.9rem' }}>For each builder who joins with your link, on their first purchase:</p>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.92rem' }}>
            <tbody>
              {data.rewards.filter((r) => r.jobs > 0).map((r) => (
                <tr key={r.buys} style={{ borderTop: '1px solid var(--border)' }}>
                  <td style={{ padding: '9px 0' }}>They {r.verb || 'buy'} {r.buys}{r.note ? <span style={{ color: 'var(--text-muted)' }}> ({r.note})</span> : null}</td>
                  <td style={{ padding: '9px 0', textAlign: 'right', fontWeight: 700 }}>{r.jobs} free job{r.jobs === 1 ? '' : 's'}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p style={{ margin: '12px 0 0', color: 'var(--text-muted)', fontSize: '0.82rem', lineHeight: 1.6 }}>
            Free jobs land on your account {data.hold_days} days after their payment and work like any BoQ credit. Each builder counts once, for their first purchase. Their free first BoQ, and a single BoQ, don't earn jobs. Refunded payments don't count.
          </p>
          </Card.Body>
        </Card>
      )}

      <Card style={{ marginBottom: 20 }}>
        <Card.Header title="Builders you've referred" extra={<span>{data.people.length}</span>} />
        <Card.Body>
        {data.people.length === 0 ? (
          <p style={{ margin: 0, color: 'var(--text-muted)', fontSize: '0.9rem' }}>Nobody yet. Send your link to a builder who prices their own jobs.</p>
        ) : (
          <div>
            {data.people.map((p, i) => {
              const s = STATE[p.state] || STATE.joined;
              return (
                <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '10px 0', borderTop: i ? '1px solid var(--border)' : 'none' }}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: 600 }}>{p.name}</div>
                    <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                      Joined {fmt(p.joined_at)}
                      {p.state === 'on_the_way' && p.jobs_land_on ? ' · ' + p.jobs + ' free job' + (p.jobs === 1 ? '' : 's') + ' land ' + fmt(p.jobs_land_on) : ''}
                      {p.state === 'earned' ? ' · ' + p.jobs + ' free job' + (p.jobs === 1 ? '' : 's') : ''}
                    </div>
                  </div>
                  <Badge tone={s.tone}>{s.label}</Badge>
                </div>
              );
            })}
          </div>
        )}
        </Card.Body>
      </Card>

      {!isNative() && (
        <Banner tone="accent">
          {aff.status === 'approved' && <span>You're an affiliate. <Link to="/affiliate" style={{ fontWeight: 700, color: 'var(--accent)' }}>Open your affiliate dashboard</Link> for commission and payouts.</span>}
          {aff.status === 'pending' && <span>Your affiliate application is with us. We'll email you once it has been reviewed.</span>}
          {(aff.status === 'none' || aff.status === 'rejected') && <span>Got an audience of builders? <Link to="/affiliates" style={{ fontWeight: 700, color: 'var(--accent)' }}>Become an affiliate</Link> and earn commission instead of free jobs.</span>}
          {aff.status === 'suspended' && <span>Your affiliate account is on hold. Please contact us.</span>}
        </Banner>
      )}

      {data.add_code && data.add_code.referred_by && (
        <p style={{ margin: '16px 0 0', color: 'var(--text-muted)', fontSize: '0.82rem' }}>You joined with {data.add_code.referred_by}'s code.</p>
      )}
    </div>
  );
}
