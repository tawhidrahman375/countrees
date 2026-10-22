'use strict';
// Lost Signal puzzle engine (lostsignal.js). Pure, so no map is needed: area, position and the circle test are made up, the rest comes from data.js.
//   npm test
const { test, describe, before } = require('node:test');
const assert = require('node:assert/strict');
const LS = require('../lostsignal.js');
const KO = require('../knockout.js');
const C = LS.CONFIG;

let facts, helpersFor;
before(() => {
  global.window = {};
  delete require.cache[require.resolve('../data.js')];
  require('../data.js');
  const rows = global.window.COUNTRY_DATA;
  delete global.window;
  const rnd = LS.seeded('facts');
  const playable = rows.filter(d => (d.s === 1 && d.k !== 'TUV') || d.k === 'GRL');
  const codes = new Set(playable.map(d => d.k));
  facts = playable.map(d => ({
    code: d.k, name: d.n, ct: d.ct, sr: d.sr || '', capital: d.c || '', pop: d.p || 1e6, area: Math.round(500 * Math.pow(10, rnd() * 4.5)),
    borders: (d.b || []).filter(c => codes.has(c)), lat: rnd() * 120 - 50, lon: rnd() * 340 - 170, coast: KO.COAST[d.k] == null ? null : KO.COAST[d.k]
  }));
  // the circle test the map would do, made up: land is inside when the centre is within radius + 300 km of the country's centre
  helpersFor = t => ({ landIn: (code, lat, lon, km) => LS.km({ lat, lon }, { lat: facts.find(f => f.code === code).lat, lon: facts.find(f => f.code === code).lon }) < km + 300,
    flag: [{ name: 'red', pct: 40 }, { name: 'white', pct: 60 }] });
});

describe('ratings', () => {
  test('clues used -> rating', () => {
    const names = [1, 2, 3, 4, 5, 6, 7, 9].map(LS.ratingFor);
    assert.deepEqual(names, ['Legendary', 'Expert', 'Genius', 'Good', 'Getting there', 'Getting there', 'Keep practising', 'Keep practising']);
  });
});

describe('the mystery country', () => {
  test('the daily country is the same for everyone on a day, and changes from day to day', () => {
    const a = LS.pickTarget(facts, 'standard', '2026-10-22'), b = LS.pickTarget(facts, 'standard', '2026-10-22');
    assert.equal(a.code, b.code);
    const days = new Set(); for (let d = 1; d <= 20; d++) days.add(LS.pickTarget(facts, 'standard', '2026-11-' + String(d).padStart(2, '0')).code);
    assert.ok(days.size > 10);
  });
  test('standard picks well-known countries, a region limits the pool', () => {
    for (let d = 1; d <= 30; d++) assert.ok(LS.pickTarget(facts, 'standard', '2026-12-' + String(d).padStart(2, '0')).pop >= C.tiers.standard.pool.minPop);
    for (let i = 0; i < 20; i++) assert.equal(LS.pickTarget(facts, 'hard', null, 'Africa', LS.seeded(i)).ct, 'Africa');
  });
});

describe('build', () => {
  const sample = (tier, n) => { const out = []; for (let i = 1; i <= n; i++) { const t = LS.pickTarget(facts, tier, null, null, LS.seeded('t' + i)); out.push([t, LS.build(facts, t, tier, LS.seeded('b' + i), helpersFor(t))]); } return out; };

  test('6 or 7 clues of different kinds, none of the hard-only exclusions broken', () => {
    for (const tier of ['standard', 'hard']) for (const [t, p] of sample(tier, 60)) {
      assert.equal(p.clues.length, C.tiers[tier].clues, t.name);
      assert.equal(new Set(p.clues.map(c => c.type)).size, p.clues.length);
      assert.ok(tier === 'standard' || p.clues.every(c => c.type !== 'region'));
      for (const c of p.clues) { assert.ok(c.text && !new RegExp('[' + String.fromCharCode(0x2013, 0x2014) + ']').test(c.text + c.note), 'no dashes'); }
    }
  });

  test('every clue is true of the mystery country', () => {
    for (const tier of ['standard', 'hard']) for (const [t, p] of sample(tier, 80)) for (const c of p.clues) {
      if (c.type === 'capital') assert.equal(Number(/(\d+) letters/.exec(c.text)[1]), t.capital.replace(/[^A-Za-zÀ-ɏ]/g, '').length);
      if (c.type === 'land') assert.equal(c.text.includes(' no countries') ? 0 : Number(/with (\d+)/.exec(c.text)[1]), t.borders.length);
      if (c.type === 'borders') { assert.equal(c.show.codes.length, 3); assert.equal(c.show.codes.filter(x => t.borders.indexOf(x) >= 0).length, 1, 'exactly one real neighbour'); assert.ok(c.show.codes.indexOf(t.code) < 0); }
      if (c.type === 'size') { const [lo, hi] = c.show.codes.map(x => facts.find(f => f.code === x).area); assert.ok(lo < t.area && t.area < hi); }
      if (c.type === 'ocean') { const wants = ['A', 'P', 'I', 'M'].filter(l => t.coast.indexOf(l) >= 0).length; assert.equal(c.text.includes('no ocean'), wants === 0); }
      if (c.type === 'circle') { const k = c.show.circle, inside = helpersFor(t).landIn(t.code, k.lat, k.lon, k.km); assert.equal(inside, k.has); assert.equal(c.text.includes('NO land'), !k.has); }
      if (c.type === 'flag') assert.deepEqual(c.show.flag, helpersFor(t).flag);
    }
  });

  test('a country the map cannot answer for just skips that kind', () => {
    const t = facts.find(f => f.code === 'JPN'), p = LS.build(facts, t, 'standard', LS.seeded(1), { landIn: () => true, flag: null });
    assert.ok(p.clues.length >= 6);
    assert.ok(p.clues.every(c => c.type !== 'borders' && c.type !== 'flag'));          // an island has no neighbours, and the flag could not be read
  });

  test('the same seed gives the same puzzle (the daily), a different seed a different order', () => {
    const t = LS.pickTarget(facts, 'standard', '2026-10-22'), run = s => LS.build(facts, t, 'standard', LS.seeded(s), helpersFor(t)).clues.map(c => c.text);
    assert.deepEqual(run('lostsignal:2026-10-22'), run('lostsignal:2026-10-22'));
    const orders = new Set(); for (let i = 0; i < 20; i++) orders.add(run('d' + i).join('|'));
    assert.ok(orders.size > 10);
  });
});

