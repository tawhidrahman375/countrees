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
const siteOrigin = () => need('SITE_ORIGIN').replace(/\/+$/, '');

module.exports = { need, opt, siteOrigin };
