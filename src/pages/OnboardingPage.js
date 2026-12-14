import React, { useState, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { takeNext, peekNext } from '../utils/next';
import { apiFetch, getToken, resolveUrl } from '../utils/api';
import { useAuth } from '../context/AuthContext';
import { useCountries } from '../components/CountryPicker';
import TypeLine from '../components/onboarding/TypeLine';
import { tapLight, selectionChanged, notifySuccess, notifyWarning } from '../native/haptics';
import { ArrowLeftIcon, CheckIcon, UploadIcon, ChevronRightIcon, FileTextIcon, LayersIcon, BuildingIcon } from '../components/Icons';

// ═══ Onboarding, one question at a time ═════════════════════════════════════
// A full-screen flow over the app. Each screen asks one thing: the question
// types itself out (with a faint haptic tick on the phone), then the answer
// fades up underneath. Tapping a single choice moves straight on; anything
// typed has an OK button (Enter on a keyboard, and A, B, C… pick a choice).
//
//   Welcome → country (sets the currency everything after is asked in) →
//   trade (live search over the server's catalogue, names and aliases, so
//   "sparky" finds Electrician) → company name → logo → each 'business'
//   question → each 'pricing' question → the rate sheet, a screen per group
//   (all optional: typical figures sit as placeholders, blanks are priced
//   with the standard rates) → anything else → saved → what's next.
//
// Questions and the sheet come from the server so the screen, the stored
// submission and the admin download all agree. Finishing stores the full
// submission, alerts the admin (bell + email, downloadable from Admin →
// Onboarding with the logo), seeds memories, puts the day rate and every
// filled sheet row into the rate library, and the house rates (day, hourly,
// materials markup, OH&P, contingency) into the pricing playbook.

// Same ranking as the server's searchTrades: name prefix, then alias prefix,
// then substring anywhere — run locally so suggestions update per keystroke.
function filterTrades(trades, query, limit = 6) {
  const q = query.toLowerCase().trim();
  if (!q) return [];
  const bands = [[], [], []];
  for (const t of trades) {
    const name = t.name.toLowerCase();
    if (name.startsWith(q)) bands[0].push(t.name);
    else if ((t.aliases || []).some(a => a.startsWith(q))) bands[1].push(t.name);
    else if (name.includes(q) || (t.aliases || []).some(a => a.includes(q))) bands[2].push(t.name);
  }
  return bands.flat().slice(0, limit);
}

// '£/m²' → 'per m²', so a unit reads naturally next to its input.
function unitText(unit) {
  if (!unit || unit === '%') return '';
  return unit.replace(/^[£€R]\//, 'per ');
}

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const AUTO_ADVANCE_MS = 380;
const finePointer = () => { try { return window.matchMedia('(pointer: fine)').matches; } catch (e) { return false; } };
const filledNum = (v) => parseFloat(v) > 0;

export default function OnboardingPage() {
  const navigate = useNavigate();
  const { user, setUser } = useAuth();
  const countries = useCountries();
  const firstName = (user?.fullName || user?.full_name || '').trim().split(/\s+/)[0] || '';

  // Country comes first: it decides the currency the rest is asked in, so
  // it is saved before the trade questions load.
  const [countryV, setCountryV] = useState({ country: user?.country || '', region: user?.region || '', countryName: user?.country === 'OTHER' ? (user?.countryName || '') : '' });
  const countryValid = !!countryV.country && (countryV.country !== 'OTHER' || !!String(countryV.countryName || '').trim());
  const sym = user?.currencySymbol || '£';

  const [loading, setLoading] = useState(true);
  const [status, setStatus] = useState(null);

  const [trades, setTrades] = useState([]);
  const [tradeQuery, setTradeQuery] = useState('');
  const [trade, setTrade] = useState('');
  const [companyName, setCompanyName] = useState('');
  const [logoUploaded, setLogoUploaded] = useState(false);
  const [logoPreview, setLogoPreview] = useState('');
  const [uploading, setUploading] = useState(false);

  // Qualifying questions for the chosen trade; the server's `section` splits
  // them into the business run and the pricing run.
  const [questions, setQuestions] = useState([]);
  const [questionsFor, setQuestionsFor] = useState(null);
  const [questionsErr, setQuestionsErr] = useState(false);
  const [questionsTry, setQuestionsTry] = useState(0);
  const [qualifying, setQualifying] = useState({});
  const [dayRateTouched, setDayRateTouched] = useState(false);
  const [rateSheet, setRateSheet] = useState([]);
  const [itemRates, setItemRates] = useState({});
  const [notes, setNotes] = useState('');

  // Where we are: a screen id (not an index — the list grows once the trade's
  // questions arrive), which way we moved, and the end screens.
  const [at, setAt] = useState('welcome');
  const [dir, setDir] = useState('fwd');
  const [final, setFinal] = useState(null); // null | 'saving' | 'done'
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [blink, setBlink] = useState('');
  // Typing: 0 = the question is typing, 1 = its second line is, 2 = done and
  // the answer is showing. A screen typed once shows whole when revisited.
  const [typed, setTyped] = useState({ id: null, step: 0 });
  const [hurried, setHurried] = useState(null);
  const seen = useRef(new Set());
  const stageRef = useRef(null);
  const atRef = useRef(at);
  atRef.current = at;
  const lastIdx = useRef(0);
  const screensRef = useRef([]);
  const okRef = useRef(null);
  const keyRef = useRef(null);
  const advanceTimer = useRef(null);

  useEffect(() => {
    Promise.all([
      apiFetch('/onboarding').then(d => setStatus(d)).catch(() => {}),
      apiFetch('/onboarding/trades').then(d => setTrades(d.trades || [])).catch(() => {}),
      apiFetch('/branding').then(b => {
        if (b.branding?.company_name) setCompanyName(b.branding.company_name);
        if (b.branding?.logo_filename) setLogoUploaded(true);
      }).catch(() => {}),
    ]).finally(() => setLoading(false));
  }, []);

  // The support bubble hides while this is open (onboarding.css).
  useEffect(() => {
    document.body.classList.add('ob-open');
    return () => { document.body.classList.remove('ob-open'); clearTimeout(advanceTimer.current); };
  }, []);
  useEffect(() => () => { if (logoPreview) URL.revokeObjectURL(logoPreview); }, [logoPreview]);

  // Load the question set and rate sheet as soon as a trade is chosen (the
  // company and logo screens give it time); prefill defaults (like the
  // trade's typical day rate) without clobbering answers on Back.
  useEffect(() => {
    if (!trade || questionsFor === trade) return undefined;
    let live = true;
    setQuestionsErr(false);
    apiFetch('/onboarding/questions?trade=' + encodeURIComponent(trade))
      .then(d => {
        if (!live) return;
        const qs = d.questions || [];
        setQuestions(qs);
        setRateSheet(d.rate_sheet || []);
        setItemRates({});
        setQuestionsFor(trade);
        setQualifying(prev => {
          const next = {};
          for (const q of qs) {
            // A day rate the user never touched re-prefills from the new
            // trade's typical figure; everything else they answered carries over.
            if (q.id === 'day_rate' && !dayRateTouched && q.default != null) next[q.id] = q.default;
            else if (prev[q.id] != null && prev[q.id] !== '') next[q.id] = prev[q.id];
            else if (q.default != null) next[q.id] = q.default;
          }
          return next;
        });
      })
      .catch(() => { if (live) setQuestionsErr(true); });
    return () => { live = false; };
  }, [trade, questionsFor, dayRateTouched, questionsTry]);

  // ── The screens ──────────────────────────────────────────────────────
  const business = questions.filter(q => q.section !== 'pricing');
  const pricing = questions.filter(q => q.section === 'pricing');
  const ready = !!trade && questionsFor === trade;
  const tradeLower = trade ? trade.toLowerCase() : 'tradesperson';

  const screens = [
    { id: 'welcome', kind: 'welcome', where: 'Welcome' },
    { id: 'country', kind: 'country', where: 'About you' },
    { id: 'trade', kind: 'trade', where: 'About you' },
    { id: 'company', kind: 'company', where: 'About you' },
    { id: 'logo', kind: 'logo', where: 'About you' },
  ];
  if (!ready) {
    screens.push({ id: 'wait', kind: 'wait', where: 'Your business' });
  } else {
    business.forEach((q, i) => screens.push({ id: 'q:' + q.id, kind: 'q', q, where: 'Your business', n: i + 1, of: business.length }));
    if (pricing.length) {
      screens.push({ id: 'pricing', kind: 'pricing', where: 'How you price' });
      pricing.forEach((q, i) => screens.push({ id: 'q:' + q.id, kind: 'q', q, where: 'How you price', n: i + 1, of: pricing.length }));
    }
    if (rateSheet.length) {
      screens.push({ id: 'rates', kind: 'rates', where: 'Your rate sheet' });
      rateSheet.forEach((g, i) => screens.push({ id: 'g:' + g.key, kind: 'group', g, where: 'Your rate sheet', n: i + 1, of: rateSheet.length }));
    }
  }
  screens.push({ id: 'notes', kind: 'notes', where: 'Last thing' });
  screensRef.current = screens;

  // A screen that has gone (the 'wait' placeholder once the questions land,
  // or a rate group from a trade they changed) hands over to whatever now
  // sits in its place.
  let idx = screens.findIndex(s => s.id === at);
  if (idx < 0) idx = Math.min(lastIdx.current, screens.length - 1);
  lastIdx.current = idx;
  const cur = screens[idx];
  useEffect(() => { if (cur.id !== at) setAt(cur.id); }, [cur.id, at]);

  // ── Moving ───────────────────────────────────────────────────────────
  const goFrom = (fromId, delta) => {
    clearTimeout(advanceTimer.current);
    const list = screensRef.current;
    const i = list.findIndex(s => s.id === fromId);
    const j = Math.max(0, Math.min(list.length - 1, (i < 0 ? lastIdx.current : i) + delta));
    setErr('');
    setDir(delta < 0 ? 'back' : 'fwd');
    setAt(list[j].id);
  };
  // After a tap on a single choice: a beat to see it lit, then on — unless
  // they have moved in the meantime.
  const advanceSoon = (fromId) => {
    clearTimeout(advanceTimer.current);
    advanceTimer.current = setTimeout(() => { if (atRef.current === fromId && okRef.current) okRef.current(); }, AUTO_ADVANCE_MS);
  };
  const fail = (msg) => { setErr(msg); notifyWarning(); };

  // Each new screen starts at the top, and on a computer the first box takes
  // the cursor once the question has typed (never on a phone: the keyboard
  // would jump up over the question).
  const step = typed.id === cur.id ? typed.step : ((seen.current.has(cur.id) || hurried === cur.id) ? 2 : 0);
  const shown = step >= 2 || !!final;
  useEffect(() => { if (stageRef.current) stageRef.current.scrollTop = 0; }, [cur.id, final]);
  useEffect(() => {
    if (step >= 2) seen.current.add(cur.id);
    if (step < 2 || !finePointer() || !stageRef.current) return;
    const el = stageRef.current.querySelector('[data-autofocus]');
    if (el && document.activeElement !== el) el.focus({ preventScroll: true });
  }, [step, cur.id]);

  // ── Answers ──────────────────────────────────────────────────────────
  const setAnswer = (id, val) => {
    if (id === 'day_rate') setDayRateTouched(true);
    setQualifying(a => ({ ...a, [id]: val }));
  };
  const chooseSingle = (q, opt) => {
    const was = qualifying[q.id] === opt;
    setAnswer(q.id, was ? '' : opt);
    tapLight();
    if (!was) { setBlink(q.id + ':' + opt); advanceSoon('q:' + q.id); }
  };
  const toggleMulti = (q, opt) => {
    selectionChanged();
    setQualifying(a => {
      const list = Array.isArray(a[q.id]) ? a[q.id] : [];
      return { ...a, [q.id]: list.includes(opt) ? list.filter(v => v !== opt) : [...list, opt] };
    });
  };
  const chooseCountry = (c) => {
    tapLight();
    setErr('');
    setCountryV(v => ({
      country: c.code,
      region: v.country === c.code ? v.region : '',
      countryName: c.code === 'OTHER' ? (v.country === 'OTHER' ? v.countryName : '') : '',
    }));
    setBlink('country:' + c.code);
    // One tap is enough unless there is a region or a country name to add.
    if (c.code !== 'OTHER' && !(c.regions && c.regions.length)) advanceSoon('country');
  };
  const pickTrade = (name) => {
    setTrade(name);
    setTradeQuery(name);
    setErr('');
    tapLight();
    setBlink('trade:' + name);
    advanceSoon('trade');
  };

  const uploadLogo = async (file) => {
    if (!file) return;
    setUploading(true);
    setErr('');
    try {
      const fd = new FormData();
      fd.append('logo', file, file.name);
      const resp = await fetch(resolveUrl('/api/branding/logo'), {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + getToken() },
        body: fd,
      });
      if (!resp.ok) throw new Error((await resp.json().catch(() => ({}))).error || 'That logo did not upload. Try a PNG or JPG.');
      setLogoUploaded(true);
      try { setLogoPreview(URL.createObjectURL(file)); } catch (e) { /* no preview — fine */ }
      tapLight();
    } catch (e) { fail(e.message); }
    finally { setUploading(false); }
  };

  // Save the country (if changed) before the trade questions load: the
  // server asks them in that country's currency.
  async function saveCountry() {
    const changed = countryV.country !== (user?.country || '') || (countryV.region || '') !== (user?.region || '')
      || (countryV.country === 'OTHER' && countryV.countryName !== user?.countryName);
    if (!changed) return true;
    setBusy(true);
    try {
      const res = await apiFetch('/auth/me/country', { method: 'PUT', body: JSON.stringify(countryV) });
      setUser(u => ({ ...u, ...res }));
      setQuestionsFor(null); // refetch in the new currency
      setDayRateTouched(false);
      return true;
    } catch (e) {
      fail(e.message || 'Could not save your country. Please try again.');
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    if (companyName.trim()) {
      await apiFetch('/branding', { method: 'PATCH', body: JSON.stringify({ company_name: companyName.trim() }) }).catch(() => {});
    }
    const dayRate = parseFloat(qualifying.day_rate);
    const body = {
      trade,
      qualifying,
      notes,
      answers: companyName.trim() ? { company_name: companyName.trim() } : {},
    };
    if (trade && dayRate > 0) {
      body.trade_rates = { [trade]: dayRate };
      body.trade_rates_touched = dayRateTouched;
    }
    const filledItems = {};
    for (const [k, v] of Object.entries(itemRates)) {
      const n = parseFloat(v);
      if (n > 0) filledItems[k] = n;
    }
    if (trade && Object.keys(filledItems).length > 0) body.rate_items = filledItems;
    await apiFetch('/onboarding', { method: 'POST', body: JSON.stringify(body) });
  }

  // The saving screen stays up long enough to read, even on a fast line.
  async function finish() {
    setErr('');
    setDir('fwd');
    setFinal('saving');
    const started = Date.now();
    try {
      await save();
      const wait = 1900 - (Date.now() - started);
      if (wait > 0) await new Promise(r => setTimeout(r, wait));
      setFinal('done');
      notifySuccess();
    } catch (e) {
      setFinal(null);
      setAt('notes');
      fail(e.message || "That didn't save. Please try again.");
    }
  }

  async function skip() {
    if (!window.confirm('Skip for now? You can always complete this later from the AI Memory page.')) return;
    setBusy(true);
    try {
      await apiFetch('/onboarding', { method: 'POST', body: JSON.stringify({ skipped: true }) });
      navigate(takeNext('/dashboard'));
    } catch (e) {
      fail(e.message || 'Could not skip just now. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  // OK / Enter on the current screen.
  async function ok() {
    if (busy || uploading) return;
    setErr('');
    if (cur.kind === 'country') {
      if (!countryValid) { fail(countryV.country === 'OTHER' ? 'Tell us which country you work in.' : 'Choose the country you work in.'); return; }
      if (!(await saveCountry())) return;
    } else if (cur.kind === 'trade') {
      if (!trade) { fail(tradeQuery.trim() ? 'Pick your trade from the list, or use what you typed.' : 'Type your trade to find it.'); return; }
    } else if (cur.kind === 'notes') {
      finish();
      return;
    } else if (cur.kind === 'wait') {
      return;
    }
    tapLight();
    goFrom(cur.id, 1);
  }
  okRef.current = ok;

  // ── Keys: Enter is OK, a letter picks that choice ────────────────────
  const tradeSuggestions = filterTrades(trades, tradeQuery);
  const exactTrade = trades.some(x => x.name.toLowerCase() === tradeQuery.toLowerCase().trim());
  const customTrade = tradeQuery.trim().length > 2 && !exactTrade;

  const letterPick = (i) => {
    if (cur.kind === 'country' && countries[i]) chooseCountry(countries[i]);
    else if (cur.kind === 'q' && cur.q.options && cur.q.options[i] != null) {
      if (cur.q.type === 'pills-multi') toggleMulti(cur.q, cur.q.options[i]);
      else if (cur.q.type === 'pills') chooseSingle(cur.q, cur.q.options[i]);
    }
  };
  keyRef.current = (e) => {
    if (final || e.defaultPrevented || e.altKey) return;
    const tag = (e.target && e.target.tagName) || '';
    if (e.key === 'Enter') {
      if (tag === 'BUTTON' || tag === 'SELECT' || tag === 'A') return;
      if (tag === 'TEXTAREA' && !(e.metaKey || e.ctrlKey)) return;
      e.preventDefault();
      if (!shown) setHurried(cur.id);
      else ok();
      return;
    }
    if (e.metaKey || e.ctrlKey || tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (shown && /^[a-z]$/i.test(e.key)) letterPick(LETTERS.indexOf(e.key.toUpperCase()));
  };
  useEffect(() => {
    const h = (e) => keyRef.current && keyRef.current(e);
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, []);

  // ── Pieces ───────────────────────────────────────────────────────────
  const optionsList = (opts, { isOn, onPick, idPrefix, many }) => (
    <div className={'ob-opts' + (many ? ' ob-opts--many' : '')}>
      {opts.map((o, i) => {
        const on = isOn(o.value);
        return (
          <button
            key={o.value}
            type="button"
            aria-pressed={on}
            className={'ob-opt' + (on ? ' ob-opt--on' : '') + (blink === idPrefix + o.value && on ? ' ob-opt--blink' : '')}
            onClick={() => onPick(o.value)}
            // No focus on a click, so Enter afterwards means OK rather than
            // pressing the last choice again.
            onMouseDown={e => e.preventDefault()}
          >
            <span className="ob-opt__key" aria-hidden="true">{LETTERS[i] || '·'}</span>
            {o.flag && <span className="ob-opt__flag" aria-hidden="true">{o.flag}</span>}
            <span className="ob-opt__text">{o.label}{o.sub && <span className="ob-opt__sub">{o.sub}</span>}</span>
            <CheckIcon size={18} className="ob-opt__tick" />
          </button>
        );
      })}
    </div>
  );

  // A money or percentage answer: the currency symbol in front for money, a
  // '%' after for percentages, and the unit spelt out alongside.
  const bigNumber = ({ value, onChange, unit, placeholder }) => {
    const pct = unit === '%';
    return (
      <div className="ob-input-wrap">
        <label className="ob-field ob-field--num">
          {!pct && <span className="ob-field__pre">{sym}</span>}
          <input
            className="ob-input" type="number" inputMode="decimal" min="0" step={pct ? 1 : 5}
            value={value ?? ''} placeholder={placeholder || '0'}
            onChange={e => onChange(e.target.value)} data-autofocus
          />
          {pct && <span className="ob-field__post">%</span>}
        </label>
        {unitText(unit) && <span className="ob-unit">{unitText(unit)}</span>}
      </div>
    );
  };

  const answered = (q) => {
    const v = qualifying[q.id];
    return Array.isArray(v) ? v.length > 0 : v != null && String(v).trim() !== '';
  };

  // What each screen says and shows. `say` is a second typed line; `desc`
  // fades in with the answer; `okLabel` false hides the OK row.
  function describe(s) {
    switch (s.kind) {
      case 'welcome':
        return {
          title: firstName ? `Welcome to AI QS, ${firstName}.` : 'Welcome to AI QS.',
          say: "Let's set it up to price the way you do. It takes about three minutes.",
          okLabel: "Let's go",
          body: status && status.completed_at
            ? <div className="ob-before">You've done this before. Going through it again updates your profile and lets our team know.</div>
            : null,
        };
      case 'country': {
        const sel = countries.find(c => c.code === countryV.country);
        const regions = (sel && sel.regions) || [];
        return {
          title: 'Which country do you work in?',
          desc: 'This sets your currency, your VAT and the rates we start you on.',
          okLabel: 'OK',
          body: countries.length === 0 ? <div className="ob-note">Loading…</div> : (
            <>
              {optionsList(countries.map(c => ({
                value: c.code, label: c.name, flag: c.flag,
                sub: c.code === 'OTHER' ? 'UK rates in £ for now' : `${c.currency} (${c.symbol}) · VAT ${c.vatRate}%`,
              })), { isOn: v => countryV.country === v, onPick: v => chooseCountry(countries.find(c => c.code === v)), idPrefix: 'country:' })}
              {regions.length > 0 && (
                <>
                  <label className="ob-sublabel" htmlFor="ob-region">Your main region (optional)</label>
                  <select id="ob-region" className="ob-select" value={countryV.region || ''} onChange={e => setCountryV(v => ({ ...v, region: e.target.value }))}>
                    <option value="">Choose your region…</option>
                    {regions.map(r => <option key={r} value={r}>{r}</option>)}
                  </select>
                  <div className="ob-note">It sets the regional price factor. A job's own address still wins.</div>
                </>
              )}
              {countryV.country === 'OTHER' && (
                <>
                  <label className="ob-sublabel" htmlFor="ob-cname">Which country?</label>
                  <div className="ob-field">
                    <input id="ob-cname" className="ob-input" value={countryV.countryName || ''} placeholder="e.g. Kenya"
                      onChange={e => setCountryV(v => ({ ...v, countryName: e.target.value }))} data-autofocus />
                  </div>
                  <div className="ob-note">We don't hold local rates for your country yet. Prices will be UK benchmarks in £ until we do, and every figure says so.</div>
                </>
              )}
            </>
          ),
        };
      }
      case 'trade':
        return {
          title: "What's your trade?",
          desc: 'Type it the way you’d say it. “Sparky” finds Electrician.',
          okLabel: 'OK',
          body: (
            <>
              <div className="ob-field">
                <input
                  className="ob-input" type="text" value={tradeQuery} autoComplete="off" autoCapitalize="words"
                  placeholder="e.g. roofer, plasterer, builder…" aria-label="Your trade" data-autofocus
                  onChange={e => { setTradeQuery(e.target.value); if (trade) setTrade(''); setErr(''); }}
                  onKeyDown={e => {
                    if (e.key !== 'Enter') return;
                    e.preventDefault();
                    if (trade) { ok(); return; }
                    if (tradeSuggestions[0]) pickTrade(tradeSuggestions[0]);
                    else if (customTrade) pickTrade(tradeQuery.trim());
                    else ok();
                  }}
                />
              </div>
              {trade ? (
                <div className="ob-chosen"><CheckIcon size={16} /> {trade}
                  <button type="button" onClick={() => { setTrade(''); setTradeQuery(''); }}>change</button>
                </div>
              ) : (tradeSuggestions.length > 0 || customTrade) && (
                <div className="ob-sugs">
                  {tradeSuggestions.map((name, i) => (
                    <button key={name} type="button" className={'ob-sug' + (i === 0 ? ' ob-sug--top' : '')} onClick={() => pickTrade(name)}>
                      {name}{i === 0 && <span className="ob-sug__go">Enter ↵</span>}
                    </button>
                  ))}
                  {customTrade && (
                    <button type="button" className="ob-sug ob-sug--custom" onClick={() => pickTrade(tradeQuery.trim())}>
                      Use “{tradeQuery.trim()}”
                    </button>
                  )}
                </div>
              )}
            </>
          ),
        };
      case 'company':
        return {
          title: "What's your company called?",
          desc: 'It goes at the top of every quote. Leave it blank if you trade under your own name.',
          okLabel: companyName.trim() ? 'OK' : 'Skip',
          body: (
            <div className="ob-field">
              <input className="ob-input" type="text" value={companyName} autoCapitalize="words" aria-label="Company name"
                placeholder="e.g. Bloggs Electrical Ltd" onChange={e => setCompanyName(e.target.value)} data-autofocus />
            </div>
          ),
        };
      case 'logo':
        return {
          title: 'Got a logo?',
          desc: 'It goes on your quotes and documents. A PNG or JPG is perfect.',
          okLabel: logoUploaded ? 'OK' : 'Skip',
          body: (
            <label className={'ob-drop' + (logoUploaded ? ' ob-drop--done' : '')}>
              <span className="ob-drop__ic">
                {logoPreview ? <img src={logoPreview} alt="" /> : logoUploaded ? <CheckIcon size={24} /> : <UploadIcon size={24} />}
              </span>
              <span>
                {uploading ? 'Uploading…' : logoUploaded ? 'Logo added' : 'Upload your logo'}
                <span className="ob-drop__sub">{logoUploaded ? 'Tap to change it' : 'PNG or JPG, from your phone or computer'}</span>
              </span>
              <input type="file" accept="image/*" style={{ display: 'none' }}
                onChange={e => { const f = e.target.files && e.target.files[0]; if (f) uploadLogo(f); e.target.value = ''; }} />
            </label>
          ),
        };
      case 'wait':
        return {
          title: questionsErr ? "We couldn't load your questions." : `Getting your ${tradeLower} questions ready…`,
          okLabel: false,
          body: questionsErr
            ? <div className="ob-actions"><button type="button" className="ob-ok" onClick={() => { setQuestionsErr(false); setQuestionsTry(n => n + 1); }}>Try again</button></div>
            : <div className="ob-note">One moment.</div>,
        };
      case 'pricing':
        return {
          title: 'Now, how you price.',
          say: 'Your day rate, your markups and your terms.',
          desc: 'Every percentage is optional. Leave one blank and nothing is added for it.',
          okLabel: 'Carry on',
        };
      case 'rates':
        return {
          title: 'Last big one: your rate sheet.',
          say: `The jobs a ${tradeLower} prices every week. Put in what you know and every estimate uses your figure.`,
          desc: "Leave anything blank and we price it with the standard rates for your country. The grey figures are typical rates, not yours.",
          okLabel: 'Fill it in',
          extra: <button type="button" className="ob-link" onClick={() => { tapLight(); setDir('fwd'); setErr(''); setAt('notes'); }}>Skip the rate sheet</button>,
        };
      case 'group': {
        const g = s.g;
        const filled = g.items.filter(it => filledNum(itemRates[it.key])).length;
        const rateIns = [];
        return {
          title: g.title,
          desc: g.desc,
          okLabel: filled > 0 ? 'OK' : 'Skip',
          body: (
            <>
              <div className="ob-rates">
                {g.items.map((item, i) => {
                  const pct = item.unit === '%';
                  return (
                    <div key={item.key} className="ob-rate">
                      <div className="ob-rate__what">
                        <div className="ob-rate__label">{item.label}</div>
                        <div className="ob-rate__unit">{pct ? 'percent' : item.unit}{item.desc ? ' · ' + item.desc : ''}</div>
                      </div>
                      <label className="ob-rate__in">
                        {!pct && <span>{sym}</span>}
                        <input
                          ref={el => { rateIns[i] = el; }}
                          type="number" inputMode="decimal" min="0" step={pct ? 1 : 5}
                          value={itemRates[item.key] ?? ''} placeholder={String(item.typical ?? '')}
                          aria-label={item.label}
                          {...(i === 0 ? { 'data-autofocus': true } : {})}
                          onChange={e => { const v = e.target.value; setItemRates(r => ({ ...r, [item.key]: v })); }}
                          onKeyDown={e => {
                            // Enter walks down the sheet; from the last row it's OK.
                            if (e.key !== 'Enter' || !rateIns[i + 1]) return;
                            e.preventDefault();
                            rateIns[i + 1].focus();
                          }}
                        />
                        {pct && <span>%</span>}
                      </label>
                    </div>
                  );
                })}
              </div>
              <div className="ob-count"><b>{filled}</b> of {g.items.length} filled · all optional</div>
            </>
          ),
        };
      }
      case 'notes':
        return {
          title: 'Anything else we should know?',
          desc: "How you like to quote, what you never take on, what your rates include. It goes to our team and into your AI's memory.",
          okLabel: 'Finish',
          hint: <>press <kbd>Ctrl</kbd> + <kbd>Enter</kbd></>,
          body: (
            <textarea
              className="ob-textarea" value={notes} rows={6} data-autofocus aria-label="Anything else"
              onChange={e => setNotes(e.target.value)}
              placeholder="e.g. We never do commercial work. Always add a skip on full renovations. My m² rates include materials but not scaffold."
            />
          ),
        };
      case 'q':
      default: {
        const q = s.q;
        let body;
        if (q.type === 'pills') {
          body = optionsList(q.options.map(o => ({ value: o, label: o })), {
            isOn: v => qualifying[q.id] === v, onPick: v => chooseSingle(q, v), idPrefix: q.id + ':', many: q.options.length > 5,
          });
        } else if (q.type === 'pills-multi') {
          body = (
            <>
              <p className="ob-multi-hint">Choose as many as you like.</p>
              {optionsList(q.options.map(o => ({ value: o, label: o })), {
                isOn: v => (qualifying[q.id] || []).includes(v), onPick: v => toggleMulti(q, v), idPrefix: q.id + ':', many: q.options.length > 5,
              })}
            </>
          );
        } else if (q.type === 'number') {
          body = bigNumber({ value: qualifying[q.id], onChange: v => setAnswer(q.id, v), unit: q.unit, placeholder: q.placeholder });
        } else {
          body = (
            <div className="ob-field">
              <input className="ob-input" type="text" value={qualifying[q.id] || ''} placeholder={q.placeholder || ''}
                aria-label={q.label} onChange={e => setAnswer(q.id, e.target.value)} data-autofocus />
            </div>
          );
        }
        return { title: q.label, desc: q.desc, okLabel: answered(q) ? 'OK' : 'Skip', body };
      }
    }
  }

  // ── Render ───────────────────────────────────────────────────────────
  if (loading) {
    return <div className="ob" role="dialog" aria-modal="true" aria-label="Set up AI QS"><div className="ob__bg" /></div>;
  }

  const total = ready ? screens.length : screens.length + 24; // a fair guess until the questions arrive
  const progress = final ? 1 : Math.min(1, idx / Math.max(1, total - 1));

  const titleDone = (sid, hasSay) => () => setTyped(t => ({ id: sid, step: Math.max(t.id === sid ? t.step : 0, hasSay ? 1 : 2) }));
  const sayDone = (sid) => () => setTyped({ id: sid, step: 2 });

  let screen;
  if (final === 'saving') {
    screen = (
      <section key="saving" className="ob-screen ob-screen--fwd ob-center" aria-live="polite">
        <svg className="ob-ring" viewBox="0 0 92 92" aria-hidden="true">
          <circle className="ob-ring__track" cx="46" cy="46" r="40" />
          <circle className="ob-ring__spin" cx="46" cy="46" r="40" />
        </svg>
        <TypeLine as="h1" className="ob-title" text="Tuning AI QS to how you work…" />
      </section>
    );
  } else if (final === 'done') {
    const filledTotal = Object.values(itemRates).filter(filledNum).length;
    const carryOn = peekNext();
    const doneStep = typed.id === 'done' ? typed.step : 0;
    screen = (
      <section key="done" className="ob-screen ob-screen--fwd ob-center">
        <svg className="ob-ring" viewBox="0 0 92 92" aria-hidden="true">
          <circle className="ob-ring__track" cx="46" cy="46" r="40" />
          <circle className="ob-ring__fill" cx="46" cy="46" r="40" />
          <path className="ob-ring__tick" d="M30 47l11 11 21-23" />
        </svg>
        <div onClick={() => setHurried('done')}>
          <TypeLine as="h1" className="ob-title" text={firstName ? `All set, ${firstName}.` : 'All set.'} delay={700}
            instant={hurried === 'done'} onDone={titleDone('done', true)} />
          <TypeLine as="p" className="ob-say" text="Every estimate now starts from your rates and the way you work."
            instant={hurried === 'done'} paused={doneStep < 1} delay={250} onDone={sayDone('done')} />
        </div>
        <div className={'ob-reveal' + (doneStep >= 2 ? ' is-in' : '')}>
          <p className="ob-desc">
            Your answers are in AI Memory, and your day rate{filledTotal > 0 ? ` and the ${filledTotal} rate${filledTotal === 1 ? '' : 's'} you filled in` : ''} {filledTotal > 0 ? 'are' : 'is'} in My Rates. Change them any time.
          </p>
          <div className="ob-next">
            <div className="ob-next__title">What's next</div>
            {user?.maxEnabled ? (
              <button type="button" className="ob-next__card" onClick={() => navigate('/jobs/new')}>
                <span className="ob-next__ic"><LayersIcon size={20} /></span>
                <span><span className="ob-next__t">Price your first job</span><span className="ob-next__s">Say what needs done, measure the rooms, get the price</span></span>
                <ChevronRightIcon size={18} />
              </button>
            ) : (
              <button type="button" className="ob-next__card" onClick={() => navigate('/submit-drawings')}>
                <span className="ob-next__ic"><LayersIcon size={20} /></span>
                <span><span className="ob-next__t">Send your first drawings</span><span className="ob-next__s">Upload plans and get a full bill of quantities</span></span>
                <ChevronRightIcon size={18} />
              </button>
            )}
            <button type="button" className="ob-next__card" onClick={() => navigate('/my-rates')}>
              <span className="ob-next__ic"><FileTextIcon size={20} /></span>
              <span><span className="ob-next__t">Check your rates</span><span className="ob-next__s">Add more jobs, or import a price list</span></span>
              <ChevronRightIcon size={18} />
            </button>
            <button type="button" className="ob-next__card" onClick={() => navigate('/branding')}>
              <span className="ob-next__ic"><BuildingIcon size={20} /></span>
              <span><span className="ob-next__t">Your business details</span><span className="ob-next__s">Logo, address and what goes on your quotes</span></span>
              <ChevronRightIcon size={18} />
            </button>
          </div>
          <div className="ob-actions">
            <button type="button" className="ob-ok" onClick={() => { tapLight(); navigate(takeNext('/dashboard')); }}>
              {carryOn ? 'Carry on' : 'Go to dashboard'} <ChevronRightIcon size={18} />
            </button>
          </div>
        </div>
      </section>
    );
  } else {
    const d = describe(cur);
    const instant = seen.current.has(cur.id) || hurried === cur.id;
    screen = (
      <section key={cur.id} className={'ob-screen ob-screen--' + dir}>
        {cur.n && <div className="ob-kicker"><span className="ob-kicker__n">{cur.n}</span> of {cur.of}</div>}
        {/* Tap the question to see it whole straight away. */}
        <div onClick={() => { if (!shown) setHurried(cur.id); }}>
          <TypeLine as="h1" className="ob-title" text={d.title} instant={instant} speed={cur.kind === 'q' || cur.kind === 'group' ? 20 : 26}
            onDone={titleDone(cur.id, !!d.say)} />
          {d.say && <TypeLine as="p" className="ob-say" text={d.say} instant={instant} paused={step < 1} delay={260} speed={20} onDone={sayDone(cur.id)} />}
        </div>
        <div className={'ob-reveal' + (shown ? ' is-in' : '')} aria-hidden={!shown}>
          {d.desc && <p className="ob-desc">{d.desc}</p>}
          {d.body && <div className="ob-body">{d.body}</div>}
          {err && <div className="ob-err" role="alert">{err}</div>}
          {d.okLabel !== false && (
            <div className="ob-actions">
              <button type="button" className={'ob-ok' + (d.okLabel === 'Skip' ? ' ob-ok--quiet' : '')} onClick={ok} disabled={busy || uploading}>
                {busy ? 'Saving…' : d.okLabel}{!busy && d.okLabel !== 'Skip' && <CheckIcon size={18} />}
              </button>
              {d.extra}
              <span className="ob-hint">{d.hint || <>press <kbd>Enter ↵</kbd></>}</span>
            </div>
          )}
        </div>
      </section>
    );
  }

  return (
    <div className="ob" role="dialog" aria-modal="true" aria-label="Set up AI QS">
      <div className="ob__bg" />
      <header className="ob__top">
        <div className="ob__bar"><div className="ob__fill" style={{ width: (progress * 100).toFixed(1) + '%' }} /></div>
        <div className="ob__nav">
          <button type="button" className={'ob__navbtn' + (final || idx === 0 ? ' ob__navbtn--hidden' : '')}
            onClick={() => { tapLight(); goFrom(cur.id, -1); }} disabled={busy} aria-label="Back">
            <ArrowLeftIcon size={16} /> Back
          </button>
          <div className="ob__where">{final ? 'Done' : cur.where}</div>
          <button type="button" className={'ob__navbtn' + (final ? ' ob__navbtn--hidden' : '')} onClick={skip} disabled={busy}>
            Skip for now
          </button>
        </div>
      </header>
      <main className="ob__stage" ref={stageRef}>{screen}</main>
    </div>
  );
}
