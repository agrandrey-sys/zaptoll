/**
 * On-chain DEX liquidity for EVM tokens, read straight from pool contracts over our own RPC
 * (no third-party market-data terms involved). Used when DexScreener is unavailable.
 * Finds Uniswap-v2-style pairs (getPair), Uniswap-v3-style pools (getPool + fee tiers) and, on Base,
 * Aerodrome pools against each chain's main quote assets (wrapped native and USD stablecoins),
 * then reads how much of the quote asset each pool holds. Liquidity = 2 x the quote side, the same
 * convention as DexScreener for two-sided pools. Pools on other venues (for example Uniswap v4) are not seen.
 */

const V2_GET_PAIR = '0xe6a43905';
const V3_GET_POOL = '0x1698ee82';
const AERO_GET_POOL = '0x79bc57d5';
const BALANCE_OF = '0x70a08231';
const TRANSFER = '0xa9059cbb';
import { fetchJson } from './upstream.js';
import { SIM_WALLET, SIM_SLOT_KEYS } from './sim-slots.js';

const UNI_V3 = '0x1f98431c8ad98523631ae4a59f267346ea31f984';
const UNI_FEES = [100, 500, 3000, 10000];

export const EVM_DEX = {
  ethereum: {
    native: 'ETH',
    quotes: [['0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2', 18, 'native'], ['0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', 6, 'usd'], ['0xdac17f958d2ee523a2206206994597c13d831ec7', 6, 'usd']],
    v2: [['0x5c69bee701ef814a2b6a3edd4b1652cb9cc5aa6f', 'Uniswap v2'], ['0xc0aee478e3658e2610c5f7a4a2e1777ce9e4f2ac', 'SushiSwap']],
    v3: [[UNI_V3, 'Uniswap v3', UNI_FEES]],
  },
  base: {
    native: 'ETH',
    quotes: [['0x4200000000000000000000000000000000000006', 18, 'native'], ['0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', 6, 'usd']],
    v2: [['0x8909dc15e40173ff4699343b6eb8132c65e18ec6', 'Uniswap v2']],
    v3: [['0x33128a8fc17869897dce68ed026d694621f6fdfd', 'Uniswap v3', UNI_FEES]],
    aero: [['0x420dd381b31aef6683db6b902084cb0ffece40da', 'Aerodrome']],
  },
  arbitrum: {
    native: 'ETH',
    quotes: [['0x82af49447d8a07e3bd95bd0d56f35241523fbab1', 18, 'native'], ['0xaf88d065e77c8cc2239327c5edb3a432268e5831', 6, 'usd'], ['0xff970a61a04b1ca14834a43f5de4533ebddb5cc8', 6, 'usd']],
    v2: [['0xf1d7cc64fb4452f05c498126312ebe29f30fbcf9', 'Uniswap v2'], ['0xc35dadb65012ec5796536bd9864ed8773abc74c4', 'SushiSwap']],
    v3: [[UNI_V3, 'Uniswap v3', UNI_FEES]],
  },
  polygon: {
    native: 'POL',
    quotes: [['0x0d500b1d8e8ef31e21c99d1db9a6444d3adf1270', 18, 'native'], ['0x3c499c542cef5e3811e1192ce70d8cc03d5c3359', 6, 'usd'], ['0x2791bca1f2de4661ed88a30c99a7a9449aa84174', 6, 'usd'], ['0xc2132d05d31c914a87c6611c10748aeb04b58e8f', 6, 'usd']],
    v2: [['0x5757371414417b8c6caad45baef941abc7d3ab32', 'QuickSwap'], ['0xc35dadb65012ec5796536bd9864ed8773abc74c4', 'SushiSwap']],
    v3: [[UNI_V3, 'Uniswap v3', UNI_FEES]],
  },
  bsc: {
    native: 'BNB',
    quotes: [['0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c', 18, 'native'], ['0x55d398326f99059ff775485246999027b3197955', 18, 'usd'], ['0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d', 18, 'usd'], ['0xe9e7cea3dedca5984780bafc599bd69add087d56', 18, 'usd']],
    v2: [['0xca143ce32fe78f1f7019d7d551a6402fc5350c73', 'PancakeSwap v2']],
    v3: [['0x0bfbcf9fa4f9c56b0f40a671ad40e0805a091865', 'PancakeSwap v3', [100, 500, 2500, 10000]]],
  },
};

