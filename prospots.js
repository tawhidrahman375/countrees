/*
 * Free Pro spots and the feedback form on the home screen. Reads window.SITE_CONFIG (site-config.js): proSpots and supabase.
 *
 * The count is read from Supabase (table pro_spots, public read) and re-read while the page is visible. A claim goes to POST /api/proclaim, which
 * makes the account, marks it Pro and takes one spot atomically. Then the magic link is sent and the form goes to Web3Forms.
 * The Pro section stays hidden until the count has loaded, so the page never shows a wrong number. At 0 it is replaced by a badge.
 */
(function () {
  'use strict';

  var CFG = window.SITE_CONFIG || {}, P = CFG.proSpots, SB = CFG.supabase;
  var sec = document.getElementById('proSpots');
  if (!P || !SB || !sec) return;

  var CLAIMED_KEY = 'countrees-pro-claimed-v1';
  function $(id) { return document.getElementById(id); }
  var el = {
    count: $('proCount'), fill: $('proFill'), gone: $('proGone'), form: $('proForm'), done: $('proDone'), err: $('proErr'), go: $('proGo'),
    email: $('proEmail'), emailField: $('proEmailField'), mode: $('proMode'), why: $('proWhy'),
    fbForm: $('fbForm'), fbDone: $('fbDone'), fbErr: $('fbErr'), fbGo: $('fbGo'), fbEmail: $('fbEmail'), fbMode: $('fbMode'), fbMsg: $('fbMsg')
  };

  function claimedBefore() { try { return localStorage.getItem(CLAIMED_KEY) === '1'; } catch (e) { return false; } }
  function markClaimed() { try { localStorage.setItem(CLAIMED_KEY, '1'); } catch (e) { /* the confirmation still shows for this page view */ } }

  // ---- the favourite game mode dropdowns ----
  function fillModes(select, firstLabel) {
    select.innerHTML = '';
    [firstLabel].concat(P.modes).forEach(function (m, i) {
      var o = document.createElement('option');
      o.value = i === 0 ? '' : m; o.textContent = m;
      select.appendChild(o);
    });
  }
  fillModes(el.mode, 'Pick a mode');
  fillModes(el.fbMode, 'Pick a mode');

  // ---- Supabase: read the count, take a spot ----
  var base = SB.url + '/rest/v1/', headers = { apikey: SB.anonKey, Authorization: 'Bearer ' + SB.anonKey };

  function readCount() {
    return fetch(base + 'pro_spots?select=remaining&id=eq.1', { headers: headers, cache: 'no-store' })
      .then(function (r) { if (!r.ok) throw new Error('count ' + r.status); return r.json(); })
      .then(function (rows) { if (!rows.length || typeof rows[0].remaining !== 'number') throw new Error('count missing'); return rows[0].remaining; });
  }

  // ---- the section ----
  var remaining = null, claimed = claimedBefore(), claimInFlight = false;

  // the small pill on the signed-in free player's home screen. game.js says who may see it (ProSpots.eligible); this file knows the count.
  var pill = { row: $('proPillRow'), btn: $('proPill'), text: $('proPillText'), ok: false };
  function renderPill() {
    if (!pill.row) return;
    var show = pill.ok && remaining != null && remaining > 0;
    pill.row.hidden = !show;
    if (show) pill.text.textContent = 'Free Pro: ' + plural(remaining);
  }
  if (pill.btn) pill.btn.addEventListener('click', function () {
    var smooth = !(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);
    sec.scrollIntoView({ behavior: smooth ? 'smooth' : 'auto', block: 'start' });
  });
  window.ProSpots = { eligible: function (ok) { pill.ok = !!ok; renderPill(); } };

  function render(n) {
    remaining = n;
    renderPill();
    el.count.textContent = String(n);
    el.count.classList.toggle('low', n <= P.lowAt);
    el.fill.style.width = Math.max(0, Math.min(100, Math.round(n / P.total * 100))) + '%';
    el.fill.classList.toggle('low', n <= P.lowAt);
    // At 0 the section goes and the badge takes its place. The exception is a visitor who has claimed: they keep their confirmation.
    sec.hidden = n <= 0 && el.done.hidden;
    el.gone.hidden = !sec.hidden;
  }

  function refresh() {
    if (claimInFlight || document.hidden) return;
    readCount().then(function (n) { if (!claimInFlight) render(n); }).catch(function () { /* keep what is on screen; the section stays hidden if it never loaded */ });
  }

  function showClaimed() { el.form.hidden = true; el.done.hidden = false; }
  if (claimed) showClaimed();

  refresh();
  setInterval(refresh, P.pollMs);
  document.addEventListener('visibilitychange', function () { if (!document.hidden) refresh(); });

  // ---- Web3Forms ----
  function send(form, subject, extra) {
    var data = {};
    Array.prototype.forEach.call(form.elements, function (f) {
      if (!f.name || (f.type === 'checkbox' && !f.checked && f.name !== 'botcheck')) return;
      data[f.name] = f.type === 'checkbox' ? f.checked : f.value;
    });
    if (!data.botcheck) delete data.botcheck;
    data.access_key = P.web3forms.accessKey;
    if (extra) Object.keys(extra).forEach(function (k) { data[k] = extra[k]; });
    data.subject = subject;
    data.from_name = 'Countrees';
    return fetch(P.web3forms.url, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(data) })
      .then(function (r) { return r.json().catch(function () { return {}; }); })
      .then(function (j) { if (!j.success) throw new Error('send failed'); });
  }
  function busy(btn, on) { if (on) btn.setAttribute('aria-busy', 'true'); else btn.removeAttribute('aria-busy'); }
  function validEmail(v) { return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v); }
  function plural(n) { return n + (n === 1 ? ' spot' : ' spots') + ' left'; }

  // ---- claim ----
  // Signed in (Auth.ready has read the stored session, the same getSession call auth.js makes): the email box is hidden and one press sends
  // POST /api/proclaim with the access token. The server grants that account Pro and takes the spot. No magic link.
  // Not signed in: 1) POST /api/proclaim with the email makes the account, marks it Pro and takes the spot. 2) Auth.signInEmail sends the magic link
  // (the same email link the Sign in button uses), which signs them in to that account. Then, either way, Web3Forms tells the owner.
  // Each step that worked is remembered, so a retry after a failure never takes a second spot or sends a second link.
  var done = { email: '', spot: false, left: null, link: false };
  function signedIn() { return !!(window.Auth && Auth.configured() && Auth.signedIn()); }
  function applyAuth() { el.emailField.hidden = signedIn(); }
  if (window.Auth) { Auth.ready.then(applyAuth); Auth.onChange(applyAuth); }

  function claimErrorText(e) {
    if (e && e.code === 'sold_out') return null;
    if (e && e.code === 'bad_email') return e.message;
    if (e && e.code === 'rate_limited') return 'Too many tries. Wait a little and try again.';
    if (e && e.code === 'signed_out') return 'Your sign-in has expired. Sign in again.';
    if (!done.spot) return 'Could not claim a spot. Check your connection and try again.';
    if (!done.link) return 'Your spot is held, but the sign-in email did not send. Press Claim again.';
    return 'Your spot is held, but the confirmation did not send. Press Claim again.';
  }
  el.form.addEventListener('submit', function (e) {
    e.preventDefault();
    if (claimInFlight) return;
    var member = signedIn(), email = member ? Auth.email() : el.email.value.trim();
    el.email.removeAttribute('aria-invalid'); el.err.textContent = '';
    if (!member) {
      if (!validEmail(email)) { el.email.setAttribute('aria-invalid', 'true'); el.err.textContent = 'Enter a valid email so we can send your access.'; el.email.focus(); return; }
      if (!window.Auth || !Auth.configured()) { el.err.textContent = 'Accounts are not available right now. Try again later.'; return; }
    }
    if (done.email !== email.toLowerCase()) done = { email: email.toLowerCase(), spot: false, left: null, link: member };
    claimInFlight = true; busy(el.go, true);

    var p = Promise.resolve();
    if (!done.spot) p = p.then(function () { return Auth.api('POST', 'proclaim', member ? {} : { email: email }, { guest: !member }); }).then(function (r) { done.spot = true; done.left = r.already ? null : r.left; });
    if (!done.link) p = p.then(function () { return Auth.signInEmail(email); }).then(function () { done.link = true; });
    p.then(function () { return send(el.form, 'New Pro Claim - ' + plural(done.left != null ? done.left : Math.max(0, remaining || 0)), member ? { email: email } : null); })
      .then(function () {
        claimed = true; markClaimed(); showClaimed(); claimInFlight = false; busy(el.go, false); render(done.left != null ? done.left : remaining);
        el.done.textContent = member ? "You're in. Pro is unlocked on your account." : "You're in. Check your email.";
        el.done.setAttribute('tabindex', '-1'); el.done.focus();
      })
      .catch(function (err) {
        claimInFlight = false; busy(el.go, false);
        var msg = claimErrorText(err);
        if (msg == null) { render(0); return; }
        el.err.textContent = msg;
      });
  });

  // ---- feedback ----
  el.fbForm.addEventListener('submit', function (e) {
    e.preventDefault();
    if (el.fbGo.getAttribute('aria-busy')) return;
    var email = el.fbEmail.value.trim(), msg = el.fbMsg.value.trim();
    el.fbEmail.removeAttribute('aria-invalid'); el.fbMsg.removeAttribute('aria-invalid'); el.fbErr.textContent = '';
    if (email && !validEmail(email)) { el.fbEmail.setAttribute('aria-invalid', 'true'); el.fbErr.textContent = 'That email does not look right. Fix it or leave it empty.'; el.fbEmail.focus(); return; }
    if (!msg) { el.fbMsg.setAttribute('aria-invalid', 'true'); el.fbErr.textContent = 'Write a message first.'; el.fbMsg.focus(); return; }
    busy(el.fbGo, true);
    send(el.fbForm, 'New Feedback - Countrees').then(function () {
      el.fbForm.hidden = true; el.fbDone.hidden = false; el.fbDone.setAttribute('tabindex', '-1'); el.fbDone.focus();
    }).catch(function () {
      busy(el.fbGo, false); el.fbErr.textContent = 'Could not send that. Check your connection and try again.';
    });
  });
})();
