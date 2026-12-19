'use strict';
// The script and the timeline. Every number the voiceover says comes from the plan the geometry computed, so voice, counter and picture agree.
// Voice: Windows SAPI (offline, nothing leaves the machine). Each line is synthesised on its own, trimmed, and placed back to back, so the timeline is the
// real voice duration. To use a better voice, replace work/vo/<key>.wav before the build step (readWav/trimWav below read plain 16-bit mono PCM).
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { CFG } = require('./config');

const km = (a, b) => { const R = Math.PI / 180, x = Math.sin((b.lat - a.lat) * R / 2) ** 2 + Math.cos(a.lat * R) * Math.cos(b.lat * R) * Math.sin((b.lon - a.lon) * R / 2) ** 2; return 12742 * Math.asin(Math.sqrt(x)); };

const cap1 = s => s.charAt(0).toUpperCase() + s.slice(1);   // "the USA" starts a sentence as "The USA"

function lines(run, P) {
  const N = run.name, G = CFG.GOAL, L = [];
  const add = (key, say, show, extra = {}) => L.push({ key, say, show: show == null ? say : show, ...extra });
  add('hook', `What if ${N} suddenly became a hundred times bigger?`, `What if ${N} suddenly became ${G} times bigger?`);
  add('problem', "Here's the problem. It doesn't fit on Earth.", "Here's the problem: it doesn't fit on Earth.");
  add('rule', 'Every border moves out the same distance.');
  add('go', 'Go!');
  // captures in frontier order, with the milestone multipliers merged in
  const ev = P.beats.map(b => ({ ...b })); CFG.ms.milestones.forEach(m => ev.push({ type: 'milestone', ms: m, d: P.ms[m], name: 'x' + m }));
  ev.sort((a, b) => a.d - b.d);
  let seenCountry = 0, seenCity = 0; const caps = [];
  ev.forEach((e, i) => {
    const key = 'cap' + i; let say, show;
    if (e.type === 'milestone') { say = `Times ${e.ms}.`; show = `×${e.ms}.`; }
    else if (e.type === 'country') { say = seenCountry++ === 0 ? `${e.name}. Gone.` : `Then all of ${e.name}.`; e.chipTop = { dx: seenCountry === 1 ? -200 : seenCountry === 2 ? 200 : 0 }; show = say; }
    else { say = seenCity++ === 0 ? `${e.name}!` : `${e.name}.`; show = say; }
    add(key, say, show); caps.push({ ...e, key });
  });
  const lastSouth = P.cornerLeftSouthShare > 0.8;
  add('antarctica', lastSouth ? 'Now only a corner of Antarctica is left.' : 'Now only a few corners of land are left.');
  add('lastq', 'And the very last piece of land on Earth?', null, { hold: CFG.pacing.hold.lastq });
  add('lastname', `${run.lastLand.name}.`, null, { hold: CFG.pacing.hold.lastname });
  add('lastfact', `${run.lastLand.fact}.`);
  add('allland', `${cap1(N)} now owns all the land on the planet.`);
  add('only', `And that's only times ${P.landMult.toFixed(1)}.`, `And that's only ×${P.landMult.toFixed(1)}.`, { hold: CFG.pacing.hold.only });
  add('togo1', `${Math.round(G - P.landMult)} to go.`);
  add('oceans', 'So it takes the oceans.');
  // a run that is already past the goal once it owns the whole Earth finishes in the oceans, with no planets (India: whole Earth is x161)
  const oceanFinish = P.surfaceMult > G;
  if (oceanFinish) {
    if (P.landMult >= G) throw new Error(`this run reaches x${G} on land, before the oceans; only a finish in the oceans or on Venus is built`);
    add('reached', `Times ${G} reached!`, `×${G} REACHED!`, { hold: CFG.pacing.hold.reached });
  }
  const dropOk = km(P.farSea, run.lastDrop) < 1500;
  add('lastdrop', dropOk ? `The last drop is ${run.lastDrop.name}, ${run.lastDrop.fact}.` : `The last drop is the spot on Earth farthest from ${N}.`);
  add('whole', `Now the whole planet is ${N}. Times ${Math.round(P.surfaceMult)}.`, `Now the whole planet is ${N}. ×${Math.round(P.surfaceMult)}.`);
  if (!oceanFinish) { add('still', `Still ${Math.round(G - P.surfaceMult)} to go.`); add('leave', 'So it leaves Earth.'); }
  let area = P.surface; const pm = {}, before = {}; CFG.planets.forEach(p => { before[p.key] = area / P.A0; area += p.area; pm[p.key] = area / P.A0; });
  const names = { moon: 'The Moon.', mercury: 'Mercury.', mars: 'Mars.' };
  const last = CFG.planets[CFG.planets.length - 1];   // Venus
  let ending = { reached: false };
  if (oceanFinish) {
    ending = { reached: true, ocean: true, planet: null, planetName: 'Earth', pct: null };   // no planets: the downstream scene, audio and caption code still assume a Venus finish
  } else if (pm[last.key] >= G) {
    // the goal is hit part-way across the last planet: "x100 reached!", how far across, then that share as a half-flag sphere
    if (before[last.key] >= G) throw new Error(`this run reaches x${G} before ${last.name}; only a finish on ${last.name} is built`);
    const frac = (G - before[last.key]) / (pm[last.key] - before[last.key]), pct = Math.round(frac * 100);
    ending = { reached: true, planet: last.key, planetName: cap1(last.key), frac, pct, ADJ: run.adj.toUpperCase() };
    ['moon', 'mercury', 'mars'].forEach(k => add(k, names[k]));
    add(last.key, `${cap1(last.key)}.`);
    add('reached', `Times ${G} reached!`, `×${G} REACHED!`, { hold: CFG.pacing.hold.reached });
    const w = pct < 45 ? ['Not even halfway across', 'NOT EVEN HALFWAY'] : pct < 50 ? ['Almost halfway across', 'ALMOST HALFWAY'] : pct <= 55 ? ['Just past halfway across', 'JUST PAST HALFWAY'] : ['More than halfway across', 'MORE THAN HALFWAY'];
    ending.halfShow = w[1]; add('halfway', `${w[0]} ${cap1(last.key)}.`, null);
    add('pct', `${cap1(last.key)} is ${pct} percent ${run.adj}.`, `${cap1(last.key)} is ${pct}% ${run.adj}.`, { hold: CFG.pacing.hold.pct });
  } else {
    Object.keys(names).forEach(k => add(k, names[k]));
    add('venus', `Venus. Times ${Math.round(pm.venus)}.`, `Venus. ×${Math.round(pm.venus)}.`);
    add('rocky', `Every rocky planet in the solar system is ${run.adj}.`);
    add('pile', `And there are still ${Math.round(G - pm.venus)} ${run.plural} with nowhere to go.`, null, { hold: CFG.pacing.hold.pile });
  }
  add('cta', `So which country goes times ${G} next? Comment and follow.`, `So which country goes ×${G} next? Comment, and follow!`);
  return { L, caps, planetMult: pm, dropOk, ending };
}

