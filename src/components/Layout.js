import React, { useState, useEffect } from 'react';
import { Outlet, NavLink, useNavigate, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../context/ThemeContext';
import {
  NewProjectIcon, ClientsIcon, ChatIcon,
  SunIcon, MoonIcon, LogOutIcon, MenuIcon, XIcon,
  UploadIcon, SettingsIcon,
  InboxIcon, FolderIcon, MapPinIcon, BellIcon,
  MicIcon, PoundIcon, FilePenIcon, CameraIcon, SparklesIcon, PlayIcon, PackageIcon, CoinsIcon,
} from './Icons';
import { Badge } from '../ui';
import NotificationBell from './NotificationBell';
import MaxPanel from './max/MaxPanel';
import LearnWelcome from './learn/LearnWelcome';
import { openMax } from '../utils/max';
import TrustpilotPopup from './TrustpilotPopup';
import AnnouncementPopup from './AnnouncementPopup';
import BlackFridayPopup from './BlackFriday';
import OutageNotice, { outageNoticeDue, OUTAGE_OPEN_EVENT } from './OutageNotice';
import WhatsNew, { WHATS_NEW_OPEN_EVENT, openWhatsNew } from './WhatsNew';
import { EmailConnectReturn } from './EmailSenderCard';
import { CountryPromptModal, CountrySettingsModal, useCountries } from './CountryPicker';
import DeleteAccountModal from './DeleteAccountModal';
import { selectionChanged } from '../native/haptics';
import { canBuy } from '../utils/purchases';
import { pushAvailable, sendTestPush } from '../native/push';
import { PromoPushMenuToggle } from './PromoPush';
import { claimPendingRef } from '../utils/referral';
import { isNative } from '../native/platform';

// Nav groups ("Settings") — expandable parents containing workflow pages.
// Clicking the header toggles expand/collapse; clicking a child navigates.
// All hover/active/focus states live in ui.css.
function NavGroup({ item, expanded, onToggle, isAnyActive, setMobileOpen, location }) {
  return (
    <div>
      <button
        onClick={onToggle}
        data-tour={item.tour}
        className={`ui-nav-item${isAnyActive ? ' ui-nav-item--active' : ''}`}
      >
        {isAnyActive && <div className="ui-nav-item__bar" />}
        <item.Icon size={16} color={isAnyActive ? 'var(--accent-bright)' : 'currentColor'} />
        <span className="ui-nav-item__label">{item.label}</span>
        {item.badge && <Badge tone="accent" size="sm" outlined>{item.badge}</Badge>}
        <span className={`ui-nav-caret${expanded ? ' ui-nav-caret--open' : ''}`}>▶</span>
      </button>
      {expanded && (
        <div className="ui-nav-sub">
          {item.children.map(c => {
            const isChildActive = location.pathname === c.path || location.pathname.startsWith(c.path + '/');
            return (
              <NavLink
                key={c.path}
                to={c.path}
                data-tour={'nav-' + c.path.replace('/', '')}
                className={`ui-nav-subitem${isChildActive ? ' ui-nav-subitem--active' : ''}`}
                onClick={() => setMobileOpen(false)}
              >
                {isChildActive && <span className="ui-nav-subitem__dot" />}
                <span>{c.label}</span>
                {c.badge && <Badge tone="accent" size="sm" outlined>{c.badge}</Badge>}
              </NavLink>
            );
          })}
        </div>
      )}
    </div>
  );
}

export default function Layout() {
  const { user, logout } = useAuth();
  const [testingPush, setTestingPush] = useState(false);
  const [countryOpen, setCountryOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const countries = useCountries();
  const myCountry = countries.find(c => c.code === user?.country);
  const { t, mode, toggle } = useTheme();
  const navigate = useNavigate();
  const location = useLocation();
  const [mobileOpen, setMobileOpen] = useState(false);
  // null = new-product prompt still deciding whether to show; true = it's
  // showing this session (so the feedback survey stays out of the way);
  // false = nothing to show, the feedback survey may run.

  const isAdmin = user?.role === 'admin';
  const maxEnabled = !!user?.maxEnabled;

  // December 2026 outage notice: once per account per device, above every
  // other popup (which wait while it is open); the banners' "Details" reopen it.
  // Once it has shown, the other popups stay away for the rest of the visit.
  const [outageOpen, setOutageOpen] = useState(() => outageNoticeDue(user));
  const [outageShown, setOutageShown] = useState(outageOpen);
  const userId = user && user.id;
  useEffect(() => {
    if (outageNoticeDue(user)) { setOutageOpen(true); setOutageShown(true); }
  }, [userId]);
  useEffect(() => {
    const open = () => { setOutageOpen(true); setOutageShown(true); };
    window.addEventListener(OUTAGE_OPEN_EVENT, open);
    return () => window.removeEventListener(OUTAGE_OPEN_EVENT, open);
  }, []);

  // "What's new in MAX": due once per account per release (server says so on
  // /auth/me). It waits while the outage notice has the floor, and while it
  // is due or open the other popups stay away for the rest of the visit.
  // The menu's "What's new" opens it again whenever.
  const [whatsNewOpen, setWhatsNewOpen] = useState(false);
  const [whatsNewAuto, setWhatsNewAuto] = useState(false);
  const [whatsNewShown, setWhatsNewShown] = useState(false);
  const whatsNewQuiet = ['/onboarding', '/payment-success', '/upgrade'].some((p) => location.pathname.startsWith(p));
  const whatsNewDue = !!(user && user.whatsNew) && !outageShown && !whatsNewQuiet;
  useEffect(() => {
    if (whatsNewDue && !whatsNewShown) { setWhatsNewAuto(true); setWhatsNewOpen(true); setWhatsNewShown(true); }
  }, [whatsNewDue, whatsNewShown]);
  useEffect(() => {
    const open = () => { setWhatsNewAuto(false); setWhatsNewOpen(true); setWhatsNewShown(true); };
    window.addEventListener(WHATS_NEW_OPEN_EVENT, open);
    return () => window.removeEventListener(WHATS_NEW_OPEN_EVENT, open);
  }, []);
  // Onboarding fills the screen, one question at a time: nothing pops over it.
  const onboarding = location.pathname.startsWith('/onboarding');
  const popupsHeld = outageShown || whatsNewDue || whatsNewShown || onboarding;

  // A referral code picked up from someone's link before signing in (Google
  // sign-in, the app): add it to the account once. The server refuses
  // accounts that are not new.
  useEffect(() => {
    if (userId) claimPendingRef(isNative() ? 'app' : 'claim');
  }, [userId]);

  useEffect(() => { setMobileOpen(false); }, [location.pathname]);
  useEffect(() => {
    document.body.style.overflow = mobileOpen ? 'hidden' : '';
    return () => { document.body.style.overflow = ''; };
  }, [mobileOpen]);

  const handleLogout = () => {
    if (!window.confirm('Sign out of AI QS?')) return;
    logout(); navigate('/login');
  };

  // Personalisation pages live behind one Settings group so the main nav
  // stays short: the submit → track → deliver loop and nothing else.
  const settingsChildren = [
    { path: '/my-rates', label: 'My Rates' },
    { path: '/ai-memory', label: 'AI Memory' },
    { path: '/branding', label: 'Branding & Logo' },
    { path: '/upgrade', label: 'My plan' },
    { path: '/refer', label: 'Refer a builder' },
  ];
  const settingsRoutePrefixes = ['/my-rates', '/ai-memory', '/branding', '/onboarding', '/upgrade', '/refer'];

  // The affiliate programme, near the top of the menu for customers: an
  // invitation before they apply, their dashboard once they have. Accounts
  // turned down get neither (Refer a builder still works for them).
  const aff = !isAdmin && user ? user.affiliate : null;
  const affStatus = aff ? aff.status : null;
  const affPct = aff && aff.pct != null ? Number(aff.pct) : null;
  const affMoney = (p) => '£' + (p / 100).toFixed(p % 100 ? 2 : 0);
  const affiliateItem = !aff ? null
    : affStatus === 'none'
      ? { path: '/affiliates', label: 'Become an affiliate', Icon: CoinsIcon, promo: true, sub: affPct ? 'Earn ' + affPct + '% of what they pay' : 'Earn on every builder you send', tour: 'affiliate-nav' }
      : ['pending', 'approved', 'suspended'].includes(affStatus)
        ? {
            path: '/affiliate', label: 'Affiliate dashboard', Icon: CoinsIcon, tour: 'affiliate-nav',
            sub: affStatus === 'pending' ? 'Application pending' : affStatus === 'suspended' ? 'On hold'
              : aff.earnedPence > 0 ? affMoney(aff.earnedPence) + ' earned' : null,
            subTone: affStatus === 'pending' ? 'warning' : affStatus === 'suspended' ? 'danger' : 'success',
          }
        : null;
  const isSettingsRouteActive = settingsRoutePrefixes.some(p => location.pathname === p || location.pathname.startsWith(p + '/'));

  const navItems = [
    // MAX leads for accounts it is switched on for: ask, and it prices the
    // job from their rates. Big jobs still go through Submit Drawings.
    { path: '/jobs/new', label: 'Price a job', Icon: PoundIcon, maxOnly: true, tour: 'price-job-nav' },
    { action: 'max', label: 'Ask MAX', Icon: MicIcon, maxOnly: true, tour: 'max-nav' },
    // Submit Drawings leads: the QS-team route is the primary path while the
    // chatbot is in its testing phase.
    { path: '/submit-drawings', label: 'Submit Drawings', Icon: UploadIcon },
    { path: '/dashboard', label: 'My Projects', Icon: NewProjectIcon },
    { path: '/estimates', label: 'Estimates', Icon: PoundIcon, maxOnly: true },
    // Contracts sent from estimates: signed online, the signed copies kept.
    { path: '/contracts', label: 'Contracts', Icon: FilePenIcon, maxOnly: true },
    // Live merchant prices: what MAX costs every estimate's materials at.
    { path: '/materials', label: 'Material prices', Icon: PackageIcon, maxOnly: true, badge: 'Live' },
    // Jobs: every job priced through Price a job, with its rooms and estimate.
    { path: '/surveys', label: 'Jobs', Icon: CameraIcon, badge: 'New' },
    { path: '/chat', label: 'AI Chat', Icon: ChatIcon },
    // Short videos of the portal doing each thing, ticked off as they go.
    { path: '/learn', label: 'How-to videos', Icon: PlayIcon },
    // The MAX packages, for accounts without one. On the website (Stripe) and
    // in an iOS build with StoreKit (App Store); an app build without it sells
    // nothing (App Store rule 3.1.1), so there it has no entry.
    { path: '/upgrade', label: 'Upgrade to MAX', Icon: SparklesIcon, upsell: true, clientOnly: true },
    ...(affiliateItem ? [affiliateItem] : []),
    { group: 'settings', label: 'Settings', Icon: SettingsIcon, children: settingsChildren, tour: 'settings' },
    { path: '/admin/submissions', label: 'Submissions Inbox', Icon: ClientsIcon, adminOnly: true, badge: 'New' },
    { path: '/admin/users', label: 'Users', Icon: ClientsIcon, adminOnly: true },
    { path: '/admin', label: 'Admin Dashboard', Icon: SettingsIcon, adminOnly: true },
  ];

  const visibleNavItems = navItems.filter(item => {
    if (item.adminOnly && !isAdmin) return false;
    if (item.clientOnly && isAdmin) return false;
    if (item.maxOnly && !maxEnabled) return false;
    if (item.upsell && (maxEnabled || !canBuy())) return false;
    return true;
  });

  // Expanded state for the Settings group. Persists within a session and
  // auto-opens when navigating to one of its children.
  const [settingsExpanded, setSettingsExpanded] = useState(isSettingsRouteActive);
  useEffect(() => { if (isSettingsRouteActive) setSettingsExpanded(true); }, [isSettingsRouteActive]);

  // Sidebar keeps the AI QS dark navy gradient in dark mode; flat surface in light.
  const sidebarBg = mode === 'dark'
    ? 'linear-gradient(180deg, #0A0F1C 0%, #0D1424 100%)'
    : t.sidebar;

  // Bottom nav (phones): the 4-5 most-used destinations per persona. Only on
  // top-level list pages — detail pages and editors have their own pinned
  // action bars, and the chat composer needs the full height.
  const bottomNavItems = isAdmin
    ? [
        { path: '/admin/submissions', label: 'Inbox', Icon: InboxIcon },
        { path: '/dashboard', label: 'Jobs', Icon: FolderIcon },
        { path: '/admin/users', label: 'Users', Icon: ClientsIcon },
        { path: '/chat', label: 'Chat', Icon: ChatIcon },
      ]
    : (maxEnabled
        ? [
            { path: '/dashboard', label: 'Projects', Icon: FolderIcon },
            { path: '/surveys', label: 'Jobs', Icon: CameraIcon },
            { action: 'max', label: 'MAX', Icon: MicIcon },
            { path: '/estimates', label: 'Estimates', Icon: PoundIcon },
            { path: '/submit-drawings', label: 'Submit', Icon: UploadIcon },
          ]
        : [
            { path: '/dashboard', label: 'Projects', Icon: FolderIcon },
            { path: '/submit-drawings', label: 'Submit', Icon: UploadIcon },
            { path: '/chat', label: 'Chat', Icon: ChatIcon },
          ]);
  const bottomNavRoutes = [
    '/dashboard', '/submit-drawings', '/estimates', '/contracts', '/materials', '/surveys', '/learn',
    '/my-rates', '/ai-memory', '/branding',
    '/admin', '/admin/users', '/admin/submissions',
  ];
  const showBottomNav = bottomNavRoutes.includes(location.pathname);

  return (
    <div className={`app-shell${showBottomNav ? ' app-shell--tabs' : ''}`} style={{ background: t.bg }}>

      {/* ── Mobile header ── */}
      <header className="mobile-header-bar" style={{
        position: 'fixed', top: 0, left: 0, right: 0, zIndex: 300,
        height: 'calc(var(--mobile-header-h) + var(--safe-top))', background: t.surface,
        borderBottom: `1px solid ${t.border}`,
        alignItems: 'center', justifyContent: 'space-between',
        padding: 'var(--safe-top) calc(16px + var(--safe-right)) 0 calc(16px + var(--safe-left))',
      }}>
        <button
          onClick={() => setMobileOpen(o => !o)}
          className="ui-icon-btn"
          style={{ width: 40, height: 40, color: t.text }}
          aria-label="Toggle menu"
        >
          {mobileOpen
            ? <XIcon size={22} color="currentColor" />
            : <MenuIcon size={22} color="currentColor" />}
        </button>
        <div style={{ fontWeight: 800, fontSize: 17, letterSpacing: '0.01em', whiteSpace: 'nowrap' }}>
          <span style={{ color: t.text }}>AI</span>
          <span style={{ color: '#F59E0B' }}> QS</span>
        </div>
        {isAdmin ? <NotificationBell /> : <div style={{ width: 30 }} />}
      </header>

      {/* ── Mobile overlay ── */}
      {mobileOpen && (
        <div
          className="mobile-overlay"
          onClick={() => setMobileOpen(false)}
          style={{
            position: 'fixed', inset: 0, zIndex: 199,
            background: 'rgba(0,0,0,0.55)', backdropFilter: 'blur(4px)',
          }}
        />
      )}

      {/* ── Sidebar ── */}
      <aside
        className={`sidebar-panel ${mobileOpen ? 'open' : ''}`}
        data-tour="sidebar-nav"
        style={{
          position: 'fixed', top: 0, left: 0, bottom: 0, width: 'calc(var(--sidebar-width) + var(--safe-left))',
          background: sidebarBg,
          borderRight: `1px solid ${t.sidebarBorder}`,
          display: 'flex', flexDirection: 'column', justifyContent: 'space-between',
          zIndex: 200, overflowY: 'auto',
          transition: 'transform 0.3s cubic-bezier(0.22,1,0.36,1)',
        }}
      >
        {/* Top section */}
        <div style={{ padding: '20px 12px 16px' }}>

          {/* Logo — the AI QS wordmark (matches the homepage logo: "AI" in
              ink, "QS" in amber, letterspaced strapline beneath). */}
          <div className="sidebar-brand" style={{
            display: 'flex', alignItems: 'center', justifyContent: 'space-between',
            marginBottom: 28, padding: '2px 6px',
          }}>
            <div>
              <div style={{
                fontWeight: 800, fontSize: 21, lineHeight: 1.1,
                letterSpacing: '0.01em', whiteSpace: 'nowrap',
              }}>
                <span style={{ color: t.text }}>AI</span>
                <span style={{ color: '#F59E0B' }}> QS</span>
              </div>
              <div style={{
                fontSize: 9, fontWeight: 600, letterSpacing: '0.18em',
                color: isAdmin ? t.gold : t.textMuted,
                textTransform: 'uppercase', marginTop: 3, whiteSpace: 'nowrap',
              }}>
                {isAdmin ? 'Admin Portal' : 'Client Portal'}
              </div>
            </div>
            {isAdmin && <NotificationBell />}
          </div>

          {/* Nav items */}
          <nav style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
            {visibleNavItems.map(item => {
              if (item.action === 'max') {
                return (
                  <button
                    key="max"
                    type="button"
                    className="ui-nav-item"
                    data-tour={item.tour}
                    onClick={() => { setMobileOpen(false); openMax({ open: true, keyboard: true }); }}
                    title="Ask MAX — ⌘J"
                  >
                    <item.Icon size={16} color="var(--accent-bright)" />
                    <span className="ui-nav-item__label">{item.label}</span>
                    <Badge tone="accent" size="sm" outlined>New</Badge>
                  </button>
                );
              }
              if (item.group) {
                return (
                  <NavGroup
                    key={item.group}
                    item={item}
                    expanded={settingsExpanded}
                    onToggle={() => setSettingsExpanded(v => !v)}
                    isAnyActive={isSettingsRouteActive}
                    setMobileOpen={setMobileOpen}
                    location={location}
                  />
                );
              }
              return (
                <NavLink
                  key={item.path}
                  to={item.path}
                  end={item.path === '/dashboard' || item.path === '/admin'}
                  data-tour={item.tour || (item.path === '/submit-drawings' ? 'submit-drawings' : item.path === '/chat' ? 'chat-nav' : undefined)}
                  className={({ isActive }) => `ui-nav-item${isActive ? ' ui-nav-item--active' : ''}${item.promo ? ' ui-nav-item--promo' : ''}`}
                  onClick={(e) => {
                    if (window.__aiqs_chat_sending) {
                      e.preventDefault();
                      if (!window.confirm('The AI is still processing your request. If you leave now, the response will be lost.\n\nLeave anyway?')) return;
                      window.__aiqs_chat_sending = false;
                    }
                    setMobileOpen(false);
                  }}
                >
                  {({ isActive }) => (
                    <>
                      {isActive && <div className="ui-nav-item__bar" />}
                      <item.Icon size={16} color={isActive || item.promo ? 'var(--accent-bright)' : 'currentColor'} />
                      <span className="ui-nav-item__label">
                        {item.label}
                        {item.sub && <span className={'ui-nav-item__sub' + (item.subTone ? ' ui-nav-item__sub--' + item.subTone : '')}>{item.sub}</span>}
                      </span>
                      {item.badge && <Badge tone="accent" size="sm" outlined>{item.badge}</Badge>}
                    </>
                  )}
                </NavLink>
              );
            })}
          </nav>
        </div>

        {/* Bottom section */}
        <div style={{ padding: '12px 12px 20px', borderTop: `1px solid ${t.sidebarBorder}` }}>

          {/* User info */}
          <div style={{
            display: 'flex', alignItems: 'center', gap: 10,
            padding: '8px 10px', marginBottom: 8,
          }}>
            <div style={{
              width: 30, height: 30, borderRadius: '50%', flexShrink: 0,
              background: t.gradientAccent,
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              fontSize: 12, fontWeight: 700, color: '#0A0F1C',
            }}>
              {(user?.fullName || user?.email || 'U')[0].toUpperCase()}
            </div>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{
                fontSize: 12.5, fontWeight: 600, color: t.text,
                whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
              }}>
                {user?.fullName || 'User'}
              </div>
              <div style={{
                fontSize: 10.5, color: t.textMuted,
                whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
              }}>
                {user?.email}
              </div>
            </div>
          </div>

          {/* Country — sets currency, VAT and rate library; also where a
              client redoes onboarding. */}
          {!isAdmin && (
            <button onClick={() => setCountryOpen(true)} className="ui-nav-item" style={{ marginBottom: 2 }}
              title="Change country or redo onboarding">
              {/* No flag emoji: Windows draws them as two letters ("ZA"). */}
              <MapPinIcon size={15} color="currentColor" />
              {user?.country ? (user.countryName || (myCountry && myCountry.name) || 'Country') + ' · ' + (user.currencySymbol || '') + ' ' + (user.currency || '') : 'Set your country'}
            </button>
          )}

          {/* What's new in MAX — the release card, again. The dot until it has been seen. */}
          <button onClick={() => { setMobileOpen(false); openWhatsNew(); }} className="ui-nav-item" style={{ marginBottom: 2 }}>
            <SparklesIcon size={15} color="currentColor" />
            What's new
            {user && user.whatsNew && !whatsNewShown && <span className="wn-dot" aria-label="new" />}
          </button>

          {/* Light/dark toggle */}
          <button onClick={toggle} className="ui-nav-item" style={{ marginBottom: 2 }}>
            {mode === 'dark'
              ? <SunIcon size={15} color="currentColor" />
              : <MoonIcon size={15} color="currentColor" />}
            {mode === 'dark' ? 'Light mode' : 'Dark mode'}
          </button>

          {/* In the app: news and offers by push, on or off (Apple 4.5.4). */}
          <PromoPushMenuToggle />

          {/* In the app, for admins: check that notifications reach this
              phone without having to deliver a real job. */}
          {isAdmin && pushAvailable() && (
            <button
              className="ui-nav-item" style={{ marginBottom: 2 }} disabled={testingPush}
              onClick={async () => {
                setTestingPush(true);
                const msg = await sendTestPush();
                setTestingPush(false);
                window.alert(msg);
              }}
            >
              <BellIcon size={15} color="currentColor" />
              {testingPush ? 'Sending…' : 'Send test notification'}
            </button>
          )}

          {/* Logout */}
          <button onClick={handleLogout} className="ui-nav-item ui-nav-item--logout">
            <LogOutIcon size={15} color="currentColor" />
            Sign out
          </button>
          {!isAdmin && (
            <button onClick={() => setDeleteOpen(true)} className="ui-nav-item"
              style={{ fontSize: 11.5, color: 'var(--text-muted)', padding: '6px 12px', minHeight: 0 }}>
              Delete account
            </button>
          )}
        </div>
      </aside>

      {/* ── Main content ── */}
      <main style={{
        flex: 1,
        marginLeft: 'calc(var(--sidebar-width) + var(--safe-left))',
        background: t.bg,
        transition: 'background 0.2s',
      }} className={`main-content${showBottomNav ? ' has-bottom-nav' : ''}`}>
        <Outlet />
      </main>

      {/* ── Bottom nav (phones) ── */}
      {showBottomNav && (
        <nav className="bottom-nav" aria-label="Primary">
          {bottomNavItems.map(item => {
            if (item.action === 'max') {
              return (
                <button key="max" type="button" className="bottom-nav-item" onClick={() => { selectionChanged(); openMax({ open: true, keyboard: true }); }} aria-label="Ask MAX">
                  <item.Icon size={20} color="var(--accent)" />
                  {item.label}
                </button>
              );
            }
            const active = location.pathname === item.path || location.pathname.startsWith(item.path + '/');
            return (
              <NavLink key={item.path} to={item.path} onClick={selectionChanged} className={`bottom-nav-item${active ? ' active' : ''}`}>
                <item.Icon size={20} color="currentColor" />
                {item.label}
              </NavLink>
            );
          })}
          <button type="button" className="bottom-nav-item" onClick={() => setMobileOpen(true)}>
            <MenuIcon size={20} color="currentColor" />
            More
          </button>
        </nav>
      )}

      {/* December 2026 system outage: email jobs sent since 4 Dec to submissions@. */}
      {outageOpen && <OutageNotice user={user} onClose={() => setOutageOpen(false)} />}

      {/* What's new in MAX — once per account per release, and from the menu. */}
      <WhatsNew open={whatsNewOpen && !outageOpen} auto={whatsNewAuto} onClose={() => setWhatsNewOpen(false)} />
      <EmailConnectReturn />

      {/* Trustpilot review ask — every non-admin user, once. */}
      {!isAdmin && !popupsHeld && <TrustpilotPopup />}

      {/* Popups written in Admin → Announcements: on the dashboard, once each,
          after anything else on screen has closed. */}
      {!isAdmin && !popupsHeld && <AnnouncementPopup />}

      {/* Black Friday 2026 scratch card — by itself once a day on the
          dashboard while the sale runs; ?deals=1 opens it anywhere (admins
          too, to see it). Nothing outside the sale or inside the iOS app. */}
      {!popupsHeld && <BlackFridayPopup />}

      {/* MAX has arrived — what it does and the plans, once per account
          (admins see it with ?launch=1 on any page). */}
      {/* Once per account: the how-to videos exist. In place of the old tour and MAX showcase. */}
      {!popupsHeld && <LearnWelcome />}

      {/* Country: asked once of anyone who hasn't set it (onboarding sets it
          itself, so it isn't asked twice there). */}
      {!isAdmin && !popupsHeld && user && !user.country && location.pathname !== '/onboarding' && <CountryPromptModal />}
      {countryOpen && <CountrySettingsModal onClose={() => setCountryOpen(false)} />}
      {deleteOpen && <DeleteAccountModal onClose={() => setDeleteOpen(false)} />}

      {/* MAX — renders nothing for accounts it is not switched on for. */}
      {!onboarding && <MaxPanel />}
    </div>
  );
}
