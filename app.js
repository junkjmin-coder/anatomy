import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import * as store from './store.js';
import { createQuiz } from './quiz.js';
import * as desc from './describe.js';
import { createLabels } from './labels.js';

const $ = (id) => document.getElementById(id);
const SIDE = { L: 'Left', R: 'Right' };
const THIN = new Set(['nerves', 'arteries', 'veins', 'lymph']); // tube-like systems that get a picking bonus
const TAP_SLOP = 6;          // px of pointer travel still counted as a click/tap
const DOUBLE_TAP_MS = 350;
const GHOST_OPACITY = 0.12;
const phone = () => innerWidth <= 700;

// ---------- three.js setup ----------
const canvas = $('view');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
// Touch devices draw at most 1 device px per CSS px while the camera moves (a 3x phone at 2x fills 4x the pixels
// of 1x) and go back to full resolution as soon as it stops (frame()).
const FULL_PR = Math.min(devicePixelRatio, 2);
const MOVING_PR = matchMedia('(pointer: coarse)').matches ? Math.min(devicePixelRatio, 1) : FULL_PR;
renderer.setPixelRatio(FULL_PR);
const scene = new THREE.Scene();
scene.background = new THREE.Color('#1c1f23');
const camera = new THREE.PerspectiveCamera(35, 1, 0.01, 50);
camera.position.set(0, 1, 4);
scene.add(camera);
scene.add(new THREE.HemisphereLight('#f4f1ea', '#3a3430', 1.2));
const key = new THREE.DirectionalLight('#ffffff', 2.2);   // follows the camera so the side you look at is lit
key.position.set(-1, 1.5, 1);
camera.add(key);
const rim = new THREE.DirectionalLight('#bcd2ff', 0.6);
rim.position.set(1.5, 0.5, -1.5);
camera.add(rim);

const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true;
const DAMPING = 0.12;           // per 1/60 s; frame() scales it to the real frame time
controls.dampingFactor = DAMPING;
controls.screenSpacePanning = true;
controls.zoomToCursor = true;
controls.minDistance = 0.03;
controls.maxDistance = 8;
controls.target.set(0, 1, 0);

const draco = new DRACOLoader().setDecoderPath('./vendor/draco/');
const loader = new GLTFLoader().setDRACOLoader(draco);

// ---------- shared materials ----------
// While slicing, every material is double-sided so the inside of cut shells stays visible.
let side = THREE.FrontSide;
const matCache = new Map();
function baseMaterial(color) {
  if (!matCache.has(color)) matCache.set(color, new THREE.MeshStandardMaterial({ color, roughness: 0.65, metalness: 0, side }));
  return matCache.get(color);
}
const hoverMat = new THREE.MeshStandardMaterial({ color: '#9fe3ff', emissive: '#1d4d66', roughness: 0.5 });
// Selection: spring green, chosen to stay apart from the origin red / insertion blue patches, the quiz orange,
// the pale-cyan hover and the system colours (bone ivory, muscle red, nerve yellow), also for red-green colour
// blindness (it is much lighter than the patches). Blue was confused with the insertion patches.
const selMat = new THREE.MeshStandardMaterial({ color: '#39ff88', emissive: '#0a5c2a', roughness: 0.45 });
// the selected muscle in the Attachments view: see-through, so it does not hide its own patches
const selSeeMat = new THREE.MeshStandardMaterial({ color: '#39ff88', emissive: '#0a5c2a', roughness: 0.45,
  transparent: true, opacity: 0.35, depthWrite: false });
const quizMat = new THREE.MeshStandardMaterial({ color: '#ff7a1a', emissive: '#8a3000', roughness: 0.45 });   // orange, kept apart from yellow nerves
// drawn on top of everything, so a quiz target inside other structures still shows as a faint silhouette
const xrayMat = new THREE.MeshBasicMaterial({ color: '#ff7a1a', transparent: true, opacity: 0.3, depthTest: false, depthWrite: false });
const allMaterials = () => [...matCache.values(), hoverMat, selMat, selSeeMat, quizMat,
  ...[...systems.values()].map((s) => s.ghostMat).filter(Boolean)];
function setSide(next) {
  if (next === side) return;
  side = next;
  for (const m of allMaterials()) { m.side = side; m.needsUpdate = true; }
}

// ---------- state ----------
let manifest;
const systems = new Map();      // id -> { def, mode: 'on'|'ghost'|'off', ghostOpacity, root, loading, ghostMat, row }
const nodeOf = new Map();       // zid -> Object3D carrying userData.zid
const meshesOf = new Map();     // zid -> [Mesh]
const hidden = new Set();       // zids hidden by the user
let isolated = null;            // null or Set of zids (one structure, or a path group)
let quiz = { active: false, asking: false, capturesTaps: false };   // replaced by createQuiz() in start()
let selected = null, hovered = null, marked = null;   // marked = quiz target
let keepMarked = false;         // quiz: draw the marked target opaque even while its system is ghosted
const autoGhost = new Map();    // sysId -> mode before the quiz ghosted it for one question
let autoGhosting = false;       // true while the quiz itself changes modes (any other change is the user's)
let pickList = null;            // cached array of pickable meshes; null = rebuild
const zidByKey = new Map();     // "system|name|side" -> first zid with that key (zids are not stable across exports)
const keyOf = (zid) => { const s = manifest.structures[zid]; return `${s.s}|${s.n}|${s.side}`; };
const zidOf = (key) => zidByKey.get(key);
const attachOf = new Map();     // "muscle name|side" -> [zids of its origin/insertion/other patches]
// a muscle's patches: its own plus its whole muscle's (s.w, e.g. Deltoid muscle for its parts);
// a midline muscle (no side) has patches on both sides
const attachmentsOf = (zid) => {
  const s = manifest.structures[zid];
  if (s.s !== 'muscles') return [];
  const sides = s.side ? [s.side] : ['L', 'R', ''];
  return [s.n, s.w].filter(Boolean).flatMap((n) => sides.flatMap((sd) => attachOf.get(`${n}|${sd}`) || []));
};
// origin red, insertion blue, other grey: from the manifest's `kind` (the audit's ruling), not the colour baked in the GLB
const KIND_COLOUR = { origin: '#d94a4a', insertion: '#3b7dd8', other: '#9a9a9a' };

// Isolation only filters systems set to On; ghosted systems stay as context.
const isVisible = (zid) => !hidden.has(zid) &&
  (isolated === null || isolated.has(zid) || systems.get(manifest.structures[zid].s).mode === 'ghost');

function refreshMaterials(zid) {
  for (const m of meshesOf.get(zid) || []) {
    const sys = systems.get(m.userData.sys);
    m.material = zid === marked && keepMarked ? quizMat : sys.mode === 'ghost' ? sys.ghostMat
      : zid === selected ? (attView?.set.has(zid) && m.userData.sys === 'muscles' ? selSeeMat : selMat)
      : zid === marked ? quizMat : zid === hovered ? hoverMat : m.userData.baseMat;
  }
}

function applyVisibility() {
  let patches = false, others = false;   // any patch on screen in its own colours (Ghost draws them all in one colour)
  for (const [zid, node] of nodeOf) {
    node.visible = isVisible(zid);
    if (node.visible && manifest.structures[zid].s === 'attachments') {
      patches = true;
      if (manifest.structures[zid].kind === 'other') others = true;
    }
  }
  patches &&= systems.get('attachments').mode === 'on';
  $('legend').hidden = !patches || !$('info').hidden;   // the card has its own copy (an open card covers this corner)
  $('infoLegend').hidden = !patches;
  for (const el of document.querySelectorAll('#legend .oth, #infoLegend .oth')) el.hidden = !others;   // "Other" only when a grey patch shows
  for (const s of systems.values()) if (s.root) s.root.visible = s.mode !== 'off';
  if (selected !== null && !pickable(selected)) select(null);
  if (hovered !== null && !pickable(hovered)) setHover(null);
  pickList = null;
  if (slice) updateSliceRange();   // the slice range follows what is visible
  $('showAll').hidden = hidden.size === 0 && isolated === null;
  $('showAll').style.top = phone() ? `${obstruction().top}px` : '';
  labels.invalidate();
  requestRender();
}
const pickable = (zid) => systems.get(manifest.structures[zid].s).mode === 'on' && isVisible(zid) && nodeOf.has(zid);

// ---------- loading ----------
function ensureLoaded(sys) {
  if (sys.loading) return sys.loading;
  sys.row.classList.add('loading');
  sys.row.classList.remove('error');
  sys.row.removeAttribute('title');
  sys.row.setAttribute('aria-busy', true);
  sys.row.querySelector('.dl').textContent = 'Loading…';
  sys.loading = loader.loadAsync(sys.def.file).then((gltf) => {
    const root = gltf.scene;
    sys.ghostMat = new THREE.MeshStandardMaterial({ color: sys.def.color, transparent: true, opacity: sys.ghostOpacity,
      depthWrite: false, roughness: 0.8, side });
    root.traverse((o) => {
      if (!o.isMesh) return;
      let owner = o;
      while (owner && owner.userData.zid === undefined) owner = owner.parent;
      if (!owner) return;
      const zid = owner.userData.zid;
      nodeOf.set(zid, owner);
      if (!meshesOf.has(zid)) meshesOf.set(zid, []);
      meshesOf.get(zid).push(o);
      o.userData.zid = zid;
      o.userData.sys = sys.def.id;
      o.userData.thin = THIN.has(sys.def.id);
      o.userData.baseMat = baseMaterial(KIND_COLOUR[manifest.structures[zid].kind] || owner.userData.c || sys.def.color);
      if (!o.geometry.attributes.normal) o.geometry.computeVertexNormals();
    });
    root.updateMatrixWorld(true);
    root.traverse((o) => { o.matrixAutoUpdate = false; });   // static atlas: skip per-frame matrix work
    sys.root = root;
    scene.add(root);
    for (const zid of meshesOf.keys()) if (manifest.structures[zid].s === sys.def.id) refreshMaterials(zid);
    sys.row.classList.remove('loading');
    sys.row.removeAttribute('aria-busy');
    sys.row.querySelector('.dl').hidden = true;
    applyVisibility();
    if (slice) updateSliceRange();
    return sys;
  }).catch((err) => {
    console.warn('failed to load', sys.def.file, err);
    sys.row.classList.remove('loading');
    sys.row.removeAttribute('aria-busy');
    sys.row.querySelector('.dl').textContent = '⚠ failed — tap On to retry';
    sys.row.classList.add('error');
    sys.row.title = `Could not load ${sys.def.file}`;
    sys.loading = null;
    const wanted = sys.mode;
    setMode(sys, 'off');
    sys.wanted = wanted;   // what the student asked for; saved instead of the forced Off (see writeView)
    throw err;
  });
  return sys.loading;
}

