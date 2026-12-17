import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { handleRequest } from '../src/worker.js';
import { createMemoryD1 } from '../support/d1-mock.js';
import { cacheClear } from '../src/cache.js';
import { renderSite } from '../src/site.js';
import { resetX402Caches } from '../src/x402.js';
import { computeVerdict, parseTokenVerdictArgs, checkVerdictOutcomes, VERDICT_DISCLAIMER } from '../src/token-verdict.js';
import { CLEAN, DELEG, makeFetch, PAYTO, RISKY, VERDICT_NOW as NOW, VERDICT_RPC as RPC, WALLET } from '../support/verdict-fetch.js';

const ctx = (state) => ({ fetchImpl: makeFetch(state), config: { solanaRpcUrl: RPC }, nowMs: NOW });

test('token_verdict input is validated before any charge', () => {
  assert.equal(parseTokenVerdictArgs({ address: CLEAN }).chain, 'solana');
  assert.equal(parseTokenVerdictArgs({ address: '0x' + 'A'.repeat(40) }).chain, 'ethereum');
  assert.equal(parseTokenVerdictArgs({ address: '0x' + 'A'.repeat(40), chain: 'eth' }).address, '0x' + 'a'.repeat(40));
  assert.throws(() => parseTokenVerdictArgs({}), /address is required/);
  assert.throws(() => parseTokenVerdictArgs({ address: CLEAN, chain: 'dogechain' }), /chain must be one of/);
  assert.throws(() => parseTokenVerdictArgs({ address: 'not an address' }), /not a valid Solana address/);
  assert.throws(() => parseTokenVerdictArgs({ address: CLEAN, chain: 'base' }), /0x followed by 40 hex/);
});

test('risky Solana token: active authorities, thin liquidity, buys without sells grade F with honest gaps', async () => {
  cacheClear();
  const v = await computeVerdict(parseTokenVerdictArgs({ address: RISKY }), ctx({}));
  assert.equal(v.kind, 'token');
  assert.equal(v.grade, 'F');
  assert.ok(v.reasons.some((r) => /honeypot/.test(r)));
  assert.ok(v.reasons.some((r) => /mint new tokens/.test(r)));
  assert.ok(v.unavailable_checks.includes('sell_simulation'));
  assert.ok(v.unavailable_checks.includes('lp_locked'));
  assert.equal(v.disclaimer, VERDICT_DISCLAIMER);
  assert.match(v.disclaimer, /not financial advice/i);
  assert.equal(v.market.liquidity_usd, 5000);
  // The pool-owned account (60%) is excluded from concentration.
  assert.equal(v.token.holders.program_or_pool_held_pct, 60);
  assert.equal(v.token.holders.top1_pct, 10);
});

test('clean Solana token grades A with high confidence', async () => {
  const v = await computeVerdict(parseTokenVerdictArgs({ address: CLEAN }), ctx({}));
  assert.equal(v.grade, 'A');
  assert.equal(v.confidence, 'high');
  assert.equal(v.reasons.length, 0);
  assert.ok(v.positives.some((p) => /revoked/.test(p)));
});

test('Token-2022 permanent delegate caps the grade at F', async () => {
  const v = await computeVerdict(parseTokenVerdictArgs({ address: DELEG }), ctx({}));
  assert.equal(v.grade, 'F');
  assert.ok(v.reasons.some((r) => /permanent delegate/i.test(r)));
  assert.equal(v.token.program, 'token-2022');
});

test('empty Solana wallet is graded as a wallet with unavailable list checks', async () => {
  const v = await computeVerdict(parseTokenVerdictArgs({ address: WALLET }), ctx({}));
  assert.equal(v.kind, 'wallet');
  assert.ok(v.reasons.some((r) => /brand-new or unused/.test(r)));
  assert.ok(v.unavailable_checks.includes('scam_lists'));
  await assert.rejects(computeVerdict(parseTokenVerdictArgs({ address: WALLET, kind: 'token' }), ctx({})), (err) => err.status === 404 && err.refund === true);
});

test('EVM token: upgradeable proxy, active owner, mint and blacklist functions are flagged', async () => {
  const v = await computeVerdict(parseTokenVerdictArgs({ address: '0x' + 'b'.repeat(40), chain: 'ethereum' }), ctx({}));
  assert.equal(v.kind, 'token');
  const ids = v.checks.filter((c) => c.status === 'warn').map((c) => c.id);
  for (const id of ['proxy', 'owner', 'mint_function', 'blacklist']) assert.ok(ids.includes(id), id);
  assert.ok(v.unavailable_checks.includes('holder_concentration'));
  assert.ok(v.unavailable_checks.includes('transfer_tax'));
  const w = await computeVerdict(parseTokenVerdictArgs({ address: '0x' + 'c'.repeat(40), chain: 'ethereum' }), ctx({}));
  assert.equal(w.kind, 'wallet');
  assert.ok(w.reasons.some((r) => /never sent/.test(r)));
});

