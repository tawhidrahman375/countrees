'use strict';
// Test harness: environment, an in-memory store with the same functions as api/_lib/store.js, a fake Stripe, and a way to call a handler.
process.env.SITE_ORIGIN = 'https://countrees.test';
process.env.RUN_TICKET_SECRET = 'test-secret-test-secret-test-secret-00';
process.env.STRIPE_SECRET_KEY = 'sk_test_fake';
process.env.STRIPE_WEBHOOK_SECRET = 'whsec_test_secret';
process.env.STRIPE_PRICE_MONTHLY = 'price_monthly_test';
process.env.STRIPE_PRICE_YEARLY = 'price_yearly_test';
process.env.CRON_SECRET = 'cron-test-secret-cron-test-secret';

const crypto = require('crypto');
const clone = o => (o === undefined ? undefined : JSON.parse(JSON.stringify(o)));

function createFakeStore() {
  const players = new Map(), receipts = new Map(), plays = new Map(), events = new Map(), gone = new Set();
  const tx = [], lb = [];
  let seq = 0, lbSeq = 0;
  const s = {
    _players: players, _tx: tx, _lb: lb, _receipts: receipts, _events: events, _plays: plays, _deleted: gone,
    async userFromToken(t) { const m = /^tok-[a-z]+-(.+)$/.exec(t); return m && !gone.has(m[1]) ? { id: m[1], email: m[1] + '@test.dev' } : null; },
    _emails: new Map(),
    async ensureUserByEmail(email) { const k = String(email).toLowerCase(); if (!s._emails.has(k)) s._emails.set(k, 'g' + (s._emails.size + 1)); return s._emails.get(k); },
    async getPlayer(uid) { return clone(players.get(uid)) || null; },
    async createPlayer(uid, f) {
      if (players.has(uid)) return clone(players.get(uid));
      const row = Object.assign({ user_id: uid, username: null, player: {}, subscriber: false, subscription_status: null, stripe_customer_id: null, stripe_subscription_id: null,
        current_period_end: null, cancel_at_period_end: false, merged_at: null, past_due_since: null, pending_deletion: false, deletion_date: null, created_at: 'c', updated_at: String(++seq) }, clone(f));
      players.set(uid, row); return clone(row);
    },
    async savePlayer(row, player, extra) {
      const cur = players.get(row.user_id);
      if (!cur || cur.updated_at !== row.updated_at) return null;
      Object.assign(cur, clone(extra || {}), { player: clone(player), updated_at: String(++seq) });
      return clone(cur);
    },
    async setBilling(uid, f) { const cur = players.get(uid); if (!cur) return null; Object.assign(cur, clone(f)); return clone(cur); },
    _spots: 10,
    _streakSaves: new Map(),
    async claimStreakBonus(email, streakCount) {
      const cur = s._streakSaves.get(email);
      if (cur && cur.bonus_claimed) return false;
      s._streakSaves.set(email, { email, streak_count: streakCount, source: 'paywall_bonus', bonus_claimed: true, created_at: cur ? cur.created_at : new Date().toISOString() });
      return true;
    },
    _bonusDays: new Set(),
    async grantDayBonus(uid, day) {
      const k = uid + '|' + day;
      if (s._bonusDays.has(k)) return false;
      s._bonusDays.add(k); plays.set(k, Math.max((plays.get(k) || 0) - 1, 0)); return true;
    },
    async grantPro(uid, nowIso) { const cur = players.get(uid); if (!cur || cur.pro_granted_at) return null; cur.pro_granted_at = nowIso; return clone(cur); },
    async revokePro(uid) { const cur = players.get(uid); if (cur) cur.pro_granted_at = null; },
    async claimProSpot() { if (s._spots <= 0) return -1; s._spots -= 1; return s._spots; },
    async findPlayerByCustomer(c) { for (const r of players.values()) if (r.stripe_customer_id === c) return clone(r); return null; },
    async addTransactions(rows) { rows.forEach(r => tx.push(clone(r))); },
    async claimRun(runId, uid) { if (receipts.has(runId)) return false; receipts.set(runId, uid); return true; },
    async releaseRun(runId, uid) { if (receipts.get(runId) === uid) receipts.delete(runId); },
    async runOwner(runId) { return receipts.get(runId) || null; },
    async consumePlay(uid, day, limit) {
      const k = uid + '|' + day, n = plays.get(k) || 0;
      if (n >= limit) return { allowed: false, used: n };
      plays.set(k, n + 1); return { allowed: true, used: n + 1 };
    },
    async getPlays(uid, day) { return plays.get(uid + '|' + day) || 0; },
    async addLeaderboard(e) { if (lb.some(r => r.run_id === e.run_id)) return null; const row = Object.assign({ id: 'lb' + (++lbSeq), created_at: new Date().toISOString() }, clone(e)); lb.push(row); return clone(row); },
    async leaderboardByRun(runId) { return clone(lb.find(r => r.run_id === runId)) || null; },
    async topLeaderboard(board, limit) {
      return clone(lb.filter(r => r.board_id === board).sort((a, b) => b.score - a.score || (a.tie == null ? Infinity : a.tie) - (b.tie == null ? Infinity : b.tie)).slice(0, limit));
    },
    async renameLeaderboardUser(uid, name) { lb.forEach(r => { if (r.user_id === uid) r.username = name; }); },
    async recordStripeEvent(id, type) {
      if (events.has(id)) return { already: !!events.get(id).processed_at };
      events.set(id, { type, processed_at: null }); return { already: false };
    },
    async markStripeEventProcessed(id) { events.get(id).processed_at = 'now'; },
    async listDueDeletions(nowIso, limit) { return [...players.values()].filter(r => r.pending_deletion && r.deletion_date <= nowIso).slice(0, limit).map(clone); },
    async deleteUser(uid) {
      gone.add(uid); players.delete(uid);
      for (let i = tx.length - 1; i >= 0; i--) if (tx[i].user_id === uid) tx.splice(i, 1);
      for (let i = lb.length - 1; i >= 0; i--) if (lb[i].user_id === uid) lb.splice(i, 1);
      for (const [k, v] of [...receipts]) if (v === uid) receipts.delete(k);
    }
  };
  return s;
}

