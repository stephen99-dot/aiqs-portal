import React, { useEffect, useState } from 'react';
import { apiFetch } from '../utils/api';
import { WrenchIcon, MailIcon, CopyIcon, CheckIcon } from './Icons';
import './outage.css';

// ═══ December 2026 scheduled maintenance ═════════════════════════════════════
// Shown to customers as scheduled maintenance (calm blue, not an alarm): the
// system has been down since Friday 4 December; we expect it back on
// Tuesday 8 or Wednesday 9 December. Drawings sent through it meanwhile may not
// reach the office. Every signed-in account gets a prominent popup (once
// per device, until "Got it") asking them to email those jobs to SUBMISSIONS,
// listing their own submissions from those days with a ready-made email for
// each. A blue banner stays on the dashboard and Submit Drawings until
// SHOW_UNTIL, and reopens the popup.
//
// Remove after SHOW_UNTIL (or move the dates) — nothing else depends on it.

export const SUBMISSIONS_EMAIL = 'submissions@theaiqs.com';
const FROM = Date.parse('2026-12-04T00:00:00Z');   // Fri 4 Dec (UK is on GMT)
const BACK = Date.parse('2026-12-10T00:00:00Z');   // after Wed 9 Dec, the latest we expect to be back
const SHOW_UNTIL = Date.parse('2026-12-16T00:00:00Z');
const SEEN_KEY = 'aiqs_outage_2026_12_seen_';
export const OUTAGE_OPEN_EVENT = 'aiqs:outage-open';

const now = () => Date.now();
export function outageNoticeLive(at = now()) { return at < SHOW_UNTIL; }
export function stillDown(at = now()) { return at < BACK; }

export function outageNoticeDue(user) {
  if (!user || !outageNoticeLive()) return false;
  try { if (/[?&]outage=1\b/.test(window.location.search)) return true; } catch (e) { /* no window */ }
  try { return !localStorage.getItem(SEEN_KEY + user.id); } catch (e) { return true; }
}
function markSeen(user) {
  try { if (user) localStorage.setItem(SEEN_KEY + user.id, String(now())); } catch (e) { /* private mode */ }
}
export function openOutageNotice() {
  try { window.dispatchEvent(new CustomEvent(OUTAGE_OPEN_EVENT)); } catch (e) { /* old browser */ }
}

// ── Ready-made emails ────────────────────────────────────────────────────────
function mailto(subject, lines) {
  return 'mailto:' + SUBMISSIONS_EMAIL + '?subject=' + encodeURIComponent(subject) + '&body=' + encodeURIComponent(lines.join('\r\n'));
}
function whoLines(user) {
  return [
    'Name: ' + ((user && (user.fullName || user.full_name)) || ''),
    'Company: ' + ((user && user.company) || ''),
    'Portal account: ' + ((user && user.email) || ''),
  ];
}
export function newJobEmail(user) {
  return mailto('Drawings for a BOQ', [
    'Hello AI QS team,',
    '',
    'Please find my drawings attached.',
    '',
    ...whoLines(user),
    'Site address: ',
    'Project type: ',
    'What needs pricing: ',
    '',
    '(Attach your drawings to this email before sending.)',
  ]);
}
function resendEmail(user, s) {
  const where = s.site_address || s.project_type || 'my job';
  return mailto('Resending job: ' + where + (s.submission_id ? ' (ref ' + s.submission_id + ')' : ''), [
    'Hello AI QS team,',
    '',
    'I sent this job through the portal on ' + dayText(s.created_at) + '. Here are the drawings again.',
    '',
    ...whoLines(user),
    'Site address: ' + (s.site_address || ''),
    'Project type: ' + (s.project_type || ''),
    'Portal reference: ' + (s.submission_id || ''),
    (s.file_names && s.file_names.length ? 'Files: ' + s.file_names.join(', ') : ''),
    '',
    '(Attach your drawings to this email before sending.)',
  ].filter((l, i, a) => l !== '' || a[i - 1] !== ''));
}

function when(s) {
  const raw = s.created_at || s.received_at;
  if (!raw) return NaN;
  return Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(raw) ? raw : raw.replace(' ', 'T') + 'Z');
}
function dayText(raw) {
  const t = when({ created_at: raw });
  if (!Number.isFinite(t)) return 'those days';
  return new Date(t).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });
}

// This account's submissions from the outage days.
function useAffectedJobs(enabled) {
  const [jobs, setJobs] = useState(null);
  useEffect(() => {
    if (!enabled) return undefined;
    let cancelled = false;
    apiFetch('/submissions')
      .then((r) => {
        if (cancelled) return;
        setJobs(((r && r.submissions) || []).filter((s) => { const t = when(s); return t >= FROM && t < BACK; }));
      })
      .catch(() => { if (!cancelled) setJobs([]); });
    return () => { cancelled = true; };
  }, [enabled]);
  return jobs;
}