async function newKey(db, env) {
  const res = await handleRequest(new Request('https://zaptoll.com/v1/keys', { method: 'POST' }), env, { fetchImpl: makeFetch({}) });
  return (await res.json()).api_key;
}
function env(db, extra = {}) {
  return { DB: db, ZAPTOLL_RATE_LIMIT_PER_MIN: '5000', ZAPTOLL_KEY_CREATE_PER_HOUR: '5000', ZAPTOLL_STARTER_CREDITS: '5000', ZAPTOLL_PUBLIC_URL: 'https://zaptoll.com', SOLANA_RPC_URL: RPC, USDC_SOLANA_DEPOSIT_ADDRESS: PAYTO, ...extra };
}

test('REST token_verdict charges 20 credits, logs the verdict without the key id, and refunds when the RPC is down', async () => {
  cacheClear();
  const db = createMemoryD1();
  const e = env(db);
  const key = await newKey(db, e);
  const res = await handleRequest(new Request('https://zaptoll.com/v1/crypto/token-verdict?address=' + RISKY, { headers: { authorization: 'Bearer ' + key } }), e, { fetchImpl: makeFetch({}) });
  const body = await res.json();
  assert.equal(res.status, 200);
  assert.equal(body.credits_charged, 20);
  assert.equal(body.grade, 'F');
  assert.match(body.verdict_id, /^vd_/);
  const row = await db.prepare('SELECT * FROM verdicts WHERE id = ?').bind(body.verdict_id).first();
  assert.equal(row.grade, 'F');
  assert.equal(row.channel, 'credits');
  assert.equal(row.price_usd, 1);
  assert.equal(row.liquidity_usd, 5000);
  const keyRow = await db.prepare('SELECT id FROM api_keys').first();
  assert.ok(row.payer_hash && !row.payer_hash.includes(keyRow.id));
  assert.ok(!JSON.stringify(row).includes(keyRow.id));
  cacheClear();
  const down = await handleRequest(new Request('https://zaptoll.com/v1/crypto/token-verdict?address=' + CLEAN, { headers: { authorization: 'Bearer ' + key } }), e, { fetchImpl: makeFetch({ rpcDown: true }) });
  assert.equal(down.status, 502);
  assert.equal((await down.json()).error.credits_charged, 0);
  const bad = await handleRequest(new Request('https://zaptoll.com/v1/crypto/token-verdict?address=nope', { headers: { authorization: 'Bearer ' + key } }), e, { fetchImpl: makeFetch({}) });
  assert.equal(bad.status, 400);
  const wallet = await handleRequest(new Request('https://zaptoll.com/v1/wallet', { headers: { authorization: 'Bearer ' + key } }), e, { fetchImpl: makeFetch({}) });
  assert.equal((await wallet.json()).balance_credits, 4980);
});

test('scheduled outcome check marks a pulled-liquidity token as rugged after 24 hours', async () => {
  const db = createMemoryD1();
  const created = NOW - 25 * 3600e3;
  await db.prepare("INSERT INTO verdicts (id, created_at, chain, address, kind, grade, score, price_usd, liquidity_usd, pair_address, pair_chain, pair_liquidity_usd, channel) VALUES ('vd_a', ?, 'solana', ?, 'token', 'F', 20, 1, 5000, 'PairX', 'solana', 5000, 'credits')").bind(created, RISKY).run();
  await db.prepare("INSERT INTO verdicts (id, created_at, chain, address, kind, grade, score, channel) VALUES ('vd_w', ?, 'solana', ?, 'wallet', 'B', 75, 'credits')").bind(created, WALLET).run();
  await db.prepare("INSERT INTO verdicts (id, created_at, chain, address, kind, grade, score, price_usd, liquidity_usd, pair_address, pair_chain, pair_liquidity_usd, channel) VALUES ('vd_new', ?, 'solana', ?, 'token', 'A', 95, 1, 5000, 'PairY', 'solana', 5000, 'credits')").bind(NOW - 3600e3, CLEAN).run();
  const state = { outcomePairs: [{ pairAddress: 'PairX', priceUsd: '0.5', liquidity: { usd: 100 } }] };
  const summary = await checkVerdictOutcomes(db, makeFetch(state), { nowMs: NOW });
  assert.equal(summary['24h'], 2);
  const row = await db.prepare("SELECT outcome_24h_json, checked_7d_at FROM verdicts WHERE id = 'vd_a'").first();
  const o = JSON.parse(row.outcome_24h_json);
  assert.equal(o.rugged, true);
  assert.equal(o.liquidity_pulled, true);
  assert.equal(o.price_change_pct, -50);
  assert.equal(row.checked_7d_at, null);
  assert.equal(JSON.parse((await db.prepare("SELECT outcome_24h_json FROM verdicts WHERE id = 'vd_w'").first()).outcome_24h_json).status, 'no_market');
  assert.equal((await db.prepare("SELECT checked_24h_at FROM verdicts WHERE id = 'vd_new'").first()).checked_24h_at, null);
});

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64');
const unb64 = (s) => JSON.parse(Buffer.from(s, 'base64').toString('utf8'));

