/**
 * Lost Signal: the puzzle engine. Pure: no DOM, no map, no clock. It runs in the browser (window.LostSignal) and in Node (the tests).
 *
 * A mystery country, and clues about it that arrive one at a time. The fewer clues a player needs, the better the rating.
 * The game (game.js) builds one facts row per playable country and hands the list to pickTarget() and build():
 *   { code (ISO alpha-3), name, ct (continent), sr (sub-region), capital, area (km2), pop, borders: [codes of playable neighbours],
 *     lat, lon (of the main landmass), coast (Knockout.COAST string, or null when unknown) }
 * Two things only the map can answer come in as helpers:
 *   landIn(code, lat, lon, km) -> true when that country has land inside the circle
 *   flag: [ { name, pct } ] for the mystery country (or null when the flag could not be read)
 *
 * build() -> { clues: [ { type, text, note, show } ] }. Every clue is true of the mystery country. `show` says what the map draws:
 *   { codes: [codes] } highlighted countries, { circle: { lat, lon, km, has } }, { flag: [{ name, pct }] }, or nothing.
 * Every tunable number is in CONFIG.
 */
(function (root) {
  'use strict';

  var CONFIG = {
    // clues = how many are drawn from the kinds a country can answer. pool = which countries can be the mystery country.
    // size.gap = how many places away in the size ranking the two comparison countries may sit (a small gap is a tight, helpful bracket).
    // decoysNearby = the two false neighbours come from the mystery country's own continent. circle.km = radii a circle may have.
    tiers: {
      standard: { clues: 7, types: ['region', 'borders', 'capital', 'flag', 'ocean', 'size', 'land', 'circle'], pool: { minPop: 4e6 },
                  size: { gap: [1, 2] }, decoysNearby: false, circle: { km: [600, 800, 1000, 1500] } },
      hard:     { clues: 6, types: ['borders', 'capital', 'flag', 'ocean', 'size', 'land', 'circle'], pool: {},
                  size: { gap: [4, 9] }, decoysNearby: true, circle: { km: [250, 400, 600, 800] } }
    },
    // clues used -> rating and points. The first row whose max covers the count wins. A puzzle that is not solved has no rating and scores 0.
    rating: [
      { max: 1, name: 'Legendary', points: 1000 }, { max: 2, name: 'Expert', points: 800 }, { max: 3, name: 'Genius', points: 600 },
      { max: 4, name: 'Good', points: 400 }, { max: 6, name: 'Getting there', points: 200 }, { max: Infinity, name: 'Keep practising', points: 50 }
    ],
    flag: { minPct: 3 },                                  // a flag colour under this share of the flag is left out
    circle: { tries: 120, farMin: 1.15, farMax: 2.4, nearMax: 0.85 },    // where the centre goes, in radii from the country's centre (far = no land inside, near = land inside)
    earthKm: 6371,
    // what the map draws for each kind of clue, by name (game.js reads these)
    regionUsesSub: true
  };

  var rad = function (d) { return d * Math.PI / 180; }, deg = function (r) { return r * 180 / Math.PI; };
  function km(a, b) {                                      // great-circle distance in km between { lat, lon } points
    var dl = rad(b.lat - a.lat), dn = rad(b.lon - a.lon);
    var h = Math.sin(dl / 2) * Math.sin(dl / 2) + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dn / 2) * Math.sin(dn / 2);
    return 2 * CONFIG.earthKm * Math.asin(Math.min(1, Math.sqrt(h)));
  }
  function dest(p, bearing, dist) {                        // the point `dist` km from p along a bearing in degrees
    var d = dist / CONFIG.earthKm, b = rad(bearing), la = rad(p.lat), lo = rad(p.lon);
    var la2 = Math.asin(Math.sin(la) * Math.cos(d) + Math.cos(la) * Math.sin(d) * Math.cos(b));
    var lo2 = lo + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(la), Math.cos(d) - Math.sin(la) * Math.sin(la2));
    return { lat: deg(la2), lon: ((deg(lo2) + 540) % 360) - 180 };
  }
  function shuffle(a, rng) { a = a.slice(); for (var i = a.length - 1; i > 0; i--) { var j = Math.floor(rng() * (i + 1)), t = a[i]; a[i] = a[j]; a[j] = t; } return a; }
  function pick(a, rng) { return a[Math.floor(rng() * a.length)]; }
  function seeded(s) {                                    // a small seeded generator: a number or a string in, () -> [0, 1) out
    var h = 1779033703 ^ String(s).length;
    for (var i = 0; i < String(s).length; i++) { h = Math.imul(h ^ String(s).charCodeAt(i), 3432918353); h = (h << 13) | (h >>> 19); }
    var a = h >>> 0;
    return function () { a = (a + 0x6D2B79F5) >>> 0; var t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  }
  var fmt = function (n) { return Math.round(n).toLocaleString('en-US'); };
  var plural = function (n, one, many) { return n + ' ' + (n === 1 ? one : many); };

  function pointsFor(clues) {
    for (var i = 0; i < CONFIG.rating.length; i++) if (clues <= CONFIG.rating[i].max) return CONFIG.rating[i].points;
    return 0;
  }
  function ratingFor(clues) {
    for (var i = 0; i < CONFIG.rating.length; i++) if (clues <= CONFIG.rating[i].max) return CONFIG.rating[i].name;
    return CONFIG.rating[CONFIG.rating.length - 1].name;
  }

  // ---------- who can be the mystery country ----------
  // region: a continent name from the facts' ct, or null for all. day: 'YYYY-MM-DD' for the daily puzzle (the same country for everyone), or null for a random one.
  function pool(facts, tierName, region) {
    var P = (CONFIG.tiers[tierName] || CONFIG.tiers.standard).pool;
    return facts.filter(function (f) { return (!P.minPop || f.pop >= P.minPop) && (!region || f.ct === region) && f.capital; }).sort(function (a, b) { return a.code < b.code ? -1 : 1; });
  }
  function pickTarget(facts, tierName, day, region, rng) {
    var list = pool(facts, tierName, region);
    if (!list.length) throw new Error('No country to hide.');
    var r = day ? seeded('lostsignal:' + tierName + ':' + day) : (rng || Math.random);
    return list[Math.floor(r() * list.length)];
  }

  // ---------- the clue kinds. Each returns a clue, or null when this country cannot be asked about that way. ----------
  var OCEANS = { A: 'the Atlantic', P: 'the Pacific', I: 'the Indian Ocean', M: 'the Mediterranean' };
  var KINDS = {
    region: function (t) {
      var where = CONFIG.regionUsesSub && t.sr && t.sr.indexOf(t.ct) < 0 ? t.sr + ' (' + t.ct + ')' : (t.sr || t.ct);
      return where ? { text: 'It is in ' + where + '.', show: null } : null;
    },
    borders: function (t, ctx) {
      var real = ctx.facts.filter(function (f) { return t.borders.indexOf(f.code) >= 0; });
      if (!real.length) return null;
      var near = ctx.tier.decoysNearby, others = ctx.facts.filter(function (f) { return f.code !== t.code && t.borders.indexOf(f.code) < 0 && (!near || f.ct === t.ct); });
      if (others.length < 2) others = ctx.facts.filter(function (f) { return f.code !== t.code && t.borders.indexOf(f.code) < 0; });
      var three = shuffle([pick(real, ctx.rng)].concat(shuffle(others, ctx.rng).slice(0, 2)), ctx.rng);
      return { text: 'It borders one of these 3 countries: ' + three.map(function (f) { return f.name; }).join(', ') + '.', note: 'Only one of them is a real neighbour.', show: { codes: three.map(function (f) { return f.code; }) } };
    },
    capital: function (t) {
      var n = String(t.capital || '').replace(/[^A-Za-zÀ-ɏ]/g, '').length;
      return n ? { text: 'The capital is ' + n + ' letters long.', show: null } : null;
    },
    flag: function (t, ctx) {
      var fl = ctx.helpers && ctx.helpers.flag;
      if (!fl || !fl.length) return null;
      return { text: 'These colours make up the flag.', show: { flag: fl } };
    },
    ocean: function (t) {
      if (t.coast == null) return null;
      var seas = ['A', 'P', 'I', 'M'].filter(function (c) { return t.coast.indexOf(c) >= 0; }).map(function (c) { return OCEANS[c]; });
      return { text: seas.length ? 'It borders ' + seas.join(' and ') + '.' : 'It borders no ocean.', note: 'Seas such as the Baltic, Caribbean and Red Sea count with their ocean.', show: null };
    },
    size: function (t, ctx) {
      var ranked = ctx.facts.slice().sort(function (a, b) { return a.area - b.area; }), i = ranked.findIndex(function (f) { return f.code === t.code; }), g = ctx.tier.size.gap;
      var lo = ranked[i - (g[0] + Math.floor(ctx.rng() * (g[1] - g[0] + 1)))], hi = ranked[i + (g[0] + Math.floor(ctx.rng() * (g[1] - g[0] + 1)))];
      var li = ranked.indexOf(lo), hj = ranked.indexOf(hi);
      while (lo && lo.area >= t.area) lo = ranked[--li];            // strictly smaller and strictly larger, even if two countries tie
      while (hi && hi.area <= t.area) hi = ranked[++hj];
      if (!lo || !hi) return null;
      return { text: 'It is larger than ' + lo.name + ' but smaller than ' + hi.name + '.', show: { codes: [lo.code, hi.code] } };
    },
    land: function (t) {
      var n = t.borders.length;
      return { text: n === 0 ? 'It shares a land border with no countries.' : 'It shares a land border with ' + plural(n, 'country', 'countries') + '.', show: null };
    },
    circle: function (t, ctx) {
      if (!ctx.helpers || !ctx.helpers.landIn) return null;
      var C = CONFIG.circle, here = { lat: t.lat, lon: t.lon };
      for (var i = 0; i < C.tries; i++) {
        var radius = pick(ctx.tier.circle.km, ctx.rng), want = ctx.rng() < 0.5;
        var c = want ? dest(here, ctx.rng() * 360, ctx.rng() * radius * C.nearMax) : dest(here, ctx.rng() * 360, radius * (C.farMin + ctx.rng() * (C.farMax - C.farMin)));
        if (ctx.helpers.landIn(t.code, c.lat, c.lon, radius) !== want) continue;
        return { text: want ? 'The country has land inside this green circle.' : 'The country has NO land inside this red circle.', note: 'Radius: ' + fmt(radius) + ' km.', show: { circle: { lat: c.lat, lon: c.lon, km: radius, has: want } } };
      }
      return null;
    }
  };

  // ---------- a puzzle ----------
  // The kinds are drawn in a random order (seeded for the daily puzzle), the first `clues` that this country can answer are kept.
  function build(facts, target, tierName, rng, helpers) {
    rng = rng || Math.random;
    var tier = CONFIG.tiers[tierName] || CONFIG.tiers.standard, ctx = { facts: facts, tier: tier, rng: rng, helpers: helpers || {} }, clues = [];
    shuffle(tier.types, rng).forEach(function (type) {
      if (clues.length >= tier.clues) return;
      var c = KINDS[type](target, ctx);
      if (c) { c.type = type; c.note = c.note || ''; clues.push(c); }
    });
    return { clues: clues, tier: tierName };
  }

  var api = { CONFIG: CONFIG, build: build, pickTarget: pickTarget, pool: pool, ratingFor: ratingFor, pointsFor: pointsFor, seeded: seeded, km: km, dest: dest };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.LostSignal = api;
})(typeof window !== 'undefined' ? window : globalThis);
