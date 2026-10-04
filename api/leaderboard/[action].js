'use strict';
// /api/leaderboard/profile, rename, top, submit
const { actions } = require('../_lib/http');
module.exports = actions('leaderboard', require('../_lib/actions/leaderboard').table);
