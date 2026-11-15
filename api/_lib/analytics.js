'use strict';
// Server-side PostHog events. Only the Stripe webhook calls this (subscription_created, subscription_cancelled).
// capture() never throws and never waits longer than cfg.analyticsTimeoutMs: analytics must not fail a webhook, or Stripe would retry it.
// The distinct id is the Supabase user id, the same id the browser identifies with (analytics.js), so the events join the player's own.
const crypto = require('crypto');
const cfg = require('./config');
const SITE = require('../../site-config.js');

let override = null;
function use(fn) { override = fn; }                // test seam: fn({ url, body }) replaces the network call

const settings = () => (SITE.analytics && SITE.analytics.posthog) || null;

// A stable uuid for a Stripe event id, so a webhook retry sends the same event uuid and PostHog drops the duplicate.
function uuidFor(seed) {
  const h = crypto.createHash('sha1').update(String(seed)).digest();
  h[6] = (h[6] & 0x0f) | 0x50; h[8] = (h[8] & 0x3f) | 0x80;
  const x = h.toString('hex', 0, 16);
  return x.slice(0, 8) + '-' + x.slice(8, 12) + '-' + x.slice(12, 16) + '-' + x.slice(16, 20) + '-' + x.slice(20, 32);
}

async function capture(event, userId, properties, seed) {
  const s = settings();
  if (!s || !s.key || !s.host || !userId) return false;
  const body = {
    api_key: s.key, event, distinct_id: userId, timestamp: new Date().toISOString(),
    properties: Object.assign({ $lib: 'countrees-server', $geoip_disable: true }, properties)       // the server's IP is Vercel's, not the player's
  };
  if (seed) body.uuid = uuidFor(seed);
  const url = s.host.replace(/\/+$/, '') + '/i/v0/e/';
  try {
    if (override) { await override({ url, body }); return true; }
    const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(cfg.analyticsTimeoutMs) });
    return r.ok;
  } catch (e) {
    console.error('analytics: ' + event + ' not sent (' + (e && e.name || 'error') + ')');
    return false;
  }
}

// Erase the player's PostHog person and events when their account is deleted. This needs a PostHog PERSONAL API key (person:write), which is
// different from the public project key. Without POSTHOG_PERSONAL_API_KEY and POSTHOG_PROJECT_ID nothing is erased and a warning is logged.
// Never throws and never waits longer than cfg.analyticsTimeoutMs: an erasure problem must not stop the account deletion.
async function erase(userId) {
  const key = process.env.POSTHOG_PERSONAL_API_KEY, project = process.env.POSTHOG_PROJECT_ID, s = settings();
  if (!userId) return false;
  if (!key || !project || !s || !s.host) { console.error('analytics: PostHog data for a deleted account was NOT erased (POSTHOG_PERSONAL_API_KEY / POSTHOG_PROJECT_ID not set)'); return false; }
  const api = (process.env.POSTHOG_API_HOST || s.host.replace(/\/+$/, '').replace(/\.i\.posthog\.com$/, '.posthog.com'));       // the ingestion host has an ".i." the API host does not
  const url = api + '/api/projects/' + encodeURIComponent(project) + '/persons/bulk_delete/';
  const body = { distinct_ids: [userId], delete_events: true };
  try {
    if (override) { await override({ url, body, erase: true }); return true; }
    const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key }, body: JSON.stringify(body), signal: AbortSignal.timeout(cfg.analyticsTimeoutMs) });
    if (!r.ok) console.error('analytics: PostHog erase answered ' + r.status);
    return r.ok;
  } catch (e) {
    console.error('analytics: PostHog erase failed (' + (e && e.name || 'error') + ')');
    return false;
  }
}

module.exports = { capture, erase, use, uuidFor };
