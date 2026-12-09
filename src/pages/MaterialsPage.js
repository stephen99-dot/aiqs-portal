import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { apiFetch } from '../utils/api';
import { openMax, fmtMoney2 } from '../utils/max';
import useIsMobile from '../utils/useIsMobile';
import { PageHeader, Card, Modal, Button, SkeletonCard, EmptyState } from '../ui';
import MaxUpsell from '../components/max/MaxUpsell';
import WatchHow from '../components/learn/WatchHow';
import { SearchIcon, SparklesIcon, XIcon, AlertTriangleIcon } from '../components/Icons';
import { PriceBasis, Thumb, MerchantLink, FreshnessNote, ShelfPrice, ageLabel, STALE_DAYS } from '../components/max/MaterialBits';

// ═══ Material prices — live from the merchants ══════════════════════════════
// Search the shared catalogue: every product with the best price to buy it at
// today (read from the merchant's own product page), how old that price is,
// the spread across Wickes, Screwfix, Toolstation and B&Q, and a link to the
// product. Part of the MAX package — the same prices MAX uses to cost the
// materials on an estimate. Read-only: the catalogue is shared.

const LIVE_KEY = 'aiqs_materials_live_only';

function ProductTile({ p, onOpen }) {
  const b = p.best;
  return (
    <button type="button" className="mat-tile" onClick={() => onOpen(p)}>
      <Thumb src={p.image_url} alt="" size={64} />
      <span className="mat-tile__body">
        <span className="mat-tile__cat">{p.category}</span>
        <span className="mat-tile__name">{p.name}</span>
        {b ? <ShelfPrice price={b.price} priceExVat={b.price_ex_vat} unit={b.unit || p.unit} /> : <span className="mat-price mat-price--none">No price yet</span>}
        <span className="mat-tile__meta">
          {b && <PriceBasis basis={b.basis} ageDays={b.age_days} compact />}
          {b && <span>{b.supplier}</span>}
          {p.live_suppliers && p.live_suppliers.length > 1 && <span>{p.live_suppliers.length} merchants</span>}
          {b && b.in_stock === false && <span className="mat-oos">Out of stock</span>}
        </span>
      </span>
    </button>
  );
}

