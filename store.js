// Notes and saved scenes, persisted in localStorage.
// Everything is keyed by "system|name|side" (see keyOf in app.js), never by zid: zids change when the
// models are re-exported.

const NOTES = 'atlas.notes.v1', SCENES = 'atlas.scenes.v1', STATS = 'atlas.stats.v1';
const VIEW = 'atlas.view.v1';   // last view on this device (systems + camera); not exported
const MODES = ['on', 'ghost', 'off'], AXES = ['x', 'y', 'z'];
const KEY_RE = /^[a-z]+\|.+\|(L|R|)$/;
const MAX_NOTE = 20000;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const num = (v) => typeof v === 'number' && Number.isFinite(v);
const count = (v) => Number.isInteger(v) && v >= 0 && v < 1e6;
const vec3 = (v) => Array.isArray(v) && v.length === 3 && v.every(num);
const fail = (msg) => { throw new Error(msg); };

// Each clean* returns a fresh object with only known keys, or throws on a wrong shape.
function cleanNotes(v) {
  if (!isObj(v)) fail('"notes" must be an object');
  const out = {};
  for (const [k, t] of Object.entries(v)) {
    if (!KEY_RE.test(k)) fail(`bad note key "${k.slice(0, 60)}"`);
    if (typeof t !== 'string' || t.length > MAX_NOTE) fail(`note for "${k.slice(0, 60)}" is not a string`);
    if (t.trim()) out[k] = t;
  }
  return out;
}

// quiz stats: key -> [right, wrong]
function cleanStats(v) {
  if (!isObj(v)) fail('"stats" must be an object');
  const out = {};
  for (const [k, rw] of Object.entries(v)) {
    if (!KEY_RE.test(k) || !Array.isArray(rw) || rw.length !== 2 || !rw.every(count)) fail(`bad quiz stats for "${k.slice(0, 60)}"`);
    out[k] = [rw[0], rw[1]];
  }
  return out;
}

function cleanSystems(v, where) {
  if (!isObj(v)) fail('missing systems' + where);
  const systems = {};
  for (const [id, s] of Object.entries(v)) {
    if (!isObj(s) || !MODES.includes(s.mode) || !num(s.ghost)) fail(`bad system "${id.slice(0, 30)}"` + where);
    systems[id] = { mode: s.mode, ghost: Math.min(0.9, Math.max(0.05, s.ghost)) };
  }
  return systems;
}

function cleanScene(v) {
  if (!isObj(v)) fail('scene is not an object');
  if (typeof v.name !== 'string' || !v.name.trim() || v.name.length > 100) fail('scene without a valid name');
  const name = v.name.trim(), where = ` in scene "${name.slice(0, 40)}"`;
  const systems = cleanSystems(v.systems, where);
  const hidden = v.hidden ?? [];
  if (!Array.isArray(hidden) || !hidden.every((k) => typeof k === 'string' && KEY_RE.test(k))) fail('bad hidden list' + where);
  // isolated: null or a list of keys (a single key string is accepted too)
  let isolated = v.isolated ?? null;
  if (typeof isolated === 'string') isolated = [isolated];
  if (isolated !== null && !(Array.isArray(isolated) && isolated.every((k) => typeof k === 'string' && KEY_RE.test(k)))) fail('bad isolated' + where);
  if (isolated) isolated = [...isolated];
  let slice = v.slice ?? null;
  if (slice !== null) {
    if (!isObj(slice) || !AXES.includes(slice.axis) || !num(slice.pos) || typeof slice.flip !== 'boolean') fail('bad slice' + where);
    slice = { axis: slice.axis, pos: slice.pos, flip: slice.flip };
  }
  if (!vec3(v.cam) || !vec3(v.target)) fail('bad camera' + where);
  return { name, systems, hidden: [...hidden], isolated, slice, cam: [...v.cam], target: [...v.target],
    saved: typeof v.saved === 'string' ? v.saved.slice(0, 40) : '' };
}
// view: { systems: {id: {mode, ghost}}, cam, target }; a bad camera drops only the camera
function cleanView(v) {
  if (!isObj(v)) fail('view is not an object');
  const out = { systems: cleanSystems(v.systems, ' in view') };
  const far = (p) => p.some((c) => Math.abs(c) > 10);
  if (vec3(v.cam) && vec3(v.target) && !far(v.cam) && !far(v.target)) { out.cam = [...v.cam]; out.target = [...v.target]; }
  return out;
}
const cleanScenes = (v) => (Array.isArray(v) ? v.map(cleanScene) : fail('"scenes" must be an array'));