// exactly one of On / Ghost / Off is pressed, always (also for systems that start Off)
function paintMode(sys) {
  for (const b of sys.row.querySelectorAll('.seg button')) {
    b.classList.toggle('on', b.dataset.mode === sys.mode);
    b.setAttribute('aria-pressed', b.dataset.mode === sys.mode);
  }
}
function setMode(sys, mode) {
  if (!autoGhosting) autoGhost.delete(sys.def.id);   // the user's choice wins over the quiz's restore
  sys.mode = mode;
  sys.wanted = null;
  paintMode(sys);
  sys.row.querySelector('.ghostRow').hidden = mode !== 'ghost';
  if (mode !== 'off' && !sys.root) ensureLoaded(sys).catch(() => {});
  if (sys.root) for (const [zid, list] of meshesOf) if (list[0].userData.sys === sys.def.id) refreshMaterials(zid);
  applyVisibility();
  saveViewSoon();
}

// ---------- systems panel ----------
function buildSystems() {
  const ul = $('systems');
  for (const def of manifest.systems) {
    const li = document.createElement('li');
    li.innerHTML = `<span class="swatch"></span><span class="name"></span><span class="count"></span><span class="dl"></span><span class="spin"></span>
      <span class="seg" role="group"><button data-mode="on">On</button><button data-mode="ghost">Ghost</button><button data-mode="off">Off</button></span>
      <label class="ghostRow" hidden>Opacity <input type="range" min="5" max="90" step="1"><output></output></label>`;
    li.querySelector('.swatch').style.background = def.color;
    li.querySelector('.name').textContent = def.name;
    li.querySelector('.count').textContent = def.count;
    li.querySelector('.seg').setAttribute('aria-label', `${def.name}: visibility`);
    // not downloaded yet: show the size (manifest "bytes", optional) until the model is loaded
    const dl = li.querySelector('.dl');
    dl.textContent = def.bytes ? `⤓ ${(def.bytes / 1048576).toFixed(1)} MB` : '⤓';
    dl.title = 'Not downloaded yet';
    li.dataset.sys = def.id;
    const sys = { def, mode: 'off', ghostOpacity: GHOST_OPACITY, root: null, loading: null, ghostMat: null, row: li };
    systems.set(def.id, sys);
    paintMode(sys);
    li.querySelector('.seg').addEventListener('click', (e) => { if (e.target.dataset.mode) { viewHold = false; setMode(sys, e.target.dataset.mode); } });
    li.querySelector('.ghostRow input').addEventListener('input', (e) => { viewHold = false; setGhostOpacity(sys, e.target.value / 100); });
    setGhostOpacity(sys, GHOST_OPACITY);
    ul.append(li);
  }
}

function setGhostOpacity(sys, v) {
  sys.ghostOpacity = v;
  if (sys.ghostMat) sys.ghostMat.opacity = v;
  const pct = Math.round(v * 100);
  sys.row.querySelector('.ghostRow input').value = pct;
  sys.row.querySelector('.ghostRow output').textContent = `${pct}%`;
  requestRender();
  saveViewSoon();
}

// ---------- render on demand ----------
let frameQueued = false, hoverPos = null, tween = null, lastFrame = 0;
const tmpSph = new THREE.Spherical();
function requestRender() {
  if (!frameQueued) { frameQueued = true; requestAnimationFrame(frame); }
}
function frame(t) {
  frameQueued = false;
  // OrbitControls damps per frame: at 15 fps the camera would trail the finger 4x longer than at 60 fps.
  // Scale the factor to the frame time so it follows (and settles) in the same real time at any frame rate.
  const dt = Math.min(100, Math.max(1000 / 120, t - lastFrame));
  lastFrame = t;
  controls.dampingFactor = 1 - (1 - DAMPING) ** (dt * 60 / 1000);
  if (tween) {
    const k = Math.min(1, (t - (tween.t0 ??= t)) / tween.ms), e = 1 - (1 - k) ** 3;
    // orbit around (not through) the target: interpolate the camera offset in spherical coordinates
    tween.a ??= new THREE.Spherical().setFromVector3(tween.fromP.clone().sub(tween.fromT));
    tween.b ??= new THREE.Spherical().setFromVector3(tween.toP.clone().sub(tween.toT));
    let dTheta = tween.b.theta - tween.a.theta;
    dTheta -= Math.round(dTheta / (2 * Math.PI)) * 2 * Math.PI;   // shortest way round
    tmpSph.set(THREE.MathUtils.lerp(tween.a.radius, tween.b.radius, e), THREE.MathUtils.lerp(tween.a.phi, tween.b.phi, e),
      tween.a.theta + dTheta * e);
    controls.target.lerpVectors(tween.fromT, tween.toT, e);
    camera.position.setFromSpherical(tmpSph).add(controls.target);
    if (k >= 1) tween = null; else requestRender();
  }
  const moving = controls.update() || !!tween;   // update() fires 'change' (-> requestRender) while damping still moves
  const pr = moving ? MOVING_PR : FULL_PR;
  if (renderer.getPixelRatio() !== pr) renderer.setPixelRatio(pr);
  labels.frame(moving);   // labels fade out while the camera moves and are laid out again once it has stopped
  if (moving && pr !== FULL_PR) requestRender();   // one more frame after it stops, at full resolution
  if (hoverPos) { const p = hoverPos; hoverPos = null; hoverPick(p); }
  renderer.render(scene, camera);
}
controls.addEventListener('change', requestRender);
controls.addEventListener('change', () => saveViewSoon());
controls.addEventListener('start', () => { viewHold = false; });   // the student moved the camera

// ---------- last view on this device (store.view, key atlas.view.v1) ----------
// Systems (mode + ghost opacity) and camera are saved shortly after they change. Temporary states are never
// saved: during the quiz, the Attachments view or a scene restore, before start-up has finished, or while
// viewHold is set (a deep link's view must not overwrite the saved one until the student changes something).
let viewReady = false, viewHold = false, restoring = false, viewTimer = 0;
function saveViewSoon() {
  if (!viewReady) return;
  clearTimeout(viewTimer);
  viewTimer = setTimeout(writeView, 600);
}
function writeView(now = false) {
  clearTimeout(viewTimer);
  if (!viewReady || viewHold || quiz.active || attView || restoring) return;
  if ((tween || downs.size) && !now) return saveViewSoon();   // save where the camera ends up, never mid-gesture
  try {
    store.saveView({ systems: Object.fromEntries([...systems].map(([id, s]) => [id, { mode: s.wanted || userMode(id), ghost: s.ghostOpacity }])),
      cam: camera.position.toArray(), target: controls.target.toArray() });
  } catch (err) { console.warn('view not saved', err); }
}
// iOS may kill a background tab before the timer fires
addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden' && viewTimer) writeView(true); });
addEventListener('pagehide', () => { if (viewTimer) writeView(true); });

// --foot: height of the strip the credits line reserves at the bottom (style.css); panels sit above it
function updateFoot() {
  document.documentElement.style.setProperty('--foot', `${Math.ceil(innerHeight - $('attrib').getBoundingClientRect().top)}px`);
}
function resize() {
  updateFoot();
  renderer.setSize(innerWidth, innerHeight, false);
  camera.aspect = innerWidth / innerHeight;
  updateViewOffset();
}
addEventListener('resize', resize);

// Screen strips covered by UI: the phone top bar, and the quiz bar while it is open.
function obstruction() {
  const top = phone() ? document.querySelector('#panel .search').getBoundingClientRect().bottom + 4 : 0;
  const bottom = quiz?.active ? innerHeight - $('quiz').getBoundingClientRect().top : 0;
  return { top, bottom: Math.max(0, bottom) };
}
// Shift the projection so the screen centre (orbit target) sits in the middle of the free strip.
// The orbit target stays on the structure, so rotating keeps it in place.
let viewDy = 0;
function updateViewOffset() {
  const { top, bottom } = obstruction();
  viewDy = Math.round((bottom - top) / 2);
  $('status').style.bottom = bottom ? `${bottom + 8}px` : '';   // keep messages off the quiz bar
  $('showAll').style.top = phone() ? `${top}px` : '';
  if (viewDy) camera.setViewOffset(innerWidth, innerHeight, 0, viewDy, innerWidth, innerHeight);
  else camera.clearViewOffset();
  requestRender();
}

// ---------- picking ----------
// shortcut: brute-force raycast, add three-mesh-bvh if picking lags on big systems
const raycaster = new THREE.Raycaster();
const ndc = new THREE.Vector2();
function getPickList() {
  if (!pickList) {
    pickList = [];
    for (const [zid, list] of meshesOf) if (pickable(zid)) pickList.push(...list);
  }
  return pickList;
}
function castAt(x, y, objects) {
  const r = canvas.getBoundingClientRect();
  ndc.set(((x - r.left) / r.width) * 2 - 1, -((y - r.top) / r.height) * 2 + 1);
  raycaster.setFromCamera(ndc, camera);
  const hits = raycaster.intersectObjects(objects, false);
  // with a slice, skip hits on the cut-away side and keep going along the ray
  return (slice ? hits.find((h) => clipPlane.distanceToPoint(h.point) >= 0) : hits[0]) || null;
}
// Precise ray first. Thin tubes (nerves, vessels) are ~1 mm wide, so we also probe a small ring of
// rays around the pointer against thin structures only; a thin hit wins if it lies in front of, or
// within 1 cm behind, the precise hit (i.e. a nerve lying on a bone or just grazed by the pointer).
function pickAt(x, y, radius) {
  const objects = getPickList();
  if (!objects.length) return null;
  const hit = castAt(x, y, objects);
  if (hit?.object.userData.thin || !radius) return hit?.object.userData.zid ?? null;
  const thin = objects.filter((o) => o.userData.thin);
  if (thin.length) {
    const limit = hit ? hit.distance + 0.01 : Infinity;
    for (const rr of [radius / 2, radius]) {
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * Math.PI * 2;
        const h = castAt(x + Math.cos(a) * rr, y + Math.sin(a) * rr, thin);
        if (h && h.distance <= limit) return h.object.userData.zid;
      }
    }
  }
  return hit?.object.userData.zid ?? null;
}

