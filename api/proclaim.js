'use strict';
// POST /api/proclaim { email }: take one of the free Pro launch spots. No sign-in needed (the claimant has not got an account yet).
//   The account is made if the email is new (the same way guest checkout does it, and it sends no email), the player is marked pro_granted_at,
//   and one spot is taken from the public counter. The browser then sends the magic link itself (Auth.signInEmail), so whoever owns the inbox
//   signs in to an account that already has Pro. -> { ok: true, left } | { ok: true, already: true } | 409 sold_out
// One email takes one spot: a second claim for the same account changes nothing and costs no spot.
const { serve, fail } = require('./_lib/http');
const store = require('./_lib/store');
const players = require('./_lib/players');

const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,}$/;

module.exports = (req, res) => serve(req, res, {
  route: 'proclaim', methods: ['POST'], auth: false,
  async run({ body, now }) {
    const email = String(body.email || '').trim().toLowerCase();
    if (!EMAIL.test(email) || email.length > 254) throw fail(400, 'bad_email', 'Enter a valid email address.');

    const uid = await store.ensureUserByEmail(email);
    await players.getOrCreate(uid);
    const row = await store.grantPro(uid, new Date(now).toISOString());
    if (!row) return { body: { ok: true, already: true } };           // already has a grant: no second spot

    const left = await store.claimProSpot();
    if (left < 0) {                                                   // sold out between the page load and this claim: undo the grant
      await store.revokePro(uid);
      throw fail(409, 'sold_out', 'All the free spots have been claimed.');
    }
    return { body: { ok: true, left } };
  }
});
