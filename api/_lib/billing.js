'use strict';
// Stripe: the client, the checkout wording, and turning a Stripe subscription into the players row.
// Subscriber status is written by applySubscription() and nowhere else. It is only ever called from the signed webhook.
const env = require('./env');
const cfg = require('./config');
const store = require('./store');
const analytics = require('./analytics');
const SITE = require('../../site-config.js');

let stripe = null, override = null;
function client() {
  if (override) return override;
  if (!stripe) { const Stripe = require('stripe'); stripe = new Stripe(env.need('STRIPE_SECRET_KEY')); }
  return stripe;
}
function use(fake) { override = fake; }              // test seam

const plans = () => SITE.subscription.plans;
function planKeys() { return Object.keys(plans()); }
function priceId(plan) { return env.need('STRIPE_PRICE_' + plan.toUpperCase()); }

function money(cents, currency) { return (cents / 100).toLocaleString('en-US', { style: 'currency', currency }); }
function planLine(plan) {
  const s = SITE.subscription, p = s.plans[plan];
  return money(p.amountCents, s.currency) + ' per ' + p.interval;
}
// whole percent saved by paying yearly instead of twelve monthly payments
function savePercent() {
  const p = plans();
  if (!p.monthly || !p.yearly) return 0;
  const full = p.monthly.amountCents * (p.yearly.months / p.monthly.months);
  return full > 0 ? Math.max(0, Math.round((1 - p.yearly.amountCents / full) * 100)) : 0;
}

// The text Stripe shows beside the required consent checkbox, and above the pay button. Built from site-config.js, so it matches the disclosure.
function consentMessage(plan, origin) {
  const o = origin || env.siteOrigin();
  return 'I agree to the [Terms](' + o + '/' + SITE.subscription.termsHref + ') and the [Refund policy](' + o + '/' + SITE.subscription.refundsHref + '). ' +
    'I understand that I will be charged ' + planLine(plan) + ' and that the subscription renews automatically until I cancel it. ' +
    'I ask for it to start now. I understand that if I live in the UK or the EU, I may lose my 14 day right to cancel for digital content that has been supplied, or have to pay for the days I use.';
}
function submitMessage(plan) {
  return 'You will be charged ' + planLine(plan) + ' until you cancel. Cancel any time from Manage billing in your profile.';
}

// Make the players row match a Stripe subscription. `sub` is the subscription fetched from Stripe just now, so events that arrive out of
// order cannot leave an old state behind. hintUserId is the Supabase user id when the event carries it (checkout).
const ENDED = ['canceled', 'incomplete_expired'];            // Stripe states that cannot come back

// the end of the paid period, in ms, or null. Newer Stripe API versions keep it on the subscription item.
function periodEndOf(sub) {
  const end = sub && sub.current_period_end != null ? sub.current_period_end : (sub && sub.items && sub.items.data && sub.items.data[0] && sub.items.data[0].current_period_end);
  return end ? end * 1000 : null;
}

async function applySubscription(sub, hintUserId) {
  const customer = typeof sub.customer === 'string' ? sub.customer : sub.customer && sub.customer.id;
  let row = hintUserId ? await store.getPlayer(hintUserId) : null;
  if (!row && sub.metadata && sub.metadata.supabase_user_id) row = await store.getPlayer(sub.metadata.supabase_user_id);
  if (!row && customer) row = await store.findPlayerByCustomer(customer);
  if (!row) return { applied: false };                       // an account that was deleted, or a customer that is not ours

  // The player asked to delete the account while the subscription was paid up. The subscription ending is the moment the data goes.
  if (row.pending_deletion) {
    if (ENDED.indexOf(sub.status) >= 0) { await store.deleteUser(row.user_id); return { applied: true, deleted: true, userId: row.user_id }; }
    if (!sub.cancel_at_period_end) {                         // renewed again from the billing page: the deletion request still stands
      await client().subscriptions.update(sub.id, { cancel_at_period_end: true });
      sub = Object.assign({}, sub, { cancel_at_period_end: true });
    }
  }

  const end = periodEndOf(sub);
  const live = cfg.billing.accessStatuses.indexOf(sub.status) >= 0 || cfg.billing.graceStatuses.indexOf(sub.status) >= 0;
  const pastDue = sub.status === 'past_due';
  // `subscriber` means the subscription is live. Whether it still gives access (past_due runs out after the grace period) is decided in players.hasAccess.
  await store.setBilling(row.user_id, {
    subscriber: live,
    subscription_status: sub.status,
    stripe_customer_id: customer || row.stripe_customer_id,
    stripe_subscription_id: sub.id,
    current_period_end: end ? new Date(end).toISOString() : null,
    cancel_at_period_end: !!sub.cancel_at_period_end,
    past_due_since: pastDue ? (row.past_due_since || new Date().toISOString()) : null     // the grace period counts from the first failed payment
  });
  return { applied: true, subscriber: live, userId: row.user_id };
}

