'use strict';
// Run tickets. When a run starts, the server signs { user, run id, board key, start time }. A finished-run summary is only paid if it carries a
// ticket that matches, is not older than the ttl, and claims no more play time than has really passed. That ties every payout to a run the
// server saw start, and (with the unique run id) to one settlement. The summary's own numbers are still checked by plausible() in player.js.
const crypto = require('crypto');
const env = require('./env');

function mac(uid, runId, key, startedAt) {
  return crypto.createHmac('sha256', env.need('RUN_TICKET_SECRET')).update([uid, runId, key, startedAt].join('|')).digest('hex');
}
function issue(o) { return o.now + '.' + mac(o.uid, o.runId, o.key, o.now); }

function forged(msg) { const e = new Error('Invalid run: ' + msg); e.code = 'forged'; e.status = 422; return e; }

// returns the start time (ms) of the run, or throws
function verify(ticket, o) {
  const m = /^(\d{10,15})\.([0-9a-f]{64})$/.exec(String(ticket || ''));
  if (!m) throw forged('ticket');
  const startedAt = Number(m[1]), want = mac(o.uid, o.runId, o.key, startedAt);
  if (!crypto.timingSafeEqual(Buffer.from(m[2], 'hex'), Buffer.from(want, 'hex'))) throw forged('ticket');
  if (startedAt > o.now + 1000) throw forged('ticket time');
  if (o.now - startedAt > o.ttlMs) { const e = new Error('This run started too long ago to count.'); e.code = 'expired'; e.status = 422; throw e; }
  return startedAt;
}

module.exports = { issue, verify };
