/*
 * Analytics: PostHog in the browser (window.Analytics). Off until the player presses Accept on the consent banner.
 *
 * The library itself is a pinned, SRI-checked <script> in the <head> of index.html. Loading it sends nothing. This file calls posthog.init() only once
 * Consent.given() is true, and opts out and forgets the visitor again if the choice changes to rejected. No autocapture, no page views, no session
 * recording, no surveys, no feature flag requests: only the events below, sent by name. PostHog's own pageview is off because there is no router;
 * Analytics.pageview() sends '$pageview' with a page_type when game.js swaps between the home list and a game.
 *
 *   Analytics.pageview(pageType)    '$pageview' with { page_type: 'landing' | 'game' }, once per change of screen
 *
 *   Analytics.track(event, props)   send one event. Does nothing without consent. Waits until a signed-in player is identified, so it lands on the right person.
 *   Analytics.enabled()             true when consent is given and PostHog is set up (checkout.js sends this to the server for the subscription events)
 *
 * Own devices: run once in the browser console on each device, then Accept the banner (the tag only applies with consent):
 *     localStorage.setItem('countrees_internal', '1')        to undo: localStorage.removeItem('countrees_internal')
 * That sets the PostHog person property internal = true. Filter on it, or put "internal = true" in the test exclusion cohort (204044).
 *
 * Signed-in players are identified by their Supabase user id and nothing else: never the email address. A guest has an anonymous id held in this browser.
 * The same user id is the distinct id of the server-side events (api/_lib/analytics.js).
 */
(function () {
  'use strict';

  var CFG = (window.SITE_CONFIG && window.SITE_CONFIG.analytics && window.SITE_CONFIG.analytics.posthog) || {};
  var configured = /^phc_\w+$/.test(String(CFG.key || '')) && /^https:\/\/[^\s]+$/.test(String(CFG.host || ''));
  var started = false, gate = null, page = null, lastPage = null;

  // countrees.org/go (vercel.json) redirects to /?src=tiktok, for the TikTok bio link. The visit is remembered here and sent as 'tiktok_redirect' once
  // the player has accepted analytics: nothing can be sent before that, so a visitor who never accepts is not counted. The referrer survives the redirect.
  var tiktok = null;
  try { if (new URLSearchParams(location.search).get('src') === 'tiktok') tiktok = { timestamp: new Date().toISOString(), referrer: document.referrer || null }; } catch (e) { /* no URL support */ }

  // The play button on a /geo/ country page links to /?src=seo&country=<slug>. Held in memory and added to game_started (game.js), so nothing is stored before consent.
  var referral = null;
  try {
    var qs = new URLSearchParams(location.search);
    if (qs.get('src') === 'seo') {
      referral = { referral_source: 'seo' };
      if (/^[a-z0-9-]+$/.test(qs.get('country') || '')) referral.referral_country = qs.get('country');
    }
  } catch (e) { /* no URL support */ }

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
    tagInternal();
  }

  // Own devices: localStorage countrees_internal = '1' (set once from the console, see the header) tags the person { internal: true } so PostHog filters
  // and the test exclusion cohort can leave this traffic out. Runs after consent like everything else here; re-applied after sign-in changes the id.
  function tagInternal() {
    var ph = lib(), flag = null;
    try { flag = localStorage.getItem('countrees_internal'); } catch (e) { /* storage blocked */ }
    if (ph && allowed() && flag === '1') ph.identify(ph.get_distinct_id(), { internal: true });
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
    if (page) { var p = page; page = null; Analytics.pageview(p); }       // the screen shown before the player accepted
    if (tiktok) {
      var t = tiktok; tiktok = null;
      Analytics.track('tiktok_redirect', t);
      try { var q = new URLSearchParams(location.search); q.delete('src'); history.replaceState(null, '', location.pathname + (q.toString() ? '?' + q : '') + location.hash); } catch (e) { /* leave the URL */ }
    }
  }

  function stop() {
    gate = null; page = null; lastPage = null;
    var ph = lib();
    if (ph && started) { ph.reset(); ph.opt_out_capturing(); }
  }

  var Analytics = {
    referral: function () { return referral; },
    enabled: function () { return allowed() && !!gate; },
    track: function (event, props) {
      if (!allowed() || !gate) return;
      gate.then(function () {
        var ph = lib();
        if (ph && allowed()) ph.capture(event, props || {});
      });
    },
    // The site is one page that swaps screens, so there is no router event to hook: game.js calls this when the screen changes.
    // pageType is 'landing' (the home list) or 'game'. A repeat of the current type is ignored. Before consent it is remembered and sent on Accept.
    pageview: function (pageType) {
      if (!allowed() || !gate) { page = pageType; return; }
      if (pageType === lastPage) return;
      lastPage = pageType;
      Analytics.track('$pageview', { page_type: pageType });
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
