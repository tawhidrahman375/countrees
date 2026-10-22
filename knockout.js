/**
 * Country Knockout: the rules engine. Pure: no DOM, no map, no clock. It runs in the browser (window.Knockout) and in Node (the tests).
 *
 * The game (game.js) builds one facts row per playable country of the chosen continent and hands the list to build():
 *   { code (ISO alpha-3), name, area (km2), lat (degrees, of the main landmass), pop (people) }
 * The coast facts (landlocked, Mediterranean, oceans) are not in data.js or on the map, so they live here, in COAST.
 *
 * build(facts, tier, rng) -> { rounds: [ { key, text, tag, note, out: [codes] } ], survivors: [codes] }
 * Every round knocks out at least one country that is still standing, no country is knocked out twice, and the last round leaves at least one.
 * Every tunable number is in CONFIG.
 */
(function (root) {
  'use strict';

  var CONFIG = {
    // The four continents. cts = the `ct` values in data.js that belong to it. view = the part of the world the map frames, in degrees.
    // order is the daily rotation for free players (see Economy.knockoutContinent in player.js).
    order: ['Europe', 'Americas', 'Africa', 'Asia'],
    continents: {
      Europe:   { cts: ['Europe'],                          view: { lon: [-26, 46],   lat: [33, 72] } },
      Americas: { cts: ['North America', 'South America'],  view: { lon: [-170, -30], lat: [-57, 74] } },
      Africa:   { cts: ['Africa'],                          view: { lon: [-20, 53],   lat: [-36, 38] } },
      Asia:     { cts: ['Asia'],                            view: { lon: [25, 150],   lat: [-11, 78] } }
    },

    // Rule sets. keys = the rules a game may draw from, each at most once. elim = share of the countries still standing that one rule may knock out.
    // minOut = fewest countries a rule may knock out. final = how many may be left at the end. tries = random attempts before the limits are relaxed.
    tiers: {
      standard: { rounds: 5, keys: ['landlocked', 'med', 'atl', 'pac', 'ind', 'letter', 'pop', 'area'],
                  elim: [0.12, 0.42], minOut: 2, final: [2, 12], lists: 'standard' },
      hard:     { rounds: 6, keys: ['landlocked', 'med', 'atl', 'pac', 'ind', 'letter', 'pop', 'area', 'lat'],
                  elim: [0.10, 0.40], minOut: 2, final: [1, 8], lists: 'hard' }
    },
    relax: { widenElim: 0.12, widenFinal: 4, steps: 3 },   // when no set is found in `tries`, each step loosens the limits by this much
    tries: 300,

    // thresholds a rule may use. Hard adds finer cuts.
    lists: {
      standard: { area: [5000, 10000, 25000, 50000, 100000, 250000, 500000, 1000000],
                  pop:  [0.5, 1, 2, 5, 10, 20, 50, 100],                      // millions
                  lat:  [],
                  letters: 'ABCDEFGHIKLMNOPRSTUZ' },
      hard:     { area: [2500, 5000, 10000, 15000, 25000, 50000, 75000, 100000, 150000, 250000, 500000, 750000, 1000000],
                  pop:  [0.25, 0.5, 0.75, 1, 2, 3, 5, 7, 10, 15, 20, 30, 50, 75, 100],
                  lat:  [-20, -10, 0, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55, 60],   // degrees N (negative = S)
                  letters: 'ABCDEFGHIJKLMNOPRSTUVYZ' }
    },
    // A threshold is refused when a country still standing sits this close to it (as a share, or degrees for latitude): no knife-edge calls.
    margin: { area: 0.06, pop: 0.06, lat: 3 },

    // what the ocean rules mean, shown under the rule so nobody has to argue about the Baltic
    notes: {
      landlocked: 'No coast on any ocean or open sea. The Caspian does not count.',
      med: 'Has a coast on the Mediterranean Sea itself.',
      atl: 'Atlantic coast, including its seas: North, Baltic, Caribbean, Gulf of Guinea.',
      pac: 'Pacific coast, including its seas: South China, Japan, Bering, Philippine.',
      ind: 'Indian Ocean coast, including its seas: Red Sea, Persian Gulf, Bay of Bengal.',
      area: 'Land area from the map.',
      pop: 'World Bank, 2025.',
      lat: 'Latitude of the main landmass, from the map.',
      letter: 'Spelled as shown on the map. Accents are ignored.'
    }
  };

  // Coast facts per country. L = landlocked, M = Mediterranean, A = Atlantic, P = Pacific, I = Indian. '' = coast on none of these (Black Sea only).
  // Atlantic, Pacific and Indian count their marginal seas (see CONFIG.notes). Azerbaijan, Kazakhstan and Turkmenistan touch only the Caspian: landlocked.
  var COAST = {
    // Europe
    ALB: 'M', AND: 'L', AUT: 'L', BEL: 'A', BGR: '', BIH: 'M', BLR: 'L', CHE: 'L', CYP: 'M', CZE: 'L', DEU: 'A', DNK: 'A', ESP: 'MA', EST: 'A',
    FIN: 'A', FRA: 'MA', GBR: 'A', GRC: 'M', HRV: 'M', HUN: 'L', IRL: 'A', ISL: 'A', ITA: 'M', UNK: 'L', LIE: 'L', LTU: 'A', LUX: 'L', LVA: 'A',
    MCO: 'M', MDA: 'L', MKD: 'L', MLT: 'M', MNE: 'M', NLD: 'A', NOR: 'A', POL: 'A', PRT: 'A', ROU: '', RUS: 'AP', SMR: 'L', SRB: 'L', SVK: 'L',
    SVN: 'M', SWE: 'A', UKR: '', VAT: 'L',
    // Asia
    AFG: 'L', ARE: 'I', ARM: 'L', AZE: 'L', BGD: 'I', BHR: 'I', BRN: 'P', BTN: 'L', CHN: 'P', GEO: '', IDN: 'IP', IND: 'I', IRN: 'I', IRQ: 'I',
    ISR: 'MI', JOR: 'I', JPN: 'P', KAZ: 'L', KGZ: 'L', KHM: 'P', KOR: 'P', KWT: 'I', LAO: 'L', LBN: 'M', LKA: 'I', MDV: 'I', MMR: 'I', MNG: 'L',
    MYS: 'IP', NPL: 'L', OMN: 'I', PAK: 'I', PHL: 'P', PRK: 'P', PSE: 'M', QAT: 'I', SAU: 'I', SGP: 'P', SYR: 'M', THA: 'IP', TJK: 'L', TKM: 'L',
    TLS: 'I', TUR: 'M', TWN: 'P', UZB: 'L', VNM: 'P', YEM: 'I',
    // Africa
    AGO: 'A', BDI: 'L', BEN: 'A', BFA: 'L', BWA: 'L', CAF: 'L', CIV: 'A', CMR: 'A', COD: 'A', COG: 'A', COM: 'I', CPV: 'A', DJI: 'I', DZA: 'M',
    EGY: 'MI', ERI: 'I', ETH: 'L', GAB: 'A', GHA: 'A', GIN: 'A', GMB: 'A', GNB: 'A', GNQ: 'A', KEN: 'I', LBR: 'A', LBY: 'M', LSO: 'L', MAR: 'MA',
    MDG: 'I', MLI: 'L', MOZ: 'I', MRT: 'A', MUS: 'I', MWI: 'L', NAM: 'A', NER: 'L', NGA: 'A', RWA: 'L', SDN: 'I', SEN: 'A', SLE: 'A', SOM: 'I',
    SSD: 'L', STP: 'A', SWZ: 'L', SYC: 'I', TCD: 'L', TGO: 'A', TUN: 'M', TZA: 'I', UGA: 'L', ZAF: 'AI', ZMB: 'L', ZWE: 'L',
    // North America
    ATG: 'A', BHS: 'A', BLZ: 'A', BRB: 'A', CAN: 'AP', CRI: 'AP', CUB: 'A', DMA: 'A', DOM: 'A', GRD: 'A', GRL: 'A', GTM: 'AP', HND: 'AP', HTI: 'A',
    JAM: 'A', KNA: 'A', LCA: 'A', MEX: 'AP', NIC: 'AP', PAN: 'AP', SLV: 'P', TTO: 'A', USA: 'AP', VCT: 'A',
    // South America
    ARG: 'A', BOL: 'L', BRA: 'A', CHL: 'P', COL: 'AP', ECU: 'P', GUY: 'A', PER: 'P', PRY: 'L', SUR: 'A', URY: 'A', VEN: 'A',
    // Oceania (not a Knockout continent: used by Lost Signal's ocean clue)
    AUS: 'IP', FJI: 'P', FSM: 'P', KIR: 'P', MHL: 'P', NRU: 'P', NZL: 'P', PLW: 'P', PNG: 'P', SLB: 'P', TON: 'P', TUV: 'P', VUT: 'P', WSM: 'P'
  };

  // ---------- helpers ----------
  var plain = function (s) { return String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase(); };
  function shuffle(a, rng) { a = a.slice(); for (var i = a.length - 1; i > 0; i--) { var j = Math.floor(rng() * (i + 1)), t = a[i]; a[i] = a[j]; a[j] = t; } return a; }
  function pick(a, rng) { return a[Math.floor(rng() * a.length)]; }
  var fmtInt = function (n) { return Math.round(n).toLocaleString('en-US'); };
  var fmtLat = function (d) { return d === 0 ? 'the Equator' : d < 0 ? (-d) + '°S' : d + '°N'; };
  var fmtMillions = function (m) { return m + ' million'; };

  var hasCoast = function (code, letter) { var c = COAST[code]; return c != null && c.indexOf(letter) >= 0; };

  // ---------- rule variants ----------
  // Each key gives a list of candidates: { key, text, tag, note, test(fact) -> true when the country is knocked out, near(fact) -> true when too close to call }.
  function variantsOf(key, tier) {
    var L = CONFIG.lists[tier.lists], N = CONFIG.notes, M = CONFIG.margin, out = [];
    if (key === 'landlocked') out.push({ key: key, text: 'Every landlocked country is out.', tag: 'Landlocked', note: N.landlocked, test: function (f) { return hasCoast(f.code, 'L'); } });
    if (key === 'med') out.push({ key: key, text: 'Every country on the Mediterranean is out.', tag: 'Mediterranean coast', note: N.med, test: function (f) { return hasCoast(f.code, 'M'); } });
    var oceans = { atl: ['A', 'Atlantic'], pac: ['P', 'Pacific'], ind: ['I', 'Indian Ocean'] };
    if (oceans[key]) {
      var o = oceans[key];
      out.push({ key: key, text: key === 'ind' ? 'Every country on the Indian Ocean is out.' : 'Every country on the ' + o[1] + ' is out.', tag: o[1] + ' coast', note: N[key],
        test: function (f) { return hasCoast(f.code, o[0]); } });
    }
    if (key === 'letter') {
      L.letters.split('').forEach(function (ch) {
        out.push({ key: key, text: 'Every country with the letter ' + ch + ' in its name is out.', tag: 'Letter ' + ch, note: N.letter, test: function (f) { return plain(f.name).indexOf(ch.toLowerCase()) >= 0; } });
      });
    }
    if (key === 'area') {
      L.area.forEach(function (x) {
        out.push({ key: key, text: 'Every country smaller than ' + fmtInt(x) + ' km² is out.', tag: 'Under ' + fmtInt(x) + ' km²', note: N.area,
          test: function (f) { return f.area < x; }, near: function (f) { return Math.abs(f.area - x) / x < M.area; } });
      });
    }
    if (key === 'pop') {
      L.pop.forEach(function (m) {
        var x = m * 1e6;
        out.push({ key: key, text: 'Every country with under ' + fmtMillions(m) + ' people is out.', tag: 'Under ' + fmtMillions(m), note: N.pop,
          test: function (f) { return f.pop < x; }, near: function (f) { return Math.abs(f.pop - x) / x < M.pop; } });
      });
    }
    if (key === 'lat') {
      L.lat.forEach(function (x) {
        out.push({ key: key, text: 'Every country above ' + fmtLat(x) + ' is out.', tag: 'Above ' + fmtLat(x), note: N.lat, test: function (f) { return f.lat > x; }, near: function (f) { return Math.abs(f.lat - x) < M.lat; } });
        out.push({ key: key, text: 'Every country below ' + fmtLat(x) + ' is out.', tag: 'Below ' + fmtLat(x), note: N.lat, test: function (f) { return f.lat < x; }, near: function (f) { return Math.abs(f.lat - x) < M.lat; } });
      });
    }
    return out;
  }

  var cache = {};
  function variantsFor(key, tier) { var id = tier.lists + ':' + key; return cache[id] || (cache[id] = variantsOf(key, tier)); }

  // ---------- building a set ----------
  // One attempt with the given limits. Returns { rounds, standing } or null.
  function attempt(facts, tier, lim, rng) {
    var standing = facts.slice(), rounds = [], keys = shuffle(tier.keys, rng);
    for (var r = 0; r < tier.rounds; r++) {
      var left = tier.rounds - r - 1;
      var minLeft = lim.final[0] + left;                       // every later round still has to knock out one and leave the minimum
      var cands = [];
      keys.forEach(function (k) {
        if (rounds.some(function (x) { return x.key === k; })) return;
        var ok = variantsFor(k, tier).filter(function (v) {
          if (v.near && standing.some(v.near)) return false;
          var n = 0; standing.forEach(function (f) { if (v.test(f)) n++; });
          v.n = n;
          return n >= Math.max(lim.minOut, Math.ceil(standing.length * lim.elim[0])) && n <= Math.floor(standing.length * lim.elim[1]) && standing.length - n >= minLeft;
        });
        if (ok.length) cands.push(ok);
      });
      if (!cands.length) return null;
      var v = pick(pick(cands, rng), rng);                      // a rule first, then one of its thresholds: every kind of rule gets a fair turn
      var gone = standing.filter(v.test);
      rounds.push({ key: v.key, text: v.text, tag: v.tag, note: v.note, out: gone.map(function (f) { return f.code; }) });
      standing = standing.filter(function (f) { return !v.test(f); });
    }
    if (standing.length < lim.final[0] || standing.length > lim.final[1]) return null;
    return { rounds: rounds, standing: standing };
  }

  /**
   * facts: the countries of one continent. tier: 'standard' | 'hard'. rng: () -> [0, 1), Math.random by default.
   * Always returns a set: the limits are relaxed step by step if the first ones cannot be met (small continents, odd data).
   */
  function build(facts, tierName, rng) {
    rng = rng || Math.random;
    var tier = CONFIG.tiers[tierName] || CONFIG.tiers.standard;
    if (!facts || facts.length < tier.rounds + tier.final[0]) throw new Error('Not enough countries for a Knockout game.');
    for (var step = 0; step <= CONFIG.relax.steps; step++) {
      var lim = { minOut: tier.minOut, elim: [Math.max(0.05, tier.elim[0] - step * 0.03), Math.min(0.7, tier.elim[1] + step * CONFIG.relax.widenElim)],
        final: [tier.final[0], tier.final[1] + step * CONFIG.relax.widenFinal] };
      for (var i = 0; i < CONFIG.tries; i++) {
        var res = attempt(facts, tier, lim, rng);
        if (res) return { rounds: res.rounds, survivors: res.standing.map(function (f) { return f.code; }), tier: tierName, relaxed: step };
      }
    }
    throw new Error('No valid Knockout set was found.');
  }

  // the countries of a continent that the engine has coast facts for. A country missing from COAST would never be knocked out by a coast rule.
  function missingCoast(codes) { return codes.filter(function (c) { return COAST[c] == null; }); }

  // a small seeded generator, for tests
  function seeded(n) { var a = n >>> 0; return function () { a = (a + 0x6D2B79F5) >>> 0; var t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

  var api = { CONFIG: CONFIG, COAST: COAST, build: build, missingCoast: missingCoast, seeded: seeded, plain: plain };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Knockout = api;
})(typeof window !== 'undefined' ? window : globalThis);
