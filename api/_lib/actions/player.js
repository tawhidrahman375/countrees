'use strict';
// /api/player/<action>: the signed-in player's state. The server owns it. The browser sends a finished-run summary and gets the result back.
const store = require('../store');
const econ = require('../economy');
const cfg = require('../config');
const tickets = require('../tickets');
const players = require('../players');
const { mergeGuest } = require('../merge');
const { fail } = require('../http');

const ECON = econ.ECONOMY_CONFIG;
const RUN_ID = /^[A-Za-z0-9_-]{8,64}$/;
const SKIN_ID = /^[a-z0-9_-]{1,24}$/;

// the pure rules throw plain Errors with a message meant for the player. Turn them into a 400.
function rule(fn) { try { return fn(); } catch (e) { throw e.status ? e : fail(e.code === 'forged' ? 422 : 400, e.code || 'rejected', e.message); } }

const me = {
  methods: ['GET'],
  async run({ user, now }) {
    const row = await players.getOrCreate(user.id), p = players.hydrate(row);
    const used = players.hasAccess(row, now) ? 0 : await store.getPlays(user.id, econ.utcDay(now));
    return { body: { player: econ.out(p), account: players.accountOf(row, now), usage: players.usageOf(row, used, now) } };
  }
};

// a run is about to start. Free-tier rules apply here and only here: never in the middle of a run.
const play = {
  methods: ['POST'],
  async run({ user, body, now }) {
    const daily = body.daily === true, variant = body.variant == null ? null : body.variant, runId = body.runId, resume = body.resume === true;
    if (typeof runId !== 'string' || !RUN_ID.test(runId)) throw fail(400, 'bad_request', 'That run has no valid id.');
    if (!econ.runKindOk(daily ? 'daily' : body.mode, daily ? null : variant)) throw fail(400, 'bad_request', 'Unknown mode.');
    const key = daily ? 'daily' : (variant || body.mode), row = await players.getOrCreate(user.id), sub = players.hasAccess(row, now), day = econ.utcDay(now);
    if (econ.isLocked(key, sub)) throw fail(403, 'locked', 'This mode is for subscribers.', { key, usage: players.usageOf(row, sub ? 0 : await store.getPlays(user.id, day), now) });
    if (key === 'knockout-daily' && !sub) {                     // free Knockout: the continent of the day, once a UTC day. The day is kept in the player record.
      const usage = async () => players.usageOf(row, await store.getPlays(user.id, day), now);
      if (body.continent !== econ.knockoutContinent(day)) throw fail(403, 'locked', 'Free Knockout is played on the continent of the day.', { key, usage: await usage() });
      const r = await players.mutate(user.id, p => {
        if (p.ko && p.ko.day === day) return { skipSave: true, played: true };
        p.ko = { day };
        return {};
      });
      if (r.played) throw fail(403, 'ko-daily', 'You have played the free Knockout for today.', { key, usage: await usage() });
    }
    if (key === 'lostsignal-daily' && !sub) {                   // free Lost Signal: today's puzzle, once a UTC day. The day is kept in the player record.
      const r = await players.mutate(user.id, p => {
        if (p.ls && p.ls.day === day) return { skipSave: true, played: true };
        p.ls = { day };
        return {};
      });
      if (r.played) throw fail(403, 'ls-daily', 'You have played the free Lost Signal for today.', { key, usage: players.usageOf(row, await store.getPlays(user.id, day), now) });
    }
    if (key === 'shapematch-daily' && !sub) {                   // free Shape Match: today's five shapes, once a UTC day. The day is kept in the player record.
      const r = await players.mutate(user.id, p => {
        if (p.sm && p.sm.day === day) return { skipSave: true, played: true };
        p.sm = { day };
        return {};
      });
      if (r.played) throw fail(403, 'sm-daily', 'You have played the free Shape Match for today.', { key, usage: players.usageOf(row, await store.getPlays(user.id, day), now) });
    }
    let used = 0;
    if (!sub && !resume && econ.countsAsPlay(key)) {
      const r = await store.consumePlay(user.id, day, ECON.gating.freePlaysPerDay);
      used = r.used;
      if (!r.allowed) throw fail(403, 'limit', 'You have used your free plays for today.', { key, usage: players.usageOf(row, r.used, now) });
    } else if (!sub) used = await store.getPlays(user.id, day);
    const ticket = resume ? null : tickets.issue({ uid: user.id, runId, key, now });      // a resumed run keeps the ticket it was started with
    return { body: { ok: true, ticket, usage: players.usageOf(row, used, now) } };
  }
};

