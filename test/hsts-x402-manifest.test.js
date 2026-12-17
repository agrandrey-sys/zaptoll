import assert from 'node:assert/strict';
import test from 'node:test';
import { handleRequest, HSTS_VALUE, withSecurityHeaders } from '../src/worker.js';
import { createMemoryD1 } from '../support/d1-mock.js';
import { cacheClear } from '../src/cache.js';
import { resetX402Caches, X402_REPOSITORY } from '../src/x402.js';
import { CLEAN, makeFetch, VERDICT_RPC as RPC } from '../support/verdict-fetch.js';

const BASE_PAYTO = '0x5D4e228b7664D5FbC2A6Ec85e06B22507a60602A';
const unb64 = (s) => JSON.parse(Buffer.from(s, 'base64').toString('utf8'));
const env = (db, extra = {}) => ({ DB: db, ZAPTOLL_RATE_LIMIT_PER_MIN: '5000', ZAPTOLL_PUBLIC_URL: 'https://zaptoll.com', SOLANA_RPC_URL: RPC, X402_SOLANA: 'off', X402_PAY_TO_BASE: BASE_PAYTO, ...extra });
const fresh = () => { cacheClear(); resetX402Caches(); return createMemoryD1(); };

test('HSTS: the unpaid x402 402 carries Strict-Transport-Security', async () => {
  const res = await handleRequest(new Request('https://api.zaptoll.com/x402/token-verdict?address=' + CLEAN), env(fresh()), { fetchImpl: makeFetch({}) });
  assert.equal(res.status, 402);
  assert.equal(res.headers.get('strict-transport-security'), 'max-age=31536000; includeSubDomains');
  assert.ok(res.headers.get('payment-required'));
});

test('HSTS: unpaid HEAD 402, health, pricing, 404 and errors carry it too', async () => {
  const db = fresh();
  const cases = [
    ['HEAD', '/x402/token-verdict?address=' + CLEAN, 402],
    ['GET', '/health', 200],
    ['GET', '/v1/pricing', 200],
    ['GET', '/no-such-endpoint-xyz', 404],
    ['GET', '/x402/token-verdict', 400],
  ];
  for (const [method, path, status] of cases) {
    const res = await handleRequest(new Request('https://api.zaptoll.com' + path, { method }), env(db), { fetchImpl: makeFetch({}) });
    assert.equal(res.status, status, method + ' ' + path);
    assert.equal(res.headers.get('strict-transport-security'), HSTS_VALUE, method + ' ' + path);
  }
});

test('HSTS: responses with immutable headers are copied, not dropped', async () => {
  const immutable = Response.redirect('https://zaptoll.com/', 302);
  const out = withSecurityHeaders(immutable);
  assert.equal(out.status, 302);
  assert.equal(out.headers.get('location'), 'https://zaptoll.com/');
  assert.equal(out.headers.get('strict-transport-security'), HSTS_VALUE);
});

test('/.well-known/x402 names the repository and matches the live Base offer', async () => {
  const db = fresh();
  const e = env(db);
  const wk = await handleRequest(new Request('https://api.zaptoll.com/.well-known/x402'), e, { fetchImpl: makeFetch({}) });
  assert.equal(wk.status, 200);
  assert.equal(wk.headers.get('strict-transport-security'), HSTS_VALUE);
  const doc = await wk.json();
  assert.equal(doc.repository, X402_REPOSITORY);
  assert.equal(doc.repository, 'github.com/agrandrey-sys/zaptoll');
  assert.equal(doc.x402Version, 2);
  assert.equal(doc.resources.length, 2); // token-verdict, then verify (see test/x402-verify.test.js)
  assert.equal(doc.resources[0].url, 'https://api.zaptoll.com/x402/token-verdict');
  const live = await handleRequest(new Request('https://api.zaptoll.com/x402/token-verdict?address=' + CLEAN), e, { fetchImpl: makeFetch({}) });
  const accepts = unb64(live.headers.get('payment-required')).accepts;
  assert.deepEqual(doc.resources[0].accepts, accepts);
  assert.equal(doc.resources[0].accepts[0].network, 'eip155:8453');
  assert.equal(doc.resources[0].accepts[0].payTo, BASE_PAYTO);
  assert.equal(doc.resources[0].accepts[0].amount, '20000');
});

test('/.well-known/x402 lists the route on the host it was asked on, and HEAD has no body', async () => {
  const e = env(fresh());
  const doc = await (await handleRequest(new Request('https://zaptoll.com/.well-known/x402'), e, { fetchImpl: makeFetch({}) })).json();
  assert.equal(doc.resources[0].url, 'https://zaptoll.com/x402/token-verdict');
  const head = await handleRequest(new Request('https://zaptoll.com/.well-known/x402', { method: 'HEAD' }), e, { fetchImpl: makeFetch({}) });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');
});

test('/.well-known/x402 still names the repository with no resources when x402 is off', async () => {
  const doc = await (await handleRequest(new Request('https://api.zaptoll.com/.well-known/x402'), env(fresh(), { X402_ENABLED: 'off' }), { fetchImpl: makeFetch({}) })).json();
  assert.equal(doc.repository, 'github.com/agrandrey-sys/zaptoll');
  assert.deepEqual(doc.resources, []);
});