function CopyEmail() {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    let ok = false;
    try { await navigator.clipboard.writeText(SUBMISSIONS_EMAIL); ok = true; } catch (e) {
      try {
        const ta = document.createElement('textarea');
        ta.value = SUBMISSIONS_EMAIL; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
        document.body.appendChild(ta); ta.select(); ok = document.execCommand('copy'); document.body.removeChild(ta);
      } catch (err) { ok = false; }
    }
    if (ok) { setCopied(true); setTimeout(() => setCopied(false), 2500); }
  };
  return (
    <div className="outage__email">
      <span className="outage__address">{SUBMISSIONS_EMAIL}</span>
      <button type="button" className="outage__copy" onClick={copy}>
        {copied ? <><CheckIcon size={14} color="currentColor" /> Copied</> : <><CopyIcon size={14} color="currentColor" /> Copy</>}
      </button>
    </div>
  );
}

// ── The popup ────────────────────────────────────────────────────────────────
export default function OutageNotice({ user, onClose }) {
  const jobs = useAffectedJobs(!!user);
  const down = stillDown();

  useEffect(() => {
    const root = document.documentElement;
    root.classList.add('outage-lock');
    return () => root.classList.remove('outage-lock');
  }, []);

  const close = () => { markSeen(user); onClose && onClose(); };

  return (
    <div className="outage-overlay">
      <div className="outage" role="dialog" aria-modal="true" aria-labelledby="outage-title" aria-describedby="outage-body">
        <div className="outage__head">
          <span className="outage__icon"><WrenchIcon size={26} color="currentColor" /></span>
          <div>
            <div className="outage__kicker">Service update</div>
            <h2 id="outage-title" className="outage__title">Scheduled maintenance: please email your drawings</h2>
          </div>
        </div>

        <div className="outage__body" id="outage-body">
          {down ? (
            <>
              <p className="outage__lead">
                We're carrying out <strong>scheduled maintenance</strong> on our system, and expect to be back up and running
                on <strong>Tuesday 8 or Wednesday 9 December</strong>. While the work is under way, drawings sent through the portal may not reach us.
              </p>
              <p className="outage__lead">
                If you've sent us a job since <strong>Friday 4 December</strong>, or need to send one before we're finished, <strong>please email the drawings straight to us</strong>:
              </p>
            </>
          ) : (
            <>
              <p className="outage__lead">
                Our scheduled maintenance is finished. Drawings sent through the portal while it was under way (from <strong>Friday 4 December</strong>) may not have reached us.
              </p>
              <p className="outage__lead">
                If you sent us a job in that time, <strong>please email the drawings straight to us</strong>:
              </p>
            </>
          )}

          <CopyEmail />

          <a className="outage__primary" href={newJobEmail(user)}>
            <MailIcon size={18} color="currentColor" /> Email your drawings
          </a>
          <p className="outage__hint">Your email opens with the details filled in. Attach your drawings and press send.</p>

          {jobs && jobs.length > 0 && (
            <div className="outage__jobs">
              <div className="outage__jobs-title">Your jobs from those days</div>
              {jobs.map((s) => (
                <div key={s.id || s.submission_id} className="outage__job">
                  <div className="outage__job-text">
                    <div className="outage__job-name">{s.site_address || s.project_type || 'Your job'}</div>
                    <div className="outage__job-meta">{[s.project_type, dayText(s.created_at), s.file_count ? s.file_count + ' file' + (s.file_count === 1 ? '' : 's') : ''].filter(Boolean).join(' · ')}</div>
                  </div>
                  <a className="outage__job-btn" href={resendEmail(user, s)}><MailIcon size={14} color="currentColor" /> Email this job</a>
                </div>
              ))}
            </div>
          )}

          <p className="outage__sorry">Thank you for bearing with us while we make things better.</p>
        </div>

        <div className="outage__foot">
          <button type="button" className="outage__done" onClick={close}>Got it</button>
        </div>
      </div>
    </div>
  );
}

// ── The banner that stays on the dashboard and Submit Drawings ──────────────
export function OutageBanner({ user, page }) {
  if (!outageNoticeLive()) return null;
  const down = stillDown();
  const text = !down
    ? <>Our scheduled maintenance is finished. <strong>If you sent us a job while it was under way (from Friday 4 December), please email it to {SUBMISSIONS_EMAIL}</strong>.</>
    : page === 'submit'
      ? <>We're carrying out scheduled maintenance until Tuesday 8 or Wednesday 9 December. <strong>Until then, please email your drawings to {SUBMISSIONS_EMAIL}</strong> instead of using this form.</>
      : <>Scheduled maintenance: we expect to be back up and running on Tuesday 8 or Wednesday 9 December. <strong>Until then, please email your drawings to {SUBMISSIONS_EMAIL}</strong>, including any jobs sent since Friday 4 December.</>;
  return (
    <div className="outage-banner" role="status">
      <span className="outage-banner__icon"><AlertTriangleIcon size={18} color="currentColor" /></span>
      <div className="outage-banner__text">{text}</div>
      <div className="outage-banner__actions">
        <a className="outage-banner__btn" href={newJobEmail(user)}><MailIcon size={14} color="currentColor" /> Email your drawings</a>
        <button type="button" className="outage-banner__link" onClick={openOutageNotice}>Details</button>
      </div>
    </div>
  );
}
