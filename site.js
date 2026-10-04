/*
 * Site furniture shared by index.html and every static page: the consent banner, the footer and the subscription disclosure.
 * Reads window.SITE_CONFIG (site-config.js). Does not touch player data, scores or the game.
 *
 *   Consent.choice()    'accepted' | 'rejected' | null (not chosen yet)
 *   Consent.given()     true only after the player chose Accept. consentGiven() is the same function.
 *   Consent.set(c)      store a choice. Consent.onChange(fn) is called with the new choice.
 *   Consent.open()      show the banner again (the "Cookie settings" link)
 *   Site.disclosure(el) render the subscription disclosure into el. Use it next to every buy button.
 *
 * Essential storage (game progress in player.js and leaderboard.js) works whatever the choice is.
 * The choice is stored here, in one place, under one key. Any future analytics or tracking must be started
 * only when consentGiven() is true, and stopped when the choice changes to rejected.
 */
(function () {
  'use strict';

  var CFG = window.SITE_CONFIG || {};
  var inGame = !!document.getElementById('menu');   // index.html: legal links open in a new tab, so a game in progress is never left

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function todo(s) { return /^\[TODO/.test(String(s)) ? '<span class="todo">' + esc(s) + '</span>' : esc(s); }
  function pick(path) { return path.split('.').reduce(function (o, k) { return o == null ? o : o[k]; }, CFG); }
  function pageLink(l) { return '<a class="slink" href="' + esc(l.href) + '"' + (inGame ? ' target="_blank" rel="noopener"' : '') + '>' + esc(l.label) + '</a>'; }

  // ===========================================================================
  // consent: the only code in the site that stores the choice
  // ===========================================================================
  var KEY = 'countrees-consent-v1', mem = null, subs = [];

  function read() {
    var rec = null;
    try { rec = JSON.parse(localStorage.getItem(KEY)); } catch (e) { rec = null; }
    return rec && (rec.choice === 'accepted' || rec.choice === 'rejected') ? rec : mem;
  }
  function write(rec) {
    mem = rec;                                      // if storage is blocked the choice still holds for this page view
    try { localStorage.setItem(KEY, JSON.stringify(rec)); } catch (e) { /* not persisted */ }
  }

  var Consent = {
    choice: function () { var r = read(); return r ? r.choice : null; },
    given: function () { return Consent.choice() === 'accepted'; },
    set: function (choice) {
      if (choice !== 'accepted' && choice !== 'rejected') return;
      write({ v: 1, choice: choice, ts: Date.now() });
      subs.forEach(function (fn) { try { fn(choice); } catch (e) { console.error(e); } });
    },
    onChange: function (fn) { if (typeof fn === 'function') subs.push(fn); },
    open: function () { showBanner(true); }
  };
  window.Consent = Consent;
  window.consentGiven = function () { return Consent.given(); };

  var banner = null;
  function buildBanner() {
    var el = document.createElement('section');
    el.id = 'consent'; el.className = 'consent'; el.hidden = true;
    el.setAttribute('role', 'region'); el.setAttribute('aria-labelledby', 'consentTitle');
    el.innerHTML =
      '<div class="consent-in"><div class="consent-text"><h2 id="consentTitle">Storage on this device</h2>' +
      '<p>Countrees saves your game progress in this browser. That is essential, so it always works. There are no ads or analytics today. If optional analytics are added later, they stay off unless you accept. ' +
      pageLink({ label: 'Cookie policy', href: 'cookies.html' }) + '</p>' +
      '<p class="consent-state" id="consentState" hidden></p></div>' +
      '<div class="consent-btns"><button type="button" class="sbtn" data-choice="rejected">Reject non-essential</button>' +
      '<button type="button" class="sbtn" data-choice="accepted">Accept</button>' +
      '<button type="button" class="sbtn sbtn-text" data-close hidden>Close</button></div></div>';
    el.addEventListener('click', function (e) {
      var b = e.target.closest('button'); if (!b) return;
      if (b.dataset.choice) { Consent.set(b.dataset.choice); hideBanner(true); }
      else if (b.hasAttribute('data-close')) hideBanner(true);
    });
    el.addEventListener('keydown', function (e) { if (e.key === 'Escape' && Consent.choice()) { e.stopPropagation(); hideBanner(true); } });
    document.body.appendChild(el);
    return el;
  }
  var opener = null;
  function showBanner(fromLink) {
    if (!banner) banner = buildBanner();
    var c = Consent.choice(), state = banner.querySelector('#consentState'), close = banner.querySelector('[data-close]');
    state.hidden = !c; state.textContent = c ? 'Your current choice: ' + (c === 'accepted' ? 'Accept' : 'Reject non-essential') + '.' : '';
    close.hidden = !c;
    banner.hidden = false;
    if (fromLink) { opener = document.activeElement; banner.querySelector('button').focus(); }
  }
  function hideBanner(restoreFocus) {
    if (banner) banner.hidden = true;
    if (restoreFocus && opener && opener !== document.body && document.contains(opener)) opener.focus();
    opener = null;
  }

  // ===========================================================================
  // footer
  // ===========================================================================
  // a credit's licence text, with licenceLink.text turned into a link when the credit has one
  function licenceHtml(c) {
    var L = c.licenceLink, text = esc(c.licence);
    if (!L || String(c.licence).indexOf(L.text) < 0) return text;
    return text.replace(esc(L.text), '<a class="slink" href="' + esc(L.href) + '" target="_blank" rel="noopener noreferrer">' + esc(L.text) + '</a>');
  }

  function renderFooter() {
    var el = document.getElementById('siteFooter');
    if (!el) return;
    var credits = (CFG.credits || []).map(function (c) {
      return '<li><a class="slink" href="' + esc(c.url) + '" target="_blank" rel="noopener noreferrer">' + esc(c.name) + '</a>: ' + esc(c.use) + ' ' + licenceHtml(c) + (c.todo ? ' ' + todo(c.todo) : '') + '</li>';
    }).join('');
    var A = CFG.attribution;
    var attribution = A ? '<p class="site-attr">' + esc(A.before) + '<a class="slink" href="' + esc(A.href) + '" target="_blank" rel="noopener noreferrer">' + esc(A.linkLabel) + '</a>' + esc(A.after) + '</p>' : '';
    el.className = 'site-footer';
    el.innerHTML =
      '<nav aria-label="Legal and help"><ul class="site-links">' +
      (CFG.links || []).map(function (l) { return '<li>' + pageLink(l) + '</li>'; }).join('') +
      '<li><button type="button" class="slink" data-cookie-settings>Cookie settings</button></li></ul></nav>' +
      '<details class="site-credits"><summary>Credits and licences</summary><ul>' + credits + '</ul></details>' +
      attribution +
      '<p class="site-copy">&copy; ' + new Date().getFullYear() + ' ' + todo(CFG.legalName) + '</p>';
    el.querySelector('[data-cookie-settings]').addEventListener('click', function () { Consent.open(); });
  }

  // fill [data-site="path"] spans on the static pages from SITE_CONFIG
  function fillSiteValues() {
    document.querySelectorAll('[data-site]').forEach(function (el) {
      var v = pick(el.getAttribute('data-site'));
      if (v == null) return;
      var html = todo(v);
      if (el.getAttribute('data-site') === 'email' && /@/.test(v) && !/^\[TODO/.test(v)) html = '<a class="slink" href="mailto:' + esc(v) + '">' + esc(v) + '</a>';
      el.innerHTML = html;
    });
  }

  // fill [data-plan="monthly"] spans on the legal pages with the price from SITE_CONFIG, for example "$4.99 per month"
  function fillPlans() {
    var s = CFG.subscription || {};
    document.querySelectorAll('[data-plan]').forEach(function (el) {
      var p = (s.plans || {})[el.getAttribute('data-plan')];
      if (p) el.textContent = money(p.amountCents, s.currency) + ' per ' + p.interval;
    });
    document.querySelectorAll('[data-plan-save]').forEach(function (el) { el.textContent = savePercent(s) + '%'; });
  }

  // ===========================================================================
  // subscription disclosure: render it next to any buy button
  // ===========================================================================
  function money(cents, currency) { return (cents / 100).toLocaleString(undefined, { style: 'currency', currency: currency, currencyDisplay: 'narrowSymbol' }); }
  // whole percent saved by paying yearly instead of twelve monthly payments
  function savePercent(s) {
    var p = s.plans || {};
    if (!p.monthly || !p.yearly) return 0;
    return Math.max(0, Math.round((1 - p.yearly.amountCents / (p.monthly.amountCents * p.yearly.months / p.monthly.months)) * 100));
  }
  function disclosureHtml() {
    var s = CFG.subscription || {}, plans = s.plans || {}, keys = Object.keys(plans), save = savePercent(s);
    var price = keys.map(function (k) { return money(plans[k].amountCents, s.currency) + ' per ' + plans[k].interval; }).join(', or ');
    var every = keys.map(function (k) { return plans[k].interval; }).join(' or ');
    return '<div class="subdisc" role="note" aria-label="Subscription terms">' +
      (s.enabled ? '' : '<p class="subdisc-note">Subscriptions are not on sale yet. This is how they will work.</p>') +
      '<ul><li><b>Price</b> ' + esc(price) + (save > 0 ? ' (the yearly plan saves ' + save + '%)' : '') + '. ' + todo(s.taxNote) + '</li>' +
      '<li><b>Auto-renewal</b> It renews automatically at the end of every ' + esc(every) + ', depending on the plan you pick, until you cancel. The same payment method is charged each time.</li>' +
      '<li><b>Cancel</b> ' + todo(s.cancelHow) + ' You keep access until the end of the period you have paid for.</li>' +
      '<li><b>Cooling-off</b> ' + esc(s.coolingOffNote) + '</li>' +
      '<li><b>Details</b> ' + pageLink({ label: 'Terms', href: s.termsHref }) + ' and ' + pageLink({ label: 'Refund policy', href: s.refundsHref }) + '.</li></ul></div>';
  }
  window.Site = { disclosure: function (el) { el.innerHTML = disclosureHtml(); return el; } };

  function init() {
    renderFooter();
    fillSiteValues();
    fillPlans();
    if (!Consent.choice()) showBanner(false);       // first visit: ask once. A choice is remembered, so this never shows again.
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
