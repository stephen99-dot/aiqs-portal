import React, { useState, useEffect, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { apiFetch, authedFetch } from '../utils/api';
import { saveBlob } from '../native/saveFile';
import useDataChanged from '../hooks/useDataChanged';
import { Button, Card, Badge, PageHeader, EmptyState, SkeletonRows, useToast } from '../ui';
import { FilePenIcon, DownloadIcon, ShieldCheckIcon } from '../components/Icons';
import { SignatureMark } from '../components/contracts/Signature';
import { contractMoney } from '../components/contracts/ContractDocument';
import WatchHow from '../components/learn/WatchHow';
import '../styles/contracts.css';

// ═══ Contracts — every contract sent from an estimate, in one place ═════════
// Who has signed and who hasn't, the client's signature, and the signed copy
// to download (the exact PDF kept when they signed). Open one to see its
// record, resend it or start the next.

const FILTERS = [
  { key: 'all', label: 'All' },
  { key: 'waiting', label: 'Waiting to sign' },
  { key: 'signed', label: 'Signed' },
  { key: 'draft', label: 'Drafts' },
  { key: 'closed', label: 'Cancelled' },
];
const inFilter = (c, f) => f === 'all'
  || (f === 'waiting' && c.status === 'sent')
  || (f === 'signed' && c.status === 'signed')
  || (f === 'draft' && c.status === 'draft')
  || (f === 'closed' && (c.status === 'cancelled' || c.status === 'void'));

function day(raw) {
  if (!raw) return '';
  const d = new Date(/Z$|T/.test(raw) ? raw : String(raw).replace(' ', 'T') + 'Z');
  return isNaN(d) ? '' : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}
function statusOf(c) {
  if (c.status === 'signed') return ['Signed', 'success', 'Signed ' + day(c.client_signed_at)];
  if (c.status === 'sent') return c.viewed_at ? ['Opened', 'info', 'Opened ' + day(c.viewed_at)] : ['Waiting to sign', 'info', 'Sent ' + day(c.sent_at)];
  if (c.status === 'cancelled') return ['Cancelled', 'danger', 'Cancelled ' + day(c.cancelled_at)];
  if (c.status === 'void') return ['Withdrawn', 'neutral', 'Withdrawn'];
  return ['Draft', 'neutral', 'Started ' + day(c.created_at)];
}

export default function ContractsPage() {
  const navigate = useNavigate();
  const toast = useToast();
  const [list, setList] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState('all');

  const load = useCallback(() => apiFetch('/contracts')
    .then((r) => { setList(r.contracts || []); setError(''); })
    .catch((e) => setError(e.message || 'Could not load your contracts.'))
    .finally(() => setLoading(false)), []);
  useEffect(() => { load(); }, [load]);
  useDataChanged(load, ['estimates']);

  const download = async (e, c) => {
    e.stopPropagation();
    try {
      const r = await authedFetch('/api/contracts/' + c.id + '/pdf');
      if (!r.ok) throw new Error('Could not get the PDF.');
      await saveBlob(await r.blob(), 'Contract ' + (c.number || '') + (c.status === 'signed' ? ' (signed)' : '') + '.pdf');
    } catch (err) { toast.error(err.message || 'Download failed.'); }
  };
  const open = (c) => navigate('/estimates/' + c.quote_id + '/contract');

  const shown = list.filter((c) => inFilter(c, filter));
  const waiting = list.filter((c) => c.status === 'sent').length;

  return (
    <div className="page page--wide">
      <PageHeader
        title="Contracts"
        subtitle={'Every contract you have sent. Your client signs online (drawn with a finger or mouse, or typed); you both get the signed PDF, and it is kept here.' + (waiting ? ' ' + waiting + ' waiting to be signed.' : '')}
        actions={<><WatchHow video="contract" /><Button variant="secondary" to="/estimates">Make one from an estimate</Button></>}
      />

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 14 }}>
        {FILTERS.map((f) => {
          const n = list.filter((c) => inFilter(c, f.key)).length;
          return (
            <button key={f.key} type="button" className="max-chip" onClick={() => setFilter(f.key)} aria-pressed={filter === f.key}
              style={filter === f.key ? { background: 'var(--text-primary)', color: 'var(--bg-card)', borderColor: 'var(--text-primary)' } : undefined}>
              {f.label} <span style={{ opacity: 0.7, fontFamily: 'var(--font-mono)', fontSize: 11 }}>{n}</span>
            </button>
          );
        })}
      </div>

      <Card>
        {loading ? <SkeletonRows rows={4} /> : error ? (
          <EmptyState icon={FilePenIcon} title="Could not load contracts" body={error} action={<Button onClick={load}>Try again</Button>} />
        ) : shown.length === 0 ? (
          <EmptyState icon={FilePenIcon} title={list.length ? 'Nothing here' : 'No contracts yet'}
            body={list.length ? 'No contracts match that filter.' : 'Open an estimate and press "Create the contract". Check the client and terms, sign and send — your client signs it online and the signed copy comes back to you and is kept here.'}
            action={list.length ? null : <Button to="/estimates">Go to estimates</Button>} />
        ) : (
          <div>
            {shown.map((c) => {
              const [label, tone, when] = statusOf(c);
              return (
                <div key={c.id} className="ui-row ui-row--link ctr-row" role="link" tabIndex={0}
                  onClick={() => open(c)} onKeyDown={(e) => { if (e.key === 'Enter') open(c); }}
                  aria-label={'Contract ' + (c.number || '') + ' — ' + (c.project_name || '') + ' — ' + label}>
                  <div className="ui-row__main">
                    <div className="ui-row__title" style={{ fontSize: '0.95rem', fontWeight: 700 }}>{c.project_name || 'Contract ' + (c.number || '')}</div>
                    <div className="ui-row__meta">
                      <span style={{ fontFamily: 'var(--font-mono)' }}>{c.number}</span>
                      {c.client_display && <span>{c.client_display}</span>}
                      {c.site && <span>{c.site}</span>}
                    </div>
                  </div>
                  <div className="ui-row__side">
                    {c.client_signature && c.client_signature.drawing && (
                      <span className="ctr-row__sig" title={'Signed by ' + (c.client_sign_name || '')}><SignatureMark strokes={c.client_signature.drawing} height={28} /></span>
                    )}
                    <div style={{ textAlign: 'right' }}>
                      <div style={{ fontFamily: 'var(--font-mono)', fontWeight: 700, color: 'var(--text-primary)' }}>{c.total != null ? contractMoney(c.total, c.currency) : ''}</div>
                      <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>{when}</div>
                    </div>
                    <Badge tone={tone}>{label}</Badge>
                    {(c.status === 'signed' || c.status === 'cancelled') && (
                      <Button variant="secondary" size="sm" onClick={(e) => download(e, c)} title={c.signed_copy ? 'The copy kept when they signed' : 'Download the PDF'}>
                        {c.signed_copy ? <ShieldCheckIcon size={13} color="currentColor" /> : <DownloadIcon size={13} color="currentColor" />} {c.status === 'signed' ? 'Signed PDF' : 'PDF'}
                      </Button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Card>
    </div>
  );
}
