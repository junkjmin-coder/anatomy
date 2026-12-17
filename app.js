import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';

const $ = (id) => document.getElementById(id);
const SIDE = { L: 'Left', R: 'Right' };
const THIN = new Set(['nerves', 'arteries', 'veins', 'lymph']); // tube-like systems that get a picking bonus
const TAP_SLOP = 6;          // px of pointer travel still counted as a click/tap
const DOUBLE_TAP_MS = 350;

// ---------- three.js setup ----------
const canvas = $('view');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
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
controls.dampingFactor = 0.12;
controls.screenSpacePanning = true;
controls.zoomToCursor = true;
controls.minDistance = 0.03;
controls.maxDistance = 8;
controls.target.set(0, 1, 0);

const draco = new DRACOLoader().setDecoderPath('./vendor/draco/');
const loader = new GLTFLoader().setDRACOLoader(draco);

// ---------- shared materials ----------
const matCache = new Map();
function baseMaterial(color) {
  if (!matCache.has(color)) matCache.set(color, new THREE.MeshStandardMaterial({ color, roughness: 0.65, metalness: 0 }));
  return matCache.get(color);
}
const hoverMat = new THREE.MeshStandardMaterial({ color: '#9fe3ff', emissive: '#1d4d66', roughness: 0.5 });
const selMat = new THREE.MeshStandardMaterial({ color: '#36b3ff', emissive: '#0b4f86', roughness: 0.45 });

// ---------- state ----------
let manifest;
const systems = new Map();      // id -> { def, mode: 'on'|'ghost'|'off', root, loading, ghostMat, row }
const nodeOf = new Map();       // zid -> Object3D carrying userData.zid
const meshesOf = new Map();     // zid -> [Mesh]
const hidden = new Set();       // zids hidden by the user
let isolated = null;            // zid or null
let selected = null, hovered = null;
let pickList = null;            // cached array of pickable meshes; null = rebuild

const isVisible = (zid) => !hidden.has(zid) && (isolated === null || isolated === zid);

function refreshMaterials(zid) {
  for (const m of meshesOf.get(zid) || []) {
    const sys = systems.get(m.userData.sys);
    m.material = sys.mode === 'ghost' ? sys.ghostMat
      : zid === selected ? selMat : zid === hovered ? hoverMat : m.userData.baseMat;
  }
}

function applyVisibility() {
  for (const [zid, node] of nodeOf) node.visible = isVisible(zid);
  for (const s of systems.values()) if (s.root) s.root.visible = s.mode !== 'off';
  if (selected !== null && !pickable(selected)) select(null);
  if (hovered !== null && !pickable(hovered)) setHover(null);
  pickList = null;
  $('showAll').hidden = hidden.size === 0 && isolated === null;
  requestRender();
}
const pickable = (zid) => systems.get(manifest.structures[zid].s).mode === 'on' && isVisible(zid) && nodeOf.has(zid);

// ---------- loading ----------
function ensureLoaded(sys) {
  if (sys.loading) return sys.loading;
  sys.row.classList.add('loading');
  sys.loading = loader.loadAsync(sys.def.file).then((gltf) => {
    const root = gltf.scene;
    sys.ghostMat = new THREE.MeshStandardMaterial({ color: sys.def.color, transparent: true, opacity: 0.12,
      depthWrite: false, roughness: 0.8 });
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
      o.userData.baseMat = baseMaterial(owner.userData.c || sys.def.color);
      if (!o.geometry.attributes.normal) o.geometry.computeVertexNormals();
    });
    root.updateMatrixWorld(true);
    root.traverse((o) => { o.matrixAutoUpdate = false; });   // static atlas: skip per-frame matrix work
    sys.root = root;
    scene.add(root);
    for (const zid of meshesOf.keys()) if (manifest.structures[zid].s === sys.def.id) refreshMaterials(zid);
    sys.row.classList.remove('loading');
    applyVisibility();
    return sys;
  }).catch((err) => {
    console.warn('failed to load', sys.def.file, err);
    sys.row.classList.remove('loading');
    sys.row.classList.add('error');
    sys.row.title = `Could not load ${sys.def.file}`;
    sys.loading = null;
    setMode(sys, 'off');
    throw err;
  });
  return sys.loading;
}

function setMode(sys, mode) {
  sys.mode = mode;
  for (const b of sys.row.querySelectorAll('.seg button')) b.classList.toggle('on', b.dataset.mode === mode);
  if (mode !== 'off' && !sys.root) ensureLoaded(sys).catch(() => {});
  if (sys.root) for (const [zid, list] of meshesOf) if (list[0].userData.sys === sys.def.id) refreshMaterials(zid);
  applyVisibility();
}

