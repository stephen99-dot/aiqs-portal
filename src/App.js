import { Navigate, Route, Routes, BrowserRouter, useParams, useLocation } from 'react-router-dom';
import { nextFromUrl, takeNext } from './utils/next';
import { useAuth, AuthProvider } from './context/AuthContext';
import { ThemeProvider, useTheme } from './context/ThemeContext';
import { ToastProvider } from './ui';
import Layout from './components/Layout';

// Pages
import LoginPage from './pages/LoginPage';
import RegisterPage from './pages/RegisterPage';
import ForgotPasswordPage from './pages/ForgotPasswordPage';
import DeleteAccountInfoPage from './pages/DeleteAccountInfoPage';
import DashboardPage from './pages/DashboardPage';
import NewProjectPage from './pages/NewProjectPage';
import ProjectDetailPage from './pages/ProjectDetailPage';
import ChatPage from './pages/ChatPage';
import AdminPage from './pages/AdminPage';
import PaymentSuccessPage from './pages/PaymentSuccessPage';
import MaxWelcomePage from './pages/MaxWelcomePage';
import MaterialsPage from './pages/MaterialsPage';
import UpgradePage from './pages/UpgradePage';
import UserManagementPage from './pages/UserManagementPage';
import MyRatesPage from './pages/MyRatesPage';
import AIMemoryPage from './pages/AIMemoryPage';
import OnboardingPage from './pages/OnboardingPage';
import MagicLinkPage from './pages/MagicLinkPage';
import TeamInvitePage from './pages/TeamInvitePage';
import SubmitDrawingsPage from './pages/SubmitDrawingsPage';
import SubmissionsInboxPage from './pages/SubmissionsInboxPage';
import BuilderPackPage from './pages/BuilderPackPage';
import FindingsEditorPage from './pages/FindingsEditorPage';
import VariationApprovalPage from './pages/VariationApprovalPage';
import QuoteAcceptancePage from './pages/QuoteAcceptancePage';
import ContractSignPage from './pages/ContractSignPage';
import ContractPage from './pages/ContractPage';
import ContractsPage from './pages/ContractsPage';
import InvoicePublicPage from './pages/InvoicePublicPage';
import BrandingPage from './pages/BrandingPage';
import OAuthSuccessPage from './pages/OAuthSuccessPage';
import EstimatesPage from './pages/EstimatesPage';
import EstimatePage from './pages/EstimatePage';
import SurveysPage from './pages/SurveysPage';
import NewJobPage from './pages/NewJobPage';
import LearnPage from './pages/LearnPage';
import SurveyPage from './pages/SurveyPage';
import SurveyRoomPage from './pages/SurveyRoomPage';
import SurveyFloorPage from './pages/SurveyFloorPage';
import ReferralLandingPage from './pages/ReferralLandingPage';
import AffiliatesPage from './pages/AffiliatesPage';
import ReferPage from './pages/ReferPage';
import AffiliatePage from './pages/AffiliatePage';
import WhatsAppWidget from './components/WhatsAppWidget';
import AdminNotifications from './components/AdminNotifications';
import OfflineBanner from './components/OfflineBanner';
import NativeBridge from './native/NativeBridge';

function ProtectedRoute({ children }) {
  const { user, loading } = useAuth();
  const location = useLocation();
  if (loading) return <div className="loading-screen"><div className="loading-mark">QS</div></div>;
  if (!user) {
    // Back from a MAX checkout on the website, not signed in: say what was
    // bought and whether to log in or create the account, not a bare login.
    if (location.pathname === '/payment-success' && new URLSearchParams(location.search).get('plan') === 'max') {
      return <Navigate to={'/max-welcome' + location.search} replace />;
    }
    // Come back here after signing in (the website links straight to
    // /upgrade?plan=…, for instance).
    const here = location.pathname + location.search;
    return <Navigate to={here && here !== '/' ? '/login?next=' + encodeURIComponent(here) : '/login'} replace />;
  }
  return children;
}

function GuestRoute({ children }) {
  const { user, loading } = useAuth();
  if (loading) return <div className="loading-screen"><div className="loading-mark">QS</div></div>;
  if (user) return <Navigate to={nextFromUrl() || takeNext('/dashboard')} replace />;
  return children;
}

// Everyone lands on the BOQ-pipeline dashboard. Used for the catch-all and
// post-login redirect.
function ProjectVariationsRedirect() {
  const { id } = useParams();
  return <Navigate to={'/project/' + id} replace />;
}

function HomeRedirect() {
  const { user, loading } = useAuth();
  if (loading) return <div className="loading-screen"><div className="loading-mark">QS</div></div>;
  if (!user) return <Navigate to="/login" replace />;
  return <Navigate to="/dashboard" replace />;
}

