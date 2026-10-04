'use strict';
// The economy on the server: player.js (the same pure rules the browser runs) plus the playable country list from data.js.
const core = require('../../player.js');       // must load first: it sees there is no window and exports the core instead

// data.js is a browser file that assigns window.COUNTRY_DATA. Give it a window for the length of the require, then take the window away again.
function loadRows() {
  const had = Object.prototype.hasOwnProperty.call(global, 'window'), prev = global.window;
  global.window = {};
  try { require('../../data.js'); return global.window.COUNTRY_DATA; }
  finally { if (had) global.window = prev; else delete global.window; }
}

const catalog = core.catalogFrom(loadRows());
core.applyCatalog(catalog);
const catalogCodes = {};
let catalogTotal = 0;
Object.keys(catalog.continents).forEach(c => catalog.continents[c].forEach(k => { catalogCodes[k] = 1; catalogTotal += 1; }));

module.exports = Object.assign({}, core, { catalogCodes, catalogTotal });
