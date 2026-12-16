import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { apiFetch } from '../utils/api';
import { useAuth } from '../context/AuthContext';
import { Card } from '../ui';
import { ShareButtons } from '../pages/ReferPage';

// "Refer a builder" on the dashboard (can be hidden) and on a delivered job
// (the moment they are happiest with us). In the portal only: never on the
// documents a builder sends their clients.
const HIDE_KEY = 'aiqs-ref-card-hidden';

export default function ReferralCard({ variant = 'dashboard' }) {
  const { user } = useAuth();
  const [data, setData] = useState(null);
  const [hidden, setHidden] = useState(() => {
    if (variant !== 'dashboard') return false;
    try { return localStorage.getItem(HIDE_KEY) === '1'; } catch (e) { return false; }
  });
  const isAdmin = user && user.role === 'admin';

  useEffect(() => {
    if (hidden || isAdmin || !user) return;
    let live = true;
    apiFetch('/referrals/me').then((d) => { if (live) setData(d); }).catch(() => {});
    return () => { live = false; };
  }, [hidden, isAdmin, user]);

  if (hidden || isAdmin || !data) return null;
  const cash = data.affiliate && data.affiliate.status === 'approved';
  const top = (data.rewards || []).reduce((m, r) => Math.max(m, r.jobs || 0), 0);
  const line = cash
    ? 'Builders you send get their first BoQ free, and you earn ' + data.affiliate.commission_pct + '% of the cash we collect from them, after VAT and card or app store fees.'
    : 'Builders you send get their first BoQ free. You get up to ' + top + ' free job' + (top === 1 ? '' : 's') + ' when they buy.';
  const title = variant === 'delivered' ? 'Know another builder who needs a BoQ?' : 'Refer a builder';

  function hide() {
    try { localStorage.setItem(HIDE_KEY, '1'); } catch (e) { /* private mode */ }
    setHidden(true);
  }

  return (
    <Card style={{ marginBottom: 16, borderColor: 'var(--border-accent)' }}>
      <Card.Body style={{ padding: '14px 20px' }}>
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 16, flexWrap: 'wrap' }}>
          <div style={{ flex: '1 1 280px', minWidth: 0 }}>
            <div style={{ fontWeight: 700, marginBottom: 4 }}>{title}</div>
            <div style={{ fontSize: '0.88rem', color: 'var(--text-muted)', lineHeight: 1.55 }}>
              {line} <Link to="/refer" style={{ fontWeight: 600, color: 'var(--accent)' }}>{data.joined > 0 ? 'Your referrals (' + data.joined + ')' : 'How it works'}</Link>
            </div>
            {variant === 'dashboard' && data.add_code && data.add_code.open && (
              <div style={{ fontSize: '0.82rem', color: 'var(--text-muted)', marginTop: 6 }}>
                Someone give you a code? <Link to="/refer#add-code" style={{ fontWeight: 600, color: 'var(--accent)' }}>Add it here</Link>
              </div>
            )}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <ShareButtons link={data.link} />
            {variant === 'dashboard' && (
              <button type="button" onClick={hide} aria-label="Hide" title="Hide" style={{ background: 'none', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', fontSize: 18, lineHeight: 1, padding: 4 }}>×</button>
            )}
          </div>
        </div>
      </Card.Body>
    </Card>
  );
}
