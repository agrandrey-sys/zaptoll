import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { handleRequest } from '../src/worker.js';
import { isBlockedIp } from '../src/edge-ssrf.js';
import { createMemoryD1 } from '../support/d1-mock.js';
import { HTML_FIXTURE, SUBMISSION, TICKERS } from '../support/helpers.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

function sign(secret, raw, timestamp = Math.floor(Date.now() / 1000)) {
  const digest = createHmac('sha256', secret).update(`${timestamp}.${raw}`).digest('hex');
  return `t=${timestamp},v1=${digest}`;
}

function pageFetch(url) {
  const parsed = new URL(url);
  if (parsed.hostname === 'api.exchange.coinbase.com') {
    const symbol = decodeURIComponent(parsed.pathname.split('/')[2] || '').replace('-USD', '');
    const prices = { BTC: 100, ETH: 10, SOL: 1 };
    if (!prices[symbol]) return new Response('missing', { status: 404 });
    const last = prices[symbol];
    return Response.json({ open: String(last - 1), high: String(last), low: String(last - 2), last: String(last), volume: '4' });
  }
  if (parsed.hostname === 'www.sec.gov') return Response.json(TICKERS);
  if (parsed.hostname === 'data.sec.gov') return Response.json(SUBMISSION);
  if (parsed.hostname === 'api.stripe.com') {
    return Response.json({ id: 'cs_edge', url: 'https://checkout.stripe.test/cs_edge' });
  }
  if (parsed.hostname === 'example.com' && parsed.pathname.includes('bounce')) {
    return new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/' } });
  }
  if (parsed.hostname === 'example.com') {
    return new Response(HTML_FIXTURE, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });
  }
  return new Response('down', { status: 503 });
}

function assets() {
  return {
    async fetch(request) {
      const name = new URL(request.url).pathname === '/' ? 'index.html' : new URL(request.url).pathname.slice(1);
      const file = path.join(root, 'public', name);
      const type = name.endsWith('.css') ? 'text/css' : name.endsWith('.js') ? 'text/javascript' : 'text/html; charset=utf-8';
      return new Response(readFileSync(file), { headers: { 'content-type': type } });
    },
  };
}

function testEnv(db, extra = {}) {
  return {
    DB: db,
    ZAPTOLL_SANDBOX_TOPUP: '1',
    ZAPTOLL_RATE_LIMIT_PER_MIN: '5000',
    ZAPTOLL_KEY_CREATE_PER_HOUR: '5000',
    ZAPTOLL_STARTER_CREDITS: '5000',
    ZAPTOLL_PUBLIC_URL: 'https://zaptoll.com',
    ASSETS: assets(),
    ...extra,
  };
}

async function call(db, pathname, { method = 'GET', body, headers = {}, env = {}, deps } = {}) {
  const request = new Request(`https://zaptoll.com${pathname}`, {
    method,
    headers: {
      'cf-connecting-ip': '203.0.113.10',
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...headers,
    },
    body: body == null ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)),
  });
  const response = await handleRequest(request, testEnv(db, env), {
    fetchImpl: pageFetch,
    resolveImpl: async (host) => (host === 'rebind.test' ? ['10.1.1.1'] : ['93.184.216.34']),
    ...deps,
  });
  const text = await response.text();
  let json = null;
  try { json = JSON.parse(text); } catch { json = null; }
  return { status: response.status, json, text, headers: response.headers };
}

test('edge SSRF blocks private addresses', () => {
  for (const ip of ['127.0.0.1', '10.0.0.1', '192.168.1.1', '172.16.0.1', '169.254.169.254', '::1', 'fd00::1', '::ffff:127.0.0.1']) {
    assert.equal(isBlockedIp(ip), true, ip);
  }
  assert.equal(isBlockedIp('93.184.216.34'), false);
  assert.equal(isBlockedIp('8.8.8.8'), false);
});

