'use strict';
// POST /api/webhook: Stripe events. The signature is checked on the raw body. This is the ONLY code that sets subscriber status.
// Each event is processed once (stripe_events). A failure answers 500 so Stripe retries, and the retry runs again because the row has no processed_at.
const { serve, fail } = require('./_lib/http');
const billing = require('./_lib/billing');
const store = require('./_lib/store');
const env = require('./_lib/env');
const cfg = require('./_lib/config');

function readRaw(req) {
  if (req.rawBody != null) return Promise.resolve(Buffer.isBuffer(req.rawBody) ? req.rawBody : Buffer.from(String(req.rawBody)));
  return new Promise((resolve, reject) => {
    const chunks = []; let n = 0;
    req.on('data', c => { n += c.length; if (n > cfg.webhookMaxBytes) { reject(fail(413, 'too_large', 'Too large.')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

module.exports = (req, res) => serve(req, res, {
  route: 'webhook', methods: ['POST'], auth: false, raw: true,
  async run({ req }) {
    const sig = req.headers['stripe-signature'];
    if (!sig) throw fail(400, 'bad_signature', 'Missing signature.');
    const raw = await readRaw(req);
    let event;
    try { event = billing.client().webhooks.constructEvent(raw, sig, env.need('STRIPE_WEBHOOK_SECRET')); }
    catch (e) { throw fail(400, 'bad_signature', 'The signature check failed.'); }
    const rec = await store.recordStripeEvent(event.id, event.type);
    if (rec.already) return { body: { received: true, duplicate: true } };
    const out = await billing.handleEvent(event);
    await store.markStripeEventProcessed(event.id);
    return { body: { received: true, handled: !out.ignored } };
  }
});
module.exports.config = { api: { bodyParser: false } };       // the signature covers the exact bytes, so the body must not be parsed first