const label = (zid) => { const s = manifest.structures[zid]; return s.side ? `${s.n} (${s.side})` : s.n; };
const longLabel = (zid) => { const s = manifest.structures[zid]; return s.side ? `${s.n} (${SIDE[s.side]})` : s.n; };

// ---------- on-model labels (labels.js) ----------
const labels = createLabels({
  renderer, scene, camera, meshesOf, getPickList, obstruction, phone, button: $('tbLabels'), coarse: matchMedia('(pointer: coarse)').matches,
  structures: () => manifest.structures, target: () => controls.target, selected: () => selected, quiz: () => quiz,
  busy: () => downs.size > 0 || !!tween,
  colourOf: (zid) => { const s = manifest.structures[zid]; return KIND_COLOUR[s.kind] || systems.get(s.s).def.color; },
});
$('tbLabels').onclick = () => labels.toggle();

function setHover(zid, x, y) {
  const tip = $('tip');
  if (zid !== hovered) {
    const prev = hovered;
    hovered = zid;
    if (prev !== null) refreshMaterials(prev);
    if (zid !== null) refreshMaterials(zid);
    canvas.style.cursor = zid === null ? '' : 'pointer';
    requestRender();
  }
  tip.hidden = zid === null || quiz.asking;   // names would give quiz answers away
  if (!tip.hidden) {
    tip.textContent = label(zid);
    tip.style.left = `${Math.min(x + 14, innerWidth - tip.offsetWidth - 4)}px`;
    tip.style.top = `${y + 16}px`;
  }
}
function hoverPick({ x, y }) {
  const z = labels.hit(x, y);   // a label highlights its structure (the label already names it: no tip)
  setHover(z ?? pickAt(x, y, 6), x, y);
  if (z !== null) $('tip').hidden = true;
}

// ---------- selection ----------
// Description: hidden until its text has loaded, and hidden entirely while a Name-it question is open.
function showDescription(zid) {
  $('desc').hidden = true;
  if (quiz.hidesDescription) return;
  desc.textFor(manifest.structures[zid]).then((text) => {
    if (selected !== zid || !text || quiz.hidesDescription) return;
    desc.renderText(text, $('descBody'), $('descChips'));
    $('desc').hidden = false;
    $('descBody').scrollTop = 0;   // a new structure's text starts at the top (after unhiding: no effect while hidden)
  });
}

// ---------- origins & insertions text ----------
// data/attachments.json (tools/apply_audit.py): the audit's textbook origin / insertion per muscle and the verified
// site of every patch; loaded on the first muscle / patch selected. Put in the page with textContent only.
let attText = null;   // Promise<{ muscles, patches, links } | null>
const loadAttText = () => (attText ||= fetch('data/attachments.json')
  .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
  .catch((err) => { attText = null; console.warn('no origin / insertion text', err); return null; }));
const KIND_LABEL = { origin: 'Origin', insertion: 'Insertion', other: 'Other attachment' };
const elem = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
const kindDot = (kind) => elem('span', `dot ${kind}`);

// Origin / Insertion lines of one muscle's text d (plus convention, sites without a patch)
function muscleLines(d, box) {
  for (const [k, label, differ] of [['o', 'Origin', 'od'], ['i', 'Insertion', 'id']]) {
    const p = elem('p', 'att-line');
    p.append(elem('b', '', `${label}: `), d[k]);
    if (d[differ]) p.append(' ', elem('span', 'att-differ', 'sources differ'));
    box.append(p);
  }
  if (d.conv) box.append(elem('p', 'att-small', `Convention: ${d.conv}`));
  if (d.miss) box.append(elem('p', 'att-small', `No 3D patch for: ${d.miss}`));
  if (d.mnote) box.append(elem('p', 'att-small', `Note: ${d.mnote}`));
}

// the 3D patches of a muscle (own + whole muscle's), one line each; a patch that exists only on the other side says so
function patchList(s, data, box) {
  const groups = new Map();   // patch name -> { kind, of, sides }
  for (const nm of [s.n, s.w].filter(Boolean)) {
    for (const sd of ['L', 'R', '']) {
      for (const z of attachOf.get(`${nm}|${sd}`) || []) {
        const a = manifest.structures[z];
        if (!groups.has(a.n)) groups.set(a.n, { kind: a.kind, of: a.of, sides: new Set() });
        groups.get(a.n).sides.add(a.side);
      }
    }
  }
  if (!groups.size) { box.append(elem('p', 'att-small', 'No 3D patch for this structure.')); return; }
  const order = { origin: 0, insertion: 1, other: 2 };
  box.append(elem('p', 'att-sub', '3D patches:'));
  for (const [n, g] of [...groups].sort((a, b) => order[a[1].kind] - order[b[1].kind] || a[0].localeCompare(b[0], 'en', { numeric: true }))) {
    const site = data.patches[`${n}|${[...g.sides][0]}`]?.site || '';
    const p = elem('p', 'att-patch');
    p.append(kindDot(g.kind), `${KIND_LABEL[g.kind]}: ${site}`);
    if (g.of !== s.n) p.append(elem('span', 'att-small', ` (${g.of} patch)`));
    const only = g.sides.size === 1 && (!s.side || !g.sides.has(s.side)) ? [...g.sides][0] : null;
    if (only) p.append(elem('span', 'att-side', ` — 3D patch on the ${SIDE[only].toLowerCase()} side only`));
    box.append(p);
  }
}

function renderAttach(zid, data) {
  const box = $('infoAttach'), s = manifest.structures[zid];
  box.replaceChildren();
  if (!data) { box.append(elem('p', 'att-small', 'Origin / insertion text could not be loaded.')); return; }
  let d;
  if (s.s === 'attachments') {
    const p = data.patches[`${s.n}|${s.side}`];
    const head = elem('p', 'att-head');
    head.append(kindDot(s.kind), `${KIND_LABEL[s.kind]} of ${s.of}`);
    box.append(head);
    if (p) box.append(elem('p', 'att-line', `On: ${p.site}`));   // the verified site, not the source's parent bone
    if (s.src) box.append(elem('p', 'att-small', `Labelled "${s.src}" in the Z-Anatomy source.`));
    d = data.muscles[s.of];
    if (d) { box.append(elem('p', 'att-sub', `${s.of}:`)); muscleLines(d, box); }
    if (p?.arb) box.append(elem('p', 'att-small', 'This patch was classified by the arbiter (the two auditors disagreed).'));
  } else {
    const own = data.muscles[s.n], whole = s.w && data.muscles[s.w];
    if (s.src) box.append(elem('p', 'att-note', `Named "${s.src}" in the Z-Anatomy source; renamed after the audit.`));
    d = own || whole;
    if (!own && whole) box.append(elem('p', 'att-sub', `${s.w} (whole muscle):`));
    if (d) muscleLines(d, box);
    else for (const label of ['Origin', 'Insertion']) {
      const p = elem('p', 'att-line');
      p.append(elem('b', '', `${label}: `), elem('span', 'att-small', 'not in the verified attachment data'));
      box.append(p);
    }
    patchList(s, data, box);
  }
  if (d) box.append(elem('p', 'att-src', d.by));
}

function showAttachText(zid) {
  const box = $('infoAttach'), s = manifest.structures[zid];
  box.replaceChildren();
  box.hidden = s.s !== 'muscles' && s.s !== 'attachments';
  if (box.hidden) return;
  box.append(elem('p', 'att-small', 'Loading origin & insertion…'));
  loadAttText().then((data) => { if (selected === zid) renderAttach(zid, data); });
}

function select(zid) {
  if (attView && !attView.set.has(zid)) endAttachments();
  $('desc').hidden = true;
  const prev = selected;
  selected = zid;
  if (prev !== null) refreshMaterials(prev);
  if (zid !== null) refreshMaterials(zid);
  const info = $('info');
  info.hidden = zid === null;
  if (zid !== prev) info.scrollTop = 0;   // new structure: the card starts at the top (the text: showDescription)
  $('legend').hidden = $('infoLegend').hidden || !info.hidden;
  if (zid !== null) {
    const s = manifest.structures[zid], sys = systems.get(s.s);
    $('infoName').textContent = s.n;
    $('infoMeta').innerHTML = '';
    if (s.side) $('infoMeta').append(`${SIDE[s.side] || s.side} · `);
    const sw = document.createElement('span');
    sw.className = 'swatch';
    sw.style.cssText = `display:inline-block;vertical-align:-1px;margin-right:5px;background:${KIND_COLOUR[s.kind] || sys.def.color}`;
    $('infoMeta').append(sw, sys.def.name);
    $('infoPath').replaceChildren();
    (s.path || []).forEach((g, i) => {
      if (i) $('infoPath').append(' › ');
      const b = Object.assign(document.createElement('button'), { className: 'crumb', textContent: g, title: `Show only ${g}` });
      b.onclick = () => isolateGroup(s.path, i);
      $('infoPath').append(b);
    });
    $('infoNote').hidden = !s.note;
    $('infoNote').textContent = s.note ? '⚠ ' + s.note : '';
    $('myNote').value = store.notes[keyOf(zid)] || '';
    showAttachText(zid);   // origins / insertions (the button works from the manifest, before any file is loaded)
    $('actAttach').hidden = !attachmentsOf(zid).length;
    showDescription(zid);
    sliceHides(zid);
  }
  labels.invalidate();
  requestRender();
}

// quiz highlight: own colour plus an always-on-top translucent copy (visible through occluders)
const xray = new THREE.Group();
scene.add(xray);
function mark(zid) {
  const prev = marked;
  marked = zid;
  if (prev !== null) refreshMaterials(prev);
  if (zid !== null) refreshMaterials(zid);
  xray.clear();
  for (const m of zid === null ? [] : meshesOf.get(zid) || []) {
    const x = new THREE.Mesh(m.geometry, xrayMat);
    x.matrixAutoUpdate = false;
    x.matrix.copy(m.matrixWorld);
    x.renderOrder = 10;
    xray.add(x);
  }
  labels.invalidate();   // hidden while a quiz question is open
  requestRender();
}

