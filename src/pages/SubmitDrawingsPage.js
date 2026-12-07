import React, { useState, useEffect } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { apiFetch, apiUpload } from '../utils/api';
import { withUserRef } from '../utils/stripeLinks';
import { canShowPurchases, canBuy } from '../utils/purchases';
import { useCreditsChanged } from '../utils/creditsEvents';
import NativePurchaseNotice from '../components/NativePurchaseNotice';
import {
  UploadIcon, XIcon, PaperclipIcon, FileTextIcon, FileImageIcon,
  FileSpreadsheetIcon, FileArchiveIcon, ZapIcon, ArrowRightIcon, SparklesIcon,
} from '../components/Icons';
import TermsTick from '../components/TermsTick';
import WatchHow from '../components/learn/WatchHow';
import {
  Button, IconButton, Card, Banner, Badge, PageHeader,
  Field, Input, Select, Textarea, Modal,
} from '../ui';
import { gbp } from '../utils/planPrice';
import { useBlackFriday } from '../utils/blackFriday';
import { BlackFridayDealList } from '../components/BlackFriday';
import { OutageBanner } from '../components/OutageNotice';

const BOQ_5_PACK_LINK = 'https://buy.stripe.com/00w7sLgjSenSdZ6aig73G0h';
const BOQ_10_PACK_LINK = 'https://buy.stripe.com/9B628raZy2Fa4ow62073G0f';
const BOQ_20_PACK_LINK = 'https://buy.stripe.com/cNi4gz6Ji4Ni3ks2PO73G0l';

const PROJECT_TYPES = [
  'Residential Extension',
  'Loft Conversion',
  'Full Refurbishment',
  'New Build',
  'Commercial Fit-Out',
  'Demolition / Enabling Works',
  'Heritage / Listed Building',
  'Structural Steelwork',
  'Metalwork / Fabrication',
  'Other',
];

const MIN_SUBMIT_CHARS = 20;

// MAX names the type of work in its own words ("Landscaping", "Loft
// conversion"); the form has a fixed list. Match what we can, else "Other".
function mapProjectType(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (!s) return '';
  const exact = PROJECT_TYPES.find(t => t.toLowerCase() === s);
  if (exact) return exact;
  if (/extension/.test(s)) return 'Residential Extension';
  if (/loft/.test(s)) return 'Loft Conversion';
  if (/refurb/.test(s)) return 'Full Refurbishment';
  if (/new build/.test(s)) return 'New Build';
  if (/commercial|fit-?out/.test(s)) return 'Commercial Fit-Out';
  if (/demolition|enabling/.test(s)) return 'Demolition / Enabling Works';
  if (/heritage|listed/.test(s)) return 'Heritage / Listed Building';
  if (/steel/.test(s)) return 'Structural Steelwork';
  if (/metal|fabrication/.test(s)) return 'Metalwork / Fabrication';
  return 'Other';
}

// Mirrors MAX_FILE_MB / MAX_FILES in server/submissionRoutes.js. Checking here
// means an oversized file is refused instantly instead of after the user has
// spent ten minutes uploading it only to be rejected at the far end.
const MAX_FILE_MB = 100;
const MAX_FILE_BYTES = MAX_FILE_MB * 1024 * 1024;
const MAX_FILES = 20;

// Where a customer sends drawings too big for the portal to accept.
const OVERSIZE_EMAIL = 'submissions@theaiqs.com';

function getFileIcon(name) {
  const ext = name.split('.').pop().toLowerCase();
  const map = {
    pdf: FileTextIcon, dwg: FileTextIcon, dxf: FileTextIcon,
    png: FileImageIcon, jpg: FileImageIcon, jpeg: FileImageIcon,
    xlsx: FileSpreadsheetIcon, xls: FileSpreadsheetIcon, csv: FileSpreadsheetIcon,
    docx: FileTextIcon, doc: FileTextIcon,
    zip: FileArchiveIcon, rar: FileArchiveIcon,
  };
  return map[ext] || PaperclipIcon;
}

function fmtSize(b) {
  if (b < 1024) return b + ' B';
  if (b < 1048576) return (b / 1024).toFixed(1) + ' KB';
  return (b / 1048576).toFixed(1) + ' MB';
}

