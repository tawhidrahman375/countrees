/*
 * Auth: Supabase Auth in the browser (window.Auth). Google sign-in, and an email link (no password to set, store or reset).
 *
 * The Supabase library is loaded from the jsDelivr CDN, pinned to one exact version and checked against an SRI hash (a changed file will not run),
 * and only when it is needed: when you press Sign in, when a session is already
 * stored on this device, or when the page was opened from a sign-in link. A guest who never signs in makes no request to Supabase
 * and stores nothing for it. The only thing the browser holds is the session token, in localStorage under "sb-...-auth-token".
 * The browser never reads a table. It sends the token to /api, and the server checks it.
 *
 *   Auth.configured()        true once SITE_CONFIG.supabase has a real URL and anon key
 *   Auth.ready               Promise, resolves once it is known whether someone is signed in. The game waits for it before loading the player.
 *   Auth.signedIn(), userId(), email()
 *   Auth.token()             Promise of the current access token (refreshed when needed), or null
 *   Auth.signInGoogle(), Auth.signInEmail(email), Auth.signOut()
 *   Auth.onChange(fn)        fn(event, { id, email } | null), for SIGNED_IN and SIGNED_OUT
 */
(function () {
  'use strict';

  var CFG = (window.SITE_CONFIG && window.SITE_CONFIG.supabase) || {};
  // Pinned. To upgrade: change the version, recompute the hash (sha256, base64) of that exact file, and update the script-src entry in the CSP
  // (the meta tag in index.html and vercel.json) to the same URL.
  var LIB_URL = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.117.2/dist/umd/supabase.js';
  var LIB_SRI = 'sha256-WdOUh8NYmEO0EDItij1WLOAiq6HlzLFomO8/sqDaLs0=';
  var configured = /^https:\/\/[^\s]+$|^http:\/\/localhost/.test(String(CFG.url || '')) && !!CFG.anonKey && !/^\[TODO/.test(String(CFG.anonKey));
  var client = null, session = null, loading = null, subs = [];

  function hasStoredSession() {
    try { for (var i = 0; i < localStorage.length; i++) if (/^sb-.*-auth-token$/.test(localStorage.key(i))) return true; } catch (e) { /* storage blocked */ }
    return false;
  }
  function openedFromLink() { return /[?&]code=|access_token=|[?&]error_description=/.test(location.search + location.hash); }
  // Once the library has consumed a sign-in link, take the tokens, code and error out of the address bar (supabase-js leaves the hash behind).
  // Other query parameters stay. Runs on success and failure, so a bad link does not leave its values in the URL either.
  function cleanUrl() {
    try {
      var u = new URL(location.href), dirty = /access_token=|refresh_token=|provider_token=|[?&#]error|eyJ/.test(location.hash);
      ['code', 'error', 'error_code', 'error_description'].forEach(function (k) { if (u.searchParams.has(k)) { u.searchParams.delete(k); dirty = true; } });
      if (location.hash && (dirty || /[=&]sb=|^#sb=?$/.test(location.hash))) u.hash = '';
      if (dirty) history.replaceState(null, '', u.pathname + u.search + u.hash);
    } catch (e) { /* history blocked: before_send in analytics.js still redacts */ }
  }
  function userOf(s) { return s && s.user ? { id: s.user.id, email: s.user.email || '' } : null; }
  function fire(event) { var u = userOf(session); subs.forEach(function (fn) { try { fn(event, u); } catch (e) { console.error(e); } }); }
  function notConfigured() { var e = new Error('Accounts are not set up yet.'); e.code = 'not_configured'; return e; }

  function loadLib() {
    if (window.supabase && window.supabase.createClient) return Promise.resolve();
    return new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = LIB_URL; s.integrity = LIB_SRI; s.crossOrigin = 'anonymous'; s.onload = function () { resolve(); };
      s.onerror = function () { reject(new Error("Couldn't load sign-in. Check your connection and try again.")); };
      document.head.appendChild(s);
    });
  }
  function ensure() {
    if (!configured) return Promise.reject(notConfigured());
    if (client) return Promise.resolve(client);
    if (!loading) {
      loading = loadLib().then(function () {
        client = window.supabase.createClient(CFG.url, CFG.anonKey, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } });
        client.auth.onAuthStateChange(function (event, s) {
          var was = userOf(session); session = s;
          if (event === 'SIGNED_OUT') fire('SIGNED_OUT');
          else if (event === 'SIGNED_IN' && !was) fire('SIGNED_IN');
        });
        return client.auth.getSession().then(function (r) { session = r.data.session; cleanUrl(); return client; });
      }).catch(function (e) { loading = null; cleanUrl(); throw e; });
    }
    return loading;
  }

  var Auth = {
    configured: function () { return configured; },
    signedIn: function () { return !!session; },
    userId: function () { return session && session.user ? session.user.id : null; },
    email: function () { return session && session.user ? session.user.email || '' : ''; },
    onChange: function (fn) { if (typeof fn === 'function') subs.push(fn); },
    token: function () {
      if (!client) return Promise.resolve(session ? session.access_token : null);
      return client.auth.getSession().then(function (r) { session = r.data.session; return session ? session.access_token : null; });
    },
    // a call to our own /api with the access token. Resolves the JSON body, or rejects with an Error that has .code, .status and .data.
    // A network failure rejects with code 'offline'.
    api: function (method, path, body, opts) {
      var base = (window.SITE_CONFIG && window.SITE_CONFIG.apiBase) || '/api';
      return Auth.token().then(function (tok) {
        if (!tok && !(opts && opts.guest)) { var e = new Error('You are signed out.'); e.code = 'signed_out'; throw e; }
        // opts.guest: the endpoint also answers someone who is not signed in (guest checkout), so no token is sent
        var headers = { 'Content-Type': 'application/json' };
        if (tok) headers.Authorization = 'Bearer ' + tok;
        return fetch(base + '/' + path, { method: method, keepalive: !!(opts && opts.keepalive), headers: headers, body: body === undefined ? undefined : JSON.stringify(body) });
      }).then(function (r) {
        return r.json().catch(function () { return null; }).then(function (j) {
          if (!r.ok) { var e = new Error((j && j.message) || 'The server refused that request.'); e.code = (j && j.error) || 'http_' + r.status; e.status = r.status; e.data = j; throw e; }
          return j;
        });
      }, function (e) {
        if (e instanceof TypeError) { var o = new Error('You are offline.'); o.code = 'offline'; throw o; }
        throw e;
      });
    },
    signInGoogle: function () {
      return ensure().then(function (c) {
        return c.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: location.origin + location.pathname } });
      }).then(function (r) { if (r && r.error) throw r.error; });
    },
    signInEmail: function (email) {
      var addr = String(email || '').trim();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(addr)) return Promise.reject(new Error('Enter a valid email address.'));
      return ensure().then(function (c) {
        return c.auth.signInWithOtp({ email: addr, options: { emailRedirectTo: location.origin + location.pathname, shouldCreateUser: true } });
      }).then(function (r) { if (r && r.error) throw r.error; });
    },
    signOut: function () {
      if (!client) { session = null; return Promise.resolve(); }
      return client.auth.signOut().then(function () { session = null; fire('SIGNED_OUT'); });
    }
  };

  // resolve once we know who is signed in. A guest on a clean device never loads the library.
  Auth.ready = configured && (hasStoredSession() || openedFromLink())
    ? ensure().then(function () {}, function (e) { console.error(e); })
    : Promise.resolve();

  window.Auth = Auth;
})();