// ---------- systems panel ----------
function buildSystems() {
  const ul = $('systems');
  for (const def of manifest.systems) {
    const li = document.createElement('li');
    li.innerHTML = `<span class="swatch"></span><span class="name"></span><span class="count"></span><span class="spin"></span>
      <span class="seg"><button data-mode="on">On</button><button data-mode="ghost">Ghost</button><button data-mode="off">Off</button></span>`;
    li.querySelector('.swatch').style.background = def.color;
    li.querySelector('.name').textContent = def.name;
    li.querySelector('.count').textContent = def.count;
    li.dataset.sys = def.id;
    const sys = { def, mode: 'off', root: null, loading: null, ghostMat: null, row: li };
    systems.set(def.id, sys);
    li.querySelector('.seg').addEventListener('click', (e) => { if (e.target.dataset.mode) setMode(sys, e.target.dataset.mode); });
    ul.append(li);
  }
}

// ---------- render on demand ----------
let frameQueued = false, hoverPos = null, tween = null;
function requestRender() {
  if (!frameQueued) { frameQueued = true; requestAnimationFrame(frame); }
}
function frame(t) {
  frameQueued = false;
  if (tween) {
    const k = Math.min(1, (t - (tween.t0 ??= t)) / tween.ms), e = 1 - (1 - k) ** 3;
    controls.target.lerpVectors(tween.fromT, tween.toT, e);
    camera.position.lerpVectors(tween.fromP, tween.toP, e);
    if (k >= 1) tween = null; else requestRender();
  }
  controls.update();   // fires 'change' (-> requestRender) while damping is still moving
  if (hoverPos) { const p = hoverPos; hoverPos = null; hoverPick(p); }
  renderer.render(scene, camera);
}
controls.addEventListener('change', requestRender);

function resize() {
  renderer.setSize(innerWidth, innerHeight, false);
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  requestRender();
}
addEventListener('resize', resize);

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
  return raycaster.intersectObjects(objects, false)[0] || null;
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
  tip.hidden = zid === null;
  if (zid !== null) {
    tip.textContent = label(zid);
    tip.style.left = `${Math.min(x + 14, innerWidth - tip.offsetWidth - 4)}px`;
    tip.style.top = `${y + 16}px`;
  }
}
function hoverPick({ x, y }) { setHover(pickAt(x, y, 6), x, y); }

// ---------- selection ----------
function select(zid) {
  const prev = selected;
  selected = zid;
  if (prev !== null) refreshMaterials(prev);
  if (zid !== null) refreshMaterials(zid);
  const info = $('info');
  info.hidden = zid === null;
  if (zid !== null) {
    const s = manifest.structures[zid], sys = systems.get(s.s);
    $('infoName').textContent = s.n;
    $('infoMeta').innerHTML = '';
    if (s.side) $('infoMeta').append(`${SIDE[s.side] || s.side} · `);
    const sw = document.createElement('span');
    sw.className = 'swatch';
    sw.style.cssText = `display:inline-block;vertical-align:-1px;margin-right:5px;background:${sys.def.color}`;
    $('infoMeta').append(sw, sys.def.name);
    $('infoPath').textContent = (s.path || []).join(' › ');
    $('infoNote').hidden = !s.note;
    $('infoNote').textContent = s.note ? '⚠ ' + s.note : '';
  }
  requestRender();
}

const box = new THREE.Box3(), sphere = new THREE.Sphere();
// Smoothly move the orbit target to the structure; with fit=true also set the distance to frame it.
function focus(zid, fit) {
  const node = nodeOf.get(zid);
  if (!node) return;
  box.setFromObject(node).getBoundingSphere(sphere);
  const offset = camera.position.clone().sub(controls.target);
  if (fit) {
    const dist = Math.max(sphere.radius / Math.sin(halfFov()) * 1.3, 0.15);
    offset.setLength(dist);
  }
  tween = { fromT: controls.target.clone(), toT: sphere.center.clone(), fromP: camera.position.clone(),
    toP: sphere.center.clone().add(offset), ms: 450 };
  requestRender();
}

// half of the narrower field of view (horizontal is the narrow one on a portrait phone)
const halfFov = () => Math.min(THREE.MathUtils.degToRad(camera.fov / 2),
  Math.atan(Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * camera.aspect));

// Front view of everything loaded, fitted into the part of the screen not covered by the top bar.
function frameAll() {
  box.makeEmpty();
  for (const s of systems.values()) if (s.root && s.mode !== 'off') box.expandByObject(s.root);
  if (box.isEmpty()) return;
  const size = box.getSize(new THREE.Vector3()), c = box.getCenter(new THREE.Vector3());
  const top = innerWidth <= 700 ? $('panel').offsetHeight : 0, free = (innerHeight - top - 24) / innerHeight;
  const tanV = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
  const dist = Math.max(size.y / 2 / (tanV * free), size.x / 2 / (tanV * camera.aspect)) * 1.08 + size.z / 2;
  const shift = (top - 24) / 2 / innerHeight * 2 * tanV * (dist - size.z / 2);   // move body down below the bar
  controls.target.set(c.x, c.y + shift, c.z);
  camera.position.set(c.x, c.y + shift, c.z + dist);
  controls.update();
  requestRender();
}

