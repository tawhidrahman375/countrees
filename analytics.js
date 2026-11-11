/*
 * Analytics: PostHog in the browser (window.Analytics). Off until the player presses Accept on the consent banner.
 *
 * The library itself is a pinned, SRI-checked <script> in the <head> of index.html. Loading it sends nothing. This file calls posthog.init() only once
 * Consent.given() is true, and opts out and forgets the visitor again if the choice changes to rejected. No autocapture, no page views, no session
 * recording, no surveys, no feature flag requests: only the events below, sent by name.
 *
 *   Analytics.track(event, props)   send one event. Does nothing without consent. Waits until a signed-in player is identified, so it lands on the right person.
 *   Analytics.enabled()             true when consent is given and PostHog is set up (checkout.js sends this to the server for the subscription events)
 *
 * Signed-in players are identified by their Supabase user id and nothing else: never the email address. A guest has an anonymous id held in this browser.
 * The same user id is the distinct id of the server-side events (api/_lib/analytics.js).
 */
(function () {
  'use strict';

  var CFG = (window.SITE_CONFIG && window.SITE_CONFIG.analytics && window.SITE_CONFIG.analytics.posthog) || {};
  var configured = /^phc_\w+$/.test(String(CFG.key || '')) && /^https:\/\/[^\s]+$/.test(String(CFG.host || ''));
  var started = false, gate = null;

  // Auth callbacks and checkout returns put secrets in the URL (#access_token=..., ?code=..., ?cs=cs_...). PostHog adds the URL, referrer and
  // pathname to every event, so before_send redacts them in every string property before anything leaves the browser. If redaction ever
  // throws, the event is dropped: failing closed beats leaking a token.
  var SECRET_PARAM = /([?&#;])(access_token|refresh_token|provider_token|provider_refresh_token|id_token|token_hash|token|code|cs|state|error_description|sb)=[^&#\s]*/gi;
  var JWT = /eyJ[\w-]+(?:\.[\w-]*)*/g;
  function redactString(s) { return s.replace(SECRET_PARAM, '$1$2=[redacted]').replace(JWT, '[redacted]'); }
  function redactValue(v, depth) {
    if (typeof v === 'string') return redactString(v);
    if (!v || typeof v !== 'object' || depth > 4) return v;
    if (Array.isArray(v)) return v.map(function (x) { return redactValue(x, depth + 1); });
    var out = {};
    Object.keys(v).forEach(function (k) { out[k] = redactValue(v[k], depth + 1); });
    return out;
  }
  function sanitize(cr) {
    try {
      if (!cr) return cr;
      ['properties', '$set', '$set_once'].forEach(function (k) { if (cr[k]) cr[k] = redactValue(cr[k], 0); });
      return cr;
    } catch (e) { return null; }
  }

  function lib() { return window.posthog && typeof window.posthog.init === 'function' ? window.posthog : null; }
  function allowed() { return configured && !!window.Consent && Consent.given(); }

  // tie the browser to the signed-in player. posthog.reset() on sign-out hands the next person a fresh anonymous id.
  function identify() {
    var ph = lib(), uid = window.Auth && Auth.userId();
    if (ph && allowed() && uid && ph.get_distinct_id() !== uid) ph.identify(uid);
  }

  function start() {
    if (!allowed()) return;
    var ph = lib();
    if (!ph) return;                                   // the pinned library did not load (offline, blocked): analytics stays off
    if (!started) {
      started = true;
      ph.init(CFG.key, {
        api_host: CFG.host,
        persistence: 'localStorage',
        person_profiles: 'identified_only',
        autocapture: false, capture_pageview: false, capture_pageleave: false, capture_dead_clicks: false, capture_heatmaps: false,
        disable_session_recording: true, disable_surveys: true, advanced_disable_flags: true,
        disable_external_dependency_loading: true,
        before_send: sanitize
      });
    } else if (ph.has_opted_out_capturing()) ph.opt_in_capturing();
    gate = Promise.resolve(window.Auth && Auth.ready).then(identify, identify);
  }

  function stop() {
    gate = null;
    var ph = lib();
    if (ph && started) { ph.reset(); ph.opt_out_capturing(); }
  }

  var Analytics = {
    enabled: function () { return allowed() && !!gate; },
    track: function (event, props) {
      if (!allowed() || !gate) return;
      gate.then(function () {
        var ph = lib();
        if (ph && allowed()) ph.capture(event, props || {});
      });
    }
  };
  window.Analytics = Analytics;

  if (window.Consent) Consent.onChange(function (choice) { if (choice === 'accepted') start(); else stop(); });
  if (window.Auth) Auth.onChange(function (ev) {
    var ph = lib();
    if (ev === 'SIGNED_IN') { if (gate) gate = gate.then(identify); }
    else if (ev === 'SIGNED_OUT' && ph && started && allowed()) ph.reset();
  });
  // a returning player who already accepted: start once the deferred library script has run
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
