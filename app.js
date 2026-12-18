import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import * as store from './store.js';
import { createQuiz } from './quiz.js';
import * as desc from './describe.js';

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
// While slicing, every material is double-sided so the inside of cut shells stays visible.
let side = THREE.FrontSide;
const matCache = new Map();
function baseMaterial(color) {
  if (!matCache.has(color)) matCache.set(color, new THREE.MeshStandardMaterial({ color, roughness: 0.65, metalness: 0, side }));
  return matCache.get(color);
}
const hoverMat = new THREE.MeshStandardMaterial({ color: '#9fe3ff', emissive: '#1d4d66', roughness: 0.5 });
const selMat = new THREE.MeshStandardMaterial({ color: '#36b3ff', emissive: '#0b4f86', roughness: 0.45 });
const quizMat = new THREE.MeshStandardMaterial({ color: '#ff7a1a', emissive: '#8a3000', roughness: 0.45 });   // orange, kept apart from yellow nerves
// drawn on top of everything, so a quiz target inside other structures still shows as a faint silhouette
const xrayMat = new THREE.MeshBasicMaterial({ color: '#ff7a1a', transparent: true, opacity: 0.3, depthTest: false, depthWrite: false });
const allMaterials = () => [...matCache.values(), hoverMat, selMat, quizMat,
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
const attachOf = new Map();     // "muscle name|side" -> [zids of its origin/insertion patches]
const attachmentsOf = (zid) => {
  const s = manifest.structures[zid];
  return s.s === 'muscles' ? attachOf.get(`${s.n}|${s.side}`) || [] : [];
};

// Isolation only filters systems set to On; ghosted systems stay as context.
const isVisible = (zid) => !hidden.has(zid) &&
  (isolated === null || isolated.has(zid) || systems.get(manifest.structures[zid].s).mode === 'ghost');

function refreshMaterials(zid) {
  for (const m of meshesOf.get(zid) || []) {
    const sys = systems.get(m.userData.sys);
    m.material = zid === marked && keepMarked ? quizMat : sys.mode === 'ghost' ? sys.ghostMat
      : zid === selected ? selMat : zid === marked ? quizMat : zid === hovered ? hoverMat : m.userData.baseMat;
  }
}

function applyVisibility() {
  for (const [zid, node] of nodeOf) node.visible = isVisible(zid);
  for (const s of systems.values()) if (s.root) s.root.visible = s.mode !== 'off';
  if (selected !== null && !pickable(selected)) select(null);
  if (hovered !== null && !pickable(hovered)) setHover(null);
  pickList = null;
  $('showAll').hidden = hidden.size === 0 && isolated === null;
  $('showAll').style.top = phone() ? `${obstruction().top}px` : '';
  requestRender();
}
const pickable = (zid) => systems.get(manifest.structures[zid].s).mode === 'on' && isVisible(zid) && nodeOf.has(zid);

// ---------- loading ----------
function ensureLoaded(sys) {
  if (sys.loading) return sys.loading;
  sys.row.classList.add('loading');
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
    if (slice) updateSliceRange();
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
  if (!autoGhosting) autoGhost.delete(sys.def.id);   // the user's choice wins over the quiz's restore
  sys.mode = mode;
  for (const b of sys.row.querySelectorAll('.seg button')) b.classList.toggle('on', b.dataset.mode === mode);
  sys.row.querySelector('.ghostRow').hidden = mode !== 'ghost';
  if (sys.def.id === 'attachments') $('legend').hidden = mode === 'off';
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
      <span class="seg"><button data-mode="on">On</button><button data-mode="ghost">Ghost</button><button data-mode="off">Off</button></span>
      <label class="ghostRow" hidden>Opacity <input type="range" min="5" max="90" step="1"><output></output></label>`;
    li.querySelector('.swatch').style.background = def.color;
    li.querySelector('.name').textContent = def.name;
    li.querySelector('.count').textContent = def.count;
    li.dataset.sys = def.id;
    const sys = { def, mode: 'off', ghostOpacity: GHOST_OPACITY, root: null, loading: null, ghostMat: null, row: li };
    systems.set(def.id, sys);
    li.querySelector('.seg').addEventListener('click', (e) => { if (e.target.dataset.mode) setMode(sys, e.target.dataset.mode); });
    li.querySelector('.ghostRow input').addEventListener('input', (e) => setGhostOpacity(sys, e.target.value / 100));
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
}

// ---------- render on demand ----------
let frameQueued = false, hoverPos = null, tween = null;
const tmpSph = new THREE.Spherical();
function requestRender() {
  if (!frameQueued) { frameQueued = true; requestAnimationFrame(frame); }
}
function frame(t) {
  frameQueued = false;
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
  controls.update();   // fires 'change' (-> requestRender) while damping is still moving
  if (hoverPos) { const p = hoverPos; hoverPos = null; hoverPick(p); }
  renderer.render(scene, camera);
}
controls.addEventListener('change', requestRender);

function resize() {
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
function hoverPick({ x, y }) { setHover(pickAt(x, y, 6), x, y); }

// ---------- selection ----------
// Description: hidden until its text has loaded, and hidden entirely while a Name-it question is open.
function showDescription(zid) {
  $('desc').hidden = true;
  if (quiz.hidesDescription) return;
  desc.textFor(manifest.structures[zid]).then((text) => {
    if (selected !== zid || !text || quiz.hidesDescription) return;
    desc.renderText(text, $('descBody'), $('descChips'));
    $('desc').hidden = false;
  });
}

function select(zid) {
  $('desc').hidden = true;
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
    // origins / insertions, straight from the manifest (works before attachments.glb is loaded)
    const att = attachmentsOf(zid), bone = (a) => manifest.structures[a].path.at(-1);
    let text = '';
    if (s.kind) text = `${s.kind === 'origin' ? 'Origin' : 'Insertion'} of ${s.of} · on ${bone(zid)}`;
    else if (att.length) {
      text = ['origin', 'insertion'].map((k) => {
        const bones = [...new Set(att.filter((a) => manifest.structures[a].kind === k).map(bone))];
        return bones.length ? `${k === 'origin' ? 'Origin' : 'Insertion'}: ${bones.join(', ')}` : '';
      }).filter(Boolean).join('; ');
    }
    $('infoAttach').hidden = !text;
    $('infoAttach').textContent = text;
    $('actAttach').hidden = !att.length;
    showDescription(zid);
  }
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
function frameAll() {
  box.makeEmpty();
  for (const s of systems.values()) if (s.root && s.mode !== 'off') box.expandByObject(s.root);
  frameBox(box, false);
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
  if (quiz.capturesTaps) { if (zid !== null) quiz.tap(zid); return; }
  if (quiz.asking) return;   // no info card while a question is open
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
// Muscle + its origin/insertion patches, isolated, with the skeleton as (at least) ghost context.
async function showAttachments(zid) {
  const att = attachmentsOf(zid);
  if (!att.length) return;
  const attSys = systems.get('attachments'), bones = systems.get('skeleton');
  if (attSys.mode !== 'on') setMode(attSys, 'on');
  if (bones.mode === 'off') setMode(bones, 'ghost');
  isolated = new Set([zid, ...att]);
  for (const z of isolated) hidden.delete(z);
  applyVisibility();
  try { await ensureLoaded(attSys); } catch { return status('Could not load origins & insertions'); }
  box.makeEmpty();
  for (const z of isolated) if (nodeOf.has(z)) box.expandByObject(nodeOf.get(z));
  box.getBoundingSphere(sphere);
  flyTo(sphere.radius);
}
$('actAttach').onclick = () => selected !== null && showAttachments(selected);
$('showAll').onclick = () => { hidden.clear(); isolated = null; applyVisibility(); };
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
const clipPlane = new THREE.Plane();
let slice = null;                  // null | { axis: 'x'|'y'|'z', pos: world units, flip }
let sliceMin = 0, sliceMax = 1;
function setSlice(next) {
  slice = next ? { ...next } : null;
  renderer.clippingPlanes = slice ? [clipPlane] : [];
  setSide(slice ? THREE.DoubleSide : THREE.FrontSide);
  if (slice) updateSliceRange();
  else updateSliceUI();
  requestRender();
}
// Default kept side: below (axial), behind (coronal), -x half (sagittal); Flip keeps the other side.
function updateClipPlane() {
  const n = new THREE.Vector3();
  n[slice.axis] = slice.flip ? 1 : -1;
  clipPlane.set(n, slice.flip ? -slice.pos : slice.pos);   // kept: n·p + constant >= 0
}
function updateSliceRange() {
  box.makeEmpty();
  for (const s of systems.values()) if (s.root && s.mode !== 'off') box.expandByObject(s.root);
  if (!box.isEmpty()) { sliceMin = box.min[slice.axis]; sliceMax = box.max[slice.axis]; }
  slice.pos = Math.min(sliceMax, Math.max(sliceMin, slice.pos ?? (sliceMin + sliceMax) / 2));
  updateClipPlane();
  updateSliceUI();
}
function updateSliceUI() {
  for (const b of $('sliceAxis').children) b.classList.toggle('on', b.dataset.axis === (slice?.axis || ''));
  $('slicePos').disabled = $('sliceFlip').disabled = !slice;
  if (slice) $('slicePos').value = Math.round((slice.pos - sliceMin) / (sliceMax - sliceMin || 1) * 1000);
  $('sliceFlip').classList.toggle('on', !!slice?.flip);
  $('tbSlice').classList.toggle('active', !!slice);
}
$('sliceAxis').onclick = (e) => {
  const axis = e.target.dataset?.axis;
  if (axis === undefined) return;
  if (!axis) return setSlice(null);
  setSlice({ axis, pos: slice?.axis === axis ? slice.pos : undefined, flip: slice?.axis === axis && slice.flip });
};
$('slicePos').addEventListener('input', (e) => {
  if (!slice) return;
  slice.pos = sliceMin + (sliceMax - sliceMin) * e.target.value / 1000;
  updateClipPlane();
  requestRender();
});
$('sliceFlip').onclick = () => { if (slice) { slice.flip = !slice.flip; updateClipPlane(); updateSliceUI(); requestRender(); } };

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
  if (quiz.active) quiz.close();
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
async function start() {
  resize();
  try {
    manifest = await (await fetch('manifest.json')).json();
  } catch (err) {
    status('Could not load manifest.json', 0);
    throw err;
  }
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
  status('Loading…', 0);
  const defaults = [...systems.values()].filter((s) => s.def.default);
  for (const s of defaults) setMode(s, 'on');
  await Promise.allSettled(defaults.map((s) => s.loading));
  frameAll();
  status('');
  window.__atlas.ready = true;
}

window.__atlas = {
  ready: false, systems, nodeOf, meshesOf, hidden, camera, controls, scene, renderer, store, keyOf, zidOf, clipPlane,
  get selected() { return selected; }, get isolated() { return isolated; }, get manifest() { return manifest; },
  get quiz() { return quiz; }, get autoGhost() { return autoGhost; }, userMode, get slice() { return slice; }, get marked() { return marked; }, get tweening() { return !!tween; },
  select, focus, showStructure, setMode: (id, mode) => setMode(systems.get(id), mode), pickAt, setSlice, setGhostOpacity,
  captureScene, restoreScene, frameAll, isolateGroup, showAttachments, attachmentsOf,
  hitAt(x, y) { const h = castAt(x, y, getPickList()); return h && { zid: h.object.userData.zid, point: h.point.toArray() }; },
  // screen position of a structure's bounding-box centre (for tests)
  screenOf(zid) {
    const p = box.setFromObject(nodeOf.get(zid)).getCenter(new THREE.Vector3()).project(camera);
    const r = canvas.getBoundingClientRect();
    return { x: r.left + (p.x + 1) / 2 * r.width, y: r.top + (1 - p.y) / 2 * r.height };
  },
};
start();

// Offline support (network-first, see sw.js). Service workers need https or localhost.
if ('serviceWorker' in navigator && (location.protocol === 'https:' || ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname))) {
  navigator.serviceWorker.register('sw.js').catch((err) => console.warn('service worker not registered', err));
}
