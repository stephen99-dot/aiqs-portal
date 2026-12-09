import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { apiFetch, authedFetch, portalOrigin } from '../utils/api';
import { saveBlob } from '../native/saveFile';
import useIsMobile from '../utils/useIsMobile';
import { Button, Card, Badge, PageHeader, Field, Input, Select, Textarea, Modal, SkeletonRows, useToast } from '../ui';
import { SendIcon, DownloadIcon, CopyIcon, CheckCircleIcon, AlertTriangleIcon, InfoIcon, PlusIcon, TrashIcon, EditIcon, XCircleIcon, ClockIcon, BuildingIcon, HomeIcon, UserIcon, LinkIcon, ShieldCheckIcon } from '../components/Icons';
import ContractDocument, { contractMoney } from '../components/contracts/ContractDocument';
import { SignatureMark } from '../components/contracts/Signature';
import { SendingFromNote, sentToast } from '../components/EmailSenderCard';
import AddressFinder from '../components/AddressFinder';
import '../styles/contracts.css';

// ═══ The contract for one estimate — /estimates/:id/contract ═════════════════
// Left: who the client is, the job's terms, the payments and the builder's
// business details. Right: the contract exactly as the client will see it,
// rebuilt as they type (saved as they go). Then "Sign and send": the builder
// types their name, the client gets the link. Once sent it is a fixed copy —
// changing it takes the link offline until it is sent again. Signed: the
// signing record, the cancellation window, the PDF and AI Trades Pilot.

const STATUS = { draft: ['Draft', 'neutral'], sent: ['Out for signature', 'info'], signed: ['Signed', 'success'], cancelled: ['Cancelled', 'danger'], void: ['Withdrawn', 'neutral'] };

// What's still missing from the business details, worked out from what is
// typed now — the same rules as validate() in server/contractTerms.js. (The
// server's list only refreshes on save, so a field filled in a moment ago
// would otherwise still say "Required".)
const has = (v) => !!String(v == null ? '' : v).trim();
function profileMissing(p) {
  const P = p || {};
  const ltd = P.business_type === 'limited' || P.business_type === 'llp';
  const out = [];
  if (!has(P.legal_name)) out.push({ field: 'profile.legal_name' });
  if (!has(P.address)) out.push({ field: 'profile.address' });
  if (!has(P.phone)) out.push({ field: 'profile.phone' });
  if (!has(P.email)) out.push({ field: 'profile.email' });
  if (ltd && !has(P.company_number)) out.push({ field: 'profile.company_number' });
  if (ltd && !has(P.registered_address) && !has(P.address)) out.push({ field: 'profile.registered_address' });
  if (!has(P.signatory_name)) out.push({ field: 'profile.signatory_name' });
  return out;
}
const CLIENT_TYPES = [
  { key: 'homeowner', icon: HomeIcon, title: 'Homeowner', text: 'Work on the home they live in (or are moving into). Consumer rights, 14 days to cancel.' },
  { key: 'individual', icon: UserIcon, title: 'Private individual — not their home', text: 'A rental they own personally, a relative\'s house. Consumer rights plus the Construction Act payment rules.' },
  { key: 'business', icon: BuildingIcon, title: 'Business, landlord company or organisation', text: 'Construction Act payment rules and late payment interest. No 14-day cancellation.' },
];
const JURISDICTIONS = { EW: 'England and Wales', SC: 'Scotland', NI: 'Northern Ireland' };
const BUILDING_CONTROL = { builder: 'We apply and arrange inspections', client: 'The client applies', competent_person: 'We self-certify (competent person scheme)', not_needed: 'Not needed for this work' };
const WHO = { client: 'The client', builder: 'We do', not_needed: 'Not needed' };
const DUE = { signing: 'When signed', start: 'When work starts', milestone: 'At a stage…', completion: 'On completion', date: 'On a date…' };
const BUSINESS_TYPES = { sole_trader: 'Sole trader', partnership: 'Partnership', limited: 'Limited company', llp: 'LLP' };

const num = (v) => { const n = parseFloat(v); return Number.isFinite(n) ? n : 0; };
const when = (s) => (s ? new Date(/Z$|T/.test(s) ? s : String(s).replace(' ', 'T') + 'Z').toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');
const dayText = (ymd) => (ymd ? new Date(ymd + 'T12:00:00Z').toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }) : '');
const EVENT_TEXT = { created: 'Drafted', sent: 'Signed by you and sent', resent: 'Sent again', edited: 'Changed after sending', viewed: 'Opened by the client', signed: 'Signed by the client', early_start: 'Client asked to start within the 14 days', no_early_start: 'Client chose to start after the 14 days', emailed: 'Signed copy emailed', stored: 'Signed copy kept', store_failed: 'Signed copy not kept', cancelled: 'Cancelled', void: 'Withdrawn', aitp: 'Set up as a job in AI Trades Pilot' };

const toRows = (payments) => (payments || []).map((p) => ({ label: p.label || '', mode: p.amount != null && p.pct == null ? 'amount' : 'pct', value: p.amount != null && p.pct == null ? p.amount : p.pct, due: p.due || 'milestone', milestone: p.milestone || '', date: p.date || '' }));
const fromRows = (rows) => rows.map((r) => ({ label: r.label, due: r.due, milestone: r.milestone, date: r.date || null, ...(r.mode === 'amount' ? { amount: num(r.value) } : { pct: num(r.value) }) }));
const lines = (a) => (Array.isArray(a) ? a.join('\n') : a || '');
const sameAddress = (a, b) => String(a || '').toLowerCase().replace(/[^a-z0-9]/g, '') === String(b || '').toLowerCase().replace(/[^a-z0-9]/g, '');

