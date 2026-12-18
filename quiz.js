// Quiz bar: "Name it" (choose the name of the highlighted structure) and "Find it" (tap the named one).
// A is the small API app.js hands in; the quiz never touches three.js directly.

const ROUND = 10;
// Regions offered for topics. The source also has Thorax / Abdomen / Pelvis / Back, but tags them
// inconsistently across systems, so only these five are offered.
const REGIONS = ['Head', 'Neck', 'Trunk', 'Upper limb', 'Lower limb'];
const TOPICS_KEY = 'atlas.quiz.topics.v1';   // last topic selection (device only, not exported)
const FIND_TRIES = 12;   // Find it: give up after this many candidates in a row that cannot be seen

// Source names that are raw codes or malformed ("Lat_Fis-post", "?x", "Central canal'"). They are left out of
// every quiz (targets and distractors) until proper names are known; the viewer still shows them.
export const isRawName = (n) => /[_?\/']/.test(n);
// "Advanced" structures, by rule from the manifest only: inside the brain / spinal cord (nuclei, grey-matter
// and striatum groups, sulci and fissures, white matter, ventricles and the central canal) and branches
// without a proper name of their own (names starting "Branch", "Branches" or "Unnamed"). Asked only when
// "Include advanced structures" is ticked.
const ADV_GROUP = /^(Grey matter of|White matter of|Corpus striatum|Dorsal striatum|Basal forebrain|Interlobar sulci|Walls of lateral ventricle|Central structures of spinal cord|Central mesencephalic structures|Oculomotor complex)/;
const ADV_NAME = /\bnucle(us|i)\b|\bsulc(us|i)\b|fissure|ventricle|choroid plexus|aqueduct|central canal|^White matter of/i;
export const isAdvanced = (s) => /^(Branch|Branches|Unnamed)\b/.test(s.n) ||
  (s.s === 'cns' && (ADV_NAME.test(s.n) || (s.path || []).some((g) => ADV_GROUP.test(g))));
// Display only: drop the source's "*" marks ("Anterior occipital sulcus*") and doubled spaces.
export const clean = (t) => t.replace(/\s*\*+/g, '').replace(/\s{2,}/g, ' ');
// Region shown as the Find-it hint: the most specific of the structure's region tags.
const HINT_ORDER = ['Upper limb', 'Lower limb', 'Head', 'Neck', 'Thorax', 'Abdomen', 'Pelvis', 'Back', 'Trunk'];
const hintRegion = (s) => HINT_ORDER.find((r) => (s.r || []).includes(r)) || '';

const shuffle = (a) => {
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
};
const commonPrefix = (a = [], b = []) => { let i = 0; while (i < a.length && i < b.length && a[i] === b[i]) i++; return i; };

function el(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  Object.assign(e, props);
  e.append(...kids.filter((k) => k !== null && k !== false));
  return e;
}

export function createQuiz(A) {
  const S = A.structures, bar = A.bar;
  let mode = 'name';
  let state = 'closed';        // closed | setup | looking (Find it: choosing a target) | ask | answered | summary
  let queue = [], cur = null, asked = 0, right = 0, missed = [], options = [], chosen = null, feedback = null;
  let vary = localStorage.getItem('atlas.quiz.vary') !== '0';   // Name it: random viewpoint per question
  let advanced = localStorage.getItem('atlas.quiz.advanced') === '1';   // include advanced structures
  let limit = ROUND, posed = 0, skipped = 0, seq = 0, lastView = null;   // lastView: test hook
  let topicSet = null;         // Set of zids when the round was started from chosen topics, else null

  // ---------- topics ----------
  const topicSystems = A.systemDefs.filter((d) => d.id !== 'attachments');
  const topics = loadTopics();
  function loadTopics() {
    const t = { scope: 'view', systems: [], regions: [], group: '' };
    try {
      const v = JSON.parse(localStorage.getItem(TOPICS_KEY));
      if (v && typeof v === 'object') {
        if (v.scope === 'topics') t.scope = 'topics';
        if (Array.isArray(v.systems)) t.systems = v.systems.filter((id) => topicSystems.some((d) => d.id === id));
        if (Array.isArray(v.regions)) t.regions = v.regions.filter((r) => REGIONS.includes(r));
        if (typeof v.group === 'string') t.group = v.group;
      }
    } catch { /* unreadable: defaults */ }
    return t;
  }
  function saveTopics() {
    if (!groupOptions().includes(topics.group)) topics.group = '';
    try { localStorage.setItem(TOPICS_KEY, JSON.stringify(topics)); } catch { /* private mode */ }
  }
  // distinct path elements at depth 1-2 of the selected systems, e.g. "Cranial nerves", "Bones of cranium"
  function groupOptions() {
    const sys = new Set(topics.systems), out = new Set();
    for (const s of S) if (sys.has(s.s)) for (const g of (s.path || []).slice(1, 3)) out.add(g);
    return [...out].sort((a, b) => a.localeCompare(b));
  }
  // quizzable: no raw-code name, and not advanced unless "Include advanced" is ticked
  const eligible = (z) => !isRawName(S[z].n) && (advanced || !isAdvanced(S[z]));
  const label = (z) => clean(A.label(z));
  // system selected AND (no region selected OR a region matches) AND (no group OR path contains it)
  function topicAll() {
    const sys = new Set(topics.systems), reg = topics.regions;
    const out = [];
    S.forEach((s, z) => {
      if (sys.has(s.s) && !isRawName(s.n) && (!reg.length || (s.r || []).some((r) => reg.includes(r))) &&
        (!topics.group || (s.path || []).includes(topics.group))) out.push(z);
    });
    return out;
  }
  const topicZids = () => topicAll().filter(eligible);
  const viewPool = () => A.pool().filter((z) => !isRawName(S[z].n));
  function topicLabel() {
    const names = topics.systems.map((id) => topicSystems.find((d) => d.id === id).name);
    return [names.join(', ') || 'No system', topics.regions.join(', '), topics.group].filter(Boolean).join(' · ');
  }
  // Turn the topic's systems On, unhide its structures, then quiz the ones that have a 3D model.
  async function startTopics(weakOnly) {
    const zids = topicZids();
    if (!weakOnly && zids.length < 4) {
      feedback = { bad: true, text: `Only ${zids.length} structure${zids.length === 1 ? '' : 's'} match these topics — need at least 4. Pick more systems or regions.` };
      return render();
    }
    feedback = { text: 'Loading the systems for these topics…' };
    render();
    const changed = await A.prepareTopics(zids, topics.systems);
    if (changed) A.status(`View changed for the quiz: ${changed}.`, 6000);
    let pool = zids.filter(A.isPickable);
    if (weakOnly) { pool = pool.filter((z) => misses(z) > 0); pool.retry = true; }
    topicSet = new Set(zids);
    start(pool);
  }

  // shortcut: weighted by miss count, not real spaced repetition; add SM-2 style scheduling if wanted
  const misses = (z) => { const [r, w] = A.stats[A.keyOf(z)] || [0, 0]; return w - r; };
  // weighted random order (Efraimidis–Spirakis): weight 1, plus 2 per miss in excess of hits
  const weightedOrder = (zids) => zids.map((z) => ({ z, k: Math.random() ** (1 / (1 + 2 * Math.max(0, misses(z)))) }))
    .sort((a, b) => b.k - a.k).map((x) => x.z);

  // Three wrong names from the same system and the same class (advanced or not, never a raw code),
  // preferring the closest position in the path tree (same parent group first). Names are distinct as
  // displayed, so "same name, other side" never appears.
  function distractors(zid) {
    const t = S[zid], adv = isAdvanced(t), seen = new Set([clean(t.n)]), cand = [];
    for (const s of S) {
      if (s.s !== t.s || seen.has(clean(s.n)) || isRawName(s.n) || isAdvanced(s) !== adv) continue;
      seen.add(clean(s.n));
      cand.push({ n: s.n, k: commonPrefix(s.path, t.path) + Math.random() * 0.5 });
    }
    return cand.sort((a, b) => b.k - a.k).slice(0, 3).map((c) => c.n);
  }

  function open() {
    if (state !== 'closed') return;
    state = 'setup';
    A.onOpen();
    render();
  }

  function close() {
    seq++;
    A.restoreAutoGhost();
    state = 'closed';
    cur = null;
    A.mark(null);
    render();
    A.onClose();
  }

  // pool.retry: ask all of them, any count (Retry missed, Weak spots)
  function start(pool) {
    if (pool.retry && !pool.length) {
      feedback = { bad: true, text: 'No weak spots in the current pool yet — structures you miss more often than you get right land here.' };
      state = 'setup';
      return render();
    }
    if (pool.length < 4 && !pool.retry) {
      feedback = { bad: true, text: `Only ${pool.length} structure${pool.length === 1 ? '' : 's'} in the quiz pool — need at least 4. Turn systems On, use Show all or include advanced structures.` };
      state = 'setup';
      return render();
    }
    // The whole weighted order is kept: candidates that cannot be shown are skipped and the next one is
    // drawn, so skipping does not shorten the round.
    queue = weightedOrder(shuffle([...pool]));
    if (!pool.retry) {   // one question per name in a normal round (no Fibula left, then Fibula right)
      const names = new Set();
      queue = queue.filter((z) => !names.has(S[z].n) && names.add(S[z].n));
    }
    limit = pool.retry ? queue.length : ROUND;
    asked = right = posed = skipped = 0;
    missed = [];
    next();
  }

  const yieldFrame = () => new Promise((r) => setTimeout(r, 0));
  const more = () => posed < limit && queue.length > 0;   // not isPickable: the quiz may have ghosted their system

  // Draw the next candidate. Name it: frame it from a viewpoint where it is exposed, or ghost what covers
  // it (app.js quizView; restored on Next / End / Close). Find it: frame its region and ask it only if it can
  // be seen and tapped there without ghosting (app.js findView); otherwise skip it, unscored.
  async function next() {
    const my = ++seq;
    lastView = null;
    feedback = null;
    chosen = null;
    A.restoreAutoGhost();
    A.clearSelection();   // an open info card could name the answer
    let run = 0;
    for (;;) {
      while (queue.length && !A.isPickable(queue[0])) queue.shift();   // hidden since the round started
      if (!queue.length || posed >= limit) return finish(asked || !skipped ? '' : mode === 'find' ? unseen() : 'Nothing in this pool can be shown with the current slice.');
      const z = queue.shift();
      if (mode === 'name') {
        cur = z;
        state = 'ask';
        options = shuffle([S[z].n, ...distractors(z)]);
        A.mark(z);
        render();
        await yieldFrame();   // paint the question before the visibility check
        if (my !== seq) return;
        const t0 = performance.now();
        lastView = A.quizView(z, vary);
        if (lastView) { lastView.ms = performance.now() - t0; posed++; return render(); }
        skipped++;   // only when a slice cut it away
        A.mark(null);
      } else {
        if (run === 0) { state = 'looking'; cur = null; A.mark(null); feedback = { text: 'Looking for a structure you can see…' }; render(); }
        await yieldFrame();
        if (my !== seq) return;
        const t0 = performance.now();
        lastView = A.findView(z, hintRegion(S[z]));
        if (lastView) {
          lastView.ms = performance.now() - t0;
          cur = z;
          state = 'ask';
          posed++;
          feedback = null;
          return render();
        }
        skipped++;
        if (++run >= FIND_TRIES) return finish(unseen(run));
      }
    }
  }
  const unseen = (run) => `${run ? `${run} structures in a row` : 'None of the remaining structures'} cannot be seen or tapped from the front, back or sides with the current systems (e.g. inside the skull). Set covering systems (often Bones) to Ghost or Off, or use Name it.`;
  // end of round: summary, or back to setup with a message when nothing could be asked
  function finish(msg) {
    A.mark(null);
    cur = null;
    if (!asked) { state = 'setup'; feedback = msg ? { bad: true, text: msg } : null; return render(); }
    state = 'summary';
    feedback = msg ? { text: msg } : null;
    render();
  }

  function record(ok, text) {
    A.recordAnswer(A.keyOf(cur), ok);
    asked++;
    if (ok) right++;
    else if (!missed.includes(A.keyOf(cur))) missed.push(A.keyOf(cur));   // keyed, like notes and scenes
    feedback = { bad: !ok, text };
    state = 'answered';
    render();
  }
  // fly to the structure, framed with context; may ghost what covers it (restored on Next)
  function reveal() {
    A.mark(cur);
    A.quizView(cur, false, true);
  }

  function answerName(name) {
    if (state !== 'ask' || mode !== 'name') return;
    chosen = name;
    const ok = name === S[cur].n;
    record(ok, ok ? `Correct — ${label(cur)}` : `Wrong — it is ${label(cur)}`);
  }

  // Find it: called by app.js with the zid the student tapped.
  function tap(zid) {
    if (state !== 'ask' || mode !== 'find') return;
    const t = S[cur], s = S[zid];
    if (topicSet && !topicSet.has(zid) && s.n !== t.n) {   // not part of this quiz: not scored
      feedback = { text: `That is ${label(zid)} — not in this quiz's topics. Try again.` };
      return render();
    }
    if (s.n === t.n && (!t.side || s.side === t.side)) {
      A.mark(zid);
      return record(true, `Correct — ${label(zid)}`);
    }
    reveal();
    if (s.n === t.n) record(false, `Other side — you tapped the ${A.sideWord(s.side)} one. The ${A.sideWord(t.side)} one is highlighted.`);
    else record(false, `That was ${label(zid)}. ${label(cur)} is highlighted.`);
  }

  function showMe() {
    if (state !== 'ask' || mode !== 'find') return;
    reveal();
    record(false, `Here is ${label(cur)}.`);
  }

  function end() {
    seq++;
    A.restoreAutoGhost();
    if (asked === 0) { state = 'setup'; feedback = null; A.mark(null); return render(); }
    state = 'summary';
    feedback = null;
    A.mark(null);
    render();
  }

  async function retryMissed() {
    const zids = missedZids();
    await A.makeVisible(zids);
    const pool = zids.filter(A.isPickable);
    pool.retry = true;
    if (!pool.length) { feedback = { bad: true, text: 'The missed structures could not be shown.' }; return render(); }
    start(pool);
  }

  const missedZids = () => missed.map(A.zidOf).filter((z) => z !== undefined);

  // ---------- rendering ----------
  function head(...kids) {
    const score = asked ? el('span', { className: 'qscore', textContent: `${right} / ${asked}` }) : null;
    return el('div', { className: 'qhead' }, kids[0], score, ...kids.slice(1));
  }
  function btn(text, onclick, cls = '') { return el('button', { textContent: text, onclick, className: cls }); }
  // Element.append() would print null as the word "null", so optional parts are filtered here
  const put = (...kids) => bar.append(...kids.filter((k) => k !== null && k !== false));

  function render() {
    bar.hidden = state === 'closed';
    bar.className = state;
    bar.replaceChildren();
    if (state === 'closed') return;
    const fb = el('p', { className: 'qfb' + (feedback?.bad ? ' bad' : feedback ? ' good' : '') }, feedback?.text || '');

    if (state === 'setup') {
      const seg = el('span', { className: 'seg' },
        ...[['name', 'Name it'], ['find', 'Find it']].map(([m, t]) =>
          btn(t, () => { mode = m; feedback = null; render(); }, mode === m ? 'on' : '')));
      const byTopic = topics.scope === 'topics';
      const all = byTopic ? topicAll() : viewPool(), tz = all.filter(eligible);
      const n = tz.length, nAdv = advanced ? 0 : all.length - n;
      const advNote = nAdv ? ` (${nAdv} advanced not included)` : '';
      const weak = tz.filter((z) => misses(z) > 0);
      weak.retry = true;
      const setTopic = (fn) => () => { fn(); saveTopics(); feedback = null; render(); };
      const chip = (text, on, fn) => btn(text, setTopic(fn), 'chip' + (on ? ' on' : ''));
      const toggle = (arr, v) => { const i = arr.indexOf(v); if (i >= 0) arr.splice(i, 1); else arr.push(v); };
      const scope = el('span', { className: 'seg wide qscope' },
        ...[['view', 'Current view'], ['topics', 'Choose topics']].map(([v, t]) =>
          btn(t, setTopic(() => { topics.scope = v; }), topics.scope === v ? 'on' : '')));
      let picker = null;
      if (byTopic) {
        const groups = groupOptions();
        const sel = el('select', { className: 'qgroup', ariaLabel: 'Group', onchange: (e) => setTopic(() => { topics.group = e.target.value; })() },
          el('option', { value: '', textContent: 'Any group' }),
          ...groups.map((g) => el('option', { value: g, textContent: g, selected: g === topics.group })));
        picker = el('div', { className: 'qtopics' },
          el('div', { className: 'qlabel', textContent: 'Systems' }),
          el('div', { className: 'chips' }, ...topicSystems.map((d) =>
            chip(d.name, topics.systems.includes(d.id), () => toggle(topics.systems, d.id)))),
          el('div', { className: 'qlabel', textContent: 'Regions (none = all)' }),
          el('div', { className: 'chips' }, ...REGIONS.map((r) =>
            chip(r, topics.regions.includes(r), () => toggle(topics.regions, r)))),
          groups.length ? sel : null);
      }
      const varyBox = el('input', { type: 'checkbox', checked: vary, onchange: (e) => {
        vary = e.target.checked;
        try { localStorage.setItem('atlas.quiz.vary', vary ? '1' : '0'); } catch { /* private mode */ }
      } });
      const advBox = el('input', { type: 'checkbox', className: 'qadv', checked: advanced, onchange: (e) => {
        advanced = e.target.checked;
        try { localStorage.setItem('atlas.quiz.advanced', advanced ? '1' : '0'); } catch { /* private mode */ }
        feedback = null;
        render();
      } });
      put(
        el('div', { className: 'qhead' }, el('strong', { textContent: 'Quiz' }), seg, btn('Close', close)),
        el('p', { className: 'qprompt' }, mode === 'name'
          ? 'A structure is highlighted — pick its name.' : 'A name is shown — tap that structure.'),
        scope,
        picker,
        el('p', { className: 'qsub qcount' }, byTopic
          ? `${topicLabel()} — ${n} structure${n === 1 ? '' : 's'}${advNote}`
          : `Pool: ${n} structure${n === 1 ? '' : 's'} in systems set to On${advNote}. Narrow it with Off / Hide / Isolate, or tap a group in a structure's path.`),
        el('p', { className: 'qsub' }, mode === 'name' ? 'Covered structures are shown by ghosting what lies over them.'
          : 'Structures that cannot be seen from the front, back or sides are skipped.'),
        el('label', { className: 'qcheck' }, advBox, 'Include advanced structures (brain nuclei, sulci, small branches)'),
        mode === 'name' ? el('label', { className: 'qcheck' }, varyBox, 'Vary viewpoint') : null,
        fb,
        el('div', { className: 'qactions' },
          btn(`Weak spots (${weak.length})`, () => (byTopic ? startTopics(true) : (topicSet = null, start(weak)))),
          btn('Start', () => (byTopic ? startTopics(false) : (topicSet = null, start(tz))), 'primary')));
      return;
    }

    if (state === 'summary') {
      const list = el('ul', { className: 'qmissed' }, ...missedZids().map((z) =>
        el('li', {}, btn(label(z), () => A.showStructure(z)))));
      put(
        head(el('strong', { textContent: 'Round finished' })),
        el('p', { className: 'qprompt' }, `Score: ${right} / ${asked}` + (missed.length ? ` — missed ${missed.length}:` : ' — nothing missed.')),
        missed.length ? list : null,
        fb,
        el('div', { className: 'qactions' },
          missed.length ? btn('Retry missed', retryMissed, 'primary') : null,
          btn('New round', () => { feedback = null; state = 'setup'; render(); }),
          btn('Close', close)));
      return;
    }

    // ask / answered
    const answered = state === 'answered';
    const nextBtn = answered ? btn(more() ? 'Next' : 'Finish', next, 'primary') : null;
    if (mode === 'name') {
      const grid = el('div', { className: 'qopts' }, ...options.map((name) => {
        let cls = '';
        if (answered && name === S[cur].n) cls = 'right';
        else if (answered && name === chosen) cls = 'wrong';
        const b = btn(clean(name), () => answerName(name), cls);
        b.disabled = answered;
        return b;
      }));
      put(head(el('span', { className: 'qprompt', textContent: 'Name the highlighted structure' }), btn('End', end)), grid,
        el('div', { className: 'qfoot' }, fb, nextBtn));
    } else if (state === 'looking') {   // still choosing an askable structure
      put(head(el('span', { className: 'qprompt', textContent: 'Find it' }), btn('End', end)), el('div', { className: 'qfoot' }, fb));
    } else {
      if (!answered && !feedback) fb.textContent = 'Tap it in 3D. Rotate and zoom as needed.';
      const t = S[cur], sysName = A.systemDefs.find((d) => d.id === t.s)?.name;
      put(head(el('span', { className: 'qprompt' }, 'Find: ', el('strong', { textContent: label(cur) })), btn('End', end)),
        el('p', { className: 'qsub qhint', textContent: [sysName, hintRegion(t)].filter(Boolean).join(' · ') }),
        el('div', { className: 'qfoot' }, fb, answered ? nextBtn : btn('Show me', showMe)));
    }
  }

  return {
    open, close, tap,
    get active() { return state !== 'closed'; },
    get asking() { return state === 'ask' || state === 'answered' || state === 'looking'; },        // hide names, block selection
    get capturesTaps() { return state === 'ask' && mode === 'find'; },
    get hidesDescription() { return state === 'ask' && mode === 'name'; },
    // test hooks
    get state() { return state; }, get mode() { return mode; }, set mode(m) { mode = m; render(); },
    get current() { return cur; }, get topics() { return topics; }, get topicSet() { return topicSet; }, topicZids, get options() { return options; }, get missed() { return missedZids(); },
    get score() { return { right, asked }; }, start, answerName, showMe, end, retryMissed, next,
    get lastView() { return lastView; }, get skipped() { return skipped; }, get advanced() { return advanced; },
    eligible, isAdvanced: (z) => isAdvanced(S[z]), isRawName: (z) => isRawName(S[z].n), clean,
    forceNext(zid) { queue.unshift(zid); },   // ask this one next (tests)
  };
}