// ---- wav helpers (SAPI writes 16-bit mono PCM)
function readWav(file) {
  const b = fs.readFileSync(file); let p = 12, fmtc = null, data = null;
  while (p < b.length - 8) { const id = b.toString('ascii', p, p + 4), sz = b.readUInt32LE(p + 4); if (id === 'fmt ') fmtc = { ch: b.readUInt16LE(p + 10), sr: b.readUInt32LE(p + 12), bits: b.readUInt16LE(p + 22) }; if (id === 'data') { data = b.subarray(p + 8, p + 8 + Math.min(sz, b.length - p - 8)); break; } p += 8 + sz + (sz & 1); }
  if (!fmtc || fmtc.bits !== 16 || fmtc.ch !== 1) throw new Error('unexpected wav format in ' + file);
  const n = data.length >> 1, s = new Float32Array(n); for (let i = 0; i < n; i++) s[i] = data.readInt16LE(i * 2) / 32768; return { sr: fmtc.sr, s };
}
function trimWav(w, thr = 0.012, pad = 0.03) {
  let a = 0, z = w.s.length - 1; while (a < z && Math.abs(w.s[a]) < thr) a++; while (z > a && Math.abs(w.s[z]) < thr) z--;
  const lead = Math.max(0, a - Math.round(pad * w.sr)), tail = Math.min(w.s.length, z + Math.round(pad * w.sr)); return { sr: w.sr, s: w.s.slice(lead, tail) };
}

