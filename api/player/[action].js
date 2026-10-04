'use strict';
// /api/player/me, play, settle, purchase-skin, equip-skin, active-run, merge. One function file for all of them (Vercel's hobby plan caps the function count).
const { actions } = require('../_lib/http');
module.exports = actions('player', require('../_lib/actions/player'));
