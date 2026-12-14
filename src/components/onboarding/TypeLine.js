import React, { useEffect, useRef, useState } from 'react';
import { typeTick } from '../../native/haptics';

// ═══ A line that types itself out ═══════════════════════════════════════════
// Letter by letter, with a faint haptic tick as it goes (on the phone), a
// beat after each comma or full stop, and a caret. The whole line sits in
// place from the start, invisible, so nothing below it jumps as it types.
// `instant` shows it whole (a screen seen before, a tap to hurry it, or the
// phone set to reduce motion). `paused` holds it blank until a line above
// has finished. Screen readers get the whole line at once.

function reducedMotion() {
  try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) { return false; }
}

export default function TypeLine({ text, as: Tag = 'div', className = '', instant = false, paused = false, speed = 24, delay = 120, onDone }) {
  const whole = instant || reducedMotion();
  const [n, setN] = useState(whole ? text.length : 0);
  const doneFor = useRef(null);
  const cb = useRef(onDone);
  cb.current = onDone;

  useEffect(() => {
    const finish = () => {
      if (doneFor.current === text) return;
      doneFor.current = text;
      if (cb.current) cb.current();
    };
    if (whole) { setN(text.length); finish(); return undefined; }
    doneFor.current = null;
    setN(0);
    if (paused) return undefined;
    let i = 0;
    let lastTick = 0;
    let timer = null;
    const step = () => {
      i += 1;
      setN(i);
      const ch = text[i - 1] || '';
      const now = Date.now();
      if (ch.trim() && now - lastTick > 50) { lastTick = now; typeTick(); }
      if (i >= text.length) { finish(); return; }
      const pause = /[.!?]/.test(ch) ? speed * 9 : /[,—:]/.test(ch) ? speed * 5 : speed + Math.random() * speed * 0.7;
      timer = setTimeout(step, pause);
    };
    timer = setTimeout(step, delay);
    return () => clearTimeout(timer);
  }, [text, whole, paused, speed, delay]);

  const typing = !paused && n < text.length;
  return (
    <Tag className={'tl ' + className} aria-label={text}>
      <span className="tl__ghost" aria-hidden="true">{text}</span>
      <span className="tl__live" aria-hidden="true">{text.slice(0, n)}{typing && <span className="tl__caret" />}</span>
    </Tag>
  );
}
