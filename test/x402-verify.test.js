import assert from 'node:assert/strict';
import test from 'node:test';
import { handleRequest } from '../src/worker.js';
import { createMemoryD1 } from '../support/d1-mock.js';
import { cacheClear } from '../src/cache.js';
import { handleX402Verify, resetX402Caches, X402_VERIFY_PATH } from '../src/x402.js';
import { CLEAN, makeFetch, VERDICT_RPC as RPC } from '../support/verdict-fetch.js';

const BASE_PAYTO = '0x5D4e228b7664D5FbC2A6Ec85e06B22507a60602A';
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64');
const unb64 = (s) => JSON.parse(Buffer.from(s, 'base64').toString('utf8'));
const env = (db, extra = {}) => ({ DB: db, ZAPTOLL_RATE_LIMIT_PER_MIN: '5000', ZAPTOLL_PUBLIC_URL: 'https://zaptoll.com', SOLANA_RPC_URL: RPC, X402_SOLANA: 'off', X402_PAY_TO_BASE: BASE_PAYTO, ...extra });
const fresh = () => { cacheClear(); resetX402Caches(); return createMemoryD1(); };
const ADDR = '1700 Convention Center Dr, Miami Beach, FL 33139';
const config = { x402Enabled: true, x402PayTo: '', x402PayToBase: BASE_PAYTO, x402Solana: 'off', x402Facilitator: 'https://facilitator.payai.network' };
const result = { type: 'property', subject: { type: 'property' }, verdict: { level: 'clear', flags: [] }, sections: {}, sources: [], missing: [], disclaimer: 'd' };

test('x402 verify: unpaid GET is a 402 at $0.05 with the same shape as the token route, and carries HSTS', async () => {
  const e = env(fresh());
  const res = await handleRequest(new Request('https://api.zaptoll.com/x402/verify?target=' + encodeURIComponent(ADDR)), e, { fetchImpl: makeFetch({}) });
  assert.equal(res.status, 402);
  assert.equal(res.headers.get('strict-transport-security'), 'max-age=31536000; includeSubDomains');
  const reqd = unb64(res.headers.get('payment-required'));
  assert.equal(reqd.x402Version, 2);
  assert.equal(reqd.accepts[0].amount, '50000');
  assert.equal(reqd.accepts[0].network, 'eip155:8453');
  assert.equal(reqd.accepts[0].payTo, BASE_PAYTO);
  assert.match(reqd.resource.description, /verify_asset/);
  assert.equal(reqd.resource.url, 'https://api.zaptoll.com/x402/verify?target=' + encodeURIComponent(ADDR));
  const body = await res.json();
  assert.equal(body.x402Version, 1);
  assert.equal(body.price_usd, '0.05');
  assert.equal(body.accepts[0].maxAmountRequired, '50000');
  assert.match(body.how_to_pay, /\$0\.05 USDC/);
  assert.match(body.how_to_pay, /GET \/v1\/verify/);
  const head = await handleRequest(new Request('https://api.zaptoll.com/x402/verify?target=AAPL', { method: 'HEAD' }), e, { fetchImpl: makeFetch({}) });
  assert.equal(head.status, 402);
});

test('x402 verify: bad input is a free 400, and the token route keeps its $0.02 price', async () => {
  const e = env(fresh());
  const bad = await handleRequest(new Request('https://zaptoll.com/x402/verify?target=BTC'), e, { fetchImpl: makeFetch({}) });
  assert.equal(bad.status, 400);
  assert.equal(bad.headers.get('payment-required'), null);
  const none = await handleRequest(new Request('https://zaptoll.com/x402/verify'), e, { fetchImpl: makeFetch({}) });
  assert.equal(none.status, 400);
  const tok = await handleRequest(new Request('https://zaptoll.com/x402/token-verdict?address=' + CLEAN), e, { fetchImpl: makeFetch({}) });
  assert.equal(tok.status, 402);
  const t = unb64(tok.headers.get('payment-required'));
  assert.equal(t.accepts[0].amount, '20000');
  assert.doesNotMatch(t.resource.description, /verify_asset/);
  assert.equal((await tok.json()).price_usd, '0.02');
});

test('x402 verify: the manifest lists both paid routes with their own amounts', async () => {
  const e = env(fresh());
  const doc = await (await handleRequest(new Request('https://api.zaptoll.com/.well-known/x402'), e, { fetchImpl: makeFetch({}) })).json();
  assert.deepEqual(doc.resources.map((r) => r.url), ['https://api.zaptoll.com/x402/token-verdict', 'https://api.zaptoll.com/x402/verify']);
  assert.deepEqual(doc.resources.map((r) => r.accepts[0].amount), ['20000', '50000']);
  assert.equal(doc.resources[1].method, 'GET');
  const live = await handleRequest(new Request('https://api.zaptoll.com/x402/verify?target=AAPL'), e, { fetchImpl: makeFetch({}) });
  assert.deepEqual(doc.resources[1].accepts, unb64(live.headers.get('payment-required')).accepts);
  // The switch removes the route from the manifest and the route itself.
  const off = env(fresh(), { X402_VERIFY_ENABLED: 'off' });
  const doc2 = await (await handleRequest(new Request('https://api.zaptoll.com/.well-known/x402'), off, { fetchImpl: makeFetch({}) })).json();
  assert.deepEqual(doc2.resources.map((r) => r.url), ['https://api.zaptoll.com/x402/token-verdict']);
  const gone = await handleRequest(new Request('https://api.zaptoll.com/x402/verify?target=AAPL'), off, { fetchImpl: makeFetch({}) });
  assert.equal(gone.status, 404);
});

