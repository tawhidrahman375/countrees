#!/usr/bin/env node
// Adds ?v=<content hash> to every local stylesheet and script link in the root .html pages, so a phone or CDN
// never serves a stale game.css / game.js after a deploy. The hash only changes when the file's contents do.
// Run it after editing any CSS or JS file (npm run stamp), then commit the result.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const root = path.join(__dirname, '..');
const hash = file => crypto.createHash('sha256').update(fs.readFileSync(path.join(root, file))).digest('hex').slice(0, 8);
const LINK = /\b(href|src)="([^"?#:]+\.(?:css|js))(?:\?v=[0-9a-f]+)?"/g;     // local, relative files only

let changed = 0;
for (const page of fs.readdirSync(root).filter(f => f.endsWith('.html'))) {
  const before = fs.readFileSync(path.join(root, page), 'utf8');
  const after = before.replace(LINK, (m, attr, file) => fs.existsSync(path.join(root, file)) ? `${attr}="${file}?v=${hash(file)}"` : m);
  if (after !== before) { fs.writeFileSync(path.join(root, page), after); changed++; console.log('stamped', page); }
}
console.log(changed ? `${changed} page(s) updated` : 'already up to date');
