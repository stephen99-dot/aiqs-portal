require('dotenv').config();
const express = require('express');
const cors = require('cors');
const cookieParser = require('cookie-parser');
const path = require('path');
const routes = require('./routes');
const chatRoutes = require('./chat');
const stripeWebhook = require('./stripe-webhook');
const webhookRoutes = require('./webhookRoutes');
const creditRoutes = require('./creditRoutes');
const submissionRoutes = require('./submissionRoutes');
const rateRoutes = require('./rateRoutes');
const ratesExtra = require('./rates-extra');
const rateImportRoutes = require('./rateImportRoutes');
const projectsUsage = require('./projects-usage');
const { router: activityRoutes } = require('./activityRoutes');
const { router: pipelineRoutes } = require('./pipelineRoutes');
const variationRoutes = require('./variationRoutes');
const deliverableRoutes = require('./deliverableRoutes');
const brandingRoutes = require('./brandingRoutes');
const findingsRoutes = require('./findingsRoutes');
const enhanceBrief = require('./enhance-brief');
const memoryRoutes = require('./memoryRoutes');
const surveyRoutes = require('./surveyRoutes');
const agentRoutes = require('./agentRoutes');
const estimatorRoutes = require('./estimatorRoutes');
const financeRoutes = require('./financeRoutes');
const estimatorVariationRoutes = require('./estimatorVariationRoutes');
const quotePublicRoutes = require('./quotePublicRoutes');
const invoicePublicRoutes = require('./invoicePublicRoutes');
const invoiceRoutes = require('./invoiceRoutes');
const paymentScheduleRoutes = require('./paymentScheduleRoutes');
const documentsRoutes = require('./documentsRoutes');
const projectManagerRoutes = require('./projectManagerRoutes');
const materialsRoutes = require('./materialsRoutes');
const { authMiddleware } = require('./auth');
const app = express();
const PORT = process.env.PORT || 3001;
app.use(cors({ origin: true, credentials: true }));
app.post('/api/stripe/webhook', express.raw({ type: 'application/json' }), stripeWebhook);
app.use(express.json({ limit: '15mb' }));
app.use(cookieParser());
// Public build/version marker so we can confirm exactly which commit is live in
// production (Render sets RENDER_GIT_COMMIT/BRANCH automatically). Registered
// before the /api routers so nothing shadows it. No auth — exposes no secrets.
const SERVER_STARTED_AT = new Date().toISOString();
let SHARP_OK = null;
function sharpAvailable() {
  if (SHARP_OK === null) {
    try { require('sharp'); SHARP_OK = true; } catch (e) { SHARP_OK = false; }
  }
  return SHARP_OK;
}
app.get('/api/version', (req, res) => {
  res.json({
    commit: process.env.RENDER_GIT_COMMIT || 'unknown',
    branch: process.env.RENDER_GIT_BRANCH || 'unknown',
    service: process.env.RENDER_SERVICE_NAME || 'unknown',
    startedAt: SERVER_STARTED_AT,
    now: new Date().toISOString(),
    sharp: sharpAvailable(),
    marker: 'logo+sharp-status',
  });
});
// The theaiqs.co.uk "Send your drawings" form (no sign-in): keeps the drawings,
// puts the job in the Submissions inbox and emails the office with them
// attached. Replaces the Pipedream workflows. See enquiryRoutes.js.
app.use('/api', require('./enquiryRoutes'));
app.use('/api', routes);
app.use('/api', chatRoutes);
app.use('/api', webhookRoutes);
app.use('/api', enhanceBrief);
app.use('/api/credits', authMiddleware, creditRoutes);
// Public Drive-link callback (no auth — secret-protected; was used by Pipedream) MUST be registered
// before the authMiddleware-guarded mount, otherwise the auth runs first and
// rejects unauthenticated webhook calls.
app.post('/api/submissions/webhook/drive-link', submissionRoutes.driveLinkWebhookHandler);
app.use('/api/submissions', authMiddleware, submissionRoutes);
app.use('/api', rateRoutes);
app.use('/api', ratesExtra);
app.use('/api', rateImportRoutes);
app.use('/api', projectsUsage);
app.use('/api', activityRoutes);
// Admin → Storage: what is on the Render disk; leftover temp folders are
// swept on start-up and every few hours (server/diskUsage.js).
app.use('/api', require('./storageRoutes').router);
require('./diskUsage').startSweeper();
app.use('/api', pipelineRoutes);
app.use('/api', variationRoutes);
app.use('/api', deliverableRoutes);
app.use('/api', brandingRoutes);
app.use('/api', findingsRoutes);
app.use('/api', memoryRoutes);
// Account link for AI Trades Pilot (see partnerRoutes.js). Off until the
// shared key (SUPER_BRAIN_KEY) is set.
{
  const partner = require('./partnerRoutes');
  if (partner.router) app.use('/api', partner.router);
  else console.error('[partner] routes not mounted:', partner.routerError && partner.routerError.message);
}
app.use('/api', surveyRoutes);
// Popups written and switched on in Admin → Announcements.
app.use('/api', require('./announcements').router);
// How-to videos: the catalogue and what each account has watched. The files
// are served from videos/ at the repo root (see learn.js), not from the build.
app.use('/api/learn', require('./learnRoutes'));
// "What's new in MAX": the card shown once per account per release.
app.use('/api/whats-new', require('./whatsNew').router);
app.use('/videos', express.static(path.join(__dirname, '..', 'videos'), { maxAge: '1d' }));
// Trustpilot reviews for the sign-in page: /api/public/trustpilot (read) and
// the admin sync / listing under /api/admin/trustpilot.
app.use('/api', require('./trustpilotReviews').router);
app.use('/api', agentRoutes);
app.use('/api/estimator', estimatorRoutes);
// AI assistant on a saved quote — "tell it what changed, it proposes the edit".
// Self-contained router (see estimatorAssistantRoutes.js); mounted on the same
// prefix so it shares the estimator gates and the x-estimator-key header.
app.use('/api/estimator', require('./estimatorAssistantRoutes'));
// The same assistant on the Builder Pack / Client Copy screen — amends BOQ
// items and client-copy controls by chat. Auth-only, same project access rule
// as the other /projects/:id/builder-pack routes.
app.use('/api', require('./builderPackAssistantRoutes'));
// Admin → Chat learning: questions the AI Chat could not answer well, grouped
// with drafted answers for an admin to approve (chatLearning.js).
app.use('/api', require('./chatLearningRoutes'));
app.use('/api/finance', financeRoutes);
// Wave 4: Variations / Change Orders. Owner side is /api/change-orders to
// avoid colliding with the BOQ-pipeline /api/variations/:projectId routes.
// /api/public/variations is unauthenticated by design — that's the path the
// client opens via the shareable approval link.
app.use('/api/change-orders', estimatorVariationRoutes.ownerRouter);
app.use('/api/public/variations', estimatorVariationRoutes.publicRouter);
// A1: public quote acceptance — unauthenticated by design (tokened /q/<token>
// links), rate-limited inside the router.
app.use('/api/public/quotes', quotePublicRoutes);
// Contracts: the building contract sent from an estimate for the client to
// sign online (contractRoutes.js). Builder side behind the estimator gate;
// the client's /c/<token> side is tokened and rate-limited.
{
  const contracts = require('./contractRoutes');
  app.use('/api/contracts', contracts.router);
  app.use('/api/public/contracts', contracts.publicRouter);
}
// The website's MAX buttons and the page after checkout (billingRoutes.js).
// Mounted before the site chat, whose rate limit covers all of /api/public.
app.use('/api/public/max', require('./billingRoutes').publicRouter);
// Referral links (/r/CODE) and the affiliate application, plus the signed-in
// referral and affiliate pages and the admin tab (referrals.js).
app.use('/api/public', require('./referralRoutes').publicRouter);
app.use('/api/referrals', authMiddleware, require('./referralRoutes').router);
// The chat widget on the marketing site (theaiqs.co.uk). Unauthenticated by
// design — a stranger asking a question before they sign up — and rate-limited
// per IP inside the router.
app.use('/api/public', require('./siteChatRoutes'));
// A2: public invoice view (/i/<token>) — same posture.
app.use('/api/public/invoices', invoicePublicRoutes);
// B4: photos on jobs.
app.use('/api/job-photos', require('./jobPhotoRoutes').router);
// Wave 3: Invoices & payment schedules.
app.use('/api/invoices', invoiceRoutes);
app.use('/api/payment-schedules', paymentScheduleRoutes);
// Native Xero connection — one-button OAuth2, pushes invoices straight in.
app.use('/api/xero', require('./xeroRoutes'));
// Connect your email — builders send client mail from their own Gmail / Outlook.
app.use('/api/email-connection', require('./emailConnectionRoutes'));
// Address finder: postcode → the addresses there (Ideal Postcodes when keyed), else town + law.
app.use('/api/address', require('./addressLookup').router);
// Wave 5: Documents & Compliance — fillable templates -> branded PDF.
app.use('/api/documents', documentsRoutes);
// AI Project Manager — deterministic alerts engine (Part A) + LLM-grounded Q&A (Part B).
app.use('/api/pm', projectManagerRoutes);
// UK Materials Pricing — searchable catalogue + supplier price comparison that
// plugs into the quote builder. Gated behind the Office-in-a-Box add-on.
app.use('/api/materials', materialsRoutes);
// Wave 6: Intelligent Build Schedule (Stage 1). Available to all Office in a
// Box users — the router gates itself with authMiddleware + requireEstimator.
// See BUILD_SCHEDULE_SPEC.md.
app.use('/api/schedule', require('./scheduleRoutes'));
// Planning Leads (preview) — scan councils for recently-granted domestic
// applications and draft a headed intro letter. Locked to a single account
// (the router gates itself with authMiddleware + an email allowlist).
app.use('/api/planning-leads', require('./planningLeadsRoutes'));
// MAX — the AI estimator and assistant (see maxEngine.js). Chat and approvals
// stream over SSE; tools call this server back over loopback with the
// builder's own token. Who MAX is on for is decided in maxRollout.js.
app.use('/api/max', require('./maxRoutes'));
// MAX's microphone: MediaRecorder audio → server speech-to-text → text. Audio
// is transcribed from memory and dropped; nothing is written to disk.
app.use('/api/transcribe', require('./transcribeRoutes'));
// Room surveys ("Scan a room"): property visits with rooms, photos, measured
// quantities, AI analysis, exports and pricing through MAX. See roomSurveyRoutes.js.
app.use('/api/surveys', require('./roomSurveyRoutes'));
// The MAX packages: plans and prices, verify-after-checkout, switch, cancel,
// resume, customer portal. Buying is a Stripe Payment Link; the webhook above
// writes the plan onto the account. See maxPlans.js and billingRoutes.js.
app.use('/api/billing', require('./billingRoutes'));
// In-app purchases on iPhone: BOQ packs and the MAX packages bought through
// Apple, and App Store Server Notifications (renewals, refunds, expiry) at
// /api/apple/notifications. See appleIap.js.
app.use('/api/apple', require('./appleRoutes'));
// In-app purchases on Android: the same packs and packages bought through
// Google Play Billing, and Real-time developer notifications (Pub/Sub push)
// at /api/google/notifications. See googlePlay.js.
app.use('/api/google', require('./googleRoutes'));
// Black Friday 2026: the deals and a Stripe Checkout stamped with the credits.
app.use('/api/black-friday', require('./blackFriday').router);
// …and for the website, where the visitor isn't signed in.
app.use('/api/public/black-friday', require('./blackFriday').publicRouter);
// Accounts that had early access before the packages existed keep the
// Visualiser as a grant (one-off; an admin can take it off per account).
try { require('./maxPlans').backfillVisualiserGrants(); } catch (e) { console.warn('[MAX plans] backfill:', e.message); }
// Health endpoint. Registered BEFORE the SPA catch-all, or it would be served
// index.html and report healthy no matter what state the server was in.
// Also reports whether the evidence layer came up, which is how you verify a
// deploy turned it on.
app.get('/api/health', async function (req, res) {
  let evidence = 'off';
  try {
    const { isAvailable } = require('./evidenceClient');
    evidence = (await isAvailable()) ? 'ready' : 'off';
  } catch (e) { evidence = 'off'; }
  res.json({ ok: true, evidence, uptime_s: Math.round(process.uptime()) });
});

