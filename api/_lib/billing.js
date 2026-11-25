'use strict';
// Stripe: the client, the checkout wording, and turning a Stripe subscription into the players row.
// Subscriber status is written by applySubscription() and nowhere else. It is only ever called from the signed webhook.
const env = require('./env');
const cfg = require('./config');
const store = require('./store');
const analytics = require('./analytics');
const players = require('./players');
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
// the yearly price id was set in production as STRIPE_PRICE_ANNUAL, so that name is accepted too
function priceId(plan) {
  const k = 'STRIPE_PRICE_' + plan.toUpperCase();
  if (plan === 'yearly' && !process.env[k] && process.env.STRIPE_PRICE_ANNUAL) return process.env.STRIPE_PRICE_ANNUAL;
  return env.need(k);
}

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
  const plan = planOf(sub), props = { plan };
  if (name === 'subscription_created') { const usd = planUsd(plan); if (usd != null) props.amount_usd = usd; }      // the listed price, from the plan config
  await analytics.capture(name, out.userId, props, name === 'subscription_created' ? 'subscription_created:' + sub.id : eventId);   // one per subscription, whichever Stripe event gets here first
}

// The list price of a plan in US dollars, from the plan config, or null when the plan or the currency is not known.
function planUsd(plan) {
  const p = plans()[plan];
  return p && typeof p.amountCents === 'number' && String(SITE.subscription.currency).toUpperCase() === 'USD' ? p.amountCents / 100 : null;
}

// payment_confirmed: sent from checkout.session.completed, same consent rule as the subscription events. amount_usd is what Stripe actually charged
// (amount_total, after any discount) and is left out when the session was not paid in USD.
async function trackPayment(session, sub, out, eventId) {
  if (!out || !out.applied || out.deleted || !out.userId) return;
  if (!sub.metadata || sub.metadata.analytics_consent !== '1') return;
  const props = { plan: planOf(sub), subscription_id: sub.id, currency: session.currency || null };
  if (typeof session.amount_total === 'number') props.amount = session.amount_total / 100;
  const email = (session.customer_details && session.customer_details.email) || session.customer_email;
  if (email) props.customer_email = email;
  if (String(session.currency || '').toLowerCase() === 'usd' && typeof session.amount_total === 'number') props.amount_usd = session.amount_total / 100;
  await analytics.capture('payment_confirmed', out.userId, props, 'payment_confirmed:' + sub.id);   // one per subscription, even if Stripe replays the event under a new id
}

// payment_failed: sent from invoice.payment_failed, same consent rule. Every retry is a new Stripe event, so the seed is the event id.
async function trackPaymentFailed(invoice, sub, out, eventId) {
  if (!out || !out.applied || out.deleted || !out.userId) return;
  if (!sub.metadata || sub.metadata.analytics_consent !== '1') return;
  const props = { subscription_id: sub.id, attempt_count: typeof invoice.attempt_count === 'number' ? invoice.attempt_count : null };
  if (invoice.customer_email) props.customer_email = invoice.customer_email;
  await analytics.capture('payment_failed', out.userId, props, eventId);
}

async function currentSubscription(id) {
  try { return await client().subscriptions.retrieve(id); }
  catch (e) { if (e && (e.code === 'resource_missing' || e.statusCode === 404)) return null; throw e; }
}

// Guest checkout: find or create the account for the email the payer gave Stripe, make sure it has a player row, and tie the Stripe customer and
// subscription to it. Stripe has not verified the email, but nothing is exposed by this: the account only receives a subscription somebody paid for,
// and signing in to it still needs that mailbox (email link) or the matching Google account.
async function accountForGuest(session, sub, customerId) {
  const email = String((session.customer_details && session.customer_details.email) || session.customer_email || '').trim().toLowerCase();
  if (!email) { console.error('[billing] guest checkout ' + session.id + ' has no email, so no account was made'); return null; }
  const userId = await store.ensureUserByEmail(email);
  const row = await players.getOrCreate(userId);
  if (row.stripe_subscription_id && row.stripe_subscription_id !== sub.id && row.subscriber === true) console.error('[billing] ' + userId + ' paid again while already subscribed (' + row.stripe_subscription_id + ' and ' + sub.id + '): check Stripe');
  if (customerId) await store.setBilling(userId, { stripe_customer_id: customerId });
  // later subscription events find the account from the metadata. If this fails the customer id on the row still finds it.
  try {
    await client().subscriptions.update(sub.id, { metadata: Object.assign({}, sub.metadata || {}, { supabase_user_id: userId }) });
    if (customerId) await client().customers.update(customerId, { metadata: { supabase_user_id: userId } });
  } catch (e) { console.error('[billing] could not tag the guest subscription with its account:', e && e.message); }
  return userId;
}

// one Stripe event. Throws if it could not be handled, so the webhook answers 500 and Stripe retries.
async function handleEvent(event) {
  const o = event.data.object;
  if (event.type === 'checkout.session.completed') {
    if (o.mode !== 'subscription' || !o.subscription) return { ignored: true };
    const subId = typeof o.subscription === 'string' ? o.subscription : o.subscription.id;
    const sub = await currentSubscription(subId);
    if (!sub) return { ignored: true };
    const customerId = typeof o.customer === 'string' ? o.customer : o.customer && o.customer.id;
    let userId = o.client_reference_id || null;
    if (!userId) {                                           // a guest checkout: the account comes from the email Stripe collected
      userId = await accountForGuest(o, sub, customerId);
      if (!userId) return { ignored: true };
    } else if (customerId) await store.setBilling(userId, { stripe_customer_id: customerId });
    const out = await applySubscription(sub, userId);
    await trackPayment(o, sub, out, event.id);
    await trackSubscription('subscription_created', sub, out, event.id);      // also here, so it does not depend on the endpoint listening for customer.subscription.created; PostHog drops the repeat by uuid
    return out;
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
    if (!sub) return { ignored: true };
    const out = await applySubscription(sub, null);
    await trackPaymentFailed(o, sub, out, event.id);
    return out;
  }
  return { ignored: true };
}

module.exports = { client, use, planKeys, priceId, planLine, savePercent, consentMessage, submitMessage, applySubscription, handleEvent, money, periodEndOf, planOf, ENDED };
