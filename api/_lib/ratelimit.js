'use strict';
// A fixed-window counter per route and caller, kept in memory.
// On Vercel every serverless instance has its own memory, so a determined caller spread across instances is not stopped here.
// It does stop a loop in a browser and a careless script. For a hard limit, back this with Vercel KV or Upstash Redis and keep the same signature.
const cfg = require('./config');

const hits = new Map();   // key -> { start, n }

function limit(route, who, now, mult) {
  const rule = cfg.rate[route] || cfg.rate.default, key = route + '|' + who, t = now == null ? Date.now() : now;
  let h = hits.get(key);
  if (!h || t - h.start >= rule.windowSec * 1000) { h = { start: t, n: 0 }; hits.set(key, h); }
  h.n += 1;
  if (hits.size > cfg.rateMaxKeys) { for (const k of hits.keys()) { hits.delete(k); if (hits.size <= cfg.rateMaxKeys * 0.9) break; } }
  return { ok: h.n <= rule.max * (mult || 1), retryAfter: Math.max(1, Math.ceil((h.start + rule.windowSec * 1000 - t) / 1000)) };
}
function reset() { hits.clear(); }

module.exports = { limit, reset };
