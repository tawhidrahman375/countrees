'use strict';
// POST /api/checkout { plan } -> { url }: a Stripe Checkout Session in subscription mode for the signed-in player.
// Checkout requires an explicit consent checkbox (price, automatic renewal, cooling-off) before it takes payment. Subscriber status is NOT set here:
// only the signed webhook sets it.
const { serve, fail } = require('./_lib/http');
const billing = require('./_lib/billing');
const players = require('./_lib/players');
const store = require('./_lib/store');
const env = require('./_lib/env');

module.exports = (req, res) => serve(req, res, {
  route: 'checkout', methods: ['POST'], auth: true,
  async run({ req, user, body }) {
    const plan = body.plan;
    if (typeof plan !== 'string' || billing.planKeys().indexOf(plan) < 0) throw fail(400, 'bad_request', 'Pick a plan.');
    const row = await players.getOrCreate(user.id);
    if (row.pending_deletion) throw fail(409, 'pending_deletion', 'This account is scheduled for deletion, so it cannot subscribe again.');
    if (players.hasAccess(row)) throw fail(409, 'already_subscribed', 'You are already subscribed. Use Manage billing to change your plan.');

    const stripe = billing.client();
    let customer = row.stripe_customer_id;
    if (!customer) {
      const c = await stripe.customers.create({ email: user.email || undefined, metadata: { supabase_user_id: user.id } });
      customer = c.id;
      await store.setBilling(user.id, { stripe_customer_id: customer });
    }
    const origin = env.requestOrigin(req);        // the host the player is on, so the Stripe return keeps their sign-in
    // the browser says whether the player pressed Accept on the consent banner. The webhook only sends analytics events for a subscription that carries it.
    const meta = { supabase_user_id: user.id, plan };
    if (body.analytics === true) meta.analytics_consent = '1';
    const session = await stripe.checkout.sessions.create({
      mode: 'subscription',
      customer,
      client_reference_id: user.id,
      line_items: [{ price: billing.priceId(plan), quantity: 1 }],
      consent_collection: { terms_of_service: 'required' },
      custom_text: { terms_of_service_acceptance: { message: billing.consentMessage(plan, origin) }, submit: { message: billing.submitMessage(plan) } },
      subscription_data: { metadata: meta },
      allow_promotion_codes: false,
      billing_address_collection: 'auto',
      success_url: origin + '/?checkout=success',
      cancel_url: origin + '/?checkout=cancel'
    });
    return { body: { url: session.url } };
  }
});