const box = new THREE.Box3(), sphere = new THREE.Sphere();
// Smoothly move the orbit target to the structure; with fit=true also set the distance to frame it.
// context=true frames a larger area around it (quiz: you must see where it is). If the structure's
// system is not loaded yet, this waits for it (previously a silent no-op — see README).
async function focus(zid, fit, context = false) {
  if (!nodeOf.has(zid)) {
    const sys = systems.get(manifest.structures[zid]?.s);
    if (!sys) return;
    try { await ensureLoaded(sys); } catch { return; }
  }
  const node = nodeOf.get(zid);
  if (!node) return;
  box.setFromObject(node).getBoundingSphere(sphere);
  const offset = camera.position.clone().sub(controls.target);
  if (fit) {
    const r = context ? Math.max(sphere.radius * 2.2, 0.09) : sphere.radius;
    offset.setLength(Math.max(r / Math.sin(halfFov()) * 1.3, 0.15));
  }
  flyOffset(offset);
}
// tween the orbit target to sphere.center, keeping the view direction; r = radius to fit
function flyTo(r) {
  flyOffset(camera.position.clone().sub(controls.target).setLength(Math.max(r / Math.sin(halfFov()) * 1.3, 0.15)));
}
function flyOffset(offset) {
  tween = { fromT: controls.target.clone(), toT: sphere.center.clone(), fromP: camera.position.clone(),
    toP: sphere.center.clone().add(offset), ms: 450 };
  requestRender();
}

// ---------- quiz visibility ----------
// Exposure of a quiz target from an eye position: rays from the eye to RAYS of the target's vertices
// (fixed stride) against what is drawn opaque and pickable (systems set to On, not hidden). Per ray it
// keeps the systems in front of the point; a point on the cut-away side of a slice is never visible.
const EXPOSED = 0.35, RAYS = 16, TRIES = 4;   // 0.35 = 6 of 16 rays: margin over the 30 % goal for sampling noise
const tmpDir = new THREE.Vector3();
function samplePoints(zid, n, phase = 0.5) {   // phase: a second set uses other vertices
  const meshes = meshesOf.get(zid) || [], out = [];
  const total = meshes.reduce((t, m) => t + m.geometry.attributes.position.count, 0);
  let k = 0, base = 0;
  for (const m of meshes) {
    const pos = m.geometry.attributes.position;
    for (let i; k < n && (i = Math.floor((k + phase) * total / n) - base) < pos.count; k++)
      out.push(new THREE.Vector3().fromBufferAttribute(pos, i).applyMatrix4(m.matrixWorld));
    base += pos.count;
  }
  return out;
}
// -> array per point: null = cut away by the slice, else the Set of system ids in front (empty = exposed)
function probeRays(zid, eye, pts) {
  const objects = getPickList();
  return pts.map((p) => {
    if (slice && clipPlane.distanceToPoint(p) < 0) return null;
    const d = tmpDir.subVectors(p, eye).length();
    raycaster.set(eye, tmpDir.divideScalar(d));
    raycaster.far = d - 0.0005;
    const sys = new Set();
    for (const h of raycaster.intersectObjects(objects, false))
      if (h.object.userData.zid !== zid && (!slice || clipPlane.distanceToPoint(h.point) >= 0)) sys.add(h.object.userData.sys);
    raycaster.far = Infinity;
    return sys;
  });
}
const share = (rays, ok) => rays.filter((s) => s && ok(s)).length / rays.length;
const randomDir = () => {
  const az = Math.random() * 2 * Math.PI, el = THREE.MathUtils.degToRad(-10 + Math.random() * 40);
  return new THREE.Vector3(Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el));
};
function setAutoGhost(ids) {
  autoGhosting = true;
  for (const id of ids) { const sys = systems.get(id); if (!autoGhost.has(id)) autoGhost.set(id, sys.mode); setMode(sys, 'ghost'); }
  autoGhosting = false;
}
// Name it (and reveals): frame the structure with context from a direction where >= 35 % of it is exposed:
// vary = up to TRIES random directions, else the current one. Rays go to 16 vertices; a borderline result
// (35-50 %) is decided on up to 64 (other vertices). If no direction passes, ghost exactly the systems in front
// of it on 64 rays from the best direction (its own system only if the others are not enough); the target
// stays opaque.
// reveal (Find it: Show me / wrong answer): fit the structure itself instead of a context area around it.
// Returns { dir, exposure, ghosted } or null when a slice cuts away too much of it.
function quizView(zid, vary, reveal = false) {
  const node = nodeOf.get(zid);
  if (!node) return null;
  box.setFromObject(node).getBoundingSphere(sphere);
  const tb = box.clone(), minDist = Math.max(0.045 / Math.sin(halfFov()) * 1.3, 0.15);
  const ctxDist = Math.max(Math.max(sphere.radius * 2.2, 0.045) / Math.sin(halfFov()) * 1.3, 0.15);
  const distFor = (d) => (reveal ? Math.max(fitDistance(tb, d) * 1.15, minDist) : ctxDist);
  const own = manifest.structures[zid].s, sets = [0.5, 0, 0.25, 0.75].map((ph) => samplePoints(zid, RAYS, ph));
  if (!sets[0].length) return null;
  // add sample sets while the answer is borderline: fail below 35 %, pass at >= 50 %, else decide on 64 rays
  const measure = (eye, ok, rays = []) => {
    for (const pts of sets.slice(rays.length / RAYS)) {
      rays = rays.concat(probeRays(zid, eye, pts));
      const f = share(rays, ok);
      if (f < EXPOSED || f >= 0.5) break;
    }
    return { rays, f: share(rays, ok) };
  };
  const dirs = vary ? [] : [camera.position.clone().sub(controls.target).normalize()];
  while (dirs.length < (vary ? TRIES : 1)) dirs.push(randomDir());
  let best = null;
  for (const d of dirs) {
    const eye = sphere.center.clone().addScaledVector(d, distFor(d));
    const { rays, f: free } = measure(eye, (s) => !s.size);
    if (free >= EXPOSED) { best = { d, ghost: [], exposure: free }; break; }
    const score = share(rays, (s) => !s.has(own)) + free / 10;
    if (!best || score > best.score) best = { d, score, eye, rays };
  }
  if (!best.ghost) {
    let all = best.rays;   // all 64 rays from the chosen direction
    for (const pts of sets.slice(all.length / RAYS)) all = all.concat(probeRays(zid, best.eye, pts));
    const ownFree = share(all, (s) => !s.has(own)), uncut = share(all, () => true);
    const ownToo = ownFree < EXPOSED, ghost = new Set();
    if ((ownToo ? uncut : ownFree) < EXPOSED) return null;
    for (const s of all) for (const id of s || []) if (id !== own || ownToo) ghost.add(id);
    best.ghost = [...ghost];
    best.exposure = ownToo ? uncut : ownFree;
  }
  keepMarked = true;
  setAutoGhost(best.ghost);
  refreshMaterials(zid);
  flyOffset(best.d.clone().multiplyScalar(distFor(best.d)));
  return { dir: best.d.toArray(), exposure: best.exposure, ghosted: best.ghost };
}
// distance at which box b, seen along direction d (towards the eye), fills the free part of the screen
function fitDistance(b, d) {
  const right = new THREE.Vector3(0, 1, 0).cross(d);
  if (right.lengthSq() < 1e-6) right.set(1, 0, 0);
  right.normalize();
  const up = d.clone().cross(right).normalize(), c = b.getCenter(new THREE.Vector3()), p = new THREE.Vector3();
  let w = 0, h = 0, depth = 0;
  for (let i = 0; i < 8; i++) {
    p.set(i & 1 ? b.max.x : b.min.x, i & 2 ? b.max.y : b.min.y, i & 4 ? b.max.z : b.min.z).sub(c);
    w = Math.max(w, Math.abs(p.dot(right)));
    h = Math.max(h, Math.abs(p.dot(up)));
    depth = Math.max(depth, p.dot(d));
  }
  const tanV = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)), { top, bottom } = obstruction();
  return Math.max(h / (tanV * (innerHeight - top - bottom) / innerHeight), w / (tanV * camera.aspect)) + depth;
}
// Find it: frame the target's surroundings, not the target. Region part = the target's bounding box clipped to
// the box of the structures of its system tagged only with the hint region (femoral nerve, tagged Trunk + Lower
// limb, is framed on its thigh part). Context = that box grown by 40 % of its largest size (at least 0.12 m) on
// every side, shifted by up to 15 % of the context size so the target is not dead centre. Seen from the front,
// its own side, the back or the other side; the first view where >= 35 % of its sample points are exposed AND on
// the free part of the screen (not under the panel or the quiz bar) is used; nothing is ghosted.
// It must also be tappable there: a tap (same radius as a real one) on at least 2 of the exposed points picks it
// (picking prefers thin nerves/vessels near the pointer, which can steal a tap from a small bone).
// Returns { dir, exposure, dist } or null = skip it.
function tappable(zid, cam, pts) {
  const s = manifest.structures[zid], saved = [camera.position.clone(), camera.quaternion.clone()];
  camera.position.copy(cam.position);
  camera.quaternion.copy(cam.quaternion);
  camera.updateMatrixWorld();
  const r = canvas.getBoundingClientRect(), v = new THREE.Vector3();
  let ok = 0;
  for (const p of pts) {
    v.copy(p).project(camera);
    const z = pickAt(r.left + (v.x + 1) / 2 * r.width, r.top + (1 - v.y) / 2 * r.height, phone() ? 16 : 6);
    if (z !== null && (z === zid || (manifest.structures[z].n === s.n && manifest.structures[z].side === s.side)) && ++ok >= 2) break;
  }
  camera.position.copy(saved[0]);
  camera.quaternion.copy(saved[1]);
  camera.updateMatrixWorld();
  return ok >= 2;
}
function findView(zid, region) {
  const node = nodeOf.get(zid), s = manifest.structures[zid];
  if (!node) return null;
  const b = new THREE.Box3().setFromObject(node), rb = new THREE.Box3();
  if (region) {
    for (const [z, n] of nodeOf) {
      const t = manifest.structures[z];
      if (t.s === s.s && t.r?.length === 1 && t.r[0] === region && pickable(z)) rb.expandByObject(n);
    }
    if (!rb.isEmpty() && rb.intersectsBox(b)) b.intersect(rb);
  }
  const size = b.getSize(new THREE.Vector3());
  b.expandByScalar(Math.max(0.4 * Math.max(size.x, size.y, size.z), 0.12));
  const ctx = b.getSize(new THREE.Vector3()), c = b.getCenter(new THREE.Vector3());
  const sx = s.side === 'R' ? -1 : 1;   // body left = +x
  const pts = samplePoints(zid, RAYS);
  if (!pts.length) return null;
  const tanV = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)), { top, bottom } = obstruction();
  const free = (innerHeight - top - bottom - 24) / innerHeight;
  // free screen area in NDC: below the phone top bar, above the quiz bar, right of the desktop panel
  const panel = phone() ? null : $('panel').getBoundingClientRect();
  const xMin = panel && panel.width ? 2 * panel.right / innerWidth - 1 : -0.98;
  // + 80 px: the question bar grows once the name and hint are shown (long names wrap)
  const yMax = 1 - 2 * top / innerHeight, yMin = -1 + 2 * (bottom + 80) / innerHeight;
  const cam = camera.clone(), v = new THREE.Vector3();
  for (const d of [[0, 0, 1], [sx, 0, 0], [0, 0, -1], [-sx, 0, 0]].map((a) => new THREE.Vector3(...a))) {
    const w = d.x ? ctx.z : ctx.x, depth = d.x ? ctx.x : ctx.z;
    const dist = Math.max(ctx.y / 2 / (tanV * free), w / 2 / (tanV * camera.aspect)) * 1.05 + depth / 2;
    const t = c.clone(), jitter = () => (Math.random() * 2 - 1) * 0.15;
    t.y += jitter() * ctx.y;
    if (d.x) t.z += jitter() * ctx.z; else t.x += jitter() * ctx.x;
    cam.position.copy(t).addScaledVector(d, dist);
    cam.lookAt(t);
    cam.updateMatrixWorld();
    const rays = probeRays(zid, cam.position, pts).map((r, i) => {
      v.copy(pts[i]).project(cam);
      return r && v.x > xMin && v.x < 0.98 && v.y > yMin && v.y < yMax ? r : null;
    });
    const exposure = share(rays, (r) => !r.size);
    if (exposure < EXPOSED || !tappable(zid, cam, pts.filter((p, i) => rays[i] && !rays[i].size))) continue;
    sphere.center.copy(t);
    flyOffset(d.multiplyScalar(dist));
    return { dir: d.toArray(), exposure, dist };
  }
  return null;
}
function restoreAutoGhost() {
  keepMarked = false;
  autoGhosting = true;
  for (const [id, mode] of autoGhost) { const sys = systems.get(id); if (sys.mode === 'ghost') setMode(sys, mode); }
  autoGhosting = false;
  autoGhost.clear();
  if (marked !== null) refreshMaterials(marked);
}

