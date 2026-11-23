/*
 * Analytics for the country pages under /geo/. It adds no second PostHog setup: the pinned library and the consent-gated init live in /analytics.js,
 * which every page loads first. This file only sends two events through window.Analytics, so nothing leaves the browser before the visitor presses Accept.
 *
 *   '$pageview'   { page_type: 'seo', country: <slug> }   once per page, sent on load if consent was already given, otherwise when they press Accept
 *   'cta_clicked' { source: 'seo_page', country: <slug> } when a [data-cta] link is pressed
 */
(function () {
  'use strict';
  if (location.pathname.indexOf('/geo/') !== 0) return;
  var slug = location.pathname.replace(/^\/geo\//, '').replace(/\.html$/, '').replace(/\/$/, '');
  if (!slug) return;
  var sent = false;

  function pageview() {
    if (sent || !window.Analytics || !Analytics.enabled()) return;
    sent = true;
    Analytics.track('$pageview', { page_type: 'seo', country: slug });
  }

  // analytics.js starts itself on DOMContentLoaded (this listener is added after its own, so it runs second). If consent comes later, Consent.onChange fires analytics.js first.
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', pageview); else pageview();
  if (window.Consent) Consent.onChange(function (choice) { if (choice === 'accepted') pageview(); });

  document.addEventListener('click', function (e) {
    var a = e.target && e.target.closest ? e.target.closest('[data-cta]') : null;
    if (a && window.Analytics) Analytics.track('cta_clicked', { source: 'seo_page', country: slug });
  });
})();
