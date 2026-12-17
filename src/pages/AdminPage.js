import React, { useState, useEffect, useCallback } from 'react';
import { useTheme } from '../context/ThemeContext';
import { useLocation } from 'react-router-dom';
import { apiFetch, getToken, resolveUrl } from '../utils/api';
import { saveBlob, saveText } from '../native/saveFile';
import StorageTab from '../components/admin/StorageTab';
import ChatLearningTab from '../components/admin/ChatLearningTab';
import ReferralsTab from '../components/admin/ReferralsTab';
import AnnouncementsTab from '../components/admin/AnnouncementsTab';
import PromoPushPanel from '../components/admin/PromoPushPanel';
import { ClientsIcon, FileTextIcon, PoundIcon, ZapIcon, KeyIcon, CheckCircleIcon, XCircleIcon, XIcon, EditIcon, MailIcon, TrashIcon, AlertTriangleIcon, BookIcon, InboxIcon, UploadIcon, SearchIcon, CheckIcon, UserIcon, ClipboardIcon, CreditCardIcon, PaperclipIcon, BarChartIcon, InfoIcon, RefreshIcon } from '../components/Icons';

const PLAN_OPTIONS = [
  { value: 'starter', label: 'Starter (PAYG)', quota: 0 },
  { value: 'professional', label: 'Professional', quota: 10 },
  { value: 'premium', label: 'Premium', quota: 20 },
  { value: 'unlimited', label: 'Unlimited', quota: 0 }, // unlimited BOQs + 1000 messages granted on apply
  { value: 'custom', label: 'Custom', quota: 999 },
];

const SYSTEM_SERVICES = [
  { label: 'Pipedream API', status: 'operational', uptime: '99.8%' },
  { label: 'Atlas AI Engine', status: 'operational', uptime: '99.5%' },
  { label: 'Google Drive Sync', status: 'operational', uptime: '100%' },
  { label: 'Rate Library', status: 'operational', uptime: '100%' },
];

function StatCard({ label, value, sub, icon, t }) {
  const Ico = icon;
  return (
    <div style={{ background: t.card, border: '1px solid ' + t.border, borderRadius: 14, padding: '22px 18px', boxShadow: t.shadowSm }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
        <span style={{ fontSize: 24 }}>{Ico && <Ico size={24} />}</span>
        {sub && <span style={{ fontSize: 11, color: t.textMuted }}>{sub}</span>}
      </div>
      <div style={{ fontSize: 24, fontWeight: 700, color: t.text }}>{value}</div>
      <div style={{ fontSize: 12, color: t.textMuted, marginTop: 2 }}>{label}</div>
    </div>
  );
}

// ═══════════════════════════════════════════════════
// OVERVIEW TAB
// ═══════════════════════════════════════════════════

function OverviewTab({ t }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 12 }}>
        <StatCard icon={ClientsIcon} label="Total Clients" value="8" sub="4 Pro" t={t} />
        <StatCard icon={FileTextIcon} label="Drawings Processed" value="116" sub="this month" t={t} />
        <StatCard icon={PoundIcon} label="Revenue" value="£14,400" sub="all time" t={t} />
        <StatCard icon={ZapIcon} label="Avg Processing" value="4.2 min" sub="per drawing" t={t} />
      </div>
      <div style={{ background: t.card, border: '1px solid ' + t.border, borderRadius: 14, padding: 20, boxShadow: t.shadowSm }}>
        <h3 style={{ fontSize: 15, fontWeight: 600, color: t.text, margin: '0 0 14px' }}>System Health</h3>
        {SYSTEM_SERVICES.map((svc, i) => (
          <div key={i} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '10px 0', borderBottom: i < SYSTEM_SERVICES.length - 1 ? '1px solid ' + t.border : 'none' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <span style={{ width: 8, height: 8, borderRadius: '50%', background: svc.status === 'operational' ? t.success : t.warning }} />
              <span style={{ fontSize: 13, color: t.text }}>{svc.label}</span>
            </div>
            <span style={{ fontSize: 12, color: t.textMuted }}>{svc.uptime} uptime</span>
          </div>
        ))}
      </div>
    </div>
  );
}

// ═══════════════════════════════════════════════════
// CLIENTS TAB
// ═══════════════════════════════════════════════════