// Multicall3 is deployed at the same address on every chain we support; one eth_call instead of dozens keeps
// us inside free RPC rate limits.
export const MULTICALL3 = '0xca11bde05977b3631167028862be2a173976ca11';
const AGGREGATE3 = '0x82ad56cb';
const hexWord = (n) => Number(n).toString(16).padStart(64, '0');
export function encodeAggregate3(calls) {
  const parts = calls.map(({ to, data }) => {
    const d = data.replace(/^0x/, '');
    const len = d.length / 2;
    return to.toLowerCase().replace(/^0x/, '').padStart(64, '0') + hexWord(1) + hexWord(96) + hexWord(len) + d.padEnd(Math.ceil(len / 32) * 64, '0');
  });
  let offsets = ''; let off = calls.length * 32;
  for (const pt of parts) { offsets += hexWord(off); off += pt.length / 2; }
  return AGGREGATE3 + hexWord(32) + hexWord(calls.length) + offsets + parts.join('');
}
export function decodeAggregate3(hex) {
  const h = String(hex || '').replace(/^0x/, '');
  const at = (byte) => parseInt(h.slice(byte * 2, byte * 2 + 64), 16);
  const arr = at(0); const n = at(arr);
  const out = [];
  for (let i = 0; i < n; i++) {
    const t = arr + 32 + at(arr + 32 + i * 32);
    const ok = at(t) === 1; const dOff = t + at(t + 32); const len = at(dOff);
    out.push(ok ? '0x' + h.slice((dOff + 32) * 2, (dOff + 32 + len) * 2) : null);
  }
  return out;
}
async function multicall(batch, calls) {
  if (!calls.length) return [];
  const chunks = [];
  for (let i = 0; i < calls.length; i += 40) chunks.push(calls.slice(i, i + 40));
  const res = await batch(chunks.map((c) => ['eth_call', [{ to: MULTICALL3, data: encodeAggregate3(c) }, 'latest']]));
  const out = [];
  chunks.forEach((c, i) => { let dec = null; try { dec = res?.[i] ? decodeAggregate3(res[i]) : null; } catch { dec = null; } if (!dec || dec.length !== c.length) throw new Error('multicall failed'); out.push(...dec); });
  return out;
}

const pad = (a) => a.toLowerCase().replace(/^0x/, '').padStart(64, '0');
const word = (n) => BigInt(n).toString(16).padStart(64, '0');
const toAddr = (w) => (typeof w === 'string' && w.length >= 66 ? '0x' + w.slice(-40).toLowerCase() : null);
const ZERO = '0x0000000000000000000000000000000000000000';
const big = (w) => { try { return w && w !== '0x' ? BigInt(w.length > 66 ? w.slice(0, 66) : w) : 0n; } catch { return 0n; } };
const units = (raw, dec) => Number(raw) / 10 ** dec;

export function venueNames(chain) {
  const c = EVM_DEX[chain];
  return c ? [...new Set([...(c.v2 || []), ...(c.v3 || []), ...(c.aero || [])].map((v) => v[1]))] : [];
}

/**
 * @param {{chain:string, token:string, decimals:number|null, batch:(calls)=>Promise<any[]>, nativeUsd:number|null}} o
 * @returns {Promise<null | {liquidity_usd:number, pools_found:number, pools_with_liquidity:number, price_usd:number|null, top_pool:object|null, venues:string[], native_priced:boolean}>}
 */
export async function evmPoolLiquidity({ chain, token, decimals, batch, nativeUsd }) {
  const cfg = EVM_DEX[chain];
  if (!cfg) return null;
  const t = token.toLowerCase();
  const quotes = cfg.quotes.filter((q) => q[0] !== t);
  const lookups = [];
  for (const q of quotes) {
    for (const [f, name] of cfg.v2 || []) lookups.push({ q, venue: name, cp: true, call: { to: f, data: V2_GET_PAIR + pad(t) + pad(q[0]) } });
    for (const [f, name, fees] of cfg.v3 || []) for (const fee of fees) lookups.push({ q, venue: name, call: { to: f, data: V3_GET_POOL + pad(t) + pad(q[0]) + word(fee) } });
    for (const [f, name] of cfg.aero || []) for (const stable of [0, 1]) lookups.push({ q, venue: name, cp: stable === 0, call: { to: f, data: AERO_GET_POOL + pad(t) + pad(q[0]) + word(stable) } });
  }
  const found = await multicall(batch, lookups.map((l) => l.call));
  const pools = [];
  const seen = new Set();
  lookups.forEach((l, i) => { const a = toAddr(found?.[i]); if (a && a !== ZERO && !seen.has(a)) { seen.add(a); pools.push({ ...l, pool: a }); } });
  if (!pools.length) return { liquidity_usd: 0, pools_found: 0, pools_with_liquidity: 0, price_usd: null, top_pool: null, sell_pool: null, venues: venueNames(chain), native_priced: nativeUsd != null };
  const pick = pools.slice(0, 16);
  const bals = await multicall(batch, pick.flatMap((p) => [
    { to: p.q[0], data: BALANCE_OF + pad(p.pool) },
    { to: t, data: BALANCE_OF + pad(p.pool) },
  ]));
  let total = 0; let withLiq = 0; let top = null; let cpTop = null;
  pick.forEach((p, i) => {
    const qAmt = units(big(bals?.[2 * i]), p.q[1]);
    const qUsd = p.q[2] === 'usd' ? qAmt : (nativeUsd != null ? qAmt * nativeUsd : null);
    if (qUsd == null) return;
    const tAmt = decimals != null ? units(big(bals?.[2 * i + 1]), decimals) : null;
    const liq = qUsd * 2;
    if (qUsd >= 1) withLiq += 1;
    total += liq;
    if (!top || liq > top.liquidity_usd) top = { venue: p.venue, pool: p.pool, liquidity_usd: Math.round(liq) };
    // Price only from constant-product pools (v2-style), where the reserve ratio is the price.
    if (p.cp && (!cpTop || liq > cpTop.liquidity_usd)) cpTop = { pool: p.pool, liquidity_usd: liq, price_usd: tAmt && tAmt > 0 && qUsd >= 1 ? qUsd / tAmt : null };
  });
  return { liquidity_usd: Math.round(total), pools_found: pools.length, pools_with_liquidity: withLiq, price_usd: cpTop?.price_usd ?? null, top_pool: top, sell_pool: (cpTop && cpTop.liquidity_usd >= 2 ? cpTop.pool : null) || top?.pool || pools[0].pool, venues: venueNames(chain), native_priced: nativeUsd != null };
}

