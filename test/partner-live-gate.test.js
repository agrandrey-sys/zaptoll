import assert from 'node:assert/strict';
import test from 'node:test';
import { handleRequest } from '../src/worker.js';
import { PARTNER_LIVE_RELEASE, partnerLiveBlockReason } from '../src/partner-gate.js';
import { createMemoryD1 } from '../support/d1-mock.js';

test('the committed release keeps paid partner live mode locked', () => {
  assert.equal(PARTNER_LIVE_RELEASE.approved, false);
  assert.ok(Object.isFrozen(PARTNER_LIVE_RELEASE));
  assert.equal(partnerLiveBlockReason({ ZAPTOLL_PARTNER_MODE: 'live' }), 'partner_live_not_released');
  assert.equal(partnerLiveBlockReason({ ZAPTOLL_PARTNER_MODE: 'live', ZAPTOLL_PARTNER_TERMS_VERSION: '2026-12-14' }), 'partner_live_not_released');
  assert.equal(partnerLiveBlockReason({ ZAPTOLL_PARTNER_MODE: 'test' }), 'partner_mode_not_live');
  const approved = { approved: true, termsVersion: 'v1' };
  assert.equal(partnerLiveBlockReason({ ZAPTOLL_PARTNER_MODE: 'live', ZAPTOLL_PARTNER_TERMS_VERSION: 'v0' }, approved), 'partner_terms_version_mismatch');
  assert.equal(partnerLiveBlockReason({ ZAPTOLL_PARTNER_MODE: 'live', ZAPTOLL_PARTNER_TERMS_VERSION: 'v1' }, approved), null);
});

test('production exposes no partner tools even with ZAPTOLL_PARTNER_MODE=live and a terms version', async () => {
  const db = createMemoryD1();
  let upstream = 0;
  const env = { DB: db, ZAPTOLL_PARTNER_MODE: 'live', ZAPTOLL_PARTNER_TERMS_VERSION: '2026-12-14', ZAPTOLL_SHARED_SECRET: 'x', SLIPCHECK_LIVE: 'true', ZAPTOLL_STARTER_CREDITS: '5000', ZAPTOLL_KEY_CREATE_PER_HOUR: '100' };
  const call = (path, init = {}) => handleRequest(new Request('https://zaptoll.com' + path, { headers: { 'cf-connecting-ip': '203.0.113.7', 'content-type': 'application/json', ...(init.headers || {}) }, ...init }), env, { fetchImpl: async () => { upstream += 1; return new Response('no', { status: 503 }); } });
  const key = await (await call('/v1/keys', { method: 'POST', body: '{}' })).json();
  const auth = { authorization: 'Bearer ' + key.api_key };
  for (const path of ['/v1/slipcheck', '/v1/fieldpanel/customer-panel-test-120']) {
    const res = await call(path, { method: 'POST', headers: auth, body: '{}' });
    assert.ok(res.status >= 400 && res.status < 500, path + ' ' + res.status);
  }
  const list = await (await call('/mcp', { method: 'POST', headers: auth, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) })).json();
  assert.equal(list.result.tools.some((t) => /slipcheck|fieldpanel|customer_panel/i.test(t.name)), false);
  const wallet = await (await call('/v1/balance', { headers: auth })).json();
  assert.equal(wallet.balance_credits, 5000);
  assert.equal(upstream, 0);
});