// The plan a subscription was bought on: written into its metadata at checkout, else matched from the price id.
function planOf(sub) {
  const m = sub && sub.metadata && sub.metadata.plan;
  if (m && planKeys().indexOf(m) >= 0) return m;
  const item = sub && sub.items && sub.items.data && sub.items.data[0], pid = item && item.price && item.price.id;
  for (const k of planKeys()) { try { if (pid && priceId(k) === pid) return k; } catch (e) { /* price id not configured */ } }
  return null;
}

// subscription_created / subscription_cancelled, sent to PostHog from the webhook. Only for a player who pressed Accept on the consent banner before
// checkout (checkout.js stores that as analytics_consent in the subscription metadata), and never for an account that was just deleted.
async function trackSubscription(name, sub, out, eventId) {
  if (!out || !out.applied || out.deleted || !out.userId) return;
  if (!sub.metadata || sub.metadata.analytics_consent !== '1') return;
  await analytics.capture(name, out.userId, { plan: planOf(sub) }, eventId);
}

async function currentSubscription(id) {
  try { return await client().subscriptions.retrieve(id); }
  catch (e) { if (e && (e.code === 'resource_missing' || e.statusCode === 404)) return null; throw e; }
}

// one Stripe event. Throws if it could not be handled, so the webhook answers 500 and Stripe retries.
async function handleEvent(event) {
  const o = event.data.object;
  if (event.type === 'checkout.session.completed') {
    if (o.mode !== 'subscription' || !o.subscription) return { ignored: true };
    const subId = typeof o.subscription === 'string' ? o.subscription : o.subscription.id;
    const sub = await currentSubscription(subId);
    if (!sub) return { ignored: true };
    if (o.client_reference_id && o.customer) await store.setBilling(o.client_reference_id, { stripe_customer_id: typeof o.customer === 'string' ? o.customer : o.customer.id });
    return applySubscription(sub, o.client_reference_id || null);
  }
  if (event.type === 'customer.subscription.created') {
    const sub = (await currentSubscription(o.id)) || o;
    const out = await applySubscription(sub, null);
    await trackSubscription('subscription_created', sub, out, event.id);
    return out;
  }
  if (event.type === 'customer.subscription.updated' || event.type === 'customer.subscription.deleted') {
    const sub = (await currentSubscription(o.id)) || Object.assign({}, o, { status: 'canceled' });
    const out = await applySubscription(sub, null);
    if (event.type === 'customer.subscription.deleted') await trackSubscription('subscription_cancelled', sub, out, event.id);
    return out;
  }
  if (event.type === 'invoice.payment_failed') {
    const subId = o.subscription || (o.parent && o.parent.subscription_details && o.parent.subscription_details.subscription);
    if (!subId) return { ignored: true };
    const sub = await currentSubscription(typeof subId === 'string' ? subId : subId.id);
    return sub ? applySubscription(sub, null) : { ignored: true };
  }
  return { ignored: true };
}

module.exports = { client, use, planKeys, priceId, planLine, savePercent, consentMessage, submitMessage, applySubscription, handleEvent, money, periodEndOf, planOf, ENDED };