function ClientsTab({ t }) {
  const [users, setUsers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [editingId, setEditingId] = useState(null);
  const [editPlan, setEditPlan] = useState('');
  const [editQuota, setEditQuota] = useState('');
  const [saving, setSaving] = useState(false);
  const [showAddForm, setShowAddForm] = useState(false);
  const [addForm, setAddForm] = useState({ email: '', fullName: '', company: '', phone: '' });
  const [addError, setAddError] = useState('');
  const [adding, setAdding] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(null);
  const [deleting, setDeleting] = useState(false);
  const [actionMsg, setActionMsg] = useState(null);

  // Reset password modal state
  const [showResetModal, setShowResetModal] = useState(false);
  const [resetTarget, setResetTarget] = useState(null);
  const [resetPassword, setResetPassword] = useState('Welcome123!');
  const [resetting, setResetting] = useState(false);

  useEffect(() => { loadUsers(); }, []);
  function loadUsers() { setLoading(true); apiFetch('/admin/users').then(r => setUsers(r.users || r || [])).catch(console.error).finally(() => setLoading(false)); }
  function showMsg(text, type = 'success') { setActionMsg({ text, type }); setTimeout(() => setActionMsg(null), 4000); }

  async function handleAddUser(e) {
    e.preventDefault(); setAddError('');
    if (!addForm.email || !addForm.fullName) { setAddError('Email and full name are required'); return; }
    setAdding(true);
    try {
      const newUser = await apiFetch('/admin/users', { method: 'POST', body: JSON.stringify({ email: addForm.email, fullName: addForm.fullName, company: addForm.company, phone: addForm.phone, sendInvite: true }) });
      setUsers(prev => [...prev, { ...newUser, plan: 'starter', planLabel: 'PAYG', quota: 0, used: 0, remaining: 0, atLimit: false }]);
      setShowAddForm(false); setAddForm({ email: '', fullName: '', company: '', phone: '' });
      if (newUser.emailSent) {
        showMsg('Invite emailed to ' + (newUser.email || addForm.email));
      } else if (newUser.magicUrl) {
        const copied = await navigator.clipboard.writeText(newUser.magicUrl).then(() => true).catch(() => false);
        showMsg(copied ? 'User created — invite link copied to clipboard (email not configured)' : 'User created — check console for invite link');
      } else {
        showMsg((newUser.fullName || newUser.email) + ' added successfully');
      }
    } catch (err) { setAddError(err.message || 'Failed to add user'); } finally { setAdding(false); }
  }

  async function handleDelete(userId) {
    setDeleting(true);
    try { await apiFetch('/admin/users/' + userId, { method: 'DELETE' }); setUsers(prev => prev.filter(u => u.id !== userId)); setConfirmDelete(null); showMsg('User deleted'); }
    catch (err) { alert('Failed to delete: ' + err.message); } finally { setDeleting(false); }
  }

  function handleResetPassword(user) {
    setResetTarget(user);
    setResetPassword('Welcome123!');
    setShowResetModal(true);
  }

  async function confirmResetPassword() {
    if (!resetPassword || resetPassword.length < 6) { alert('Password must be at least 6 characters'); return; }
    setResetting(true);
    try {
      await apiFetch('/admin/users/' + resetTarget.id + '/password', { method: 'PUT', body: JSON.stringify({ password: resetPassword }) });
      showMsg('Password reset for ' + (resetTarget.fullName || resetTarget.email) + ' — they will be prompted to set a new one on login');
      setShowResetModal(false);
      setResetTarget(null);
    } catch (err) {
      alert('Failed: ' + err.message);
    } finally {
      setResetting(false);
    }
  }

  async function handleSendMagicLink(user) {
    try {
      const result = await apiFetch('/admin/users/' + user.id + '/magic-link', { method: 'POST' });
      if (result.emailSent) { showMsg('Magic link emailed to ' + user.email); }
      else if (result.magicUrl) {
        const copied = await navigator.clipboard.writeText(result.magicUrl).then(() => true).catch(() => false);
        if (copied) showMsg('Magic link copied to clipboard');
        else prompt('Magic link (copy this):', result.magicUrl);
      }
    } catch (err) { alert('Failed: ' + err.message); }
  }

  async function handleSyncStripe(user) {
    if (!window.confirm(`Sync ${user.full_name || user.email} from Stripe? This will update their plan and billing cycle from their active subscription.`)) return;
    try {
      const result = await apiFetch('/admin/users/' + user.id + '/sync-stripe', { method: 'POST' });
      showMsg(`Synced: ${result.plan} plan, billing cycle: ${new Date(result.billing_cycle_start).toLocaleDateString('en-GB')}`);
      loadUsers();
    } catch (err) { alert('Sync failed: ' + err.message); }
  }

  function startEdit(user) { setEditingId(user.id); setEditPlan(user.plan || 'starter'); setEditQuota(user.quota || 0); }
  function cancelEdit() { setEditingId(null); }

  async function savePlan(userId) {
    setSaving(true);
    try {
      const result = await apiFetch('/admin/users/' + userId + '/plan', { method: 'PUT', body: JSON.stringify({ plan: editPlan, monthlyQuota: parseInt(editQuota) || 0 }) });
      setUsers(prev => prev.map(u => u.id === userId ? { ...u, plan: result.plan, planLabel: result.planLabel, quota: result.quota, used: result.used, remaining: result.remaining } : u));
      setEditingId(null); showMsg('Plan updated');
    } catch (err) { alert('Failed: ' + err.message); } finally { setSaving(false); }
  }

  function handlePlanChange(value) { setEditPlan(value); const p = PLAN_OPTIONS.find(p => p.value === value); if (p) setEditQuota(p.quota); }

  // Inline message-allowance save, straight from the row — no need to open an
  // edit panel. Keeps the user's current plan, just changes monthly_quota.
  async function saveQuotaInline(user, value) {
    const q = parseInt(value);
    if (isNaN(q) || q === (user.quota || 0)) return;
    try {
      const result = await apiFetch('/admin/users/' + user.id + '/plan', {
        method: 'PUT',
        body: JSON.stringify({ plan: user.plan || 'starter', monthlyQuota: q }),
      });
      setUsers(prev => prev.map(u => u.id === user.id ? { ...u, quota: result.quota, used: result.used, remaining: result.remaining } : u));
      showMsg((user.fullName || user.email) + ': messages set to ' + q + '/mo');
    } catch (err) { alert('Failed to update messages: ' + err.message); }
  }

  const planBadge = (plan) => {
    const s = { starter: { bg: t.surfaceHover, color: t.textMuted, label: 'PAYG' }, professional: { bg: t.warningBg, color: t.warning, label: 'Pro' }, premium: { bg: 'rgba(124,58,237,0.1)', color: '#A78BFA', label: 'Premium' }, unlimited: { bg: 'rgba(8,145,178,0.12)', color: '#0891B2', label: 'Unlimited' }, custom: { bg: t.goldBg, color: t.gold, label: 'Custom' } }[plan] || { bg: t.surfaceHover, color: t.textMuted, label: 'PAYG' };
    return <span style={{ padding: '3px 10px', borderRadius: 6, fontSize: 11, fontWeight: 600, background: s.bg, color: s.color, textTransform: 'uppercase', letterSpacing: '0.03em' }}>{s.label}</span>;
  };

  const inputStyle = { padding: '9px 12px', borderRadius: 8, fontSize: 13, background: t.inputBg || t.surface, border: '1px solid ' + t.border, color: t.text, outline: 'none', width: '100%' };

  if (loading) return <div style={{ textAlign: 'center', padding: 40, color: t.textMuted }}>Loading clients...</div>;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>

      {/* Reset Password Modal */}
      {showResetModal && resetTarget && (
        <div className="modal-overlay" style={{ background: 'rgba(0,0,0,0.6)' }}>
          <div className="modal-card" style={{ background: t.card, border: '1px solid ' + t.border, padding: 28, width: 360, boxShadow: '0 20px 60px rgba(15,23,42,0.22)' }}>
            <h3 style={{ fontSize: 16, fontWeight: 700, color: t.text, margin: '0 0 6px', display: 'flex', alignItems: 'center', gap: 6 }}><KeyIcon size={16} /> Reset Password</h3>
            <p style={{ fontSize: 13, color: t.textMuted, margin: '0 0 18px', lineHeight: 1.5 }}>
              Setting a new password for <strong style={{ color: t.text }}>{resetTarget.fullName || resetTarget.email}</strong>. They will be prompted to change it on next login.
            </p>
            <div style={{ marginBottom: 16 }}>
              <label style={{ fontSize: 11, color: t.textMuted, display: 'block', marginBottom: 4 }}>New Password</label>
              <input
                type="text"
                value={resetPassword}
                onChange={e => setResetPassword(e.target.value)}
                style={{ width: '100%', padding: '9px 12px', borderRadius: 8, fontSize: 13, background: t.inputBg || t.surface, border: '1px solid ' + t.border, color: t.text, outline: 'none', boxSizing: 'border-box' }}
                autoFocus
              />
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                onClick={confirmResetPassword}
                disabled={resetting}
                style={{ flex: 1, padding: '9px', borderRadius: 8, fontSize: 13, fontWeight: 600, background: t.accent || '#F59E0B', color: '#0F172A', border: 'none', cursor: 'pointer', opacity: resetting ? 0.6 : 1 }}
              >
                {resetting ? 'Saving...' : 'Reset Password'}
              </button>
              <button
                onClick={() => { setShowResetModal(false); setResetTarget(null); }}
                style={{ padding: '9px 16px', borderRadius: 8, fontSize: 13, background: 'transparent', color: t.textMuted, border: '1px solid ' + t.border, cursor: 'pointer' }}
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {actionMsg && <div style={{ padding: '10px 16px', borderRadius: 10, fontSize: 13, fontWeight: 500, background: actionMsg.type === 'success' ? (t.successBg || 'rgba(16,185,129,0.1)') : 'rgba(239,68,68,0.1)', color: actionMsg.type === 'success' ? (t.success || '#10B981') : '#EF4444', border: '1px solid ' + (actionMsg.type === 'success' ? (t.success || '#10B981') + '30' : '#EF444430') }}>{actionMsg.type === 'success' ? <CheckCircleIcon size={16} style={{ verticalAlign: 'middle' }} /> : <XCircleIcon size={16} style={{ verticalAlign: 'middle' }} />} {actionMsg.text}</div>}

      <div style={{ background: t.card, border: '1px solid ' + t.border, borderRadius: 14, overflow: 'hidden', boxShadow: t.shadowSm }}>
        <div style={{ padding: '18px 20px', borderBottom: '1px solid ' + t.border, display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <h3 style={{ fontSize: 15, fontWeight: 600, color: t.text, margin: 0 }}>Client Plans & Usage</h3>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span style={{ fontSize: 12, color: t.textMuted }}>{users.length} clients</span>
            <button onClick={() => setShowAddForm(!showAddForm)} style={{ padding: '7px 14px', borderRadius: 8, fontSize: 12, fontWeight: 600, background: showAddForm ? t.surfaceHover : (t.accent || '#F59E0B'), color: showAddForm ? t.textSecondary : '#fff', border: showAddForm ? '1px solid ' + t.border : 'none', cursor: 'pointer' }}>{showAddForm ? <><XIcon size={12} style={{ verticalAlign: 'middle' }} /> Cancel</> : '+ Add Client'}</button>
          </div>
        </div>

        {showAddForm && (
          <form onSubmit={handleAddUser} style={{ padding: '16px 20px', borderBottom: '1px solid ' + t.border, background: t.surfaceHover || t.surface }}>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginBottom: 10 }}>
              <div><label style={{ fontSize: 11, color: t.textMuted, display: 'block', marginBottom: 4 }}>Full Name *</label><input style={inputStyle} placeholder="e.g. John Smith" value={addForm.fullName} onChange={e => setAddForm(p => ({ ...p, fullName: e.target.value }))} /></div>
              <div><label style={{ fontSize: 11, color: t.textMuted, display: 'block', marginBottom: 4 }}>Email *</label><input style={inputStyle} type="email" placeholder="john@example.com" value={addForm.email} onChange={e => setAddForm(p => ({ ...p, email: e.target.value }))} /></div>
              <div><label style={{ fontSize: 11, color: t.textMuted, display: 'block', marginBottom: 4 }}>Company</label><input style={inputStyle} placeholder="Company name" value={addForm.company} onChange={e => setAddForm(p => ({ ...p, company: e.target.value }))} /></div>
              <div><label style={{ fontSize: 11, color: t.textMuted, display: 'block', marginBottom: 4 }}>Phone</label><input style={inputStyle} placeholder="+44 7..." value={addForm.phone} onChange={e => setAddForm(p => ({ ...p, phone: e.target.value }))} /></div>
            </div>
            <p style={{ fontSize: 12, color: t.textMuted, margin: '0 0 10px', lineHeight: 1.4 }}>They'll receive an email to set up their password and access the portal.</p>
            {addError && <div style={{ fontSize: 12, color: '#EF4444', marginBottom: 8 }}>{addError}</div>}
            <button type="submit" disabled={adding} style={{ padding: '9px 20px', borderRadius: 8, fontSize: 13, fontWeight: 600, background: t.accent || '#F59E0B', color: '#fff', border: 'none', cursor: 'pointer', opacity: adding ? 0.6 : 1 }}>{adding ? 'Creating & Sending Invite...' : 'Create User & Send Invite'}</button>
          </form>
        )}

        {users.map((user, i) => {
          const isEditing = editingId === user.id;
          const isDeleting = confirmDelete === user.id;
          const pct = user.quota > 0 ? Math.min(100, (user.used / user.quota) * 100) : 0;
          const barColor = user.atLimit ? '#EF4444' : pct >= 80 ? '#F59E0B' : '#10B981';
          return (
            <div key={user.id} style={{ padding: '16px 20px', borderBottom: i < users.length - 1 ? '1px solid ' + t.border : 'none', background: isEditing ? (t.surfaceHover || t.surface) : isDeleting ? 'rgba(239,68,68,0.05)' : 'transparent' }}>
              {isDeleting && (
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '10px 14px', marginBottom: 10, borderRadius: 8, background: 'rgba(239,68,68,0.08)', border: '1px solid rgba(239,68,68,0.2)' }}>
                  <span style={{ fontSize: 13, color: '#EF4444' }}><AlertTriangleIcon size={14} style={{ verticalAlign: 'middle' }} /> Delete <strong>{user.fullName || user.email}</strong>?</span>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <button onClick={() => handleDelete(user.id)} disabled={deleting} style={{ padding: '5px 14px', borderRadius: 6, fontSize: 11, fontWeight: 600, background: '#EF4444', color: '#fff', border: 'none', cursor: 'pointer' }}>{deleting ? '...' : 'Yes, Delete'}</button>
                    <button onClick={() => setConfirmDelete(null)} style={{ padding: '5px 14px', borderRadius: 6, fontSize: 11, background: t.surfaceHover, color: t.textSecondary, border: '1px solid ' + t.border, cursor: 'pointer' }}>Cancel</button>
                  </div>
                </div>
              )}
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 12, flex: 1, minWidth: 200 }}>
                  <div style={{ width: 36, height: 36, borderRadius: 10, background: t.accentGlow, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 14, fontWeight: 700, color: t.accentLight, flexShrink: 0 }}>{(user.fullName || '?')[0].toUpperCase()}</div>
                  <div>
                    <div style={{ fontSize: 13, fontWeight: 600, color: t.text }}>{user.fullName}</div>
                    <div style={{ fontSize: 12, color: t.textMuted }}>{user.email}</div>
                    {user.company && <div style={{ fontSize: 11, color: t.textDim }}>{user.company}</div>}
                  </div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 14, minWidth: 260 }}>
                  {isEditing ? (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <select value={editPlan} onChange={e => handlePlanChange(e.target.value)} style={{ padding: '6px 10px', borderRadius: 6, fontSize: 12, background: t.inputBg || t.surface, border: '1px solid ' + t.border, color: t.text }}>{PLAN_OPTIONS.map(p => <option key={p.value} value={p.value}>{p.label}</option>)}</select>
                      <input type="number" inputMode="decimal" value={editQuota} onChange={e => setEditQuota(e.target.value)} style={{ width: 60, padding: '6px 8px', borderRadius: 6, fontSize: 12, background: t.inputBg || t.surface, border: '1px solid ' + t.border, color: t.text, textAlign: 'center' }} /><span style={{ fontSize: 11, color: t.textMuted }}>/mo</span>
                    </div>
                  ) : (
                    <>{planBadge(user.plan)}<label title="Monthly AI message allowance" style={{ display: 'flex', alignItems: 'center', gap: 4 }}><span style={{ fontSize: 11, color: t.textMuted }}>Msgs</span><input type="number" inputMode="decimal" min={0} defaultValue={user.quota || 0} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); saveQuotaInline(user, e.target.value); e.target.blur(); } }} onBlur={e => saveQuotaInline(user, e.target.value)} style={{ width: 56, padding: '5px 6px', borderRadius: 6, fontSize: 12, background: t.inputBg || t.surface, border: '1px solid ' + t.border, color: t.text, textAlign: 'center' }} /><span style={{ fontSize: 11, color: t.textMuted }}>/mo</span></label>{user.quota > 0 ? <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 140 }}><div style={{ flex: 1, height: 6, borderRadius: 4, background: t.surfaceHover, overflow: 'hidden' }}><div style={{ width: pct + '%', height: '100%', borderRadius: 4, background: barColor }} /></div><span style={{ fontSize: 11, color: t.textMuted, whiteSpace: 'nowrap' }}>{user.used}/{user.quota}</span></div> : <span style={{ fontSize: 11, color: t.textMuted }}>{user.used || 0} projects this month</span>}</>
                  )}
                </div>
                <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                  {isEditing ? (
                    <><button onClick={() => savePlan(user.id)} disabled={saving} style={{ padding: '6px 14px', borderRadius: 6, fontSize: 11, fontWeight: 600, background: t.success, color: '#fff', border: 'none', cursor: 'pointer' }}>{saving ? '...' : 'Save'}</button><button onClick={cancelEdit} style={{ padding: '6px 14px', borderRadius: 6, fontSize: 11, background: t.surfaceHover, color: t.textSecondary, border: '1px solid ' + t.border, cursor: 'pointer' }}>Cancel</button></>
                  ) : (
                    <><button onClick={() => startEdit(user)} style={{ padding: '6px 10px', borderRadius: 6, fontSize: 11, background: t.surfaceHover, color: t.textSecondary, border: '1px solid ' + t.border, cursor: 'pointer' }}><EditIcon size={12} style={{ verticalAlign: 'middle' }} /> Plan</button><button onClick={() => handleResetPassword(user)} style={{ padding: '6px 10px', borderRadius: 6, fontSize: 11, background: t.surfaceHover, color: t.textSecondary, border: '1px solid ' + t.border, cursor: 'pointer' }}><KeyIcon size={12} style={{ verticalAlign: 'middle' }} /> Reset</button><button onClick={() => handleSendMagicLink(user)} style={{ padding: '6px 10px', borderRadius: 6, fontSize: 11, background: 'rgba(37,99,235,0.08)', color: '#60A5FA', border: '1px solid rgba(37,99,235,0.2)', cursor: 'pointer' }}><MailIcon size={12} style={{ verticalAlign: 'middle' }} /> Link</button><button onClick={() => handleSyncStripe(user)} style={{ padding: '6px 10px', borderRadius: 6, fontSize: 11, background: 'rgba(124,58,237,0.08)', color: '#A78BFA', border: '1px solid rgba(124,58,237,0.2)', cursor: 'pointer' }} title="Sync plan & billing cycle from Stripe">Sync</button><button onClick={() => setConfirmDelete(user.id)} style={{ padding: '6px 10px', borderRadius: 6, fontSize: 11, background: 'rgba(239,68,68,0.06)', color: '#F87171', border: '1px solid rgba(239,68,68,0.15)', cursor: 'pointer' }}><TrashIcon size={12} /></button></>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ═══════════════════════════════════════════════════
// RATES TAB — COLLAPSIBLE TRADE ACCORDION
// ═══════════════════════════════════════════════════

function RatesTab({ t }) {
  const [libraries, setLibraries] = useState([]);
  const [rates, setRates] = useState([]);
  const [trades, setTrades] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadingRates, setLoadingRates] = useState(false);
  const [selectedLib, setSelectedLib] = useState('');
  const [search, setSearch] = useState('');
  const [openTrades, setOpenTrades] = useState({});
  const [editingId, setEditingId] = useState(null);
  const [editData, setEditData] = useState({});
  const [saving, setSaving] = useState(false);
  const [showAdd, setShowAdd] = useState(false);
  const [addData, setAddData] = useState({ code: '', trade: '', description: '', unit: '', labour_rate: '', material_rate: '', notes: '' });
  const [addError, setAddError] = useState('');
  const [msg, setMsg] = useState(null);

  function flash(text, type) { setMsg({ text, type: type || 'success' }); setTimeout(() => setMsg(null), 3500); }

  useEffect(() => {
    apiFetch('/admin/rate-libraries').then(libs => { setLibraries(libs); if (libs.length > 0) setSelectedLib(libs[0].id); }).catch(console.error).finally(() => setLoading(false));
  }, []);

  const loadRates = useCallback(() => {
    if (!selectedLib) return;
    setLoadingRates(true);
    const params = new URLSearchParams({ library_id: selectedLib, page: 1, limit: 9999 });
    if (search) params.set('search', search);
    apiFetch('/admin/rates?' + params).then(data => {
      setRates(data.rates || []);
      setTrades(data.trades || []);
    }).catch(console.error).finally(() => setLoadingRates(false));
  }, [selectedLib, search]);

  useEffect(() => { loadRates(); }, [loadRates]);

  function toggleTrade(trade) { setOpenTrades(prev => ({ ...prev, [trade]: !prev[trade] })); }
  function expandAll() { const all = {}; trades.forEach(tr => { all[tr] = true; }); setOpenTrades(all); }
  function collapseAll() { setOpenTrades({}); }

  const grouped = {};
  rates.forEach(r => { if (!grouped[r.trade]) grouped[r.trade] = []; grouped[r.trade].push(r); });
  const tradeKeys = Object.keys(grouped).sort();

  function startEdit(rate) { setEditingId(rate.id); setEditData({ code: rate.code, trade: rate.trade, description: rate.description, unit: rate.unit, labour_rate: rate.labour_rate, material_rate: rate.material_rate, notes: rate.notes || '' }); }
  async function saveEdit(id) { setSaving(true); try { const u = await apiFetch('/admin/rates/' + id, { method: 'PUT', body: JSON.stringify(editData) }); setRates(prev => prev.map(r => r.id === id ? { ...r, ...u } : r)); setEditingId(null); flash('Rate updated'); } catch (err) { alert('Save failed: ' + err.message); } finally { setSaving(false); } }
  async function deleteRate(id) { if (!window.confirm('Delete this rate?')) return; try { await apiFetch('/admin/rates/' + id, { method: 'DELETE' }); setRates(prev => prev.filter(r => r.id !== id)); flash('Rate deleted'); } catch (err) { alert('Delete failed: ' + err.message); } }
  async function handleAddRate() {
    setAddError(''); if (!addData.code || !addData.trade || !addData.description || !addData.unit) { setAddError('Code, trade, description and unit required'); return; }
    try { const nr = await apiFetch('/admin/rates', { method: 'POST', body: JSON.stringify({ ...addData, library_id: selectedLib }) }); setRates(prev => [nr, ...prev]); setShowAdd(false); setAddData({ code: '', trade: '', description: '', unit: '', labour_rate: '', material_rate: '', notes: '' }); flash('Rate added'); } catch (err) { setAddError(err.message); }
  }
  async function handleExport() {
    try { const data = await apiFetch('/admin/rates/export/' + selectedLib); await saveText(JSON.stringify(data, null, 2), 'rate-library-export.json', 'application/json'); flash('Exported ' + data.count + ' rates'); } catch (err) { alert('Export failed: ' + err.message); }
  }
  function handleImport() {
    const input = document.createElement('input'); input.type = 'file'; input.accept = '.json';
    input.onchange = async (e) => { const file = e.target.files[0]; if (!file) return; try { const text = await file.text(); const parsed = JSON.parse(text); const arr = parsed.rates || parsed; if (!Array.isArray(arr)) { alert('Invalid format'); return; } const result = await apiFetch('/admin/rates/import', { method: 'POST', body: JSON.stringify({ library_id: selectedLib, rates: arr }) }); flash('Imported ' + result.imported + ' rates'); loadRates(); } catch (err) { alert('Import failed: ' + err.message); } };
    input.click();
  }

  const iS = { padding: '7px 10px', borderRadius: 6, fontSize: 12, background: t.inputBg || t.surface, border: '1px solid ' + t.border, color: t.text, outline: 'none' };
  if (loading) return <div style={{ textAlign: 'center', padding: 40, color: t.textMuted }}>Loading rate libraries...</div>;
  const selLib = libraries.find(l => l.id === selectedLib);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {msg && <div style={{ padding: '10px 16px', borderRadius: 10, fontSize: 13, fontWeight: 500, background: msg.type === 'success' ? 'rgba(16,185,129,0.1)' : 'rgba(239,68,68,0.1)', color: msg.type === 'success' ? '#10B981' : '#EF4444' }}>{msg.type === 'success' ? <CheckCircleIcon size={16} style={{ verticalAlign: 'middle' }} /> : <XCircleIcon size={16} style={{ verticalAlign: 'middle' }} />} {msg.text}</div>}
      <div style={{ background: t.card, border: '1px solid ' + t.border, borderRadius: 14, padding: '16px 20px', boxShadow: t.shadowSm }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span style={{ fontSize: 18 }}><BookIcon size={18} /></span>
            <select value={selectedLib} onChange={e => { setSelectedLib(e.target.value); }} style={{ ...iS, fontSize: 13, fontWeight: 600, minWidth: 200 }}>{libraries.map(lib => <option key={lib.id} value={lib.id}>{lib.name} ({lib.item_count} items)</option>)}</select>
            {selLib && <span style={{ fontSize: 11, color: t.textMuted }}>{selLib.version} • {selLib.region}</span>}
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            <button onClick={handleExport} style={{ padding: '7px 14px', borderRadius: 7, fontSize: 11, fontWeight: 600, background: t.surfaceHover, color: t.textSecondary, border: '1px solid ' + t.border, cursor: 'pointer' }}><InboxIcon size={12} style={{ verticalAlign: 'middle' }} /> Export</button>
            <button onClick={handleImport} style={{ padding: '7px 14px', borderRadius: 7, fontSize: 11, fontWeight: 600, background: t.surfaceHover, color: t.textSecondary, border: '1px solid ' + t.border, cursor: 'pointer' }}><UploadIcon size={12} style={{ verticalAlign: 'middle' }} /> Import</button>
            <button onClick={() => setShowAdd(!showAdd)} style={{ padding: '7px 14px', borderRadius: 7, fontSize: 11, fontWeight: 600, background: showAdd ? t.surfaceHover : (t.accent || '#F59E0B'), color: showAdd ? t.textSecondary : '#fff', border: showAdd ? '1px solid ' + t.border : 'none', cursor: 'pointer' }}>{showAdd ? <><XIcon size={12} style={{ verticalAlign: 'middle' }} /> Cancel</> : '+ Add Rate'}</button>
          </div>
        </div>
      </div>
      {showAdd && (
        <div style={{ background: t.card, border: '1px solid ' + (t.accent || '#F59E0B') + '40', borderRadius: 14, padding: '16px 20px' }}>
          <h4 style={{ fontSize: 13, fontWeight: 600, color: t.text, margin: '0 0 12px' }}>Add New Rate</h4>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 8, alignItems: 'end' }}>
            <div><label style={{ fontSize: 10, color: t.textMuted, display: 'block', marginBottom: 3 }}>Code</label><input style={{ ...iS, width: '100%' }} placeholder="GW-039" value={addData.code} onChange={e => setAddData(p => ({ ...p, code: e.target.value }))} /></div>
            <div><label style={{ fontSize: 10, color: t.textMuted, display: 'block', marginBottom: 3 }}>Description</label><input style={{ ...iS, width: '100%' }} placeholder="Description..." value={addData.description} onChange={e => setAddData(p => ({ ...p, description: e.target.value }))} /></div>
            <div><label style={{ fontSize: 10, color: t.textMuted, display: 'block', marginBottom: 3 }}>Trade</label><select style={{ ...iS, width: '100%' }} value={addData.trade} onChange={e => setAddData(p => ({ ...p, trade: e.target.value }))}><option value="">Select...</option>{trades.map(tr => <option key={tr} value={tr}>{tr}</option>)}</select></div>
            <div><label style={{ fontSize: 10, color: t.textMuted, display: 'block', marginBottom: 3 }}>Unit</label><input style={{ ...iS, width: '100%' }} placeholder="m²" value={addData.unit} onChange={e => setAddData(p => ({ ...p, unit: e.target.value }))} /></div>
            <div><label style={{ fontSize: 10, color: t.textMuted, display: 'block', marginBottom: 3 }}>Labour £</label><input style={{ ...iS, width: '100%' }} type="number" inputMode="decimal" step="0.01" placeholder="0.00" value={addData.labour_rate} onChange={e => setAddData(p => ({ ...p, labour_rate: e.target.value }))} /></div>
            <div><label style={{ fontSize: 10, color: t.textMuted, display: 'block', marginBottom: 3 }}>Material £</label><input style={{ ...iS, width: '100%' }} type="number" inputMode="decimal" step="0.01" placeholder="0.00" value={addData.material_rate} onChange={e => setAddData(p => ({ ...p, material_rate: e.target.value }))} /></div>
          </div>
          {addError && <div style={{ fontSize: 12, color: '#EF4444', marginTop: 6 }}><AlertTriangleIcon size={14} style={{ verticalAlign: 'middle' }} /> {addError}</div>}
          <button onClick={handleAddRate} style={{ marginTop: 10, padding: '8px 20px', borderRadius: 8, fontSize: 12, fontWeight: 600, background: t.accent || '#F59E0B', color: '#fff', border: 'none', cursor: 'pointer' }}>Add Rate</button>
        </div>
      )}
      <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
        <input style={{ ...iS, flex: 1, minWidth: 200, fontSize: 13, padding: '9px 14px' }} placeholder="Search rates..." value={search} onChange={e => setSearch(e.target.value)} />
        <span style={{ fontSize: 12, color: t.textMuted }}>{rates.length} rates across {tradeKeys.length} trades</span>
        <button onClick={expandAll} style={{ padding: '6px 12px', borderRadius: 6, fontSize: 11, background: t.surfaceHover, color: t.textSecondary, border: '1px solid ' + t.border, cursor: 'pointer' }}>Expand All</button>
        <button onClick={collapseAll} style={{ padding: '6px 12px', borderRadius: 6, fontSize: 11, background: t.surfaceHover, color: t.textSecondary, border: '1px solid ' + t.border, cursor: 'pointer' }}>Collapse All</button>
      </div>
      {loadingRates ? <div style={{ padding: 30, textAlign: 'center', color: t.textMuted }}>Loading rates...</div> : tradeKeys.length === 0 ? <div style={{ padding: 30, textAlign: 'center', color: t.textMuted }}>No rates found</div> : tradeKeys.map(trade => {
        const tradeRates = grouped[trade];
        const isOpen = openTrades[trade];
        return (
          <div key={trade} style={{ background: t.card, border: '1px solid ' + t.border, borderRadius: 14, overflow: 'hidden', boxShadow: t.shadowSm }}>
            <div onClick={() => toggleTrade(trade)} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '14px 20px', cursor: 'pointer', background: isOpen ? (t.surfaceHover || t.surface) : 'transparent', transition: 'background 0.15s', userSelect: 'none' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <span style={{ fontSize: 16, transition: 'transform 0.2s', transform: isOpen ? 'rotate(90deg)' : 'rotate(0deg)' }}>▶</span>
                <span style={{ fontSize: 14, fontWeight: 600, color: t.text }}>{trade}</span>
                <span style={{ fontSize: 11, color: t.textMuted, background: t.surfaceHover, padding: '2px 8px', borderRadius: 10 }}>{tradeRates.length} items</span>
              </div>
              <span style={{ fontSize: 11, color: t.textDim }}>£{tradeRates.reduce((sum, r) => sum + (r.total_rate || 0), 0).toFixed(0)} total value</span>
            </div>
            {isOpen && (
              <div style={{ overflowX: 'auto', WebkitOverflowScrolling: 'touch' }}>
                <div style={{ display: 'grid', gridTemplateColumns: '80px 1fr 55px 80px 80px 90px 60px', minWidth: 520, padding: '8px 20px', borderTop: '1px solid ' + t.border, borderBottom: '1px solid ' + t.border, background: t.surfaceHover || t.surface }}>
                  {['Code', 'Description', 'Unit', 'Labour', 'Material', 'Total', ''].map((h, i) => <span key={i} style={{ fontSize: 10, fontWeight: 700, color: t.textMuted, textTransform: 'uppercase', letterSpacing: '0.05em' }}>{h}</span>)}
                </div>
                {tradeRates.map((rate, i) => {
                  const isE = editingId === rate.id;
                  return (
                    <div key={rate.id} style={{ display: 'grid', gridTemplateColumns: '80px 1fr 55px 80px 80px 90px 60px', minWidth: 520, padding: '9px 20px', alignItems: 'center', borderBottom: i < tradeRates.length - 1 ? '1px solid ' + t.border : 'none', background: isE ? (t.surfaceHover || t.surface) : 'transparent' }}>
                      {isE ? (<>
                        <input style={{ ...iS, width: 70 }} value={editData.code} onChange={e => setEditData(p => ({ ...p, code: e.target.value }))} />
                        <input style={{ ...iS, width: '100%' }} value={editData.description} onChange={e => setEditData(p => ({ ...p, description: e.target.value }))} />
                        <input style={{ ...iS, width: 45 }} value={editData.unit} onChange={e => setEditData(p => ({ ...p, unit: e.target.value }))} />
                        <input style={{ ...iS, width: 70 }} type="number" inputMode="decimal" step="0.01" value={editData.labour_rate} onChange={e => setEditData(p => ({ ...p, labour_rate: e.target.value }))} />
                        <input style={{ ...iS, width: 70 }} type="number" inputMode="decimal" step="0.01" value={editData.material_rate} onChange={e => setEditData(p => ({ ...p, material_rate: e.target.value }))} />
                        <span style={{ fontSize: 12, fontWeight: 700, color: t.accent || '#F59E0B', fontFamily: 'monospace' }}>£{((parseFloat(editData.labour_rate) || 0) + (parseFloat(editData.material_rate) || 0)).toFixed(2)}</span>
                        <div style={{ display: 'flex', gap: 3 }}><button onClick={() => saveEdit(rate.id)} disabled={saving} style={{ padding: '4px 8px', borderRadius: 5, fontSize: 10, fontWeight: 600, background: t.success || '#10B981', color: '#fff', border: 'none', cursor: 'pointer' }}>{saving ? '..' : <CheckIcon size={12} />}</button><button onClick={() => setEditingId(null)} style={{ padding: '4px 8px', borderRadius: 5, fontSize: 10, background: t.surfaceHover, color: t.textMuted, border: '1px solid ' + t.border, cursor: 'pointer' }}><XIcon size={12} /></button></div>
                      </>) : (<>
                        <span style={{ fontSize: 11, fontFamily: 'monospace', color: t.accent || '#F59E0B', fontWeight: 600 }}>{rate.code}</span>
                        <div><span style={{ fontSize: 12, color: t.text }}>{rate.description}</span>{rate.notes && <span style={{ fontSize: 10, color: t.textDim, marginLeft: 6 }}>({rate.notes})</span>}</div>
                        <span style={{ fontSize: 11, color: t.textMuted }}>{rate.unit}</span>
                        <span style={{ fontSize: 11, fontFamily: 'monospace', color: t.textSecondary }}>£{(rate.labour_rate || 0).toFixed(2)}</span>
                        <span style={{ fontSize: 11, fontFamily: 'monospace', color: t.textSecondary }}>£{(rate.material_rate || 0).toFixed(2)}</span>
                        <span style={{ fontSize: 12, fontFamily: 'monospace', fontWeight: 700, color: t.text }}>£{(rate.total_rate || 0).toFixed(2)}</span>
                        <div style={{ display: 'flex', gap: 3 }}><button onClick={() => startEdit(rate)} style={{ padding: '4px 8px', borderRadius: 5, fontSize: 10, background: t.surfaceHover, color: t.textSecondary, border: '1px solid ' + t.border, cursor: 'pointer' }}><EditIcon size={14} /></button><button onClick={() => deleteRate(rate.id)} style={{ padding: '4px 8px', borderRadius: 5, fontSize: 10, background: 'rgba(239,68,68,0.06)', color: '#F87171', border: '1px solid rgba(239,68,68,0.15)', cursor: 'pointer' }}><TrashIcon size={14} /></button></div>
                      </>)}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

// ═══════════════════════════════════════════════════
// ACTIVITY LOG TAB
// ═══════════════════════════════════════════════════

function LogsTab({ t }) {
  const [activities, setActivities] = useState([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState('');
  const [total, setTotal] = useState(0);

  useEffect(() => { loadActivity(); }, [filter]);

  function loadActivity() {
    setLoading(true);
    const params = new URLSearchParams({ limit: 100 });
    if (filter) params.set('type', filter);
    apiFetch('/admin/activity?' + params)
      .then(data => { setActivities(data.activities || []); setTotal(data.total || 0); })
      .catch(err => { console.error('Failed to load activity:', err); setActivities([]); })
      .finally(() => setLoading(false));
  }

  const eventStyles = {
    signup: { icon: UserIcon, color: '#10B981', bg: 'rgba(16,185,129,0.1)' },
    login: { icon: KeyIcon, color: '#3B82F6', bg: 'rgba(59,130,246,0.1)' },
    project_created: { icon: ClipboardIcon, color: '#F59E0B', bg: 'rgba(245,158,11,0.1)' },
    project_completed: { icon: CheckCircleIcon, color: '#10B981', bg: 'rgba(16,185,129,0.1)' },
    plan_changed: { icon: CreditCardIcon, color: '#8B5CF6', bg: 'rgba(139,92,246,0.1)' },
    file_uploaded: { icon: PaperclipIcon, color: '#3B82F6', bg: 'rgba(59,130,246,0.1)' },
    boq_generated: { icon: BarChartIcon, color: '#10B981', bg: 'rgba(16,185,129,0.1)' },
    error: { icon: XCircleIcon, color: '#EF4444', bg: 'rgba(239,68,68,0.1)' },
  };
  const defaultStyle = { icon: InfoIcon, color: '#94A3B8', bg: 'rgba(148,163,184,0.1)' };

  function timeAgo(dateStr) {
    const diff = Date.now() - new Date(dateStr).getTime();
    const mins = Math.floor(diff / 60000);
    if (mins < 1) return 'just now';
    if (mins < 60) return mins + 'm ago';
    const hrs = Math.floor(mins / 60);
    if (hrs < 24) return hrs + 'h ago';
    const days = Math.floor(hrs / 24);
    if (days < 7) return days + 'd ago';
    return new Date(dateStr).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
        <select value={filter} onChange={e => setFilter(e.target.value)} style={{ padding: '8px 12px', borderRadius: 8, fontSize: 12, background: t.inputBg || t.surface, border: '1px solid ' + t.border, color: t.text, minWidth: 160 }}>
          <option value="">All Events ({total})</option>
          <option value="signup">Signups</option>
          <option value="project_created">Project Submissions</option>
          <option value="project_completed">Completions</option>
          <option value="login">Logins</option>
          <option value="plan_changed">Plan Changes</option>
          <option value="rates_added">Rates Added (client's first)</option>
          <option value="rates_updated">Rate Changes</option>
          <option value="error">Errors</option>
        </select>
        <button onClick={loadActivity} style={{ padding: '8px 14px', borderRadius: 8, fontSize: 12, fontWeight: 600, background: t.surfaceHover, color: t.textSecondary, border: '1px solid ' + t.border, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 6 }}><RefreshIcon size={14} /> Refresh</button>
        <span style={{ fontSize: 12, color: t.textMuted }}>{activities.length} events</span>
      </div>
      <div style={{ background: t.card, border: '1px solid ' + t.border, borderRadius: 14, overflow: 'hidden', boxShadow: t.shadowSm }}>
        <div style={{ padding: '18px 20px', borderBottom: '1px solid ' + t.border }}>
          <h3 style={{ fontSize: 15, fontWeight: 600, color: t.text, margin: 0 }}>Activity Log</h3>
          <p style={{ fontSize: 12, color: t.textMuted, margin: '4px 0 0' }}>Real-time tracking of signups, projects, and system events</p>
        </div>
        {loading ? (
          <div style={{ padding: 40, textAlign: 'center', color: t.textMuted }}>Loading activity...</div>
        ) : activities.length === 0 ? (
          <div style={{ padding: 40, textAlign: 'center' }}>
            <div style={{ marginBottom: 8 }}><InboxIcon size={32} /></div>
            <div style={{ fontSize: 14, color: t.textMuted }}>No activity yet</div>
            <div style={{ fontSize: 12, color: t.textDim, marginTop: 4 }}>Events will appear here when users sign up or submit projects</div>
          </div>
        ) : activities.map((item, i) => {
          const style = eventStyles[item.event_type] || defaultStyle;
          const Ico = style.icon;
          return (
            <div key={item.id} style={{ display: 'flex', gap: 14, padding: '14px 20px', borderBottom: i < activities.length - 1 ? '1px solid ' + t.border : 'none', alignItems: 'flex-start' }}>
              <div style={{ width: 32, height: 32, borderRadius: 8, background: style.bg, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0, fontSize: 15 }}>{Ico && <Ico size={16} color={style.color} />}</div>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <span style={{ fontSize: 13, fontWeight: 600, color: t.text }}>{item.title}</span>
                  <span style={{ fontSize: 10, padding: '2px 8px', borderRadius: 6, background: style.bg, color: style.color, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.03em' }}>{item.event_type.replace(/_/g, ' ')}</span>
                </div>
                {item.detail && <div style={{ fontSize: 12, color: t.textMuted, marginTop: 3 }}>{item.detail}</div>}
                {item.user_name && <div style={{ fontSize: 11, color: t.textDim, marginTop: 2 }}>by {item.user_name} ({item.user_email})</div>}
              </div>
              <span style={{ fontSize: 11, color: t.textDim, whiteSpace: 'nowrap', flexShrink: 0 }}>{timeAgo(item.created_at)}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ═══════════════════════════════════════════════════
// SETTINGS TAB
// ═══════════════════════════════════════════════════

function SubmissionsTab({ t }) {
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    apiFetch('/submissions/admin/all')
      .then(d => setRows(d.submissions || []))
      .catch(e => console.error('Admin submissions load error:', e))
      .finally(() => setLoading(false));
  }, []);

  if (loading) return <div style={{ padding: 24, color: t.textMuted, fontSize: 13 }}>Loading submissions…</div>;

  if (rows.length === 0) {
    return (
      <div style={{
        background: t.card, border: '1px solid ' + t.border, borderRadius: 14,
        padding: 32, textAlign: 'center', color: t.textMuted, fontSize: 13.5,
      }}>
        No drawing submissions yet. They'll appear here once clients submit through <code style={{ background: t.surface, padding: '2px 6px', borderRadius: 4 }}>/submit-drawings</code>.
      </div>
    );
  }

  return (
    <div style={{ background: t.card, border: '1px solid ' + t.border, borderRadius: 14, overflow: 'hidden', boxShadow: t.shadowSm }}>
      <div style={{ padding: '14px 18px', borderBottom: '1px solid ' + t.border, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <div>
          <div style={{ fontSize: 14, fontWeight: 700, color: t.text }}>Portal Submissions</div>
          <div style={{ fontSize: 12, color: t.textMuted }}>{rows.length} submission{rows.length === 1 ? '' : 's'} from paying clients</div>
        </div>
      </div>
      <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
          <thead>
            <tr style={{ background: t.surface }}>
              {['When', 'Client', 'Project Type', 'Files', 'Credits Left', 'Submission ID', 'Status'].map(h => (
                <th key={h} style={{ textAlign: 'left', padding: '10px 14px', color: t.textMuted, fontWeight: 600, fontSize: 11.5, textTransform: 'uppercase', letterSpacing: '0.04em', borderBottom: '1px solid ' + t.border, whiteSpace: 'nowrap' }}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map(r => {
              const ok = r.pipedream_status === 'ok';
              return (
                <tr key={r.id} style={{ borderBottom: '1px solid ' + t.border }}>
                  <td style={{ padding: '10px 14px', color: t.textMuted, whiteSpace: 'nowrap' }}>
                    {new Date(r.created_at).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}
                  </td>
                  <td style={{ padding: '10px 14px', color: t.text }}>
                    <div style={{ fontWeight: 600 }}>{r.user_name || '—'}</div>
                    <div style={{ fontSize: 11, color: t.textMuted }}>{r.user_email}{r.user_company ? ' · ' + r.user_company : ''}</div>
                  </td>
                  <td style={{ padding: '10px 14px', color: t.text, whiteSpace: 'nowrap' }}>{r.project_type || '—'}</td>
                  <td style={{ padding: '10px 14px', color: t.textMuted }} title={(r.file_names || []).join(', ')}>
                    {r.file_count} file{r.file_count === 1 ? '' : 's'}
                  </td>
                  <td style={{ padding: '10px 14px', color: t.text, fontFamily: 'JetBrains Mono, monospace' }}>{r.credits_remaining_after}</td>
                  <td style={{ padding: '10px 14px', color: t.textMuted, fontFamily: 'JetBrains Mono, monospace', fontSize: 11.5 }}>{r.submission_id}</td>
                  <td style={{ padding: '10px 14px', whiteSpace: 'nowrap' }}>
                    <span style={{
                      display: 'inline-block', padding: '2px 8px', borderRadius: 6,
                      background: ok ? 'rgba(16,185,129,0.1)' : 'rgba(239,68,68,0.1)',
                      color: ok ? '#10B981' : '#EF4444',
                      fontSize: 11, fontWeight: 600,
                    }}>
                      {ok ? 'Forwarded' : 'Failed'}
                    </span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ── Onboarding tab — completed trade profiles, downloadable with logo ──────
function OnboardingTab({ t }) {
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState(null);
  const [query, setQuery] = useState('');

  useEffect(() => {
    apiFetch('/admin/onboarding-submissions')
      .then(d => setRows(d.submissions || []))
      .catch(e => console.error('Admin onboarding load error:', e))
      .finally(() => setLoading(false));
  }, []);

  // Auth rides in a header, so downloads go through fetch → blob, not <a href>.
  const download = async (url, filename) => {
    try {
      const res = await fetch(resolveUrl('/api' + url), { headers: { Authorization: 'Bearer ' + getToken() } });
      if (!res.ok) throw new Error('Download failed (' + res.status + ')');
      const blob = await res.blob();
      await saveBlob(blob, filename);
    } catch (e) { alert(e.message || 'Download failed'); }
  };

  const btn = {
    padding: '5px 10px', borderRadius: 7, cursor: 'pointer', fontFamily: 'inherit',
    background: t.surface, border: '1px solid ' + t.border, color: t.text,
    fontSize: 11.5, fontWeight: 600, whiteSpace: 'nowrap',
  };

  if (loading) return <div style={{ padding: 24, color: t.textMuted, fontSize: 13 }}>Loading onboarding profiles…</div>;

  if (rows.length === 0) {
    return (
      <div style={{ background: t.card, border: '1px solid ' + t.border, borderRadius: 14, padding: 32, textAlign: 'center', color: t.textMuted, fontSize: 13.5 }}>
        No onboarding profiles yet. When a client completes onboarding you'll get a bell + email, and their profile appears here to download.
      </div>
    );
  }

  // Search across who they are (name, email, company), their trade and
  // country, and what they said (answers, notes) — so "sparky" or "Leeds"
  // finds them as readily as a surname.
  const q = query.trim().toLowerCase();
  const matches = (r) => !q || [r.full_name, r.email, r.company, r.trade, r.country, r.notes, ...(r.answers || []).map(a => a.value)]
    .some(v => v && String(v).toLowerCase().includes(q));
  const shown = rows.filter(matches);

  return (
    <div style={{ background: t.card, border: '1px solid ' + t.border, borderRadius: 14, overflow: 'hidden', boxShadow: t.shadowSm }}>
      <div style={{ padding: '14px 18px', borderBottom: '1px solid ' + t.border, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
        <div>
          <div style={{ fontSize: 14, fontWeight: 700, color: t.text }}>Onboarding profiles</div>
          <div style={{ fontSize: 12, color: t.textMuted }}>{q ? shown.length + ' of ' + rows.length : rows.length} completed — download the profile as a spreadsheet, and their logo where they've added one</div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '0 10px', borderRadius: 8, border: '1px solid ' + t.border, background: t.inputBg || t.surface, flex: '1 1 240px', maxWidth: 340 }}>
          <SearchIcon size={14} style={{ color: t.textMuted, flexShrink: 0 }} />
          <input
            type="text" value={query} onChange={e => setQuery(e.target.value)}
            placeholder="Search name, email, company, trade…"
            aria-label="Search onboarding profiles"
            style={{ flex: 1, minWidth: 0, padding: '8px 0', border: 'none', background: 'transparent', color: t.text, fontSize: 12.5, outline: 'none', fontFamily: 'inherit' }}
          />
          {query && (
            <button type="button" onClick={() => setQuery('')} title="Clear search" style={{ background: 'none', border: 'none', cursor: 'pointer', color: t.textMuted, padding: 0, display: 'flex' }}>
              <XIcon size={13} />
            </button>
          )}
        </div>
      </div>
      <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
          <thead>
            <tr style={{ background: t.surface }}>
              {['When', 'Client', 'Trade', 'Answers', 'Downloads'].map(h => (
                <th key={h} style={{ textAlign: 'left', padding: '10px 14px', color: t.textMuted, fontWeight: 600, fontSize: 11.5, textTransform: 'uppercase', letterSpacing: '0.04em', borderBottom: '1px solid ' + t.border, whiteSpace: 'nowrap' }}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {shown.length === 0 && (
              <tr><td colSpan={5} style={{ padding: '28px 14px', textAlign: 'center', color: t.textMuted, fontSize: 13 }}>No onboarding profiles match “{query.trim()}”.</td></tr>
            )}
            {shown.map(r => {
              const safeName = (r.full_name || r.email || 'client').replace(/[^a-zA-Z0-9 _-]/g, '').trim().replace(/\s+/g, '-') || 'client';
              return (
                <React.Fragment key={r.id}>
                  <tr style={{ borderBottom: '1px solid ' + t.border }}>
                    <td style={{ padding: '10px 14px', color: t.textMuted, whiteSpace: 'nowrap' }}>
                      {new Date(r.created_at.replace(' ', 'T') + 'Z').toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}
                    </td>
                    <td style={{ padding: '10px 14px', color: t.text }}>
                      <div style={{ fontWeight: 600 }}>{r.full_name || '—'}</div>
                      <div style={{ fontSize: 11, color: t.textMuted }}>{r.email}{r.company ? ' · ' + r.company : ''}</div>
                    </td>
                    <td style={{ padding: '10px 14px', color: t.text, whiteSpace: 'nowrap', fontWeight: 600 }}>{r.trade || '—'}</td>
                    <td style={{ padding: '10px 14px' }}>
                      <button onClick={() => setOpen(open === r.id ? null : r.id)} style={{ ...btn, background: 'transparent' }}>
                        {open === r.id ? 'Hide' : 'View'} ({(r.answers || []).length}{r.notes ? ' + notes' : ''})
                      </button>
                    </td>
                    <td style={{ padding: '10px 14px', whiteSpace: 'nowrap' }}>
                      <button onClick={() => download('/admin/onboarding-submissions/' + r.id + '/download', 'onboarding-' + safeName + '.xlsx')} style={{ ...btn, marginRight: 6 }}>
                        Profile (.xlsx)
                      </button>
                      <button
                        onClick={() => download('/branding/logo/' + r.user_id, 'logo-' + safeName + '.png')}
                        disabled={!r.has_logo}
                        title={r.has_logo ? 'Download their logo' : 'No logo uploaded'}
                        style={{ ...btn, opacity: r.has_logo ? 1 : 0.4, cursor: r.has_logo ? 'pointer' : 'not-allowed' }}
                      >
                        Logo
                      </button>
                    </td>
                  </tr>
                  {open === r.id && (
                    <tr style={{ borderBottom: '1px solid ' + t.border }}>
                      <td colSpan={5} style={{ padding: '12px 14px', background: t.surface }}>
                        {(r.answers || []).map(a => (
                          <div key={a.label} style={{ fontSize: 12.5, marginBottom: 4 }}>
                            <span style={{ color: t.textMuted }}>{a.label}: </span>
                            <span style={{ color: t.text, fontWeight: 600 }}>{a.value}</span>
                          </div>
                        ))}
                        {r.notes && (
                          <div style={{ fontSize: 12.5, marginTop: 8, color: t.text }}>
                            <span style={{ color: t.textMuted }}>Anything else: </span>“{r.notes}”
                          </div>
                        )}
                        {(r.answers || []).length === 0 && !r.notes && (
                          <div style={{ fontSize: 12.5, color: t.textMuted }}>No qualifying answers given.</div>
                        )}
                      </td>
                    </tr>
                  )}
                </React.Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function SettingsTab({ t }) {
  const sections = [
    { title: 'API Configuration', items: [{ label: 'Anthropic API Key', value: 'sk-...7xQ4', type: 'secret' }, { label: 'Pipedream Webhook URL', value: 'https://eo...pipedream.net/...', type: 'url' }, { label: 'Google Drive Folder ID', value: '1abc...xyz', type: 'text' }] },
    { title: 'Processing Defaults', items: [{ label: 'Default Rate Library', value: 'UK Master Rates v4.0' }, { label: 'Location Factor Auto-Adjust', value: 'Enabled' }, { label: 'QA Review Required', value: 'Enabled' }, { label: 'Auto-Email BOQ on Complete', value: 'Disabled' }] },
    { title: 'Branding', items: [{ label: 'Company Name', value: 'CRM Wizard AI' }, { label: 'Report Header Logo', value: 'crm-wizard-logo.png' }, { label: 'BOQ Excel Template', value: 'Dark navy + light blue style' }] },
  ];
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {sections.map((section, i) => (
        <div key={i} style={{ background: t.card, border: '1px solid ' + t.border, borderRadius: 14, padding: 20, boxShadow: t.shadowSm }}>
          <h3 style={{ fontSize: 15, fontWeight: 600, color: t.text, margin: '0 0 14px' }}>{section.title}</h3>
          {section.items.map((item, j) => (
            <div key={j} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '12px 0', borderBottom: j < section.items.length - 1 ? '1px solid ' + t.border : 'none' }}>
              <span style={{ fontSize: 13, color: t.textSecondary }}>{item.label}</span>
              <span style={{ fontSize: 13, color: t.text, fontWeight: 500, fontFamily: 'monospace', background: t.surfaceHover, padding: '4px 10px', borderRadius: 6 }}>{item.type === 'secret' ? '••••••••' + item.value.slice(-4) : item.value}</span>
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

// ═══════════════════════════════════════════════════
// MAIN ADMIN PAGE
// ═══════════════════════════════════════════════════

// ── Playbooks tab (Phase 10) — edit a client's learned house rules ─────────
function PlaybooksTab({ t }) {
  const [users, setUsers] = useState([]);
  const [userId, setUserId] = useState('');
  const [text, setText] = useState('');
  const [version, setVersion] = useState(0);
  const [status, setStatus] = useState('');
  const [err, setErr] = useState('');

  useEffect(() => {
    apiFetch('/admin/users').then(d => setUsers(d.users || d || [])).catch(() => setUsers([]));
  }, []);

  function load(id) {
    setUserId(id); setStatus(''); setErr('');
    if (!id) { setText(''); return; }
    apiFetch('/admin/playbooks/' + id)
      .then(d => { setText(JSON.stringify(d.playbook, null, 2)); setVersion(d.version || 0); })
      .catch(() => setErr('Failed to load playbook'));
  }

  function save() {
    setStatus(''); setErr('');
    let playbook;
    try { playbook = JSON.parse(text); } catch (e) { setErr('Invalid JSON: ' + e.message); return; }
    apiFetch('/admin/playbooks/' + userId, { method: 'PUT', body: JSON.stringify({ playbook }) })
      .then(d => { setVersion(d.version); setStatus('Saved as version ' + d.version); })
      .catch(() => setErr('Failed to save'));
  }

  const card = { background: t.card, border: '1px solid ' + t.border, borderRadius: 14, padding: 18, boxShadow: t.shadowSm };
  return (
    <div style={card}>
      <div style={{ fontSize: 14, fontWeight: 600, color: t.text, marginBottom: 4 }}>Client playbook editor</div>
      <p style={{ fontSize: 12, color: t.textMuted, marginTop: 0 }}>Correct a learned house rule directly. Saving creates a new version that renders into the cached system prefix for that client's jobs.</p>
      <select value={userId} onChange={e => load(e.target.value)} style={{ padding: '8px 10px', borderRadius: 8, border: '1px solid ' + t.border, background: t.surface, color: t.text, fontSize: 13, marginBottom: 12, minWidth: 260 }}>
        <option value="">Select a client…</option>
        {users.map(u => <option key={u.id} value={u.id}>{u.email}{u.full_name ? ' (' + u.full_name + ')' : ''}</option>)}
      </select>
      {userId && (
        <div>
          <textarea value={text} onChange={e => setText(e.target.value)} spellCheck={false}
            style={{ width: '100%', minHeight: 360, fontFamily: 'monospace', fontSize: 12.5, padding: 12, borderRadius: 10, border: '1px solid ' + t.border, background: t.surface, color: t.text, resize: 'vertical' }} />
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginTop: 10 }}>
            <button onClick={save} style={{ padding: '9px 18px', borderRadius: 9, background: t.accent || '#2563eb', color: '#fff', border: 'none', cursor: 'pointer', fontSize: 13, fontWeight: 600 }}>Save new version</button>
            <span style={{ fontSize: 12, color: t.textMuted }}>Current version: {version}</span>
            {status && <span style={{ fontSize: 12, color: '#16a34a' }}>{status}</span>}
            {err && <span style={{ fontSize: 12, color: '#dc2626' }}>{err}</span>}
          </div>
        </div>
      )}
    </div>
  );
}

// ── Costs tab (Phase 7) — API spend visibility from usage_log ──────────────
function CostsTab({ t }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    setLoading(true);
    apiFetch('/admin/costs')
      .then(d => { setData(d); setError(''); })
      .catch(err => { console.error('Failed to load costs:', err); setError('Failed to load cost data'); })
      .finally(() => setLoading(false));
  }, []);

  const usd = (n) => '$' + Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const pct = (n) => (Number(n || 0) * 100).toFixed(1) + '%';
  const num = (n) => Number(n || 0).toLocaleString('en-US');

  if (loading) return <div style={{ color: t.textMuted, fontSize: 13, padding: 20 }}>Loading cost data…</div>;
  if (error) return <div style={{ color: '#dc2626', fontSize: 13, padding: 20 }}>{error}</div>;
  if (!data) return null;

  const th = { textAlign: 'left', padding: '8px 10px', fontSize: 11, fontWeight: 600, color: t.textMuted, textTransform: 'uppercase', letterSpacing: 0.4, borderBottom: '1px solid ' + t.border };
  const td = { padding: '8px 10px', fontSize: 13, color: t.text, borderBottom: '1px solid ' + t.border };
  const tdR = { ...td, textAlign: 'right' };
  const card = { background: t.card, border: '1px solid ' + t.border, borderRadius: 14, padding: 18, boxShadow: t.shadowSm };

  const Table = ({ title, rows, cols }) => (
    <div style={{ ...card, marginTop: 16 }}>
      <div style={{ fontSize: 14, fontWeight: 600, color: t.text, marginBottom: 10 }}>{title}</div>
      <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead><tr>{cols.map((c, i) => <th key={i} style={{ ...th, textAlign: c.right ? 'right' : 'left' }}>{c.label}</th>)}</tr></thead>
          <tbody>
            {rows.length === 0 && <tr><td style={td} colSpan={cols.length}><span style={{ color: t.textMuted }}>No data yet this month.</span></td></tr>}
            {rows.map((r, i) => <tr key={i}>{cols.map((c, j) => <td key={j} style={c.right ? tdR : td}>{c.render(r)}</td>)}</tr>)}
          </tbody>
        </table>
      </div>
    </div>
  );

  return (
    <div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 14 }}>
        <StatCard t={t} icon={PoundIcon} label="Spend today" value={usd(data.today.cost)} sub={num(data.today.calls) + ' calls'} />
        <StatCard t={t} icon={BarChartIcon} label="Spend this month" value={usd(data.month.cost)} sub={num(data.month.calls) + ' calls'} />
        <StatCard t={t} icon={ZapIcon} label="Cache hit-rate" value={pct(data.cache.hit_rate)} sub={num(data.cache.read_tokens) + ' tok cached'} />
        <StatCard t={t} icon={FileTextIcon} label="Per drawing job" value={usd(data.perDrawingJob.estimate)} sub={num(data.perDrawingJob.jobs) + ' jobs (pipeline)'} />
      </div>

      <Table title="By model (this month)" rows={data.byModel} cols={[
        { label: 'Model', render: r => r.model },
        { label: 'Tier', render: r => r.tier || '—' },
        { label: 'Calls', right: true, render: r => num(r.calls) },
        { label: 'Tokens in', right: true, render: r => num(r.tokens_in) },
        { label: 'Tokens out', right: true, render: r => num(r.tokens_out) },
        { label: 'Cost', right: true, render: r => usd(r.cost) },
      ]} />

      <Table title="By action (this month)" rows={data.byAction} cols={[
        { label: 'Action', render: r => r.action },
        { label: 'Calls', right: true, render: r => num(r.calls) },
        { label: 'Cost', right: true, render: r => usd(r.cost) },
      ]} />

      <Table title="Top users (this month)" rows={data.byUser} cols={[
        { label: 'User', render: r => r.email + (r.name ? ' (' + r.name + ')' : '') },
        { label: 'Calls', right: true, render: r => num(r.calls) },
        { label: 'Cost', right: true, render: r => usd(r.cost) },
      ]} />

      <p style={{ fontSize: 11, color: t.textMuted, marginTop: 14 }}>
        Cache hit-rate = cached read tokens ÷ all input tokens billed this month. Per-drawing-job is the deterministic
        pipeline cost (extraction + validation + findings) ÷ number of jobs. Costs in {data.currency} from the
        anthropicClient PRICING map.
      </p>
    </div>
  );
}

// ─── Trustpilot reviews on the sign-in page ─────────────────────────────────
// The sign-in and register pages rotate the business's real Trustpilot
// reviews, read from the public profile by server/trustpilotReviews.js on a
// schedule. This card shows what was imported and when, and re-reads the
// profile on demand — a failed read says why, and the sign-in page keeps the
// last good set meanwhile.
function TrustpilotSyncCard({ t }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const load = () => apiFetch('/admin/trustpilot').then(setData).catch(e => setError(e.message));
  useEffect(() => { load(); }, []);

  async function syncNow() {
    setBusy(true); setError('');
    try {
      const r = await apiFetch('/admin/trustpilot/sync', { method: 'POST' });
      if (!r.ok) setError(r.message || 'Sync failed');
      await load();
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  }

  const card = { background: t.card, border: '1px solid ' + t.border, borderRadius: 12, padding: '16px 20px', marginBottom: 20 };
  const meta = (data && data.meta) || null;
  const reviews = (data && data.reviews) || [];
  const minRating = data ? data.min_rating_shown : 4;
  const shown = reviews.filter(r => !r.hidden && r.rating >= minRating).length;
  const when = (iso) => (iso ? new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : 'never');
  const failed = meta && meta.status === 'failed';
  const list = showAll ? reviews : reviews.slice(0, 5);

  return (
    <div style={card}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <div style={{ fontWeight: 700, color: t.text, fontSize: 15 }}>Trustpilot reviews on the sign-in page</div>
        <span style={{ flex: 1 }} />
        <a href={(data && data.source_url) || '#'} target="_blank" rel="noopener noreferrer" style={{ fontSize: 12.5, color: t.textMuted }}>Open profile</a>
        <button type="button" disabled={busy} onClick={syncNow} style={{ fontSize: 12.5, padding: '6px 12px', borderRadius: 8, cursor: 'pointer', background: '#00B67A', color: '#fff', border: 'none', fontWeight: 700 }}>
          {busy ? 'Reading Trustpilot…' : 'Sync now'}
        </button>
      </div>
      {error && <div style={{ marginTop: 8, color: '#EF4444', fontSize: 13 }}>{error}</div>}
      {!data && !error && <div style={{ marginTop: 8, color: t.textMuted, fontSize: 13 }}>Loading…</div>}
      {data && (
        <>
          <div style={{ display: 'flex', gap: 24, flexWrap: 'wrap', marginTop: 12 }}>
            <div>
              <div style={{ fontSize: 24, fontWeight: 700, color: '#00B67A' }}>{meta && meta.trust_score != null ? meta.trust_score : '—'}</div>
              <div style={{ fontSize: 12, color: t.textMuted }}>TrustScore</div>
            </div>
            <div>
              <div style={{ fontSize: 24, fontWeight: 700, color: t.text }}>{meta && meta.number_of_reviews != null ? meta.number_of_reviews : '—'}</div>
              <div style={{ fontSize: 12, color: t.textMuted }}>Reviews on Trustpilot</div>
            </div>
            <div>
              <div style={{ fontSize: 24, fontWeight: 700, color: t.text }}>{reviews.length}</div>
              <div style={{ fontSize: 12, color: t.textMuted }}>Imported · {shown} shown ({minRating}★ and up)</div>
            </div>
            <div>
              <div style={{ fontSize: 24, fontWeight: 700, color: failed ? '#EF4444' : t.text }}>{meta ? when(meta.last_success_at) : 'never'}</div>
              <div style={{ fontSize: 12, color: t.textMuted }}>Last successful read</div>
            </div>
          </div>
          {meta && meta.message && (
            <div style={{ marginTop: 10, fontSize: 13, color: failed ? '#EF4444' : t.textMuted }}>
              {failed ? 'Last attempt failed (' + when(meta.last_attempt_at) + '): ' : ''}{meta.message}
            </div>
          )}
          {!meta && <div style={{ marginTop: 10, fontSize: 13, color: t.textMuted }}>Nothing imported yet — press Sync now. The sign-in page shows a link to the profile until then.</div>}
          {list.length > 0 && (
            <div style={{ marginTop: 14 }}>
              {list.map(r => (
                <div key={r.id} style={{ display: 'flex', gap: 12, alignItems: 'baseline', padding: '8px 0', borderTop: '1px solid ' + t.border, fontSize: 13 }}>
                  <span style={{ color: '#00B67A', fontWeight: 700, whiteSpace: 'nowrap' }}>{'★'.repeat(r.rating)}{'☆'.repeat(5 - r.rating)}</span>
                  <span style={{ color: t.text, fontWeight: 600 }}>{r.author}</span>
                  <span style={{ color: t.textMuted, flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{r.title || r.body}</span>
                  <span style={{ color: t.textMuted, whiteSpace: 'nowrap' }}>{(r.published_at || '').slice(0, 10)}</span>
                  {r.rating < minRating && <span style={{ fontSize: 11, color: t.textMuted }}>not shown</span>}
                </div>
              ))}
              {reviews.length > 5 && (
                <button type="button" onClick={() => setShowAll(v => !v)} style={{ marginTop: 8, background: 'none', border: 'none', cursor: 'pointer', color: t.textMuted, fontSize: 12.5, padding: 0 }}>
                  {showAll ? 'Show fewer' : 'Show all ' + reviews.length}
                </button>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}

// ─── Feedback tab — Trustpilot review ask + in-portal survey results ────────
function SurveyTab({ t }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    apiFetch('/admin/surveys').then(setData).catch(e => setError(e.message));
  }, []);

  if (error) return <div style={{ color: '#EF4444', padding: 20 }}>{error}</div>;
  if (!data) return <div style={{ color: t.textMuted, padding: 20 }}>Loading…</div>;

  const responses = data.responses || [];
  const summaries = data.summary || [];
  // Latest key with star ratings = the in-portal survey; trustpilot_* rows are
  // the review ask, which only records whether they clicked through.
  const summary = summaries.find(s => s.avg_stars != null) || null;
  const trustpilot = summaries.find(s => String(s.survey_key).startsWith('trustpilot')) || null;
  const card = { background: t.card, border: '1px solid ' + t.border, borderRadius: 12, padding: '16px 20px' };

  return (
    <div>
      <TrustpilotSyncCard t={t} />
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 14, marginBottom: 14 }}>
        <div style={card}>
          <div style={{ fontSize: 26, fontWeight: 700, color: '#00B67A' }}>{trustpilot ? trustpilot.clicked : 0}</div>
          <div style={{ fontSize: 12, color: t.textMuted }}>Sent to Trustpilot</div>
        </div>
        <div style={card}>
          <div style={{ fontSize: 26, fontWeight: 700, color: t.text }}>{trustpilot ? trustpilot.already_reviewed : 0}</div>
          <div style={{ fontSize: 12, color: t.textMuted }}>Said they'd already reviewed</div>
        </div>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 14, marginBottom: 20 }}>
        <div style={card}>
          <div style={{ fontSize: 26, fontWeight: 700, color: t.text }}>{summary ? summary.responses : 0}</div>
          <div style={{ fontSize: 12, color: t.textMuted }}>Responses</div>
        </div>
        <div style={card}>
          <div style={{ fontSize: 26, fontWeight: 700, color: '#F59E0B' }}>{summary && summary.avg_stars != null ? summary.avg_stars + ' ★' : '—'}</div>
          <div style={{ fontSize: 12, color: t.textMuted }}>Average rating</div>
        </div>
        <div style={card}>
          <div style={{ fontSize: 26, fontWeight: 700, color: t.text }}>{summary && summary.avg_nav_score != null ? summary.avg_nav_score + ' / 10' : '—'}</div>
          <div style={{ fontSize: 12, color: t.textMuted }}>Ease of navigation</div>
        </div>
        <div style={card}>
          <div style={{ fontSize: 26, fontWeight: 700, color: t.text }}>{summary ? summary.feature_requests : 0}</div>
          <div style={{ fontSize: 12, color: t.textMuted }}>Feature requests</div>
        </div>
      </div>

      {responses.length === 0 ? (
        <div style={{ ...card, color: t.textMuted, fontSize: 13.5 }}>No responses yet — the Trustpilot popup is live for every signed-in user.</div>
      ) : responses.map(r => (
        <div key={r.id} style={{ ...card, marginBottom: 10 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', alignItems: 'baseline' }}>
            <div style={{ fontWeight: 600, color: t.text, fontSize: 14 }}>
              {r.full_name || r.email}{r.company ? ' · ' + r.company : ''}
            </div>
            <div style={{ fontSize: 12, color: t.textMuted }}>{(r.created_at || '').slice(0, 10)}</div>
          </div>
          <div style={{ display: 'flex', gap: 16, marginTop: 6, fontSize: 13, color: t.textMuted, flexWrap: 'wrap' }}>
            {r.stars != null
              ? <span style={{ color: '#F59E0B', fontWeight: 700 }}>{'★'.repeat(r.stars)}{'☆'.repeat(5 - r.stars)}</span>
              : r.outcome && <span style={{ color: '#00B67A', fontWeight: 700 }}>{r.outcome === 'clicked' ? 'Clicked through to Trustpilot' : "Said they'd already reviewed on Trustpilot"}</span>}
            {r.nav_score != null && <span>Navigation {r.nav_score}/10</span>}
          </div>
          {r.feature_request && (
            <div style={{ marginTop: 8, fontSize: 13.5, color: t.text, lineHeight: 1.55, background: t.surface, borderRadius: 8, padding: '10px 12px' }}>
              "{r.feature_request}"
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

// ── MAX tab — who it is on for, the small-job limits, the daily allowance ──
// Everything here changes live (app_settings) — no redeploy. The server is
// the authority: a client MAX is off for gets a 403 whatever the UI shows.
function MaxTab({ t }) {
  const [data, setData] = useState(null);
  const [form, setForm] = useState({ notice_gbp: '', limit_gbp: '', daily_turns: '', renders_per_month: '' });
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState(null);
  const [activity, setActivity] = useState([]);

  function flash(text, type) { setMsg({ text, type: type || 'success' }); setTimeout(() => setMsg(null), 4000); }
  const load = useCallback(() => {
    apiFetch('/max/settings').then((d) => { setData(d); setForm({ notice_gbp: d.notice_gbp, limit_gbp: d.limit_gbp, daily_turns: d.daily_turns, renders_per_month: d.renders_per_month }); }).catch((e) => flash(e.message || 'Could not load MAX settings', 'error'));
    apiFetch('/admin/activity?type=max_over_limit&limit=8').then((r) => setActivity(r.activities || [])).catch(() => {});
  }, []);
  useEffect(() => { load(); }, [load]);

  async function save(changes) {
    setSaving(true);
    try {
      const d = await apiFetch('/max/settings', { method: 'PUT', body: JSON.stringify(changes) });
      setData(d);
      setForm({ notice_gbp: d.notice_gbp, limit_gbp: d.limit_gbp, daily_turns: d.daily_turns, renders_per_month: d.renders_per_month });
      flash(d.changes && d.changes.length ? 'Saved: ' + d.changes.join('; ') : 'Nothing changed');
    } catch (e) { flash(e.message || 'Could not save', 'error'); }
    finally { setSaving(false); }
  }
  async function setRollout(mode) {
    if (mode === 'all' && !window.confirm('Switch MAX on for every client right now? Each client\'s estimates then price from their own rates; jobs over the limit are refused and sent to the team. You can switch back to admins-only at any time.')) return;
    await save({ rollout: mode });
  }

  const card = { background: t.card, border: '1px solid ' + t.border, borderRadius: 14, padding: 20, boxShadow: t.shadowSm };
  const h3 = { fontSize: 15, fontWeight: 600, color: t.text, margin: '0 0 6px' };
  const sub = { fontSize: 13, color: t.textMuted, margin: '0 0 14px', lineHeight: 1.5 };
  const input = { width: 140, padding: '8px 10px', borderRadius: 8, fontSize: 13, background: t.inputBg || t.surface, border: '1px solid ' + t.border, color: t.text, fontFamily: 'var(--font-mono)' };
  const label = { display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12, color: t.textSecondary, fontWeight: 600 };
  const btn = (primary) => ({ padding: '9px 16px', borderRadius: 8, fontSize: 13, fontWeight: 600, cursor: 'pointer', border: '1px solid ' + (primary ? 'transparent' : t.border), background: primary ? t.accent : t.surfaceHover, color: primary ? t.accentText : t.text, opacity: saving ? 0.6 : 1 });
  const money = (n) => '£' + Math.round(Number(n) || 0).toLocaleString('en-GB');

  if (!data) return <div style={{ color: t.textMuted, fontSize: 13 }}>Loading MAX settings…</div>;
  const u = data.usage || {};
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {msg && <div style={{ padding: '10px 14px', borderRadius: 10, fontSize: 13, background: msg.type === 'error' ? 'rgba(239,68,68,0.08)' : 'rgba(22,163,74,0.08)', color: msg.type === 'error' ? '#EF4444' : '#16A34A', border: '1px solid ' + (msg.type === 'error' ? 'rgba(239,68,68,0.2)' : 'rgba(22,163,74,0.2)') }}>{msg.text}</div>}

      <div style={card}>
        <h3 style={h3}>Who MAX is on for</h3>
        <p style={sub}>Currently <strong style={{ color: t.text }}>{data.rollout === 'all' ? 'everyone' : 'admins only'}</strong> ({data.rollout_source === 'setting' ? 'set here' : 'from the MAX_ROLLOUT environment default: ' + data.env_default}). While it is admins-only, give individual clients early access from Users → the client → MAX. {u.early_access ? u.early_access + ' client' + (u.early_access === 1 ? ' has' : 's have') + ' early access.' : 'No client has early access yet.'}</p>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          <button style={btn(data.rollout !== 'all')} disabled={saving || data.rollout === 'admin'} onClick={() => setRollout('admin')}>Admins only</button>
          <button style={btn(data.rollout === 'all')} disabled={saving || data.rollout === 'all'} onClick={() => setRollout('all')}>MAX for everyone</button>
        </div>
      </div>

      <div style={card}>
        <h3 style={h3}>Small-job limits</h3>
        <p style={sub}>Compared against the estimate's price ex VAT (net + contingency + OH&amp;P). From the notice level MAX adds "worth a full take-off". At or above the limit MAX makes no estimate and sends the job to Submit Drawings for the team to price.</p>
        <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <label style={label}>Notice from (£ ex VAT)<input style={input} inputMode="numeric" value={form.notice_gbp} onChange={(e) => setForm((f) => ({ ...f, notice_gbp: e.target.value }))} /></label>
          <label style={label}>Limit — MAX stops at (£ ex VAT)<input style={input} inputMode="numeric" value={form.limit_gbp} onChange={(e) => setForm((f) => ({ ...f, limit_gbp: e.target.value }))} /></label>
          <label style={label}>MAX turns per client per day<input style={input} inputMode="numeric" value={form.daily_turns} onChange={(e) => setForm((f) => ({ ...f, daily_turns: e.target.value }))} /></label>
          <label style={label}>Finished-room renders per client per month<input style={input} inputMode="numeric" value={form.renders_per_month} onChange={(e) => setForm((f) => ({ ...f, renders_per_month: e.target.value }))} /></label>
          <button style={btn(true)} disabled={saving} onClick={() => save({ notice_gbp: form.notice_gbp, limit_gbp: form.limit_gbp, daily_turns: form.daily_turns, renders_per_month: form.renders_per_month })}>{saving ? 'Saving…' : 'Save limits'}</button>
        </div>
        <div style={{ marginTop: 10, fontSize: 12, color: t.textMuted }}>Live now: notice from {money(data.notice_gbp)}, limit {money(data.limit_gbp)}, {data.daily_turns} turns a day and {data.renders_per_month} finished-room renders a month per client{data.voice && data.voice.renders === false ? ' (renders need OPENAI_API_KEY on the server to run)' : ''}. 0 renders switches the feature off.</div>
      </div>

      {data.plans && (
        <div style={card}>
          <h3 style={h3}>The MAX packages</h3>
          <p style={sub}>
            {data.plans.catalogue.map((p) => p.name + ' £' + p.monthly_gbp + ' a month or £' + p.yearly_gbp + ' a year').join('; ')} — two months free paid yearly. Bought on the website (Plans), through Stripe; the iOS app sells nothing.
            A client with a package has MAX{' '}whatever the rollout setting. The Visualiser (finished-room renders) is only ever on for the MAX + Visualiser package, a complimentary grant (Users → the client → MAX), or an admin.
          </p>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 10 }}>
            {[['MAX subscribers', data.plans.subscribers.max], ['MAX + Visualiser', data.plans.subscribers.max_visualiser], ['Paid yearly', data.plans.subscribers.yearly], ['On free trial', data.plans.subscribers.trialing || 0], ['Cancelling', data.plans.subscribers.cancelling], ['Visualiser free', data.plans.subscribers.visualiser_grants], ['Early access', data.plans.subscribers.early_access]].map(([k, v]) => (
              <div key={k} style={{ padding: '12px 14px', borderRadius: 10, background: t.surfaceHover, border: '1px solid ' + t.border }}>
                <div style={{ fontSize: 11, color: t.textMuted, textTransform: 'uppercase', letterSpacing: '0.05em', fontWeight: 600 }}>{k}</div>
                <div style={{ fontSize: 20, fontWeight: 700, color: t.text, fontFamily: 'var(--font-mono)', marginTop: 4 }}>{v == null ? '—' : v}</div>
              </div>
            ))}
          </div>
          <div style={{ marginTop: 12, fontSize: 12, color: data.plans.stripe && data.plans.links ? t.textMuted : '#EF4444', lineHeight: 1.5 }}>
            {!data.plans.stripe
              ? 'Stripe is not configured on this server (STRIPE_SECRET_KEY), so nothing can be bought yet.'
              : !data.plans.links
                ? 'The Plans page cannot sell yet: set the four payment links on Render (MAX_PAYMENT_LINK_MONTHLY / _YEARLY and MAX_VISUALISER_PAYMENT_LINK_MONTHLY / _YEARLY). Running scripts/create-max-plans.js with the Stripe key creates the products, prices and links and prints them.'
                : 'Checkout is live. ' + (data.plans.price_ids ? data.plans.price_ids + ' Stripe price ids are pinned.' : 'Prices are matched on the amounts (£59 / £590 and £79 / £790) — set STRIPE_MAX_PRICE_IDS and STRIPE_MAX_VISUALISER_PRICE_IDS to pin them.')}
          </div>
        </div>
      )}

      <div style={card}>
        <h3 style={h3}>Usage (last 30 days)</h3>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 10 }}>
          {[['MAX turns (24h)', u.turns_24h], ['MAX turns (30d)', u.turns_30d], ['Estimates drafted', u.estimates_30d], ['Over the limit', u.over_limit_30d], ['Room renders', u.renders_30d], ['AI cost (USD)', '$' + (u.cost_30d_usd || 0).toFixed(2)]].map(([k, v]) => (
            <div key={k} style={{ padding: '12px 14px', borderRadius: 10, background: t.surfaceHover, border: '1px solid ' + t.border }}>
              <div style={{ fontSize: 11, color: t.textMuted, textTransform: 'uppercase', letterSpacing: '0.05em', fontWeight: 600 }}>{k}</div>
              <div style={{ fontSize: 20, fontWeight: 700, color: t.text, fontFamily: 'var(--font-mono)', marginTop: 4 }}>{v == null ? '—' : v}</div>
            </div>
          ))}
        </div>
        <p style={{ ...sub, margin: '12px 0 0' }}>Every MAX action, approval and refusal is in the Activity Log (event types starting <code>max_</code>). Model usage is in Costs under the actions <code>max</code> and <code>max_takeoff</code>.</p>
      </div>

      <div style={card}>
        <h3 style={h3}>Talking to MAX</h3>
        {data.voice && data.voice.stt ? (
          <p style={sub}>Dictation is <strong style={{ color: t.text }}>on</strong> via {data.voice.provider === 'deepgram' ? 'Deepgram' : 'OpenAI'}. Builders can talk to MAX and dictate survey notes in the app and on the web. MAX always replies in writing.</p>
        ) : (
          <p style={sub}>Server dictation is <strong style={{ color: t.text }}>off</strong> (no speech-to-text key). That is fine for the app: the iPhone's own speech recogniser handles talking to MAX and dictating notes there. On the website, Chrome, Edge and Safari use their own recogniser; other browsers show no mic. Adding <code>OPENAI_API_KEY</code> or <code>DEEPGRAM_API_KEY</code> on Render would cover those too. MAX always replies in writing.</p>
        )}
        {data.voice && !data.voice.ai_configured && <p style={{ ...sub, margin: 0, color: '#EF4444' }}>The Anthropic key is not set on this server, so MAX cannot answer at all.</p>}
      </div>

      {activity.length > 0 && (
        <div style={card}>
          <h3 style={h3}>Jobs MAX refused as over the limit</h3>
          <p style={sub}>These builders were sent to Submit Drawings. Worth a follow-up if the drawings never arrived.</p>
          {activity.map((a) => {
            let d = {}; try { d = a.detail ? JSON.parse(a.detail) : {}; } catch (e) { d = { text: a.detail }; }
            return (
              <div key={a.id} style={{ padding: '10px 0', borderBottom: '1px solid ' + t.border, fontSize: 13 }}>
                <div style={{ color: t.text, fontWeight: 600 }}>{a.user_name || a.user_email} · {d.rough_price_ex_vat != null ? money(d.rough_price_ex_vat) + ' ex VAT (rough)' : ''}</div>
                <div style={{ color: t.textMuted, fontSize: 12, marginTop: 2 }}>{(d.description || '').slice(0, 160)}{d.description && d.description.length > 160 ? '…' : ''} · {new Date(String(a.created_at).replace(' ', 'T') + 'Z').toLocaleString('en-GB')}</div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export default function AdminPage() {
  const { t } = useTheme();
  // ?tab=… opens a tab directly (the bell's chat-learning and referral
  // notifications link here).
  const location = useLocation();
  const [tab, setTab] = useState(() => new URLSearchParams(location.search).get('tab') || 'overview');
  useEffect(() => { const q = new URLSearchParams(location.search).get('tab'); if (q) setTab(q); }, [location.search]);
  const tabs = [{ key: 'overview', label: 'Overview' }, { key: 'max', label: 'MAX' }, { key: 'clients', label: 'Clients' }, { key: 'submissions', label: 'Submissions' }, { key: 'referrals', label: 'Referrals' }, { key: 'announcements', label: 'Announcements' }, { key: 'onboarding', label: 'Onboarding' }, { key: 'feedback', label: 'Feedback' }, { key: 'chat-learning', label: 'Chat learning' }, { key: 'costs', label: 'Costs' }, { key: 'rates', label: 'Rate Libraries' }, { key: 'playbooks', label: 'Playbooks' }, { key: 'logs', label: 'Activity Log' }, { key: 'storage', label: 'Storage' }, { key: 'settings', label: 'Settings' }];

  return (
    <div style={{ padding: '28px', maxWidth: 1440, margin: '0 auto' }}>
      <div style={{ marginBottom: 20 }}>
        <h1 style={{ fontSize: 26, fontWeight: 700, color: t.text, margin: 0 }}>Admin Panel</h1>
        <p style={{ fontSize: 13, color: t.textMuted, margin: '4px 0 0' }}>System configuration, rate management, and monitoring</p>
      </div>
      <div style={{ display: 'flex', gap: 4, padding: 4, marginBottom: 24, background: t.surface, borderRadius: 12, border: '1px solid ' + t.border, overflowX: 'auto' }}>
        {tabs.map(tb => <button key={tb.key} onClick={() => setTab(tb.key)} style={{ flex: 1, padding: '10px 14px', borderRadius: 9, background: tab === tb.key ? t.card : 'transparent', color: tab === tb.key ? t.text : t.textMuted, border: tab === tb.key ? '1px solid ' + t.border : '1px solid transparent', cursor: 'pointer', fontSize: 13, fontWeight: tab === tb.key ? 600 : 400, boxShadow: tab === tb.key ? t.shadowSm : 'none', whiteSpace: 'nowrap' }}>{tb.label}</button>)}
      </div>
      {tab === 'overview' && <OverviewTab t={t} />}
      {tab === 'max' && <MaxTab t={t} />}
      {tab === 'clients' && <ClientsTab t={t} />}
      {tab === 'submissions' && <SubmissionsTab t={t} />}
      {tab === 'referrals' && <ReferralsTab t={t} />}
      {tab === 'announcements' && <AnnouncementsTab t={t}><PromoPushPanel t={t} /></AnnouncementsTab>}
      {tab === 'onboarding' && <OnboardingTab t={t} />}
      {tab === 'feedback' && <SurveyTab t={t} />}
      {tab === 'chat-learning' && <ChatLearningTab t={t} />}
      {tab === 'costs' && <CostsTab t={t} />}
      {tab === 'rates' && <RatesTab t={t} />}
      {tab === 'playbooks' && <PlaybooksTab t={t} />}
      {tab === 'logs' && <LogsTab t={t} />}
      {tab === 'storage' && <StorageTab t={t} />}
      {tab === 'settings' && <SettingsTab t={t} />}
    </div>
  );
}
