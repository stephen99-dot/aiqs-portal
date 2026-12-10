// ═══ What's new — server/whatsNew.js ════════════════════════════════════════
// The "What's new in MAX" card in the portal (src/components/WhatsNew.js):
// shown once per account per release, remembered here so it never comes back
// on another device. Accounts made after a release went out don't get it —
// everything is new to them, and the how-to videos welcome them instead.
//
//   /auth/me carries whatsNew: the release id when it is due, else null
//   POST /api/whats-new/:release/seen   it has been shown (or opened)
//
// A new release: add it to the top of RELEASES and write its card in
// WhatsNew.js under the same id.

const express = require('express');
const db = require('./database');
const { authMiddleware } = require('./auth');

const RELEASES = [
  { id: 'max-2026-12b', published: '2026-12-10' },
  { id: 'max-2026-12', published: '2026-12-08' },
];
const CURRENT = RELEASES[0];

db.exec(`
  CREATE TABLE IF NOT EXISTS whats_new_seen (
    user_id TEXT NOT NULL,
    release TEXT NOT NULL,
    seen_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (user_id, release)
  );
`);

function seen(userId, release = CURRENT.id) {
  return !!db.prepare('SELECT 1 FROM whats_new_seen WHERE user_id = ? AND release = ?').get(userId, release);
}

// The release id if this account should see the card on its next visit.
function dueFor(user) {
  if (!user || !user.id || !CURRENT) return null;
  // Older than the release: created_at is "YYYY-MM-DD HH:MM:SS", so a string
  // compare on the date works. No date at all counts as older.
  if (user.created_at && String(user.created_at).slice(0, 10) >= CURRENT.published) return null;
  return seen(user.id) ? null : CURRENT.id;
}

const router = express.Router();
router.post('/:release/seen', authMiddleware, (req, res) => {
  const release = String(req.params.release || '').slice(0, 40);
  if (!RELEASES.some((r) => r.id === release)) return res.status(404).json({ error: 'No such release.' });
  db.prepare('INSERT OR IGNORE INTO whats_new_seen (user_id, release) VALUES (?, ?)').run(req.user.id, release);
  res.json({ ok: true, release });
});

module.exports = { router, dueFor, seen, RELEASES, CURRENT };
