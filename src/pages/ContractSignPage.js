import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useParams } from 'react-router-dom';
import { resolveUrl } from '../utils/api';
import { CheckCircleIcon, DownloadIcon, FilePenIcon, AlertTriangleIcon, ShieldCheckIcon, XCircleIcon, ClockIcon } from '../components/Icons';
import ContractDocument, { contractMoney } from '../components/contracts/ContractDocument';
import { SignaturePad, SignatureMark, inkLength, MIN_INK } from '../components/contracts/Signature';
import '../styles/contracts.css';
import { publicPalette, luminance, shade } from '../utils/brandColours';

// ═══ The client's contract page — /c/<token> ═════════════════════════════════
// What the builder's client opens from the email: the builder's branding, the
// key information, every clause, the works and payments, then a sign box. No
// sign-in. Signing sends back the fingerprint of the version they read, so a
// contract changed underneath them can't be signed by accident. Afterwards the
// page is their copy: download it, and — for a consumer — cancel within the
// 14 days. Plain English, phone first, works in any light.

const dayText = (ymd) => (ymd ? new Date(ymd + 'T12:00:00Z').toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }) : '');
const when = (s) => {
  if (!s) return '';
  const d = new Date(/Z$|T/.test(s) ? s : String(s).replace(' ', 'T') + 'Z');
  return d.toLocaleString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' });
};

