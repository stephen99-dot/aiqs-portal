import React, { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { apiFetch } from '../utils/api';
import { money } from '../utils/referral';
import { Button, Card, Banner, Badge, Stat, PageHeader, SkeletonCard } from '../ui';
import QrCode from '../components/QrCode';
import { ShareButtons } from './ReferPage';
import { isNative } from '../native/platform';

// ═══ /affiliate — the affiliate's dashboard ══════════════════════════════════
// Link and share, sign-ups and customers, commission (held / payable / paid),
// Stripe Connect payout account, payout history.

const REWARD_STATUS = {
  held: { label: 'Held', tone: 'warning' },
  review: { label: 'Being checked', tone: 'warning' },
  payable: { label: 'Payable', tone: 'info' },
  paid: { label: 'Paid', tone: 'success' },
};

function fmt(iso) {
  if (!iso) return '';
  const d = new Date(String(iso).replace(' ', 'T') + (/[zZ]|[+-]\d\d:?\d\d$/.test(iso) ? '' : 'Z'));
  return isNaN(d) ? '' : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

export default function AffiliatePage() {
  const [params] = useSearchParams();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [connectError, setConnectError] = useState('');

  function load() { apiFetch('/referrals/affiliate').then(setData).catch((e) => setError(e.message)); }
  useEffect(load, []);

  async function connect() {
    setConnectError('');
    try {
      const r = await apiFetch('/referrals/affiliate/connect', { method: 'POST', body: JSON.stringify({ return_to: '/affiliate' }) });
      if (r.url) window.location.href = r.url;
    } catch (e) { setConnectError(e.message); }
  }

  const header = <PageHeader title="Affiliate dashboard" subtitle="Your link, the builders you've sent and your commission." />;
  if (error) return <div className="page" style={{ maxWidth: 960 }}>{header}<Banner tone="danger">{error}</Banner></div>;
  if (!data) return <div className="page" style={{ maxWidth: 960 }}>{header}<SkeletonCard /></div>;

  if (data.status !== 'approved' && data.status !== 'suspended') {
    return (
      <div className="page" style={{ maxWidth: 960 }}>
        {header}
        <Card><Card.Body>
          {data.status === 'pending'
            ? <p style={{ margin: 0 }}>Your application is with us. We'll email you once it has been reviewed. Meanwhile your <Link to="/refer">referral link</Link> already works.</p>
            : <p style={{ margin: 0 }}>You're not an affiliate yet. <Link to="/affiliates">Apply to become one</Link></p>}
        </Card.Body></Card>
      </div>
    );
  }

  const b = data.balances || { held: 0, payable: 0, paid: 0 };
  return (
    <div className="page" style={{ maxWidth: 960 }}>
      {header}
      {data.status === 'suspended' && <Banner tone="danger" style={{ marginBottom: 16 }}>Your affiliate account is on hold, so new commission is not being paid. Please contact us.</Banner>}
      {params.get('stripe') === 'return' && data.stripe_ready && <Banner tone="success" style={{ marginBottom: 16 }}>Stripe is connected. Payouts will go to your bank.</Banner>}

      <Card style={{ marginBottom: 20 }}>
        <Card.Body>
        <div style={{ display: 'flex', gap: 24, flexWrap: 'wrap', alignItems: 'center' }}>
          <div style={{ flex: '1 1 320px', minWidth: 0 }}>
            <div style={{ fontSize: '0.8rem', fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: 6 }}>Your affiliate link</div>
            <div style={{ fontSize: '1.05rem', fontWeight: 700, wordBreak: 'break-all', marginBottom: 6 }}>{data.link}</div>
            <div style={{ fontSize: '0.85rem', color: 'var(--text-muted)', marginBottom: 14 }}>Code <strong style={{ color: 'var(--text-primary)' }}>{data.code}</strong> · {data.commission_pct}% of the cash collected for {data.months} months, after VAT and card or app store fees</div>
            <ShareButtons link={data.link} />
          </div>
          <QrCode value={data.link} size={140} title="QR code for your affiliate link" />
        </div>
        </Card.Body>
      </Card>

      <div className="ui-grid" style={{ '--grid-min': '150px', marginBottom: 20 }}>
        <Stat value={data.visits} label="Link opens" />
        <Stat value={data.joined} label="Sign-ups" />
        <Stat value={data.paying} label="Paying customers" />
        <Stat value={money(b.held)} label={'Held (' + data.hold_days + ' days)'} />
        {b.payable < 0
          ? <Stat value={money(-b.payable)} label="Comes off your next payout" />
          : <Stat value={money(b.payable)} label="Payable" accent />}
        <Stat value={money(b.paid)} label="Paid to you" />
      </div>

      <Card style={{ marginBottom: 20 }}>
        <Card.Header title="Payout account" />
        <Card.Body>
        {data.connect_test && (
          <Banner tone="info" style={{ marginBottom: 12 }}>Test mode: use Stripe's test details. No real money moves.</Banner>
        )}
        {data.stripe_ready ? (
          <p style={{ margin: 0 }}>Stripe is connected. We pay out once at least {money(data.min_payout_pence)} is payable.</p>
        ) : !data.connect_open ? (
          <p style={{ margin: 0, color: 'var(--text-muted)' }}>Connecting your bank opens soon. Your commission keeps building up here in the meantime.</p>
        ) : isNative() ? (
          <p style={{ margin: 0, color: 'var(--text-muted)' }}>Connect your payout account from the AI QS website on a computer.</p>
        ) : (
          <>
            <p style={{ margin: '0 0 12px', color: 'var(--text-muted)' }}>
              {data.stripe_connected ? 'Stripe still needs a few details before we can pay you.' : 'Connect a Stripe account so we can pay your commission to your bank. It takes a few minutes.'}
            </p>
            <Button onClick={connect}>{data.stripe_connected ? 'Finish Stripe set-up' : 'Connect Stripe'}</Button>
            {connectError && <div style={{ color: 'var(--danger)', marginTop: 10, fontSize: '0.9rem' }}>{connectError}</div>}
          </>
        )}
      </Card.Body>
      </Card>

      <Card style={{ marginBottom: 20 }}>
        <Card.Header title="Commission" />
        <Card.Body>
        {(!data.recent || !data.recent.length) ? (
          <p style={{ margin: 0, color: 'var(--text-muted)' }}>No commission yet. It appears here when a builder you sent pays for something.</p>
        ) : data.recent.map((r, i) => {
          // A refund after payout: owed back, then taken off a payout.
          const s = r.amount_pence < 0
            ? (r.status === 'paid' ? { label: 'Deducted', tone: 'neutral' } : { label: 'Off next payout', tone: 'warning' })
            : (REWARD_STATUS[r.status] || { label: r.status, tone: 'neutral' });
          return (
            <div key={i} style={{ display: 'flex', gap: 12, alignItems: 'center', padding: '9px 0', borderTop: i ? '1px solid var(--border)' : 'none' }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontWeight: 600 }}>{r.reason}</div>
                <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>{fmt(r.created_at)}{r.status === 'held' && r.hold_until ? ' · payable from ' + fmt(r.hold_until) : ''}</div>
              </div>
              <div style={{ fontWeight: 700, minWidth: 80, textAlign: 'right' }}>{money(r.amount_pence)}</div>
              <Badge tone={s.tone}>{s.label}</Badge>
            </div>
          );
        })}
      </Card.Body>
      </Card>

      <div style={{ display: 'flex', gap: 20, flexWrap: 'wrap' }}>
        <Card style={{ flex: '1 1 380px' }}>
          <Card.Header title="Builders you've sent" extra={<span>{(data.people || []).length}</span>} />
          <Card.Body>
          {(data.people || []).length === 0 ? <p style={{ margin: 0, color: 'var(--text-muted)' }}>Nobody yet.</p> : data.people.map((p, i) => (
            <div key={i} style={{ display: 'flex', justifyContent: 'space-between', gap: 10, padding: '8px 0', borderTop: i ? '1px solid var(--border)' : 'none' }}>
              <div><div style={{ fontWeight: 600 }}>{p.name}</div><div style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>Joined {fmt(p.joined_at)}</div></div>
              <div style={{ textAlign: 'right' }}>
                {p.reward_type === 'cash' ? <div style={{ fontWeight: 700 }}>{money(p.commission_pence)}</div> : <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>Free jobs</div>}
                <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>{p.paying ? 'Customer' : 'Signed up'}</div>
              </div>
            </div>
          ))}
        </Card.Body>
        </Card>
        <Card style={{ flex: '1 1 280px' }}>
          <Card.Header title="Payouts" />
        <Card.Body>
          {(!data.payouts || !data.payouts.length) ? <p style={{ margin: 0, color: 'var(--text-muted)' }}>No payouts yet.</p> : data.payouts.map((p) => (
            <div key={p.id} style={{ display: 'flex', justifyContent: 'space-between', padding: '8px 0', borderTop: '1px solid var(--border)' }}>
              <span>{fmt(p.created_at)}</span>
              <span style={{ fontWeight: 700 }}>{money(p.amount_pence)} {p.status !== 'paid' && <Badge tone={p.status === 'failed' ? 'danger' : p.status === 'test' ? 'info' : 'warning'} size="sm">{p.status === 'test' ? 'test, not real money' : p.status}</Badge>}</span>
            </div>
          ))}
        </Card.Body>
        </Card>
      </div>
    </div>
  );
}
