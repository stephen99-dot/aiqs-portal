import React, { useState, useEffect, useRef } from 'react';
import { apiFetch } from '../utils/api';
import { Input, Select, Button } from '../ui';
import { SearchIcon, MapPinIcon, CheckCircleIcon } from './Icons';
import '../styles/addressFinder.css';

// ═══ Find an address from a postcode ════════════════════════════════════════
// Sits under an address box. As soon as a full postcode is in that box it is
// looked up on its own — no button to press:
//
//   • with a house list (IDEAL_POSTCODES_API_KEY on the server): if the house
//     number they typed matches one address it is filled in for them
//     ("270A, G31 2UL" → "270A Cumbernauld Road, Glasgow, G31 2UL"),
//     otherwise they pick it from the list;
//   • without one: the postcode is still checked and the town is offered to
//     finish the address with.
//
// The postcode box and Find button stay for anyone who'd rather type the
// postcode on its own. onPick(address) gets one line ready for the form.
//
//   <AddressFinder value={client.address} onPick={(a) => setC({ address: a })} />

const POSTCODE = /\b([A-Z]{1,2}\d[A-Z\d]?)\s*(\d[A-Z]{2})\b/i;
const postcodeIn = (text) => {
  const m = String(text || '').match(POSTCODE);
  return m ? (m[1] + ' ' + m[2]).toUpperCase() : '';
};
const squash = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

// The house number or name they typed before the postcode ("270A", "Flat 2").
function houseIn(text) {
  const before = String(text || '').replace(POSTCODE, '').replace(/[\s,]+$/, '').trim();
  const m = before.match(/^((?:flat|unit|apartment)\s+[^\s,]+|[^\s,]+)/i);
  return m ? m[1] : '';
}

// The one address that starts with that house number, if exactly one does.
function onlyMatch(text, addresses) {
  const house = houseIn(text).toLowerCase();
  if (!house) return null;
  const hits = addresses.filter((a) => {
    const t = String(a.address || '').toLowerCase();
    return t.startsWith(house + ' ') || t.startsWith(house + ',');
  });
  return hits.length === 1 ? hits[0] : null;
}

export default function AddressFinder({ value = '', onPick, disabled = false, label = 'Find the address', className = '' }) {
  const [pc, setPc] = useState(() => postcodeIn(value));
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [filled, setFilled] = useState(false);
  const looked = useRef(postcodeIn(value)); // the postcode already in the box when it opened isn't looked up again
  const latest = useRef(value);
  latest.current = value;
  const pickRef = useRef(onPick);
  pickRef.current = onPick;

  const find = async (raw, auto) => {
    const q = String(raw || '').trim();
    if (!q) return;
    setBusy(true);
    setError('');
    setFilled(false);
    if (!auto) setResult(null);
    try {
      const r = await apiFetch('/address/lookup?postcode=' + encodeURIComponent(q));
      if (!r.found) { setResult(null); setError('We could not find ' + r.postcode + '. Check it, or type the address.'); return; }
      setPc(r.postcode);
      setResult(r);
      // Typed the house number and the postcode? Fill in the rest.
      if (auto && r.addresses.length) {
        const hit = onlyMatch(latest.current, r.addresses);
        if (hit && squash(hit.address) !== squash(latest.current)) { pickRef.current(hit.address); setFilled(true); }
      }
    } catch (e) {
      setResult(null);
      setError(e.message || 'Could not look up that postcode.');
    } finally {
      setBusy(false);
    }
  };

  // A full postcode appears in the address box: look it up.
  const typedPc = postcodeIn(value);
  useEffect(() => {
    if (disabled || !typedPc || typedPc === looked.current) return undefined;
    const t = setTimeout(() => { looked.current = typedPc; setPc(typedPc); find(typedPc, true); }, 650);
    return () => clearTimeout(t);
  }, [typedPc, disabled]); // find reads the latest value through refs

  const pick = (address) => {
    if (!address) return;
    looked.current = postcodeIn(address) || looked.current;
    onPick(address);
    setFilled(true);
  };

  // No house list: finish what they typed with the town and postcode.
  const finish = () => {
    const tail = [result.town, result.postcode].filter(Boolean).join(', ');
    const typed = String(value || '').replace(POSTCODE, '').replace(/[\s,]+$/, '').trim();
    pick(typed ? typed + ', ' + tail : tail);
  };

  // What to show under the box, worked out from what's in it now.
  const current = result && (!typedPc || typedPc === result.postcode);
  const exact = current && result.addresses.length ? result.addresses.find((a) => squash(a.address) === squash(value)) : null;
  const hasTown = current && result.town && String(value || '').toLowerCase().includes(result.town.toLowerCase());
  const place = current ? [result.town, result.country].filter(Boolean).join(', ') : '';

  return (
    <div className={('af ' + className).trim()}>
      <div className="af__row">
        <Input
          className="af__pc"
          value={pc}
          onChange={(e) => setPc(e.target.value.toUpperCase())}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); if (!busy) find(pc, false); } }}
          placeholder="Postcode"
          aria-label={label + ': postcode'}
          autoComplete="postal-code"
          disabled={disabled}
        />
        <Button variant="secondary" size="sm" onClick={() => find(pc, false)} disabled={disabled || busy || !pc.trim()}>
          <SearchIcon size={13} color="currentColor" /> {busy ? 'Finding…' : label}
        </Button>
      </div>
      {error && <div className="af__msg af__msg--err">{error}</div>}
      {current && exact && (
        <div className="af__msg af__msg--ok"><CheckCircleIcon size={13} color="currentColor" /> <span>{filled ? 'Filled in from ' + result.postcode : 'Address found at ' + result.postcode}{place ? ' — ' + place : ''}</span></div>
      )}
      {current && !exact && result.addresses.length > 0 && (
        <Select className="af__list" value="" onChange={(e) => pick((result.addresses.find((a) => a.id === e.target.value) || {}).address)} aria-label="Choose the address" disabled={disabled}>
          <option value="">Choose the address — {result.addresses.length} at {result.postcode}</option>
          {result.addresses.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
        </Select>
      )}
      {current && result.addresses.length === 0 && (hasTown ? (
        <div className="af__msg af__msg--ok"><CheckCircleIcon size={13} color="currentColor" /> <span>{result.postcode} checked — {place}</span></div>
      ) : (
        <div className="af__msg">
          <MapPinIcon size={13} color="currentColor" />
          <span>{result.postcode} is in {place}. Type the house number and street, then</span>
          <button type="button" className="ui-linkbtn" onClick={finish} disabled={disabled}>add {[result.town, result.postcode].filter(Boolean).join(', ')}</button>
        </div>
      ))}
    </div>
  );
}
