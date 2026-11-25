'use strict';
/*
 * The only file that talks to Supabase. It uses the SERVICE ROLE key, which bypasses row level security. The tables have RLS on and no
 * policies, so nothing else (the anon key, a signed-in browser) can read or write them. Every function here is called from an /api
 * handler after it has checked who the caller is. The service role key is read from the environment and never leaves this process.
 *
 * use(fake) swaps in another implementation of the same functions. The tests use it. Nothing in production calls it.
 */
const env = require('./env');

let override = null, client = null;
function use(impl) { override = impl; }

function db() {
  if (!client) {
    const { createClient } = require('@supabase/supabase-js');
    client = createClient(env.need('SUPABASE_URL'), env.need('SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });
  }
  return client;
}
function fail(error, what) {
  if (!error) return;
  const e = new Error(what + ': ' + error.message);
  e.code = error.code; e.status = 500; e.internal = true;
  throw e;
}
const isDuplicate = error => !!error && error.code === '23505';

const impl = {
  async userFromToken(token) {
    const { data, error } = await db().auth.getUser(token);
    if (error || !data || !data.user) return null;
    return { id: data.user.id, email: data.user.email || '' };
  },

  // the account for an email, made if it does not exist yet (guest checkout). generateLink creates the user when the email is new and sends nothing.
  async ensureUserByEmail(email) {
    const { data, error } = await db().auth.admin.generateLink({ type: 'magiclink', email });
    fail(error, 'ensure user');
    if (!data || !data.user || !data.user.id) throw Object.assign(new Error('ensure user: no user returned'), { status: 500, internal: true });
    return data.user.id;
  },

  async getPlayer(uid) {
    const { data, error } = await db().from('players').select('*').eq('user_id', uid).maybeSingle();
    fail(error, 'get player');
    return data || null;
  },
  async createPlayer(uid, fields) {
    const { data, error } = await db().from('players').insert(Object.assign({ user_id: uid }, fields)).select('*').single();
    if (isDuplicate(error)) return impl.getPlayer(uid);           // two first requests raced: use the row the other one made
    fail(error, 'create player');
    return data;
  },
  // compare-and-set on updated_at: returns the new row, or null if somebody else saved first
  async savePlayer(row, player, extra) {
    const patch = Object.assign({ player, updated_at: new Date().toISOString() }, extra || {});
    const { data, error } = await db().from('players').update(patch).eq('user_id', row.user_id).eq('updated_at', row.updated_at).select('*');
    fail(error, 'save player');
    return data && data.length ? data[0] : null;
  },
  // billing columns only (never the player json). Called by the Stripe webhook and by checkout for the customer id.
  async setBilling(uid, fields) {
    const { data, error } = await db().from('players').update(fields).eq('user_id', uid).select('*');
    fail(error, 'set billing');
    return data && data.length ? data[0] : null;
  },
  // Free Pro launch spots (see supabase/migrations). grantPro marks the player once: it returns the row, or null if they already had a grant.
  // claimProSpot takes one spot atomically: the spots left, or -1 when none were left.
  async grantPro(uid, nowIso) {
    const { data, error } = await db().from('players').update({ pro_granted_at: nowIso }).eq('user_id', uid).is('pro_granted_at', null).select('*');
    fail(error, 'grant pro');
    return data && data.length ? data[0] : null;
  },
  async revokePro(uid) {
    const { error } = await db().from('players').update({ pro_granted_at: null }).eq('user_id', uid);
    fail(error, 'revoke pro');
  },
  async claimProSpot() {
    const { data, error } = await db().rpc('claim_pro_spot');
    fail(error, 'claim pro spot');
    return typeof data === 'number' ? data : -1;
  },
  async findPlayerByCustomer(customerId) {
    const { data, error } = await db().from('players').select('*').eq('stripe_customer_id', customerId).maybeSingle();
    fail(error, 'find customer');
    return data || null;
  },

  // paywall bonus: true the first time an email claims it, false after that (decided in the database, atomically).
  async claimStreakBonus(email, streakCount) {
    const { data, error } = await db().rpc('claim_streak_bonus', { p_email: email, p_streak: streakCount });
    fail(error, 'claim streak bonus');
    return data === true;
  },
  // one extra free play for a signed-in account today: true once per account per UTC day.
  async grantDayBonus(uid, day) {
    const { data, error } = await db().rpc('grant_day_bonus', { p_user: uid, p_day: day });
    fail(error, 'grant day bonus');
    return data === true;
  },

  async addTransactions(rows) {
    if (!rows.length) return;
    const { error } = await db().from('transactions').insert(rows);
    if (error) console.error('[store] transactions not logged:', error.message);      // an audit trail: never lose a run over it
  },

  // a run id can be settled once, by one account
  async claimRun(runId, uid) {
    const { error } = await db().from('run_receipts').insert({ run_id: runId, user_id: uid });
    if (isDuplicate(error)) return false;
    fail(error, 'claim run');
    return true;
  },
  async releaseRun(runId, uid) {
    const { error } = await db().from('run_receipts').delete().eq('run_id', runId).eq('user_id', uid);
    if (error) console.error('[store] run claim not released:', error.message);
  },
  async runOwner(runId) {
    const { data, error } = await db().from('run_receipts').select('user_id').eq('run_id', runId).maybeSingle();
    fail(error, 'run owner');
    return data ? data.user_id : null;
  },

  // atomic: counts one play for this user and UTC day unless the limit is already reached
  async consumePlay(uid, day, limit) {
    const { data, error } = await db().rpc('consume_play', { p_user: uid, p_day: day, p_limit: limit });
    fail(error, 'consume play');
    const r = Array.isArray(data) ? data[0] : data;
    return { allowed: !!(r && r.allowed), used: r ? r.used : 0 };
  },
  async getPlays(uid, day) {
    const { data, error } = await db().from('daily_plays').select('count').eq('user_id', uid).eq('day', day).maybeSingle();
    fail(error, 'get plays');
    return data ? data.count : 0;
  },

  async addLeaderboard(entry) {
    const { data, error } = await db().from('leaderboard').insert(entry).select('*').single();
    if (isDuplicate(error)) return null;                            // this run is already on the board
    fail(error, 'add leaderboard');
    return data;
  },
  async leaderboardByRun(runId) {
    const { data, error } = await db().from('leaderboard').select('*').eq('run_id', runId).maybeSingle();
    fail(error, 'leaderboard by run');
    return data || null;
  },
  async topLeaderboard(board, limit) {
    const { data, error } = await db().from('leaderboard').select('*').eq('board_id', board)
      .order('score', { ascending: false }).order('tie', { ascending: true, nullsFirst: false }).order('created_at', { ascending: true }).limit(limit);
    fail(error, 'top leaderboard');
    return data || [];
  },
  async renameLeaderboardUser(uid, username) {
    const { error } = await db().from('leaderboard').update({ username }).eq('user_id', uid);
    fail(error, 'rename leaderboard');
  },

  // Stripe events are processed once. A row without processed_at means an earlier attempt failed part way, so it is run again.
  async recordStripeEvent(id, type) {
    const { error } = await db().from('stripe_events').insert({ event_id: id, type });
    if (!error) return { already: false };
    if (!isDuplicate(error)) fail(error, 'record stripe event');
    const { data, error: e2 } = await db().from('stripe_events').select('processed_at').eq('event_id', id).maybeSingle();
    fail(e2, 'read stripe event');
    return { already: !!(data && data.processed_at) };
  },
  async markStripeEventProcessed(id) {
    const { error } = await db().from('stripe_events').update({ processed_at: new Date().toISOString() }).eq('event_id', id);
    fail(error, 'mark stripe event');
  },

  // accounts whose requested deletion date has passed
  async listDueDeletions(nowIso, limit) {
    const { data, error } = await db().from('players').select('*').eq('pending_deletion', true).lte('deletion_date', nowIso).limit(limit);
    fail(error, 'list due deletions');
    return data || [];
  },

  // deletes the sign-in. Every table that holds this user's rows references auth.users with ON DELETE CASCADE, so the rows go with it.
  async deleteUser(uid) {
    const { error } = await db().auth.admin.deleteUser(uid);
    fail(error, 'delete user');
    await require('./analytics').erase(uid);               // the same id is the PostHog distinct id; never throws
  }
};

const names = Object.keys(impl);
const store = {};
for (const n of names) store[n] = (...a) => (override || impl)[n](...a);
store.use = use;
module.exports = store;
