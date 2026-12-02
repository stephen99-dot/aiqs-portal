import React, { useState, useEffect, useCallback, useRef } from 'react';
import { Users, UserPlus, Trash2, Shield, Search, X, Upload, Download, Pause, Play, CreditCard, ChevronDown, Link2, Activity, Save, Key, RefreshCw, MessageSquare, Send, Copy, Check, Zap, Mail } from 'lucide-react';
import { useSearchParams } from 'react-router-dom';
import { KeyIcon } from '../components/Icons';
import { useAuth } from '../context/AuthContext';
import { resolveUrl, portalOrigin } from '../utils/api';
import downloadFile from '../utils/downloadFile';

function getToken() { return localStorage.getItem('aiqs_token'); }
// Page-local fetch wrapper (predates utils/api). URLs resolve through the
// shared helper so they work inside the iOS app as well as on the website.
function apiFetch(endpoint, options = {}) {
  const token = getToken();
  const h = { 'Authorization': 'Bearer ' + token, ...options.headers };
  if (!(options.body instanceof FormData)) h['Content-Type'] = 'application/json';
  return fetch(resolveUrl('/api' + endpoint), { ...options, headers: h })
    .then(async (res) => { const data = await res.json(); if (!res.ok) throw new Error(data.error || 'Request failed'); return data; });
}

function AddUserModal({ isOpen, onClose, onUserAdded, isDark }) {
  const [form, setForm] = useState({ email: '', fullName: '', company: '', phone: '', role: 'client' });
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState('');
  if (!isOpen) return null;
  const handleSubmit = async (e) => {
    e.preventDefault(); setError(''); setResult(''); setLoading(true);
    try {
      const data = await apiFetch('/admin/users', { method: 'POST', body: JSON.stringify({ ...form, sendInvite: true }) });
      onUserAdded(data.user || data);
      if (data.emailSent) setResult('Invite emailed to ' + form.email);
      else if (data.magicUrl) { await navigator.clipboard.writeText(data.magicUrl).catch(()=>{}); setResult('User created — invite link copied to clipboard'); }
      setForm({ email:'',fullName:'',company:'',phone:'',role:'client' });
      setTimeout(() => { setResult(''); onClose(); }, 2000);
    }
    catch (err) { setError(err.message); } finally { setLoading(false); }
  };
  const inp = { width:'100%',padding:'10px 14px',borderRadius:8,border:'1px solid '+(isDark?'#1C2A44':'#E2E8F0'),background:isDark?'#0D1320':'#F8FAFC',color:isDark?'#E8EDF5':'#0F172A',fontSize:14,outline:'none',boxSizing:'border-box' };
  const lbl = { display:'block',fontSize:11,fontWeight:600,color:isDark?'#94A3B8':'#64748B',marginBottom:5,textTransform:'uppercase',letterSpacing:'0.05em' };
  return (
    <div className="modal-overlay" style={{background:'rgba(0,0,0,0.6)'}}>
      <div className="modal-card" style={{background:isDark?'#131B2E':'#FFF',padding:28,border:'1px solid '+(isDark?'#1C2A44':'#E2E8F0')}}>
        <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',marginBottom:20}}>
          <h2 style={{margin:0,fontSize:18,fontWeight:700,color:isDark?'#E8EDF5':'#0F172A'}}><UserPlus size={20} style={{color:'#2563EB',verticalAlign:'middle',marginRight:8}} />Add User</h2>
          <button onClick={onClose} style={{background:'none',border:'none',cursor:'pointer',color:isDark?'#5A6E87':'#94A3B8'}}><X size={18} /></button>
        </div>
        {error && <div style={{background:'rgba(239,68,68,0.1)',borderRadius:8,padding:'8px 12px',marginBottom:14,color:'#EF4444',fontSize:13}}>{error}</div>}
        {result && <div style={{background:'rgba(16,185,129,0.1)',borderRadius:8,padding:'8px 12px',marginBottom:14,color:'#10B981',fontSize:13}}>{result}</div>}
        <form onSubmit={handleSubmit} style={{display:'flex',flexDirection:'column',gap:12}}>
          {[{k:'fullName',l:'Full Name',r:true,p:'Paul Richards'},{k:'email',l:'Email',r:true,t:'email',p:'paul@company.com'},{k:'company',l:'Company',p:'Penn Contracting'},{k:'phone',l:'Phone',p:'+44 7xxx xxx xxx'}].map(({k,l,r,t,p}) => (
            <div key={k}><label style={lbl}>{l}{r&&<span style={{color:'#EF4444'}}> *</span>}</label><input type={t||'text'} value={form[k]} onChange={e=>setForm(f=>({...f,[k]:e.target.value}))} required={r} placeholder={p} style={inp} /></div>
          ))}
          {/* Account type. The API has always accepted a role here; there was
              simply no way to set one, so staff had to be promoted by editing
              the database. Admin is all-or-nothing, hence the warning. */}
          <div>
            <label style={lbl}>Account Type</label>
            <select value={form.role} onChange={e=>setForm(f=>({...f,role:e.target.value}))} style={inp}>
              <option value="client">Client — submits jobs, sees their own projects</option>
              <option value="admin">Admin — full access, including the job queue</option>
            </select>
            {form.role === 'admin' && (
              <div style={{marginTop:8,padding:'9px 12px',borderRadius:8,background:'rgba(245,158,11,0.1)',border:'1px solid rgba(245,158,11,0.25)',color:'#F59E0B',fontSize:11.5,lineHeight:1.5}}>
                Admins can see every customer, change plans and credits, reset passwords,
                delete accounts and generate a login link for anyone. Only for people you
                trust with the whole business.
              </div>
            )}
          </div>
          <div style={{display:'flex',gap:10,marginTop:6}}>
            <button type="button" onClick={onClose} style={{flex:1,padding:11,borderRadius:10,border:'1px solid '+(isDark?'#1C2A44':'#E2E8F0'),background:'transparent',color:isDark?'#94A3B8':'#64748B',fontSize:13,fontWeight:600,cursor:'pointer'}}>Cancel</button>
            <button type="submit" disabled={loading} style={{flex:1,padding:11,borderRadius:10,border:'none',background:'#2563EB',color:'#FFF',fontSize:13,fontWeight:600,cursor:'pointer',opacity:loading?0.7:1}}>{loading?'Creating & Sending Invite...':'Create & Send Invite'}</button>
          </div>
        </form>
      </div>
    </div>
  );
}

function ResetPasswordModal({ user, isDark, onClose, onSuccess }) {
  const [password, setPassword] = useState('Welcome123!');
  const [saving, setSaving] = useState(false);
  const border = isDark ? '#1C2A44' : '#E2E8F0';
  const text = isDark ? '#E8EDF5' : '#0F172A';
  const muted = isDark ? '#5A6E87' : '#94A3B8';
  const handleReset = async () => {
    if (!password || password.length < 6) { alert('Password must be at least 6 characters'); return; }
    setSaving(true);
    try {
      await apiFetch('/admin/users/' + user.id + '/password', { method: 'PUT', body: JSON.stringify({ password }) });
      onSuccess('Password reset for ' + (user.full_name || user.email));
      onClose();
    } catch (err) { alert('Failed: ' + err.message); } finally { setSaving(false); }
  };
  return (
    <div className="modal-overlay" style={{background:'rgba(0,0,0,0.6)'}}>
      <div className="modal-card" style={{background:isDark?'#131B2E':'#FFF',padding:28,maxWidth:400,border:'1px solid '+border}}>
        <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',marginBottom:16}}>
          <h3 style={{margin:0,fontSize:16,fontWeight:700,color:text}}><KeyIcon size={16} style={{ verticalAlign: 'middle' }} /> Reset Password</h3>
          <button onClick={onClose} style={{background:'none',border:'none',cursor:'pointer',color:muted}}><X size={16} /></button>
        </div>
        <p style={{fontSize:13,color:muted,margin:'0 0 16px',lineHeight:1.5}}>
          Setting a new password for <strong style={{color:text}}>{user.full_name || user.email}</strong>. They will be prompted to choose a new one on next login.
        </p>
        <div style={{marginBottom:16}}>
          <label style={{display:'block',fontSize:11,fontWeight:600,color:muted,marginBottom:5,textTransform:'uppercase',letterSpacing:'0.05em'}}>New Password</label>
          <input type="text" value={password} onChange={e=>setPassword(e.target.value)} autoFocus
            style={{width:'100%',padding:'10px 14px',borderRadius:8,border:'1px solid '+border,background:isDark?'#0D1320':'#F8FAFC',color:text,fontSize:14,outline:'none',boxSizing:'border-box'}} />
        </div>
        <div style={{display:'flex',gap:10}}>
          <button onClick={handleReset} disabled={saving} style={{flex:1,padding:11,borderRadius:10,border:'none',background:'#F59E0B',color:'#0F172A',fontSize:13,fontWeight:700,cursor:'pointer',opacity:saving?0.6:1}}>
            {saving ? 'Resetting...' : 'Reset Password'}
          </button>
          <button onClick={onClose} style={{padding:'11px 18px',borderRadius:10,border:'1px solid '+border,background:'transparent',color:muted,fontSize:13,fontWeight:600,cursor:'pointer'}}>Cancel</button>
        </div>
      </div>
    </div>
  );
}