// half of the narrower field of view (horizontal is the narrow one on a portrait phone),
// counting only the screen strip not covered by the top bar / quiz bar
function halfFov() {
  const t = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)), { top, bottom } = obstruction();
  return Math.atan(Math.min(t * (innerHeight - top - bottom) / innerHeight, t * camera.aspect));
}

// Front view of everything loaded, fitted into the part of the screen not covered by UI
// (the view offset already centres it in that part).
function frameAll(animate = false) {
  box.makeEmpty();
  for (const s of systems.values()) if (s.root && s.mode !== 'off') box.expandByObject(s.root);
  frameBox(box, animate);
}
function frameBox(b, animate) {
  if (b.isEmpty()) return;
  const size = b.getSize(new THREE.Vector3()), c = b.getCenter(new THREE.Vector3());
  const { top, bottom } = obstruction(), free = (innerHeight - top - bottom - 24) / innerHeight;
  const tanV = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
  const dist = Math.max(size.y / 2 / (tanV * free), size.x / 2 / (tanV * camera.aspect)) * 1.08 + size.z / 2;
  const toP = new THREE.Vector3(c.x, c.y, c.z + dist);
  if (animate) {
    tween = { fromT: controls.target.clone(), toT: c, fromP: camera.position.clone(), toP, ms: 450 };
  } else {
    tween = null;
    controls.target.copy(c);
    camera.position.copy(toP);
    controls.update();
  }
  requestRender();
}

// ---------- pointer handling (click vs drag, double-tap) ----------
const downs = new Map();   // pointerId -> {x, y, label: zid of the label pressed, or null}
let gestureMulti = false, lastTap = null;
canvas.addEventListener('pointerdown', (e) => {
  downs.set(e.pointerId, { x: e.clientX, y: e.clientY, label: labels.hit(e.clientX, e.clientY) });
  if (downs.size > 1) gestureMulti = true;
  setHover(null);
});
canvas.addEventListener('pointermove', (e) => {
  // a drag or pinch takes over from a fly-to at once (frame() would otherwise overwrite the camera until it ends)
  const d = downs.get(e.pointerId);
  if (d && tween && (downs.size > 1 || Math.hypot(e.clientX - d.x, e.clientY - d.y) > 2)) tween = null;
  if (e.pointerType !== 'mouse' || downs.size) return;   // no hover on touch or while dragging
  hoverPos = { x: e.clientX, y: e.clientY };
  requestRender();
});
canvas.addEventListener('pointerleave', () => { hoverPos = null; setHover(null); });
canvas.addEventListener('wheel', () => { tween = null; }, { passive: true });
// iOS Safari zooms the whole page on a pinch over the panels (it ignores user-scalable); a zoomed page hides the
// toolbar and leaves the model stuck under the finger. The canvas pinch (OrbitControls, pointer events) is unaffected.
for (const type of ['gesturestart', 'gesturechange']) document.addEventListener(type, (e) => e.preventDefault(), { passive: false });
function endPointer(e) {
  const d = downs.get(e.pointerId);
  downs.delete(e.pointerId);
  if (!d) return;
  const tap = e.type === 'pointerup' && !gestureMulti && e.button === 0 &&
    Math.hypot(e.clientX - d.x, e.clientY - d.y) <= TAP_SLOP;
  if (!downs.size) gestureMulti = false;
  if (!tap) return;
  // a tap on a label selects its structure, like a tap on the mesh (mouse: same radius as hover)
  const zid = d.label ?? pickAt(e.clientX, e.clientY, e.pointerType === 'mouse' ? 6 : 16);
  if (quiz.capturesTaps) { if (zid !== null) quiz.tap(zid); return; }
  if (quiz.asking) return;   // no info card while a question is open
  const now = performance.now();
  const dbl = lastTap && now - lastTap.t < DOUBLE_TAP_MS && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 30;
  lastTap = dbl ? null : { t: now, x: e.clientX, y: e.clientY };
  // double-tap a structure: centre it; double-tap empty space: frame everything (recentre)
  if (dbl) { if (zid !== null) { select(zid); focus(zid, false); } else frameAll(true); return; }
  select(zid);
  closeResults();
}
canvas.addEventListener('pointerup', endPointer);
canvas.addEventListener('pointercancel', endPointer);

// ---------- actions ----------
$('infoClose').onclick = () => select(null);
$('actFocus').onclick = () => selected !== null && focus(selected, true);
$('actHide').onclick = () => { if (selected === null) return; hidden.add(selected); applyVisibility(); };
$('actIsolate').onclick = () => { if (selected === null) return; isolated = new Set([selected]); hidden.delete(selected); applyVisibility(); };
// Breadcrumb click: isolate every structure (in systems set to On) whose path has this group at this depth.
function isolateGroup(path, depth) {
  const pre = path.slice(0, depth + 1).join('\u0001');
  const set = new Set();
  manifest.structures.forEach((s, zid) => {
    if (systems.get(s.s).mode === 'on' && (s.path || []).slice(0, depth + 1).join('\u0001') === pre) set.add(zid);
  });
  if (!set.size) return status('Nothing of that group in systems set to On');
  isolated = set;
  applyVisibility();
  status(`Showing only ${path[depth]} (${set.size})`);
}
// Muscle + its origin/insertion patches, isolated, with the skeleton as ghost context.
// What the view changed, so leaving it (Show all, deselect, selecting something else, quiz) puts it back.
let attView = null;   // null | { set, att: previous mode, bones: previous mode }
function endAttachments() {
  if (!attView) return;
  const v = attView;
  attView = null;
  if (isolated === v.set) isolated = null;
  const attSys = systems.get('attachments'), bones = systems.get('skeleton');
  if (attSys.mode === 'on') setMode(attSys, v.att);       // unless the student changed it by hand meanwhile
  if (bones.mode === 'ghost') setMode(bones, v.bones);
  if (selected !== null) refreshMaterials(selected);
  applyVisibility();
}
async function showAttachments(zid) {
  const att = attachmentsOf(zid);
  if (!att.length) return;
  const attSys = systems.get('attachments'), bones = systems.get('skeleton');
  const prev = attView ? { att: attView.att, bones: attView.bones } : { att: attSys.mode, bones: bones.mode };
  if (attSys.mode !== 'on') setMode(attSys, 'on');
  if (bones.mode !== 'ghost') setMode(bones, 'ghost');   // On bones would be hidden by the isolation below
  isolated = new Set([zid, ...att]);
  attView = { set: isolated, ...prev };
  for (const z of isolated) hidden.delete(z);
  refreshMaterials(zid);
  applyVisibility();
  try { await ensureLoaded(attSys); } catch { return status('Could not load origins & insertions'); }
  box.makeEmpty();
  for (const z of isolated) if (nodeOf.has(z)) box.expandByObject(nodeOf.get(z));
  box.getBoundingSphere(sphere);
  flyTo(sphere.radius);
}
$('actAttach').onclick = () => selected !== null && showAttachments(selected);
$('showAll').onclick = () => { endAttachments(); hidden.clear(); isolated = null; applyVisibility(); };
addEventListener('keydown', (e) => { if (e.key === 'Escape' && document.activeElement !== $('search')) select(null); });
$('panelToggle').onclick = () => {
  const open = $('panel').classList.toggle('open');
  $('panelToggle').setAttribute('aria-expanded', open);
  if (open && phone()) showPane(null);   // one drawer at a time on a phone
};
function closeDrawer() { $('panel').classList.remove('open'); $('panelToggle').setAttribute('aria-expanded', false); }

// ---------- toolbar panes (Slice, Scenes) ----------
const panes = { slice: [$('tbSlice'), $('slicePane')], scenes: [$('tbScenes'), $('scenesPane')] };
function showPane(name) {
  for (const [n, [btn, pane]] of Object.entries(panes)) {
    pane.hidden = n !== name;
    btn.setAttribute('aria-pressed', n === name);
  }
  if (name && phone()) closeDrawer();
  if (name === 'scenes') { renderScenes(); renderNotes(); }
}
$('tbSlice').onclick = () => showPane($('slicePane').hidden ? 'slice' : null);
$('tbScenes').onclick = () => showPane($('scenesPane').hidden ? 'scenes' : null);
$('tbQuiz').onclick = () => (quiz.active ? quiz.close() : quiz.open());

