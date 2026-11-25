/*
 * Player data layer (local, guest-only for now).
 *
 * The game talks to player data ONLY through window.PlayerBackend, and every method returns a Promise.
 * To go online later (Clerk for identity, a database behind it), replace this file with one that
 * exposes the same interface and calls a server. Nothing in the game needs to change. The game never
 * touches localStorage for player data.
 *
 * Anti-tamper design
 * ------------------
 * - The browser only ever sends a finished-run summary. Payouts, XP, bests, streaks and trophies are all
 *   computed here from that summary (Economy.computePayout, Economy.evalTrophies...), never from live
 *   counters, so a server can run the same functions on the same summary and get the same answer.
 * - Every run has a runId and can be paid out once. A second settleRun for the same runId returns the
 *   stored receipt and changes nothing.
 * - Coins and XP change in exactly two functions, awardCoins and awardXp (plus spendCoins for spending).
 *   Each call appends to the transaction log: reason, amount, timestamp, runId.
 *
 * Interface
 * ---------
 *   get()                          -> player object (a copy)
 *   setCatalog({ continents })     -> the playable country codes per continent. The server keeps its own copy.
 *   settleRun(summary)             -> { duplicate, key, payout, level, trophies, streakRewards, newBest, prevBest, best, streak, player }
 *   awardCoins(amount, reason, runId?) / awardXp(amount, reason, runId?)  -> player
 *   spendCoins(amount, reason)     -> player. Rejects with Error('Not enough coins.') if the balance is short.
 *   saveActiveRun(obj) / clearActiveRun()  -> an in-progress All Countries run, so a reload can resume it
 *   deleteMyData()                 -> { local, server } or { pending: true, deleteOn }. Guests: removes the record from the device. Signed in: the server deletes the
 *                                     account now, or (a paid subscription) schedules it for the end of the paid period and the player stays signed in.
 *
 * Cosmetics (skins). Game code never reads or writes the cosmetic fields. It asks through these.
 *   isSubscriber()                 -> boolean. The ONLY place subscriber status is read (subscriberOf below). Clerk and Stripe will set the flag.
 *   ownsSkin(id)                   -> boolean
 *   equippedSkin()                 -> id of the skin in effect: the equipped one, or Default if it is premium and the player is not subscribed
 *   equipSkin(id)                  -> player. Rejects: unknown id, not owned, or premium without a subscription.
 *   purchaseSkin(id)               -> { player, trophies }. The ONLY way to buy. Earnable skins only; spends coins as "skin:<id>".
 *   Every player object returned also carries a derived `view` { subscriber, skin, owned[] } for the UI. It is never stored.
 *
 * Run summary (what the game sends)
 *   { runId, ts, day, mode, variant, endReason, time, score, found, total, foundCodes[], rounds[], cleared, closeCalls, rows[] }
 *   mode: classic | all | capital | corridor | mystery | flag | shape | border | rank | daily
 *   variant: all-ranked | all-chill | corridor-sd | corridor-chill | null
 *   day: the player's local date (YYYY-MM-DD) when the run ended
 *   ticket: the signed start ticket from startRun (signed-in players only). The server refuses a summary without a valid one.
 *
 * Two backends sit behind window.PlayerBackend and every method has the same shape in both:
 *   local   guests. Progress lives in this browser's localStorage. Plays are counted on this device.
 *   remote  signed-in players (window.Auth, auth.js). The server owns the player: balances, bests, trophies, owned skins,
 *           the subscriber flag and the daily play count. The browser sends a finished-run summary and gets the result back.
 *           A localStorage edit can never change anything for a signed-in player. localStorage only caches the last server copy
 *           for display while offline, and that copy never counts as a subscriber.
 *
 * This file also loads in Node (the /api functions require it). The pure rules live here once, so the browser's estimate and the
 * server's payout are the same code: window.Economy in the browser, module.exports.core on the server.
 *
 * Extra methods beyond the original interface (both backends):
 *   startRun({ mode, variant, daily, runId, resume }) -> { ok, reason ('locked' | 'limit' | 'offline'), ticket, usage }
 *       Called when a run starts, never mid-run. Applies the free-tier rules (ECONOMY_CONFIG.gating).
 *   usage()                        -> { subscriber, used, limit, resetsAt, source ('server' | 'device') }
 *   mergeGuest()                   -> offer and merge guest progress into the signed-in account (remote only)
 */
