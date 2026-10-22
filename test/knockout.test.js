'use strict';
// Country Knockout rules engine (knockout.js). Pure, so no map is needed: area and latitude are made up per country, the rest comes from data.js.
//   npm test
const { test, describe, before } = require('node:test');
const assert = require('node:assert/strict');
const KO = require('../knockout.js');
const C = KO.CONFIG;

let rows, factsOf;
before(() => {
  global.window = {};
  delete require.cache[require.resolve('../data.js')];
  require('../data.js');
  rows = global.window.COUNTRY_DATA;
  delete global.window;
  const rnd = KO.seeded(42);
  const made = new Map();
  const fact = d => {
    if (!made.has(d.k)) made.set(d.k, { code: d.k, name: d.n, ct: d.ct, area: Math.round(300 * Math.pow(10, rnd() * 4.5)), lat: Math.round((rnd() * 140 - 60) * 10) / 10, pop: d.p || 1e6 });
    return made.get(d.k);
  };
  // the playable list: independent countries, minus Tuvalu (no shape), plus Greenland (has a shape)
  const playable = rows.filter(d => (d.s === 1 && d.k !== 'TUV') || d.k === 'GRL');
  factsOf = cont => playable.filter(d => C.continents[cont].cts.indexOf(d.ct) >= 0).map(fact);
});

describe('coast facts', () => {
  test('every playable country on the four continents has a row', () => {
    for (const cont of C.order) assert.deepEqual(KO.missingCoast(factsOf(cont).map(f => f.code)), [], cont);
  });

  test('spot checks', () => {
    const has = (c, l) => KO.COAST[c].indexOf(l) >= 0;
    assert.ok(has('CHE', 'L') && has('BOL', 'L') && has('ETH', 'L') && has('KAZ', 'L'));
    assert.ok(has('ESP', 'M') && has('ESP', 'A') && !has('PRT', 'M'));
    assert.ok(has('EGY', 'M') && has('EGY', 'I'));
    assert.ok(has('ZAF', 'A') && has('ZAF', 'I'));
    assert.ok(has('RUS', 'P') && has('USA', 'P') && has('USA', 'A') && has('JPN', 'P'));
    assert.equal(KO.COAST.BGR, '');                      // Black Sea only
    for (const c of Object.keys(KO.COAST)) assert.ok(!(has(c, 'L') && KO.COAST[c].length > 1), c + ' cannot be landlocked and coastal');
  });
});

describe('build', () => {
  for (const cont of C.order) for (const tier of ['standard', 'hard']) {
    test(`${cont}, ${tier}: every set is valid`, () => {
      const facts = factsOf(cont), T = C.tiers[tier];
      for (let seed = 1; seed <= 40; seed++) {
        const set = KO.build(facts, tier, KO.seeded(seed));
        assert.equal(set.rounds.length, T.rounds);
        let standing = new Set(facts.map(f => f.code));
        const keys = new Set();
        for (const r of set.rounds) {
          assert.ok(r.out.length >= T.minOut, 'a rule must knock out at least ' + T.minOut);
          for (const code of r.out) { assert.ok(standing.has(code), code + ' knocked out twice'); standing.delete(code); }
          assert.ok(standing.size >= 1);
          assert.ok(!keys.has(r.key), 'a rule kind is used once');
          keys.add(r.key);
          assert.ok(r.text && r.tag && r.note);
          assert.ok(!new RegExp('[' + String.fromCharCode(0x2013, 0x2014) + ']').test(r.text + r.tag + r.note), 'no dashes in copy');
          assert.ok(tier === 'hard' || r.key !== 'lat', 'latitude is a hard rule');
        }
        assert.deepEqual([...standing].sort(), set.survivors.slice().sort());
        assert.ok(set.survivors.length >= T.final[0] && set.survivors.length <= T.final[1] + C.relax.steps * C.relax.widenFinal);
      }
    });
  }

  test('the same seed gives the same set, a different seed a different one', () => {
    const facts = factsOf('Europe');
    const a = KO.build(facts, 'standard', KO.seeded(5)), b = KO.build(facts, 'standard', KO.seeded(5));
    assert.deepEqual(a, b);
    const texts = new Set();
    for (let s = 1; s <= 30; s++) texts.add(KO.build(facts, 'standard', KO.seeded(s)).rounds.map(r => r.text).join('|'));
    assert.ok(texts.size > 20, 'sets vary');
  });

  test('no country sits on a numeric threshold', () => {
    const facts = factsOf('Asia'), byCode = new Map(facts.map(f => [f.code, f]));
    for (let seed = 1; seed <= 60; seed++) {
      const set = KO.build(facts, 'hard', KO.seeded(seed));
      let standing = facts.map(f => f.code);
      for (const r of set.rounds) {
        const m = /smaller than ([\d,]+) km/.exec(r.text);
        if (m) { const x = Number(m[1].replace(/,/g, '')); standing.forEach(c => assert.ok(Math.abs(byCode.get(c).area - x) / x >= C.margin.area, c + ' is too close to ' + x)); }
        standing = standing.filter(c => r.out.indexOf(c) < 0);
      }
    }
  });

  test('a continent that is too small is refused rather than looping', () => {
    assert.throws(() => KO.build(factsOf('Europe').slice(0, 4), 'standard', KO.seeded(1)));
  });
});