// ---------- slice plane ----------
// renderer-wide clipping plane, so base, ghost, hover, selection and quiz materials are all cut.
// shortcut: open cut without caps, add stencil caps if the hollow look bothers
// (capped cross-sections were measured at ~3x draw calls and look wrong for brain, heart and vessels)
const clipPlane = new THREE.Plane();
let slice = null;                  // null | { axis: 'x'|'y'|'z', pos: world units, flip }
let sliceMin = 0, sliceMax = 1;
const sliceBox = new THREE.Box3();  // visible anatomy, sets the slider range and the indicator size
const sliceMemory = {};            // axis -> { pos, flip } of the last slice on that axis (this session)
const EDGE_ON = Math.sin(THREE.MathUtils.degToRad(10));
function setSlice(next) {
  if (slice) sliceMemory[slice.axis] = { pos: slice.pos, flip: slice.flip };
  slice = next ? { ...next } : null;
  if (slice && typeof slice.flip !== 'boolean') slice.flip = defaultFlip(slice.axis);
  renderer.clippingPlanes = slice ? [clipPlane] : [];
  setSide(slice ? THREE.DoubleSide : THREE.FrontSide);
  if (slice) updateSliceRange();
  else updateSliceUI();
  labels.invalidate(true);
  requestRender();
}
// flip=false keeps p[axis] <= pos: inferior (axial), posterior (coronal), -x = the patient's right (sagittal).
// Default: keep the half beyond the plane as seen from the camera, so the cut face looks at you;
// seen edge-on (within 10°), keep the anatomical default half above.
function defaultFlip(axis) {
  const d = camera.position.clone().sub(controls.target).normalize();
  return Math.abs(d[axis]) < EDGE_ON ? false : d[axis] < 0;
}
// Off and on again: the axis's last plane comes back if the orbit target is on its kept side and the plane
// is within half a screen height of it; otherwise (you have moved elsewhere) a new plane through the target,
// so the view is never emptied.
function sliceFor(axis) {
  const m = sliceMemory[axis];
  const reach = camera.position.distanceTo(controls.target) * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
  const kept = m && (m.flip ? 1 : -1) * (controls.target[axis] - m.pos);   // >= 0: target on the kept side
  if (!slice && m && kept >= 0 && kept <= reach) return { axis, ...m };
  return { axis, pos: undefined, flip: undefined };   // through the orbit target (updateSliceRange)
}

// Indicator: faint quad + outline at the plane, sized to the visible anatomy. Not in the pick list and not
// a system root, so picking, framing and the slice range ignore it. The renderer-wide clip would cut it,
// so it sits 0.5 mm inside the kept half; the outline is drawn on top of everything.
const sliceInd = new THREE.Group();
sliceInd.visible = false;
const indQuad = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({
  color: '#7fd1ff', transparent: true, opacity: 0.08, side: THREE.DoubleSide, depthWrite: false, forceSinglePass: true }));
const indLine = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(
  [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]].map(([x, y]) => new THREE.Vector3(x, y, 0))),
  new THREE.LineBasicMaterial({ color: '#7fd1ff', transparent: true, opacity: 0.9, depthTest: false, depthWrite: false }));
indQuad.renderOrder = 9; indLine.renderOrder = 11;
sliceInd.add(indQuad, indLine);
sliceInd.raycast = indQuad.raycast = indLine.raycast = () => {};
scene.add(sliceInd);
const IND_ROT = { x: [0, Math.PI / 2, 0], y: [-Math.PI / 2, 0, 0], z: [0, 0, 0] };
const IND_UV = { x: ['z', 'y'], y: ['x', 'z'], z: ['x', 'y'] };
function placeIndicator(offset) {
  sliceInd.visible = !sliceBox.isEmpty();
  if (!sliceInd.visible) return;
  const a = slice.axis, [u, v] = IND_UV[a], size = sliceBox.getSize(new THREE.Vector3());
  sliceInd.rotation.set(...IND_ROT[a]);
  sliceInd.scale.set(size[u] * 1.08, size[v] * 1.08, 1);
  sliceBox.getCenter(sliceInd.position);
  sliceInd.position[a] = slice.pos + offset;
}

function updateClipPlane() {
  const n = new THREE.Vector3();
  n[slice.axis] = slice.flip ? 1 : -1;
  clipPlane.set(n, slice.flip ? -slice.pos : slice.pos);   // kept: n·p + constant >= 0
  placeIndicator(n[slice.axis] * 0.0005);
  updateLevel();
  labels.invalidate(true);
}
// Range = what is visible (hidden / isolated structures and Off systems do not count). Called again
// whenever visibility changes while slicing.
function updateSliceRange() {
  sliceBox.makeEmpty();
  for (const s of systems.values()) {
    if (s.root && s.mode !== 'off') s.root.traverseVisible((o) => { if (o.isMesh) sliceBox.expandByObject(o); });
  }
  if (!sliceBox.isEmpty()) { sliceMin = sliceBox.min[slice.axis]; sliceMax = sliceBox.max[slice.axis]; }
  slice.pos = Math.min(sliceMax, Math.max(sliceMin, slice.pos ?? controls.target[slice.axis]));
  updateClipPlane();
  updateSliceUI();
}
const SLICE_ENDS = { y: ['Inf', 'Sup'], z: ['Post', 'Ant'], x: ['R', 'L'] };   // +x is the patient's left
function updateSliceUI() {
  for (const b of $('sliceAxis').children) b.classList.toggle('on', b.dataset.axis === (slice?.axis || ''));
  $('slicePos').disabled = $('sliceFlip').disabled = !slice;
  if (slice) $('slicePos').value = Math.round((slice.pos - sliceMin) / (sliceMax - sliceMin || 1) * 1000);
  $('sliceFlip').classList.toggle('on', !!slice?.flip);
  $('tbSlice').classList.toggle('active', !!slice);
  [$('sliceLo').textContent, $('sliceHi').textContent] = slice ? SLICE_ENDS[slice.axis] : ['', ''];
  if (!slice) { sliceInd.visible = false; updateLevel(); }
}

// ---------- slice level read-out (from this model's geometry only) ----------
// Axial: vertebral body = the anterior 30% (z+ is anterior) of each vertebra's vertices; a level runs between
// the midpoints of neighbouring body centres (measured within 4.4 mm of the disc centres in this model).
// Atlas and axis overlap (dens), so above C2/C3 reads "C1–C2". Sacrum and coccyx use their whole extent.
// Sagittal: x = 0 is the median plane (vertebrae symmetric about it to 0.1 mm); +x is the patient's left.
// Coronal: no named level exists in the data: the largest bones cut, ranked by bounding-box volume.
const VERTEBRA = /^(?:Atlas \((C1)\)|Axis \((C2)\)|Vertebra ([CTL]\d+)|(Sacrum)|(Coccyx))$/;
const SOLE_Y = 0;   // the feet stand on y = 0 (skeleton min y measured -2.3 mm)
let spine = null, boneBoxes = null;
function buildSpine() {
  const v = new THREE.Vector3(), out = {};
  manifest.structures.forEach((s, zid) => {
    const m = s.s === 'skeleton' && s.n.match(VERTEBRA);
    if (!m || !meshesOf.has(zid)) return;
    const pts = [];
    for (const mesh of meshesOf.get(zid)) {
      const p = mesh.geometry.attributes.position;
      for (let i = 0; i < p.count; i++) { v.fromBufferAttribute(p, i).applyMatrix4(mesh.matrixWorld); pts.push(v.y, v.z); }
    }
    let zMin = Infinity, zMax = -Infinity, yMin = Infinity, yMax = -Infinity, bMin = Infinity, bMax = -Infinity;
    for (let i = 0; i < pts.length; i += 2) { zMin = Math.min(zMin, pts[i + 1]); zMax = Math.max(zMax, pts[i + 1]); }
    for (let i = 0; i < pts.length; i += 2) {
      yMin = Math.min(yMin, pts[i]); yMax = Math.max(yMax, pts[i]);
      if (pts[i + 1] >= zMax - 0.3 * (zMax - zMin)) { bMin = Math.min(bMin, pts[i]); bMax = Math.max(bMax, pts[i]); }
    }
    out[m.slice(1).find(Boolean)] = { yMin, yMax, yc: (bMin + bMax) / 2 };
  });
  const order = ['C2', 'C3', 'C4', 'C5', 'C6', 'C7', ...Array.from({ length: 12 }, (_, i) => `T${i + 1}`),
    'L1', 'L2', 'L3', 'L4', 'L5', 'Sacrum'];
  if (!order.every((k) => out[k]) || !out.C1 || !out.Coccyx) return [];   // incomplete data: no vertebral levels
  const bands = order.map((k, i) => ({
    label: k === 'C2' ? 'C1–C2' : k,
    top: i ? (out[order[i - 1]].yc + out[k].yc) / 2 : Math.max(out.C1.yMax, out.C2.yMax),
    bottom: k === 'Sacrum' ? out.Sacrum.yMin : (out[k].yc + out[order[i + 1]].yc) / 2,
  }));
  bands.push({ label: 'Coccyx', top: out.Coccyx.yMax, bottom: out.Coccyx.yMin });
  return bands;
}
// bones cut by the plane; those around the orbit target (in the plane's other two axes) first
function bonesCut(axis, pos) {
  if (!boneBoxes) {
    boneBoxes = [];
    for (const [zid, node] of nodeOf) {
      if (manifest.structures[zid].s !== 'skeleton') continue;
      const b = new THREE.Box3().setFromObject(node, true), size = b.getSize(new THREE.Vector3());
      boneBoxes.push({ name: manifest.structures[zid].n, b, vol: size.x * size.y * size.z });
    }
    boneBoxes.sort((p, q) => q.vol - p.vol);
  }
  const t = controls.target, [u, v] = IND_UV[axis], NEAR = 0.02;
  const cut = boneBoxes.filter(({ b }) => b.min[axis] <= pos && b.max[axis] >= pos);
  const near = cut.filter(({ b }) => b.min[u] - NEAR <= t[u] && t[u] <= b.max[u] + NEAR && b.min[v] - NEAR <= t[v] && t[v] <= b.max[v] + NEAR);
  return [...new Set((near.length ? near : cut).map((c) => c.name))].slice(0, 2);
}
function sliceLevel() {
  const p = slice.pos, mm = (d) => Math.round(Math.abs(d) * 1000);
  if (slice.axis === 'x') return mm(p) <= 2 ? 'Median plane (±2 mm)' : `≈ ${mm(p)} mm ${p > 0 ? 'left' : 'right'} of the median plane`;
  const bones = systems.get('skeleton')?.root;
  if (slice.axis === 'y' && bones) {
    spine ??= buildSpine();
    const band = spine.find((b) => p <= b.top && p >= b.bottom);
    if (band) return /\d/.test(band.label) ? `≈ ${band.label} vertebral level` : `≈ through the ${band.label.toLowerCase()}`;
  }
  const cut = bones ? bonesCut(slice.axis, p) : [];
  if (cut.length) return `≈ through ${cut.join(', ')}`;
  if (slice.axis === 'y') return `≈ ${mm(p - SOLE_Y)} mm above the soles`;
  return sliceBox.isEmpty() ? '' : `≈ ${mm(sliceBox.max.z - p)} mm behind the front of the visible anatomy`;
}
controls.addEventListener('change', () => { if (slice && slice.axis !== 'x') updateLevel(); });   // "through" follows the target
let levelQueued = false;
function updateLevel() {   // at most once per frame while the slider is dragged
  if (levelQueued) return;
  levelQueued = true;
  requestAnimationFrame(() => {
    levelQueued = false;
    const text = slice ? `${sliceLevel()} (in this model)` : '';
    if ($('sliceLevel').textContent === text) return;   // runs on every camera change: no DOM write if unchanged
    $('sliceLevel').textContent = text;
    if (text) $('slicePos').setAttribute('aria-valuetext', text); else $('slicePos').removeAttribute('aria-valuetext');
  });
}
// status hint when a structure (just selected or searched) lies entirely on the cut-away side
const hintBox = new THREE.Box3();
function sliceHides(zid) {
  if (!slice || zid === null || !nodeOf.has(zid)) return false;
  hintBox.setFromObject(nodeOf.get(zid));
  const c = slice.flip ? hintBox.max[slice.axis] < slice.pos : hintBox.min[slice.axis] > slice.pos;
  if (c) status('Hidden by slice — Flip?', 4000);
  return c;
}

