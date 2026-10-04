/*
 * Leaderboard backend (local, guest-only for now).
 *
 * index.html talks to the leaderboard ONLY through window.LeaderboardBackend, and every method
 * returns a Promise. To go global later, replace this file with one that exposes the same
 * interface but calls a server, and nothing in the game needs to change.
 *
 * Interface
 * ---------
 *   getProfile()                       -> { id, username }
 *       The current player. Guests get a random id + random username on first use.
 *       (Server version: id from an anonymous session/token, later an account.)
 *
 *   setUsername(name)                  -> { id, username }
 *       Rejects with Error(message) if the name is invalid. Renames the player's existing entries too.
 *       (Server: PATCH /profile  { username }  -> 200 | 422 { error })
 *
 *   submit({ mode, score, tie?, meta?, skin? }) -> { rank, total, entry }
 *       mode   string  board id. One board per mode, and one per variant of All Countries and Corridor:
 *                      "classic", "capital", "mystery", "flag", "shape", "border", "rank", "daily",
 *                      "all-countries-ranked", "all-countries-chill", "corridor-suddendeath", "corridor-chill"
 *       score  number  higher is better. Ranked All Countries: countries found. Sudden Death: rounds survived.
 *       tie    number? optional tiebreak, LOWER is better (may be negative). All Countries: total seconds.
 *                      Sudden Death: minus the points, so more points rank higher.
 *       meta   object? small free-form extras shown/kept with the score
 *                      (e.g. { total: 197, missed: 12 } or { rounds: 7, pts: 5230 })
 *       skin   string? id of the plane skin the player had on, shown next to their name. Cosmetic only. Rows saved before skins
 *                      existed carry skin: null. The UI must check the id against its own skin list and fall back to Default.
 *       (Server: POST /scores  { mode, score, tie, meta }  -> { rank, total, entry }
 *        The server MUST validate and rate-limit: a score sent from a browser can be forged.
 *        Ideally it recomputes or sanity-checks the score from a signed game session.)
 *
 *   top(mode, limit = 50)              -> [{ rank, uid, username, score, tie, meta, skin, ts }]
 *       Best first: score desc, then tie asc, then earliest. `ts` is an epoch-ms timestamp.
 *       (Server: GET /leaderboard/:mode?limit=50)
 *
 * Entries returned by top() carry `uid` so the UI can highlight the player's own rows.
 */