test('worker issues keys, meters calls, refunds, and serves the playground', async () => {
  const db = createMemoryD1();
  const home = await call(db, '/');
  assert.equal(home.status, 200);
  assert.match(home.text, /ZapToll/);
  assert.match(home.text, /zaptoll\.com/);
  assert.match(home.text, /zaptoll\.ai/);

  const health = await call(db, '/health');
  assert.equal(health.json.ok, true);
  assert.equal(health.json.service, 'zaptoll');
  assert.equal(health.json.runtime, 'cloudflare-workers');

  const config = await call(db, '/v1/config');
  assert.equal(config.json.sandbox_topup, true);
  assert.equal(config.json.base_url, 'https://zaptoll.com');
  assert.equal(config.json.starter_credits, 5000);

  const created = await call(db, '/v1/keys', { method: 'POST', body: { label: 'edge' } });
  assert.equal(created.status, 201);
  assert.match(created.json.api_key, /^zt_live_/);
  assert.equal(created.json.balance_credits, 5000);
  const stored = db.sqlite.prepare('SELECT key_hash, key_prefix FROM api_keys').all();
  assert.equal(JSON.stringify(stored).includes(created.json.api_key), false);

  const auth = { authorization: `Bearer ${created.json.api_key}` };
  const balance = await call(db, '/v1/balance', { headers: auth });
  assert.equal(balance.status, 200);
  assert.equal(balance.json.balance_credits, 5000);
  assert.equal(balance.json.key_hash, undefined);

  const blocked = await call(db, '/v1/web/read', {
    method: 'POST',
    headers: auth,
    body: { url: 'http://127.0.0.1/' },
  });
  assert.equal(blocked.status, 400);
  assert.equal(blocked.json.error.code, 'ssrf_blocked');

  const rebind = await call(db, '/v1/web/read', {
    method: 'POST',
    headers: auth,
    body: { url: 'http://rebind.test/secret' },
  });
  assert.equal(rebind.status, 400);
  assert.equal(rebind.json.error.code, 'ssrf_blocked');

  const page = await call(db, '/v1/web/read', {
    method: 'POST',
    headers: auth,
    body: { url: 'https://example.com/hello' },
  });
  assert.equal(page.status, 200);
  assert.equal(page.json.credits_charged, 5);
  assert.equal(page.json.balance_credits, 4995);
  assert.match(page.json.markdown, /Hello World/);
  assert.equal(page.headers.get('x-credits-charged'), '5');

  const bounce = await call(db, '/v1/web/read', {
    method: 'POST',
    headers: auth,
    body: { url: 'https://example.com/bounce' },
  });
  assert.equal(bounce.status, 400);
  assert.equal(bounce.json.error.credits_charged, 0);
  assert.equal(bounce.json.error.balance_credits, 4995);

  const pulse = await call(db, '/v1/market/pulse?assets=BTC,ETH', { headers: auth });
  assert.equal(pulse.status, 200);
  assert.equal(pulse.json.credits_charged, 3);
  assert.deepEqual(pulse.json.crypto.map((row) => row.symbol), ['BTC', 'ETH']);

  const entity = await call(db, '/v1/records/entity?q=Apple', { headers: auth });
  assert.equal(entity.status, 200);
  assert.equal(entity.json.credits_charged, 10);
  assert.equal(entity.json.matches[0].name, 'Apple Inc.');
  assert.equal(entity.json.matches[0].filings.some((filing) => filing.form === '10-K'), true);

  const usage = await call(db, '/v1/usage?limit=10', { headers: auth });
  assert.ok(usage.json.data.some((row) => row.endpoint === '/v1/web/read' && row.status === 200 && row.credits_charged === 5));
  assert.ok(usage.json.data.some((row) => row.entry_type === 'grant' && row.credits_charged === -5000));

  const down = await call(db, '/v1/market/pulse?assets=NOPE', {
    headers: auth,
    deps: { fetchImpl: async () => new Response('no', { status: 503 }) },
  });
  assert.equal(down.status, 502);
  assert.equal(down.json.error.credits_charged, 0);
});

test('worker returns 402 without calling upstream when the balance is short', async () => {
  let fetches = 0;
  const db = createMemoryD1();
  const created = await call(db, '/v1/keys', {
    method: 'POST',
    body: { label: 'poor' },
    env: { ZAPTOLL_STARTER_CREDITS: '4' },
    headers: { 'cf-connecting-ip': '203.0.113.20' },
  });
  const denied = await call(db, '/v1/web/read', {
    method: 'POST',
    headers: { authorization: `Bearer ${created.json.api_key}` },
    body: { url: 'https://example.com/' },
    deps: {
      fetchImpl: async () => {
        fetches += 1;
        return new Response('no', { status: 200, headers: { 'content-type': 'text/html' } });
      },
    },
  });
  assert.equal(denied.status, 402);
  assert.equal(denied.json.error.credits_required, 5);
  assert.equal(denied.json.error.balance_credits, 4);
  assert.equal(fetches, 0);
});

