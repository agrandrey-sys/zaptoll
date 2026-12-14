import assert from 'node:assert/strict';
import test from 'node:test';
import { handleRequest } from '../src/worker.js';
import { refreshSecTickersIfStale } from '../src/edgar.js';
import { createMemoryD1 } from '../support/d1-mock.js';
import { SUBMISSION, TICKERS } from '../support/helpers.js';

function secFetch(counter, { tickersStatus = 200, subStatus = 200 } = {}) {
  return async (url) => {
    const u = new URL(url);
    if (u.hostname === 'www.sec.gov') { counter.tickers += 1; return tickersStatus === 200 ? Response.json(TICKERS) : new Response('slow down', { status: tickersStatus }); }
    if (u.hostname === 'data.sec.gov') { counter.subs += 1; return subStatus === 200 ? Response.json(SUBMISSION) : new Response('slow down', { status: subStatus }); }
    return new Response('down', { status: 503 });
  };
}

async function call(db, pathname, fetchImpl, { method = 'GET', body, headers = {} } = {}) {
  const request = new Request('https://zaptoll.com' + pathname, {
    method,
    headers: { 'cf-connecting-ip': '203.0.113.88', ...(body ? { 'content-type': 'application/json' } : {}), ...headers },
    body: body == null ? undefined : JSON.stringify(body),
  });
  const response = await handleRequest(request, { DB: db, ZAPTOLL_SANDBOX_TOPUP: '1', ZAPTOLL_RATE_LIMIT_PER_MIN: '5000', ZAPTOLL_KEY_CREATE_PER_HOUR: '5000' }, { fetchImpl, resolveImpl: async () => ['93.184.216.34'] });
  return { status: response.status, json: await response.json() };
}

test('records_entity caches the SEC company list and filer profile in D1', async () => {
  const db = createMemoryD1();
  const counter = { tickers: 0, subs: 0 };
  const ok = secFetch(counter);
  const created = await call(db, '/v1/keys', ok, { method: 'POST', body: { label: 'sec' } });
  const auth = { authorization: 'Bearer ' + created.json.api_key };
  const first = await call(db, '/v1/records/entity?ticker=AAPL', ok, { headers: auth });
  assert.equal(first.status, 200);
  assert.equal(first.json.matches[0].name, 'Apple Inc.');
  const second = await call(db, '/v1/records/entity?ticker=AAPL', ok, { headers: auth });
  assert.equal(second.status, 200);
  assert.deepEqual(counter, { tickers: 1, subs: 1 }, 'second call served from D1, no SEC requests');
  const row = db.sqlite.prepare("SELECT COUNT(*) AS n FROM cache_entries").get();
  assert.equal(row.n, 2);
  // SEC now throttles every request; stale profile is still served after the TTL.
  db.sqlite.prepare("UPDATE cache_entries SET updated_at = 0 WHERE key LIKE 'sec:entity:%'").run();
  const limited = secFetch(counter, { tickersStatus: 429, subStatus: 429 });
  const third = await call(db, '/v1/records/entity?ticker=AAPL', limited, { headers: auth });
  assert.equal(third.status, 200);
  assert.equal(third.json.matches[0].name, 'Apple Inc.');
});

test('records_entity refunds when SEC throttles and nothing is cached', async () => {
  const db = createMemoryD1();
  const counter = { tickers: 0, subs: 0 };
  const limited = secFetch(counter, { tickersStatus: 429 });
  const created = await call(db, '/v1/keys', limited, { method: 'POST', body: { label: 'sec2' } });
  const auth = { authorization: 'Bearer ' + created.json.api_key };
  const res = await call(db, '/v1/records/entity?ticker=AAPL', limited, { headers: auth });
  assert.equal(res.status, 503);
  assert.equal(counter.tickers, 2, 'one retry after backoff');
  const wallet = await call(db, '/v1/wallet', limited, { headers: auth });
  assert.equal(wallet.json.balance_credits, created.json.balance_credits);
});

test('cron refresh fills the SEC company list once and skips while fresh', async () => {
  const db = createMemoryD1();
  const counter = { tickers: 0, subs: 0 };
  const fetchImpl = secFetch(counter);
  const first = await refreshSecTickersIfStale({ db, fetchImpl, userAgent: 'test test@example.com', force: true });
  assert.equal(first.refreshed, true);
  const second = await refreshSecTickersIfStale({ db, fetchImpl, userAgent: 'test test@example.com', now: Date.now() + 11 * 60 * 1000 });
  assert.equal(second.reason, 'fresh');
  const failing = await refreshSecTickersIfStale({ db, fetchImpl: secFetch(counter, { tickersStatus: 500 }), userAgent: 'x', force: true });
  assert.equal(failing.refreshed, false);
  assert.equal(counter.tickers, 2);
});