(function () {
  'use strict';

  var root = typeof window !== 'undefined' ? window : globalThis;
  var KEY = 'countrees-lb-v1';
  var OLD_KEY = 'flyto-lb-v1';        // the key before the rename: read once to move a guest's scores across, then left in place (Delete my data removes it)
  var DB_VERSION = 3;                 // 2: All Countries and Corridor boards are split by variant. 3: every row carries a skin id
  // boards that existed before the variants. Their scores were set under the rules the Chill variants keep.
  var LEGACY_BOARDS = { all: 'all-countries-chill', corridor: 'corridor-chill' };
  var KEEP_PER_MODE = 200;            // local storage cap; the UI shows the top 50
  var NAME_MAX = 20;

  var ADJ = ['Swift', 'Brave', 'Lucky', 'Sunny', 'Bold', 'Quick', 'Calm', 'Neon', 'Lunar', 'Misty', 'Epic', 'Silent'];
  var NOUN = ['Pilot', 'Falcon', 'Voyager', 'Comet', 'Nomad', 'Eagle', 'Atlas', 'Compass', 'Pathfinder', 'Navigator', 'Skylark', 'Jet'];

  var memory = null;                  // fallback if localStorage is unavailable (private windows etc.)

  function pick(a) { return a[Math.floor(Math.random() * a.length)]; }
  function randomName() { return pick(ADJ) + pick(NOUN) + (10 + Math.floor(Math.random() * 90)); }
  function uuid() {
    if (root.crypto && root.crypto.randomUUID) return root.crypto.randomUUID();
    return 'g-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
  }

  function cleanName(s) {
    var n = String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim();
    if (!n) throw new Error('Please enter a name.');
    return n.slice(0, NAME_MAX);
  }

  function valid(db) { return !!db && !!db.profile && typeof db.scores === 'object'; }

  function load() {
    var db = null;
    try { db = JSON.parse(localStorage.getItem(KEY)); } catch (e) { db = null; }
    var moved = false;
    if (!valid(db)) { try { db = JSON.parse(localStorage.getItem(OLD_KEY)); } catch (e) { db = null; } moved = valid(db); }
    if (!valid(db)) db = memory;
    if (!db) {
      db = { profile: { id: uuid(), username: randomName() }, scores: {}, v: DB_VERSION };
      save(db);
    }
    if (migrate(db) || moved) save(db);
    return db;
  }

  // one-time move of the old "all" and "corridor" boards onto their Chill boards
  function migrate(db) {
    if (db.v >= DB_VERSION) return false;
    if (!(db.v >= 2)) Object.keys(LEGACY_BOARDS).forEach(function (old) {
      var list = db.scores[old];
      if (!list) return;
      var to = LEGACY_BOARDS[old], dest = db.scores[to] || (db.scores[to] = []);
      list.forEach(function (e) { dest.push(e); });
      dest.sort(better);
      if (dest.length > KEEP_PER_MODE) dest.length = KEEP_PER_MODE;
      delete db.scores[old];
    });
    Object.keys(db.scores).forEach(function (m) {             // 3: older rows have no skin. null means Default.
      db.scores[m].forEach(function (e) { if (!('skin' in e)) e.skin = null; });
    });
    db.v = DB_VERSION;
    return true;
  }

  function save(db) {
    memory = db;
    try { localStorage.setItem(KEY, JSON.stringify(db)); } catch (e) { /* keep the in-memory copy */ }
  }

  function better(a, b) {              // sort comparator: best first
    if (b.score !== a.score) return b.score - a.score;
    var ta = a.tie == null ? Infinity : a.tie, tb = b.tie == null ? Infinity : b.tie;
    if (ta !== tb) return ta - tb;
    return a.ts - b.ts;
  }

  function ranked(list, limit) {
    return list.slice().sort(better).slice(0, limit).map(function (e, i) {
      return { rank: i + 1, uid: e.uid, username: e.username, score: e.score, tie: e.tie, meta: e.meta, skin: e.skin || null, ts: e.ts };
    });
  }

  // the /api functions use the same name rules, so a signed-in player's name is held to the same standard
  if (typeof module !== 'undefined' && module.exports) module.exports = { cleanName: cleanName, randomName: randomName, NAME_MAX: NAME_MAX };
  if (typeof window === 'undefined') return;

  var localBackend = {

    getProfile: function () {
      var p = load().profile;
      return Promise.resolve({ id: p.id, username: p.username });
    },

    setUsername: function (name) {
      return new Promise(function (resolve, reject) {
        var n;
        try { n = cleanName(name); } catch (e) { return reject(e); }
        var db = load();
        db.profile.username = n;
        Object.keys(db.scores).forEach(function (m) {
          db.scores[m].forEach(function (e) { if (e.uid === db.profile.id) e.username = n; });
        });
        save(db);
        resolve({ id: db.profile.id, username: n });
      });
    },

    submit: function (s) {
      return new Promise(function (resolve, reject) {
        if (!s || typeof s.mode !== 'string' || !s.mode || s.mode.length > 24) return reject(new Error('Invalid mode.'));
        var score = Math.round(Number(s.score));
        if (!isFinite(score) || score < 0 || score > 1e7) return reject(new Error('Invalid score.'));
        var db = load();
        var entry = {
          id: uuid(), uid: db.profile.id, username: db.profile.username, score: score,
          tie: s.tie == null || !isFinite(s.tie) ? null : Number(s.tie),
          meta: s.meta && typeof s.meta === 'object' ? s.meta : null,
          skin: typeof s.skin === 'string' && /^[a-z0-9_-]{1,24}$/.test(s.skin) ? s.skin : null,
          ts: Date.now(),
        };
        var list = db.scores[s.mode] || (db.scores[s.mode] = []);
        list.push(entry);
        list.sort(better);
        if (list.length > KEEP_PER_MODE) list.length = KEEP_PER_MODE;
        save(db);
        var idx = list.indexOf(entry), rank = idx < 0 ? null : idx + 1;
        resolve({ rank: rank, total: list.length, entry: {
          rank: rank, uid: entry.uid, username: entry.username, score: entry.score, tie: entry.tie, meta: entry.meta, skin: entry.skin, ts: entry.ts } });
      });
    },

    // "Delete my data": remove the player ID, name and every saved run from this device.
    deleteMyData: function () {
      memory = null;
      try { localStorage.removeItem(KEY); localStorage.removeItem(OLD_KEY); } catch (e) { /* storage unavailable: nothing was saved */ }
      return Promise.resolve();
    },

    top: function (mode, limit) {
      var db = load();
      return Promise.resolve(ranked(db.scores[mode] || [], limit || 50));
    },
  };

  // Signed-in players: the online board. The server takes the score, tie and meta from the run it already settled and validated,
  // so submit() only needs the run id. A guest's board stays on this device and is never mixed with the online one.
  var remote = {
    getProfile: function () { return root.Auth.api('GET', 'leaderboard/profile').then(function (r) { return { id: r.id, username: r.username }; }); },
    setUsername: function (name) {
      try { cleanName(name); } catch (e) { return Promise.reject(e); }
      return root.Auth.api('POST', 'leaderboard/rename', { username: name }).then(function (r) { return { id: r.id, username: r.username }; });
    },
    submit: function (s) {
      if (!s || typeof s.runId !== 'string') return Promise.reject(new Error('This run cannot be saved to the online board.'));
      return root.Auth.api('POST', 'leaderboard/submit', { runId: s.runId, skin: s.skin });
    },
    top: function (mode, limit) {
      return root.Auth.api('GET', 'leaderboard/top?mode=' + encodeURIComponent(mode) + '&limit=' + encodeURIComponent(limit || 50)).then(function (r) { return r.rows; });
    },
    deleteMyData: function () { return Promise.resolve(); }      // the account deletion in PlayerBackend removes the online rows
  };

  var remoteOn = function () { return !!(root.Auth && root.Auth.signedIn()); };
  var LB = { get kind() { return remoteOn() ? 'remote' : 'local'; } };
  ['getProfile', 'setUsername', 'submit', 'top', 'deleteMyData'].forEach(function (m) {
    LB[m] = function () { var b = remoteOn() ? remote : localBackend; return b[m].apply(b, arguments); };
  });
  root.LeaderboardBackend = LB;
})();
