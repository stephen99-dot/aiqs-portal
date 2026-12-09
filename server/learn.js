// ═══════════════════════════════════════════════════════════════════════════════
// HOW-TO VIDEOS — server/learn.js
//
// Short screen recordings of the portal doing each thing, in place of written
// instructions: which ones exist, which a builder has ticked off
// (video_views), and the "next steps" the dashboard and the videos page
// suggest from what the account has actually done. The files live in
// videos/<key>.mp4 with a poster videos/<key>.jpg, served at /videos by the
// server (not bundled into the app, so an app update stays small).
// ═══════════════════════════════════════════════════════════════════════════════

const db = require('./database');
const rollout = require('./maxRollout');
const plans = require('./maxPlans');

// package: 'all' | 'max' | 'visualiser' — who the video is for (everyone
// sees every video; the label says which package a feature belongs to).
//
// The videos run as one flow, from setting up to a signed job: each belongs
// to a stage, and the list is in the order a builder works.
const STAGES = [
  { key: 'setup', title: 'Set up once', blurb: 'Your rates, your logo and your own email — done once, used on every job.' },
  { key: 'site', title: 'See the job', blurb: 'On site: the brief, the rooms and their sizes, and the finished room for the customer.' },
  { key: 'price', title: 'Price it', blurb: 'MAX prices the job from your rates, with the materials at today\'s merchant prices.' },
  { key: 'win', title: 'Win it', blurb: 'The quote becomes a contract, and your client signs it on their phone.' },
  { key: 'drawings', title: 'Bigger jobs', blurb: 'Send the drawings and the QS team prices the full job.' },
];
const VIDEOS = [
  { key: 'around', stage: 'setup', title: 'Around the portal', blurb: 'Where everything lives: MAX, jobs, estimates, contracts and material prices. One minute — start here.', page: '/dashboard', package: 'all', seconds: 46 },
  { key: 'rates', stage: 'setup', title: 'Your rates: how MAX prices from them', blurb: 'Your own rates come first, then the library adjusted for the site. Search, correct and import them here.', page: '/my-rates', package: 'all', seconds: 26 },
  { key: 'branding', stage: 'setup', title: 'Your logo and colours on every document', blurb: 'Upload the logo and pick your colours once; estimates, reports, contracts and client copies all wear them.', page: '/branding', package: 'all', seconds: 25 },
  { key: 'email', stage: 'setup', title: 'Send from your own email', blurb: 'Connect your mailbox once: quotes, contracts and invoices go to your clients from your address, and replies come straight back to you. Until then nothing is emailed — you get a link to send yourself.', page: '/branding', package: 'max', seconds: 42 },
  { key: 'job', stage: 'site', title: 'Start a job: three questions', blurb: 'Where it is, what needs done, and whether to draw up the rooms. The brief carries through to the first room and the price.', page: '/jobs/new', package: 'max', seconds: 32 },
  { key: 'room', stage: 'site', title: 'Scan a room: photos, sizes, openings', blurb: 'Photos from the corners, the length and width (or a LiDAR scan on an iPhone Pro), the doors and windows, what the customer wants. The plan draws itself and the quantities come off it.', page: '/surveys', package: 'max', seconds: 47 },
  { key: 'visualiser', stage: 'site', title: 'Show the customer the finished room', blurb: 'One photo and what is wanted: the Visualiser paints the finished room onto it. Slide between before and after; it goes in the report.', page: '/surveys', package: 'visualiser', seconds: 34 },
  { key: 'report', stage: 'site', title: 'The report, the Excel schedule and the plans', blurb: 'Three exports from any job: a branded PDF report, a schedule in Excel, and scaled floor plans from a scan.', page: '/surveys', package: 'max', seconds: 34 },
  { key: 'max', stage: 'price', title: 'Price a small job with MAX', blurb: 'Describe the job in a sentence and MAX prices it from your rates, with every quantity, rate and assumption on screen.', page: '/dashboard', package: 'max', seconds: 27 },
  { key: 'materials', stage: 'price', title: 'Material prices, live from the merchants', blurb: 'Today\'s prices at Wickes, Screwfix, Toolstation and B&Q, with when each was checked. Every estimate gets a buy list, each merchant\'s basket and a shopping list.', page: '/materials', package: 'max', seconds: 39 },
  { key: 'estimate', stage: 'price', title: 'Edit an estimate and send it as a quote', blurb: 'Change a quantity or a rate, save, and send the quote to the customer with your logo on it.', page: '/estimates', package: 'max', seconds: 31 },
  { key: 'contract', stage: 'win', title: 'Turn the quote into a contract', blurb: 'A UK building contract filled in from the estimate: your client, the work, the price and the payment stages. Check it, sign it yourself and send it.', page: '/estimates', package: 'max', seconds: 45 },
  { key: 'sign', stage: 'win', title: 'Your client signs on their phone', blurb: 'They open the link, read the key facts and sign with a finger — no app, no account. You both keep the signed PDF, and the job goes across to AI Trades Pilot if you use it.', page: '/contracts', package: 'max', seconds: 56 },
  { key: 'submit', stage: 'drawings', title: 'Get a BOQ: submit your drawings', blurb: 'Pick the project type, add the address and the drawings, say what the job is. The QS team prices it and it lands in My Projects.', page: '/submit-drawings', package: 'all', seconds: 36 },
];
const KEYS = new Set(VIDEOS.map((v) => v.key));
// The one-time "here are the videos" prompt, kept in the same table under a
// key no video uses, so it shows once per account and never again.
const INTRO_KEY = '_intro';