test('x402: 402 with requirements, free input errors, rejected and unsettled payments return no data', async () => {
  cacheClear();
  const db = createMemoryD1();
  const e = env(db, { X402_SOLANA: 'on' });
  const url = 'https://zaptoll.com/x402/token-verdict?address=' + CLEAN;
  const res = await handleRequest(new Request(url), e, { fetchImpl: makeFetch({}) });
  assert.equal(res.status, 402);
  const reqd = unb64(res.headers.get('payment-required'));
  assert.equal(reqd.x402Version, 2);
  assert.equal(reqd.accepts[0].amount, '20000');
  assert.equal(reqd.accepts[0].payTo, PAYTO);
  assert.equal(reqd.accepts[0].asset, 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v');
  assert.equal(reqd.accepts[0].network, 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp');
  assert.equal(reqd.accepts[0].extra.feePayer, 'FeePayer11111111111111111111111111111111111');
  assert.equal(reqd.extensions, undefined);
  const body = await res.json();
  assert.equal(body.x402Version, 1);
  // Terms travel with every payment-required answer (body and Link header).
  assert.equal(body.terms_url, 'https://zaptoll.com/terms');
  assert.match(body.terms_version, /^\d{4}-\d{2}-\d{2}$/);
  assert.match(body.acceptance, /accept the ZapToll Terms/);
  assert.match(res.headers.get('link'), /<https:\/\/zaptoll\.com\/terms>; rel="terms-of-service"/);
  assert.equal(body.accepts[0].maxAmountRequired, '20000');
  assert.equal(body.accepts[0].network, 'solana');
  assert.equal(body.grade, undefined);

  const bad = await handleRequest(new Request('https://zaptoll.com/x402/token-verdict?address=nope'), e, { fetchImpl: makeFetch({}) });
  assert.equal(bad.status, 400);

  const st = {};
  const rejected = await handleRequest(new Request(url, { headers: { 'payment-signature': b64({ x402Version: 2, payload: { transaction: 'x' } }) } }), e, { fetchImpl: makeFetch(st) });
  assert.equal(rejected.status, 402);
  assert.match((await rejected.json()).error, /not accepted/);
  assert.deepEqual(st.facilitatorCalls, ['/verify']);
  assert.equal(st.lastBody.paymentRequirements.amount, '20000');

  const st2 = { verify: { isValid: true, payer: 'PayerWallet' } };
  const unsettled = await handleRequest(new Request(url, { headers: { 'payment-signature': b64({ x402Version: 2, payload: { transaction: 'x' } }) } }), e, { fetchImpl: makeFetch(st2) });
  assert.equal(unsettled.status, 402);
  assert.equal((await unsettled.json()).grade, undefined);
  assert.deepEqual(st2.facilitatorCalls, ['/verify', '/settle']);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM x402_payments').first()).n, 0);
});

test('x402: a settled payment returns the verdict, a receipt header, and logs only a payer hash', async () => {
  cacheClear();
  const db = createMemoryD1();
  const e = env(db, { X402_SOLANA: 'on' });
  const st = { verify: { isValid: true, payer: 'PayerWallet' }, settle: { success: true, transaction: 'SigABC', network: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', payer: 'PayerWallet' } };
  const res = await handleRequest(new Request('https://zaptoll.com/x402/token-verdict?address=' + CLEAN, { headers: { 'x-payment': b64({ x402Version: 1, scheme: 'exact', network: 'solana', payload: { transaction: 'x' } }) } }), e, { fetchImpl: makeFetch(st) });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.grade, 'A');
  assert.equal(body.paid_via, 'x402');
  assert.equal(unb64(res.headers.get('x-payment-response')).transaction, 'SigABC');
  assert.equal(st.lastBody.x402Version, 1);
  assert.equal(st.lastBody.paymentRequirements.maxAmountRequired, '20000');
  const pay = await db.prepare('SELECT * FROM x402_payments').first();
  assert.equal(pay.transaction_sig, 'SigABC');
  assert.ok(!JSON.stringify(pay).includes('PayerWallet'));
  const v = await db.prepare('SELECT * FROM verdicts WHERE id = ?').bind(body.verdict_id).first();
  assert.equal(v.channel, 'x402');
  assert.ok(!JSON.stringify(v).includes('PayerWallet'));
  // The settled payment records Terms acceptance against a payer hash, never the address.
  const tos = await db.prepare("SELECT * FROM terms_acceptances WHERE subject_type = 'x402_payer'").all();
  assert.equal(tos.results.length, 1);
  assert.equal(tos.results[0].method, 'x402_payment');
  assert.ok(!JSON.stringify(tos.results).includes('PayerWallet'));
  assert.equal(body.terms.terms_url, 'https://zaptoll.com/terms');
});

test('sandbox top-up is off unless explicitly enabled, and the 402 hint points to real top-ups', async () => {
  const db = createMemoryD1();
  const e = env(db, { ZAPTOLL_STARTER_CREDITS: '10' });
  const key = await newKey(db, e);
  const sb = await handleRequest(new Request('https://zaptoll.com/v1/billing/sandbox-topup', { method: 'POST', headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' }, body: '{"credits":100}' }), e, { fetchImpl: makeFetch({}) });
  assert.equal(sb.status, 403);
  const cfg = await (await handleRequest(new Request('https://zaptoll.com/v1/config'), e)).json();
  assert.equal(cfg.sandbox_topup, false);
  const poor = await handleRequest(new Request('https://zaptoll.com/v1/crypto/token-verdict?address=' + CLEAN, { headers: { authorization: 'Bearer ' + key } }), e, { fetchImpl: makeFetch({}) });
  assert.equal(poor.status, 402);
  const err = (await poor.json()).error;
  assert.equal(err.topup, '/v1/billing/stripe/checkout');
  assert.equal(err.topup_usdc, '/v1/billing/usdc');
  const prodEnv = env(createMemoryD1(), { ZAPTOLL_ENV: 'production', ZAPTOLL_SANDBOX_TOPUP: '1' });
  assert.equal((await (await handleRequest(new Request('https://zaptoll.com/v1/config'), prodEnv)).json()).sandbox_topup, false);
});

test('deep health and admin metrics expose counts only', async () => {
  const db = createMemoryD1();
  const token = 'metrics-test-token';
  const e = env(db, { METRICS_TOKEN_SHA256: createHash('sha256').update(token).digest('hex') });
  const key = await newKey(db, e);
  cacheClear();
  await handleRequest(new Request('https://zaptoll.com/v1/crypto/token-verdict?address=' + RISKY, { headers: { authorization: 'Bearer ' + key } }), e, { fetchImpl: makeFetch({}) });
  const h = await handleRequest(new Request('https://zaptoll.com/health/deep'), e, { fetchImpl: makeFetch({}) });
  const hb = await h.json();
  assert.equal(h.status, 200);
  assert.equal(hb.checks.d1.ok, true);
  assert.equal(hb.checks.solana_rpc.ok, true);
  assert.ok(!JSON.stringify(hb).includes('api-key'));
  const denied = await handleRequest(new Request('https://zaptoll.com/v1/admin/metrics'), e);
  assert.equal(denied.status, 401);
  const wrong = await handleRequest(new Request('https://zaptoll.com/v1/admin/metrics', { headers: { authorization: 'Bearer nope' } }), e);
  assert.equal(wrong.status, 401);
  const m = await handleRequest(new Request('https://zaptoll.com/v1/admin/metrics?days=7', { headers: { authorization: 'Bearer ' + token } }), e);
  const mb = await m.json();
  assert.equal(m.status, 200);
  assert.equal(mb.paid_calls_total, 1);
  assert.equal(mb.unique_paying_keys, 1);
  assert.equal(mb.verdicts.total, 1);
  assert.equal(mb.calls_by_endpoint[0].endpoint, '/v1/crypto/token-verdict');
  const keyRow = await db.prepare('SELECT id FROM api_keys').first();
  assert.ok(!JSON.stringify(mb).includes(keyRow.id));
});

test('DexScreener rate limited: stale cache is used and labelled, otherwise market checks are unavailable and the grade is capped', async () => {
  cacheClear();
  const db = createMemoryD1();
  const fresh = await computeVerdict(parseTokenVerdictArgs({ address: CLEAN }), { ...ctx({}), cacheDb: db });
  assert.equal(fresh.market.source, 'dexscreener');
  cacheClear();
  const later = NOW + 10 * 60_000;
  const stale = await computeVerdict(parseTokenVerdictArgs({ address: CLEAN }), { fetchImpl: makeFetch({ dexDown: true }), config: { solanaRpcUrl: RPC }, nowMs: later, cacheDb: db });
  assert.equal(stale.market.source, 'dexscreener_cached');
  assert.equal(stale.market.stale_minutes, 10);
  assert.equal(stale.grade, 'A');
  assert.ok(stale.checks.some((c) => c.id === 'market_data_age'));
  cacheClear();
  const none = await computeVerdict(parseTokenVerdictArgs({ address: CLEAN }), { fetchImpl: makeFetch({ dexDown: true }), config: { solanaRpcUrl: RPC }, nowMs: NOW + 3600e3, cacheDb: createMemoryD1() });
  assert.ok(none.unavailable_checks.includes('liquidity'));
  assert.equal(none.grade, 'C');
  assert.ok(none.reasons.some((r) => /capped at C/.test(r)));
  assert.equal(none.confidence, 'medium');
});

test('token_verdict terms are published and linked from capabilities and docs', () => {
  assert.match(renderSite('/terms').body, /id="token-verdict"/);
  assert.doesNotMatch(renderSite('/terms').body, /attorney/i);
  for (const p of ['/capabilities', '/docs']) assert.match(renderSite(p).body, /\/terms#token-verdict/);
});

const BASE_PAYTO = '0x' + 'ab'.repeat(20);

test('x402: Solana is hidden until its USDC account exists; nothing ready means 503', async () => {
  cacheClear();
  resetX402Caches();
  const db = createMemoryD1();
  const res = await handleRequest(new Request('https://zaptoll.com/x402/token-verdict?address=' + CLEAN), env(db), { fetchImpl: makeFetch({}) });
  assert.equal(res.status, 503);
  assert.equal((await res.json()).error.code, 'x402_unavailable');
});

test('x402: Base USDC is offered with X402_PAY_TO_BASE and settles through the facilitator', async () => {
  cacheClear();
  resetX402Caches();
  const db = createMemoryD1();
  const e = env(db, { X402_PAY_TO_BASE: BASE_PAYTO });
  const url = 'https://zaptoll.com/x402/token-verdict?address=' + CLEAN;
  const res = await handleRequest(new Request(url), e, { fetchImpl: makeFetch({}) });
  assert.equal(res.status, 402);
  const reqd = unb64(res.headers.get('payment-required'));
  assert.equal(reqd.accepts.length, 1);
  assert.equal(reqd.accepts[0].network, 'eip155:8453');
  assert.equal(reqd.accepts[0].asset, '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913');
  assert.equal(reqd.accepts[0].payTo, BASE_PAYTO);
  assert.equal(reqd.accepts[0].amount, '20000');
  assert.deepEqual(reqd.accepts[0].extra, { name: 'USD Coin', version: '2' });
  assert.equal((await res.json()).accepts[0].network, 'base');

  const st = { verify: { isValid: true, payer: '0xPayer' }, settle: { success: true, transaction: '0xTx', network: 'eip155:8453', payer: '0xPayer' } };
  const paid = await handleRequest(new Request(url, { headers: { 'payment-signature': b64({ x402Version: 2, accepted: reqd.accepts[0], payload: { signature: '0x1' } }) } }), e, { fetchImpl: makeFetch(st) });
  assert.equal(paid.status, 200);
  assert.equal(st.lastBody.paymentRequirements.network, 'eip155:8453');
  const pay = await db.prepare('SELECT * FROM x402_payments').first();
  assert.equal(pay.network, 'eip155:8453');
  assert.equal(pay.asset, '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913');

  const wrong = await handleRequest(new Request(url, { headers: { 'payment-signature': b64({ x402Version: 2, accepted: { network: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp' }, payload: {} }) } }), e, { fetchImpl: makeFetch({}) });
  assert.equal(wrong.status, 402);
  assert.match((await wrong.json()).error, /not accepted here/);
});

test('x402: with both ready, the 402 lists Solana and Base', async () => {
  cacheClear();
  resetX402Caches();
  const db = createMemoryD1();
  const res = await handleRequest(new Request('https://zaptoll.com/x402/token-verdict?address=' + CLEAN), env(db, { X402_SOLANA: 'on', X402_PAY_TO_BASE: BASE_PAYTO }), { fetchImpl: makeFetch({}) });
  assert.equal(res.status, 402);
  assert.deepEqual(unb64(res.headers.get('payment-required')).accepts.map((a) => a.network), ['solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', 'eip155:8453']);
});