function ProductDetail({ id, onClose }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let gone = false;
    apiFetch('/max/materials/product/' + encodeURIComponent(id))
      .then((r) => { if (!gone) setData(r.product); })
      .catch((e) => { if (!gone) setError(e.message || 'Could not load that product.'); });
    return () => { gone = true; };
  }, [id]);

  const offers = (data && data.offers) || [];
  const live = offers.filter((o) => o.kind === 'live').sort((a, b) => (a.suspect ? 1 : 0) - (b.suspect ? 1 : 0) || (b.fresh ? 1 : 0) - (a.fresh ? 1 : 0) || a.price - b.price);
  const guide = offers.filter((o) => o.kind === 'guide');
  const cheapestLive = live.filter((o) => !o.suspect && o.fresh).sort((a, b) => a.price - b.price)[0];

  return (
    <Modal title={data ? data.name : 'Material'} onClose={onClose} maxWidth={620}
      footer={<>
        <Button variant="secondary" onClick={onClose}>Close</Button>
        {data && <Button onClick={() => { onClose(); openMax({ prompt: 'How much is ' + data.name + ' at each merchant today?', send: true }); }}><SparklesIcon size={14} color="currentColor" /> Ask MAX</Button>}
      </>}>
      {error && <p>{error}</p>}
      {!data && !error && <SkeletonCard />}
      {data && (
        <div className="mat-detail">
          <div className="mat-detail__head">
            <Thumb src={data.image_url} alt={data.name} size={84} />
            <div>
              <div className="mat-tile__cat">{data.category}</div>
              {data.best ? <ShelfPrice price={data.best.price} priceExVat={data.best.price_ex_vat} unit={data.best.unit || data.unit} big /> : <span className="mat-price mat-price--none">No price yet</span>}
              {data.best && <div className="mat-detail__best">Best at {data.best.supplier} · <PriceBasis basis={data.best.basis} ageDays={data.best.age_days} /></div>}
            </div>
          </div>

          <h4 className="mat-detail__h">Live prices — read from the merchant's own page</h4>
          {live.length === 0 && <p className="mat-detail__none">No merchant price read for this product yet. The guide figures below are typical prices, not checked at a merchant.</p>}
          {live.map((o) => (
            <div key={o.id} className={'mat-offer' + (o.suspect ? ' mat-offer--suspect' : '') + (cheapestLive && o.id === cheapestLive.id ? ' mat-offer--best' : '')}>
              <div className="mat-offer__who">
                <strong>{o.supplier}</strong>
                {cheapestLive && o.id === cheapestLive.id && <em>cheapest</em>}
                <span className="mat-offer__when">{o.fresh ? 'checked ' + ageLabel(o.age_days) : 'checked ' + ageLabel(o.age_days) + ' — older than ' + STALE_DAYS + ' days'}</span>
                {o.suspect && <span className="mat-offer__warn"><AlertTriangleIcon size={12} /> Looks like a pack or bulk price (the typical price is {fmtMoney2(o.guide_price)}) — MAX does not use it</span>}
              </div>
              <ShelfPrice price={o.price} priceExVat={o.price_ex_vat} unit={o.unit} />
              <div className="mat-offer__end">
                {!o.in_stock && <span className="mat-oos">Out of stock</span>}
                <MerchantLink url={o.url} supplier={o.supplier}>View</MerchantLink>
              </div>
            </div>
          ))}

          {guide.length > 0 && (
            <>
              <h4 className="mat-detail__h">Guide prices — typical figures, not checked at the merchant</h4>
              <div className="mat-guides">
                {guide.slice(0, 8).map((o) => <span key={o.id} className="mat-guide">{o.supplier} <strong>{fmtMoney2(o.price)}</strong>{o.unit ? '/' + o.unit : ''}</span>)}
              </div>
            </>
          )}
          <p className="mat-detail__foot">Shelf prices include VAT. MAX costs estimates ex VAT, and only uses live prices from the last {STALE_DAYS} days to change one.</p>
        </div>
      )}
    </Modal>
  );
}