// "That file is too big" — shown the moment an oversized file is added, and
// again if they try to submit anyway. Names the offending files and their
// sizes, and hands over a pre-addressed email so sending it manually is one
// click rather than a hunt for the address.
function oversizeMessage(oversized, siteAddress) {
  const subject = 'Large drawings for BOQ' + (siteAddress.trim() ? ' — ' + siteAddress.trim() : '');
  const body = 'Hi,\n\nMy drawings are too big to upload through the portal, so here they are attached.\n\n'
    + (siteAddress.trim() ? 'Site address: ' + siteAddress.trim() + '\n' : '')
    + 'Files:\n' + oversized.map(f => '  - ' + f.name + ' (' + fmtSize(f.size) + ')').join('\n')
    + '\n\nThanks';
  const href = 'mailto:' + OVERSIZE_EMAIL
    + '?subject=' + encodeURIComponent(subject)
    + '&body=' + encodeURIComponent(body);
  return (
    <>
      <strong>
        {oversized.length === 1 ? 'That file is too big' : 'Those files are too big'} — the portal accepts up to {MAX_FILE_MB} MB per file.
      </strong>
      <div style={{ marginTop: 6, fontFamily: 'var(--font-mono)', fontSize: '0.78rem' }}>
        {oversized.map((f, i) => <div key={i}>{f.name} — {fmtSize(f.size)}</div>)}
      </div>
      <div style={{ marginTop: 8, color: 'var(--text-secondary)' }}>
        Please email {oversized.length === 1 ? 'it' : 'them'} to us instead and we'll take it from there —{' '}
        <a href={href} style={{ color: 'var(--accent)', fontWeight: 700 }}>{OVERSIZE_EMAIL}</a>.
        {' '}Remove {oversized.length === 1 ? 'it' : 'them'} from the list above to submit the rest.
      </div>
    </>
  );
}

// One-off top-up pack card + its buy button, shown inside the top-up modal.
function PackCard({ name, price, priceColor, tintBg, tintBorder, blurb, cta }) {
  return (
    <>
      <div style={{
        padding: '16px 18px 14px', borderRadius: 12,
        background: tintBg, border: '1px solid ' + tintBorder,
        marginBottom: 12,
      }}>
        <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', marginBottom: 6, gap: 10, flexWrap: 'wrap' }}>
          <div style={{ fontSize: '1.05rem', fontWeight: 800, color: 'var(--text-primary)' }}>{name}</div>
          <div style={{ fontSize: '1.3rem', fontWeight: 800, color: priceColor, fontFamily: 'var(--font-display)' }}>{price}</div>
        </div>
        <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)', marginBottom: 4 }}>{blurb}</div>
        <div style={{ fontSize: '0.74rem', color: 'var(--text-muted)' }}>
          Credits never expire. Use them whenever you like.
        </div>
      </div>
      {cta}
    </>
  );
}

