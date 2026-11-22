/*
 * Shape Match: drag a country silhouette onto a Mercator world map.
 * Runs two ways with the same code: standalone at /shapematch (shapematch.html, random shapes, loads its own map), and inside the
 * game (index.html, game.js): game.js calls ShapeMatchGame.begin({ world, ... }) and the engine draws into the #sm page.
 * Uses the same map file, facts table (data.js) and silhouette rule as Shape Guesser.
 *
 * The piece is the country at its true place on the map, re-anchored to the pointer and scaled by
 * cos(true latitude) / cos(pointer latitude): Mercator stretches distances by 1 / cos(latitude), so dragging north grows
 * the shape and dragging south shrinks it. Dropped on its true place the scale is exactly 1 and it overlays the map.
 */
(function () {
  'use strict';

  // every tunable number lives here
  const SM_CONFIG = {
    rounds: 5,
    runRounds: 1,                                 // shapes in a daily run: its Shape Match step is one shape
    attempts: 3,                                  // drops per country before it is revealed
    minArea: 6e-4,                                // steradians. Shape Guesser uses 3e-4; smaller countries are too tiny to drop on a phone
    // the strip of the Mercator map that is shown fills the room the screen leaves above the tray: between a tight window (small screens in landscape)
    // and the whole map up to `full` degrees. The projection is never stretched, only more or less of it is shown.
    lat: { tightTop: 72, tightBottom: -52, full: 85, fullBottom: -58 },   // fullBottom stops short of Antarctica, which is left off the map
    mapPad: 16,                                   // air left under the tray (px)
    maxScale: 6,                                  // clamp on the piece scale near the poles
    snap: { minFrac: 0.03, sizeFrac: 0.6 },       // snap radius = max(minFrac of map width, sizeFrac of the shape's larger side)
    tapPx: 10,                                    // a release that moved less than this is a tap, not a drop
    grabPx: 30,                                   // minimum grab circle around the piece
    touchLiftPx: 44,                              // on touch the piece rides above the finger so it stays visible
    keyStepPx: 8, keyBigStepPx: 32,
    tray: { gap: 12, minH: 96, maxH: 150, hFrac: 0.17, pad: 12, labelH: 22, radius: 10, maxFit: 4 },   // the slot under the map where each piece waits (px)
    anim: { snapMs: 220, backMs: 260 },
    score: { base: 600, accuracy: 400, attemptMult: [1, 0.6, 0.3] },
    washMs: 3000,                                 // experimental direction wash length
    toastMs: 3200,                                // how long the wrong-drop banner stays over the map
    earthKm: 6371,
    maxMapPx: 1100,
  };
  const SC = SM_CONFIG.score;
  const MAX_PER = SC.base + SC.accuracy;

  const $ = id => document.getElementById(id);
  const tok = n => getComputedStyle(document.documentElement).getPropertyValue('--' + n).trim();
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const rad = d => d * Math.PI / 180;
  const merc = deg => Math.log(Math.tan(Math.PI / 4 + rad(deg) / 2));
  const prefersReduced = () => window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;

  const C = {};
  const cv = $('smCv'), ctx = cv.getContext('2d');

  let world = null, pool = [];
  let W = 0, H = 0, MH = 0, TR = null, dpr = 1, proj = null, pathFn = null, base = null, landDrawn = false;
  let game = null;                    // { order, i, score, results, tries, state }
  let piece = null;                   // the piece in play
  let placed = [];                    // finished countries drawn on the map
  let drag = null;                    // { id, ox, oy, sx, sy } while a pointer holds the piece
  let anim = null, raf = 0, animGen = 0, opts = {}, colorsReady = false;

  // ---------- data ----------
  async function loadWorld() {
    for (const u of ['https://cdn.jsdelivr.net/npm/world-atlas@2/countries-50m.json',
                     'https://cdn.jsdelivr.net/npm/world-atlas@2/countries-110m.json']) {
      const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 15000);
      try { const r = await fetch(u, { signal: ctl.signal }); if (r.ok) return await r.json(); } catch (e) { /* try the next */ } finally { clearTimeout(timer); }
    }
    throw new Error('no map');
  }

  // same join as game.js prep(): map shapes get their facts row by ISO numeric id
  function buildPool(w) {
    const feats = topojson.feature(w, w.objects.countries).features;
    const byId = new Map();
    for (const d of (window.COUNTRY_DATA || [])) if (d.i) byId.set(d.i, d);
    const out = [];
    for (const f of feats) {
      const d = f.id != null ? byId.get(String(f.id).padStart(3, '0')) : null;
      if (!d || !d.s) continue;
      if (!d.f) d.f = f;                                            // inside the game the join is already done (d.f is the game's feature)
      if (d.f.area == null) d.f.area = d3.geoArea(d.f);
      if (d.f.area >= SM_CONFIG.minArea && out.indexOf(d) < 0) out.push(d);
    }
    return out.sort((a, b) => (a.k < b.k ? -1 : a.k > b.k ? 1 : 0));   // a fixed order, so a seeded shuffle gives everyone the same shapes
  }

  // same rule as game.js shapeFeature(): the main landmass plus nearby big islands, so remote territories do not drag the shape
  const shapeCache = new Map();
  function shapeFeature(f) {
    if (shapeCache.has(f)) return shapeCache.get(f);
    let out = f;
    if (f.geometry.type === 'MultiPolygon') {
      const polys = f.geometry.coordinates.map(c => ({ type: 'Polygon', coordinates: c }));
      const areas = polys.map(p => d3.geoArea(p));
      const iMax = areas.indexOf(Math.max(...areas));
      const c0 = d3.geoCentroid(polys[iMax]);
      const keep = polys.filter((p, i) => areas[i] >= areas[iMax] * 0.03 && d3.geoDistance(d3.geoCentroid(p), c0) * 180 / Math.PI < 35);
      // a sliver across the antimeridian (Russia, Fiji) would sit on the far edge of the map: leave it off the piece
      const kept = keep.filter(p => Math.abs(d3.geoCentroid(p)[0] - c0[0]) < 180);
      out = { type: 'Feature', geometry: { type: 'MultiPolygon', coordinates: kept.map(p => p.coordinates) } };
    }
    shapeCache.set(f, out);
    return out;
  }

  // ---------- layout and drawing ----------
  function layout() {
    const box = $('smMap');
    W = Math.max(280, Math.min(SM_CONFIG.maxMapPx, Math.floor(box.clientWidth || window.innerWidth)));
    const s = W / (2 * Math.PI), L = SM_CONFIG.lat, T = SM_CONFIG.tray, th = clamp(Math.round(W * T.hFrac), T.minH, T.maxH);
    // how tall the map can be: the viewport below the map's own top edge, less the tray and a little air, so the tray stays on screen
    const scroller = box.closest('.page'), pageTop = box.getBoundingClientRect().top + (scroller ? scroller.scrollTop : window.scrollY);
    const room = window.innerHeight - pageTop - th - T.gap - SM_CONFIG.mapPad;
    const tightTop = merc(L.tightTop), tightBot = merc(L.tightBottom), fullTop = merc(L.full), fullBot = merc(L.fullBottom);
    const t = clamp((room - s * (tightTop - tightBot)) / (s * (fullTop - fullBot) - s * (tightTop - tightBot)), 0, 1);
    const top = tightTop + (fullTop - tightTop) * t, bot = tightBot + (fullBot - tightBot) * t;       // the window grows from tight to the whole map
    MH = Math.round(s * (top - bot));                                // height of the map itself
    TR = { x: 0, y: MH + T.gap, w: W, h: th };                       // the tray box, under the map
    TR.cy = TR.y + (th - T.labelH) / 2;                              // piece centre: above the label
    H = TR.y + th;
    dpr = Math.min(2, window.devicePixelRatio || 1);
    cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
    cv.style.width = W + 'px'; cv.style.height = H + 'px';
    proj = d3.geoMercator().scale(s).translate([W / 2, s * top]);
    pathFn = d3.geoPath(proj);

    base = document.createElement('canvas');
    base.width = cv.width; base.height = cv.height;
    const b = base.getContext('2d');
    b.scale(dpr, dpr);
    const bp = d3.geoPath(proj, b);
    b.fillStyle = C.paper200; b.fillRect(0, 0, W, H);
    b.save(); b.beginPath(); b.roundRect(0.5, 0.5, W - 1, MH - 1, SM_CONFIG.tray.radius); b.clip();
    b.fillStyle = C.ocean; b.fillRect(0, 0, W, MH);
    b.strokeStyle = C.ink; b.globalAlpha = 0.12; b.lineWidth = 1;
    b.beginPath(); bp(d3.geoGraticule().step([30, 30])()); b.stroke();
    b.globalAlpha = 1;
    const ANTARCTICA = '010', noAnt = world.objects.countries.geometries.filter(g => String(g.id).padStart(3, '0') !== ANTARCTICA);
    b.fillStyle = C.land; b.beginPath(); bp(topojson.feature(world, { type: 'GeometryCollection', geometries: noAnt })); b.fill();
    b.strokeStyle = C.paper300; b.lineWidth = 0.8; b.lineJoin = 'round';
    b.beginPath(); bp(topojson.mesh(world, { type: 'GeometryCollection', geometries: noAnt }, (x, y) => x !== y)); b.stroke();
    b.restore();
    b.strokeStyle = C.ink; b.lineWidth = 1; b.beginPath(); b.roundRect(0.5, 0.5, W - 1, MH - 1, SM_CONFIG.tray.radius); b.stroke();

    for (const p of placed) buildPlaced(p);
    if (piece) buildPiece(piece);
    schedule();
  }

  function buildPlaced(p) {
    p.path = new Path2D(pathFn(p.d.f));
    p.anchor = pathFn.centroid(p.d.f);
  }

  // geometry of a piece at the current map size. The position is kept as a fraction of the map so a resize keeps it in place.
  function buildPiece(p) {
    const sf = shapeFeature(p.d.f);
    p.path = new Path2D(pathFn(sf));
    p.anchor = pathFn.centroid(sf);
    const bb = pathFn.bounds(sf);
    p.w = bb[1][0] - bb[0][0]; p.h = bb[1][1] - bb[0][1];
    p.latA = proj.invert(p.anchor)[1];
    p.cx = p.fx * W; p.cy = p.tray ? TR.cy : p.fy * MH;      // positions are fractions of the map, so a resize keeps them; a piece in the tray stays in the tray
  }

  function newPiece(d) {
    piece = { d, fx: 0.5, fy: TR.cy / MH, tray: true };
    buildPiece(piece);
  }

  function setPos(x, y) {
    piece.cx = clamp(x, 0, W); piece.cy = clamp(y, 0, H);
    piece.fx = piece.cx / W; piece.fy = piece.cy / MH; piece.tray = piece.cy > MH;
  }

  // the Mercator stretch: 1 at the true latitude, bigger north of it, smaller south of it
  function pieceScale(p) {
    const latP = proj.invert([p.cx, Math.min(p.cy, MH)])[1];
    const kMap = clamp(Math.cos(rad(p.latA)) / Math.cos(rad(latP)), 1 / SM_CONFIG.maxScale, SM_CONFIG.maxScale);
    if (p.cy <= MH) return kMap;
    // inside the tray the shape is shown fitted to the box; it blends to the Mercator size as it crosses onto the map
    const T = SM_CONFIG.tray;
    const kTray = Math.min(SM_CONFIG.tray.maxFit, (TR.h - T.labelH - 2 * T.pad) / p.h, (TR.w - 2 * T.pad) / p.w);
    const t = clamp((p.cy - MH) / (TR.cy - MH), 0, 1);
    return Math.exp(Math.log(kMap) * (1 - t) + Math.log(kTray) * t);
  }
  const inTray = p => p.cy > MH;

  function label(text, x, y) {
    ctx.font = '700 12px Figtree, Arial, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.lineWidth = 3; ctx.lineJoin = 'round'; ctx.strokeStyle = C.paper100; ctx.strokeText(text, x, y);
    ctx.fillStyle = C.ink; ctx.fillText(text, x, y);
  }

  function drawTray() {
    const T = SM_CONFIG.tray, x = TR.x + 0.5, y = TR.y + 0.5, w = TR.w - 1, h = TR.h - 1;
    const waiting = piece && !piece.gone && game && (game.state === 'ready' || game.state === 'anim');
    ctx.beginPath(); ctx.roundRect(x, y, w, h, T.radius);
    ctx.fillStyle = C.paper100; ctx.fill();
    ctx.save(); ctx.clip();                                          // a soft inset shadow so the tray reads as a recessed slot
    ctx.strokeStyle = C.ink; ctx.globalAlpha = 0.08; ctx.lineWidth = 6; ctx.beginPath(); ctx.roundRect(x - 1, y + 2, w + 2, h, T.radius); ctx.stroke();
    ctx.restore();
    ctx.beginPath(); ctx.roundRect(x, y, w, h, T.radius);
    ctx.setLineDash([7, 6]); ctx.lineWidth = 1.5; ctx.strokeStyle = waiting ? C.ink : C.paper300; ctx.stroke(); ctx.setLineDash([]);
    ctx.font = '700 11px Figtree, Arial, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    if ('letterSpacing' in ctx) ctx.letterSpacing = '1.4px';
    ctx.fillStyle = C.ink3;
    ctx.fillText((waiting ? (drag ? 'Drop it on the map' : 'Drag me onto the map') : 'Next shape goes here').toUpperCase(), TR.w / 2, TR.y + TR.h - T.labelH / 2 - 2);
    if ('letterSpacing' in ctx) ctx.letterSpacing = '0px';
  }

  function draw() {
    raf = 0;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    ctx.drawImage(base, 0, 0, W, H);
    drawTray();

    ctx.lineJoin = 'round';
    for (const p of placed) {
      ctx.fillStyle = p.ok ? C.correctFill : C.wrongFill; ctx.strokeStyle = C.ink; ctx.lineWidth = 1.5;
      ctx.fill(p.path); ctx.stroke(p.path);
    }
    for (const p of placed) label(p.d.n, p.anchor[0], p.anchor[1]);

    if (piece && !piece.gone) {
      const k = pieceScale(piece);
      ctx.save();
      ctx.translate(piece.cx, piece.cy); ctx.scale(k, k); ctx.translate(-piece.anchor[0], -piece.anchor[1]);
      if (drag) { ctx.shadowColor = C.ink; ctx.shadowBlur = 10; ctx.shadowOffsetY = 3; }
      ctx.fillStyle = C.accent; ctx.strokeStyle = C.ink; ctx.lineWidth = 2 / k;
      ctx.fill(piece.path); ctx.shadowColor = 'transparent'; ctx.stroke(piece.path);
      ctx.restore();
    }
  }

  function schedule() { if (!raf) raf = requestAnimationFrame(draw); }

  // ---------- animation ----------
  function tween(toFx, toFy, ms, done) {
    if (prefersReduced() || ms <= 0) { setPos(toFx * W, toFy * MH); schedule(); done(); return; }
    const f0 = piece.fx, g0 = piece.fy, t0 = performance.now(), gen = animGen;
    game.state = 'anim';
    anim = t => {
      if (gen !== animGen) return;                                  // the game was stopped or restarted
      const u = clamp((t - t0) / ms, 0, 1), e = 1 - Math.pow(1 - u, 3);
      setPos((f0 + (toFx - f0) * e) * W, (g0 + (toFy - g0) * e) * MH);
      draw();
      if (u < 1) requestAnimationFrame(anim); else { anim = null; done(); }
    };
    requestAnimationFrame(anim);
  }

  // ---------- game flow ----------
  function shuffle(a, rnd) { rnd = rnd || Math.random; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }
  // a small seeded generator (string seed -> repeatable shuffle), so a daily game is the same five shapes for everyone
  function seeded(str) {
    let h = 1779033703 ^ str.length;
    for (let i = 0; i < str.length; i++) { h = Math.imul(h ^ str.charCodeAt(i), 3432918353); h = (h << 13) | (h >>> 19); }
    let a = h >>> 0;
    return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  }

  function pips() {
    const left = SM_CONFIG.attempts - game.tries;
    $('smPips').innerHTML = Array.from({ length: SM_CONFIG.attempts }, (_, i) => `<i class="sm-pip${i >= left ? ' used' : ''}"></i>`).join('');
  }

  function hud() {
    $('smRound').textContent = Math.min(game.i + 1, game.rounds);
    $('smScore').textContent = game.score;
    $('smProg').innerHTML = Array.from({ length: game.rounds }, (_, i) => `<i class="${i < game.i || (i === game.i && game.state === 'between') ? 'done' : i === game.i ? 'now' : ''}"></i>`).join('');
    pips();
  }

  function say(html, cls) { const m = $('smMsg'); m.className = 'sm-msg' + (cls ? ' ' + cls : ''); m.innerHTML = html; }

  function startGame() {
    animGen++;
    const rounds = opts.rounds || SM_CONFIG.rounds;
    game = { order: shuffle(pool.slice(), opts.seed ? seeded(opts.seed) : null).slice(0, rounds), rounds, i: 0, score: 0, results: [], tries: 0, state: 'ready' };
    placed = []; piece = null; drag = null;
    $('smRounds').textContent = rounds;
    $('smEnd').hidden = true; $('smMsg').parentNode.hidden = false;
    if (opts.onStart) opts.onStart();
    startRound();
  }

  function startRound() {
    game.tries = 0; game.state = 'ready';
    newPiece(game.order[game.i]);
    hud();
    $('smNext').hidden = true;
    $('smSkip').disabled = false;
    say('Drag the shape from the tray to where it sits on the map.<small>Which country is it?</small>');
    schedule();
  }

  function radius() {
    const S = SM_CONFIG.snap;
    return Math.max(S.minFrac * W, S.sizeFrac * Math.max(piece.w, piece.h));
  }

  function finishRound(ok, pts, text) {
    hideToast(); hideWash();
    const d = piece.d;
    game.results.push({ n: d.n, ok, tries: game.tries, pts });
    game.score += pts;
    placed.push({ d, ok }); buildPlaced(placed[placed.length - 1]);
    piece.gone = true; game.state = 'between';
    $('smSkip').disabled = true;
    const last = game.i + 1 >= game.rounds;
    $('smNext').firstChild.textContent = opts.runStep ? (opts.runLast ? 'See results' : 'Next round') : last ? 'See result' : 'Next shape'; $('smNext').hidden = false;
    hud();
    say(text, ok ? 'good' : 'bad');
    schedule();
    $('smNext').focus({ preventScroll: true });
  }

  function dropPiece() {
    if (!game || game.state !== 'ready') return;
    const ax = piece.anchor[0], ay = piece.anchor[1];
    const d = Math.hypot(piece.cx - ax, piece.cy - ay), R = radius();
    game.tries++;
    if (d <= R) {                                                    // close enough: snap onto the true place
      const acc = 1 - Math.min(1, d / R);
      let pts = (SC.base + SC.accuracy * acc) * SC.attemptMult[game.tries - 1];
      pts = Math.max(0, Math.round(pts));
      game.state = 'anim';
      tween(ax / W, ay / MH, SM_CONFIG.anim.snapMs, () => finishRound(true, pts,
        `<b>${esc(piece.d.n)}</b><small>${game.tries === 1 ? 'First try' : game.tries + ' tries'} · +${pts}</small>`));
      return;
    }
    const km = Math.round(d3.geoDistance(proj.invert([piece.cx, piece.cy]), proj.invert([ax, ay])) * SM_CONFIG.earthKm);
    const dx = piece.cx - ax, dy = piece.cy - ay;
    const where = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'east' : 'west') : (dy > 0 ? 'south' : 'north');
    if (game.tries >= SM_CONFIG.attempts) {                                  // out of tries: reveal it
      game.state = 'anim';
      tween(ax / W, ay / MH, SM_CONFIG.anim.snapMs, () => finishRound(false, 0,
        `<b>It was ${esc(piece.d.n)}</b><small>${km.toLocaleString('en-GB')} km off · +0</small>`));
      return;
    }
    const left = SM_CONFIG.attempts - game.tries;
    hud();
    say(`<b>Not there</b><small>Too far ${where} · ${km.toLocaleString('en-GB')} km off · ${left} ${left === 1 ? 'try' : 'tries'} left</small>`, 'bad');
    toast(where, km, left);
    washHint(where);
    tween(0.5, TR.cy / MH, SM_CONFIG.anim.backMs, () => { game.state = 'ready'; });
  }

  // a banner over the map after a wrong drop: big enough that the direction cannot be missed
  const ARROW = { north: '↑', south: '↓', east: '→', west: '←' };
  let toastTimer = 0;
  function toast(where, km, left) {
    const t = $('smToast');
    t.innerHTML = `<span class="sm-toast-arrow" aria-hidden="true">${ARROW[where]}</span><span><b>Too far ${where}</b><small>${km.toLocaleString('en-GB')} km off · ${left} ${left === 1 ? 'try' : 'tries'} left</small></span>`;
    t.hidden = false;
    clearTimeout(toastTimer); toastTimer = setTimeout(hideToast, SM_CONFIG.toastMs);
  }
  // EXPERIMENT: wash the half of the map the shape should move toward in soft green. Visual only; delete this and #smWash to revert.
  const WASH_SIDE = { east: 'west', west: 'east', north: 'south', south: 'north' };       // "too far east" means the answer lies west
  function washHint(where) {
    const el = $('smWash');
    el.style.height = MH + 'px'; el.style.setProperty('--wash-ms', SM_CONFIG.washMs + 'ms');
    el.className = 'sm-wash'; void el.offsetWidth;                  // restart the animation
    el.className = 'sm-wash show ' + WASH_SIDE[where];
  }
  function hideWash() { $('smWash').className = 'sm-wash'; }
  function hideToast() { clearTimeout(toastTimer); $('smToast').hidden = true; }

  function skip() {
    if (!game || game.state !== 'ready') return;
    game.tries = SM_CONFIG.attempts;
    const ax = piece.anchor[0], ay = piece.anchor[1];
    game.state = 'anim';
    tween(ax / W, ay / MH, SM_CONFIG.anim.snapMs, () => finishRound(false, 0, `<b>It was ${esc(piece.d.n)}</b><small>Skipped · +0</small>`));
  }

  function next() {
    if (!game || game.state !== 'between') return;
    if (opts.runStep) {                                              // a daily run owns the result: hand it back, no end card
      const r = game.results[0];
      return opts.onStepDone(r.pts / MAX_PER, r.ok, r.n);
    }
    game.i++;
    if (game.i >= game.rounds) return showEnd();
    startRound();
    cv.focus({ preventScroll: true });
  }

  function showEnd() {
    game.state = 'end';
    $('smTotal').textContent = game.score;
    const max = game.rounds * MAX_PER;
    $('smMax').textContent = max;
    $('smMeter').style.width = Math.round(100 * game.score / max) + '%';
    $('smRows').innerHTML = game.results.map(r =>
      `<tr${r.ok ? '' : ' class="miss"'}><td>${esc(r.n)}</td><td>${r.ok ? r.tries : 'x'}</td><td>${r.pts}</td></tr>`).join('');
    $('smNext').hidden = true;
    $('smEnd').hidden = false;
    $('smMsg').parentNode.hidden = true;                             // the end card replaces the message dock
    const again = opts.again;                                        // inside the game the button is set by game.js (replay, or subscriber perks)
    $('smAgain').firstChild.textContent = again ? again.label : 'Play again';
    $('smBack').hidden = !opts.onExit;
    if (opts.onComplete) opts.onComplete({ score: game.score, max, results: game.results.slice() });
    $('smAgain').focus({ preventScroll: true });
  }

  // ---------- input: pointer events cover mouse, touch and pen ----------
  function local(e) { const r = cv.getBoundingClientRect(); return [(e.clientX - r.left) * (W / r.width), (e.clientY - r.top) * (H / r.height)]; }

  cv.addEventListener('pointerdown', e => {
    if (!game || game.state !== 'ready' || drag || (e.pointerType === 'mouse' && e.button !== 0)) return;
    e.preventDefault();
    hideToast(); hideWash();
    const [px, py] = local(e), k = pieceScale(piece);
    const grab = Math.max(SM_CONFIG.grabPx, Math.hypot(piece.w, piece.h) / 2 * k);
    const onPiece = Math.hypot(px - piece.cx, py - piece.cy) <= grab;
    const lift = e.pointerType === 'touch' ? SM_CONFIG.touchLiftPx : 0;
    drag = { id: e.pointerId, ox: onPiece ? piece.cx - px : 0, oy: (onPiece ? piece.cy - py : 0) - lift, sx: piece.cx, sy: piece.cy };
    try { cv.setPointerCapture(e.pointerId); } catch (err) { /* not capturable */ }
    cv.classList.add('drag');
    setPos(px + drag.ox, py + drag.oy); schedule();
  });

  cv.addEventListener('pointermove', e => {
    if (!drag || e.pointerId !== drag.id) return;
    e.preventDefault();
    const [px, py] = local(e);
    setPos(px + drag.ox, py + drag.oy); schedule();
  });

  function release(e, cancelled) {
    if (!drag || e.pointerId !== drag.id) return;
    const d = drag; drag = null;
    cv.classList.remove('drag');
    try { cv.releasePointerCapture(e.pointerId); } catch (err) { /* already released */ }
    if (cancelled || Math.hypot(piece.cx - d.sx, piece.cy - d.sy) < SM_CONFIG.tapPx) { setPos(d.sx, d.sy); schedule(); return; }   // a tap or a cancelled touch is not a drop
    if (inTray(piece)) { tween(0.5, TR.cy / MH, SM_CONFIG.anim.backMs, () => { game.state = 'ready'; }); return; }   // let go inside the tray: not a drop
    dropPiece();
  }
  cv.addEventListener('pointerup', e => release(e, false));
  cv.addEventListener('pointercancel', e => release(e, true));

  // keyboard: arrows move the piece, Enter or Space drops it
  cv.addEventListener('keydown', e => {
    if (!game || game.state !== 'ready') return;
    const step = e.shiftKey ? SM_CONFIG.keyBigStepPx : SM_CONFIG.keyStepPx;
    const mv = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
    if (mv) { e.preventDefault(); setPos(piece.cx + mv[0], piece.cy + mv[1]); schedule(); }
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); if (!inTray(piece)) dropPiece(); }
  });

  $('smSkip').onclick = skip;
  $('smNext').onclick = next;
  $('smAgain').onclick = () => { if (opts.again) opts.again.run(); else { startGame(); cv.focus({ preventScroll: true }); } };
  $('smBack').onclick = () => { if (opts.onExit) opts.onExit(); };
  if ($('smLeave')) $('smLeave').onclick = () => { if (opts.onExit) opts.onExit(); };

  let resizeTimer = 0;
  new ResizeObserver(() => {
    const w = Math.min(SM_CONFIG.maxMapPx, Math.floor($('smMap').clientWidth));
    if (!world || !game || w < 1 || Math.abs(w - W) < 2) return;     // not started, hidden, or the same size
    clearTimeout(resizeTimer); resizeTimer = setTimeout(layout, 80);
  }).observe($('smMap'));
  let lastVh = window.innerHeight;
  window.addEventListener('resize', () => {                        // a taller or shorter screen (rotation, a phone's address bar) changes how much room the map has
    if (!world || !game || Math.abs(window.innerHeight - lastVh) < 40 || drag) return;
    lastVh = window.innerHeight; clearTimeout(resizeTimer); resizeTimer = setTimeout(layout, 120);
  });

  function initColors() {
    if (colorsReady) return;
    for (const n of ['ocean', 'land', 'paper-100', 'paper-200', 'paper-300', 'ink', 'ink-3', 'accent', 'correct-fill', 'wrong-fill'])
      C[n.replace(/-(\w)/g, (m, c) => c.toUpperCase())] = tok(n);
    colorsReady = true;
  }

  // ---------- public API ----------
  // begin({ world, seed, rounds, runStep, runLast, onStart, onComplete, onStepDone, onExit, again: { label, run } }): the #sm page must be visible
  // stop(): drop everything (a drag, a tween, the banner) when the player leaves
  function begin(o) {
    opts = o || {};
    initColors();
    if (opts.world && opts.world !== world) { world = opts.world; pool = buildPool(world); shapeCache.clear(); }
    $('smLoad').hidden = true;
    layout();
    startGame();
  }
  function stop() {
    animGen++; anim = null; drag = null; game = null; piece = null; placed = []; opts = {};
    if (raf) { cancelAnimationFrame(raf); raf = 0; }
    hideToast(); hideWash();
  }
  window.ShapeMatchGame = { begin, stop, active: () => !!game, config: SM_CONFIG, maxPerShape: MAX_PER };

  // ---------- boot ----------
  (async function boot() {
    if (document.body.dataset.sm === 'embedded') return;            // inside the game: game.js starts it with begin()
    $('smRounds').textContent = SM_CONFIG.rounds;
    try {
      begin({ world: await loadWorld() });
      window.ShapeMatch = { config: SM_CONFIG, state: () => ({ game, piece, W, H }), proj: () => proj, dropPiece, setPos, schedule };   // test hook
    } catch (err) {
      $('smLoad').textContent = 'The map could not load. Check your connection and reload.';
    }
  })();
})();
