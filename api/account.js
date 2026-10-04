'use strict';
// POST /api/account { confirm: true }: delete the signed-in player's account.
//   No live subscription: the data and the sign-in are deleted now. -> { ok: true, pending: false }
//   A paid subscription: it is set to cancel at period end, the account is marked pending_deletion, the player keeps access, and the data is deleted
//   when the period ends. -> { ok: true, pending: true, deleteOn: ISO date }
// If the subscription cannot be cancelled, nothing is deleted. See api/_lib/accountDeletion.js.
const { serve, fail } = require('./_lib/http');
const store = require('./_lib/store');
const deletion = require('./_lib/accountDeletion');

module.exports = (req, res) => serve(req, res, {
  route: 'account', methods: ['POST'], auth: true,
  async run({ user, body, now }) {
    if (body.confirm !== true) throw fail(400, 'bad_request', 'Confirm the deletion.');
    const row = await store.getPlayer(user.id);
    if (!row) return { body: { ok: true, pending: false } };
    const r = await deletion.request(row, now);
    return { body: Object.assign({ ok: true }, r) };
  }
});
