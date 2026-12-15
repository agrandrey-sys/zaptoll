import test from 'node:test';
import assert from 'node:assert/strict';
import { evmPoolLiquidity, simulateSellTransfer, encodeAggregate3, decodeAggregate3, MULTICALL3 } from '../src/evm-liquidity.js';
import { SIM_WALLET, SIM_SLOT_KEYS } from '../src/sim-slots.js';
import { computeVerdict, parseTokenVerdictArgs, resetDexBackoff } from '../src/token-verdict.js';
import { cacheClear } from '../src/cache.js';

const TOKEN = '0x' + 'b'.repeat(40);
const PAIR = '0x' + 'c'.repeat(40);
const WETH = '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2';
const word = (n) => '0x' + BigInt(n).toString(16).padStart(64, '0');
const addrWord = (a) => '0x' + a.slice(2).padStart(64, '0');

/** A fake Ethereum node: one Uniswap v2 pair (token/WETH) holding wethWei; transfers into the pair revert when honeypot is set. */
function fakeNode({ wethWei, honeypot = false, layoutIndex = 3 }) {
  const fn = (call) => {
    const [method, params] = call;
    if (method === 'eth_getCode') return params[0].toLowerCase() === TOKEN ? '0x6080604052' + '6340c10f19' : '0x';
    if (method === 'eth_getStorageAt') return word(0);
    if (method === 'eth_getBalance' || method === 'eth_getTransactionCount') return '0x0';
    if (method !== 'eth_call') return null;
    const { to, data, from } = params[0];
    if (to === MULTICALL3 && data.startsWith('0x82ad56cb')) return encodeResults(decodeCalls(data).map((c) => { const r = fakeNode.inner([method, [c, 'latest']]); return typeof r === 'string' ? r : null; }));
    const sel = data.slice(0, 10);
    if (sel === '0xe6a43905') return data.slice(-40) === WETH.slice(2) && to === '0x5c69bee701ef814a2b6a3edd4b1652cb9cc5aa6f' ? addrWord(PAIR) : word(0);
    if (sel === '0x1698ee82' || sel === '0x79bc57d5') return word(0);
    if (sel === '0x70a08231') {
      const who = '0x' + data.slice(-40);
      if (to === WETH && who === PAIR) return word(wethWei);
      if (to === TOKEN && who === PAIR) return word(10n ** 24n);
      if (to === TOKEN && who === SIM_WALLET) { const diff = params[2]?.[TOKEN]?.stateDiff || {}; return diff[SIM_SLOT_KEYS[layoutIndex]] || word(0); }
      return word(0);
    }
    if (sel === '0xa9059cbb' && to === TOKEN && from === SIM_WALLET) {
      if (honeypot && '0x' + data.slice(34, 74) === PAIR) return { error: { message: 'execution reverted: please wait' } };
      return word(1);
    }
    if (sel === '0x8da5cb5b') return addrWord('0x' + '1234'.repeat(10));
    if (sel === '0x313ce567') return word(18);
    if (sel === '0x18160ddd') return word(10n ** 27n);
    return '0x';
  };
  fakeNode.inner = fn;
  return fn;
}

// Minimal Multicall3 helpers for the fake node (decode the request, encode the response).
function decodeCalls(data) {
  const h = data.slice(10); const at = (b) => parseInt(h.slice(b * 2, b * 2 + 64), 16);
  const arr = at(0); const n = at(arr); const out = [];
  for (let i = 0; i < n; i++) { const tt = arr + 32 + at(arr + 32 + i * 32); const to = '0x' + h.slice(tt * 2 + 24, tt * 2 + 64); const dOff = tt + at(tt + 64); const len = at(dOff); out.push({ to, data: '0x' + h.slice((dOff + 32) * 2, (dOff + 32 + len) * 2) }); }
  return out;
}
function encodeResults(results) {
  const w = (n) => Number(n).toString(16).padStart(64, '0');
  const parts = results.map((r) => { const d = (r || '0x').slice(2); return w(r ? 1 : 0) + w(64) + w(d.length / 2) + d.padEnd(Math.ceil(d.length / 64) * 64, '0'); });
  let offs = ''; let off = results.length * 32; for (const pt of parts) { offs += w(off); off += pt.length / 2; }
  return '0x' + w(32) + w(results.length) + offs + parts.join('');
}

function fetchFor(node, { dexDown = true } = {}) {
  return async (url, init = {}) => {
    const u = new URL(String(url));
    if (u.hostname === 'api.exchange.coinbase.com') return Response.json({ price: '3000' });
    if (u.hostname === 'api.dexscreener.com') return dexDown ? new Response('error code: 1015', { status: 429 }) : Response.json([]);
    if (u.hostname === 'ethereum-rpc.publicnode.com') {
      const calls = JSON.parse(init.body);
      return Response.json(calls.map((c) => { const r = node([c.method, c.params]); return r && typeof r === 'object' && r.error ? { jsonrpc: '2.0', id: c.id, error: r.error } : { jsonrpc: '2.0', id: c.id, result: r }; }));
    }
    return new Response('not mocked', { status: 503 });
  };
}