function load(key, clean, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw === null ? fallback : clean(JSON.parse(raw));
  } catch (err) {
    console.warn('ignoring unreadable', key, err);
    return fallback;
  }
}
function persist(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); return true; }
  catch (err) { console.warn('could not save', key, err); return false; }
}

export const notes = load(NOTES, cleanNotes, {});
export const scenes = load(SCENES, cleanScenes, []);
export const stats = load(STATS, cleanStats, {});
export const view = load(VIEW, cleanView, null);   // null = none saved, or unreadable

export function saveView(v) { return persist(VIEW, cleanView(v)); }
export function clearView() {
  try { localStorage.removeItem(VIEW); } catch { /* storage blocked: nothing to clear */ }
}

export function recordAnswer(key, ok) {
  const rw = stats[key] ||= [0, 0];
  rw[ok ? 0 : 1]++;
  return persist(STATS, stats);
}

export function setNote(key, text) {
  if (text.trim()) notes[key] = text.slice(0, MAX_NOTE); else delete notes[key];
  return persist(NOTES, notes);
}

export function saveScene(scene) {
  const clean = cleanScene(scene);
  const i = scenes.findIndex((s) => s.name === clean.name);
  if (i >= 0) scenes[i] = clean; else scenes.push(clean);
  return persist(SCENES, scenes);
}

export function deleteScene(name) {
  const i = scenes.findIndex((s) => s.name === name);
  if (i >= 0) scenes.splice(i, 1);
  return persist(SCENES, scenes);
}

// Renamed structures (manifest `src`): old key -> new key. Applied once to the data on this device and to every
// imported file that was exported before (its `keys` tag differs). All keys move in one step: two names swap.
const KEYS = 'atlas.keys.v1';
let keyMap = new Map(), keysTag = '';
function remapKeys(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj)) out[keyMap.get(k) ?? k] = v;
  return out;
}
function remapScene(sc) {
  return { ...sc, hidden: sc.hidden.map((k) => keyMap.get(k) ?? k), isolated: sc.isolated && sc.isolated.map((k) => keyMap.get(k) ?? k) };
}
const refill = (obj, from) => { for (const k of Object.keys(obj)) delete obj[k]; Object.assign(obj, from); };
export function migrateKeys(map, tag) {
  keyMap = map;
  keysTag = tag;
  let done;
  try { done = localStorage.getItem(KEYS); } catch { return 0; }   // storage blocked: nothing saved to migrate
  if (done === tag) return 0;
  const moved = [...Object.keys(notes), ...Object.keys(stats), ...scenes.flatMap((sc) => [...sc.hidden, ...(sc.isolated || [])])]
    .filter((k) => keyMap.has(k)).length;
  let ok = true;
  if (moved) {
    refill(notes, remapKeys(notes));
    refill(stats, remapKeys(stats));
    scenes.splice(0, scenes.length, ...scenes.map(remapScene));
    ok = persist(NOTES, notes) & persist(STATS, stats) & persist(SCENES, scenes);
  }
  if (ok) try { localStorage.setItem(KEYS, tag); } catch { /* retried next time */ }
  return moved;
}

export function exportJSON() {
  return JSON.stringify({ app: 'anatomy-atlas', version: 1, keys: keysTag, exported: new Date().toISOString(), notes, scenes, stats }, null, 1);
}

// Merge an exported file into the current data; imported entries win on conflict. The whole file is
// validated first, so a malformed file changes nothing. Returns counts; throws Error with a reason.
export function importJSON(text) {
  let data;
  try { data = JSON.parse(text); } catch { fail('not a JSON file'); }
  if (!isObj(data) || !['notes', 'scenes', 'stats'].some((k) => k in data)) fail('no "notes", "scenes" or "stats" in the file');
  let n = 'notes' in data ? cleanNotes(data.notes) : {};
  let s = 'scenes' in data ? cleanScenes(data.scenes) : [];
  let st = 'stats' in data ? cleanStats(data.stats) : {};
  if (data.keys !== keysTag) { n = remapKeys(n); st = remapKeys(st); s = s.map(remapScene); }   // exported before a rename
  Object.assign(notes, n);
  Object.assign(stats, st);
  for (const sc of s) {
    const i = scenes.findIndex((x) => x.name === sc.name);
    if (i >= 0) scenes[i] = sc; else scenes.push(sc);
  }
  const ok = persist(NOTES, notes) & persist(SCENES, scenes) & persist(STATS, stats);
  return { notes: Object.keys(n).length, scenes: s.length, stats: Object.keys(st).length, saved: !!ok };
}