// a fake Stripe API, with the real signature code so the webhook check is the real one
function createFakeStripe() {
  const Stripe = require('stripe');
  const real = new Stripe('sk_test_fake');
  const subs = new Map(), calls = { sessions: [], portals: [], updates: [], cancels: [], customers: [] };
  return {
    _subs: subs, _calls: calls,
    webhooks: real.webhooks,
    customers: { async create(p) { calls.customers.push(p); return { id: 'cus_' + (calls.customers.length) }; }, async update(id, p) { calls.customerUpdates = (calls.customerUpdates || []).concat({ id, p }); return { id }; } },
    checkout: { sessions: { _done: new Map(), async create(p) { calls.sessions.push(p); return { id: 'cs_test_' + calls.sessions.length, url: 'https://checkout.stripe.test/s_' + calls.sessions.length }; }, async retrieve(id) { const s = calls.retrievable && calls.retrievable[id]; if (!s) { const e = new Error('No such session'); e.code = 'resource_missing'; throw e; } return JSON.parse(JSON.stringify(s)); } } },
    billingPortal: { sessions: { async create(p) { calls.portals.push(p); return { url: 'https://billing.stripe.test/p_' + calls.portals.length }; } } },
    subscriptions: {
      async retrieve(id) { if (!subs.has(id)) { const e = new Error('No such subscription'); e.code = 'resource_missing'; throw e; } return JSON.parse(JSON.stringify(subs.get(id))); },
      async update(id, p) { calls.updates.push({ id, p }); const s = subs.get(id); if (!s) { const e = new Error('none'); e.code = 'resource_missing'; throw e; } Object.assign(s, p); return s; },
      async cancel(id) { calls.cancels.push(id); const s = subs.get(id); if (!s) { const e = new Error('none'); e.code = 'resource_missing'; throw e; } s.status = 'canceled'; return s; }
    }
  };
}

function signedEvent(type, object, id) {
  const Stripe = require('stripe');
  const stripe = new Stripe('sk_test_fake');
  const payload = JSON.stringify({ id: id || 'evt_' + crypto.randomBytes(6).toString('hex'), object: 'event', type, data: { object }, created: Math.floor(Date.now() / 1000) });
  const header = stripe.webhooks.generateTestHeaderString({ payload, secret: process.env.STRIPE_WEBHOOK_SECRET });
  return { payload, header };
}

// call an /api handler as the platform would
async function call(handler, o) {
  const headers = Object.assign({}, o.origin === false ? {} : { origin: process.env.SITE_ORIGIN }, o.token ? { authorization: 'Bearer ' + o.token } : {},
    (o.method || 'GET') !== 'GET' && !o.rawBody ? { 'content-type': 'application/json' } : {}, o.headers || {});
  const req = { method: o.method || 'GET', headers, query: o.query || {}, body: o.body, rawBody: o.rawBody, socket: { remoteAddress: o.ip || '10.0.0.1' } };
  const res = { statusCode: 200, headers: {}, setHeader(k, v) { this.headers[k.toLowerCase()] = v; }, end(b) { this.body = b; } };
  await handler(req, res);
  let json = null; try { json = res.body ? JSON.parse(res.body) : null; } catch (e) { /* not json */ }
  return { status: res.statusCode, json, headers: res.headers };
}

const tokenFor = uid => 'tok-aaaaaaaaaaaaaaaaaaaa-' + uid;

// a believable finished run
function summary(over) {
  const day = new Date().toISOString().slice(0, 10);
  const rounds = [0, 1, 2, 3, 4].map(i => ({ ok: true, pts: 640, time: 11 + i, tries: null, right: null }));
  return Object.assign({ runId: crypto.randomUUID(), ts: Date.now(), day, mode: 'classic', variant: null, endReason: 'complete', time: 62, score: 3200, found: 0, total: 0,
    cleared: 5, closeCalls: 0, foundCodes: ['FRA', 'JPN', 'BRA'], rounds, rows: [] }, over || {});
}

module.exports = { createFakeStore, createFakeStripe, signedEvent, call, tokenFor, summary, clone };
