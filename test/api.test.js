'use strict';
// Runs the real /api handlers against an in-memory store and a fake Stripe (test/helpers.js). No network, no database.
//   npm test
const { test, describe, beforeEach, afterEach, mock } = require('node:test');
const assert = require('node:assert/strict');
const H = require('./helpers');

const store = require('../api/_lib/store');
const billing = require('../api/_lib/billing');
const ratelimit = require('../api/_lib/ratelimit');
const econ = require('../api/_lib/economy');
const playerApi = require('../api/player/[action].js');
const lbApi = require('../api/leaderboard/[action].js');
const checkoutApi = require('../api/checkout.js');
const portalApi = require('../api/portal.js');
const webhookApi = require('../api/webhook.js');
const accountApi = require('../api/account.js');
const proclaimApi = require('../api/proclaim.js');
const purgeApi = require('../api/cron/purge.js');

const ECON = econ.ECONOMY_CONFIG;
const NOON = Date.UTC(2026, 9, 4, 12, 0, 0);
let fake, stripe;

beforeEach(() => {
  mock.timers.enable({ apis: ['Date'], now: NOON });
  fake = H.createFakeStore(); store.use(fake);
  stripe = H.createFakeStripe(); billing.use(stripe);
  ratelimit.reset();
});
afterEach(() => { mock.timers.reset(); });

const P = (action, o) => H.call(playerApi, Object.assign({}, o, { query: Object.assign({ action }, o && o.query) }));
const L = (action, o) => H.call(lbApi, Object.assign({}, o, { query: Object.assign({ action }, o && o.query) }));
const post = (uid, action, body) => P(action, { method: 'POST', token: H.tokenFor(uid), body });
const get = (uid, action) => P(action, { token: H.tokenFor(uid) });
const tick = ms => mock.timers.tick(ms);

async function startRun(uid, over) {
  const o = Object.assign({ mode: 'classic', variant: null, daily: false, runId: require('crypto').randomUUID() }, over || {});
  const r = await post(uid, 'play', o);
  return { r, runId: o.runId, ticket: r.json && r.json.ticket };
}
// start a run, let the time pass, settle it
async function playAndSettle(uid, startOver, sumOver, secs) {
  const run = await startRun(uid, startOver);
  assert.equal(run.r.status, 200, JSON.stringify(run.r.json));
  tick((secs == null ? 70 : secs) * 1000);
  const s = H.summary(Object.assign({ runId: run.runId, ticket: run.ticket }, sumOver || {}));
  const res = await post(uid, 'settle', { summary: s });
  return { res, s, run };
}

describe('settle: the server pays what the browser estimated', () => {
  test('the payout is the same pure function, and the balance comes from the server', async () => {
    const { res, s } = await playAndSettle('u1', {}, {});
    assert.equal(res.status, 200, JSON.stringify(res.json));
    const est = econ.computePayout(s);                         // what window.Economy.computePayout gives the browser
    assert.equal(res.json.payout.coins, est.coins);
    assert.equal(res.json.payout.xp, est.xp);
    const me = await get('u1', 'me');
    assert.equal(me.json.player.coins, est.coins);
    assert.equal(me.json.player.stats.runs, 1);
    assert.ok(fake._tx.some(t => t.kind === 'coins' && t.amount === est.coins && t.run_id === s.runId), 'a transaction row was written');
  });

  test('a ranked All Countries run pays the same as the estimate (subscriber)', async () => {
    fake._players.set('u2', { user_id: 'u2', username: 'X', player: econ.blank(), subscriber: true, updated_at: '1' });
    const codes = Object.keys(econ.catalogCodes).slice(0, 40);
    const { res, s } = await playAndSettle('u2', { mode: 'all', variant: 'all-ranked' }, { mode: 'all', variant: 'all-ranked', found: 40, total: econ.catalogTotal, cleared: 0, score: 0, foundCodes: codes, rounds: [], time: 400 }, 420);
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.json.payout.coins, econ.computePayout(s).coins);
    assert.equal(res.json.newBest, true);
  });
});

describe('settle: forged and replayed runs are refused', () => {
  test('no ticket, wrong run id, another player\'s ticket', async () => {
    const run = await startRun('u1');
    tick(70000);
    const none = await post('u1', 'settle', { summary: H.summary({ runId: run.runId }) });
    assert.equal(none.status, 422); assert.equal(none.json.error, 'forged');
    const wrongRun = await post('u1', 'settle', { summary: H.summary({ ticket: run.ticket }) });     // a new run id with the old ticket
    assert.equal(wrongRun.status, 422);
    const other = await post('u3', 'settle', { summary: H.summary({ runId: run.runId, ticket: run.ticket }) });
    assert.equal(other.status, 422);
    assert.equal(fake._receipts.size, 0);
  });

  test('implausible numbers', async () => {
    for (const [name, over] of [
      ['score above the cap', { score: 6000 }],
      ['one round above the cap', { rounds: [{ ok: true, pts: 1500, time: 5, tries: null, right: null }] }],
      ['a country that does not exist', { foundCodes: ['XXX'] }],
      ['mode and variant do not match', { variant: 'all-ranked' }],
      ['a day that is not today', { day: '2020-01-01' }],
      ['more cleared than rounds', { cleared: 9 }]
    ]) {
      const { res } = await playAndSettle('u' + name.length, {}, over);          // a new player each time, so the free plays do not run out
      assert.equal(res.status, 422, name + ' ' + JSON.stringify(res.json));
      assert.equal(res.json.error, 'forged', name);
    }
    assert.equal((await get('u1', 'me')).json.player.coins, 0);
  });

  test('a run cannot claim more play time than has passed', async () => {
    const { res } = await playAndSettle('u1', {}, { time: 600 }, 20);
    assert.equal(res.status, 422); assert.equal(res.json.error, 'forged');
  });

  test('a run under minRunSeconds is refused and records nothing', async () => {
    const { res } = await playAndSettle('u1', {}, { time: ECON.payout.minRunSeconds - 1, rounds: [], cleared: 0, score: 0 }, 10);
    assert.equal(res.status, 422); assert.equal(res.json.error, 'too_short');
    assert.equal(fake._receipts.size, 0);
    assert.equal((await get('u1', 'me')).json.player.stats.runs, 0);
  });

  test('a run id is paid once: a replay returns the stored result and changes nothing', async () => {
    const { res, s, run } = await playAndSettle('u1');
    const coins = (await get('u1', 'me')).json.player.coins;
    const again = await post('u1', 'settle', { summary: Object.assign({}, s) });
    assert.equal(again.status, 200); assert.equal(again.json.duplicate, true);
    assert.equal((await get('u1', 'me')).json.player.coins, coins);
    // someone else who got a ticket for the same run id is refused outright
    const theirs = await post('u9', 'play', { mode: 'classic', variant: null, daily: false, runId: run.runId });
    tick(70000);
    const steal = await post('u9', 'settle', { summary: Object.assign({}, s, { ticket: theirs.json.ticket }) });
    assert.equal(steal.status, 409); assert.equal(steal.json.error, 'duplicate');
    assert.equal(res.status, 200);
  });

  test('the daily pays once per day', async () => {
    const dailySum = { mode: 'daily', variant: null, rows: [{ name: 'France', mode: 'classic', pts: 600, ok: true, time: 9 }], cleared: 5 };
    const first = await playAndSettle('u1', { daily: true, mode: 'classic' }, dailySum);
    assert.equal(first.res.status, 200, JSON.stringify(first.res.json));
    const second = await playAndSettle('u1', { daily: true, mode: 'classic' }, dailySum);
    assert.equal(second.res.status, 200);
    assert.equal(second.res.json.alreadyPlayed, true);
    assert.equal(second.res.json.payout.coins, 0);
  });
});