// iOS universal links: /.well-known/apple-app-site-association. Must sit
// before the SPA catch-all or Apple's crawler would be handed index.html.
app.use(require('./appLinks').router);
// iOS app: push device registration, and the web bundle the app updates itself from.
app.use('/api', require('./pushNotifications').router);
// News and offers by push: the app's yes/no, and Admin's sender (Apple 4.5.4).
app.use('/api', require('./promoPush').router);
app.use('/api', require('./appBundle').router);

if (process.env.NODE_ENV === 'production') {
  const buildPath = path.join(__dirname, '..', 'build');
  app.use(express.static(buildPath));
  app.get('*', function(req, res) { res.sendFile(path.join(buildPath, 'index.html')); });
}
// A3: automated payment reminders — twice-daily sweep, no-op without SMTP.
require('./paymentReminders').start();
require('./maxNotices').start();
// Chat learning: group the week's unanswered chat questions and draft answers.
require('./chatLearning').start();
// Failed MAX payments the Stripe webhook never told us about (stripe-webhook.js).
if (process.env.NODE_ENV !== 'test') require('./stripe-webhook').startCatchUp();
// One-off "come back on MAX" to old-plan accounts Stripe cancelled unpaid.
if (process.env.NODE_ENV !== 'test') require('./maxWinback').start();
// Rate onboarding — remind new signups to add their rates (day 3/7/14), and
// alert the admin the moment they do. Same twice-daily sweep pattern.
require('./rateOnboarding').start();
// Rate changes after that first time — edits, imports, corrections, deletions —
// roll up into one bell + email per client once they've stopped editing.
require('./rateChanges').start();
// Credit top-up drip — chase zero-balance accounts on day 2/4/6/8/10 after
// running out, then one final sign-off on day 12. Stops itself on top-up.
require('./creditNotifications').start();
// Referral rewards whose holding period is over: free jobs land, commission
// becomes payable (every 6 hours).
require('./referrals').start();
// Trustpilot reviews — read the public profile shortly after boot and every
// few hours, so the sign-in page shows the real reviews and keeps up.
require('./trustpilotReviews').start();
// Planning Leads — start the slow background harvester that fills the local
// planning-application store one area at a time, so scans never hit PlanIt live.
require('./planningData').startHarvester();
// Evidence sidecar — runs inside this container so it shares the uploads disk.
// Always optional: if Python or PyMuPDF is missing it logs one line and the
// portal carries on, with takeoffs reported as visual-only.
try { require('./evidenceSupervisor').start(); } catch (e) { console.error('[Evidence] supervisor failed to start:', e.message); }

const server = app.listen(PORT, '0.0.0.0', function() { console.log('  AI QS Server running on port ' + PORT); });

// ── Upload timeouts ──────────────────────────────────────────────────────────
// Node 18+ defaults server.requestTimeout to 300s (5 minutes) — measured from
// the first byte of the request to the last byte of the BODY, not from the
// response. A builder on a site connection pushing a 100 MB drawing set at
// ~3 Mbps needs ~4.5 minutes; at 2 Mbps, ~7. Node was destroying those sockets
// mid-upload, so the browser saw a generic network failure with no message
// after several minutes of apparent progress — "sometimes it works" being
// exactly the difference between a fast office line and a slow site one.
// 30 minutes covers the worst realistic case (a 20-file, 100 MB-a-file
// submission on a poor link) while still capping a genuinely stuck socket.
server.requestTimeout = 30 * 60 * 1000;
// Headers must still arrive promptly — this guards slowloris without touching
// body upload time. Must stay above keepAliveTimeout.
server.headersTimeout = 65 * 1000;
server.keepAliveTimeout = 61 * 1000;
// No per-socket inactivity timeout: a large upload is one long write with no
// inbound traffic, which some proxies would otherwise read as idle.
server.setTimeout(0);
