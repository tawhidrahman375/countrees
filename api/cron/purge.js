'use strict';
// GET /api/cron/purge: the daily backstop that deletes accounts whose requested deletion date has passed (vercel.json "crons").
// Vercel sends "Authorization: Bearer <CRON_SECRET>" when the CRON_SECRET environment variable is set. Nothing else may call this.
const crypto = require('crypto');
const { serve, fail } = require('../_lib/http');
const env = require('../_lib/env');
const deletion = require('../_lib/accountDeletion');

function secretOk(header) {
  const want = Buffer.from('Bearer ' + env.need('CRON_SECRET')), got = Buffer.from(String(header || ''));
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}

module.exports = (req, res) => serve(req, res, {
  route: 'cron/purge', methods: ['GET'], auth: false,
  async run({ req, now }) {
    if (!secretOk(req.headers.authorization)) throw fail(401, 'unauthorized', 'Not allowed.');
    return { body: { deleted: await deletion.purgeDue(now) } };
  }
});