test('stripe webhook accepts either account secret (original or Northwest), credits once per event id, and rejects others', async () => {
  const db = createMemoryD1();
  const created = await call(db, '/v1/keys', {
    method: 'POST',
    body: {},
    headers: { 'cf-connecting-ip': '203.0.113.31' },
    env: { ZAPTOLL_ENV: 'production' },
  });
  const env = { STRIPE_WEBHOOK_SECRET: 'whsec_orig', STRIPE_WEBHOOK_SECRET_NORTHWEST: 'whsec_nw', ZAPTOLL_ENV: 'production' };
  const mk = (id) => JSON.stringify({
    id,
    type: 'checkout.session.completed',
    data: { object: { id: 'cs_x', payment_status: 'paid', amount_total: 250, metadata: { key_id: created.json.key_id, credits: '2500' } } },
  });
  const evOrig = mk('evt_orig_1');
  const evNw = mk('evt_nw_1');
  const evBad = mk('evt_bad_1');
  const hdr = (secret, ev) => ({ 'stripe-signature': sign(secret, ev), 'content-type': 'application/json' });
  const hook = (ev, secret, e = env) => call(db, '/v1/billing/stripe/webhook', { method: 'POST', body: ev, headers: hdr(secret, ev), env: e });
  const a = await hook(evOrig, 'whsec_orig');
  assert.equal(a.status, 200);
  assert.equal(a.json.duplicate, false);
  assert.equal(a.json.credits, 2500);
  const b = await hook(evNw, 'whsec_nw');
  assert.equal(b.status, 200);
  assert.equal(b.json.duplicate, false);
  assert.equal(b.json.credits, 2500);
  // Replays (same event id) under either secret never credit twice.
  const a2 = await hook(evOrig, 'whsec_orig');
  assert.equal(a2.status, 200);
  assert.equal(a2.json.duplicate, true);
  assert.equal(a2.json.balance_credits, b.json.balance_credits);
  const b2 = await hook(evNw, 'whsec_nw');
  assert.equal(b2.json.duplicate, true);
  assert.equal(b2.json.balance_credits, b.json.balance_credits);
  // A secret that is neither is rejected.
  const c = await hook(evBad, 'whsec_other');
  assert.equal(c.status, 400);
  // Without the Northwest secret configured, Northwest-signed events are rejected.
  const evNw2 = mk('evt_nw_2');
  const d = await hook(evNw2, 'whsec_nw', { STRIPE_WEBHOOK_SECRET: 'whsec_orig', ZAPTOLL_ENV: 'production' });
  assert.equal(d.status, 400);
  // The Northwest secret alone is enough to configure the endpoint; the original then no longer verifies.
  const only = { STRIPE_WEBHOOK_SECRET_NORTHWEST: 'whsec_nw', ZAPTOLL_ENV: 'production' };
  const e = await hook(evNw2, 'whsec_nw', only);
  assert.equal(e.status, 200);
  const f = await hook(mk('evt_orig_2'), 'whsec_orig', only);
  assert.equal(f.status, 400);
  // With neither secret the endpoint is not configured.
  const g = await hook(mk('evt_none'), 'whsec_nw', { ZAPTOLL_ENV: 'production' });
  assert.equal(g.status, 501);
});

