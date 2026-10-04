'use strict';
// Account deletion. Without a live subscription the account is deleted at once. With one, the subscription is set to cancel at the end of the
// paid period, the account is marked pending_deletion, the player keeps access, and everything is deleted when that period ends:
// by the Stripe webhook when the subscription ends (billing.applySubscription), or by the daily purge job if that was missed.
// The tables reference auth.users with ON DELETE CASCADE, so deleting the sign-in removes the player, transactions, plays, scores and run receipts.
// The Stripe customer record is kept for billing records.
const billing = require('./billing');
const store = require('./store');
const cfg = require('./config');
const { fail } = require('./http');

const missing = e => !!e && (e.code === 'resource_missing' || e.statusCode === 404);

// returns { pending: false } when the account was deleted now, or { pending: true, deleteOn: ISO date } when it is scheduled
async function request(row, now) {
  if (row.pending_deletion) return { pending: true, deleteOn: row.deletion_date };            // asked before: the date stands
  const id = row.stripe_subscription_id;
  if (!id || billing.ENDED.indexOf(row.subscription_status) >= 0) { await store.deleteUser(row.user_id); return { pending: false }; }

  let sub = null;
  try { sub = await billing.client().subscriptions.update(id, { cancel_at_period_end: true }); }
  catch (e) {
    if (!missing(e)) {
      console.error('[api] account: could not cancel the subscription:', e && e.message);
      throw fail(502, 'billing_unreachable', 'We could not cancel your subscription, so nothing was deleted. Try again, or press Manage billing first.');
    }
  }
  const end = sub ? (billing.periodEndOf(sub) || Date.parse(row.current_period_end) || null) : null;
  if (sub && !(end > now)) {                      // no paid time left (a failing payment): stop billing now, there is nothing to wait for
    try { await billing.client().subscriptions.cancel(id); }
    catch (e) {
      if (!missing(e)) {
        console.error('[api] account: could not end the subscription:', e && e.message);
        throw fail(502, 'billing_unreachable', 'We could not cancel your subscription, so nothing was deleted. Try again, or press Manage billing first.');
      }
    }
  }
  if (!sub || !(end > now)) { await store.deleteUser(row.user_id); return { pending: false }; }

  const deleteOn = new Date(end).toISOString();
  await store.setBilling(row.user_id, { pending_deletion: true, deletion_date: deleteOn, cancel_at_period_end: true });
  return { pending: true, deleteOn };
}

// delete every account whose date has passed. Returns how many were deleted. One failure does not stop the rest.
async function purgeDue(now) {
  const rows = await store.listDueDeletions(new Date(now).toISOString(), cfg.purgeBatch);
  let done = 0;
  for (const row of rows) {
    try {
      if (row.stripe_subscription_id && billing.ENDED.indexOf(row.subscription_status) < 0) {
        try { await billing.client().subscriptions.cancel(row.stripe_subscription_id); }          // make sure nothing is billed after the data is gone
        catch (e) { if (!missing(e)) throw e; }
      }
      await store.deleteUser(row.user_id);
      done++;
    } catch (e) { console.error('[api] purge: could not delete an account:', e && e.message); }
  }
  return done;
}

module.exports = { request, purgeDue };