describe('free tier', () => {
  test('5 plays a day, then the paywall response, then a new UTC day', async () => {
    for (let i = 0; i < ECON.gating.freePlaysPerDay; i++) assert.equal((await startRun('u1')).r.status, 200);
    const sixth = await startRun('u1');
    assert.equal(sixth.r.status, 403); assert.equal(sixth.r.json.error, 'limit');
    assert.equal(sixth.r.json.usage.used, ECON.gating.freePlaysPerDay);
    assert.equal(sixth.r.json.usage.limit, ECON.gating.freePlaysPerDay);
    assert.equal(sixth.r.json.usage.resetsAt, Date.UTC(2026, 9, 5));
    tick(13 * 3600 * 1000);                                          // past UTC midnight
    assert.equal((await startRun('u1')).r.status, 200);
  });

  test('the daily and a resume do not use a play', async () => {
    for (let i = 0; i < 8; i++) assert.equal((await startRun('u1', { daily: true })).r.status, 200);
    for (let i = 0; i < 8; i++) assert.equal((await startRun('u1', { resume: true })).r.status, 200);
    assert.equal((await get('u1', 'me')).json.usage.used, 0);
  });

  test('locked modes need a subscription, and the daily is free whatever it holds', async () => {
    for (const [mode, variant] of [['corridor', 'corridor-sd'], ['mystery', null], ['all', 'all-ranked'], ['all', 'all-chill']]) {
      const r = await startRun('u1', { mode, variant });
      assert.equal(r.r.status, 403, mode + variant); assert.equal(r.r.json.error, 'locked');
    }
    // the free modes (two accounts, so the 5 free plays a day are not used up): Corridor Chill is one of them
    for (const [mode, variant] of [['classic', null], ['capital', null], ['flag', null], ['shape', null], ['corridor', 'corridor-chill']]) assert.equal((await startRun('u1', { mode, variant })).r.status, 200, mode + variant);
    for (const [mode, variant] of [['border', null], ['rank', null]]) assert.equal((await startRun('u2', { mode, variant })).r.status, 200, mode);
    assert.deepEqual(ECON.gating.lockedBoards.slice().sort(), ['all-chill', 'all-ranked', 'corridor-sd', 'knockout-open', 'lostsignal-open', 'mystery', 'shapematch-open']);
    const keys = econ.MODES.filter(m => m !== 'all' && m !== 'corridor' && m !== 'daily').concat(econ.VARIANTS);
    assert.deepEqual(keys.filter(k => !econ.isLocked(k, false)).sort(), ['border', 'capital', 'classic', 'corridor-chill', 'flag', 'rank', 'shape']);
    assert.equal((await startRun('u1', { daily: true, mode: 'corridor' })).r.status, 200);
    fake._players.get('u1').subscriber = true;
    for (let i = 0; i < 8; i++) assert.equal((await startRun('u1', { mode: 'mystery' })).r.status, 200);   // subscribers: unlimited, all modes
  });

  test('a locked run cannot be settled by a free account', async () => {
    const { res } = await playAndSettle('u1', { mode: 'classic' }, { mode: 'mystery', variant: null });
    assert.equal(res.status, 403); assert.equal(res.json.error, 'locked');
  });
});

describe('Country Knockout: who may start one', () => {
  const ko = (uid, variant, continent) => startRun(uid, { mode: 'knockout', variant, continent });
  const today = () => econ.knockoutContinent(econ.utcDay(Date.now()));

  test('the continent rotates daily through all four', () => {
    const seen = new Set();
    for (let d = 0; d < 4; d++) seen.add(econ.knockoutContinent(econ.shiftDay('2026-10-04', d)));
    assert.deepEqual([...seen].sort(), ['Africa', 'Americas', 'Asia', 'Europe']);
    assert.notEqual(econ.knockoutContinent('2026-10-04'), econ.knockoutContinent('2026-10-05'));
  });

  test('free: one game a day, on the continent of the day, and it does not use a play', async () => {
    const other = ECON.knockout.continents.find(c => c !== today());
    let r = await ko('u1', 'knockout-daily', other);
    assert.equal(r.r.status, 403); assert.equal(r.r.json.error, 'locked');
    assert.equal((await ko('u1', 'knockout-daily', today())).r.status, 200);
    r = await ko('u1', 'knockout-daily', today());
    assert.equal(r.r.status, 403); assert.equal(r.r.json.error, 'ko-daily');
    assert.equal((await get('u1', 'me')).json.usage.used, 0);
    for (let i = 0; i < ECON.gating.freePlaysPerDay; i++) assert.equal((await startRun('u1')).r.status, 200);   // the five normal plays are untouched
    tick(13 * 3600 * 1000);                                          // past UTC midnight: a new day, a new continent
    assert.equal((await ko('u1', 'knockout-daily', today())).r.status, 200);
  });

  test('every continent, replays and harder rules are for subscribers', async () => {
    const r = await ko('u1', 'knockout-open', 'Europe');
    assert.equal(r.r.status, 403); assert.equal(r.r.json.error, 'locked');
    fake._players.get('u1');                                         // the row exists after the call above
    fake._players.get('u1').subscriber = true;
    for (const c of ECON.knockout.continents) for (let i = 0; i < 3; i++) assert.equal((await ko('u1', 'knockout-open', c)).r.status, 200, c);
    assert.equal((await get('u1', 'me')).json.usage.used, null);
  });

  test('unknown variants are refused, and a Knockout run is never paid', async () => {
    assert.equal((await ko('u1', 'knockout-weekly', 'Europe')).r.status, 400);
    assert.equal((await ko('u1', null, 'Europe')).r.status, 400);
    assert.equal(econ.runKindOk('knockout', 'knockout-daily'), true);
    assert.equal(econ.runKindOk('classic', 'knockout-daily'), false);
    const run = await ko('u1', 'knockout-daily', today());
    const res = await post('u1', 'settle', { summary: H.summary({ runId: run.runId, ticket: run.ticket, mode: 'knockout', variant: 'knockout-daily' }) });
    assert.equal(res.status >= 400, true);
  });
});

describe('Lost Signal: who may start one', () => {
  const ls = (uid, variant) => startRun(uid, { mode: 'lostsignal', variant });

  test('puzzle numbers count from the epoch', () => {
    assert.equal(econ.lostsignalNumber(ECON.lostsignal.epoch), 1);
    assert.equal(econ.lostsignalNumber(econ.shiftDay(ECON.lostsignal.epoch, 9)), 10);
  });

  test('free: today\'s puzzle once a day, and it does not use a play', async () => {
    assert.equal((await ls('u1', 'lostsignal-daily')).r.status, 200);
    const again = await ls('u1', 'lostsignal-daily');
    assert.equal(again.r.status, 403); assert.equal(again.r.json.error, 'ls-daily');
    assert.equal((await get('u1', 'me')).json.usage.used, 0);
    for (let i = 0; i < ECON.gating.freePlaysPerDay; i++) assert.equal((await startRun('u1')).r.status, 200);
    tick(13 * 3600 * 1000);                                          // past UTC midnight: a new puzzle
    assert.equal((await ls('u1', 'lostsignal-daily')).r.status, 200);
  });

  test('replays, random countries and harder rules are for subscribers', async () => {
    const r = await ls('u1', 'lostsignal-open');
    assert.equal(r.r.status, 403); assert.equal(r.r.json.error, 'locked');
    fake._players.get('u1').subscriber = true;
    for (let i = 0; i < 4; i++) assert.equal((await ls('u1', 'lostsignal-open')).r.status, 200);
  });

  test('unknown variants are refused, and a Lost Signal run is never paid', async () => {
    assert.equal((await ls('u1', 'lostsignal-weekly')).r.status, 400);
    assert.equal((await ls('u1', null)).r.status, 400);
    assert.equal(econ.runKindOk('lostsignal', 'lostsignal-daily'), true);
    assert.equal(econ.runKindOk('classic', 'lostsignal-daily'), false);
    const run = await ls('u1', 'lostsignal-daily');
    const res = await post('u1', 'settle', { summary: H.summary({ runId: run.runId, ticket: run.ticket, mode: 'lostsignal', variant: 'lostsignal-daily' }) });
    assert.equal(res.status >= 400, true);
  });
});