export default function MaterialsPage() {
  const { user } = useAuth();
  const isMobile = useIsMobile(760);
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState(params.get('q') || '');
  const [category, setCategory] = useState(params.get('category') || '');
  const [liveOnly, setLiveOnly] = useState(() => { try { return localStorage.getItem(LIVE_KEY) !== '0'; } catch (e) { return true; } });
  const [results, setResults] = useState(null);
  const [categories, setCategories] = useState([]);
  const [status, setStatus] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [limit, setLimit] = useState(36);
  const openId = params.get('product');
  const timer = useRef(null);
  const allowed = !!user && (user.maxEnabled || user.role === 'admin');

  const run = useCallback((query, cat, live, lim) => {
    setLoading(true);
    const p = new URLSearchParams();
    if (query.trim()) p.set('q', query.trim());
    if (cat) p.set('category', cat);
    if (live) p.set('live', '1');
    p.set('limit', query.trim() ? '30' : String(lim || 36));
    return apiFetch('/max/materials/search?' + p.toString())
      .then((r) => {
        setResults(r.results || []);
        if (r.categories) setCategories(r.categories);
        if (r.status) setStatus(r.status);
        setError('');
      })
      .catch((e) => setError(e.message || 'Could not load prices.'))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    if (!allowed) return undefined;
    clearTimeout(timer.current);
    timer.current = setTimeout(() => run(q, category, liveOnly, limit), q ? 250 : 0);
    return () => clearTimeout(timer.current);
  }, [q, category, liveOnly, limit, run, allowed]);

  // A new search, category or toggle starts from the first page again.
  useEffect(() => { setLimit(36); }, [q, category, liveOnly]);

  useEffect(() => { try { localStorage.setItem(LIVE_KEY, liveOnly ? '1' : '0'); } catch (e) { /* fine */ } }, [liveOnly]);

  const openProduct = (p) => { const next = new URLSearchParams(params); next.set('product', p.id); setParams(next, { replace: false }); };
  const closeProduct = () => { const next = new URLSearchParams(params); next.delete('product'); setParams(next, { replace: true }); };

  if (!allowed) {
    return (
      <div className="page page--wide">
        <PageHeader kicker="Live from the merchants" title="Material prices" subtitle="Today's prices at Wickes, Screwfix, Toolstation and B&Q — and every MAX estimate's materials priced at them." />
        <MaxUpsell />
      </div>
    );
  }

  const liveCats = categories.filter((c) => !liveOnly || c.live > 0);

  return (
    <div className="page page--wide mat-page">
      <PageHeader
        kicker="Live from the merchants"
        title="Material prices"
        subtitle="Today's shelf prices at Wickes, Screwfix, Toolstation and B&Q, read from their own product pages. MAX prices every estimate's materials at these."
        actions={<><WatchHow video="materials" /><Button variant="secondary" onClick={() => openMax({ prompt: 'Price these materials: ', keyboard: true })}><SparklesIcon size={14} color="currentColor" /> Ask MAX for prices</Button></>}
      />
      <FreshnessNote status={status} style={{ marginBottom: 14 }} />

      <div className="mat-search">
        <SearchIcon size={17} color="var(--text-muted)" />
        <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={isMobile ? 'Plasterboard 12.5mm, 25kg multi-finish…' : 'Search — "plasterboard 12.5mm", "multi-finish 25kg", "4x2 treated", "facing brick"'} aria-label="Search material prices" autoComplete="off" />
        {q && <button type="button" className="mat-search__clear" onClick={() => setQ('')} aria-label="Clear the search"><XIcon size={15} /></button>}
      </div>

      <div className="mat-filters">
        <label className="mat-toggle"><input type="checkbox" checked={liveOnly} onChange={(e) => setLiveOnly(e.target.checked)} /> <span>Live prices only</span></label>
        <div className="mat-chips" role="group" aria-label="Categories">
          <button type="button" className={'mat-chip' + (!category ? ' mat-chip--on' : '')} onClick={() => setCategory('')}>All</button>
          {liveCats.map((c) => (
            <button key={c.name} type="button" className={'mat-chip' + (category === c.name ? ' mat-chip--on' : '')} onClick={() => setCategory(category === c.name ? '' : c.name)}>
              {c.name}<span>{liveOnly ? c.live : c.count}</span>
            </button>
          ))}
        </div>
      </div>

      {error && <Card style={{ marginBottom: 12 }}><Card.Body>{error}</Card.Body></Card>}
      {loading && !results && <div className="mat-grid">{Array.from({ length: 6 }).map((_, i) => <SkeletonCard key={i} />)}</div>}
      {results && results.length === 0 && !loading && (
        <EmptyState icon={SearchIcon} title="Nothing matched" body={liveOnly ? 'No live price for that yet — try without "Live prices only", or ask MAX to look it up.' : 'Try the product with its size, e.g. "plasterboard 12.5mm".'} />
      )}
      {results && results.length > 0 && (
        <>
          <div className="mat-count">{q.trim() ? results.length + ' match' + (results.length === 1 ? '' : 'es') : (category || (liveOnly ? 'Live prices from every category' : 'Every category'))}{loading ? ' · updating…' : ''}</div>
          <div className={'mat-grid' + (loading ? ' mat-grid--busy' : '')}>
            {results.map((p) => <ProductTile key={p.id} p={p} onOpen={openProduct} />)}
          </div>
          {!q.trim() && results.length >= limit && limit < 120 && (
            <div style={{ display: 'flex', justifyContent: 'center', marginTop: 14 }}>
              <Button variant="secondary" onClick={() => setLimit((n) => Math.min(120, n + 36))} disabled={loading}>{loading ? 'Loading…' : 'Show more'}</Button>
            </div>
          )}
        </>
      )}

      {status && status.suppliers && status.suppliers.length > 0 && (
        <div className="mat-sources">
          {status.suppliers.map((s) => <span key={s.supplier}><strong>{s.supplier}</strong> {s.fresh} live{s.prices > s.fresh ? ' · ' + (s.prices - s.fresh) + ' older' : ''}</span>)}
          <span>Prices are read from the merchants' pages twice a week. Shelf prices include VAT.</span>
        </div>
      )}

      {openId && <ProductDetail id={openId} onClose={closeProduct} />}
    </div>
  );
}