const batchFor = (node) => async (calls) => calls.map((c) => { const r = node(c); return r && typeof r === 'object' ? null : r; });

test('on-chain pool liquidity: finds the v2 pair, values it at 2x the quote side, prices the token', async () => {
  const node = fakeNode({ wethWei: 5n * 10n ** 18n });
  const r = await evmPoolLiquidity({ chain: 'ethereum', token: TOKEN, decimals: 18, nativeUsd: 3000, batch: batchFor(node) });
  assert.equal(r.pools_found, 1);
  assert.equal(r.liquidity_usd, 30000);
  assert.equal(r.top_pool.venue, 'Uniswap v2');
  assert.equal(r.sell_pool, PAIR);
  assert.ok(Math.abs(r.price_usd - 15000 / 1e6) < 1e-9);
});

test('sell simulation: flags a blocked sell, passes a normal token, and admits an unknown layout', async () => {
  const f = (node) => fetchFor(node);
  const rpc = 'https://ethereum-rpc.publicnode.com';
  assert.equal((await simulateSellTransfer({ rpc, token: TOKEN, pool: PAIR, fetchImpl: f(fakeNode({ wethWei: 1n, honeypot: true })) })).status, 'sell_blocked');
  assert.equal((await simulateSellTransfer({ rpc, token: TOKEN, pool: PAIR, fetchImpl: f(fakeNode({ wethWei: 1n })) })).status, 'ok');
  assert.equal((await simulateSellTransfer({ rpc, token: TOKEN, pool: PAIR, fetchImpl: f(fakeNode({ wethWei: 1n, layoutIndex: 999 })) })).status, 'unknown');
});

test('verdict with DexScreener down: on-chain liquidity is used and a honeypot grades F', async () => {
  cacheClear();
  resetDexBackoff();
  const v = await computeVerdict(parseTokenVerdictArgs({ address: TOKEN, chain: 'ethereum' }), { fetchImpl: fetchFor(fakeNode({ wethWei: 10n ** 17n, honeypot: true })), config: {} });
  assert.equal(v.grade, 'F');
  assert.equal(v.market.source, 'onchain_estimate');
  assert.ok(v.reasons.some((r) => /Honeypot sign/.test(r)));
  assert.ok(v.reasons.some((r) => /almost no liquidity/.test(r)));
  assert.ok(v.sources.includes('On-chain DEX pool reserves'));
  assert.ok(!v.checks.some((c) => c.id === 'grade_cap'));
});

test('verdict with DexScreener down: a sellable token with deep pools is not capped', async () => {
  cacheClear();
  resetDexBackoff();
  const v = await computeVerdict(parseTokenVerdictArgs({ address: TOKEN, chain: 'ethereum' }), { fetchImpl: fetchFor(fakeNode({ wethWei: 200n * 10n ** 18n })), config: {} });
  assert.equal(v.checks.find((c) => c.id === 'liquidity').status, 'pass');
  assert.equal(v.checks.find((c) => c.id === 'sell_simulation').status, 'pass');
  assert.ok(!v.checks.some((c) => c.id === 'grade_cap'));
  assert.ok(['A', 'B', 'C'].includes(v.grade));
});

test('multicall3 encoding round-trips', () => {
  const calls = [{ to: WETH, data: '0x70a08231' + PAIR.slice(2).padStart(64, '0') }, { to: TOKEN, data: '0x313ce567' }];
  const enc = encodeAggregate3(calls);
  assert.ok(enc.startsWith('0x82ad56cb'));
  assert.deepEqual(decodeCalls(enc), calls);
  assert.deepEqual(decodeAggregate3(encodeResults([word(5), null])), [word(5), null]);
});

test('sell simulation: an RPC rate limit is unknown, not a honeypot', async () => {
  const node = fakeNode({ wethWei: 1n });
  const busy = (call) => (call[1][0]?.data?.startsWith('0xa9059cbb') ? { error: { code: 429, message: 'Your app has exceeded its compute units per second capacity' } } : node(call));
  const r = await simulateSellTransfer({ rpc: 'https://ethereum-rpc.publicnode.com', token: TOKEN, pool: PAIR, fetchImpl: fetchFor(busy) });
  assert.equal(r.status, 'unknown');
});

test('verdict when DexScreener has no pairs: still finds the pool on-chain and runs the sell simulation', async () => {
  cacheClear();
  resetDexBackoff();
  const v = await computeVerdict(parseTokenVerdictArgs({ address: TOKEN, chain: 'ethereum' }), { fetchImpl: fetchFor(fakeNode({ wethWei: 0n, honeypot: true }), { dexDown: false }), config: {} });
  assert.equal(v.grade, 'F');
  assert.equal(v.market.source, 'onchain_estimate');
  assert.ok(v.reasons.some((r) => /DexScreener had no data/.test(r)));
});
