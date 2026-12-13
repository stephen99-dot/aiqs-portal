import React, { useState, useEffect, useCallback, useRef } from 'react';
import { apiFetch, authedFetch } from '../../utils/api';
import { saveBlob } from '../../native/saveFile';
import { fmtMoney2, openMax } from '../../utils/max';
import { Button, Card, SkeletonRows, useToast } from '../../ui';
import { RefreshIcon, DownloadIcon, SparklesIcon, AlertTriangleIcon, CheckCircleIcon, PackageIcon } from '../Icons';
import { PriceBasis, Thumb, MerchantLink, FreshnessNote, ageLabel } from './MaterialBits';

// ═══ An estimate's materials at today's merchant prices ═════════════════════
// The buy list MAX made when it priced the job (or lists now from the lines),
// each material matched to a product at Wickes, Screwfix, Toolstation or B&Q:
// what it costs today, how old the price is, what each merchant's basket
// comes to, and whether the lines' rates carry enough for their materials.
//
// "Update material costs" raises only the library / estimated lines that are
// light (never lowers, never touches the builder's own rates) and can be
// undone. It needs the page saved first: it rewrites lines on the server.

export default function EstimateMaterials({ estimateId, version, currency, locked, dirty, onChanged, isMobile }) {
  const toast = useToast();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [supplier, setSupplier] = useState('');
  const [showAll, setShowAll] = useState(false);
  const [mixTotal, setMixTotal] = useState(null);
  const ref = useRef(null);

  const load = useCallback((sup) => {
    setLoading(true);
    const q = sup ? '?supplier=' + encodeURIComponent(sup) : '';
    return apiFetch('/max/estimates/' + estimateId + '/materials' + q)
      .then((r) => { setData(r); setError(''); if (!sup && r && r.schedule) setMixTotal(r.schedule.summary.cost_ex_vat); })
      .catch((e) => setError(e.message || 'Could not price the materials.'))
      .finally(() => setLoading(false));
  }, [estimateId]);

  useEffect(() => { load(supplier); }, [load, supplier, version]);

  // Opened from MAX's card (…#materials): bring the card into view.
  useEffect(() => {
    if (!loading && window.location.hash === '#materials' && ref.current) {
      ref.current.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, [loading]);

  const act = async (action, extra) => {
    if (dirty && action !== 'build') { toast.error('Save your changes first.'); return; }
    setBusy(action);
    try {
      const r = await apiFetch('/max/estimates/' + estimateId + '/materials', { method: 'POST', body: JSON.stringify({ action, supplier: supplier || undefined, ...(extra || {}) }) });
      setData(r);
      if (!supplier && r && r.schedule) setMixTotal(r.schedule.summary.cost_ex_vat);
      if (action === 'apply') {
        const n = r.applied ? r.applied.changes.length : 0;
        toast.success(n ? 'Raised ' + n + ' rate' + (n === 1 ? '' : 's') + ' (+' + fmtMoney2(r.applied.added_ex_vat, currency) + ' ex VAT)' : 'Nothing to change — your rates cover today\'s materials');
      } else if (action === 'undo') toast.success('Put the rates back');
      else toast.success('Materials listed and priced');
      if (action !== 'build' && onChanged) onChanged();
    } catch (e) {
      toast.error(e.message || 'That did not work.');
    } finally { setBusy(''); }
  };

  const download = async () => {
    try {
      const r = await authedFetch('/api/max/estimates/' + estimateId + '/materials?format=csv' + (supplier ? '&supplier=' + encodeURIComponent(supplier) : ''));
      if (!r.ok) throw new Error('Could not build the shopping list.');
      await saveBlob(await r.blob(), ((data && data.estimate && data.estimate.quote_number) || 'estimate') + '-materials.csv');
    } catch (e) { toast.error(e.message || 'Download failed.'); }
  };

  const header = (
    <Card.Header
      title={<span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}><PackageIcon size={16} color="var(--accent)" /> Materials at today's merchant prices</span>}
      extra={data && data.has_list ? <button type="button" className="mat-iconbtn" onClick={() => load(supplier)} disabled={loading} aria-label="Check the prices again" title="Check the prices again"><RefreshIcon size={14} /></button> : null}
    />
  );

  if (loading && !data) {
    return <div ref={ref} id="materials"><Card style={{ marginBottom: 16 }}>{header}<Card.Body><SkeletonRows rows={4} /></Card.Body></Card></div>;
  }
  if (error && !data) {
    return <div ref={ref} id="materials"><Card style={{ marginBottom: 16 }}>{header}<Card.Body><div className="mat-empty">{error} <Button variant="secondary" size="sm" onClick={() => load(supplier)}>Try again</Button></div></Card.Body></Card></div>;
  }
  if (!data) return null;

  if (!data.has_list) {
    return (
      <div ref={ref} id="materials">
        <Card style={{ marginBottom: 16 }}>
          {header}
          <Card.Body>
            <FreshnessNote status={data.status} style={{ marginBottom: 10 }} />
            <div className="mat-empty">
              <p>MAX can list the materials these lines need and price them at Wickes, Screwfix, Toolstation and B&amp;Q — what each merchant's basket comes to, and whether your rates carry enough for today's material prices.</p>
              {data.can_build && <Button onClick={() => act('build')} disabled={!!busy} busyLabel="Listing the materials…">{busy === 'build' ? 'Listing the materials…' : <><SparklesIcon size={14} color="currentColor" /> List and price the materials</>}</Button>}
            </div>
          </Card.Body>
        </Card>
      </div>
    );
  }

  const s = data.schedule.summary;
  const chk = data.check.summary;
  const baskets = data.schedule.baskets || [];
  const rows = data.schedule.rows || [];
  const visible = showAll ? rows : rows.slice(0, isMobile ? 6 : 10);
  const light = (data.check.lines || []).filter((e) => e.status === 'light');
  const lightOwn = light.filter((e) => e.own_rate);
  const topUpsDone = data.top_ups || [];

  return (
    <div ref={ref} id="materials">
      <Card style={{ marginBottom: 16 }}>
        {header}
        <Card.Body>
          <FreshnessNote status={data.status} style={{ marginBottom: 12 }} />

          <div className="mat-stats">
            <div className="mat-stat mat-stat--hero">
              <div className="mat-stat__k">{supplier ? 'At ' + supplier + ' where they have it' : 'Best prices, mixed merchants'}</div>
              <div className="mat-stat__v">{fmtMoney2(s.cost_ex_vat, 'GBP')}</div>
              <div className="mat-stat__s">ex VAT{currency && currency !== 'GBP' ? ' · UK merchants, in £' : ''} · {s.priced} of {s.items} priced: {[s.live ? s.live + ' live' + (s.newest_days != null ? ' (' + ageLabel(s.newest_days) + ')' : '') : null, s.live_stale ? s.live_stale + ' older' : null, s.guide ? s.guide + ' guide' : null].filter(Boolean).join(', ') || 'none'}</div>
            </div>
            <div className="mat-stat">
              <div className="mat-stat__k">Your rates allow</div>
              <div className="mat-stat__v">{fmtMoney2(chk.allowance_ex_vat, currency)}</div>
              <div className="mat-stat__s">for these lines' materials</div>
            </div>
            <div className={'mat-stat' + (chk.needed_ex_vat > chk.allowance_ex_vat * 1.05 ? ' mat-stat--warn' : '')}>
              <div className="mat-stat__k">Today's prices need</div>
              <div className="mat-stat__v">{fmtMoney2(chk.needed_ex_vat, currency)}</div>
              <div className="mat-stat__s">+{chk.sundries_pct}% sundries{chk.markup_pct ? ' · +' + chk.markup_pct + '% your markup' : ''}</div>
            </div>
            {data.split && data.split.materials_share_pct != null && (
              <div className="mat-stat">
                <div className="mat-stat__k">Labour / materials</div>
                <div className="mat-stat__v">{100 - data.split.materials_share_pct}% / {data.split.materials_share_pct}%</div>
                <div className="mat-split" aria-hidden="true"><i style={{ width: (100 - data.split.materials_share_pct) + '%' }} /></div>
              </div>
            )}
          </div>

          {!locked && chk.top_ups > 0 && (
            <div className="mat-banner mat-banner--warn">
              <AlertTriangleIcon size={17} color="var(--warning)" />
              <div className="mat-banner__text">
                <strong>{chk.top_ups} line{chk.top_ups === 1 ? ' is' : 's are'} light on materials at today's prices.</strong>
                {light.filter((e) => e.top_up).slice(0, 3).map((e) => e.item + ' ' + fmtMoney2(e.top_up.from_rate, currency) + ' → ' + fmtMoney2(e.top_up.to_rate, currency)).join(' · ')}{chk.top_ups > 3 ? ' …' : ''}. Raising them adds {fmtMoney2(chk.top_up_ex_vat, currency)} ex VAT. Library and estimated rates only — never lowered.
              </div>
              <Button size="sm" onClick={() => act('apply')} disabled={!!busy || dirty} title={dirty ? 'Save your changes first' : undefined} busyLabel="Updating…">{busy === 'apply' ? 'Updating…' : 'Update material costs'}</Button>
            </div>
          )}
          {topUpsDone.length > 0 && (
            <div className="mat-banner mat-banner--done">
              <CheckCircleIcon size={17} color="var(--success)" />
              <div className="mat-banner__text">
                <strong>MAX raised {topUpsDone.length} rate{topUpsDone.length === 1 ? '' : 's'} to today's material prices.</strong>
                {topUpsDone.slice(0, 4).map((t) => t.item + ' ' + fmtMoney2(t.from_rate, currency) + ' → ' + fmtMoney2(t.to_rate, currency)).join(' · ')}{topUpsDone.length > 4 ? ' …' : ''}
              </div>
              {data.can_undo && !locked && <Button variant="secondary" size="sm" onClick={() => act('undo')} disabled={!!busy || dirty} busyLabel="Undoing…">{busy === 'undo' ? 'Undoing…' : 'Undo'}</Button>}
            </div>
          )}
          {lightOwn.length > 0 && (
            <div className="mat-banner">
              <AlertTriangleIcon size={17} color="var(--text-muted)" />
              <div className="mat-banner__text">
                <strong>Worth checking your own rate{lightOwn.length === 1 ? '' : 's'}:</strong>
                {lightOwn.slice(0, 3).map((e) => e.item + ' allows ' + fmtMoney2(e.materials_allowance, currency) + ' for materials; today needs ' + fmtMoney2(e.needed_ex_vat, currency)).join(' · ')}. MAX never changes your own rates.
              </div>
            </div>
          )}

          {baskets.length > 0 && (
            <div className="mat-baskets" role="group" aria-label="Price the list at one merchant">
              <button type="button" className={'mat-basket' + (!supplier ? ' mat-basket--on' : '')} onClick={() => setSupplier('')}>
                <span className="mat-basket__name">Best of each</span>
                <span className="mat-basket__total">{mixTotal != null ? fmtMoney2(mixTotal, 'GBP') : '—'}</span>
                <span className="mat-basket__meta">mixed merchants</span>
              </button>
              {baskets.map((b) => (
                <button key={b.supplier} type="button" className={'mat-basket' + (supplier === b.supplier ? ' mat-basket--on' : '') + (b.cheapest ? ' mat-basket--best' : '')} onClick={() => setSupplier(b.supplier)}>
                  <span className="mat-basket__name">{b.supplier}{b.cheapest ? <em>cheapest</em> : b.most_items && baskets.length > 1 && b.lines < b.of_lines ? <em className="mat-basket__most">most items</em> : null}</span>
                  <span className="mat-basket__total">{fmtMoney2(b.total_ex_vat, 'GBP')}</span>
                  <span className="mat-basket__meta">{b.lines} of {b.of_lines} items · live{b.out_of_stock ? ' · ' + b.out_of_stock + ' out of stock' : ''}</span>
                </button>
              ))}
            </div>
          )}

          <div className="mat-rows">
            {visible.map((r) => {
              const c = r.chosen;
              return (
                <div key={r.ref} className={'mat-row' + (r.status !== 'priced' ? ' mat-row--muted' : '')}>
                  <Thumb src={r.material && r.material.image_url} alt="" size={isMobile ? 40 : 44} />
                  <div className="mat-row__main">
                    <div className="mat-row__name">{r.name}</div>
                    <div className="mat-row__meta">
                      <span>{r.qty} {r.unit}</span>
                      {r.for_item && <span>for {r.for_item}</span>}
                      {r.material && r.material.name.toLowerCase() !== r.name.toLowerCase() && <span title="The product it was matched to">≈ {r.material.name}</span>}
                    </div>
                    {r.status === 'priced' && r.alternatives && r.alternatives.length > 0 && (
                      <div className="mat-row__alts">Also: {r.alternatives.slice(0, 3).map((a) => a.supplier + ' ' + fmtMoney2(a.price, 'GBP') + (a.kind === 'guide' ? ' (guide)' : '')).join(' · ')}</div>
                    )}
                    {r.status === 'unmatched' && <div className="mat-row__alts">Not in the price list yet{r.suggestion ? ' — closest: ' + r.suggestion : ''}.</div>}
                    {r.status === 'unit_mismatch' && <div className="mat-row__alts">Sold per {c && c.unit ? c.unit : 'a different unit'} — check the quantity.</div>}
                  </div>
                  <div className="mat-row__price">
                    {c ? (
                      <>
                        <div className="mat-row__unit">{c.supplier} · {fmtMoney2(c.price, 'GBP')}/{c.unit || r.unit}</div>
                        <div className="mat-row__total">{r.cost_ex_vat != null ? fmtMoney2(r.cost_ex_vat, 'GBP') : '—'}<small> ex VAT</small></div>
                        <div className="mat-row__tags"><PriceBasis basis={c.basis} ageDays={c.age_days} compact={isMobile} />{c.in_stock === false && <span className="mat-basis mat-basis--old">Out of stock</span>}<MerchantLink url={c.url} supplier={c.supplier}>View</MerchantLink></div>
                      </>
                    ) : <div className="mat-row__unit">No price</div>}
                  </div>
                </div>
              );
            })}
          </div>
          {rows.length > visible.length && <button type="button" className="mat-more" onClick={() => setShowAll(true)}>Show all {rows.length} materials</button>}

          <div className="mat-foot">
            <Button variant="secondary" size="sm" onClick={download}><DownloadIcon size={13} color="currentColor" /> Shopping list (CSV)</Button>
            <Button variant="ghost" size="sm" onClick={() => openMax({ prompt: 'Where\'s cheapest for the materials on this estimate?', send: true })}><SparklesIcon size={13} color="currentColor" /> Ask MAX</Button>
            <Button variant="ghost" size="sm" onClick={() => act('build', { force: true })} disabled={!!busy} busyLabel="Listing…">{busy === 'build' ? 'Listing…' : 'Re-list from the lines'}</Button>
            <span className="mat-foot__note">Shelf prices include VAT; totals here are ex VAT. A guide price was not checked at the merchant.</span>
          </div>
        </Card.Body>
      </Card>
    </div>
  );
}
