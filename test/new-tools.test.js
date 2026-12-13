import assert from 'node:assert/strict';
import test from 'node:test';
import { cacheClear } from '../src/cache.js';
import { handleRequest } from '../src/worker.js';
import { parseSearchArgs, searchProviderOrder } from '../src/search.js';
import { parseTickers } from '../src/quotes.js';
import { createMemoryD1 } from '../support/d1-mock.js';

function yahooBody(symbol) {
  return {
    chart: {
      result: [{
        meta: {
          currency: 'USD', symbol, fullExchangeName: 'NasdaqGS', longName: symbol + ' Inc.',
          regularMarketPrice: 110, chartPreviousClose: 100, regularMarketDayHigh: 112, regularMarketDayLow: 99,
          regularMarketVolume: 1234567, regularMarketTime: 1797022801,
        },
      }],
    },
  };
}

function makeFetch(calls = []) {
  return async (url, init = {}) => {
    const u = new URL(url);
    calls.push(u.hostname + u.pathname);
    if (u.hostname === 'query1.finance.yahoo.com') {
      const symbol = decodeURIComponent(u.pathname.split('/').pop());
      if (symbol === 'ZZZZ') return Response.json({ chart: { result: null, error: { code: 'Not Found' } } });
      if (symbol === 'LIMIT') return new Response('slow down', { status: 429 });
      return Response.json(yahooBody(symbol));
    }
    if (u.hostname === 'finnhub.io') {
      return Response.json({ c: 50, d: 1, dp: 2.04, h: 51, l: 48, o: 49, pc: 49, t: 1797022801 });
    }
    if (u.hostname === 'api.tavily.com') {
      assert.equal(init.method, 'POST');
      assert.match(init.headers.authorization, /^Bearer tvly-test/);
      return Response.json({ results: [
        { title: 'MCP <b>docs</b>', url: 'https://modelcontextprotocol.io/', content: 'An open protocol.' },
        { title: 'Dup', url: 'https://modelcontextprotocol.io/', content: 'dup' },
        { title: 'Bad', url: 'javascript:alert(1)', content: 'x' },
      ] });
    }
    if (u.hostname === 'en.wikipedia.org') {
      if (u.searchParams.get('srsearch') === 'nothing here') return Response.json({ query: { search: [] } });
      return Response.json({ query: { search: [{ title: 'Model Context Protocol', snippet: 'The <span>Model</span> protocol' }] } });
    }
    return new Response('nope', { status: 503 });
  };
}

async function setup(extraEnv = {}, fetchImpl = makeFetch()) {
  cacheClear();
  const db = createMemoryD1();
  const env = { DB: db, ZAPTOLL_SANDBOX_TOPUP: '1', ZAPTOLL_RATE_LIMIT_PER_MIN: '5000', ZAPTOLL_KEY_CREATE_PER_HOUR: '5000', ZAPTOLL_STARTER_CREDITS: '5000', ...extraEnv };
  const call = async (path, init = {}) => {
    const res = await handleRequest(new Request('https://zaptoll.com' + path, init), env, { fetchImpl, resolveImpl: async () => ['93.184.216.34'] });
    return { status: res.status, json: await res.json().catch(() => null) };
  };
  const created = await call('/v1/keys', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"label":"t"}' });
  const headers = { authorization: 'Bearer ' + created.json.api_key };
  return { call, headers };
}