$('sliceAxis').onclick = (e) => {
  const axis = e.target.dataset?.axis;
  if (axis === undefined) return;
  if (!axis) return setSlice(null);
  if (slice?.axis === axis) return;   // re-clicking the active axis keeps position and flip
  setSlice(sliceFor(axis));
  sliceHides(selected);
};
$('slicePos').addEventListener('input', (e) => {
  if (!slice) return;
  slice.pos = sliceMin + (sliceMax - sliceMin) * e.target.value / 1000;
  updateClipPlane();
  requestRender();
});
$('sliceFlip').onclick = () => {
  if (!slice) return;
  slice.flip = !slice.flip;
  updateClipPlane(); updateSliceUI(); requestRender();
  sliceHides(selected);
};

// ---------- saved scenes ----------
// the student's mode of a system: the one before the quiz ghosted it for the current question
const userMode = (id) => autoGhost.get(id) ?? systems.get(id).mode;
function captureScene(name) {
  return {
    name, saved: new Date().toISOString().slice(0, 16).replace('T', ' '),
    systems: Object.fromEntries([...systems].map(([id, s]) => [id, { mode: userMode(id), ghost: s.ghostOpacity }])),
    hidden: [...hidden].map(keyOf), isolated: isolated === null ? null : [...isolated].map(keyOf),
    slice: slice && { ...slice }, cam: camera.position.toArray(), target: controls.target.toArray(),
  };
}
async function restoreScene(sc) {
  attView = null;   // the scene sets every mode itself
  if (quiz.active) quiz.close();
  restoring = true;
  for (const [id, st] of Object.entries(sc.systems)) {
    const sys = systems.get(id);
    if (!sys) continue;
    setGhostOpacity(sys, st.ghost);
    setMode(sys, st.mode);   // starts lazy loading where needed
  }
  hidden.clear();
  for (const k of sc.hidden) if (zidOf(k) !== undefined) hidden.add(zidOf(k));
  isolated = sc.isolated && new Set(sc.isolated.map(zidOf).filter((z) => z !== undefined));
  if (isolated && !isolated.size) isolated = null;
  select(null);
  applyVisibility();
  tween = null;
  camera.position.fromArray(sc.cam);
  controls.target.fromArray(sc.target);
  controls.update();
  setSlice(sc.slice);
  await Promise.allSettled([...systems.values()].map((s) => s.loading));
  if (slice) { slice.pos = sc.slice.pos; updateSliceRange(); }   // keep the saved position even if the box grew
  restoring = false;
  saveViewSoon();   // the restored scene becomes the device's last view
  requestRender();
}
function renderScenes() {
  const ul = $('sceneList');
  ul.replaceChildren();
  for (const sc of store.scenes) {
    const li = document.createElement('li');
    const open = Object.assign(document.createElement('button'), { className: 'grow', title: `Saved ${sc.saved}` });
    open.textContent = sc.name;
    open.onclick = () => { restoreScene(sc); if (phone()) showPane(null); };
    const del = Object.assign(document.createElement('button'), { className: 'icon', textContent: '×', ariaLabel: `Delete ${sc.name}` });
    del.onclick = () => { if (confirm(`Delete scene "${sc.name}"?`)) { store.deleteScene(sc.name); renderScenes(); } };
    li.append(open, del);
    ul.append(li);
  }
  if (!store.scenes.length) ul.innerHTML = '<li class="empty">No saved scenes yet</li>';
}
$('sceneSave').onclick = () => {
  const name = prompt('Scene name', `Scene ${store.scenes.length + 1}`)?.trim();
  if (!name) return;
  if (store.scenes.some((s) => s.name === name) && !confirm(`Replace scene "${name}"?`)) return;
  if (!store.saveScene(captureScene(name.slice(0, 100)))) status('Could not save (storage full or blocked)');
  renderScenes();
};

// ---------- notes ----------
$('myNote').addEventListener('input', () => {
  if (selected === null) return;
  if (!store.setNote(keyOf(selected), $('myNote').value)) status('Could not save note (storage full or blocked)');
  if (!$('scenesPane').hidden) renderNotes();
});
function renderNotes() {
  const ul = $('noteList');
  ul.replaceChildren();
  const entries = Object.entries(store.notes).map(([k, text]) => ({ k, text, zid: zidOf(k) }))
    .sort((a, b) => a.k.split('|')[1].localeCompare(b.k.split('|')[1]));
  for (const { k, text, zid } of entries) {
    const li = document.createElement('li');
    const b = Object.assign(document.createElement('button'), { className: 'grow note' });
    const [, n, sd] = k.split('|');
    b.append(Object.assign(document.createElement('strong'), { textContent: sd ? `${n} (${sd})` : n }),
      Object.assign(document.createElement('span'), { textContent: text.replace(/\s+/g, ' ').slice(0, 80) }));
    if (zid === undefined) { b.disabled = true; b.title = 'Not in the current models'; }
    else b.onclick = () => { showStructure(zid); if (phone()) showPane(null); };
    li.append(b);
    ul.append(li);
  }
  if (!entries.length) ul.innerHTML = '<li class="empty">No notes yet — select a structure and type in “My notes”</li>';
}

// ---------- export / import ----------
$('exportBtn').onclick = () => {
  const url = URL.createObjectURL(new Blob([store.exportJSON()], { type: 'application/json' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: `anatomy-notes-${new Date().toISOString().slice(0, 10)}.json` });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
};
$('importBtn').onclick = () => $('importFile').click();
$('importFile').onchange = async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    if (file.size > 5e6) throw new Error('file is too large');
    const r = store.importJSON(await file.text());
    status(`Imported ${r.notes} notes, ${r.scenes} scenes, quiz stats for ${r.stats} structures` + (r.saved ? '' : ' (could not save to this device)'), 4000);
  } catch (err) {
    status(`Import failed: ${err.message}`, 6000);
  }
  renderScenes();
  renderNotes();
  if (selected !== null) $('myNote').value = store.notes[keyOf(selected)] || '';
};

// ---------- search ----------
let searchIndex = [], results = [], active = -1;
const input = $('search'), resultsEl = $('results');
function closeResults() { resultsEl.hidden = true; active = -1; }
const byTextName = new Map();   // "system|text name" -> zids (attachments share their muscle's text)
function runSearch() {
  const q = input.value.trim().toLowerCase();
  resultsEl.innerHTML = '';
  if (!q) return closeResults();
  results = [];
  for (const [zid, name] of searchIndex) {
    const at = name.indexOf(q);
    if (at >= 0) results.push({ zid, rank: at === 0 ? 0 : 1, len: name.length });
  }
  results.sort((a, b) => a.rank - b.rank || a.len - b.len || a.zid - b.zid);
  let loading = false;
  if ($('searchDesc').checked && q.length >= 3) {
    // description matches in systems that are On or Ghost, after all name matches
    // attachments repeat their muscle's text: only search them when the muscles themselves are Off
    const sysIds = [...systems.values()].filter((s) => s.mode !== 'off' &&
      !(s.def.id === 'attachments' && systems.get('muscles').mode !== 'off')).map((s) => s.def.id);
    const missing = sysIds.filter((id) => !desc.isLoaded(id));
    if (missing.length) {
      loading = true;
      Promise.all(missing.map(desc.loadText)).then(() => { if (input.value.trim().toLowerCase() === q) runSearch(); });
    }
    const seen = new Set(results.map((r) => r.zid));
    for (const hit of desc.searchText(sysIds, q)) {
      for (const zid of byTextName.get(`${hit.sys}|${hit.name}`) || []) {
        if (!seen.has(zid)) { seen.add(zid); results.push({ zid, rank: 2, hit }); }
      }
    }
  }
  results = results.slice(0, 60);
  for (const [i, r] of results.entries()) {
    const s = manifest.structures[r.zid];
    const li = document.createElement('li');
    li.setAttribute('role', 'option');
    li.innerHTML = `<span class="swatch"></span><span class="n"></span><span class="sys"></span>`;
    li.querySelector('.swatch').style.background = systems.get(s.s).def.color;
    li.querySelector('.n').textContent = label(r.zid);
    if (store.notes[keyOf(r.zid)]) li.querySelector('.n').after(Object.assign(document.createElement('span'), { className: 'hasnote', title: 'Has a note', textContent: '✎' }));
    li.querySelector('.sys').textContent = systems.get(s.s).def.name;
    if (r.hit) li.append(desc.snippet(r.hit.sys, r.hit.name, r.hit.at, q.length));
    li.onpointerdown = (e) => e.preventDefault();   // keep focus so blur doesn't close the list first
    li.onclick = () => choose(i);
    resultsEl.append(li);
  }
  if (loading) resultsEl.append(Object.assign(document.createElement('li'), { className: 'empty', textContent: 'Loading descriptions…' }));
  else if (!results.length) resultsEl.innerHTML = '<li class="empty">No matches</li>';
  active = -1;
  resultsEl.hidden = false;
}
function setActive(i) {
  const items = resultsEl.querySelectorAll('li[role=option]');
  if (!items.length) return;
  active = (i + items.length) % items.length;
  items.forEach((li, j) => li.classList.toggle('active', j === active));
  items[active].scrollIntoView({ block: 'nearest' });
}
async function choose(i) {
  const r = results[i];
  if (!r) return;
  closeResults();
  input.blur();
  await showStructure(r.zid);
}
async function showStructure(zid) {
  const s = manifest.structures[zid], sys = systems.get(s.s);
  if (sys.mode !== 'on') setMode(sys, 'on');
  try { await ensureLoaded(sys); } catch { return status(`Could not load ${sys.def.name}`); }
  if (!nodeOf.has(zid)) return status(`${label(zid)} has no 3D model`);
  hidden.delete(zid);
  if (isolated !== null && !isolated.has(zid)) isolated = null;
  applyVisibility();
  select(zid);
  focus(zid, true);
  if (phone()) closeDrawer();
}
input.addEventListener('input', runSearch);
$('searchDesc').addEventListener('change', () => { if (input.value.trim()) runSearch(); });
input.addEventListener('focus', () => input.value && runSearch());
input.addEventListener('blur', () => setTimeout(closeResults, 150));
input.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown') { e.preventDefault(); setActive(active + 1); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(active - 1); }
  else if (e.key === 'Enter') { e.preventDefault(); choose(active < 0 ? 0 : active); }
  else if (e.key === 'Escape') { input.value = ''; closeResults(); input.blur(); }
});