test('x402 verify: 503 when x402 is off, and a settled payment returns the check, a receipt and logs only a payer hash', async () => {
  const db = fresh();
  const off = await handleRequest(new Request('https://zaptoll.com/x402/verify?target=AAPL'), env(db, { X402_ENABLED: 'off' }), { fetchImpl: makeFetch({}) });
  assert.equal(off.status, 503);
  const st = { verify: { isValid: true, payer: '0xPayer' }, settle: { success: true, transaction: '0xTx', network: 'eip155:8453', payer: '0xPayer' } };
  const url = new URL('https://zaptoll.com/x402/verify?target=AAPL');
  const seen = [];
  const verifyImpl = async (query, ctx) => { seen.push({ query, db: ctx.db, channel: ctx.channel, order: st.facilitatorCalls?.slice() }); return result; };
  const unpaid = await handleX402Verify(new Request(url), url, { config, env: { DB: db }, fetchImpl: makeFetch(st), requestId: 'r1', verifyImpl });
  assert.equal(unpaid.status, 402);
  const accepted = unb64(unpaid.headers.get('payment-required')).accepts[0];
  const paid = await handleX402Verify(new Request(url, { headers: { 'payment-signature': b64({ x402Version: 2, accepted, payload: { signature: '0x1' } }) } }), url, { config, env: { DB: db }, fetchImpl: makeFetch(st), requestId: 'r2', verifyImpl });
  assert.equal(paid.status, 200);
  const body = await paid.json();
  assert.equal(body.paid_via, 'x402');
  assert.equal(body.price_usd, '0.05');
  assert.equal(body.transaction, '0xTx');
  assert.equal(unb64(paid.headers.get('payment-response')).transaction, '0xTx');
  assert.equal(st.lastBody.paymentRequirements.amount, '50000');
  assert.deepEqual(st.facilitatorCalls, ['/verify', '/settle']);
  assert.deepEqual(seen[0].query, { type: 'stock', ticker: 'AAPL' });
  assert.equal(seen[0].db, null); // no verdict track-record logging before the payment settles
  assert.deepEqual(seen[0].order, ['/verify']); // the check runs after verify and before settle
  const pay = await db.prepare('SELECT * FROM x402_payments').first();
  assert.equal(pay.amount_atomic, '50000');
  assert.equal(pay.resource, X402_VERIFY_PATH);
  assert.equal(pay.transaction_sig, '0xTx');
  assert.ok(!JSON.stringify(pay).includes('0xPayer'));
});

test('x402 verify: a rejected payment returns no data, and a failed check is never settled', async () => {
  const db = fresh();
  const url = new URL('https://zaptoll.com/x402/verify?target=' + encodeURIComponent(ADDR));
  const hdr = { headers: { 'payment-signature': b64({ x402Version: 2, accepted: { network: 'eip155:8453' }, payload: { signature: '0x1' } }) } };
  let ran = 0;
  const rejected = await handleX402Verify(new Request(url, hdr), url, { config, env: { DB: db }, fetchImpl: makeFetch({}), requestId: 'r', verifyImpl: async () => { ran += 1; return result; } });
  assert.equal(rejected.status, 402);
  assert.equal(ran, 0);
  assert.match((await rejected.json()).error, /not accepted/);
  const st = { verify: { isValid: true, payer: '0xP' }, settle: { success: true, transaction: '0xTx' } };
  const { HttpError } = await import('../src/errors.js');
  const failed = await handleX402Verify(new Request(url, hdr), url, { config, env: { DB: db }, fetchImpl: makeFetch(st), requestId: 'r', verifyImpl: async () => { throw new HttpError(404, 'no_match', 'No US address matched.'); } });
  assert.equal(failed.status, 404);
  assert.match((await failed.json()).error.message, /not settled/);
  assert.deepEqual(st.facilitatorCalls, ['/verify']);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM x402_payments').first()).n, 0);
  const unsettled = await handleX402Verify(new Request(url, hdr), url, { config, env: { DB: db }, fetchImpl: makeFetch({ verify: { isValid: true }, settle: { success: false, errorReason: 'boom' } }), requestId: 'r', verifyImpl: async () => result });
  assert.equal(unsettled.status, 402);
  assert.match((await unsettled.json()).error, /could not be settled/);
});