async function mcpCall(call, headers, name, args) {
  const res = await call('/mcp', {
    method: 'POST',
    headers: { ...headers, 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  });
  const result = res.json.result;
  return { isError: result.isError, payload: result.isError ? result.content[0].text : JSON.parse(result.content[0].text) };
}

test('parseTickers validates, merges duplicates, and caps at five', () => {
  assert.deepEqual(parseTickers('aapl, MSFT aapl'), ['AAPL', 'MSFT']);
  assert.deepEqual(parseTickers(['brk.b']), ['BRK-B']);
  assert.throws(() => parseTickers(''), /tickers is required/);
  assert.throws(() => parseTickers('AAPL;DROP'), /Invalid ticker/);
  assert.throws(() => parseTickers('A,B,C,D,E,F'), /at most 5/);
});

test('parseSearchArgs validates query and count', () => {
  assert.deepEqual(parseSearchArgs({ query: '  hello   world ' }), { query: 'hello world', count: 5 });
  assert.throws(() => parseSearchArgs({ query: 'x' }), /query is required/);
  assert.throws(() => parseSearchArgs({ query: 'okay', count: 11 }), /count must be/);
  assert.throws(() => parseSearchArgs({ query: 'okay', count: 'abc' }), /count must be/);
});

test('search providers follow configured keys and always end with the keyless fallback', () => {
  assert.deepEqual(searchProviderOrder({}), ['wikipedia']);
  assert.deepEqual(searchProviderOrder({ tavilyKey: 'a', braveKey: 'b' }), ['tavily', 'brave', 'wikipedia']);
  assert.deepEqual(searchProviderOrder({ serperKey: 's', braveKey: 'b', searchProviders: 'brave,serper' }), ['brave', 'serper', 'wikipedia']);
});

test('stock_quote over MCP and REST returns delayed quotes, charges 3 credits, and caches', async () => {
  const calls = [];
  const { call, headers } = await setup({}, makeFetch(calls));
  const mcp = await mcpCall(call, headers, 'stock_quote', { tickers: 'AAPL,MSFT' });
  assert.equal(mcp.isError, false);
  assert.equal(mcp.payload.credits_charged, 3);
  assert.equal(mcp.payload.balance_credits, 4997);
  assert.equal(mcp.payload.delayed, true);
  assert.match(mcp.payload.note, /delayed/i);
  const [aapl] = mcp.payload.quotes;
  assert.equal(aapl.symbol, 'AAPL');
  assert.equal(aapl.price, 110);
  assert.equal(aapl.change, 10);
  assert.equal(aapl.change_pct, 10);
  assert.equal(aapl.day_high, 112);
  assert.equal(aapl.day_low, 99);
  assert.equal(aapl.volume, 1234567);
  assert.equal(aapl.market_time, '2026-12-11T21:00:01.000Z');
  assert.equal(aapl.source, 'yahoo_finance');
  assert.equal(calls.length, 2);

  const rest = await call('/v1/stocks/quote?tickers=aapl', { headers });
  assert.equal(rest.status, 200);
  assert.equal(rest.json.credits_charged, 3);
  assert.equal(rest.json.quotes[0].symbol, 'AAPL');
  assert.equal(calls.length, 2, 'the 30-second cache served the repeat quote');
});

test('stock_quote warns on unknown tickers, refunds when nothing resolves, and refunds on provider rate limits', async () => {
  const { call, headers } = await setup();
  const partial = await mcpCall(call, headers, 'stock_quote', { tickers: 'AAPL,ZZZZ' });
  assert.equal(partial.isError, false);
  assert.equal(partial.payload.quotes.length, 1);
  assert.match(partial.payload.warnings[0], /ZZZZ/);

  const none = await call('/v1/stocks/quote?tickers=ZZZZ', { headers });
  assert.equal(none.status, 404);
  assert.equal(none.json.error.credits_charged, 0);

  const limited = await call('/v1/stocks/quote?tickers=LIMIT', { headers });
  assert.equal(limited.status, 503);
  assert.equal(limited.json.error.code, 'upstream_rate_limited');
  assert.equal(limited.json.error.credits_charged, 0);

  const bad = await call('/v1/stocks/quote?tickers=A;B', { headers });
  assert.equal(bad.status, 400);
  const wallet = await call('/v1/wallet', { headers });
  assert.equal(wallet.json.balance_credits, 4997, 'only the one successful quote was charged');
});

test('stock_quote falls back to Finnhub when Yahoo is down and a key is configured', async () => {
  const fetchImpl = async (url, init) => {
    const u = new URL(url);
    if (u.hostname === 'query1.finance.yahoo.com') return new Response('blocked', { status: 403 });
    return makeFetch()(url, init);
  };
  const { call, headers } = await setup({ FINNHUB_API_KEY: 'fh-test' }, fetchImpl);
  const res = await call('/v1/stocks/quote?tickers=AAPL', { headers });
  assert.equal(res.status, 200);
  assert.equal(res.json.quotes[0].source, 'finnhub');
  assert.equal(res.json.quotes[0].change_pct, 2.04);
  assert.equal(res.json.quotes[0].volume, null);

  const noKey = await setup({}, fetchImpl);
  const failed = await noKey.call('/v1/stocks/quote?tickers=AAPL', { headers: noKey.headers });
  assert.equal(failed.status, 502);
  assert.equal(failed.json.error.credits_charged, 0);
});

test('web_search uses the keyed provider, cleans results, and charges 10 credits', async () => {
  const { call, headers } = await setup({ TAVILY_API_KEY: 'tvly-test-key' });
  const out = await mcpCall(call, headers, 'web_search', { query: 'model context protocol', count: 3 });
  assert.equal(out.isError, false);
  assert.equal(out.payload.provider, 'tavily');
  assert.equal(out.payload.credits_charged, 10);
  assert.equal(out.payload.result_count, 1);
  assert.deepEqual(out.payload.results[0], { title: 'MCP docs', url: 'https://modelcontextprotocol.io/', snippet: 'An open protocol.' });
  assert.equal(out.payload.note, undefined);

  const rest = await call('/v1/web/search?q=model+context+protocol&count=3', { headers });
  assert.equal(rest.status, 200);
  assert.equal(rest.json.cached, true);
  assert.equal(rest.json.credits_charged, 10);
});

test('web_search falls back to the keyless provider with an honest note, and does not charge for no results', async () => {
  const { call, headers } = await setup();
  const out = await mcpCall(call, headers, 'web_search', { query: 'model context protocol' });
  assert.equal(out.payload.provider, 'wikipedia');
  assert.match(out.payload.note, /encyclopedia/i);
  assert.equal(out.payload.credits_charged, 0);
  assert.equal(out.payload.charge_free, undefined);
  assert.equal(out.payload.results[0].url, 'https://en.wikipedia.org/wiki/Model_Context_Protocol');
  assert.equal(out.payload.results[0].snippet, 'The Model protocol');

  const none = await call('/v1/web/search?q=nothing+here', { headers });
  assert.equal(none.status, 404);
  assert.equal(none.json.error.code, 'no_results');
  assert.equal(none.json.error.credits_charged, 0);

  const bad = await call('/v1/web/search?q=a', { headers });
  assert.equal(bad.status, 400);
  const wallet = await call('/v1/wallet', { headers });
  assert.equal(wallet.json.balance_credits, 5000, 'the Wikipedia fallback is free');
});

test('web_search and stock_quote need a key and are priced in /v1/pricing', async () => {
  const { call } = await setup();
  const denied = await call('/v1/web/search?q=hello');
  assert.equal(denied.status, 401);
  const pricing = await call('/v1/pricing');
  const tools = Object.fromEntries(pricing.json.tools.map((t) => [t.id, t.credits]));
  assert.equal(tools['web.search'], 10);
  assert.equal(tools['stock.quote'], 3);
});

test('a Tavily quota or 429 error falls back to Wikipedia and charges 0', async () => {
  for (const status of [429, 432]) {
    const fetchImpl = async (url, init) => {
      const u = new URL(url);
      if (u.hostname === 'api.tavily.com') return new Response('{"detail":{"error":"usage limit"}}', { status });
      return makeFetch()(url, init);
    };
    const { call, headers } = await setup({ TAVILY_API_KEY: 'tvly-test-key' }, fetchImpl);
    const out = await mcpCall(call, headers, 'web_search', { query: 'best mcp servers for finance' });
    assert.equal(out.isError, false);
    assert.equal(out.payload.provider, 'wikipedia');
    assert.equal(out.payload.credits_charged, 0);
    const wallet = await call('/v1/wallet', { headers });
    assert.equal(wallet.json.balance_credits, 5000);
  }
});
