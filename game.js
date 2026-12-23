(() => {
  // The Stripe return URL (?checkout=success&cs=cs_...) is read once here and wiped from the address bar straight away, before analytics can
  // attach the URL to an event. handleReturnParams below works from this copy.
  const RETURN_Q = new URLSearchParams(location.search);
  if (RETURN_Q.get('checkout') || RETURN_Q.get('billing') || RETURN_Q.has('cs')) history.replaceState(null, '', location.pathname);

  // ---------- world setup ----------
  const K = 10;                       // world px per degree
  const W = 360 * K, H = 180 * K;
  const BASE_SPEED = 380;             // world px / s
  const BOOST = 2;
  const BOOST_RAMP = 0.35, BOOST_RAMP_TIME = 2.5;   // extra boost gained over a long hold (×BASE_SPEED), and seconds to reach it
  let boostHold = 0;
  let sprinting = false;              // Shift is held in a mode that can sprint, during a round
  const MAX_PAR_SPEED = BASE_SPEED * BOOST;

  const MODES = {
    classic: { title: 'Flight complete', rounds: 5,  label: 'Target country' },
    all:     { title: 'All countries done', rounds: 0, label: 'Target country' },
    capital: { title: 'Dash complete', rounds: 5,  label: 'Country of this capital' },
    corridor:{ title: 'Corridor cleared', rounds: 5, label: 'FIND THE GAP INTO' },
    mystery: { title: 'Mystery solved', rounds: 5, label: 'MYSTERY COUNTRY' },
    flag:    { title: 'Flags done',    rounds: 10, label: 'FIND THIS COUNTRY' },
    shape:   { title: 'Shapes done',   rounds: 10, label: 'WHICH COUNTRY?' },
    border:  { title: 'Borders done',  rounds: 5,  label: 'NAME ITS NEIGHBOURS' },
    rank:    { title: 'Rankings done', rounds: 5,  label: 'RANK BY POPULATION' },
  };
  const MODE_NAMES = { classic: 'Classic', all: 'All Countries', capital: 'Capital Dash', corridor: 'Corridor',
    mystery: 'Mystery Corridor', flag: 'Flag Finder', shape: 'Shape Guesser', border: 'Border Quiz', rank: 'Population Rank', daily: 'Daily run',
    knockout: 'Country Knockout', 'knockout-daily': 'Country Knockout (daily)', 'knockout-open': 'Country Knockout (all continents)',
    lostsignal: 'Lost Signal', 'lostsignal-daily': 'Lost Signal (daily)', 'lostsignal-open': 'Lost Signal (replays)',
    shapematch: 'Shape Match', 'shapematch-daily': 'Shape Match (daily)', 'shapematch-open': 'Shape Match (replays)' };
  const FLY = new Set(['classic', 'all', 'capital', 'corridor', 'mystery']);      // you pilot the plane
  const isCorr = m => m === 'corridor' || m === 'mystery';                       // green target, red neighbours
  const canSprint = m => FLY.has(m) && (!isCorr(m) || m === 'corridor');         // Shift boost: every flying mode except Mystery Corridor
  const CLUE_TIMES = [8, 17, 26];                                                // seconds until each Mystery Corridor clue appears
  const CLUE_BONUS = [400, 300, 180, 60];                                        // score for reaching it with 0..3 clues showing
  const FREECAM = new Set(['flag', 'border', 'knockout', 'lostsignal']);  // you pan the map yourself
  const BACKDROP = new Set(['shape', 'rank']);              // dark panel over a drifting map
  const LIMITS = { border: 60, corridor: 30, mystery: 45 };              // seconds per round (fixed-clock modes). All Countries and Sudden Death set their own, see RUN_CONFIG
  const HELP = {
    capital: '<kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd> fly &nbsp;·&nbsp; <kbd>Shift</kbd> boost &nbsp;·&nbsp; scroll zoom &nbsp;·&nbsp; <kbd>H</kbd> region hint (free, once per capital) &nbsp;·&nbsp; <kbd>Esc</kbd> menu',
    fly: '<kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd> fly &nbsp;·&nbsp; <kbd>Shift</kbd> boost &nbsp;·&nbsp; scroll zoom &nbsp;·&nbsp; <kbd>H</kbd> hint (−150) &nbsp;·&nbsp; <kbd>Esc</kbd> menu',
    all: '<kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd> fly &nbsp;·&nbsp; <kbd>Shift</kbd> boost &nbsp;·&nbsp; scroll zoom &nbsp;·&nbsp; <kbd>H</kbd> direction hint &nbsp;·&nbsp; <kbd>K</kbd> give up &nbsp;·&nbsp; <kbd>Esc</kbd> pause',
    'corridor-sd': '<kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd> fly &nbsp;·&nbsp; stay off the red &nbsp;·&nbsp; <kbd>Shift</kbd> sprint &nbsp;·&nbsp; scroll zoom &nbsp;·&nbsp; <kbd>H</kbd> arrow to the target (one per run) &nbsp;·&nbsp; <kbd>Esc</kbd> menu',
    corridor: '<kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd> fly &nbsp;·&nbsp; stay off the red &nbsp;·&nbsp; <kbd>Shift</kbd> sprint (the red grows) &nbsp;·&nbsp; scroll zoom &nbsp;·&nbsp; <kbd>H</kbd> arrow + safe gap (−150)&nbsp;·&nbsp; <kbd>Esc</kbd> menu',
    mystery: '<kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd> fly &nbsp;·&nbsp; stay off the red &nbsp;·&nbsp; scroll zoom &nbsp;·&nbsp; <kbd>H</kbd> reveal the next clue now &nbsp;·&nbsp; <kbd>Esc</kbd> menu',
    flag: 'Click the country &nbsp;·&nbsp; drag or <kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd> pan &nbsp;·&nbsp; scroll zoom &nbsp;·&nbsp; <kbd>H</kbd> hint (−150) &nbsp;·&nbsp; <kbd>K</kbd> give up &nbsp;·&nbsp; <kbd>Esc</kbd> menu',
    shape: 'Type a country, press <kbd>Enter</kbd> &nbsp;·&nbsp; <kbd>Esc</kbd> menu',
    rank: 'Drag the cards to reorder &nbsp;·&nbsp; <kbd>Esc</kbd> menu',
  };

  const RENAME = { 'United States of America': 'United States', 'Dem. Rep. Congo': 'DR Congo',
    'Bosnia and Herz.': 'Bosnia & Herzegovina', 'Central African Rep.': 'Central African Republic',
    'Dominican Rep.': 'Dominican Republic', 'Eq. Guinea': 'Equatorial Guinea', 'S. Sudan': 'South Sudan',
    'eSwatini': 'Eswatini', 'Solomon Is.': 'Solomon Islands', 'Czechia': 'Czech Republic', 'Macedonia': 'North Macedonia' };
  const SKIP = new Set(['Antarctica', 'Somaliland', 'N. Cyprus', 'Fr. S. Antarctic Lands', 'Falkland Is.', 'W. Sahara']);

  // dependencies and disputed bits: left out of All Countries mode
  const DEPENDENCIES = new Set(['Ashmore and Cartier Is.', 'Pitcairn Is.', 'Guernsey', 'St-Martin', 'St-Barthélemy', 'Macao',
    'Norfolk Island', 'Sint Maarten', 'Anguilla', 'Bermuda', 'Montserrat', 'Cook Is.', 'American Samoa', 'Br. Indian Ocean Ter.',
    'British Virgin Is.', 'Jersey', 'Wallis and Futuna Is.', 'Aruba', 'Indian Ocean Ter.', 'Saint Helena', 'Niue',
    'St. Pierre and Miquelon', 'Cayman Is.', 'U.S. Virgin Is.', 'Turks and Caicos Is.', 'N. Mariana Is.',
    'Heard I. and McDonald Is.', 'Curaçao', 'Guam', 'Isle of Man', 'Åland', 'Hong Kong', 'Faeroe Is.', 'Siachen Glacier',
    'Fr. Polynesia', 'S. Geo. and the Is.', 'Puerto Rico', 'New Caledonia']);
  const MICRO = 3e-5;                 // below this (steradians) a country is reached by proximity, not outline

  // ============================================================
  // RUN MODES: All Countries (Ranked Run, Chill) and Corridor (Sudden Death, Chill).
  // Every tunable number for these modes lives in RUN_CONFIG. null means "no limit".
  // ============================================================
  const RUN_CONFIG = {
    mapLoad: { timeoutSec: 15, showLoadingAfterMs: 300 },                         // one map download may take this long before the next source is tried; a hung request must never leave the loading screen up
    resume: { hours: 24, saveEverySec: 3 },              // a saved run older than this is dropped
    dailyExtra: { pts: 1000 },                           // Lost Signal and Country Knockout as a round of the daily run: the most a round pays (never above player.js validation.maxScorePerRound)
    capital: { hintTimePenalty: 5 },                   // Capital Dash: seconds a hint takes off the clock in a RANKED run. There is no ranked Capital Dash yet, so today this never applies. The clock itself is allTimer below
    variants: {
      'all-ranked':     { mode: 'all',      board: 'all-countries-ranked', name: 'All Countries', tag: 'Ranked Run',   ranked: true,  lives: 3,    hints: 3,    persist: true },
      'all-chill':      { mode: 'all',      board: 'all-countries-chill',  name: 'All Countries', tag: 'Chill',        ranked: false, lives: null, hints: null, persist: true },
      'corridor-sd':    { mode: 'corridor', board: 'corridor-suddendeath', name: 'Corridor',      tag: 'Sudden Death', ranked: true,  lives: 1,    hints: 1,    sudden: true },
      'corridor-chill': { mode: 'corridor', board: 'corridor-chill',       name: 'Corridor',      tag: 'Chill',        ranked: false, lives: null, hints: null },
    },
    // seconds per country in All Countries (both variants)
    allTimer: {
      speedMult: 5,             // base = (plane to nearest edge of the target) / BASE_SPEED * speedMult
      floor: 6, cap: 30,        // seconds
      smallBonusMin: 3, smallBonusMax: 5,
      smallAreaMax: 6e-4,       // steradians. At or above this a country gets no bonus (about 24,000 km2)
      smallAreaFull: 3e-5,      // at or below this a country gets the full bonus (about 1,200 km2)
    },
    corridor: {
      timer: { start: 30, end: 20, perRound: 1 },        // Sudden Death clock: seconds, shrinking by perRound each round down to end
      // Sprint (hold Shift, the same boost as the other flying modes). Chill only: while it is held every red zone grows by zoneExpand of the width of the opening on each side,
      // so the safe gap narrows by twice that. The opening is the width a gate would have (gate.frac of the border the target shares with the safe country,
      // less the two buffers). Let go of Shift and the zones snap back at once. Sudden Death has no growth and no aura.
      sprint: { zoneExpand: 0.15 },
      pool: {
        easyRounds: 2,                                    // rounds drawn from the easiest slice of the pool
        rampRounds: 12,                                   // round at which the hardest slice is reached
        window: 0.3,                                      // width of the slice, as a fraction of the rated pool
        weights: { neighbours: 0.3, area: 0.3, enclosed: 0.4 },
        areaEasy: 3e-3, areaHard: 3e-4,                   // steradians: at or above areaEasy scores 0, at or below areaHard scores 1
        enclosedSamples: 40,                              // outline points tested for "is this edge a land border"
        borderEps: 2,                                     // world px: an outline point this close to a neighbour counts as border
      },
      buffer: 3,                                          // Sudden Death: world px either side of a wall that counts as a crash. No aura around red countries, only touching one crashes
      bufferFloor: 3,                                     // the fairness check never shrinks it below this
      chillBuffer: 14,                                    // Chill only: the two buffers a gate would have lost from its width, used to size the Chill opening (sprint growth)
      glowMargin: 12,                                     // the close-call glow starts this far beyond the buffer
      startCue: false,                                    // Chill shows a free arrow for 8 s. Sudden Death does not
      gate: {
        frac: 0.3,                                        // open slice as a fraction of the whole shared border
        minOpen: 30,                                      // world px of clear passage the slice must leave between two red buffers
        // tried in order until the fairness check passes: a bigger gate slice, then (for tiny, tightly ringed countries) a thinner buffer
        widen: [{ gate: 1, buffer: 1 }, { gate: 1.4, buffer: 1 }, { gate: 2, buffer: 1 }, { gate: 3, buffer: 1 }, { gate: Infinity, buffer: 1 },
          { gate: Infinity, buffer: 0.75 }, { gate: Infinity, buffer: 0.55 }, { gate: Infinity, buffer: 0.4 }],
      },
      fairness: {
        window: 300, cell: 3,                             // world px half-size of the test window, and its grid cell
        clearance: 4,                                     // world px a route must keep from a red buffer (the simulation judges the rest)
        laneLen: 130, laneCone: 60, laneStep: 10,         // straight run-in (px), search cone (deg), angle step (deg)
        aimError: 14, headingError: 6,                    // sideways px and degrees the simulated pilot starts off by
        requiredSpeed: 1, fallbackSpeed: 0.5,             // fractions of BASE_SPEED. Normal speed must pass
        allowSlowOnly: false,                             // true keeps countries that only pass at fallbackSpeed or above (they are always logged)
        speeds: [1, 0.75, 0.5],
        pursuit: 0.65,                                    // the simulated pilot aims this many seconds of flight ahead (steady, no wobble)
        maxSteps: 600, stepDt: 1 / 120,                   // simulation length and time step
        exitDepth: 30,                                    // world px past the gate line that the simulated run aims for
      },
      gradeRounds: 15,                                    // rounds survived that count as a perfect share-card grade
      shareRows: 6,                                       // most recent rounds listed on the share card
    },
    // the 9:16 share card (on screen, record view and the exported PNG all read this). Fractions of the card.
    share: {
      width: 1080, height: 1920,                          // exported PNG size in px
      safeBottom: 0.2,                                    // bottom fraction kept empty (TikTok caption and buttons)
      safeRight: 0.16,                                    // right strip kept empty (TikTok like / comment / share column)
    },
  };
  const VKEYS = Object.keys(RUN_CONFIG.variants);
  for (const k of VKEYS) RUN_CONFIG.variants[k].key = k;
  const VARIANT_OF = {};                                  // leaderboard board id -> variant key
  for (const k of VKEYS) VARIANT_OF[RUN_CONFIG.variants[k].board] = k;

  // Shared run state. Both modes use this for lives, hints, pause, time and progress. Nothing else counts them.
  //   lives / hints  { cur, max }, both null when the variant has no limit
  //   ranked         true for Ranked Run and Sudden Death
  //   events         onLifeLost(run, reason), onHintUsed(run), onRunEnd(run, reason)
  class RunState {
    constructor(cfg) {
      this.cfg = cfg;
      this.ranked = !!cfg.ranked;
      this.lives = { cur: cfg.lives, max: cfg.lives };
      this.hints = { cur: cfg.hints, max: cfg.hints };
      this.paused = false; this.ended = false; this.endReason = '';
      this.elapsed = 0;               // seconds of play, paused time excluded
      this.progress = 0;              // units cleared: countries found, or rounds survived
      this.hintsUsed = 0;
      this.handlers = { onLifeLost: [], onHintUsed: [], onRunEnd: [] };
    }
    get limitedLives() { return this.lives.max != null; }
    get limitedHints() { return this.hints.max != null; }
    on(name, fn) { this.handlers[name].push(fn); return this; }
    emit(name, arg) { for (const fn of this.handlers[name]) fn(this, arg); }
    tick(dt) { if (!this.paused && !this.ended) this.elapsed += dt; }
    pause() { this.paused = true; }
    resume() { this.paused = false; }
    advance(n = 1) { this.progress += n; return this.progress; }
    loseLife(reason) {                // returns lives left, or null when this run has no lives
      if (this.ended || !this.limitedLives) return null;
      this.lives.cur = Math.max(0, this.lives.cur - 1);
      this.emit('onLifeLost', reason);
      if (this.lives.cur === 0) this.end('lives');
      return this.lives.cur;
    }
    canHint() { return !this.ended && (!this.limitedHints || this.hints.cur > 0); }
    useHint() {                       // false when none are left
      if (!this.canHint()) return false;
      if (this.limitedHints) this.hints.cur--;
      this.hintsUsed++;
      this.emit('onHintUsed');
      return true;
    }
    end(reason) {
      if (this.ended) return;
      this.ended = true; this.endReason = reason;
      this.emit('onRunEnd', reason);
    }
    snapshot() { return { lives: this.lives.cur, hints: this.hints.cur, elapsed: this.elapsed, progress: this.progress, hintsUsed: this.hintsUsed, ended: this.ended, endReason: this.endReason }; }
    restore(s) {
      if (this.limitedLives && s.lives != null) this.lives.cur = s.lives;
      if (this.limitedHints && s.hints != null) this.hints.cur = s.hints;
      this.elapsed = s.elapsed || 0; this.progress = s.progress || 0; this.hintsUsed = s.hintsUsed || 0;
      this.ended = !!s.ended; this.endReason = s.endReason || '';
    }
  }

  const proj = d3.geoEquirectangular().scale(K * 180 / Math.PI).translate([W / 2, H / 2]);
  const geoPath = d3.geoPath(proj);

  const canvas = document.getElementById('c');
  const ctx = canvas.getContext('2d');
  const mini = document.getElementById('mini');
  const mctx = mini.getContext('2d');
  const $ = id => document.getElementById(id);
  // canvas colours come from the CSS tokens in :root, so the map and the UI share one palette
  const cssVars = getComputedStyle(document.documentElement);
  const tok = n => cssVars.getPropertyValue('--' + n).trim();
  const rgba = (n, a) => { const v = parseInt(tok(n).slice(1), 16); return `rgba(${v >> 16 & 255}, ${v >> 8 & 255}, ${v & 255}, ${a})`; };
  const C = { ocean: tok('ocean'), land: tok('land'), paper100: tok('paper-100'), paper200: tok('paper-200'), paper300: tok('paper-300'),
    ink: tok('ink'), ink2: tok('ink-2'), ink3: tok('ink-3'), accent: tok('accent'), onAccent: tok('on-accent'),
    correct: tok('correct'), correctFill: tok('correct-fill'), wrong: tok('wrong'), wrongFill: tok('wrong-fill') };
  const ICON = (n, c) => `<svg class="ic${c ? ' ' + c : ''}" aria-hidden="true"><use href="#i-${n}"/></svg>`;
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const prefersReduced = () => window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const COARSE = () => !!(window.matchMedia && matchMedia('(pointer: coarse)').matches);      // a touch screen is the main pointer
  // loading state for buttons: spinner via aria-busy, optional label swap
  const setBusy = (el, on, label) => {
    if (on) { if (label) { el.dataset.label = el.textContent; el.textContent = label; } el.setAttribute('aria-busy', 'true'); }
    else { el.removeAttribute('aria-busy'); if (el.dataset.label != null) { el.textContent = el.dataset.label; delete el.dataset.label; } }
  };
  // full-screen loading state: the mascot floats (see #loading). Loading.show('Saving…') from anywhere, Loading.hide() when done
  const Loading = {
    show(text) { const el = $('loading'); el.querySelector('.loadtext').textContent = text || 'Loading…'; el.classList.remove('hidden'); },
    // showAfter: only appears if the work is still going after ms, so a near-instant (cached) load never flashes the screen. hide() cancels a pending show.
    showAfter(ms, text) { clearTimeout(this.timer); this.timer = setTimeout(() => this.show(text), ms); },
    hide() { clearTimeout(this.timer); $('loading').classList.add('hidden'); },
  };
  // result toast pieces: the icon comes from the toast state, never colour alone
  const setBig = text => { $('tbig').innerHTML = ICON($('toast').classList.contains('miss') ? 'cross' : 'check') + '<span>' + esc(text) + '</span>'; };
  const setPts = t => { $('tpts').innerHTML = t ? '<b>' + esc(t) + '</b>' : ''; };
  // reward count-up: up to 600ms, any key or tap skips it
  function countUp(el, to, fmt) {
    fmt = fmt || (v => Math.round(v).toLocaleString());
    if (prefersReduced() || !(to > 0)) { el.textContent = fmt(to); return; }
    const t0 = performance.now(); let raf = 0, done = false;
    const end = () => { if (done) return; done = true; cancelAnimationFrame(raf); el.textContent = fmt(to);
      removeEventListener('keydown', end, true); removeEventListener('pointerdown', end, true); };
    const step = now => { const k = Math.min(1, (now - t0) / 600); el.textContent = fmt(to * (1 - Math.pow(1 - k, 3))); if (k < 1 && !done) raf = requestAnimationFrame(step); else end(); };
    addEventListener('keydown', end, true); addEventListener('pointerdown', end, true);
    raf = requestAnimationFrame(step);
  }
  // inline banner for errors: what happened in plain words, one way to retry. Technical detail goes to the console.
  function showBanner(host, msg, label, action) {
    host.innerHTML = '';
    if (!msg) return;
    const b = document.createElement('div'); b.className = 'banner'; b.setAttribute('role', 'alert');
    b.innerHTML = ICON('alert');
    const p = document.createElement('p'); p.textContent = msg; b.appendChild(p);
    if (label) { const btn = document.createElement('button'); btn.type = 'button'; btn.className = 'sm'; btn.textContent = label; btn.onclick = () => action(btn); b.appendChild(btn); }
    host.appendChild(b);
  }
  // one result row list (rounds of a run)
  const okOf = r => r.ok != null ? r.ok : (r.pts > 0 && !/\(missed\)/.test(r.name));
  function runListHtml(rows, modes) {
    return '<ul class="runlist">' + rows.map((r, i) => {
      const ok = okOf(r);
      return `<li>${ICON(ok ? 'check' : 'cross', ok ? 'ok' : 'no')}<span class="sr">${ok ? 'Correct' : 'Missed'}:</span><span class="nm">${esc(r.name)}${modes ? `<small>${MODE_NAMES[modes[i]]}</small>` : ''}</span><span class="tm">${r.time.toFixed(1)}s</span><span class="pt">${r.pts.toLocaleString()}</span></li>`;
    }).join('') + '</ul>';
  }
  const statListHtml = pairs => '<ul class="runlist">' + pairs.map(([k, v]) => `<li><span class="nm">${k}</span><span class="pt">${v}</span></li>`).join('') + '</ul>';

  // in-memory only: each mode's rule is taught once per page load, the key legend fades after a few seconds
  const seenModes = new Set();
  let helpT = 0, coachT = 0;
  const COACH = {
    classic: 'Steer the plane into the named country. W A S D flies, Shift boosts.',
    'all-ranked': 'Reach each named country before its clock runs out. A miss costs a life. Hints are limited.',
    'all-chill': 'Reach each named country. No lives, unlimited hints. A miss just stays unfound.',
    'corridor-sd': 'One crash ends the run. Find the open gap in the red. The clock shrinks every round. Shift sprints.',
    capital: 'You get a capital city. Fly into its country before the clock runs out. H shows its region, once per capital.',
    corridor: 'Reach the green country. Touching a red country crashes you, so find the safe gap. Shift sprints, but the red grows.',
    mystery: 'Find the hidden country. Red countries crash you. Clues appear as time passes.',
    flag: 'Click the country this flag belongs to. You get 3 tries.',
    border: 'Name every country that touches the lit one.',
  };
  // the same lines with the keys swapped for the on-screen controls
  function coachText(k) {
    const t = COACH[k];
    if (!COARSE()) return t;
    const swapped = t.replace('W A S D flies, Shift boosts.', 'Drag on the left side to steer. Push further to go faster. Hold Boost to sprint.')
      .replace(/Shift sprints/g, 'Boost sprints').replace('H shows its region', 'Hint shows its region').replace('Click the country', 'Tap the country');
    return FLY.has(mode) && !/steer/.test(swapped) ? 'Drag on the left side to steer. ' + swapped : swapped;
  }
  const showHelp = on => { helpT = 0; $('help').classList.toggle('show', !!on && !$('hud').hidden && mode !== 'border'); };
  function roundIntro() {
    if (round === 1) showHelp(true);
    const ck = variant && !daily && COACH[variant.key] ? variant.key : mode;
    if (!seenModes.has(ck) && COACH[ck]) { seenModes.add(ck); $('coach').textContent = coachText(ck); $('coach').classList.add('show'); coachT = 8; }
    else { $('coach').classList.remove('show'); coachT = 0; }
  }
  let chipTimer = 0;
  function showChip(x, y, name, note, ok) {
    const c = $('clickChip'); c.innerHTML = (ok === null ? '' : ICON(ok ? 'check' : 'cross')) + esc(name) + `<small>${note}</small>`; c.classList.toggle('ok', !!ok);
    c.style.left = Math.min(cw - 96, Math.max(96, x)) + 'px'; c.style.top = Math.max(160, y) + 'px';
    c.classList.add('show'); clearTimeout(chipTimer); chipTimer = setTimeout(hideChip, 1600);
  }
  function hideChip() { $('clickChip').classList.remove('show'); }

  let countries = [], targets = [], landPath, bordersPath, miniBg;
  let DATA = [], dByK = new Map(), pools = {}, nameIndex = new Map(), suggestList = [];
  let cw = 0, ch = 0, dpr = 1;

  // ---------- state ----------
  const plane = { x: W * 0.52, y: H * 0.3, vx: 0, vy: 0, ang: 0 };
  const cam = { x: plane.x, y: plane.y };
  let camGoal = null;                 // { x, y, t } camera glides here for t seconds (map modes)
  let visH = 520, visHT = 520;        // visible world height (zoom)
  let state = 'menu';                 // menu | playing | success | done
  let mode = 'classic', queue = [], allTotal = 0, found = 0, missed = [];
  let variant = null, rs = null;      // variant: RUN_CONFIG entry for All Countries / Corridor runs (null elsewhere). rs: its RunState
  let roundLimit = 0;                 // seconds on this round's clock when the clock is per-round (All Countries, Sudden Death)
  let saveT = 0, noteT = 0;
  let missedMap = new Map();          // missed feature -> red amount 0..1
  let round = 0, score = 0, usedNames = new Set();
  let target = null, startPos = null, roundTime = 0, pathLen = 0, hint = false, hintUsed = false;
  let completed = new Map();          // feature -> green amount 0..1
  let wrongFlash = new Map();         // feature -> seconds left of red flash
  let hiF = null, ringHint = null;    // highlighted feature (border quiz), hint ring (flag finder)
  let attempts = 0, toastTimer = 0;
  let daily = null;                   // { date, seq } while playing a daily challenge (seq = today's 5 countries)
  let cor = null, danger = 0, dangerT = 0, crashFlash = 0, crashShake = 0;   // Corridor: round data, red-edge glow level/target, crash flash
  let results = [];
  let allLog = [], shareData = null;   // per-country outcomes (All Countries) and the data behind the share screen
  const TRAIL_STEP = 3;                     // world px between contrail points. How long they live comes from the skin.
  let trail = [], trailLast = null, trailId = 0;
  let nextTimer = 0, menuT = 0;
  let paused = false;                 // the game freezes while the leave dialog is open
  const keys = new Set();
  let steer = null;                   // mouse steering target (screen px): the plane heads for the cursor
  let stick = null;                   // touch steering: a floating stick { ax, ay: anchor, x, y: finger, ux, uy: direction, mag: 0..1 }
  const STICK_R = 60, STICK_DEAD = 8; // px: how far the finger can push from the anchor, and the dead zone around it
  const STICK_ZONE = 0.5;             // touch steering starts only in the left part of the screen (a fraction of its width); the right side keeps Boost, Hint and zoom
  let boostLatched = false, lastBoostDown = 0;
  const planeScr = { x: 0, y: 0 };    // where the plane is drawn on screen
  // on the home screen the map only shows in the band above the sheet, so the camera centres the plane in that band
  const camOffsetY = () => (state === 'menu' && !$('menu').classList.contains('hidden')) ? (ch / 2 - document.querySelector('#menu .scene').offsetHeight / 2) / scaleNow() : 0;

  const isSD = () => !!(variant && variant.sudden);
  const roundsFor = m => daily ? 1 : (isSD() ? 0 : MODES[m].rounds);   // daily: 5 countries (one ranking of them for rank). 0 = endless
  const perRoundClock = m => m === 'all' || m === 'capital' || (m === 'corridor' && isSD());     // clock length is set per round, not per mode
  const limitFor = m => perRoundClock(m) ? roundLimit : (LIMITS[m] || 0);
  const persists = () => !!(variant && variant.persist && rs && !daily);
  const isFreeCam = () => FREECAM.has(mode) && (state === 'playing' || state === 'success' || (state === 'done' && !!ls));

  // ---------- load ----------
  async function loadWorld() {
    for (const u of ['https://cdn.jsdelivr.net/npm/world-atlas@2/countries-50m.json',
                     'https://cdn.jsdelivr.net/npm/world-atlas@2/countries-110m.json']) {
      const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), RUN_CONFIG.mapLoad.timeoutSec * 1000);
      try { const r = await fetch(u, { signal: ctl.signal }); if (r.ok) return await r.json(); } catch (e) {} finally { clearTimeout(timer); }
    }
    throw new Error('no map');
  }

  const norm = s => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/&/g, ' and ').replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim().replace(/^the /, '');

  let WORLD = null;                   // the topology, kept for shared-border lookups (Sudden Death)
  function prep(world) {
    WORLD = world;
    countries = topojson.feature(world, world.objects.countries).features;
    countries.forEach((f, i) => {
      f.gi = i;                       // index of this shape's geometry in the topology
      f.path = new Path2D(geoPath(f));
      f.area = d3.geoArea(f);
      f.bounds = geoPath.bounds(f);
      f.cen = geoPath.centroid(f);
      f.label = RENAME[f.properties.name] || f.properties.name;
    });
    landPath = new Path2D(geoPath(topojson.feature(world, world.objects.land)));
    bordersPath = new Path2D(geoPath(topojson.mesh(world, world.objects.countries, (a, b) => a !== b)));

    // join the facts table (capitals, populations, borders, flag codes) onto the map shapes
    DATA = window.COUNTRY_DATA || [];
    const dById = new Map();
    for (const d of DATA) { if (d.i) dById.set(d.i, d); dByK.set(d.k, d); }
    const patch = { TWN: 23570000, UNK: 1800000 };
    for (const k in patch) if (dByK.has(k) && !dByK.get(k).p) dByK.get(k).p = patch[k];
    for (const f of countries) {
      const d = f.id != null ? dById.get(String(f.id).padStart(3, '0')) : null;
      if (d && !d.f) { d.f = f; f.d = d; f.label = d.n; }
    }
    targets = countries.filter(f => f.properties.name && !SKIP.has(f.properties.name) && f.area > 2e-4);

    const indep = DATA.filter(d => d.s && d.f);
    for (const d of DATA) d.nb = (d.b || []).map(k => dByK.get(k)).filter(x => x && x.s && x.f);
    pools = {
      classic: targets,
      capital: targets.filter(f => f.d && f.d.s && f.d.c),
      flag:    indep.filter(d => d.f.area >= 5e-5).map(d => d.f),
      shape:   indep.filter(d => d.f.area >= 3e-4).map(d => d.f),
      border:  indep.filter(d => d.nb.length >= 2 && d.nb.length <= 9 && d.f.area >= 3e-4).map(d => d.f),
      rank:    indep.filter(d => d.p > 0).map(d => d.f),
    };
    pools.corridor = pools.mystery = pools.border;
    $('openDaily').hidden = false;

    // answer matching: canonical names first, then alternate spellings, then a few common aliases
    const add = (s, d) => { const k = norm(s); if (k && !nameIndex.has(k)) nameIndex.set(k, d); };
    for (const d of DATA) if (d.s) add(d.n, d);
    for (const d of DATA) if (d.s) (d.x || []).forEach(a => add(a, d));
    const ali = { usa: 'USA', america: 'USA', uk: 'GBR', britain: 'GBR', 'great britain': 'GBR', holland: 'NLD', uae: 'ARE',
      drc: 'COD', 'dr congo': 'COD', 'congo kinshasa': 'COD', 'democratic republic of congo': 'COD', 'congo brazzaville': 'COG',
      'republic of congo': 'COG', burma: 'MMR', 'czech republic': 'CZE', swaziland: 'SWZ', macedonia: 'MKD', 'east timor': 'TLS',
      'cape verde': 'CPV', 'ivory coast': 'CIV', bosnia: 'BIH', turkey: 'TUR', vatican: 'VAT', palestine: 'PSE' };
    for (const k in ali) if (dByK.has(ali[k]) && !nameIndex.has(k)) nameIndex.set(k, dByK.get(ali[k]));
    suggestList = DATA.filter(d => d.s).map(d => ({ d, n: norm(d.n) }));

    // minimap background
    miniBg = document.createElement('canvas');
    miniBg.width = mini.width; miniBg.height = mini.height;
    const b = miniBg.getContext('2d');
    b.fillStyle = C.ocean; b.fillRect(0, 0, miniBg.width, miniBg.height);
    b.scale(miniBg.width / W, miniBg.height / H);
    b.fillStyle = C.land; b.fill(landPath);

    dRowByName = new Map(DATA.map(d => [norm(d.n), d]));
    CATALOG = buildCatalog();                                       // playable countries per continent, from the real list
    PB.setCatalog({ continents: CATALOG.continents });
  }

  // ---------- helpers ----------
  const wrapAngle = a => Math.atan2(Math.sin(a), Math.cos(a));
  const wrapDX = d => (((d + W / 2) % W) + W) % W - W / 2;
  // r > 0 adds a little forgiveness for tiny countries (probes a ring around the plane)
  const inCountry = (f, x, y, r = 0) => {
    const b = f.bounds;
    if (x < b[0][0] - r || x > b[1][0] + r || y < b[0][1] - r || y > b[1][1] + r) return false;
    if (d3.geoContains(f, proj.invert([x, y]))) return true;
    for (let i = 0; r && i < 8; i++) {
      const a = i * Math.PI / 4;
      if (d3.geoContains(f, proj.invert([x + Math.cos(a) * r, y + Math.sin(a) * r]))) return true;
    }
    return false;
  };
  const tol = f => f.area < 2e-4 ? 7 : 0;
  const reached = f => {
    if (f.area < MICRO) return Math.hypot(wrapDX(f.cen[0] - plane.x), f.cen[1] - plane.y) < 14;
    return inCountry(f, plane.x, plane.y, tol(f));
  };
  const shuffle = (a, rnd = Math.random) => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };

  // seeded random numbers: the daily challenge uses these so every player gets the same picks
  function xmur3(str) {
    let h = 1779033703 ^ str.length;
    for (let i = 0; i < str.length; i++) { h = Math.imul(h ^ str.charCodeAt(i), 3432918353); h = (h << 13) | (h >>> 19); }
    return () => { h = Math.imul(h ^ (h >>> 16), 2246822507); h = Math.imul(h ^ (h >>> 13), 3266489909); return (h ^= h >>> 16) >>> 0; };
  }
  function mulberry32(a) {
    return () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  }
  const seeded = s => mulberry32(xmur3(s)());
  // random source for the current round: seeded in a daily challenge, plain Math.random otherwise
  const roundRand = () => daily ? seeded(`${daily.date}:${mode}:${round}`) : Math.random;
  const fmtTime = t => { const m = Math.floor(t / 60); return m + ':' + (t - m * 60).toFixed(1).padStart(4, '0'); };
  const fmtPop = n => n >= 1e9 ? (n / 1e9).toFixed(2) + ' billion' : n >= 1e6 ? (n / 1e6).toFixed(1) + ' million' : Math.round(n / 1e3) + ' thousand';
  const flagUrl = (d, w) => `https://flagcdn.com/w${w}/${d.a}.png`;
  const matchCountry = text => nameIndex.get(norm(text)) || null;
  const cname = f => mode === 'capital' ? `${f.d.c} → ${f.label}` : f.label;

  function resize() {
    dpr = Math.min(2, window.devicePixelRatio || 1);
    cw = innerWidth; ch = innerHeight;
    canvas.width = cw * dpr; canvas.height = ch * dpr;
    canvas.style.width = cw + 'px'; canvas.style.height = ch + 'px';
  }
  addEventListener('resize', resize);
  const scaleNow = () => Math.max(ch, cw * 9 / 16) / visH;

  // which country is under a screen point (map modes)
  function featureAt(sx, sy) {
    const s = scaleNow();
    let wx = cam.x + (sx - cw / 2) / s;
    const wy = cam.y + (sy - ch / 2) / s;
    wx = ((wx % W) + W) % W;
    if (wy < 0 || wy > H) return null;
    const ll = proj.invert([wx, wy]);
    for (const f of countries) {
      const b = f.bounds;
      if (wx < b[0][0] || wx > b[1][0] || wy < b[0][1] || wy > b[1][1]) continue;
      if (d3.geoContains(f, ll)) return f;
    }
    let best = null, bd = 14 / s;                      // snap to tiny countries nearby
    for (const f of countries) {
      if (!f.d || f.area >= 1e-4) continue;
      const dd = Math.hypot(wrapDX(f.cen[0] - wx), f.cen[1] - wy);
      if (dd < bd) { bd = dd; best = f; }
    }
    return best;
  }

  // ---------- autocomplete ----------
  function attachAC(input, listEl, onSubmit) {
    let items = [], sel = -1;
    const render = () => {
      listEl.innerHTML = '';
      items.forEach((it, i) => {
        const el = document.createElement('div');
        el.textContent = it.d.n;
        if (i === sel) el.className = 'sel';
        el.dataset.n = it.d.n;
        listEl.appendChild(el);
      });
    };
    // matches by substring; with `fallback`, no match still offers countries starting with the same letter
    const compute = (fallback) => {
      const q = norm(input.value);
      let list = q ? suggestList.filter(x => x.n.includes(q)) : [];
      if (!list.length && fallback && q) list = suggestList.filter(x => x.n[0] === q[0]);
      items = list.sort((a, b) => (b.n.startsWith(q) - a.n.startsWith(q)) || a.n.localeCompare(b.n)).slice(0, 6);
      sel = -1; render();
    };
    input.addEventListener('input', () => compute(false));
    input.addEventListener('keydown', e => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        if (!items.length) return;
        sel = (sel + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length; render();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        const txt = sel >= 0 ? items[sel].d.n : input.value;
        items = []; sel = -1; render();
        if (txt.trim()) onSubmit(txt);
      }
    });
    listEl.addEventListener('pointerdown', e => {
      const el = e.target.closest('div[data-n]');
      if (!el) return;
      e.preventDefault();
      items = []; sel = -1; render();
      onSubmit(el.dataset.n);
    });
    return { clear() { input.value = ''; items = []; sel = -1; render(); }, refresh(fallback) { compute(fallback); } };
  }


  // ---------- outline geometry (world px) ----------
  const clampN = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const ringCache = new Map();
  // a feature's rings as flat [x0, y0, x1, y1, ...] arrays in world px
  function ringsPx(f) {
    let r = ringCache.get(f);
    if (r) return r;
    const g = f.geometry, polys = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
    r = [];
    for (const poly of polys) for (const ring of poly) {
      const a = new Float32Array(ring.length * 2);
      ring.forEach((p, i) => { const q = proj(p); a[i * 2] = q[0]; a[i * 2 + 1] = q[1]; });
      r.push(a);
    }
    ringCache.set(f, r);
    return r;
  }
  // distance from (x, y) to a flat polyline, never more than `best`. Segments that jump across the antimeridian are skipped.
  function segDist(a, x, y, best) {
    for (let i = 2; i < a.length; i += 2) {
      const x0 = a[i - 2], y0 = a[i - 1], x1 = a[i], y1 = a[i + 1];
      if (Math.abs(x1 - x0) > W / 2) continue;
      const ox = wrapDX(x0 - x), ax = ox, ay = y0 - y, bx = ox + (x1 - x0), by = y1 - y;
      if ((ax > best && bx > best) || (ax < -best && bx < -best) || (ay > best && by > best) || (ay < -best && by < -best)) continue;
      const vx = bx - ax, vy = by - ay, l2 = vx * vx + vy * vy;
      const t = l2 ? clampN(-(ax * vx + ay * vy) / l2, 0, 1) : 0;
      const d = Math.hypot(ax + vx * t, ay + vy * t);
      if (d < best) best = d;
    }
    return best;
  }
  // distance from a point to a country's outline, or Infinity when it is further than `cap`
  function edgeDist(f, x, y, cap) {
    const b = f.bounds, cx = (b[0][0] + b[1][0]) / 2, ux = cx + wrapDX(x - cx);
    if (ux < b[0][0] - cap || ux > b[1][0] + cap || y < b[0][1] - cap || y > b[1][1] + cap) return Infinity;
    let best = cap;
    for (const r of ringsPx(f)) best = segDist(r, x, y, best);
    return best >= cap ? Infinity : best;
  }
  // n points spaced evenly along a country's outline
  function outlinePoints(f, n) {
    const rings = ringsPx(f);
    let total = 0;
    for (const a of rings) for (let i = 2; i < a.length; i += 2) { const dx = a[i] - a[i - 2]; if (Math.abs(dx) < W / 2) total += Math.hypot(dx, a[i + 1] - a[i - 1]); }
    const step = total / n, pts = [];
    let next = step / 2, run = 0;
    for (const a of rings) for (let i = 2; i < a.length; i += 2) {
      const dx = a[i] - a[i - 2], dy = a[i + 1] - a[i - 1];
      if (Math.abs(dx) >= W / 2) continue;
      const l = Math.hypot(dx, dy);
      while (next <= run + l) { const t = l ? (next - run) / l : 0; pts.push([a[i - 2] + dx * t, a[i - 1] + dy * t]); next += step; }
      run += l;
    }
    return pts;
  }

  // ---------- All Countries: the clock for each country ----------
  function smallBonus(area) {
    const T = RUN_CONFIG.allTimer;
    if (area >= T.smallAreaMax) return 0;
    const k = clampN((Math.log(T.smallAreaMax) - Math.log(area)) / (Math.log(T.smallAreaMax) - Math.log(T.smallAreaFull)), 0, 1);
    return T.smallBonusMin + (T.smallBonusMax - T.smallBonusMin) * k;
  }
  // seconds for this country: flight time to its nearest edge at normal speed, scaled, plus a bonus for small ones
  function allTimerFor(f) {
    const T = RUN_CONFIG.allTimer;
    const dist = inCountry(f, plane.x, plane.y) ? 0 : edgeDist(f, plane.x, plane.y, 1e9);
    return clampN(dist / BASE_SPEED * T.speedMult + smallBonus(f.area), T.floor, T.cap);
  }
  const allTargets = () => countries.filter(f => f.properties.name && !SKIP.has(f.properties.name) && !DEPENDENCIES.has(f.properties.name));

  // ============================================================
  // Corridor: Sudden Death. Difficulty rating, ramped pool, red buffers, a narrowed gate, and the fairness check.
  // ============================================================
  const CC = RUN_CONFIG.corridor;
  let sdRated = null, sdNext = null;
  const sdBlocked = new Set();            // targets whose gate could not be made flyable

  // difficulty 0..1 from neighbour count, smallness and how enclosed the outline is (share of it that is a land border)
  function ensureRated() {
    if (sdRated) return sdRated;
    const P = CC.pool, w = P.weights, counts = pools.corridor.map(f => f.d.nb.length);
    const nMin = Math.min(...counts), nMax = Math.max(...counts);
    sdRated = pools.corridor.map(f => {
      const nb = f.d.nb.map(d => d.f), pts = outlinePoints(f, P.enclosedSamples);
      const enclosed = pts.length ? pts.filter(([x, y]) => nb.some(g => edgeDist(g, x, y, P.borderEps) < P.borderEps)).length / pts.length : 0;
      const nS = nMax > nMin ? (nb.length - nMin) / (nMax - nMin) : 0;
      const aS = clampN((Math.log(P.areaEasy) - Math.log(f.area)) / (Math.log(P.areaEasy) - Math.log(P.areaHard)), 0, 1);
      return { f, n: nb.length, nS, aS, enclosed, rating: w.neighbours * nS + w.area * aS + w.enclosed * enclosed };
    });
    return sdRated;
  }

  const plen = pl => { let L = 0; for (let i = 1; i < pl.length; i++) L += Math.hypot(pl[i][0] - pl[i - 1][0], pl[i][1] - pl[i - 1][1]); return L; };
  // the part of a polyline between arc lengths s0 and s1
  function psub(pl, s0, s1) {
    const out = []; let run = 0;
    for (let i = 1; i < pl.length; i++) {
      const a = pl[i - 1], b = pl[i], l = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (l > 0 && run + l >= s0 && run <= s1) {
        const t0 = Math.max(0, (s0 - run) / l), t1 = Math.min(1, (s1 - run) / l);
        if (!out.length) out.push([a[0] + (b[0] - a[0]) * t0, a[1] + (b[1] - a[1]) * t0]);
        out.push([a[0] + (b[0] - a[0]) * t1, a[1] + (b[1] - a[1]) * t1]);
      }
      run += l;
    }
    return out;
  }
  // the border line(s) two countries share, as world px polylines
  function borderChains(f, g) {
    const geoms = WORLD.objects.countries.geometries, a = geoms[f.gi], b = geoms[g.gi];
    const m = topojson.mesh(WORLD, WORLD.objects.countries, (x, y) => (x === a && y === b) || (x === b && y === a));
    const out = [];
    for (const line of m.coordinates) {
      let cur = [];
      for (const p of line) {
        const q = proj(p);
        if (cur.length && Math.abs(q[0] - cur[cur.length - 1][0]) > W / 2) { if (cur.length > 1) out.push(cur); cur = []; }
        cur.push(q);
      }
      if (cur.length > 1) out.push(cur);
    }
    return out;
  }
  // neighbours that can serve as the gap: they touch a country that is not itself red
  function gapCandidates(f) {
    const nb = f.d.nb, open = nb.filter(d => d.nb.some(x => x !== f.d && !nb.includes(x)));
    return open.length ? open : [nb.slice().sort((a, b) => b.f.area - a.f.area)[0]];
  }

  // A plan: every neighbour except the gap country is red. The border with the gap country is walled, except for one slice (the gate).
  function sdMakePlan(f, G, chains, frac, step) {
    const buf = Math.max(CC.bufferFloor, CC.buffer * step.buffer), gp = CC.gate;
    const plan = { target: f, gapD: G, gapF: G.f, reds: f.d.nb.filter(d => d !== G).map(d => d.f), buffer: buf, step, walls: [], wallFlat: [], gate: null, noWall: !chains.length };
    if (!chains.length) return plan;
    const cs = chains.slice().sort((a, b) => plen(b) - plen(a));
    const total = cs.reduce((t, c) => t + plen(c), 0), main = cs[0], Lc = plen(main);
    const gateLen = Math.min(Lc, Math.max(2 * buf + gp.minOpen, gp.frac * total * step.gate));
    const s0 = gateLen / 2 + (Lc - gateLen) * frac;                 // centre of the gate along the main shared border
    const addWall = pl => { if (pl.length > 1 && plen(pl) > 0.5) { plan.walls.push(pl); plan.wallFlat.push(Float32Array.from(pl.flat())); } };
    addWall(psub(main, 0, s0 - gateLen / 2)); addWall(psub(main, s0 + gateLen / 2, Lc));
    for (let i = 1; i < cs.length; i++) addWall(cs[i]);
    const c = psub(main, s0, s0)[0], q = psub(main, Math.max(0, s0 - 6), Math.min(Lc, s0 + 6));
    let tx = q[q.length - 1][0] - q[0][0], ty = q[q.length - 1][1] - q[0][1];
    const tl = Math.hypot(tx, ty) || 1; tx /= tl; ty /= tl;
    let n = [-ty, tx];
    if (inCountry(f, c[0] + n[0] * 8, c[1] + n[1] * 8)) n = [ty, -tx];     // the normal points away from the target
    plan.gate = { c, n, len: gateLen, open: gateLen - 2 * buf, whole: gateLen >= Lc - 1e-6 };
    return plan;
  }

  // distance-to-hazard grid around the gate (hazard = red countries and walls), for planning and the fairness simulation
  let fieldCv = null;
  function sdField(plan) {
    const F = CC.fairness, c = F.cell, R = F.window, N = Math.ceil(2 * R / c), g = plan.gate.c, x0 = g[0] - R, y0 = g[1] - R;
    fieldCv = fieldCv || document.createElement('canvas');
    fieldCv.width = fieldCv.height = N;
    const cx = fieldCv.getContext('2d', { willReadFrequently: true });
    const paint = fn => {
      cx.setTransform(1, 0, 0, 1, 0, 0); cx.clearRect(0, 0, N, N);
      cx.setTransform(1 / c, 0, 0, 1 / c, -x0 / c, -y0 / c);
      cx.fillStyle = 'black'; cx.strokeStyle = 'black'; cx.lineCap = 'round'; cx.lineJoin = 'round'; cx.lineWidth = c;
      for (const ox of [-W, 0, W]) { cx.save(); cx.translate(ox, 0); fn(cx); cx.restore(); }
      const img = cx.getImageData(0, 0, N, N).data, out = new Uint8Array(N * N);
      for (let i = 0; i < out.length; i++) out[i] = img[i * 4 + 3] > 40 ? 1 : 0;
      return out;
    };
    const haz = paint(k => {
      for (const r of plan.reds) k.fill(r.path);
      for (const w of plan.walls) { k.beginPath(); w.forEach((p, i) => i ? k.lineTo(p[0], p[1]) : k.moveTo(p[0], p[1])); k.stroke(); }
    });
    const inT = paint(k => k.fill(plan.target.path));
    const d = new Float32Array(N * N), BIG = 1e9, S2 = Math.SQRT2;
    for (let i = 0; i < d.length; i++) d[i] = haz[i] ? 0 : BIG;
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {            // two-pass chamfer distance transform
      const i = y * N + x; let v = d[i];
      if (x > 0) v = Math.min(v, d[i - 1] + 1);
      if (y > 0) { v = Math.min(v, d[i - N] + 1); if (x > 0) v = Math.min(v, d[i - N - 1] + S2); if (x < N - 1) v = Math.min(v, d[i - N + 1] + S2); }
      d[i] = v;
    }
    for (let y = N - 1; y >= 0; y--) for (let x = N - 1; x >= 0; x--) {
      const i = y * N + x; let v = d[i];
      if (x < N - 1) v = Math.min(v, d[i + 1] + 1);
      if (y < N - 1) { v = Math.min(v, d[i + N] + 1); if (x < N - 1) v = Math.min(v, d[i + N + 1] + S2); if (x > 0) v = Math.min(v, d[i + N - 1] + S2); }
      d[i] = v * c;
    }
    const idx = (x, y) => { const ix = Math.floor((x - x0) / c), iy = Math.floor((y - y0) / c); return ix < 0 || iy < 0 || ix >= N || iy >= N ? -1 : iy * N + ix; };
    return { N, c, x0, y0, d, inT, idx, at: (x, y) => { const i = idx(x, y); return i < 0 ? BIG : d[i]; } };
  }

  // can a plane get from open water to the gate while keeping `rc` clear of every red zone, without crossing the target?
  function sdReach(plan, field, rc) {
    const { N, d, inT } = field, thr = plan.buffer + rc, gi = field.idx(plan.gate.c[0], plan.gate.c[1]);
    const seen = new Uint8Array(N * N);
    if (gi < 0 || !(d[gi] >= thr)) return { ok: false, seen, why: 'gate blocked' };
    const q = new Int32Array(N * N); let h = 0, t = 0, ring = false;
    q[t++] = gi; seen[gi] = 1;
    while (h < t) {
      const i = q[h++], ix = i % N, iy = (i / N) | 0;
      if (ix === 0 || iy === 0 || ix === N - 1 || iy === N - 1) ring = true;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = ix + dx, ny = iy + dy;
        if ((!dx && !dy) || nx < 0 || ny < 0 || nx >= N || ny >= N) continue;
        const j = ny * N + nx;
        if (seen[j] || d[j] < thr || inT[j]) continue;
        seen[j] = 1; q[t++] = j;
      }
    }
    return { ok: ring, seen, why: ring ? '' : 'gate sealed' };
  }

  // straight run-ins to the gate that stay clear of red and connect to open water
  function sdLanes(plan, field, seen) {
    const F = CC.fairness, g = plan.gate, thr = plan.buffer + F.clearance, base = Math.atan2(g.n[1], g.n[0]);
    const offs = [0];
    for (let o = F.laneStep; o <= F.laneCone; o += F.laneStep) offs.push(o, -o);
    const lanes = [];
    for (const o of offs) {
      const a = base + o * Math.PI / 180, dx = Math.cos(a), dy = Math.sin(a);
      let ok = true;
      for (let t = F.cell; t <= F.laneLen && ok; t += F.cell) if (field.at(g.c[0] + dx * t, g.c[1] + dy * t) < thr) ok = false;
      const si = field.idx(g.c[0] + dx * F.laneLen, g.c[1] + dy * F.laneLen);
      if (ok && si >= 0 && seen[si]) lanes.push({ dx, dy, off: o });
    }
    return lanes;
  }

  // fly the plane's real motion model (velocity eases toward the command, same constant as update()) down a lane with a sloppy start
  function sdSim(plan, field, lane, frac) {
    const F = CC.fairness, g = plan.gate.c, sp = BASE_SPEED * frac;
    const tx = -lane.dx, ty = -lane.dy, p0 = [g[0] - tx * F.laneLen, g[1] - ty * F.laneLen];
    const he = F.headingError * Math.PI / 180;
    let px = p0[0] - ty * F.aimError, py = p0[1] + tx * F.aimError;
    let vx = (tx * Math.cos(he) - ty * Math.sin(he)) * sp, vy = (tx * Math.sin(he) + ty * Math.cos(he)) * sp;
    const dt = F.stepDt, a = 1 - Math.exp(-3 * dt);
    let minClear = Infinity;
    for (let i = 0; i < F.maxSteps; i++) {
      const along = (px - p0[0]) * tx + (py - p0[1]) * ty;
      if (along >= F.laneLen) return { ok: true, minClear };                     // across the gate line: inside the target
      const aimAt = Math.min(along + F.pursuit * sp, F.laneLen + F.exitDepth);
      let ax = p0[0] + tx * aimAt - px, ay = p0[1] + ty * aimAt - py;
      const m = Math.hypot(ax, ay) || 1; ax /= m; ay /= m;
      vx += (ax * sp - vx) * a; vy += (ay * sp - vy) * a;
      px += vx * dt; py += vy * dt;
      const h = field.at(px, py);
      if (h < minClear) minClear = h;
      if (h < plan.buffer) return { ok: false, minClear };
    }
    return { ok: false, minClear };
  }

  // ok: true (flyable at normal speed), null (only slower), false (not flyable)
  function sdVerify(plan) {
    if (!plan.gate) return { ok: true, legacy: true };
    const F = CC.fairness, rc = F.clearance, field = sdField(plan);
    plan.field = field;
    const reach = sdReach(plan, field, rc);
    if (!reach.ok) return { ok: false, why: reach.why };
    const lanes = sdLanes(plan, field, reach.seen);
    if (!lanes.length) return { ok: false, why: 'no clear approach lane' };
    let slow = null;
    for (const lane of lanes) {
      const r = sdSim(plan, field, lane, F.requiredSpeed);
      if (r.ok) return { ok: true, lane, speed: F.requiredSpeed, minClear: r.minClear };
      if (!slow) for (const s of F.speeds) if (s < F.requiredSpeed && s >= F.fallbackSpeed && sdSim(plan, field, lane, s).ok) { slow = { ok: null, lane, speed: s }; break; }
    }
    return slow || { ok: false, why: 'turning radius too wide for the gap' };
  }

  // a verified plan for this target. Every candidate gap country is tried at the default size before anything is widened,
  // so the least-widened plan wins. null = cannot be made flyable.
  function sdPlanFor(f, rnd = Math.random) {
    const cands = shuffle(gapCandidates(f).slice(), rnd).map(G => ({ G, chains: borderChains(f, G.f), frac: rnd() }));
    let fallback = null;
    for (let k = 0; k < CC.gate.widen.length; k++) {
      for (const c of cands) {
        const plan = sdMakePlan(f, c.G, c.chains, c.frac, CC.gate.widen[k]);
        const v = sdVerify(plan);
        plan.verify = v; plan.widenStep = k;
        if (v.ok === true) return plan;
        if (v.ok === null && !fallback) fallback = plan;
        if (!plan.gate) return plan;                               // no shared border to wall: nothing to widen or verify
      }
    }
    if (fallback && CC.fairness.allowSlowOnly) { console.warn(`[corridor fairness] ${f.label}: only flyable at ${fallback.verify.speed}x speed, kept`); return fallback; }
    console.warn(`[corridor fairness] ${f.label}: ${fallback ? `only flyable at ${fallback.verify.speed}x speed` : 'no flyable gap'}, left out of Sudden Death`);
    return null;
  }

  // round N draws from a window of the rated pool that slides from easy to hard
  function sdPickTarget(roundNo) {
    const P = CC.pool, all = ensureRated().filter(r => !sdBlocked.has(r.f)).sort((a, b) => a.rating - b.rating);
    while (all.length) {
      const n = all.length, t = roundNo <= P.easyRounds ? 0 : clampN((roundNo - P.easyRounds) / Math.max(1, P.rampRounds - P.easyRounds), 0, 1);
      const lo = Math.floor(t * (1 - P.window) * n), hi = Math.max(lo + 1, Math.ceil((t * (1 - P.window) + P.window) * n));
      let cand = all.slice(lo, hi).filter(r => !usedNames.has(r.f.properties.name));
      if (!cand.length) {                                           // window used up: nearest unused country by rating
        const mid = (lo + hi) / 2;
        cand = all.map((r, i) => ({ r, i })).filter(o => !usedNames.has(o.r.f.properties.name)).sort((a, b) => Math.abs(a.i - mid) - Math.abs(b.i - mid)).slice(0, 1).map(o => o.r);
      }
      if (!cand.length) return null;                                // every country used: a perfect run
      const pick = cand[Math.floor(Math.random() * cand.length)], plan = sdPlanFor(pick.f);
      if (plan) return { target: pick.f, plan, rating: pick.rating };
      sdBlocked.add(pick.f);
      all.splice(all.indexOf(pick), 1);
    }
    return null;
  }
  const sdTimerFor = r => Math.max(CC.timer.end, CC.timer.start - CC.timer.perRound * (r - 1));

  // nearest hazard to the plane: { d, f } (f is the red country, or null for a wall). d is Infinity when clear of the glow range.
  function sdHazard(plan, x, y, grow = 0) {
    const cap = plan.buffer + CC.glowMargin + grow;
    let d = Infinity, f = null;
    for (const r of plan.reds) {
      if (inCountry(r, x, y)) return { d: 0, f: r };
      const e = edgeDist(r, x, y, cap);
      if (e < d) { d = e; f = r; }
    }
    for (const w of plan.wallFlat) {
      const e = segDist(w, x, y, cap);
      if (e < d) { d = e; f = null; }
    }
    return { d, f };
  }

  // ---------- rounds ----------
  function pickTarget() {
    const base = pools[mode] || targets;
    const pool = base.filter(f => !usedNames.has(f.properties.name));
    const src = pool.length ? pool : base;
    const forced = window.__PILOT__ && window.__PILOT__.targets && window.__PILOT__.targets.shift();      // video renders name their targets
    if (forced) { const f = base.find(x => x.label === forced || x.properties.name === forced); if (f) return f; }
    for (let i = 0; i < 50; i++) {
      const f = src[Math.floor(Math.random() * src.length)];
      if (!FLY.has(mode) || !inCountry(f, plane.x, plane.y)) return f;
    }
    return src[0];
  }

  function pickFromQueue() {
    for (let i = 0; i < queue.length; i++) {
      if (!inCountry(queue[i], plane.x, plane.y)) return queue.splice(i, 1)[0];
    }
    return queue.shift();
  }

  // HUD for the run modes: progress, personal best, lives as plane icons, hints as a count
  function setRunLeft() {
    const parts = [];
    const bestTxt = bestShort(variant.key);
    if (mode === 'all') parts.push(`<span class="hudstat">Found <span class="num">${found}/${allTotal}</span></span>`);
    else parts.push(`<span class="hudstat">Round <span class="num">${round}</span></span><span class="chip">${score.toLocaleString()} pts</span>`);
    parts.push(`<span class="hudstat dim">${bestTxt ? 'Best <span class="num">' + bestTxt + '</span>' : 'No best yet'}</span>`);
    if (rs.limitedLives) {
      const { cur, max } = rs.lives;
      parts.push(`<span class="lives${cur === 1 ? ' last' : ''}" role="img" aria-label="${cur} of ${max} lives left">` +
        Array.from({ length: max }, (_, i) => ICON('plane', i < cur ? 'fill' : 'gone')).join('') + '</span>');
    }
    if (rs.limitedHints) parts.push(`<span class="hudstat">Hints <span class="num">${rs.hints.cur}</span><span class="sr"> left</span></span>`);
    $('left').innerHTML = parts.join('');
  }

  function setLeft() {
    if (rs && !daily && (mode === 'all' || isSD())) return setRunLeft();     // Corridor Chill keeps the classic HUD
    const rd = daily ? `Round ${daily.idx + 1}/${daily.modes.length}` : `Round ${round}/${roundsFor(mode)}`;
    $('left').innerHTML = mode === 'all'
      ? `<span><span class="num">${found}</span> found · <span class="num">${missed.length}</span> missed · <span class="num">${allTotal}</span> total</span>`
      : `<span>${rd}</span><span class="chip">${score.toLocaleString()} pts</span>`;
  }

  const CRIT_SECS = 5, CRIT_FRAC = 0.35;                 // the clock turns red at 5 s, or the last 35% of a short clock
  function setClock() {
    const el = $('time'), bar = $('tbar'), lim = limitFor(mode);
    $('timeDir').firstElementChild.setAttribute('href', lim ? '#i-down' : '#i-up');      // count-down vs count-up
    if (lim) {
      const left = Math.max(0, lim - roundTime);
      $('timer').textContent = left.toFixed(1);
      el.classList.toggle('crit', left <= Math.min(CRIT_SECS, lim * CRIT_FRAC) && state === 'playing');
      bar.style.transform = `scaleX(${left / lim})`;
    } else {
      $('timer').textContent = roundTime.toFixed(1);
      el.classList.remove('crit');
    }
  }

  function hideUIs() {
    for (const id of ['shapeUI', 'borderUI', 'rankUI']) $(id).classList.add('hidden');
    $('target').hidden = false;
    $('tflag').hidden = true; $('tname').hidden = false;
    $('clues').hidden = true; $('clueNote').textContent = '';
    document.body.classList.remove('hasclues');
    hideChip();
  }

  function startRound() {
    hideUIs();
    roundTime = 0; pathLen = 0; hint = false; hintUsed = false; attempts = 0;
    hiF = null; ringHint = null; wrongFlash.clear(); toastTimer = 0;
    state = 'playing';
    $('target').classList.remove('won', 'lost');
    $('toast').classList.remove('show', 'miss');
    $('tlabel').textContent = MODES[mode].label;
    startPos = { x: plane.x, y: plane.y };

    if (mode === 'all') {
      target = daily ? queue.shift() : pickFromQueue();          // daily: fixed order, no reshuffling around the plane
      roundLimit = allTimerFor(target);
    } else {
      round++;
      if (mode === 'rank') target = null;
      else if (isSD()) { target = sdNext.target; usedNames.add(target.properties.name); roundLimit = sdTimerFor(round); }
      else { target = daily ? daily.seq[daily.idx] : pickTarget(); usedNames.add(target.properties.name); if (mode === 'capital') { placeCorridorStart(roundRand()); roundLimit = allTimerFor(target); } }     // Capital Dash: a fresh open-sea start each round (seeded in the daily run), then the All Countries clock formula
    }

    danger = dangerT = crashFlash = 0; cor = null;
    if (mode === 'classic' || mode === 'all') $('tname').textContent = target.label;
    else if (isCorr(mode)) {
      $('tname').textContent = mode === 'mystery' ? '? ? ?' : target.label;
      if (isSD()) setupCorridorSD(); else setupCorridor();
      if (mode === 'mystery') setupMystery();
    }
    else if (mode === 'capital') $('tname').textContent = target.d.c;
    else if (mode === 'flag') setupFlag();
    else if (mode === 'shape') setupShape();
    else if (mode === 'border') setupBorder();
    else if (mode === 'rank') setupRank();
    setLeft();
    setClock();
    roundIntro();
    if (persists()) saveRun();
  }

  // time ran out (or you gave up): mark it missed and move on  (All Countries)
  function fail(why) {
    state = 'success';
    allLog.push({ name: target.label, ok: false, d: target.d, f: target });
    missed.push(target);
    missedMap.set(target, 0);
    if (rs) rs.loseLife(why);                                    // may end the run; advance() checks
    setLeft(); setClock();
    $('target').classList.add('lost');
    $('toast').classList.add('miss');
    setBig(target.label);
    setPts('');
    $('tsub').textContent = rs && rs.ended ? `${why}. Out of lives.` : rs && rs.limitedLives ? `${why}. ${rs.lives.cur} ${rs.lives.cur === 1 ? 'life' : 'lives'} left.` : why;
    $('toast').classList.add('show');
    nextTimer = 1.8;
    hint = false;
    if (persists()) saveRun();
  }

  // Capital Dash: the clock ran out. A miss: no points, and the country is marked missed.
  function failCapital(why) {
    if (state !== 'playing') return;
    state = 'success';
    results.push({ name: cname(target) + ' (missed)', time: roundTime, pts: 0 });
    missedMap.set(target, 0);
    setLeft(); setClock();
    showResult(false, why, null, `It was ${cname(target)}`);
    nextTimer = 2.6; hint = false;
  }

  // ----- Corridor: target green, its neighbours red (touch = crash), one neighbour left safe as the gap -----
  const landTest = document.createElement('canvas').getContext('2d');
  const onLand = (x, y) => landTest.isPointInPath(landPath, ((x % W) + W) % W, y);

  // The width of the opening a Chill round is flown through, in world px: what a Sudden Death gate would be for this target (see sdMakePlan).
  function chillOpening(f, g) {
    const total = borderChains(f, g).reduce((t, c) => t + plen(c), 0);
    return Math.max(CC.gate.minOpen, CC.gate.frac * total - 2 * CC.chillBuffer);
  }
  // px the red zones are grown by at this moment: 0 unless the plane is sprinting in a Corridor round. Instant on and off, no easing.
  const zoneGrow = () => (sprinting && cor && state === 'playing') ? cor.grow : 0;

  function setupCorridor() {
    const nb = target.d.nb;
    const leadsOut = d => d.nb.some(x => x !== target.d && !nb.includes(x));    // touches a country that stays safe
    const open = nb.filter(leadsOut);
    const pool = open.length ? open : [nb.slice().sort((a, b) => b.f.area - a.f.area)[0]];
    const rnd = roundRand();
    const gap = pool[Math.floor(rnd() * pool.length)];
    const reds = nb.filter(d => d !== gap).map(d => d.f);
    cor = { reds, gap: gap.f, close: 0, near: false, lastNear: -9, grow: CC.sprint.zoneExpand * chillOpening(target, gap.f) };
    completed = new Map([[target, 1]]);
    missedMap = new Map(reds.map(f => [f, 0]));
    placeCorridorStart(rnd);
  }

  // Sudden Death: the plan was built and verified before the round started (see sdPickTarget)
  function setupCorridorSD() {
    const plan = sdNext.plan; sdNext = null;
    cor = { reds: plan.reds, gap: plan.gapF, close: 0, near: false, lastNear: -9, sd: plan, grow: 0 };
    completed = new Map([[target, 1]]);
    missedMap = new Map(plan.reds.map(f => [f, 0]));
    placeCorridorStart(Math.random);
  }

  function placeCorridorStart(rnd) {
    // start over open sea, well clear of any coast, a good flight away from the target
    const tc = target.cen;
    let start = null;
    for (let i = 0; i < 3000 && !start; i++) {
      const near = mode === 'mystery' ? 750 : 600;      // mystery: start far enough that the target isn't on screen
      const ang = rnd() * Math.PI * 2, r = i < 600 ? near + rnd() * 450 : 250 + rnd() * 1200;
      const x = tc[0] + Math.cos(ang) * r, y = tc[1] + Math.sin(ang) * r;
      if (y < 80 || y > H - 80 || onLand(x, y)) continue;
      if ([[30, 0], [-30, 0], [0, 30], [0, -30]].some(([dx, dy]) => onLand(x + dx, y + dy))) continue;
      start = [((x % W) + W) % W, y];
    }
    if (start) {
      plane.x = start[0]; plane.y = start[1];
      plane.vx = plane.vy = 0;
      plane.ang = Math.atan2(wrapDX(tc[0] - plane.x), -(tc[1] - plane.y));
      cam.x = plane.x; cam.y = plane.y;
      trail.length = 0; trailLast = null;
    }
    startPos = { x: plane.x, y: plane.y };
    visH = visHT = 620;
  }

  function checkCorridorSD() {
    if (roundTime >= roundLimit) return endCorridor(false, "Time's up", '');
    const gm = zoneGrow(), hz = sdHazard(cor.sd, plane.x, plane.y, gm), buf = cor.sd.buffer + gm;       // sprinting: the red buffer is thicker
    if (hz.d < buf) return endCorridor(false, hz.f ? 'Crashed into ' + hz.f.label : 'Crashed into the closed border', '', hz.f || cor.gap);
    const near = hz.d < buf + CC.glowMargin;                     // the glow is measured from the edge of the buffer
    if (near && !cor.near && roundTime - cor.lastNear > 0.8) { cor.close++; cor.lastNear = roundTime; }
    cor.near = near; dangerT = near ? 1 : 0;
  }

  function checkCorridor() {
    if (cor.sd) return checkCorridorSD();
    if (roundTime >= limitFor(mode)) return endCorridor(false, "Time's up", '');
    let near = false;
    const gm = zoneGrow();                                                  // sprinting: a margin around each red country is a crash too
    for (const f of cor.reds) {
      if (inCountry(f, plane.x, plane.y) || (gm > 0 && edgeDist(f, plane.x, plane.y, gm) < gm)) return endCorridor(false, 'Crashed into ' + f.label, 'Round over', f);
      if (!near && (inCountry(f, plane.x, plane.y, 16) || (gm > 0 && edgeDist(f, plane.x, plane.y, gm + 16) < gm + 16))) near = true;
    }
    if (near && !cor.near && roundTime - cor.lastNear > 0.8) { cor.close++; cor.lastNear = roundTime; }
    cor.near = near; dangerT = near ? 1 : 0;
  }

  function endCorridor(ok, title, sub, hit) {
    if (state !== 'playing') return;
    state = 'success';
    results.push({ name: target.label + ' (missed)', time: roundTime, pts: 0 });
    if (mode === 'corridor' && cor) runClose += cor.close;
    if (isSD()) rs.loseLife(hit ? 'crash' : 'timeout');          // one life: the run ends here
    setLeft();
    showResult(false, title, null, isSD() ? `Run over. ${rs.progress} ${rs.progress === 1 ? 'round' : 'rounds'} survived.` : (sub || `Never made it into ${target.label}`));
    crashFlash = hit ? 1 : 0.4; dangerT = 0; crashShake = hit && !prefersReduced() ? 0.2 : 0;
    nextTimer = 2.6; hint = false;
    if (mode === 'mystery') revealAllClues();
  }

  // ----- Mystery Corridor: same corridor, but the green country's name is hidden behind timed clues -----
  let clueN = 0;
  const clueSlots = ['cl-flag', 'cl-shape', 'cl-letter'];

  function setupMystery() {
    clueN = 0;
    clueSlots.forEach(id => $(id).classList.remove('on', 'new'));
    $('clues').hidden = false; document.body.classList.add('hasclues');
    new Image().src = flagUrl(target.d, 160);          // warm the cache so the flag clue appears instantly
    $('target').classList.remove('revealed');
    updateClueNote();
  }

  function revealClue(i) {
    const id = clueSlots[i];
    if (i === 0) $('clFlag').src = flagUrl(target.d, 160);
    else if (i === 1) drawShape(target, C.ink, $('clShape'));
    else $('clLetter').textContent = Array.from(target.label)[0].toUpperCase();
    $(id).classList.add('on', 'new');
    setTimeout(() => $(id).classList.remove('new'), 260);
  }

  function nextClue() {
    if (state !== 'playing' || mode !== 'mystery' || clueN >= clueSlots.length) return;
    revealClue(clueN++);
    updateClueNote();
  }

  function updateClueNote() {
    $('clueNote').textContent = clueN >= clueSlots.length ? 'All clues revealed'
      : `Next clue in ${Math.max(0, Math.ceil(CLUE_TIMES[clueN] - roundTime))}s · press H for it now`;
  }

  function revealAllClues() {
    while (clueN < clueSlots.length) revealClue(clueN++);
    $('tname').textContent = target.label;
    $('clueNote').textContent = '';
  }

  function giveUp() {
    if (state !== 'playing') return;
    if (mode === 'all') fail('Gave up');
    else if (mode === 'flag') loseGuess('Gave up');
  }

  // shows a round result: in-panel for the panel modes, as a toast for the rest.
  // kind: 'ok' | 'bad' | 'partial' (partial credit never looks like failure)
  function showResult(ok, title, pts, sub, kind) {
    kind = kind || (ok ? 'ok' : 'bad');
    $('target').classList.toggle('won', kind === 'ok');
    $('target').classList.toggle('lost', kind === 'bad');
    const panel = mode === 'shape' ? $('shapeMsg') : mode === 'rank' ? $('rankMsg') : null;
    if (panel) {
      panel.className = 'qres ' + kind;
      const ic = kind === 'ok' ? ICON('check') : kind === 'bad' ? ICON('cross') : '';
      panel.innerHTML = `<b>${ic}${title}</b>` + (pts != null ? '<span class="gp">+0</span>' : '') + `<small>${sub}</small>`;
      if (pts != null) countUp(panel.querySelector('.gp'), pts, v => '+' + Math.round(v).toLocaleString());
      return;
    }
    $('toast').classList.toggle('miss', kind === 'bad');
    setBig(title);
    setPts(pts != null ? '+' + pts : '');
    $('tsub').textContent = sub;
    $('toast').classList.add('show');
  }

  function succeed() {
    state = 'success';
    noteFound(target);
    completed.set(target, isCorr(mode) ? 1 : 0);
    if (mode === 'mystery') {
      const straight = Math.hypot(wrapDX(plane.x - startPos.x), plane.y - startPos.y);
      const par = straight / BASE_SPEED;
      const speedPts = Math.round(600 * Math.exp(-Math.max(0, roundTime - par) / 14));
      const used = clueN, clueBonus = CLUE_BONUS[used];
      const pts = speedPts + clueBonus;
      score += pts; results.push({ name: `${target.label} (${used} clue${used === 1 ? '' : 's'})`, time: roundTime, pts });
      setLeft(); dangerT = 0;
      revealAllClues();
      showResult(true, target.label, pts, `${roundTime.toFixed(1)}s · speed ${speedPts} · ` +
        (used ? `${used} clue${used === 1 ? '' : 's'} used (${clueBonus})` : `no clues needed (${clueBonus})`));
      nextTimer = 2.8; hint = false;
      return;
    }
    if (mode === 'corridor') {
      const straight = Math.hypot(wrapDX(plane.x - startPos.x), plane.y - startPos.y);
      const par = straight / BASE_SPEED;
      const speedPts = Math.round(600 * Math.exp(-Math.max(0, roundTime - par) / 12));
      const clean = Math.max(0, 400 - 80 * cor.close);
      runClose += cor.close;
      const penalty = hintUsed && !isSD() ? 150 : 0;               // Sudden Death hints cost a hint, not points
      const pts = Math.max(0, speedPts + clean - penalty);
      score += pts; results.push({ name: target.label, time: roundTime, pts });
      if (isSD()) rs.advance();
      setLeft(); dangerT = 0;
      showResult(true, target.label, pts, `${roundTime.toFixed(1)}s · speed ${speedPts} · clean ${clean}` +
        (cor.close ? ` (${cor.close} close call${cor.close > 1 ? 's' : ''})` : ' (no close calls)') + (penalty ? ' · hint −150' : ''));
      nextTimer = 2.6; hint = false;
      return;
    }
    if (mode === 'all') {
      found++;
      if (rs) rs.advance();
      allLog.push({ name: target.label, ok: true, time: roundTime, d: target.d, f: target });
      setLeft();
      $('target').classList.add('won');
      setBig(target.label);
      setPts(''); $('tsub').textContent = roundTime.toFixed(1) + 's';
      $('toast').classList.add('show');
      nextTimer = 0.9;
      hint = false;
      if (persists()) saveRun();
      return;
    }
    const dx = wrapDX(plane.x - startPos.x), dy = plane.y - startPos.y;
    const straight = Math.hypot(dx, dy);
    const eff = pathLen < 1 || straight < 1 ? 1 : Math.min(1, straight / pathLen);
    const par = straight / MAX_PAR_SPEED;
    const speedPts = Math.round(600 * Math.exp(-Math.max(0, roundTime - par) / 18));
    const accPts = Math.round(400 * eff * eff);
    const penalty = hintUsed && mode !== 'capital' ? 150 : 0;               // Capital Dash's region hint is free
    const pts = Math.max(0, speedPts + accPts - penalty);
    score += pts;
    results.push({ name: cname(target), time: roundTime, pts, eff });
    setLeft();
    $('target').classList.add('won');
    setBig(cname(target));
    setPts('+' + pts);
    $('tsub').textContent = `${roundTime.toFixed(1)}s · speed ${speedPts} · precision ${accPts}` + (penalty ? ' · hint −150' : '');
    $('toast').classList.add('show');
    nextTimer = 2.4;
    hint = false;
  }

  // ----- guess-style modes (Flag Finder, Shape Guesser) -----
  function winGuess() {
    state = 'success';
    noteFound(target);
    const t = roundTime, tau = mode === 'flag' ? 14 : 16;
    const speed = Math.round(600 * Math.exp(-t / tau)), acc = [400, 220, 100][Math.min(attempts, 2)];
    const pts = Math.max(0, speed + acc - (hintUsed ? 150 : 0));
    score += pts; results.push({ name: target.label, time: t, pts, tries: attempts });
    completed.set(target, 0);
    setLeft();
    showResult(true, target.label, pts, `${t.toFixed(1)}s · speed ${speed} · accuracy ${acc}` + (hintUsed ? ' · hint −150' : ''));
    if (mode === 'shape') { drawShape(target, C.correctFill); $('shapeIn').blur(); $('tname').textContent = target.label; }
    nextTimer = 2.6; hint = false; ringHint = null;
  }

  function loseGuess(why) {
    state = 'success';
    results.push({ name: target.label + ' (missed)', time: roundTime, pts: 0 });
    missedMap.set(target, 0);
    setLeft();
    showResult(false, 'It was ' + target.label, null, why);
    if (mode === 'flag') camGoal = { x: target.cen[0], y: target.cen[1], t: 1.6 };
    if (mode === 'shape') { drawShape(target, C.wrongFill); $('shapeIn').blur(); $('tname').textContent = target.label; }
    nextTimer = 3; hint = false; ringHint = null;
  }

  // ----- Flag Finder -----
  function setupFlag() {
    const img = $('tflag');
    img.src = flagUrl(target.d, 320);
    img.hidden = false; $('tname').hidden = true;
    camGoal = { x: W / 2, y: H * 0.4, t: 1.6 }; visHT = 800;
  }

  function onMapClick(sx, sy) {
    if (ko && state === 'playing') return koTap(sx, sy);
    if (ls) return lsTap(sx, sy);
    if (state !== 'playing' || mode !== 'flag') return;
    const f = featureAt(sx, sy);
    if (!f) return;
    if (f === target) return winGuess();
    attempts++;
    wrongFlash.set(f, 1);
    if (attempts >= 3) loseGuess('Out of tries');
    else showChip(sx, sy, f.d ? f.d.n : f.label, `${3 - attempts} ${3 - attempts === 1 ? 'try' : 'tries'} left`);
  }

  function makeRing() {
    const rnd = roundRand(), ang = rnd() * Math.PI * 2, off = 60 + rnd() * 120;
    ringHint = { x: target.cen[0] + Math.cos(ang) * off, y: target.cen[1] + Math.sin(ang) * off, r: 260 };
  }

  // ----- Shape Guesser -----
  const shapeCache = new Map();
  function shapeFeature(f) {
    if (shapeCache.has(f)) return shapeCache.get(f);
    let out = f;
    if (f.geometry.type === 'MultiPolygon') {            // keep the main landmass plus nearby big islands
      const polys = f.geometry.coordinates.map(c => ({ type: 'Polygon', coordinates: c }));
      const areas = polys.map(p => d3.geoArea(p));
      const iMax = areas.indexOf(Math.max(...areas));
      const c0 = d3.geoCentroid(polys[iMax]);
      const keep = polys.filter((p, i) => areas[i] >= areas[iMax] * 0.03 && d3.geoDistance(d3.geoCentroid(p), c0) * 180 / Math.PI < 35);
      out = { type: 'Feature', geometry: { type: 'MultiPolygon', coordinates: keep.map(p => p.coordinates) } };
    }
    shapeCache.set(f, out);
    return out;
  }

  function drawShape(f, color, cv = $('shapeCv')) {
    const c = cv.getContext('2d'), pad = Math.round(cv.width * 0.06);
    c.clearRect(0, 0, cv.width, cv.height);
    const sf = shapeFeature(f), cen = d3.geoCentroid(sf);
    const p = d3.geoAzimuthalEqualArea().rotate([-cen[0], -cen[1]]).fitExtent([[pad, pad], [cv.width - pad, cv.height - pad]], sf);
    c.fillStyle = color; c.strokeStyle = rgba('ink', .25); c.lineWidth = 2; c.lineJoin = 'round';
    c.beginPath(); d3.geoPath(p, c)(sf); c.fill(); c.stroke();
  }

  let shapeAC = null;
  function setupShape() {
    $('target').hidden = true; $('shapeWord').textContent = '';
    $('shapeUI').classList.remove('hidden');
    $('shapeMsg').className = 'qres'; $('shapeMsg').innerHTML = '';
    drawShape(target, C.ink);
    shapeAC.clear(); $('shapeIn').disabled = false;
    setTimeout(() => $('shapeIn').focus(), 60);
  }

  function submitShape(text) {
    if (state !== 'playing' || mode !== 'shape') return;
    const d = matchCountry(text);
    shapeAC.clear();
    if (d === target.d) return winGuess();
    attempts++;
    $('shapeIn').classList.remove('shake'); void $('shapeIn').offsetWidth; $('shapeIn').classList.add('shake');
    if (attempts >= 3) return loseGuess('Out of tries');
    $('shapeMsg').className = 'qres bad';
    $('shapeMsg').innerHTML = `<b>${ICON('cross')}${esc(d ? d.n : 'Not on the country list')}</b><small>Not that one · ${3 - attempts} ${3 - attempts === 1 ? 'try' : 'tries'} left</small>`;
  }

  // ----- Border Quiz -----
  let borderAC = null, bFound = new Set(), bStrikes = 0;
  function setupBorder() {
    $('tname').textContent = target.label;
    hiF = target;
    bFound = new Set(); bStrikes = 0;
    $('bChips').innerHTML = ''; $('bMsg').className = 'qline'; $('bMsg').textContent = `${target.d.nb.length} neighbours to find`; $('borderIn').removeAttribute('aria-invalid');
    $('borderUI').classList.remove('hidden');
    borderAC.clear(); $('borderIn').disabled = false;
    // frame the country and its neighbours inside the free area: clear of the HUD at the top and the input dock at the bottom
    const pts = [target.cen, ...target.d.nb.map(d => d.f.cen)];
    const xs = pts.map(p => target.cen[0] + wrapDX(p[0] - target.cen[0])), ys = pts.map(p => p[1]);
    const b = target.bounds;
    if (b[1][0] - b[0][0] < W * 0.4) { xs.push(b[0][0], b[1][0]); ys.push(b[0][1], b[1][1]); }
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
    const bw = Math.max(40, x1 - x0), bh = Math.max(40, y1 - y0);
    const topM = cw < 700 ? 150 : 112, botM = cw < 700 ? 230 : 190, sideM = cw < 700 ? 16 : 32;
    const freeW = Math.max(120, cw - sideM * 2), freeH = Math.max(120, ch - topM - botM);
    const fitScale = Math.min(freeW / bw, freeH / bh) * 0.85;                     // px per world unit that fits it all
    visHT = Math.min(1000, Math.max(220, Math.max(ch, cw * 9 / 16) / fitScale));
    const sNow = Math.max(ch, cw * 9 / 16) / visHT;                                // scale once the zoom settles
    const freeCy = topM + freeH / 2;
    camGoal = { x: (x0 + x1) / 2, y: (y0 + y1) / 2 + (ch / 2 - freeCy) / sNow, t: 2.2 };
    setTimeout(() => $('borderIn').focus(), 60);
  }

  function submitBorder(text) {
    if (state !== 'playing' || mode !== 'border') return;
    const d = matchCountry(text);
    const msg = $('bMsg'), inp = $('borderIn');
    const reset = () => { msg.classList.remove('err'); inp.removeAttribute('aria-invalid'); };
    // not a countable answer: say so under the input, shake, and keep the suggestions open so there is something to pick
    const bad = m => {
      inp.classList.remove('shake'); void inp.offsetWidth; inp.classList.add('shake');
      msg.classList.add('err'); msg.innerHTML = ICON('alert') + esc(m); inp.setAttribute('aria-invalid', 'true');
      borderAC.refresh(true);
    };
    if (!d) return bad("That isn't a country on our list. Pick one of the suggestions.");
    if (d === target.d) return bad("That's the lit country itself. Name one next to it.");
    if (bFound.has(d)) return bad(d.n + ' is already on your list.');
    if (target.d.nb.includes(d)) {
      reset(); borderAC.clear();
      bFound.add(d); completed.set(d.f, 0);
      const chip = document.createElement('span'); chip.className = 'chip found'; chip.innerHTML = ICON('check') + esc(d.n); $('bChips').appendChild(chip);
      msg.textContent = `${d.n} borders ${target.label}. ${bFound.size} of ${target.d.nb.length} found.`;
      if (bFound.size === target.d.nb.length) finishBorder('');
      return;
    }
    if (!d.f) return bad(d.n + " isn't counted in this quiz. Try another.");
    reset(); borderAC.clear();
    bStrikes++; wrongFlash.set(d.f, 1);
    inp.classList.remove('shake'); void inp.offsetWidth; inp.classList.add('shake');
    msg.classList.add('err'); msg.innerHTML = ICON('cross') + esc(`${d.n} doesn't border ${target.label} (−40). Try another.`);
  }

  function finishBorder(why) {
    if (state !== 'playing' || mode !== 'border') return;
    state = 'success';
    const total = target.d.nb.length, fnd = bFound.size, all = fnd === total;
    const base = 700 * fnd / total;
    const speed = all ? 300 * Math.exp(-roundTime / (total * 7)) : 0;
    const pts = Math.max(0, Math.round(base + speed - bStrikes * 40 - (hintUsed ? 150 : 0)));
    score += pts;
    const missing = target.d.nb.filter(d => !bFound.has(d));
    missing.forEach(d => missedMap.set(d.f, 0));
    results.push({ name: `${target.label} (${fnd}/${total})`, time: roundTime, pts });
    setLeft();
    $('borderIn').blur(); $('borderIn').disabled = true;
    showResult(all, all ? `All ${total} neighbours` : `${fnd}/${total} neighbours`, pts,
      (all ? `${roundTime.toFixed(1)}s` : (why ? why + ' · ' : '') + 'Missed: ' + missing.map(d => d.n).join(', ')) +
      (bStrikes ? ` · ${bStrikes} wrong (−${bStrikes * 40})` : '') + (hintUsed ? ' · hint −150' : ''));
    nextTimer = all ? 2.8 : 4.2;
  }

  // ----- Population Rank -----
  let rankFs = [], drag = null;
  function pickRank() {
    const base = pools.rank.filter(f => !usedNames.has(f.properties.name));
    for (let tries = 0; tries < 500; tries++) {
      const s = shuffle(base.slice()).slice(0, 5);
      const ps = s.map(f => f.d.p).sort((a, b) => a - b);
      let ok = true;
      for (let i = 1; i < 5; i++) if (ps[i] / ps[i - 1] < 1.3) { ok = false; break; }
      if (ok) return s;
    }
    return shuffle(base.slice()).slice(0, 5);
  }

  function setupRank() {
    rankFs = daily ? shuffle(daily.seq.slice(), seeded(`${daily.date}:rank:order`)) : pickRank();
    rankFs.forEach(f => usedNames.add(f.properties.name));
    $('tname').textContent = 'Most → Least';
    const list = $('rankList'); list.innerHTML = '';
    for (const f of rankFs) {
      const el = document.createElement('div');
      el.className = 'rcard'; el.dataset.k = f.d.k;
      el.innerHTML = `${ICON('grip', 'grip')}<img src="${flagUrl(f.d, 80)}" alt=""><span class="rn">${esc(f.label)}</span><span class="rp"></span><span class="fb"></span>`;
      list.appendChild(el);
    }
    $('rankMsg').className = 'qres'; $('rankMsg').innerHTML = '';
    $('rankGo').hidden = false; $('rankNext').hidden = true;
    $('rankUI').classList.remove('hidden');
  }

  function moveDrag(y) {
    const { card, grab } = drag, list = card.parentElement;
    const lt = list.getBoundingClientRect().top;
    const sibs = [...list.children].filter(c => c !== card);
    const desired = y - grab, mid = desired + card.offsetHeight / 2;
    let idx = 0;
    sibs.forEach(s => { if (lt + s.offsetTop + s.offsetHeight / 2 < mid) idx++; });
    if (idx !== [...list.children].indexOf(card)) list.insertBefore(card, idx >= sibs.length ? null : sibs[idx]);
    card.style.transform = `translateY(${desired - (lt + card.offsetTop)}px)`;
  }
  function endDrag() {
    if (!drag) return;
    drag.card.style.transform = ''; drag.card.classList.remove('drag'); drag = null;
  }

  function lockRank() {
    if (state !== 'playing' || mode !== 'rank') return;
    state = 'success';
    endDrag();
    const cards = [...$('rankList').children];
    const order = cards.map(c => dByK.get(c.dataset.k).f);
    const truth = rankFs.slice().sort((a, b) => b.d.p - a.d.p);
    let foot = 0, right = 0;
    order.forEach((f, i) => { const t = truth.indexOf(f); foot += Math.abs(i - t); if (i === t) right++; });
    const acc = 1 - foot / 12;
    const accPts = Math.round(700 * acc), spPts = Math.round(300 * acc * Math.exp(-roundTime / 30));
    const pts = accPts + spPts;
    score += pts;
    results.push({ name: `Ranking (${right}/5 in place)`, time: roundTime, pts, ok: right >= 3, right });
    cards.forEach((c, i) => {
      const f = order[i], t = truth.indexOf(f), good = t === i;
      c.classList.add('locked', good ? 'ok' : 'bad');
      c.style.setProperty('--i', i);
      c.querySelector('.rp').textContent = fmtPop(f.d.p);
      c.querySelector('.fb').innerHTML = good ? ICON('check') + '<span class="sr">In the right place</span>'
        : ICON('cross') + ICON(t < i ? 'up' : 'down') + `<span class="sr">Wrong place, should move ${t < i ? 'up' : 'down'}</span>`;
    });
    $('rankGo').hidden = true; $('rankNext').hidden = false;
    setLeft();
    showResult(right === 5, right === 5 ? 'Perfect order' : `${right} of 5 in place`, pts,
      `${roundTime.toFixed(1)}s · accuracy ${accPts} · speed ${spPts}`, right === 5 ? 'ok' : right >= 1 ? 'partial' : 'bad');
    nextTimer = 8;
  }

  function useHint() {
    if (state !== 'playing') return;
    if (mode === 'mystery') nextClue();                     // H = bring the next clue forward
    else if (mode === 'capital') {                          // H = the country's continent and sub-region. Once per capital, free
      if (hintUsed) return coachNote('You already used the hint for this capital.');
      hintUsed = true;
      const d = target.d, parts = [d.ct, d.sr].filter((v, i, a) => v && a.indexOf(v) === i);
      $('clueNote').textContent = 'Hint: ' + (parts.join(' · ') || 'no region on record');
      if (rs && rs.ranked) roundTime += RUN_CONFIG.capital.hintTimePenalty;      // ranked: the hint costs clock, not points
    }
    else if (FLY.has(mode)) {
      if (hint) hint = false;                                   // hide the arrow. Showing it again this round is free
      else {
        if (!hintUsed && rs && !rs.useHint()) return coachNote('No hints left.');
        hintUsed = true; hint = true;
      }
    }
    else if (mode === 'flag') { hint = !hint; if (hint) { hintUsed = true; if (!ringHint) makeRing(); } }
    else if (mode === 'shape' && !hintUsed) {
      hintUsed = true;
      const n = target.label;
      $('shapeWord').textContent = n.replace(/[A-Za-zÀ-ÿ]/g, (c, i) => i === 0 ? c : '_').split('').join(' ');
      $('shapeMsg').className = 'qres'; $('shapeMsg').innerHTML = '<small>Hint used (−150)</small>';
    } else if (mode === 'border' && !hintUsed) {
      const left = target.d.nb.filter(d => !bFound.has(d));
      if (left.length) {
        hintUsed = true;
        const d = left[Math.floor(Math.random() * left.length)];
        $('bMsg').textContent = `Hint: one starts with "${d.n[0]}" and has ${d.n.length} letters (−150)`;
      }
    }
  }

  // a short line under the HUD (hints left, run restored...)
  function coachNote(text) { $('coach').textContent = text; $('coach').classList.add('show'); coachT = 2.5; }

  function advance() {
    if (rs && rs.ended) return finish();
    if (isSD()) {                                               // pick and verify the next target before the round starts
      sdNext = sdPickTarget(round + 1);
      if (!sdNext) { rs.end('cleared'); return finish(); }
    } else if (mode === 'all' ? !queue.length : round >= roundsFor(mode)) return finish();
    startRound();
  }

  // ---------- player data: all of it goes through window.PlayerBackend (see player.js) ----------
  const PB = window.PlayerBackend, ECON = window.ECONOMY_CONFIG, Econ = window.Economy;
  let PL = Econ.blank();                       // latest copy of the player, for synchronous reads. Every write goes through PB.
  let pendingSettle = null, lastSummary = null;
  let runFound = new Set(), runClose = 0;      // country codes found and close calls in this run, for the run summary
  let dRowByName = new Map(), CATALOG = { continents: {}, byCode: new Map() };

  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  const isAllKey = k => k === 'all-ranked' || k === 'all-chill';
  const newRunId = () => (window.crypto && crypto.randomUUID) ? crypto.randomUUID() : 'r-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
  const bestOf = key => PL.bests[key] == null ? null : PL.bests[key];
  // the number shown after "Best" in the HUD, and the label on the home row ('' = no best yet)
  function bestShort(key) {
    const b = bestOf(key);
    if (b == null) return '';
    return key === 'corridor-sd' ? String(b.r) : isAllKey(key) ? String(b.f) : b.toLocaleString();
  }
  // the home list: a mode shows "–" until it has been played once, then its personal best (0 if it was played but never scored)
  const playedOnce = key => (PL.stats.runsByKey[key] || 0) > 0 || bestOf(key) != null;
  // analytics (analytics.js): a no-op until the player accepts the consent banner. runKey is the board the current run counts for.
  // game_started defaults to referral_source 'organic'; a visit from a /geo/ country page overrides it (Analytics.referral). A started game is a 'game' page view.
  const track = (event, props) => {
    if (!window.Analytics) return;
    if (event === 'game_started') { Analytics.pageview('game'); props = Object.assign({ referral_source: 'organic' }, Analytics.referral(), props); }
    Analytics.track(event, props);
  };
  const runKey = () => daily ? 'daily' : variant ? variant.key : mode;
  function zeroBest(key) {
    if (key === 'corridor-sd') return plural(0, 'round', 'rounds');
    if (isAllKey(key)) return `0/${Object.values(CATALOG.continents).reduce((n, l) => n + l.length, 0) || '?'}`;
    return '0 pts';
  }
  function bestLabel(key) {
    const b = bestOf(key);
    if (b == null) return '';
    return key === 'corridor-sd' ? plural(b.r, 'round', 'rounds') : isAllKey(key) ? `${b.f}/${b.total || '?'}` : b.toLocaleString() + ' pts';
  }

  // country code and continent for any playable shape. Kosovo has no id on the map, so it is matched to its data row by name.
  const dataRowOf = f => f.d || dRowByName.get(norm(f.properties.name)) || null;
  const codeOf = f => { const d = dataRowOf(f); return d ? d.k : f.properties.name; };
  const continentOf = f => { const d = dataRowOf(f); return d ? d.ct : null; };
  const noteFound = f => { if (f) runFound.add(codeOf(f)); };
  function buildCatalog() {
    const continents = {}, byCode = new Map();
    for (const f of allTargets()) {
      const c = continentOf(f);
      if (!c) { console.warn('[catalog] no continent for', f.properties.name); continue; }
      (continents[c] || (continents[c] = [])).push(codeOf(f));
      byCode.set(codeOf(f), f);
    }
    return { continents, byCode };
  }

  // ---------- saved run (All Countries, both variants): survives a reload or an accidental close ----------
  const clearSaved = () => { PL.activeRun = null; PB.clearActiveRun().catch(e => console.error(e)); };
  function loadSaved() {
    const sv = PL.activeRun;
    if (!sv || sv.v !== 1 || !RUN_CONFIG.variants[sv.variant] || !Array.isArray(sv.log) || !Array.isArray(sv.queue) || !sv.rs) return null;
    if (Date.now() - sv.savedAt > RUN_CONFIG.resume.hours * 3600e3) { clearSaved(); return null; }
    return sv;
  }
  function saveRun() {
    if (!persists() || (state !== 'playing' && state !== 'success')) return;
    const sv = { v: 1, runId: rs.runId, ticket: runTicket, variant: variant.key, savedAt: Date.now(), phase: state, target: target ? target.properties.name : null, total: allTotal,
      log: allLog.map(e => ({ n: e.f.properties.name, ok: e.ok, t: e.time == null ? null : +e.time.toFixed(2) })),
      queue: queue.map(f => f.properties.name), roundTime, roundLimit, hint, hintUsed, rs: rs.snapshot(),
      plane: { x: plane.x, y: plane.y, ang: plane.ang } };
    PL.activeRun = sv;
    PB.saveActiveRun(sv).catch(e => console.error(e));          // storage blocked: the run just can't be resumed
  }
  const ago = ms => { const m = Math.round(ms / 60000); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago`; };
  function refreshResume() {
    const sv = loadSaved(), bar = $('resumeBar');
    bar.hidden = !sv;
    if (!sv) return;
    const v = RUN_CONFIG.variants[sv.variant], n = sv.log.filter(e => e.ok).length, lv = sv.rs.lives;
    $('resumeTitle').textContent = `${v.name}, ${v.tag}: run in progress`;
    $('resumeInfo').textContent = `${n} found${lv != null ? ', ' + plural(lv, 'life', 'lives') + ' left' : ''}, ${fmtTime(sv.rs.elapsed)} played. Saved ${ago(Date.now() - sv.savedAt)}.`;
  }

  // ---------- run summary and payout ----------
  // The summary is the only thing sent to the player backend when a run ends. Payouts are computed from it there.
  function dailyRows() {
    return results.map((r, i) => ({ name: r.name.replace(/\s*\(missed\)$/, ''), mode: daily.modes[i], pts: r.pts, ok: okOf(r), time: r.time }));
  }
  function buildSummary(reason) {
    const isDaily = !!daily, isAll = mode === 'all' && !isDaily;
    return {
      runId: rs.runId, ts: Date.now(), day: localDate(),
      mode: isDaily ? 'daily' : mode, variant: isDaily || !variant ? null : variant.key, endReason: reason,
      time: +rs.elapsed.toFixed(2), score, found: isAll ? found : 0, total: isAll ? allTotal : 0,
      cleared: isSD() ? rs.progress : results.filter(okOf).length, closeCalls: runClose,
      foundCodes: [...runFound],
      rounds: results.map(r => ({ ok: okOf(r), pts: r.pts, time: +r.time.toFixed(2), tries: r.tries == null ? null : r.tries, right: r.right == null ? null : r.right })),
      rows: isDaily ? dailyRows() : [],
      ticket: runTicket,                                    // signed at run start. Signed-in players only: the server pays nothing without it
    };
  }
  function settleRun(run, reason) {
    if (run !== rs || run.settled) return;
    run.settled = true;
    const summary = lastSummary = buildSummary(reason);
    // the saved run is written by the game, so the settle response must not overwrite its copy
    pendingSettle = PB.settleRun(summary).then(res => { PL = { ...res.player, activeRun: PL.activeRun }; refreshBars(); return res; }, err => { console.error(err); return { error: err }; });
  }

  const PLAIN_RUN = { lives: null, hints: null, ranked: false };         // modes without variants still get a RunState, with no limits
  function makeRs(v) {
    const r = new RunState(v || PLAIN_RUN)
      .on('onLifeLost', () => { const el = $('left'); el.classList.add('hit'); setTimeout(() => el.classList.remove('hit'), 400); })
      .on('onHintUsed', () => setLeft())
      .on('onRunEnd', (run, reason) => settleRun(run, reason));        // every run end pays out, good or bad
    r.runId = newRunId();
    return r;
  }

  // a saved run is checked against the subscriber rules again, without using a play. It keeps the ticket it was started with.
  function resumeRun(sv) {
    if (!targets.length || startingRun) return;
    startingRun = true;
    PB.startRun({ mode: 'all', variant: sv.variant, daily: false, runId: sv.runId, resume: true })
      .then(g => { startingRun = false; if (!g.ok) return showPaywall(g.reason, g, sv.variant); resumeRunNow(sv); })
      .catch(e => { startingRun = false; console.error(e); setMapStatus("Couldn't resume the run. Check your connection and try again.", true); });
  }
  function resumeRunNow(sv) {
    if (!targets.length) return;
    runTicket = sv.ticket || null;
    const v = RUN_CONFIG.variants[sv.variant], byName = new Map(countries.map(f => [f.properties.name, f]));
    daily = null; variant = v; mode = 'all'; rs = makeRs(v); rs.restore(sv.rs);
    rs.runId = sv.runId || rs.runId; runFound = new Set(); runClose = 0; pendingSettle = null;
    queue = sv.queue.map(n => byName.get(n)).filter(Boolean);
    allLog = []; found = 0; missed = []; completed = new Map(); missedMap = new Map();
    for (const e of sv.log) {
      const f = byName.get(e.n); if (!f) continue;
      allLog.push({ name: f.label, ok: e.ok, time: e.t, d: f.d, f });
      if (e.ok) { found++; completed.set(f, 1); noteFound(f); } else { missed.push(f); missedMap.set(f, 1); }
    }
    allTotal = sv.total || allTargets().length;
    round = 0; score = 0; results = []; shareData = null; usedNames = new Set(); camGoal = null; wrongFlash.clear(); saveT = 0;
    plane.x = sv.plane.x; plane.y = sv.plane.y; plane.ang = sv.plane.ang || 0; plane.vx = plane.vy = 0;
    cam.x = plane.x; cam.y = plane.y; trail.length = 0; trailLast = null;
    applyMode();
    $('menu').classList.add('hidden'); $('end').classList.add('hidden');
    setHud(true); hideUIs();
    $('toast').classList.remove('show', 'miss'); $('target').classList.remove('won', 'lost');
    $('tlabel').textContent = MODES.all.label;
    startPos = { x: plane.x, y: plane.y }; pathLen = 0; attempts = 0; hiF = null; ringHint = null; danger = dangerT = crashFlash = 0; cor = null;
    const cur = sv.target && byName.get(sv.target);
    if (rs.ended || sv.phase === 'success' || !cur) {            // the last country was already settled: go straight to the next
      state = 'success'; nextTimer = 0; target = cur || null; roundTime = 0;
      setLeft(); setClock();
      return;
    }
    target = cur; state = 'playing'; roundTime = sv.roundTime || 0; roundLimit = sv.roundLimit; hint = !!sv.hint; hintUsed = !!sv.hintUsed;
    $('tname').textContent = target.label;
    setLeft(); setClock();
    coachNote('Run restored. The clock is running.');
  }

  function endRunNow() {                                         // "End run here" from the pause menu
    if (!rs || rs.ended) return;
    rs.end('quit');
    finish();
  }

  function finishAll() {
    clearSaved();
    const time = rs.elapsed, reason = rs.endReason;
    $('etitle').textContent = reason === 'lives' ? 'Out of lives' : reason === 'quit' ? 'Run ended' : MODES.all.title;
    countUp($('fscore'), found, v => `${Math.round(v)}/${allTotal}`);
    $('endRule').textContent = variant.ranked ? 'Ranked on countries found, then total time.' : 'Chill run. It has its own board, ranked on countries found, then total time.';
    const unreached = allTotal - found - missed.length;
    const rows = [['Found', `${found}/${allTotal}`], ['Missed', missed.length]];
    if (unreached > 0) rows.push(['Not reached', unreached]);
    rows.push(['Total time', fmtTime(time)]);
    if (rs.limitedLives) rows.push(['Lives left', `${rs.lives.cur}/${rs.lives.max}`]);
    rows.push(['Hints used', rs.limitedHints ? `${rs.hintsUsed}/${rs.hints.max}` : String(rs.hintsUsed)]);
    const names = ok => allLog.filter(e => e.ok === ok).map(e => esc(e.name)).join(', ') || 'None';
    $('frows').innerHTML = statListHtml(rows) +
      `<div class="splitlist"><div><h3>Found (${found})</h3><p>${names(true)}</p></div><div><h3>Missed (${missed.length})</h3><p>${names(false)}</p></div></div>`;
    drawEndMap();
  }

  function finishSD() {
    const rounds = rs.progress;
    $('etitle').textContent = rs.endReason === 'cleared' ? 'Board cleared' : 'Run over';
    countUp($('fscore'), rounds, v => String(Math.round(v)));
    $('endRule').textContent = `${rounds === 1 ? 'round' : 'rounds'} survived, ${score.toLocaleString()} pts. Ranked on rounds survived, then score.`;
    $('frows').innerHTML = runListHtml(results);
  }

  // end screen map: found countries filled, missed ones marked in muted grey with a cross
  function drawEndMap() {
    const cv = $('endMap'), c = cv.getContext('2d'), k = cv.width / W;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.fillStyle = C.ocean; c.fillRect(0, 0, cv.width, cv.height);
    c.scale(k, k);
    c.fillStyle = C.land; c.fill(landPath);
    c.strokeStyle = rgba('ink', .25); c.lineWidth = 0.6 / k; c.stroke(bordersPath);
    c.lineJoin = 'round';
    for (const e of allLog) {
      const f = e.f; if (!f) continue;
      c.globalAlpha = e.ok ? 1 : 0.6; c.fillStyle = e.ok ? C.correctFill : C.ink3;
      c.fill(f.path); c.strokeStyle = C.ink; c.lineWidth = 0.8 / k; c.stroke(f.path);
      if (f.area < 1e-4) { c.beginPath(); c.arc(f.cen[0], f.cen[1], 3 / k, 0, 7); c.fill(); c.stroke(); }
      if (!e.ok) { const r = 3.5 / k; c.globalAlpha = 1; c.lineWidth = 1.4 / k; c.strokeStyle = C.ink; c.beginPath(); c.moveTo(f.cen[0] - r, f.cen[1] - r); c.lineTo(f.cen[0] + r, f.cen[1] + r); c.moveTo(f.cen[0] + r, f.cen[1] - r); c.lineTo(f.cen[0] - r, f.cen[1] + r); c.stroke(); }
    }
    c.globalAlpha = 1;
    $('endMap').hidden = false; $('endLegend').hidden = false;
  }

  function finish() {
    if (daily && daily.idx < daily.modes.length - 1) { daily.idx++; return startDailyStep(); }   // daily run: on to the next round's mode
    state = 'done';
    hideUIs();
    $('toast').classList.remove('show');
    $('coach').classList.remove('show'); showHelp(false);
    $('again').hidden = !!daily; $('toDaily').hidden = !daily; $('nextUp').hidden = true;
    $('again').classList.toggle('primary', !daily); $('shareBtn').classList.toggle('primary', !!daily);
    $('shareLabel').textContent = daily ? 'Share result' : 'Share';
    $('endMap').hidden = true; $('endLegend').hidden = true; $('endRule').textContent = '';
    $('pbMark').hidden = true; $('endBest').textContent = '';
    if (daily) { finishDaily(); return; }
    if (!rs.ended) rs.end('complete');                            // settles the run: payout, bests, trophies
    rs.pause();
    $('etitle').textContent = MODES[mode].title;
    $('ekick').textContent = variant ? `${variant.name} · ${variant.tag}` : MODE_NAMES[mode];
    if (mode === 'all') finishAll();
    else if (isSD()) finishSD();
    else {
      countUp($('fscore'), score);
      $('frows').innerHTML = runListHtml(results);
    }
    $('end').classList.remove('hidden');
    setHud(false);
    buildShare(false);
    prepareSubmit();
    showRewards();
  }

  // ---------- rewards on the end screen: coins, xp, level, streak, trophies, personal best ----------
  let rewardSeq = 0;
  const sleep = ms => new Promise(r => setTimeout(r, prefersReduced() ? 0 : ms));
  // short count-up: six steps of 40 ms (240 ms). Timers, not animation frames, so it also runs in a background tab.
  function tween(el, to, fmt) {
    return new Promise(res => {
      if (prefersReduced() || !(to > 0)) { el.textContent = fmt(to); return res(); }
      let i = 0;
      const t = setInterval(() => { i++; el.textContent = fmt(Math.round(to * i / 6)); if (i >= 6) { clearInterval(t); res(); } }, 40);
    });
  }

  function bestLine(res) {
    const s = lastSummary, key = res.key, prev = res.prevBest, nb = res.newBest;
    if (!s || key === 'daily') return '';
    if (isAllKey(key)) {
      if (nb) return prev ? `New best: ${s.found}/${s.total} in ${fmtTime(s.time)}. Previous best: ${prev.f} in ${fmtTime(prev.t)}.` : `First best: ${s.found}/${s.total} in ${fmtTime(s.time)}.`;
      if (!prev) return 'Find at least one country to set a best.';
      return `Your best: ${prev.f}/${prev.total || s.total} in ${fmtTime(prev.t)}. ` + (s.found === prev.f ? `Same count, ${(s.time - prev.t).toFixed(1)}s slower.` : `This run was ${prev.f - s.found} short.`);
    }
    if (key === 'corridor-sd') {
      if (nb) return prev ? `New best: ${plural(s.cleared, 'round', 'rounds')}, ${s.score.toLocaleString()} pts. Previous best: ${plural(prev.r, 'round', 'rounds')}, ${prev.p.toLocaleString()} pts.` : `First best: ${plural(s.cleared, 'round', 'rounds')}, ${s.score.toLocaleString()} pts.`;
      return prev ? `Your best: ${plural(prev.r, 'round', 'rounds')}, ${prev.p.toLocaleString()} pts.` : 'Clear at least one round to set a best.';
    }
    const b = res.best;
    return b == null ? 'Score at least 1 point to set a best.' : `${nb ? 'New best: ' : 'Your best: '}${b.toLocaleString()} pts`;
  }

  function showRewards() {
    const box = $('rewards'), p = pendingSettle;
    if (!p) { box.hidden = true; return; }
    box.hidden = false;
    box.innerHTML = '<p class="rew-note">Filing the flight report...</p>';
    p.then(res => renderRewards(res, p));
  }

  async function renderRewards(res, p) {
    if (p !== pendingSettle) return;
    const seq = ++rewardSeq, box = $('rewards');
    if (res.error) {
      const online = PB.kind === 'remote', code = res.error && res.error.code;
      box.innerHTML = `<p class="rew-note">${online ? (code === 'offline' ? "You're offline, so this run couldn't be saved to your account." : "This run couldn't be saved to your account, so it paid nothing.") : "Rewards couldn't be saved on this device. Your run still counts."}</p>`;
      return;
    }
    $('pbMark').hidden = !res.newBest;
    $('endBest').textContent = bestLine(res);
    if (shareData) shareData.isBest = !!res.newBest;
    if (res.alreadyPlayed) { box.innerHTML = `<p class="rew-note">Today's run is already on the books. No second payout.</p>`; return; }
    const pay = res.payout, lv = res.level, frac = x => x.need ? x.into / x.need : 0;
    const lines = pay.tooShort ? `<li><span>Run too short to pay out.</span><span></span></li>`
      : pay.lines.map(l => `<li><span>${esc(l.label)}${l.note ? ' ' + esc(l.note) : ''}</span><span class="num">${l.coins < 0 ? '' : '+'}${l.coins} coins${l.xp ? ', +' + l.xp + ' xp' : ''}</span></li>`).join('');
    const capNote = pay.capped ? 'Chill coin cap reached for today. Ranked runs have no cap.'
      : pay.cls === 'chill' && pay.capRoom != null ? `Chill coins left today: ${pay.capRoom}.` : '';
    box.innerHTML = `
      <div class="rew-head">
        <div><div class="eyebrow">Coins</div><div class="rew-big">${ICON('coin')}<span id="rewCoins">+0</span></div></div>
        <div><div class="eyebrow">XP</div><div class="rew-big"><span id="rewXp">+0</span></div></div>
      </div>
      <div class="rew-level"><span id="rewLv">Level ${lv.before.level}</span><span class="xpbar big" aria-hidden="true"><i id="rewBar" class="snap"></i></span><span class="muted" id="rewXpText"></span></div>
      <ul class="rew-lines">${lines}</ul>
      ${capNote ? `<p class="rew-note">${capNote}</p>` : ''}
      <div id="rewPops"></div>`;
    const bar = $('rewBar'), setBar = (f, snap) => { bar.classList.toggle('snap', !!snap); bar.style.transform = `scaleX(${clampN(f, 0, 1)})`; };
    setBar(frac(lv.before), true);
    $('rewXpText').textContent = `${lv.before.into}/${lv.before.need} xp`;
    await tween($('rewCoins'), pay.coins, v => '+' + v.toLocaleString()); if (seq !== rewardSeq) return;
    await tween($('rewXp'), pay.xp, v => '+' + v.toLocaleString()); if (seq !== rewardSeq) return;
    const up = lv.after.level > lv.before.level;
    if (up) { setBar(1); await sleep(240); if (seq !== rewardSeq) return; setBar(0, true); $('rewLv').textContent = 'Level ' + lv.after.level; await sleep(30); if (seq !== rewardSeq) return; }
    setBar(frac(lv.after));
    $('rewLv').textContent = 'Level ' + lv.after.level;
    $('rewXpText').textContent = `${lv.after.into}/${lv.after.need} xp`;
    const pops = $('rewPops'), pop = (cls, icon, title, sub) => { pops.insertAdjacentHTML('beforeend', `<div class="rew-pop ${cls}">${ICON(icon, icon === 'star' ? 'fill' : '')}<span>${esc(title)}${sub ? `<small>${esc(sub)}</small>` : ''}</span></div>`); return sleep(120); };
    if (up) await pop('up', 'star', `Level up. Pilot level ${lv.after.level}.`, '');
    for (const r of res.streakRewards) await pop('', 'flame', `${r.days}-day streak: +${r.coins} coins`, 'Claimed.');
    for (const t of res.trophies) { await pop('', 'trophy', `Trophy: ${t.name}`, `${ECON.tiers[t.tier - 1]}. ${t.desc}`); if (seq !== rewardSeq) return; }
  }

  let miniKind = null;                                  // 'fly' or 'flag' while the minimap toggle is showing for that HUD
  function setHud(on) {
    $('hud').hidden = !on;
    const fly = on && FLY.has(mode), flag = on && mode === 'flag';
    document.body.classList.toggle('flying', fly);
    document.body.classList.toggle('hudon', on);
    document.body.classList.toggle('hudflag', flag);
    document.body.classList.toggle('hudall', on && mode === 'all');
    $('mini').hidden = !(fly || flag);
    document.body.classList.toggle('mini-toggle', fly || flag);          // the minimap folds away: Flag Finder always starts folded (it covers the map you click), flight starts folded on touch screens (it covers the thumbstick)
    const kind = flag ? 'flag' : fly ? 'fly' : null;
    if (kind !== miniKind) {                                             // a new kind of HUD picks its default; the next flight round keeps what the player chose
      miniKind = kind;
      const fold = flag || (fly && COARSE());
      document.body.classList.toggle('mini-collapsed', fold);
      $('miniToggle').textContent = fold ? 'Show minimap' : 'Hide minimap'; $('miniToggle').setAttribute('aria-pressed', String(!fold));
    }
    if (!on) { $('help').classList.remove('show'); $('coach').classList.remove('show'); hideChip(); if (boostLatched) setBoostLatch(false); }
    else syncHudBottom();
  }
  // the coach line sits just under the HUD, whatever height the HUD has (clues, flags and narrow screens make it taller)
  function syncHudBottom() {
    const r = $('hud').getBoundingClientRect();
    if (r.height > 0) document.documentElement.style.setProperty('--hudb', Math.round(r.bottom + 8) + 'px');
  }
  if (window.ResizeObserver) new ResizeObserver(syncHudBottom).observe($('hud'));

  function applyMode() {
    document.body.classList.toggle('limited', perRoundClock(mode) || !!LIMITS[mode]);
    document.body.classList.toggle('freecam', FREECAM.has(mode));
    $('help').innerHTML = (variant && !daily && HELP[variant.key]) || HELP[mode] || (FLY.has(mode) ? HELP.fly : '');
    if (FLY.has(mode)) visHT = Math.min(visHT, 700);
  }

  // the variant a new run of mode m will play (the daily has none). Left out, the previous variant of the same mode is repeated.
  const variantFor = (m, vk, dailyRun) => {
    if (dailyRun) return null;
    const v = RUN_CONFIG.variants[vk || (variant && variant.mode === m ? variant.key : m === 'all' ? 'all-ranked' : m === 'corridor' ? 'corridor-chill' : '')] || null;
    return v && v.mode === m ? v : null;
  };

  // A run only starts once PlayerBackend.startRun says yes. That is where the free tier is applied (5 plays a day, subscriber-only modes),
  // and where a signed-in player gets the signed ticket the server needs to pay the run. Never mid-run: a run in progress is never blocked.
  let runTicket = null, startingRun = false;
  function newGame(m = mode, dailyDate = null, vk) {
    if (!targets.length || startingRun) return;
    const dailyRun = !!dailyDate, v = variantFor(m, vk, dailyRun), runId = newRunId();
    startingRun = true;
    PB.startRun({ mode: dailyRun ? 'daily' : m, variant: v ? v.key : null, daily: dailyRun, runId })
      .then(g => {
        startingRun = false;
        if (!g.ok) return showPaywall(g.reason, g, dailyRun ? 'daily' : (v ? v.key : m));
        startRunNow(m, dailyDate, vk, runId, g.ticket);
        refreshUsage();
      })
      .catch(e => { startingRun = false; console.error(e); setMapStatus("Couldn't start a run. Check your connection and try again.", true); });
  }

  // vk: which variant of All Countries or Corridor to play. Left out, the previous variant of the same mode is repeated.
  function startRunNow(m = mode, dailyDate = null, vk, runId, ticket) {
    if (!targets.length) return;
    if ((!FLY.has(m) || dailyDate) && !DATA.length) { console.error('data.js (COUNTRY_DATA) is missing'); setMapStatus("This mode couldn't load its country data. Reload the page to try again.", true); return; }
    if (dailyDate) { const modes = dailyModesFor(dailyDate); daily = { date: dailyDate, seq: dailySet(dailyDate), modes, idx: 0 }; m = modes[0]; }
    else daily = null;
    mode = m;
    // the daily run always plays the plain modes, with no lives or run state
    variant = daily ? null : RUN_CONFIG.variants[vk || (variant && variant.mode === m ? variant.key : m === 'all' ? 'all-ranked' : m === 'corridor' ? 'corridor-chill' : '')] || null;
    if (variant && variant.mode !== mode) variant = null;
    rs = makeRs(variant);                              // plain modes get a RunState with no limits, so every run ends the same way
    if (runId) rs.runId = runId;                       // the id the server signed the ticket for
    runTicket = ticket || null;
    runFound = new Set(); runClose = 0; pendingSettle = null;
    round = 0; score = 0; found = 0; missed = []; results = []; allLog = []; shareData = null; usedNames = new Set(); saveT = 0; sdNext = null;
    completed = new Map(); missedMap = new Map(); camGoal = null;
    if (mode === 'all') {
      queue = shuffle(allTargets());
      allTotal = queue.length;
    }
    if (isSD()) {
      sdNext = sdPickTarget(1);
      if (!sdNext) { variant = rs = null; setMapStatus("Sudden Death couldn't build a round. Reload the page to try again.", true); return; }
    }
    if (!FLY.has(mode)) { plane.vx = plane.vy = 0; }
    if (daily && FLY.has(mode)) {                      // same starting point (open Atlantic) for every player
      plane.x = 1450; plane.y = 750; plane.vx = plane.vy = 0; plane.ang = 0;
      cam.x = plane.x; cam.y = plane.y; trail.length = 0; trailLast = null;
    }
    const key = runKey();
    track('game_started', { mode: key });
    if (playedOnce(key)) track('mode_returned_to', { mode: key });      // PL does not count this run until it settles, so this is a mode played before
    applyMode();
    $('menu').classList.add('hidden'); $('end').classList.add('hidden');
    if (daily && (mode === 'lostsignal' || mode === 'knockout' || mode === 'shapematch')) return startDailyStep();     // the run opens on one of their screens
    setHud(true);
    startRound();
  }

  // Lost Signal, Country Knockout and Shape Match inside the daily run: their own screens play one round, then hand the result back here.
  // They score nothing and spend nothing of their own (no stats, no free-daily limit): the run pays them as a normal round.
  let dailyT0 = 0;
  function dailyExtraDone(name, frac, ok) {
    const pts = Math.round(RUN_CONFIG.dailyExtra.pts * frac);
    score += pts; results.push({ name, time: (performance.now() - dailyT0) / 1000, pts, ok });
    koReset(); lsReset(); smReset();
    finish();
  }
  // daily run: the next round plays a different mode, score and results carry over
  function startDailyStep() {
    mode = daily.modes[daily.idx];
    koReset(); lsReset(); smReset();
    round = 0; completed = new Map(); missedMap = new Map(); camGoal = null; wrongFlash.clear();
    if (mode === 'shapematch') { dailyT0 = performance.now(); document.body.classList.remove('limited'); $('help').innerHTML = ''; setHud(false); return smBegin('shapematch-daily', true); }
    if (mode === 'lostsignal' || mode === 'knockout') { dailyT0 = performance.now(); document.body.classList.remove('limited'); $('help').innerHTML = ''; setHud(false); return mode === 'knockout' ? koBegin(Econ.knockoutContinent(daily.date), 'standard', 'knockout-daily', true) : lsBegin('lostsignal-daily', 'daily', 'standard', '', true); }
    if (FLY.has(mode)) { plane.x = 1450; plane.y = 750; plane.vx = plane.vy = 0; plane.ang = 0; cam.x = plane.x; cam.y = plane.y; trail.length = 0; trailLast = null; }
    else plane.vx = plane.vy = 0;
    applyMode();
    setHud(true);
    startRound();
  }

  function showMenu() {
    koReset(); lsReset(); smReset();
    state = 'menu'; daily = null;
    hideUIs(); endDrag();
    document.body.classList.remove('freecam', 'limited');
    completed = new Map(); missedMap = new Map(); wrongFlash.clear(); hiF = null; ringHint = null; camGoal = null;
    trail.length = 0; trailLast = null;
    $('toast').classList.remove('show', 'miss');
    $('end').classList.add('hidden');
    setHud(false);
    rs = null;
    refreshBars();
    for (const r of MENU_ROWS) {
      const el = $('best-' + r.id), played = playedOnce(r.id);
      if (played) el.textContent = bestLabel(r.id) || zeroBest(r.id);
      else el.innerHTML = '<span aria-hidden="true">–</span><span class="sr">No personal best yet</span>';      // one placeholder for every row not played yet
      el.classList.toggle('none', !played);
    }
    describeVariants();
    refreshResume();
    refreshStreak();
    refreshFirstVisit();
    refreshLocks();
    $('menu').classList.remove('hidden');
    if (window.Analytics) Analytics.pageview('landing');
  }

  // home rows: every mode, with All Countries and Corridor split into their variants
  const MENU_ROWS = [...Object.keys(MODES).filter(m => m !== 'all' && m !== 'corridor').map(m => ({ id: m, mode: m })),
    ...VKEYS.map(k => ({ id: k, mode: RUN_CONFIG.variants[k].mode, vk: k }))];
  // descriptions are built from RUN_CONFIG so they never drift from the numbers in play
  function describeVariants() {
    const V = RUN_CONFIG.variants, T = CC.timer, sprintPct = Math.round(CC.sprint.zoneExpand * 100);
    $('md-all-ranked').textContent = `Every country, random order. The clock for each depends on how far away it is. ${plural(V['all-ranked'].lives, 'life', 'lives')}, ${plural(V['all-ranked'].hints, 'hint', 'hints')}. Ranked on countries found, then time.`;
    $('md-all-chill').textContent = 'The same flight with no lives and unlimited hints. Nothing ends the run early. Has its own board.';
    $('md-corridor-sd').textContent = `One crash ends the run. Endless rounds that get harder, a clock that shrinks from ${T.start} to ${T.end} seconds, ${plural(V['corridor-sd'].hints, 'hint', 'hints')}. Hold Shift to sprint. Ranked on rounds survived, then score.`;
    $('md-corridor-chill').textContent = `Reach the green country. Its neighbours are red: touch one and you crash. Find the safe gap. Hold Shift to sprint: the red zones grow ${sprintPct}% on each side while you do. ${MODES.corridor.rounds} rounds, ${LIMITS.corridor} seconds each.`;
    for (const id of ['all-chill', 'corridor-sd', 'mystery']) { const b = $('m-' + id), d = $('md-' + id); if (b && d) b.title = d.textContent; }   // chips show their description as a tooltip
  }

  // a saved All Countries run is offered before it can be replaced
  function startVariant(vk) {
    const v = RUN_CONFIG.variants[vk], sv = v.persist ? loadSaved() : null;
    if (!sv) return newGame(v.mode, null, vk);
    const sd = RUN_CONFIG.variants[sv.variant];
    ask('A run is in progress', `${sd.name}, ${sd.tag}: ${sv.log.filter(e => e.ok).length} found. Starting a new run replaces it.`, [
      { label: 'Resume run', primary: true, fn: () => resumeRun(sv) },
      { label: 'Start a new run', fn: () => newGame(v.mode, null, vk) },
      { label: 'Cancel', text: true }]);
  }
  function ask(title, text, buttons) {
    $('askTitle').textContent = title; $('askText').textContent = text;
    const host = $('askBtns'); host.innerHTML = '';
    for (const b of buttons) {
      const el = document.createElement('button'); el.type = 'button'; el.textContent = b.label;
      if (b.primary) el.className = 'primary'; else if (b.text) el.className = 'text';
      el.onclick = () => { closeAsk(); if (b.fn) b.fn(); };
      host.appendChild(el);
    }
    $('ask').classList.remove('hidden'); if (host.firstChild) host.firstChild.focus();
  }
  const closeAsk = () => $('ask').classList.add('hidden');
  const askIsOpen = () => !$('ask').classList.contains('hidden');
  for (const r of MENU_ROWS) $('m-' + r.id).onclick = () => r.vk ? startVariant(r.vk) : newGame(r.mode);
  // Practice grid density: roomy cards or compact tiles (remembered on this device)
  (() => {
    const sec = $('practiceSec'), btns = [...document.querySelectorAll('.viewseg button')];
    const set = v => {
      if (!btns.some(b => b.dataset.view === v)) v = 'roomy';
      sec.classList.toggle('compact', v !== 'roomy'); sec.classList.toggle('flat', v === 'flat');       // flat = one grid, no headers
      for (const b of btns) b.setAttribute('aria-pressed', b.dataset.view === v);
      try { localStorage.setItem('practiceView', v); } catch (e) {}
    };
    let saved = null; try { saved = localStorage.getItem('practiceView'); } catch (e) {}
    set(saved);       // unknown or missing (first visit) falls back to roomy
    for (const b of btns) b.onclick = () => set(b.dataset.view);
  })();
  $('resumeGo').onclick = () => { const sv = loadSaved(); if (sv) resumeRun(sv); else refreshResume(); };
  $('resumeDrop').onclick = () => { clearSaved(); refreshResume(); };
  $('again').onclick = () => newGame();
  $('tomenu').onclick = showMenu;

  // ---------- your best runs (talks ONLY to window.LeaderboardBackend, see leaderboard.js) ----------
  const LB = window.LeaderboardBackend;
  // boards: one per mode, and one per variant of All Countries and Corridor. Ids come from RUN_CONFIG.
  const vBoard = k => [RUN_CONFIG.variants[k].board, `${RUN_CONFIG.variants[k].name}: ${RUN_CONFIG.variants[k].tag}`];
  const BOARDS = [['daily', MODE_NAMES.daily], ['classic', MODE_NAMES.classic], vBoard('all-ranked'), vBoard('all-chill'), ['capital', MODE_NAMES.capital],
    vBoard('corridor-sd'), vBoard('corridor-chill'), ['mystery', MODE_NAMES.mystery], ['flag', MODE_NAMES.flag], ['shape', MODE_NAMES.shape], ['border', MODE_NAMES.border], ['rank', MODE_NAMES.rank]];
  const BOARD_NAMES = Object.fromEntries(BOARDS);
  const BOARD_RULE = { 'all-countries-ranked': 'Ranked on countries found, then total time.', 'all-countries-chill': 'Ranked on countries found, then total time.',
    'corridor-suddendeath': 'Ranked on rounds survived, then score.' };
  const startBoard = id => { const k = VARIANT_OF[id]; if (k) startVariant(k); else newGame(id); };
  // main line and small line for one leaderboard row
  function lbScore(board, r) {
    const meta = r.meta || {};
    if (VARIANT_OF[board] && RUN_CONFIG.variants[VARIANT_OF[board]].mode === 'all') return [`${r.score}/${meta.total || '?'}`, r.tie != null ? fmtTime(r.tie) : ''];
    if (board === 'corridor-suddendeath') { const pts = meta.pts != null ? meta.pts : (r.tie != null ? -r.tie : null); return [plural(r.score, 'round', 'rounds'), pts != null ? pts.toLocaleString() + ' pts' : '']; }
    return [r.score.toLocaleString(), ''];
  }
  let lastRun = null, lbMode = 'daily', lbRange = 'all', lbOpener = null, lbBuilt = false;
  const lbIsOpen = () => !$('lb').classList.contains('hidden');
  const dayKey = ts => { const d = new Date(ts); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
  const lbDate = ts => new Date(ts).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
  const setStatus = (el, msg, err) => { el.textContent = msg || ''; el.classList.toggle('err', !!err); };

  // called when a game ends: remember the result so it can be saved
  async function prepareSubmit() {
    const isAll = mode === 'all' && !!rs, sd = isSD();
    const run = lastRun = {
      mode, board: variant ? variant.board : mode, submitted: false, runId: rs.runId,
      score: isAll ? found : sd ? rs.progress : score,
      tie: isAll ? rs.elapsed : sd ? -score : null,               // lower is better: time for All Countries, minus the points for Sudden Death
      meta: isAll ? { total: allTotal, missed: missed.length, lives: rs.lives.cur, hints: rs.hintsUsed } : sd ? { rounds: rs.progress, pts: score } : { rounds: roundsFor(mode) },
    };
    setStatus($('lbStatus'), '');
    setBusy($('lbGo'), false); $('lbGo').textContent = 'Save this run'; $('lbGo').disabled = false;
    $('lbSubmit').hidden = !LB;
    $('endLB').hidden = !LB;
    if (!LB) return;
    if (run.score <= 0) { $('lbGo').disabled = true; setStatus($('lbStatus'), isAll ? "A run with no countries can't be saved. Find at least 1 to set a best." : sd ? "A run with no rounds can't be saved. Survive at least 1 round to set a best." : "A run with no points can't be saved. Score at least 1 point to set a best."); }
    try { $('lbName').value = (await LB.getProfile()).username; } catch (e) { console.error(e); }
  }

  async function submitScore() {
    const run = lastRun;
    if (!LB || !run || run.submitted || run.score <= 0) return;
    const btn = $('lbGo');
    btn.disabled = true; setBusy(btn, true, 'Saving…'); setStatus($('lbStatus'), '');
    Loading.show('Saving…');
    try {
      if (pendingSettle) await pendingSettle;                    // an online row comes from a run the server has already settled
      const prof = await LB.getProfile();
      if ($('lbName').value.trim() !== prof.username) $('lbName').value = (await LB.setUsername($('lbName').value)).username;
      const res = await LB.submit({ mode: run.board, score: run.score, tie: run.tie, meta: run.meta, skin: skinNow(), runId: run.runId });
      run.submitted = true; setBusy(btn, false); btn.textContent = 'Run saved';
      const online = LB.kind === 'remote';
      setStatus($('lbStatus'), res.rank ? (online ? `Saved. You are #${res.rank} on the online ${BOARD_NAMES[run.board]} board.` : `Saved. It's your #${res.rank} best ${BOARD_NAMES[run.board]} run on this device.`) : (online ? 'Saved to the online board.' : 'Saved to your best runs.'));
    } catch (e) {
      console.error(e);
      setBusy(btn, false); btn.disabled = false;
      setStatus($('lbStatus'), ((e && e.message) || "Couldn't save this run.") + ' Fix the name if needed, then try again.', true);
    } finally {
      Loading.hide();
    }
  }

  function buildLB() {
    const sel = $('lbMode'); sel.innerHTML = '';
    for (const [id, name] of BOARDS) { const o = document.createElement('option'); o.value = id; o.textContent = name; sel.appendChild(o); }
    sel.onchange = () => { lbMode = sel.value; renderLB(); };
    const setRange = r => { lbRange = r; $('lbToday').setAttribute('aria-pressed', r === 'today'); $('lbAllTime').setAttribute('aria-pressed', r === 'all'); renderLB(); };
    $('lbToday').onclick = () => setRange('today');
    $('lbAllTime').onclick = () => setRange('all');
    // inline rename: click the name, type, Enter saves, Esc cancels
    const btn = $('lbMeBtn'), inp = $('lbMeInput');
    const edit = on => { btn.hidden = on; inp.hidden = !on; if (on) { inp.value = $('lbMeName').textContent; inp.focus(); inp.select(); } else btn.focus(); };
    btn.onclick = () => edit(true);
    inp.addEventListener('keydown', e => {
      if (e.key === 'Escape') { e.stopPropagation(); edit(false); }
      else if (e.key === 'Enter') { e.preventDefault(); saveMyName(); }
    });
    inp.addEventListener('blur', () => { if (!inp.hidden) saveMyName(); });
    lbBuilt = true;
  }

  // empty / error block: say what happened, give one next action
  function showState(el, title, text, label, action, primary) {
    el.className = 'state'; el.innerHTML = '';
    const h = document.createElement('h3'); h.textContent = title;
    const p = document.createElement('p'); p.textContent = text;
    el.append(h, p);
    if (label) { const b = document.createElement('button'); b.type = 'button'; b.textContent = label; if (primary) b.className = 'primary'; b.onclick = () => action(b); el.appendChild(b); }
    el.hidden = false;
  }

  async function renderLB() {
    const m = lbMode, body = $('lbBody'), empty = $('lbEmpty'), table = $('lbTable');
    $('lbMode').value = m;
    showBanner($('lbBanner'), '');
    empty.hidden = true; table.hidden = false; table.setAttribute('aria-busy', 'true');
    body.innerHTML = '<tr class="skel" aria-hidden="true"><td colspan="4"><i></i></td></tr>'.repeat(5);       // skeleton matches the row layout
    let rows, me;
    try {
      if (!LB) throw new Error('leaderboard backend missing');
      [rows, me] = await Promise.all([LB.top(m, 200), LB.getProfile()]);
    } catch (e) {
      console.error(e);
      if (m !== lbMode) return;
      table.removeAttribute('aria-busy'); body.innerHTML = ''; table.hidden = true;
      showBanner($('lbBanner'), "Scores can't be saved in this browser because site data is blocked. You can still play.", 'Try again', btn => { setBusy(btn, true); renderLB(); });
      return;
    }
    if (m !== lbMode) return;                                   // switched while loading
    table.removeAttribute('aria-busy');
    // one row per player per day (their best), so the same score is never listed twice
    const best = new Map();
    for (const r of rows) {
      const k = r.uid + '|' + dayKey(r.ts), cur = best.get(k);
      const rt = r.tie == null ? Infinity : r.tie, ct = cur && cur.tie != null ? cur.tie : Infinity;
      if (!cur || r.score > cur.score || (r.score === cur.score && rt < ct)) best.set(k, r);
    }
    let list = [...best.values()];
    if (lbRange === 'today') list = list.filter(r => dayKey(r.ts) === dayKey(Date.now()));
    list.sort((a, b) => b.score - a.score || (a.tie == null ? Infinity : a.tie) - (b.tie == null ? Infinity : b.tie) || a.ts - b.ts);
    list = list.slice(0, 20);
    $('lbCaption').textContent = `${BOARD_NAMES[m]}, ${lbRange === 'today' ? 'today' : 'all-time'}`;
    $('lbNote').textContent = (LB.kind === 'remote' ? 'Online ranking. Runs you save while signed in appear here.' : 'Guest board: saved on this device only. Sign in to join the online ranking.') + (BOARD_RULE[m] ? ' ' + BOARD_RULE[m] : '');
    body.innerHTML = '';
    table.hidden = list.length === 0;
    if (!list.length) {
      const name = BOARD_NAMES[m];
      showState(empty, lbRange === 'today' ? `No ${name} runs today` : `No ${name} runs yet`,
        lbRange === 'today' ? `Play one to set today's score.` : 'Play one to set your first score.',
        m === 'daily' ? "Play today's challenge" : `Play ${name}`,
        () => { closeLB(); if (m === 'daily') { if (state !== 'menu') showMenu(); openDaily(); } else { if (state !== 'menu') showMenu(); startBoard(m); } }, true);
      return;
    }
    const others = list.some(r => r.uid !== me.id);              // only highlight "you" when there is someone to tell you apart from
    list.forEach((r, i) => {
      const tr = document.createElement('tr');
      if (others && r.uid === me.id) tr.classList.add('me');
      if (i === 0) tr.classList.add('r1');
      const cell = (cls, text) => { const td = document.createElement('td'); if (cls) td.className = cls; td.textContent = text; tr.appendChild(td); return td; };
      const rk = cell('c-rank', i < 3 ? '' : String(i + 1));
      if (i < 3) { const mk = document.createElement('span'); mk.className = 'medal'; mk.textContent = i + 1; rk.appendChild(mk); }
      const nm = cell('name', ''); nm.innerHTML = skinIcon(validSkinId(r.skin)); nm.appendChild(document.createTextNode(r.username));     // old rows have no skin: Default
      const [main, sub] = lbScore(m, r), sc = cell('c-score', main);
      if (sub) { const sm = document.createElement('small'); sm.textContent = sub; sc.appendChild(sm); }
      cell('c-date', lbDate(r.ts));
      body.appendChild(tr);
    });
  }

  async function openLB(m) {
    lbOpener = document.activeElement;
    if (!lbBuilt) buildLB();
    lbMode = BOARD_NAMES[m] ? m : 'daily';
    $('lb').classList.remove('hidden');
    setStatus($('lbMeMsg'), '');
    $('lbMeBtn').hidden = false; $('lbMeInput').hidden = true;
    try { $('lbMeName').textContent = (await LB.getProfile()).username; } catch (e) { console.error(e); }
    renderLB();
    $('lbClose').focus();
  }

  function closeLB() {
    $('lb').classList.add('hidden');
    if (lbOpener && lbOpener !== document.body && document.contains(lbOpener)) lbOpener.focus();
    else if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
  }

  async function saveMyName() {
    const inp = $('lbMeInput');
    if (inp.hidden) return;
    const val = inp.value;
    if (!LB) return;
    inp.setAttribute('aria-busy', 'true'); inp.removeAttribute('aria-invalid');
    try {
      const p = await LB.setUsername(val);
      $('lbMeName').textContent = p.username; $('lbName').value = p.username;
      setStatus($('lbMeMsg'), 'Name saved. Your earlier runs carry it too.');
      inp.hidden = true; $('lbMeBtn').hidden = false;
      renderLB();
    } catch (e) {
      inp.setAttribute('aria-invalid', 'true');
      setStatus($('lbMeMsg'), ((e && e.message) || "Couldn't save that name.") + ' Use 1 to 20 characters.', true);
    }
    inp.removeAttribute('aria-busy');
  }

  $('openLB').onclick = () => openLB('daily');
  $('endLB').onclick = () => openLB(daily ? 'daily' : (lastRun ? lastRun.board : mode));
  $('lbClose').onclick = closeLB;
  $('lbGo').onclick = submitScore;
  $('lbName').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); submitScore(); } });

  // ---------- daily run ----------
  // One run per local day: 5 rounds, each from a different mode, the same set for everyone on that date.
  // One attempt, one score, one streak. Records and the streak live in the player data (PlayerBackend), not here.
  const DAILY_EPOCH = '2026-09-01';       // run #1
  let dailyOpener = null, dailyRenderedFor = '', streakDay = '';
  const DAILY_DESC = {
    classic: 'Fly to a country.', capital: 'Fly to the country of a capital.', corridor: 'Dodge the red neighbours.',
    mystery: 'Same corridor, but the country is hidden.', flag: 'Click the country for a flag.',
    shape: 'Name a silhouette.', border: 'Name every neighbour.', rank: 'Rank five countries by population.',
    lostsignal: 'Find the country from its clues.', knockout: 'Pick a country and outlast the rules.', shapematch: 'Drag a silhouette onto the map.' };
  const dailyIsOpen = () => !$('daily').classList.contains('hidden');
  const pad2 = n => String(n).padStart(2, '0');
  const fmtDate = d => d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  const localDate = d => fmtDate(d || new Date());
  const shiftDay = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
  const dayLabel = d => new Date(d + 'T00:00:00Z').toLocaleDateString(undefined, { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' });
  const dayNumber = d => Math.round((Date.parse(d + 'T00:00:00Z') - Date.parse(DAILY_EPOCH + 'T00:00:00Z')) / 864e5) + 1;
  const msToMidnight = () => { const n = new Date(); return Math.max(0, new Date(n.getFullYear(), n.getMonth(), n.getDate() + 1) - n); };
  const clock = ms => { const t = Math.floor(ms / 1000); return `${pad2(Math.floor(t / 3600))}:${pad2(Math.floor(t / 60) % 60)}:${pad2(t % 60)}`; };

  const dailyGet = (date, m) => { const d = PL.daily.days[date]; return (d && d[m]) || null; };

  // today's 5 countries: valid in every mode (flag, shape, capital, 2-9 land neighbours, population known), well-spread populations
  function dailySet(date) {
    const pool = pools.border
      .filter(f => f.d.c && f.d.p > 0 && pools.capital.includes(f) && pools.shape.includes(f) && pools.flag.includes(f))
      .sort((a, b) => (a.d.k < b.d.k ? -1 : 1));                         // fixed order so the seed always gives the same picks
    const rnd = seeded('countrees-daily:' + date);
    let first = null;
    for (let t = 0; t < 300; t++) {
      const a = pool.slice();
      for (let i = 0; i < 5; i++) { const j = i + Math.floor(rnd() * (a.length - i)); [a[i], a[j]] = [a[j], a[i]]; }
      const pick = a.slice(0, 5);
      first = first || pick;
      const ps = pick.map(f => f.d.p).sort((x, y) => x - y);
      if (ps.every((p, i) => i === 0 || p / ps[i - 1] >= 1.2)) return pick;   // keeps the population ranking unambiguous
    }
    return first;
  }
  // today's five modes, picked by the date: Lost Signal and Knockout are always in, three of the other eight fill the rest, then the five are ordered by the same seed
  const DAILY_ALWAYS = ['lostsignal', 'knockout'];
  const DAILY_FILL = ['classic', 'capital', 'corridor', 'mystery', 'flag', 'shape', 'border', 'rank', 'shapematch'];
  const dailyModesFor = date => { const rnd = seeded('countrees-run:' + date); return shuffle([...DAILY_ALWAYS, ...shuffle(DAILY_FILL.slice(), rnd).slice(0, 3)], rnd); };

  // the daily streak, from the player's streak record. It stays alive until a full day is missed.
  function streakInfo() {
    const st = PL.streak, today = localDate();
    const alive = !!st.lastDay && (st.lastDay === today || st.lastDay === shiftDay(today, -1));
    return { cur: alive ? st.current : 0, best: Math.max(st.longest, alive ? st.current : 0), doneToday: st.lastDay === today };
  }

  function refreshStreak() {
    const s = streakInfo(), risk = s.cur > 0 && !s.doneToday;
    $('menuStreak').textContent = s.cur;
    $('homeStreak').classList.toggle('risk', risk);
    $('openDaily').setAttribute('aria-label', "Play today's challenge" + (s.cur ? `, ${s.cur}-day streak${risk ? ', play today to keep it' : ''}` : ''));
    $('openDaily').firstChild.textContent = s.doneToday ? "See today's result" : "Play today's challenge";
    return s;
  }

  // a signed-out visitor who has never played sees one headline and one button, nothing else
  function isFirstVisit() {
    return !Auth.signedIn() && !loadSaved() && !PL.streak.longest && !Object.keys(PL.daily.days).length && !MENU_ROWS.some(r => playedOnce(r.id));
  }
  function refreshFirstVisit() {
    const first = isFirstVisit() && DATA.length > 0;
    $('firstHero').hidden = $('sceneChip').hidden = !first;
    document.body.classList.toggle('firstvisit', first);
    $('returnHero').hidden = $('practiceSec').hidden = first;
    if (first) $('chipNo').textContent = `Run #${dayNumber(localDate())}`, $('firstStart').textContent = `Start run #${dayNumber(localDate())}`;
  }

  function weekStripHtml() {
    const days = PL.daily.days, today = localDate(), wd = (new Date(today + 'T00:00:00Z').getUTCDay() + 6) % 7;     // Monday first
    const names = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];
    return '<div class="weekstrip" role="img" aria-label="Days you played this week">' + names.map((n, i) => {
      const d = shiftDay(today, i - wd), on = days[d] && Object.keys(days[d]).length > 0;
      return `<div class="day${on ? ' on' : ''}${d === today ? ' today' : ''}">${n}<i></i></div>`;
    }).join('') + '</div>';
  }

  const dailyShareText = (rec, date, s) => {
    const url = shareUrl();
    return [`Countrees #${dayNumber(date)}  ${rec.score.toLocaleString()} pts${s.cur ? `  ${s.cur}-day streak` : ''}`,
      rec.rows.map(r => r.ok ? '✓' : '✗').join(' '), url].filter(Boolean).join('\n');
  };

  async function copyText(txt) {
    try { await navigator.clipboard.writeText(txt); return true; }
    catch (e) {
      const ta = document.createElement('textarea'); ta.value = txt; ta.className = 'sr';
      document.body.appendChild(ta); ta.select();
      let ok = false; try { ok = document.execCommand('copy'); } catch (e2) {}
      ta.remove(); return ok;
    }
  }

  function renderDaily() {
    const date = dailyRenderedFor = localDate();
    $('dailyDate').textContent = `${dayLabel(date)} · Countrees #${dayNumber(date)}`;
    const s = refreshStreak(), body = $('dailyBody');
    body.innerHTML = ''; showBanner($('dailyBanner'), '');
    if (!DATA.length) {                                    // plain words for the player, detail for the console
      console.error('Daily run needs data.js (window.COUNTRY_DATA is missing)');
      showBanner($('dailyBanner'), "Today's challenge didn't load. Reload to try again.", 'Reload', () => location.reload());
      return;
    }
    const rec = dailyGet(date, 'run');
    if (PB.storageOk === false) showBanner($('dailyBanner'), "Scores can't be saved in this browser because site data is blocked. You can still play.", 'Try again', btn => { setBusy(btn, true); renderDaily(); });
    const risk = s.cur > 0 && !s.doneToday;
    const streak = `<div class="bigstreak">${ICON('flame', 'fill')}<span><b>${s.cur}</b><small>${risk ? 'day streak. Play today to keep it' : 'day streak'}</small></span></div>`;
    if (!rec) {
      const modes = dailyModesFor(date);
      body.innerHTML = `<div class="panel dailyhero"><div class="streakline">${streak}${weekStripHtml()}</div>
        <div class="countdown"><b id="dailyReset">${clock(msToMidnight())}</b><span>until the next run</span></div>
        <div class="btns"><button class="primary big" id="dailyStart">Start today's run</button></div></div>
        <h2 class="eyebrow sectionhead">Today's lineup</h2>
        <ul class="lineup">${modes.map((m, i) => `<li><span class="n">${i + 1}</span><span class="nm">${MODE_NAMES[m]}</span><span class="ds">${DAILY_DESC[m]}</span></li>`).join('')}</ul>`;
      $('dailyStart').onclick = startDailyRun;
    } else {
      body.innerHTML = `<div class="panel dailyhero"><div class="eyebrow">Your score</div><div class="bigscore">${rec.score.toLocaleString()}</div>
        <div class="caughtup">${ICON('check')}You're all caught up</div>
        <div class="streakline spaced">${streak}${weekStripHtml()}</div>
        <div class="countdown"><b id="dailyReset">${clock(msToMidnight())}</b><span>until the next run</span></div>
        <div class="btns"><button class="primary" id="dailyShare">${ICON('share')}Share result</button><button id="dailyRank">See where I rank</button></div>
        <div class="savemsg" id="dailyMsg" role="status" aria-live="polite"></div></div>
        <h2 class="eyebrow sectionhead">Round by round</h2>${runListHtml(rec.rows, rec.rows.map(r => r.mode))}`;
      $('dailyShare').onclick = async () => (track('share_clicked', { mode: 'daily' }), setStatus($('dailyMsg'), (await copyText(dailyShareText(rec, date, s))) ? 'Result copied. Paste it anywhere.' : "Couldn't copy automatically. Try again after clicking the page.", false));
      $('dailyRank').onclick = () => { closeDaily(true); openLB('daily'); };
    }
  }

  function tickDaily() {                                  // once a second: countdowns, and refresh across local midnight
    const today = localDate(), left = clock(msToMidnight());
    $('homeReset').textContent = left;
    $('chipReset').textContent = left;
    if (dailyIsOpen()) {
      const el = $('dailyReset'); if (el) el.textContent = left;
      if (dailyRenderedFor !== today) renderDaily();
    }
    if (streakDay !== today) { streakDay = today; refreshStreak(); }
  }

  function openDaily() {
    dailyOpener = document.activeElement;
    renderDaily(); tickDaily();
    $('daily').classList.remove('hidden');
    $('dailyClose').focus();
  }
  function closeDaily(skipFocus) {
    $('daily').classList.add('hidden');
    if (skipFocus) return;
    if (dailyOpener && dailyOpener !== document.body && document.contains(dailyOpener)) dailyOpener.focus();
    else if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
  }

  function startDailyRun() {
    const date = localDate();
    if (dailyGet(date, 'run') || !DATA.length) return;     // already played today
    closeDaily(true);
    newGame('classic', date);
  }

  // the end of a daily run is not a dead end: it says when the next run opens, points at the practice modes, and, for a free player, at the subscription
  function goPractice() {
    showMenu();
    const sec = $('practiceSec'); if (!sec.hidden) sec.scrollIntoView({ block: 'start', behavior: prefersReduced() ? 'auto' : 'smooth' });
  }
  function showNextUp(date) {
    const sub = isSubscriber();
    $('nextUpText').textContent = `Run #${dayNumber(date) + 1} opens at midnight. ` + (sub ? 'Practise any mode in the meantime.' : `Practise the free modes in the meantime, ${GATE.freePlaysPerDay} plays a day. Subscribers play every mode with no limit.`);
    $('nextPerks').hidden = sub;
    $('nextUp').hidden = false;
  }
  $('nextPractice').onclick = goPractice;
  $('nextPerks').onclick = () => showPaywall('upgrade');
  $('toPractice').onclick = goPractice;

  // end screen for a daily run. Ending the RunState settles it: the day is recorded (this locks today's run), the streak moves, rewards are paid.
  function finishDaily() {
    const rows = dailyRows();
    if (!rs.ended) rs.end('complete');
    track('daily_challenge_completed');
    if (LB) (pendingSettle || Promise.resolve()).then(() => LB.submit({ mode: 'daily', score, meta: { rounds: rows.length }, skin: skinNow(), runId: rs.runId })).catch(e => console.error(e));   // online rows come from a settled run
    lastRun = { mode: 'daily', board: 'daily', submitted: true };
    $('etitle').textContent = "Today's run is done";
    $('ekick').textContent = `Countrees #${dayNumber(daily.date)}`;
    countUp($('fscore'), score);
    $('frows').innerHTML = runListHtml(results.map((r, i) => ({ ...r, name: rows[i].name })), daily.modes) +
      `<p class="small muted" id="dailyStreakLine">The next run opens at midnight.</p>`;
    $('lbSubmit').hidden = true; setStatus($('lbStatus'), '');
    $('endLB').hidden = !LB;
    showNextUp(daily.date);
    $('end').classList.remove('hidden');
    setHud(false);
    buildShare(false, streakInfo().cur);
    showRewards();
    pendingSettle.then(res => {                                 // the streak is final once the run has settled
      const s = refreshStreak();
      $('dailyStreakLine').textContent = `${s.cur}-day streak. The next run opens at midnight.`;
      buildShare(false, s.cur);
    });
  }

  $('openDaily').onclick = openDaily;
  $('firstStart').onclick = () => { track('first_visit_start'); startDailyRun(); };
  $('dailyClose').onclick = () => closeDaily();
  $('toDaily').onclick = () => { showMenu(); openDaily(); };
  setInterval(tickDaily, 1000); tickDaily();

  // ---------- share screen (a clean 9:16 score card for screen-recording / posting) ----------
  const SHARE_URL = '';               // set to the public game URL; empty = use this page's own address
  const GRADES = [[0, 'Rookie'], [0.2, 'Co-pilot'], [0.4, 'Pilot'], [0.6, 'Captain'], [0.8, 'Ace'], [0.95, 'Legend']];
  let shareTimers = [], shareRaf = 0, shareRec = false, shareOpener = null, shareArtRaf = 0, shareArtT0 = 0;
  const SC = RUN_CONFIG.share;
  // the card's safe zone, as CSS lengths (the card is 100cqw wide and height/width cqw tall)
  $('shareCard').style.setProperty('--sc-safe-r', `${SC.safeRight * 100}cqw`);
  $('shareCard').style.setProperty('--sc-safe-b', `${SC.safeBottom * SC.height / SC.width * 100}cqw`);
  const shareIsOpen = () => !$('share').classList.contains('hidden');
  const reduceMotion = prefersReduced;
  const shareUrl = () => SHARE_URL || (/^https?:/.test(location.href) ? location.origin + location.pathname.replace(/index\.html$/, '') : '');

  // pull a country out of a result label like "Hungary (7/7)", "Nairobi → Kenya", "Togo (missed)"
  function rowCountry(name) {
    const n = (name.includes('→') ? name.split('→').pop() : name).replace(/\s*\(.*$/, '').trim();
    return nameIndex.get(norm(n)) || null;
  }

  // called when a run ends: snapshot everything the share card and share text need
  function buildShare(isBest, streakCur) {
    const isAll = mode === 'all' && !!rs, rounds = isSD();
    const maxScore = (isAll || rounds) ? 0 : (daily ? daily.modes.length : roundsFor(mode)) * 1000;
    const pct = isAll ? (allTotal ? found / allTotal : 0) : rounds ? Math.min(1, rs.progress / CC.gradeRounds) : Math.min(1, score / maxScore);
    const grade = GRADES.slice().reverse().find(g => pct >= g[0])[1];
    let rows;
    if (isAll) {
      rows = [{ name: 'Countries found', val: `${found}/${allTotal}`, ok: true }, { name: 'Missed', val: String(missed.length), ok: missed.length === 0 },
        { name: 'Total time', val: fmtTime(rs.elapsed), ok: true }];
    } else {
      rows = results.map((r, i) => ({ name: r.name.replace(/\s*\(missed\)$/, ''), val: `+${r.pts}`, ok: okOf(r), d: rowCountry(r.name) }));
      if (rounds) rows = rows.slice(-CC.shareRows);
    }
    shareData = { mode, modeName: daily ? `Run #${dayNumber(daily.date)}` : variant ? `${variant.name}: ${variant.tag}` : MODE_NAMES[mode], daily: daily ? daily.date : null, streak: streakCur || 0, isAll,
      unit: isAll ? 'countries found' : rounds ? 'rounds survived' : 'points', score: isAll ? found : rounds ? rs.progress : score, points: score,
      total: allTotal, time: isAll ? rs.elapsed : 0, pct, grade, isBest: !!isBest, rows, skin: skinNow() };
  }

  const shareScoreText = (v, s) => s.isAll ? `${Math.round(v)}/${s.total}` : Math.round(v).toLocaleString();
  const later = (fn, ms) => { if (reduceMotion()) fn(); else shareTimers.push(setTimeout(fn, ms)); };
  function stopShareAnim() { shareTimers.forEach(clearTimeout); shareTimers = []; cancelAnimationFrame(shareRaf); cancelAnimationFrame(shareArtRaf); }
  // the banner at the top of the card: the player's plane and contrail flying across a dark map, looping while the card is open
  function shareArtFrame(t) {
    const cv = $('scArt');
    drawSkinScene(cv.getContext('2d'), cv.width, cv.height, shareData.skin, t, SK.preview.card);
  }
  function startShareArt() {
    cancelAnimationFrame(shareArtRaf);
    const first = SK.preview.period * SK.preview.staticAt;
    shareArtFrame(first);
    if (reduceMotion()) return;
    shareArtT0 = performance.now() - first * 1000;
    const loop = now => { shareArtFrame((now - shareArtT0) / 1000); if (shareIsOpen()) shareArtRaf = requestAnimationFrame(loop); };
    shareArtRaf = requestAnimationFrame(loop);
  }

  function fillShare() {
    const s = shareData;
    $('scTag').textContent = s.daily ? `Daily · ${dayLabel(s.daily)}` : 'My score';
    $('scMode').textContent = s.modeName;
    $('scUnit').textContent = s.unit;
    $('scScore').textContent = shareScoreText(0, s);
    $('scGrade').innerHTML = ICON('plane', 'fill') + esc(s.grade);
    $('scNew').hidden = !s.isBest;
    $('scStreak').hidden = !(s.daily && s.streak > 0);
    $('scStreak').innerHTML = ICON('flame', 'fill') + `${s.streak}-day streak`;
    $('scUrl').textContent = shareUrl();
    const wrap = $('scRows'); wrap.innerHTML = '';
    wrap.classList.toggle('dense', s.rows.length > 7);
    $('shareCard').classList.toggle('dense', s.rows.length > 7);
    // a long score like 187/197 shrinks to fit the safe width instead of running into the right strip
    const big = $('scScore'); big.style.removeProperty('--sc-fit'); big.textContent = shareScoreText(s.score, s);
    const room = big.parentNode.clientWidth, need = big.getBoundingClientRect().width;
    if (need > room) big.style.setProperty('--sc-fit', room / need);
    big.textContent = shareScoreText(0, s);
    for (const r of s.rows) {
      const el = document.createElement('div');
      el.className = 'sc-row sc-pop';
      if (r.d) { const im = document.createElement('img'); im.alt = ''; im.src = flagUrl(r.d, 80); el.appendChild(im); }
      const nm = document.createElement('span'); nm.className = 'nm'; nm.textContent = r.name;
      const mk = document.createElement('span'); mk.innerHTML = ICON(r.ok ? 'check' : 'cross', 'mk ' + (r.ok ? 'ok' : 'no')); mk.setAttribute('aria-label', r.ok ? 'correct' : 'missed');
      const vl = document.createElement('span'); vl.className = 'vl'; vl.textContent = r.val;
      el.append(nm, mk.firstChild, vl); wrap.appendChild(el);
    }
  }

  // the reveal: header, score counting up, grade + badges, the call to action, then each round pops in
  function playShare() {
    stopShareAnim();
    const s = shareData; if (!s) return;
    fillShare();
    startShareArt();
    const card = $('shareCard');
    card.querySelectorAll('.sc-pop').forEach(e => e.classList.remove('in'));
    const show = (el, ms) => later(() => el.classList.add('in'), ms);
    show(card.querySelector('.sc-top'), 100);
    show($('scMode'), 300);
    show(card.querySelector('.sc-scorewrap'), 500);
    const t0 = performance.now() + 600;
    const step = now => {
      const k = Math.min(1, Math.max(0, (now - t0) / 600)), e = 1 - Math.pow(1 - k, 3);
      $('scScore').textContent = shareScoreText(s.score * (reduceMotion() ? 1 : e), s);
      if (k < 1) shareRaf = requestAnimationFrame(step);
    };
    shareRaf = requestAnimationFrame(step);
    show($('scGrade'), 1300);
    if (!$('scNew').hidden) show($('scNew'), 1500);
    if (!$('scStreak').hidden) show($('scStreak'), 1700);
    show(card.querySelector('.sc-foot'), 1900);
    const rows = [...$('scRows').children];
    rows.forEach((el, i) => show(el, 2200 + i * 160));
    const endAt = 2200 + rows.length * 160 + 200;
    if (shareRec) later(() => { if (shareRec && shareIsOpen()) playShare(); }, endAt + 4500);   // record mode loops
  }

  function setShareRec(on) {
    shareRec = on;
    $('share').classList.toggle('rec', on);
    playShare();
  }

  function shareText() {
    const s = shareData, url = shareUrl();
    const grid = s.rows.length && !s.isAll ? s.rows.map(r => r.ok ? '✓' : '✗').join(' ') : '';
    const lines = s.daily
      ? [`Countrees ${s.modeName.replace('Run ', '')}  ${s.score.toLocaleString()} pts${s.streak ? `  ${s.streak}-day streak` : ''}`, grid]
      : [`Countrees · ${s.modeName}`, `${s.isAll ? `${s.score}/${s.total} found · ${fmtTime(s.time)}` : s.unit === 'rounds survived' ? `${plural(s.score, 'round', 'rounds')} survived · ${s.points.toLocaleString()} pts` : `${s.score.toLocaleString()} pts`} · ${s.grade}`, grid];
    lines.push('Can you beat me?' + (url ? ' ' + url : ''));
    return lines.filter(Boolean).join('\n');
  }

  async function copyShare() {
    if (!(await copyText(shareText()))) return setStatus($('shareMsg'), "Couldn't copy automatically. Use Download score image instead.", true);
    setStatus($('shareMsg'), 'Result text copied.');
  }

  const loadImg = url => new Promise(res => {
    const im = new Image(); im.crossOrigin = 'anonymous';
    const t = setTimeout(() => res(null), 4000);
    im.onload = () => { clearTimeout(t); res(im); }; im.onerror = () => { clearTimeout(t); res(null); };
    im.src = url;
  });

  // draw the same card to a canvas (RUN_CONFIG.share size) so it can be saved / posted as a picture.
  // It follows the on-screen card's layout in the same units (u = 1cqw = 1% of the width), and nothing lands in the safe zone.
  function drawShareCanvas(imgs) {
    const s = shareData, W2 = SC.width, H2 = SC.height, u = W2 / 100, cv = document.createElement('canvas');
    cv.width = W2; cv.height = H2;
    const c = cv.getContext('2d');
    c.fillStyle = C.paper100; c.fillRect(0, 0, W2, H2);
    c.strokeStyle = C.ink; c.lineWidth = 4; c.strokeRect(2, 2, W2 - 4, H2 - 4);
    const font = (w, px, fam) => c.font = `${w} ${px}px ${tok(fam || 'font-body')}`;
    const rr = (x, y, w, h, r) => { c.beginPath(); c.moveTo(x + r, y); c.arcTo(x + w, y, x + w, y + h, r); c.arcTo(x + w, y + h, x, y + h, r); c.arcTo(x, y + h, x, y, r); c.arcTo(x, y, x + w, y, r); c.closePath(); };
    // set a font that is shrunk until the text fits maxW
    const fitPx = (w, px, text, maxW, fam) => { let p = px; font(w, p, fam); while (p > 12 && c.measureText(text).width > maxW) font(w, p -= 2, fam); return p; };
    const wrap = (text, maxW) => { const out = []; let line = ''; for (const w of text.split(' ')) { const t = line ? line + ' ' + w : w; if (line && c.measureText(t).width > maxW) { out.push(line); line = w; } else line = t; } out.push(line); return out; };
    c.textBaseline = 'alphabetic';
    const dense = s.rows.length > 7, gap = (dense ? 1.6 : 2.4) * u;
    const L = 8 * u, R = W2 * (1 - SC.safeRight) - 2, cw = R - L, cx = (L + R) / 2, floor = H2 * (1 - SC.safeBottom) - 2;   // content box: inside the right strip and above the bottom zone (2px for the outlines)
    let y = 7 * u;
    // header: dark banner with the player's skin, then the logo and tag on it
    const bn = SK.preview.card, art = document.createElement('canvas');
    art.width = bn.width; art.height = bn.height;
    drawSkinScene(art.getContext('2d'), bn.width, bn.height, s.skin, SK.preview.period * SK.preview.imageAt, bn);
    const bh = bn.height * cw / bn.width, bp = 3.4 * u, tag = (s.daily ? 'DAILY · ' + dayLabel(s.daily) : 'MY SCORE').toUpperCase();
    c.save(); rr(L, y, cw, bh, 10); c.clip(); c.drawImage(art, L, y, cw, bh); c.restore();
    rr(L, y, cw, bh, 10); c.strokeStyle = C.ink; c.lineWidth = 3; c.stroke();
    c.textAlign = 'left'; font(700, 6.4 * u, 'font-display'); c.fillStyle = C.paper100; c.fillText('Countrees', L + bp, y + bh * 0.52);
    const logoW = c.measureText('Countrees').width;
    c.textAlign = 'right'; fitPx(700, 2.8 * u, tag, cw - 2 * bp - logoW - 2 * u); c.fillStyle = C.paper300; c.fillText(tag, R - bp, y + bh * 0.46);
    y += bh + gap;
    // mode name (wraps like the card does)
    const mf = 8 * u; c.textAlign = 'center'; font(700, mf, 'font-display'); c.fillStyle = C.ink;
    y += 1 * u;
    for (const ln of wrap(s.modeName, cw)) { c.fillText(ln, cx, y + mf * 0.9); y += mf * 1.1; }
    y += gap;
    // score and unit
    const sTxt = shareScoreText(s.score, s), sf = fitPx(700, (dense ? 18 : 22) * u, sTxt, cw, 'font-display');
    c.fillStyle = C.ink; c.fillText(sTxt, cx, y + sf * 0.85); y += sf + 1 * u;
    const unit = s.unit.toUpperCase().split('').join(' ');
    fitPx(700, 3.6 * u, unit, cw); c.fillStyle = C.ink2; c.fillText(unit, cx, y + 3.8 * u); y += 5.4 * u + gap;
    // badges: amber fill, dark text, ink outline. They wrap onto a second line when they do not fit.
    const badges = [s.grade];
    if (s.isBest) badges.push('New best');
    if (s.daily && s.streak > 0) badges.push(`${s.streak}-day streak`);
    const bph = 7.6 * u, bg = 2 * u;
    font(700, 3.8 * u);
    const bw = badges.map(b => c.measureText(b).width + 6 * u), lines = [];
    let cur = [], curW = 0;
    badges.forEach((b, i) => { if (cur.length && curW + bg + bw[i] > cw) { lines.push(cur); cur = []; curW = 0; } curW += (cur.length ? bg : 0) + bw[i]; cur.push(i); });
    lines.push(cur);
    lines.forEach((ln, li) => {
      let bx = cx - (ln.reduce((a, i) => a + bw[i], 0) + (ln.length - 1) * bg) / 2;
      const by = y + li * (bph + bg);
      for (const i of ln) { rr(bx, by, bw[i], bph, bph / 2); c.fillStyle = C.accent; c.fill(); c.strokeStyle = C.ink; c.lineWidth = 3; c.stroke(); c.fillStyle = C.onAccent; c.fillText(badges[i], bx + bw[i] / 2, by + bph * 0.66); bx += bw[i] + bg; }
    });
    y += Math.max(8 * u, lines.length * bph + (lines.length - 1) * bg) + gap;
    // footer: the call to action and the link, in the middle third of the card
    const cf = 6.2 * u, url = shareUrl();
    font(700, cf, 'font-display'); c.fillStyle = C.ink; c.fillText('Can you beat me?', cx, y + cf * 1.1);
    y += cf * 1.5;
    if (url) { fitPx(400, 3.4 * u, url, cw); c.fillStyle = C.ink2; c.fillText(url, cx, y + 1 * u + 3.6 * u); y += 6.1 * u; }
    y += gap;
    // rows: under the footer, shrunk to end above the bottom zone
    const n = s.rows.length, rg = (dense ? 0.7 : 1.3) * u, rf = (dense ? 3.2 : 4.2) * u, rp = 3.6 * u;
    const rh = n ? Math.min(9 * u, (floor - y - (n - 1) * rg) / n) : 0;
    s.rows.forEach((r, i) => {
      const ry = y + i * (rh + rg), mid = ry + rh / 2;
      rr(L, ry, cw, rh, 8); c.fillStyle = C.paper200; c.fill(); c.strokeStyle = C.paper300; c.lineWidth = 2; c.stroke();
      let x0 = L + rp;
      const im = imgs && imgs[i];
      if (im) { const ih = rh * 0.7, iw = ih * im.width / im.height; c.drawImage(im, x0, mid - ih / 2, iw, ih); c.strokeStyle = rgba('ink', .25); c.lineWidth = 1.5; c.strokeRect(x0, mid - ih / 2, iw, ih); x0 += iw + 3 * u; }
      c.textAlign = 'right'; font(700, rf, 'font-num'); c.fillStyle = C.ink; c.fillText(r.val, R - rp, mid + rf * 0.35);
      const vw = c.measureText(r.val).width, k = rh * 0.17, mx = R - rp - vw - 3 * u - k * 1.2;
      // check / cross, never colour alone
      c.strokeStyle = r.ok ? C.correct : C.wrong; c.lineWidth = Math.max(3, rh * 0.07); c.lineCap = 'round'; c.lineJoin = 'round'; c.beginPath();
      if (r.ok) { c.moveTo(mx - k, mid); c.lineTo(mx - k * 0.2, mid + k * 0.9); c.lineTo(mx + k * 1.2, mid - k); } else { c.moveTo(mx - k, mid - k); c.lineTo(mx + k, mid + k); c.moveTo(mx + k, mid - k); c.lineTo(mx - k, mid + k); }
      c.stroke();
      c.textAlign = 'left'; font(600, rf); c.fillStyle = C.ink;
      let nm = r.name; const maxW = mx - k * 1.2 - 3 * u - x0; while (c.measureText(nm).width > maxW && nm.length > 4) nm = nm.slice(0, -2);
      c.fillText(nm === r.name ? nm : nm + '…', x0, mid + rf * 0.35);
    });
    return cv;
  }

  async function saveShareImage() {
    const s = shareData, btn = $('shareSave'); setStatus($('shareMsg'), 'Rendering your score image…'); setBusy(btn, true);
    try { await Promise.all([document.fonts.load('700 40px ' + tok('font-display')), document.fonts.load('700 40px ' + tok('font-body')), document.fonts.load('700 40px ' + tok('font-num'))]); } catch (e) {}
    const imgs = await Promise.all(s.rows.map(r => r.d ? loadImg(flagUrl(r.d, 160)) : null));
    let blob = null;
    for (const use of [imgs, null]) {                  // if the flag images taint the canvas, retry without them
      try { blob = await new Promise((res, rej) => { try { drawShareCanvas(use).toBlob(res, 'image/png'); } catch (e) { rej(e); } }); if (blob) break; } catch (e) { console.error(e); }
    }
    if (!blob) { setBusy(btn, false); return setStatus($('shareMsg'), "Couldn't render the image. Try Copy result text instead.", true); }
    const a = document.createElement('a'), u = URL.createObjectURL(blob);
    a.href = u; a.download = `countrees-${s.mode}${s.daily ? '-' + s.daily : ''}.png`; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(u), 4000);
    setBusy(btn, false); setStatus($('shareMsg'), 'Image downloaded.');
  }

  function openShare() {
    if (!shareData) return;
    shareOpener = document.activeElement;
    setStatus($('shareMsg'), '');
    $('shareNative').hidden = !navigator.share;
    $('share').classList.remove('hidden');
    shareRec = false; $('share').classList.remove('rec');
    playShare();
    $('shareBack').focus();
  }
  function closeShare() {
    stopShareAnim(); shareRec = false;
    $('share').classList.add('hidden'); $('share').classList.remove('rec');
    if (shareOpener && shareOpener !== document.body && document.contains(shareOpener)) shareOpener.focus();
  }

  $('shareBtn').onclick = () => { track('share_clicked', { mode: runKey() }); openShare(); };
  $('shareBack').onclick = closeShare;
  $('shareReplay').onclick = playShare;
  $('shareRec').onclick = e => { e.stopPropagation(); setShareRec(true); };    // (a click on the card later exits record mode)
  $('shareCopy').onclick = copyShare;
  $('shareSave').onclick = saveShareImage;
  $('shareNative').onclick = () => navigator.share({ text: shareText() }).catch(() => {});
  $('share').addEventListener('click', e => { if (shareRec) { e.stopPropagation(); setShareRec(false); } });

  // after a mouse click, drop focus from the button so Space/Enter go to the game; keyboard activations keep their focus
  document.addEventListener('click', e => { const b = e.target.closest('button'); if (b && e.detail > 0) b.blur(); });

  // ---------- header and profile ----------
  function mountBars() {
    const html = `<div class="playerbar"><span class="lvl"><span class="lvnum">Lv 1</span><span class="xpbar" aria-hidden="true"><i></i></span></span>` +
      `<span class="coinchip">${ICON('coin')}<span class="coinn">0</span><span class="sr"> coins</span></span>` +
      `<button class="sm shopbtn" type="button">${ICON('bag')}Shop</button><button class="sm profbtn" type="button">${ICON('user')}Profile</button>` +
      `<button class="sm acctbtn" type="button">${ICON('key')}<span class="acctlabel">Sign in</span></button></div>`;
    for (const host of [document.querySelector('#menu .scene'), document.querySelector('#end .topbar')]) {
      host.insertAdjacentHTML('beforeend', html);
      host.querySelector('.profbtn').onclick = openProfile;
      host.querySelector('.shopbtn').onclick = openShop;
      host.querySelector('.acctbtn').onclick = onAccountClick;
    }
  }
  function refreshBars() {
    const li = Econ.levelInfo(PL.xp);
    document.querySelectorAll('.playerbar').forEach(el => {
      el.querySelector('.lvnum').textContent = 'Lv ' + li.level;
      el.querySelector('.lvl').title = `${li.into}/${li.need} xp to level ${li.level + 1}`;
      el.querySelector('.xpbar i').style.transform = `scaleX(${li.need ? li.into / li.need : 0})`;
      el.querySelector('.coinn').textContent = PL.coins.toLocaleString();
    });
  }

  const profileIsOpen = () => !$('profile').classList.contains('hidden');
  let profileOpener = null;
  const boardLabel = r => r.vk ? `${RUN_CONFIG.variants[r.vk].name}: ${RUN_CONFIG.variants[r.vk].tag}` : MODE_NAMES[r.id];
  function reasonLabel(reason) {
    if (reason.startsWith('run:')) { const k = reason.slice(4); if (k === 'daily') return 'Daily run'; const r = MENU_ROWS.find(x => x.id === k); return 'Run: ' + (r ? boardLabel(r) : k); }
    if (reason.startsWith('streak:')) return reason.slice(7) + '-day streak';
    if (reason.startsWith('skin:')) return 'Skin: ' + skinMeta(reason.slice(5)).name;
    return reason;
  }
  // per continent: playable countries, and how many of them have ever been found
  function contStats() {
    return ECON.continents.map(c => {
      const list = CATALOG.continents[c] || [], have = new Set((PL.continents[c] || { found: [] }).found);
      return { c, total: list.length, found: list.filter(k => have.has(k)).length };
    });
  }
  function drawMasteryMap(cv) {
    const c = cv.getContext('2d'), k = cv.width / W;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.fillStyle = C.ocean; c.fillRect(0, 0, cv.width, cv.height);
    c.scale(k, k);
    c.fillStyle = C.land; c.fill(landPath);
    c.strokeStyle = rgba('ink', .25); c.lineWidth = 0.6 / k; c.stroke(bordersPath);
    c.lineJoin = 'round';
    const have = new Set();
    for (const cn of ECON.continents) ((PL.continents[cn] || {}).found || []).forEach(code => have.add(code));
    for (const [code, f] of CATALOG.byCode) {
      if (!have.has(code)) continue;
      c.fillStyle = C.correctFill; c.fill(f.path); c.strokeStyle = C.ink; c.lineWidth = 0.8 / k; c.stroke(f.path);
      if (f.area < 1e-4) { c.beginPath(); c.arc(f.cen[0], f.cen[1], 3 / k, 0, 7); c.fill(); c.stroke(); }
    }
  }

  function renderProfile() {
    const li = Econ.levelInfo(PL.xp), st = streakInfo(), S = PL.stats, T = ECON.trophies, sv = viewNow(), sm = skinMeta(sv.skin);
    const got = T.filter(t => PL.trophies[t.id]).sort((a, b) => PL.trophies[b.id] - PL.trophies[a.id]), locked = T.filter(t => !PL.trophies[t.id]);
    const trophyHtml = got.map(t => `<div class="trophy"><span class="tmedal">${ICON('trophy')}</span><span><b>${esc(t.name)}</b><small><span class="tier">${ECON.tiers[t.tier - 1]}</span>. ${esc(t.desc)}</small><small>Unlocked ${lbDate(PL.trophies[t.id])}</small></span></div>`).join('') +
      locked.map(t => `<div class="trophy locked"><span class="tmedal">${ICON('lock')}</span><span><b>${esc(t.name)}</b><small><span class="tier">${ECON.tiers[t.tier - 1]}</span>. ${esc(t.desc)}</small></span></div>`).join('');
    const conts = contStats();
    const contHtml = conts.map(x => `<li class="controw"><span>${esc(x.c)}</span><span class="contbar${x.total && x.found >= x.total ? ' done' : ''}" role="img" aria-label="${x.found} of ${x.total} found"><i data-pct="${x.total ? Math.round(100 * x.found / x.total) : 0}"></i></span><span class="num">${x.found}/${x.total}</span></li>`).join('');
    const bests = MENU_ROWS.map(r => [esc(boardLabel(r)), bestLabel(r.id) || '<span class="muted">No best yet</span>']);
    const tx = PL.log.filter(e => e.kind === 'coins').slice(-8).reverse();
    const txHtml = tx.length ? '<ul class="runlist">' + tx.map(e => `<li><span class="nm">${esc(reasonLabel(e.reason))}<small>${lbDate(e.ts)}</small></span><span class="pt">${e.amount > 0 ? '+' : ''}${e.amount}</span></li>`).join('') + '</ul>'
      : '<p class="muted small">No coins earned yet. Finish a run to get paid.</p>';
    const pendingDel = Auth.signedIn() && !!(PL.account && PL.account.pendingDeletion && PL.account.deletionDate);
    const card = (v, label) => `<div class="panel statcard"><b>${v}</b><small>${label}</small></div>`;
    $('profBody').innerHTML = `
      <div class="panel profhead">
        <div class="eyebrow">Pilot</div>
        <div class="profname"><span id="profName">...</span><button class="link" id="profRename" type="button">Rename</button></div>
        <div class="savebox" id="profRenameBox" hidden><label class="sr" for="profNameIn">Your name</label><input class="q" id="profNameIn" maxlength="20" autocomplete="off" spellcheck="false"><button id="profNameSave" type="button">Save name</button></div>
        <div class="savemsg" id="profNameMsg" role="status" aria-live="polite"></div>
        <div class="rew-level"><span>Level ${li.level}</span><span class="xpbar big" aria-hidden="true"><i id="profXp"></i></span><span class="muted">${li.into}/${li.need} xp</span></div>
      </div>
      ${accountHtml()}
      <div class="statgrid sectionhead">
        ${card(PL.coins.toLocaleString(), 'Coins')}${card(st.cur, 'Day streak')}${card(st.best, 'Longest streak')}
        ${card(S.runs.toLocaleString(), 'Runs played')}${card(S.countriesFound.toLocaleString(), 'Countries found')}${card(S.roundsSurvived.toLocaleString(), 'Rounds survived')}
      </div>
      <h2 class="eyebrow sectionhead">Trophies: ${got.length} of ${T.length}</h2>
      <div class="trophygrid">${trophyHtml}</div>
      <h2 class="eyebrow sectionhead">Continent mastery</h2>
      <ul class="contlist">${contHtml}</ul>
      <canvas id="profMap" class="endmap" width="960" height="480" role="img" aria-label="World map. Countries you have found at least once are filled green."></canvas>
      <h2 class="eyebrow sectionhead">Personal bests</h2>
      ${statListHtml(bests)}
      <h2 class="eyebrow sectionhead">Recent coin activity</h2>
      ${txHtml}
      <h2 class="eyebrow sectionhead">Cosmetics</h2>
      <div class="panel profskin" id="cosmetics" data-owned="${sv.owned.length}">
        <canvas id="profSkin" class="skinprev" width="520" height="260" role="img" aria-label="Your equipped skin, ${esc(sm.name)}"></canvas>
        <div class="profskintext"><div class="eyebrow">Equipped</div><div class="skinname">${esc(sm.name)}</div><p class="tagline">${esc(sm.tagline)}</p>
          <p class="small muted">${sv.owned.length} of ${SK.skins.length} skins in your hangar.</p><button id="profShop" type="button" class="primary">${ICON('bag')}Open shop</button></div>
      </div>
      <h2 class="eyebrow sectionhead">Your data</h2>
      <div class="panel databox">${pendingDel
        ? `<p class="small"><b>${esc(deletionNote(PL.account.deletionDate))}</b></p><p class="small muted">Your subscription is set to cancel at the end of the period you paid for. Nothing more to do.</p>`
        : `<p class="small muted">${Auth.signedIn() ? 'Deleting your data removes your account, progress, name and online scores from our servers, and the sign-in itself. With a subscription, it is cancelled at the end of the period you paid for, you keep access until then, and everything is deleted that day. Without one, it is deleted now. It cannot be undone.' : 'Your progress, name and best runs are saved on this device only. Deleting them cannot be undone.'} Your cookie choice is kept.</p>
        <button id="profDelete" type="button" class="danger">Delete my data</button>`}
      </div>`;
    if ($('profDelete')) $('profDelete').onclick = confirmDeleteData;
    $('profXp').style.transform = `scaleX(${li.need ? li.into / li.need : 0})`;
    document.querySelectorAll('#profBody .contbar i').forEach(i => { i.style.width = i.dataset.pct + '%'; });
    bindAccount();
    drawMasteryMap($('profMap'));
    drawSkinScene($('profSkin').getContext('2d'), 520, 260, sm.id, SK.preview.period * SK.preview.staticAt);
    $('profShop').onclick = openShop;
    if (LB) LB.getProfile().then(p => { $('profName').textContent = p.username; }).catch(e => console.error(e));
    const box = $('profRenameBox'), inp = $('profNameIn'), msg = $('profNameMsg');
    $('profRename').onclick = () => { box.hidden = !box.hidden; if (!box.hidden) { inp.value = $('profName').textContent; inp.focus(); inp.select(); } };
    const save = async () => {
      try { const p = await LB.setUsername(inp.value); $('profName').textContent = p.username; box.hidden = true; setStatus(msg, 'Name saved.'); }
      catch (e) { setStatus(msg, ((e && e.message) || "Couldn't save that name.") + ' Use 1 to 20 characters.', true); }
    };
    $('profNameSave').onclick = save;
    inp.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); save(); } else if (e.key === 'Escape') { e.stopPropagation(); box.hidden = true; $('profRename').focus(); } });
  }
  // "Delete my data": confirm, clear the player and best-runs records through their backends, then reload so nothing stale stays in memory.
  // Signed in: the server deletes the account now, or (with a paid subscription) schedules it for the end of the paid period.
  function confirmDeleteData() {
    const online = Auth.signedIn();
    ask('Delete all your data?', online
      ? 'This deletes your account: coins, XP, trophies, bests, streak, skins, name, online scores and your sign-in. With a subscription, it is cancelled at the end of the period you paid for, you keep access until then, and everything is deleted that day. Without one, everything is deleted now, from our servers and from this device. It cannot be undone.'
      : 'This removes your coins, XP, trophies, bests, streak, skins, name and best runs from this device. It cannot be undone.', [
      { label: 'Keep my data', primary: true },
      { label: 'Delete my data', fn: deleteMyData }]);
  }
  async function deleteMyData() {
    const online = Auth.signedIn();
    let r;
    try {
      r = await PB.deleteMyData();                                              // signed in: the server deletes the account now, or schedules it
      if (!(r && r.pending)) await LB.deleteMyData();
    } catch (e) { console.error(e); return ask("Couldn't delete your data", (e && e.message) || 'Please try again.', [{ label: 'OK', primary: true }]); }
    if (r && r.pending) {                                                       // a paid period is left: the account stays, signed in, until that date
      try { PL = await PB.get(); } catch (e) { console.error(e); }
      refreshAccountUi(); if (profileIsOpen()) renderProfile();
      return ask('Deletion scheduled', deletionNote(r.deleteOn), [{ label: 'OK', primary: true }]);
    }
    ask('Your data is deleted', (online ? 'Your account and its data were deleted, and this device was cleared.' : 'It was removed from this device. Guests have nothing stored on a server.') + ' The page reloads now.', [{ label: 'Reload', primary: true, fn: () => location.reload() }]);
  }
  function openProfile() {
    profileOpener = document.activeElement;
    PB.get().then(p => { PL = p; refreshBars(); renderProfile(); }).catch(e => console.error(e));
    $('profile').classList.remove('hidden');
    $('profileClose').focus();
  }
  function closeProfile() {
    $('profile').classList.add('hidden');
    if (profileOpener && profileOpener !== document.body && document.contains(profileOpener)) profileOpener.focus();
  }
  $('profileClose').onclick = closeProfile;

  // ---------- shop ----------
  const shopIsOpen = () => !$('shop').classList.contains('hidden');
  let shopOpener = null, shopRaf = 0, shopT0 = 0, shopToastTimer = 0;
  const applyPlayer = p => { PL = { ...p, activeRun: PL.activeRun }; refreshBars(); };
  function shopToast(msg) {
    const el = $('shopToast');
    el.textContent = msg; el.hidden = false;
    clearTimeout(shopToastTimer); shopToastTimer = setTimeout(() => { el.hidden = true; }, 3200);
  }
  // every "subscribe" button in the shop lands on the paywall page, which has the plans, the disclosure and the real checkout
  function onUpgradeClick() { showPaywall('upgrade'); }

  function skinCardState(k) {
    const v = viewNow(), owned = v.owned.includes(k.id), worn = v.skin === k.id, coins = PL.coins;
    if (k.tier === 'premium') {
      if (v.subscriber && owned) return worn ? { label: 'Equipped', act: '', off: true, worn: true } : { label: 'Equip', act: 'equip', primary: true };
      return { label: 'Subscribers only', act: 'upgrade', lock: true, note: owned ? 'Renew to fly it again.' : 'Part of the subscriber hangar.' };
    }
    if (owned) return worn ? { label: 'Equipped', act: '', off: true, worn: true } : { label: 'Equip', act: 'equip', primary: true };
    if (coins >= k.price) return { label: `Buy ${k.price}`, act: 'buy', primary: true };
    return { label: `Buy ${k.price}`, act: '', off: true, note: `${(k.price - coins).toLocaleString()} more coins needed.` };
  }
  function renderShop() {
    const v = viewNow();
    $('shopCoins').textContent = PL.coins.toLocaleString();
    $('shopSub').textContent = v.subscriber ? 'Subscriber hangar open.' : 'Premium skins are for subscribers.';
    $('shopUpgrade').hidden = v.subscriber;
    if (window.Site) Site.disclosure($('shopDisclosure'));      // price, renewal and cancellation next to the buy button, from SITE_CONFIG
    const tierTag = k => k.tier === 'premium' ? '<span class="tag-ranked">Premium</span>' : k.tier === 'earnable' ? '<span class="tag-default">Earnable</span>' : '<span class="tag-default">Free</span>';
    $('shopGrid').innerHTML = SK.skins.map(k => {
      const st = skinCardState(k);
      return `<article class="panel skincard${st.worn ? ' equipped' : ''}" data-skin="${k.id}">
        <canvas class="skinprev" width="520" height="260" data-skin="${k.id}" role="img" aria-label="Preview of the ${esc(k.name)} skin"></canvas>
        <div class="skinhead"><h2 class="skinname">${esc(k.name)}</h2>${tierTag(k)}</div>
        <p class="tagline">${esc(k.tagline)}</p>
        <div class="skinfoot"><button type="button" class="${st.primary ? 'primary' : ''}" data-act="${st.act}" data-id="${k.id}"${st.off ? ' disabled' : ''}${st.worn ? ' aria-pressed="true"' : ''}>${st.lock ? ICON('lock') : st.worn ? ICON('check') : ''}${esc(st.label)}</button>
        ${st.note ? `<span class="need">${esc(st.note)}</span>` : ''}</div></article>`;
    }).join('');
    drawShopFrames(SK.preview.staticAt * SK.preview.period);
  }
  function drawShopFrames(t) {
    document.querySelectorAll('#shopGrid canvas.skinprev').forEach(cv => drawSkinScene(cv.getContext('2d'), cv.width, cv.height, cv.dataset.skin, t));
  }
  function shopFrame(now) {
    if (!shopIsOpen()) return;
    drawShopFrames((now - shopT0) / 1000);
    shopRaf = requestAnimationFrame(shopFrame);
  }

  function buySkin(id) {
    const k = skinMeta(id);
    ask(`Buy ${k.name}?`, `Costs ${k.price} coins. You have ${PL.coins.toLocaleString()}. Cosmetic only.`, [
      { label: `Buy ${k.price}`, primary: true, fn: () => PB.purchaseSkin(id).then(res => {
          applyPlayer(res.player); renderShop();
          shopToast(`${k.name} is in your hangar.` + (res.trophies.length ? ` Trophy: ${res.trophies.map(t => t.name).join(', ')}.` : ''));
        }).catch(e => { console.error(e); shopToast(e.message || "Couldn't buy that skin."); PB.get().then(p => { applyPlayer(p); renderShop(); }); }) },
      { label: 'Cancel', text: true }]);
  }
  function equipOwned(id) {
    PB.equipSkin(id).then(p => { applyPlayer(p); renderShop(); shopToast(`${skinMeta(id).name} equipped.`); })
      .catch(e => { console.error(e); shopToast(e.message || "Couldn't equip that skin."); PB.get().then(p => { applyPlayer(p); renderShop(); }); });
  }
  $('shopGrid').addEventListener('click', e => {
    const b = e.target.closest('button[data-act]');
    if (!b || b.disabled) return;
    if (b.dataset.act === 'buy') buySkin(b.dataset.id);
    else if (b.dataset.act === 'equip') equipOwned(b.dataset.id);
    else if (b.dataset.act === 'upgrade') onUpgradeClick();
  });
  $('shopUpgradeBtn').onclick = onUpgradeClick;

  function openShop() {
    shopOpener = document.activeElement;
    if (profileIsOpen()) closeProfile();
    PB.get().then(p => { applyPlayer(p); renderShop(); }).catch(e => console.error(e));
    $('shop').classList.remove('hidden');
    $('shopClose').focus();
    cancelAnimationFrame(shopRaf);
    if (!prefersReduced()) { shopT0 = performance.now() - SK.preview.staticAt * SK.preview.period * 1000; shopRaf = requestAnimationFrame(shopFrame); }
  }
  function closeShop() {
    $('shop').classList.add('hidden');
    cancelAnimationFrame(shopRaf);
    if (shopOpener && shopOpener !== document.body && document.contains(shopOpener)) shopOpener.focus();
  }
  $('shopClose').onclick = closeShop;

  // ---------- accounts, the free tier and billing ----------
  // Guests play on this device with the free tier. Signing in (Supabase Auth, auth.js) moves the player to the server: balances, bests, owned
  // skins and the subscriber flag live there, and a localStorage edit cannot change them. Money goes through Stripe Checkout and the Customer Portal.
  const SITE = window.SITE_CONFIG, SUB = SITE.subscription, GATE = ECON.gating;
  const isSubscriber = () => !!(PL.view && PL.view.subscriber);          // the server's answer, from the last PlayerBackend.get()
  const money = cents => (cents / 100).toLocaleString(undefined, { style: 'currency', currency: SUB.currency, currencyDisplay: 'narrowSymbol' });
  const savePercent = () => { const p = SUB.plans; return p.monthly && p.yearly ? Math.max(0, Math.round((1 - p.yearly.amountCents / (p.monthly.amountCents * p.yearly.months / p.monthly.months)) * 100)) : 0; };
  const keyName = k => RUN_CONFIG.variants[k] ? `${RUN_CONFIG.variants[k].name}: ${RUN_CONFIG.variants[k].tag}` : (MODE_NAMES[k] || k);
  const waitMs = ms => new Promise(r => setTimeout(r, ms));

  let USAGE = null, pendingPlan = null, signedFor = null;
  async function refreshUsage() { try { USAGE = await PB.usage(); } catch (e) { USAGE = null; } renderPlaysLine(); }
  // the Free Pro pill (prospots.js): only a signed-in player on the free plan, and only while spots remain (prospots.js checks that part)
  const renderProPill = () => { if (window.ProSpots) ProSpots.eligible(Auth.signedIn() && !!USAGE && !USAGE.subscriber && !isSubscriber()); };
  function renderPlaysLine() {
    renderProPill();
    const el = $('playsLine'), u = USAGE;
    if (!u || u.subscriber || isSubscriber()) { el.hidden = true; return; }
    el.hidden = false;
    el.textContent = `Free plays today: ${u.used} of ${u.limit}. ${u.source === 'device' ? 'Counted on this device. ' : ''}Subscribers play without limits.`;
  }
  // a "Subscribers" tag on every locked mode on the home screen
  function refreshLocks() {
    koRefreshRow(); lsRefreshRow(); smRefreshRow();
    const sub = isSubscriber();
    for (const r of MENU_ROWS) {
      const mt = $('m-' + r.id).querySelector('.mt'); let tag = mt.querySelector('.tag-locked');
      const locked = Econ.isLocked(r.vk || r.id, sub);
      if (locked && !tag) { tag = document.createElement('span'); tag.className = 'tag-locked'; tag.innerHTML = ICON('lock') + 'Subscribers'; mt.appendChild(tag); }
      else if (!locked && tag) tag.remove();
    }
  }
  function refreshAccountUi() {
    const on = Auth.signedIn();
    document.querySelectorAll('.acctbtn').forEach(b => { b.querySelector('.acctlabel').textContent = on ? 'Sign out' : 'Sign in'; b.title = on ? 'Signed in as ' + Auth.email() : 'Sign in to keep your progress on every device'; });
    refreshLocks(); renderPlaysLine();
  }
  const sessionError = e => e && e.code === 'not_configured' ? 'Accounts are not set up on this site yet.' : ((e && e.message) || "That didn't work. Try again.");

  // ----- sign in -----
  const signinIsOpen = () => !$('signin').classList.contains('hidden');
  let signinOpener = null;
  function openSignin(text) {
    signinOpener = document.activeElement;
    $('signinText').textContent = text || 'Keep your coins, bests and skins on every device. You can still play as a guest with the free tier.';
    setStatus($('signinMsg'), Auth.configured() ? '' : 'Accounts are not set up on this site yet.', !Auth.configured());
    $('signin').classList.remove('hidden');
    $('signinGoogle').focus();
  }
  function closeSignin() {
    $('signin').classList.add('hidden');
    if (signinOpener && signinOpener !== document.body && document.contains(signinOpener)) signinOpener.focus();
  }
  $('signinClose').onclick = () => { pendingPlan = null; closeSignin(); };
  $('signinGoogle').onclick = async e => {
    const b = e.currentTarget; setBusy(b, true); setStatus($('signinMsg'), '');
    try { await Auth.signInGoogle(); } catch (err) { setBusy(b, false); setStatus($('signinMsg'), sessionError(err), true); }      // on success the browser leaves for Google
  };
  $('signinEmailGo').onclick = async e => {
    const b = e.currentTarget; setBusy(b, true); setStatus($('signinMsg'), '');
    try { await Auth.signInEmail($('signinEmail').value); setStatus($('signinMsg'), 'Check your email. The link signs you in on the device where you open it.'); }
    catch (err) { setStatus($('signinMsg'), sessionError(err), true); }
    setBusy(b, false);
  };
  $('signinEmail').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); $('signinEmailGo').click(); } });

  function onAccountClick() {
    if (!Auth.signedIn()) return openSignin();
    ask('Sign out?', 'Your progress stays on your account. You will play as a guest on this device, with the free tier.', [
      { label: 'Stay signed in', primary: true },
      { label: 'Sign out', fn: () => Auth.signOut().catch(e => console.error(e)) }]);
  }

  // someone signed in (or came back with a session): load the server's copy of the player, then offer the guest merge
  async function afterSignIn() {
    const uid = Auth.userId();
    if (!uid || signedFor === uid) return;
    signedFor = uid; closeSignin();
    try { PL = await PB.get(); } catch (e) { console.error(e); }
    refreshBars(); if (state === 'menu') showMenu(); refreshAccountUi(); refreshUsage();
    if (profileIsOpen()) renderProfile();
    offerMerge(false);
    if (pendingPlan) { const p = pendingPlan; pendingPlan = null; startCheckout(p); }
  }
  async function afterSignOut() {
    signedFor = null;
    try { PL = await PB.get(); } catch (e) { console.error(e); }
    refreshBars(); if (state === 'menu') showMenu(); refreshAccountUi(); refreshUsage();
    if (profileIsOpen()) renderProfile();
    if (shopIsOpen()) renderShop();
  }
  Auth.onChange(ev => { if (ev === 'SIGNED_IN') afterSignIn(); else if (ev === 'SIGNED_OUT') afterSignOut(); });

  // ----- merging guest progress, once, with a confirm step. Subscriber status and premium skins are never copied. -----
  function offerMerge(force) {
    const uid = Auth.userId(), g = PB.guestProgress();
    if (!uid || !g || (PL.account && PL.account.merged) || (!force && PB.mergeDeclined(uid))) return;
    const bits = [g.coins && `${g.coins.toLocaleString()} coins`, g.trophies && plural(g.trophies, 'trophy', 'trophies'), g.bests && plural(g.bests, 'personal best', 'personal bests'),
      g.streak && `a ${g.streak}-day best streak`, g.skins && plural(g.skins, 'skin', 'skins')].filter(Boolean);
    ask('Add your guest progress to this account?', `Found on this device: ${bits.join(', ')}. Your subscriber status and premium skins are never copied. This can be done once and cannot be undone.`, [
      { label: 'Add my progress', primary: true, fn: mergeGuestProgress },
      { label: 'Keep it separate', fn: () => PB.declineMerge(uid) }]);
  }
  async function mergeGuestProgress() {
    try {
      const r = await PB.mergeGuest(), m = r.merged;
      PL = await PB.get(); refreshBars(); if (state === 'menu') showMenu(); if (profileIsOpen()) renderProfile();
      ask('Progress added', `Added ${m.coins.toLocaleString()} coins, ${plural(m.trophies, 'trophy', 'trophies')}, ${plural(m.bests, 'personal best', 'personal bests')} and ${plural(m.skins, 'skin', 'skins')} to your account.`, [{ label: 'OK', primary: true }]);
    } catch (e) {
      console.error(e);
      ask("Couldn't add your progress", e.code === 'already_merged' ? 'This account already has guest progress added.' : (e.message || 'Try again from your Profile.'), [{ label: 'OK', primary: true }]);
    }
  }

  // ----- the paywall: only ever at the start of a run (or from a Subscribe button), never in the middle of one -----
  const paywallIsOpen = () => !$('paywall').classList.contains('hidden');
  let paywallOpener = null;
  let paywallMode = null;             // the game mode that opened the paywall (null from a shop Subscribe button), sent as checkout_started's trigger_mode
  function showPaywall(reason, g, key) {
    paywallOpener = document.activeElement;
    paywallMode = key || null;
    track('paywall_hit', { mode: key || null });
    const u = (g && g.usage) || USAGE, name = key ? keyName(key) : '';
    const koKey = key && key.indexOf('knockout') === 0, lsKey = key && key.indexOf('lostsignal') === 0, smKey = key && key.indexOf('shapematch') === 0;
    $('pwTitle').textContent = reason === 'sm-daily' ? "Today's free Shape Match is used" : smKey && reason === 'locked' ? 'Replays are for subscribers' : reason === 'ko-daily' ? "Today's free Knockout is used" : reason === 'ls-daily' ? "Today's free puzzle is used" : lsKey && reason === 'locked' ? 'Replays are for subscribers' : koKey && reason === 'locked' ? 'Every continent is for subscribers' : reason === 'limit' ? "Today's free plays are used" : reason === 'locked' ? `${name} is for subscribers` : reason === 'offline' ? "You're offline" : 'Go unlimited';
    $('pwLead').textContent = reason === 'offline' ? "Subscriber modes can't start without a connection." : (reason === 'sm-daily' || smKey) ?
      'Free players get one Shape Match a day: five shapes, the same for everyone. Subscribers get unlimited replays with random shapes, and get the premium skins.' : (reason === 'ls-daily' || lsKey) ?
      'Free players get one Lost Signal puzzle a day. Subscribers get unlimited replays, harder difficulty and every region, and get the premium skins.' : (reason === 'ko-daily' || koKey) ?
      'Free players get one Country Knockout a day, on the continent of the day. Subscribers play every continent with harder rules and no daily limit, and get the premium skins.' :
      `Free accounts and guests get ${GATE.freePlaysPerDay} plays a day, and the free modes. Subscribers play every mode with no daily limit, and get the premium skins.`;
    $('pwModes').textContent = `Subscriber modes: ${GATE.lockedBoards.map(keyName).join(', ')}.`;
    const box = $('pwUsage');
    if (u && !u.subscriber && u.limit != null && !koKey && !lsKey && !smKey) {
      const at = new Date(u.resetsAt).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
      box.hidden = false;
      box.innerHTML = `<div class="eyebrow">Plays today</div><div><b>${u.used} of ${u.limit}</b></div><div class="small muted">Resets at ${esc(at)} your time, which is midnight UTC. ${u.source === 'device' ? 'Guest plays are counted on this device.' : 'Counted on your account.'}</div>`;
    } else box.hidden = true;
    renderPlans();
    if (window.Site) Site.disclosure($('pwDisclosure'));
    setStatus($('pwMsg'), '');
    // a free player who just ran out of plays is offered one more game for an email, once a day and never twice: the second time, plans only.
    // Back home is always there.
    capReason = ['limit', 'ko-daily', 'ls-daily', 'sm-daily'].indexOf(reason) >= 0 ? reason : null;
    const offerBonus = !!capReason && !isSubscriber() && !bonusTakenToday();
    capStreak = streakInfo().cur;
    $('pwCapEmail').value = ''; setStatus($('pwCapMsg'), '');
    showPaywallOffer(!offerBonus);
    $('paywall').classList.remove('hidden');
    (offerBonus ? $('pwCapEmail') : $('pwClose')).focus();
  }
  let capStreak = 0, capReason = null;
  const BONUS_KEY = 'countrees-paywall-bonus';           // the UTC day this device took the email bonus: no second capture that day
  const utcToday = () => new Date().toISOString().slice(0, 10);
  const bonusTakenToday = () => { try { return localStorage.getItem(BONUS_KEY) === utcToday(); } catch (e) { return false; } };
  function showPaywallOffer(show) {          // true: the plans and the subscription disclosure. false: the email bonus.
    $('pwCapture').hidden = show;
    $('pwPlans').hidden = !show;
    $('pwDisclosure').hidden = !show;
  }
  $('pwCapSub').onclick = () => { showPaywallOffer(true); $('pwClose').focus(); };
  $('pwCapGo').onclick = async () => {
    const email = $('pwCapEmail').value.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return setStatus($('pwCapMsg'), 'Enter a valid email address.', true);
    setBusy($('pwCapGo'), true);
    try {
      const r = await Auth.api('POST', 'player/streak-save', { email, streak_count: capStreak, reason: capReason || 'limit' }, { guest: true });
      try { localStorage.setItem(BONUS_KEY, utcToday()); } catch (e) { /* storage blocked: the server still allows one per email */ }
      if (!r.bonus) {
        showPaywallOffer(true);
        setStatus($('pwMsg'), r.why === 'account_today' ? "You've already had your free game today. Subscribe for unlimited." : 'That email has already had its free game. Subscribe for unlimited.', true);
        return;
      }
      if (r.guest) PB.grantBonus(capReason || 'limit');       // a guest is counted on this device, so the device applies it
      track('email_captured', { source: 'paywall_bonus', streak_count: capStreak });
      const back = paywallOpener;                              // the button that tried to start a game: press it again, straight back in
      closePaywall();
      if (back && back !== document.body && document.contains(back) && typeof back.click === 'function') back.click();
    } catch (e) {
      setStatus($('pwCapMsg'), e.code === 'offline' ? "You're offline." : ((e && e.message) || "Couldn't unlock that. Try again, or subscribe below."), true);
    } finally { setBusy($('pwCapGo'), false); }
  };
  function closePaywall() {
    $('paywall').classList.add('hidden');
    if (paywallOpener && paywallOpener !== document.body && document.contains(paywallOpener)) paywallOpener.focus();
  }
  $('pwClose').onclick = closePaywall;
  function renderPlans() {
    const host = $('pwPlans'), save = savePercent();
    host.innerHTML = '';
    for (const [key, p] of Object.entries(SUB.plans)) {
      const best = key === 'yearly' && save > 0, card = document.createElement('div');
      card.className = 'panel plancard' + (best ? ' best' : '');
      card.innerHTML = `<div class="planname">${esc(p.label)}${best ? `<span class="tag-ranked">Best value, save ${save}%</span>` : ''}</div>` +
        `<div class="planprice">${money(p.amountCents)}<small> per ${esc(p.interval)}</small></div>` +
        (p.months > 1 ? `<div class="small muted">${money(Math.round(p.amountCents / p.months))} a month</div>` : '');
      const b = document.createElement('button');
      b.type = 'button'; b.className = best ? 'primary' : '';
      b.textContent = `Subscribe ${p.label.toLowerCase()}`;      // no sign-in first: guests go straight to Stripe, and the account is made from their email after they pay
      b.onclick = () => startCheckout(key, b);
      card.appendChild(b); host.appendChild(card);
    }
  }

  // ----- Stripe: Checkout to subscribe, the Customer Portal to cancel or manage. The server creates both. Only the webhook turns a subscription on. -----
  async function startCheckout(plan, btn) {
    if (btn) setBusy(btn, true);
    setStatus($('pwMsg'), '');
    try {
      // analytics tells the server whether the player accepted the banner, so the webhook knows if it may send the subscription events.
      // A guest is allowed: the server sends them to Stripe without an account and makes one from the email they enter there.
      const r = await Auth.api('POST', 'checkout', { plan, analytics: !!(window.Analytics && Analytics.enabled()) }, { guest: true });
      track('checkout_started', { plan, trigger_mode: paywallMode });
      location.href = r.url;
    }
    catch (e) {
      if (btn) setBusy(btn, false);
      setStatus($('pwMsg'), e.code === 'already_subscribed' ? 'You are already subscribed. Use Manage billing in your Profile.' : e.code === 'offline' ? "You're offline." : ((e && e.message) || "Couldn't open checkout."), true);
    }
  }
  async function openPortal(btn) {
    if (btn) setBusy(btn, true);
    const msg = $('profAcctMsg');
    try { const r = await Auth.api('POST', 'portal', {}); location.href = r.url; }
    catch (e) {
      if (btn) setBusy(btn, false);
      const text = e.code === 'no_customer' ? 'There is no billing to manage yet.' : e.code === 'offline' ? "You're offline." : ((e && e.message) || "Couldn't open billing.");
      if (msg) setStatus(msg, text, true); else ask("Couldn't open billing", text, [{ label: 'OK', primary: true }]);
    }
  }
  // A guest paid. The webhook makes the account from the email they gave Stripe, so ask the server for that email, then send the sign-in link to it.
  async function finishGuestCheckout(cs) {
    ask('Confirming your payment', 'This takes a few seconds. Stay on this page.', []);
    let st = null;
    for (let i = 0; i < 12; i++) {
      try { st = await Auth.api('GET', 'checkout?session=' + encodeURIComponent(cs), undefined, { guest: true }); } catch (e) { console.error(e); break; }
      if (st && st.ready && st.email) break;
      await waitMs(2000);
    }
    const email = st && st.email;
    let sent = false;
    if (email) { try { await Auth.signInEmail(email); sent = true; } catch (e) { console.error(e); } }
    ask(st && st.ready ? 'You are subscribed' : 'Payment received',
      (sent ? `We made your account and sent a sign-in link to ${email}. Open it on this device to unlock every mode, no daily limit and the premium skins.`
        : email ? `Your account is for ${email}. Press Sign in on this page and use that email to unlock every mode, no daily limit and the premium skins.`
          : 'Your payment went through. Press Sign in on this page and use the email you gave Stripe, and your subscription will be there.') +
      (st && st.ready ? '' : ' Your subscription can take a minute to switch on.'), [{ label: 'OK', primary: true }]);
  }
  // back from Checkout (?checkout=success|cancel), or a legal page's "Manage billing" link (?billing=1)
  async function handleReturnParams() {
    const q = RETURN_Q, co = q.get('checkout'), bill = q.get('billing');
    if (!co && !bill) return;
    if (co === 'cancel') ask('Checkout cancelled', 'No payment was taken.', [{ label: 'OK', primary: true }]);
    if (co === 'success' && !Auth.signedIn() && /^cs_[A-Za-z0-9_]+$/.test(q.get('cs') || '')) return finishGuestCheckout(q.get('cs'));
    if (co === 'success') {
      if (!isSubscriber()) ask('Confirming your payment', 'This takes a few seconds. Stay on this page.', []);
      for (let i = 0; i < 12 && !isSubscriber(); i++) {                      // the webhook switches the subscription on, usually within seconds
        try { PL = await PB.get(); } catch (e) { console.error(e); }
        if (!isSubscriber()) await waitMs(2000);
      }
      refreshBars(); refreshAccountUi(); if (state === 'menu') showMenu();
      ask(isSubscriber() ? 'You are subscribed' : 'Payment received', isSubscriber() ? 'Every mode, no daily limit and the premium skins are unlocked. Manage billing any time from your Profile.' : 'Your subscription is still switching on. This can take a minute. Reload the page, or check your Profile.', [{ label: 'OK', primary: true }]);
    }
    if (bill) { if (Auth.signedIn()) openPortal(); else openSignin('Sign in to manage billing.'); }
  }

  // the Account section of the profile page
  const deletionNote = iso => `Your account and data will be deleted on ${lbDate(Date.parse(iso))}. You keep access until then.`;
  function accountHtml() {
    const a = PL.account || {};
    if (!Auth.signedIn()) return `<h2 class="eyebrow sectionhead">Account</h2><div class="panel databox"><p class="small muted">You are playing as a guest. Your progress is saved on this device only, and free plays are counted on this device. Sign in to keep it on every device and join the online ranking.</p>` +
      `<div class="acctrow"><button id="profSignin" type="button" class="primary">${ICON('key')}Sign in</button></div></div>`;
    const plan = a.subscriber && a.proGrant && !a.hasCustomer ? 'Free Pro. Unlimited plays and the subscriber hangar.' : a.subscriber ? `Subscriber${a.periodEnd ? (a.cancelAtPeriodEnd ? '. Ends on ' : '. Renews on ') + lbDate(Date.parse(a.periodEnd)) : ''}.` : `Free plan: ${GATE.freePlaysPerDay} plays a day.`;
    const notes = (a.pendingDeletion && a.deletionDate ? `<p class="small"><b>${esc(deletionNote(a.deletionDate))}</b></p>` : '') +
      (a.pastDue ? `<p class="small"><b>${a.subscriber && a.graceEndsAt ? 'Payment failed. Update your card in Manage billing by ' + esc(lbDate(Date.parse(a.graceEndsAt))) + ' to keep access.' : 'Payment failed, so subscriber access has stopped. Update your card in Manage billing to restore it.'}</b></p>` : '');
    return `<h2 class="eyebrow sectionhead">Account</h2><div class="panel databox"><p class="small">Signed in as <b>${esc(Auth.email())}</b>. ${esc(plan)}</p>${notes}<div class="acctrow">` +
      (a.subscriber ? '' : `<button id="profSubscribe" type="button" class="primary">Subscribe</button>`) +
      (a.hasCustomer ? `<button id="profBilling" type="button">Manage billing</button>` : '') +
      (PB.guestProgress() && !a.merged ? `<button id="profMerge" type="button">Add guest progress</button>` : '') +
      `<button id="profSignout" type="button" class="text">Sign out</button></div><div class="savemsg" id="profAcctMsg" role="status" aria-live="polite"></div></div>`;
  }
  function bindAccount() {
    const on = (id, fn) => { const el = $(id); if (el) el.onclick = fn; };
    on('profSignin', () => openSignin());
    on('profSubscribe', () => showPaywall('upgrade'));
    on('profBilling', e => openPortal(e.currentTarget));
    on('profMerge', () => offerMerge(true));
    on('profSignout', onAccountClick);
  }

  shapeAC = attachAC($('shapeIn'), $('shapeAc'), submitShape);
  borderAC = attachAC($('borderIn'), $('borderAc'), submitBorder);
  $('shapeGo').onclick = () => { const v = $('shapeIn').value; if (v.trim()) submitShape(v); };
  $('shapeHint').onclick = useHint;
  $('shapeSkip').onclick = () => { if (state === 'playing' && mode === 'shape') loseGuess('Skipped'); };
  $('borderGo').onclick = () => { const v = $('borderIn').value; if (v.trim()) submitBorder(v); $('borderIn').focus(); };
  $('borderDone').onclick = () => finishBorder('Gave up');
  $('rankGo').onclick = lockRank;

  const rl = $('rankList');
  rl.addEventListener('pointerdown', e => {
    if (state !== 'playing' || mode !== 'rank') return;
    const card = e.target.closest('.rcard');
    if (!card) return;
    if (e.pointerType !== 'mouse' && !e.target.closest('.grip')) return;      // touch: only the handle drags, so the rest of the card scrolls the page
    drag = { card, grab: e.clientY - card.getBoundingClientRect().top };
    card.classList.add('drag'); card.setPointerCapture(e.pointerId);
    e.preventDefault();
  });
  rl.addEventListener('pointermove', e => { if (drag) moveDrag(e.clientY); });
  rl.addEventListener('pointerup', endDrag);
  rl.addEventListener('pointercancel', endDrag);

  // ============================================================
  // COUNTRY KNOCKOUT. Pick a country in your head, then rules knock countries out until a few are left. Did yours make it?
  // Not scored, paid or ranked: the economy (player.js) only decides who may start one. The rules engine is knockout.js (window.Knockout);
  // the numbers behind the rules (rounds, limits, thresholds) are Knockout.CONFIG. KO_UI holds the numbers for the screens.
  // ============================================================
  const KO = window.Knockout, KC = KO.CONFIG;
  const KO_UI = {
    earthKm: 6371,                                   // radius, to turn the map's steradians into km2
    fit: 0.92,                                       // how much of the free area the continent fills
    margin: { top: 96, topSmall: 132, bottom: 220, bottomSmall: 300, side: 24, sideSmall: 12 },   // clear space around the framed continent: HUD above, dock below
    dimAlpha: 0.5,                                   // how far countries outside the continent fade into the sea
    crossRadius: 6, crossWidth: 2.5,                 // the X on a knocked-out country, in screen px
    maxZoomOut: 1.15,                                // how far past the framed view the player may zoom out
    lockPauseMs: 500,                                // after locking in, the first "Knock them out" stays off for this long
    autoPlayOutBy: 2,                                // a player knocked out in this round or earlier watches the rest play itself
    // The knock-out, in ms. leadMs = pause before the first country goes, stepMs = gap between countries (revealMaxMs = longest they may take in all),
    // fateMs = the held breath before the player's own country goes (last), settleMs = pause before the result toast.
    cut:  { leadMs: 600, stepMs: 160, revealMaxMs: 2600, fateMs: 1100, settleMs: 800 },
    // The auto-play after an early knock-out: startMs = how long the toast stays before it begins, ruleMs = how long each rule shows before it applies,
    // holdMs = pause after each round, endMs = pause before the end screen. The rest is the same as cut, a little quicker.
    auto: { startMs: 3200, ruleMs: 2000, holdMs: 1000, endMs: 1600, leadMs: 400, stepMs: 110, revealMaxMs: 1400, fateMs: 0, settleMs: 300 }
  };
  let ko = null;                                     // null when Knockout is not on screen
  let koSel = { cont: null, tier: 'standard' };      // what the setup page has chosen
  let koStarting = false;
  const koCache = new Map();                         // continent -> facts

  const koToday = () => Econ.knockoutContinent(Econ.utcDay(Date.now()));
  const koRules = tier => KC.tiers[tier] || KC.tiers.standard;
  const koLast = () => { try { return Econ.knockoutLast.get(); } catch (e) { return null; } };

  // The largest landmass of a country, so France is not pulled toward French Guiana or Russia toward Chukotka.
  function koMain(f) {
    if (f.kc) return f.kc;
    let g = f.geometry;
    if (g.type === 'MultiPolygon') {
      let best = null, ba = -1;
      for (const c of g.coordinates) { const poly = { type: 'Polygon', coordinates: c }, a = d3.geoArea(poly); if (a > ba) { ba = a; best = poly; } }
      g = best;
    }
    const feat = { type: 'Feature', geometry: g };
    return (f.kc = { cen: geoPath.centroid(feat), bounds: geoPath.bounds(feat) });
  }

  // one facts row per playable country of the continent, from the same catalog and map shapes the other modes use
  function koFacts(cont) {
    if (koCache.has(cont)) return koCache.get(cont);
    const rows = [];
    for (const ct of KC.continents[cont].cts) for (const code of (CATALOG.continents[ct] || [])) {
      const f = CATALOG.byCode.get(code), d = dataRowOf(f);
      rows.push({ code, f, name: d ? d.n : f.label, area: f.area * KO_UI.earthKm * KO_UI.earthKm, lat: 90 - koMain(f).cen[1] / K, pop: d && d.p > 0 ? d.p : 0 });
    }
    koCache.set(cont, rows);
    return rows;
  }
  const koSize = cont => KC.continents[cont].cts.reduce((n, ct) => n + (CATALOG.continents[ct] || []).length, 0);
  const koKm2 = n => Math.round(n).toLocaleString('en-US') + ' km²';

  // the number behind a country, shown when a numeric rule knocks it out
  function koValue(rule, row) {
    if (rule.key === 'area') return ` (${koKm2(row.area)})`;
    if (rule.key === 'pop') return ` (${fmtPop(row.pop)})`;
    if (rule.key === 'lat') return ` (${Math.abs(row.lat).toFixed(1)}°${row.lat < 0 ? 'S' : 'N'})`;
    return '';
  }

  // ----- the home row -----
  function koRefreshRow() {
    const last = koLast(), best = $('best-knockout'), tag = $('koTag');
    $('md-knockout').textContent = `Pick a country on the map. ${koRules('standard').rounds} rules knock countries out, one at a time. Is yours still standing?`;
    tag.hidden = isSubscriber(); tag.textContent = '1 free a day';
    if (last) { best.textContent = last.survived ? 'Survived' : 'Knocked out'; best.classList.remove('none'); }
    else { best.innerHTML = '<span aria-hidden="true">–</span><span class="sr">Not played yet</span>'; best.classList.add('none'); }
  }

  // ----- the setup page -----
  const koPageIsOpen = () => !$('ko').classList.contains('hidden');
  function koOpenSetup() {
    if (!CATALOG.byCode.size) return;
    koReset();
    const sub = isSubscriber();
    if (!koSel.cont || (!sub && koSel.cont !== koToday())) koSel.cont = koToday();
    if (!sub) koSel.tier = 'standard';
    $('menu').classList.add('hidden');
    state = 'menu';
    koRenderSetup();
    $('ko').classList.remove('hidden');
    $('ko').scrollTop = 0;
    $('koStart').focus();
  }
  function koRenderSetup() {
    const sub = isSubscriber(), today = koToday(), T = koRules(koSel.tier);
    $('koKicker').textContent = 'Country Knockout';
    $('koTitle').textContent = 'Pick a country. Lock it in.';
    const conts = KC.order.map(c => {
      const open = sub || c === today;
      const meta = open ? `${koSize(c)} countries${sub ? '' : ' · free today'}` : ICON('lock') + 'Subscribers';
      return `<button type="button" class="kobtn${open ? '' : ' locked'}" data-cont="${c}" aria-pressed="${c === koSel.cont}"><span>${c}</span><small>${meta}</small></button>`;
    }).join('');
    const tiers = [['standard', 'Standard', `${koRules('standard').rounds} rules`], ['hard', 'Harder rules', sub ? `${koRules('hard').rounds} rules, latitude, finer cuts` : null]].map(([id, name, meta]) =>
      `<button type="button" class="kobtn${meta ? '' : ' locked'}" data-tier="${id}" aria-pressed="${id === koSel.tier}"><span>${name}</span><small>${meta || ICON('lock') + 'Subscribers'}</small></button>`).join('');
    const resetAt = new Date(Econ.nextUtcMidnight(Date.now())).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
    $('koBody').innerHTML = `
      <p class="lead">Choose a continent, then pick one country on its map and lock it in. ${T.rounds} rules knock countries out, one round at a time. Whatever is still standing at the end is on the list.</p>
      <div class="kofield"><div class="eyebrow" id="koContLabel">Continent</div><div class="kopick" id="koConts" role="group" aria-labelledby="koContLabel">${conts}</div></div>
      <div class="kofield"><div class="eyebrow" id="koTierLabel">Rules</div><div class="kopick" id="koTiers" role="group" aria-labelledby="koTierLabel">${tiers}</div></div>
      <div class="btns koaction"><button type="button" id="koStart" class="primary big">Lock in my country</button></div>
      <p class="small muted kofield" id="koAccess">${sub ? 'Subscriber: every continent, harder rules, and as many games as you like.'
        : `Free: one game a day, on the continent of the day (${today} today, the next one at ${esc(resetAt)} your time). Subscribers play every continent, harder rules and unlimited games.`}</p>
      ${sub ? '' : '<div class="btns koperks"><button type="button" id="koPerks" class="text">See subscriber perks</button></div>'}`;
    $('koConts').onclick = e => {
      const b = e.target.closest('[data-cont]'); if (!b) return;
      if (!sub && b.dataset.cont !== today) return showPaywall('locked', null, 'knockout-open');
      koSel.cont = b.dataset.cont; koRenderSetup(); $('koConts').querySelector('[aria-pressed="true"]').focus();
    };
    $('koTiers').onclick = e => {
      const b = e.target.closest('[data-tier]'); if (!b) return;
      if (!sub && b.dataset.tier !== 'standard') return showPaywall('locked', null, 'knockout-open');
      koSel.tier = b.dataset.tier; koRenderSetup(); $('koTiers').querySelector('[aria-pressed="true"]').focus();
    };
    $('koStart').onclick = koRequestStart;
    if ($('koPerks')) $('koPerks').onclick = () => showPaywall('upgrade');
  }

  // A game only starts once PlayerBackend.startRun says yes (free: today's continent, once a UTC day; subscribers: anything).
  function koRequestStart() {
    if (koStarting) return;
    const sub = isSubscriber(), cont = koSel.cont, tier = sub ? koSel.tier : 'standard', vk = sub ? 'knockout-open' : 'knockout-daily', btn = $('koStart');
    if (!sub && cont !== koToday()) return showPaywall('locked', null, 'knockout-open');
    koStarting = true; setBusy(btn, true);
    PB.startRun({ mode: 'knockout', variant: vk, daily: false, runId: newRunId(), continent: cont })
      .then(g => {
        koStarting = false; setBusy(btn, false);
        if (!g.ok) return showPaywall(g.reason, g, g.reason === 'ko-daily' ? 'knockout-daily' : vk);
        koBegin(cont, tier, vk);
        refreshUsage();
      })
      .catch(e => { koStarting = false; setBusy(btn, false); console.error(e); setMapStatus("Couldn't start a game. Check your connection and try again.", true); });
  }

  // ----- playing -----
  // force-reset on entry: a flight (or anything before) must not leak camera, glide or input state into the map modes
  function resetCameraState() {
    keys.clear(); steer = null; stick = null; setBoostLatch(false);
    camGoal = null; bank = 0; plane.vx = plane.vy = 0; trail.length = 0; trailLast = null;
    pinch = null;
  }
  function koBegin(cont, tier, vk, inRun) {
    const facts = koFacts(cont);
    let set;
    try { set = KO.build(facts, tier); } catch (e) { console.error(e); showMenu(); setMapStatus("Couldn't build a Knockout game. Reload the page to try again.", true); return; }
    const inGame = new Set(facts.map(r => r.f)), dim = new Path2D();
    for (const f of countries) if (!inGame.has(f)) dim.addPath(f.path);
    ko = { phase: 'pick', cont, tier, vk, set, facts, byCode: new Map(facts.map(r => [r.code, r])), round: 0, standing: facts.length, outIn: new Map(), dim, timers: [], answered: false, vis: 0, pick: null, hover: null, auto: false, inRun: !!inRun };
    mode = 'knockout'; if (!inRun) { daily = null; variant = null; rs = null; }
    completed = new Map(); missedMap = new Map(); wrongFlash.clear(); hiF = null; ringHint = null;
    state = 'playing'; resetCameraState();
    if (!inRun) track('game_started', { mode: vk, continent: cont });
    document.body.classList.add('freecam');
    $('ko').classList.add('hidden'); $('menu').classList.add('hidden'); $('end').classList.add('hidden'); $('hud').hidden = true;
    $('koHud').hidden = false;
    koFrame(true);
    koShow();
  }

  // frame the continent in the free area between the HUD and the dock
  function koView() {
    const v = KC.continents[ko.cont].view, M = KO_UI.margin, small = cw < 700;
    const x0 = (v.lon[0] + 180) * K, x1 = (v.lon[1] + 180) * K, y0 = (90 - v.lat[1]) * K, y1 = (90 - v.lat[0]) * K;
    const bw = x1 - x0, bh = y1 - y0, topM = small ? M.topSmall : M.top, botM = small ? M.bottomSmall : M.bottom, sideM = small ? M.sideSmall : M.side;
    const freeW = Math.max(120, cw - sideM * 2), freeH = Math.max(120, ch - topM - botM);
    const fitScale = Math.min(freeW / bw, freeH / bh) * KO_UI.fit;
    return { vis: Math.max(ch, cw * 9 / 16) / fitScale, x: (x0 + x1) / 2, y: (y0 + y1) / 2 + (ch / 2 - (topM + freeH / 2)) / fitScale };
  }
  function koFrame(jump) {
    if (!ko) return;
    const g = koView();
    ko.vis = visHT = g.vis;
    if (jump) { visH = g.vis; cam.x = g.x; cam.y = g.y; camGoal = null; }
    else camGoal = { x: g.x, y: g.y, t: 1.2 };
  }
  addEventListener('resize', () => { if (ko && state === 'playing') koFrame(true); });
  const koMaxVis = () => Math.max(1000, ko ? ko.vis * KO_UI.maxZoomOut : 0);

  // the dock and the counter for the current phase
  function koShow() {
    const n = ko.set.rounds.length, P = ko.phase, go = $('koGo');
    $('koDock').classList.remove('hidden');
    if (P === 'pick') {
      const p = ko.pick;
      $('koRound').textContent = `${n} rules coming`;
      $('koRule').textContent = p ? `Your pick: ${p.name}` : 'Choose your country.';
      $('koNote').textContent = p ? 'Tap another country to change it. Locking in is final.' : 'Tap a country to pick it. You can change it until you lock it in. Drag to move, scroll to zoom.';
      go.textContent = p ? `Lock in ${p.name}` : 'Pick a country first';
    } else if (P === 'rule') {
      const r = ko.set.rounds[ko.round];
      $('koRound').textContent = `Round ${ko.round + 1} of ${n}`;
      $('koRule').textContent = r.text;
      $('koNote').textContent = r.note;
      go.textContent = ko.auto ? 'Skip to the end' : 'Knock them out';
    } else {
      const r = ko.set.rounds[ko.round - 1];
      $('koRound').textContent = `Round ${ko.round} of ${n}`;
      $('koRule').textContent = r.text;
      $('koNote').textContent = ko.auto ? `${ko.pick.name} is out. Watching the rest.` : `${r.out.indexOf(ko.pick.code) >= 0 ? ko.pick.name + ' is out. ' : ''}${plural(r.out.length, 'country', 'countries')} knocked out.`;
      go.textContent = ko.auto ? 'Skip to the end' : ko.round >= n ? 'Show who is left' : 'Next rule';
    }
    go.disabled = P === 'pick' && !ko.pick;
    document.body.classList.toggle('kopick', P === 'pick');
    koStat(ko.standing);
    if (!go.disabled && !ko.auto) go.focus();
  }
  function koStat(shown, tick) {
    const n = ko.set.rounds.length, rd = ko.phase === 'pick' ? 'Get ready' : `Round <span class="num">${ko.phase === 'rule' ? ko.round + 1 : ko.round}/${n}</span>`;
    $('koStat').innerHTML = `<span>${rd}</span><span class="chip${tick ? ' tick' : ''}"><span class="num" id="koLeft">${shown}</span> still standing</span>`;
  }

  function koAdvance() {
    if (!ko || ko.phase === 'final') return;
    hideChip(); koHideToast();
    if (ko.auto) return koSkip();
    if (ko.phase === 'pick') {
      if (!ko.pick) return;
      ko.phase = 'rule'; ko.hover = null; koShow();
      const go = $('koGo'); go.disabled = true;                // a deliberate beat: no clicking straight through the lock-in
      ko.timers.push(setTimeout(() => { go.disabled = false; if (ko && ko.phase === 'rule') go.focus(); }, KO_UI.lockPauseMs));
      return;
    }
    if (ko.phase === 'rule') return koCut();
    if (ko.round >= ko.set.rounds.length) return koFinal();
    ko.phase = 'rule'; koShow();
  }

  // Apply the rule, slowly enough to follow. A pause; the countries turn red one at a time with the counter ticking down; then, if the player's
  // country is among them, a held breath and it goes LAST, on its own; then the same result toast the other modes use. Returns the total time in ms.
  function koCut(fast) {
    const r = ko.set.rounds[ko.round], P = fast ? KO_UI.auto : KO_UI.cut, mine = ko.pick, mineOut = r.out.indexOf(mine.code) >= 0, roundNo = ko.round + 1, n = ko.set.rounds.length;
    const trigger = !ko.auto && mineOut && roundNo <= KO_UI.autoPlayOutBy;          // out early: no sitting through dead rounds
    ko.phase = 'cut'; ko.round = roundNo;
    if (trigger) ko.auto = true;
    koShow();
    const note = $('koNote').textContent; $('koNote').textContent = '';                // the count is told once the countries have gone
    $('koGo').disabled = !(ko.auto && !trigger);                                     // the button waits for the result, except while the auto-play runs
    const calm = prefersReduced(), others = shuffle(r.out.filter(c => c !== mine.code));
    const step = calm ? 0 : Math.min(P.stepMs, P.revealMaxMs / Math.max(1, others.length));
    const at = (ms, fn) => ko.timers.push(setTimeout(() => { if (ko && ko.round === roundNo) fn(); }, ms));
    const drop = code => {
      ko.outIn.set(code, roundNo - 1); missedMap.set(ko.byCode.get(code).f, 0);
      ko.standing -= 1;
      const el = $('koLeft'), chip = el && el.parentNode;
      if (el) { el.textContent = ko.standing; chip.classList.remove('tick'); void chip.offsetWidth; chip.classList.add('tick'); }
    };
    let t = calm ? 0 : P.leadMs;
    others.forEach(code => { at(t, () => drop(code)); t += step; });
    if (mineOut) {
      t += calm ? 0 : P.fateMs;
      at(t, () => { drop(mine.code); if (!calm) { crashFlash = 1; crashShake = 0.2; } });
    }
    t += calm ? 0 : P.settleMs;
    at(t, () => {
      const go = $('koGo'), t0 = $('toast');
      go.disabled = false; $('koNote').textContent = note;
      koPlaceToast();
      if (mineOut) {
        t0.classList.add('miss'); setBig('Your country was eliminated'); setPts('');
        $('tsub').textContent = `${mine.name}: ${r.text.replace(/ is out\.$/, '')}${koValue(r, mine)}. Round ${roundNo} of ${n}.`;
        t0.classList.add('show');
      } else if (!ko.auto) {
        t0.classList.remove('miss'); setBig('Still standing'); setPts('');
        $('tsub').textContent = `${mine.name} survived round ${roundNo}. ${plural(ko.standing, 'country', 'countries')} left.`;
        t0.classList.add('show');
      }
      if (!ko.auto) go.focus();
    });
    if (trigger) ko.timers.push(setTimeout(koAutoStep, t + KO_UI.auto.startMs));
    return t;
  }
  // the toast keeps off the player's own country: above the dock for a northern pick, at its usual place for a southern one
  function koPlaceToast() {
    const t0 = $('toast'), sy = (koMain(ko.pick.f).cen[1] - cam.y) * scaleNow() + ch / 2;
    if (sy < ch * 0.6) { t0.style.top = 'auto'; t0.style.bottom = (ch - $('koDock').getBoundingClientRect().top + 12) + 'px'; }
    else { t0.style.top = ''; t0.style.bottom = ''; }
  }
  const koHideToast = () => { const t0 = $('toast'); t0.classList.remove('show', 'miss'); t0.style.top = t0.style.bottom = ''; };

  // the rest of the rounds play themselves, at a followable pace, once the player's country is out
  function koAutoStep() {
    if (!ko || !ko.auto || ko.phase === 'final') return;
    const A = KO_UI.auto, later = (fn, ms) => ko.timers.push(setTimeout(fn, ms));
    koHideToast();
    if (ko.round >= ko.set.rounds.length) return later(koFinal, A.endMs);
    ko.phase = 'rule'; koShow(); $('koGo').disabled = false;
    later(() => { if (!ko || !ko.auto) return; const took = koCut(true); later(koAutoStep, took + A.holdMs); }, A.ruleMs);
  }
  function koSkip() {
    ko.timers.forEach(clearTimeout); ko.timers = [];
    ko.set.rounds.forEach((rd, i) => rd.out.forEach(code => { ko.outIn.set(code, i); missedMap.set(ko.byCode.get(code).f, 1); }));
    ko.round = ko.set.rounds.length; ko.standing = ko.facts.length - ko.outIn.size;
    koFinal();
  }

  // hover: a country in play fills before it is picked
  let koHoverRaf = 0, koHoverAt = null;
  canvas.addEventListener('pointermove', e => {
    if (!ko || ko.phase !== 'pick' || e.pointerType === 'touch') return;
    koHoverAt = [e.clientX, e.clientY];
    if (koHoverRaf) return;
    koHoverRaf = requestAnimationFrame(() => {
      koHoverRaf = 0;
      if (!ko || ko.phase !== 'pick') return;
      const f = featureAt(koHoverAt[0], koHoverAt[1]);
      ko.hover = f && ko.byCode.has(codeOf(f)) ? f : null;
    });
  });
  canvas.addEventListener('pointerleave', () => { if (ko) ko.hover = null; });

  // tap a country. Before the lock-in it picks it; after, it says whether it is still in.
  function koTap(sx, sy) {
    const f = featureAt(sx, sy);
    if (!f) return hideChip();
    const row = ko.byCode.get(codeOf(f)), name = f.d ? f.d.n : f.label;
    if (!row) return showChip(sx, sy, name, 'Not in this game', false);
    if (ko.phase === 'pick') { hideChip(); if (ko.pick !== row) { ko.pick = row; koShow(); } return; }
    if (ko.outIn.has(row.code)) { const i = ko.outIn.get(row.code), r = ko.set.rounds[i]; return showChip(sx, sy, name, esc(`Out in round ${i + 1}: ${r.tag}${koValue(r, row)}`), false); }
    showChip(sx, sy, name, 'Still standing', true);
  }

  // ----- the final standing -----
  function koFinal() {
    ko.phase = 'final'; state = 'done';
    koHideToast();
    $('koDock').classList.add('hidden'); $('koHud').hidden = true;
    const left = ko.facts.filter(r => !ko.outIn.has(r.code)).sort((a, b) => a.name.localeCompare(b.name));
    ko.left = left;
    $('koKicker').textContent = `Country Knockout · ${ko.cont}`;
    $('koTitle').textContent = `${plural(left.length, 'country', 'countries')} still standing`;
    const rows = left.map(r => {
      const d = dataRowOf(r.f);
      return `<li>${d ? `<img class="koflag" src="${flagUrl(d, 40)}" srcset="${flagUrl(d, 80)} 2x" alt="" width="40" height="28">` : ''}<span class="nm">${esc(r.name)}<small>${esc(fmtPop(r.pop))} · ${koKm2(r.area)}</small></span></li>`;
    }).join('');
    $('koBody').innerHTML = `
      <ul class="runlist" aria-label="Countries still standing">${rows}</ul>
      <section class="panel kopanel" id="koAsk"></section>
      <div id="koAfter"></div>`;
    $('ko').classList.remove('hidden'); $('ko').scrollTop = 0;
    koAnswer(!ko.outIn.has(ko.pick.code));                    // the game knows which country was picked, so "Did you make it?" is answered for the player
  }

  function koAnswer(survived) {
    if (!ko || ko.answered) return;
    ko.answered = true;
    if (ko.inRun) {                                           // a round of the daily run: score it and move on
      const n = ko.set.rounds.length, out = ko.outIn.get(ko.pick.code), name = ko.pick.name;
      $('koAsk').innerHTML = `<div class="eyebrow">Did you make it?</div><h2>${survived ? `Yes. ${esc(name)} is still standing.` : `No. ${esc(name)} went out in round ${out + 1}.`}</h2>`;
      $('koAfter').innerHTML = `<div class="btns"><button type="button" id="koNextRound" class="primary">${daily.idx < daily.modes.length - 1 ? 'Next round' : 'See results'}</button></div>`;
      $('koNextRound').onclick = () => dailyExtraDone(name, survived ? 1 : out / n, survived);
      $('koNextRound').focus({ preventScroll: true });
      return;
    }
    Econ.knockoutLast.set({ survived, cont: ko.cont, tier: ko.tier, left: ko.left.length, at: Date.now() });
    track('knockout_answered', { survived, continent: ko.cont, tier: ko.tier, left: ko.left.length });
    const sub = isSubscriber(), n = ko.set.rounds.length;
    const recap = ko.set.rounds.map((r, i) => `<li><span class="n">${i + 1}</span><span class="nm">${esc(r.text.replace(/ is out\.$/, ''))}</span><span class="kocut">−${r.out.length}</span></li>`).join('');
    const mine = ko.pick, out = ko.outIn.get(mine.code);
    $('koAsk').innerHTML = `<div class="eyebrow">Did you make it?</div><h2>${survived ? `Yes. ${esc(mine.name)} is still standing.` : `No. ${esc(mine.name)} went out in round ${out + 1}.`}</h2>
      <p class="small muted">${survived ? `It outlasted ${plural(n, 'rule', 'rules')}.` : esc(ko.set.rounds[out].text)}</p>`;
    const next = Econ.knockoutContinent(Econ.shiftDay(Econ.utcDay(Date.now()), 1));
    $('koAfter').innerHTML = `
      <div class="eyebrow kosub">The rules</div>
      <ul class="lineup kolist">${recap}</ul>
      <p class="small muted kosub">${sub ? 'Subscriber: play again on any continent.' : `That was today's free game. ${next} is next, after midnight UTC. Subscribers play any continent, harder rules and unlimited games.`}</p>
      <div class="btns">
        ${sub ? '<button type="button" id="koAgain" class="primary">Play again</button>' : '<button type="button" id="koPerks2" class="primary">See subscriber perks</button>'}
        <button type="button" id="koCopy">${ICON('copy')}<span>Copy result</span></button>
        <button type="button" id="koHome" class="text">Back home</button>
      </div><div class="savemsg" id="koMsg" role="status" aria-live="polite"></div>`;
    if ($('koAgain')) $('koAgain').onclick = () => koOpenSetup();
    if ($('koPerks2')) $('koPerks2').onclick = () => showPaywall('upgrade');
    $('koHome').onclick = () => showMenu();
    $('koCopy').onclick = async () => {
      const txt = `Country Knockout, ${ko.cont}: ${plural(n, 'rule', 'rules')}, ${plural(ko.left.length, 'country', 'countries')} left. ${survived ? 'My country made it.' : 'My country was knocked out.'} ${shareUrl()}`.trim();
      setStatus($('koMsg'), (await copyText(txt)) ? 'Copied.' : "Couldn't copy. Try again.", false);
    };
    ($('koAgain') || $('koPerks2')).focus({ preventScroll: true });
  }

  // leaving (Back home, the Menu button, Esc): drop everything Knockout put on screen
  function koReset() {
    if (ko) ko.timers.forEach(clearTimeout);
    ko = null; koStarting = false;
    document.body.classList.remove('kopick'); koHideToast();
    $('ko').classList.add('hidden'); $('koDock').classList.add('hidden'); $('koHud').hidden = true;
  }
  $('koGo').onclick = koAdvance;
  $('koMenu').onclick = openLeave;
  $('koClose').onclick = () => daily ? openLeave() : showMenu();
  $('m-knockout').onclick = koOpenSetup;

  // ============================================================
  // LOST SIGNAL. A mystery country, and clues that arrive one at a time. Guess whenever you like: the fewer clues you need, the better the rating.
  // Not scored, paid or ranked: the economy (player.js) only decides who may start one. The puzzle engine is lostsignal.js (window.LostSignal); the numbers
  // behind the puzzles (clue counts, ratings, circle sizes) are LostSignal.CONFIG. LS_UI holds the numbers for the screens.
  // ============================================================
  const LSG = window.LostSignal, LSC = LSG.CONFIG;
  const LS_UI = {
    flagPalette: [['red', 'red'], ['blue', 'blue'], ['sky', 'light blue'], ['green', 'green'], ['yellow', 'yellow'], ['white', 'white'], ['black', 'black'], ['orange', 'orange']],   // token suffix (--flag-*), name shown
    flagSample: 80, flagTimeoutMs: 3000,             // flag image width read for its colours, and how long to wait for it
    fit: 0.7,                                        // how much of the free area a highlighted clue fills
    margin: { top: 96, topSmall: 132, side: 24, sideSmall: 12, dockGap: 16 },
    labelPx: 13,                                     // names drawn on highlighted countries, in screen px
    circleAlpha: 0.22,
    sonar: { startMs: 700, zoomS: 2.6, pulses: 3, pulseS: 0.9, reach: 0.42, ringW: 3, resultMs: 3400 },   // pause before the first ping, seconds the camera takes to close in, pings, seconds a ping takes to fade, fraction of the screen a ping reaches, when the result card appears
    share: { copiedMs: 2000, hit: '🟢', miss: '⬜', maxSquares: 7, site: 'countrees.org', lostLabel: 'Signal Lost' },   // how long the button says Copied!, the squares, the longest row, the link in the text, the label when the clues ran out
    worldFit: 0.92, maxZoomOut: 1.12,
    award: { pointsMs: 250, totalMs: 1000, streakMs: 1700, countMs: 600 }     // on the result card: when the points pop in, when the total counts up, when the streak ticks (ms), and how long a count takes
  };
  let ls = null;                                     // null when Lost Signal is not on screen
  let lsSel = { kind: 'daily', tier: 'standard', region: '' };
  let lsStarting = false, lsFactsCache = null, lsAC = null;
  const lsPtsCache = new Map();

  const lsDay = () => Econ.utcDay(Date.now());
  const lsRegions = () => ECON.continents;
  const lsLast = () => { try { return Econ.lostsignalLast.get(); } catch (e) { return null; } };
  const lsPageIsOpen = () => !$('ls').classList.contains('hidden');
  const lsRating = n => LSG.ratingFor(n);

  // one facts row per playable country, from the same catalog and map shapes the other modes use
  function lsFacts() {
    if (lsFactsCache) return lsFactsCache;
    const rows = [];
    for (const [code, f] of CATALOG.byCode) {
      const d = dataRowOf(f); if (!d) continue;
      const cen = koMain(f).cen;
      rows.push({ code, f, name: d.n, ct: d.ct, sr: d.sr || '', capital: d.c || '', pop: d.p || 0, area: f.area * KO_UI.earthKm * KO_UI.earthKm,
        borders: (d.b || []).filter(k => CATALOG.byCode.has(k)), lat: 90 - cen[1] / K, lon: cen[0] / K - 180, coast: window.Knockout.COAST[code] == null ? null : window.Knockout.COAST[code] });
    }
    return (lsFactsCache = rows);
  }

  // the outline of a country as points no more than ~0.7 degrees apart, so a circle that only clips a border still counts as having land inside
  function lsPoints(f) {
    if (lsPtsCache.has(f)) return lsPtsCache.get(f);
    const pts = [], g = f.geometry, polys = g.type === 'MultiPolygon' ? g.coordinates : [g.coordinates];
    for (const poly of polys) for (const ring of poly) for (let i = 1; i < ring.length; i++) {
      const a = ring[i - 1], b = ring[i], n = Math.max(1, Math.ceil(Math.max(Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1])) / 0.7));
      for (let k = 0; k < n; k++) pts.push([a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n]);
    }
    lsPtsCache.set(f, pts);
    return pts;
  }
  function lsLandIn(code, lat, lon, km) {
    const f = CATALOG.byCode.get(code), c = [lon, lat], r = km / KO_UI.earthKm;
    if (d3.geoContains(f, c)) return true;
    return lsPoints(f).some(p => d3.geoDistance(p, c) < r);
  }

  // The flag's colours, read from the flag image the game already shows: each pixel goes to the nearest colour in the --flag-* palette.
  // Returns [ { name, pct } ] biggest first, or null when the image cannot be read.
  function lsFlag(d) {
    return new Promise(resolve => {
      const img = new Image(), done = v => { clearTimeout(timer); resolve(v); }, timer = setTimeout(() => done(null), LS_UI.flagTimeoutMs);
      img.crossOrigin = 'anonymous';
      img.onerror = () => done(null);
      img.onload = () => {
        try {
          const w = img.naturalWidth, h = img.naturalHeight, cv = document.createElement('canvas'); cv.width = w; cv.height = h;
          const g = cv.getContext('2d'); g.drawImage(img, 0, 0);
          const px = g.getImageData(0, 0, w, h).data, pal = LS_UI.flagPalette.map(([k, name]) => ({ name, rgb: tokRgb('flag-' + k), n: 0 }));
          let total = 0;
          for (let i = 0; i < px.length; i += 4) {
            if (px[i + 3] < 128) continue;
            let best = 0, bd = Infinity;
            for (let j = 0; j < pal.length; j++) { const c = pal[j].rgb, dr = px[i] - c[0], dg = px[i + 1] - c[1], db = px[i + 2] - c[2], dd = dr * dr * 0.3 + dg * dg * 0.59 + db * db * 0.11; if (dd < bd) { bd = dd; best = j; } }
            pal[best].n++; total++;
          }
          const keep = pal.filter(p => total && p.n / total * 100 >= LSC.flag.minPct).sort((a, b) => b.n - a.n);
          const sum = keep.reduce((s, p) => s + p.n, 0);
          if (!keep.length) return done(null);
          const out = keep.map(p => ({ name: p.name, pct: Math.round(p.n / sum * 100) }));
          out[0].pct += 100 - out.reduce((s, p) => s + p.pct, 0);
          done(out);
        } catch (e) { done(null); }
      };
      img.src = flagUrl(d, LS_UI.flagSample);
    });
  }

  // ----- the home row -----
  function lsRefreshRow() {
    const last = lsLast(), best = $('best-lostsignal'), tag = $('lsTag');
    $('md-lostsignal').textContent = 'A mystery country, the same for everyone today. Clues arrive one at a time. Guess when you like: fewer clues, better rating.';
    tag.hidden = isSubscriber(); tag.textContent = '1 free a day';
    if (last) { best.textContent = last.solved ? last.rating : 'Signal lost'; best.classList.remove('none'); }
    else { best.innerHTML = '<span aria-hidden="true">–</span><span class="sr">Not played yet</span>'; best.classList.add('none'); }
  }

  // ----- the setup page -----
  function lsOpenSetup() {
    if (!CATALOG.byCode.size) return;
    lsReset(); koReset();
    if (!isSubscriber()) lsSel = { kind: 'daily', tier: 'standard', region: '' };
    $('menu').classList.add('hidden');
    state = 'menu';
    lsRenderSetup();
    $('ls').classList.remove('hidden');
    $('ls').scrollTop = 0;
    $('lsStart').focus();
  }
  function lsRenderSetup() {
    const sub = isSubscriber(), day = lsDay(), last = lsLast(), T = LSC.tiers[lsSel.tier];
    $('lsKicker').textContent = lsSel.kind === 'daily' ? `Lost Signal · Puzzle ${Econ.lostsignalNumber(day)}` : 'Lost Signal · Random country';
    $('lsTitle').textContent = 'Find the lost signal.';
    const lock = ICON('lock') + 'Subscribers';
    const btn = (attr, val, pressed, name, meta, open) => { const sm = open ? meta : lock; return `<button type="button" class="kobtn${open ? '' : ' locked'}" data-${attr}="${val}" aria-pressed="${pressed}"><span>${name}</span>${sm ? `<small>${sm}</small>` : ''}</button>`; };
    const kinds = btn('kind', 'daily', lsSel.kind === 'daily', 'Daily puzzle', 'Same for everyone', true) + btn('kind', 'open', lsSel.kind === 'open', 'Random country', 'Play as often as you like', sub);
    const tiers = btn('tier', 'standard', lsSel.tier === 'standard', 'Standard', `${LSC.tiers.standard.clues} clues, well-known countries`, true) + btn('tier', 'hard', lsSel.tier === 'hard', 'Harder', `${LSC.tiers.hard.clues} clues, any country`, sub);
    const regions = btn('region', '', lsSel.region === '', 'All regions', 'Anywhere in the world', true) + lsRegions().map(r => btn('region', r, lsSel.region === r, r, '', sub)).join('');
    const ladder = LSC.rating.map((r, i, a) => { const from = i ? a[i - 1].max + 1 : 1, label = r.max === Infinity ? from + '+' : from === r.max ? String(from) : from + '-' + r.max; return `<li><span class="n">${label}</span><span class="nm">${r.name}</span></li>`; }).join('');
    const played = last && last.day === day && last.daily;
    $('lsBody').innerHTML = `
      <p class="lead">A mystery country${lsSel.kind === 'daily' ? ', the same for everyone today' : ''}. Clues arrive one at a time. Guess whenever you like: a wrong guess costs you the next clue, and the fewer clues you need, the better your rating.</p>
      <div class="kofield"><div class="eyebrow" id="lsKindLabel">Puzzle</div><div class="kopick" id="lsKinds" role="group" aria-labelledby="lsKindLabel">${kinds}</div></div>
      <div class="kofield"><div class="eyebrow" id="lsTierLabel">Difficulty</div><div class="kopick" id="lsTiers" role="group" aria-labelledby="lsTierLabel">${tiers}</div></div>
      ${lsSel.kind === 'open' ? `<div class="kofield"><div class="eyebrow" id="lsRegionLabel">Region</div><div class="kopick" id="lsRegions" role="group" aria-labelledby="lsRegionLabel">${regions}</div></div>` : ''}
      <div class="kofield"><div class="eyebrow">Ratings</div><ul class="lineup kolist" aria-label="Ratings by clues used">${ladder}</ul></div>
      <div class="btns koaction"><button type="button" id="lsStart" class="primary big">Start listening</button></div>
      <p class="small muted kofield" id="lsAccess">${sub ? 'Subscriber: random countries, harder difficulty, every region, and as many puzzles as you like.' : `Free: one puzzle a day, and it is the daily puzzle. Subscribers get unlimited replays, harder difficulty and every region.${played ? ` Today you got ${esc(last.solved ? last.rating : 'Signal lost')}.` : ''}`}</p>
      ${sub ? '' : '<div class="btns koperks"><button type="button" id="lsPerks" class="text">See subscriber perks</button></div>'}`;
    const pick = (id, attr, key) => { $(id).onclick = e => {
      const b = e.target.closest('[data-' + attr + ']'); if (!b) return;
      const allowed = sub || (attr === 'kind' && b.dataset.kind === 'daily') || (attr === 'tier' && b.dataset.tier === 'standard') || (attr === 'region' && b.dataset.region === '');
      if (!allowed) return showPaywall('locked', null, 'lostsignal-open');
      lsSel[key] = b.dataset[attr]; if (attr === 'kind' && lsSel.kind === 'daily') { lsSel.tier = 'standard'; lsSel.region = ''; }
      lsRenderSetup(); const on = $(id) && $(id).querySelector('[aria-pressed="true"]'); if (on) on.focus();
    }; };
    pick('lsKinds', 'kind', 'kind'); pick('lsTiers', 'tier', 'tier'); if ($('lsRegions')) pick('lsRegions', 'region', 'region');
    $('lsStart').onclick = lsRequestStart;
    if ($('lsPerks')) $('lsPerks').onclick = () => showPaywall('upgrade');
  }

  // A puzzle only starts once PlayerBackend.startRun says yes (free: today's puzzle, once a UTC day; subscribers: anything).
  function lsRequestStart() {
    if (lsStarting) return;
    const sub = isSubscriber(), kind = sub ? lsSel.kind : 'daily', tier = sub && kind === 'open' ? lsSel.tier : 'standard', vk = sub && kind === 'open' ? 'lostsignal-open' : 'lostsignal-daily', btn = $('lsStart');
    lsStarting = true; setBusy(btn, true);
    PB.startRun({ mode: 'lostsignal', variant: vk, daily: false, runId: newRunId() })
      .then(g => {
        if (!g.ok) { lsStarting = false; setBusy(btn, false); return showPaywall(g.reason, g, g.reason === 'ls-daily' ? 'lostsignal-daily' : vk); }
        return lsBegin(vk, kind, tier, kind === 'open' ? lsSel.region : '').then(() => { lsStarting = false; setBusy(btn, false); refreshUsage(); });
      })
      .catch(e => { lsStarting = false; setBusy(btn, false); console.error(e); setMapStatus("Couldn't start a puzzle. Check your connection and try again.", true); });
  }

  // ----- playing -----
  async function lsBegin(vk, kind, tier, region, inRun) {
    const facts = lsFacts(), isDaily = kind === 'daily', day = inRun ? daily.date : lsDay();
    let target, puzzle;
    try {
      target = LSG.pickTarget(facts, tier, isDaily ? day : null, isDaily ? null : region || null);
      const flag = await lsFlag(dataRowOf(target.f));
      puzzle = LSG.build(facts, target, tier, isDaily ? LSG.seeded('lostsignal-clues:' + day) : Math.random, { landIn: lsLandIn, flag });
    } catch (e) { console.error(e); showMenu(); setMapStatus("Couldn't build a puzzle. Reload the page to try again.", true); return; }
    ls = { vk, daily: isDaily, day, tier, region, target, puzzle, n: 1, total: puzzle.clues.length, guesses: [], phase: 'play', solved: false, focus: -1, circles: new Map(), worldVis: 0, sonarAt: 0, timers: [], inRun: !!inRun };
    if (lsVisual(puzzle.clues[0])) ls.focus = 0;
    mode = 'lostsignal'; koReset();
    if (!inRun) { daily = null; variant = null; rs = null; }
    completed = new Map(); missedMap = new Map(); wrongFlash.clear(); hiF = null; ringHint = null;
    state = 'playing'; resetCameraState();
    if (!inRun) track('game_started', { mode: vk, tier, region: region || null });
    document.body.classList.add('freecam');
    $('ls').classList.add('hidden'); $('menu').classList.add('hidden'); $('end').classList.add('hidden'); $('hud').hidden = true;
    $('lsHud').hidden = false;
    lsFrame(true);
    lsRender();
  }

  // frame the map: the whole world, or what a clue highlights, in the space between the HUD and the dock
  function lsFree() {
    const M = LS_UI.margin, small = cw < 700, dock = $('lsDock').getBoundingClientRect(), top = small ? M.topSmall : M.top, side = small ? M.sideSmall : M.side;
    const bottom = $('lsDock').classList.contains('hidden') ? 0 : ch - dock.top + M.dockGap;
    return { top, side, freeW: Math.max(120, cw - side * 2), freeH: Math.max(120, ch - top - bottom) };
  }
  function lsFit(x0, x1, y0, y1, fit) {
    const F = lsFree(), bw = Math.max(40, x1 - x0), bh = Math.max(40, y1 - y0), scale = Math.min(F.freeW / bw, F.freeH / bh) * fit;
    const vis = Math.min(2400, Math.max(220, Math.max(ch, cw * 9 / 16) / scale)), real = Math.max(ch, cw * 9 / 16) / vis;
    return { vis, x: (x0 + x1) / 2, y: (y0 + y1) / 2 + (ch / 2 - (F.top + F.freeH / 2)) / real };
  }
  function lsBoundsOf(codes) {
    const pts = [], by = ls.byCode || (ls.byCode = new Map(lsFacts().map(r => [r.code, r])));
    for (const c of codes) { const b = koMain(by.get(c).f).bounds, ref = koMain(by.get(codes[0]).f).cen[0]; pts.push([ref + wrapDX(b[0][0] - ref), b[0][1]], [ref + wrapDX(b[1][0] - ref), b[1][1]]); }
    return [Math.min(...pts.map(p => p[0])), Math.max(...pts.map(p => p[0])), Math.min(...pts.map(p => p[1])), Math.max(...pts.map(p => p[1]))];
  }
  function lsFrame(jump, clueIx) {
    if (!ls) return;
    let g;
    const clue = clueIx != null && clueIx >= 0 ? ls.puzzle.clues[clueIx] : null;
    if (clue && clue.show && clue.show.codes) { const [a, b, c, d] = lsBoundsOf(clue.show.codes); g = lsFit(a, b, c, d, LS_UI.fit); }
    else if (clue && clue.show && clue.show.circle) {
      const k = clue.show.circle, r = k.km / KO_UI.earthKm * 180 * K, cx = (k.lon + 180) * K, cy = (90 - k.lat) * K;
      g = lsFit(cx - r * 1.3, cx + r * 1.3, cy - r, cy + r, LS_UI.fit);
    } else g = lsFit(0, W, 0, H, LS_UI.worldFit);
    if (!clue) ls.worldVis = g.vis;
    visHT = g.vis;
    if (jump) { visH = g.vis; cam.x = g.x; cam.y = g.y; camGoal = null; } else camGoal = { x: g.x, y: g.y, t: 1.4 };
  }
  addEventListener('resize', () => { if (ls && ls.phase === 'play') lsFrame(true, ls.focus); });
  const lsMaxVis = () => Math.max(1000, ls ? ls.worldVis * LS_UI.maxZoomOut : 0);

  // the dock: the clues so far, the guess box, the next-clue button
  const lsVisual = c => !!(c.show && (c.show.codes || c.show.circle));
  function lsClueEl(c, i) {
    const li = document.createElement('li');
    li.className = i === ls.n - 1 ? 'new' : '';
    const n = document.createElement('span'); n.className = 'n'; n.textContent = i + 1;
    const body = document.createElement('div'); body.className = 'lstext';
    const t = document.createElement('span'); t.textContent = c.text; body.appendChild(t);
    if (c.note) { const s = document.createElement('small'); s.textContent = c.note; body.appendChild(s); }
    if (c.show && c.show.flag) {
      const bar = document.createElement('div'); bar.className = 'lsflag'; bar.setAttribute('role', 'img');
      bar.setAttribute('aria-label', c.show.flag.map(p => `${p.name} ${p.pct} percent`).join(', '));
      for (const p of c.show.flag) {
        const seg = document.createElement('span'), key = LS_UI.flagPalette.find(x => x[1] === p.name)[0], rgb = tokRgb('flag-' + key);
        seg.style.flexGrow = p.pct; seg.style.background = `rgb(${rgb[0]}, ${rgb[1]}, ${rgb[2]})`;
        seg.style.color = rgb[0] * 0.3 + rgb[1] * 0.59 + rgb[2] * 0.11 > 140 ? C.ink : C.paper100;
        seg.textContent = p.pct >= 8 ? p.pct + '%' : ''; seg.title = `${p.name} ${p.pct}%`;
        bar.appendChild(seg);
      }
      body.appendChild(bar);
    }
    if (lsVisual(c)) {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'lsrow' + (i === ls.focus ? ' on' : ''); b.setAttribute('aria-pressed', i === ls.focus);
      b.setAttribute('aria-label', `Clue ${i + 1}: ${c.text} Show on the map.`);
      b.appendChild(n); b.appendChild(body); li.appendChild(b);
      b.onclick = () => { ls.focus = i; lsRender(true); lsFrame(false, i); };
    } else { li.appendChild(n); li.appendChild(body); }
    return li;
  }
  function lsRender(keepScroll) {
    const P = ls.puzzle, list = $('lsClues'), top = list.scrollTop;
    $('lsDock').classList.remove('hidden');
    $('lsRound').textContent = `Clue ${ls.n} of ${ls.total} · ${lsRating(ls.n)} if you get it now`;
    list.innerHTML = '';
    P.clues.slice(0, ls.n).forEach((c, i) => list.appendChild(lsClueEl(c, i)));
    list.scrollTop = keepScroll ? top : list.scrollHeight;
    $('lsStat').innerHTML = `<span>Clue <span class="num">${ls.n}/${ls.total}</span></span><span class="chip">${esc(lsRating(ls.n))}</span>`;
    $('lsNext').disabled = ls.n >= ls.total;
    $('lsNext').textContent = ls.n >= ls.total ? 'No more clues' : 'Reveal the next clue';
    $('lsPlay').hidden = false; $('lsDone').hidden = true; list.hidden = false;
    requestAnimationFrame(() => { if (ls && ls.phase === 'play') lsFrame(false, ls.focus); });
  }
  function lsRevealNext(why) {
    if (ls.n >= ls.total) return;
    ls.n += 1;
    const c = ls.puzzle.clues[ls.n - 1];
    if (lsVisual(c)) ls.focus = ls.n - 1;
    lsRender();
    $('lsIn').focus();
    if (why) $('lsMsg').textContent = why;
  }

  function lsMsg(text, bad) { const m = $('lsMsg'); m.className = 'qline' + (bad ? ' err' : ''); m.innerHTML = (bad ? ICON('alert') : '') + esc(text); }
  function lsSubmit(text) {
    if (!ls || ls.phase !== 'play') return;
    const d = matchCountry(text), inp = $('lsIn');
    const bad = m => { inp.classList.remove('shake'); void inp.offsetWidth; inp.classList.add('shake'); lsMsg(m, true); inp.setAttribute('aria-invalid', 'true'); lsAC.refresh(true); };
    if (!d) return bad("That isn't a country on our list. Pick one of the suggestions.");
    if (ls.guesses.includes(d.k)) return bad(`${d.n} is already crossed off.`);
    inp.removeAttribute('aria-invalid'); lsAC.clear();
    if (d.k === ls.target.code) return lsFinish(true);
    ls.guesses.push(d.k);
    if (ls.n >= ls.total) return lsFinish(false);
    lsRevealNext(`${d.n} isn't it. Clue ${ls.n + 1} unlocked.`);
  }

  // ----- the reveal: sonar pings from the country while the camera closes in, then the result card -----
  function lsFinish(solved) {
    ls.phase = 'done'; ls.solved = solved; state = 'done';
    $('lsClues').hidden = true; $('lsPlay').hidden = true;
    const rating = solved ? lsRating(ls.n) : null, calm = prefersReduced(), S = LS_UI.sonar;
    $('lsRound').textContent = solved ? 'Signal located' : 'Signal lost';
    $('lsStat').innerHTML = `<span>${solved ? `Found in <span class="num">${ls.n}</span> ${ls.n === 1 ? 'clue' : 'clues'}` : 'Out of clues'}</span>` + (rating ? `<span class="chip">${esc(rating)}</span>` : '');
    if (!ls.inRun) {                                                                                         // a round of the daily run leaves Lost Signal's own stats and limit alone
      Econ.lostsignalLast.set({ day: ls.day, daily: ls.daily, solved, clues: ls.n, rating, tier: ls.tier, at: Date.now() });
      track('lostsignal_finished', { solved, clues: ls.n, tier: ls.tier, daily: ls.daily });
      const points = solved ? LSG.pointsFor(ls.n) : 0, before = Econ.lostsignalStats.get().points;
      const res = Econ.lostsignalStats.record({ day: lsDay(), solved, rating, clues: ls.n, points });          // points and the streak, once per puzzle
      ls.award = { points, before, total: res.stats.points, streak: res.streak, newDay: res.newDay };
    }
    const g = (() => { const [a, b, c, d] = lsBoundsOf([ls.target.code]); return lsFit(a, b, c, d, 0.55); })();
    ls.sonarAt = calm ? 0 : performance.now();
    if (calm) { visHT = visH = g.vis; cam.x = g.x; cam.y = g.y; camGoal = null; }
    else ls.timers.push(setTimeout(() => { if (!ls) return; visHT = g.vis; camGoal = { x: g.x, y: g.y, t: S.zoomS }; }, S.startMs));
    ls.timers.push(setTimeout(() => { if (ls) lsResult(rating); }, calm ? 0 : S.resultMs));
  }
  // the spoiler-free text: no country name, only how many clues it took
  function lsShareText(rating) {
    const H = LS_UI.share, n = ls.n, hit = ls.solved ? n : ls.total, width = Math.max(H.maxSquares, ls.total);
    const grid = H.hit.repeat(Math.min(hit, width)) + H.miss.repeat(Math.max(0, width - hit));
    const head = ls.daily ? `Lost Signal 🌍 Puzzle #${Econ.lostsignalNumber(ls.day)}` : 'Lost Signal 🌍 Random puzzle';
    return [`${head} · ${ls.solved ? rating : H.lostLabel}`, grid,
      `${ls.solved ? `Got it in ${plural(n, 'clue', 'clues')}` : 'Signal lost, ran out of clues'} · ${H.site}`].join('\n');
  }
  function lsResult(rating) {
    const t = ls.target, d = dataRowOf(t.f), n = ls.n;
    $('lsRound').textContent = ls.solved ? 'Signal located' : 'Signal lost';
    const num = ls.daily ? `Lost Signal ${Econ.lostsignalNumber(ls.day)}` : 'Lost Signal';
    const sub = isSubscriber(), next = ls.daily ? 'Tomorrow brings a new puzzle.' : '';
    if (ls.inRun) {                                                   // a round of the daily run: show the answer, then on to the next round
      const last = daily.idx >= daily.modes.length - 1;
      $('lsDone').hidden = false;
      $('lsDone').innerHTML = `
        <div class="lsresult">${d ? `<img class="koflag lsbig" src="${flagUrl(d, 80)}" srcset="${flagUrl(d, 160)} 2x" alt="" width="80" height="53">` : ''}
          <div><h2>${esc(t.name)}</h2><p class="small muted">Capital: ${esc(t.capital)}</p></div></div>
        <p class="lsverdict">${ls.solved ? `<span class="chip">${esc(rating)}</span> found in ${plural(n, 'clue', 'clues')}.` : 'The signal was lost. It was ' + esc(t.name) + '.'}</p>
        <div class="btns"><button type="button" id="lsNextRound" class="primary">${last ? 'See results' : 'Next round'}</button></div>`;
      $('lsNextRound').onclick = () => dailyExtraDone(t.name, ls.solved ? (ls.total - n + 1) / ls.total : 0, ls.solved);
      requestAnimationFrame(() => { if (ls && ls.phase === 'done') { const gl = lsFitDone(); camGoal = { x: gl.x, y: gl.y, t: 0.8 }; visHT = gl.vis; } });
      $('lsNextRound').focus({ preventScroll: true });
      return;
    }
    $('lsDone').hidden = false;
    $('lsDone').innerHTML = `
      <div class="lsresult">${d ? `<img class="koflag lsbig" src="${flagUrl(d, 80)}" srcset="${flagUrl(d, 160)} 2x" alt="" width="80" height="53">` : ''}
        <div><h2>${esc(t.name)}</h2><p class="small muted">Capital: ${esc(t.capital)}</p></div></div>
      <p class="lsverdict">${ls.solved ? `<span class="chip">${esc(rating)}</span> found in ${plural(n, 'clue', 'clues')}.` : 'The signal was lost. It was ' + esc(t.name) + '.'} ${esc(next)}</p>
      <div class="lsaward" id="lsAward">
        <div class="lspts"><span class="chip lspill" id="lsPts">+0</span><span class="small muted">${ls.solved ? 'points' : 'No points this time'}</span></div>
        <div class="lsstats"><span>Total <b class="num" id="lsTotal">${ls.award.before.toLocaleString()}</b></span><span class="lsflame" id="lsFlame">${ICON('flame', 'fill')}<span><b class="num" id="lsStreak">${Math.max(0, ls.award.streak - (ls.award.newDay ? 1 : 0))}</b>-day streak</span></span></div>
      </div>
      <div class="btns">
        ${sub ? '<button type="button" id="lsAgain" class="primary">Play again</button>' : '<button type="button" id="lsPerks2" class="primary">See subscriber perks</button>'}
        <button type="button" id="lsCopy">${ICON('share')}<span>Share result</span></button>
        <button type="button" id="lsHome" class="text">Back home</button>
      </div><div class="savemsg" id="lsDoneMsg" role="status" aria-live="polite"></div>`;
    if ($('lsAgain')) $('lsAgain').onclick = () => lsOpenSetup();
    if ($('lsPerks2')) $('lsPerks2').onclick = () => showPaywall('upgrade');
    $('lsHome').onclick = () => showMenu();
    let copiedT = 0;
    $('lsCopy').onclick = async () => {
      const b = $('lsCopy'), ok = await copyText(lsShareText(rating));
      track('share_clicked', { mode: 'lostsignal', solved: ls.solved, clues: n });
      if (!ok) return setStatus($('lsDoneMsg'), "Couldn't copy. Try again.", false);
      b.classList.add('copied'); b.innerHTML = `${ICON('check')}<span>Copied!</span>`;
      clearTimeout(copiedT);
      copiedT = setTimeout(() => { b.classList.remove('copied'); b.innerHTML = `${ICON('share')}<span>Share result</span>`; }, LS_UI.share.copiedMs);
      ls.timers.push(copiedT);
    };
    requestAnimationFrame(() => { if (ls && ls.phase === 'done') { const gl = lsFitDone(); camGoal = { x: gl.x, y: gl.y, t: 0.8 }; visHT = gl.vis; } });
    ($('lsAgain') || $('lsPerks2')).focus({ preventScroll: true });
    lsAnimateAward();
  }
  function lsFitDone() { const [a, b, c, d] = lsBoundsOf([ls.target.code]); return lsFit(a, b, c, d, 0.55); }

  // tap a country: its name
  function lsTap(sx, sy) {
    const f = featureAt(sx, sy);
    if (!f) return hideChip();
    showChip(sx, sy, f.d ? f.d.n : f.label, '', null);
  }

  // drawn by draw(): highlights and circle for the clue being shown, the target and the sonar after the reveal
  function lsPaint(s, stateFill) {
    if (ls.phase === 'done') { stateFill(ls.target.f, ls.solved ? C.correctFill : C.accent, 1); return; }
    const c = ls.focus >= 0 ? ls.puzzle.clues[ls.focus] : null;
    if (!c || !c.show) return;
    if (c.show.codes) {
      const by = ls.byCode || (ls.byCode = new Map(lsFacts().map(r => [r.code, r])));
      for (const code of c.show.codes) stateFill(by.get(code).f, C.accent, 0.6);
      ctx.globalAlpha = 1; ctx.font = `700 ${LS_UI.labelPx / s}px Figtree, Arial, sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.lineJoin = 'round';
      for (const code of c.show.codes) { const f = by.get(code).f, p = koMain(f).cen, name = f.d ? f.d.n : f.label; ctx.lineWidth = 4 / s; ctx.strokeStyle = C.paper100; ctx.strokeText(name, p[0], p[1]); ctx.fillStyle = C.ink; ctx.fillText(name, p[0], p[1]); }
    } else if (c.show.circle) {
      const k = c.show.circle;
      let path = ls.circles.get(ls.focus);
      if (!path) { path = new Path2D(geoPath(d3.geoCircle().center([k.lon, k.lat]).radius(k.km / KO_UI.earthKm * 180 / Math.PI)())); ls.circles.set(ls.focus, path); }
      ctx.globalAlpha = LS_UI.circleAlpha; ctx.fillStyle = k.has ? C.correctFill : C.wrongFill; ctx.fill(path);
      ctx.globalAlpha = 1; ctx.lineWidth = 3 / s; ctx.strokeStyle = k.has ? C.correct : C.wrong; if (!k.has) ctx.setLineDash([12 / s, 8 / s]); ctx.stroke(path); ctx.setLineDash([]);
      const cx = (k.lon + 180) * K, cy = (90 - k.lat) * K; ctx.fillStyle = C.ink; ctx.beginPath(); ctx.arc(cx, cy, 3 / s, 0, 7); ctx.fill();
    }
  }
  function lsSonar(toScr) {
    const S = LS_UI.sonar, t = (performance.now() - ls.sonarAt) / 1000 - S.startMs / 1000;
    if (!ls.sonarAt || t < 0) return;
    const c = koMain(ls.target.f).cen, [x, y] = toScr(cam.x + wrapDX(c[0] - cam.x), c[1]), life = S.pulseS * 1.6, maxR = Math.min(cw, ch) * S.reach;
    for (let k = 0; k < S.pulses; k++) {
      const tk = t - k * S.pulseS; if (tk < 0 || tk > life) continue;
      const p = tk / life, r = Math.max(6, p * maxR);
      ctx.beginPath(); ctx.arc(x, y, r, 0, 7);
      ctx.lineWidth = S.ringW + 2; ctx.strokeStyle = rgba('ink', 0.55 * (1 - p)); ctx.stroke();
      ctx.lineWidth = S.ringW; ctx.strokeStyle = rgba('accent', 1 - p); ctx.stroke();
    }
  }

  // the points pop in, the total counts up, the streak ticks: one after another, each skippable by leaving. Reduced motion: final numbers at once.
  const lsTween = (el, from, to, fmt) => {
    const A = LS_UI.award, t0 = performance.now();
    if (prefersReduced() || from === to) { el.textContent = fmt(to); return; }
    const step = now => { const k = Math.min(1, (now - t0) / A.countMs); el.textContent = fmt(from + (to - from) * (1 - Math.pow(1 - k, 3))); if (k < 1 && ls && ls.phase === 'done') ls.raf = requestAnimationFrame(step); };
    ls.raf = requestAnimationFrame(step);
  };
  function lsAnimateAward() {
    const a = ls.award, A = LS_UI.award, later = (fn, ms) => ls.timers.push(setTimeout(() => { if (ls && ls.phase === 'done') fn(); }, prefersReduced() ? 0 : ms));
    const pts = $('lsPts'), total = $('lsTotal'), streak = $('lsStreak'), flame = $('lsFlame');
    const plus = v => '+' + Math.round(v).toLocaleString(), num = v => Math.round(v).toLocaleString();
    later(() => { if (a.points) { pts.classList.add('pop'); lsTween(pts, 0, a.points, plus); } }, A.pointsMs);
    later(() => lsTween(total, a.before, a.total, num), A.totalMs);
    later(() => { if (a.newDay) { flame.classList.add('pop'); lsTween(streak, a.streak - 1, a.streak, num); } }, A.streakMs);
  }

  // ----- the stats card, from the home screen -----
  const lsStatsIsOpen = () => !$('lsStatsDlg').classList.contains('hidden');
  function lsOpenStats() {
    const s = Econ.lostsignalStats.get(), streak = Econ.lostsignalStats.streak(lsDay());
    $('lsStatsBody').innerHTML = statListHtml([
      ['Total points', s.points.toLocaleString()], ['Streak', plural(streak, 'day', 'days')], ['Longest streak', plural(s.streak.longest, 'day', 'days')],
      ['Puzzles played', s.played], ['Solved', s.solved], ['Best rating', s.fewest == null ? '\u2013' : LSG.ratingFor(s.fewest)]]);
    $('lsStatsDlg').classList.remove('hidden');
    $('lsStatsClose').focus();
  }
  const lsCloseStats = () => { $('lsStatsDlg').classList.add('hidden'); $('openLSStats').focus(); };
  $('openLSStats').onclick = lsOpenStats;
  $('lsStatsClose').onclick = lsCloseStats;
  $('lsStatsDlg').addEventListener('pointerdown', e => { if (e.target === $('lsStatsDlg')) lsCloseStats(); });

  // leaving (Back home, the Menu button, Esc): drop everything Lost Signal put on screen
  function lsReset() {
    if (ls) ls.timers.forEach(clearTimeout);
    if (ls && ls.raf) cancelAnimationFrame(ls.raf);
    ls = null; lsStarting = false;
    $('ls').classList.add('hidden'); $('lsDock').classList.add('hidden'); $('lsHud').hidden = true; $('lsClues').hidden = false;
  }
  lsAC = attachAC($('lsIn'), $('lsAc'), lsSubmit);
  $('lsGo').onclick = () => { const v = $('lsIn').value; if (v.trim()) lsSubmit(v); else lsMsg('Type a country first.', true); };
  $('lsNext').onclick = () => lsRevealNext('');
  $('lsMenu').onclick = () => (ls && ls.phase === 'done' && !ls.inRun) ? showMenu() : openLeave();
  $('lsClose').onclick = () => daily ? openLeave() : showMenu();
  $('m-lostsignal').onclick = lsOpenSetup;

  // ===== Shape Match =====
  // Not scored, paid or ranked by the server: the economy (player.js) only decides who may start one. The game itself is shapematch.js
  // (window.ShapeMatchGame), drawn into the #sm page; this block is the glue: the home row, starting, the daily run step and the events.
  //   shapematch-daily  free: today's five shapes, the same for everyone, once per UTC day
  //   shapematch-open   subscribers: random shapes, unlimited replays
  const SMG = window.ShapeMatchGame;
  let smStarting = false;
  const smDay = () => Econ.utcDay(Date.now());
  const smLast = () => { try { return Econ.shapematchLast.get(); } catch (e) { return null; } };
  const smPageIsOpen = () => !$('sm').classList.contains('hidden');

  function smRefreshRow() {
    const last = smLast(), best = $('best-shapematch'), tag = $('smTag');
    tag.hidden = isSubscriber(); tag.textContent = '1 free a day';
    if (last && last.best != null) { best.textContent = last.best.toLocaleString(); best.classList.remove('none'); }
    else { best.innerHTML = '<span aria-hidden="true">–</span><span class="sr">Not played yet</span>'; best.classList.add('none'); }
  }

  function smReset() {
    if (SMG) SMG.stop();
    smStarting = false;
    $('sm').classList.add('hidden');
  }

  function smRequestStart() {
    if (smStarting || !WORLD) return;
    const sub = isSubscriber(), vk = sub ? 'shapematch-open' : 'shapematch-daily';
    smStarting = true;
    PB.startRun({ mode: 'shapematch', variant: vk, daily: false, runId: newRunId() })
      .then(g => {
        if (!g.ok) { smStarting = false; return showPaywall(g.reason, g, g.reason === 'sm-daily' ? 'shapematch-daily' : vk); }
        smBegin(vk, false); smStarting = false; refreshUsage();
      })
      .catch(e => { smStarting = false; console.error(e); setMapStatus("Couldn't start Shape Match. Check your connection and try again.", true); });
  }

  // vk: the variant. inRun: this is the round of a daily run (one shape, the result goes back to the run)
  function smBegin(vk, inRun) {
    if (!SMG || !WORLD) { showMenu(); setMapStatus("Couldn't start Shape Match. Reload the page to try again.", true); return; }
    const isDaily = vk === 'shapematch-daily', run = !!inRun;
    koReset(); lsReset();
    state = 'menu';                                              // like the Lost Signal and Knockout setup pages: a page over the map, no flying
    $('menu').classList.add('hidden'); $('end').classList.add('hidden'); $('hud').hidden = true;
    $('sm').classList.remove('hidden'); $('sm').scrollTop = 0;
    SMG.begin({
      world: WORLD,
      seed: run ? 'shapematch:run:' + daily.date : isDaily ? 'shapematch:' + smDay() : null,     // the same shapes for everyone on a daily game
      rounds: run ? SMG.config.runRounds : undefined,
      runStep: run, runLast: run && daily.idx >= daily.modes.length - 1,
      onStart: () => { if (!run) track('game_started', { mode: 'shape-match' }); },
      onComplete: r => smComplete(r, isDaily),
      onStepDone: (frac, ok, name) => dailyExtraDone(name, frac, ok),
      onExit: () => run ? openLeave() : showMenu(),
      again: isSubscriber() ? { label: 'Play again', run: smRequestStart } : { label: 'See subscriber perks', run: () => showPaywall('upgrade') },
    });
  }

  // the end screen: the event, and the home row's best score
  function smComplete(r, isDaily) {
    track('game_completed', { mode: 'shape-match', score: r.score });
    const prev = smLast();
    Econ.shapematchLast.set({ score: r.score, best: Math.max(prev && prev.best || 0, r.score), daily: isDaily, at: Date.now() });
    smRefreshRow();
  }
  $('m-shapematch').onclick = smRequestStart;

  mountBars();
  showMenu();
  refreshAccountUi();
  // wait until it is known whether someone is signed in (a returning player has a stored session), then load the right copy of the player
  Auth.ready.then(() => PB.get()).then(p => {
    PL = p; refreshBars(); if (state === 'menu') showMenu();
    refreshAccountUi(); refreshUsage();
    if (Auth.signedIn()) afterSignIn();
    handleReturnParams();
  }).catch(e => console.error(e));

  // ---------- input ----------
  addEventListener('keydown', e => {
    const k = e.code;
    const trap = btns => { e.preventDefault(); const live = btns.filter(b => b && !b.hidden), at = live.indexOf(document.activeElement); live[(at + (e.shiftKey ? -1 : 1) + live.length) % live.length].focus(); };
    if (askIsOpen()) { if (k === 'Escape') { e.preventDefault(); closeAsk(); } else if (k === 'Tab') trap([...$('askBtns').children]); return; }
    if (lsStatsIsOpen()) { if (k === 'Escape') { e.preventDefault(); lsCloseStats(); } else if (k === 'Tab') trap([$('lsStatsClose')]); return; }
    if (signinIsOpen()) { if (k === 'Escape') { e.preventDefault(); pendingPlan = null; closeSignin(); } else if (k === 'Tab') trap([$('signinGoogle'), $('signinEmail'), $('signinEmailGo'), $('signinClose')]); return; }
    if (k === 'Escape' && paywallIsOpen()) { closePaywall(); return; }
    if (pauseIsOpen()) { if (k === 'Escape') { e.preventDefault(); closePause(); } else if (k === 'Tab') trap([$('pauseGo'), $('pauseFinish'), $('pauseLeave'), $('pauseDrop')]); return; }
    if (leaveIsOpen()) {                                       // dialog: Esc keeps playing, Tab stays inside it
      if (k === 'Escape') { e.preventDefault(); closeLeave(); }
      else if (k === 'Tab') { e.preventDefault(); const b = [$('leaveStay'), $('leaveGo')]; b[(b.indexOf(document.activeElement) + (e.shiftKey ? -1 : 1) + 2) % 2].focus(); }
      return;
    }
    if (k === 'Escape' && shareIsOpen()) { if (shareRec) setShareRec(false); else closeShare(); return; }
    if (k === 'Escape' && shopIsOpen()) { closeShop(); return; }
    if (k === 'Escape' && profileIsOpen()) { closeProfile(); return; }
    if (k === 'Escape' && lbIsOpen()) { closeLB(); return; }
    if (k === 'Escape' && dailyIsOpen()) { closeDaily(); return; }
    if (k === 'Escape' && (koPageIsOpen() || lsPageIsOpen() || smPageIsOpen())) { if (daily) openLeave(); else showMenu(); return; }
    if (smPageIsOpen()) return;                                 // Shape Match has its own keys (shapematch.js): no game keys
    if (k === 'Escape' && state !== 'menu') { if (state === 'done' && !(daily && (ko || ls))) showMenu(); else openLeave(); return; }
    if (leaveIsOpen()) return;                                 // the leave dialog is up: no game keys
    if (shareIsOpen() || lbIsOpen() || dailyIsOpen() || profileIsOpen() || shopIsOpen() || paywallIsOpen()) return;  // a full-screen page is up: no game keys
    if (e.target && e.target.tagName === 'INPUT') return;      // typing: leave game keys alone
    if (e.target && e.target.tagName === 'BUTTON' && (k === 'Space' || k === 'Enter')) return;   // let the focused button do its own thing
    if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(k)) e.preventDefault();
    keys.add(k);
    if (e.key === '?') showHelp(true);
    if (k === 'KeyH' && !ko && !ls) useHint();
    if ((k === 'Space' || k === 'Enter') && state === 'success') nextTimer = 0;
    if (k === 'KeyK' && !ko && !ls) giveUp();
    if ((k === 'Space' || k === 'Enter') && state === 'done' && !daily && !ko && !ls) newGame();
  });
  addEventListener('keyup', e => keys.delete(e.code));
  addEventListener('blur', () => keys.clear());
  addEventListener('wheel', e => {
    if (e.target !== canvas && !FLY.has(mode)) return;
    visHT = Math.min(ko ? koMaxVis() : ls ? lsMaxVis() : 1000, Math.max(220, visHT * Math.exp(e.deltaY * 0.001)));
  }, { passive: true });

  // drag to pan + click to pick (map modes); two fingers pinch to zoom
  let pdown = null, pinch = null;
  const ptrs = new Map();                                    // pointers currently down on the canvas
  const zoomable = () => (state === 'playing' || state === 'success') && (FLY.has(mode) || FREECAM.has(mode));
  // analog stick: direction from the anchor, speed from how far the finger is pushed. Past the ring the anchor follows, so the thumb never runs out of room.
  function moveStick(x, y) {
    const s = stick; s.x = x; s.y = y;
    let dx = x - s.ax, dy = y - s.ay, d = Math.hypot(dx, dy);
    if (d > STICK_R) { s.ax += dx / d * (d - STICK_R); s.ay += dy / d * (d - STICK_R); dx = x - s.ax; dy = y - s.ay; d = STICK_R; }
    if (d < STICK_DEAD) { s.mag = 0; return; }
    s.ux = dx / d; s.uy = dy / d;
    s.mag = 0.3 + 0.7 * Math.min(1, (d - STICK_DEAD) / (STICK_R - STICK_DEAD));
  }
  const zoomBy = k => { visHT = Math.min(1000, Math.max(220, visHT * k)); };
  const pair = () => { const [a, b] = [...ptrs.values()]; return { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 }; };
  canvas.addEventListener('contextmenu', e => e.preventDefault());
  canvas.addEventListener('pointerdown', e => {
    if (e.isPrimary) { ptrs.clear(); pinch = null; }              // a first touch means no others are down: forget any lost lift
    ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
    canvas.setPointerCapture(e.pointerId);
    if (ptrs.size === 2 && zoomable() && !(stick && stick.mag)) { pinch = { ...pair(), z: visHT }; pdown = null; steer = null; stick = null; return; }   // a second finger pinches, unless you are mid-steer
    if (ptrs.size > 1) return;
    pdown = { lx: e.clientX, ly: e.clientY, moved: 0 };
    if (FLY.has(mode) && state === 'playing') {
      if (e.pointerType === 'mouse') steer = { x: e.clientX, y: e.clientY };
      else if (e.clientX <= innerWidth * STICK_ZONE) stick = { ax: e.clientX, ay: e.clientY, x: e.clientX, y: e.clientY, ux: 0, uy: 0, mag: 0 };      // the stick is centred where the thumb lands
    }
  });
  canvas.addEventListener('pointermove', e => {
    const p = ptrs.get(e.pointerId);
    if (p) { p.x = e.clientX; p.y = e.clientY; }
    if (pinch && ptrs.size >= 2) {
      const now = pair();
      visHT = Math.min(1000, Math.max(220, pinch.z * pinch.d / now.d));                // fingers apart = closer in
      if (isFreeCam()) { const s = scaleNow(); cam.x -= (now.mx - pinch.mx) / s; cam.y -= (now.my - pinch.my) / s; camGoal = null; }
      pinch.mx = now.mx; pinch.my = now.my;
      return;
    }
    if (!pdown) return;
    if (steer) { steer.x = e.clientX; steer.y = e.clientY; }
    if (stick && e.isPrimary) moveStick(e.clientX, e.clientY);
    const dx = e.clientX - pdown.lx, dy = e.clientY - pdown.ly;
    pdown.lx = e.clientX; pdown.ly = e.clientY; pdown.moved += Math.abs(dx) + Math.abs(dy);
    if (isFreeCam() && pdown.moved > 6) { const s = scaleNow(); cam.x -= dx / s; cam.y -= dy / s; camGoal = null; }
  });
  const liftPointer = (e, click) => {
    const had = ptrs.delete(e.pointerId);
    if (pinch) { if (ptrs.size < 2) pinch = null; pdown = null; steer = null; stick = null; return; }          // the lift that ends a pinch is never a tap
    if (!had) return;
    if (click && pdown && pdown.moved < (e.pointerType === 'mouse' ? 6 : 14)) onMapClick(e.clientX, e.clientY);    // a finger wobbles more than a mouse
    pdown = null; steer = null; stick = null;
  };
  canvas.addEventListener('pointerup', e => liftPointer(e, true));
  canvas.addEventListener('pointercancel', e => liftPointer(e, false));
  $('zoomIn').onclick = () => zoomBy(0.72);
  $('zoomOut').onclick = () => zoomBy(1 / 0.72);

  function inputDir() {
    if (state === 'menu' || state === 'done' || BACKDROP.has(mode)) {      // autopilot loop behind the menu / panels
      return prefersReduced() ? [0, 0] : [Math.cos(menuT * 0.45), Math.sin(menuT * 0.45) * 0.6];
    }
    if (stick) return stick.mag ? [stick.ux * stick.mag, stick.uy * stick.mag] : [0, 0];     // touch: the floating stick
    if (steer) {                                                          // mouse: steer toward the cursor
      const dx = steer.x - planeScr.x, dy = steer.y - planeScr.y, m = Math.hypot(dx, dy);
      if (m > 24) return [dx / m, dy / m];
      return [0, 0];
    }
    const dx = (keys.has('KeyD') || keys.has('ArrowRight') ? 1 : 0) - (keys.has('KeyA') || keys.has('ArrowLeft') ? 1 : 0);
    const dy = (keys.has('KeyS') || keys.has('ArrowDown') ? 1 : 0) - (keys.has('KeyW') || keys.has('ArrowUp') ? 1 : 0);
    const m = Math.hypot(dx, dy);
    return m ? [dx / m, dy / m] : [0, 0];
  }

  // ---------- update ----------
  function update(dt) {
    menuT += dt;
    visH += (visHT - visH) * (1 - Math.exp(-8 * dt));

    const free = isFreeCam();
    const auto = state === 'menu' || state === 'done' || BACKDROP.has(mode);
    const [ix, iy] = free ? [0, 0] : inputDir();
    const has = ix !== 0 || iy !== 0;
    const boosting = canSprint(mode) && (keys.has('ShiftLeft') || keys.has('ShiftRight')) && state !== 'menu';
    sprinting = boosting && state === 'playing';
    boostHold = boosting ? Math.min(BOOST_RAMP_TIME, boostHold + dt) : 0;
    const boost = boosting ? BOOST + BOOST_RAMP * (boostHold / BOOST_RAMP_TIME) : 1;
    const sp = (auto ? 0.55 : 1) * BASE_SPEED * boost;

    // smooth acceleration toward the pressed direction (screen-relative)
    const a = 1 - Math.exp(-(stick ? 6 : 3) * dt);                  // the stick gets a snappier response than the keys
    plane.vx += (ix * sp - plane.vx) * a;
    plane.vy += (iy * sp - plane.vy) * a;

    // plane turns to face where you're steering (or where it's drifting)
    const speed = Math.hypot(plane.vx, plane.vy);
    let want = null;
    if (has) want = Math.atan2(ix, -iy);
    else if (speed > 25) want = Math.atan2(plane.vx, -plane.vy);
    if (want !== null) plane.ang = wrapAngle(plane.ang + wrapAngle(want - plane.ang) * (1 - Math.exp(-(stick ? 12 : 8) * dt)));
    { const da = wrapAngle(plane.ang - prevAng) / Math.max(dt, 1e-3); prevAng = plane.ang; bank += (da - bank) * (1 - Math.exp(-8 * dt)); }

    const mx = plane.vx * dt, my = plane.vy * dt;
    plane.x += mx; plane.y += my;
    if (state === 'playing') { pathLen += Math.hypot(mx, my); roundTime += dt; }

    // world wrap (x) and pole clamp (y)
    let shift = 0;
    if (plane.x < 0) shift = W; else if (plane.x >= W) shift = -W;
    if (shift) {
      plane.x += shift; cam.x += shift;
      for (const p of trail) p.x += shift;          // keep the trail attached across the map edge
      if (trailLast) trailLast.x += shift;
    }
    plane.y = Math.min(H - 4, Math.max(4, plane.y));

    if (free) {
      // pan the map yourself: WASD / arrows (or drag), with an optional gliding goal
      const pxd = (keys.has('KeyD') || keys.has('ArrowRight') ? 1 : 0) - (keys.has('KeyA') || keys.has('ArrowLeft') ? 1 : 0);
      const pyd = (keys.has('KeyS') || keys.has('ArrowDown') ? 1 : 0) - (keys.has('KeyW') || keys.has('ArrowUp') ? 1 : 0);
      if (pxd || pyd) { cam.x += pxd * visH * 0.9 * dt; cam.y += pyd * visH * 0.9 * dt; camGoal = null; }
      if (camGoal) {
        const f = 1 - Math.exp(-4 * dt);
        cam.x += wrapDX(camGoal.x - cam.x) * f; cam.y += (camGoal.y - cam.y) * f;
        camGoal.t -= dt; if (camGoal.t <= 0) camGoal = null;
      }
      cam.x = ((cam.x % W) + W) % W;
      cam.y = Math.min(H, Math.max(0, cam.y));
    } else {
      // camera follows the plane with a little look-ahead
      cam.x = plane.x + wrapDX(cam.x - plane.x);
      const f = 1 - Math.exp(-5 * dt);
      cam.x += (plane.x + plane.vx * 0.3 - cam.x) * f;
      cam.y += (plane.y + plane.vy * 0.3 + camOffsetY() - cam.y) * f;
    }

    // contrail: evenly spaced by distance (not time) and interpolated up to the plane, so it never lags or jumps
    for (const p of trail) p.t += dt;
    if (speed > 40) {
      if (!trailLast) {
        trailLast = { x: plane.x, y: plane.y };
        trail.push({ x: plane.x, y: plane.y, t: 0, id: trailId++ });
      } else {
        const tx = plane.x - trailLast.x, ty = plane.y - trailLast.y;
        const d = Math.hypot(tx, ty);
        const n = Math.floor(d / TRAIL_STEP);
        for (let i = 1; i <= n; i++) {
          const k = i * TRAIL_STEP / d;
          trail.push({ x: trailLast.x + tx * k, y: trailLast.y + ty * k, t: dt * (1 - i / (n + 1)), id: trailId++ });
        }
        if (n) { trailLast.x += tx * n * TRAIL_STEP / d; trailLast.y += ty * n * TRAIL_STEP / d; }
      }
    } else trailLast = null;               // plane is basically stopped: start a fresh trail when it moves again
    const trailLife = curSkin().cfg.contrail.life;                // cosmetic only: how long the contrail lasts
    while (trail.length && trail[0].t > trailLife) trail.shift();
    if (trail.length > SKL.trailPoints) trail.splice(0, trail.length - SKL.trailPoints);

    // round logic
    if (rs && state === 'playing') rs.tick(dt);
    if (persists() && state === 'playing') { saveT += dt; if (saveT >= RUN_CONFIG.resume.saveEverySec) { saveT = 0; saveRun(); } }
    if (state === 'playing') {
      if (FLY.has(mode)) {
        if (reached(target)) succeed();
        else if (mode === 'all' && roundTime >= roundLimit) fail("Time's up");
        else if (mode === 'capital' && roundTime >= roundLimit) failCapital("Time's up");
        else if (isCorr(mode)) {
          checkCorridor();
          if (mode === 'mystery' && state === 'playing') {
            while (clueN < clueSlots.length && roundTime >= CLUE_TIMES[clueN]) nextClue();
            updateClueNote();
          }
        }
      } else if (mode === 'border' && roundTime >= LIMITS.border) finishBorder("Time's up");
    }
    if (state === 'playing' || state === 'success') setClock();
    if (state === 'playing') {                                          // key legend fades after 8s or the first movement; the coach line after 8s
      if ($('help').classList.contains('show')) {
        helpT += dt;
        if (helpT > 8 || ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].some(k => keys.has(k)) || steer || stick) showHelp(false);
      }
      if (coachT > 0) { coachT -= dt; if (coachT <= 0) $('coach').classList.remove('show'); }
    }
    if (state === 'success') {
      nextTimer -= dt;
      if (nextTimer <= 0) advance();
    }
    if (toastTimer > 0 && state === 'playing') {
      toastTimer -= dt;
      if (toastTimer <= 0) $('toast').classList.remove('show', 'miss');
    }
    for (const [fe, v] of completed) if (v < 1) completed.set(fe, Math.min(1, v + dt * 3));
    for (const [fe, v] of missedMap) if (v < 1) missedMap.set(fe, Math.min(1, v + dt * 3));
    danger += (dangerT - danger) * (1 - Math.exp(-10 * dt));
    crashFlash = Math.max(0, crashFlash - dt * 1.2);
    crashShake = Math.max(0, crashShake - dt);
    for (const [fe, v] of wrongFlash) { if (v - dt <= 0) wrongFlash.delete(fe); else wrongFlash.set(fe, v - dt); }
  }

  // ============================================================
  // SKINS: how the plane, contrail and boost look. Drawing only.
  // Nothing in here reads or writes position, speed, collision, turning or scoring, so a skin can never change how the game plays.
  // The game, the shop previews and the share card all draw through paintPlane, paintTrail and paintBoost.
  // ============================================================
  const SK = window.SKINS_CONFIG, SKL = SK.limits;
  const hexRgb = h => { const v = parseInt(h.slice(1), 16); return [v >> 16 & 255, v >> 8 & 255, v & 255]; };
  const tokRgb = n => hexRgb(tok(n));
  const rgbaOf = (rgb, a) => `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${a})`;
  const hash01 = n => { n = Math.imul((n | 0) ^ ((n | 0) >>> 16), 2246822507); n = Math.imul(n ^ (n >>> 13), 3266489909); n ^= n >>> 16; return (n >>> 0) / 4294967296; };
  const validSkinId = id => SK.skins.some(k => k.id === id) ? id : SK.defaultId;       // never trust a stored skin id
  const skinMeta = id => SK.skins.find(k => k.id === validSkinId(id));
  const viewNow = () => PL.view || { subscriber: false, skin: SK.defaultId, owned: [SK.defaultId] };

  // colour and alpha at position x (0..1 along the trail) from a list of stops
  function stopsAt(stops, x) {
    let lo = stops[0], hi = stops[stops.length - 1];
    for (let i = 0; i < stops.length - 1; i++) if (x >= stops[i][0] && x <= stops[i + 1][0]) { lo = stops[i]; hi = stops[i + 1]; break; }
    const t = clampN((x - lo[0]) / ((hi[0] - lo[0]) || 1), 0, 1), a = tokRgb(lo[1]), b = tokRgb(hi[1]);
    return [[0, 1, 2].map(i => Math.round(a[i] + (b[i] - a[i]) * t)), lo[2] + (hi[2] - lo[2]) * t];
  }

  const skinCache = new Map();
  function compileSkin(id) {
    id = validSkinId(id);
    let sk = skinCache.get(id);
    if (sk) return sk;
    const cfg = SK.skins.find(k => k.id === id), P = cfg.plane, T = cfg.contrail, B = SKL.bands, shape = SK.shapes[P.shape];
    sk = { id, cfg, shape, path: new Path2D(shape.d), body: tok(P.body), edge: tok(P.edge), lights: tok(P.lights), stripe: P.stripe ? tok(P.stripe) : null,
      glow: P.glow ? { css: rgbaOf(tokRgb(P.glow.color), P.glow.alpha), blur: P.glow.blur } : null,
      shimmer: T.shimmer || null, sparkRgb: T.sparks ? T.sparks.colors.map(tokRgb) : null, boostRgb: cfg.boost.colors.map(tokRgb),
      passes: T.passes.map(ps => {
        const rgb = [], alpha = [];
        for (let k = 0; k < B; k++) { const x = (k + 0.5) / B, [c, a] = stopsAt(ps.stops, x); rgb.push(c); alpha.push(a * Math.pow(1 - x, T.fadePow)); }
        return { w: ps.w, lat: ps.lat || 0, offset: ps.offset || null, shimmer: !!ps.shimmer, rgb, alpha };
      }) };
    skinCache.set(id, sk);
    return sk;
  }
  let curKey = null, curObj = null;
  function curSkin() {                                       // the skin in effect right now, from the player's derived view
    const id = validSkinId(viewNow().skin);
    if (id !== curKey) { curKey = id; curObj = compileSkin(id); }
    return curObj;
  }
  const skinNow = () => curSkin().id;

  // ---- plane: drawn at the origin of the current transform, nose up ----
  function paintPlane(c, sk, lw, shadow) {
    if (shadow) { c.fillStyle = rgba('ink', .25); c.fill(sk.path); return; }
    if (sk.glow) { c.shadowColor = sk.glow.css; c.shadowBlur = sk.glow.blur; }
    c.fillStyle = sk.body; c.fill(sk.path);
    c.shadowBlur = 0; c.shadowColor = 'transparent';
    c.lineWidth = 1.5 * lw; c.strokeStyle = sk.edge; c.lineJoin = 'round'; c.stroke(sk.path);
    if (sk.stripe) { c.strokeStyle = sk.stripe; c.lineWidth = 2.4; c.lineCap = 'round'; c.beginPath(); c.moveTo(0, sk.shape.stripe[0]); c.lineTo(0, sk.shape.stripe[1]); c.stroke(); c.lineCap = 'butt'; }
    c.lineWidth = 1.2; c.fillStyle = sk.lights; c.strokeStyle = sk.edge;                    // nav lights on the wing tips
    for (const [x, y] of sk.shape.lights) { c.beginPath(); c.arc(x, y, 2.8, 0, 7); c.fill(); c.stroke(); }
  }

  // ---- contrail: points are oldest first. xs, ys in canvas px, ts = age in seconds, ids = a stable id per point (for sparks) ----
  function bandPaths(n, xs, ys, ts, life, lat, jump) {
    const B = SKL.bands, out = new Array(B).fill(null);
    for (let i = 1; i < n; i++) {
      const x0 = xs[i - 1], y0 = ys[i - 1], dx = xs[i] - x0, dy = ys[i] - y0;
      if (Math.abs(dx) + Math.abs(dy) > jump) continue;                    // a jump (the map edge): break the line
      const a = (ts[i - 1] + ts[i]) / (2 * life);
      if (a >= 1 || a < 0) continue;
      const k = Math.min(B - 1, (a * B) | 0), p = out[k] || (out[k] = new Path2D());
      let ox = 0, oy = 0;
      if (lat) { const m = Math.hypot(dx, dy) || 1; ox = -dy / m * lat; oy = dx / m * lat; }
      p.moveTo(x0 + ox, y0 + oy); p.lineTo(x0 + dx + ox, y0 + dy + oy);
    }
    return out;
  }
  function paintTrail(c, n, xs, ys, ts, ids, sk, time, scale, jump) {
    if (n < 2) return;
    const T = sk.cfg.contrail, B = SKL.bands, cache = new Map();
    c.save(); c.lineCap = 'round'; c.lineJoin = 'round';
    for (const ps of sk.passes) {
      const lat = ps.lat * scale;
      let paths = cache.get(lat);
      if (!paths) { paths = bandPaths(n, xs, ys, ts, T.life, lat, jump); cache.set(lat, paths); }
      for (let k = 0; k < B; k++) {
        const pth = paths[k]; if (!pth) continue;
        const x = (k + 0.5) / B;
        let a = ps.alpha[k];
        if (ps.shimmer && sk.shimmer) {                                      // a faint sweep running along the trail
          const m = sk.shimmer, ph = (((x * m.waves - time * m.speed) % 1) + 1) % 1;
          a *= m.base + m.gain * Math.max(0, 1 - Math.abs(ph - 0.5) / m.width);
        }
        if (a < 0.01) continue;
        c.strokeStyle = rgbaOf(ps.rgb[k], Math.min(1, a));
        c.lineWidth = Math.max(0.6, T.width * ps.w * (1 - T.taper * x) * scale);
        if (ps.offset) { c.save(); c.translate(ps.offset[0] * scale, ps.offset[1] * scale); c.stroke(pth); c.restore(); }
        else c.stroke(pth);
      }
    }
    if (T.sparks && sk.sparkRgb) {                                           // embers drift off every few points. Capped by SKINS_CONFIG.limits.sparks.
      const S = T.sparks;
      let drawn = 0;
      for (let i = n - 1; i >= 0 && drawn < SKL.sparks; i--) {
        const id = ids[i];
        if (id % S.every) continue;
        const a = ts[i] / T.life;
        if (a >= 1) continue;
        const ang = hash01(id) * 6.2832, d = S.drift * a * scale * (0.4 + hash01(id + 7919));
        c.fillStyle = rgbaOf(sk.sparkRgb[((id / S.every) | 0) % sk.sparkRgb.length], (1 - a) * 0.9);
        c.beginPath(); c.arc(xs[i] + Math.cos(ang) * d, ys[i] + Math.sin(ang) * d, Math.max(0.5, S.size * scale * (1 - a * 0.6)), 0, 7); c.fill();
        drawn++;
      }
    }
    c.restore();
  }

  // ---- boost: drawn behind the plane, at the origin of a transform already rotated to the plane's heading ----
  function paintBoost(c, sk, time, scale) {
    const B = sk.cfg.boost, col = sk.boostRgb, L = B.length, flick = hash01(Math.floor(time * 30));
    c.save(); c.lineCap = 'round';
    if (B.kind === 'streaks') {
      [[-16, 0.68], [0, 1], [16, 0.68]].forEach(([dx, f], i) => {
        const off = 34 + hash01(Math.floor(time * 30) * 3 + i) * 10, len = L * f;
        if (B.glow) { c.strokeStyle = rgbaOf(col[0], B.glow * 0.3); c.lineWidth = 10; c.beginPath(); c.moveTo(dx, off); c.lineTo(dx, off + len); c.stroke(); }
        c.strokeStyle = rgbaOf(col[1], 0.3); c.lineWidth = 5; c.beginPath(); c.moveTo(dx + 1, off + 2); c.lineTo(dx + 1, off + len + 2); c.stroke();
        c.strokeStyle = rgbaOf(col[0], 1); c.lineWidth = 3; c.beginPath(); c.moveTo(dx, off); c.lineTo(dx, off + len); c.stroke();
      });
    } else if (B.kind === 'flame') {                                         // afterburner: a flickering teardrop
      const f = 0.82 + 0.18 * flick, y0 = 28, y1 = y0 + L * f;
      const g = c.createLinearGradient(0, y0, 0, y1);
      g.addColorStop(0, rgbaOf(col[0], 0.95)); g.addColorStop(0.45, rgbaOf(col[1], 0.85)); g.addColorStop(1, rgbaOf(col[2], 0));
      c.shadowColor = rgbaOf(col[1], B.glow); c.shadowBlur = 16 * B.glow;
      c.fillStyle = g; c.beginPath(); c.moveTo(-8, y0); c.quadraticCurveTo(-6, y0 + L * 0.5 * f, 0, y1); c.quadraticCurveTo(6, y0 + L * 0.5 * f, 8, y0); c.closePath(); c.fill();
      c.shadowBlur = 0;
      c.fillStyle = rgbaOf(col[0], 1); c.beginPath(); c.moveTo(-3.5, y0); c.quadraticCurveTo(-2, y0 + L * 0.3 * f, 0, y0 + L * 0.55 * f); c.quadraticCurveTo(2, y0 + L * 0.3 * f, 3.5, y0); c.closePath(); c.fill();
    } else if (B.kind === 'rings') {                                         // stealth: soft rings spreading from the plane
      for (let i = 0; i < 3; i++) {
        const ph = (time * 1.4 + i / 3) % 1;
        c.strokeStyle = rgbaOf(col[i % col.length], (1 - ph) * 0.55 * Math.max(0.3, B.glow + 0.4)); c.lineWidth = 2.2 * (1 - ph * 0.6);
        c.beginPath(); c.arc(0, 4, 18 + ph * L * 0.55, 0, 7); c.stroke();
      }
    }
    c.restore();
  }

  // ---- a looping flight on a dark map: the shop previews, the share card and the share image all use this ----
  const darkMaps = new Map();
  function darkMap(w, h) {
    const key = w + 'x' + h;
    let cv = darkMaps.get(key);
    if (cv) return cv;
    cv = document.createElement('canvas'); cv.width = w; cv.height = h;
    const c = cv.getContext('2d');
    c.fillStyle = tok('dark-map'); c.fillRect(0, 0, w, h);
    if (!landPath) return cv;                                // map not loaded yet: plain dark, and not cached
    const k = Math.max(w / W, h / H);
    c.save(); c.translate((w - W * k) / 2, (h - H * k) * 0.35); c.scale(k, k);
    c.fillStyle = rgba('paper-100', .1); c.fill(landPath);
    c.strokeStyle = rgba('paper-100', .07); c.lineWidth = 1 / k; c.stroke(bordersPath);
    c.restore();
    c.strokeStyle = rgba('paper-100', .06); c.lineWidth = 1; c.beginPath();
    for (let x = w / 6; x < w; x += w / 6) { c.moveTo(x, 0); c.lineTo(x, h); }
    for (let y = h / 4; y < h; y += h / 4) { c.moveTo(0, y); c.lineTo(w, y); }
    c.stroke();
    darkMaps.set(key, cv);
    return cv;
  }
  const sceneBuf = { xs: new Float32Array(1024), ys: new Float32Array(1024), ts: new Float32Array(1024), ids: new Int32Array(1024) };
  // o: { lane (0..1 height of the flight line), amp (swerve, fraction of height), scale (plane size per 100 px of height), noBg }
  function drawSkinScene(c, w, h, id, time, o = {}) {
    const sk = compileSkin(id), P = SK.preview, T = sk.cfg.contrail;
    c.save();
    if (!o.noBg) c.drawImage(darkMap(w, h), 0, 0);
    const lane = o.lane == null ? 0.5 : o.lane, amp = o.amp == null ? P.amplitude : o.amp, scale = h * (o.scale || P.planeScale) / 100;
    const at = tm => {
      const ph = ((tm % P.period) + P.period) % P.period / P.period;
      return { x: w * (0.08 + 0.84 * ph), y: h * lane + Math.sin(ph * 6.2832) * h * amp, ph, dy: Math.cos(ph * 6.2832) * h * amp * 6.2832, dx: w * 0.84 };
    };
    const now = at(time), n = Math.min(sceneBuf.xs.length, Math.floor(T.life / P.pointGap));
    for (let k = 0; k < n; k++) {                                            // oldest first
      const age = (n - 1 - k) * P.pointGap, tm = time - age, p = at(tm);
      sceneBuf.xs[k] = p.x; sceneBuf.ys[k] = p.y; sceneBuf.ts[k] = age; sceneBuf.ids[k] = Math.round(tm / P.pointGap);
    }
    paintTrail(c, n, sceneBuf.xs, sceneBuf.ys, sceneBuf.ts, sceneBuf.ids, sk, time, scale * (o.trailScale || P.trailScale), Math.max(40, w * 0.25));
    const ang = Math.atan2(now.dx, -now.dy);
    c.save(); c.translate(now.x + 8 * scale, now.y + 12 * scale); c.rotate(ang); c.scale(scale, scale); paintPlane(c, sk, 1, true); c.restore();
    c.translate(now.x, now.y); c.rotate(ang); c.scale(scale, scale);
    if (now.ph > P.boostFrom && now.ph < P.boostTo) paintBoost(c, sk, time, 1);
    paintPlane(c, sk, 1 / scale, false);
    c.restore();
  }

  // a small inline icon for a skin: its plane shape in its body colour, with a stub of its contrail core colour behind it
  function skinIcon(id) {
    const sk = compileSkin(id), core = sk.cfg.contrail.passes.filter(p => p.w === 1).pop() || sk.cfg.contrail.passes[sk.cfg.contrail.passes.length - 1];
    const trailTok = core.stops[Math.min(1, core.stops.length - 1)][1];
    return `<svg class="skinico" viewBox="-34 -36 68 112" role="img" aria-label="${esc(sk.cfg.name)} skin"><line x1="0" y1="40" x2="0" y2="72" stroke="var(--${trailTok})" stroke-width="7" stroke-linecap="round" opacity=".85"/>` +
      `<path d="${sk.shape.d}" fill="var(--${sk.cfg.plane.body})" stroke="var(--${sk.cfg.plane.edge})" stroke-width="3" stroke-linejoin="round"/></svg>`;
  }

  // ---------- drawing ----------
  const gameBuf = { xs: new Float32Array(SKL.trailPoints + 8), ys: new Float32Array(SKL.trailPoints + 8), ts: new Float32Array(SKL.trailPoints + 8), ids: new Int32Array(SKL.trailPoints + 8) };
  let bank = 0, prevAng = 0;              // smoothed turn rate: the plane banks into turns (a squeeze on the wings, via transform only)

  function drawPlane(px, py, ang) {
    const sc = Math.min(1.25, Math.max(0.8, cw / 1300));
    const sq = 1 - Math.min(0.3, Math.abs(bank) * 0.1);
    const sk = curSkin();                                            // the equipped skin: colours and shape only
    ctx.save();
    ctx.translate(px + 8, py + 12); ctx.rotate(ang); ctx.scale(sc * sq, sc);
    paintPlane(ctx, sk, 1, true);
    ctx.restore();
    ctx.save();
    ctx.translate(px, py); ctx.rotate(ang); ctx.scale(sc * sq, sc);
    paintPlane(ctx, sk, 1 / (sc * sq), false);
    ctx.restore();
  }

  // an arrow pointing at (ang), tip at the origin of the current transform
  function drawArrow(alpha) {
    ctx.save(); ctx.globalAlpha = alpha;
    ctx.fillStyle = C.accent; ctx.strokeStyle = C.ink; ctx.lineWidth = 2; ctx.lineJoin = 'round';
    ctx.beginPath(); ctx.moveTo(0, -18); ctx.lineTo(16, 14); ctx.lineTo(0, 6); ctx.lineTo(-16, 14); ctx.closePath();
    ctx.fill(); ctx.stroke(); ctx.restore();
  }

  function draw() {
    const s = scaleNow();
    const free = isFreeCam();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // ocean, lightening very slightly toward the centre
    ctx.fillStyle = C.ocean; ctx.fillRect(0, 0, cw, ch);
    const og = ctx.createRadialGradient(cw / 2, ch / 2, 0, cw / 2, ch / 2, Math.max(cw, ch) * 0.7);
    og.addColorStop(0, rgba('paper-100', 0.09)); og.addColorStop(1, rgba('paper-100', 0));
    ctx.fillStyle = og; ctx.fillRect(0, 0, cw, ch);

    if (crashShake > 0) { const k = crashShake / 0.2; ctx.translate((Math.random() - 0.5) * 12 * k, (Math.random() - 0.5) * 12 * k); }   // 200ms crash shake

    const left = cam.x - cw / 2 / s, right = cam.x + cw / 2 / s;
    ctx.save();
    ctx.translate(cw / 2 - cam.x * s, ch / 2 - cam.y * s);
    ctx.scale(s, s);

    // graticule: faint cream lines
    ctx.strokeStyle = rgba('paper-100', .16); ctx.lineWidth = 1 / s;
    ctx.beginPath();
    for (let lon = -180; lon <= 180; lon += 30) { const x = (lon + 180) * K; for (let o = -W; o <= W; o += W) { ctx.moveTo(x + o, 0); ctx.lineTo(x + o, H); } }
    for (let lat = -60; lat <= 60; lat += 30) { const y = (90 - lat) * K; ctx.moveTo(left - 20, y); ctx.lineTo(right + 20, y); }
    ctx.stroke();

    const pulse = prefersReduced() ? 0.5 : 0.5 + 0.5 * Math.sin(menuT * 5);
    const stateFill = (fe, fill, a) => {                  // every state fill gets a 2px ink stroke
      ctx.globalAlpha = a; ctx.fillStyle = fill; ctx.fill(fe.path);
      ctx.lineWidth = 2 / s; ctx.strokeStyle = C.ink; ctx.lineJoin = 'round'; ctx.stroke(fe.path);
      if (fe.area < 1e-4) {                                // tiny country: add a visible marker dot
        ctx.beginPath(); ctx.arc(fe.cen[0], fe.cen[1], 7 / s, 0, 7); ctx.fill(); ctx.stroke();
      }
    };
    const mutedFill = (fe, v) => {                        // All Countries: a missed country is a muted marker, never hazard red
      ctx.globalAlpha = v * 0.6; ctx.fillStyle = C.ink3; ctx.fill(fe.path);
      ctx.globalAlpha = v; ctx.lineWidth = 2 / s; ctx.strokeStyle = C.ink; ctx.lineJoin = 'round'; ctx.stroke(fe.path);
      const r = 7 / s; ctx.lineWidth = 2.5 / s; ctx.beginPath();
      ctx.moveTo(fe.cen[0] - r, fe.cen[1] - r); ctx.lineTo(fe.cen[0] + r, fe.cen[1] + r); ctx.moveTo(fe.cen[0] + r, fe.cen[1] - r); ctx.lineTo(fe.cen[0] - r, fe.cen[1] + r); ctx.stroke();
    };
    const sdZones = plan => {                             // Sudden Death: the wall along the closed part of the gap border (no aura around the red countries)
      ctx.lineJoin = 'round'; ctx.lineCap = 'round'; ctx.globalAlpha = 1;
      const trace = w => { ctx.beginPath(); w.forEach((q, i) => i ? ctx.lineTo(q[0], q[1]) : ctx.moveTo(q[0], q[1])); ctx.stroke(); };
      ctx.strokeStyle = C.wrongFill; ctx.lineWidth = 4 / s;
      plan.walls.forEach(trace);
    };
    for (const ox of [-W, 0, W]) {
      if (ox + W < left || ox > right) continue;
      ctx.save();
      ctx.translate(ox, 0);
      ctx.fillStyle = C.land; ctx.fill(landPath);
      if (ko && ko.dim) { ctx.globalAlpha = KO_UI.dimAlpha; ctx.fillStyle = C.ocean; ctx.fill(ko.dim); ctx.globalAlpha = 1; }      // Knockout: countries outside the continent sink into the sea
      ctx.strokeStyle = rgba('ink', .25); ctx.lineWidth = 0.9 / s; ctx.lineJoin = 'round';
      ctx.stroke(bordersPath);
      if (hiF) stateFill(hiF, C.accent, 1);               // target = amber
      if (ls) lsPaint(s, stateFill);                      // Lost Signal: the clue's highlights or circle, then the target
      if (ko && ko.phase === 'pick') {                   // Knockout: hover previews, the pick is solid amber
        if (ko.hover && !(ko.pick && ko.pick.f === ko.hover)) stateFill(ko.hover, C.accent, 0.5);
        if (ko.pick) stateFill(ko.pick.f, C.accent, 1);
      }
      if (cor && cor.sd) sdZones(cor.sd);
      else if (cor && zoneGrow() > 0) {                    // Chill, sprinting: a pulsing band around each red country
        ctx.lineJoin = 'round'; ctx.globalAlpha = 1; ctx.strokeStyle = rgba('wrong-fill', .3 + .25 * pulse); ctx.lineWidth = zoneGrow() * 2;
        for (const r of cor.reds) ctx.stroke(r.path);
        ctx.strokeStyle = rgba('wrong', .45 + .45 * pulse); ctx.lineWidth = 3 / s;
        for (const r of cor.reds) ctx.stroke(r.path);
      }
      for (const [fe, v] of completed) stateFill(fe, C.correctFill, v);
      for (const [fe, v] of missedMap) { if (mode === 'all') mutedFill(fe, v); else stateFill(fe, C.wrongFill, v); }
      for (const [fe, v] of wrongFlash) stateFill(fe, C.wrongFill, Math.min(1, v * 1.4));
      ctx.globalAlpha = 1;
      if (ko && missedMap.size) {                          // Knockout: an X on every knocked-out country, so the red is never the only signal
        const r = KO_UI.crossRadius / s;
        ctx.strokeStyle = C.ink; ctx.lineWidth = KO_UI.crossWidth / s; ctx.lineCap = 'round'; ctx.beginPath();
        for (const [fe, v] of missedMap) if (v > 0.6) { const c = koMain(fe).cen; ctx.moveTo(c[0] - r, c[1] - r); ctx.lineTo(c[0] + r, c[1] + r); ctx.moveTo(c[0] + r, c[1] - r); ctx.lineTo(c[0] - r, c[1] + r); }
        ctx.stroke();
      }
      if (ko && ko.pick && ko.phase !== 'pick') {          // Knockout: your country keeps an amber outline, standing or out
        const pf = ko.pick.f, pc = koMain(pf).cen;
        ctx.lineJoin = 'round'; ctx.strokeStyle = C.accent; ctx.lineWidth = 6 / s; ctx.stroke(pf.path);
        ctx.strokeStyle = C.ink; ctx.lineWidth = 2 / s; ctx.stroke(pf.path);
        if (pf.area < 1e-4) { ctx.strokeStyle = C.accent; ctx.lineWidth = 4 / s; ctx.beginPath(); ctx.arc(pc[0], pc[1], 13 / s, 0, 7); ctx.stroke(); }
      }
      if (cor && hint && mode === 'corridor' && state === 'playing' && !cor.sd) {     // hint: show the safe gap (Sudden Death only points at the target)
        ctx.globalAlpha = 0.45 + 0.2 * pulse; ctx.fillStyle = C.accent; ctx.fill(cor.gap.path);
        ctx.globalAlpha = 1; ctx.setLineDash([14 / s, 9 / s]); ctx.lineWidth = 3 / s; ctx.strokeStyle = C.ink;
        ctx.stroke(cor.gap.path); ctx.setLineDash([]);
      }
      if (ringHint && hint) {
        ctx.setLineDash([14 / s, 9 / s]); ctx.lineWidth = 3 / s; ctx.strokeStyle = C.ink;
        ctx.beginPath(); ctx.arc(ringHint.x, ringHint.y, ringHint.r * (0.97 + 0.03 * pulse), 0, 7); ctx.stroke();
        ctx.setLineDash([]);
      }
      ctx.restore();
    }
    ctx.restore();

    const toScr = (x, y) => [(x - cam.x) * s + cw / 2, (y - cam.y) * s + ch / 2];
    if (ls && ls.sonarAt) lsSonar(toScr);                  // Lost Signal: the sonar pings over the target

    if (!free) {
      // contrail: the equipped skin's gradient trail, drawn in age bands (a ceiling on points keeps it cheap)
      const skin = curSkin(), tn = Math.min(trail.length, gameBuf.xs.length);
      for (let i = 0; i < tn; i++) { const q = trail[i]; gameBuf.xs[i] = (q.x - cam.x) * s + cw / 2; gameBuf.ys[i] = (q.y - cam.y) * s + ch / 2; gameBuf.ts[i] = q.t; gameBuf.ids[i] = q.id; }
      paintTrail(ctx, tn, gameBuf.xs, gameBuf.ys, gameBuf.ts, gameBuf.ids, skin, menuT, 1, SKL.jumpPx);

      const [px, py] = toScr(plane.x, plane.y);
      planeScr.x = px; planeScr.y = py;

      // boost: the equipped skin's speed effect behind the plane
      if (state === 'playing' && canSprint(mode) && (keys.has('ShiftLeft') || keys.has('ShiftRight')) && Math.hypot(plane.vx, plane.vy) > BASE_SPEED * 1.2) {
        ctx.save(); ctx.translate(px, py); ctx.rotate(plane.ang);
        paintBoost(ctx, curSkin(), menuT, 1);
        ctx.restore();
      }

      // hint arrow, and the t=0 cue in Corridor: which way the target is
      const cueOn = mode === 'corridor' && state === 'playing' && roundTime < 8 && !(cor && cor.sd && !CC.startCue);
      if ((hint && state === 'playing' && FLY.has(mode)) || cueOn) {
        const c = geoPath.centroid(target);
        const dx = wrapDX(c[0] - plane.x), dy = c[1] - plane.y;
        ctx.save();
        ctx.translate(px, py); ctx.rotate(Math.atan2(dx, -dy)); ctx.translate(0, -105);
        drawArrow(hint ? 1 : Math.min(1, (8 - roundTime) / 2));
        ctx.restore();
      }

      // touch steering: the stick, drawn under the thumb and away from the plane
      if (stick && state === 'playing') {
        const dx = stick.x - stick.ax, dy = stick.y - stick.ay, d = Math.hypot(dx, dy) || 1, k = Math.min(1, d / STICK_R);
        ctx.save(); ctx.lineWidth = 3;
        ctx.beginPath(); ctx.arc(stick.ax, stick.ay, STICK_R, 0, 7);
        ctx.fillStyle = rgba('paper-100', .16); ctx.fill(); ctx.strokeStyle = rgba('paper-100', .8); ctx.stroke();
        ctx.beginPath(); ctx.arc(stick.ax + dx / d * k * STICK_R, stick.ay + dy / d * k * STICK_R, 22, 0, 7);
        ctx.fillStyle = rgba('paper-100', .9); ctx.fill(); ctx.strokeStyle = rgba('ink', .7); ctx.stroke();
        ctx.restore();
      }

      drawPlane(px, py, plane.ang);
    }

    // hazard: a flat red frame at the screen edge when skimming a red country, and a flash on a crash
    const lvl = Math.max(danger * (0.55 + 0.25 * pulse), crashFlash * 0.8);
    if (lvl > 0.01) {
      ctx.strokeStyle = rgba('wrong-fill', Math.min(0.9, lvl)); ctx.lineWidth = 16;
      ctx.strokeRect(8, 8, cw - 16, ch - 16);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawMini(s, free);
  }

  function drawMini(s, free) {
    if (mini.hidden || document.body.classList.contains('mini-collapsed')) return;
    const k = mini.width / W;
    mctx.drawImage(miniBg, 0, 0);
    const hideTarget = (mode === 'mystery' || isSD()) && state === 'playing';        // the minimap mustn't give away where the target is (the hint does that)
    if (!hideTarget) {
      mctx.fillStyle = C.correctFill;
      for (const [fe, v] of completed) if (v > 0.5) { mctx.save(); mctx.scale(k, k); mctx.fill(fe.path); mctx.restore(); }
      mctx.fillStyle = mode === 'all' ? C.ink3 : C.wrongFill;
      for (const [fe, v] of missedMap) if (v > 0.5) { mctx.save(); mctx.scale(k, k); mctx.fill(fe.path); mctx.restore(); }
    }
    const vw = cw / s * k, vh = ch / s * k;
    mctx.strokeStyle = C.paper100; mctx.lineWidth = 2;
    const cx = (((cam.x % W) + W) % W) * k, cy = cam.y * k;
    mctx.strokeRect(cx - vw / 2, cy - vh / 2, vw, vh);
    if (!free) {
      mctx.fillStyle = C.accent; mctx.strokeStyle = C.ink; mctx.lineWidth = 2;
      mctx.beginPath(); mctx.arc(plane.x * k, plane.y * k, 6, 0, 7); mctx.fill(); mctx.stroke();
    }
  }

  // ---------- loop ----------
  let last = performance.now();
  function frame(now) {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    if (!paused) update(dt);
    draw();
    requestAnimationFrame(frame);
  }

  // leaving mid-game asks first, and freezes the round while you decide
  const leaveIsOpen = () => !$('leave').classList.contains('hidden');
  function setPaused(on) {
    paused = on;
    if (rs) { if (on) rs.pause(); else rs.resume(); }
    if (on) { keys.clear(); steer = null; stick = null; setBoostLatch(false); } else last = performance.now();
  }
  function openLeave() {
    if (state !== 'playing' && state !== 'success' && !smPageIsOpen()) return;
    if (persists()) return openPause();                          // All Countries has a real pause menu, and the run is kept
    $('leaveText').textContent = daily
      ? `You're on round ${daily.idx + 1} of ${daily.modes.length}. If you leave, this run isn't saved and your score so far is lost.`
      : ko ? 'Leave this game? It ends here, and a free game stays used for today.' : ls ? 'Leave this puzzle? It ends here, and a free puzzle stays used for today.'
      : `Your ${variant ? variant.name + ' (' + variant.tag + ')' : MODE_NAMES[mode]} score so far (${isSD() ? plural(rs.progress, 'round', 'rounds') + ' survived' : score.toLocaleString() + ' pts'}) is lost if you leave.`;
    setPaused(true);
    $('leave').classList.remove('hidden');
    $('leaveStay').focus();
  }
  function closeLeave() { $('leave').classList.add('hidden'); setPaused(false); }

  // pause menu (All Countries): clocks stop and the map is hidden behind an opaque screen
  const pauseIsOpen = () => !$('pause').classList.contains('hidden');
  function openPause() {
    setPaused(true);
    const rows = [['Found', `${found}/${allTotal}`], ['Missed', missed.length], ['Time', fmtTime(rs.elapsed)]];
    if (rs.limitedLives) rows.push(['Lives left', `${rs.lives.cur}/${rs.lives.max}`]);
    if (rs.limitedHints) rows.push(['Hints left', `${rs.hints.cur}/${rs.hints.max}`]);
    $('pauseStats').innerHTML = statListHtml(rows);
    saveRun();
    $('pause').classList.remove('hidden');
    $('pauseGo').focus();
  }
  function closePause() { $('pause').classList.add('hidden'); setPaused(false); }
  $('pauseGo').onclick = closePause;
  $('pauseFinish').onclick = () => { closePause(); endRunNow(); };
  $('pauseLeave').onclick = () => { saveRun(); closePause(); showMenu(); };          // saved: the home screen offers Resume run
  $('pauseDrop').onclick = () => { clearSaved(); closePause(); showMenu(); };
  $('leaveBtn').onclick = openLeave;
  $('leaveStay').onclick = closeLeave;
  $('leaveGo').onclick = () => { closeLeave(); showMenu(); };
  addEventListener('beforeunload', e => {                        // closing or reloading mid-game warns, except where the run is saved and can be resumed
    if (persists()) return saveRun();
    if (state === 'playing' || state === 'success') { e.preventDefault(); e.returnValue = ''; }
  });
  addEventListener('pagehide', saveRun);
  document.addEventListener('visibilitychange', () => { if (document.hidden) saveRun(); });
  function setMapStatus(msg, err) { const el = $('mapStatus'); el.textContent = msg || ''; el.classList.toggle('err', !!err); }
  $('errRetry').onclick = () => location.reload();
  $('rankNext').onclick = () => { if (state === 'success') nextTimer = 0; };
  // Boost: hold it, or double-tap to keep it on until the next tap
  function setBoostLatch(on) {
    boostLatched = on;
    const b = $('touchBoost');
    b.classList.toggle('latched', on); b.setAttribute('aria-pressed', String(on)); b.textContent = on ? 'Boost on' : 'Boost';
    if (on) keys.add('ShiftLeft'); else keys.delete('ShiftLeft');
  }
  $('touchBoost').addEventListener('pointerdown', e => {
    e.preventDefault();
    if (boostLatched) { setBoostLatch(false); lastBoostDown = 0; return; }
    const now = performance.now();
    if (now - lastBoostDown < 350) { setBoostLatch(true); lastBoostDown = 0; return; }
    lastBoostDown = now; keys.add('ShiftLeft');
  });
  for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) $('touchBoost').addEventListener(ev, () => { if (!boostLatched) keys.delete('ShiftLeft'); });
  $('touchHint').onclick = useHint;
  let giveUpArm = 0;
  $('touchGiveUp').onclick = () => {                         // it costs a round, so a stray tap only arms it
    const b = $('touchGiveUp');
    if (!giveUpArm) { b.textContent = 'Sure?'; giveUpArm = setTimeout(() => { giveUpArm = 0; b.textContent = 'Give up'; }, 2200); return; }
    clearTimeout(giveUpArm); giveUpArm = 0; b.textContent = 'Give up'; giveUp();
  };
  $('touchbar').addEventListener('contextmenu', e => e.preventDefault());
  // the on-screen keyboard: lift the docked inputs above it where the browser does not resize the page itself (iOS)
  if (window.visualViewport) {
    const vv = visualViewport, setKb = () => document.documentElement.style.setProperty('--kb', (vv.scale > 1.02 ? 0 : Math.max(0, Math.round(innerHeight - vv.height - vv.offsetTop))) + 'px');
    vv.addEventListener('resize', setKb); vv.addEventListener('scroll', setKb); setKb();
  }
  $('shapeIn').addEventListener('focus', () => setTimeout(() => $('shapeIn').scrollIntoView({ block: 'center', behavior: 'smooth' }), 300));
  $('shapeAc').classList.toggle('up', COARSE());           // suggestions open upward on a phone, clear of the keyboard
  $('miniToggle').onclick = () => {
    const off = document.body.classList.toggle('mini-collapsed');
    $('miniToggle').textContent = off ? 'Show minimap' : 'Hide minimap'; $('miniToggle').setAttribute('aria-pressed', String(!off));
  };
  // ---------- pilot (offline video renders only) ----------
  // window.__PILOT__ is only ever set by output/wildcard/record.js, before the page loads. Live play never sets it, so none of this is reachable.
  // It reads game state and plans a safe route with the game's own geometry; all input still goes through real touch events.
  if (window.__PILOT__) {
    window.__PILOT__.api = {
      snap: () => ({ state, mode, round, roundTime, visH, visHT, cw, ch, scale: scaleNow(), plane: { x: plane.x, y: plane.y, vx: plane.vx, vy: plane.vy }, cam: { x: cam.x, y: cam.y }, score, close: cor ? cor.close : 0, near: !!(cor && cor.near) }),
      round: () => target && { target: { name: target.label, cen: target.cen }, reds: cor ? cor.reds.map(f => ({ name: f.label, cen: f.cen })) : [], gap: cor ? { name: cor.gap.label, cen: cor.gap.cen } : null },
      // a route from the plane into the target that keeps `margin` world px off every red country (A* on a grid, then straightened)
      route: margin => {
        const reds = cor ? cor.reds : [], S = [plane.x, plane.y], T = [plane.x + wrapDX(target.cen[0] - plane.x), target.cen[1]];
        const bad = (x, y) => reds.some(f => inCountry(f, x, y) || edgeDist(f, x, y, margin) < margin);
        if (!reds.length) return [S, T];
        const C = 8, x0 = Math.min(S[0], T[0]) - 260, y0 = Math.max(8, Math.min(S[1], T[1]) - 260), nx = Math.ceil((Math.abs(S[0] - T[0]) + 520) / C), ny = Math.ceil((Math.min(H - 8, Math.max(S[1], T[1]) + 260) - y0) / C);
        const blockedC = new Map(), isB = (i, j) => { const k = j * nx + i; let b = blockedC.get(k); if (b === undefined) { b = bad(x0 + i * C, y0 + j * C); blockedC.set(k, b); } return b; };
        const inT = new Map(), tgt = (i, j) => { const k = j * nx + i; let b = inT.get(k); if (b === undefined) { b = inCountry(target, x0 + i * C, y0 + j * C); inT.set(k, b); } return b; };
        const si = Math.round((S[0] - x0) / C), sj = Math.round((S[1] - y0) / C), g = new Map([[sj * nx + si, 0]]), from = new Map(), open = [[0, si, sj]], h = (i, j) => Math.hypot(x0 + i * C - T[0], y0 + j * C - T[1]) / C;
        let end = null;
        while (open.length && !end) {
          let m = 0; for (let q = 1; q < open.length; q++) if (open[q][0] < open[m][0]) m = q; const [, i, j] = open.splice(m, 1)[0];
          if (tgt(i, j)) { end = [i, j]; break; }
          for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) {
            const a = i + di, b = j + dj; if (a < 0 || b < 0 || a >= nx || b >= ny || isB(a, b)) continue;
            const ng = g.get(j * nx + i) + (di && dj ? 1.414 : 1), k = b * nx + a;
            if (!g.has(k) || ng < g.get(k)) { g.set(k, ng); from.set(k, [i, j]); open.push([ng + h(a, b), a, b]); }
          }
        }
        if (!end) return null;
        const pts = []; for (let c = end; c; c = from.get(c[1] * nx + c[0])) pts.push([x0 + c[0] * C, y0 + c[1] * C]); pts.reverse();
        const clear = (a, b) => { const n = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 5); for (let k = 0; k <= n; k++) if (bad(a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n)) return false; return true; };
        const out = [pts[0]]; let at = 0;
        while (at < pts.length - 1) { let nxt = pts.length - 1; while (nxt > at + 1 && !clear(pts[at], pts[nxt])) nxt--; out.push(pts[nxt]); at = nxt; }
        return out;
      },
    };
  }

  document.body.classList.add('maploading');
  Loading.showAfter(RUN_CONFIG.mapLoad.showLoadingAfterMs);
  document.querySelectorAll('#menu button.moderow').forEach(b => { b.disabled = true; });
  resize();
  loadWorld().then(w => {
    try { prep(w); requestAnimationFrame(frame); }
    finally { Loading.hide(); document.body.classList.remove('maploading'); }   // whatever prep does, the loading screen always comes down
    document.querySelectorAll('#menu button.moderow').forEach(b => { b.disabled = false; });
    setBusy($('openDaily'), false);
    refreshFirstVisit();
    setMapStatus('');
  }).catch(e => { console.error(e); Loading.hide(); setBusy($('openDaily'), false); $('err').style.display = 'block'; });
})();