// a finished run: validate, check the ticket, claim the run id once, then pay with the same pure code the browser's estimate uses
const settle = {
  methods: ['POST'],
  async run({ user, body, now }) {
    const V = ECON.validation;
    const summary = body.summary;
    const s = rule(() => econ.plausible(econ.validate(summary), { now, catalogTotal: econ.catalogTotal, catalogCodes: econ.catalogCodes }));
    const key = econ.keyOf(s), row = await players.getOrCreate(user.id);
    if (econ.isLocked(key, players.hasAccess(row, now))) throw fail(403, 'locked', 'This mode is for subscribers.');
    const startedAt = rule(() => tickets.verify(summary.ticket, { uid: user.id, runId: s.runId, key, now, ttlMs: ECON.tickets.ttlHours * 3600e3 }));
    if (s.time > (now - startedAt) / 1000 + V.timeSlackSeconds) throw fail(422, 'forged', 'Invalid run: time');
    if (s.mode !== 'daily' && s.time < ECON.payout.minRunSeconds) throw fail(422, 'too_short', 'This run was too short to count.');

    if (!(await store.claimRun(s.runId, user.id))) {
      if ((await store.runOwner(s.runId)) !== user.id) throw fail(409, 'duplicate', 'This run was already counted.');
      const p = players.hydrate(row), seen = p.paid[s.runId];                 // our own run, settled before: hand back the stored result
      if (!seen) throw fail(409, 'duplicate', 'This run was already counted.');
      const again = econ.clone(seen); again.duplicate = true; again.player = econ.out(p);
      return { body: again };
    }
    let r;
    try {
      r = await players.mutate(user.id, p => {
        const seen = p.paid[s.runId];
        if (seen) { const again = econ.clone(seen); again.duplicate = true; return { skipSave: true, res: again }; }
        const res = econ.settle(p, s);
        res.entry = econ.boardEntryOf(s);
        if (!res.alreadyPlayed) {
          p.paid[s.runId] = econ.receiptOf(res);
          const ids = Object.keys(p.paid);
          while (ids.length > ECON.limits.receipts) delete p.paid[ids.shift()];
        }
        return { res };
      });
    } catch (e) { await store.releaseRun(s.runId, user.id); throw e; }       // nothing was paid: let the run be sent again
    r.res.player = econ.out(r.p);
    return { body: r.res };
  }
};

const purchaseSkin = {
  methods: ['POST'],
  async run({ user, body }) {
    if (typeof body.id !== 'string' || !SKIN_ID.test(body.id)) throw fail(400, 'bad_request', 'Unknown skin.');
    const r = await players.mutate(user.id, p => ({ trophies: rule(() => econ.purchaseSkin(p, body.id)) }));
    return { body: { player: econ.out(r.p), trophies: r.trophies } };
  }
};

const equipSkin = {
  methods: ['POST'],
  async run({ user, body }) {
    if (typeof body.id !== 'string' || !SKIN_ID.test(body.id)) throw fail(400, 'bad_request', 'Unknown skin.');
    const r = await players.mutate(user.id, p => { rule(() => econ.equipSkin(p, body.id)); return {}; });
    return { body: { player: econ.out(r.p) } };
  }
};

// the saved All Countries run, so a reload (or another device) can resume it. The browser throttles how often it sends this.
const activeRun = {
  methods: ['POST'],
  async run({ user, body, now }) {
    const run = body.run;
    if (run !== null) {
      if (!run || typeof run !== 'object' || Array.isArray(run) || run.v !== 1 || !econ.runKindOk('all', run.variant) || !Array.isArray(run.log) || !Array.isArray(run.queue) || !run.rs || typeof run.rs !== 'object')
        throw fail(400, 'bad_request', 'That saved run is not valid.');
      if (Buffer.byteLength(JSON.stringify(run)) > cfg.activeRunMaxBytes) throw fail(413, 'too_large', 'That saved run is too large.');
      const row = await players.getOrCreate(user.id);
      if (econ.isLocked(run.variant, players.hasAccess(row, now))) throw fail(403, 'locked', 'This mode is for subscribers.');
    }
    await players.mutate(user.id, p => { p.activeRun = run; return {}; });
    return { body: { ok: true } };
  }
};

// add the guest progress from this browser to the account, once
const merge = {
  methods: ['POST'],
  async run({ user, body, now }) {
    if (!body.guest || typeof body.guest !== 'object' || Array.isArray(body.guest)) throw fail(400, 'bad_request', 'Nothing to add.');
    let merged = null, already = false;
    const r = await players.mutate(user.id, (p, row) => {
      if (row.merged_at) { already = true; return { skipSave: true }; }
      merged = mergeGuest(p, body.guest, now);
      return { extra: { merged_at: new Date(now).toISOString() } };
    });
    if (already) throw fail(409, 'already_merged', 'Guest progress was already added to this account.');
    return { body: { player: econ.out(r.p), merged } };
  }
};

// paywall bonus: leave an email, get one more free play. One per email address (the database decides, atomically). No account is made.
//   Signed in: the server gives the account one extra play today (one per account per UTC day), and for a "once a day" mode it lifts today's block.
//   Guest: guests are counted on their own device (see player.js), so the server cannot add the play. It only decides whether this email may have
//   one and answers { bonus: true, guest: true }; the browser then applies it to the device count.
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,}$/;
const DAILY_MARK = { 'ko-daily': 'ko', 'ls-daily': 'ls', 'sm-daily': 'sm' };
const streakSave = {
  methods: ['POST'], auth: 'optional',
  async run({ user, body, now }) {
    const email = String(body.email || '').trim().toLowerCase();
    if (!EMAIL.test(email) || email.length > 254) throw fail(400, 'bad_email', 'Enter a valid email address.');
    const reason = String(body.reason || 'limit');
    if (reason !== 'limit' && !Object.prototype.hasOwnProperty.call(DAILY_MARK, reason)) throw fail(400, 'bad_request', 'Unknown reason.');
    const n = Math.floor(Number(body.streak_count));
    if (!(await store.claimStreakBonus(email, Number.isFinite(n) ? Math.min(Math.max(n, 0), 100000) : 0))) return { body: { ok: true, bonus: false, why: 'email_used' } };
    if (!user) return { body: { ok: true, bonus: true, guest: true } };
    const day = econ.utcDay(now);
    if (!(await store.grantDayBonus(user.id, day))) return { body: { ok: true, bonus: false, why: 'account_today' } };
    const mark = DAILY_MARK[reason];
    if (mark) await players.mutate(user.id, p => { if (p[mark] && p[mark].day === day) p[mark] = { day: null }; return {}; });
    return { body: { ok: true, bonus: true } };
  }
};

module.exports = { me, play, settle, 'purchase-skin': purchaseSkin, 'equip-skin': equipSkin, 'active-run': activeRun, merge, 'streak-save': streakSave };
