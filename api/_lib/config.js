'use strict';
/*
 * Server settings. Numbers live here, not in the handlers. The economy and the free tier are in player.js (ECONOMY_CONFIG),
 * the plans and the legal text are in site-config.js. Secrets are never in this repo: see .env.example.
 */
module.exports = {
  // Per route: at most `max` requests in `windowSec`, counted per signed-in user, or per IP when there is no user.
  // The counters live in the memory of one serverless instance, so this is a speed bump, not a hard wall. See the notes in api/_lib/ratelimit.js.
  rate: {
    default: { windowSec: 60, max: 60 },
    'player/me': { windowSec: 60, max: 60 },
    'player/play': { windowSec: 60, max: 30 },
    'player/settle': { windowSec: 60, max: 20 },
    'player/purchase-skin': { windowSec: 60, max: 20 },
    'player/equip-skin': { windowSec: 60, max: 30 },
    'player/active-run': { windowSec: 60, max: 12 },
    'player/merge': { windowSec: 3600, max: 5 },
    'player/streak-save': { windowSec: 3600, max: 5 },
    'leaderboard/top': { windowSec: 60, max: 60 },
    'leaderboard/profile': { windowSec: 60, max: 30 },
    'leaderboard/rename': { windowSec: 60, max: 10 },
    'leaderboard/submit': { windowSec: 60, max: 20 },
    checkout: { windowSec: 60, max: 10 },
    proclaim: { windowSec: 3600, max: 5 },
    portal: { windowSec: 60, max: 10 },
    webhook: { windowSec: 60, max: 300 },
    account: { windowSec: 3600, max: 3 }
  },
  rateIpMultiplier: 5,                     // callers behind one shared address (a school, a phone network) get this many times the per-user allowance
  rateMaxKeys: 5000,                      // counters kept in memory before the oldest are dropped

  // server-side analytics (api/_lib/analytics.js). The webhook waits at most this long for PostHog, then moves on: analytics never fails a webhook.
  analyticsTimeoutMs: 2000,

  webhookMaxBytes: 1000000,                // largest Stripe event body read
  maxBodyBytes: 200000,                   // largest JSON body accepted (a guest merge or a saved run is the biggest)
  activeRunMaxBytes: 60000,                // largest saved All Countries run stored for a player
  saveRetries: 4,                          // attempts at a read-modify-write on a player row when two requests collide
  usernameMax: 20,

  leaderboard: { defaultLimit: 50, maxLimit: 200 },

  // what a guest merge may carry in. The browser cannot prove any of it, so every number is capped.
  merge: { maxCoins: 5000, maxStreakDays: 400, maxScoreBest: 10000, maxSuddenDeathRounds: 200, maxDayRows: 12, maxNameLength: 60 },

  // which Stripe subscription states give access. past_due keeps access for graceDays after the first failed payment (Stripe retries the card
  // meanwhile), then access stops even if Stripe still shows past_due. Any other state (unpaid, canceled...) gives no access at all.
  billing: { accessStatuses: ['active', 'trialing'], graceStatuses: ['past_due'], graceDays: 3 },

  // the daily job that deletes accounts whose deletion date has passed (api/cron/purge.js)
  purgeBatch: 50
};