function synth(L, dir) {
  fs.mkdirSync(dir, { recursive: true });
  const jobs = L.map(l => ({ key: l.key, text: l.say, file: path.join(dir, l.key + '.wav') }));
  const jf = path.join(dir, 'jobs.json'); fs.writeFileSync(jf, JSON.stringify(jobs));
  const ps = `Add-Type -AssemblyName System.Speech; $s = New-Object System.Speech.Synthesis.SpeechSynthesizer; $s.SelectVoice('${CFG.tts.voice}'); $s.Rate = ${CFG.tts.rate};
$jobs = Get-Content -Raw '${jf.replace(/\\/g, '/')}' | ConvertFrom-Json; foreach ($j in $jobs) { $s.SetOutputToWaveFile($j.file); $s.Speak($j.text) }; $s.SetOutputToNull()`;
  const r = spawnSync('powershell', ['-NoProfile', '-Command', ps], { stdio: 'inherit' }); if (r.status !== 0) throw new Error('speech synthesis failed');
  return jobs.map(j => ({ key: j.key, ...trimWav(readWav(j.file)) }));
}

// A finished voiceover take replaces the SAPI voice: opts.take = path to a mono 16-bit wav, opts.sync = { t: { <line key>: seconds into the take }, total }.
// Every line (and every capture) is pinned to the moment the narrator says it, so the picture follows the recording instead of the other way round.
function buildFromTake(run, P, opts) {
  const { L, caps, planetMult, dropOk, ending } = lines(run, P), S = opts.sync, T = S.t || {};
  const missing = L.map(l => l.key).filter(k => typeof T[k] !== 'number'); if (missing.length) throw new Error('sync file has no time for: ' + missing.join(', '));
  const bad = L.map(l => l.key).filter((k, i, a) => i && T[k] <= T[a[i - 1]]); if (bad.length) throw new Error('sync times must increase, check: ' + bad.join(', '));
  const at = {}, order = [];
  L.forEach((l, i) => { const t0 = T[l.key], nx = i + 1 < L.length ? T[L[i + 1].key] : S.total; at[l.key] = { t0, t1: Math.max(t0 + 0.3, Math.min(nx - 0.1, t0 + 2.5)), say: l.say, show: l.show }; order.push(l.key); });
  caps.forEach(c => { c.t = at[c.key].t0; });
  const w = readWav(opts.take), total = Math.max(S.total, w.s.length / w.sr + 0.3, at.cta.t0 + CFG.end.holdSec * 0.5);
  const vo = [{ key: 'take', sr: w.sr, s: w.s, t0: 0 }];
  if (!Array.isArray(S.words) || !S.words.length) throw new Error('sync file has no word-level transcript: run align_words.py on the take first');
  return { tl: { total, frames: Math.ceil(total * CFG.FPS), at, order, caps, planetMult, dropOk, ending, words: S.words }, vo };
}

async function build(run, P, workDir, opts = {}) {
  if (opts.take) return buildFromTake(run, P, opts);
  const { L, caps, planetMult, dropOk, ending } = lines(run, P);
  const vo = synth(L, path.join(workDir, 'vo')), byKey = Object.fromEntries(vo.map(v => [v.key, v]));
  const at = {}, order = []; let t = 0;
  L.forEach(l => { const v = byKey[l.key], dur = v.s.length / v.sr; at[l.key] = { t0: t, t1: t + dur, say: l.say, show: l.show }; order.push(l.key); t += dur + CFG.pacing.gap + (l.hold || 0); });
  const total = Math.max(at.cta.t1 + 1.0, at.cta.t0 + CFG.end.holdSec);
  caps.forEach(c => { c.t = at[c.key].t0 + CFG.pacing.capture; });
  vo.forEach(v => { v.t0 = at[v.key].t0; });
  const tl = { total, frames: Math.ceil(total * CFG.FPS), at, order, caps, planetMult, dropOk, ending };
  return { tl, vo };
}
module.exports = { build, lines, cap1 };
