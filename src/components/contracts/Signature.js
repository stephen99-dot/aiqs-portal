import React, { useEffect, useRef, useCallback } from 'react';

// ═══ Signatures — drawn with a finger, mouse or stylus ═══════════════════════
// The pad records strokes as x,y pairs in a 1000×400 box (the server checks
// the same box, and the PDF draws the same numbers as lines). SignatureMark
// shows a drawn signature anywhere: the contract, the builder's screens.

export const DRAW_W = 1000;
export const DRAW_H = 400;

// How much line there is — a dot or a tick isn't a signature.
export function inkLength(strokes) {
  let ink = 0;
  for (const s of strokes || []) for (let i = 2; i < s.length; i += 2) ink += Math.hypot(s[i] - s[i - 2], s[i + 1] - s[i - 1]);
  return ink;
}
export const MIN_INK = 120;

export function SignaturePad({ onChange, disabled = false, ink = '#0F172A', label = 'Draw your signature' }) {
  const wrapRef = useRef(null);
  const canvasRef = useRef(null);
  const strokes = useRef([]);
  const current = useRef(null);

  const redraw = useCallback(() => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (!canvas || !wrap) return;
    const w = wrap.clientWidth;
    const h = Math.round(w * (DRAW_H / DRAW_W));
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    canvas.style.height = h + 'px';
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    const g = canvas.getContext('2d');
    if (!g) return;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    g.lineCap = 'round';
    g.lineJoin = 'round';
    g.lineWidth = Math.max(2, w / 280);
    g.strokeStyle = ink;
    g.fillStyle = ink;
    const k = w / DRAW_W;
    for (const s of strokes.current) {
      if (s.length === 2) { g.beginPath(); g.arc(s[0] * k, s[1] * k, g.lineWidth / 2, 0, Math.PI * 2); g.fill(); continue; }
      g.beginPath();
      g.moveTo(s[0] * k, s[1] * k);
      for (let i = 2; i < s.length; i += 2) g.lineTo(s[i] * k, s[i + 1] * k);
      g.stroke();
    }
  }, [ink]);

  useEffect(() => {
    redraw();
    const wrap = wrapRef.current;
    if (!wrap || typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', redraw);
      return () => window.removeEventListener('resize', redraw);
    }
    const ro = new ResizeObserver(() => redraw());
    ro.observe(wrap);
    return () => ro.disconnect();
  }, [redraw]);

  const point = (e) => {
    const r = canvasRef.current.getBoundingClientRect();
    const x = Math.min(DRAW_W, Math.max(0, ((e.clientX - r.left) / r.width) * DRAW_W));
    const y = Math.min(DRAW_H, Math.max(0, ((e.clientY - r.top) / r.height) * DRAW_H));
    return [Math.round(x * 10) / 10, Math.round(y * 10) / 10];
  };

  // The server takes up to 80 strokes and 5,000 points — far more than any
  // signature; past that the pad just stops adding.
  const pointCount = () => strokes.current.reduce((n, s) => n + s.length / 2, 0);
  const down = (e) => {
    if (disabled || (e.pointerType === 'mouse' && e.button !== 0)) return;
    e.preventDefault();
    if (strokes.current.length >= 80 || pointCount() >= 4900) return;
    try { canvasRef.current.setPointerCapture(e.pointerId); } catch (err) { /* older browsers */ }
    current.current = point(e);
    strokes.current.push(current.current);
    redraw();
  };
  const move = (e) => {
    const s = current.current;
    if (!s) return;
    e.preventDefault();
    const list = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [];
    let room = 4990 - pointCount();
    for (const ev of (list.length ? list : [e])) {
      const [x, y] = point(ev);
      // Skip points closer than ~1.5 units: smooth enough, and small to send.
      if (room > 0 && s.length < 2990 && Math.hypot(x - s[s.length - 2], y - s[s.length - 1]) >= 1.5) { s.push(x, y); room -= 1; }
    }
    redraw();
  };
  const up = () => {
    if (!current.current) return;
    current.current = null;
    onChange(strokes.current.map((s) => s.slice()));
  };
  const clear = () => {
    strokes.current = [];
    current.current = null;
    redraw();
    onChange([]);
  };

  return (
    <div className="sigpad">
      <div ref={wrapRef} className={'sigpad__box' + (disabled ? ' sigpad__box--off' : '')}>
        <canvas
          ref={canvasRef}
          className="sigpad__canvas"
          role="img"
          aria-label={label + ' — draw in this box with your finger, mouse or stylus'}
          onPointerDown={down}
          onPointerMove={move}
          onPointerUp={up}
          onPointerCancel={up}
          onPointerLeave={(e) => { if (e.pointerType === 'mouse') up(); }}
        />
        <div className="sigpad__line" aria-hidden="true"><span>✕</span></div>
      </div>
      <button type="button" className="sigpad__clear" onClick={clear} disabled={disabled}>Clear</button>
    </div>
  );
}

// A drawn signature, scaled to its own bounds so it fills the space.
export function SignatureMark({ strokes, height = 48, color = 'currentColor', title = 'Signature' }) {
  if (!Array.isArray(strokes) || !strokes.length) return null;
  let minX = Infinity; let minY = Infinity; let maxX = -Infinity; let maxY = -Infinity;
  for (const s of strokes) for (let i = 0; i < s.length; i += 2) {
    minX = Math.min(minX, s[i]); maxX = Math.max(maxX, s[i]);
    minY = Math.min(minY, s[i + 1]); maxY = Math.max(maxY, s[i + 1]);
  }
  const pad = 8;
  const vb = [minX - pad, minY - pad, Math.max(maxX - minX, 1) + pad * 2, Math.max(maxY - minY, 1) + pad * 2];
  const d = strokes.map((s) => (s.length === 2
    ? `M${s[0]} ${s[1]}l0.1 0`
    : 'M' + s[0] + ' ' + s[1] + s.slice(2).reduce((acc, v, i) => acc + (i % 2 === 0 ? 'L' + v : ' ' + v), ''))).join('');
  return (
    <svg className="sigmark" viewBox={vb.join(' ')} style={{ height, maxWidth: '100%' }} role="img" aria-label={title} preserveAspectRatio="xMinYMid meet">
      <path d={d} fill="none" stroke={color} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}
