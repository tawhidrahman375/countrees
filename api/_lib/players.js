'use strict';
// Player rows: load, change under a compare-and-set, and shape what the browser may see.
// The subscriber flag lives in its own column, which only the Stripe webhook writes. It is never read from, or written to, the player json.
const store = require('./store');
const econ = require('./economy');
const cfg = require('./config');
const { fail } = require('./http');
const names = require('../../leaderboard.js');

async function getOrCreate(uid) {
  let row = await store.getPlayer(uid);
  if (!row) row = await store.createPlayer(uid, { player: econ.blank(), username: names.randomName() });
  return row;
}

// The one place that decides whether a player has subscriber access right now. `subscriber` is the column the Stripe webhook writes (live
// subscription: active, trialing or past_due). A past_due subscription keeps access for cfg.billing.graceDays from past_due_since, then loses it.
function graceEnd(row) {
  const since = Date.parse(row && row.past_due_since);
  return isFinite(since) ? since + cfg.billing.graceDays * 864e5 : null;
}
function hasAccess(row, now) {
  if (row && row.pro_granted_at) return true;               // a free Pro launch spot (api/proclaim.js): no billing, so no grace period or renewal
  if (!row || row.subscriber !== true) return false;
  if (row.subscription_status !== 'past_due') return true;
  const end = graceEnd(row);
  return end != null && (now == null ? Date.now() : now) < end;
}

function hydrate(row) {
  const p = econ.migrate(row.player && row.player.v ? row.player : null);
  p.subscriber = hasAccess(row);                            // from the column only
  econ.syncPremium(p);                                      // premium skins join the owned list while subscribed
  return p;
}
function dehydrate(p) { const q = econ.clone(p); q.subscriber = false; return q; }

// read, change, save. If another request saved in between, read again and redo the change, so two requests never overwrite each other.
// fn(p, row) changes p and returns { ...result, extra? (other columns to save) } or { skipSave: true }. It must have no effects outside p.
async function mutate(uid, fn) {
  for (let i = 0; i < cfg.saveRetries; i++) {
    const row = await getOrCreate(uid), p = hydrate(row), seen = new Set(p.log.map(e => e.id));
    const out = (await fn(p, row)) || {};
    if (out.skipSave) return Object.assign({}, out, { p, row });
    const saved = await store.savePlayer(row, dehydrate(p), out.extra);
    if (!saved) continue;
    const fresh = p.log.filter(e => !seen.has(e.id));
    await store.addTransactions(fresh.map(e => ({ user_id: uid, kind: e.kind, amount: e.amount, reason: e.reason, run_id: e.runId || null, balance: e.balance, created_at: new Date(e.ts).toISOString() })));
    return Object.assign({}, out, { p, row: saved });
  }
  throw fail(409, 'busy', 'Your account was changed at the same time. Try again.');
}

function usageOf(row, used, now) {
  const sub = hasAccess(row, now);
  return { subscriber: sub, used: sub ? null : used, limit: sub ? null : econ.ECONOMY_CONFIG.gating.freePlaysPerDay, resetsAt: econ.nextUtcMidnight(now), source: 'server' };
}
function accountOf(row, now) {
  const pastDue = row.subscription_status === 'past_due', end = pastDue ? graceEnd(row) : null;
  return { subscriber: hasAccess(row, now), status: row.subscription_status || null, cancelAtPeriodEnd: !!row.cancel_at_period_end,
    periodEnd: row.current_period_end || null, merged: !!row.merged_at, hasCustomer: !!row.stripe_customer_id, username: row.username || null,
    proGrant: !!row.pro_granted_at, pastDue, graceEndsAt: end != null ? new Date(end).toISOString() : null,
    pendingDeletion: row.pending_deletion === true, deletionDate: row.pending_deletion === true ? row.deletion_date || null : null };
}

module.exports = { getOrCreate, hydrate, dehydrate, mutate, usageOf, accountOf, hasAccess };
