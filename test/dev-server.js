'use strict';
// A local stand-in for Vercel + Supabase + Stripe, for trying the signed-in game in a browser without any account:
//   node test/dev-server.js        then open http://localhost:3100
// It serves the site, runs the REAL /api handlers on an in-memory store and a fake Stripe, and swaps auth.js for test/fake-auth.js,
// so "Sign in" signs in instantly as a made-up player. Nothing here is used in production.
process.env.PORT = process.env.PORT || '3100';
const H = require('./helpers');
process.env.SITE_ORIGIN = 'http://localhost:' + process.env.PORT;

const http = require('http'), fs = require('fs'), path = require('path'), url = require('url');
const store = require('../api/_lib/store'), billing = require('../api/_lib/billing'), players = require('../api/_lib/players');
const fake = H.createFakeStore(), stripe = H.createFakeStripe();
store.use(fake); billing.use(stripe);

const root = path.join(__dirname, '..');
const handlers = {
  'player': require('../api/player/[action].js'), 'leaderboard': require('../api/leaderboard/[action].js'),
  'checkout': require('../api/checkout.js'), 'portal': require('../api/portal.js'), 'webhook': require('../api/webhook.js'), 'account': require('../api/account.js')
};
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };

function readBody(req) { return new Promise(r => { const c = []; req.on('data', d => c.push(d)); req.on('end', () => r(Buffer.concat(c))); }); }

http.createServer(async (req, res) => {
  const u = url.parse(req.url, true), p = u.pathname;
  try {
    if (p.startsWith('/__test/subscribe')) {                        // pretend Stripe finished a checkout for this player, through the real signed webhook
      const uid = u.query.uid, status = u.query.status || 'active';
      stripe._subs.set('sub_' + uid, { id: 'sub_' + uid, object: 'subscription', status, customer: 'cus_' + uid, current_period_end: Math.floor(Date.now() / 1000) + 86400 * 30, cancel_at_period_end: u.query.cancel === '1', metadata: { supabase_user_id: uid } });
      const e = H.signedEvent('checkout.session.completed', { id: 'cs_' + uid, mode: 'subscription', subscription: 'sub_' + uid, client_reference_id: uid, customer: 'cus_' + uid });
      const r = await H.call(handlers.webhook, { method: 'POST', origin: false, rawBody: e.payload, headers: { 'stripe-signature': e.header } });
      res.setHeader('Content-Type', 'application/json'); return res.end(JSON.stringify({ webhook: r.status, calls: stripe._calls.sessions.length }));
    }
    if (p.startsWith('/__test/lapse')) {                            // the subscription ended
      const uid = u.query.uid; const s = stripe._subs.get('sub_' + uid); if (s) s.status = 'canceled';
      const e = H.signedEvent('customer.subscription.deleted', { id: 'sub_' + uid, customer: 'cus_' + uid, status: 'canceled', metadata: { supabase_user_id: uid } });
      const r = await H.call(handlers.webhook, { method: 'POST', origin: false, rawBody: e.payload, headers: { 'stripe-signature': e.header } });
      res.setHeader('Content-Type', 'application/json'); return res.end(JSON.stringify({ webhook: r.status }));
    }
    if (p.startsWith('/__test/toggle-subscriber')) {                // flip the player between subscriber and free on the in-memory store. Stripe is not involved.
      const loopback = /^(::1|127\.0\.0\.1|::ffff:127\.0\.0\.1)$/.test(req.socket.remoteAddress || '');      // this machine only
      const row = loopback ? fake._players.get(u.query.uid) : null;
      res.setHeader('Content-Type', 'application/json');
      if (!row) { res.statusCode = 404; return res.end('{}'); }
      const on = !players.hasAccess(row, Date.now());
      if (on) {
        const sub = row.stripe_subscription_id || 'sub_' + u.query.uid, end = Math.floor(Date.now() / 1000) + 86400 * 30;
        stripe._subs.set(sub, { id: sub, object: 'subscription', status: 'active', customer: row.stripe_customer_id || 'cus_' + u.query.uid, current_period_end: end, cancel_at_period_end: false, metadata: { supabase_user_id: u.query.uid } });
        await fake.setBilling(row.user_id, { subscriber: true, subscription_status: 'active', stripe_customer_id: row.stripe_customer_id || 'cus_' + u.query.uid, stripe_subscription_id: sub,
          current_period_end: new Date(end * 1000).toISOString(), cancel_at_period_end: false, past_due_since: null });
      } else await fake.setBilling(row.user_id, { subscriber: false, subscription_status: 'canceled', cancel_at_period_end: false, past_due_since: null });
      return res.end(JSON.stringify({ subscriber: on }));
    }
    if (p.startsWith('/__test/state')) { res.setHeader('Content-Type', 'application/json'); return res.end(JSON.stringify({ players: [...fake._players.values()].map(x => ({ id: x.user_id, subscriber: x.subscriber, coins: x.player.coins, merged: x.merged_at })), checkout: stripe._calls.sessions.map(s => ({ price: s.line_items[0].price, tos: s.consent_collection })), receipts: fake._receipts.size, tx: fake._tx.length, lb: fake._lb.length })); }
    if (p.startsWith('/api/')) {
      const parts = p.slice(5).split('/'), name = parts[0], handler = handlers[name];
      if (!handler) { res.statusCode = 404; return res.end('{}'); }
      req.query = Object.assign({}, u.query, parts[1] ? { action: parts[1] } : {});
      if (name !== 'webhook' && req.method !== 'GET' && req.method !== 'OPTIONS') { const b = await readBody(req); try { req.body = JSON.parse(b.toString() || '{}'); } catch (e) { req.body = undefined; } }
      return handler(req, res);
    }
    let file = p === '/' ? '/index.html' : p;
    if (file === '/auth.js') file = '/test/fake-auth.js';
    if (!path.extname(file)) file += '.html';
    const full = path.join(root, file);
    if (!full.startsWith(root) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) { res.statusCode = 404; return res.end('not found'); }
    res.setHeader('Content-Type', types[path.extname(full)] || 'application/octet-stream');
    res.setHeader('Cache-Control', 'no-store');
    res.end(fs.readFileSync(full));
  } catch (e) { console.error(e); res.statusCode = 500; res.end('error'); }
}).listen(Number(process.env.PORT), () => console.log('Countrees dev server on http://localhost:' + process.env.PORT));
