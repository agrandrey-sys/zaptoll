import assert from 'node:assert/strict';
import test from 'node:test';
import { cacheClear } from '../src/cache.js';
import { handleRequest } from '../src/worker.js';
import { createMemoryD1 } from '../support/d1-mock.js';

function yahoo(symbol) {
  return { chart: { result: [{ meta: { currency: 'USD', symbol, fullExchangeName: 'NasdaqGS', longName: symbol + ' Inc.', regularMarketPrice: 110, chartPreviousClose: 100, regularMarketDayHigh: 112, regularMarketDayLow: 99, regularMarketVolume: 1234567, regularMarketTime: 1797022801 } }] } };
}

function makeFetch(calls) {
  return async (url) => {
    const u = new URL(url);
    calls.push(u.hostname);
    if (u.hostname === 'query1.finance.yahoo.com') return Response.json(yahoo(decodeURIComponent(u.pathname.split('/').pop())));
    if (u.hostname === 'api.exchange.coinbase.com') return Response.json({ open: '99', high: '101', low: '98', last: '100', volume: '4' });
    if (u.hostname === 'en.wikipedia.org') return Response.json({ query: { search: [{ title: 'Model Context Protocol', snippet: 'A protocol' }] } });
    if (u.hostname === 'geocoding.geo.census.gov') return Response.json({ result: { addressMatches: [] } });
    return new Response('nope', { status: 503 });
  };
}

function setup(extraEnv = {}) {
  cacheClear();
  const db = createMemoryD1();
  const calls = [];
  const env = { DB: db, ZAPTOLL_SANDBOX_TOPUP: '1', ZAPTOLL_RATE_LIMIT_PER_MIN: '5000', ZAPTOLL_KEY_CREATE_PER_HOUR: '5000', ...extraEnv };
  const call = async (path, { method = 'GET', body, ip = '198.51.100.7' } = {}) => {
    const res = await handleRequest(new Request('https://zaptoll.com' + path, {
      method,
      headers: { 'cf-connecting-ip': ip, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    }), env, { fetchImpl: makeFetch(calls), resolveImpl: async () => ['93.184.216.34'] });
    return { status: res.status, json: await res.json() };
  };
  return { call, db, calls };
}

const stock = { tool: 'stock_quote', arguments: { tickers: 'AAPL,MSFT' } };

test('demo runs without a key, shows tries left, and never touches the ledger', async () => {
  const { call, db } = setup();
  const before = await call('/v1/demo/status');
  assert.equal(before.json.remaining, 5);
  assert.equal(before.json.enabled, true);
  const res = await call('/v1/demo', { method: 'POST', body: stock });
  assert.equal(res.status, 200);
  assert.equal(res.json.demo, true);
  assert.equal(res.json.result.quotes.length, 2);
  assert.equal(res.json.remaining, 4);
  assert.equal(res.json.result.credits_charged, undefined);
  assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS n FROM ledger').get().n, 0);
  assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS n FROM api_keys').get().n, 0);
  const search = await call('/v1/demo', { method: 'POST', body: { tool: 'web_search', arguments: { query: 'model context protocol' } } });
  assert.equal(search.status, 200);
  assert.equal(search.json.result.provider, 'wikipedia');
  const market = await call('/v1/demo', { method: 'POST', body: { tool: 'market_pulse', arguments: { assets: 'btc' } } });
  assert.equal(market.status, 200);
  assert.equal(market.json.result.crypto[0].symbol, 'BTC');
});

test('demo stops after 5 tries per visitor, other visitors are unaffected', async () => {
  const { call } = setup();
  for (let i = 0; i < 5; i += 1) assert.equal((await call('/v1/demo', { method: 'POST', body: stock })).status, 200);
  const sixth = await call('/v1/demo', { method: 'POST', body: stock });
  assert.equal(sixth.status, 429);
  assert.equal(sixth.json.error.code, 'demo_limit_reached');
  assert.match(sixth.json.error.message, /free key/i);
  assert.equal((await call('/v1/demo/status')).json.remaining, 0);
  assert.equal((await call('/v1/demo', { method: 'POST', body: stock, ip: '198.51.100.99' })).status, 200);
});

test('demo global and per-tool daily caps hold across visitors', async () => {
  const { call } = setup({ DEMO_GLOBAL_DAILY: '3' });
  for (let i = 0; i < 3; i += 1) assert.equal((await call('/v1/demo', { method: 'POST', body: stock, ip: '203.0.113.' + i })).status, 200);
  const full = await call('/v1/demo', { method: 'POST', body: stock, ip: '203.0.113.50' });
  assert.equal(full.status, 429);
  assert.equal(full.json.error.code, 'demo_full');
  assert.equal((await call('/v1/demo/status')).json.demo_full_today, true);
  // A refused try does not eat the visitor's own allowance.
  assert.equal((await call('/v1/demo/status', { ip: '203.0.113.50' })).json.remaining, 5);

  const t = setup();
  for (let i = 0; i < 15; i += 1) {
    const res = await t.call('/v1/demo', { method: 'POST', body: { tool: 'web_search', arguments: { query: 'cap test ' + i } }, ip: '192.0.2.' + i });
    assert.equal(res.status, 200);
  }
  const over = await t.call('/v1/demo', { method: 'POST', body: { tool: 'web_search', arguments: { query: 'cap test again' } }, ip: '192.0.2.200' });
  assert.equal(over.json.error.code, 'demo_tool_full');
});

test('demo refuses screenshots, bad input is free, failed upstream gives the try back', async () => {
  const { call } = setup();
  const shot = await call('/v1/demo', { method: 'POST', body: { tool: 'page_screenshot', arguments: { url: 'https://example.com/' } } });
  assert.equal(shot.status, 400);
  assert.equal((await call('/v1/demo', { method: 'POST', body: { tool: 'stock_quote', arguments: { tickers: 'AAPL;DROP' } } })).status, 400);
  assert.equal((await call('/v1/demo', { method: 'POST', body: { tool: 'property_lookup', arguments: { address: 'x' } } })).status, 400);
  assert.equal((await call('/v1/demo/status')).json.remaining, 5);
  const none = await call('/v1/demo', { method: 'POST', body: { tool: 'property_lookup', arguments: { address: '1 Nowhere Rd, Atlantis, ZZ 00000' } } });
  assert.equal(none.status, 404);
  assert.equal((await call('/v1/demo/status')).json.remaining, 5, 'no-match returned the try');
});

test('demo can be switched off', async () => {
  const { call } = setup({ DEMO_DISABLED: '1' });
  assert.equal((await call('/v1/demo/status')).json.enabled, false);
  assert.equal((await call('/v1/demo', { method: 'POST', body: stock })).status, 503);
});

test('IPv6 visitors share one allowance across their /64', async () => {
  const { call } = setup();
  for (let i = 0; i < 5; i += 1) assert.equal((await call('/v1/demo', { method: 'POST', body: stock, ip: '2001:db8:1:2::' + (i + 1) })).status, 200);
  assert.equal((await call('/v1/demo', { method: 'POST', body: stock, ip: '2001:db8:1:2:ffff::9' })).status, 429);
});