/** JSON-RPC batch that keeps errors (needed to tell a revert from an RPC that lacks state overrides). */
async function rawBatch(url, calls, fetchImpl, timeoutMs) {
  const body = await fetchJson(url, fetchImpl, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(calls.map((c, i) => ({ jsonrpc: '2.0', id: i, method: c[0], params: c[1] }))), timeoutMs });
  const out = new Array(calls.length).fill(null);
  if (Array.isArray(body)) for (const r of body) if (r && typeof r.id === 'number') out[r.id] = r;
  return out;
}

/**
 * Sell-side transfer simulation (eth_call only, nothing is sent): give a throwaway wallet a small token
 * balance through a state override, then simulate transferring it (a) into the trading pool, as a sell does,
 * and (b) to a plain address. A token whose pool transfer reverts while the plain one works is blocking sells.
 * Does not measure the actual tax. Returns { status: 'ok'|'sell_blocked'|'all_blocked'|'unknown', reason }.
 */
export async function simulateSellTransfer({ rpc, token, pool, fetchImpl, timeoutMs = 4000 }) {
  const t = token.toLowerCase();
  const balR = await rawBatch(rpc, [['eth_call', [{ to: t, data: BALANCE_OF + pad(pool) }, 'latest']]], fetchImpl, timeoutMs);
  let amount = (big(balR[0]?.result) / 1000n / 1024n) * 1024n;
  if (amount <= 0n) amount = 1024n * 10n ** 15n;
  // Step 1: find which storage key holds balances[SIM_WALLET] by giving each candidate a distinct value.
  const probe = {};
  SIM_SLOT_KEYS.forEach((k, i) => { probe[k] = '0x' + (amount + BigInt(i)).toString(16).padStart(64, '0'); });
  const found = await rawBatch(rpc, [['eth_call', [{ to: t, data: BALANCE_OF + pad(SIM_WALLET) }, 'latest', { [t]: { stateDiff: probe } }]]], fetchImpl, timeoutMs);
  if (!found[0] || found[0].error) return { status: 'unknown', reason: 'the RPC could not run the simulation' };
  const idx = big(found[0].result) - amount;
  if (idx < 0n || idx >= BigInt(SIM_SLOT_KEYS.length)) return { status: 'unknown', reason: 'the token stores balances in a layout we do not recognize' };
  // Step 2: override only that one key and simulate the transfers.
  const amt = amount.toString(16).padStart(64, '0');
  const so = { [t]: { stateDiff: { [SIM_SLOT_KEYS[Number(idx)]]: '0x' + amt } } };
  const r = await rawBatch(rpc, [
    ['eth_call', [{ from: SIM_WALLET, to: t, data: TRANSFER + pad(pool) + amt }, 'latest', so]],
    ['eth_call', [{ from: SIM_WALLET, to: t, data: TRANSFER + pad('0x000000000000000000000000000000000000beef') + amt }, 'latest', so]],
  ], fetchImpl, timeoutMs);
  r.unshift(null);
  // ERC-20 transfer returns true, or nothing at all for older tokens such as USDT; false or a revert is a failure.
  const ok = (x) => Boolean(x && !x.error && typeof x.result === 'string' && (x.result === '0x' || big(x.result) !== 0n));
  const msg = (x) => String(x?.error?.message || 'returned false').replace(/\s+/g, ' ').slice(0, 120);
  // Only a real EVM revert (or a false return) counts. Rate limits and other RPC errors make the result unknown.
  const rpcTrouble = (x) => !x || (x.error && !(x.error.code === 3 || /revert/i.test(String(x.error.message || ''))));
  if (rpcTrouble(r[1]) || rpcTrouble(r[2])) return { status: 'unknown', reason: 'the RPC was busy or did not answer the simulation' };
  const sellOk = ok(r[1]); const plainOk = ok(r[2]);
  if (sellOk && plainOk) return { status: 'ok' };
  if (!sellOk && plainOk) return { status: 'sell_blocked', reason: msg(r[1]) };
  if (!sellOk && !plainOk) return { status: 'all_blocked', reason: msg(r[1]) };
  return { status: 'ok', reason: 'pool transfer worked; the plain transfer did not (' + msg(r[2]) + ')' };
}
