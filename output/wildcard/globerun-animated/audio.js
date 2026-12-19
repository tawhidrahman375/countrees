'use strict';
// The soundtrack: the voiceover plus a small set of synthesised effects, all cued off the same timeline as the picture.
// The reference video is voice-led (signal analysis of its 36 to 50 s: speech energy dominates, the floor between words is near silent, no steady musical bed),
// so there is no music pad by default (CFG.sfx.bed = 0). Effects: a ping per capture, a whoosh on milestones and big moves, a thud on stickers,
// a riser into "leaves Earth", a pop per planet, a chime on the end card.
const fs = require('fs');
const { CFG } = require('./config');
const SR = 44100;

function make(tl, vo, run) {
  const N = Math.ceil(tl.total * SR) + SR, L = new Float32Array(N), R = new Float32Array(N), V = CFG.sfx;
  let seed = 4242; const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  const TAU = Math.PI * 2, clamp = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x)), at = t => Math.max(0, Math.floor(t * SR));
  const put = (t0, dur, f, gain, pan = 0) => { const i0 = at(t0), n = Math.floor(dur * SR), gl = gain * Math.cos((pan + 1) * Math.PI / 4), gr = gain * Math.sin((pan + 1) * Math.PI / 4);
    for (let i = 0; i < n && i0 + i < N; i++) { const v = f(i / SR, i); L[i0 + i] += v * gl; R[i0 + i] += v * gr; } };
  const lp = cut => { let y = 0; const k = 1 - Math.exp(-TAU * cut / SR); return x => (y += k * (x - y)); };
  // voice: linear resample to 44.1 kHz
  vo.forEach(v => { const ratio = v.sr / SR, n = Math.floor(v.s.length / ratio), i0 = at(v.t0);
    for (let i = 0; i < n && i0 + i < N; i++) { const p = i * ratio, j = Math.floor(p), f = p - j, s = (v.s[j] || 0) * (1 - f) + (v.s[j + 1] || 0) * f; L[i0 + i] += s * V.vo; R[i0 + i] += s * V.vo; } });
  const A = tl.at;
  // ping per capture (cities and countries rise in pitch, so a run feels like it is climbing)
  let n = 0; tl.caps.forEach(c => { if (c.type === 'milestone') return; const f = 880 * Math.pow(2, (n % 7) / 12 * 2 / 2); n++;
    put(c.t, 0.5, tt => (Math.sin(TAU * f * tt) * 0.6 + Math.sin(TAU * f * 2.01 * tt) * 0.25) * Math.exp(-tt * 9), V.ping, (rnd() - 0.5) * 0.4); });
  const whoosh = (t0, dur, lo, hi, gain) => { const f1 = lp(lo), f2 = lp(hi); put(t0, dur, tt => { const k = tt / dur, e = Math.sin(Math.PI * clamp(k)) ** 1.5, n1 = rnd() * 2 - 1; return (f2(n1) - f1(n1)) * e * 3; }, gain, 0); };
  tl.caps.forEach(c => { if (c.type === 'milestone') whoosh(c.t - 0.25, 0.7, 300, 5000, V.whoosh); });
  whoosh(A.go.t0 - 0.05, 0.9, 200, 4000, V.whoosh * 1.2);
  const thud = (t0, gain) => put(t0, 0.5, tt => (Math.sin(TAU * (90 - 50 * Math.min(1, tt * 5)) * tt) * Math.exp(-tt * 8) + (rnd() * 2 - 1) * Math.exp(-tt * 40) * 0.5), gain);
  thud(A.only.t0, V.stamp); if (tl.ending.ocean) { whoosh(A.reached.t0 - 0.1, 0.8, 300, 5000, V.whoosh * 1.2); thud(A.reached.t0, V.stamp); thud(A.whole.t0, V.stamp); } else if (tl.ending.reached) { whoosh(A.reached.t0 - 0.1, 0.8, 300, 5000, V.whoosh * 1.2); thud(A.reached.t0, V.stamp); thud(A.pct.t0, V.stamp); } else thud(A.pile.t0 + 1.0, V.stamp); thud(A.lastfact.t0, V.stamp * 0.8); thud(A.allland.t0, V.stamp * 0.7);
  // riser into "leaves Earth"
  if (!tl.ending.ocean) { const t0 = A.still.t0, dur = A.leave.t0 - A.still.t0 + 0.3, f = lp(2500); put(t0, dur, tt => { const k = tt / dur, fr = 200 * Math.pow(12, k); return (Math.sin(TAU * fr * tt) * 0.4 + (rnd() * 2 - 1) * 0.35) * k * k; }, V.riser); }
  if (!tl.ending.ocean) CFG.planets.forEach((p, i) => put(A[p.key].t0, 0.35, tt => Math.sin(TAU * (300 + i * 90) * tt * (1 + tt * 6)) * Math.exp(-tt * 12), V.pop));
  [0, 4, 7, 12].forEach((s, i) => put(A.cta.t0 + i * 0.09, 1.1, tt => Math.sin(TAU * 523.25 * Math.pow(2, s / 12) * tt) * Math.exp(-tt * 3.2), V.ding / 2));
  // normalise to -2 dB peak with a soft ceiling
  let pk = 0; for (let i = 0; i < N; i++) pk = Math.max(pk, Math.abs(L[i]), Math.abs(R[i]));
  const g = Math.min(1, 0.79 / pk), out = new Int16Array(N * 2);
  for (let i = 0; i < N; i++) { out[2 * i] = Math.round(Math.tanh(L[i] * g * 1.1) * 32000); out[2 * i + 1] = Math.round(Math.tanh(R[i] * g * 1.1) * 32000); }
  return out;
}
function writeWav(file, pcm) {
  const h = Buffer.alloc(44), dl = pcm.length * 2; h.write('RIFF', 0); h.writeUInt32LE(36 + dl, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(2, 22);
  h.writeUInt32LE(SR, 24); h.writeUInt32LE(SR * 4, 28); h.writeUInt16LE(4, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(dl, 40);
  fs.writeFileSync(file, Buffer.concat([h, Buffer.from(pcm.buffer)]));
}
module.exports = { make, writeWav };