function AppInner() {
  const { user } = useAuth();
  const { t } = useTheme();

  return (
    <BrowserRouter>
      {/* Native shell glue (deep links, status bar, splash) — a no-op on the web. */}
      <NativeBridge />
      <OfflineBanner />
      <Routes>
        <Route path="/login" element={<GuestRoute><LoginPage /></GuestRoute>} />
        <Route path="/register" element={<GuestRoute><RegisterPage /></GuestRoute>} />
        <Route path="/forgot-password" element={<GuestRoute><ForgotPasswordPage /></GuestRoute>} />
        {/* Public: how to delete an account. Required by Google Play and
            Apple as a web address that works without signing in. */}
        <Route path="/delete-account" element={<DeleteAccountInfoPage />} />
        {/* Magic link — handles its own auth */}
        <Route path="/magic" element={<MagicLinkPage />} />
        {/* Where the server lands the browser after Google sign-in (?token=) */}
        <Route path="/auth/google/success" element={<OAuthSuccessPage />} />
        <Route path="/team-invite" element={<TeamInvitePage />} />
        {/* After a MAX checkout from the website, not signed in — public. */}
        <Route path="/max-welcome" element={<MaxWelcomePage />} />
        {/* Public variation approval — outside ProtectedRoute on purpose. */}
        <Route path="/v/:token" element={<VariationApprovalPage />} />
        {/* Public quote/invoice views — kept so links already sent to
            builders' clients keep resolving (Office in a Box itself is
            retired; nothing in the portal creates new ones). */}
        <Route path="/q/:token" element={<QuoteAcceptancePage />} />
        {/* Public contract signing — the builder's client, no account. */}
        <Route path="/c/:token" element={<ContractSignPage />} />
        <Route path="/i/:token" element={<InvoicePublicPage />} />
        {/* Someone's referral link, and the affiliate application: public. */}
        <Route path="/r/:code" element={<ReferralLandingPage />} />
        <Route path="/affiliates" element={<AffiliatesPage />} />
        {/* Protected routes */}
        <Route element={<ProtectedRoute><Layout /></ProtectedRoute>}>
          <Route path="/dashboard" element={<DashboardPage />} />
          <Route path="/new-project" element={<NewProjectPage />} />
          <Route path="/submit-drawings" element={<SubmitDrawingsPage />} />
          <Route path="/project/:id" element={<ProjectDetailPage />} />
          <Route path="/chat" element={<ChatPage />} />
          {/* MAX small-job estimates — drafted by MAX, edited and sent here. */}
          <Route path="/estimates" element={<EstimatesPage />} />
          <Route path="/estimates/:id" element={<EstimatePage />} />
          <Route path="/estimates/:id/contract" element={<ContractPage />} />
          {/* Every contract: who has signed, the signed copies. */}
          <Route path="/contracts" element={<ContractsPage />} />
          <Route path="/materials" element={<MaterialsPage />} />
          <Route path="/surveys" element={<SurveysPage />} />
          <Route path="/jobs/new" element={<NewJobPage />} />
          <Route path="/surveys/new" element={<NewJobPage />} />
          <Route path="/learn" element={<LearnPage />} />
          <Route path="/surveys/:id" element={<SurveyPage />} />
          <Route path="/surveys/:id/rooms/:roomId" element={<SurveyRoomPage />} />
          <Route path="/surveys/:id/floor-plan" element={<SurveyFloorPage />} />
          <Route path="/my-rates" element={<MyRatesPage />} />
          <Route path="/ai-memory" element={<AIMemoryPage />} />
          <Route path="/refer" element={<ReferPage />} />
          <Route path="/affiliate" element={<AffiliatePage />} />
          <Route path="/onboarding" element={<OnboardingPage />} />
          <Route path="/admin" element={<AdminPage />} />
          <Route path="/admin/users" element={<UserManagementPage theme={t} />} />
          <Route path="/admin/submissions" element={<SubmissionsInboxPage />} />
          {/* Variations are retired. Old bookmarks land on the dashboard or the
              project; the customer's approval page (/v/:token) still works for
              links already sent. */}
          <Route path="/variations" element={<Navigate to="/dashboard" replace />} />
          <Route path="/project/:id/variations" element={<ProjectVariationsRedirect />} />
          <Route path="/project/:id/builder-pack" element={<BuilderPackPage />} />
          <Route path="/project/:id/findings" element={<FindingsEditorPage />} />
          {/* Office in a Box is retired. Old bookmarks land on the dashboard
              rather than anywhere that sells a second product — signing up
              here and then again somewhere else is what confused people. */}
          <Route path="/office" element={<Navigate to="/dashboard" replace />} />
          <Route path="/jobs" element={<Navigate to="/dashboard" replace />} />
          <Route path="/money" element={<Navigate to="/dashboard" replace />} />
          <Route path="/clients" element={<Navigate to="/dashboard" replace />} />
          <Route path="/documents" element={<Navigate to="/dashboard" replace />} />
          <Route path="/tools" element={<Navigate to="/dashboard" replace />} />
          <Route path="/estimator" element={<Navigate to="/dashboard" replace />} />
          <Route path="/calculators" element={<Navigate to="/dashboard" replace />} />
          <Route path="/pm" element={<Navigate to="/dashboard" replace />} />
          <Route path="/finance" element={<Navigate to="/dashboard" replace />} />
          <Route path="/invoices" element={<Navigate to="/dashboard" replace />} />
          <Route path="/office-in-a-box" element={<Navigate to="/dashboard" replace />} />
          <Route path="/office-demo" element={<Navigate to="/dashboard" replace />} />
          <Route path="/ai-trades-pilot" element={<Navigate to="/dashboard" replace />} />
          <Route path="/branding" element={<BrandingPage />} />
          {/* The MAX packages: buy, switch, cancel. /plans is the same page. */}
          <Route path="/upgrade" element={<UpgradePage />} />
          <Route path="/plans" element={<Navigate to="/upgrade" replace />} />
          <Route path="/payment-success" element={<PaymentSuccessPage />} />
        </Route>
        <Route path="*" element={<HomeRedirect />} />
      </Routes>
      {/* Customer support widget — not for admins, who are the people answering it. */}
      {user && user.role !== 'admin' && <WhatsAppWidget theme={t} userName={user?.fullName} />}
      <AdminNotifications />
    </BrowserRouter>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <ThemeProvider>
        <ToastProvider>
          <AppInner />
        </ToastProvider>
      </ThemeProvider>
    </AuthProvider>
  );
}
