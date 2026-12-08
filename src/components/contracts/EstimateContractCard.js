import React from 'react';
import { useNavigate } from 'react-router-dom';
import { Button, Card, Badge } from '../../ui';
import { FilePenIcon, CheckCircleIcon, SendIcon, ArrowRightIcon, ShieldCheckIcon } from '../Icons';

// ═══ The contract card on an estimate ═══════════════════════════════════════
// One line of where the contract is (none yet, draft, out for signature,
// signed, cancelled) and the way in. With no contract it says what one does.

const STATUS = { draft: ['Draft', 'neutral'], sent: ['Out for signature', 'info'], signed: ['Signed', 'success'], cancelled: ['Cancelled', 'danger'], void: ['Withdrawn', 'neutral'] };
const when = (s) => (s ? new Date(/Z$|T/.test(s) ? s : String(s).replace(' ', 'T') + 'Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '');

export default function EstimateContractCard({ estimateId, contract, dirty, onBlocked }) {
  const navigate = useNavigate();
  const open = () => {
    if (dirty) { onBlocked && onBlocked(); return; }
    navigate('/estimates/' + estimateId + '/contract');
  };
  const c = contract;
  const [label, tone] = c ? STATUS[c.status] || [c.status, 'neutral'] : [null, null];
  const line = !c ? null
    : c.status === 'signed' ? 'Signed by ' + (c.client_sign_name || 'your client') + ' on ' + when(c.client_signed_at) + (c.aitp_synced_at ? ' · in AI Trades Pilot' : '')
      : c.status === 'sent' ? 'Sent ' + when(c.sent_at) + (c.viewed_at ? ' · opened ' + when(c.viewed_at) : ' · not opened yet')
        : c.status === 'draft' ? 'Not sent yet'
          : c.status === 'cancelled' ? 'Cancelled ' + when(c.cancelled_at)
            : 'Withdrawn';

  return (
    <Card style={{ marginBottom: 16 }} id="contract">
      <Card.Body>
        <div className="ecc">
          <span className="ecc__icon"><FilePenIcon size={20} color="currentColor" /></span>
          {c ? (
            <div className="ecc__text">
              <div className="ecc__title">Contract {c.number} <Badge tone={tone} style={{ marginLeft: 6 }}>{label}</Badge></div>
              <div className="ecc__sub">{line}</div>
            </div>
          ) : (
            <div className="ecc__text">
              <div className="ecc__title">Turn this estimate into a contract</div>
              <div className="ecc__sub">Your client reads and signs it online. Written to UK consumer and construction law — 14-day cancellation, payment stages, your guarantee, Building Regs — with the signed PDF emailed to you both.</div>
              <div className="ecc__chips"><span><ShieldCheckIcon size={12} color="currentColor" /> Consumer Contracts Regulations</span><span><ShieldCheckIcon size={12} color="currentColor" /> Construction Act</span><span><ShieldCheckIcon size={12} color="currentColor" /> England, Wales, Scotland and NI</span></div>
            </div>
          )}
          <Button size="sm" variant={c && c.status !== 'draft' ? 'secondary' : 'primary'} onClick={open}>
            {!c ? <><FilePenIcon size={13} color="currentColor" /> Create the contract</>
              : c.status === 'draft' ? <><SendIcon size={13} color="currentColor" /> Finish and send</>
                : c.status === 'signed' ? <><CheckCircleIcon size={13} color="currentColor" /> View</>
                  : <>Open <ArrowRightIcon size={13} color="currentColor" /></>}
          </Button>
        </div>
      </Card.Body>
    </Card>
  );
}
