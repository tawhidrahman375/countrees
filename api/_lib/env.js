'use strict';
// Environment variables, read when used. A missing one is a server setup mistake, so it becomes a 500 with a generic message
// for the player and the variable's name in the server log only.

function need(name) {
  const v = process.env[name];
  if (!v) {
    const e = new Error('Server setup: ' + name + ' is not set.');
    e.status = 500; e.code = 'not_configured'; e.internal = true;
    throw e;
  }
  return v;
}
const opt = (name, fallback) => process.env[name] || fallback;
const siteOrigin = () => siteOrigins()[0];

// SITE_ORIGIN is the canonical origin (first entry if several are listed, comma separated). A real domain is also reachable with and without
// "www.", and the browser sends whichever one the player is on as its Origin, so both spellings of each host count as the site itself.
function siteOrigins() {
  const out = [];
  const add = o => { if (o && out.indexOf(o) < 0) out.push(o); };
  need('SITE_ORIGIN').split(',').forEach(raw => {
    const o = raw.trim().replace(/\/+$/, '');
    if (!o) return;
    add(o);
    const m = /^(https?:\/\/)(www\.)?([a-z0-9-]+(?:\.[a-z0-9-]+)+)$/i.exec(o);          // not localhost, not a bare host
    if (m && !/^\d+(\.\d+){3}$/.test(m[3])) add(m[1] + (m[2] ? '' : 'www.') + m[3]);
  });
  if (!out.length) { const e = new Error('Server setup: SITE_ORIGIN is not set.'); e.status = 500; e.code = 'not_configured'; e.internal = true; throw e; }
  return out;
}
// the origin the player is on: the request's Origin header when it is one of the site's, else the canonical one. Stripe sends players back here.
function requestOrigin(req) {
  const o = req && req.headers && req.headers.origin;
  return o && siteOrigins().indexOf(o) >= 0 ? o : siteOrigin();
}

module.exports = { need, opt, siteOrigin, siteOrigins, requestOrigin };