(function () {
  'use strict';

  var root = typeof window !== 'undefined' ? window : globalThis;

  var MODES = ['classic', 'all', 'capital', 'corridor', 'mystery', 'flag', 'shape', 'border', 'rank', 'daily'];
  var VARIANTS = ['all-ranked', 'all-chill', 'corridor-sd', 'corridor-chill'];
  var STORE_KEY = 'countrees-player-v1';
  var SCHEMA = 2;                       // 2: cosmetics (subscriber flag, default skin owned and equipped)

  // ===========================================================================
  // SKINS_CONFIG: plane skins, contrails and boost effects. Cosmetic only: nothing here is read by physics,
  // collision, scoring or the corridor fairness check. Colours are design-token names (see :root in index.html).
  //   tier        default (everyone owns it) | earnable (coins) | premium (subscribers only, never sold for coins)
  //   price       coins, earnable only
  //   requiresTrophy  optional trophy id that must be unlocked before a purchase
  //   plane       shape (key of SKINS_CONFIG.shapes), body, edge, lights, stripe (or null), glow { color, blur, alpha } (or null)
  //   contrail    life (s), width (px), taper (0..1 of width lost by the tail), fadePow (alpha falls as (1 - age) ^ fadePow)
  //               passes: [{ w: width multiple, stops: [[0..1 along the trail, token, alpha]], offset: [dx, dy] px, lat: sideways px (ribbons), shimmer: bool }]
  //               shimmer { waves, speed, width, base, gain }   sparks { every, drift, size, colors[] }
  //   boost       kind streaks | flame | rings, colors[], length (px), glow (0..1)
  // ===========================================================================
  var SKINS_CONFIG = {
    defaultId: 'standard',
    limits: {
      trailPoints: 520,        // most contrail points kept alive
      sparks: 40,              // most spark particles drawn per frame
      bands: 20,               // the contrail is drawn in this many age bands (fewer strokes, smooth fade)
      jumpPx: 160              // a gap bigger than this between two trail points (screen px) breaks the line
    },
    preview: {                 // the looping flight in the shop and on the share card
      period: 4.6,             // seconds for one pass across the map
      amplitude: 0.22,         // height of the swerve, as a fraction of the preview height
      pointGap: 1 / 90,        // seconds between contrail samples
      boostFrom: 0.66, boostTo: 0.9,   // boost shows between these points of each pass
      staticAt: 0.45,          // where in the pass a still frame is taken (shop first paint, profile): trail visible, no boost
      imageAt: 0.8,            // the still frame used in the downloaded share image: trail and boost both visible
      trailScale: 1.6,         // contrails are drawn this much thicker in previews so they read at small size
      planeScale: 0.55,        // plane size per 100 px of preview height
      card: { width: 900, height: 165, lane: 0.68, amp: 0.09, scale: 0.55, trailScale: 1.6 }     // the dark banner on the share card and share image
    },
    shapes: {
      standard: { d: 'M0 -32 C4 -28 5 -19 5 -10 L31 6 L31 12 L5 7 L4 20 L12 26 L12 30 L0 27 L-12 30 L-12 26 L-4 20 L-5 7 L-31 12 L-31 6 L-5 -10 C-5 -19 -4 -28 0 -32 Z',
                  lights: [[-30, 9], [30, 9]], stripe: [-24, 20] },
      delta:    { d: 'M0 -34 C2 -28 3.5 -18 3.5 -8 L30 22 L30 27 L6 21 L4 28 L9 32 L9 34 L0 31 L-9 34 L-9 32 L-4 28 L-6 21 L-30 27 L-30 22 L-3.5 -8 C-3.5 -18 -2 -28 0 -34 Z',
                  lights: [[-29, 24], [29, 24]], stripe: [-28, 24] },
      prop:     { d: 'M0 -30 C3 -26 4 -18 4 -8 C14 -8 30 -2 30 6 C30 10 18 11 4 9 L3 20 C8 22 11 25 11 28 C6 27 3 27 0 29 C-3 27 -6 27 -11 28 C-11 25 -8 22 -3 20 L-4 9 C-18 11 -30 10 -30 6 C-30 -2 -14 -8 -4 -8 C-4 -18 -3 -26 0 -30 Z',
                  lights: [[-29, 6], [29, 6]], stripe: [-24, 22] },
      wing:     { d: 'M0 -30 L8 -8 L32 18 L32 24 L14 20 L6 28 L0 24 L-6 28 L-14 20 L-32 24 L-32 18 L-8 -8 Z',
                  lights: [[-31, 21], [31, 21]], stripe: [-22, 20] }
    },
    skins: [
      { id: 'standard', name: 'Standard', tagline: 'Factory paint. Reliable.', tier: 'default', price: 0, requiresTrophy: null,
        plane: { shape: 'standard', body: 'paper-100', edge: 'ink', lights: 'accent', stripe: null, glow: null },
        contrail: { life: 1.3, width: 4, taper: 0.7, fadePow: 2,
          passes: [ { w: 1.5, offset: [3, 5], stops: [[0, 'ink', 0.18], [1, 'ink', 0.18]] },
                    { w: 1, stops: [[0, 'paper-100', 0.8], [1, 'paper-100', 0.8]] } ] },
        boost: { kind: 'streaks', colors: ['paper-100', 'ink'], length: 56, glow: 0 } },

      { id: 'saffron', name: 'Saffron', tagline: 'Amber wings. A warm wake.', tier: 'earnable', price: 400, requiresTrophy: null,
        plane: { shape: 'standard', body: 'sk-saffron-1', edge: 'ink', lights: 'paper-100', stripe: 'sk-saffron-2', glow: null },
        contrail: { life: 1.6, width: 4.5, taper: 0.75, fadePow: 1.6,
          passes: [ { w: 1.6, offset: [3, 5], stops: [[0, 'ink', 0.14], [1, 'ink', 0.14]] },
                    { w: 3.6, stops: [[0, 'sk-saffron-1', 0.22], [1, 'sk-saffron-1', 0.22]] },
                    { w: 1, stops: [[0, 'sk-saffron-2', 0.95], [0.5, 'sk-saffron-1', 0.8], [1, 'sk-saffron-1', 0.6]] },
                    { w: 0.35, stops: [[0, 'paper-100', 0.9], [1, 'paper-100', 0.5]] } ] },
        boost: { kind: 'streaks', colors: ['sk-saffron-2', 'sk-saffron-1'], length: 60, glow: 0.3 } },

      { id: 'cobalt', name: 'Cobalt', tagline: 'Twin ribbons over open water.', tier: 'earnable', price: 900, requiresTrophy: null,
        plane: { shape: 'standard', body: 'sk-cobalt-1', edge: 'ink', lights: 'sk-cobalt-2', stripe: 'paper-100', glow: null },
        contrail: { life: 1.9, width: 3, taper: 0.6, fadePow: 1.5,
          passes: [ { w: 1.8, lat: 6, offset: [2, 4], stops: [[0, 'ink', 0.14], [1, 'ink', 0.14]] },
                    { w: 1.8, lat: -6, offset: [2, 4], stops: [[0, 'ink', 0.14], [1, 'ink', 0.14]] },
                    { w: 5, stops: [[0, 'sk-cobalt-2', 0.2], [1, 'sk-cobalt-2', 0.2]] },
                    { w: 1, lat: 6, stops: [[0, 'paper-100', 0.95], [0.4, 'sk-cobalt-2', 0.9], [1, 'sk-cobalt-1', 0.8]] },
                    { w: 1, lat: -6, stops: [[0, 'paper-100', 0.95], [0.4, 'sk-cobalt-2', 0.9], [1, 'sk-cobalt-1', 0.8]] } ] },
        boost: { kind: 'streaks', colors: ['sk-cobalt-2', 'paper-100'], length: 64, glow: 0.4 } },

      { id: 'concorde', name: 'Concorde', tagline: 'Supersonic delta. A neon wake that glows after dark.', tier: 'premium', price: 0, requiresTrophy: null,
        plane: { shape: 'delta', body: 'paper-100', edge: 'ink', lights: 'sk-neon-2', stripe: 'sk-neon-1', glow: { color: 'sk-neon-1', blur: 14, alpha: 0.7 } },
        contrail: { life: 2.3, width: 4, taper: 0.8, fadePow: 1.4,
          passes: [ { w: 2.2, offset: [3, 5], stops: [[0, 'ink', 0.24], [1, 'ink', 0.24]] },
                    { w: 4.4, stops: [[0, 'sk-neon-1', 0.26], [0.5, 'sk-neon-2', 0.22], [1, 'sk-neon-2', 0.18]] },
                    { w: 1.1, stops: [[0, 'sk-neon-3', 1], [0.25, 'sk-neon-1', 0.95], [1, 'sk-neon-2', 0.9]] },
                    { w: 0.35, stops: [[0, 'sk-neon-3', 1], [1, 'sk-neon-3', 0.8]] } ] },
        boost: { kind: 'streaks', colors: ['sk-neon-1', 'sk-neon-2'], length: 74, glow: 0.7 } },

      { id: 'spitfire', name: 'Spitfire', tagline: 'Afterburner embers. Loud, quick, stubborn.', tier: 'premium', price: 0, requiresTrophy: null,
        plane: { shape: 'prop', body: 'sk-spit-body', edge: 'ink', lights: 'sk-ember-3', stripe: 'sk-ember-2', glow: { color: 'sk-ember-1', blur: 8, alpha: 0.5 } },
        contrail: { life: 1.5, width: 3.6, taper: 0.7, fadePow: 1.7,
          passes: [ { w: 1.8, offset: [3, 5], stops: [[0, 'ink', 0.2], [1, 'ink', 0.2]] },
                    { w: 3.4, stops: [[0, 'sk-ember-1', 0.3], [1, 'sk-ember-3', 0.2]] },
                    { w: 1, stops: [[0, 'sk-ember-2', 1], [0.4, 'sk-ember-1', 0.95], [1, 'sk-ember-3', 0.8]] },
                    { w: 0.35, stops: [[0, 'sk-ember-2', 1], [1, 'sk-ember-2', 0.5]] } ],
          sparks: { every: 3, drift: 26, size: 2.1, colors: ['sk-ember-2', 'sk-ember-1', 'sk-ember-3'] } },
        boost: { kind: 'flame', colors: ['sk-ember-2', 'sk-ember-1', 'sk-ember-3'], length: 78, glow: 0.8 } },

      { id: 'stealth', name: 'Stealth', tagline: 'Barely there. A faint sweep on the radar.', tier: 'premium', price: 0, requiresTrophy: null,
        plane: { shape: 'wing', body: 'sk-stealth-1', edge: 'sk-stealth-2', lights: 'sk-stealth-3', stripe: null, glow: { color: 'sk-stealth-2', blur: 8, alpha: 0.45 } },
        contrail: { life: 2.4, width: 2.8, taper: 0.7, fadePow: 1.3,
          passes: [ { w: 1.8, offset: [2, 4], stops: [[0, 'ink', 0.16], [1, 'ink', 0.16]] },
                    { w: 3.6, shimmer: true, stops: [[0, 'sk-stealth-2', 0.18], [1, 'sk-stealth-3', 0.12]] },
                    { w: 1, shimmer: true, stops: [[0, 'sk-stealth-2', 0.75], [1, 'sk-stealth-3', 0.55]] },
                    { w: 0.3, shimmer: true, stops: [[0, 'paper-100', 0.6], [1, 'paper-100', 0.3]] } ],
          shimmer: { waves: 3, speed: 0.9, width: 0.3, base: 0.5, gain: 1.2 } },
        boost: { kind: 'rings', colors: ['sk-stealth-2', 'sk-stealth-3'], length: 70, glow: 0.4 } }
    ]
  };

  // ===========================================================================
  // ECONOMY_CONFIG: every number the economy uses. Tune here.
  // ===========================================================================
  var ECONOMY_CONFIG = {
    // What each board is. Unknown boards are { kind: 'score', cls: 'plain' }.
    //   kind: which payout formula (all = countries found, sd = rounds survived, score = points)
    //   cls:  ranked / chill / plain, which picks the multiplier
    //   board: the leaderboard id, where it differs from the key
    boards: {
      'all-ranked':     { kind: 'all',   cls: 'ranked', board: 'all-countries-ranked' },
      'all-chill':      { kind: 'all',   cls: 'chill',  board: 'all-countries-chill' },
      'corridor-sd':    { kind: 'sd',    cls: 'ranked', board: 'corridor-suddendeath' },
      'corridor-chill': { kind: 'score', cls: 'chill',  board: 'corridor-chill' }
    },
    // free tier. Guests and free accounts get freePlaysPerDay plays per UTC day and the free boards. Subscribers get everything.
    gating: {
      freePlaysPerDay: 5,
      countDaily: false,                // false: the daily run does not use up a free play
      dailyIgnoresLocks: true,          // the daily is made of whatever modes the date picks, locked or not, and is free for everyone
      lockedBoards: ['corridor-sd', 'mystery', 'all-ranked', 'all-chill', 'knockout-open', 'lostsignal-open', 'shapematch-open']      // board keys (variant, else mode). Every other board is free
    },
    // Country Knockout. It is not scored, paid or ranked: the economy only decides who may start one.
    //   knockout-daily  free: one game per UTC day, on the continent of the day (continents rotate in this order, one a day from rotationEpoch)
    //   knockout-open   subscribers: any continent, harder rule sets, unlimited replays
    // Lost Signal. Same idea: not scored or ranked, the economy only decides who may start one.
    //   lostsignal-daily  free: today's puzzle (the same country for everyone), once per UTC day. epoch = the day that was puzzle number 1.
    //   lostsignal-open   subscribers: random countries, any region, harder difficulty, unlimited replays
    lostsignal: { variants: ['lostsignal-daily', 'lostsignal-open'], epoch: '2026-10-22' },
    // Shape Match. Same idea again: the economy only decides who may start one.
    //   shapematch-daily  free: today's five shapes (the same for everyone), once per UTC day
    //   shapematch-open   subscribers: random shapes, unlimited replays
    shapematch: { variants: ['shapematch-daily', 'shapematch-open'] },
    knockout: {
      variants: ['knockout-daily', 'knockout-open'],
      continents: ['Europe', 'Americas', 'Africa', 'Asia'],
      rotationEpoch: '2026-01-05'
    },
    // what the server checks on a finished-run summary before it pays anything. A browser can send any numbers, so these bound them.
    validation: {
      dayToleranceDays: 1,              // the summary's local day may differ from the server's UTC day by this much (time zones)
      maxScorePerRound: 1000,           // the most one round can score (600 speed + 400 accuracy)
      minSecondsPerRound: 1,            // a run cannot be shorter than this per round
      minSecondsPerCountry: 1.5,        // All Countries: shortest plausible time per country found
      timeSlackSeconds: 15              // reported play time may not exceed the time since the run started by more than this
    },
    remote: { activeRunMinMs: 15000 },  // a signed-in player's saved run is written to the server at most this often
    tickets: { ttlHours: 72 },          // a run must be settled within this long of its start (a saved All Countries run can wait a day)
    // the playable list the map builds, as the server sees it from data.js: Tuvalu is too small to draw, Greenland is drawn
    catalog: { exclude: ['TUV'], extra: { GRL: 'North America' } },
    payout: {
      minCoins: 3, minXp: 5,            // paid even for a 0 score
      minRunSeconds: 8,                 // a run shorter than this pays nothing (stops quit-instantly farming)
      maxCoins: 2000, maxXp: 4000,      // sanity ceiling for one run
      variantMult: { ranked: 1.5, chill: 0.5, plain: 1 },       // applied to coins and XP
      modes: {
        all:   { unit: 'found',  coinsBase: 2, coinsPerUnit: 0.5,   xpBase: 5, xpPerUnit: 1.5,  clear: { coins: 150, xp: 300 } },
        sd:    { unit: 'rounds', coinsBase: 2, coinsPerUnit: 5,     xpBase: 5, xpPerUnit: 12 },
        score: { unit: 'score',  coinsBase: 2, coinsPerUnit: 0.005, xpBase: 5, xpPerUnit: 0.02 }
      },
      chillDailyCoinCap: 120,           // most coins Chill runs can pay in one local day
      daily: { coins: 50, xp: 100 }     // bonus for completing the daily run, on top of its score payout
    },
    // xp needed to go from level n to n + 1 is round(baseXp * growth ^ (n - 1))
    level: { baseXp: 100, growth: 1.15, max: 500 },
    streakRewards: { 3: 25, 7: 75, 30: 400 },            // coins, claimed once each
    thresholds: {
      allFound: [50, 100, 150],         // countries in one Ranked All Countries run
      sdRounds: [5, 10, 15],            // rounds survived in one Sudden Death run
      runs: [10, 100, 500],             // lifetime runs
      streak: [3, 7, 30],               // daily streak days
      cleanRounds: 5,                   // Corridor rounds cleared with no close calls
      flagPerfectMaxTries: 0,           // wrong clicks allowed per flag for a perfect Flag Finder
      rankPerfect: 5                    // countries in place for a perfect Population Rank round
    },
    limits: { log: 500, receipts: 300, days: 400, found: 400 },
    tiers: ['bronze', 'silver', 'gold', 'platinum'],
    continents: ['Africa', 'Asia', 'Europe', 'North America', 'South America', 'Oceania'],
    trophies: []                        // filled just below
  };

  // ---- trophies: id, name, description, tier (1 to 4), cond(player, summary, ctx) -> true when earned ----
  (function buildTrophies() {
    var T = ECONOMY_CONFIG.trophies, TH = ECONOMY_CONFIG.thresholds;
    function add(id, name, desc, tier, cond) { T.push({ id: id, name: name, desc: desc, tier: tier, cond: cond }); }
    var isKey = function (s, k) { return (s.variant || s.mode) === k; };

    // first run of each mode
    [['classic', 'Wheels up', 'Finish a Classic run.'],
     ['all-ranked', 'Around the world', 'Finish a Ranked All Countries run.'],
     ['all-chill', 'Easy rider', 'Finish a Chill All Countries run.'],
     ['capital', 'Capital idea', 'Finish a Capital Dash run.'],
     ['corridor-sd', 'Sudden start', 'Finish a Sudden Death Corridor run.'],
     ['corridor-chill', 'Threading it', 'Finish a Chill Corridor run.'],
     ['mystery', 'Who goes there', 'Finish a Mystery Corridor run.'],
     ['flag', 'Flag bearer', 'Finish a Flag Finder run.'],
     ['shape', 'Silhouette sleuth', 'Finish a Shape Guesser run.'],
     ['border', 'Border patrol', 'Finish a Border Quiz run.'],
     ['rank', 'Head count', 'Finish a Population Rank run.']].forEach(function (m) {
      add('first_' + m[0].replace('-', '_'), m[1], m[2], 1, function (p) { return (p.stats.runsByKey[m[0]] || 0) >= 1; });
    });

    // feats
    var allNames = ['Half a century', 'Centurion', 'Globetrotter'];
    TH.allFound.forEach(function (n, i) {
      add('all_' + n, allNames[i], 'Find ' + n + ' countries in one Ranked All Countries run.', i + 2, function (p, s) { return isKey(s, 'all-ranked') && s.found >= n; });
    });
    add('all_clear', 'Full clear', 'Find every country in one Ranked All Countries run.', 4, function (p, s) { return isKey(s, 'all-ranked') && s.total > 0 && s.found >= s.total; });
    var sdNames = ['Still flying', 'Steady hands', 'Untouchable'];
    TH.sdRounds.forEach(function (n, i) {
      add('sd_' + n, sdNames[i], 'Survive ' + n + ' rounds in one Sudden Death run.', i + 2, function (p, s) { return isKey(s, 'corridor-sd') && s.cleared >= n; });
    });
    add('clean_flier', 'Clean flier', 'Clear ' + TH.cleanRounds + ' Corridor rounds in one run with no close calls.', 2, function (p, s) {
      return s.mode === 'corridor' && s.cleared >= TH.cleanRounds && s.closeCalls === 0;
    });
    add('flag_perfect', 'Sharp eyes', 'Find all 10 flags in one Flag Finder run with no wrong clicks.', 3, function (p, s) {
      return s.mode === 'flag' && s.rounds.length >= 10 && s.rounds.every(function (r) { return r.ok && (r.tries || 0) <= TH.flagPerfectMaxTries; });
    });
    add('rank_perfect', 'Census taker', 'Rank all five countries in place in every Population Rank round.', 3, function (p, s) {
      return s.mode === 'rank' && s.rounds.length >= 1 && s.rounds.every(function (r) { return r.right >= TH.rankPerfect; });
    });

    // continents: every playable country on the continent, found at least once in any run
    ECONOMY_CONFIG.continents.forEach(function (c) {
      add('continent_' + c.toLowerCase().replace(/ /g, '_'), c + ' mastered', 'Find every country in ' + c + ' at least once.', 3, function (p, s, ctx) {
        var list = (ctx.catalog && ctx.catalog.continents[c]) || [];
        if (!list.length) return false;
        var have = {}; ((p.continents[c] || {}).found || []).forEach(function (k) { have[k] = 1; });
        return list.every(function (k) { return have[k]; });
      });
    });

    // streaks and volume
    var stNames = ['On a roll', 'Week in the air', 'Month of flights'];
    TH.streak.forEach(function (n, i) {
      add('streak_' + n, stNames[i], 'Reach a ' + n + '-day daily streak.', [1, 2, 3][i], function (p) { return p.streak.current >= n || p.streak.longest >= n; });
    });
    // skins: no coin reward, just the badge
    var earnable = function () { return SKINS_CONFIG.skins.filter(function (k) { return k.tier === 'earnable'; }); };
    add('skin_first', 'First Livery', 'Buy your first skin.', 1, function (p) { return earnable().some(function (k) { return p.owned.indexOf(k.id) >= 0; }); });
    add('skin_hangar', 'Hangar', 'Own every skin you can buy with coins.', 3, function (p) { return earnable().length > 0 && earnable().every(function (k) { return p.owned.indexOf(k.id) >= 0; }); });
    var runNames = ['Regular', 'Frequent flier', 'Lifer'];
    TH.runs.forEach(function (n, i) {
      add('runs_' + n, runNames[i], 'Finish ' + n + ' runs.', [1, 2, 3][i], function (p) { return p.stats.runs >= n; });
    });
  })();

  // ===========================================================================
  // pure helpers (shared by the local backend and any future server)
  // ===========================================================================
  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function num(v, d) { v = Number(v); return isFinite(v) ? v : (d || 0); }
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function shiftDay(d, n) { return new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10); }
  function uuid() {
    if (root.crypto && root.crypto.randomUUID) return root.crypto.randomUUID();
    return 'p-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
  }

  function blank() {
    var conts = {};
    ECONOMY_CONFIG.continents.forEach(function (c) { conts[c] = { found: [] }; });
    return {
      v: SCHEMA, createdAt: Date.now(), updatedAt: Date.now(),
      coins: 0, xp: 0, level: 1,
      trophies: {},                                   // id -> unlockedAt (ms)
      bests: {},                                      // board key -> best (number for points modes, object for All Countries and Sudden Death)
      streak: { current: 0, longest: 0, lastDay: null, claimed: {} },
      continents: conts,                              // continent -> { found: [country codes ever found] }
      stats: { runs: 0, countriesFound: 0, roundsSurvived: 0, dailyRuns: 0, runsByKey: {} },
      owned: [SKINS_CONFIG.defaultId], equipped: { skin: SKINS_CONFIG.defaultId },   // cosmetics: skin ids owned, and what is worn
      subscriber: false,                              // set by the subscription service later. Read ONLY by subscriberOf().
      daily: { days: {} },                            // date -> { run: { score, rows, ts } }
      caps: { chill: { day: null, coins: 0 } },
      log: [],                                        // transaction log, newest last
      paid: {},                                       // runId -> receipt, so a run pays once
      activeRun: null,
      ls: { day: null },                              // Lost Signal: the UTC day of the last free puzzle
      sm: { day: null },                              // Shape Match: the UTC day of the last free game
      ko: { day: null },                              // Country Knockout: the UTC day of the last free game (the server's copy of the once-a-day limit)
      migrated: null
    };
  }

  function boardOf(s) { var k = s.mode === 'daily' ? 'daily' : (s.variant || s.mode); return { key: k, info: ECONOMY_CONFIG.boards[k] || { kind: 'score', cls: 'plain' } }; }

  // level from total xp: { level, into (xp earned inside this level), need (xp for the next level) }
  function levelInfo(xp) {
    var L = ECONOMY_CONFIG.level, lvl = 1, rem = Math.max(0, xp);
    function need(n) { return Math.round(L.baseXp * Math.pow(L.growth, n - 1)); }
    while (lvl < L.max && rem >= need(lvl)) { rem -= need(lvl); lvl++; }
    return { level: lvl, into: rem, need: need(lvl) };
  }

  // ---- payout from a finished run summary. Pure: no player state, no clock. ----
  function computePayout(s) {
    var P = ECONOMY_CONFIG.payout, b = boardOf(s), m = P.modes[b.info.kind], mult = P.variantMult[b.info.cls];
    var units = b.info.kind === 'all' ? num(s.found) : b.info.kind === 'sd' ? num(s.cleared) : num(s.score);
    var out = { coins: 0, xp: 0, lines: [], key: b.key, cls: b.info.cls, tooShort: false };
    if (s.mode !== 'daily' && num(s.time) < P.minRunSeconds) { out.tooShort = true; return out; }
    var coins = Math.round((m.coinsBase + m.coinsPerUnit * units) * mult), xp = Math.round((m.xpBase + m.xpPerUnit * units) * mult);
    coins = Math.max(P.minCoins, coins); xp = Math.max(P.minXp, xp);
    out.lines.push({ label: b.info.kind === 'all' ? units + ' found' : b.info.kind === 'sd' ? units + (units === 1 ? ' round' : ' rounds') : units.toLocaleString() + ' pts',
      coins: coins, xp: xp, note: mult === 1 ? '' : 'x' + mult });
    if (b.info.kind === 'all' && m.clear && num(s.total) > 0 && num(s.found) >= num(s.total)) {
      var cc = Math.round(m.clear.coins * mult), cx = Math.round(m.clear.xp * mult);
      out.lines.push({ label: 'Full clear', coins: cc, xp: cx, note: '' }); coins += cc; xp += cx;
    }
    if (s.mode === 'daily') { out.lines.push({ label: 'Daily bonus', coins: P.daily.coins, xp: P.daily.xp, note: '' }); coins += P.daily.coins; xp += P.daily.xp; }
    out.coins = Math.min(P.maxCoins, coins); out.xp = Math.min(P.maxXp, xp);
    return out;
  }

  // ---- bests, keyed by board (mode plus variant) ----
  function isBetter(key, s, prev) {
    var kind = (ECONOMY_CONFIG.boards[key] || { kind: 'score' }).kind;
    if (key === 'daily') return false;
    if (kind === 'all') return s.found > 0 && (!prev || s.found > prev.f || (s.found === prev.f && s.time < prev.t));
    if (kind === 'sd') return s.cleared > 0 && (!prev || s.cleared > prev.r || (s.cleared === prev.r && s.score > prev.p));
    return s.score > 0 && s.score > num(prev);
  }
  function bestFrom(key, s) {
    var kind = (ECONOMY_CONFIG.boards[key] || { kind: 'score' }).kind;
    if (kind === 'all') return { f: s.found, t: s.time, total: s.total };
    if (kind === 'sd') return { r: s.cleared, p: s.score };
    return s.score;
  }

  // ---- the two award functions, and spend. The only code that changes coins or xp. ----
  function logTx(p, kind, amount, reason, runId) {
    p.log.push({ id: uuid(), kind: kind, amount: amount, reason: reason, ts: Date.now(), runId: runId || null, balance: kind === 'coins' ? p.coins : p.xp });
    var max = ECONOMY_CONFIG.limits.log;
    if (p.log.length > max) p.log.splice(0, p.log.length - max);
  }
  function awardCoins(p, amount, reason, runId) {
    amount = Math.floor(num(amount));
    if (!(amount > 0)) return 0;
    p.coins += amount;
    logTx(p, 'coins', amount, reason, runId);
    return amount;
  }
  function awardXp(p, amount, reason, runId) {
    amount = Math.floor(num(amount));
    if (!(amount > 0)) return 0;
    p.xp += amount;
    p.level = levelInfo(p.xp).level;
    logTx(p, 'xp', amount, reason, runId);
    return amount;
  }
  function spendCoins(p, amount, reason) {
    amount = Math.floor(num(amount));
    if (!(amount > 0)) throw new Error('Invalid amount.');
    if (p.coins < amount) throw new Error('Not enough coins.');
    p.coins -= amount;
    logTx(p, 'coins', -amount, reason, null);
    return amount;
  }

  function evalTrophies(p, s, ctx, now) {
    var out = [];
    ECONOMY_CONFIG.trophies.forEach(function (t) {
      if (p.trophies[t.id]) return;
      var ok = false;
      try { ok = !!t.cond(p, s, ctx); } catch (e) { ok = false; }
      if (ok) { p.trophies[t.id] = now; out.push({ id: t.id, name: t.name, desc: t.desc, tier: t.tier }); }
    });
    return out;
  }

  function validate(s) {
    function bad(m) { var e = new Error('Invalid run: ' + m); e.code = 'forged'; throw e; }
    if (!s || typeof s !== 'object') bad('missing summary');
    if (typeof s.runId !== 'string' || s.runId.length < 8 || s.runId.length > 64) bad('runId');
    if (MODES.indexOf(s.mode) < 0) bad('mode');
    if (s.variant != null && VARIANTS.indexOf(s.variant) < 0) bad('variant');
    if (typeof s.day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s.day)) bad('day');
    ['time', 'score', 'found', 'total', 'cleared', 'closeCalls'].forEach(function (k) {
      var v = s[k]; if (typeof v !== 'number' || !isFinite(v) || v < 0 || v > 1e7) bad(k);
    });
    if (s.found > s.total && s.total > 0) bad('found above total');
    if (!Array.isArray(s.foundCodes) || s.foundCodes.length > 500) bad('foundCodes');
    if (!Array.isArray(s.rounds) || s.rounds.length > 500) bad('rounds');
    return s;
  }

  // ---- run keys, the free tier and plausibility. Pure: the browser and the server use the same functions. ----
  // which mode and variant combinations exist: All Countries and Corridor always have a variant, the rest never do, the daily has none
  function runKindOk(mode, variant) {
    if (mode === 'knockout') return ECONOMY_CONFIG.knockout.variants.indexOf(variant) >= 0;
    if (mode === 'lostsignal') return ECONOMY_CONFIG.lostsignal.variants.indexOf(variant) >= 0;
    if (mode === 'shapematch') return ECONOMY_CONFIG.shapematch.variants.indexOf(variant) >= 0;
    if (MODES.indexOf(mode) < 0) return false;
    if (variant != null && VARIANTS.indexOf(variant) < 0) return false;
    if (mode === 'daily') return variant == null;
    return mode === 'all' || mode === 'corridor' ? (variant != null && variant.indexOf(mode + '-') === 0) : variant == null;
  }
  function keyOf(s) { return s.mode === 'daily' ? 'daily' : (s.variant || s.mode); }
  function utcDay(ms) { return new Date(ms).toISOString().slice(0, 10); }
  function nextUtcMidnight(ms) { var d = new Date(ms); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1); }
  function isLocked(key, subscriber) {
    var G = ECONOMY_CONFIG.gating;
    if (subscriber) return false;
    if (key === 'daily' && G.dailyIgnoresLocks) return false;
    return G.lockedBoards.indexOf(key) >= 0;
  }
  function countsAsPlay(key) {
    if (key.indexOf('knockout-') === 0 || key.indexOf('lostsignal-') === 0 || key.indexOf('shapematch-') === 0) return false;     // Country Knockout, Lost Signal and Shape Match have their own limit (a daily game)
    return key === 'daily' ? !!ECONOMY_CONFIG.gating.countDaily : true;
  }
  // Lost Signal stats, kept on this device: points, puzzles, ratings and a streak of UTC days with at least one puzzle played (won or lost).
  // lsApply is pure: it takes the stats and one finished puzzle { day, solved, rating, clues, points } and returns { stats, newDay }.
  function lsBlankStats() { return { points: 0, played: 0, solved: 0, fewest: null, ratings: {}, streak: { current: 0, longest: 0, lastDay: null } }; }
  function lsApply(stats, r) {
    var s = clone(Object.assign(lsBlankStats(), stats && typeof stats === 'object' ? stats : {}));
    s.streak = Object.assign({ current: 0, longest: 0, lastDay: null }, s.streak); s.ratings = s.ratings || {};
    var last = s.streak.lastDay, newDay = last !== r.day && !(last && r.day < last);        // a clock that went backwards changes nothing
    if (newDay) {
      s.streak.current = last && shiftDay(last, 1) === r.day ? num(s.streak.current) + 1 : 1;
      s.streak.lastDay = r.day; s.streak.longest = Math.max(num(s.streak.longest), s.streak.current);
    }
    s.points = num(s.points) + Math.max(0, num(r.points)); s.played = num(s.played) + 1;
    if (r.solved) { s.solved = num(s.solved) + 1; s.ratings[r.rating] = num(s.ratings[r.rating]) + 1; if (s.fewest == null || r.clues < s.fewest) s.fewest = r.clues; }
    return { stats: s, newDay: newDay };
  }
  // the streak to show on a given day: alive if the last puzzle was today or yesterday, otherwise 0
  function lsStreakNow(stats, today) {
    var l = stats && stats.streak && stats.streak.lastDay;
    return l && (l === today || shiftDay(l, 1) === today) ? num(stats.streak.current) : 0;
  }
  // Lost Signal's puzzle number for a UTC day (YYYY-MM-DD)
  function lostsignalNumber(day) { return Math.round((Date.parse(day + 'T00:00:00Z') - Date.parse(ECONOMY_CONFIG.lostsignal.epoch + 'T00:00:00Z')) / 864e5) + 1; }
  // the continent a free player may play on a given UTC day (YYYY-MM-DD). One a day, in ECONOMY_CONFIG.knockout.continents order.
  function knockoutContinent(day) {
    var K = ECONOMY_CONFIG.knockout, n = Math.round((Date.parse(day + 'T00:00:00Z') - Date.parse(K.rotationEpoch + 'T00:00:00Z')) / 864e5), len = K.continents.length;
    return K.continents[((n % len) + len) % len];
  }
  function boardIdOf(key) { var b = ECONOMY_CONFIG.boards[key]; return b && b.board ? b.board : key; }

  // the playable countries per continent, built from data.js rows (the server has no map to build it from)
  function catalogFrom(rows) {
    var C = ECONOMY_CONFIG.catalog, continents = {};
    ECONOMY_CONFIG.continents.forEach(function (c) { continents[c] = []; });
    rows.forEach(function (d) { if (d.s === 1 && C.exclude.indexOf(d.k) < 0 && continents[d.ct]) continents[d.ct].push(d.k); });
    Object.keys(C.extra).forEach(function (k) { var list = continents[C.extra[k]]; if (list && list.indexOf(k) < 0) list.push(k); });
    return { continents: continents };
  }

  // beyond validate(): is this summary believable? ctx: { now, catalogTotal, catalogCodes (object of code -> 1) }. Throws with code 'forged'.
  function plausible(s, ctx) {
    var V = ECONOMY_CONFIG.validation, now = ctx && ctx.now != null ? ctx.now : Date.now();
    function bad(m) { var e = new Error('Invalid run: ' + m); e.code = 'forged'; throw e; }
    if (Math.abs(Date.parse(s.day + 'T00:00:00Z') - Date.parse(utcDay(now) + 'T00:00:00Z')) > V.dayToleranceDays * 864e5) bad('day');
    if (!runKindOk(s.mode, s.variant)) bad('variant');
    var isAll = s.mode === 'all', rounds = s.rounds.length;
    if (!isAll && s.cleared > rounds) bad('cleared');
    if (s.score > Math.max(isAll ? s.found : rounds, 1) * V.maxScorePerRound) bad('score');
    s.rounds.forEach(function (r) { var p = num(r && r.pts, 0); if (p < 0 || p > V.maxScorePerRound) bad('round points'); });
    if (isAll) {
      if (s.total !== 0 && ctx && ctx.catalogTotal && s.total !== ctx.catalogTotal) bad('total');
      if (s.found > 0 && s.time < s.found * V.minSecondsPerCountry) bad('time');
    } else if (s.time < rounds * V.minSecondsPerRound) bad('time');
    if (ctx && ctx.catalogCodes) s.foundCodes.forEach(function (c) { if (!ctx.catalogCodes[c]) bad('country'); });
    return s;
  }

  // the leaderboard row a settled run is worth: { board, score, tie, meta }. The server uses this, never numbers the browser sends separately.
  function boardEntryOf(s) {
    var key = keyOf(s), kind = key === 'daily' ? 'score' : (ECONOMY_CONFIG.boards[key] || { kind: 'score' }).kind;
    if (kind === 'all') return { board: boardIdOf(key), score: s.found, tie: s.time, meta: { total: s.total } };
    if (kind === 'sd') return { board: boardIdOf(key), score: s.cleared, tie: -s.score, meta: { rounds: s.cleared, pts: s.score } };
    return { board: boardIdOf(key), score: s.score, tie: null, meta: { rounds: key === 'daily' ? (s.rows || []).length : s.rounds.length } };
  }

  // ===========================================================================
  // storage and migration
  // ===========================================================================
  var memory = null, storageOk = true, catalog = { continents: {}, codeToContinent: {} };

  function readRaw(key) { try { return localStorage.getItem(key); } catch (e) { return null; } }
  function readJSON(key) { try { return JSON.parse(readRaw(key)); } catch (e) { return null; } }

  var LEGACY_BESTS = [
    ['flyto-best', 'classic', 'num'], ['flyto-best-capital', 'capital', 'num'], ['flyto-best-mystery', 'mystery', 'num'],
    ['flyto-best-flag', 'flag', 'num'], ['flyto-best-shape', 'shape', 'num'], ['flyto-best-border', 'border', 'num'], ['flyto-best-rank', 'rank', 'num'],
    ['flyto-best-corridor', 'corridor-chill', 'num'], ['flyto-best-all2', 'all-chill', 'json'],
    ['flyto-best-all-ranked', 'all-ranked', 'json'], ['flyto-best-corridor-sd', 'corridor-sd', 'json']
  ];

  var LEGACY_KEYS = LEGACY_BESTS.map(function (l) { return l[0]; }).concat(['flyto-daily-v1', 'flyto-run-v1']);

  // TODO(Clerk): once accounts exist, call the server here to delete the account and everything stored for it
  // (player record, scores, subscription link) and wait for it to confirm before the local data is cleared.
  // Until then nothing is held on a server, so deleting is local only.
  function serverDelete() { return Promise.resolve(); }

  // streak from the old daily records: consecutive days with a finished run
  function streakFromDays(days) {
    var keys = Object.keys(days).filter(function (d) { return days[d] && Object.keys(days[d]).length > 0; }).sort();
    var run = 0, best = 0, prev = null;
    keys.forEach(function (k) { run = prev && shiftDay(prev, 1) === k ? run + 1 : 1; best = Math.max(best, run); prev = k; });
    return { current: keys.length ? run : 0, longest: best, lastDay: keys.length ? keys[keys.length - 1] : null, claimed: {} };
  }

  // one-time move from the old storage keys. The old keys are left in place, nothing is deleted.
  function fromLegacy() {
    var p = blank(), from = [];
    LEGACY_BESTS.forEach(function (l) {
      var raw = readRaw(l[0]);
      if (raw == null) return;
      if (l[2] === 'num') { var n = +raw || 0; if (n > 0) { p.bests[l[1]] = n; from.push(l[0]); } }
      else { try { var o = JSON.parse(raw); if (o && (o.f > 0 || o.r > 0)) { p.bests[l[1]] = o; from.push(l[0]); } } catch (e) { /* unreadable: skip */ } }
    });
    var daily = readJSON('flyto-daily-v1');
    if (daily && daily.days && typeof daily.days === 'object') {
      p.daily.days = daily.days;
      p.streak = streakFromDays(daily.days);
      p.stats.dailyRuns = Object.keys(daily.days).filter(function (d) { return daily.days[d] && daily.days[d].run; }).length;
      from.push('flyto-daily-v1');
    }
    var run = readJSON('flyto-run-v1');
    if (run && run.v === 1 && run.variant) { p.activeRun = run; from.push('flyto-run-v1'); }
    p.migrated = { at: Date.now(), from: from };
    return p;
  }

  // bring any stored player up to the current schema. Add a step here whenever SCHEMA goes up.
  function migrate(raw) {
    if (!raw || typeof raw !== 'object' || !raw.v) return fromLegacy();
    var p = Object.assign(blank(), raw), b = blank();
    Object.keys(b).forEach(function (k) { if (p[k] == null) p[k] = b[k]; });          // fill any missing field
    ECONOMY_CONFIG.continents.forEach(function (c) { if (!p.continents[c]) p.continents[c] = { found: [] }; });
    if (!p.streak.claimed) p.streak.claimed = {};
    if (p.v < 2) {                                  // 1 -> 2: cosmetics. Adds fields only, touches nothing that exists.
      if (typeof p.subscriber !== 'boolean') p.subscriber = false;
      if (!Array.isArray(p.owned)) p.owned = [];
      if (p.owned.indexOf(SKINS_CONFIG.defaultId) < 0) p.owned.unshift(SKINS_CONFIG.defaultId);
      if (!p.equipped || typeof p.equipped !== 'object') p.equipped = {};
      if (!p.equipped.skin) p.equipped.skin = SKINS_CONFIG.defaultId;
      p.v = 2;
    }
    p.level = levelInfo(p.xp).level;
    return p;
  }

  // ---- skins ----
  var NO_RUN = { mode: 'shop', variant: null, found: 0, total: 0, cleared: 0, closeCalls: 0, score: 0, time: 0, foundCodes: [], rounds: [] };
  function skinById(id) { for (var i = 0; i < SKINS_CONFIG.skins.length; i++) if (SKINS_CONFIG.skins[i].id === id) return SKINS_CONFIG.skins[i]; return null; }
  // the one place subscriber status is read
  function subscriberOf(p) { return p.subscriber === true; }
  // premium skins join the owned list while subscribed, and stay there if the subscription lapses
  function syncPremium(p) {
    var changed = false;
    if (p.owned.indexOf(SKINS_CONFIG.defaultId) < 0) { p.owned.unshift(SKINS_CONFIG.defaultId); changed = true; }
    if (subscriberOf(p)) SKINS_CONFIG.skins.forEach(function (k) { if (k.tier === 'premium' && p.owned.indexOf(k.id) < 0) { p.owned.push(k.id); changed = true; } });
    return changed;
  }
  // the skin actually worn: the equipped one if it exists, is owned, and (for premium) the player is subscribed. Otherwise Default.
  function effectiveSkin(p) {
    var id = p.equipped && p.equipped.skin, k = skinById(id);
    if (!k || p.owned.indexOf(id) < 0) return SKINS_CONFIG.defaultId;
    if (k.tier === 'premium' && !subscriberOf(p)) return SKINS_CONFIG.defaultId;
    return id;
  }
  function viewOf(p) { return { subscriber: subscriberOf(p), skin: effectiveSkin(p), owned: p.owned.filter(function (id) { return !!skinById(id); }) }; }
  function out(p) { var c = clone(p); c.view = viewOf(p); return c; }       // a player copy for the game, with derived cosmetics

  function equipSkin(p, id) {
    var k = skinById(id);
    if (!k) throw new Error('Unknown skin.');
    if (k.tier === 'premium' && !subscriberOf(p)) throw new Error('Subscribers only.');
    if (p.owned.indexOf(id) < 0) throw new Error('You do not own this skin.');
    p.equipped.skin = id;
  }
  // the only purchase path. spendCoins throws first if the balance is short, so nothing else has changed by then.
  function purchaseSkin(p, id) {
    var k = skinById(id);
    if (!k) throw new Error('Unknown skin.');
    if (k.tier === 'premium') throw new Error('Subscribers only.');
    if (k.tier !== 'earnable') throw new Error('Not for sale.');
    if (p.owned.indexOf(id) >= 0) throw new Error('Already owned.');
    if (k.requiresTrophy && !p.trophies[k.requiresTrophy]) throw new Error('Locked. Unlock the "' + k.requiresTrophy + '" trophy first.');
    spendCoins(p, k.price, 'skin:' + id);
    p.owned.push(id);
    return evalTrophies(p, NO_RUN, { catalog: catalog }, Date.now());
  }

  function load() {
    if (memory) return memory;
    var raw = readJSON(STORE_KEY), p = migrate(raw), moved = !raw || raw.v !== SCHEMA;
    memory = p;
    if (syncPremium(p) || moved) save(p);
    return p;
  }
  function save(p) {
    p.updatedAt = Date.now();
    memory = p;
    try { localStorage.setItem(STORE_KEY, JSON.stringify(p)); storageOk = true; } catch (e) { storageOk = false; /* keep the in-memory copy */ }
  }

  // ===========================================================================
  // settle one finished run
  // ===========================================================================
  function settle(p, s) {
    var now = Date.now(), b = boardOf(s), P = ECONOMY_CONFIG.payout, ctx = { catalog: catalog };
    var res = { duplicate: false, key: b.key, payout: null, level: null, trophies: [], streakRewards: [], newBest: false, prevBest: null, best: null, streak: null };
    var lvlBefore = levelInfo(p.xp);

    // a daily run counts once per day
    if (s.mode === 'daily' && p.daily.days[s.day] && p.daily.days[s.day].run) {
      res.duplicate = true; res.alreadyPlayed = true;
      res.payout = { coins: 0, xp: 0, lines: [], capped: false, key: b.key, cls: b.info.cls, tooShort: false };
      res.level = { before: lvlBefore, after: lvlBefore }; res.streak = clone(p.streak);
      return res;
    }

    var pay = computePayout(s);
    // Chill coins are capped per local day
    pay.capped = false;
    if (pay.cls === 'chill' && pay.coins > 0) {
      var cap = p.caps.chill; if (cap.day !== s.day) { cap.day = s.day; cap.coins = 0; }
      var room = Math.max(0, P.chillDailyCoinCap - cap.coins);
      if (pay.coins > room) { pay.lines.push({ label: 'Chill daily cap', coins: room - pay.coins, xp: 0, note: '' }); pay.coins = room; pay.capped = true; }
      cap.coins += pay.coins;
    }
    pay.capRoom = pay.cls === 'chill' ? Math.max(0, P.chillDailyCoinCap - p.caps.chill.coins) : null;
    pay.coins = awardCoins(p, pay.coins, 'run:' + b.key, s.runId);
    pay.xp = awardXp(p, pay.xp, 'run:' + b.key, s.runId);

    // lifetime stats and continent progress
    p.stats.runs += 1;
    p.stats.runsByKey[b.key] = (p.stats.runsByKey[b.key] || 0) + 1;
    p.stats.countriesFound += s.foundCodes.length;
    if (b.info.kind === 'sd') p.stats.roundsSurvived += s.cleared;
    s.foundCodes.forEach(function (code) {
      var c = catalog.codeToContinent[code]; if (!c) return;
      var list = p.continents[c].found; if (list.indexOf(code) < 0 && list.length < ECONOMY_CONFIG.limits.found) list.push(code);
    });

    // bests
    if (b.key !== 'daily') {
      res.prevBest = p.bests[b.key] == null ? null : clone(p.bests[b.key]);
      res.newBest = isBetter(b.key, s, p.bests[b.key]);
      if (res.newBest) p.bests[b.key] = bestFrom(b.key, s);
      res.best = p.bests[b.key] == null ? null : clone(p.bests[b.key]);
    }

    // daily record and streak
    if (s.mode === 'daily') {
      p.stats.dailyRuns += 1;
      p.daily.days[s.day] = { run: { score: s.score, rows: s.rows || [], ts: s.ts || now } };
      var ds = Object.keys(p.daily.days).sort(), lim = ECONOMY_CONFIG.limits.days;
      while (ds.length > lim) delete p.daily.days[ds.shift()];
      var st = p.streak;
      if (st.lastDay !== s.day && (!st.lastDay || s.day > st.lastDay)) {
        st.current = st.lastDay && shiftDay(st.lastDay, 1) === s.day ? st.current + 1 : 1;
        st.lastDay = s.day;
      }
      st.longest = Math.max(st.longest, st.current);
    }
    // streak rewards: once each, ever
    Object.keys(ECONOMY_CONFIG.streakRewards).forEach(function (d) {
      var days = Number(d);
      if (s.mode === 'daily' && p.streak.current >= days && !p.streak.claimed[d]) {
        p.streak.claimed[d] = now;
        res.streakRewards.push({ days: days, coins: awardCoins(p, ECONOMY_CONFIG.streakRewards[d], 'streak:' + d, s.runId) });
      }
    });
    res.streak = clone(p.streak);

    res.trophies = evalTrophies(p, s, ctx, now);
    var lvlAfter = levelInfo(p.xp);
    res.payout = pay;
    res.level = { before: lvlBefore, after: lvlAfter };
    return res;
  }

  function receiptOf(res) { var r = clone(res); return r; }

  function applyCatalog(cat) {
    var rev = {};
    Object.keys(cat.continents).forEach(function (c) { cat.continents[c].forEach(function (k) { rev[k] = c; }); });
    catalog = { continents: clone(cat.continents), codeToContinent: rev };
  }

  // The pure core. The /api functions require this file and use these directly. In the browser they sit behind window.Economy and the backends.
  var core = {
    ECONOMY_CONFIG: ECONOMY_CONFIG, SKINS_CONFIG: SKINS_CONFIG, blank: blank, migrate: migrate, clone: clone, num: num, uuid: uuid, validate: validate, plausible: plausible,
    settle: settle, computePayout: computePayout, levelInfo: levelInfo, isBetter: isBetter, bestFrom: bestFrom, evalTrophies: evalTrophies, shiftDay: shiftDay,
    boardOf: boardOf, keyOf: keyOf, utcDay: utcDay, nextUtcMidnight: nextUtcMidnight, isLocked: isLocked, countsAsPlay: countsAsPlay, boardIdOf: boardIdOf, knockoutContinent: knockoutContinent, lostsignalNumber: lostsignalNumber, lsApply: lsApply, lsBlankStats: lsBlankStats, lsStreakNow: lsStreakNow,
    MODES: MODES, VARIANTS: VARIANTS, boardEntryOf: boardEntryOf, runKindOk: runKindOk, catalogFrom: catalogFrom, applyCatalog: applyCatalog, purchaseSkin: purchaseSkin, equipSkin: equipSkin, syncPremium: syncPremium,
    subscriberOf: subscriberOf, effectiveSkin: effectiveSkin, skinById: skinById, out: out, receiptOf: receiptOf, awardCoins: awardCoins, awardXp: awardXp, spendCoins: spendCoins
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = core;
  if (typeof window === 'undefined') return;                  // Node (the server) stops here. Nothing below is for it.

  root.ECONOMY_CONFIG = ECONOMY_CONFIG;
  root.SKINS_CONFIG = SKINS_CONFIG;
  root.Economy = {
    config: ECONOMY_CONFIG, blank: blank, levelInfo: levelInfo, computePayout: computePayout, isBetter: isBetter, bestFrom: bestFrom,
    evalTrophies: evalTrophies, shiftDay: shiftDay, boardOf: boardOf, isLocked: isLocked, keyOf: keyOf, knockoutContinent: knockoutContinent, lostsignalNumber: lostsignalNumber, utcDay: utcDay, nextUtcMidnight: nextUtcMidnight,
    lostsignalStats: {                                                                  // Lost Signal points and streak (this device)
      get: function () { return Object.assign(lsBlankStats(), readLs().stats || {}); },
      streak: function (today) { return lsStreakNow(readLs().stats, today); },
      record: function (r) { var d = readLs(), res = lsApply(d.stats, r); d.stats = res.stats; writeLs(d); return { stats: res.stats, newDay: res.newDay, streak: lsStreakNow(res.stats, r.day) }; }
    },
    lostsignalLast: { get: function () { return readLs().last || null; }, set: function (last) { var d = readLs(); d.last = last; writeLs(d); } },     // the result of the last Lost Signal, for the home row
    shapematchLast: { get: function () { return readSm().last || null; }, set: function (last) { var d = readSm(); d.last = last; writeSm(d); } },     // the result of the last Shape Match, for the home row
    knockoutLast: { get: function () { return readKo().last || null; }, set: function (last) { var d = readKo(); d.last = last; writeKo(d); } }     // the result of the last Knockout, for the home row
  };

  // ===========================================================================
  // local backend: guests. Everything lives in this browser.
  // ===========================================================================
  var PLAYS_KEY = 'countrees-plays-v1';          // { day (UTC), count }: plays started today on this device
  var MERGE_KEY = 'countrees-merge-v1';          // account ids that were offered the guest merge and said no
  var KO_KEY = 'countrees-knockout-v1';          // { day (UTC) of the last free Country Knockout started on this device, last: the result of the last game }
  var LS_KEY = 'countrees-lostsignal-v1';        // { day (UTC) of the last free Lost Signal started on this device, last: the result of the last puzzle }
  var SM_KEY = 'countrees-shapematch-v1';        // { day (UTC) of the last free Shape Match started on this device, last: the result of the last game }
  var CACHE_KEY = 'countrees-cache-v1';          // the last server copy of a signed-in player, for display while offline

  function readPlays() { var d = readJSON(PLAYS_KEY), today = utcDay(Date.now()); return d && d.day === today && num(d.count) >= 0 ? d : { day: today, count: 0 }; }
  function readKo() { var d = readJSON(KO_KEY); return d && typeof d === 'object' ? d : {}; }
  function writeKo(d) { try { localStorage.setItem(KO_KEY, JSON.stringify(d)); } catch (e) { /* storage blocked: not remembered */ } }
  function readLs() { var d = readJSON(LS_KEY); return d && typeof d === 'object' ? d : {}; }
  function readSm() { var d = readJSON(SM_KEY); return d && typeof d === 'object' ? d : {}; }
  function writeSm(d) { try { localStorage.setItem(SM_KEY, JSON.stringify(d)); } catch (e) { /* storage blocked: not remembered */ } }
  function writeLs(d) { try { localStorage.setItem(LS_KEY, JSON.stringify(d)); } catch (e) { /* storage blocked: not remembered */ } }
  function usageLocal() {
    var u = readPlays();
    return { subscriber: false, used: u.count, limit: ECONOMY_CONFIG.gating.freePlaysPerDay, resetsAt: nextUtcMidnight(Date.now()), source: 'device' };
  }
  function runKey(meta) { return meta.daily ? 'daily' : (meta.variant || meta.mode); }
  function earnableOwned(p) { return p.owned.filter(function (id) { var k = skinById(id); return k && k.tier === 'earnable'; }); }
  function guestHasProgress(p) {
    return p.coins > 0 || Object.keys(p.bests).length > 0 || Object.keys(p.trophies).length > 0 || p.streak.longest > 0 || earnableOwned(p).length > 0;
  }

  var localBackend = {
    get storageOk() { return storageOk; },

    get: function () { return Promise.resolve(out(load())); },

    setCatalog: function (cat) { applyCatalog(cat); },

    settleRun: function (summary) {
      return new Promise(function (resolve, reject) {
        var s;
        try { s = validate(summary); } catch (e) { return reject(e); }
        var p = load();
        var seen = p.paid[s.runId];
        if (seen) { var again = clone(seen); again.duplicate = true; again.player = out(p); return resolve(again); }   // paid once
        var res = settle(p, s);
        if (!res.alreadyPlayed) {
          p.paid[s.runId] = receiptOf(res);
          var ids = Object.keys(p.paid), max = ECONOMY_CONFIG.limits.receipts;
          while (ids.length > max) delete p.paid[ids.shift()];
        }
        save(p);
        res.player = out(p);
        resolve(res);
      });
    },

    awardCoins: function (amount, reason, runId) {
      return new Promise(function (resolve) { var p = load(); awardCoins(p, amount, reason, runId); save(p); resolve(out(p)); });
    },
    awardXp: function (amount, reason, runId) {
      return new Promise(function (resolve) { var p = load(); awardXp(p, amount, reason, runId); save(p); resolve(out(p)); });
    },
    spendCoins: function (amount, reason) {
      return new Promise(function (resolve, reject) {
        var p = load();
        try { spendCoins(p, amount, reason); } catch (e) { return reject(e); }
        save(p); resolve(out(p));
      });
    },

    // ---- cosmetics ----
    isSubscriber: function () { return Promise.resolve(subscriberOf(load())); },
    ownsSkin: function (id) { return Promise.resolve(load().owned.indexOf(id) >= 0); },
    equippedSkin: function () { return Promise.resolve(effectiveSkin(load())); },
    equipSkin: function (id) {
      return new Promise(function (resolve, reject) {
        var p = load();
        try { equipSkin(p, id); } catch (e) { return reject(e); }
        save(p); resolve(out(p));
      });
    },
    purchaseSkin: function (id) {
      return new Promise(function (resolve, reject) {
        var p = load(), trophies;
        try { trophies = purchaseSkin(p, id); } catch (e) { return reject(e); }
        save(p); resolve({ player: out(p), trophies: trophies });
      });
    },

    // ---- free tier. Guests are counted on this device, so a determined guest can reset it. Signed-in players are counted by the server. ----
    startRun: function (meta) {
      return new Promise(function (resolve) {
        var key = runKey(meta), G = ECONOMY_CONFIG.gating;
        if (isLocked(key, false)) return resolve({ ok: false, reason: 'locked', ticket: null, usage: usageLocal() });
        if (key === 'knockout-daily') {                           // free Knockout: today's continent, once a day, counted on this device
          var today = utcDay(Date.now()), ko = readKo();
          if (meta.continent !== knockoutContinent(today)) return resolve({ ok: false, reason: 'locked', ticket: null, usage: usageLocal() });
          if (ko.day === today) return resolve({ ok: false, reason: 'ko-daily', ticket: null, usage: usageLocal() });
          ko.day = today; writeKo(ko);
        } else if (key === 'lostsignal-daily') {                  // free Lost Signal: today's puzzle, once a UTC day, counted on this device
          var day = utcDay(Date.now()), ls = readLs();
          if (ls.day === day) return resolve({ ok: false, reason: 'ls-daily', ticket: null, usage: usageLocal() });
          ls.day = day; writeLs(ls);
        } else if (key === 'shapematch-daily') {                  // free Shape Match: today's five shapes, once a UTC day, counted on this device
          var smDay = utcDay(Date.now()), sm = readSm();
          if (sm.day === smDay) return resolve({ ok: false, reason: 'sm-daily', ticket: null, usage: usageLocal() });
          sm.day = smDay; writeSm(sm);
        } else if (!meta.resume && countsAsPlay(key)) {
          var u = readPlays();
          if (u.count >= G.freePlaysPerDay) return resolve({ ok: false, reason: 'limit', ticket: null, usage: usageLocal() });
          u.count += 1;
          try { localStorage.setItem(PLAYS_KEY, JSON.stringify(u)); } catch (e) { /* storage blocked: the play is not counted */ }
        }
        resolve({ ok: true, ticket: null, usage: usageLocal() });
      });
    },
    // the paywall email bonus for a guest (the server only says whether the email may have one): one more free play today on this device.
    // For a once-a-day mode that is lifting today's block on that mode. The limits here are device-side already (see the note above startRun).
    grantBonus: function (reason) {
      var today = utcDay(Date.now());
      if (reason === 'ko-daily') { var ko = readKo(); if (ko.day === today) { ko.day = null; writeKo(ko); } }
      else if (reason === 'ls-daily') { var ls = readLs(); if (ls.day === today) { ls.day = null; writeLs(ls); } }
      else if (reason === 'sm-daily') { var sm = readSm(); if (sm.day === today) { sm.day = null; writeSm(sm); } }
      else { var u = readPlays(); if (u.count > 0) { u.count -= 1; try { localStorage.setItem(PLAYS_KEY, JSON.stringify(u)); } catch (e) { /* storage blocked */ } } }
      return Promise.resolve(usageLocal());
    },
    usage: function () { return Promise.resolve(usageLocal()); },

    // ---- guest progress that can be added to an account ----
    guestProgress: function () {
      var p = load();
      if (!guestHasProgress(p)) return null;
      return { coins: p.coins, trophies: Object.keys(p.trophies).length, bests: Object.keys(p.bests).length, streak: p.streak.longest, skins: earnableOwned(p).length };
    },
    guestExport: function () {
      var p = load();
      return { coins: p.coins, trophies: p.trophies, bests: p.bests, streak: p.streak, days: p.daily.days, owned: earnableOwned(p) };   // never the subscriber flag or premium skins
    },
    guestReset: function () { memory = blank(); save(memory); },
    mergeDeclined: function (uid) { var d = readJSON(MERGE_KEY); return !!(d && d[uid]); },
    declineMerge: function (uid) { var d = readJSON(MERGE_KEY) || {}; d[uid] = Date.now(); try { localStorage.setItem(MERGE_KEY, JSON.stringify(d)); } catch (e) { /* not remembered */ } },

    // "Delete my data": remove this player's record, and the older storage keys the game once read, from this device.
    // The caller reloads the page afterwards so no copy is left in memory. The cookie choice is not player data and is kept.
    deleteMyData: function () {
      memory = null;
      try { localStorage.removeItem(STORE_KEY); localStorage.removeItem(PLAYS_KEY); localStorage.removeItem(MERGE_KEY); localStorage.removeItem(CACHE_KEY); localStorage.removeItem(KO_KEY); localStorage.removeItem(LS_KEY); localStorage.removeItem(SM_KEY); LEGACY_KEYS.forEach(function (k) { localStorage.removeItem(k); }); } catch (e) { /* storage unavailable: nothing was saved */ }
      return Promise.resolve({ local: true, server: false });
    },

    saveActiveRun: function (run) { return new Promise(function (resolve) { var p = load(); p.activeRun = run; save(p); resolve(); }); },
    clearActiveRun: function () { return new Promise(function (resolve) { var p = load(); p.activeRun = null; save(p); resolve(); }); }
  };

  // ===========================================================================
  // remote backend: a signed-in player. Every call goes to /api with the Supabase access token.
  // The browser never reads a database table. It sends a finished-run summary and gets the server's answer.
  // ===========================================================================
  var RC = ECONOMY_CONFIG.remote;

  function call(method, path, body, opts) { return root.Auth.api(method, path, body, opts); }

  // a display-only copy for when the server cannot be reached. It never counts as a subscriber and never wears a premium skin.
  function cacheWrite(player) {
    try {
      var c = clone(player); c.view = c.view || {}; c.view.subscriber = false;
      var k = skinById(c.view.skin); if (!k || k.tier === 'premium') c.view.skin = SKINS_CONFIG.defaultId;
      localStorage.setItem(CACHE_KEY, JSON.stringify({ uid: root.Auth.userId(), ts: Date.now(), player: c }));
    } catch (e) { /* not cached */ }
  }
  function cacheRead() { var r = readJSON(CACHE_KEY); return r && r.uid === root.Auth.userId() ? r.player : null; }

  var runTimer = 0, runPending = null, runLast = 0;
  function flushRun(keepalive) {
    clearTimeout(runTimer); runTimer = 0;
    var run = runPending; runPending = null; runLast = Date.now();
    if (!run) return Promise.resolve();
    return call('POST', 'player/active-run', { run: run }, { keepalive: keepalive }).then(function () {});
  }

  var remote = {
    get: function () {
      return call('GET', 'player/me').then(function (r) {
        var p = r.player; p.account = r.account; remote._usage = r.usage;
        cacheWrite(p);
        return p;
      }, function (e) {
        if (e.code === 'offline') { var c = cacheRead(); if (c) { c.account = c.account || { offline: true }; return c; } }
        throw e;
      });
    },
    setCatalog: function () { /* the server keeps its own copy (data.js) */ },

    settleRun: function (summary) {
      var s;
      try { s = validate(summary); } catch (e) { return Promise.reject(e); }
      return call('POST', 'player/settle', { summary: summary }).then(function (res) { cacheWrite(res.player); return res; }, function (e) {
        if (e.code !== 'too_short') throw e;
        return remote.get().then(function (pl) {                      // the server pays nothing for a run this short and records nothing
          var lv = levelInfo(pl.xp), pay = computePayout(s);
          return { duplicate: false, key: pay.key, payout: pay, level: { before: lv, after: lv }, trophies: [], streakRewards: [], newBest: false, prevBest: null, best: null, streak: pl.streak, player: pl };
        });
      });
    },

    awardCoins: function () { return Promise.reject(new Error('Balances are changed by the server only.')); },
    awardXp: function () { return Promise.reject(new Error('Balances are changed by the server only.')); },
    spendCoins: function () { return Promise.reject(new Error('Coins are spent through a purchase only.')); },

    isSubscriber: function () { return remote.get().then(function (p) { return !!(p.view && p.view.subscriber); }); },
    ownsSkin: function (id) { return remote.get().then(function (p) { return p.owned.indexOf(id) >= 0; }); },
    equippedSkin: function () { return remote.get().then(function (p) { return p.view.skin; }); },
    equipSkin: function (id) { return call('POST', 'player/equip-skin', { id: id }).then(function (r) { cacheWrite(r.player); return r.player; }); },
    purchaseSkin: function (id) { return call('POST', 'player/purchase-skin', { id: id }).then(function (r) { cacheWrite(r.player); return r; }); },

    startRun: function (meta) {
      var key = runKey(meta);
      return call('POST', 'player/play', { mode: meta.mode, variant: meta.variant || null, daily: !!meta.daily, runId: meta.runId, resume: !!meta.resume, continent: meta.continent || null }).then(function (r) {
        remote._usage = r.usage;
        return { ok: true, ticket: r.ticket || null, usage: r.usage };
      }, function (e) {
        if (e.code === 'locked' || e.code === 'limit' || e.code === 'ko-daily' || e.code === 'ls-daily' || e.code === 'sm-daily') { remote._usage = (e.data && e.data.usage) || remote._usage; return { ok: false, reason: e.code, ticket: null, usage: remote._usage }; }
        if (e.code === 'offline') return { ok: !isLocked(key, false), reason: 'offline', ticket: null, usage: remote._usage || null };   // free modes still play, but nothing is saved or paid
        throw e;
      });
    },
    usage: function () { return call('GET', 'player/me').then(function (r) { remote._usage = r.usage; return r.usage; }, function (e) { if (remote._usage) return remote._usage; throw e; }); },

    saveActiveRun: function (run) {
      runPending = run;
      var wait = runLast + RC.activeRunMinMs - Date.now();
      if (wait <= 0) return flushRun(false);
      if (!runTimer) runTimer = setTimeout(function () { flushRun(false).catch(function (e) { console.error(e); }); }, wait);
      return Promise.resolve();
    },
    clearActiveRun: function () { runPending = null; clearTimeout(runTimer); runTimer = 0; return call('POST', 'player/active-run', { run: null }).then(function () {}); },

    // add the guest progress on this device to the account. One time per account. Never carries a subscriber flag or premium skins.
    mergeGuest: function () {
      return call('POST', 'player/merge', { guest: localBackend.guestExport() }).then(function (r) { localBackend.guestReset(); cacheWrite(r.player); return r; });
    },

    // "Delete my data" for an account. Without a paid subscription the server deletes the rows and the sign-in now, and this device is cleared.
    // With one, the server cancels it at period end and schedules the deletion for that date: nothing is cleared or signed out until then.
    deleteMyData: function () {
      return call('POST', 'account', { confirm: true }).then(function (r) {
        if (r && r.pending) return { pending: true, deleteOn: r.deleteOn, local: false, server: true };
        return localBackend.deleteMyData().then(function () { return root.Auth.signOut(); }).then(function () { return { local: true, server: true }; });
      });
    },
    _usage: null
  };
  window.addEventListener('pagehide', function () { if (runPending && root.Auth && root.Auth.signedIn()) flushRun(true).catch(function () {}); });

  // ===========================================================================
  // window.PlayerBackend: signed in goes to the server, otherwise to this device. The game only ever sees this.
  // ===========================================================================
  var remoteOn = function () { return !!(root.Auth && root.Auth.signedIn()); };
  var PB = {
    get kind() { return remoteOn() ? 'remote' : 'local'; },
    get storageOk() { return remoteOn() ? true : localBackend.storageOk; },
    grantBonus: localBackend.grantBonus,
    guestProgress: localBackend.guestProgress, mergeDeclined: localBackend.mergeDeclined, declineMerge: localBackend.declineMerge,
    mergeGuest: function () { return remote.mergeGuest(); }
  };
  ['get', 'settleRun', 'awardCoins', 'awardXp', 'spendCoins', 'isSubscriber', 'ownsSkin', 'equippedSkin', 'equipSkin', 'purchaseSkin',
    'startRun', 'usage', 'saveActiveRun', 'clearActiveRun', 'deleteMyData'].forEach(function (m) {
    PB[m] = function () { var b = remoteOn() ? remote : localBackend; return b[m].apply(b, arguments); };
  });
  PB.setCatalog = function (cat) { localBackend.setCatalog(cat); };
  root.PlayerBackend = PB;
})();
