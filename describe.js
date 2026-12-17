// Structure descriptions from text/<system>.json ({ name: plain text }), loaded lazily per system.
// The text is Wikipedia-derived (via Z-Anatomy); it is only ever put into the page with textContent.

const files = new Map();     // system id -> Promise<object>
const ready = new Map();     // system id -> { name: text } once loaded
const lower = new Map();     // system id -> Map(name -> lowercased text), built on first search

export function loadText(sys) {
  if (!files.has(sys)) {
    files.set(sys, fetch(`text/${sys}.json`)
      .then((r) => (r.ok ? r.json() : {}))
      .then((obj) => { ready.set(sys, obj && typeof obj === 'object' ? obj : {}); return ready.get(sys); })
      .catch((err) => { files.delete(sys); console.warn('no descriptions for', sys, err); return {}; }));
  }
  return files.get(sys);
}
export const isLoaded = (sys) => ready.has(sys);

// attachments are described by their muscle's text
export const textName = (s) => (s.s === 'attachments' ? s.of : s.n);

export async function textFor(s) {
  const t = (await loadText(s.s))[textName(s)];
  return typeof t === 'string' && t.trim() ? t : null;
}

const CHIP_RE = /function|action|nerve|innervation|blood|supply|origin|insertion/i;

// Fill `body` with headings and paragraphs and `chips` with jump buttons for the useful sections.
export function renderText(text, body, chips) {
  body.replaceChildren();
  chips.replaceChildren();
  const lines = text.split('\n').map((l) => l.trim());
  let i = lines.findIndex(Boolean);
  if (i >= 0 && lines[i] === lines[i].toUpperCase() && !lines[i].startsWith('=')) i++;   // TITLE IN CAPS
  for (const line of lines.slice(Math.max(i, 0))) {
    if (!line) continue;
    const m = line.match(/^(={2,})\s*(.*?)\s*=*$/);
    if (m) {
      const h = document.createElement(m[1].length <= 2 ? 'h4' : 'h5');
      h.textContent = m[2];
      body.append(h);
      if (CHIP_RE.test(m[2])) {
        const b = document.createElement('button');
        b.className = 'chip';
        b.textContent = m[2];
        b.onclick = () => { body.scrollTop = h.offsetTop - 4; };   // body is position: relative
        chips.append(b);
      }
    } else {
      const p = document.createElement('p');
      p.textContent = line;
      body.append(p);
    }
  }
  chips.hidden = !chips.children.length;
}

// Search loaded descriptions of the given systems. Returns [{ sys, name, at }] (at = index of the hit).
export function searchText(sysIds, q) {
  const out = [];
  for (const sys of sysIds) {
    if (!ready.has(sys)) continue;
    if (!lower.has(sys)) lower.set(sys, new Map(Object.entries(ready.get(sys)).map(([n, t]) => [n, String(t).toLowerCase()])));
    for (const [name, t] of lower.get(sys)) {
      const at = t.indexOf(q);
      if (at >= 0) out.push({ sys, name, at });
    }
  }
  return out;
}

// " …text before <mark>hit</mark> text after… " as DOM nodes
export function snippet(sys, name, at, len) {
  const t = ready.get(sys)[name].replace(/\s+/g, ' ');
  // whitespace collapsing shifts positions; find the hit again in the collapsed text
  const lo = t.toLowerCase(), q = ready.get(sys)[name].substr(at, len).replace(/\s+/g, ' ').toLowerCase();
  const pos = Math.max(0, lo.indexOf(q));
  const a = Math.max(0, pos - 40), b = Math.min(t.length, pos + q.length + 60);
  const span = document.createElement('span');
  span.className = 'snip';
  const mark = document.createElement('mark');
  mark.textContent = t.slice(pos, pos + q.length);
  span.append((a ? '…' : '') + t.slice(a, pos), mark, t.slice(pos + q.length, b) + (b < t.length ? '…' : ''));
  return span;
}
