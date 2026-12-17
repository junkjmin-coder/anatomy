// Quiz bar: "Name it" (choose the name of the highlighted structure) and "Find it" (tap the named one).
// A is the small API app.js hands in; the quiz never touches three.js directly.

const ROUND = 10;
// Regions offered for topics. The source also has Thorax / Abdomen / Pelvis / Back, but tags them
// inconsistently across systems, so only these five are offered.
const REGIONS = ['Head', 'Neck', 'Trunk', 'Upper limb', 'Lower limb'];
const TOPICS_KEY = 'atlas.quiz.topics.v1';   // last topic selection (device only, not exported)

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
  let state = 'closed';        // closed | setup | ask | answered | summary
  let queue = [], cur = null, asked = 0, right = 0, missed = [], options = [], chosen = null, feedback = null;
  let reframeFind = true;      // Find it: frame the pool again after a reveal moved the camera
  let vary = localStorage.getItem('atlas.quiz.vary') !== '0';   // Name it: random viewpoint per question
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
  // system selected AND (no region selected OR a region matches) AND (no group OR path contains it)
  function topicZids() {
    const sys = new Set(topics.systems), reg = topics.regions;
    const out = [];
    S.forEach((s, z) => {
      if (sys.has(s.s) && !s.n.startsWith('Unnamed') && (!reg.length || (s.r || []).some((r) => reg.includes(r))) &&
        (!topics.group || (s.path || []).includes(topics.group))) out.push(z);
    });
    return out;
  }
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
  const weakPool = () => A.pool().filter((z) => misses(z) > 0);
  // weighted random order (Efraimidis–Spirakis): weight 1, plus 2 per miss in excess of hits
  const weightedOrder = (zids) => zids.map((z) => ({ z, k: Math.random() ** (1 / (1 + 2 * Math.max(0, misses(z)))) }))
    .sort((a, b) => b.k - a.k).map((x) => x.z);

  // Three wrong names from the same system, preferring the closest position in the path tree
  // (same parent group first). Names are distinct, so "same name, other side" never appears.
  function distractors(zid) {
    const t = S[zid], seen = new Set([t.n]), cand = [];
    for (const s of S) {
      if (s.s !== t.s || seen.has(s.n) || s.n.startsWith('Unnamed')) continue;
      seen.add(s.n);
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
      feedback = { bad: true, text: `Only ${pool.length} visible structure${pool.length === 1 ? '' : 's'} in the quiz pool — need at least 4. Turn systems On or use Show all.` };
      state = 'setup';
      return render();
    }
    queue = weightedOrder(shuffle([...pool]));
    if (!pool.retry) {   // one question per name in a normal round (no Fibula left, then Fibula right)
      const names = new Set();
      queue = queue.filter((z) => !names.has(S[z].n) && names.add(S[z].n)).slice(0, ROUND);
    }
    asked = right = 0;
    missed = [];
    reframeFind = true;
    next();
  }

  async function next() {
    feedback = null;
    chosen = null;
    while (queue.length && !A.isPickable(queue[0])) queue.shift();   // hidden since the round started
    if (!queue.length) { state = 'summary'; A.mark(null); return render(); }
    cur = queue.shift();
    state = 'ask';
    A.clearSelection();   // an open info card could name the answer
    if (mode === 'name') {
      options = shuffle([S[cur].n, ...distractors(cur)]);
      A.mark(cur);
      render();
      await A.frame(cur, vary);
    } else {
      A.mark(null);
      render();
      if (reframeFind) { reframeFind = false; A.framePool(topicSet); }
    }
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

  function answerName(name) {
    if (state !== 'ask' || mode !== 'name') return;
    chosen = name;
    const ok = name === S[cur].n;
    record(ok, ok ? `Correct — ${A.label(cur)}` : `Wrong — it is ${A.label(cur)}`);
  }

  // Find it: called by app.js with the zid the student tapped.
  function tap(zid) {
    if (state !== 'ask' || mode !== 'find') return;
    const t = S[cur], s = S[zid];
    if (topicSet && !topicSet.has(zid) && s.n !== t.n) {   // not part of this quiz: not scored
      feedback = { text: `That is ${A.label(zid)} — not in this quiz's topics. Try again.` };
      return render();
    }
    if (s.n === t.n && (!t.side || s.side === t.side)) {
      A.mark(zid);
      return record(true, `Correct — ${A.label(zid)}`);
    }
    A.mark(cur);
    reframeFind = true;
    A.frame(cur);
    if (s.n === t.n) record(false, `Other side — you tapped the ${A.sideWord(s.side)} one. The ${A.sideWord(t.side)} one is highlighted.`);
    else record(false, `That was ${A.label(zid)}. ${A.label(cur)} is highlighted.`);
  }

  function showMe() {
    if (state !== 'ask' || mode !== 'find') return;
    A.mark(cur);
    reframeFind = true;
    A.frame(cur);
    record(false, `Here is ${A.label(cur)}.`);
  }

  function end() {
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
      const tz = byTopic ? topicZids() : null;
      const n = byTopic ? tz.length : A.pool().length;
      const weak = byTopic ? tz.filter((z) => misses(z) > 0) : weakPool();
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
      put(
        el('div', { className: 'qhead' }, el('strong', { textContent: 'Quiz' }), seg, btn('Close', close)),
        el('p', { className: 'qprompt' }, mode === 'name'
          ? 'A structure is highlighted — pick its name.' : 'A name is shown — tap that structure.'),
        scope,
        picker,
        el('p', { className: 'qsub qcount' }, byTopic
          ? `${topicLabel()} — ${n} structure${n === 1 ? '' : 's'}`
          : `Pool: ${n} visible structures in systems set to On. Narrow it with Off / Hide / Isolate, or tap a group in a structure's path.`),
        mode === 'name' ? el('label', { className: 'qcheck' }, varyBox, 'Vary viewpoint') : null,
        fb,
        el('div', { className: 'qactions' },
          btn(`Weak spots (${weak.length})`, () => (byTopic ? startTopics(true) : (topicSet = null, start(weak)))),
          btn('Start', () => (byTopic ? startTopics(false) : (topicSet = null, start(A.pool()))), 'primary')));
      return;
    }

    if (state === 'summary') {
      const list = el('ul', { className: 'qmissed' }, ...missedZids().map((z) =>
        el('li', {}, btn(A.label(z), () => A.showStructure(z)))));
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
    const nextBtn = answered ? btn(queue.length ? 'Next' : 'Finish', next, 'primary') : null;
    if (mode === 'name') {
      const grid = el('div', { className: 'qopts' }, ...options.map((name) => {
        let cls = '';
        if (answered && name === S[cur].n) cls = 'right';
        else if (answered && name === chosen) cls = 'wrong';
        const b = btn(name, () => answerName(name), cls);
        b.disabled = answered;
        return b;
      }));
      put(head(el('span', { className: 'qprompt', textContent: 'Name the highlighted structure' }), btn('End', end)), grid,
        el('div', { className: 'qfoot' }, fb, nextBtn));
    } else {
      if (!answered && !feedback) fb.textContent = 'Tap it in 3D. Rotate and zoom as needed.';
      put(head(el('span', { className: 'qprompt' }, 'Find: ', el('strong', { textContent: A.label(cur) })), btn('End', end)),
        el('div', { className: 'qfoot' }, fb, answered ? nextBtn : btn('Show me', showMe)));
    }
  }

  return {
    open, close, tap,
    get active() { return state !== 'closed'; },
    get asking() { return state === 'ask' || state === 'answered'; },        // hide names, block selection
    get capturesTaps() { return state === 'ask' && mode === 'find'; },
    get hidesDescription() { return state === 'ask' && mode === 'name'; },
    // test hooks
    get state() { return state; }, get mode() { return mode; }, set mode(m) { mode = m; render(); },
    get current() { return cur; }, get topics() { return topics; }, get topicSet() { return topicSet; }, topicZids, get options() { return options; }, get missed() { return missedZids(); },
    get score() { return { right, asked }; }, start, answerName, showMe, end, retryMissed, next,
  };
}