test('production disables sandbox top-up and webhooks verify signatures', async () => {
  const db = createMemoryD1();
  const created = await call(db, '/v1/keys', {
    method: 'POST',
    body: {},
    headers: { 'cf-connecting-ip': '203.0.113.30' },
    env: { ZAPTOLL_ENV: 'production', ZAPTOLL_SANDBOX_TOPUP: '1' },
  });
  const auth = { authorization: `Bearer ${created.json.api_key}` };
  const sandbox = await call(db, '/v1/billing/sandbox-topup', {
    method: 'POST',
    headers: auth,
    body: { amount_usd: 5 },
    env: { ZAPTOLL_ENV: 'production', ZAPTOLL_SANDBOX_TOPUP: '1' },
  });
  assert.equal(sandbox.status, 403);
  assert.equal(sandbox.json.error.code, 'sandbox_disabled');

  const event = JSON.stringify({
    id: 'evt_edge_1',
    type: 'checkout.session.completed',
    data: { object: { id: 'cs_edge', payment_status: 'paid', amount_total: 250, metadata: { key_id: created.json.key_id, credits: '2500' } } },
  });
  const bad = await call(db, '/v1/billing/stripe/webhook', {
    method: 'POST',
    body: event,
    headers: { 'stripe-signature': sign('nope', event), 'content-type': 'application/json' },
    env: { STRIPE_WEBHOOK_SECRET: 'whsec_edge', ZAPTOLL_ENV: 'production' },
  });
  assert.equal(bad.status, 400);
  const good = await call(db, '/v1/billing/stripe/webhook', {
    method: 'POST',
    body: event,
    headers: { 'stripe-signature': sign('whsec_edge', event), 'content-type': 'application/json' },
    env: { STRIPE_WEBHOOK_SECRET: 'whsec_edge', ZAPTOLL_ENV: 'production' },
  });
  assert.equal(good.status, 200);
  assert.equal(good.json.balance_credits, 7500);
  const again = await call(db, '/v1/billing/stripe/webhook', {
    method: 'POST',
    body: event,
    headers: { 'stripe-signature': sign('whsec_edge', event), 'content-type': 'application/json' },
    env: { STRIPE_WEBHOOK_SECRET: 'whsec_edge', ZAPTOLL_ENV: 'production' },
  });
  assert.equal(again.json.duplicate, true);
  assert.equal(again.json.balance_credits, 7500);

  const deposit = JSON.stringify({
    id: 'evt_usdc_edge',
    chain: 'base',
    tx_hash: '0xabc',
    amount_usd: 1,
    key_id: created.json.key_id,
    asset: 'USDC',
  });
  const paid = await call(db, '/v1/billing/usdc/webhook', {
    method: 'POST',
    body: deposit,
    headers: { 'x-zaptoll-signature': sign('usdc_edge', deposit), 'content-type': 'application/json' },
    env: { USDC_WEBHOOK_SECRET: 'usdc_edge', ZAPTOLL_ENV: 'production' },
  });
  assert.equal(paid.status, 200);
  assert.equal(paid.json.balance_credits, 8500);
  const replay = await call(db, '/v1/billing/usdc/webhook', {
    method: 'POST',
    body: deposit,
    headers: { 'x-zaptoll-signature': sign('usdc_edge', deposit), 'content-type': 'application/json' },
    env: { USDC_WEBHOOK_SECRET: 'usdc_edge', ZAPTOLL_ENV: 'production' },
  });
  assert.equal(replay.json.duplicate, true);
  assert.equal(replay.json.balance_credits, 8500);
});

test('parallel worker debits cannot overspend', async () => {
  const db = createMemoryD1();
  const created = await call(db, '/v1/keys', {
    method: 'POST',
    body: { label: 'race' },
    headers: { 'cf-connecting-ip': '203.0.113.40' },
    env: { ZAPTOLL_STARTER_CREDITS: '9' },
  });
  const responses = await Promise.all(Array.from({ length: 8 }, () => call(db, '/v1/market/pulse?assets=BTC', {
    headers: { authorization: `Bearer ${created.json.api_key}` },
  })));
  const ok = responses.filter((response) => response.status === 200).length;
  const denied = responses.filter((response) => response.status === 402).length;
  assert.equal(ok, 3);
  assert.equal(denied, 5);
  const balance = await call(db, '/v1/balance', { headers: { authorization: `Bearer ${created.json.api_key}` } });
  assert.equal(balance.json.balance_credits, 0);
});

test('streamable HTTP MCP lists tools and charges for a call', async () => {
  const db = createMemoryD1();
  const created = await call(db, '/v1/keys', {
    method: 'POST',
    body: { label: 'mcp' },
    headers: { 'cf-connecting-ip': '203.0.113.50' },
  });
  const init = await call(db, '/mcp', {
    method: 'POST',
    headers: { accept: 'application/json, text/event-stream' },
    body: { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {} } },
  });
  assert.equal(init.json.result.serverInfo.name, 'zaptoll');
  assert.equal(init.json.result.protocolVersion, '2025-03-26');
  const listed = await call(db, '/mcp', {
    method: 'POST',
    body: { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
  });
  assert.deepEqual(listed.json.result.tools.map((tool) => tool.name).sort(), ['area_demographics', 'building_permits', 'company_financials', 'crypto_quote', 'earnings_calendar', 'economic_indicator', 'fire_zone', 'flood_zone', 'fx_rate', 'insider_trades', 'insurance_estimate', 'market_pulse', 'page_read', 'page_screenshot', 'pdf_extract', 'property_lookup', 'property_risk', 'records_entity', 'sec_search', 'stock_quote', 'token_verdict', 'verify_asset', 'wallet_balance', 'weather_forecast', 'web_read', 'web_search', 'zip_housing_trends']);
  const called = await call(db, '/mcp', {
    method: 'POST',
    headers: { authorization: `Bearer ${created.json.api_key}` },
    body: { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'web_read', arguments: { url: 'https://example.com/' } } },
  });
  assert.equal(called.json.result.isError, false);
  assert.match(called.json.result.content[0].text, /Hello World/);
  assert.match(called.json.result.content[0].text, /4995/);
  const balance = await call(db, '/v1/wallet', { headers: { authorization: `Bearer ${created.json.api_key}` } });
  assert.equal(balance.json.balance_credits, 4995);
});
