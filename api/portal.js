'use strict';
// POST /api/portal -> { url }: the Stripe Customer Portal, where a subscriber cancels or manages billing.
const { serve, fail } = require('./_lib/http');
const billing = require('./_lib/billing');
const players = require('./_lib/players');
const env = require('./_lib/env');

module.exports = (req, res) => serve(req, res, {
  route: 'portal', methods: ['POST'], auth: true,
  async run({ req, user }) {
    const row = await players.getOrCreate(user.id);
    if (!row.stripe_customer_id) throw fail(409, 'no_customer', 'There is no billing to manage yet.');
    const params = { customer: row.stripe_customer_id, return_url: env.requestOrigin(req) + '/' };
    if (env.opt('STRIPE_PORTAL_CONFIGURATION')) params.configuration = env.opt('STRIPE_PORTAL_CONFIGURATION');
    const session = await billing.client().billingPortal.sessions.create(params);
    return { body: { url: session.url } };
  }
});
