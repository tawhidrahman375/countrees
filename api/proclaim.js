'use strict';
// POST /api/proclaim: take one of the free Pro launch spots.
//   Signed in (Authorization: Bearer <access token>, no body needed): the token is checked with Supabase (store.userFromToken, which is
//   supabase.auth.getUser) and that account is granted Pro directly. No email, no magic link. A bad token is a 401.
//   Guest ({ email }): the account is made if the email is new (the same way guest checkout does it, and it sends no email) and granted Pro. The
//   browser then sends the magic link itself (Auth.signInEmail), so whoever owns the inbox signs in to an account that already has Pro.
// -> { ok: true, left } | { ok: true, already: true } | 409 sold_out
// One account takes one spot: a second claim, or a claim by someone who already has access (a subscriber), changes nothing and costs no spot.
const { serve, fail } = require('./_lib/http');
const store = require('./_lib/store');
const players = require('./_lib/players');

const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,}$/;

module.exports = (req, res) => serve(req, res, {
  route: 'proclaim', methods: ['POST'], auth: 'optional',
  async run({ user, body, now }) {
    let uid;
    if (user) uid = user.id;
    else {
      const email = String(body.email || '').trim().toLowerCase();
      if (!EMAIL.test(email) || email.length > 254) throw fail(400, 'bad_email', 'Enter a valid email address.');
      uid = await store.ensureUserByEmail(email);
    }

    const current = await players.getOrCreate(uid);
    if (players.hasAccess(current, now)) return { body: { ok: true, already: true } };      // already Pro or subscribed: no spot spent
    const row = await store.grantPro(uid, new Date(now).toISOString());
    if (!row) return { body: { ok: true, already: true } };           // a second claim at the same moment: the first one holds the spot

    const left = await store.claimProSpot();
    if (left < 0) {                                                   // sold out between the page load and this claim: undo the grant
      await store.revokePro(uid);
      throw fail(409, 'sold_out', 'All the free spots have been claimed.');
    }
    return { body: { ok: true, left } };
  }
});
