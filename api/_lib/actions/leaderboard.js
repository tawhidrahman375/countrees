'use strict';
// /api/leaderboard/<action>: the online board for signed-in players. A guest's board stays in the browser and is never mixed with this one.
// A row is created only from a run the server has already settled, so its score, tie and meta come from the validated summary and not from the request.
const crypto = require('crypto');
const store = require('../store');
const econ = require('../economy');
const cfg = require('../config');
const env = require('../env');
const players = require('../players');
const names = require('../../../leaderboard.js');
const { fail } = require('../http');

const RUN_ID = /^[A-Za-z0-9_-]{8,64}$/;

// every board id: one per mode (the daily included), and one per variant of All Countries and Corridor
const BOARDS = econ.MODES.filter(m => m !== 'all' && m !== 'corridor').map(m => econ.boardIdOf(m)).concat(econ.VARIANTS.map(v => econ.boardIdOf(v)));

// other players' ids are not shown. Their rows carry a stable opaque id, so the board can still tell "one player" apart.
const opaque = uid => crypto.createHmac('sha256', env.need('RUN_TICKET_SECRET')).update('lb|' + uid).digest('hex').slice(0, 12);

function publicRow(r, me, rank) {
  return { rank, uid: r.user_id === me ? me : opaque(r.user_id), username: r.username, score: r.score, tie: r.tie, meta: r.meta, skin: r.skin_id || null, ts: Date.parse(r.created_at) };
}

const profile = {
  methods: ['GET'],
  async run({ user }) {
    const row = await players.getOrCreate(user.id);
    return { body: { id: user.id, username: row.username } };
  }
};

const rename = {
  methods: ['POST'],
  async run({ user, body }) {
    let name;
    try { name = names.cleanName(body.username); } catch (e) { throw fail(400, 'bad_name', e.message); }
    await players.mutate(user.id, () => ({ extra: { username: name } }));
    await store.renameLeaderboardUser(user.id, name);          // earlier runs carry the new name too
    return { body: { id: user.id, username: name } };
  }
};

const top = {
  methods: ['GET'],
  async run({ user, query }) {
    const board = String(query.mode || '');
    if (BOARDS.indexOf(board) < 0) throw fail(400, 'bad_request', 'Unknown board.');
    const L = cfg.leaderboard, n = Math.floor(Number(query.limit));
    const limit = Math.min(L.maxLimit, Math.max(1, isFinite(n) && n > 0 ? n : L.defaultLimit));
    const rows = await store.topLeaderboard(board, limit);
    return { body: { rows: rows.map((r, i) => publicRow(r, user.id, i + 1)) } };
  }
};

const submit = {
  methods: ['POST'],
  async run({ user, body }) {
    const runId = body.runId;
    if (typeof runId !== 'string' || !RUN_ID.test(runId)) throw fail(400, 'bad_request', 'That run has no valid id.');
    const row = await players.getOrCreate(user.id), p = players.hydrate(row), receipt = p.paid[runId];
    if (!receipt || !receipt.entry) throw fail(404, 'no_run', 'That run was not counted, so it cannot go on the board.');
    const e = receipt.entry;
    if (!(e.score > 0)) throw fail(422, 'no_score', 'A run with no score cannot go on the board.');
    let entry = await store.leaderboardByRun(runId);
    if (!entry) {
      entry = await store.addLeaderboard({ board_id: e.board, user_id: user.id, username: row.username || 'Pilot', score: e.score, tie: e.tie, skin_id: econ.effectiveSkin(p), meta: e.meta || null, run_id: runId });
      if (!entry) entry = await store.leaderboardByRun(runId);           // two requests raced: the other one saved it
    }
    const list = await store.topLeaderboard(e.board, cfg.leaderboard.maxLimit), idx = list.findIndex(r => r.id === entry.id);
    return { body: { rank: idx < 0 ? null : idx + 1, total: list.length, entry: publicRow(entry, user.id, idx < 0 ? null : idx + 1) } };
  }
};

module.exports = { table: { profile, rename, top, submit }, BOARDS };
