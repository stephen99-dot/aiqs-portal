// ═══ Keeping every word of a dictation ═══════════════════════════════════════
// Recognisers report the transcript so far, over and over, as the words land.
// Two things lose words if those reports are simply taken as they come:
//
//  • On recent iPhones the recogniser starts its transcript afresh after a
//    pause: the next report holds only what was said since, and the earlier
//    words are never sent again.
//  • A recogniser that stops on its own (the iPhone's one-minute limit, a
//    dropped connection in a browser) and is started again begins from
//    nothing.
//
// makeTranscript() keeps what was said before each fresh start and joins it
// to what is being said now. push() takes each report; commit() is called
// when a recogniser stops; text() is everything so far.

const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();

export function joinSpeech(a, b) {
  const x = clean(a); const y = clean(b);
  if (!x) return y;
  if (!y) return x;
  return x + ' ' + y;
}

// Is `next` a fresh transcript rather than the same one revised? A revision
// (the recogniser correcting a word) keeps most of the start; a fresh start
// shares little or none of it, and arrives as a word or two.
export function isFreshStart(prev, next) {
  const a = clean(prev).toLowerCase();
  const b = clean(next).toLowerCase();
  if (!a || !b) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i += 1;
  if (i >= Math.min(12, a.length * 0.5)) return false;       // same start: a revision
  return b.length < a.length * 0.7 || i === 0;                 // shorter, or nothing in common
}

export function makeTranscript() {
  let done = '';
  let live = '';
  return {
    push(text) {
      const t = clean(text);
      if (!t) return joinSpeech(done, live);
      if (live && isFreshStart(live, t)) done = joinSpeech(done, live);
      live = t;
      return joinSpeech(done, live);
    },
    commit() {
      if (live) { done = joinSpeech(done, live); live = ''; }
      return done;
    },
    text() { return joinSpeech(done, live); },
  };
}
