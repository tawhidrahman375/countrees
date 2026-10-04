/* Test stand-in for auth.js: the same window.Auth interface, with no Supabase. "Sign in" signs in at once as a made-up player.
   Served in place of /auth.js by test/dev-server.js only.

   It also adds one dev-only button to the profile screen, "Toggle subscriber (dev only)", which flips the signed-in player between subscriber and free on
   the dev server's in-memory store. The button is created here, not in the game, so it does not exist in index.html, game.js or auth.js. Production
   never loads this file (the dev server swaps it in, and test/ is in .vercelignore), so there is no flag or environment variable to leak. */
(function () {
  'use strict';
  var KEY = 'fake-auth-session', subs = [];
  function load() { try { return JSON.parse(localStorage.getItem(KEY)); } catch (e) { return null; } }
  var session = load();
  function fire(ev) { var u = session ? { id: session.id, email: session.email } : null; subs.forEach(function (fn) { fn(ev, u); }); }
  function signIn(email) {
    var id = 'user-' + email.replace(/[^a-z0-9]/gi, '').toLowerCase().slice(0, 20);
    session = { id: id, email: email, token: 'tok-aaaaaaaaaaaaaaaaaaaa-' + id };
    localStorage.setItem(KEY, JSON.stringify(session)); fire('SIGNED_IN');
    return Promise.resolve();
  }
  var Auth = {
    configured: function () { return true; },
    signedIn: function () { return !!session; },
    userId: function () { return session ? session.id : null; },
    email: function () { return session ? session.email : ''; },
    onChange: function (fn) { subs.push(fn); },
    token: function () { return Promise.resolve(session ? session.token : null); },
    api: function (method, path, body, opts) {
      return Auth.token().then(function (tok) {
        if (!tok) { var e = new Error('You are signed out.'); e.code = 'signed_out'; throw e; }
        return fetch('/api/' + path, { method: method, keepalive: !!(opts && opts.keepalive), headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tok }, body: body === undefined ? undefined : JSON.stringify(body) });
      }).then(function (r) {
        return r.json().catch(function () { return null; }).then(function (j) {
          if (!r.ok) { var e = new Error((j && j.message) || 'The server refused that request.'); e.code = (j && j.error) || 'http_' + r.status; e.status = r.status; e.data = j; throw e; }
          return j;
        });
      }, function (e) { if (e instanceof TypeError) { var o = new Error('You are offline.'); o.code = 'offline'; throw o; } throw e; });
    },
    signInGoogle: function () { return signIn('google.player@example.com'); },
    signInEmail: function (email) { return signIn(String(email || '').trim() || 'player@example.com'); },
    signOut: function () { session = null; localStorage.removeItem(KEY); fire('SIGNED_OUT'); return Promise.resolve(); },
    ready: Promise.resolve()
  };
  window.Auth = Auth;

  // ---- dev-only: Toggle subscriber ----
  var REOPEN = 'fake-auth-reopen-profile';
  if (/^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname)) {
    var host = document.getElementById('profBody');
    var addButton = function () {
      if (!session || document.getElementById('devToggleSub')) return;
      var row = host.querySelector('.acctrow');
      if (!row) return;
      var b = document.createElement('button');
      b.type = 'button'; b.id = 'devToggleSub'; b.className = 'sm'; b.textContent = 'Toggle subscriber (dev only)';
      b.onclick = function () {
        b.disabled = true;
        fetch('/__test/toggle-subscriber?uid=' + encodeURIComponent(session.id)).then(function (r) {
          if (!r.ok) throw new Error('toggle failed');
          try { localStorage.setItem(REOPEN, '1'); } catch (e) { /* the page still reloads, just not back to the profile */ }
          location.reload();                                     // a fresh load re-reads the player everywhere: locks, plays line, profile
        }, function () { b.disabled = false; }).catch(function () { b.disabled = false; });
      };
      row.appendChild(b);
    };
    if (host) new MutationObserver(addButton).observe(host, { childList: true });
    // after the reload, go back to the profile screen once the game is ready for it (it draws a map, so it waits for the map)
    var back = null;
    try { back = localStorage.getItem(REOPEN); localStorage.removeItem(REOPEN); } catch (e) { back = null; }
    if (back) {
      var tries = 0, t = setInterval(function () {
        var btn = document.querySelector('#menu .profbtn');
        if ((btn && !document.body.classList.contains('maploading')) || ++tries > 150) { clearInterval(t); if (btn) btn.click(); }
      }, 100);
    }
  }
})();