// Amend a user's login email — for fixing a typo made at signup. Everything
// else on the account (projects, credits, rates) stays put; only the sign-in
// address changes.
function ChangeEmailModal({ user, isDark, onClose, onSuccess, onUpdate }) {
  const [email, setEmail] = useState(user.email || '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const border = isDark ? '#1C2A44' : '#E2E8F0';
  const text = isDark ? '#E8EDF5' : '#0F172A';
  const muted = isDark ? '#5A6E87' : '#94A3B8';
  const handleSave = async () => {
    const next = email.trim().toLowerCase();
    if (!next || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(next)) { setError('Enter a valid email address'); return; }
    if (next === (user.email || '').toLowerCase()) { onClose(); return; }
    setSaving(true); setError('');
    try {
      const res = await apiFetch('/admin/users/' + user.id + '/email', { method: 'PUT', body: JSON.stringify({ email: next }) });
      onUpdate({ ...user, email: res.email });
      onSuccess('Email updated to ' + res.email + ' — they now sign in with the new address'
        + (res.claimedCredits > 0 ? '. ' + res.claimedCredits + ' pending BOQ credit(s) from an earlier Stripe payment were applied automatically.' : ''));
      onClose();
    } catch (err) { setError(err.message || 'Failed to change email'); } finally { setSaving(false); }
  };
  return (
    <div className="modal-overlay" style={{background:'rgba(0,0,0,0.6)'}}>
      <div className="modal-card" style={{background:isDark?'#131B2E':'#FFF',padding:28,maxWidth:420,border:'1px solid '+border}}>
        <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',marginBottom:16}}>
          <h3 style={{margin:0,fontSize:16,fontWeight:700,color:text}}><Mail size={16} style={{ verticalAlign: 'middle' }} /> Change Email</h3>
          <button onClick={onClose} style={{background:'none',border:'none',cursor:'pointer',color:muted}}><X size={16} /></button>
        </div>
        <p style={{fontSize:13,color:muted,margin:'0 0 16px',lineHeight:1.5}}>
          Amending the sign-in email for <strong style={{color:text}}>{user.full_name || user.email}</strong>. Their projects, credits and rates are untouched — they simply sign in with the corrected address (same password).
        </p>
        <div style={{marginBottom:16}}>
          <label style={{display:'block',fontSize:11,fontWeight:600,color:muted,marginBottom:5,textTransform:'uppercase',letterSpacing:'0.05em'}}>Current Email</label>
          <div style={{fontSize:13,color:text,marginBottom:12,wordBreak:'break-all'}}>{user.email}</div>
          <label style={{display:'block',fontSize:11,fontWeight:600,color:muted,marginBottom:5,textTransform:'uppercase',letterSpacing:'0.05em'}}>New Email</label>
          <input type="email" value={email} onChange={e=>setEmail(e.target.value)} autoFocus
            onKeyDown={e => { if (e.key === 'Enter') handleSave(); }}
            style={{width:'100%',padding:'10px 14px',borderRadius:8,border:'1px solid '+border,background:isDark?'#0D1320':'#F8FAFC',color:text,fontSize:14,outline:'none',boxSizing:'border-box'}} />
        </div>
        {error && (
          <div style={{marginBottom:14,padding:'8px 12px',borderRadius:8,background:'rgba(239,68,68,0.1)',border:'1px solid rgba(239,68,68,0.2)',color:'#EF4444',fontSize:12.5,fontWeight:500}}>{error}</div>
        )}
        <div style={{display:'flex',gap:10}}>
          <button onClick={handleSave} disabled={saving} style={{flex:1,padding:11,borderRadius:10,border:'none',background:'#2563EB',color:'#FFF',fontSize:13,fontWeight:700,cursor:'pointer',opacity:saving?0.6:1}}>
            {saving ? 'Saving...' : 'Save New Email'}
          </button>
          <button onClick={onClose} style={{padding:'11px 18px',borderRadius:10,border:'1px solid '+border,background:'transparent',color:muted,fontSize:13,fontWeight:600,cursor:'pointer'}}>Cancel</button>
        </div>
      </div>
    </div>
  );
}

// The client's rate library, viewed from the admin side. The "client added /
// updated their rates" alerts (bell + email) land here with autoOpen set:
// "Recent changes" lists exactly which rates moved — added, changed, removed —
// with the value each replaced, newest first, so one corrected rate is found
// without scrolling a 450-row library. Below it, the full library with custom
// lines and edited defaults flagged and sorted to the top. "Download .xlsx"
// saves the same spreadsheet the email attaches (clientRatesExport.js).
function ClientRatesCard({ user, isDark, cardStyle, lbl, outBtn, setErrorMsg, autoOpen }) {
  const cardRef = useRef(null);
  const [downloading, setDownloading] = useState(false);
  const [open, setOpen] = useState(false);
  const [data, setData] = useState(null);
  const [loadingRates, setLoadingRates] = useState(false);
  const [ownOnly, setOwnOnly] = useState(true);
  const [showAllRecent, setShowAllRecent] = useState(false);
  const [loadError, setLoadError] = useState('');
  const border = isDark ? '#1C2A44' : '#E2E8F0';
  const text = isDark ? '#E8EDF5' : '#0F172A';
  const muted = isDark ? '#5A6E87' : '#94A3B8';
  const headBg = isDark ? '#0D1320' : '#F1F5F9';

  const load = async () => {
    setLoadingRates(true); setLoadError('');
    try {
      const res = await apiFetch('/admin/users/' + user.id + '/rates');
      setData(res);
      // Default to "their own" when they have any; otherwise show everything.
      setOwnOnly((res.stats.custom + res.stats.edited) > 0);
    } catch (e) { setLoadError(e.message || 'Failed to load rate library'); setErrorMsg(e.message || 'Failed to load rate library'); }
    finally { setLoadingRates(false); }
  };
  const toggle = () => { const next = !open; setOpen(next); if (next && !data) load(); };

  // Arrived from a rate alert: open straight onto what changed, and bring this
  // card (not just the top of the client's panel) into view once it's filled.
  useEffect(() => {
    if (!autoOpen) return;
    setOpen(true);
    load().then(() => setTimeout(() => {
      const el = cardRef.current;
      if (el && el.scrollIntoView) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 120));
  }, [autoOpen]); // eslint-disable-line

  const download = async () => {
    setDownloading(true);
    try {
      const who = String(user.full_name || user.company || user.email || 'client').replace(/[\\/:*?"<>|]+/g, ' ').trim();
      await downloadFile('/admin/users/' + user.id + '/rates/export', 'Rates - ' + who + ' - ' + new Date().toISOString().slice(0, 10) + '.xlsx');
    } catch (e) { setErrorMsg(e.message || 'Could not download their rates'); }
    finally { setDownloading(false); }
  };

  const shown = data ? data.rates.filter(r => !ownOnly || r.is_custom || r.is_edited) : [];
  const recent = (data && data.recent) || [];
  const RECENT_PREVIEW = 8;
  const recentShown = showAllRecent ? recent : recent.slice(0, RECENT_PREVIEW);
  const recentDays = (data && data.recent_days) || 30;

  // Timestamps arrive as SQLite UTC 'YYYY-MM-DD HH:MM:SS'.
  const parseDb = (d) => new Date(String(d).replace(' ', 'T') + (String(d).endsWith('Z') ? '' : 'Z'));
  const fmtDate = (d) => { try { return parseDb(d).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }); } catch (e) { return d; } };
  const fmtFull = (d) => { try { return parseDb(d).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }); } catch (e) { return d; } };
  // "2h ago" for this week's changes, a plain date beyond that.
  const timeAgo = (d) => {
    const diff = Date.now() - parseDb(d).getTime();
    if (!Number.isFinite(diff)) return d;
    const mins = Math.floor(diff / 60000);
    if (mins < 1) return 'just now';
    if (mins < 60) return mins + 'm ago';
    const hrs = Math.floor(mins / 60);
    if (hrs < 24) return hrs + 'h ago';
    const days = Math.floor(hrs / 24);
    if (days < 7) return days + 'd ago';
    return fmtDate(d);
  };
  const isFresh = (d) => Date.now() - parseDb(d).getTime() < 7 * 86400000;
  const money = (v) => '£' + Number(v).toLocaleString('en-GB', { maximumFractionDigits: 2 });
  const KIND = {
    added: { label: 'Added', color: '#10B981' },
    updated: { label: 'Changed', color: '#F59E0B' },
    removed: { label: 'Removed', color: '#EF4444' },
  };

  return (
    <div ref={cardRef} style={{ ...cardStyle, scrollMarginTop: 16 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
        <div style={lbl}>Rate Library</div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button onClick={download} disabled={downloading} title="Their whole rate library as a spreadsheet, recent changes highlighted"
            style={{ ...outBtn, color: '#10B981', borderColor: 'rgba(16,185,129,0.3)', background: 'rgba(16,185,129,0.06)', opacity: downloading ? 0.6 : 1 }}>
            <Download size={12} /> {downloading ? 'Preparing…' : 'Download .xlsx'}
          </button>
          <button onClick={toggle} style={outBtn}>{open ? 'Hide rates' : 'View rates'}</button>
        </div>
      </div>
      {open && (
        loadingRates ? (
          <div style={{ fontSize: 12, color: muted, marginTop: 10 }}>Loading rates…</div>
        ) : !data ? (
          loadError ? <div style={{ fontSize: 12, color: '#EF4444', marginTop: 10 }}>Could not load this client's rates: {loadError}. <button type="button" onClick={load} style={{ ...outBtn, marginLeft: 8 }}>Try again</button></div> : null
        ) : (
          <div style={{ marginTop: 10 }}>
            <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', alignItems: 'center', marginBottom: 10, fontSize: 12, color: muted }}>
              <span><strong style={{ color: text }}>{data.stats.total}</strong> active</span>
              <span><strong style={{ color: '#10B981' }}>{data.stats.custom}</strong> added by client</span>
              <span><strong style={{ color: '#F59E0B' }}>{data.stats.edited}</strong> defaults edited</span>
              {data.stats.last_updated && <span title={fmtFull(data.stats.last_updated)}>last change {timeAgo(data.stats.last_updated)}</span>}
              {data.user && data.user.own_rates_added_at && <span title={fmtFull(data.user.own_rates_added_at)}>own rates since {fmtDate(data.user.own_rates_added_at)}</span>}
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer', marginLeft: 'auto' }}>
                <input type="checkbox" checked={ownOnly} onChange={e => setOwnOnly(e.target.checked)} />
                Their own rates only
              </label>
            </div>

            {/* What changed lately — the thing the alert is about */}
            <div style={{ border: '1px solid ' + border, borderRadius: 8, marginBottom: 12, overflow: 'hidden' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '7px 10px', background: headBg, fontSize: 11, fontWeight: 600, color: muted, textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                <span>Recent changes · last {recentDays} days</span>
                <span>{recent.length}{data.recent_truncated ? '+' : ''}</span>
              </div>
              {data.recent_error ? (
                <div style={{ fontSize: 12, color: '#EF4444' }}>The recent-changes list could not be built ({data.recent_error}); the library below is complete.</div>
              ) : recent.length === 0 ? (
                <div style={{ padding: '9px 10px', fontSize: 12, color: muted, fontStyle: 'italic' }}>Nothing added, changed or removed in the last {recentDays} days.</div>
              ) : recentShown.map(ch => {
                const k = KIND[ch.kind] || KIND.updated;
                const fresh = isFresh(ch.changed_at);
                return (
                  <div key={ch.id} style={{ display: 'flex', gap: 10, alignItems: 'flex-start', padding: '8px 10px', borderTop: '1px solid ' + border, fontSize: 12 }}>
                    <span style={{ flexShrink: 0, marginTop: 1, fontSize: 10.5, fontWeight: 700, color: k.color, background: k.color + '1A', padding: '2px 7px', borderRadius: 5, textTransform: 'uppercase', letterSpacing: '0.04em' }}>{k.label}</span>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ color: text, fontWeight: 600 }}>
                        {ch.display_name}
                        <span style={{ color: muted, fontWeight: 400, textTransform: 'capitalize' }}> · {ch.category}</span>
                      </div>
                      <div style={{ color: muted, marginTop: 2 }}>
                        {ch.old_value != null ? <span style={{ textDecoration: 'line-through', marginRight: 6 }}>{money(ch.old_value)}</span> : null}
                        <strong style={{ color: ch.kind === 'removed' ? muted : text, textDecoration: ch.kind === 'removed' ? 'line-through' : 'none' }}>{money(ch.value)}</strong>
                        {ch.unit ? ' ' + ch.unit : ''}
                        {ch.source ? ' · via ' + ch.source : ''}
                        {ch.client_note ? ' · ' + ch.client_note : ''}
                      </div>
                      {ch.raw_message && (
                        <div title={ch.raw_message} style={{ color: muted, fontStyle: 'italic', marginTop: 2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>“{ch.raw_message}”</div>
                      )}
                    </div>
                    <span title={fmtFull(ch.changed_at)} style={{ flexShrink: 0, color: fresh ? '#F59E0B' : muted, fontWeight: fresh ? 600 : 400, whiteSpace: 'nowrap' }}>{timeAgo(ch.changed_at)}</span>
                  </div>
                );
              })}
              {recent.length > RECENT_PREVIEW && (
                <button type="button" onClick={() => setShowAllRecent(s => !s)} style={{ width: '100%', padding: '7px 10px', background: 'transparent', border: 'none', borderTop: '1px solid ' + border, color: '#2563EB', fontSize: 11.5, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit', textAlign: 'left' }}>
                  {showAllRecent ? 'Show fewer' : 'Show all ' + recent.length + (data.recent_truncated ? '+' : '') + ' changes'}
                </button>
              )}
            </div>

            {shown.length === 0 ? (
              <div style={{ fontSize: 12, color: muted, fontStyle: 'italic' }}>
                {ownOnly ? 'No client-added or edited rates yet — everything matches the seeded defaults.' : 'No active rates.'}
              </div>
            ) : (
              <div style={{ maxHeight: 320, overflowY: 'auto', border: '1px solid ' + border, borderRadius: 8 }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                  <thead>
                    <tr style={{ position: 'sticky', top: 0, background: headBg }}>
                      {['Item', 'Category', 'Rate', 'Unit', 'Source', 'Updated'].map(h => (
                        <th key={h} style={{ textAlign: 'left', padding: '7px 10px', color: muted, fontWeight: 600, fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.04em' }}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {shown.map(r => (
                      <tr key={r.id} style={{ borderTop: '1px solid ' + border }}>
                        <td style={{ padding: '7px 10px', color: text, fontWeight: (r.is_custom || r.is_edited) ? 600 : 400 }}>{r.display_name || r.item_key}</td>
                        <td style={{ padding: '7px 10px', color: muted, textTransform: 'capitalize' }}>{r.category}</td>
                        <td style={{ padding: '7px 10px', color: text }}>
                          {money(r.value)}
                          {/* is_edited is a SQLite 0/1 — a bare `0 &&` would print a stray 0 after the value */}
                          {r.is_edited && r.default_value != null ? (
                            <span style={{ color: muted, marginLeft: 6, textDecoration: 'line-through' }}>{money(r.default_value)}</span>
                          ) : null}
                        </td>
                        <td style={{ padding: '7px 10px', color: muted }}>{r.unit}</td>
                        <td style={{ padding: '7px 10px' }}>
                          {r.is_custom ? <span style={{ color: '#10B981', fontWeight: 600 }}>Client added</span>
                            : r.is_edited ? <span style={{ color: '#F59E0B', fontWeight: 600 }}>Client edited</span>
                            : <span style={{ color: muted }}>Default</span>}
                        </td>
                        <td title={fmtFull(r.updated_at)} style={{ padding: '7px 10px', color: isFresh(r.updated_at) ? '#F59E0B' : muted, fontWeight: isFresh(r.updated_at) ? 600 : 400, whiteSpace: 'nowrap' }}>{timeAgo(r.updated_at)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )
      )}
    </div>
  );
}

// Authorized sign-in emails — colleagues/team members who can sign in with
// their OWN email (invite sets their password; Google works too) and land in
// this user's account with full access to everything in it.
// Country + onboarding: which country's currency / VAT / rate library the
// account prices in, and a reset that sends the client back through
// onboarding (their onboarding answers and any rates in another currency are
// set aside, not deleted).
function CountryOnboardingCard({ user, isDark, cardStyle, lbl, sInp, btn, outBtn, onUpdate, showSuccess, setErrorMsg }) {
  const [countries, setCountries] = useState([]);
  const [country, setCountry] = useState(user.country || '');
  const [region, setRegion] = useState(user.region || '');
  const [countryName, setCountryName] = useState(user.country_name || '');
  const [busy, setBusy] = useState('');
  const muted = isDark ? '#5A6E87' : '#94A3B8';

  useEffect(() => {
    apiFetch('/countries').then(r => setCountries(r.countries || [])).catch(() => {});
  }, []);
  useEffect(() => { setCountry(user.country || ''); setRegion(user.region || ''); setCountryName(user.country_name || ''); }, [user.id, user.country, user.region, user.country_name]);

  const selected = countries.find(c => c.code === country);
  const regions = (selected && selected.regions) || [];
  const body = () => ({ country, region: regions.length ? region : null, countryName: country === 'OTHER' ? countryName : null });

  const run = async (key, fn) => { setBusy(key); setErrorMsg(''); try { await fn(); } catch (e) { setErrorMsg(e.message || 'Action failed'); } finally { setBusy(''); } };

  const saveCountry = () => run('country', async () => {
    const res = await apiFetch('/admin/users/' + user.id + '/country', { method: 'PUT', body: JSON.stringify(body()) });
    onUpdate({ ...user, country: res.country, region: res.region, country_name: country === 'OTHER' ? countryName : null });
    showSuccess('Country set to ' + res.countryName + (res.region ? ' — ' + res.region : '') + ' (' + res.currency + ')');
  });

  const resetOnboarding = () => {
    const who = user.full_name || user.email;
    const withCountry = country && country !== (user.country || '') ? '\n\nTheir country will also be set to ' + ((selected && selected.name) || country) + '.' : '';
    if (!window.confirm('Reset onboarding for ' + who + '?\n\nThey will be taken back through onboarding next time they open the portal. Their onboarding answers, and any personal rates saved in a different currency from their account, are set aside (not deleted).' + withCountry)) return;
    run('reset', async () => {
      const res = await apiFetch('/admin/users/' + user.id + '/reset-onboarding', { method: 'POST', body: JSON.stringify(country ? body() : {}) });
      onUpdate({ ...user, country: res.country, region: res.region, onboarding_completed_at: null, onboarding_reset_at: new Date().toISOString() });
      showSuccess('Onboarding reset — ' + res.memoriesCleared + ' onboarding answers and ' + res.ratesCleared + ' rates in another currency set aside');
    });
  };

  const status = user.onboarding_reset_at && !user.onboarding_completed_at
    ? 'Reset — waiting for them to redo onboarding'
    : user.onboarding_completed_at ? 'Completed ' + new Date(String(user.onboarding_completed_at).replace(' ', 'T') + 'Z').toLocaleDateString('en-GB') : 'Not completed';

  return (
    <div style={cardStyle}>
      <div style={lbl}>Country &amp; onboarding</div>
      <div style={{ fontSize: 12, color: muted, margin: '6px 0 10px', lineHeight: 1.45 }}>
        {user.country ? ((countries.find(c => c.code === user.country) || {}).name || user.country) + (user.region ? ' — ' + user.region : '') : 'Country not set yet (priced as UK until they choose)'} · Onboarding: {status}
      </div>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
        <select value={country} onChange={e => { setCountry(e.target.value); setRegion(''); }} style={{ ...sInp, minWidth: 170 }}>
          <option value="">Choose country…</option>
          {countries.map(c => <option key={c.code} value={c.code}>{c.name}</option>)}
        </select>
        {regions.length > 0 && (
          <select value={region} onChange={e => setRegion(e.target.value)} style={{ ...sInp, minWidth: 220 }}>
            <option value="">Region…</option>
            {regions.map(r => <option key={r} value={r}>{r}</option>)}
          </select>
        )}
        {country === 'OTHER' && (
          <input value={countryName} onChange={e => setCountryName(e.target.value)} placeholder="Which country?" style={{ ...sInp, minWidth: 160 }} />
        )}
        <button onClick={saveCountry} disabled={!!busy || !country} style={btn('#2563EB')}>{busy === 'country' ? 'Saving…' : 'Save country'}</button>
        <button onClick={resetOnboarding} disabled={!!busy || user.role === 'admin'}
          style={{ ...outBtn, color: '#EF4444', borderColor: 'rgba(239,68,68,0.3)', background: 'rgba(239,68,68,0.06)' }}>
          <RefreshCw size={12} /> {busy === 'reset' ? 'Resetting…' : 'Reset onboarding'}
        </button>
      </div>
    </div>
  );
}

function AuthorizedEmailsCard({ user, isDark, cardStyle, lbl, sInp, btn, outBtn, showSuccess, setErrorMsg }) {
  const [emails, setEmails] = useState([]);
  const [loaded, setLoaded] = useState(false);
  const [newEmail, setNewEmail] = useState('');
  const [newName, setNewName] = useState('');
  const [busy, setBusy] = useState('');
  const [inviteLinks, setInviteLinks] = useState({}); // id -> url (when email isn't configured)

  const border = isDark ? '#1C2A44' : '#E2E8F0';
  const text = isDark ? '#E8EDF5' : '#0F172A';
  const muted = isDark ? '#5A6E87' : '#94A3B8';

  useEffect(() => {
    apiFetch('/admin/users/' + user.id + '/authorized-emails')
      .then(res => { setEmails(res.emails || []); setLoaded(true); })
      .catch(() => setLoaded(true));
  }, [user.id]);

  const addEmail = async () => {
    if (!newEmail.trim()) return;
    setBusy('add'); setErrorMsg('');
    try {
      const res = await apiFetch('/admin/users/' + user.id + '/authorized-emails', {
        method: 'POST', body: JSON.stringify({ email: newEmail.trim(), fullName: newName.trim() }),
      });
      setEmails(prev => [{ id: res.id, email: res.email, fullName: res.fullName, hasPassword: false, invitePending: true, inviteExpiresAt: res.inviteExpiresAt, lastLoginAt: null }, ...prev]);
      if (res.inviteUrl) {
        setInviteLinks(prev => ({ ...prev, [res.id]: res.inviteUrl }));
        showSuccess(res.email + ' authorized — email not configured, copy the invite link below');
      } else {
        showSuccess('Invite emailed to ' + res.email);
      }
      setNewEmail(''); setNewName('');
    } catch (e) { setErrorMsg(e.message || 'Failed to add email'); }
    finally { setBusy(''); }
  };

  const resendInvite = async (ae) => {
    setBusy('invite-' + ae.id); setErrorMsg('');
    try {
      const res = await apiFetch('/admin/users/' + user.id + '/authorized-emails/' + ae.id + '/invite', { method: 'POST' });
      setEmails(prev => prev.map(e => e.id === ae.id ? { ...e, invitePending: true, inviteExpiresAt: res.inviteExpiresAt } : e));
      if (res.inviteUrl) {
        setInviteLinks(prev => ({ ...prev, [ae.id]: res.inviteUrl }));
        showSuccess('Invite link generated — copy it below');
      } else {
        setInviteLinks(prev => { const n = { ...prev }; delete n[ae.id]; return n; });
        showSuccess('Invite emailed to ' + ae.email);
      }
    } catch (e) { setErrorMsg(e.message || 'Failed to send invite'); }
    finally { setBusy(''); }
  };

  const removeEmail = async (ae) => {
    if (!window.confirm('Remove ' + ae.email + '? They will no longer be able to sign in to this account.')) return;
    setBusy('remove-' + ae.id); setErrorMsg('');
    try {
      await apiFetch('/admin/users/' + user.id + '/authorized-emails/' + ae.id, { method: 'DELETE' });
      setEmails(prev => prev.filter(e => e.id !== ae.id));
      showSuccess(ae.email + ' removed');
    } catch (e) { setErrorMsg(e.message || 'Failed to remove email'); }
    finally { setBusy(''); }
  };

  const copyLink = (url) => {
    try { navigator.clipboard.writeText(url); showSuccess('Invite link copied!'); } catch (e) {}
  };

  return (
    <div style={cardStyle}>
      <div style={lbl}><Users size={11} style={{ verticalAlign: 'middle', marginRight: 4 }} />Authorized Sign-in Emails</div>
      <div style={{ fontSize: 12, color: muted, margin: '6px 0 10px', lineHeight: 1.45 }}>
        Colleagues added here sign in with their <strong>own</strong> email and password (or Google) and get full access to this account — no need to share {(user.full_name || 'the user').split(' ')[0]}'s login.
      </div>

      {/* Add form */}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'flex-end', marginBottom: 12 }}>
        <div style={{ flex: '1 1 180px' }}>
          <div style={lbl}>Email</div>
          <input type="email" value={newEmail} onChange={e => setNewEmail(e.target.value)} placeholder="colleague@company.com" style={{ ...sInp, width: '100%', boxSizing: 'border-box' }} />
        </div>
        <div style={{ flex: '1 1 140px' }}>
          <div style={lbl}>Name (optional)</div>
          <input value={newName} onChange={e => setNewName(e.target.value)} placeholder="Sam Taylor" style={{ ...sInp, width: '100%', boxSizing: 'border-box' }} />
        </div>
        <button onClick={addEmail} disabled={busy === 'add' || !newEmail.trim()} style={{ ...btn('#2563EB'), opacity: (busy === 'add' || !newEmail.trim()) ? 0.5 : 1 }}>
          <UserPlus size={12} /> {busy === 'add' ? 'Adding…' : 'Authorize & Invite'}
        </button>
      </div>

      {/* List */}
      {!loaded ? (
        <div style={{ fontSize: 12, color: muted }}>Loading…</div>
      ) : emails.length === 0 ? (
        <div style={{ fontSize: 12, color: muted, fontStyle: 'italic' }}>No authorized emails yet — only {user.email} can sign in to this account.</div>
      ) : emails.map(ae => (
        <div key={ae.id} style={{ padding: '8px 10px', borderRadius: 8, background: isDark ? '#0D1320' : '#F1F5F9', marginBottom: 6 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <div style={{ flex: 1, minWidth: 160 }}>
              <div style={{ fontSize: 12.5, fontWeight: 600, color: text }}>{ae.email}</div>
              <div style={{ fontSize: 11, color: muted }}>
                {ae.fullName ? ae.fullName + ' · ' : ''}
                {ae.hasPassword
                  ? (ae.lastLoginAt ? 'Active — last sign-in ' + new Date(ae.lastLoginAt).toLocaleDateString('en-GB') : 'Password set')
                  : ae.invitePending ? 'Invite sent — waiting for them to set a password' : 'No password yet'}
                {!ae.hasPassword ? ' (Google sign-in works immediately)' : ''}
              </div>
            </div>
            <button onClick={() => resendInvite(ae)} disabled={!!busy} style={{ ...outBtn, padding: '5px 10px', fontSize: 11 }}>
              <Send size={11} /> {busy === 'invite-' + ae.id ? 'Sending…' : ae.invitePending ? 'Resend invite' : 'Send invite'}
            </button>
            <button onClick={() => removeEmail(ae)} disabled={!!busy}
              style={{ ...outBtn, padding: '5px 10px', fontSize: 11, color: '#EF4444', borderColor: 'rgba(239,68,68,0.3)' }}>
              <Trash2 size={11} /> Remove
            </button>
          </div>
          {inviteLinks[ae.id] && (
            <div onClick={() => copyLink(inviteLinks[ae.id])}
              style={{ marginTop: 6, padding: 8, borderRadius: 6, background: isDark ? '#131B2E' : '#FFF', fontSize: 11, wordBreak: 'break-all', color: '#2563EB', cursor: 'pointer', border: '1px solid ' + border }}>
              {inviteLinks[ae.id]}<br /><span style={{ color: muted }}>Click to copy and send it to them yourself</span>
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

function UserActionPanel({ user, isDark, onUpdate, onClose, openRates }) {
  const { user: me } = useAuth();
  const [loading, setLoading] = useState('');
  const [plan, setPlan] = useState(user.plan || 'starter');
  const [msgCredits, setMsgCredits] = useState(user.message_credits || 0);
  const [msgAllowance, setMsgAllowance] = useState(user.monthly_quota || user.quota || 0);
  const [docAllowance, setDocAllowance] = useState(user.monthly_boq_quota || user.boq_quota || 0);
  const [freeCredits, setFreeCredits] = useState(user.free_credits || 0);
  const [bonusDocs, setBonusDocs] = useState(user.bonus_docs || 0);
  const [suspendReason, setSuspendReason] = useState(user.suspended_reason || '');
  const [magicLink, setMagicLink] = useState('');
  const [showResetModal, setShowResetModal] = useState(false);
  const [showEmailModal, setShowEmailModal] = useState(false);
  const [successMsg, setSuccessMsg] = useState('');
  const [importResult, setImportResult] = useState(null);
  const [userMsg, setUserMsg] = useState('');
  const [userMsgs, setUserMsgs] = useState([]);
  const [msgsLoaded, setMsgsLoaded] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const fileInputRef = React.useRef(null);

  // Load existing messages for this user
  React.useEffect(() => {
    apiFetch('/admin/users/' + user.id + '/messages')
      .then(res => { setUserMsgs(res.messages || []); setMsgsLoaded(true); })
      .catch(() => setMsgsLoaded(true));
  }, [user.id]);

  const border = isDark ? '#1C2A44' : '#E2E8F0';
  const text = isDark ? '#E8EDF5' : '#0F172A';
  const muted = isDark ? '#5A6E87' : '#94A3B8';
  const bg2 = isDark ? '#131B2E' : '#FFF';

  // Unlimited: BOQs are never deducted and the message balance is topped up to
  // UNLIMITED_PLAN_MESSAGES when the plan is applied (server: unlimitedPlan.js).
  const UNLIMITED_PLAN_MESSAGES = 1000;
  const PLANS = [
    { value: 'starter', label: 'Starter', msgs: 10, docs: 0 },
    { value: 'professional', label: 'Professional', msgs: 100, docs: 10 },
    { value: 'premium', label: 'Premium', msgs: 200, docs: 20 },
    { value: 'unlimited', label: 'Unlimited', msgs: 0, docs: 0 },
    { value: 'custom', label: 'Custom', msgs: null, docs: null },
  ];

  const btn = (c) => ({ padding: '7px 14px', borderRadius: 8, border: 'none', cursor: 'pointer', background: c, color: '#FFF', fontSize: 12, fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: 6, opacity: loading ? 0.6 : 1 });
  const outBtn = { padding: '7px 14px', borderRadius: 8, border: '1px solid ' + border, cursor: 'pointer', background: 'transparent', color: text, fontSize: 12, fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: 6 };
  const lbl = { fontSize: 11, fontWeight: 600, color: muted, textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: 4 };
  const sInp = { padding: '7px 10px', borderRadius: 6, border: '1px solid ' + border, background: isDark ? '#0D1320' : '#F8FAFC', color: text, fontSize: 13, outline: 'none' };

  const [errorMsg, setErrorMsg] = useState('');
  const doAction = async (key, fn) => { setLoading(key); setErrorMsg(''); try { await fn(); } catch (e) { setErrorMsg(e.message || 'Action failed'); } finally { setLoading(''); } };
  function showSuccess(msg) { setSuccessMsg(msg); setTimeout(() => setSuccessMsg(''), 4000); }

  // Fold a /plan response back into the row: the plan itself plus whatever the
  // server reports changed with it — the Unlimited plan grants messages and
  // switches BOQs to never-deducted, and leaving it switches them back.
  const applyPlanResult = (res, nextPlan, quotas) => {
    const next = { ...user, plan: nextPlan, ...quotas };
    if (res && res.message_credits != null) { next.message_credits = res.message_credits; setMsgCredits(res.message_credits); }
    if (res && res.boq_unlimited != null) next.boq_unlimited = res.boq_unlimited;
    if (res && res.boq_remaining !== undefined) next.boq_remaining = res.boq_remaining;
    onUpdate(next);
  };
  const unlimitedSuccessText = (res) => {
    const g = res && res.unlimited_grant;
    return 'Unlimited plan applied — BOQs are no longer deducted'
      + (g && g.messagesGranted > 0
        ? ', +' + g.messagesGranted + ' messages (balance now ' + g.messagesAfter + ')'
        : ', message balance unchanged');
  };

  const savePlan = () => doAction('plan', async () => {
    const quotas = { monthly_quota: parseInt(msgAllowance) || 0, monthly_boq_quota: parseInt(docAllowance) || 0 };
    const res = await apiFetch('/admin/users/' + user.id + '/plan', {
      method: 'PUT',
      body: JSON.stringify({ plan, monthlyQuota: quotas.monthly_quota, boqQuota: quotas.monthly_boq_quota })
    });
    applyPlanResult(res, plan, quotas);
    showSuccess(plan === 'unlimited' ? unlimitedSuccessText(res) : 'Plan updated to ' + plan);
  });

  // One click to put a client on the Unlimited plan: unlimited BOQs and the
  // message top-up. Consequential enough to confirm.
  const grantUnlimited = () => {
    const who = user.full_name || user.email;
    if (!window.confirm(`Put ${who} on the Unlimited plan?\n\nBOQs will no longer be deducted from their balance, and their message balance will be topped up to ${UNLIMITED_PLAN_MESSAGES.toLocaleString()}.`)) return;
    doAction('unlimited', async () => {
      const res = await apiFetch('/admin/users/' + user.id + '/plan', {
        method: 'PUT',
        body: JSON.stringify({ plan: 'unlimited', monthlyQuota: 0, boqQuota: 0 })
      });
      setPlan('unlimited'); setMsgAllowance(0); setDocAllowance(0);
      applyPlanResult(res, 'unlimited', { monthly_quota: 0, monthly_boq_quota: 0 });
      showSuccess(unlimitedSuccessText(res));
    });
  };

  // Back to Starter (pay as you go). Their stored BOQ credits come back into
  // play; the messages they were granted stay.
  const removeUnlimited = () => {
    const who = user.full_name || user.email;
    const stored = (user.free_credits || 0) + (user.bonus_docs || 0);
    if (!window.confirm(`Take ${who} off the Unlimited plan?\n\nThey go back to Starter (pay as you go) and spend their stored BOQ credits again (${stored} stored). Their message balance is kept.`)) return;
    doAction('unlimited', async () => {
      const res = await apiFetch('/admin/users/' + user.id + '/plan', {
        method: 'PUT',
        body: JSON.stringify({ plan: 'starter', monthlyQuota: 0, boqQuota: 0 })
      });
      setPlan('starter'); setMsgAllowance(0); setDocAllowance(0);
      applyPlanResult(res, 'starter', { monthly_quota: 0, monthly_boq_quota: 0 });
      showSuccess('Unlimited plan removed — back to Starter, spending stored credits (' + stored + ' available)');
    });
  };

  const saveAllowances = () => doAction('allowances', async () => {
    const msgs = parseInt(msgAllowance) || 0;
    const docs = parseInt(docAllowance) || 0;
    await apiFetch('/admin/users/' + user.id + '/plan', {
      method: 'PUT',
      body: JSON.stringify({ plan, monthlyQuota: msgs, boqQuota: docs })
    });
    onUpdate({ ...user, monthly_quota: msgs, quota: msgs, monthly_boq_quota: docs, boq_quota: docs });
    showSuccess('Allowances updated — ' + msgs + ' messages, ' + docs + ' documents');
  });

  // Set the true spendable BOQ balance: purchased/granted (free_credits) +
  // bonus_docs. The monthly allowance is managed by the allowances control above.
  const saveBoqBalance = () => doAction('boqbal', async () => {
    const free = Math.max(0, parseInt(freeCredits) || 0);
    const bonus = Math.max(0, parseInt(bonusDocs) || 0);
    const res = await apiFetch('/admin/users/' + user.id + '/credits', {
      method: 'PUT',
      body: JSON.stringify({ bonus_messages: user.bonus_messages || 0, bonus_docs: bonus, free_credits: free }),
    });
    setFreeCredits(free); setBonusDocs(bonus);
    onUpdate({ ...user, free_credits: free, bonus_docs: bonus, boq_remaining: res.boq_balance });
    showSuccess('BOQ balance saved — ' + res.boq_balance + ' spendable');
  });

  // Set the spendable message balance — a persistent top-up (no monthly reset).
  // Decrements one per message the user sends; tops up when raised here.
  const saveMessageCredits = () => doAction('msgcredits', async () => {
    const credits = Math.max(0, parseInt(msgCredits) || 0);
    const res = await apiFetch('/admin/users/' + user.id + '/credits', {
      method: 'PUT',
      body: JSON.stringify({ bonus_messages: user.bonus_messages || 0, bonus_docs: user.bonus_docs || 0, message_credits: credits }),
    });
    setMsgCredits(credits);
    onUpdate({ ...user, message_credits: res.message_credits, messages_used: user.messages_used || 0 });
    showSuccess('Message balance saved — ' + res.message_credits + ' remaining');
  });

  // Zero every bucket (free + bonus + monthly allowance) so the spendable
  // balance is exactly 0 — handy for testing the out-of-credits screens.
  const zeroBoqBalance = () => doAction('boqzero', async () => {
    await apiFetch('/admin/users/' + user.id + '/credits', {
      method: 'PUT',
      body: JSON.stringify({ bonus_messages: user.bonus_messages || 0, bonus_docs: 0, free_credits: 0 }),
    });
    await apiFetch('/admin/users/' + user.id + '/plan', {
      method: 'PUT',
      body: JSON.stringify({ plan, monthlyQuota: parseInt(msgAllowance) || 0, boqQuota: 0 }),
    });
    setFreeCredits(0); setBonusDocs(0); setDocAllowance(0);
    onUpdate({ ...user, free_credits: 0, bonus_docs: 0, monthly_boq_quota: 0, boq_remaining: 0 });
    showSuccess('BOQ balance zeroed (free, bonus and monthly allowance all set to 0)');
  });

  // Promote/demote. Consequential enough to confirm: admin is all-or-nothing
  // in this portal, so the button is handing over the whole business.
  const toggleRole = () => {
    const next = user.role === 'admin' ? 'client' : 'admin';
    const msg = next === 'admin'
      ? `Make ${user.full_name || user.email} an admin?\n\nThey will be able to see every customer, change plans and credits, reset passwords, delete accounts and generate a login link for anyone.`
      : `Remove admin access from ${user.full_name || user.email}?\n\nThey will lose the job queue and every admin page.`;
    if (!window.confirm(msg)) return;
    doAction('role', async () => {
      await apiFetch('/admin/users/' + user.id + '/role', { method: 'PUT', body: JSON.stringify({ role: next }) });
      onUpdate({ ...user, role: next });
      showSuccess(next === 'admin' ? 'Now an admin — they get the job queue on next sign-in' : 'Admin access removed');
    });
  };

  const toggleSuspend = () => doAction('suspend', async () => {
    if (user.suspended) {
      await apiFetch('/admin/unsuspend/' + user.id, { method: 'POST' });
      onUpdate({ ...user, suspended: 0, suspended_reason: null });
      showSuccess('Account reactivated');
    } else {
      await apiFetch('/admin/suspend/' + user.id, { method: 'POST', body: JSON.stringify({ reason: suspendReason || 'Suspended by admin' }) });
      onUpdate({ ...user, suspended: 1, suspended_reason: suspendReason });
      showSuccess('Account suspended');
    }
  });

  const toggleEstimator = () => doAction('estimator', async () => {
    const enabled = !user.has_estimator;
    await apiFetch('/admin/users/' + user.id + '/estimator', { method: 'PUT', body: JSON.stringify({ enabled }) });
    onUpdate({ ...user, has_estimator: enabled ? 1 : 0 });
    showSuccess(enabled
      ? 'Office in a Box beta enabled — they get in once they enter the access password'
      : 'Office in a Box beta turned off for this account');
  });

  // MAX early access: on for this client even while the rollout is admins-only.
  const toggleMax = () => doAction('max', async () => {
    const enabled = !user.max_access;
    await apiFetch('/max/users/' + user.id + '/access', { method: 'PUT', body: JSON.stringify({ enabled }) });
    onUpdate({ ...user, max_access: enabled ? 1 : 0 });
    showSuccess(enabled ? 'MAX switched on for this client' : 'MAX early access turned off for this client');
  });
  // A complimentary Visualiser (finished-room renders) on top of whatever plan they have.
  const toggleVisualiser = () => doAction('visualiser', async () => {
    const enabled = !user.visualiser_grant;
    await apiFetch('/max/users/' + user.id + '/visualiser', { method: 'PUT', body: JSON.stringify({ enabled }) });
    onUpdate({ ...user, visualiser_grant: enabled ? 1 : 0 });
    showSuccess(enabled ? 'Visualiser switched on for this client' : 'Complimentary Visualiser turned off for this client');
  });
  const PLAN_NAMES = { max: 'AI QS MAX', max_visualiser: 'AI QS MAX + Visualiser' };
  const planLive = !!user.max_plan && ['active', 'trialing', 'past_due'].includes(user.max_plan_status || 'active');
  const fmtDay = (iso) => { if (!iso) return ''; const d = new Date(iso); return isNaN(d) ? '' : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }); };

  const genMagicLink = () => doAction('magic', async () => {
    const res = await apiFetch('/admin/users/' + user.id + '/magic-link', { method: 'POST' });
    setMagicLink(res.magicLink || res.link || res.magicUrl || '');
  });

  const sendMessage = () => doAction('msg', async () => {
    if (!userMsg.trim()) return;
    const res = await apiFetch('/admin/users/' + user.id + '/message', {
      method: 'POST', body: JSON.stringify({ message: userMsg.trim() })
    });
    setUserMsgs(prev => [{ id: res.id, message: res.message, created_at: new Date().toISOString(), dismissed: 0 }, ...prev]);
    setUserMsg('');
    showSuccess('Message sent to ' + (user.full_name || user.email));
  });

  const deleteMessage = async (msgId) => {
    try {
      await apiFetch('/admin/users/' + user.id + '/messages/' + msgId, { method: 'DELETE' });
      setUserMsgs(prev => prev.filter(m => m.id !== msgId));
    } catch (e) { setErrorMsg('Failed to delete message'); }
  };

  const syncStripe = () => doAction('sync', async () => {
    const res = await apiFetch('/admin/users/' + user.id + '/sync-stripe', { method: 'POST' });
    onUpdate({
      ...user,
      plan: res.plan,
      stripe_subscription_id: res.subscription_id,
      billing_cycle_start: res.billing_cycle_start,
      monthly_quota: res.monthly_quota,
      monthly_boq_quota: res.monthly_boq_quota,
      docs_used: res.docs_used,
      messages_used: res.messages_used,
      quota: res.monthly_quota,
    });
    setMsgAllowance(res.monthly_quota);
    setDocAllowance(res.monthly_boq_quota);
    showSuccess(`Synced: ${res.plan} plan, ${res.messages_used}/${res.monthly_quota} msgs, ${res.docs_used}/${res.monthly_boq_quota} docs — cycle ${new Date(res.billing_cycle_start).toLocaleDateString('en-GB')}`);
  });

  const importRates = async (e) => {
    const file = e.target.files && e.target.files[0]; if (!file) return;
    setLoading('import'); setImportResult(null);
    try {
      const fd = new FormData(); fd.append('file', file);
      const token = localStorage.getItem('aiqs_token');
      const resp = await fetch(resolveUrl('/api/admin/import-rates/' + user.id), {
        method: 'POST', headers: { 'Authorization': 'Bearer ' + token }, body: fd
      });
      const res = await resp.json();
      setImportResult(res);
    } catch (err) { setImportResult({ error: err.message }); }
    finally { setLoading(''); if (fileInputRef.current) fileInputRef.current.value = ''; }
  };

  // Message balance — a persistent top-up (no monthly reset). `remaining` is the
  // live balance; lifetime used drives the bar denominator.
  const msgRemaining = user.role === 'admin' ? Infinity : (user.message_credits != null ? user.message_credits : 0);
  const msgsUsed = user.messages_used || 0;
  const msgsTotal = msgsUsed + (Number.isFinite(msgRemaining) ? msgRemaining : 0);
  const msgPct = msgsTotal > 0 ? Math.min(100, (msgsUsed / msgsTotal) * 100) : 0;
  const msgBarColor = msgPct >= 90 ? '#EF4444' : msgPct >= 70 ? '#F59E0B' : '#10B981';

  // Admins and Unlimited-plan clients never have BOQs deducted.
  const isUnlimited = user.role === 'admin' || user.plan === 'unlimited' || user.boq_unlimited === true;

  // The spendable BOQ balance the user can actually spend right now —
  // free_credits + bonus_docs. Prefer the authoritative figure the server
  // computed via getBoqBalance (user.boq_remaining). For an Unlimited client
  // this is what they'd go back to if the plan were removed.
  const storedCredits = (user.free_credits || 0) + (user.bonus_docs || 0);
  const spendableBalance = isUnlimited
    ? Infinity
    : (user.boq_remaining != null ? user.boq_remaining : storedCredits);

  return (
    <>
      {showResetModal && (
        <ResetPasswordModal user={user} isDark={isDark} onClose={() => setShowResetModal(false)} onSuccess={showSuccess} />
      )}
      {showEmailModal && (
        <ChangeEmailModal user={user} isDark={isDark} onClose={() => setShowEmailModal(false)} onSuccess={showSuccess} onUpdate={onUpdate} />
      )}
      <div style={{ background: isDark ? '#0D1320' : '#F8FAFC', borderTop: '1px solid ' + border, padding: '20px 24px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
          <div style={{ fontSize: 15, fontWeight: 700, color: text }}>Manage: {user.full_name || user.email}</div>
          <button onClick={onClose} style={{ background: 'none', border: 'none', cursor: 'pointer', color: muted }}><X size={16} /></button>
        </div>

        {successMsg && (
          <div style={{ marginBottom: 12, padding: '9px 14px', borderRadius: 8, background: 'rgba(16,185,129,0.1)', border: '1px solid rgba(16,185,129,0.2)', color: '#10B981', fontSize: 13, fontWeight: 500 }}>
            {successMsg}
          </div>
        )}

        {errorMsg && (
          <div style={{ marginBottom: 12, padding: '9px 14px', borderRadius: 8, background: 'rgba(239,68,68,0.1)', border: '1px solid rgba(239,68,68,0.2)', color: '#EF4444', fontSize: 13, fontWeight: 500 }}>
            {errorMsg}
          </div>
        )}

        {/* Available BOQs — the number that matters for pay-as-you-go accounts:
            purchased/granted credits (never expire) plus any monthly allowance
            left. This is the primary control; the monthly plan allowance lives
            under "Subscription allowances" below for the few on monthly plans. */}
        {user.role !== 'admin' && isUnlimited && (
          <div style={{ padding: '16px 18px', borderRadius: 10, border: '1px solid rgba(8,145,178,0.35)', background: bg2, marginBottom: 14 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 4, flexWrap: 'wrap', gap: 8 }}>
              <span style={{ fontSize: 11, fontWeight: 600, color: muted, textTransform: 'uppercase', letterSpacing: '0.05em' }}>Available BOQs</span>
              <span style={{ fontSize: 26, fontWeight: 800, color: '#0891B2', lineHeight: 1 }}>Unlimited</span>
            </div>
            <div style={{ fontSize: 11.5, color: muted, marginBottom: 14 }}>
              Unlimited plan — BOQs are never deducted. {user.docs_used || 0} generated so far.
              {storedCredits > 0 ? ` ${storedCredits} stored credit${storedCredits === 1 ? '' : 's'} kept in reserve for if the plan is ever removed.` : ''}
            </div>
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
              <span style={{ padding: '4px 10px', borderRadius: 6, fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.05em', background: 'rgba(8,145,178,0.12)', color: '#0891B2', display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                <Zap size={11} /> Unlimited plan
              </span>
              <button onClick={removeUnlimited} disabled={loading === 'unlimited'} style={outBtn}>
                {loading === 'unlimited' ? 'Updating…' : 'Remove Unlimited plan'}
              </button>
            </div>
            <div style={{ fontSize: 10.5, color: muted, marginTop: 8 }}>
              Removing the plan puts them back on Starter (pay as you go) with their stored credits. Their message balance is kept.
            </div>
          </div>
        )}

        {user.role !== 'admin' && !isUnlimited && (
          <div style={{ padding: '16px 18px', borderRadius: 10, border: '1px solid ' + border, background: bg2, marginBottom: 14 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 4, flexWrap: 'wrap', gap: 8 }}>
              <span style={{ fontSize: 11, fontWeight: 600, color: muted, textTransform: 'uppercase', letterSpacing: '0.05em' }}>Available BOQs</span>
              <span style={{ fontSize: 26, fontWeight: 800, color: spendableBalance <= 0 ? '#EF4444' : '#10B981', lineHeight: 1 }}>
                {spendableBalance}
              </span>
            </div>
            <div style={{ fontSize: 11.5, color: muted, marginBottom: 14 }}>
              {storedCredits} BOQ credit{storedCredits === 1 ? '' : 's'} — never expire, top up here or via a portal purchase
            </div>
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'flex-end' }}>
              <div>
                <div style={lbl}>Credits (purchased / granted)</div>
                <input type="number" inputMode="decimal" min="0" value={freeCredits} onChange={e => setFreeCredits(e.target.value)} style={{ ...sInp, width: 120 }} />
              </div>
              <div>
                <div style={lbl}>Bonus</div>
                <input type="number" inputMode="decimal" min="0" value={bonusDocs} onChange={e => setBonusDocs(e.target.value)} style={{ ...sInp, width: 90 }} />
              </div>
              <button onClick={saveBoqBalance} disabled={loading === 'boqbal'} style={btn('#2563EB')}>
                {loading === 'boqbal' ? 'Saving…' : 'Save credits'}
              </button>
              <button onClick={zeroBoqBalance} disabled={loading === 'boqzero'} style={outBtn}>
                {loading === 'boqzero' ? 'Zeroing…' : 'Zero'}
              </button>
            </div>
            <div style={{ fontSize: 10.5, color: muted, marginTop: 8 }}>
              Set the spendable balance directly. It ticks down as BOQs are generated and up when topped up or purchased. "Zero" empties it.
            </div>

            {/* Unlimited plan — unlimited BOQs + the message top-up, in one click. */}
            <div style={{ marginTop: 12, paddingTop: 12, borderTop: '1px dashed ' + border, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
              <div style={{ fontSize: 11.5, color: muted }}>
                <strong style={{ color: text }}>Unlimited plan</strong> — unlimited BOQs and {UNLIMITED_PLAN_MESSAGES.toLocaleString()} messages. Nothing is deducted while it's on.
              </div>
              <button onClick={grantUnlimited} disabled={loading === 'unlimited'} style={btn('#0891B2')}>
                <Zap size={12} /> {loading === 'unlimited' ? 'Applying…' : 'Grant Unlimited plan'}
              </button>
            </div>
          </div>
        )}

        {/* Message balance — a persistent top-up that ticks down per message. */}
        {user.role !== 'admin' && (
        <div style={{ padding: '16px 18px', borderRadius: 10, border: '1px solid ' + border, background: bg2, marginBottom: 14 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 4, flexWrap: 'wrap', gap: 8 }}>
            <span style={{ fontSize: 11, fontWeight: 600, color: muted, textTransform: 'uppercase', letterSpacing: '0.05em' }}>Available Messages</span>
            <span style={{ fontSize: 26, fontWeight: 800, color: (user.message_credits || 0) <= 0 ? '#EF4444' : '#10B981', lineHeight: 1 }}>
              {user.message_credits || 0}
            </span>
          </div>
          {msgsTotal > 0 && (
            <div style={{ height: 6, borderRadius: 4, background: isDark ? '#1C2A44' : '#E2E8F0', overflow: 'hidden', marginBottom: 12 }}>
              <div style={{ width: msgPct + '%', height: '100%', borderRadius: 4, background: msgBarColor, transition: 'width 0.3s' }} />
            </div>
          )}
          <div style={{ display: 'flex', alignItems: 'flex-end', gap: 10, flexWrap: 'wrap' }}>
            <div>
              <div style={lbl}>Message balance</div>
              <input type="number" inputMode="decimal" min={0} max={99999} value={msgCredits} onChange={e => setMsgCredits(e.target.value)}
                style={{ ...sInp, width: 120, fontSize: 14, fontWeight: 700 }} />
            </div>
            <button onClick={saveMessageCredits} disabled={loading === 'msgcredits'} style={btn('#2563EB')}>
              {loading === 'msgcredits' ? 'Saving…' : 'Save messages'}
            </button>
          </div>
          <div style={{ fontSize: 10.5, color: muted, marginTop: 8 }}>
            Persistent balance — one is spent per chatbot message. New accounts start at 0.
            {isUnlimited ? ` The Unlimited plan tops this up to ${UNLIMITED_PLAN_MESSAGES.toLocaleString()} when it's applied; top up again here any time.` : ''}
          </div>
        </div>
        )}

        {/* Subscription allowances — only relevant for the few on monthly plans. */}
        <button onClick={() => setShowAdvanced(v => !v)}
          style={{ background: 'none', border: 'none', color: '#2563EB', fontSize: 12, fontWeight: 600, cursor: 'pointer', padding: 0, marginBottom: 12 }}>
          {showAdvanced ? '▾ Hide subscription allowances' : '▸ Subscription allowances (monthly plans)'}
        </button>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 14 }}>

          {/* Plan */}
          <div style={{ padding: 14, borderRadius: 10, border: '1px solid ' + border, background: bg2 }}>
            <div style={lbl}>Plan</div>
            <div style={{ display: 'flex', gap: 6, marginTop: 6, flexWrap: 'wrap' }}>
              {PLANS.map(p => (
                <button key={p.value} onClick={() => { setPlan(p.value); if (p.msgs !== null) setMsgAllowance(p.msgs); if (p.docs !== null) setDocAllowance(p.docs); }}
                  style={{ padding: '6px 12px', borderRadius: 6, fontSize: 12, fontWeight: 600, cursor: 'pointer',
                    border: plan === p.value ? '2px solid #2563EB' : '1px solid ' + border,
                    background: plan === p.value ? 'rgba(37,99,235,0.1)' : 'transparent',
                    color: plan === p.value ? '#2563EB' : muted, textTransform: 'capitalize' }}>
                  {p.label}
                </button>
              ))}
            </div>
            <button onClick={savePlan} disabled={!!loading} style={{ ...btn('#2563EB'), marginTop: 10 }}>
              <Save size={12} /> Save Plan
            </button>
          </div>

          {/* Allowances — monthly plan entitlement, hidden by default since most
              accounts are pay-as-you-go (credits above). */}
          {showAdvanced && (
          <div style={{ padding: 14, borderRadius: 10, border: '1px solid ' + border, background: bg2 }}>
            <div style={lbl}>Monthly plan allowances</div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginTop: 8 }}>
              {[
                { label: 'Messages', val: msgAllowance, set: setMsgAllowance },
                { label: 'Documents / BOQs', val: docAllowance, set: setDocAllowance },
              ].map(({ label, val, set }) => (
                <div key={label} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span style={{ fontSize: 12, color: muted, width: 110, flexShrink: 0 }}>{label}</span>
                  <input type="number" inputMode="decimal" min={0} max={9999} value={val} onChange={e => set(e.target.value)}
                    style={{ ...sInp, width: 70, fontSize: 14, fontWeight: 700, textAlign: 'center' }} />
                </div>
              ))}
              <button onClick={saveAllowances} disabled={!!loading} style={{ ...btn('#2563EB'), marginTop: 2 }}>
                <Save size={12} /> Save Allowances
              </button>
            </div>
          </div>
          )}

          {/* Account type */}
          <div style={{ padding: 14, borderRadius: 10, border: '1px solid ' + border, background: bg2 }}>
            <div style={lbl}><Shield size={11} style={{ verticalAlign: 'middle', marginRight: 4, color: '#2563EB' }} />Account Type</div>
            <div style={{ fontSize: 12, color: muted, margin: '6px 0 10px', lineHeight: 1.45 }}>
              {me && me.id === user.id
                ? 'This is your own account — you cannot change your own role.'
                : user.role === 'admin'
                  ? 'Admin. Sees the job queue and every customer, and can change plans, credits, passwords and accounts.'
                  : 'Client. Submits jobs and sees only their own projects.'}
            </div>
            <button onClick={toggleRole} disabled={!!loading || !!(me && me.id === user.id)}
              style={user.role === 'admin'
                ? { ...outBtn, color: '#EF4444', borderColor: 'rgba(239,68,68,0.3)', background: 'rgba(239,68,68,0.06)', opacity: (me && me.id === user.id) ? 0.5 : 1 }
                : { ...btn('#2563EB'), opacity: (me && me.id === user.id) ? 0.5 : 1 }}>
              <Shield size={12} /> {user.role === 'admin' ? 'Remove admin access' : 'Make admin'}
            </button>
          </div>

          {/* Suspend */}
          <div style={{ padding: 14, borderRadius: 10, border: '1px solid ' + border, background: bg2 }}>
            <div style={lbl}>{user.suspended ? 'Reactivate Account' : 'Suspend Account'}</div>
            {!user.suspended && (
              <input value={suspendReason} onChange={e => setSuspendReason(e.target.value)}
                placeholder="Reason (optional)"
                style={{ ...sInp, width: '100%', marginTop: 6, marginBottom: 8 }} />
            )}
            <button onClick={toggleSuspend} disabled={!!loading}
              style={user.suspended ? btn('#10B981') : btn('#EF4444')}>
              {user.suspended ? <><Play size={12} /> Reactivate</> : <><Pause size={12} /> Suspend</>}
            </button>
            {user.suspended && user.suspended_reason ? (
              <div style={{ fontSize: 11, color: '#EF4444', marginTop: 6 }}>Reason: {user.suspended_reason}</div>
            ) : null}
          </div>

          {/* Office in a Box beta access */}
          <div style={{ padding: 14, borderRadius: 10, border: '1px solid ' + border, background: bg2 }}>
            <div style={lbl}><Zap size={11} style={{ verticalAlign: 'middle', marginRight: 4, color: '#F59E0B' }} />Office in a Box (beta)</div>
            <div style={{ fontSize: 12, color: muted, margin: '6px 0 10px', lineHeight: 1.45 }}>
              {user.role === 'admin'
                ? 'Admins always have access.'
                : user.has_estimator
                  ? 'Enabled — this client can use the beta tools.'
                  : 'Not enabled — the client sees a “request access” screen.'}
            </div>
            <button onClick={toggleEstimator} disabled={!!loading || user.role === 'admin'}
              style={user.has_estimator
                ? { ...outBtn, color: '#EF4444', borderColor: 'rgba(239,68,68,0.3)', background: 'rgba(239,68,68,0.06)', opacity: user.role === 'admin' ? 0.5 : 1 }
                : { ...btn('#F59E0B'), color: '#0F172A' }}>
              <Zap size={12} /> {user.has_estimator ? 'Turn off beta access' : 'Enable beta access'}
            </button>
          </div>

          {/* MAX early access */}
          <div style={{ padding: 14, borderRadius: 10, border: '1px solid ' + border, background: bg2 }}>
            <div style={lbl}><MessageSquare size={11} style={{ verticalAlign: 'middle', marginRight: 4, color: '#F59E0B' }} />MAX (AI estimator)</div>
            {user.role !== 'admin' && (
              <div style={{ fontSize: 12, color: planLive ? '#16A34A' : muted, margin: '6px 0 2px', lineHeight: 1.45, fontWeight: planLive ? 600 : 400 }}>
                {planLive
                  ? (PLAN_NAMES[user.max_plan] || user.max_plan) + (user.max_plan_status === 'trialing'
                      ? ' — free trial' + (user.max_plan_renews_at ? ' until ' + fmtDay(user.max_plan_renews_at) : '') + ', then ' + (user.max_plan_interval === 'year' ? 'yearly' : 'monthly')
                      : ' — paid ' + (user.max_plan_interval === 'year' ? 'yearly' : 'monthly'))
                    + (user.max_plan_cancels_at ? ', cancelled, ends ' + fmtDay(user.max_plan_cancels_at) : user.max_plan_renews_at && user.max_plan_status !== 'trialing' ? ', renews ' + fmtDay(user.max_plan_renews_at) : '')
                    + (user.max_plan_status === 'past_due' ? ' — payment overdue' : '') + '.'
                  : user.max_plan_status === 'canceled' ? 'Their MAX package has ended.' : 'No paid MAX package.'}
              </div>
            )}
            <div style={{ fontSize: 12, color: muted, margin: '6px 0 10px', lineHeight: 1.45 }}>
              {user.role === 'admin'
                ? 'Admins always have MAX and the Visualiser.'
                : user.max_access
                  ? 'Early access is on — this client can use MAX without paying, whatever the rollout setting.'
                  : planLive ? 'MAX is on through the package above. Early access would keep it on if the package ended.' : 'No early access — they get MAX by buying a package, or when the rollout is switched to everyone (Admin → MAX).'}
            </div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <button onClick={toggleMax} disabled={!!loading || user.role === 'admin'}
                style={user.max_access
                  ? { ...outBtn, color: '#EF4444', borderColor: 'rgba(239,68,68,0.3)', background: 'rgba(239,68,68,0.06)', opacity: user.role === 'admin' ? 0.5 : 1 }
                  : { ...btn('#F59E0B'), color: '#0F172A' }}>
                <MessageSquare size={12} /> {user.max_access ? 'Turn off early access' : 'Give early access to MAX'}
              </button>
              <button onClick={toggleVisualiser} disabled={!!loading || user.role === 'admin'}
                title={user.max_plan === 'max_visualiser' && planLive ? 'They already have the Visualiser through their package; a grant keeps it on if that ends.' : 'Finished-room renders without the MAX + Visualiser package'}
                style={user.visualiser_grant
                  ? { ...outBtn, color: '#EF4444', borderColor: 'rgba(239,68,68,0.3)', background: 'rgba(239,68,68,0.06)', opacity: user.role === 'admin' ? 0.5 : 1 }
                  : outBtn}>
                <Zap size={12} /> {user.visualiser_grant ? 'Turn off complimentary Visualiser' : 'Give the Visualiser free'}
              </button>
            </div>
          </div>

          {/* Tools */}
          <div style={{ padding: 14, borderRadius: 10, border: '1px solid ' + border, background: bg2 }}>
            <div style={lbl}>Tools</div>
            <input ref={fileInputRef} type="file" accept=".xlsx,.xls,.csv" onChange={importRates} style={{ display: 'none' }} />
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
              <button onClick={genMagicLink} disabled={!!loading} style={outBtn}><Link2 size={12} /> Magic Link</button>
              <button onClick={() => fileInputRef.current && fileInputRef.current.click()} disabled={!!loading} style={outBtn}><Upload size={12} /> Import Rates</button>
              <button onClick={() => setShowResetModal(true)} disabled={!!loading}
                style={{ ...outBtn, color: '#F59E0B', borderColor: 'rgba(245,158,11,0.3)', background: 'rgba(245,158,11,0.06)' }}>
                <Key size={12} /> Reset Password
              </button>
              <button onClick={() => setShowEmailModal(true)} disabled={!!loading}
                style={{ ...outBtn, color: '#2563EB', borderColor: 'rgba(37,99,235,0.3)', background: 'rgba(37,99,235,0.06)' }}>
                <Mail size={12} /> Change Email
              </button>
              <button onClick={syncStripe} disabled={!!loading}
                style={{ ...outBtn, color: '#8B5CF6', borderColor: 'rgba(139,92,246,0.3)', background: 'rgba(139,92,246,0.06)' }}>
                <RefreshCw size={12} /> Sync Stripe
              </button>
            </div>
            {magicLink && (
              <div style={{ marginTop: 8, padding: 8, borderRadius: 6, background: isDark ? '#0D1320' : '#F1F5F9', fontSize: 11, wordBreak: 'break-all', color: '#2563EB', cursor: 'pointer' }}
                onClick={() => { navigator.clipboard.writeText(magicLink); showSuccess('Magic link copied!'); }}>
                {magicLink}<br /><span style={{ color: muted }}>Click to copy</span>
              </div>
            )}
            {importResult && (
              <div style={{ marginTop: 8, fontSize: 12, color: importResult.error ? '#EF4444' : '#10B981' }}>
                {importResult.error ? 'Error: ' + importResult.error : 'Imported ' + importResult.imported + ' rates' + (importResult.unchanged > 0 ? ', ' + importResult.unchanged + ' already up to date' : '') + (importResult.skipped > 0 ? ', skipped ' + importResult.skipped : '')}
              </div>
            )}
          </div>

          {/* Rate library — what this client has in My Rates, their own additions flagged */}
          {user.role !== 'admin' && (
            <ClientRatesCard
              user={user} isDark={isDark}
              cardStyle={{ padding: 14, borderRadius: 10, border: '1px solid ' + border, background: bg2, gridColumn: '1 / -1' }}
              lbl={lbl} outBtn={outBtn} setErrorMsg={setErrorMsg}
              autoOpen={!!openRates}
            />
          )}

          {/* Country, currency and onboarding reset */}
          <CountryOnboardingCard
            user={user} isDark={isDark}
            cardStyle={{ padding: 14, borderRadius: 10, border: '1px solid ' + border, background: bg2, gridColumn: '1 / -1' }}
            lbl={lbl} sInp={sInp} btn={btn} outBtn={outBtn}
            onUpdate={onUpdate} showSuccess={showSuccess} setErrorMsg={setErrorMsg}
          />

          {/* Authorized sign-in emails — team access to this account */}
          <AuthorizedEmailsCard
            user={user} isDark={isDark}
            cardStyle={{ padding: 14, borderRadius: 10, border: '1px solid ' + border, background: bg2, gridColumn: '1 / -1' }}
            lbl={lbl} sInp={sInp} btn={btn} outBtn={outBtn}
            showSuccess={showSuccess} setErrorMsg={setErrorMsg}
          />

          {/* Send Message */}
          <div style={{ padding: 14, borderRadius: 10, border: '1px solid ' + border, background: bg2, gridColumn: '1 / -1' }}>
            <div style={lbl}><MessageSquare size={11} style={{ verticalAlign: 'middle', marginRight: 4 }} />Send Message to {(user.full_name || 'User').split(' ')[0]}</div>
            <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
              <textarea value={userMsg} onChange={e => setUserMsg(e.target.value)}
                placeholder={'e.g. Hey ' + ((user.full_name || '').split(' ')[0] || 'there') + ', we\'ve added your rates into the portal!'}
                rows={2}
                style={{ ...sInp, flex: 1, resize: 'vertical', minHeight: 38, fontFamily: 'inherit' }} />
              <button onClick={sendMessage} disabled={!!loading || !userMsg.trim()}
                style={{ ...btn('#10B981'), alignSelf: 'flex-end', opacity: (!userMsg.trim() || loading) ? 0.4 : 1 }}>
                <Send size={12} /> Send
              </button>
            </div>
            {msgsLoaded && userMsgs.length > 0 && (
              <div style={{ marginTop: 10 }}>
                <div style={{ fontSize: 10, fontWeight: 600, color: muted, textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: 6 }}>Active Messages</div>
                {userMsgs.map(m => (
                  <div key={m.id} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 10px', borderRadius: 6, background: isDark ? '#0D1320' : '#F1F5F9', marginBottom: 4 }}>
                    <span style={{ flex: 1, fontSize: 12, color: text, lineHeight: 1.4 }}>{m.message}</span>
                    <span style={{ fontSize: 10, color: muted, flexShrink: 0 }}>{m.dismissed ? 'Dismissed' : 'Active'}</span>
                    <button onClick={() => deleteMessage(m.id)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: muted, padding: 2 }}><X size={12} /></button>
                  </div>
                ))}
              </div>
            )}
          </div>

        </div>
      </div>
    </>
  );
}

function SystemDefaultRatesCard({ isDark }) {
  const [info, setInfo] = useState(null);
  const [uploading, setUploading] = useState(false);
  const [result, setResult] = useState(null);
  const [reseeding, setReseeding] = useState(false);
  const [reseedResult, setReseedResult] = useState(null);
  const fileRef = useRef(null);

  const border = isDark ? '#1C2A44' : '#E2E8F0';
  const bg2 = isDark ? '#0D1320' : '#F8FAFC';
  const text = isDark ? '#E8EDF5' : '#0F172A';
  const muted = isDark ? '#5A6E87' : '#94A3B8';

  const refresh = useCallback(async () => {
    try {
      const data = await apiFetch('/admin/system-default-rates');
      setInfo(data);
    } catch (e) {
      setInfo({ count: 0, sample: [], error: e.message });
    }
  }, []);

  useEffect(() => { refresh(); }, [refresh]);

  const onFile = async (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    setUploading(true); setResult(null);
    try {
      const fd = new FormData();
      fd.append('file', file);
      const data = await apiFetch('/admin/import-system-default-rates', { method: 'POST', body: fd });
      setResult({ ok: true, imported: data.imported, skipped: data.skipped, sheets: data.sheets });
      await refresh();
    } catch (err) {
      setResult({ ok: false, error: err.message });
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const reseedAll = async (force) => {
    const msg = force
      ? 'Push current defaults to ALL existing clients AND OVERWRITE any matching rate values they already have?\n\nRates a user has that are not in the system defaults will be kept untouched.'
      : 'Push current defaults to ALL existing clients?\n\nOnly NEW rates will be added — anything they already have (including their customisations) is left untouched.';
    if (!window.confirm(msg)) return;
    setReseeding(true); setReseedResult(null);
    try {
      const data = await apiFetch('/admin/reseed-all-clients' + (force ? '?force=1' : ''), { method: 'POST' });
      setReseedResult({ ok: true, ...data });
    } catch (err) {
      setReseedResult({ ok: false, error: err.message });
    } finally {
      setReseeding(false);
    }
  };

  return (
    <div style={{
      padding: '14px 18px', marginBottom: 16, borderRadius: 12,
      background: bg2, border: '1px solid ' + border,
      display: 'flex', alignItems: 'center', gap: 16, flexWrap: 'wrap',
    }}>
      <div style={{ flex: 1, minWidth: 240 }}>
        <div style={{ fontSize: 13, fontWeight: 700, color: text, marginBottom: 2 }}>
          System default rates · seed every new signup
        </div>
        <div style={{ fontSize: 12, color: muted, lineHeight: 1.55 }}>
          {info == null
            ? 'Loading…'
            : info.count > 0
              ? <>Currently <strong style={{ color: text }}>{info.count}</strong> rates loaded. Every new signup is auto-seeded with these. Re-upload to replace.</>
              : <>No system rates uploaded yet — new signups get the built-in fallback (~40 rates). Upload an Excel/CSV to override.</>
          }
        </div>
        {result && (
          <div style={{ marginTop: 6, fontSize: 12, color: result.ok ? '#10B981' : '#EF4444' }}>
            {result.ok
              ? 'Imported ' + result.imported + ' rates from ' + (result.sheets ? result.sheets.length : 0) + ' sheet(s)' + (result.skipped ? ', skipped ' + result.skipped : '')
              : 'Error: ' + result.error}
          </div>
        )}
        {reseedResult && (
          <div style={{ marginTop: 6, fontSize: 12, color: reseedResult.ok ? '#10B981' : '#EF4444' }}>
            {reseedResult.ok
              ? 'Re-seeded ' + reseedResult.users + ' client(s): ' + reseedResult.added + ' new rate(s) added' + (reseedResult.force ? ', ' + reseedResult.updated + ' overwritten' : '')
              : 'Error: ' + reseedResult.error}
          </div>
        )}
      </div>
      <input ref={fileRef} type="file" accept=".xlsx,.xls,.csv" onChange={onFile} style={{ display: 'none' }} />
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <button
          onClick={() => fileRef.current && fileRef.current.click()}
          disabled={uploading}
          style={{
            display: 'inline-flex', alignItems: 'center', gap: 7,
            padding: '9px 16px', borderRadius: 9,
            background: 'linear-gradient(135deg, #F59E0B, #D97706)',
            color: '#0A0F1C', border: 'none',
            fontWeight: 700, fontSize: 12.5,
            cursor: uploading ? 'wait' : 'pointer',
            opacity: uploading ? 0.6 : 1,
          }}
        >
          <Upload size={13} /> {uploading ? 'Uploading…' : (info && info.count > 0 ? 'Replace defaults' : 'Upload defaults')}
        </button>
        {info && info.count > 0 && (
          <>
            <button
              onClick={() => reseedAll(false)}
              disabled={reseeding}
              title="Add any system-default rates the user doesn't already have. Never overwrites existing values."
              style={{
                display: 'inline-flex', alignItems: 'center', gap: 7,
                padding: '9px 14px', borderRadius: 9,
                background: isDark ? '#1C2A44' : '#FFF',
                color: isDark ? '#E8EDF5' : '#0F172A',
                border: '1px solid ' + (isDark ? '#1C2A44' : '#E2E8F0'),
                fontWeight: 700, fontSize: 12.5,
                cursor: reseeding ? 'wait' : 'pointer',
                opacity: reseeding ? 0.6 : 1,
              }}
            >
              <RefreshCw size={13} /> {reseeding ? 'Re-seeding…' : 'Push to all clients'}
            </button>
            <button
              onClick={() => reseedAll(true)}
              disabled={reseeding}
              title="Same as 'Push to all clients' but ALSO overwrites users' existing values for any rate present in the system defaults."
              style={{
                display: 'inline-flex', alignItems: 'center', gap: 7,
                padding: '9px 14px', borderRadius: 9,
                background: 'transparent',
                color: '#EF4444',
                border: '1px solid rgba(239,68,68,0.4)',
                fontWeight: 700, fontSize: 12.5,
                cursor: reseeding ? 'wait' : 'pointer',
                opacity: reseeding ? 0.6 : 1,
              }}
            >
              Force overwrite
            </button>
          </>
        )}
      </div>
    </div>
  );
}

function SignupLinkCard({ isDark }) {
  // Public sign-up URL — works for any new client who hasn't been pre-invited
  // through the Add User flow. Just paste into an email/WhatsApp/etc.
  const url = portalOrigin() + '/register';
  const [copied, setCopied] = useState(false);
  const border = isDark ? '#1C2A44' : '#E2E8F0';
  const text = isDark ? '#E8EDF5' : '#0F172A';
  const muted = isDark ? '#94A3B8' : '#64748B';
  const bg = isDark ? '#131B2E' : '#FFF';
  const fieldBg = isDark ? '#0D1320' : '#F8FAFC';

  const copy = async () => {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(url);
      } else {
        const ta = document.createElement('textarea');
        ta.value = url; ta.style.position = 'fixed'; ta.style.opacity = '0';
        document.body.appendChild(ta); ta.focus(); ta.select();
        try { document.execCommand('copy'); } catch (e) {}
        document.body.removeChild(ta);
      }
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch (e) {}
  };

  return (
    <div style={{ background: bg, border: '1px solid ' + border, borderRadius: 14, padding: 16, marginBottom: 16, display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap' }}>
      <div style={{ width: 38, height: 38, borderRadius: 10, background: 'rgba(37,99,235,0.1)', color: '#2563EB', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
        <Link2 size={18} />
      </div>
      <div style={{ flex: 1, minWidth: 220 }}>
        <div style={{ fontSize: 13, fontWeight: 700, color: text, marginBottom: 2 }}>Public sign-up link</div>
        <div style={{ fontSize: 12, color: muted, lineHeight: 1.5 }}>Share with new clients — they can register themselves and you'll see them appear below.</div>
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flex: '1 1 320px', minWidth: 260 }}>
        <input
          readOnly
          value={url}
          onFocus={e => e.target.select()}
          style={{ flex: 1, padding: '9px 12px', borderRadius: 8, border: '1px solid ' + border, background: fieldBg, color: text, fontSize: 13, fontFamily: "'JetBrains Mono', ui-monospace, monospace", outline: 'none' }}
        />
        <button
          onClick={copy}
          title="Copy link"
          style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '9px 14px', borderRadius: 8, border: 'none', background: copied ? '#10B981' : '#2563EB', color: '#FFF', fontSize: 12.5, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit', flexShrink: 0 }}
        >
          {copied ? <><Check size={14} /> Copied</> : <><Copy size={14} /> Copy link</>}
        </button>
      </div>
    </div>
  );
}

export default function UserManagementPage({ theme }) {
  const [users, setUsers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [showAddModal, setShowAddModal] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [roleFilter, setRoleFilter] = useState('all');
  const [expandedUser, setExpandedUser] = useState(null);
  const [tab, setTab] = useState('users');
  const [activity, setActivity] = useState([]);
  const [activityLoading, setActivityLoading] = useState(false);
  const t = theme || {};
  const isDark = t.name === 'dark';

  // ?user=<id>&show=rates is where the rate alerts (bell + email) send the
  // admin: that client expanded and scrolled into view, rate library open on
  // "Recent changes". Done once per id so it doesn't fight later clicks.
  const [searchParams] = useSearchParams();
  const focusUserId = searchParams.get('user');
  const focusRates = searchParams.get('show') === 'rates';
  const focusedRef = useRef(null);

  const fetchUsers = useCallback(async () => {
    try { setLoading(true); const data = await apiFetch('/admin/users'); setUsers(data.users || data || []); setError(''); }
    catch (err) { setError(err.message); } finally { setLoading(false); }
  }, []);
  useEffect(() => { fetchUsers(); }, [fetchUsers]);

  useEffect(() => {
    if (loading || !focusUserId || focusedRef.current === focusUserId) return;
    if (!users.some(u => u.id === focusUserId)) return;
    focusedRef.current = focusUserId;
    setTab('users');
    setExpandedUser(focusUserId);
    setTimeout(() => {
      const el = document.getElementById('user-row-' + focusUserId);
      if (el && el.scrollIntoView) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 80);
  }, [loading, users, focusUserId]);

  const loadActivity = useCallback(async () => {
    if (activity.length > 0) return;
    setActivityLoading(true);
    try {
      const data = await apiFetch('/admin/activity');
      setActivity(data.activities || data.events || data.recent || []);
    }
    catch(e) { console.error(e); } finally { setActivityLoading(false); }
  }, [activity.length]);

  const [backfilling, setBackfilling] = useState(false);
  const runBackfill = useCallback(async () => {
    if (!window.confirm('Backfill historical activity from users, chats, BOQs, variations, and projects? Safe to run multiple times — duplicates are skipped.')) return;
    setBackfilling(true);
    try {
      const res = await apiFetch('/admin/backfill-activity', { method: 'POST' });
      const c = res.counts || {};
      alert(`Backfilled ${res.inserted || 0} events:\n• ${c.signup||0} signups\n• ${c.chat||0} chats\n• ${c.doc_generated||0} BOQs\n• ${c.variation||0} variations\n• ${c.project||0} projects\n• ${c.skipped||0} skipped (already present)`);
      // Force a reload of the feed
      setActivity([]);
      const data = await apiFetch('/admin/activity');
      setActivity(data.activities || data.events || []);
    } catch(e) {
      alert('Backfill failed: ' + (e.message || 'unknown error'));
    } finally { setBackfilling(false); }
  }, []);

  useEffect(() => { if (tab === 'activity') loadActivity(); }, [tab, loadActivity]);

  const handleDelete = async (userId) => {
    try { await apiFetch('/admin/users/' + userId, { method: 'DELETE' }); setUsers(prev => prev.filter(u => u.id !== userId)); setDeleteTarget(null); }
    catch (err) { alert('Failed: ' + err.message); }
  };
  const handleUserUpdate = (updated) => { setUsers(prev => prev.map(u => u.id === updated.id ? { ...u, ...updated } : u)); };
  const filtered = users.filter(u => {
    const ms = !search || [u.full_name, u.email, u.company].some(f => f && f.toLowerCase().includes(search.toLowerCase()));
    return (roleFilter === 'all' || u.role === roleFilter) && ms;
  });
  const adminCount = users.filter(u => u.role === 'admin').length;
  const clientCount = users.filter(u => u.role === 'client').length;
  const cardStyle = { background: isDark ? '#131B2E' : '#FFF', border: '1px solid ' + (isDark ? '#1C2A44' : '#E2E8F0'), borderRadius: 14, overflow: 'hidden' };
  const muted = isDark ? '#5A6E87' : '#94A3B8';
  const formatDate = (d) => { try { return new Date(d).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }); } catch(e) { return d; } };

  return (
    <div style={{padding:'28px 32px',maxWidth:1100,margin:'0 auto'}}>
      <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',marginBottom:20}}>
        <div>
          <h1 style={{margin:0,fontSize:24,fontWeight:800,color:isDark?'#E8EDF5':'#0F172A'}}>User Management</h1>
          <p style={{margin:'4px 0 0',fontSize:13,color:isDark?'#5A6E87':'#94A3B8'}}>{users.length} total | {adminCount} admins | {clientCount} clients</p>
        </div>
        <button onClick={() => setShowAddModal(true)} style={{display:'flex',alignItems:'center',gap:8,padding:'10px 18px',borderRadius:10,border:'none',background:'#2563EB',color:'#FFF',fontSize:13,fontWeight:600,cursor:'pointer'}}><UserPlus size={15} /> Add User</button>
      </div>

      <SignupLinkCard isDark={isDark} />

      <SystemDefaultRatesCard isDark={isDark} />

      {/* Tabs */}
      <div style={{display:'flex',gap:4,marginBottom:16,background:isDark?'#0D1320':'#F1F5F9',borderRadius:10,padding:3}}>
        {['users','activity'].map(tb => (
          <button key={tb} onClick={() => setTab(tb)} style={{padding:'8px 18px',borderRadius:8,border:'none',cursor:'pointer',fontSize:13,fontWeight:600,background:tab===tb?(isDark?'#1C2A44':'#FFF'):'transparent',color:tab===tb?(isDark?'#E8EDF5':'#0F172A'):(isDark?'#5A6E87':'#94A3B8'),boxShadow:tab===tb?'0 1px 3px rgba(0,0,0,0.1)':'none'}}>
            {tb === 'users' ? <><Users size={13} style={{verticalAlign:'middle',marginRight:6}} />Users</> : <><Activity size={13} style={{verticalAlign:'middle',marginRight:6}} />Activity Feed</>}
          </button>
        ))}
      </div>

      {/* Activity Tab */}
      {tab === 'activity' && (
        <div style={cardStyle}>
          <div style={{padding:'14px 20px',borderBottom:'1px solid '+(isDark?'#1C2A44':'#E2E8F0'),display:'flex',justifyContent:'space-between',alignItems:'center',gap:12}}>
            <div>
              <div style={{fontSize:14,fontWeight:600,color:isDark?'#E8EDF5':'#0F172A'}}>Recent Activity</div>
              <div style={{fontSize:12,color:isDark?'#5A6E87':'#94A3B8'}}>All client actions across the platform</div>
            </div>
            <button
              onClick={runBackfill}
              disabled={backfilling}
              title="Populate the feed with historical signups, chats, BOQs, variations, and projects"
              style={{
                padding:'7px 14px', borderRadius:8, border:'1px solid '+(isDark?'#1C2A44':'#CBD5E1'),
                background: isDark ? 'transparent' : '#FFFFFF',
                color: isDark ? '#94A3B8' : '#475569',
                fontSize:12, fontWeight:600, cursor: backfilling ? 'not-allowed' : 'pointer',
                opacity: backfilling ? 0.6 : 1, whiteSpace:'nowrap',
              }}
            >
              {backfilling ? 'Backfilling...' : 'Backfill historical events'}
            </button>
          </div>
          {activityLoading ? <div style={{padding:40,textAlign:'center',color:isDark?'#5A6E87':'#94A3B8'}}>Loading...</div> :
          activity.length === 0 ? <div style={{padding:40,textAlign:'center',color:isDark?'#5A6E87':'#94A3B8'}}>No activity yet</div> :
          activity.map((a, i) => {
            const evType = a.event_type || a.action || '';
            const dotColor = evType.includes('boq')||evType.includes('doc')||evType.includes('completed')?'#10B981':evType.includes('login')?'#3B82F6':evType.includes('signup')?'#A855F7':evType.includes('error')?'#EF4444':'#F59E0B';
            return (
            <div key={a.id||i} style={{padding:'10px 20px',borderBottom:'1px solid '+(isDark?'rgba(255,255,255,0.04)':'rgba(0,0,0,0.04)'),display:'flex',justifyContent:'space-between',alignItems:'center'}}>
              <div style={{display:'flex',alignItems:'center',gap:10}}>
                <div style={{width:8,height:8,borderRadius:'50%',flexShrink:0,background:dotColor}}></div>
                <div>
                  <span style={{fontSize:12,fontWeight:600,color:isDark?'#E8EDF5':'#0F172A'}}>{a.user_name||a.full_name||a.email||'System'}</span>
                  <span style={{fontSize:12,color:isDark?'#5A6E87':'#94A3B8',marginLeft:8}}>{a.title||evType}</span>
                  {a.detail && <span style={{fontSize:11,color:isDark?'#3D4A5C':'#CBD5E1',marginLeft:8}}>{a.detail.substring(0,80)}</span>}
                </div>
              </div>
              <div style={{flexShrink:0}}>
                <span style={{fontSize:11,color:isDark?'#3D4A5C':'#CBD5E1'}}>{formatDate(a.created_at)}</span>
              </div>
            </div>
          );})}
        </div>
      )}

      {/* Users Tab */}
      {tab === 'users' && (<>
        <div style={{display:'flex',gap:12,marginBottom:16}}>
          <div style={{flex:1,display:'flex',alignItems:'center',gap:10,padding:'0 14px',borderRadius:10,border:'1px solid '+(isDark?'#1C2A44':'#E2E8F0'),background:isDark?'#0D1320':'#F8FAFC'}}>
            <Search size={15} style={{color:muted}} />
            <input type="text" value={search} onChange={e => setSearch(e.target.value)} placeholder="Search..." style={{flex:1,padding:'10px 0',border:'none',background:'transparent',color:isDark?'#E8EDF5':'#0F172A',fontSize:13,outline:'none'}} />
            {search && <button onClick={() => setSearch('')} style={{background:'none',border:'none',cursor:'pointer',color:muted}}><X size={14} /></button>}
          </div>
          <div style={{display:'flex',gap:3,background:isDark?'#0D1320':'#F1F5F9',borderRadius:10,padding:3}}>
            {['all','admin','client'].map(f => (
              <button key={f} onClick={() => setRoleFilter(f)} style={{padding:'7px 14px',borderRadius:8,border:'none',cursor:'pointer',background:roleFilter===f?'#2563EB':'transparent',color:roleFilter===f?'#FFF':(isDark?'#5A6E87':'#94A3B8'),fontSize:12,fontWeight:600,textTransform:'capitalize'}}>
                {f==='all'?'All ('+users.length+')':f==='admin'?'Admins ('+adminCount+')':'Clients ('+clientCount+')'}
              </button>
            ))}
          </div>
        </div>
        {error && <div style={{background:'rgba(239,68,68,0.1)',borderRadius:10,padding:'12px 16px',marginBottom:16,color:'#EF4444',fontSize:13}}>{error}</div>}
        {loading ? <div style={{textAlign:'center',padding:'50px 0',color:muted}}>Loading...</div> :
         filtered.length === 0 ? <div style={{textAlign:'center',padding:'50px 0',color:muted}}>{search?'No match':'No users'}</div> : (
          <div style={{ ...cardStyle, overflowX: 'auto', WebkitOverflowScrolling: 'touch' }}>
            <table style={{width:'100%',borderCollapse:'collapse', minWidth: 760}}>
              <thead><tr style={{background:isDark?'rgba(37,99,235,0.06)':'#F8FAFC'}}>
                {['User','Company','Plan','Messages','BOQs','Status',''].map(h => (
                  <th key={h} style={{padding:'11px 16px',fontSize:11,fontWeight:700,textTransform:'uppercase',letterSpacing:'0.06em',color:muted,textAlign:h===''?'right':'left',borderBottom:'1px solid '+(isDark?'#1C2A44':'#E2E8F0')}}>{h}</th>
                ))}
              </tr></thead>
              <tbody>
                {filtered.map((user, i) => {
                  const msgsUsed = user.messages_used || 0;
                  const msgRemaining = user.role === 'admin' ? Infinity : (user.message_credits || 0);
                  const msgsTotal = msgsUsed + (Number.isFinite(msgRemaining) ? msgRemaining : 0);
                  const msgPct = msgsTotal > 0 ? Math.min(100, (msgsUsed / msgsTotal) * 100) : 0;
                  const msgBarColor = msgPct >= 90 ? '#EF4444' : msgPct >= 70 ? '#F59E0B' : '#10B981';
                  return (
                    <React.Fragment key={user.id}>
                      <tr id={'user-row-' + user.id} style={{borderBottom:expandedUser===user.id?'none':(i<filtered.length-1?'1px solid '+(isDark?'#1C2A44':'#F1F5F9'):'none'),cursor:'pointer'}}
                        onClick={() => setExpandedUser(expandedUser===user.id?null:user.id)}
                        onMouseEnter={e => { e.currentTarget.style.background = isDark?'rgba(37,99,235,0.04)':'#FAFBFE'; }}
                        onMouseLeave={e => { e.currentTarget.style.background = 'transparent'; }}>
                        <td style={{padding:'12px 16px'}}>
                          <div style={{display:'flex',alignItems:'center',gap:10}}>
                            <div style={{width:36,height:36,borderRadius:'50%',background:user.role==='admin'?'linear-gradient(135deg,#2563EB,#7C3AED)':(isDark?'#1C2A44':'#E2E8F0'),display:'flex',alignItems:'center',justifyContent:'center',color:user.role==='admin'?'#FFF':(isDark?'#5A6E87':'#94A3B8'),fontSize:13,fontWeight:700}}>
                              {user.full_name?user.full_name.split(' ').map(n=>n[0]).join('').toUpperCase().slice(0,2):'??'}
                            </div>
                            <div>
                              <div style={{fontSize:13,fontWeight:600,color:isDark?'#E8EDF5':'#0F172A'}}>{user.full_name} {user.role==='admin'&&<Shield size={11} style={{color:'#2563EB'}} />}</div>
                              <div style={{fontSize:11,color:muted}}>{user.email}</div>
                            </div>
                          </div>
                        </td>
                        <td style={{padding:'12px 16px',fontSize:12,color:isDark?'#94A3B8':'#64748B'}}>{user.company||'-'}</td>
                        <td style={{padding:'12px 16px'}}>
                          <span style={{padding:'3px 9px',borderRadius:6,fontSize:10,fontWeight:700,textTransform:'uppercase',
                            background:user.role==='admin'?'rgba(37,99,235,0.1)':user.plan==='unlimited'?'rgba(8,145,178,0.12)':user.plan==='premium'?'rgba(124,58,237,0.1)':user.plan==='professional'?'rgba(16,185,129,0.1)':user.plan==='custom'?'rgba(245,158,11,0.1)':(isDark?'rgba(148,163,184,0.1)':'#F1F5F9'),
                            color:user.role==='admin'?'#2563EB':user.plan==='unlimited'?'#0891B2':user.plan==='premium'?'#A78BFA':user.plan==='professional'?'#10B981':user.plan==='custom'?'#F59E0B':(isDark?'#94A3B8':'#64748B')}}>
                            {user.role==='admin'?'Admin':(user.plan||'starter')}
                          </span>
                          {user.role !== 'admin' && user.max_plan && ['active', 'trialing', 'past_due'].includes(user.max_plan_status || 'active') && (
                            <span title={(user.max_plan === 'max_visualiser' ? 'AI QS MAX + Visualiser' : 'AI QS MAX') + (user.max_plan_status === 'trialing' ? ', free trial' : ', paid ' + (user.max_plan_interval === 'year' ? 'yearly' : 'monthly')) + (user.max_plan_cancels_at ? ' — cancelled' : '')}
                              style={{marginLeft:6,padding:'3px 9px',borderRadius:6,fontSize:10,fontWeight:700,textTransform:'uppercase',background:'rgba(245,158,11,0.12)',color:'#D97706',whiteSpace:'nowrap'}}>
                              {user.max_plan === 'max_visualiser' ? 'MAX+V' : 'MAX'}{user.max_plan_interval === 'year' ? ' · yr' : ''}{user.max_plan_status === 'trialing' ? ' · trial' : ''}{user.max_plan_cancels_at ? ' · ending' : ''}
                            </span>
                          )}
                        </td>
                        {/* Message usage bar in table */}
                        <td style={{padding:'12px 16px',minWidth:120}}>
                          {user.role === 'admin' ? (
                            <span style={{fontSize:11,color:muted}}>Unlimited</span>
                          ) : (
                            <div>
                              <div style={{display:'flex',justifyContent:'space-between',marginBottom:3,gap:8}}>
                                <span style={{fontSize:11,fontWeight:700,color:(user.message_credits||0)<=0?'#EF4444':(isDark?'#E8EDF5':'#0F172A')}}>{user.message_credits||0} left</span>
                                <span style={{fontSize:10,color:muted}}>{msgsUsed} used</span>
                              </div>
                              {msgsTotal > 0 && (
                                <div style={{height:5,borderRadius:3,background:isDark?'#1C2A44':'#E2E8F0',overflow:'hidden',width:100}}>
                                  <div style={{width:msgPct+'%',height:'100%',borderRadius:3,background:msgBarColor}} />
                                </div>
                              )}
                            </div>
                          )}
                        </td>
                        {/* BOQ credits — single spendable balance left */}
                        <td style={{padding:'12px 16px',minWidth:100}}>
                          {(()=>{
                            if (user.role === 'admin') return <span style={{fontSize:11,color:muted}}>Unlimited</span>;
                            const docsUsed = user.docs_used || 0;
                            // Unlimited plan — nothing is deducted; show the lifetime count only.
                            if (user.plan === 'unlimited' || user.boq_unlimited) return (
                              <div style={{display:'flex',justifyContent:'space-between',gap:8}}>
                                <span style={{fontSize:11,fontWeight:700,color:'#0891B2'}}>Unlimited</span>
                                <span style={{fontSize:10,color:muted}}>{docsUsed} used</span>
                              </div>
                            );
                            // Spendable BOQ balance (free + bonus) — the number that
                            // ticks down on use and up on top-up/purchase.
                            const remaining = user.boq_remaining != null
                              ? user.boq_remaining
                              : (user.free_credits || 0) + (user.bonus_docs || 0);
                            const granted = docsUsed + remaining;
                            const pct = granted > 0 ? Math.min(100, (docsUsed / granted) * 100) : 0;
                            const barColor = pct >= 90 ? '#EF4444' : pct >= 70 ? '#F59E0B' : '#10B981';
                            return (
                              <div>
                                <div style={{display:'flex',justifyContent:'space-between',marginBottom:3,gap:8}}>
                                  <span style={{fontSize:11,fontWeight:700,color:remaining<=0?'#EF4444':(isDark?'#E8EDF5':'#0F172A')}}>{remaining} left</span>
                                  <span style={{fontSize:10,color:muted}}>{docsUsed} used</span>
                                </div>
                                {granted > 0 && (
                                  <div style={{height:5,borderRadius:3,background:isDark?'#1C2A44':'#E2E8F0',overflow:'hidden',width:100}}>
                                    <div style={{width:pct+'%',height:'100%',borderRadius:3,background:barColor}} />
                                  </div>
                                )}
                              </div>
                            );
                          })()}
                        </td>
                        <td style={{padding:'12px 16px'}}>
                          <span style={{padding:'3px 9px',borderRadius:6,fontSize:10,fontWeight:700,background:user.suspended?'rgba(239,68,68,0.1)':'rgba(16,185,129,0.1)',color:user.suspended?'#EF4444':'#10B981'}}>
                            {user.suspended?'Suspended':'Active'}
                          </span>
                        </td>
                        <td style={{padding:'12px 16px',textAlign:'right'}}>
                          <div style={{display:'flex',gap:6,justifyContent:'flex-end'}} onClick={e => e.stopPropagation()}>
                            <button onClick={() => setExpandedUser(expandedUser===user.id?null:user.id)}
                              style={{padding:'5px 10px',borderRadius:6,border:'1px solid '+(isDark?'#1C2A44':'#E2E8F0'),background:expandedUser===user.id?'rgba(37,99,235,0.1)':'transparent',cursor:'pointer',color:expandedUser===user.id?'#2563EB':muted,display:'flex',alignItems:'center',gap:4,fontSize:11,fontWeight:600}}>
                              <ChevronDown size={13} style={{transform:expandedUser===user.id?'rotate(180deg)':'rotate(0)',transition:'transform 0.2s'}} /> Manage
                            </button>
                            {user.role!=='admin'&&<button onClick={() => setDeleteTarget(user)} style={{padding:'5px 7px',borderRadius:6,border:'1px solid '+(isDark?'#1C2A44':'#E2E8F0'),background:'transparent',cursor:'pointer',color:muted,display:'flex',alignItems:'center'}}><Trash2 size={13} /></button>}
                          </div>
                        </td>
                      </tr>
                      {expandedUser===user.id&&(
                        <tr><td colSpan={7} style={{padding:0}}>
                          <UserActionPanel user={user} isDark={isDark} onUpdate={handleUserUpdate} onClose={() => setExpandedUser(null)} openRates={focusRates && focusUserId === user.id} />
                        </td></tr>
                      )}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </>)}

      <AddUserModal isOpen={showAddModal} onClose={() => setShowAddModal(false)} onUserAdded={u => { setUsers(prev => [u, ...prev]); }} isDark={isDark} />
      {deleteTarget && (
        <div className="modal-overlay" style={{background:'rgba(0,0,0,0.6)'}}>
          <div className="modal-card" style={{background:isDark?'#131B2E':'#FFF',padding:28,maxWidth:400,border:'1px solid '+(isDark?'#1C2A44':'#E2E8F0'),textAlign:'center'}}>
            <h3 style={{margin:'0 0 8px',fontSize:17,fontWeight:700,color:isDark?'#E8EDF5':'#0F172A'}}>Delete {deleteTarget.full_name}?</h3>
            <p style={{margin:'0 0 20px',fontSize:13,color:'#EF4444'}}>Deletes all data. Cannot be undone.</p>
            <div style={{display:'flex',gap:10}}>
              <button onClick={() => setDeleteTarget(null)} style={{flex:1,padding:11,borderRadius:10,border:'1px solid '+(isDark?'#1C2A44':'#E2E8F0'),background:'transparent',color:muted,fontSize:13,fontWeight:600,cursor:'pointer'}}>Cancel</button>
              <button onClick={() => handleDelete(deleteTarget.id)} style={{flex:1,padding:11,borderRadius:10,border:'none',background:'#EF4444',color:'#FFF',fontSize:13,fontWeight:600,cursor:'pointer'}}>Delete</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