let statusTimer;
function status(msg, ms = 3000) {
  $('status').textContent = msg;
  clearTimeout(statusTimer);
  if (ms) statusTimer = setTimeout(() => { $('status').textContent = ''; }, ms);
}

// ---------- start ----------
// Sets systems (each loaded once) and, if valid, the camera; returns whether the camera was set.
// Systems missing from v get their manifest default; a view with every system Off falls back to the defaults.
function applyInitialView(v) {
  const def = (d) => ({ mode: d.default ? 'on' : 'off', ghost: GHOST_OPACITY });
  let want = manifest.systems.map((d) => [d, v?.systems?.[d.id] ?? def(d)]);
  if (want.every(([, w]) => w.mode === 'off')) want = manifest.systems.map((d) => [d, def(d)]);
  for (const [d, w] of want) {
    const sys = systems.get(d.id);
    setGhostOpacity(sys, w.ghost);
    if (w.mode !== 'off') setMode(sys, w.mode);
  }
  if (!v?.cam || !v?.target) return false;
  const p = new THREE.Vector3().fromArray(v.cam), t = new THREE.Vector3().fromArray(v.target), d = p.distanceTo(t);
  if (!(d >= controls.minDistance && d <= controls.maxDistance)) return false;
  tween = null;
  camera.position.copy(p);
  controls.target.copy(t);
  controls.update();
  return true;
}
// guard against restoring a camera that looks at empty space (e.g. the saved systems failed to load)
function targetNearModels() {
  box.makeEmpty();
  for (const s of systems.values()) if (s.root && s.mode !== 'off') box.expandByObject(s.root);
  return !box.isEmpty() && box.expandByScalar(0.5).containsPoint(controls.target);
}

// Reset view / defaults: systems, opacities, camera, hidden / isolated, slice, selection. Never notes, scenes,
// quiz stats or quiz topics.
async function resetView() {
  if (quiz.active) quiz.close();
  endAttachments();
  select(null);
  hidden.clear();
  isolated = null;
  setSlice(null);
  labels.set(false);
  viewHold = false;
  for (const sys of systems.values()) {
    setGhostOpacity(sys, GHOST_OPACITY);
    setMode(sys, sys.def.default ? 'on' : 'off');
  }
  store.clearView();
  await Promise.allSettled([...systems.values()].map((s) => s.loading));
  frameAll();
  status('View reset to defaults');
}
$('resetView').onclick = () => { resetView(); if (phone()) closeDrawer(); };

async function start() {
  resize();
  try {
    manifest = await (await fetch('manifest.json')).json();
  } catch (err) {
    status('Could not load manifest.json', 0);
    throw err;
  }
  // notes, quiz stats and scenes saved under a name the attachment audit changed follow their structure
  // (once on this device, and in files exported before it; see store.migrateKeys)
  store.migrateKeys(new Map(manifest.structures.filter((s) => s.src).map((s) => [`${s.s}|${s.src}|${s.side}`, `${s.s}|${s.n}|${s.side}`])), 'attach-audit-1');
  buildSystems();
  $('desc').open = !phone();   // collapsed by default on a phone
  searchIndex = manifest.structures.map((s, zid) => [zid, s.n.toLowerCase()]);
  manifest.structures.forEach((s, zid) => {
    if (!zidByKey.has(keyOf(zid))) zidByKey.set(keyOf(zid), zid);
    const tk = `${s.s}|${desc.textName(s)}`;
    if (!byTextName.has(tk)) byTextName.set(tk, []);
    byTextName.get(tk).push(zid);
    if (s.of) { const k = `${s.of}|${s.side}`; if (!attachOf.has(k)) attachOf.set(k, []); attachOf.get(k).push(zid); }
  });
  quiz = createQuiz({
    bar: $('quiz'), structures: manifest.structures, label: longLabel, keyOf, zidOf,
    sideWord: (sd) => (SIDE[sd] || '').toLowerCase(),
    // attachment names ("X: origin") would make trivial distractors: only quiz them when they are all that is On
    pool() {
      const onlyAtt = [...systems.values()].every((s) => (s.def.id === 'attachments') === (s.mode === 'on'));
      return [...meshesOf.keys()].filter((z) => pickable(z) && (onlyAtt || manifest.structures[z].s !== 'attachments'));
    },
    isPickable: pickable,
    mark, quizView, findView, restoreAutoGhost,
    stats: store.stats, recordAnswer: store.recordAnswer,
    systemDefs: manifest.systems,
    status,
    // Quiz topics: turn the topic's systems On (and wait for them), unhide its structures and drop an
    // isolation that would hide some. Returns a short description of what changed ('' = nothing).
    async prepareTopics(zids, sysIds) {
      const turned = sysIds.map((id) => systems.get(id)).filter((sys) => sys.mode !== 'on');
      for (const sys of turned) setMode(sys, 'on');
      let unhidden = 0;
      for (const z of zids) if (hidden.delete(z)) unhidden++;
      const unIsolate = isolated !== null && zids.some((z) => !isolated.has(z));
      if (unIsolate) isolated = null;
      applyVisibility();
      await Promise.allSettled(turned.map((sys) => sys.loading));
      return [turned.length && `turned on ${turned.map((sys) => sys.def.name).join(', ')}`,
        unhidden && `showed ${unhidden} hidden structure${unhidden === 1 ? '' : 's'}`,
        unIsolate && 'ended Isolate'].filter(Boolean).join(', ');
    },
    showStructure,
    async makeVisible(zids) {
      for (const z of zids) {
        const sys = systems.get(manifest.structures[z].s);
        if (sys.mode !== 'on') setMode(sys, 'on');
        hidden.delete(z);
        if (isolated !== null && !isolated.has(z)) isolated = null;
      }
      applyVisibility();
      await Promise.allSettled([...systems.values()].map((s) => s.loading));
    },
    clearSelection: () => select(null),
    onOpen() {
      select(null);
      setHover(null);
      if (phone()) { closeDrawer(); showPane(null); }
      $('tbQuiz').setAttribute('aria-pressed', true);
    },
    onClose() { $('tbQuiz').setAttribute('aria-pressed', false); updateViewOffset(); },
  });
  new ResizeObserver(updateViewOffset).observe($('quiz'));
  new ResizeObserver(updateFoot).observe($('attrib'));
  status('Loading…', 0);
  // Initial view, by precedence: a URL deep link > the last view saved on this device > manifest defaults.
  // Hook for deep links: parse the URL into linkView ({systems?, cam?, target?}, same shape as store.view)
  // and set viewHold = true, so opening a link does not overwrite the saved view until the student changes something.
  const linkView = null;
  const cam = applyInitialView(linkView ?? store.view);
  await Promise.allSettled([...systems.values()].map((s) => s.loading));
  if (!cam || !targetNearModels()) frameAll();
  if (labels.stored) labels.set(true);
  status('');
  viewReady = true;
  window.__atlas.ready = true;
}

window.__atlas = {
  ready: false, systems, nodeOf, meshesOf, hidden, camera, controls, scene, renderer, store, keyOf, zidOf, clipPlane,
  get selected() { return selected; }, get isolated() { return isolated; }, get manifest() { return manifest; },
  get quiz() { return quiz; }, get autoGhost() { return autoGhost; }, userMode, get slice() { return slice; }, get marked() { return marked; }, get tweening() { return !!tween; },
  select, focus, showStructure, setMode: (id, mode) => setMode(systems.get(id), mode), pickAt, setSlice, setGhostOpacity,
  captureScene, restoreScene, frameAll, isolateGroup, showAttachments, attachmentsOf, resetView,
  get attView() { return attView; }, labels, flushView: () => writeView(true),
  hitAt(x, y) { const h = castAt(x, y, getPickList()); return h && { zid: h.object.userData.zid, point: h.point.toArray() }; },
  sliceInfo: () => ({ min: sliceMin, max: sliceMax, level: $('sliceLevel').textContent, indicator: sliceInd, spine }),
  // screen position of a structure's bounding-box centre (for tests)
  screenOf(zid) {
    const p = box.setFromObject(nodeOf.get(zid)).getCenter(new THREE.Vector3()).project(camera);
    const r = canvas.getBoundingClientRect();
    return { x: r.left + (p.x + 1) / 2 * r.width, y: r.top + (1 - p.y) / 2 * r.height };
  },
};
start();

// Build stamp in the footer from version.json (written by tools/stamp.sh); nothing extra if it is missing.
fetch('version.json', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).then((v) => {
  if (!v || !/^[0-9a-f]{4,40}$/.test(v.commit) || !/^\d{4}-\d{2}-\d{2}$/.test(v.date)) return;
  $('build').textContent = `build ${v.date} · ${v.commit}`;
  $('build').title = `Site built from commit ${v.commit} (${v.date})`;
  $('build').hidden = false;
}).catch(() => {});

// Offline support (network-first, see sw.js). Service workers need https or localhost.
if ('serviceWorker' in navigator && (location.protocol === 'https:' || ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname))) {
  navigator.serviceWorker.register('sw.js').catch((err) => console.warn('service worker not registered', err));
}