export default function ContractSignPage() {
  const { token } = useParams();
  const base = resolveUrl('/api/public/contracts/' + encodeURIComponent(token));
  const [data, setData] = useState(null);
  const [state, setState] = useState({ loading: true, error: '', code: '' });
  const [form, setForm] = useState({ name: '', email: '', signature: '', agree: false, esign: false, early: false });
  // Draw (finger, mouse, stylus) or type — drawing first, as on paper.
  const [mode, setMode] = useState('draw');
  const [drawing, setDrawing] = useState([]);
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState('');
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelForm, setCancelForm] = useState({ name: '', reason: '' });
  const signRef = useRef(null);
  const viewed = useRef(false);
  const [formInView, setFormInView] = useState(false);

  const load = useCallback(async () => {
    try {
      const r = await fetch(base);
      const body = await r.json().catch(() => ({}));
      if (!r.ok) { setState({ loading: false, error: body.error || 'This link could not be opened.', code: body.code || String(r.status) }); return; }
      setData(body);
      setState({ loading: false, error: '', code: '' });
      setForm((f) => ({ ...f, name: f.name || (body.document && body.document.parties.client.name) || '', email: f.email || (body.document && body.document.parties.client.email) || '' }));
      if (!viewed.current && body.status === 'sent') {
        viewed.current = true;
        fetch(base + '/viewed', { method: 'POST' }).catch(() => {});
      }
    } catch (e) {
      setState({ loading: false, error: 'This page could not load. Check your connection and try again.', code: 'NETWORK' });
    }
  }, [base]);
  useEffect(() => { load(); }, [load]);
  // The sticky "Sign" bar steps aside once the sign box is on screen.
  const status = data && data.status;
  useEffect(() => {
    const el = signRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') return undefined;
    const io = new IntersectionObserver(([e]) => setFormInView(e.isIntersecting), { threshold: 0.05 });
    io.observe(el);
    return () => io.disconnect();
  }, [status]);

  const doc = data && data.document;
  // The builder's colours, made safe to read: a white or pale brand colour
  // never becomes a white button on a white page.
  const pal = publicPalette(data && data.branding);
  // Headings in the contract: the button colour, darkened only if very pale.
  const primary = luminance(pal.button) > 190 ? shade(pal.button, 0.4) : pal.button;
  const set = (patch) => setForm((f) => ({ ...f, ...patch }));

  const sign = async (e) => {
    e.preventDefault();
    setFormError('');
    if (!form.name.trim()) return setFormError('Please enter your full name.');
    if (mode === 'draw' && inkLength(drawing) < MIN_INK) return setFormError(drawing.length ? 'Please draw your full signature in the box.' : 'Please sign in the box with your finger or mouse — or choose "Type it" to type your name.');
    if (mode === 'type' && !form.signature.trim()) return setFormError('Please type your name in the signature box.');
    if (!form.agree) return setFormError('Please tick to confirm you have read and agree to the contract.');
    if (!form.esign) return setFormError('Please tick to agree to sign electronically.');
    setBusy(true);
    try {
      const signed = mode === 'draw' ? { drawing } : { signature: form.signature.trim() };
      const r = await fetch(base + '/sign', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: form.name.trim(), email: form.email.trim(), ...signed, agree: form.agree, esign: form.esign, early_start: form.early, doc_hash: data.doc_hash }),
      });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) {
        setFormError(body.error || 'Could not sign. Please try again.');
        if (body.code === 'CHANGED') setTimeout(load, 1200);
        return;
      }
      await load();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (err) { setFormError('Could not reach the server. Check your connection and try again.'); }
    finally { setBusy(false); }
  };

  const cancel = async (e) => {
    e.preventDefault();
    setFormError('');
    if (!cancelForm.name.trim()) return setFormError('Please enter your name.');
    setBusy(true);
    try {
      const r = await fetch(base + '/cancel', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(cancelForm) });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) { setFormError(body.error || 'Could not cancel. Please email the builder.'); return; }
      setCancelOpen(false);
      await load();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (err) { setFormError('Could not reach the server. Please email the builder to cancel.'); }
    finally { setBusy(false); }
  };

  if (state.loading) return <div className="csign"><div className="csign__wrap"><div className="csign__loading">Loading your contract…</div></div></div>;
  if (state.error) {
    const updating = state.code === 'UPDATING';
    return (
      <div className="csign">
        <div className="csign__wrap">
          <div className="csign__message">
            {updating ? <ClockIcon size={30} color="#2563EB" /> : <AlertTriangleIcon size={30} color="#D97706" />}
            <h1>{updating ? 'This contract is being updated' : state.code === 'VOID' ? 'This contract has been withdrawn' : 'This link isn\'t working'}</h1>
            <p>{state.error}</p>
          </div>
        </div>
      </div>
    );
  }

  const builder = doc.parties.builder;
  const signed = data.status === 'signed';
  const cancelled = data.status === 'cancelled';
  const win = data.cancellation || {};
  const total = contractMoney(doc.price.total, doc.price.currency);

  return (
    <div className="csign" style={{ '--cs-primary': pal.primary, '--cs-on-primary': pal.onPrimary, '--cs-btn': pal.button, '--cs-on-btn': pal.onButton, '--cs-accent': pal.accent }}>
      <header className="csign__band">
        <div className="csign__band-in">
          {data.branding.has_logo
            ? <img className="csign__logo" src={base + '/logo'} alt={builder.short || builder.name} />
            : <div className="csign__company">{data.branding.company_name || builder.short}</div>}
          <div className="csign__band-meta">Contract {data.number}<span> · {total}</span></div>
        </div>
      </header>

      <div className="csign__wrap">
        {signed && (
          <div className="csign__status csign__status--ok" role="status">
            <CheckCircleIcon size={22} color="#059669" />
            <div>
              <strong>Signed by {data.signed.name} on {when(data.signed.at)}.</strong>
              {win.applies && win.open ? <> You can cancel without giving a reason until the end of <strong>{dayText(win.last_day)}</strong>.{data.signed.early_start ? ' You asked for work to start within that time — if you cancel, you pay for work done up to then.' : ' Work won\'t start until then.'}</> : null}
              {data.copy_by_email ? ' A signed copy has been emailed to you.' : ' Download your signed copy below and keep it.'}
            </div>
          </div>
        )}
        {cancelled && (
          <div className="csign__status csign__status--off" role="status">
            <XCircleIcon size={22} color="#DC2626" />
            <div><strong>This contract was cancelled on {when(data.cancelled.at)}.</strong> Any money you paid will be refunded within 14 days of the cancellation.</div>
          </div>
        )}
        {!signed && !cancelled && (
          <div className="csign__intro">
            <FilePenIcon size={22} color={primary} />
            <div>
              <strong>{builder.short || builder.name} has sent you a contract to sign.</strong> Read it through — the key information is first — then sign at the bottom. {doc.applies.cancellation_rights ? 'After signing you have 14 days to change your mind.' : ''}
            </div>
          </div>
        )}

        <div className="csign__actions">
          <a className="csign__btn csign__btn--ghost" href={base + '/pdf'}><DownloadIcon size={16} color="currentColor" /> Download PDF</a>
          {!signed && !cancelled && <button type="button" className="csign__btn" onClick={() => signRef.current && signRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' })}>Go to signing</button>}
          {signed && win.open && <button type="button" className="csign__btn csign__btn--ghost" onClick={() => { setCancelOpen(true); setTimeout(() => { const el = document.getElementById('csign-cancel'); if (el) el.scrollIntoView({ behavior: 'smooth' }); }, 50); }}>Cancel this contract</button>}
        </div>

        <ContractDocument doc={doc} primary={primary}>
          <section className="cdoc__section">
            <h2>Signatures</h2>
            <div className="cdoc__sigs">
              <div className="cdoc__sig">
                <div className="cdoc__sig-who">For {builder.name}</div>
                <div className="cdoc__sig-mark">{data.builder.sign_name}</div>
                <div className="cdoc__sig-meta">{builder.signatory}{builder.signatory_role ? ', ' + builder.signatory_role : ''} · {when(data.builder.signed_at)}</div>
              </div>
              <div className="cdoc__sig">
                <div className="cdoc__sig-who">Client — {doc.parties.client.display}</div>
                <div className="cdoc__sig-mark">
                  {signed || cancelled
                    ? (data.signed && data.signed.drawing ? <SignatureMark strokes={data.signed.drawing} title={'Signature of ' + data.signed.name} /> : data.signed && data.signed.signature)
                    : mode === 'draw'
                      ? (drawing.length ? <SignatureMark strokes={drawing} title="Your signature" /> : ' ')
                      : (form.signature || ' ')}
                </div>
                <div className="cdoc__sig-meta">{data.signed ? data.signed.name + ' · ' + when(data.signed.at) : 'Not signed yet'}</div>
              </div>
            </div>
          </section>
        </ContractDocument>

        {!signed && !cancelled && (
          <form ref={signRef} className="csign__card" onSubmit={sign} id="csign-sign">
            <h2>Sign the contract</h2>
            <p className="csign__lead">You are agreeing to {doc.project_name ? '"' + doc.project_name + '"' : 'the work'} at {doc.site} for <strong>{total}</strong>, paid as set out above.</p>
            <div className="csign__grid">
              <label className="csign__field"><span>Your full name</span><input value={form.name} onChange={(e) => set({ name: e.target.value })} autoComplete="name" required /></label>
              <label className="csign__field"><span>{data.copy_by_email ? 'Your email (for your signed copy)' : 'Your email'}</span><input type="email" value={form.email} onChange={(e) => set({ email: e.target.value })} autoComplete="email" /></label>
            </div>
            <div className="csign__sighead">
              <span>Your signature</span>
              <div className="csign__modes" role="tablist" aria-label="How to sign">
                <button type="button" role="tab" aria-selected={mode === 'draw'} className={mode === 'draw' ? 'is-on' : ''} onClick={() => { setMode('draw'); setFormError(''); }}>Draw it</button>
                <button type="button" role="tab" aria-selected={mode === 'type'} className={mode === 'type' ? 'is-on' : ''} onClick={() => { setMode('type'); setFormError(''); }}>Type it</button>
              </div>
            </div>
            {mode === 'draw' ? (
              <>
                <SignaturePad onChange={setDrawing} disabled={busy} label="Your signature" />
                <div className="csign__hint">Sign in the box with your finger, mouse or stylus — as you would on paper.</div>
              </>
            ) : (
              <>
                <label className="csign__field"><span className="csign__sr">Type your name to sign</span>
                  <input className="csign__signature" value={form.signature} onChange={(e) => set({ signature: e.target.value })} placeholder={form.name || 'Your name'} aria-label="Type your name to sign" aria-describedby="csign-sighint" />
                </label>
                <div id="csign-sighint" className="csign__hint">Your typed name is your signature.</div>
              </>
            )}

            <label className="csign__check"><input type="checkbox" checked={form.agree} onChange={(e) => set({ agree: e.target.checked })} /><span>I have read and agree to this contract, including Schedule 1 (the works) and the payments.</span></label>
            <label className="csign__check"><input type="checkbox" checked={form.esign} onChange={(e) => set({ esign: e.target.checked })} /><span>I agree to sign electronically, and that the signature I {mode === 'draw' ? 'draw' : 'type'} here is my signature.</span></label>
            {doc.early_start_offered && (
              <div className="csign__early">
                <label className="csign__check"><input type="checkbox" checked={form.early} onChange={(e) => set({ early: e.target.checked })} /><span><strong>Optional:</strong> I would like work to start within the 14-day cancellation period.</span></label>
                <p>If you tick this and later cancel within the 14 days, you will pay for the work done up to the time you tell us. If the work is completely finished within the 14 days, you can no longer cancel. If you leave it unticked, work starts after the 14 days.</p>
              </div>
            )}
            {formError && <div className="csign__error" role="alert">{formError}</div>}
            <button className="csign__btn csign__btn--big" type="submit" disabled={busy}>{busy ? 'Signing…' : 'Sign the contract'}</button>
            <div className="csign__fine"><ShieldCheckIcon size={13} color="currentColor" /> We record the time, your IP address and device, and a fingerprint of this exact contract, so both of you can show what was signed.</div>
          </form>
        )}

        {signed && cancelOpen && (
          <form className="csign__card" onSubmit={cancel} id="csign-cancel">
            <h2>Cancel this contract</h2>
            <p className="csign__lead">You can cancel until the end of {dayText(win.last_day)} without giving a reason. {builder.short || builder.name} will refund what you have paid within 14 days{data.signed && data.signed.early_start ? ', less a fair amount for any work done at your request' : ''}.</p>
            <label className="csign__field"><span>Your name</span><input value={cancelForm.name} onChange={(e) => setCancelForm((f) => ({ ...f, name: e.target.value }))} /></label>
            <label className="csign__field"><span>Reason (optional — you don't have to give one)</span><textarea rows={2} value={cancelForm.reason} onChange={(e) => setCancelForm((f) => ({ ...f, reason: e.target.value }))} /></label>
            {formError && <div className="csign__error" role="alert">{formError}</div>}
            <div className="csign__row">
              <button className="csign__btn csign__btn--danger" type="submit" disabled={busy}>{busy ? 'Cancelling…' : 'Yes, cancel the contract'}</button>
              <button className="csign__btn csign__btn--ghost" type="button" onClick={() => setCancelOpen(false)}>Keep the contract</button>
            </div>
          </form>
        )}

        <footer className="csign__foot">
          {builder.name} · {builder.contact}
          {data.doc_hash && <div className="csign__hash">Document fingerprint {data.doc_hash.slice(0, 16)}…</div>}
        </footer>
      </div>

      {!signed && !cancelled && (
        <div className={'csign__sticky' + (formInView ? ' csign__sticky--hidden' : '')}>
          <button type="button" className="csign__btn csign__btn--big" onClick={() => signRef.current && signRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' })}>Sign the contract — {total}</button>
        </div>
      )}
    </div>
  );
}