export default function SubmitDrawingsPage() {
  const { user } = useAuth();
  const blackFriday = useBlackFriday(user);
  const [credits, setCredits] = useState(null);
  const [projectType, setProjectType] = useState('');
  const [siteAddress, setSiteAddress] = useState('');
  const [message, setMessage] = useState('');
  const [files, setFiles] = useState([]);
  const [dragOver, setDragOver] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [termsAccepted, setTermsAccepted] = useState(false);
  const [progressLabel, setProgressLabel] = useState('');
  const [status, setStatus] = useState(null); // { type: 'success'|'error', msg: string }
  const [enhancing, setEnhancing] = useState(false);
  const [enhanceError, setEnhanceError] = useState(null);
  const [enhanceElapsed, setEnhanceElapsed] = useState(0);
  const [submitElapsed, setSubmitElapsed] = useState(0);
  const [uploadPct, setUploadPct] = useState(null); // real bytes-sent %, null until known
  const [showTopUpModal, setShowTopUpModal] = useState(false);

  const ENHANCE_ESTIMATE_S = 9; // typical polish-mode latency
  const enhanceRemaining = Math.max(0, ENHANCE_ESTIMATE_S - enhanceElapsed);
  const SUBMIT_ESTIMATE_S = 30;

  useEffect(() => {
    apiFetch('/credits').then(setCredits).catch(() => {});
  }, []);
  // A pack bought in the app (App Store): re-read the balance at once.
  useCreditsChanged(() => { apiFetch('/credits').then(setCredits).catch(() => {}); });

  // Handed over by MAX (a job over the small-job limit, or "send this to the
  // team"): the brief, type of work and site arrive in the query string so the
  // builder only has to attach the drawings and press Submit.
  const [searchParams] = useSearchParams();
  const fromMax = searchParams.get('from') === 'max';
  useEffect(() => {
    if (!fromMax) return;
    const brief = searchParams.get('brief');
    const type = searchParams.get('type');
    const address = searchParams.get('address');
    if (brief) setMessage(brief);
    if (type) setProjectType(mapProjectType(type));
    if (address) setSiteAddress(address);
  }, [fromMax, searchParams]);

  const oversizedFiles = files.filter(f => f.size > MAX_FILE_BYTES);
  const canSubmit = !!projectType && siteAddress.trim().length > 0 && message.trim().length >= MIN_SUBMIT_CHARS && files.length > 0 && termsAccepted && !submitting && oversizedFiles.length === 0 && files.length <= MAX_FILES;
  const noCredits = credits && !credits.is_admin && !credits.unlimited && credits.free_credits <= 0;

  function addFiles(newFiles) {
    const incoming = Array.from(newFiles || []);
    setFiles(prev => [...prev, ...incoming]);
    // Say it straight away rather than letting them fill in the whole form and
    // hit Submit first.
    const tooBig = incoming.filter(f => f.size > MAX_FILE_BYTES);
    if (tooBig.length > 0) setStatus({ type: 'error', msg: oversizeMessage(tooBig, siteAddress) });
  }
  function removeFile(idx) {
    setFiles(prev => prev.filter((_, i) => i !== idx));
  }

  useEffect(() => {
    if (!enhancing) return;
    setEnhanceElapsed(0);
    const start = Date.now();
    const id = setInterval(() => {
      setEnhanceElapsed(Math.floor((Date.now() - start) / 1000));
    }, 250);
    return () => clearInterval(id);
  }, [enhancing]);

  // Tick a submission elapsed timer and warn before unload while submitting,
  // so accidental back/close clicks don't kill an in-flight upload.
  useEffect(() => {
    if (!submitting) return;
    setSubmitElapsed(0);
    const start = Date.now();
    const id = setInterval(() => {
      setSubmitElapsed(Math.floor((Date.now() - start) / 1000));
    }, 250);
    const guard = (e) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', guard);
    return () => {
      clearInterval(id);
      window.removeEventListener('beforeunload', guard);
    };
  }, [submitting]);

  // Auto-open the top-up modal when the user runs out of credits, and re-open it
  // when their balance hits zero after a successful submission.
  useEffect(() => {
    if (noCredits) setShowTopUpModal(true);
  }, [noCredits]);

  async function enhanceWriting() {
    if (message.trim().length < 10) {
      setEnhanceError('Write a few words first (min 10 characters) and I can polish it.');
      return;
    }
    setEnhanceError(null);
    setEnhancing(true);
    try {
      const data = await apiFetch('/enhance-brief', {
        method: 'POST',
        body: JSON.stringify({ mode: 'polish', brief: message.trim(), project_type: projectType }),
      });
      if (data.enhanced) setMessage(data.enhanced);
      else setEnhanceError('AI returned an empty response — please try again.');
    } catch (err) {
      setEnhanceError(err.message || 'Could not enhance — please try again.');
    } finally {
      setEnhancing(false);
    }
  }

  async function handleSubmit(e) {
    e.preventDefault();
    setStatus(null);

    if (noCredits) {
      setShowTopUpModal(true);
      return;
    }
    if (!projectType) return setStatus({ type: 'error', msg: 'Please select a project type.' });
    if (!siteAddress.trim()) return setStatus({ type: 'error', msg: 'Please enter the site address.' });
    if (message.trim().length < MIN_SUBMIT_CHARS) {
      return setStatus({ type: 'error', msg: 'Please describe your project (min ' + MIN_SUBMIT_CHARS + ' characters).' });
    }
    if (files.length === 0) return setStatus({ type: 'error', msg: 'Please upload at least one drawing or document.' });

    // Check the limits BEFORE uploading a byte. These used to be enforced only
    // at the server, after the whole transfer had gone up.
    if (files.length > MAX_FILES) {
      return setStatus({ type: 'error', msg: 'Too many files — please send at most ' + MAX_FILES + ' per submission. Zip the rest together, or split this into two submissions.' });
    }
    if (oversizedFiles.length > 0) {
      return setStatus({ type: 'error', msg: oversizeMessage(oversizedFiles, siteAddress) });
    }

    setSubmitting(true);
    setUploadPct(0);
    setProgressLabel('Uploading ' + files.length + ' file' + (files.length === 1 ? '' : 's') + '…');

    try {
      const fd = new FormData();
      fd.append('project_type', projectType);
      fd.append('site_address', siteAddress.trim());
      fd.append('message', message.trim());
      fd.append('terms_accepted', 'true');
      for (const f of files) fd.append('files', f, f.name);

      // Real byte-level progress, so a slow upload looks like a slow upload
      // rather than a hang. Once the last byte is up, the server still has the
      // submission to record — hence the second label.
      const data = await apiUpload('/submissions', fd, {
        onProgress: ({ percent }) => {
          setUploadPct(percent);
          if (percent !== null && percent >= 100) setProgressLabel('Upload complete — logging your submission…');
        },
      });

      setStatus({
        type: 'success',
        msg: "Submitted! Your BOQ and Findings Report will be delivered to My Projects, typically within 24 hours. Once it arrives you can amend the numbers and produce a Client Copy with your own logo and colours. Submission ID: " + data.submission_id,
      });
      setProjectType('');
      setMessage('');
      setFiles([]);
      setCredits(c => c ? { ...c, free_credits: data.credits_remaining, can_submit: data.credits_remaining > 0 } : c);
    } catch (err) {
      setStatus({ type: 'error', msg: err.message || 'Submission failed — please try again.' });
    } finally {
      setSubmitting(false);
      setProgressLabel('');
      setUploadPct(null);
    }
  }

  const requiredMark = <span style={{ color: 'var(--accent)' }}>*</span>;

  return (
    <div style={{ padding: '32px 28px', maxWidth: 880, margin: '0 auto' }}>
      <PageHeader
        title="Submit Drawings for BOQ"
        subtitle="Upload your plans, elevations, and specs. We'll produce a professional Bill of Quantities and Findings Report — typically within 24 hours."
        actions={<WatchHow video="submit" label="Watch how it works" />}
      />

      {/* December 2026 outage: email drawings in until we are back on 8/9 Dec (shown until 16 Dec). */}
      <OutageBanner user={user} page="submit" />

      {/* What happens next — sets the expectation that everything comes back here */}
      <div className="ui-grid" style={{ '--grid-min': '220px', gap: 10, marginBottom: 22 }}>
        {[
          ['1', 'You submit', 'Drawings go straight to our QS team — no email chains needed.'],
          ['2', 'Delivered to your portal', 'Your BOQ and Findings Report arrive under My Projects, typically within 24 hours.'],
          ['3', 'Make it yours', 'Amend the numbers and produce a Client Copy with your own logo and colour scheme, ready to send on.'],
        ].map(([n, title, desc]) => (
          <Card key={n}>
            <Card.Body style={{ display: 'flex', gap: 10, alignItems: 'flex-start', padding: '12px 14px' }}>
              <div style={{
                width: 22, height: 22, borderRadius: '50%', flexShrink: 0,
                background: 'var(--accent-glow)', color: 'var(--accent)',
                fontSize: '0.72rem', fontWeight: 800,
                display: 'flex', alignItems: 'center', justifyContent: 'center',
              }}>{n}</div>
              <div>
                <div style={{ fontSize: '0.78rem', fontWeight: 700, color: 'var(--text-primary)', marginBottom: 2 }}>{title}</div>
                <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', lineHeight: 1.5 }}>{desc}</div>
              </div>
            </Card.Body>
          </Card>
        ))}
      </div>

      {/* Credit banner */}
      {credits && (
        <Banner tone={noCredits ? 'danger' : 'accent'} style={{
          display: 'flex', alignItems: 'center', gap: 12,
          padding: '12px 18px', marginBottom: 22,
        }}>
          <ZapIcon size={16} color={noCredits ? 'var(--danger)' : 'var(--accent)'} />
          <div style={{ flex: 1, fontSize: '0.85rem', color: 'var(--text-primary)' }}>
            {credits.is_admin ? (
              <strong>Admin — unlimited submissions</strong>
            ) : credits.unlimited ? (
              <span><strong style={{ color: 'var(--text-primary)' }}>Unlimited plan — unlimited submissions</strong>{credits.total_projects > 0 ? ' (' + credits.total_projects + ' submitted so far)' : ''}</span>
            ) : noCredits ? (
              <span>You have <strong style={{ color: 'var(--danger)' }}>0 BOQ credits</strong> remaining. Top up to keep submitting.</span>
            ) : (
              <span><strong style={{ color: 'var(--text-primary)' }}>{credits.free_credits} BOQ credit{credits.free_credits === 1 ? '' : 's'}</strong> remaining {credits.total_projects > 0 ? '(used ' + credits.total_projects + ')' : ''}</span>
            )}
          </div>
        </Banner>
      )}

      <form onSubmit={handleSubmit}>
        <Card>
          <Card.Body style={{ padding: '28px 26px' }}>

            {/* Project Type */}
            <Field label={<>Project Type {requiredMark}</>} style={{ marginBottom: 18 }}>
              <Select
                value={projectType}
                onChange={e => setProjectType(e.target.value)}
                disabled={submitting}
              >
                <option value="">Select a project type…</option>
                {PROJECT_TYPES.map(p => <option key={p} value={p}>{p}</option>)}
              </Select>
            </Field>

            {/* Site Address */}
            <Field label={<>Site Address {requiredMark}</>} style={{ marginBottom: 18 }}>
              <Input
                type="text"
                value={siteAddress}
                onChange={e => setSiteAddress(e.target.value)}
                disabled={submitting}
                placeholder="e.g. 14 Mill Lane, Harrogate, HG1 2AB"
              />
            </Field>

            {/* Drawings / Files */}
            <div style={{ marginBottom: 18 }}>
              <div className="ui-field__label" style={{ display: 'block', marginBottom: 6 }}>
                Drawings &amp; Documents {requiredMark}
              </div>

              {/* Recreate the EXACT pattern that worked in the user's console diagnostic:
                  create a fresh <input>, append to body, click it, read files from the change
                  event, then remove it. No React refs, no portals, no styled inputs. */}
              <div style={{
                display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap',
                padding: '14px 16px', borderRadius: 12,
                background: 'var(--bg-secondary)', border: '1px solid var(--border)',
                marginBottom: 8,
              }}>
                <PaperclipIcon size={18} color="var(--accent)" />
                <Button
                  onClick={() => {
                    const inp = document.createElement('input');
                    inp.type = 'file';
                    inp.multiple = true;
                    inp.style.position = 'fixed';
                    inp.style.left = '0';
                    inp.style.top = '0';
                    inp.onchange = (e) => {
                      const fl = e.target.files;
                      if (fl && fl.length) addFiles(fl);
                      setTimeout(() => inp.remove(), 0);
                    };
                    document.body.appendChild(inp);
                    inp.click();
                  }}
                >
                  Choose files
                </Button>
                <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)', marginLeft: 'auto', textAlign: 'right' }}>
                  PDF, DWG, images, Word, Excel
                  <br />
                  Up to {MAX_FILE_MB} MB per file, {MAX_FILES} files
                </span>
              </div>

              {/* Drag-and-drop area — separate sibling, no nested input */}
              <div
                onDragOver={e => { e.preventDefault(); setDragOver(true); }}
                onDragLeave={() => setDragOver(false)}
                onDrop={e => {
                  e.preventDefault();
                  setDragOver(false);
                  addFiles(e.dataTransfer.files);
                }}
                style={{
                  borderRadius: 12,
                  border: '2px dashed ' + (dragOver ? 'var(--accent)' : 'var(--border)'),
                  background: dragOver ? 'var(--accent-glow)' : 'transparent',
                  padding: '18px 18px',
                  textAlign: 'center',
                  transition: 'background 0.15s, border-color 0.15s',
                  display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 10,
                }}
              >
                <UploadIcon size={16} color="var(--accent)" />
                <span style={{ fontSize: '0.82rem', color: 'var(--text-muted)' }}>
                  …or drag &amp; drop drawings here
                </span>
              </div>

              {files.length > 0 && (
                <div style={{ marginTop: 10, display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {files.map((f, i) => {
                    const Icon = getFileIcon(f.name);
                    const tooBig = f.size > MAX_FILE_BYTES;
                    return (
                      <div key={i} style={{
                        display: 'flex', alignItems: 'center', gap: 10,
                        padding: '9px 12px', borderRadius: 9,
                        background: 'var(--bg-secondary)',
                        border: '1px solid ' + (tooBig ? 'var(--danger)' : 'var(--border)'),
                      }}>
                        <div style={{
                          width: 30, height: 30, borderRadius: 8, flexShrink: 0,
                          background: tooBig ? 'var(--danger-bg)' : 'var(--accent-glow)',
                          display: 'flex', alignItems: 'center', justifyContent: 'center',
                        }}>
                          <Icon size={14} color={tooBig ? 'var(--danger)' : 'var(--accent)'} />
                        </div>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ fontSize: '0.82rem', fontWeight: 600, color: 'var(--text-primary)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{f.name}</div>
                          <div style={{ fontSize: '0.7rem', color: tooBig ? 'var(--danger)' : 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>
                            {fmtSize(f.size)}{tooBig ? ' · too big — email this one to ' + OVERSIZE_EMAIL : ''}
                          </div>
                        </div>
                        <IconButton onClick={() => removeFile(i)} aria-label="Remove file" title="Remove file">
                          <XIcon size={14} color="currentColor" />
                        </IconButton>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Project details */}
            <div style={{ marginBottom: 18 }}>
              <div className="ui-field__label" style={{
                display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6,
              }}>
                <span>Project Details {requiredMark}</span>
                <span style={{
                  fontFamily: 'var(--font-mono)',
                  color: message.trim().length >= MIN_SUBMIT_CHARS ? 'var(--success)' : 'var(--text-muted)',
                }}>
                  {message.trim().length}
                </span>
              </div>
              {/* Animated multi-coloured gradient border around the textarea — a
                  deliberate bespoke effect, kept inline. */}
              <div style={{
                padding: enhancing ? 3 : 2,
                borderRadius: 12,
                background: 'linear-gradient(120deg, #F59E0B, #EC4899, #8B5CF6, #3B82F6, #10B981, #F59E0B)',
                backgroundSize: '300% 300%',
                animation: enhancing ? 'aiqs-rainbow 3s linear infinite' : 'aiqs-rainbow 12s linear infinite',
              }}>
                <Textarea
                  value={message}
                  onChange={e => setMessage(e.target.value)}
                  disabled={submitting || enhancing}
                  rows={6}
                  placeholder="Describe your project: rooms, dimensions, materials, specifications, location, anything on the drawings. The more detail you add, the more accurate your BOQ will be."
                  style={{
                    display: 'block',
                    border: 'none', boxShadow: 'none', borderRadius: 10,
                    background: 'var(--bg-secondary)',
                    padding: '12px 14px', minHeight: 120,
                  }}
                />
              </div>
              {enhanceError && (
                <div style={{ marginTop: 6, fontSize: '0.76rem', color: 'var(--danger)' }}>
                  {enhanceError}
                </div>
              )}
            </div>

            {/* AI Enhance — prominent, sits above Submit Enquiry. Bespoke rainbow
                gradient CTA with its own progress feedback, deliberately kept inline. */}
            <button
              type="button"
              onClick={enhanceWriting}
              disabled={enhancing || submitting || message.trim().length < 10}
              title="Polish your description with AI — grammar, punctuation and structure only. Adds no new project information."
              style={{
                position: 'relative',
                display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 12,
                width: '100%', padding: '14px 22px', borderRadius: 12,
                background: enhancing
                  ? 'linear-gradient(120deg, #4338CA, #7C3AED, #DB2777, #EA580C)'
                  : 'linear-gradient(120deg, #6366F1, #8B5CF6, #EC4899, #F59E0B)',
                backgroundSize: enhancing ? '300% 100%' : '200% 100%',
                animation: enhancing ? 'aiqs-rainbow 2.5s linear infinite' : 'none',
                color: '#FFFFFF',
                fontWeight: 700, fontSize: '0.92rem', border: 'none',
                cursor: (enhancing || submitting || message.trim().length < 10) ? 'not-allowed' : 'pointer',
                opacity: (submitting || message.trim().length < 10) && !enhancing ? 0.45 : 1,
                boxShadow: enhancing
                  ? '0 4px 24px rgba(139,92,246,0.35), 0 0 0 1px rgba(255,255,255,0.12) inset'
                  : '0 2px 14px rgba(139,92,246,0.25)',
                textShadow: '0 1px 2px rgba(0,0,0,0.2)',
                overflow: 'hidden',
                marginBottom: 12,
                transition: 'box-shadow 0.2s, opacity 0.2s',
              }}
            >
              {enhancing ? (
                <>
                  <div style={{
                    width: 16, height: 16, borderRadius: '50%',
                    border: '2.5px solid rgba(255,255,255,0.3)',
                    borderTopColor: '#FFFFFF',
                    animation: 'spin 0.6s linear infinite',
                    flexShrink: 0,
                  }} />
                  <span>Polishing your brief…</span>
                  <span style={{
                    fontFamily: 'var(--font-mono)',
                    fontSize: '0.78rem', fontWeight: 600,
                    background: 'rgba(0,0,0,0.25)',
                    padding: '3px 9px', borderRadius: 999,
                    marginLeft: 4,
                  }}>
                    {enhanceRemaining > 0
                      ? '~' + enhanceRemaining + 's left'
                      : enhanceElapsed + 's elapsed'}
                  </span>
                  {/* progress bar */}
                  <div style={{
                    position: 'absolute', left: 0, right: 0, bottom: 0,
                    height: 3, background: 'rgba(0,0,0,0.2)',
                  }}>
                    <div style={{
                      height: '100%',
                      width: Math.min(100, (enhanceElapsed / ENHANCE_ESTIMATE_S) * 100) + '%',
                      background: '#FFFFFF',
                      transition: 'width 0.25s linear',
                    }} />
                  </div>
                </>
              ) : (
                <>
                  <SparklesIcon size={17} color="#FFFFFF" />
                  <span>Enhance my writing with AI</span>
                  <span style={{
                    fontSize: '0.7rem', fontWeight: 600,
                    background: 'rgba(255,255,255,0.18)',
                    padding: '3px 8px', borderRadius: 999,
                    letterSpacing: '0.04em', textTransform: 'uppercase',
                  }}>
                    Free
                  </span>
                </>
              )}
            </button>

            <TermsTick checked={termsAccepted} onChange={setTermsAccepted} />

            {/* Submit */}
            <Button type="submit" size="lg" full disabled={!canSubmit || noCredits}>
              {submitting ? (
                <>
                  <div style={{
                    width: 16, height: 16, borderRadius: '50%',
                    border: '2.5px solid rgba(10,15,28,0.2)',
                    borderTopColor: '#0A0F1C',
                    animation: 'spin 0.6s linear infinite',
                  }} />
                  {progressLabel || 'Submitting…'}
                </>
              ) : (
                <>Submit Enquiry <ArrowRightIcon size={15} color="currentColor" /></>
              )}
            </Button>

            {status && (
              <Banner tone={status.type === 'success' ? 'success' : 'danger'} style={{
                marginTop: 14, marginBottom: 0,
                padding: '12px 16px',
                color: status.type === 'success' ? 'var(--success)' : 'var(--danger)',
                fontSize: '0.85rem', lineHeight: 1.6,
              }}>
                {status.msg}
              </Banner>
            )}
          </Card.Body>
        </Card>
      </form>

      {/* Blocking submission overlay — keeps the user on the page during the upload
          so they can't accidentally click back, and gives them lots of feedback.
          No onClose on purpose: it must not be dismissible. */}
      {submitting && (
        <Modal maxWidth={440}>
          <div style={{ textAlign: 'center', padding: '8px 0 2px' }}>
            <div style={{
              width: 56, height: 56, borderRadius: '50%', margin: '0 auto 14px',
              background: 'linear-gradient(135deg, rgba(245,158,11,0.18), rgba(236,72,153,0.18))',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              position: 'relative',
            }}>
              <div style={{
                width: 32, height: 32, borderRadius: '50%',
                border: '3px solid rgba(245,158,11,0.25)',
                borderTopColor: 'var(--accent)',
                animation: 'spin 0.7s linear infinite',
              }} />
            </div>
            <div style={{ fontFamily: 'var(--font-display)', fontSize: '1.35rem', color: 'var(--text-primary)', marginBottom: 6 }}>
              Submitting your drawings
            </div>
            <div style={{ fontSize: '0.85rem', color: 'var(--text-muted)', marginBottom: 18, lineHeight: 1.55 }}>
              {progressLabel || 'Uploading…'}
            </div>
            <div style={{
              width: '100%', height: 6, borderRadius: 6, background: 'var(--surface-hover)', overflow: 'hidden',
              marginBottom: 10,
            }}>
              <div style={{
                height: '100%', borderRadius: 6,
                // Real bytes-sent percentage. The bar used to be driven purely
                // by a clock against a 30s guess, so on a slow connection it
                // sat at 95% for minutes and looked frozen.
                width: (uploadPct === null
                  ? Math.min(95, (submitElapsed / SUBMIT_ESTIMATE_S) * 95)
                  : Math.max(2, uploadPct)) + '%',
                background: 'linear-gradient(90deg, #F59E0B, #EC4899, #8B5CF6, #3B82F6)',
                transition: 'width 0.25s linear',
              }} />
            </div>
            <div style={{ fontSize: '0.74rem', color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>
              {uploadPct === null ? '' : uploadPct + '% uploaded · '}{submitElapsed}s elapsed · please don't close this tab
            </div>
          </div>
        </Modal>
      )}

      {/* Top-up offer — shown automatically on no credits, dismissible but always
          reachable via the floating button at bottom-right. */}
      {showTopUpModal && !canShowPurchases() && (
        <Modal title="Need more BOQs?" onClose={() => setShowTopUpModal(false)}>
          <div style={{ fontSize: '0.9rem', color: 'var(--text-muted)', lineHeight: 1.55, marginBottom: 14 }}>
            You're out of BOQ credits.
          </div>
          <NativePurchaseNotice onBought={() => setShowTopUpModal(false)} />
          <Button variant="ghost" size="sm" full style={{ marginTop: 12 }} onClick={() => setShowTopUpModal(false)}>
            {canBuy() ? 'Maybe later' : 'OK'}
          </Button>
        </Modal>
      )}
      {showTopUpModal && canShowPurchases() && (
        <Modal title="Need more BOQs?" onClose={() => setShowTopUpModal(false)}>
          <Badge tone="accent" size="sm" pill style={{ marginBottom: 12 }}>
            <ZapIcon size={11} color="currentColor" /> One-off top-up
          </Badge>
          <div style={{ fontSize: '0.9rem', color: 'var(--text-muted)', lineHeight: 1.55, marginBottom: 18 }}>
            You're out of BOQ credits. Top up with a one-off pack — no subscription, no commitment.
          </div>

          {blackFriday ? <BlackFridayDealList sale={blackFriday} /> : (<>
          <PackCard
            name="5 BOQ pack" price={`${gbp(349)}`} priceColor="var(--accent)"
            tintBg="linear-gradient(135deg, rgba(245,158,11,0.08), rgba(245,158,11,0.02))"
            tintBorder="rgba(245,158,11,0.25)"
            blurb={<>That's just <strong style={{ color: 'var(--text-primary)' }}>{gbp(69.80)} per BOQ</strong> — saves you {gbp(401)} vs. PAYG.</>}
            cta={
              <Button href={withUserRef(BOQ_5_PACK_LINK, user)} target="_blank" rel="noopener noreferrer" full>
                <ZapIcon size={15} color="currentColor" />
                Buy 5 BOQs — {gbp(349)}
                <ArrowRightIcon size={15} color="currentColor" />
              </Button>
            }
          />

          <div style={{ marginTop: 14 }}>
            <PackCard
              name="10 BOQ pack" price={`${gbp(580)}`} priceColor="var(--violet)"
              tintBg="linear-gradient(135deg, rgba(124,58,237,0.08), rgba(124,58,237,0.02))"
              tintBorder="rgba(124,58,237,0.25)"
              blurb={<>Just <strong style={{ color: 'var(--text-primary)' }}>{gbp(58)} per BOQ</strong> — saves you {gbp(920)} vs. PAYG.</>}
              cta={
                <Button
                  href={withUserRef(BOQ_10_PACK_LINK, user)} target="_blank" rel="noopener noreferrer" full
                  style={{ background: 'linear-gradient(135deg, #7C3AED, #6D28D9)', color: '#fff', boxShadow: '0 4px 18px rgba(124,58,237,0.35)' }}
                >
                  <ZapIcon size={15} color="currentColor" />
                  Buy 10 BOQs — {gbp(580)}
                  <ArrowRightIcon size={15} color="currentColor" />
                </Button>
              }
            />
          </div>

          <div style={{ marginTop: 14 }}>
            <PackCard
              name="20 BOQ pack" price={`${gbp(980)}`} priceColor="var(--success)"
              tintBg="linear-gradient(135deg, rgba(16,185,129,0.08), rgba(16,185,129,0.02))"
              tintBorder="rgba(16,185,129,0.25)"
              blurb={<>Best value — just <strong style={{ color: 'var(--text-primary)' }}>{gbp(49)} per BOQ</strong>, saves you {gbp(2020)} vs. PAYG.</>}
              cta={
                <Button
                  href={withUserRef(BOQ_20_PACK_LINK, user)} target="_blank" rel="noopener noreferrer" full
                  style={{ background: 'linear-gradient(135deg, #10B981, #059669)', color: '#fff', boxShadow: '0 4px 18px rgba(16,185,129,0.35)' }}
                >
                  <ZapIcon size={15} color="currentColor" />
                  Buy 20 BOQs — {gbp(980)}
                  <ArrowRightIcon size={15} color="currentColor" />
                </Button>
              }
            />
          </div>
          </>)}

          <Button variant="ghost" size="sm" full style={{ marginTop: 12 }} onClick={() => setShowTopUpModal(false)}>
            Maybe later
          </Button>
        </Modal>
      )}

      {/* Persistent floating offer — always reachable when credits are out.
          Bespoke pulsing pill, deliberately kept inline. */}
      {noCredits && !showTopUpModal && !submitting && canBuy() && (
        <button
          type="button"
          onClick={() => setShowTopUpModal(true)}
          style={{
            position: 'fixed', bottom: 'calc(24px + var(--safe-bottom))', right: 'calc(24px + var(--safe-right))', zIndex: 9990,
            display: 'inline-flex', alignItems: 'center', gap: 8,
            padding: '12px 18px', borderRadius: 999,
            background: 'linear-gradient(135deg, #F59E0B, #D97706)',
            color: '#0A0F1C',
            fontWeight: 700, fontSize: '0.85rem',
            border: 'none', cursor: 'pointer',
            boxShadow: '0 6px 24px rgba(245,158,11,0.45)',
            animation: 'aiqs-pulse 2.4s ease-in-out infinite',
          }}
        >
          <ZapIcon size={14} color="#0A0F1C" />
          Buy 5 BOQs — {gbp(349)}
        </button>
      )}

      <style>{`
        @keyframes spin { to { transform: rotate(360deg); } }
        @keyframes aiqs-rainbow {
          0%   { background-position: 0% 50%; }
          50%  { background-position: 100% 50%; }
          100% { background-position: 0% 50%; }
        }
        @keyframes aiqs-pulse {
          0%, 100% { box-shadow: 0 6px 24px rgba(245,158,11,0.45); transform: scale(1); }
          50%      { box-shadow: 0 8px 32px rgba(245,158,11,0.7);  transform: scale(1.04); }
        }

        /* No CSS on the file input — the native browser button is what works in this env. */
      `}</style>
    </div>
  );
}