describe('Shape Match: who may start one', () => {
  const sm = (uid, variant) => startRun(uid, { mode: 'shapematch', variant });

  test('free: today\'s five shapes once a day, and it does not use a play', async () => {
    assert.equal((await sm('u1', 'shapematch-daily')).r.status, 200);
    const again = await sm('u1', 'shapematch-daily');
    assert.equal(again.r.status, 403); assert.equal(again.r.json.error, 'sm-daily');
    assert.equal((await get('u1', 'me')).json.usage.used, 0);
    tick(13 * 3600 * 1000);                                          // past UTC midnight: a new game
    assert.equal((await sm('u1', 'shapematch-daily')).r.status, 200);
  });

  test('replays and random shapes are for subscribers, who play without a limit', async () => {
    const r = await sm('u1', 'shapematch-open');
    assert.equal(r.r.status, 403); assert.equal(r.r.json.error, 'locked');
    fake._players.get('u1').subscriber = true;
    for (let i = 0; i < 4; i++) assert.equal((await sm('u1', 'shapematch-open')).r.status, 200);
  });

  test('unknown variants are refused, and a Shape Match run is never paid', async () => {
    assert.equal((await sm('u1', 'shapematch-weekly')).r.status, 400);
    assert.equal((await sm('u1', null)).r.status, 400);
    assert.equal(econ.runKindOk('shapematch', 'shapematch-daily'), true);
    assert.equal(econ.runKindOk('classic', 'shapematch-daily'), false);
    assert.equal(econ.countsAsPlay('shapematch-daily'), false);
    const run = await sm('u1', 'shapematch-daily');
    const res = await post('u1', 'settle', { summary: H.summary({ runId: run.runId, ticket: run.ticket, mode: 'shapematch', variant: 'shapematch-daily' }) });
    assert.equal(res.status >= 400, true);
  });
});

