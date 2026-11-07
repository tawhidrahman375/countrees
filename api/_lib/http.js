'use strict';
// The one wrapper every /api function goes through: CORS locked to the site origin, method check, rate limit, body size, sign-in check, error mapping.
const cfg = require('./config');
const env = require('./env');
const ratelimit = require('./ratelimit');
const store = require('./store');

function send(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}
function fail(status, code, message, extra) {
  const e = new Error(message); e.status = status; e.code = code; if (extra) e.data = extra; return e;
}

function clientIp(req) {
  const xf = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return xf || (req.socket && req.socket.remoteAddress) || 'unknown';
}

// the site's own origin is allowed, nothing else. Requests without an Origin header (server to server, such as Stripe) pass this check.
function checkOrigin(req, res) {
  const origin = req.headers.origin;
  if (!origin) return true;
  let allowed = [];
  try { allowed = env.siteOrigins(); } catch (e) { return false; }
  if (allowed.indexOf(origin) < 0) return false;
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
  res.setHeader('Access-Control-Max-Age', '600');
  return true;
}

async function requireUser(req) {
  const m = /^Bearer ([A-Za-z0-9._~+\/-]{20,4096}=*)$/.exec(String(req.headers.authorization || ''));
  if (!m) throw fail(401, 'signed_out', 'Sign in to do that.');
  const user = await store.userFromToken(m[1]);
  if (!user) throw fail(401, 'signed_out', 'Your sign-in has expired. Sign in again.');
  return user;
}

function jsonBody(req) {
  if (req.method === 'GET') return {};
  const type = String(req.headers['content-type'] || '');
  if (!/^application\/json/i.test(type)) throw fail(415, 'bad_request', 'Send JSON.');
  const b = req.body;
  if (b == null || typeof b !== 'object' || Array.isArray(b)) throw fail(400, 'bad_request', 'The request body must be a JSON object.');
  if (Buffer.byteLength(JSON.stringify(b)) > cfg.maxBodyBytes) throw fail(413, 'too_large', 'That request is too large.');
  return b;
}

// spec: { route, methods, auth, raw, run({ req, user, body, query, now }) -> { status?, body } }
async function serve(req, res, spec) {
  try {
    const originOk = checkOrigin(req, res);
    if (req.method === 'OPTIONS') { res.statusCode = originOk ? 204 : 403; return res.end(); }
    if (!originOk) throw fail(403, 'origin', 'This request did not come from the site.');
    if (spec.methods.indexOf(req.method) < 0) { res.setHeader('Allow', spec.methods.join(', ')); throw fail(405, 'method', 'Method not allowed.'); }

    const ipHit = ratelimit.limit(spec.route, 'ip:' + clientIp(req), null, cfg.rateIpMultiplier);
    if (!ipHit.ok) { res.setHeader('Retry-After', String(ipHit.retryAfter)); throw fail(429, 'rate_limited', 'Too many requests. Wait a moment and try again.'); }

    let user = null;
    // auth: true needs a signed-in player. auth: 'optional' accepts a guest (no Authorization header) but still rejects a bad token.
    if (spec.auth === true || (spec.auth === 'optional' && req.headers.authorization)) {
      user = await requireUser(req);
      const hit = ratelimit.limit(spec.route, 'user:' + user.id);
      if (!hit.ok) { res.setHeader('Retry-After', String(hit.retryAfter)); throw fail(429, 'rate_limited', 'Too many requests. Wait a moment and try again.'); }
    }
    const body = spec.raw ? null : jsonBody(req);
    const out = await spec.run({ req, res, user, body, query: req.query || {}, now: Date.now() });
    send(res, (out && out.status) || 200, (out && out.body) || {});
  } catch (e) {
    if (e && e.status && !e.internal) return send(res, e.status, Object.assign({ error: e.code || 'bad_request', message: e.message }, e.data || {}));
    console.error('[api] ' + (spec.route || '') + ':', e && e.stack || e);              // detail stays in the server log
    send(res, 500, { error: 'server_error', message: 'Something went wrong on our side. Try again in a moment.' });
  }
}

// one function file serving several actions: api/player/[action].js and api/leaderboard/[action].js
function actions(prefix, table) {
  return (req, res) => {
    const name = String((req.query && req.query.action) || '');
    const a = Object.prototype.hasOwnProperty.call(table, name) ? table[name] : null;
    if (!a) return send(res, 404, { error: 'not_found', message: 'No such endpoint.' });
    return serve(req, res, Object.assign({ route: prefix + '/' + name, auth: true }, a));
  };
}

module.exports = { serve, actions, fail, send, requireUser, clientIp };