describe('coast facts for Lost Signal', () => {
  test('every playable country has an ocean fact, Oceania included', () => {
    const missing = facts.filter(f => f.coast == null).map(f => f.code);
    assert.deepEqual(missing.filter(c => c !== 'GRL'), []);
  });
});

describe('points', () => {
  test('clues used -> points', () => {
    assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 9].map(LS.pointsFor), [1000, 800, 600, 400, 200, 200, 50, 50]);
  });
});

describe('stats and streak', () => {
  const econ = require('../player.js');
  const play = (stats, day, over) => econ.lsApply(stats, Object.assign({ day, solved: true, rating: 'Genius', clues: 3, points: 600 }, over));

  test('points add up, ratings and the fewest clues are kept', () => {
    let s = play(null, '2026-10-22').stats;
    s = play(s, '2026-10-22', { rating: 'Legendary', clues: 1, points: 1000 }).stats;
    s = play(s, '2026-10-22', { solved: false, rating: null, clues: 7, points: 0 }).stats;
    assert.equal(s.points, 1600); assert.equal(s.played, 3); assert.equal(s.solved, 2); assert.equal(s.fewest, 1);
    assert.deepEqual(s.ratings, { Genius: 1, Legendary: 1 });
  });

  test('the streak counts days in a row, not puzzles, and a lost puzzle still counts', () => {
    let r = play(null, '2026-10-22'); assert.equal(r.newDay, true); assert.equal(r.stats.streak.current, 1);
    r = play(r.stats, '2026-10-22'); assert.equal(r.newDay, false); assert.equal(r.stats.streak.current, 1);
    r = play(r.stats, '2026-10-23', { solved: false, points: 0 }); assert.equal(r.stats.streak.current, 2);
    r = play(r.stats, '2026-10-24'); assert.equal(r.stats.streak.current, 3); assert.equal(r.stats.streak.longest, 3);
    r = play(r.stats, '2026-10-27'); assert.equal(r.stats.streak.current, 1, 'a missed day starts again'); assert.equal(r.stats.streak.longest, 3);
  });

  test('the streak shown is alive until the day after the last puzzle ends', () => {
    const s = play(play(null, '2026-10-22').stats, '2026-10-23').stats;
    assert.equal(econ.lsStreakNow(s, '2026-10-23'), 2);
    assert.equal(econ.lsStreakNow(s, '2026-10-24'), 2, 'yesterday: still alive, today not played yet');
    assert.equal(econ.lsStreakNow(s, '2026-10-25'), 0);
    assert.equal(econ.lsStreakNow(null, '2026-10-25'), 0);
  });

  test('a clock that goes backwards, or damaged stored stats, change nothing bad', () => {
    let s = play(null, '2026-10-23').stats;
    s = play(s, '2026-10-20').stats; assert.equal(s.streak.current, 1); assert.equal(s.streak.lastDay, '2026-10-23');
    const r = econ.lsApply({ points: 'x', streak: null, ratings: null }, { day: '2026-10-23', solved: true, rating: 'Good', clues: 4, points: 400 });
    assert.equal(r.stats.points, 400); assert.equal(r.stats.streak.current, 1);
  });
});
