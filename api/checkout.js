'use strict';
// POST /api/checkout { plan } -> { url }: a Stripe Checkout Session in subscription mode. A signed-in player is attached to their account. A guest
// (no Authorization header) goes straight to Stripe: the webhook makes the account from the email they type there (see billing.handleEvent), and
// GET /api/checkout?session=cs_... tells the page that email afterwards so it can send the sign-in link.
// Checkout requires an explicit consent checkbox (price, automatic renewal, cooling-off) before it takes payment. Subscriber status is NOT set here:
// only the signed webhook sets it.
const { serve, fail } = require('./_lib/http');
const billing = require('./_lib/billing');
const players = require('./_lib/players');
const store = require('./_lib/store');
const env = require('./_lib/env');

function commonParams(req, plan) {
  const origin = env.requestOrigin(req);
  return { origin, params: {
    mode: 'subscription',
    line_items: [{ price: billing.priceId(plan), quantity: 1 }],
    consent_collection: { terms_of_service: 'required' },
    custom_text: { terms_of_service_acceptance: { message: billing.consentMessage(plan, origin) }, submit: { message: billing.submitMessage(plan) } },
    allow_promotion_codes: false,
    billing_address_collection: 'auto'
  } };
}

// no account yet: Stripe collects the email. Stripe makes the customer; the webhook finds or creates the account from that email once it is paid.
async function guest(req, plan, body) {
  const { origin, params } = commonParams(req, plan);
  const meta = { plan, guest: '1' };
  if (body.analytics === true) meta.analytics_consent = '1';
  const session = await billing.client().checkout.sessions.create(Object.assign(params, {
    metadata: { guest: '1' },
    subscription_data: { metadata: meta },
    success_url: origin + '/?checkout=success&cs={CHECKOUT_SESSION_ID}',
    cancel_url: origin + '/?checkout=cancel'
  }));
  return { body: { url: session.url } };
}

// GET ?session=cs_...: after a guest checkout, the email they paid with and whether the subscription has switched on. The id is only in their own
// return URL, and only sessions this endpoint made (metadata.guest) answer.
async function status(id) {
  if (typeof id !== 'string' || !/^cs_[A-Za-z0-9_]{8,250}$/.test(id)) throw fail(400, 'bad_request', 'That checkout link is not valid.');
  let s;
  try { s = await billing.client().checkout.sessions.retrieve(id); }
  catch (e) { if (e && e.code === 'resource_missing') throw fail(404, 'not_found', 'That checkout was not found.'); throw e; }
  if (!s || !s.metadata || s.metadata.guest !== '1') throw fail(404, 'not_found', 'That checkout was not found.');
  if (s.status !== 'complete') return { body: { complete: false, ready: false, email: null } };
  const customer = typeof s.customer === 'string' ? s.customer : s.customer && s.customer.id;
  const row = customer ? await store.findPlayerByCustomer(customer) : null;
  const email = (s.customer_details && s.customer_details.email) || s.customer_email || null;
  return { body: { complete: true, ready: players.hasAccess(row), email } };
}

module.exports = (req, res) => serve(req, res, {
  route: 'checkout', methods: ['POST', 'GET'], auth: 'optional',
  async run({ req, user, body, query }) {
    if (req.method === 'GET') return status(query.session);
    const plan = body.plan;
    if (typeof plan !== 'string' || billing.planKeys().indexOf(plan) < 0) throw fail(400, 'bad_request', 'Pick a plan.');
    if (!user) return guest(req, plan, body);
    const row = await players.getOrCreate(user.id);
    if (row.pending_deletion) throw fail(409, 'pending_deletion', 'This account is scheduled for deletion, so it cannot subscribe again.');
    if (players.hasAccess(row)) throw fail(409, 'already_subscribed', 'You are already subscribed. Use Manage billing to change your plan.');

    const stripe = billing.client();
    const newCustomer = async () => {
      const c = await stripe.customers.create({ email: user.email || undefined, metadata: { supabase_user_id: user.id } });
      await store.setBilling(user.id, { stripe_customer_id: c.id });
      return c.id;
    };
    let customer = row.stripe_customer_id || await newCustomer();
    const origin = env.requestOrigin(req);        // the host the player is on, so the Stripe return keeps their sign-in
    // the browser says whether the player pressed Accept on the consent banner. The webhook only sends analytics events for a subscription that carries it.
    const meta = { supabase_user_id: user.id, plan };
    if (body.analytics === true) meta.analytics_consent = '1';
    const params = {
      mode: 'subscription',
      client_reference_id: user.id,
      line_items: [{ price: billing.priceId(plan), quantity: 1 }],
      consent_collection: { terms_of_service: 'required' },
      custom_text: { terms_of_service_acceptance: { message: billing.consentMessage(plan, origin) }, submit: { message: billing.submitMessage(plan) } },
      subscription_data: { metadata: meta },
      allow_promotion_codes: false,
      billing_address_collection: 'auto',
      success_url: origin + '/?checkout=success',
      cancel_url: origin + '/?checkout=cancel'
    };
    let session;
    try { session = await stripe.checkout.sessions.create(Object.assign({ customer }, params)); }
    catch (e) {
      // the saved customer belongs to another Stripe mode or account (for example one made with a test key before the live key was set): make a new one
      if (!(e && e.code === 'resource_missing' && e.param === 'customer')) throw e;
      customer = await newCustomer();
      session = await stripe.checkout.sessions.create(Object.assign({ customer }, params));
    }
    return { body: { url: session.url } };
  }
});
