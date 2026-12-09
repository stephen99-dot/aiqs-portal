import React from 'react';
import { useNavigate } from 'react-router-dom';
import { authedFetch } from '../../utils/api';
import { saveBlob } from '../../native/saveFile';
import { Button, Card, Badge, useToast } from '../../ui';
import { FilePenIcon, CheckCircleIcon, SendIcon, ArrowRightIcon, ShieldCheckIcon, DownloadIcon, LockIcon, CopyIcon, EyeIcon } from '../Icons';

// ═══ The contract on an estimate ════════════════════════════════════════════
// Two places, never both at once:
//
//   <ContractNextStep>   a hero at the top of the estimate once there's
//                        something to do or show — the client accepted and
//                        there's no contract yet, a draft to finish, one out
//                        for signature, or a signed one (with its PDF).
//   <EstimateContractCard> the card under the totals before that: what a
//                        contract does and the way in.
//
// contractStage() decides which.

const STATUS = { draft: ['Draft', 'neutral'], sent: ['Out for signature', 'info'], signed: ['Signed', 'success'], cancelled: ['Cancelled', 'danger'], void: ['Withdrawn', 'neutral'] };
const when = (s) => (s ? new Date(/Z$|T/.test(s) ? s : String(s).replace(' ', 'T') + 'Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '');

// 'signed' | 'sent' | 'draft' — a live contract; 'accepted' — the client
// accepted the estimate and there's no live contract; null — nothing yet.
export function contractStage(quote, contract) {
  const live = contract && ['draft', 'sent', 'signed'].includes(contract.status) ? contract.status : null;
  if (live) return live;
  const accepted = !!(quote && (quote.locked || quote.status === 'accepted' || quote.status === 'won'));
  return accepted ? 'accepted' : null;
}

function useOpen(estimateId, dirty, onBlocked) {
  const navigate = useNavigate();
  return () => {
    if (dirty) { onBlocked && onBlocked(); return; }
    navigate('/estimates/' + estimateId + '/contract');
  };
}

export function ContractNextStep({ estimateId, quote, contract, dirty, onBlocked, onDuplicate }) {
  const open = useOpen(estimateId, dirty, onBlocked);
  const toast = useToast();
  const stage = contractStage(quote, contract);
  if (!stage) return null;
  const c = contract;
  const acceptedLine = quote && quote.locked
    ? 'Accepted by ' + (quote.acceptance_name || 'your client') + (quote.accepted_at ? ' on ' + when(quote.accepted_at) : '')
    : null;

  const downloadSigned = async () => {
    try {
      const r = await authedFetch('/api/contracts/' + c.id + '/pdf');
      if (!r.ok) throw new Error('Could not get the signed PDF.');
      await saveBlob(await r.blob(), 'Contract ' + (c.number || '') + ' (signed).pdf');
    } catch (e) { toast.error(e.message || 'Download failed.'); }
  };

  let tone; let icon; let kicker; let title; let body; let actions;
  if (stage === 'signed') {
    tone = 'signed';
    icon = <CheckCircleIcon size={26} color="currentColor" />;
    kicker = 'Contract signed';
    title = <>Contract {c.number} signed by {c.client_sign_name || 'your client'}{c.client_signed_at ? ' on ' + when(c.client_signed_at) : ''}</>;
    body = 'It\'s binding. ' + (c.signed_copy && c.signed_copy.client_emailed ? 'The signed PDF went to you both by email' : 'The signed PDF is ready to download') + (c.aitp_synced_at ? ' and the job is set up in AI Trades Pilot' : '') + '. The estimate is locked to the signed price — duplicate it for any changes.';
    actions = (
      <>
        <Button size="lg" onClick={downloadSigned}><DownloadIcon size={15} color="currentColor" /> Signed PDF</Button>
        <Button size="lg" variant="secondary" onClick={open}><EyeIcon size={15} color="currentColor" /> View the contract</Button>
      </>
    );
  } else if (stage === 'sent') {
    tone = 'sent';
    icon = <SendIcon size={24} color="currentColor" />;
    kicker = 'Out for signature';
    title = <>Contract {c.number} is with {c.client_display || (c.client && c.client.name) || 'your client'} to sign</>;
    body = 'Sent ' + when(c.sent_at) + (c.viewed_at ? ' · opened ' + when(c.viewed_at) : ' · not opened yet') + '. The estimate is locked while it\'s out — to change the price or the work, open the contract and press "Make changes", or withdraw it.';
    actions = <Button size="lg" variant="secondary" onClick={open}>Open the contract <ArrowRightIcon size={15} color="currentColor" /></Button>;
  } else if (stage === 'draft') {
    tone = 'next';
    icon = <FilePenIcon size={26} color="currentColor" />;
    kicker = acceptedLine ? acceptedLine + ' · next step' : 'Next step';
    title = <>Contract {c.number} is drafted — finish it and send it to sign</>;
    body = 'Check the payment stages and the start date, sign it, and your client signs online. You both get the signed PDF.';
    actions = <Button size="lg" onClick={open}><SendIcon size={15} color="currentColor" /> Finish and send</Button>;
  } else {
    tone = 'next';
    icon = <FilePenIcon size={26} color="currentColor" />;
    kicker = acceptedLine ? acceptedLine + ' · next step' : 'Accepted · next step';
    title = 'Lock the job in with a signed contract';
    body = 'Your client reads and signs it online in a couple of minutes — payment stages, the 14-day cancellation rules, your guarantee — and you both get the signed PDF. Written to UK consumer and construction law.';
    actions = <Button size="lg" onClick={open}><FilePenIcon size={15} color="currentColor" /> {c && (c.status === 'cancelled' || c.status === 'void') ? 'Start a new contract' : 'Create the contract'}</Button>;
  }

  return (
    <section className={'ecc-hero ecc-hero--' + tone} id="contract" aria-label="Contract">
      <span className="ecc-hero__icon">{icon}</span>
      <div className="ecc-hero__text">
        <div className="ecc-hero__kicker">{kicker}</div>
        <div className="ecc-hero__title">{title}</div>
        <div className="ecc-hero__body">{body}</div>
        {!!(quote && quote.locked) && stage !== 'signed' && stage !== 'sent' && (
          <div className="ecc-hero__note">
            <span><LockIcon size={12} color="currentColor" /> The estimate is locked — it's the version they agreed to.</span>
            {onDuplicate && <button type="button" className="ui-linkbtn" onClick={onDuplicate}><CopyIcon size={12} color="currentColor" /> Duplicate it to revise</button>}
          </div>
        )}
      </div>
      <div className="ecc-hero__actions">{actions}</div>
    </section>
  );
}

export default function EstimateContractCard({ estimateId, contract, dirty, onBlocked }) {
  const open = useOpen(estimateId, dirty, onBlocked);
  const c = contract;
  const [label, tone] = c ? STATUS[c.status] || [c.status, 'neutral'] : [null, null];
  const line = !c ? null
    : c.status === 'signed' ? 'Signed by ' + (c.client_sign_name || 'your client') + ' on ' + when(c.client_signed_at) + (c.aitp_synced_at ? ' · in AI Trades Pilot' : '')
      : c.status === 'sent' ? 'Sent ' + when(c.sent_at) + (c.viewed_at ? ' · opened ' + when(c.viewed_at) : ' · not opened yet')
        : c.status === 'draft' ? 'Not sent yet'
          : c.status === 'cancelled' ? 'Cancelled ' + when(c.cancelled_at)
            : 'Withdrawn';

  return (
    <Card className="ecc-card" style={{ marginBottom: 16 }} id="contract">
      <Card.Body>
        <div className="ecc">
          <span className="ecc__icon"><FilePenIcon size={24} color="currentColor" /></span>
          {c ? (
            <div className="ecc__text">
              <div className="ecc__title">Contract {c.number} <Badge tone={tone} style={{ marginLeft: 6 }}>{label}</Badge></div>
              <div className="ecc__sub">{line}</div>
            </div>
          ) : (
            <div className="ecc__text">
              <div className="ecc__kicker">When they say yes</div>
              <div className="ecc__title">Turn this estimate into a contract</div>
              <div className="ecc__sub">Your client reads and signs it online. Written to UK consumer and construction law — 14-day cancellation, payment stages, your guarantee, Building Regs — with the signed PDF emailed to you both.</div>
              <div className="ecc__chips"><span><ShieldCheckIcon size={12} color="currentColor" /> Consumer Contracts Regulations</span><span><ShieldCheckIcon size={12} color="currentColor" /> Construction Act</span><span><ShieldCheckIcon size={12} color="currentColor" /> England, Wales, Scotland and NI</span></div>
            </div>
          )}
          <Button variant={c && c.status !== 'draft' ? 'secondary' : 'primary'} onClick={open}>
            {!c ? <><FilePenIcon size={14} color="currentColor" /> Create the contract</>
              : c.status === 'draft' ? <><SendIcon size={14} color="currentColor" /> Finish and send</>
                : c.status === 'signed' ? <><CheckCircleIcon size={14} color="currentColor" /> View</>
                  : <>Open <ArrowRightIcon size={14} color="currentColor" /></>}
          </Button>
        </div>
      </Card.Body>
    </Card>
  );
}