// ---------- pointer handling (click vs drag, double-tap) ----------
const downs = new Map();   // pointerId -> {x, y}
let gestureMulti = false, lastTap = null;
canvas.addEventListener('pointerdown', (e) => {
  downs.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (downs.size > 1) gestureMulti = true;
  setHover(null);
});
canvas.addEventListener('pointermove', (e) => {
  if (e.pointerType !== 'mouse' || downs.size) return;   // no hover on touch or while dragging
  hoverPos = { x: e.clientX, y: e.clientY };
  requestRender();
});
canvas.addEventListener('pointerleave', () => { hoverPos = null; setHover(null); });
function endPointer(e) {
  const d = downs.get(e.pointerId);
  downs.delete(e.pointerId);
  if (!d) return;
  const tap = e.type === 'pointerup' && !gestureMulti && e.button === 0 &&
    Math.hypot(e.clientX - d.x, e.clientY - d.y) <= TAP_SLOP;
  if (!downs.size) gestureMulti = false;
  if (!tap) return;
  const zid = pickAt(e.clientX, e.clientY, e.pointerType === 'mouse' ? 6 : 16);   // mouse: same radius as hover
  const now = performance.now();
  const dbl = lastTap && now - lastTap.t < DOUBLE_TAP_MS && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 30;
  lastTap = dbl ? null : { t: now, x: e.clientX, y: e.clientY };
  if (dbl) { if (zid !== null) { select(zid); focus(zid, false); } return; }
  select(zid);
  closeResults();
}
canvas.addEventListener('pointerup', endPointer);
canvas.addEventListener('pointercancel', endPointer);

// ---------- actions ----------
$('infoClose').onclick = () => select(null);
$('actFocus').onclick = () => selected !== null && focus(selected, true);
$('actHide').onclick = () => { if (selected === null) return; hidden.add(selected); applyVisibility(); };
$('actIsolate').onclick = () => { if (selected === null) return; isolated = selected; hidden.delete(selected); applyVisibility(); };
$('showAll').onclick = () => { hidden.clear(); isolated = null; applyVisibility(); };
addEventListener('keydown', (e) => { if (e.key === 'Escape' && document.activeElement !== $('search')) select(null); });
$('panelToggle').onclick = () => {
  const open = $('panel').classList.toggle('open');
  $('panelToggle').setAttribute('aria-expanded', open);
};

// ---------- search ----------
let searchIndex = [], results = [], active = -1;
const input = $('search'), resultsEl = $('results');
function closeResults() { resultsEl.hidden = true; active = -1; }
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
  results = results.slice(0, 50);
  for (const [i, r] of results.entries()) {
    const s = manifest.structures[r.zid];
    const li = document.createElement('li');
    li.setAttribute('role', 'option');
    li.innerHTML = `<span class="swatch"></span><span class="n"></span><span class="sys"></span>`;
    li.querySelector('.swatch').style.background = systems.get(s.s).def.color;
    li.querySelector('.n').textContent = label(r.zid);
    li.querySelector('.sys').textContent = systems.get(s.s).def.name;
    li.onpointerdown = (e) => e.preventDefault();   // keep focus so blur doesn't close the list first
    li.onclick = () => choose(i);
    resultsEl.append(li);
  }
  if (!results.length) resultsEl.innerHTML = '<li class="empty">No matches</li>';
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
  if (isolated !== null && isolated !== zid) isolated = null;
  applyVisibility();
  select(zid);
  focus(zid, true);
  if (innerWidth <= 700) { $('panel').classList.remove('open'); $('panelToggle').setAttribute('aria-expanded', false); }
}
input.addEventListener('input', runSearch);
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
async function start() {
  resize();
  try {
    manifest = await (await fetch('manifest.json')).json();
  } catch (err) {
    status('Could not load manifest.json', 0);
    throw err;
  }
  buildSystems();
  searchIndex = manifest.structures.map((s, zid) => [zid, s.n.toLowerCase()]);
  status('Loading…', 0);
  const defaults = [...systems.values()].filter((s) => s.def.default);
  for (const s of defaults) setMode(s, 'on');
  await Promise.allSettled(defaults.map((s) => s.loading));
  frameAll();
  status('');
  window.__atlas.ready = true;
}

window.__atlas = {
  ready: false, systems, nodeOf, meshesOf, hidden, camera, controls, scene,
  get selected() { return selected; }, get isolated() { return isolated; }, get manifest() { return manifest; },
  select, focus, showStructure, setMode: (id, mode) => setMode(systems.get(id), mode), pickAt,
  // screen position of a structure's bounding-box centre (for tests)
  screenOf(zid) {
    const p = box.setFromObject(nodeOf.get(zid)).getCenter(new THREE.Vector3()).project(camera);
    const r = canvas.getBoundingClientRect();
    return { x: r.left + (p.x + 1) / 2 * r.width, y: r.top + (1 - p.y) / 2 * r.height };
  },
};
start();
