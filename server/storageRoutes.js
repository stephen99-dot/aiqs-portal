// Admin → Storage: what is on the Render disk, and the two clean-ups
// (server/diskUsage.js).
const express = require('express');
const { authMiddleware, adminMiddleware } = require('./auth');
const disk = require('./diskUsage');

const router = express.Router();

function keepDays(v) {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) && n >= 7 && n <= 3650 ? n : 30;
}

router.get('/admin/storage', authMiddleware, adminMiddleware, async (req, res) => {
  try {
    res.json(await disk.report({ keepDays: keepDays(req.query.keep_days) }));
  } catch (e) {
    console.error('[Storage] report failed:', e.message);
    res.status(500).json({ error: 'Could not measure the disk: ' + e.message });
  }
});

router.post('/admin/storage/sweep-temp', authMiddleware, adminMiddleware, async (req, res) => {
  try {
    res.json(await disk.sweepTemp());
  } catch (e) {
    res.status(500).json({ error: 'Could not clear the temporary files: ' + e.message });
  }
});

// Deletes the server's copy of drawings that reached Google Drive more than
// older_than_days ago. Only ever on an admin's click.
router.post('/admin/storage/prune-submissions', authMiddleware, adminMiddleware, async (req, res) => {
  try {
    const days = keepDays(req.body && req.body.older_than_days);
    const out = await disk.pruneSubmissionCopies({ olderThanDays: days });
    const who = req.user || {};
    console.log('[Storage] ' + (who.email || who.id) + ' deleted server copies of ' + out.count + ' submission(s) older than ' + days + ' days, ' + disk.fmt(out.bytes));
    try {
      require('./activityRoutes').logActivity({
        event_type: 'storage_cleanup',
        title: 'Deleted server copies of ' + out.count + ' submitted drawing set' + (out.count === 1 ? '' : 's'),
        detail: 'Forwarded to Google Drive more than ' + days + ' days ago. Freed ' + disk.fmt(out.bytes) + '.',
        user_id: who.id, user_name: who.full_name, user_email: who.email,
      });
    } catch (e) { /* logging is best-effort */ }
    res.json(out);
  } catch (e) {
    res.status(500).json({ error: 'Could not delete the copies: ' + e.message });
  }
});

module.exports = { router };
