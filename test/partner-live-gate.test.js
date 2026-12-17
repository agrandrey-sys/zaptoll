import assert from 'node:assert/strict';
import test from 'node:test';
import { handleRequest } from '../src/worker.js';
import { PARTNER_LIVE_RELEASE, customerReference, partnerConfigFromEnv, partnerLiveBlockReason } from '../src/partner-tools.js';
import { createMemoryD1 } from '../support/d1-mock.js';

// Paid partner live mode must not be reachable from environment variables alone.

test('the committed release gate is closed', () => {
  // Flipping this is a release decision (counsel-approved partner terms plus
  // Andrey's written approval). Update this test in the same reviewed commit.
  assert.equal(PARTNER_LIVE_RELEASE.approved, false);
  assert.equal(PARTNER_LIVE_RELEASE.termsVersion, null);
  assert.ok(Object.isFrozen(PARTNER_LIVE_RELEASE));
});

test('ZAPTOLL_PARTNER_MODE=live alone, or with any terms version, stays blocked', () => {
  for (const env of [
    { ZAPTOLL_PARTNER_MODE: 'live' },
    { ZAPTOLL_PARTNER_MODE: 'LIVE', SLIPCHECK_LIVE: 'true' },
    { ZAPTOLL_PARTNER_MODE: 'live', ZAPTOLL_PARTNER_TERMS_VERSION: '2026-12-14' },
    { ZAPTOLL_PARTNER_MODE: 'live', ZAPTOLL_PARTNER_TERMS_VERSION: 'null' },
    { ZAPTOLL_PARTNER_MODE: 'live', PARTNER_LIVE_APPROVED: 'true', LEGAL_APPROVED: 'true' },
  ]) {
    const cfg = partnerConfigFromEnv(env);
    assert.equal(cfg.mode, 'live_blocked', JSON.stringify(env));
    assert.equal(cfg.liveBlocked, 'release_gate_closed');
  }
});

test('an approved release still needs the matching terms version on the Worker', () => {
  const release = { approved: true, termsVersion: 'partner-2027-01-15' };
  assert.equal(partnerLiveBlockReason({}, release), 'terms_version_mismatch');
  assert.equal(partnerLiveBlockReason({ ZAPTOLL_PARTNER_TERMS_VERSION: 'other' }, release), 'terms_version_mismatch');
  assert.equal(partnerLiveBlockReason({ ZAPTOLL_PARTNER_TERMS_VERSION: 'partner-2027-01-15' }, release), null);
  assert.equal(partnerLiveBlockReason({ ZAPTOLL_PARTNER_TERMS_VERSION: 'x' }, { approved: true, termsVersion: null }), 'release_gate_closed');
  assert.equal(partnerConfigFromEnv({ ZAPTOLL_PARTNER_MODE: 'live', ZAPTOLL_PARTNER_TERMS_VERSION: 'partner-2027-01-15' }, release).mode, 'live');
  assert.equal(partnerConfigFromEnv({ ZAPTOLL_PARTNER_MODE: 'test' }).mode, 'test');
});

test('a fully configured live Worker refuses partner calls before charging, on every host', async () => {
  const db = createMemoryD1();
  const env = {
    DB: db,
    ZAPTOLL_RATE_LIMIT_PER_MIN: '5000',
    ZAPTOLL_KEY_CREATE_PER_HOUR: '5000',
    ZAPTOLL_STARTER_CREDITS: '30000',
    ZAPTOLL_PARTNER_MODE: 'live',
    ZAPTOLL_PARTNER_TERMS_VERSION: '2026-12-14',
    SLIPCHECK_LIVE: 'true',
    ZAPTOLL_SHARED_SECRET: 'gate-test-secret-gate-test-secret',
    FIELDPANEL_ORIGIN: 'https://fieldpanel.test',
    SLIPCHECK_URL: 'https://slipcheck.test',
  };
  let upstreamCalls = 0;
  const deps = { fetchImpl: async () => { upstreamCalls += 1; return new Response('{}', { status: 200 }); } };
  const created = await (await handleRequest(new Request('https://zaptoll.com/v1/keys', { method: 'POST' }), env, deps)).json();
  const auth = 'Bearer ' + created.api_key;
  const panel = { stimulus_type: 'headline_ab', audience: 'US adults who read market news', variants: [{ id: 'A', text: 'Get the report before the open' }, { id: 'B', text: 'Morning report with five tickers' }] };
  for (const host of ['https://zaptoll.com', 'https://api.zaptoll.com', 'https://zaptoll-partner-test.zaptoll.workers.dev']) {
    for (const [p, body] of [['/v1/fieldpanel/customer-panel-test-120', panel], ['/v1/slipcheck', { image_base64: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=' }]]) {
      const res = await handleRequest(new Request(host + p, { method: 'POST', headers: { authorization: auth, 'content-type': 'application/json' }, body: JSON.stringify(body) }), env, deps);
      const json = await res.json();
      assert.equal(res.status, 403, host + p);
      assert.equal(json.error.code, 'partner_live_not_released');
    }
    const mcp = await handleRequest(new Request(host + '/mcp', { method: 'POST', headers: { authorization: auth, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'customer_panel_test_120', arguments: panel } }) }), env, deps);
    const text = JSON.stringify(await mcp.json());
    assert.match(text, /partner_live_not_released|locked in code/);
  }
  assert.equal(upstreamCalls, 0);
  const wallet = await (await handleRequest(new Request('https://zaptoll.com/v1/wallet', { headers: { authorization: auth } }), env, deps)).json();
  assert.equal(wallet.balance_credits, 30000);
});

test('the Slipcheck customer reference is stable per key, different across keys, and hides the key id', async () => {
  const a1 = await customerReference('s3cret', 'key_A');
  const a2 = await customerReference('s3cret', 'key_A');
  const b = await customerReference('s3cret', 'key_B');
  assert.match(a1, /^[0-9a-f]{32}$/);
  assert.equal(a1, a2);
  assert.notEqual(a1, b);
  assert.equal(a1.includes('key_A'), false);
  assert.notEqual(await customerReference('other-secret', 'key_A'), a1);
  assert.equal(await customerReference('', 'key_A'), null);
});
