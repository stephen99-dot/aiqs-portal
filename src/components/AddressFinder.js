import React, { useState } from 'react';
import { apiFetch } from '../utils/api';
import { Input, Select, Button } from '../ui';
import { SearchIcon, MapPinIcon } from './Icons';
import '../styles/addressFinder.css';

// ═══ Find an address from a postcode ════════════════════════════════════════
// Type the postcode, press Find, pick the house — onPick(address) gets one
// line ready for the form ("270A Cumbernauld Road, Glasgow, G31 2UL"). When
// the portal has no house list (no Ideal Postcodes key) the postcode is still
// checked and the town and postcode are offered to finish the address with.
//
//   <AddressFinder value={client.address} onPick={(a) => setC({ address: a })} />

const POSTCODE = /\b([A-Z]{1,2}\d[A-Z\d]?)\s*(\d[A-Z]{2})\b/i;
const postcodeIn = (text) => {
  const m = String(text || '').match(POSTCODE);
  return m ? (m[1] + ' ' + m[2]).toUpperCase() : '';
};

export default function AddressFinder({ value = '', onPick, disabled = false, label = 'Find the address', className = '' }) {
  const [pc, setPc] = useState(() => postcodeIn(value));
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const find = async () => {
    const q = pc.trim();
    if (!q || busy) return;
    setBusy(true);
    setError('');
    setResult(null);
    try {
      const r = await apiFetch('/address/lookup?postcode=' + encodeURIComponent(q));
      if (!r.found) setError('We could not find ' + r.postcode + '. Check it, or type the address.');
      else {
        setPc(r.postcode);
        setResult(r);
      }
    } catch (e) {
      setError(e.message || 'Could not look up that postcode.');
    } finally {
      setBusy(false);
    }
  };

  const pick = (address) => {
    if (!address) return;
    onPick(address);
    setResult(null);
  };

  // No house list: finish what they typed with the town and postcode.
  const finish = () => {
    const tail = [result.town, result.postcode].filter(Boolean).join(', ');
    const typed = String(value || '').replace(POSTCODE, '').replace(/[\s,]+$/, '').trim();
    pick(typed ? typed + ', ' + tail : tail);
  };

  return (
    <div className={('af ' + className).trim()}>
      <div className="af__row">
        <Input
          className="af__pc"
          value={pc}
          onChange={(e) => setPc(e.target.value.toUpperCase())}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); find(); } }}
          placeholder="Postcode"
          aria-label={label + ': postcode'}
          autoComplete="postal-code"
          disabled={disabled}
        />
        <Button variant="secondary" size="sm" onClick={find} disabled={disabled || busy || !pc.trim()}>
          <SearchIcon size={13} color="currentColor" /> {busy ? 'Finding…' : label}
        </Button>
      </div>
      {error && <div className="af__msg af__msg--err">{error}</div>}
      {result && result.addresses.length > 0 && (
        <Select className="af__list" value="" onChange={(e) => pick((result.addresses.find((a) => a.id === e.target.value) || {}).address)} aria-label="Choose the address" disabled={disabled}>
          <option value="">Choose the address — {result.addresses.length} at {result.postcode}</option>
          {result.addresses.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
        </Select>
      )}
      {result && result.addresses.length === 0 && (
        <div className="af__msg">
          <MapPinIcon size={13} color="currentColor" />
          <span>{result.postcode} is in {[result.town, result.country].filter(Boolean).join(', ')}. Type the house number and street, then</span>
          <button type="button" className="ui-linkbtn" onClick={finish} disabled={disabled}>add {[result.town, result.postcode].filter(Boolean).join(', ')}</button>
        </div>
      )}
    </div>
  );
}
