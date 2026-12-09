'use strict';

// Rescue what a cut-off JSON document already holds. A model that runs out
// of output tokens part-way through a tool call leaves unfinished JSON; this
// cuts it back to the last complete value and closes what is still open, so
// every finished entry survives and nothing half-written gets through.
//
// Cut points are just after a closing } or ] and, at an array or the top
// object, just before a comma. Returns the parsed value, or null.
function repairJson(input) {
  const s = String(input == null ? '' : input);
  if (!s.trim()) return null;
  try { return JSON.parse(s); } catch (e) { /* cut off — repair below */ }
  const stack = [];
  const cuts = [];
  let inStr = false;
  let esc = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') { inStr = true; continue; }
    if (c === '{' || c === '[') stack.push(c);
    else if (c === '}' || c === ']') { stack.pop(); if (stack.length) cuts.push({ pos: i + 1, open: stack.slice() }); }
    else if (c === ',' && (stack[stack.length - 1] === '[' || stack.length === 1)) cuts.push({ pos: i, open: stack.slice() });
  }
  for (let k = cuts.length - 1, tries = 0; k >= 0 && tries < 200; k--, tries++) {
    const { pos, open } = cuts[k];
    const body = s.slice(0, pos).replace(/,\s*$/, '');
    const close = open.slice().reverse().map((b) => (b === '{' ? '}' : ']')).join('');
    try { return JSON.parse(body + close); } catch (e) { /* try an earlier cut */ }
  }
  return null;
}

module.exports = { repairJson };
