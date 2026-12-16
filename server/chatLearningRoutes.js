// ═══════════════════════════════════════════════════════════════════════════════
// CHAT LEARNING — ADMIN API — server/chatLearningRoutes.js
//
// Behind Admin → Chat learning (src/components/admin/ChatLearningTab.js). Admin
// only. See chatLearning.js for what is collected and how it is used.
//
//   GET  /api/admin/chat-learning?status=pending|approved|rejected|covered|all
//   POST /api/admin/chat-learning/group        group the open questions now
//   POST /api/admin/chat-learning/:id/review   { action, answer?, audience? }
// ═══════════════════════════════════════════════════════════════════════════════

const express = require('express');
const db = require('./database');
const { authMiddleware, adminMiddleware } = require('./auth');
const chatLearning = require('./chatLearning');

const router = express.Router();
const guard = [authMiddleware, adminMiddleware];

const REVIEW_ERRORS = {
  not_found: [404, 'That suggestion no longer exists.'],
  answer_required: [400, 'Write the answer before approving it.'],
  answer_needs_input: [400, 'The draft still says NEEDS INPUT — write the answer before approving it.'],
  answer_too_long: [400, `Keep the answer under ${chatLearning.ANSWER_MAX_CHARS} characters; the assistant puts it in its own words.`],
  bad_action: [400, 'Unknown action.'],
};

router.get('/admin/chat-learning', ...guard, (req, res) => {
  try {
    const status = String(req.query.status || 'pending');
    if (status !== 'all' && !chatLearning.STATUSES.includes(status)) return res.status(400).json({ error: 'Unknown status' });
    res.json({ ...chatLearning.overview(db), suggestions: chatLearning.listSuggestions(db, { status }) });
  } catch (e) {
    console.error('[ChatLearning] list failed:', e.message);
    res.status(500).json({ error: 'Could not load the chat learning queue' });
  }
});

let grouping = null;
router.post('/admin/chat-learning/group', ...guard, async (req, res) => {
  if (!process.env.ANTHROPIC_API_KEY) return res.status(503).json({ error: 'The AI service is not configured on this server.' });
  if (grouping) return res.status(409).json({ error: 'Already grouping — try again in a minute.' });
  try {
    grouping = chatLearning.groupPending(db, { apiKey: process.env.ANTHROPIC_API_KEY, trigger: 'manual' });
    const result = await grouping;
    if (result.error) return res.status(502).json({ error: 'Grouping failed: ' + result.error });
    res.json(result);
  } catch (e) {
    console.error('[ChatLearning] group failed:', e.message);
    res.status(500).json({ error: 'Grouping failed' });
  } finally { grouping = null; }
});

router.post('/admin/chat-learning/:id/review', ...guard, (req, res) => {
  const { action, answer, audience } = req.body || {};
  try {
    const out = chatLearning.review(db, req.params.id, { action, answer, audience, reviewer: req.user.email || req.user.id });
    if (out.error) {
      const [status, msg] = REVIEW_ERRORS[out.error] || [400, out.error];
      return res.status(status).json({ error: msg, code: out.error });
    }
    res.json(out);
  } catch (e) {
    console.error('[ChatLearning] review failed:', e.message);
    res.status(500).json({ error: 'Could not save that' });
  }
});

module.exports = router;