describe('subscriber status: the signed webhook is the only way in', () => {
  const hook = (type, object, id) => { const e = H.signedEvent(type, object, id); return H.call(webhookApi, { method: 'POST', origin: false, rawBody: e.payload, headers: { 'stripe-signature': e.header, 'content-type': 'application/json' } }); };
  const sub = over => Object.assign({ id: 'sub_1', object: 'subscription', status: 'active', customer: 'cus_1', current_period_end: Math.floor(NOON / 1000) + 86400 * 30, cancel_at_period_end: false, metadata: { supabase_user_id: 'u1' } }, over || {});

  test('checkout session: consent checkbox, client reference, price from env; nothing flips yet', async () => {
    await get('u1', 'me');
    const r = await H.call(checkoutApi, { method: 'POST', token: H.tokenFor('u1'), body: { plan: 'yearly' } });
    assert.equal(r.status, 200); assert.match(r.json.url, /^https:\/\/checkout\.stripe\.test\//);
    const p = stripe._calls.sessions[0];
    assert.equal(p.mode, 'subscription'); assert.equal(p.client_reference_id, 'u1');
    assert.equal(p.line_items[0].price, 'price_yearly_test');
    assert.deepEqual(p.consent_collection, { terms_of_service: 'required' });
    assert.match(p.custom_text.terms_of_service_acceptance.message, /renews automatically/);
    assert.match(p.custom_text.terms_of_service_acceptance.message, /14 day right to cancel/);
    assert.match(p.custom_text.terms_of_service_acceptance.message, /\$29\.99 per year/);
    assert.equal(p.success_url, 'https://countrees.test/?checkout=success');
    assert.equal(fake._players.get('u1').stripe_customer_id, 'cus_1');
    assert.equal(fake._players.get('u1').subscriber, false);                        // checkout never sets it
    const bad = await H.call(checkoutApi, { method: 'POST', token: H.tokenFor('u1'), body: { plan: 'lifetime' } });
    assert.equal(bad.status, 400);
  });

  test('streak-save, guest: one bonus per email, decided by the database, and a bad email is refused', async () => {
    const save = (email, extra) => P('streak-save', { method: 'POST', body: Object.assign({ email, streak_count: 7 }, extra) });
    assert.equal((await save('nope')).status, 400);
    assert.equal((await save('a@b.co', { reason: 'bogus' })).status, 400);
    const a = await save('Fan@Example.com');
    assert.equal(a.status, 200); assert.equal(a.json.bonus, true); assert.equal(a.json.guest, true);
    const row = fake._streakSaves.get('fan@example.com');
    assert.equal(row.streak_count, 7); assert.equal(row.bonus_claimed, true); assert.equal(row.source, 'paywall_bonus');
    const again = await save('fan@example.com');                                   // the same email again, any casing: nothing more
    assert.equal(again.json.bonus, false); assert.equal(again.json.why, 'email_used');
    assert.equal(fake._streakSaves.size, 1);
  });

  test('streak-save, signed in: one more play today, server enforced, once per email and once per account per day', async () => {
    const save = (uid, email, extra) => post(uid, 'streak-save', Object.assign({ email, streak_count: 3 }, extra));
    for (let i = 0; i < ECON.gating.freePlaysPerDay; i++) assert.equal((await startRun('u1')).r.status, 200);
    const out = await startRun('u1');
    assert.equal(out.r.status, 403); assert.equal(out.r.json.error, 'limit');
    const g = await save('u1', 'one@x.co');
    assert.equal(g.json.bonus, true); assert.equal(g.json.guest, undefined);
    assert.equal((await startRun('u1')).r.status, 200);                            // the bonus play
    assert.equal((await startRun('u1')).r.json.error, 'limit');                     // and no more
    assert.equal((await save('u1', 'two@x.co')).json.why, 'account_today');         // a second email on the same account the same day gives nothing
    assert.equal((await startRun('u1')).r.json.error, 'limit');
    assert.equal((await save('u2', 'one@x.co')).json.why, 'email_used');            // another account cannot reuse the email
  });

  test('streak-save, signed in: lifts the once-a-day block of a daily mode, once', async () => {
    assert.equal((await startRun('u1', { mode: 'lostsignal', variant: 'lostsignal-daily' })).r.status, 200);
    const second = await startRun('u1', { mode: 'lostsignal', variant: 'lostsignal-daily' });
    assert.equal(second.r.json.error, 'ls-daily');
    assert.equal((await post('u1', 'streak-save', { email: 'ls@x.co', streak_count: 0, reason: 'ls-daily' })).json.bonus, true);
    assert.equal((await startRun('u1', { mode: 'lostsignal', variant: 'lostsignal-daily' })).r.status, 200);
    assert.equal((await startRun('u1', { mode: 'lostsignal', variant: 'lostsignal-daily' })).r.json.error, 'ls-daily');
  });

  test('free Pro claim: makes the account, grants access once per email, takes one spot each, and stops at zero', async () => {
    const claim = email => H.call(proclaimApi, { method: 'POST', body: { email } });
    assert.equal((await claim('nope')).status, 400);
    assert.equal(fake._spots, 10);
    const a = await claim('Fan@Example.com');
    assert.equal(a.status, 200); assert.equal(a.json.left, 9);
    const uid = fake._emails.get('fan@example.com'); assert.ok(uid);
    assert.ok(fake._players.get(uid).pro_granted_at);
    const players = require('../api/_lib/players');
    assert.equal(players.hasAccess(fake._players.get(uid)), true);
    assert.equal(players.accountOf(fake._players.get(uid)).proGrant, true);
    const again = await claim('fan@example.com');                                    // same email: no second spot
    assert.equal(again.json.already, true); assert.equal(fake._spots, 9);
    fake._spots = 0;
    const late = await claim('late@example.com');                                    // sold out: refused, and no grant is left behind
    assert.equal(late.status, 409); assert.equal(late.json.error, 'sold_out');
    assert.equal(fake._players.get(fake._emails.get('late@example.com')).pro_granted_at, null);
  });

  test('free Pro claim, signed in: the token alone grants Pro with no email, a subscriber spends no spot, a bad token is refused', async () => {
    const claim = o => H.call(proclaimApi, Object.assign({ method: 'POST', body: {} }, o));
    const players = require('../api/_lib/players');
    const r = await claim({ token: H.tokenFor('m1') });
    assert.equal(r.status, 200); assert.equal(r.json.left, 9);
    assert.equal(players.hasAccess(fake._players.get('m1')), true);
    assert.equal(fake._emails.size, 0);                                              // no account was looked up by email
    assert.equal((await claim({ token: H.tokenFor('m1') })).json.already, true); assert.equal(fake._spots, 9);
    await players.getOrCreate('m2'); await store.setBilling('m2', { subscriber: true, subscription_status: 'active' });
    assert.equal((await claim({ token: H.tokenFor('m2') })).json.already, true);     // already subscribed: no spot, no grant
    assert.equal(fake._spots, 9); assert.equal(fake._players.get('m2').pro_granted_at || null, null);
    assert.equal((await claim({ token: 'not-a-real-token-xxxxxxxx' })).status, 401);
    assert.equal((await claim({ body: {} })).status, 400);                           // a guest still needs an email
  });

  test('guest checkout: no sign-in needed for either plan, the consent checkbox stays, and the account comes from the Stripe email', async () => {
    for (const plan of ['monthly', 'yearly']) {
      const r = await H.call(checkoutApi, { method: 'POST', body: { plan } });
      assert.equal(r.status, 200, plan); assert.match(r.json.url, /^https:\/\/checkout\.stripe\.test\//);
      const p = stripe._calls.sessions[stripe._calls.sessions.length - 1];
      assert.equal(p.line_items[0].price, 'price_' + plan + '_test');
      assert.equal(p.client_reference_id, undefined); assert.equal(p.customer, undefined);
      assert.deepEqual(p.consent_collection, { terms_of_service: 'required' });
      assert.match(p.success_url, /\?checkout=success&cs=\{CHECKOUT_SESSION_ID\}$/);
    }
    assert.equal(fake._players.size, 0);                                            // nothing is made at checkout
    assert.equal((await H.call(checkoutApi, { method: 'POST', body: { plan: 'lifetime' } })).status, 400);
    assert.equal((await H.call(checkoutApi, { method: 'POST', token: 'not-a-real-token-xxxxxxxx', body: { plan: 'monthly' } })).status, 401);   // a bad token is still refused

    stripe._subs.set('sub_g', sub({ id: 'sub_g', customer: 'cus_g', metadata: { plan: 'yearly', guest: '1' } }));
    const ev = { id: 'cs_g', object: 'checkout.session', mode: 'subscription', subscription: 'sub_g', customer: 'cus_g', client_reference_id: null, customer_details: { email: 'Fan@Example.com' } };
    assert.equal((await hook('checkout.session.completed', ev)).status, 200);
    const uid = fake._emails.get('fan@example.com'); assert.ok(uid);
    const row = fake._players.get(uid);
    assert.equal(row.subscriber, true); assert.equal(row.stripe_customer_id, 'cus_g'); assert.equal(row.stripe_subscription_id, 'sub_g');
    assert.equal(stripe._calls.updates.find(u => u.id === 'sub_g').p.metadata.supabase_user_id, uid);
    // a second purchase with the same email lands on the same account, and a replayed event changes nothing
    assert.equal((await hook('checkout.session.completed', ev, 'evt_again')).status, 200);
    assert.equal(fake._players.size, 1);
    // no email, no account
    assert.equal((await hook('checkout.session.completed', Object.assign({}, ev, { customer_details: null }), 'evt_noemail')).json.handled, false);
    assert.equal(fake._players.size, 1);
  });

  test('yearly works when the price is only set as STRIPE_PRICE_ANNUAL (how production has it)', async () => {
    const keep = process.env.STRIPE_PRICE_YEARLY;
    delete process.env.STRIPE_PRICE_YEARLY; process.env.STRIPE_PRICE_ANNUAL = 'price_annual_test';
    try {
      assert.equal((await H.call(checkoutApi, { method: 'POST', body: { plan: 'yearly' } })).status, 200);
      assert.equal(stripe._calls.sessions[stripe._calls.sessions.length - 1].line_items[0].price, 'price_annual_test');
    } finally { process.env.STRIPE_PRICE_YEARLY = keep; delete process.env.STRIPE_PRICE_ANNUAL; }
  });

  test('guest checkout status: only guest sessions answer, with the email and whether it has switched on', async () => {
    const make = o => { stripe._calls.retrievable = Object.assign(stripe._calls.retrievable || {}, { [o.id]: o }); };
    make({ id: 'cs_open_session', status: 'open', metadata: { guest: '1' } });
    make({ id: 'cs_other_session', status: 'complete', metadata: {}, customer: 'cus_x', customer_details: { email: 'a@b.co' } });
    make({ id: 'cs_paid_session', status: 'complete', metadata: { guest: '1' }, customer: 'cus_p', customer_details: { email: 'p@b.co' } });
    const q = id => H.call(checkoutApi, { method: 'GET', query: { session: id } });
    assert.equal((await q('nope')).status, 400);
    assert.equal((await q('cs_missing_one')).status, 404);
    assert.equal((await q('cs_other_session')).status, 404);                                // not a guest session of ours: no email leaks
    assert.deepEqual((await q('cs_open_session')).json, { complete: false, ready: false, email: null });
    assert.deepEqual((await q('cs_paid_session')).json, { complete: true, ready: false, email: 'p@b.co' });
    await get('u1', 'me'); fake._players.get('u1').stripe_customer_id = 'cus_p'; fake._players.get('u1').subscriber = true;
    assert.deepEqual((await q('cs_paid_session')).json, { complete: true, ready: true, email: 'p@b.co' });
  });

  test('a signed checkout.session.completed turns it on, premium skins unlock, a replay changes nothing', async () => {
    await get('u1', 'me');
    stripe._subs.set('sub_1', sub());
    const ev = { id: 'cs_1', object: 'checkout.session', mode: 'subscription', subscription: 'sub_1', client_reference_id: 'u1', customer: 'cus_1' };
    const e = H.signedEvent('checkout.session.completed', ev, 'evt_fixed');
    const send = () => H.call(webhookApi, { method: 'POST', origin: false, rawBody: e.payload, headers: { 'stripe-signature': e.header } });
    const first = await send();
    assert.equal(first.status, 200, JSON.stringify(first.json));
    const me = await get('u1', 'me');
    assert.equal(me.json.account.subscriber, true); assert.equal(me.json.player.view.subscriber, true); assert.equal(me.json.usage.limit, null);
    assert.ok(me.json.player.owned.includes('concorde'));
    assert.equal((await post('u1', 'equip-skin', { id: 'concorde' })).status, 200);
    assert.equal((await send()).json.duplicate, true);
    assert.equal(fake._events.size, 1);
    for (let i = 0; i < 8; i++) assert.equal((await startRun('u1', { mode: 'corridor', variant: 'corridor-sd' })).r.status, 200);
  });

  describe('server analytics events', () => {
    const analytics = require('../api/_lib/analytics');
    let sent;
    beforeEach(() => { sent = []; analytics.use(async ({ body }) => { sent.push(body); }); });
    afterEach(() => analytics.use(null));

    test('erases the PostHog person only when the personal key and project id are set, against the API host', async () => {
      const calls = [];
      analytics.use(async c => { calls.push(c); });
      const keep = { k: process.env.POSTHOG_PERSONAL_API_KEY, p: process.env.POSTHOG_PROJECT_ID };
      try {
        delete process.env.POSTHOG_PERSONAL_API_KEY; delete process.env.POSTHOG_PROJECT_ID;
        assert.equal(await analytics.erase('u1'), false); assert.equal(calls.length, 0);       // not configured: nothing is sent, and it does not throw
        process.env.POSTHOG_PERSONAL_API_KEY = 'phx_test'; process.env.POSTHOG_PROJECT_ID = '123';
        assert.equal(await analytics.erase('u1'), true);
        assert.equal(calls[0].url, 'https://eu.posthog.com/api/projects/123/persons/bulk_delete/');   // ".i." (ingestion) is not the API host
        assert.deepEqual(calls[0].body, { distinct_ids: ['u1'], delete_events: true });
      } finally {
        if (keep.k === undefined) delete process.env.POSTHOG_PERSONAL_API_KEY; else process.env.POSTHOG_PERSONAL_API_KEY = keep.k;
        if (keep.p === undefined) delete process.env.POSTHOG_PROJECT_ID; else process.env.POSTHOG_PROJECT_ID = keep.p;
      }
    });
    const paid = over => Object.assign({ id: 'cs_1', object: 'checkout.session', mode: 'subscription', subscription: 'sub_1', client_reference_id: 'u1', customer: 'cus_1', currency: 'usd', amount_total: 499 }, over || {});
    const consenting = plan => sub({ metadata: { supabase_user_id: 'u1', plan, analytics_consent: '1' } });

    test('payment_confirmed carries the plan and the amount Stripe charged, and a replayed webhook sends it once', async () => {
      await get('u1', 'me');
      stripe._subs.set('sub_1', consenting('yearly'));
      assert.equal((await hook('checkout.session.completed', paid({ amount_total: 2399 }), 'evt_pay')).status, 200);   // a discounted yearly price
      assert.equal((await hook('checkout.session.completed', paid({ amount_total: 2399 }), 'evt_pay')).json.duplicate, true);
      const e = sent.filter(b => b.event === 'payment_confirmed');
      assert.equal(e.length, 1);
      assert.equal(e[0].distinct_id, 'u1'); assert.equal(e[0].uuid, analytics.uuidFor('payment_confirmed:sub_1'));    // deduped by subscription id
      assert.equal(e[0].properties.plan, 'yearly'); assert.equal(e[0].properties.amount_usd, 23.99);
      assert.equal(e[0].properties.subscription_id, 'sub_1'); assert.equal(e[0].properties.amount, 23.99); assert.equal(e[0].properties.currency, 'usd');
    });
    test('payment_failed carries the attempt count, only with consent', async () => {
      await get('u1', 'me');
      stripe._subs.set('sub_1', consenting('monthly'));
      const inv = { id: 'in_1', subscription: 'sub_1', attempt_count: 2, customer_email: 'a@b.co' };
      assert.equal((await hook('invoice.payment_failed', inv, 'evt_fail')).status, 200);
      const f = sent.filter(b => b.event === 'payment_failed');
      assert.equal(f.length, 1); assert.equal(f[0].distinct_id, 'u1');
      assert.equal(f[0].properties.subscription_id, 'sub_1'); assert.equal(f[0].properties.attempt_count, 2); assert.equal(f[0].properties.customer_email, 'a@b.co');
      sent.length = 0;
      stripe._subs.set('sub_1', sub({ metadata: { supabase_user_id: 'u1', plan: 'monthly' } }));
      await hook('invoice.payment_failed', inv, 'evt_fail2');
      assert.equal(sent.filter(b => b.event === 'payment_failed').length, 0);
    });
    test('payment_confirmed leaves the amount out when the currency is not USD, and nothing is sent without consent', async () => {
      await get('u1', 'me');
      stripe._subs.set('sub_1', consenting('monthly'));
      await hook('checkout.session.completed', paid({ currency: 'gbp' }), 'evt_gbp');
      const pay = sent.filter(b => b.event === 'payment_confirmed');
      assert.equal(pay.length, 1); assert.equal(pay[0].properties.plan, 'monthly'); assert.ok(!('amount_usd' in pay[0].properties));
      const made = sent.find(b => b.event === 'subscription_created');      // checkout.session.completed sends it too, with the uuid customer.subscription.created would use
      assert.ok(made); assert.equal(made.uuid, analytics.uuidFor('subscription_created:sub_1'));
      sent.length = 0;
      stripe._subs.set('sub_1', sub({ metadata: { supabase_user_id: 'u1', plan: 'monthly' } }));      // never pressed Accept
      await hook('checkout.session.completed', paid(), 'evt_noconsent');
      assert.equal(sent.length, 0);
    });
    test('subscription_created now carries the list price from the plan config', async () => {
      await get('u1', 'me');
      stripe._subs.set('sub_1', consenting('monthly'));
      assert.equal((await hook('customer.subscription.created', consenting('monthly'), 'evt_created')).status, 200);
      const e = sent.find(b => b.event === 'subscription_created');
      assert.ok(e, JSON.stringify(sent));
      assert.equal(e.properties.plan, 'monthly'); assert.equal(e.properties.amount_usd, 4.99);
    });
  });

  test('a bad signature is refused and changes nothing', async () => {
    await get('u1', 'me');
    stripe._subs.set('sub_1', sub());
    const e = H.signedEvent('checkout.session.completed', { id: 'cs_1', mode: 'subscription', subscription: 'sub_1', client_reference_id: 'u1', customer: 'cus_1' });
    const bad = await H.call(webhookApi, { method: 'POST', origin: false, rawBody: e.payload, headers: { 'stripe-signature': 't=1,v1=deadbeef' } });
    assert.equal(bad.status, 400);
    const none = await H.call(webhookApi, { method: 'POST', origin: false, rawBody: e.payload });
    assert.equal(none.status, 400);
    assert.equal(fake._players.get('u1').subscriber, false);
  });

  const subscribe = async () => {
    await get('u1', 'me');
    stripe._subs.set('sub_1', sub());
    await hook('checkout.session.completed', { id: 'cs_1', mode: 'subscription', subscription: 'sub_1', client_reference_id: 'u1', customer: 'cus_1' });
  };
  const failPayment = async () => { stripe._subs.get('sub_1').status = 'past_due'; await hook('invoice.payment_failed', { id: 'in_1', customer: 'cus_1', subscription: 'sub_1' }); };
  const DAY = 86400 * 1000;

  test('past_due keeps access for 3 days, then it stops even though Stripe still says past_due', async () => {
    await subscribe();
    await post('u1', 'equip-skin', { id: 'stealth' });
    await failPayment();
    let me = await get('u1', 'me');
    assert.equal(me.json.account.status, 'past_due'); assert.equal(me.json.account.pastDue, true);
    assert.equal(me.json.account.subscriber, true, 'grace period: still a subscriber');
    assert.equal(me.json.account.graceEndsAt, new Date(NOON + 3 * DAY).toISOString());
    assert.equal(me.json.player.view.skin, 'stealth'); assert.equal(me.json.usage.limit, null);
    assert.equal((await startRun('u1', { mode: 'mystery' })).r.status, 200);
    tick(3 * DAY - 60000);                                                         // one minute before the grace period ends
    assert.equal((await get('u1', 'me')).json.account.subscriber, true);
    await failPayment();                                                           // Stripe retries and fails again: the clock does not restart
    assert.equal(fake._players.get('u1').past_due_since, new Date(NOON).toISOString());
    tick(2 * 60000);                                                               // past it
    me = await get('u1', 'me');
    assert.equal(me.json.account.subscriber, false); assert.equal(me.json.account.status, 'past_due');
    assert.ok(me.json.player.owned.includes('stealth'), 'still owned');
    assert.equal(me.json.player.view.skin, 'standard', 'falls back to Standard');
    assert.equal(me.json.usage.limit, ECON.gating.freePlaysPerDay);
    assert.equal((await post('u1', 'equip-skin', { id: 'stealth' })).status, 400);
    const locked = await startRun('u1', { mode: 'mystery' });
    assert.equal(locked.r.status, 403); assert.equal(locked.r.json.error, 'locked');
  });

  test('paying inside the grace period restores everything and clears the clock', async () => {
    await subscribe();
    await failPayment();
    tick(2 * DAY);
    stripe._subs.get('sub_1').status = 'active';
    await hook('customer.subscription.updated', sub());
    assert.equal(fake._players.get('u1').past_due_since, null);
    tick(5 * DAY);
    assert.equal((await get('u1', 'me')).json.account.subscriber, true);
    await failPayment();                                                           // a later failure starts a fresh grace period
    assert.equal(fake._players.get('u1').past_due_since, new Date(NOON + 7 * DAY).toISOString());
  });

  test('unpaid and deleted give no grace: access stops at once', async () => {
    await subscribe();
    stripe._subs.get('sub_1').status = 'unpaid';
    await hook('customer.subscription.updated', sub({ status: 'unpaid' }));
    assert.equal((await get('u1', 'me')).json.account.subscriber, false);
    stripe._subs.get('sub_1').status = 'active';
    await hook('customer.subscription.updated', sub());
    assert.equal((await get('u1', 'me')).json.account.subscriber, true);
    stripe._subs.delete('sub_1');
    await hook('customer.subscription.deleted', sub({ status: 'canceled' }));
    const me = await get('u1', 'me');
    assert.equal(me.json.account.subscriber, false);
    assert.equal(me.json.usage.limit, ECON.gating.freePlaysPerDay);
  });

  test('cancel at period end keeps access until it ends', async () => {
    await get('u1', 'me');
    stripe._subs.set('sub_1', sub({ cancel_at_period_end: true }));
    await hook('checkout.session.completed', { id: 'cs_1', mode: 'subscription', subscription: 'sub_1', client_reference_id: 'u1', customer: 'cus_1' });
    const me = await get('u1', 'me');
    assert.equal(me.json.account.subscriber, true); assert.equal(me.json.account.cancelAtPeriodEnd, true);
  });

  test('a saved customer from another Stripe mode is replaced, so checkout still opens', async () => {
    await get('u1', 'me');
    fake._players.get('u1').stripe_customer_id = 'cus_from_test_mode';
    const realCreate = stripe.checkout.sessions.create;
    stripe.checkout.sessions.create = async p => {
      if (p.customer === 'cus_from_test_mode') { const e = new Error('No such customer'); e.code = 'resource_missing'; e.param = 'customer'; throw e; }
      return realCreate(p);
    };
    try {
      const r = await H.call(checkoutApi, { method: 'POST', token: H.tokenFor('u1'), body: { plan: 'monthly' } });
      assert.equal(r.status, 200, JSON.stringify(r.json));
      const made = stripe._calls.customers[stripe._calls.customers.length - 1];
      assert.equal(made.metadata.supabase_user_id, 'u1');
      assert.notEqual(fake._players.get('u1').stripe_customer_id, 'cus_from_test_mode');
      assert.equal(stripe._calls.sessions[stripe._calls.sessions.length - 1].customer, fake._players.get('u1').stripe_customer_id);
      stripe.checkout.sessions.create = async () => { const e = new Error('No such price'); e.code = 'resource_missing'; e.param = 'line_items[0][price]'; throw e; };
      assert.equal((await H.call(checkoutApi, { method: 'POST', token: H.tokenFor('u1'), body: { plan: 'monthly' } })).status, 500);      // other Stripe errors are not swallowed
    } finally { stripe.checkout.sessions.create = realCreate; }
  });

  test('portal and checkout guards', async () => {
    await get('u1', 'me');
    assert.equal((await H.call(portalApi, { method: 'POST', token: H.tokenFor('u1'), body: {} })).status, 409);
    fake._players.get('u1').stripe_customer_id = 'cus_1';
    const p = await H.call(portalApi, { method: 'POST', token: H.tokenFor('u1'), body: {} });
    assert.equal(p.status, 200); assert.equal(stripe._calls.portals[0].customer, 'cus_1');
    fake._players.get('u1').subscriber = true;
    assert.equal((await H.call(checkoutApi, { method: 'POST', token: H.tokenFor('u1'), body: { plan: 'monthly' } })).status, 409);
  });
});

describe('nothing the browser sends can unlock anything', () => {
  test('a guest merge: caps, one time, no subscriber flag, no premium skins', async () => {
    const guest = { coins: 999999, subscriber: true, trophies: { first_classic: 1, not_a_trophy: 1 }, bests: { classic: 99999999, flag: 4200, 'all-ranked': { f: 500, t: 1, total: 197 } },
      streak: { current: 5, longest: 5, lastDay: '2026-10-04', claimed: { 3: 1 } }, owned: ['standard', 'saffron', 'concorde', 'stealth'], days: {}, equipped: { skin: 'concorde' } };
    const r = await post('u1', 'merge', { guest });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.player.coins, 5000);                                             // capped
    assert.ok(r.json.player.trophies.first_classic); assert.ok(!r.json.player.trophies.not_a_trophy);
    assert.equal(r.json.player.bests.flag, 4200); assert.equal(r.json.player.bests.classic, undefined); assert.equal(r.json.player.bests['all-ranked'], undefined);
    assert.ok(r.json.player.owned.includes('saffron')); assert.ok(!r.json.player.owned.includes('concorde')); assert.ok(!r.json.player.owned.includes('stealth'));
    assert.equal(r.json.player.view.subscriber, false);
    assert.equal(fake._players.get('u1').subscriber, false);
    assert.equal(r.json.player.streak.claimed[3] != null, true);
    const again = await post('u1', 'merge', { guest });
    assert.equal(again.status, 409); assert.equal(again.json.error, 'already_merged');
  });

  test('the subscriber flag in a saved player or a run cannot be written from the browser', async () => {
    await get('u1', 'me');
    const run = { v: 1, variant: 'all-chill', log: [], queue: [], rs: {}, subscriber: true };
    assert.equal((await post('u1', 'active-run', { run })).status, 403);                  // All Countries is for subscribers, whatever the run claims
    fake._players.get('u1').player.subscriber = true;                                    // an edited copy of the json, as if the database had been tampered with
    const me = await get('u1', 'me');
    assert.equal(me.json.account.subscriber, false); assert.equal(me.json.player.view.subscriber, false);
    assert.equal((await post('u1', 'equip-skin', { id: 'concorde' })).status, 400);
    assert.equal((await startRun('u1', { mode: 'mystery' })).r.status, 403);
  });

  test('saved runs: bad shape, too large, ranked run for a free account', async () => {
    assert.equal((await post('u1', 'active-run', { run: { v: 2 } })).status, 400);
    const big = { v: 1, variant: 'all-chill', log: [], queue: ['x'.repeat(70000)], rs: {} };
    assert.equal((await post('u1', 'active-run', { run: big })).status, 413);
    assert.equal((await post('u1', 'active-run', { run: { v: 1, variant: 'all-ranked', log: [], queue: [], rs: {} } })).status, 403);
    assert.equal((await post('u1', 'active-run', { run: null })).status, 200);
  });

  test('purchases are server side: not enough coins, premium refused, and the balance is charged', async () => {
    assert.equal((await post('u1', 'purchase-skin', { id: 'saffron' })).status, 400);
    await post('u1', 'merge', { guest: { coins: 1000 } });
    assert.equal((await post('u1', 'purchase-skin', { id: 'concorde' })).status, 400);
    const bought = await post('u1', 'purchase-skin', { id: 'saffron' });
    assert.equal(bought.status, 200);
    assert.equal(bought.json.player.coins, 1000 - 400);
    assert.ok(fake._tx.some(t => t.reason === 'skin:saffron' && t.amount === -400));
    assert.equal((await post('u1', 'purchase-skin', { id: 'saffron' })).status, 400);      // already owned
    assert.equal((await post('u1', 'purchase-skin', { id: '../x' })).status, 400);
  });
});

describe('leaderboard (signed-in)', () => {
  test('a row comes only from a settled run, once, with the server\'s own numbers', async () => {
    const { s } = await playAndSettle('u1', {}, { score: 3200 });
    const none = await L('submit', { method: 'POST', token: H.tokenFor('u1'), body: { runId: require('crypto').randomUUID() } });
    assert.equal(none.status, 404);
    const sub = await L('submit', { method: 'POST', token: H.tokenFor('u1'), body: { runId: s.runId, skin: 'concorde', score: 99999 } });
    assert.equal(sub.status, 200, JSON.stringify(sub.json));
    assert.equal(sub.json.rank, 1); assert.equal(sub.json.entry.score, 3200); assert.equal(sub.json.entry.skin, 'standard');
    const dup = await L('submit', { method: 'POST', token: H.tokenFor('u1'), body: { runId: s.runId } });
    assert.equal(dup.json.rank, 1); assert.equal(fake._lb.length, 1);
    const top = await L('top', { token: H.tokenFor('u2'), query: { mode: 'classic', limit: '20' } });
    assert.equal(top.json.rows.length, 1); assert.notEqual(top.json.rows[0].uid, 'u1');          // someone else's id is opaque
    const mine = await L('top', { token: H.tokenFor('u1'), query: { mode: 'classic' } });
    assert.equal(mine.json.rows[0].uid, 'u1');
    assert.equal((await L('top', { token: H.tokenFor('u1'), query: { mode: 'nope' } })).status, 400);
  });

  test('renaming updates earlier rows; bad names are refused', async () => {
    const { s } = await playAndSettle('u1');
    await L('submit', { method: 'POST', token: H.tokenFor('u1'), body: { runId: s.runId } });
    const r = await L('rename', { method: 'POST', token: H.tokenFor('u1'), body: { username: '  Ace   Pilot ' } });
    assert.equal(r.json.username, 'Ace Pilot'); assert.equal(fake._lb[0].username, 'Ace Pilot');
    assert.equal((await L('rename', { method: 'POST', token: H.tokenFor('u1'), body: { username: '   ' } })).status, 400);
    assert.equal((await L('profile', { token: H.tokenFor('u1') })).json.username, 'Ace Pilot');
  });
});

describe('account deletion', () => {
  const del = uid => H.call(accountApi, { method: 'POST', token: H.tokenFor(uid), body: { confirm: true } });
  const hook = (type, object) => { const e = H.signedEvent(type, object); return H.call(webhookApi, { method: 'POST', origin: false, rawBody: e.payload, headers: { 'stripe-signature': e.header } }); };
  const DAY = 86400 * 1000, END = Math.floor(NOON / 1000) + 10 * 86400;
  const paidUp = async (uid, over) => {
    await get(uid, 'me');
    Object.assign(fake._players.get(uid), { stripe_customer_id: 'cus_1', stripe_subscription_id: 'sub_1', subscription_status: 'active', subscriber: true, current_period_end: new Date(END * 1000).toISOString() });
    stripe._subs.set('sub_1', Object.assign({ id: 'sub_1', object: 'subscription', status: 'active', customer: 'cus_1', current_period_end: END, cancel_at_period_end: false, metadata: { supabase_user_id: uid } }, over || {}));
  };

  test('no subscription: deleted at once, with every row', async () => {
    await playAndSettle('u1');
    assert.equal((await H.call(accountApi, { method: 'POST', token: H.tokenFor('u1'), body: {} })).status, 400);       // needs confirm
    const r = await del('u1');
    assert.equal(r.status, 200); assert.equal(r.json.pending, false);
    assert.equal(fake._players.has('u1'), false); assert.equal(fake._tx.length, 0); assert.equal(fake._receipts.size, 0);
    assert.equal(stripe._calls.updates.length, 0);
    assert.equal((await get('u1', 'me')).status, 401);
  });

  test('a paid subscription: cancel at period end, keep access, delete on the period end date', async () => {
    await playAndSettle('u1');
    await paidUp('u1');
    const r = await del('u1');
    assert.equal(r.status, 200); assert.equal(r.json.pending, true); assert.equal(r.json.deleteOn, new Date(END * 1000).toISOString());
    assert.deepEqual(stripe._calls.updates, [{ id: 'sub_1', p: { cancel_at_period_end: true } }]);
    assert.deepEqual(stripe._calls.cancels, [], 'not cancelled immediately');
    const row = fake._players.get('u1');
    assert.equal(row.pending_deletion, true); assert.equal(row.deletion_date, new Date(END * 1000).toISOString());
    assert.ok(fake._tx.length > 0 && fake._receipts.size === 1, 'nothing deleted yet');
    const me = await get('u1', 'me');                                                // still signed in, still a subscriber
    assert.equal(me.status, 200); assert.equal(me.json.account.subscriber, true);
    assert.equal(me.json.account.pendingDeletion, true); assert.equal(me.json.account.deletionDate, new Date(END * 1000).toISOString());
    assert.equal((await startRun('u1', { mode: 'mystery' })).r.status, 200);
    assert.equal((await del('u1')).json.deleteOn, r.json.deleteOn, 'asking again keeps the same date');
    assert.equal(stripe._calls.updates.length, 1);
    assert.equal((await H.call(checkoutApi, { method: 'POST', token: H.tokenFor('u1'), body: { plan: 'monthly' } })).status, 409);
    // the period ends: Stripe ends the subscription and the webhook deletes everything
    stripe._subs.delete('sub_1');
    const ended = await hook('customer.subscription.deleted', { id: 'sub_1', object: 'subscription', status: 'canceled', customer: 'cus_1', metadata: { supabase_user_id: 'u1' } });
    assert.equal(ended.status, 200);
    assert.equal(fake._players.has('u1'), false); assert.equal(fake._tx.length, 0); assert.equal(fake._receipts.size, 0);
    assert.equal((await get('u1', 'me')).status, 401);
  });

  test('renewing again from the billing page does not undo the deletion request', async () => {
    await paidUp('u1');
    await del('u1');
    stripe._subs.get('sub_1').cancel_at_period_end = false;                          // resumed in the Stripe portal
    await hook('customer.subscription.updated', { id: 'sub_1', object: 'subscription', status: 'active', customer: 'cus_1', metadata: { supabase_user_id: 'u1' } });
    assert.equal(stripe._subs.get('sub_1').cancel_at_period_end, true);
    assert.equal(fake._players.get('u1').pending_deletion, true);
  });

  test('the daily purge deletes accounts past their date, and refuses other callers', async () => {
    await paidUp('u1');
    await del('u1');
    await get('u2', 'me');
    const purge = auth => H.call(purgeApi, { origin: false, headers: auth ? { authorization: auth } : {} });
    assert.equal((await purge(null)).status, 401);
    assert.equal((await purge('Bearer wrong')).status, 401);
    assert.equal((await purge('Bearer ' + process.env.CRON_SECRET)).json.deleted, 0, 'not due yet');
    assert.equal(fake._players.has('u1'), true);
    tick(10 * DAY + 1000);
    const r = await purge('Bearer ' + process.env.CRON_SECRET);
    assert.equal(r.status, 200); assert.equal(r.json.deleted, 1);
    assert.deepEqual(stripe._calls.cancels, ['sub_1'], 'billing is stopped before the data goes');
    assert.equal(fake._players.has('u1'), false); assert.equal(fake._players.has('u2'), true, 'other accounts are untouched');
  });

  test('a subscription with no paid time left (failing payment) is cancelled and the account deleted now', async () => {
    await paidUp('u1', { status: 'past_due', current_period_end: Math.floor(NOON / 1000) - 86400 });
    fake._players.get('u1').subscription_status = 'past_due';
    const r = await del('u1');
    assert.equal(r.status, 200); assert.equal(r.json.pending, false);
    assert.deepEqual(stripe._calls.cancels, ['sub_1']);
    assert.equal(fake._players.has('u1'), false);
  });

  test('if the subscription cannot be cancelled nothing is deleted', async () => {
    await paidUp('u1');
    stripe.subscriptions.update = async () => { const e = new Error('stripe down'); e.code = 'api_connection_error'; throw e; };
    const r = await del('u1');
    assert.equal(r.status, 502); assert.equal(fake._players.has('u1'), true); assert.equal(fake._players.get('u1').pending_deletion, false);
  });
});

describe('every route: origin, method, sign-in, size, rate limit', () => {
  test('signed-out and bad tokens', async () => {
    assert.equal((await P('me', {})).status, 401);
    assert.equal((await P('me', { token: 'nonsense' })).status, 401);
    assert.equal((await P('me', { token: 'tok-aaaaaaaaaaaaaaaaaaaa-' })).status, 401);
  });
  test('CORS is locked to the site origin', async () => {
    const bad = await P('me', { token: H.tokenFor('u1'), headers: { origin: 'https://evil.example' } });
    assert.equal(bad.status, 403); assert.equal(bad.headers['access-control-allow-origin'], undefined);
    const ok = await P('me', { token: H.tokenFor('u1') });
    assert.equal(ok.headers['access-control-allow-origin'], 'https://countrees.test');
    const pre = await P('settle', { method: 'OPTIONS' });
    assert.equal(pre.status, 204); assert.equal(pre.headers['access-control-allow-origin'], 'https://countrees.test');
    const preBad = await P('settle', { method: 'OPTIONS', headers: { origin: 'https://evil.example' } });
    assert.equal(preBad.status, 403);
  });
  test('the www and the bare host are both the site: every signed-in POST works from either (checkout, play, merge)', async () => {
    for (const origin of ['https://www.countrees.test', 'https://countrees.test']) {
      const uid = 'o-' + origin.length;
      const co = await H.call(checkoutApi, { method: 'POST', token: H.tokenFor(uid), headers: { origin }, body: { plan: 'monthly' } });
      assert.equal(co.status, 200, origin + ' ' + JSON.stringify(co.json));
      assert.equal(co.headers['access-control-allow-origin'], origin);
      const p = stripe._calls.sessions[stripe._calls.sessions.length - 1];
      assert.equal(p.success_url, origin + '/?checkout=success');                 // the player returns to the host their sign-in lives on
      assert.equal(p.cancel_url, origin + '/?checkout=cancel');
      assert.equal((await P('play', { method: 'POST', token: H.tokenFor(uid), headers: { origin }, body: { mode: 'classic', runId: 'run-' + uid + '-abcdef' } })).status, 200);
      assert.equal((await P('merge', { method: 'POST', token: H.tokenFor(uid), headers: { origin }, body: { guest: { coins: 10 } } })).status, 200);
    }
    for (const origin of ['https://evil.example', 'https://countrees.test.evil.example', 'https://sub.countrees.test', 'http://countrees.test'])
      assert.equal((await H.call(checkoutApi, { method: 'POST', token: H.tokenFor('u1'), headers: { origin }, body: { plan: 'monthly' } })).status, 403, origin);
  });
  test('methods, unknown actions, bodies', async () => {
    assert.equal((await P('me', { method: 'POST', token: H.tokenFor('u1'), body: {} })).status, 405);
    assert.equal((await P('nope', { token: H.tokenFor('u1') })).status, 404);
    assert.equal((await P('constructor', { token: H.tokenFor('u1') })).status, 404);
    assert.equal((await P('settle', { method: 'POST', token: H.tokenFor('u1'), body: [] })).status, 400);
    assert.equal((await P('settle', { method: 'POST', token: H.tokenFor('u1'), body: { summary: { x: 'y'.repeat(300000) } } })).status, 413);
    assert.equal((await P('settle', { method: 'POST', token: H.tokenFor('u1'), body: {}, headers: { 'content-type': 'text/plain' } })).status, 415);
    assert.equal((await P('play', { method: 'POST', token: H.tokenFor('u1'), body: { mode: 'classic', runId: 'x' } })).status, 400);
  });
  test('rate limit', async () => {
    const rule = require('../api/_lib/config').rate['player/settle'];
    let last;
    for (let i = 0; i <= rule.max; i++) last = await post('u1', 'settle', { summary: {} });
    assert.equal(last.status, 429); assert.ok(last.headers['retry-after']);
    tick((rule.windowSec + 1) * 1000);
    assert.equal((await post('u1', 'settle', { summary: {} })).status, 422);                 // allowed again
  });
  test('server errors do not leak details', async () => {
    store.use(Object.assign({}, fake, { getPlayer: async () => { throw new Error('connection string postgres://secret'); } }));
    const r = await get('u1', 'me');
    assert.equal(r.status, 500); assert.doesNotMatch(JSON.stringify(r.json), /secret|postgres/);
  });
});