export default function ContractPage() {
  const { id } = useParams(); // the estimate
  const navigate = useNavigate();
  const toast = useToast();
  const isMobile = useIsMobile(1100);
  const [view, setView] = useState('edit');
  const [loadError, setLoadError] = useState('');
  const [contractId, setContractId] = useState(null);
  const [history, setHistory] = useState([]);
  const [data, setData] = useState(null);
  const [terms, setTerms] = useState(null);
  const [client, setClient] = useState(null);
  const [rows, setRows] = useState([]);
  // Where the work is: the client's address unless they untick and type one.
  const [sameSite, setSameSite] = useState(true);
  const [site, setSite] = useState('');
  const [saveState, setSaveState] = useState('');
  const [unlocked, setUnlocked] = useState(false);
  const [prof, setProf] = useState(null);
  const [profOpen, setProfOpen] = useState(false);
  const [profSaving, setProfSaving] = useState(false);
  const [profDirty, setProfDirty] = useState(false);
  const [sendOpen, setSendOpen] = useState(false);
  const [signName, setSignName] = useState('');
  const [checked, setChecked] = useState(false);
  const [sending, setSending] = useState(false);
  const [sendErrors, setSendErrors] = useState([]);
  const dirty = useRef(false);
  const timer = useRef(null);

  const refresh = useCallback(async (cid) => {
    const r = await apiFetch('/contracts/' + cid);
    setData(r);
    return r;
  }, []);

  const loadAll = useCallback(async () => {
    try {
      const [list, p] = await Promise.all([apiFetch('/contracts?quote_id=' + encodeURIComponent(id)), apiFetch('/contracts/profile')]);
      setProf(p);
      setProfOpen(p.problems && p.problems.length > 0);
      let c = (list.contracts || []).find((x) => ['draft', 'sent', 'signed'].includes(x.status));
      if (!c && !(list.contracts || []).length) c = (await apiFetch('/contracts', { method: 'POST', body: JSON.stringify({ quote_id: id }) })).contract;
      if (!c) c = list.contracts[0];
      setHistory((list.contracts || []).filter((x) => x.id !== c.id));
      setContractId(c.id);
      const r = await refresh(c.id);
      setTerms(r.contract.terms);
      setClient(r.contract.client);
      const loc = (r.quote && r.quote.location) || '';
      const same = !loc.trim() || sameAddress(loc, r.contract.client.address);
      setSameSite(same);
      setSite(same ? '' : loc);
      setRows(toRows(r.contract.terms.payments));
      setSignName((p.profile && p.profile.signatory_name) || '');
      setLoadError('');
    } catch (e) { setLoadError(e.message || 'Could not load the contract.'); }
  }, [id, refresh]);
  useEffect(() => { loadAll(); }, [loadAll]);

  const status = data && data.contract.status;
  const editable = status === 'draft' || (status === 'sent' && unlocked);

  // Save as they type, then rebuild the preview and the checks.
  useEffect(() => {
    if (!dirty.current || !contractId || !terms) return undefined;
    clearTimeout(timer.current);
    setSaveState('saving');
    timer.current = setTimeout(async () => {
      try {
        const saved = await apiFetch('/contracts/' + contractId, { method: 'PUT', body: JSON.stringify({ terms: { ...terms, payments: fromRows(rows) }, client, site: sameSite ? client.address || '' : site }) });
        dirty.current = false;
        // The law follows the site's postcode until they pick it themselves.
        const law = saved && saved.contract && saved.contract.terms.jurisdiction;
        if (law) setTerms((t) => (t.jurisdiction_set || t.jurisdiction === law ? t : { ...t, jurisdiction: law }));
        await refresh(contractId);
        setUnlocked(false);
        setSaveState('saved');
      } catch (e) { setSaveState('error'); toast.error(e.message || 'Could not save.'); }
    }, 650);
    return () => clearTimeout(timer.current);
  }, [terms, client, rows, site, sameSite, contractId, refresh, toast]);

  const setT = (patch) => { if (!editable) return; dirty.current = true; setTerms((t) => ({ ...t, ...patch })); };
  const setC = (patch) => { if (!editable) return; dirty.current = true; setClient((c) => ({ ...c, ...patch })); };
  const setSiteText = (v) => { if (!editable) return; dirty.current = true; setSite(v); };
  const toggleSameSite = (on) => { if (!editable) return; dirty.current = true; setSameSite(on); };
  const setRow = (i, patch) => { if (!editable) return; dirty.current = true; setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r))); };
  const addRow = () => { if (!editable) return; dirty.current = true; setRows((rs) => [...rs.slice(0, -1), { label: 'Stage payment', mode: 'pct', value: 0, due: 'milestone', milestone: '', date: '' }, ...rs.slice(-1)]); };
  const removeRow = (i) => { if (!editable) return; dirty.current = true; setRows((rs) => rs.filter((_, j) => j !== i)); };

  const total = data && data.quote ? num(data.quote.grand_total) : 0;
  const currency = data && data.document ? data.document.price.currency : 'GBP';
  const paySum = useMemo(() => rows.reduce((a, r) => a + (r.mode === 'amount' ? num(r.value) : (total * num(r.value)) / 100), 0), [rows, total]);
  const payOff = Math.abs(paySum - total) > 0.01;

  const saveProfile = async () => {
    setProfSaving(true);
    try {
      const p = await apiFetch('/contracts/profile', { method: 'PUT', body: JSON.stringify({ profile: prof.profile, defaults: prof.defaults }) });
      setProf(p);
      setProfDirty(false);
      if (!p.problems.length) setProfOpen(false);
      toast.success(p.problems.length ? 'Saved — a few details still to fill in' : 'Business details saved');
      if (contractId) await refresh(contractId);
    } catch (e) { toast.error(e.message || 'Could not save.'); }
    finally { setProfSaving(false); }
  };
  const setP = (patch) => { setProfDirty(true); setProf((p) => ({ ...p, profile: { ...p.profile, ...patch } })); };
  const setD = (patch) => { setProfDirty(true); setProf((p) => ({ ...p, defaults: { ...p.defaults, ...patch } })); };

  const send = async () => {
    setSending(true);
    setSendErrors([]);
    try {
      const r = await apiFetch('/contracts/' + contractId + '/send', { method: 'POST', body: JSON.stringify({ builder_sign_name: signName }) });
      sentToast(toast, r, 'Ready — share the link with your client.');
      setSendOpen(false);
      setChecked(false);
      setUnlocked(false);
      await refresh(contractId);
    } catch (e) {
      const errs = (e.body && e.body.errors) || (e.data && e.data.errors) || [];
      setSendErrors(errs.length ? errs : [{ message: e.message || 'Could not send.' }]);
    } finally { setSending(false); }
  };

  const act = async (path, body, okText) => {
    try { await apiFetch('/contracts/' + contractId + path, { method: 'POST', body: JSON.stringify(body || {}) }); toast.success(okText); await loadAll(); } catch (e) { toast.error(e.message || 'That did not work.'); }
  };
  const withdraw = () => { if (window.confirm('Withdraw this contract? The link stops working and it cannot be signed.')) act('/void', {}, 'Contract withdrawn'); };
  const recordCancel = () => {
    const note = window.prompt('The client cancelled by email, phone or letter? Say how and when (this goes on the record):', '');
    if (note != null) act('/record-cancellation', { note: note || 'Recorded by the builder' }, 'Cancellation recorded');
  };
  const startNew = async () => {
    try { await apiFetch('/contracts', { method: 'POST', body: JSON.stringify({ quote_id: id }) }); await loadAll(); } catch (e) { toast.error(e.message || 'Could not start a new contract.'); }
  };
  const download = async () => {
    try {
      const r = await authedFetch('/api/contracts/' + contractId + '/pdf');
      if (!r.ok) throw new Error('Could not make the PDF.');
      await saveBlob(await r.blob(), 'Contract ' + (data.contract.number || '') + (status === 'signed' ? ' (signed)' : '') + '.pdf');
    } catch (e) { toast.error(e.message || 'Download failed.'); }
  };
  const link = data && data.contract.path ? portalOrigin() + data.contract.path : '';
  const copyLink = async () => { try { await navigator.clipboard.writeText(link); toast.success('Link copied'); } catch (e) { window.prompt('Copy this link', link); } };

  if (loadError) return <div className="page page--wide"><Card><Card.Body>{loadError} <Button variant="secondary" size="sm" to={'/estimates/' + id}>Back to the estimate</Button></Card.Body></Card></div>;
  if (!data || !terms || !prof) return <div className="page page--wide"><SkeletonRows rows={8} /></div>;

  const c = data.contract;
  const doc = data.document;
  const consumer = terms.client_type !== 'business';
  const check = data.check || { errors: [], warnings: [] };
  const profProblems = profileMissing(prof.profile);
  const missing = (field) => (profProblems.some((x) => x.field === 'profile.' + field) ? 'Required' : undefined);
  const errors = check.errors || [];
  const [statusText, statusTone] = STATUS[status] || [status, 'neutral'];
  const win = c.cancellation || {};
  const signedAt = c.client_signed_at ? Date.parse(/Z$|T/.test(c.client_signed_at) ? c.client_signed_at : String(c.client_signed_at).replace(' ', 'T') + 'Z') : 0;
  const recentlySigned = signedAt > 0 && Date.now() - signedAt < 10 * 60 * 1000;

  const preview = (
    <div className="ced__paper">
      {doc ? <ContractDocument doc={doc} compact /> : <div className="ced__nodoc">The estimate this contract came from has been deleted.</div>}
    </div>
  );

  return (
    <div className="page page--wide ced" style={{ paddingBottom: 90 }}>
      <PageHeader
        back={{ to: '/estimates/' + id, label: (data.quote && data.quote.quote_number) || 'Estimate' }}
        kicker={'Contract ' + (c.number || '')}
        title={(doc && doc.project_name) || (data.quote && data.quote.project_name) || 'Contract'}
        titleExtra={<Badge tone={statusTone} style={{ marginLeft: 10, verticalAlign: 'middle' }}>{statusText}</Badge>}
        subtitle={[client && (client.company || client.name), doc && doc.site].filter(Boolean).join(' · ') || undefined}
        actions={<Button variant="secondary" onClick={download}><DownloadIcon size={14} color="currentColor" /> {status === 'signed' ? 'Signed PDF' : 'PDF'}</Button>}
      />

      {status === 'sent' && (
        <div className="ced__state ced__state--sent">
          <SendIcon size={18} color="var(--info)" />
          <div className="ced__state-text">
            <strong>Out for signature since {when(c.sent_at)}{c.client && c.client.email ? ' — sent to ' + c.client.email : ''}.</strong>
            {c.viewed_at ? 'Your client opened it on ' + when(c.viewed_at) + '.' : 'Not opened yet.'} The estimate is locked while it is out.
            <div className="ced__link"><LinkIcon size={13} color="currentColor" /> <span>{link}</span></div>
          </div>
          <div className="ced__state-actions">
            <Button variant="secondary" size="sm" onClick={copyLink}><CopyIcon size={13} color="currentColor" /> Copy link</Button>
            <Button variant="secondary" size="sm" onClick={() => { setSendErrors([]); setSendOpen(true); }}><SendIcon size={13} color="currentColor" /> Resend</Button>
            {!unlocked && <Button variant="secondary" size="sm" onClick={() => { if (window.confirm('Change the contract? The link shows "being updated" until you send it again.')) setUnlocked(true); }}><EditIcon size={13} color="currentColor" /> Make changes</Button>}
            <Button variant="ghost" size="sm" onClick={withdraw}>Withdraw</Button>
          </div>
        </div>
      )}
      {status === 'signed' && (
        <div className="ced__state ced__state--signed">
          <CheckCircleIcon size={18} color="var(--success)" />
          <div className="ced__state-text">
            <strong>Signed by {c.client_sign_name} on {when(c.client_signed_at)}.</strong>
            {c.client_signature && (
              <div className="ced__sigline">
                {c.client_signature.drawing
                  ? <SignatureMark strokes={c.client_signature.drawing} height={44} title={'Signature of ' + c.client_sign_name} />
                  : <span className="ced__sigtyped">{c.client_signature.text}</span>}
                <span className="ced__sigmeta">{c.client_signature.method === 'drawn' ? 'Drawn on screen' : 'Typed'}{c.client_sign_email ? ' · ' + c.client_sign_email : ''}</span>
              </div>
            )}
            {win.applies ? (win.open
              ? (c.early_start ? 'They asked you to start within the 14-day cancellation period. They can still cancel until the end of ' + dayText(win.last_day) + ', paying for work done up to then.' : 'Don\'t start work before ' + dayText(win.last_day) + ' — until then they can cancel and owe nothing.')
              : 'The 14-day cancellation period has ended.') : 'Business contract — no cancellation period.'}
            <div className="ced__aitp">
              {c.signed_copy
                ? <><ShieldCheckIcon size={13} color="var(--success)" /> The signed copy is kept here{c.signed_copy.client_emailed === false ? ' and sent to you to pass on — your client was not emailed (connect your email in Settings → Branding)' : c.signed_copy.client_emailed ? ' and was emailed to you both' : ''}. Its fingerprint is {c.signed_copy.sha256.slice(0, 12)}…</>
                : recentlySigned
                  ? <><ClockIcon size={13} color="currentColor" /> Keeping the signed copy…</>
                  : <><InfoIcon size={13} color="currentColor" /> No stored copy for this one (signed before copies were kept) — the PDF is made from the signing record when you download it.</>}
            </div>
            <div className="ced__aitp">
              {data.partner && data.partner.synced_at
                ? <><CheckCircleIcon size={13} color="var(--success)" /> Set up as a job in AI Trades Pilot on {when(data.partner.synced_at)}.</>
                : data.partner && data.partner.linked
                  ? <><ClockIcon size={13} color="currentColor" /> On its way to AI Trades Pilot — it appears as a job with the client, price, payment stages and this contract.</>
                  : <><InfoIcon size={13} color="currentColor" /> Use AI Trades Pilot? Connect your AI QS account from inside AI Trades Pilot and signed contracts become jobs there automatically.</>}
            </div>
          </div>
          <div className="ced__state-actions">
            <Button size="sm" onClick={download}><DownloadIcon size={13} color="currentColor" /> Signed PDF</Button>
            {win.applies && <Button variant="ghost" size="sm" onClick={recordCancel}>Client cancelled?</Button>}
          </div>
        </div>
      )}
      {(status === 'cancelled' || status === 'void') && (
        <div className="ced__state ced__state--off">
          <XCircleIcon size={18} color="var(--danger)" />
          <div className="ced__state-text"><strong>{status === 'cancelled' ? 'Cancelled on ' + when(c.cancelled_at) + (c.cancelled_by === 'client' ? ' by your client.' : '.') : 'Withdrawn — the link no longer works.'}</strong>{c.cancel_note ? ' ' + c.cancel_note : ''}</div>
          <div className="ced__state-actions"><Button size="sm" onClick={startNew}><PlusIcon size={13} color="currentColor" /> Start a new contract</Button></div>
        </div>
      )}

      {isMobile && (
        <div className="ced__tabs" role="tablist">
          <button type="button" role="tab" aria-selected={view === 'edit'} className={view === 'edit' ? 'on' : ''} onClick={() => setView('edit')}>Details</button>
          <button type="button" role="tab" aria-selected={view === 'preview'} className={view === 'preview' ? 'on' : ''} onClick={() => setView('preview')}>Preview</button>
        </div>
      )}

      <div className="ced__grid">
        {(!isMobile || view === 'edit') && (
          <div className="ced__form">
            {/* Business details */}
            <Card className="ced__card">
              <Card.Header title="Your business details" extra={profProblems.length ? <span className="ced__need">{profProblems.length} to fill in</span> : profDirty ? <span className="ced__need">Not saved yet</span> : <span className="ced__ok"><CheckCircleIcon size={13} color="var(--success)" /> Complete</span>} />
              <Card.Body>
                {!profOpen ? (
                  <div className="ced__profsum">
                    <div><strong>{prof.profile.trading_name || prof.profile.legal_name}</strong>{prof.profile.trading_name && prof.profile.legal_name !== prof.profile.trading_name ? ' (' + prof.profile.legal_name + ')' : ''}</div>
                    <div className="ced__muted">{[prof.profile.address && prof.profile.address.split('\n').join(', '), prof.profile.phone, prof.profile.email].filter(Boolean).join(' · ')}</div>
                    <div className="ced__muted">{prof.profile.insurer ? 'Insured with ' + prof.profile.insurer : 'No insurer added'}{prof.profile.adr_body ? ' · ADR: ' + prof.profile.adr_body : ''}</div>
                    <Button variant="secondary" size="sm" onClick={() => setProfOpen(true)}><EditIcon size={13} color="currentColor" /> Edit</Button>
                  </div>
                ) : (
                  <>
                    <p className="ced__help">Saved once, used on every contract. The law requires your name, a geographic address and contact details on a consumer contract.</p>
                    <div className="ced__fields">
                      <Field label="Legal name" hint="Your own name if you're a sole trader" error={missing('legal_name')}><Input value={prof.profile.legal_name} onChange={(e) => setP({ legal_name: e.target.value })} /></Field>
                      <Field label="Trading name"><Input value={prof.profile.trading_name} onChange={(e) => setP({ trading_name: e.target.value })} /></Field>
                      <Field label="Business type"><Select value={prof.profile.business_type} onChange={(e) => setP({ business_type: e.target.value })}>{Object.entries(BUSINESS_TYPES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
                      {(prof.profile.business_type === 'limited' || prof.profile.business_type === 'llp') && <Field label="Company number" error={missing('company_number')}><Input value={prof.profile.company_number} onChange={(e) => setP({ company_number: e.target.value })} /></Field>}
                      <div className="ced__full ced__addr">
                        <Field label="Business address" hint="Type the postcode and we'll find the address" error={missing('address')}><Textarea rows={2} value={prof.profile.address} onChange={(e) => setP({ address: e.target.value })} autoComplete="street-address" /></Field>
                        <AddressFinder value={prof.profile.address || ''} onPick={(a) => setP({ address: a })} />
                      </div>
                      {(prof.profile.business_type === 'limited' || prof.profile.business_type === 'llp') && (
                        <div className="ced__full ced__addr">
                          <Field label="Registered office (if different)" error={missing('registered_address')}><Textarea rows={2} value={prof.profile.registered_address} onChange={(e) => setP({ registered_address: e.target.value })} /></Field>
                          <AddressFinder value={prof.profile.registered_address || ''} onPick={(a) => setP({ registered_address: a })} label="Find the office" />
                        </div>
                      )}
                      <Field label="Phone" error={missing('phone')}><Input value={prof.profile.phone} onChange={(e) => setP({ phone: e.target.value })} /></Field>
                      <Field label="Email for contracts and cancellations" error={missing('email')}><Input type="email" value={prof.profile.email} onChange={(e) => setP({ email: e.target.value })} /></Field>
                      <Field label="VAT number"><Input value={prof.profile.vat_number} onChange={(e) => setP({ vat_number: e.target.value })} /></Field>
                      <Field label="Who signs for the business" error={missing('signatory_name')}><Input value={prof.profile.signatory_name} onChange={(e) => setP({ signatory_name: e.target.value })} /></Field>
                      <Field label="Their role"><Input value={prof.profile.signatory_role} onChange={(e) => setP({ signatory_role: e.target.value })} placeholder="Owner, Director…" /></Field>
                      <Field label="Public liability insurer"><Input value={prof.profile.insurer} onChange={(e) => setP({ insurer: e.target.value })} /></Field>
                      <Field label="Cover (£ per claim)"><Input inputMode="numeric" value={prof.profile.public_liability || ''} onChange={(e) => setP({ public_liability: e.target.value.replace(/[^\d]/g, '') })} placeholder="2000000" /></Field>
                      <label className="ced__checkline ced__full"><input type="checkbox" checked={!!prof.profile.employers_liability} onChange={(e) => setP({ employers_liability: e.target.checked })} /> We hold employers' liability insurance</label>
                      <Field label="Trade bodies and schemes" className="ced__full"><Input value={prof.profile.trade_bodies} onChange={(e) => setP({ trade_bodies: e.target.value })} placeholder="TrustMark, FMB, Gas Safe…" /></Field>
                      <Field label="Dispute resolution (ADR) body" hint="e.g. your TrustMark or trade-body scheme"><Input value={prof.profile.adr_body} onChange={(e) => setP({ adr_body: e.target.value })} /></Field>
                      <Field label="ADR website"><Input value={prof.profile.adr_url} onChange={(e) => setP({ adr_url: e.target.value })} /></Field>
                      <Field label="Complaints contact" className="ced__full"><Input value={prof.profile.complaints_contact} onChange={(e) => setP({ complaints_contact: e.target.value })} placeholder="Name, email or phone" /></Field>
                    </div>
                    <div className="ced__subhead">Your usual terms (filled in on new contracts)</div>
                    <div className="ced__fields ced__fields--3">
                      <Field label="Deposit %"><Input inputMode="decimal" value={prof.defaults.deposit_pct} onChange={(e) => setD({ deposit_pct: e.target.value })} /></Field>
                      <Field label="Guarantee (months)"><Input inputMode="numeric" value={prof.defaults.guarantee_months} onChange={(e) => setD({ guarantee_months: e.target.value })} /></Field>
                      <Field label="Pay within (days)"><Input inputMode="numeric" value={prof.defaults.payment_days} onChange={(e) => setD({ payment_days: e.target.value })} /></Field>
                    </div>
                    <div className="ced__row">
                      <Button onClick={saveProfile} disabled={profSaving} busyLabel="Saving…">{profSaving ? 'Saving…' : 'Save business details'}</Button>
                      {!profProblems.length && !profDirty && <Button variant="ghost" onClick={() => setProfOpen(false)}>Close</Button>}
                    </div>
                  </>
                )}
              </Card.Body>
            </Card>

            {status === 'sent' && !unlocked && <div className="ced__lockednote"><InfoIcon size={14} color="currentColor" /> This contract is out for signature. Press "Make changes" above to edit it.</div>}

            <fieldset className="ced__fieldset" disabled={!editable}>
              {/* Client */}
              <Card className="ced__card">
                <Card.Header title="Your client" />
                <Card.Body>
                  <div className="ced__types" role="radiogroup" aria-label="Who is the client">
                    {CLIENT_TYPES.map((t) => {
                      const Icon = t.icon;
                      return (
                        <button key={t.key} type="button" role="radio" aria-checked={terms.client_type === t.key} className={'ced__type' + (terms.client_type === t.key ? ' on' : '')} onClick={() => setT({ client_type: t.key })}>
                          <Icon size={18} color="currentColor" />
                          <span><strong>{t.title}</strong><small>{t.text}</small></span>
                        </button>
                      );
                    })}
                  </div>
                  <div className="ced__fields">
                    {terms.client_type === 'business' && <Field label="Company or organisation" className="ced__full"><Input value={client.company || ''} onChange={(e) => setC({ company: e.target.value })} /></Field>}
                    <Field label={terms.client_type === 'business' ? 'Contact name' : 'Client name'}><Input value={client.name || ''} onChange={(e) => setC({ name: e.target.value })} /></Field>
                    <Field label="Email" hint="The contract and signed copy go here"><Input type="email" value={client.email || ''} onChange={(e) => setC({ email: e.target.value })} /></Field>
                    <Field label="Phone"><Input value={client.phone || ''} onChange={(e) => setC({ phone: e.target.value })} /></Field>
                    <Field label="Law that applies" hint={terms.jurisdiction_set ? <>You chose this · <button type="button" className="ui-linkbtn" onClick={() => setT({ jurisdiction_set: false })}>set it from the postcode</button></> : 'Set from the postcode where the work is'}><Select value={terms.jurisdiction} onChange={(e) => setT({ jurisdiction: e.target.value, jurisdiction_set: true })}>{Object.entries(JURISDICTIONS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
                    <div className="ced__full ced__addr">
                      <Field label="Client's address" error={errors.some((e) => e.field === 'client.address') ? 'Required' : undefined}><Textarea rows={2} value={client.address || ''} onChange={(e) => setC({ address: e.target.value })} autoComplete="street-address" /></Field>
                      <AddressFinder value={client.address || ''} onPick={(a) => setC({ address: a })} disabled={!editable} />
                    </div>
                    <div className="ced__full ced__addr">
                      <span className="ui-field__label">Where the work is</span>
                      <label className="ced__checkline"><input type="checkbox" checked={sameSite} onChange={(e) => toggleSameSite(e.target.checked)} /> At the client's address{sameSite && client.address ? ' — ' + String(client.address).replace(/\s*\n+\s*/g, ', ') : ''}</label>
                      {!sameSite && (
                        <>
                          <Textarea rows={2} value={site} onChange={(e) => setSiteText(e.target.value)} placeholder="The address of the job" aria-label="Where the work is" />
                          <AddressFinder value={site} onPick={(a) => setSiteText(a)} disabled={!editable} label="Find the site" />
                        </>
                      )}
                      {errors.some((e) => e.field === 'site') && <span className="ui-field__error">{sameSite ? 'Add the client\'s address above, or untick and type where the work is.' : 'Add the address where the work is.'}</span>}
                    </div>
                  </div>
                </Card.Body>
              </Card>

              {/* The job */}
              <Card className="ced__card">
                <Card.Header title="The job" />
                <Card.Body>
                  <div className="ced__fields">
                    <Field label="Start" hint='e.g. "week commencing 11 January 2027"'><Input value={terms.start_text || ''} onChange={(e) => setT({ start_text: e.target.value })} /></Field>
                    <Field label="How long it should take"><Input value={terms.duration_text || ''} onChange={(e) => setT({ duration_text: e.target.value })} placeholder="six weeks" /></Field>
                    <Field label="Working hours" className="ced__full"><Input value={terms.working_hours || ''} onChange={(e) => setT({ working_hours: e.target.value })} /></Field>
                    <Field className="ced__full" label={terms.jurisdiction === 'SC' ? 'Building warrant' : 'Building Regulations'}><Select value={terms.building_control} onChange={(e) => setT({ building_control: e.target.value })}>{Object.entries(BUILDING_CONTROL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
                    <Field className="ced__full" label="Planning and consents"><Select value={terms.planning_by} onChange={(e) => setT({ planning_by: e.target.value })}>{Object.entries(WHO).map(([k, v]) => <option key={k} value={k}>{v === 'We do' ? 'We obtain them' : v === 'The client' ? 'The client obtains them' : v}</option>)}</Select></Field>
                    {terms.jurisdiction === 'EW' && <Field className="ced__full" label="Party Wall Act notices"><Select value={terms.party_wall_by} onChange={(e) => setT({ party_wall_by: e.target.value })}>{Object.entries(WHO).map(([k, v]) => <option key={k} value={k}>{v === 'We do' ? 'We serve them' : v === 'The client' ? 'The client serves them' : v}</option>)}</Select></Field>}
                    <Field label="Guarantee on workmanship (months)"><Input inputMode="numeric" value={terms.guarantee_months} onChange={(e) => setT({ guarantee_months: e.target.value })} /></Field>
                    <label className="ced__checkline ced__full"><input type="checkbox" checked={terms.waste_included !== false} onChange={(e) => setT({ waste_included: e.target.checked })} /> The price includes taking the waste away</label>
                    <Field label="Supplied by the client" className="ced__full" hint="e.g. kitchen units, tiles — leave blank if none"><Input value={terms.client_supplied || ''} onChange={(e) => setT({ client_supplied: e.target.value })} /></Field>
                    <Field label="Not included (one per line)" className="ced__full"><Textarea rows={3} value={lines(terms.exclusions)} onChange={(e) => setT({ exclusions: e.target.value.split('\n') })} /></Field>
                    <Field label="The price is based on (one per line)" className="ced__full"><Textarea rows={3} value={lines(terms.assumptions)} onChange={(e) => setT({ assumptions: e.target.value.split('\n') })} /></Field>
                  </div>
                </Card.Body>
              </Card>

              {/* Payments */}
              <Card className="ced__card">
                <Card.Header title="Payments" extra={<span className={payOff ? 'ced__need' : 'ced__ok'}>{contractMoney(paySum, currency)} of {contractMoney(total, currency)}</span>} />
                <Card.Body>
                  <div className="ced__pays">
                    {rows.map((r, i) => (
                      <div key={i} className="ced__pay">
                        <Input className="ced__pay-label" value={r.label} onChange={(e) => setRow(i, { label: e.target.value })} aria-label="Stage name" />
                        <div className="ced__pay-amt">
                          <Input inputMode="decimal" value={r.value} onChange={(e) => setRow(i, { value: e.target.value })} aria-label="Amount" />
                          <Select value={r.mode} onChange={(e) => setRow(i, { mode: e.target.value })} aria-label="Per cent or pounds"><option value="pct">%</option><option value="amount">£</option></Select>
                        </div>
                        <Select className="ced__pay-due" value={r.due} onChange={(e) => setRow(i, { due: e.target.value })} aria-label="When it is due">{Object.entries(DUE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select>
                        {r.due === 'milestone' && <Input className="ced__pay-when" value={r.milestone} onChange={(e) => setRow(i, { milestone: e.target.value })} placeholder="e.g. the roof is on" aria-label="Stage" />}
                        {r.due === 'date' && <Input className="ced__pay-when" type="date" value={r.date} onChange={(e) => setRow(i, { date: e.target.value })} aria-label="Date" />}
                        <span className="ced__pay-val">{contractMoney(r.mode === 'amount' ? num(r.value) : (total * num(r.value)) / 100, currency)}</span>
                        {rows.length > 1 && <button type="button" className="ui-icon-btn ui-icon-btn--danger ced__pay-del" onClick={() => removeRow(i)} aria-label="Remove stage"><TrashIcon size={14} /></button>}
                      </div>
                    ))}
                  </div>
                  <div className="ced__row">
                    <Button variant="secondary" size="sm" onClick={addRow}><PlusIcon size={13} color="currentColor" /> Add a stage</Button>
                    {payOff && <span className="ced__need">{paySum < total ? contractMoney(total - paySum, currency) + ' still to allocate' : contractMoney(paySum - total, currency) + ' too much'}</span>}
                  </div>
                  <div className="ced__fields" style={{ margin: '14px 0 12px' }}>
                    <Field label="Pay invoices within (days)"><Input inputMode="numeric" value={terms.payment_days} onChange={(e) => setT({ payment_days: e.target.value })} /></Field>
                    {terms.client_type === 'business' && <Field label="Retention %"><Input inputMode="decimal" value={terms.retention_pct || 0} onChange={(e) => setT({ retention_pct: e.target.value })} /></Field>}
                    <Field label="How they pay" className="ced__full"><Input value={terms.payment_methods || ''} onChange={(e) => setT({ payment_methods: e.target.value })} /></Field>
                  </div>
                  {consumer && (
                    <label className="ced__checkline"><input type="checkbox" checked={terms.early_start !== false} onChange={(e) => setT({ early_start: e.target.checked })} /> Let the client ask for work to start inside the 14-day cancellation period (they choose when signing)</label>
                  )}
                </Card.Body>
              </Card>

              <Card className="ced__card">
                <Card.Header title="Anything else" />
                <Card.Body>
                  <Field label="Extra terms (optional)" hint="Added as written. For a consumer, they must be fair and in plain English."><Textarea rows={3} value={terms.extra_terms || ''} onChange={(e) => setT({ extra_terms: e.target.value })} /></Field>
                </Card.Body>
              </Card>
            </fieldset>

            {/* Checks */}
            <Card className="ced__card">
              <Card.Header title="Before you send" />
              <Card.Body>
                {errors.length === 0 && <div className="ced__check ced__check--ok"><CheckCircleIcon size={15} color="var(--success)" /> Everything the contract needs is filled in.</div>}
                {errors.map((e, i) => <div key={'e' + i} className="ced__check ced__check--err"><AlertTriangleIcon size={15} color="var(--danger)" /> {e.message}</div>)}
                {(check.warnings || []).map((w, i) => <div key={'w' + i} className="ced__check ced__check--warn"><InfoIcon size={15} color="var(--warning)" /> {w.message}</div>)}
                {(data.notes || []).map((n, i) => <div key={'n' + i} className="ced__check"><ShieldCheckIcon size={15} color="var(--info)" /> {n}</div>)}
                {(status === 'draft' || status === 'sent') && <SendingFromNote style={{ marginTop: 12 }} />}
              </Card.Body>
            </Card>

            {data.events && data.events.length > 0 && (
              <Card className="ced__card">
                <Card.Header title="Record" />
                <Card.Body>
                  <ul className="ced__trail">
                    {data.events.map((e, i) => <li key={i}><span>{when(e.created_at)}</span>{EVENT_TEXT[e.event] || e.event}{e.detail ? ' — ' + e.detail : ''}</li>)}
                  </ul>
                </Card.Body>
              </Card>
            )}
            {history.length > 0 && <div className="ced__muted" style={{ margin: '4px 2px 16px' }}>Earlier contracts for this estimate: {history.map((h) => h.number + ' (' + (STATUS[h.status] || [h.status])[0].toLowerCase() + ')').join(', ')}</div>}
          </div>
        )}

        {(!isMobile || view === 'preview') && <div className="ced__preview">{preview}</div>}
      </div>

      <div className="est-sticky">
        <div className="est-sticky__total">
          {saveState === 'saving' ? 'Saving…' : saveState === 'saved' ? 'All changes saved' : saveState === 'error' ? <span style={{ color: 'var(--danger)' }}>Not saved</span> : 'Contract ' + (c.number || '')}
          {doc && <> · <strong>{contractMoney(doc.price.total, currency)}</strong></>}
        </div>
        <div className="est-sticky__actions">
          {status === 'draft' && <Button onClick={() => { setSendErrors([]); setSendOpen(true); }} disabled={saveState === 'saving' || errors.length > 0 || profProblems.length > 0 || profDirty} title={profDirty && !profProblems.length ? 'Save your business details first' : errors.length || profProblems.length ? 'Fill in what is missing first' : undefined}><SendIcon size={14} color="currentColor" /> Sign and send</Button>}
          {status === 'sent' && unlocked && <Button onClick={() => { setSendErrors([]); setSendOpen(true); }} disabled={saveState === 'saving'}><SendIcon size={14} color="currentColor" /> Send the new version</Button>}
          {status === 'draft' && <Button variant="ghost" size="sm" onClick={() => navigate('/estimates/' + id)}>Back to the estimate</Button>}
        </div>
      </div>

      {sendOpen && (
        <Modal title={status === 'sent' && !unlocked ? 'Send the contract again' : 'Sign and send the contract'} onClose={() => setSendOpen(false)} maxWidth={560}
          footer={<><Button variant="secondary" onClick={() => setSendOpen(false)}>Cancel</Button><Button onClick={send} disabled={sending || !signName.trim() || !checked} busyLabel="Sending…">{sending ? 'Sending…' : 'Sign and send'}</Button></>}>
          <p className="ced__help">{client.email ? <>Your client gets an email with a link to read and sign it at <strong>{client.email}</strong>. </> : null}Once they sign, you both get the signed PDF{data.partner && data.partner.linked ? ' and the job goes to AI Trades Pilot' : ''}.</p>
          <Field label={'Type your name to sign for ' + ((prof.profile.trading_name || prof.profile.legal_name) || 'the business')}><Input className="ced__sigin" value={signName} onChange={(e) => setSignName(e.target.value)} /></Field>
          <label className="ced__checkline"><input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} /> I have read the contract in the preview and it is right.</label>
          {(check.warnings || []).length > 0 && <div className="ced__muted" style={{ marginTop: 8 }}>{check.warnings.length} thing{check.warnings.length === 1 ? '' : 's'} worth a look in "Before you send" — you can still send.</div>}
          {sendErrors.map((e, i) => <div key={i} className="ced__check ced__check--err"><AlertTriangleIcon size={15} color="var(--danger)" /> {e.message}</div>)}
          {client.email && <SendingFromNote style={{ marginTop: 10 }} />}
          <p className="ced__fine">Generated from a template written to UK consumer and construction law. It is not legal advice — for unusual or large jobs, have a solicitor check it.</p>
        </Modal>
      )}
    </div>
  );
}
