'use strict';
// One-off: create the subscription product and its prices in Stripe if they are missing, then print the price ids for .env.
//   STRIPE_SECRET_KEY=sk_test_... node scripts/create-stripe-prices.js
// Plans and amounts come from site-config.js, so the checkout, the disclosure and these prices cannot drift apart.
// Safe to run again: each price has a lookup key, and an existing price is reused, never duplicated.
const SITE = require('../site-config.js');

async function main() {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) { console.error('Set STRIPE_SECRET_KEY first (a test key starts with sk_test_).'); process.exit(1); }
  if (!/^sk_test_/.test(key)) console.warn('Warning: this is not a test key. Prices will be created in live mode.');
  const Stripe = require('stripe');
  const stripe = new Stripe(key);
  const sub = SITE.subscription, cur = sub.currency.toLowerCase();

  const lookup = plan => 'countrees_' + plan + '_' + cur;
  const have = await stripe.prices.list({ lookup_keys: Object.keys(sub.plans).map(lookup), limit: 20, expand: ['data.product'] });
  let productId = (have.data[0] && (have.data[0].product.id || have.data[0].product)) || null;
  if (!productId) {
    const found = await stripe.products.search({ query: "metadata['app']:'countrees' AND active:'true'", limit: 1 });
    productId = found.data[0] ? found.data[0].id : (await stripe.products.create({ name: sub.name, metadata: { app: 'countrees' } })).id;
  }

  const lines = [];
  for (const plan of Object.keys(sub.plans)) {
    const p = sub.plans[plan];
    let price = have.data.find(x => x.lookup_key === lookup(plan));
    if (price && (price.unit_amount !== p.amountCents || price.recurring.interval !== p.interval)) {
      console.warn('The existing ' + plan + ' price differs from site-config.js (' + price.unit_amount + ' per ' + price.recurring.interval + '). Stripe prices cannot be edited: archive it and run again.');
    }
    if (!price) {
      price = await stripe.prices.create({ product: productId, currency: cur, unit_amount: p.amountCents, recurring: { interval: p.interval }, lookup_key: lookup(plan), nickname: p.label, metadata: { app: 'countrees', plan } });
      console.log('Created ' + plan + ': ' + price.id);
    } else console.log('Found ' + plan + ': ' + price.id);
    lines.push('STRIPE_PRICE_' + plan.toUpperCase() + '=' + price.id);
  }
  console.log('\nAdd these to .env and the Vercel environment variables:\n' + lines.join('\n'));
}
main().catch(e => { console.error(e.message || e); process.exit(1); });