function freshUser(user) {
  try { return db.prepare('SELECT * FROM users WHERE id = ?').get(user.id) || user; } catch (e) { return user; }
}
function entitlementsFor(user) {
  const row = freshUser(user);
  let e = { visualiser: false };
  try { e = plans.entitlements(row); } catch (err) { e = { visualiser: false }; }
  return { max: !!rollout.isEnabledFor(row), visualiser: !!e.visualiser };
}

function watchedMap(userId) {
  const rows = db.prepare('SELECT video_key, watched_at FROM video_views WHERE user_id = ?').all(userId);
  return Object.fromEntries(rows.map((r) => [r.video_key, r.watched_at]));
}
function videosFor(userId) {
  const w = watchedMap(userId);
  return VIDEOS.map((v) => ({ ...v, src: '/videos/' + v.key + '.mp4', poster: '/videos/' + v.key + '.jpg', watched_at: w[v.key] || null }));
}
function progress(userId) {
  const w = watchedMap(userId);
  return { watched: VIDEOS.filter((v) => w[v.key]).length, total: VIDEOS.length };
}
// Tick a video off (or untick it). Returns when it was watched, or null.
function setWatched(userId, key, watched) {
  if (!KEYS.has(key)) throw Object.assign(new Error('No such video.'), { status: 404 });
  if (watched) db.prepare('INSERT OR REPLACE INTO video_views (user_id, video_key, watched_at) VALUES (?, ?, CURRENT_TIMESTAMP)').run(userId, key);
  else db.prepare('DELETE FROM video_views WHERE user_id = ? AND video_key = ?').run(userId, key);
  return watchedMap(userId)[key] || null;
}

// What to do next, from what the account has done so far. Each step names
// the page to do it on and the video that shows it. web_only steps are for
// the website: the iOS app sells nothing (App Store rule 3.1.1).
function nextSteps(user) {
  const ent = entitlementsFor(user);
  const count = (sql, ...args) => { try { return db.prepare(sql).get(...args).c; } catch (e) { return 0; } };
  const projects = count('SELECT COUNT(*) AS c FROM projects WHERE user_id = ?', user.id);
  const rates = count('SELECT COUNT(*) AS c FROM client_rate_library WHERE user_id = ?', user.id);
  const jobs = count('SELECT COUNT(*) AS c FROM room_surveys WHERE user_id = ?', user.id);
  const estimates = count("SELECT COUNT(*) AS c FROM quotes WHERE user_id = ? AND source = 'max'", user.id);
  const renders = count("SELECT COUNT(*) AS c FROM survey_photos WHERE user_id = ? AND kind = 'render'", user.id);
  let branding = null;
  try { branding = db.prepare('SELECT logo_filename FROM user_branding WHERE user_id = ?').get(user.id); } catch (e) { branding = null; }
  const emailOn = count("SELECT COUNT(*) AS c FROM email_connections WHERE user_id = ? AND status = 'active'", user.id);
  const contracts = count('SELECT COUNT(*) AS c FROM contracts WHERE user_id = ?', user.id);
  const steps = [];
  const rateStep = { key: 'rates', title: 'Set your rates', body: 'MAX and the QS team price from them before anything else.', path: '/my-rates', video: 'rates', done: rates > 0 };
  const logoStep = { key: 'branding', title: 'Add your logo', body: 'Every estimate, report, contract and client copy wears it.', path: '/branding', video: 'branding', done: !!(branding && branding.logo_filename) };
  const submitStep = { key: 'submit', title: 'Submit your first drawings', body: 'The QS team prices them and the BOQ lands in My Projects.', path: '/submit-drawings', video: 'submit', done: projects > 0 };
  if (ent.max) {
    // The flow, in the order a builder works: set up, see the job, price it, win it.
    steps.push(rateStep, logoStep);
    steps.push({ key: 'email', title: 'Connect your email', body: 'Quotes and contracts go to your clients from your own address.', path: '/branding', video: 'email', done: emailOn > 0 });
    steps.push({ key: 'job', title: 'Start your first job', body: 'Three questions, then the rooms or the price.', path: '/jobs/new', video: 'job', done: jobs > 0 });
    steps.push({ key: 'max', title: 'Price a small job with MAX', body: 'A sentence in, an estimate from your rates out.', path: '/dashboard', video: 'max', done: estimates > 0 });
    if (ent.visualiser) steps.push({ key: 'visualiser', title: 'Show a customer the finished room', body: 'One photo of the room and what they want.', path: '/surveys', video: 'visualiser', done: renders > 0 });
    steps.push({ key: 'contract', title: 'Send your first contract', body: 'From an estimate, signed by your client on their phone.', path: '/estimates', video: 'contract', done: contracts > 0 });
    steps.push(submitStep);
  } else {
    steps.push(submitStep, rateStep, logoStep);
    steps.push({ key: 'upgrade', title: 'See the MAX packages', body: 'MAX, Scan a room, contracts and the Visualiser.', path: '/upgrade', video: 'max', done: false, web_only: true });
  }
  return steps;
}

function introSeen(userId) { return !!db.prepare('SELECT 1 AS x FROM video_views WHERE user_id = ? AND video_key = ?').get(userId, INTRO_KEY); }
function markIntro(userId) { db.prepare('INSERT OR REPLACE INTO video_views (user_id, video_key, watched_at) VALUES (?, ?, CURRENT_TIMESTAMP)').run(userId, INTRO_KEY); }

module.exports = { VIDEOS, STAGES, videosFor, progress, setWatched, nextSteps, entitlementsFor, introSeen, markIntro };
