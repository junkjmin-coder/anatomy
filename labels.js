// On-model labels ("Labels" in the toolbar): names of the larger visible structures in two side columns, with
// leader lines to a point on each structure's visible surface. A is the small API app.js hands in.
// Labels never move the camera or change a mode; they only read the view. The layer is pointer-events: none:
// app.js asks hit() on its own canvas pointer events, so a drag that starts on a label still rotates the model.
// Cost: nothing while the camera moves (the layer fades out once); one layout pass SETTLE_MS after it stops.
import * as THREE from 'three';
import { clean } from './quiz.js';

const KEY = 'atlas.labels.v1';     // '1' = on (device only, not exported); Reset removes it
const SETTLE_MS = 200;             // recompute this long after the camera stops
const BIAS = { skeleton: 1, muscles: 1, heart: 1.1, organs: 1.1, cns: 1, sense: 1, joints: 0.5, attachments: 0.5 };
const THIN_BIAS = 1.5;             // nerves, arteries, veins, lymph: a tube shows little area for its length
const K = 0.5;                      // visibility pass resolution, in CSS px

export function createLabels(A) {
  const layer = document.createElement('div');
  layer.id = 'labels';
  layer.setAttribute('aria-hidden', 'true');   // duplicates of what selecting a structure shows
  layer.hidden = true;
  document.body.append(layer);
  let on = false, timer = 0, pending = false, moving = false, shown = [];   // shown: [{ zid, hit: {l,t,r,b}, ... }]
  const snap = { p: new THREE.Vector3(), q: new THREE.Quaternion(), m: new Float64Array(16), set: false };
  const v = new THREE.Vector3();
  const stats = { ms: 0, pixels: 0, candidates: 0, shown: 0, runs: 0 };
  const idMat = new WeakMap();      // mesh -> its flat id colour for the visibility pass
  let rt = null, buf = null, count = null, sumX = null, sumY = null, slotOf = null;

  // name shown: the source's "*" marks dropped; raw source codes ("Lat_Fis-post") and "Unnamed ..." get no label
  // phone: the usual abbreviations for a trailing "muscle" / "nerve" / "artery" / "vein" (m. n. a. v.)
  const text = (zid, short) => {
    const s = A.structures()[zid];
    if (s.n.includes('_') || /^Unnamed/.test(s.n)) return null;
    let n = clean(s.n);
    if (short) n = n.replace(/ (muscle|nerve|artery|vein)$/, (_, w) => ` ${w[0]}.`);
    return n + (s.side ? `\u00a0(${s.side})` : '');   // the side never wraps onto a line of its own
  };

  // ---------- visibility pass ----------
  // What a ray from the camera through each pixel hits first, for all pixels at once: every pickable mesh (system
  // On, not hidden, inside Isolate) drawn in a flat colour = zid + 1 into a half-resolution target, with the
  // renderer's slice plane, then read back. Ghost systems, the quiz x-ray and the slice indicator are not drawn
  // (they are on layer 0 only). One extra draw of the visible meshes and one read-back per layout pass, instead of
  // CPU rays (measured ~1 ms per ray with Bones + Nerves: every triangle of each mesh a ray crosses is tested).
  function idPass(w, h) {
    const { renderer, scene, camera } = A, meshes = A.getPickList();
    rt ??= new THREE.WebGLRenderTarget(1, 1);
    if (rt.width !== w || rt.height !== h) { rt.setSize(w, h); buf = new Uint8Array(w * h * 4); }
    const saved = meshes.map((m) => m.material), mask = camera.layers.mask, bg = scene.background;
    const clear = renderer.getClearColor(new THREE.Color()), alpha = renderer.getClearAlpha();
    for (const m of meshes) {
      let mat = idMat.get(m);
      if (!mat) {
        const id = m.userData.zid + 1;
        mat = new THREE.MeshBasicMaterial({ toneMapped: false });
        mat.color.setRGB((id & 255) / 255, ((id >> 8) & 255) / 255, ((id >> 16) & 255) / 255, THREE.LinearSRGBColorSpace);
        idMat.set(m, mat);
      }
      mat.side = m.material.side;   // double-sided while slicing, like the drawn materials
      m.material = mat;
      m.layers.enable(2);
    }
    camera.layers.set(2);
    scene.background = null;
    renderer.setClearColor(0x000000, 0);
    renderer.setRenderTarget(rt);
    renderer.render(scene, camera);
    renderer.readRenderTargetPixels(rt, 0, 0, w, h, buf);
    renderer.setRenderTarget(null);
    renderer.setClearColor(clear, alpha);
    scene.background = bg;
    camera.layers.mask = mask;
    meshes.forEach((m, i) => { m.material = saved[i]; m.layers.disable(2); });
    return buf;
  }

  // ---------- free screen area ----------
  // Labels and anchors stay inside it: below the phone top bar (and an open drawer / pane), right of the desktop
  // panel, left of the desktop info card, above the info sheet, quiz bar and credits strip.
  function freeArea() {
    const W = innerWidth, H = innerHeight, phone = A.phone(), rect = (id) => {
      const e = document.getElementById(id);
      const r = e && !e.hidden ? e.getBoundingClientRect() : null;
      return r && r.width && r.height ? r : null;   // display: none (a CSS-hidden element) has an empty rect
    };
    const panel = rect('panel'), info = rect('info'), quiz = rect('quiz'), foot = rect('attrib'), legend = rect('legend'), all = rect('showAll');
    const f = { left: 6, right: W - 6, top: 8, bottom: H - 6 };
    if (phone) {
      f.top = Math.max(A.obstruction().top, panel ? panel.bottom + 4 : 0);
      if (all) f.top = Math.max(f.top, all.bottom + 4);
    } else if (panel) f.left = panel.right + 8;
    if (info) { if (phone) f.bottom = Math.min(f.bottom, info.top - 4); else f.right = Math.min(f.right, info.left - 8); }
    for (const r of [quiz, foot, legend]) if (r && r.right > f.left && r.left < f.right) f.bottom = Math.min(f.bottom, r.top - 4);
    return f;
  }

  // ---------- one layout pass ----------
  function recompute() {
    timer = 0;
    if (!on) return;
    const quiz = A.quiz();
    if (quiz.asking) { hide(); return; }   // names would give quiz answers away
    if (A.busy()) { schedule(SETTLE_MS); return; }   // a finger is still down / a fly-to is running
    const t0 = performance.now();
    const cam = A.camera, W = innerWidth, H = innerHeight, phone = A.phone();
    cam.updateMatrixWorld();
    snap.p.copy(cam.position); snap.q.copy(cam.quaternion); snap.m.set(cam.projectionMatrix.elements); snap.set = true;
    const f = freeArea(), sel = A.selected(), S = A.structures();
    const cap = phone ? (W < 360 ? 12 : 14) : 24;
    const w = Math.ceil(W * K), h = Math.ceil(H * K), px = idPass(w, h);
    const t1 = performance.now();

    // 1. visible pixels per structure inside the free area (row 0 of the read-back is the bottom of the screen)
    if (!count || count.length < S.length + 1) {
      count = new Uint32Array(S.length + 1); sumX = new Float64Array(S.length + 1); sumY = new Float64Array(S.length + 1);
      slotOf = new Int32Array(S.length + 1);
    }
    const x0 = Math.max(0, Math.ceil(f.left * K)), x1 = Math.min(w, Math.floor(f.right * K));
    const y0 = Math.max(0, h - Math.floor(f.bottom * K)), y1 = Math.min(h, h - Math.ceil(f.top * K));
    const seen = [], filled = new Uint32Array(w);   // filled: model pixels per column of the read-back
    for (let y = y0; y < y1; y++) {
      for (let x = x0, i = (y * w + x0) * 4; x < x1; x++, i += 4) {
        const id = px[i] | (px[i + 1] << 8) | (px[i + 2] << 16);
        if (!id) continue;
        filled[x]++;
        if (!count[id]++) seen.push(id);
        sumX[id] += x; sumY[id] += y;
      }
    }

    // 2. candidates, scored by visible size (sqrt of the visible area, capped at a quarter of the screen: past that,
    // bigger no longer means more important), closeness to the centre and a system bias; the selection first
    const cx = (f.left + f.right) / 2, cy = (f.top + f.bottom) / 2, half = Math.hypot(f.right - f.left, f.bottom - f.top) / 2;
    const minPx = phone ? 11 : 12;   // a structure showing less than about this many CSS px square gets no label
    const cands = [];
    for (const id of seen) {
      const zid = id - 1, n = count[id], size = Math.sqrt(n) / K;
      const mx = sumX[id] / n, my = sumY[id] / n;
      count[id] = 0; sumX[id] = 0; sumY[id] = 0;
      if (zid !== sel && size < minPx) continue;
      const name = text(zid, phone);
      if (name === null) continue;
      const sx = (mx + 0.5) / K, sy = (h - my - 0.5) / K;
      const central = 1 - 0.6 * Math.min(1, Math.hypot(sx - cx, sy - cy) / half);
      const sys = S[zid].s, thin = A.meshesOf.get(zid)?.[0].userData.thin;
      const score = zid === sel ? Infinity : Math.min(size, Math.min(W, H) / 4) * central * (thin ? THIN_BIAS : BIAS[sys] ?? 1);
      cands.push({ zid, id, name, score, mx, my, thin, best: Infinity, ax: 0, ay: 0, best2: Infinity, bx: 0, by: 0 });
    }
    cands.sort((a, b) => b.score - a.score);
    const tested = cands.slice(0, cap * 3);

    // 3. anchor: the visible pixel of the structure nearest its visible centroid whose 4 neighbours are the same
    // structure too (not on an edge, so it is on the structure, not beside it); a thin tube a pixel or two wide:
    // the nearest pixel with the same structure on both sides along one axis
    tested.forEach((c, k) => { slotOf[c.id] = k + 1; });
    for (let y = y0 + 1; y < y1 - 1; y++) {
      for (let x = x0 + 1, i = (y * w + x) * 4; x < x1 - 1; x++, i += 4) {
        const id = px[i] | (px[i + 1] << 8) | (px[i + 2] << 16), k = id && slotOf[id];
        if (!k) continue;
        const c = tested[k - 1], d = (x - c.mx) ** 2 + (y - c.my) ** 2;
        if (d >= c.best && (!c.thin || d >= c.best2)) continue;
        const same = (j) => (px[j] | (px[j + 1] << 8) | (px[j + 2] << 16)) === id;
        const h2 = same(i - 4) && same(i + 4), v2 = same(i - w * 4) && same(i + w * 4);
        if (h2 && v2 && d < c.best) { c.best = d; c.ax = x; c.ay = y; }
        if (c.thin && (h2 || v2) && d < c.best2) { c.best2 = d; c.bx = x; c.by = y; }
      }
    }
    for (const c of tested) {
      slotOf[c.id] = 0;
      if (c.best === Infinity && c.best2 < Infinity) { c.best = c.best2; c.ax = c.bx; c.ay = c.by; }
    }
    const t2 = performance.now();

    // 4. accept in score order, at most `cap`: one label per name first, then, if there is room, the other side of
    // a pair when it is on the other side of the model; nothing within `suppress` px of a better anchor (no 40
    // phalanges)
    const midX = Math.min(f.right - 40, Math.max(f.left + 40, (v.copy(A.target()).project(cam).x + 1) / 2 * W));
    const suppress = phone ? 30 : 26, accepted = [], n = { L: 0, R: 0 };
    for (const c of tested) {
      c.x = (c.ax + 0.5) / K; c.y = (h - c.ay - 0.5) / K; c.side = c.x < midX ? 'L' : 'R'; c.base = S[c.zid].n;
    }
    // share of the model in the strip each column of pills would cover (0 = empty background)
    const pillW = phone ? Math.max(100, Math.round((f.right - f.left) * 0.36)) : 210;
    const band = (a, b) => { let t = 0; for (let x = Math.max(x0, a); x < Math.min(x1, b); x++) t += filled[x]; return t / Math.max(1, (b - a) * (y1 - y0)); };
    const fill = { L: band(x0, x0 + Math.round(pillW * K)), R: band(x1 - Math.round(pillW * K), x1) };
    // a pill (estimated width) with no room between its anchor and its side's edge goes to the other column if
    // the pills there would sit over empty background (< 2 % model; close-up of one arm or a cut shoulder) and it
    // fits there with room for a leader line; on a phone (pills against the screen edges) one that would still
    // cover its own anchor is skipped here, so the cap goes to others. layout() checks again with real widths.
    const fits = (c, side, gap, wd) => (side === 'L' ? c.x - gap - wd >= f.left : c.x + gap + wd <= f.right);
    const gap = phone ? 4 : 24;
    for (const c of tested) {
      c.est = phone ? Math.min(pillW, c.name.length * 7 + 30) : 120;   // desktop pills narrow to the room, down to 120
      const other = c.side === 'L' ? 'R' : 'L';
      if (!fits(c, c.side, gap, c.est) && fill[other] < 0.02 && fits(c, other, 16, c.est)) c.side = other;
    }
    const placeable = (c) => !phone || c.zid === sel || fits(c, c.side, gap, c.est);
    const ok = (c) => c.best !== Infinity && !c.done && placeable(c) &&   // Infinity: only edge pixels, a sliver
      (c.zid === sel || !accepted.some((a) => Math.hypot(a.x - c.x, a.y - c.y) < suppress));
    for (const pairs of [false, true]) {
      for (let c of tested) {
        if (accepted.length >= cap) break;
        if (!ok(c) || accepted.some((a) => a.base === c.base && (!pairs || a.side === c.side || a.name === c.name))) continue;
        // one of a pair: the one on the emptier side, so the columns stay balanced
        const twin = !pairs && c.zid !== sel && tested.find((t) => t.base === c.base && t.side !== c.side && ok(t));
        if (twin && n[c.side] > n[twin.side]) c = twin;
        c.done = true;
        n[c.side]++;
        accepted.push(c);
      }
    }
    stats.pixels = w * h; stats.candidates = cands.length;
    stats.fill = { L: +fill.L.toFixed(2), R: +fill.R.toFixed(2) };
    layout(accepted, f, midX, phone, sel, fill);
    stats.ms = performance.now() - t0;
    stats.split = [t1 - t0, t2 - t1, stats.ms - (t2 - t0)].map((x) => +x.toFixed(1));   // id pass, pixel scans, DOM
    stats.runs++;
  }

  // ---------- columns ----------
  // Left column right-aligned left of the model, right column left-aligned right of it, each pill as close to its
  // anchor's height as the others allow (greedy spreading, no overlap). Order within a column follows the anchors'
  // heights, so leader lines of one column rarely cross. A column too full for its height drops its lowest scores.
  function layout(items, f, midX, phone, sel, fill) {
    layer.replaceChildren();
    layer.classList.add('measuring');
    layer.hidden = false;
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const halo = document.createElementNS(svg.namespaceURI, 'path'), line = document.createElementNS(svg.namespaceURI, 'path');
    halo.setAttribute('class', 'halo');
    svg.append(halo, line);
    // pill width: phone about a third of the screen; desktop up to 210 px, narrower (down to 120) where the space
    // between the free area's edge and the column's outermost anchor is smaller, so pills do not cover the model
    const room = (side) => {
      const xs = items.filter((it) => it.side === side).map((it) => it.x);
      return side === 'L' ? Math.min(...xs) - 24 - f.left : f.right - 24 - Math.max(...xs);
    };
    const maxW = phone ? { L: Math.max(100, Math.round((f.right - f.left) * 0.36)) } : { L: room('L'), R: room('R') };
    maxW.R ??= maxW.L;
    for (const k of ['L', 'R']) maxW[k] = Math.round(Math.min(210, Math.max(phone ? 100 : 120, maxW[k])));
    const frag = document.createDocumentFragment();
    for (const it of items) {
      const el = document.createElement('div');
      el.className = it.zid === sel ? 'lbl sel' : 'lbl';
      el.style.maxWidth = `${maxW[it.side]}px`;
      const sw = document.createElement('span');
      sw.className = 'sw';
      sw.style.background = A.colourOf(it.zid);
      const t = document.createElement('span');
      t.textContent = it.name;
      el.append(sw, t);
      it.el = el; it.t = t;
      frag.append(el);
    }
    layer.append(svg, frag);
    for (const it of items) { it.w = it.el.offsetWidth; it.h = it.el.offsetHeight; }   // one forced layout for all
    // a name too long for its lines is shortened so that the side, "(L)" / "(R)", stays readable (all such pills are
    // rewritten first, then measured together again: one more layout only when needed)
    const long = items.filter((it) => it.t.scrollHeight > it.t.clientHeight + 1);
    for (const it of long) {
      const m = it.name.match(/^(.*?)(\u00a0\(.\))?$/), keep = Math.floor(m[1].length * it.t.clientHeight / it.t.scrollHeight) - 3;
      it.t.textContent = `${m[1].slice(0, keep).trimEnd()}…${m[2] || ''}`;
    }
    for (const it of long) { it.w = it.el.offsetWidth; it.h = it.el.offsetHeight; }
    // a pill that would cover its own anchor in its column goes to the other column if the pills there would sit
    // over empty background (< 2 % model) and it fits with room for a leader line (close-up of one arm: the model
    // fills one side of the screen; in a full view a leader across the whole model would be no help)
    const fits = (it, side, gap) => (side === 'L' ? it.x - gap - it.w >= f.left : it.x + gap + it.w <= f.right);
    for (const it of items) {
      const other = it.side === 'L' ? 'R' : 'L';
      if (!fits(it, it.side, 4) && fits(it, other, 16) && fill[other] < 0.02) it.side = other;
    }
    const coarse = A.coarse;   // touch screen (also a phone in landscape, a tablet): every pill gets a 40 px tap row
    const slot = (it) => (coarse ? Math.max(it.h + 2, 40) : it.h + 3);
    // place both columns; a label whose anchor (or another's) ends up under a pill is dropped and the rest placed
    // again (a leader line into a pill is no use)
    let live = items, placed;
    for (let pass = 0; pass < 4; pass++) {
      placed = [];
      for (const side of ['L', 'R']) {
        let col = live.filter((it) => it.side === side);
        while (col.reduce((t, it) => t + slot(it), 0) > f.bottom - f.top && col.length) {
          const worst = col.reduce((a, b) => (b.score < a.score ? b : a));
          col = col.filter((it) => it !== worst);
        }
        if (!col.length) continue;
        col.sort((a, b) => a.y - b.y);
        // y = centre of each slot: down from the top, then back up from the bottom
        let y = f.top;
        for (const it of col) { it.cy = Math.max(it.y, y + slot(it) / 2); y = it.cy + slot(it) / 2; }
        y = f.bottom;
        for (const it of col.slice().reverse()) { it.cy = Math.min(it.cy, y - slot(it) / 2); y = it.cy - slot(it) / 2; }
        const wMax = Math.max(...col.map((it) => it.w));
        const ax = side === 'L' ? Math.min(...col.map((it) => it.x)) : Math.max(...col.map((it) => it.x));
        // desktop: the pill edge facing the model 24 px beyond the outermost anchor of the column; phone: pills
        // against the screen edges, so a short one covers less of the model
        const edge = side === 'L' ? Math.min(midX - 8, Math.max(f.left + wMax, ax - 24)) : Math.max(midX + 8, Math.min(f.right - wMax, ax + 24));
        for (const it of col) {
          it.left = phone ? (side === 'L' ? f.left : f.right - it.w) : side === 'L' ? Math.max(f.left, edge - it.w) : Math.min(f.right - it.w, edge);
          it.top = Math.round(it.cy - it.h / 2);
          placed.push(it);
        }
      }
      const under = (x, y) => placed.some((p) => x > p.left - 3 && x < p.left + p.w + 3 && y > p.top - 3 && y < p.top + p.h + 3);
      const keep = placed.filter((it) => it.zid === sel || !under(it.x, it.y));
      if (keep.length === placed.length) break;
      live = keep;
    }
    shown = [];
    let d = '';
    for (const it of items) if (!placed.includes(it)) it.el.remove();
    for (const it of placed) {
      const { left, top } = it;
      it.el.style.transform = `translate(${Math.round(left)}px, ${top}px)`;
      d += `M${(it.side === 'L' ? left + it.w : left).toFixed(1)} ${it.cy.toFixed(1)}L${it.x.toFixed(1)} ${it.y.toFixed(1)}`;
      const pad = coarse ? 6 : 2, hh = coarse ? Math.max(it.h + 2, 40) / 2 : it.h / 2 + 2;
      shown.push({ zid: it.zid, name: it.name, x: it.x, y: it.y, box: { l: left, t: top, r: left + it.w, b: top + it.h },
        hit: { l: left - pad, t: it.cy - hh, r: left + it.w + pad, b: it.cy + hh } });
    }
    halo.setAttribute('d', d);
    line.setAttribute('d', d);
    for (const s of shown) {
      const dot = document.createElementNS(svg.namespaceURI, 'circle');
      dot.setAttribute('cx', s.x.toFixed(1)); dot.setAttribute('cy', s.y.toFixed(1)); dot.setAttribute('r', 2.5);
      svg.append(dot);
    }
    stats.shown = shown.length;
    layer.classList.remove('measuring', 'moving');
    moving = false;
  }

  function hide() {
    clearTimeout(timer); timer = 0;
    if (!layer.hidden) { layer.hidden = true; layer.replaceChildren(); }
    shown = [];
  }
  function schedule(ms) {
    clearTimeout(timer);
    timer = setTimeout(recompute, ms);
  }
  const camChanged = () => !snap.set || !snap.p.equals(A.camera.position) || !snap.q.equals(A.camera.quaternion) ||
    A.camera.projectionMatrix.elements.some((x, i) => x !== snap.m[i]);

  function set(next) {
    on = !!next;
    try { if (on) localStorage.setItem(KEY, '1'); else localStorage.removeItem(KEY); } catch {}
    A.button.setAttribute('aria-pressed', on);
    if (on) recompute(); else hide();
  }
  // the info card / sheet, the panel (drawer, panes) and the quiz bar change the free area
  const ro = new ResizeObserver(() => { if (on) schedule(30); });
  for (const id of ['info', 'panel', 'quiz']) ro.observe(document.getElementById(id));
  let stored = false;
  try { stored = localStorage.getItem(KEY) === '1'; } catch {}

  return {
    // from frame(), every rendered frame: one class change when the camera starts moving, then nothing until it
    // has stopped; a camera that changed without moving (resize, frame all, restored scene) counts too
    frame(isMoving) {
      if (!on || A.quiz().asking) return;
      if (isMoving || (!timer && !pending && camChanged())) {
        if (!moving && !layer.hidden) { layer.classList.add('moving'); moving = true; }
        clearTimeout(timer); timer = 0;
        pending = true;
        if (isMoving) return;
      }
      if (pending) { pending = false; schedule(SETTLE_MS); }
    },
    // visibility, selection, slice, quiz, free-area changes: recompute soon (fade out first if hide)
    invalidate(fade = false) {
      if (!on) return;
      if (A.quiz().asking) { hide(); return; }
      if (fade && !layer.hidden && !moving) { layer.classList.add('moving'); moving = true; }
      schedule(fade ? SETTLE_MS : 30);
    },
    // structure of the label under a canvas point (its tap row), or null; nothing while the layer is faded out
    hit(x, y) {
      if (!on || moving || layer.hidden) return null;
      let best = null, bd = Infinity;
      for (const s of shown) {
        if (x < s.hit.l || x > s.hit.r || y < s.hit.t || y > s.hit.b) continue;
        const dd = Math.abs(y - (s.box.t + s.box.b) / 2);
        if (dd < bd) { bd = dd; best = s.zid; }
      }
      return best;
    },
    set, toggle: () => set(!on), stored,
    get on() { return on; },
    // test hooks
    get shown() { return shown.map((s) => ({ ...s, box: { ...s.box }, hit: { ...s.hit } })); }, stats, recompute,
  };
}
