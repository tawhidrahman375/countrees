'use strict';
// analytics.js before_send: auth tokens, codes and Stripe session ids must never reach PostHog.
//   npm test
const { test, describe, before } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const JWT = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjMifQ.c2lnbmF0dXJl';
let send;

before(() => {
  let cfg = null;
  const win = {
    SITE_CONFIG: { analytics: { posthog: { key: 'phc_testkey', host: 'https://eu.i.posthog.com' } } },
    Consent: { given: () => true, onChange() {} },
    posthog: { init(key, c) { cfg = c; }, has_opted_out_capturing: () => false, get_distinct_id: () => 'x' }
  };
  win.window = win;                       // like a browser: the window's properties are the script's globals
  win.document = { readyState: 'complete', addEventListener() {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'analytics.js'), 'utf8'), win);
  assert.ok(cfg && typeof cfg.before_send === 'function', 'posthog.init must be given a before_send');
  send = cfg.before_send;
});

const run = props => send({ event: 'game_started', properties: props });

describe('before_send', () => {
  test('redacts an OAuth callback hash', () => {
    const url = `https://www.countrees.org/#access_token=${JWT}&expires_at=1&provider_token=ya29.abc&refresh_token=r3fr3sh&token_type=bearer&sb=`;
    const out = run({ $current_url: url, $referrer: url }).properties;
    for (const v of [out.$current_url, out.$referrer]) {
      assert.ok(!v.includes('eyJ') && !v.includes('ya29') && !v.includes('r3fr3sh'), v);
      assert.match(v, /access_token=\[redacted\]/);
      assert.match(v, /refresh_token=\[redacted\]/);
    }
  });
  test('redacts code, error_description and the Stripe session id in the query string', () => {
    const out = run({ $current_url: 'https://www.countrees.org/?code=abc123&error_description=bad%20link&checkout=success&cs=cs_live_a1B2' }).properties;
    assert.ok(!/abc123|bad%20link|cs_live/.test(out.$current_url), out.$current_url);
    assert.match(out.$current_url, /checkout=success/);
  });
  test('redacts a bare JWT anywhere, including nested values and $set_once', () => {
    const out = send({ properties: { a: { b: ['x ' + JWT] } }, $set_once: { $initial_current_url: 'https://x/#access_token=' + JWT } });
    assert.ok(!JSON.stringify(out).includes('eyJ'));
  });
  test('leaves ordinary URLs and values alone', () => {
    const p = { $current_url: 'https://www.countrees.org/?mode=daily', $pathname: '/', score: 42, mode: 'lostsignal', ok: true };
    assert.equal(JSON.stringify(run(p).properties), JSON.stringify(p));      // JSON: objects built inside the vm have another Object prototype
  });
  test('fails closed: an event that cannot be sanitised is dropped', () => {
    const bad = { event: 'x', get properties() { throw new Error('boom'); } };
    assert.equal(send(bad), null);
  });
});
