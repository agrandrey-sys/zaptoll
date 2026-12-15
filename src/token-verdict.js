import { HttpError } from './errors.js';
import { fetchJson } from './upstream.js';
import { cacheGet, cacheSet } from './cache.js';
import { EVM_DEX, evmPoolLiquidity, simulateSellTransfer } from './evm-liquidity.js';
import { findSolanaPools, valueSolanaPools, SOL_QUOTES, SOL_VENUES } from './sol-liquidity.js';

/**
 * token_verdict (1.5.0): a pre-trade risk grade for a crypto token or wallet.
 * Sources (free, terms reviewed): Solana RPC via Helius (our own key), DexScreener public API
 * (market data, attributed), PublicNode public EVM RPC or our own Alchemy key. When DexScreener is unavailable,
 * EVM liquidity is read from DEX pool contracts on-chain (no third-party data terms), priced with Coinbase.
 * Not used: GeckoTerminal/CoinGecko keyless API (commercial use needs a paid plan), Birdeye (needs an account). Every check that could not run is listed
 * as unavailable; nothing is guessed. Not used, on purpose: GoPlus and Honeypot.is (their terms bar
 * commercial reuse or resale), Etherscan free tier (non-commercial only), RugCheck (terms unclear).
 */

export const VERDICT_DISCLAIMER = 'Risk signal only. Not financial advice, not a recommendation to buy or sell, and not a guarantee. These automated checks of public on-chain and market data can miss scams and can flag safe tokens. Do your own research; you are responsible for your trades.';

export const DEFAULT_SOLANA_RPC = 'https://api.mainnet-beta.solana.com';
const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const TOKEN_2022 = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
const SYSTEM_PROGRAM = '11111111111111111111111111111111';
// Pool authorities that hold LP reserves but are not normal accounts (Raydium AMM v4 and CPMM).
const KNOWN_POOL_AUTHORITIES = new Set(['5Q544fKrFoe6tsEbD7S8EmxGTJYAKtTVhAW5Q5pge4j1', 'GpMZbSM2GgvTKHJirzeGfMFoaZ8UR2X7F4v8vHTvxFbL']);

export const EVM_CHAINS = {
  // Free public RPCs, tried in order (official chain endpoints first where they exist).
  ethereum: { rpcs: ['https://ethereum-rpc.publicnode.com'], dex: 'ethereum' },
  base: { rpcs: ['https://mainnet.base.org', 'https://base-rpc.publicnode.com'], dex: 'base' },
  bsc: { rpcs: ['https://bsc-dataseed.bnbchain.org', 'https://bsc-rpc.publicnode.com'], dex: 'bsc' },
  arbitrum: { rpcs: ['https://arb1.arbitrum.io/rpc', 'https://arbitrum-one-rpc.publicnode.com'], dex: 'arbitrum' },
  polygon: { rpcs: ['https://polygon-bor-rpc.publicnode.com'], dex: 'polygon' },
};
const CHAIN_ALIASES = { sol: 'solana', eth: 'ethereum', mainnet: 'ethereum', bnb: 'bsc', binance: 'bsc', arb: 'arbitrum', matic: 'polygon' };
export const VERDICT_CHAINS = ['solana', ...Object.keys(EVM_CHAINS)];

const B58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const EVM_ADDR = /^0x[0-9a-fA-F]{40}$/;
const CACHE_MS = 60_000;
const RPC_TIMEOUT = 2500;
const DEX_TIMEOUT = 2500;

function bad(code, message) { return new HttpError(400, code, message); }
function num(v) { if (v == null || v === '') return null; const n = Number(v); return Number.isFinite(n) ? n : null; }
function round(v, d = 2) { if (v == null || !Number.isFinite(Number(v))) return null; const f = 10 ** d; return Math.round(Number(v) * f) / f; }
function usd(n) { if (n == null) return 'unknown'; if (n >= 1e9) return '$' + round(n / 1e9, 2) + 'B'; if (n >= 1e6) return '$' + round(n / 1e6, 2) + 'M'; if (n >= 1e3) return '$' + round(n / 1e3, 1) + 'K'; return '$' + round(n, 0); }
function ageText(ms) { const d = ms / 86400000; if (d < 1) return round(ms / 3600000, 1) + ' hours'; if (d < 60) return round(d, 0) + ' days'; return round(d / 30.44, 0) + ' months'; }

export function parseTokenVerdictArgs(args = {}) {
  const address = String(args.address ?? args.token ?? args.wallet ?? '').trim();
  if (!address) throw bad('invalid_query', 'address is required: a Solana token mint or wallet, or a 0x EVM token or wallet address.');
  let chain = String(args.chain ?? '').trim().toLowerCase();
  chain = CHAIN_ALIASES[chain] || chain;
  const kind = String(args.kind ?? 'auto').trim().toLowerCase() || 'auto';
  if (!['auto', 'token', 'wallet'].includes(kind)) throw bad('invalid_kind', 'kind must be auto, token or wallet.');
  if (!chain) chain = EVM_ADDR.test(address) ? 'ethereum' : 'solana';
  if (!VERDICT_CHAINS.includes(chain)) throw bad('invalid_chain', 'chain must be one of: ' + VERDICT_CHAINS.join(', ') + '.');
  if (chain === 'solana' && !B58.test(address)) throw bad('invalid_address', 'That is not a valid Solana address (base58, 32 to 44 characters).');
  if (chain !== 'solana' && !EVM_ADDR.test(address)) throw bad('invalid_address', 'EVM addresses look like 0x followed by 40 hex characters.');
  return { address: chain === 'solana' ? address : address.toLowerCase(), chain, kind };
}

async function settle(promise) {
  try { return { ok: true, value: await promise }; } catch (err) { return { ok: false, error: err }; }
}

async function solRpc(url, method, params, fetchImpl) {
  const body = await fetchJson(url, fetchImpl, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), timeoutMs: RPC_TIMEOUT });
  if (body?.error) throw new HttpError(502, 'upstream_error', 'RPC error.', { refund: true });
  return body.result;
}

async function evmBatch(url, calls, fetchImpl, timeoutMs = RPC_TIMEOUT) {
  const payload = calls.map((c, i) => ({ jsonrpc: '2.0', id: i, method: c[0], params: c[1] }));
  const body = await fetchJson(url, fetchImpl, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload), timeoutMs });
  const out = new Array(calls.length).fill(null);
  if (Array.isArray(body)) for (const r of body) if (r && typeof r.id === 'number' && r.result !== undefined) out[r.id] = r.result;
  return out;
}

export async function dexPairs(dexChain, address, fetchImpl) {
  const body = await fetchJson('https://api.dexscreener.com/token-pairs/v1/' + dexChain + '/' + address, fetchImpl, { timeoutMs: DEX_TIMEOUT, headers: { accept: 'application/json' } });
  return Array.isArray(body) ? body : (body?.pairs || []);
}

const DEX_FRESH_MS = 120_000;
const DEX_STALE_MS = 6 * 3600_000;
const DEX_BACKOFF_MS = 60_000;
let dexBackoffUntil = 0;
export function resetDexBackoff() { dexBackoffUntil = 0; }
/** DexScreener with a shared cache: fresh for 2 minutes; if DexScreener is rate limiting, reuse data up to 6 hours old and say so, and back off for a minute after a 429. */
export async function dexPairsCached(dexChain, address, fetchImpl, db, nowMs = Date.now()) {
  const key = 'dex:' + dexChain + ':' + address.toLowerCase();
  const hit = cacheGet(key);
  if (hit) return hit;
  let row = null;
  if (db?.prepare) {
    try { row = await db.prepare('SELECT value, updated_at FROM cache_entries WHERE key = ?').bind(key).first(); } catch { row = null; }
    if (row && nowMs - row.updated_at < DEX_FRESH_MS) {
      try { const pairs = JSON.parse(row.value); cacheSet(key, pairs, DEX_FRESH_MS - (nowMs - row.updated_at)); return pairs; } catch { /* refetch */ }
    }
  }
  try {
    // After a rate limit, skip DexScreener for a minute instead of waiting on it for every request.
    if (nowMs < dexBackoffUntil) throw new HttpError(503, 'upstream_backoff', 'DexScreener backoff');
    const pairs = await dexPairs(dexChain, address, fetchImpl).catch((err) => { if (/rate limit|429|1015/i.test(String(err?.message || '')) || err?.status === 429) dexBackoffUntil = nowMs + DEX_BACKOFF_MS; throw err; }).then((p) => p.slice(0, 30));
    cacheSet(key, pairs, DEX_FRESH_MS);
    if (db?.prepare) {
      try { await db.prepare('INSERT INTO cache_entries (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at').bind(key, JSON.stringify(pairs), nowMs).run(); } catch { /* cache is best effort */ }
    }
    return pairs;
  } catch (err) {
    if (row && nowMs - row.updated_at < DEX_STALE_MS) {
      try { const pairs = JSON.parse(row.value); return Object.assign(pairs, { stale_minutes: Math.max(1, Math.round((nowMs - row.updated_at) / 60000)) }); } catch { /* fall through */ }
    }
    throw err;
  }
}

/** Summarise DexScreener pairs where the token is the base or quote. */
export function marketFromPairs(pairs, address, nowMs) {
  const lower = address.toLowerCase();
  const mine = (pairs || []).filter((p) => p && (String(p.baseToken?.address || '').toLowerCase() === lower || String(p.quoteToken?.address || '').toLowerCase() === lower));
  if (!mine.length) return null;
  const liq = (p) => num(p.liquidity?.usd) || 0;
  const sorted = [...mine].sort((a, b) => liq(b) - liq(a));
  const top = sorted[0];
  const asBase = sorted.find((p) => String(p.baseToken?.address || '').toLowerCase() === lower && num(p.priceUsd) != null);
  const created = mine.map((p) => num(p.pairCreatedAt)).filter((v) => v && v > 1e12);
  const firstPair = created.length ? Math.min(...created) : null;
  const buys = num(top.txns?.h24?.buys) || 0;
  const sells = num(top.txns?.h24?.sells) || 0;
  const liquidityReported = mine.some((p) => num(p.liquidity?.usd) != null);
  return {
    liquidity_reported: liquidityReported,
    price_usd: asBase ? num(asBase.priceUsd) : null,
    liquidity_usd: round(mine.reduce((s, p) => s + liq(p), 0), 0),
    fdv_usd: num(asBase?.fdv ?? top.fdv),
    volume_24h_usd: round(mine.reduce((s, p) => s + (num(p.volume?.h24) || 0), 0), 0),
    price_change_24h_pct: asBase ? num(asBase.priceChange?.h24) : null,
    buys_24h: buys,
    sells_24h: sells,
    pair_count: mine.length,
    first_pair_created_at: firstPair ? new Date(firstPair).toISOString() : null,
    age_ms: firstPair ? Math.max(0, nowMs - firstPair) : null,
    top_pair: { dex: top.dexId || null, pair_address: top.pairAddress || null, liquidity_usd: round(liq(top), 0), url: top.url || null, chain: top.chainId || null },
    symbol: asBase?.baseToken?.symbol || null,
    name: asBase?.baseToken?.name || null,
  };
}

function check(id, label, status, detail, penalty = 0, core = false) { return { id, label, status, detail, penalty, core }; }
function unavailable(id, label, why, core = false) { return check(id, label, 'unavailable', why, 0, core); }

function marketChecks(m, established) {
  const out = [];
  if (!m) {
    out.push(check('liquidity', 'DEX liquidity', 'fail', 'No DEX trading pool found on DexScreener. You may not be able to sell.', 35, true));
    out.push(unavailable('token_age', 'Token age', 'No trading pool, so no listing date to measure.', true));
    out.push(unavailable('sell_activity', 'Sell activity (honeypot hint)', 'No trading pool to inspect.'));
    return out;
  }
  const L = m.liquidity_usd || 0;
  if (!m.liquidity_reported) out.push(check('liquidity', 'DEX liquidity', 'warn', 'DexScreener does not report pool liquidity for this token (common while a token is still on a launchpad bonding curve such as pump.fun).', 15, true));
  else if (L < 10_000) out.push(check('liquidity', 'DEX liquidity', 'fail', 'Very thin liquidity (' + usd(L) + '). A small sale can crash the price, and it is easy to drain.', 30, true));
  else if (L < 50_000) out.push(check('liquidity', 'DEX liquidity', 'warn', 'Low liquidity (' + usd(L) + '). Expect big slippage.', 15, true));
  else if (L < 250_000) out.push(check('liquidity', 'DEX liquidity', 'warn', 'Modest liquidity (' + usd(L) + ').', 6, true));
  else out.push(check('liquidity', 'DEX liquidity', 'pass', 'Deep liquidity (' + usd(L) + ' across ' + m.pair_count + ' pool' + (m.pair_count === 1 ? '' : 's') + ').', 0, true));
  if (m.age_ms == null) out.push(unavailable('token_age', 'Token age', 'DexScreener did not report a listing date.', true));
  else if (m.age_ms < 86400000) out.push(check('token_age', 'Token age', 'fail', 'First pool is only ' + ageText(m.age_ms) + ' old. Most rugs happen in the first days.', 20, true));
  else if (m.age_ms < 7 * 86400000) out.push(check('token_age', 'Token age', 'warn', 'First pool is ' + ageText(m.age_ms) + ' old.', 12, true));
  else if (m.age_ms < 30 * 86400000) out.push(check('token_age', 'Token age', 'warn', 'First pool is ' + ageText(m.age_ms) + ' old.', 5, true));
  else out.push(check('token_age', 'Token age', 'pass', 'Trading for ' + ageText(m.age_ms) + '.', 0, true));
  const { buys_24h: b, sells_24h: s } = m;
  if (b >= 20 && s === 0) out.push(check('sell_activity', 'Sell activity (honeypot hint)', 'fail', b + ' buys and zero sells in 24 hours on the main pool. That is a classic honeypot sign (people can buy but not sell).', 40));
  else if (b >= 50 && s / b < 0.1) out.push(check('sell_activity', 'Sell activity (honeypot hint)', 'warn', 'Very few sells (' + s + ') against ' + b + ' buys in 24 hours. Selling may be restricted.', 15));
  else if (b + s === 0) out.push(check('sell_activity', 'Sell activity (honeypot hint)', 'info', 'No trades in the last 24 hours on the main pool.', established ? 0 : 5));
  else out.push(check('sell_activity', 'Sell activity (honeypot hint)', 'pass', s + ' sells and ' + b + ' buys in 24 hours: people are able to sell.'));
  const fdv = m.fdv_usd;
  if (m.liquidity_reported && fdv && fdv > 100_000 && L > 0 && !established) {
    const ratio = (L / fdv) * 100;
    if (ratio < 0.3) out.push(check('liquidity_vs_value', 'Liquidity vs market value', 'fail', 'Only ' + round(ratio, 2) + '% of the token’s ' + usd(fdv) + ' market value is backed by pool liquidity. The price would collapse if holders sell.', 20));
    else if (ratio < 1) out.push(check('liquidity_vs_value', 'Liquidity vs market value', 'warn', 'Only ' + round(ratio, 2) + '% of the token’s ' + usd(fdv) + ' market value is backed by pool liquidity.', 10));
  }
  const pc = m.price_change_24h_pct;
  if (pc != null && pc <= -80) out.push(check('price_crash', 'Price crash', 'fail', 'Price fell ' + round(Math.abs(pc), 0) + '% in 24 hours (possible rug or dump).', 25));
  else if (pc != null && pc <= -50) out.push(check('price_crash', 'Price crash', 'warn', 'Price fell ' + round(Math.abs(pc), 0) + '% in 24 hours.', 10));
  return out;
}

function grade(checks, kind) {
  const hardFail = checks.some((c) => c.hard);
  let score = 100 - checks.reduce((s, c) => s + (c.penalty || 0), 0);
  if (hardFail) score = Math.min(score, 30);
  for (const c of checks) if (typeof c.cap === 'number') score = Math.min(score, c.cap);
  score = Math.max(0, Math.min(100, Math.round(score)));
  const letter = score >= 85 ? 'A' : score >= 70 ? 'B' : score >= 55 ? 'C' : score >= 40 ? 'D' : 'F';
  const verdict = { A: 'low risk', B: 'moderate risk', C: 'elevated risk', D: 'high risk', F: 'very high risk' }[letter];
  const coreMissing = checks.filter((c) => c.core && c.status === 'unavailable').length;
  const confidence = coreMissing === 0 ? 'high' : coreMissing <= 2 ? 'medium' : 'low';
  const reasons = [...checks.filter((c) => c.status === 'fail'), ...checks.filter((c) => c.status === 'warn').sort((a, b) => b.penalty - a.penalty)].map((c) => c.detail);
  const positives = checks.filter((c) => c.status === 'pass').map((c) => c.detail);
  const summary = 'Grade ' + letter + ' (' + score + '/100, ' + verdict + ') for this ' + kind + '. ' + (reasons.length ? 'Main concern: ' + reasons[0] : 'No red flags in the checks we could run.');
  return { grade: letter, score, verdict, confidence, summary, reasons: reasons.slice(0, 8), positives: positives.slice(0, 6) };
}

const EXT_LABEL = { transferFeeConfig: 1, permanentDelegate: 1, nonTransferable: 1, transferHook: 1, defaultAccountState: 1, pausableConfig: 1, mintCloseAuthority: 1 };

const KNOWN_ISSUERS = {
  solana: { EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: 'Circle (USDC)', Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: 'Tether (USDT)', '2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo': 'Paxos (PYUSD)' },
  ethereum: { '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48': 'Circle (USDC)', '0xdac17f958d2ee523a2206206994597c13d831ec7': 'Tether (USDT)', '0x6b175474e89094c44da98b954eedeac495271d0f': 'Sky/Maker (DAI)', '0x6c3ea9036406852006290770bedfcaba0e23a0e8': 'Paxos (PYUSD)' },
  base: { '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913': 'Circle (USDC)' },
  arbitrum: { '0xaf88d065e77c8cc2239327c5edb3a432268e5831': 'Circle (USDC)', '0xfd086bc7cd5c481dcc9c85ebe478a1c0b69fcbb9': 'Tether (USDT)' },
  polygon: { '0x3c499c542cef5e3811e1192ce70d8cc03d5c3359': 'Circle (USDC)', '0xc2132d05d31c914a87c6611c10748aeb04b58e8f': 'Tether (USDT)' },
  bsc: { '0x55d398326f99059ff775485246999027b3197955': 'Binance-Peg (USDT)', '0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d': 'Binance-Peg (USDC)' },
};
export function knownIssuer(chain, address) { return KNOWN_ISSUERS[chain]?.[chain === 'solana' ? address : address.toLowerCase()] || null; }

const WSOL = 'So11111111111111111111111111111111111111112';
const QUOTE_MINTS = { [WSOL]: 'SOL', EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: 'USD', Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: 'USD' };
const PUMP_FUN = '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P';
// AMM programs whose pool account owns its own reserve vaults (one owner = one pool), so reserves can be read safely.
const PER_POOL_AMMS = new Set([
  PUMP_FUN,
  'pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA', // PumpSwap
  'whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc', // Orca Whirlpool
  'LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo', // Meteora DLMM
  'CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK', // Raydium CLMM
]);

async function coinbaseSpot(product, fetchImpl) {
  const hit = cacheGet('verdict:cb:' + product);
  if (hit) return hit;
  const body = await fetchJson('https://api.exchange.coinbase.com/products/' + product + '/ticker', fetchImpl, { timeoutMs: 2000, headers: { 'user-agent': 'ZapToll/1.5 (+https://zaptoll.com)' } });
  const p = num(body?.price);
  if (!p) throw new Error('no price');
  cacheSet('verdict:cb:' + product, p, 60_000);
  return p;
}

function evmEstimatedChecks(m) {
  const L = m.liquidity_usd || 0;
  const why = m.why || 'DexScreener was unavailable';
  const note = ' Estimated from on-chain pool reserves (' + m.venues.join(', ') + ') because ' + why + '.';
  const out = [];
  if (!m.pools_found) out.push(check('liquidity', 'DEX liquidity', 'warn', 'No trading pool found on ' + m.venues.join(', ') + ' against the main quote assets (' + why + '). It may trade on another venue (for example Uniswap v4) or not at all.', 20, true));
  else if (L < 1_000) out.push(check('liquidity', 'DEX liquidity', 'fail', 'Trading pools exist but hold almost no liquidity (about ' + usd(L) + '). This is typical after liquidity has been pulled.' + note, 40, true));
  else if (L < 10_000) out.push(check('liquidity', 'DEX liquidity', 'fail', 'Very thin liquidity (about ' + usd(L) + ').' + note, 30, true));
  else if (L < 50_000) out.push(check('liquidity', 'DEX liquidity', 'warn', 'Low liquidity (about ' + usd(L) + ').' + note, 15, true));
  else if (L < 250_000) out.push(check('liquidity', 'DEX liquidity', 'warn', 'Modest liquidity (about ' + usd(L) + ').' + note, 6, true));
  else out.push(check('liquidity', 'DEX liquidity', 'pass', 'Deep liquidity (about ' + usd(L) + ' across ' + m.pair_count + ' pool' + (m.pair_count === 1 ? '' : 's') + ').' + note, 0, true));
  out.push(unavailable('token_age', 'Token age', why + ', so no listing date.', true));
  out.push(unavailable('sell_activity', 'Sell activity (honeypot hint)', why + '.'));
  return out;
}

function sellSimCheck(sim) {
  if (!sim) return unavailable('sell_simulation', 'Sell simulation (honeypot)', 'Not simulated: no trading pool was found to test against.');
  if (sim.status === 'ok') return check('sell_simulation', 'Sell simulation (honeypot)', 'pass', 'A simulated transfer into the trading pool (the first step of a sell) went through. This does not measure the sell tax.', 0);
  if (sim.status === 'sell_blocked') return { ...check('sell_simulation', 'Sell simulation (honeypot)', 'fail', 'Honeypot sign: in a simulation, sending the token into its trading pool (a sell) was blocked while a normal transfer worked (' + sim.reason + ').', 45, true), hard: true };
  if (sim.status === 'all_blocked') return check('sell_simulation', 'Sell simulation (honeypot)', 'fail', 'In a simulation, transfers of this token failed for a fresh wallet (' + sim.reason + '). Trading may be paused or restricted to certain wallets.', 25, true);
  return unavailable('sell_simulation', 'Sell simulation (honeypot)', 'Could not simulate: ' + sim.reason + '.');
}

const SOL_POOLS_MS = 30 * 60_000;
/** Pool addresses for a mint change rarely: cache the getProgramAccounts scan for 30 minutes (memory and D1). */
async function cachedSolanaPools(mint, rpc, db, nowMs) {
  const key = 'solpools:' + mint;
  const hit = cacheGet(key);
  if (hit) return hit;
  if (db?.prepare) {
    try {
      const row = await db.prepare('SELECT value, updated_at FROM cache_entries WHERE key = ?').bind(key).first();
      if (row && nowMs - row.updated_at < SOL_POOLS_MS) { const v = JSON.parse(row.value); cacheSet(key, v, SOL_POOLS_MS - (nowMs - row.updated_at)); return v; }
    } catch { /* rescan */ }
  }
  const found = await findSolanaPools(mint, rpc);
  if (found.failed === 0) {
    const v = { pools: found.pools.slice(0, 400), failed: 0, scanned: found.scanned };
    cacheSet(key, v, SOL_POOLS_MS);
    if (db?.prepare) { try { await db.prepare('INSERT INTO cache_entries (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at').bind(key, JSON.stringify(v), nowMs).run(); } catch { /* best effort */ } }
    return v;
  }
  return found;
}

async function solPriceUsd(fetchImpl) {
  const hit = cacheGet('verdict:solusd');
  if (hit) return hit;
  const body = await fetchJson('https://api.exchange.coinbase.com/products/SOL-USD/ticker', fetchImpl, { timeoutMs: 2000, headers: { 'user-agent': 'ZapToll/1.5 (+https://zaptoll.com)' } });
  const p = num(body?.price);
  if (!p) throw new Error('no SOL price');
  cacheSet('verdict:solusd', p, 60_000);
  return p;
}

/** Fallback when DexScreener is unavailable: read SOL/USDC/USDT reserves held by the pool accounts we found among the top holders. */
async function onchainLiquidity(poolOwners, rpcUrl, fetchImpl) {
  const owners = poolOwners.filter((o) => PER_POOL_AMMS.has(o.program)).slice(0, 6);
  const complete = owners.length === poolOwners.length;
  if (!owners.length) return null;
  const [solR, ...accts] = await Promise.all([
    settle(solPriceUsd(fetchImpl)),
    ...owners.map((o) => settle(solRpc(rpcUrl, 'getTokenAccountsByOwner', [o.owner, { programId: TOKEN_PROGRAM }, { encoding: 'jsonParsed' }], fetchImpl))),
  ]);
  if (!solR.ok) return null;
  let quoteUsd = 0; let pools = 0; let skipped = 0;
  owners.forEach((o, i) => {
    let q = 0;
    const list = accts[i].ok ? (accts[i].value?.value || []) : [];
    // A single pool owns only its own few vaults; owners with many token accounts are shared vaults, so skip them.
    if (!accts[i].ok || list.length > 5) { skipped += 1; return; }
    for (const a of list) {
      const inf = a?.account?.data?.parsed?.info;
      const kind = QUOTE_MINTS[inf?.mint];
      const amt = num(inf?.tokenAmount?.uiAmountString);
      if (kind && amt) q += kind === 'SOL' ? amt * solR.value : amt;
    }
    if (o.program === PUMP_FUN && o.lamports) q += (o.lamports / 1e9) * solR.value;
    if (q > 1) { quoteUsd += q; pools += 1; }
  });
  if (!pools) return null;
  return { liquidity_usd: round(quoteUsd * 2, 0), pools, complete: complete && skipped === 0 };
}

async function solanaToken(address, mintInfo, programOwner, rpcUrl, fetchImpl, nowMs, onHelius, cacheDb) {
  const info = mintInfo.data?.parsed?.info || {};
  const is2022 = programOwner === TOKEN_2022;
  const [largestR, assetR, dexR] = await Promise.all([
    settle(solRpc(rpcUrl, 'getTokenLargestAccounts', [address], fetchImpl)),
    onHelius ? settle(solRpc(rpcUrl, 'getAsset', { id: address }, fetchImpl)) : Promise.resolve({ ok: false }),
    settle(dexPairsCached('solana', address, fetchImpl, cacheDb, nowMs)),
  ]);

  // Holders first: the pool accounts found here also feed the on-chain liquidity fallback.
  let holders = null; let holderShares = null; let holderWhy = 'The RPC did not return the largest holders in time (common for very widely held tokens).';
  const poolOwners = [];
  if (largestR.ok && Array.isArray(largestR.value?.value)) {
    const supply = num(info.supply);
    const accounts = largestR.value.value.filter((x) => num(x.amount));
    const owners = await settle(solRpc(rpcUrl, 'getMultipleAccounts', [accounts.map((x) => x.address), { encoding: 'jsonParsed' }], fetchImpl));
    const ownerList = owners.ok ? (owners.value?.value || []).map((acc) => acc?.data?.parsed?.info?.owner || null) : [];
    const uniqueOwners = [...new Set(ownerList.filter(Boolean))];
    const ownerAccts = uniqueOwners.length ? await settle(solRpc(rpcUrl, 'getMultipleAccounts', [uniqueOwners, { encoding: 'base64', dataSlice: { offset: 0, length: 0 } }], fetchImpl)) : { ok: true, value: { value: [] } };
    const programHeld = new Map();
    if (ownerAccts.ok) (ownerAccts.value?.value || []).forEach((acc, i) => {
      const o = uniqueOwners[i];
      if (KNOWN_POOL_AUTHORITIES.has(o) || (acc && acc.owner && acc.owner !== SYSTEM_PROGRAM)) programHeld.set(o, { owner: o, program: acc?.owner || null, lamports: num(acc?.lamports) || 0 });
    });
    if (supply && supply > 0 && owners.ok && ownerAccts.ok) {
      let top1 = 0; let top10 = 0; let pooled = 0; let counted = 0;
      accounts.forEach((x, i) => {
        const share = (num(x.amount) / supply) * 100;
        const o = ownerList[i];
        if (o && programHeld.has(o)) { pooled += share; return; }
        if (counted === 0) top1 = share;
        if (counted < 10) top10 += share;
        counted += 1;
      });
      poolOwners.push(...programHeld.values());
      holders = { top1_pct: round(top1, 1), top10_pct: round(top10, 1), program_or_pool_held_pct: round(pooled, 1), method: 'largest 20 token accounts; accounts owned by programs (pools, vaults) excluded' };
      holderShares = { top1, top10 };
    } else holderWhy = 'Could not read holder owners in time.';
  }

  let market = dexR.ok ? marketFromPairs(dexR.value, address, nowMs) : null;
  if (market && dexR.value?.stale_minutes) market.stale_minutes = dexR.value.stale_minutes;
  let marketSource = dexR.ok ? (dexR.value?.stale_minutes ? 'dexscreener_cached' : 'dexscreener') : null;
  if (!market) {
    const why = dexR.ok ? 'DexScreener had no data for this token' : 'DexScreener was unavailable';
    const rpc = (method, params) => solRpc(rpcUrl, method, params, fetchImpl);
    const isQuote = Boolean(SOL_QUOTES[address]);
    const [est, scan, sigs, solR] = await Promise.all([
      settle(onchainLiquidity(poolOwners, rpcUrl, fetchImpl)),
      isQuote ? Promise.resolve({ ok: false }) : settle(cachedSolanaPools(address, rpc, cacheDb, nowMs)),
      settle(solRpc(rpcUrl, 'getSignaturesForAddress', [address, { limit: 1000 }], fetchImpl)),
      settle(solPriceUsd(fetchImpl)),
    ]);
    const sigList = sigs.ok && Array.isArray(sigs.value) ? sigs.value : null;
    const oldest = sigList && sigList.length && sigList.length < 1000 ? sigList[sigList.length - 1]?.blockTime : null;
    const ageInfo = { age_ms: oldest ? Math.max(0, nowMs - oldest * 1000) : null, sig_count: sigList ? sigList.length : null };
    const val = scan.ok && solR.ok ? await settle(valueSolanaPools(scan.value, rpc, solR.value, nowMs)) : { ok: false };
    const price = num(assetR.ok ? assetR.value?.token_info?.price_info?.price_per_token : null);
    if (isQuote) {
      market = { estimated: true, quote_asset: true, why, liquidity_reported: true, liquidity_usd: null, complete: true, price_usd: price, ...ageInfo };
      marketSource = 'onchain_estimate';
    } else if (val.ok && val.value) {
      const v = val.value;
      // Pools found among the top holders (pump.fun, PumpSwap) only count when the program scan found none, since they are not activity-checked.
      const holderLiq = !v.pools_found && est.ok && est.value ? est.value.liquidity_usd : 0;
      market = { estimated: true, why, venues: [...SOL_VENUES, ...(holderLiq ? ['pump.fun or PumpSwap pools among the top holders'] : [])], liquidity_reported: true, liquidity_usd: Math.max(v.liquidity_usd, holderLiq), idle_usd: v.idle_usd, idle_days: v.idle_days, pair_count: v.pools, pools_found: v.pools_found + (holderLiq ? 1 : 0), complete: v.complete, price_usd: price, fdv_usd: null, volume_24h_usd: null, price_change_24h_pct: null, top_pair: v.top ? { dex: v.top.venue, pair_address: v.top.pool, liquidity_usd: v.top.liquidity_usd, url: null, chain: 'solana' } : null, ...ageInfo };
      marketSource = 'onchain_estimate';
    } else if (est.ok && est.value) {
      market = { estimated: true, liquidity_reported: true, liquidity_usd: est.value.liquidity_usd, pair_count: est.value.pools, complete: est.value.complete, price_usd: num(assetR.ok ? assetR.value?.token_info?.price_info?.price_per_token : null), fdv_usd: null, volume_24h_usd: null, price_change_24h_pct: null, buys_24h: null, sells_24h: null, first_pair_created_at: null, age_ms: null, top_pair: null };
      marketSource = 'onchain_estimate';
      Object.assign(market, ageInfo, { why });
    }
  }
  if (market && !market.price_usd && assetR.ok) market.price_usd = num(assetR.value?.token_info?.price_info?.price_per_token);
  const issuer = knownIssuer('solana', address);
  const established = Boolean(issuer || (market && !market.estimated && market.liquidity_usd >= 1_000_000 && market.age_ms != null && market.age_ms >= 180 * 86400000));

  const checks = [];
  if (issuer) checks.push(check('known_issuer', 'Known issuer', 'info', 'Issued by ' + issuer + ', a regulated or widely used issuer. Issuer controls below are expected, but you are trusting the issuer.', 0));
  const issuerNote = ' That is typical for issuer-run tokens such as stablecoins, but it is still a trust assumption.';
  if (info.mintAuthority) checks.push(check('mint_authority', 'Mint authority', 'warn', 'An address can still mint new tokens and dilute holders.' + (established ? issuerNote : ''), established ? 5 : 25, true));
  else checks.push(check('mint_authority', 'Mint authority', 'pass', 'Mint authority is revoked: no one can create more tokens.', 0, true));
  if (info.freezeAuthority) checks.push(check('freeze_authority', 'Freeze authority', 'warn', 'An address can freeze any holder\'s tokens so they cannot sell.' + (established ? issuerNote : ''), established ? 5 : 20, true));
  else checks.push(check('freeze_authority', 'Freeze authority', 'pass', 'Freeze authority is revoked: no one can freeze your tokens.', 0, true));
  const exts = Array.isArray(info.extensions) ? info.extensions : [];
  const ext = (name) => exts.find((e) => e?.extension === name);
  if (!is2022) {
    checks.push(check('transfer_tax', 'Transfer tax', 'pass', 'Classic SPL token: no built-in transfer tax.'));
  } else {
    const fee = ext('transferFeeConfig');
    if (fee) {
      const st = fee.state || {};
      const bps = Math.max(num(st.newerTransferFee?.transferFeeBasisPoints) || 0, num(st.olderTransferFee?.transferFeeBasisPoints) || 0);
      const pct = bps / 100;
      if (pct > 10) checks.push(check('transfer_tax', 'Transfer tax', 'fail', 'Transfer tax is ' + pct + '% on every transfer.', 30));
      else if (pct > 0) checks.push(check('transfer_tax', 'Transfer tax', 'warn', 'Transfer tax is ' + pct + '% on every transfer.' + (st.transferFeeConfigAuthority ? ' The tax can be changed by its authority.' : ''), 10));
      else checks.push(check('transfer_tax', 'Transfer tax', st.transferFeeConfigAuthority ? 'warn' : 'pass', st.transferFeeConfigAuthority ? 'Tax is 0% now, but an authority can raise it.' : 'Tax extension present at 0% with no authority.', st.transferFeeConfigAuthority ? 10 : 0));
    } else checks.push(check('transfer_tax', 'Transfer tax', 'pass', 'Token-2022 token without a transfer-fee extension.'));
    const pd = ext('permanentDelegate');
    if (pd?.state?.delegate) checks.push({ ...check('permanent_delegate', 'Permanent delegate', 'fail', 'A permanent delegate can move or burn tokens from any wallet.', established ? 10 : 35), hard: !established });
    if (ext('nonTransferable')) checks.push({ ...check('non_transferable', 'Non-transferable', 'fail', 'Token is non-transferable: it cannot be sold or sent.', 50), hard: true });
    const hook = ext('transferHook');
    if (hook?.state?.programId) checks.push(check('transfer_hook', 'Transfer hook', 'warn', 'Custom program code runs on every transfer and could block sells.', 15));
    const das = ext('defaultAccountState');
    if (das && /frozen/i.test(String(das.state?.accountState || ''))) checks.push(check('default_frozen', 'Default frozen accounts', 'fail', 'New holder accounts start frozen; the issuer decides who can trade.', 25));
    if (ext('pausableConfig')) checks.push(check('pausable', 'Pausable', 'warn', 'An authority can pause all transfers.', established ? 3 : 15));
  }
  if (assetR.ok && assetR.value) {
    if (assetR.value.mutable) checks.push(check('metadata_mutable', 'Metadata can change', 'info', 'Name, symbol and logo can still be changed by the update authority.', established ? 0 : 5));
    else checks.push(check('metadata_mutable', 'Metadata can change', 'pass', 'Metadata is immutable.'));
  } else checks.push(unavailable('metadata_mutable', 'Metadata can change', onHelius ? 'Metadata lookup failed.' : 'Needs the Helius metadata API, which is not configured.'));

  if (holderShares) {
    const { top1, top10 } = holderShares;
    let status = 'pass'; let penalty = 0;
    let detail = 'Top wallet holds ' + holders.top1_pct + '%, top 10 hold ' + holders.top10_pct + '% (pools and program vaults excluded).';
    if (top1 > 50 || top10 > 80) { status = 'fail'; penalty = established ? 8 : 25; detail = 'Highly concentrated: ' + detail + ' A few wallets could dump on everyone.'; }
    else if (top1 > 20 || top10 > 50) { status = 'warn'; penalty = established ? 4 : 12; detail = 'Concentrated: ' + detail; }
    checks.push(check('holder_concentration', 'Holder concentration', status, detail, penalty, true));
  } else checks.push(unavailable('holder_concentration', 'Holder concentration', holderWhy, true));

  if (market?.estimated) checks.push(...estimatedMarketChecks(market, established));
  else if (dexR.ok || market) checks.push(...marketChecks(market, established));
  else {
    checks.push(unavailable('liquidity', 'DEX liquidity', 'DexScreener was unavailable and no readable pool was found on-chain.', true));
    checks.push(unavailable('token_age', 'Token age', 'DexScreener was unavailable.', true));
    checks.push(unavailable('sell_activity', 'Sell activity (honeypot hint)', 'DexScreener was unavailable.'));
  }
  checks.push(unavailable('sell_simulation', 'Sell simulation', 'We do not simulate a sell on Solana yet; see the sell-activity hint instead.'));
  checks.push(unavailable('lp_locked', 'LP locked or burned', 'Liquidity-lock status is not checked yet.'));
  const decimals = num(info.decimals);
  const token = {
    name: assetR.ok ? (assetR.value?.content?.metadata?.name || market?.name || null) : (market?.name || null),
    symbol: assetR.ok ? (assetR.value?.content?.metadata?.symbol || assetR.value?.token_info?.symbol || market?.symbol || null) : (market?.symbol || null),
    decimals,
    supply: info.supply && decimals != null ? round(Number(info.supply) / 10 ** decimals, 2) : null,
    program: is2022 ? 'token-2022' : 'spl-token',
    mint_authority: info.mintAuthority || null,
    freeze_authority: info.freezeAuthority || null,
    extensions: exts.map((e) => e?.extension).filter(Boolean),
    known_issuer: issuer,
    holders,
  };
  return { checks, market, token, established, marketSource };
}

function ageCheck(ageMs, what) {
  if (ageMs < 86400000) return check('token_age', 'Token age', 'fail', what + ' only ' + ageText(ageMs) + ' ago. Most rugs happen in the first days.', 20, true);
  if (ageMs < 7 * 86400000) return check('token_age', 'Token age', 'warn', what + ' ' + ageText(ageMs) + ' ago.', 12, true);
  if (ageMs < 30 * 86400000) return check('token_age', 'Token age', 'warn', what + ' ' + ageText(ageMs) + ' ago.', 5, true);
  return check('token_age', 'Token age', 'pass', what + ' ' + ageText(ageMs) + ' ago.', 0, true);
}

function estimatedMarketChecks(m, established) {
  const L = m.liquidity_usd || 0;
  const why = m.why || 'DexScreener was unavailable';
  const venues = m.venues || ['pump.fun', 'PumpSwap', 'Orca', 'Meteora DLMM', 'Raydium CLMM'];
  const note = ' Estimated from on-chain pool reserves (' + venues.join(', ') + ') because ' + why + '.';
  const idle = m.idle_usd >= 1000 ? ' Another ' + usd(m.idle_usd) + ' sits in pools with no trades for ' + (m.idle_days != null ? m.idle_days + '+ days' : 'a long time') + ' and is not counted.' : '';
  const out = [];
  if (m.quote_asset) out.push(check('liquidity', 'DEX liquidity', 'pass', 'This is one of the main quote assets on Solana DEXes (pools are priced against it), so liquidity is deep.', 0, true));
  else if (L >= 250_000) out.push(check('liquidity', 'DEX liquidity', 'pass', 'Deep liquidity (about ' + usd(L) + (m.pair_count ? ' across ' + m.pair_count + ' active pool' + (m.pair_count === 1 ? '' : 's') : '') + ').' + note + idle, 0, true));
  else if (!m.complete) out.push(unavailable('liquidity', 'DEX liquidity', why + ' and some pools could not be read on-chain (we found about ' + usd(L) + ' in the pools we can read).', true));
  else if (!m.pools_found && L === 0) out.push(check('liquidity', 'DEX liquidity', 'warn', 'No trading pool with SOL, USDC or USDT found on ' + venues.join(', ') + ' (' + why + '). It may trade on another venue or not at all.' + idle, 20, true));
  else if (L < 1_000) out.push(check('liquidity', 'DEX liquidity', 'fail', 'Active pools hold almost no liquidity (about ' + usd(L) + '). Selling could crash the price.' + note + idle, 40, true));
  else if (L < 10_000) out.push(check('liquidity', 'DEX liquidity', 'fail', 'Very thin liquidity (about ' + usd(L) + ').' + note + idle, 30, true));
  else if (L < 50_000) out.push(check('liquidity', 'DEX liquidity', 'warn', 'Low liquidity (about ' + usd(L) + ').' + note + idle, 15, true));
  else out.push(check('liquidity', 'DEX liquidity', 'warn', 'Modest liquidity (about ' + usd(L) + ').' + note + idle, 6, true));
  if (m.age_ms != null) out.push(ageCheck(m.age_ms, 'Token was created'));
  else if (m.sig_count >= 1000) out.push(check('token_age', 'Token age', 'info', 'Creation date not read: the token has a long on-chain history (1,000+ transactions), so we did not page back to its start.', 0));
  else out.push(unavailable('token_age', 'Token age', why + ', and the on-chain history could not be read.', true));
  out.push(unavailable('sell_activity', 'Sell activity (honeypot hint)', why + '; buy and sell counts come from DexScreener.'));
  return out;
}

async function solanaWallet(address, accountInfo, rpcUrl, fetchImpl, nowMs) {
  const sigsR = await settle(solRpc(rpcUrl, 'getSignaturesForAddress', [address, { limit: 1000 }], fetchImpl));
  const checks = [];
  const lamports = accountInfo ? num(accountInfo.lamports) : 0;
  let wallet = { sol_balance: lamports != null ? round(lamports / 1e9, 4) : null, transactions_seen: null, first_seen: null, last_seen: null };
  if (sigsR.ok && Array.isArray(sigsR.value)) {
    const sigs = sigsR.value;
    const times = sigs.map((s) => num(s.blockTime)).filter(Boolean);
    const failed = sigs.filter((s) => s.err).length;
    const full = sigs.length >= 1000;
    wallet = { ...wallet, transactions_seen: full ? '1000+' : sigs.length, first_seen: times.length ? new Date(Math.min(...times) * 1000).toISOString() : null, last_seen: times.length ? new Date(Math.max(...times) * 1000).toISOString() : null };
    if (!sigs.length) checks.push(check('wallet_history', 'Wallet history', 'warn', 'No transactions found: brand-new or unused wallet.', 25, true));
    else {
      const ageMs = nowMs - Math.min(...times) * 1000;
      if (full) checks.push(check('wallet_history', 'Wallet history', 'pass', 'Very active wallet (1000+ transactions; oldest in that window ' + ageText(ageMs) + ' ago).', 0, true));
      else if (ageMs < 86400000) checks.push(check('wallet_history', 'Wallet history', 'fail', 'Wallet first used ' + ageText(ageMs) + ' ago. Fresh wallets are often used for scams and rugs.', 25, true));
      else if (ageMs < 7 * 86400000) checks.push(check('wallet_history', 'Wallet history', 'warn', 'Wallet first used ' + ageText(ageMs) + ' ago (' + sigs.length + ' transactions).', 15, true));
      else checks.push(check('wallet_history', 'Wallet history', 'pass', 'Wallet active for ' + ageText(ageMs) + ' (' + sigs.length + ' transactions).', 0, true));
      if (sigs.length >= 20 && failed / sigs.length > 0.5) checks.push(check('failed_ratio', 'Failed transactions', 'warn', round((failed / sigs.length) * 100, 0) + '% of recent transactions failed (bot-like behaviour).', 10));
    }
  } else checks.push(unavailable('wallet_history', 'Wallet history', 'The RPC did not return the transaction history in time.', true));
  if (lamports === 0) checks.push(check('balance', 'SOL balance', 'info', 'Wallet holds no SOL right now.', 0));
  checks.push(unavailable('scam_lists', 'Scam or sanctions lists', 'Not checked: we do not use a scam-list feed.'));
  checks.push(unavailable('funding_source', 'Funding source', 'Where the wallet\'s money came from is not traced.'));
  return { checks, wallet };
}

function hasSelector(code, sel) { return code.includes('63' + sel); }
const ZERO32 = /^0x0*$/;
function wordToAddress(w) { if (!w || w === '0x' || w.length < 66) return null; return '0x' + w.slice(-40).toLowerCase(); }
function decodeString(hex) {
  if (!hex || hex === '0x') return null;
  try {
    const h = hex.slice(2);
    if (h.length === 64) { const bytes = h.match(/../g).map((b) => parseInt(b, 16)).filter((b) => b); return new TextDecoder().decode(new Uint8Array(bytes)).trim() || null; }
    const len = parseInt(h.slice(64, 128), 16);
    if (!Number.isFinite(len) || len > 200) return null;
    const bytes = (h.slice(128, 128 + len * 2).match(/../g) || []).map((b) => parseInt(b, 16));
    return new TextDecoder().decode(new Uint8Array(bytes)).replace(/[\u0000-\u001f]/g, '').trim() || null;
  } catch { return null; }
}

const IMPL_SLOT = '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc';
const SEL = {
  mint: ['40c10f19', 'a0712d68'],
  blacklist: ['f9f92be4', '0ecb93c0', '153b0d1e', '455a4396', '44337ea1', 'b515566a', 'd34628cc'],
  pause: ['8456cb59'],
  fees: ['061c82d0', '69fe0e2d', '0b78f9c0', '0cc835a3', '8b4cee08', '2e5bb6ff', '6db79437'],
  limits: ['ec28438a', 'd543dbeb', 'ea1644d5'],
  trading: ['8a8c523c', 'c9567bf9', 'c2e5ec04'],
};

async function evmVerdict(address, chain, kindHint, fetchImpl, nowMs, cacheDb, extraRpc = '') {
  const { dex } = EVM_CHAINS[chain];
  // An optional private RPC (for example a free Alchemy key) set as a secret goes first.
  const rpcs = [...(extraRpc ? [extraRpc] : []), ...EVM_CHAINS[chain].rpcs];
  let rpc = rpcs[0];
  const tryRpcs = async (calls) => {
    const why = [];
    for (let i = 0; i < rpcs.length; i++) {
      try {
        const out = await evmBatch(rpcs[i], calls, fetchImpl, i === rpcs.length - 1 ? 2500 : 1500);
        if (out[0] != null) { rpc = rpcs[i]; return out; }
        why.push((rpcs[i] === extraRpc ? 'private RPC' : new URL(rpcs[i]).hostname) + ': empty result');
      } catch (err) { why.push((rpcs[i] === extraRpc ? 'private RPC' : new URL(rpcs[i]).hostname) + ': ' + String(err?.message || 'failed').replace(/Upstream [^ ]+ /, 'Upstream ').slice(0, 80)); }
    }
    throw new HttpError(502, 'upstream_error', 'The ' + chain + ' RPC did not answer (' + why.join('; ') + '). You were not charged.', { refund: true });
  };
  const call = (data) => ['eth_call', [{ to: address, data }, 'latest']];
  const [batchR, dexR] = await Promise.all([
    settle(tryRpcs([
      ['eth_getCode', [address, 'latest']],
      ['eth_getStorageAt', [address, IMPL_SLOT, 'latest']],
      call('0x8da5cb5b'), call('0x893d20e8'), call('0x06fdde03'), call('0x95d89b41'), call('0x313ce567'), call('0x18160ddd'),
      ['eth_getBalance', [address, 'latest']],
      ['eth_getTransactionCount', [address, 'latest']],
    ])),
    kindHint === 'wallet' ? Promise.resolve({ ok: false, skipped: true }) : settle(dexPairsCached(dex, address, fetchImpl, cacheDb, nowMs)),
  ]);
  if (!batchR.ok) throw batchR.error;
  const [code, implSlot, ownerW, getOwnerW, nameW, symbolW, decW, supplyW, balW, nonceW] = batchR.value;
  if (code == null) throw new HttpError(502, 'upstream_error', 'The ' + chain + ' RPC did not answer. You were not charged.', { refund: true });
  const delegated = typeof code === 'string' && code.toLowerCase().startsWith('0xef0100') && code.length === 48;
  const isContract = code && code !== '0x' && !delegated;
  if (!isContract || kindHint === 'wallet') {
    if (isContract) throw new HttpError(400, 'not_a_wallet', 'That address is a contract, not a wallet. Use kind token for token contracts.', { refund: true });
    const checks = [];
    const nonce = nonceW ? parseInt(nonceW, 16) : null;
    const bal = balW ? Number(BigInt(balW)) / 1e18 : null;
    if (nonce == null) checks.push(unavailable('wallet_history', 'Wallet history', 'The RPC did not return the transaction count.', true));
    else if (nonce === 0) checks.push(check('wallet_history', 'Wallet history', 'warn', 'This wallet has never sent a transaction.', 20, true));
    else if (nonce < 5) checks.push(check('wallet_history', 'Wallet history', 'warn', 'Only ' + nonce + ' outgoing transactions so far.', 10, true));
    else checks.push(check('wallet_history', 'Wallet history', 'pass', nonce + ' outgoing transactions.', 0, true));
    if (delegated) checks.push(check('delegation', 'Smart-account delegation', 'info', 'This wallet has delegated its code (EIP-7702) to ' + '0x' + code.slice(8) + '. Normal for smart-wallet features, but that contract can act for the wallet.', 3));
    checks.push(unavailable('wallet_age', 'Wallet age', 'Needs a block-explorer index; free commercial options are not available, so it is not checked.', true));
    checks.push(unavailable('scam_lists', 'Scam or sanctions lists', 'Not checked: we do not use a scam-list feed.'));
    return { kind: 'wallet', rpc, checks, wallet: { native_balance: bal != null ? round(bal, 6) : null, outgoing_transactions: nonce } };
  }
  const decimals = decW && decW !== '0x' ? parseInt(decW.slice(-64), 16) : null;
  const supplyRaw = supplyW && supplyW !== '0x' ? BigInt('0x' + (supplyW.slice(2) || '0')) : null;
  if (supplyRaw == null && decimals == null) throw new HttpError(400, 'not_a_token', 'That contract does not look like an ERC-20 token (no totalSupply or decimals). You were not charged.', { refund: true });
  let market = dexR.ok ? marketFromPairs(dexR.value, address, nowMs) : null;
  if (market && dexR.value?.stale_minutes) market.stale_minutes = dexR.value.stale_minutes;
  let marketSource = dexR.ok ? (dexR.value?.stale_minutes ? 'dexscreener_cached' : 'dexscreener') : null;
  let sellPool = market?.top_pair?.pair_address && /^0x[0-9a-fA-F]{40}$/.test(market.top_pair.pair_address) ? market.top_pair.pair_address : null;
  if ((!dexR.ok || !market) && EVM_DEX[chain]) {
    // DexScreener unavailable or without data: read liquidity straight from the DEX pool contracts.
    const nat = await settle(coinbaseSpot(EVM_DEX[chain].native + '-USD', fetchImpl));
    const est = await settle(evmPoolLiquidity({ chain, token: address, decimals, nativeUsd: nat.ok ? nat.value : null, batch: (calls) => evmBatch(rpc, calls, fetchImpl, 4000) }));
    if (est.ok && est.value && est.value.native_priced) {
      const v = est.value;
      market = { estimated: true, why: dexR.ok ? 'DexScreener had no data for this token' : 'DexScreener was unavailable', liquidity_reported: true, liquidity_usd: v.liquidity_usd, pair_count: v.pools_with_liquidity, pools_found: v.pools_found, venues: v.venues, price_usd: v.price_usd, top_pair: v.top_pool ? { dex: v.top_pool.venue, pair_address: v.top_pool.pool, liquidity_usd: v.top_pool.liquidity_usd, url: null, chain: EVM_CHAINS[chain].dex } : null };
      marketSource = 'onchain_estimate';
      sellPool = v.sell_pool;
    }
  }
  const sim = sellPool ? await settle(simulateSellTransfer({ rpc, token: address, pool: sellPool, fetchImpl })) : null;
  const issuer = knownIssuer(chain, address);
  const established = Boolean(issuer || (market && market.liquidity_usd >= 1_000_000 && market.age_ms != null && market.age_ms >= 180 * 86400000));
  const checks = [];
  if (issuer) checks.push(check('known_issuer', 'Known issuer', 'info', 'Issued by ' + issuer + ', a regulated or widely used issuer. Admin controls below are expected, but you are trusting the issuer.', 0));
  let scanCode = code.toLowerCase();
  const isMinimalProxy = scanCode.startsWith('0x363d3d373d3d3d363d73');
  const impl = implSlot && !ZERO32.test(implSlot) ? wordToAddress(implSlot) : (isMinimalProxy ? '0x' + scanCode.slice(22, 62) : null);
  if (impl) {
    const implCode = await settle(evmBatch(rpc, [['eth_getCode', [impl, 'latest']]], fetchImpl));
    if (implCode.ok && implCode.value[0]) scanCode += implCode.value[0].toLowerCase();
  }
  if (implSlot && !ZERO32.test(implSlot)) checks.push(check('proxy', 'Upgradeable proxy', 'warn', 'Upgradeable proxy: whoever controls it can replace the token\'s code at any time.' + (established ? ' Common for issuer-run tokens such as stablecoins.' : ''), established ? 4 : 15, true));
  else if (isMinimalProxy) checks.push(check('proxy', 'Upgradeable proxy', 'info', 'Minimal clone of a fixed implementation (not upgradeable).', 0, true));
  else checks.push(check('proxy', 'Upgradeable proxy', 'pass', 'Not an EIP-1967 upgradeable proxy.', 0, true));
  const ownerAddr = wordToAddress(ownerW) || wordToAddress(getOwnerW);
  const renounced = ownerAddr === '0x0000000000000000000000000000000000000000' || ownerAddr === '0x000000000000000000000000000000000000dead';
  if (!ownerAddr) checks.push(check('owner', 'Owner privileges', 'info', 'No owner() function. Admin roles, if any, use another pattern we do not read.', 0, true));
  else if (renounced) checks.push(check('owner', 'Owner privileges', 'pass', 'Ownership is renounced (owner is the zero or dead address).', 0, true));
  else checks.push(check('owner', 'Owner privileges', 'warn', 'Contract has an active owner (' + ownerAddr + ') who may hold admin powers.', established ? 2 : 8, true));
  const active = !renounced;
  const found = (k) => SEL[k].some((s) => hasSelector(scanCode, s));
  const scale = established ? 0.25 : (active ? 1 : 0.2);
  const pen = (p) => Math.round(p * scale);
  const caveat = active ? '' : ' Ownership is renounced, so owner-only functions should be dead, unless another role controls them.';
  if (found('mint')) checks.push(check('mint_function', 'Can mint more', active ? 'warn' : 'info', 'The code has a mint function: new tokens can likely be created.' + caveat, pen(20)));
  else checks.push(check('mint_function', 'Can mint more', 'pass', 'No standard mint function found in the code.'));
  if (found('blacklist')) checks.push(check('blacklist', 'Blacklist', active ? 'warn' : 'info', 'The code has a blacklist function: addresses can be blocked from selling.' + caveat, pen(18)));
  if (found('pause')) checks.push(check('pause', 'Pausable', active ? 'warn' : 'info', 'Transfers can be paused.' + caveat, pen(10)));
  if (found('fees')) checks.push(check('tax_control', 'Tax can change', active ? 'warn' : 'info', 'The code has a tax/fee setter: buy or sell taxes can be changed.' + caveat, pen(15)));
  if (found('limits')) checks.push(check('tx_limits', 'Transaction limits', 'info', 'Max-transaction or max-wallet limits can be set.' + caveat, pen(6)));
  if (found('trading')) checks.push(check('trading_switch', 'Trading switch', active ? 'warn' : 'info', 'Trading can be turned on by the owner (and in some contracts back off).' + caveat, pen(8)));
  if (supplyRaw === 0n) checks.push(check('supply', 'Supply', 'warn', 'Total supply is zero.', 10));
  checks.push(unavailable('transfer_tax', 'Actual buy/sell tax', 'Needs a sell simulation; free commercial sources for this are not available, so it is not checked.'));
  checks.push(sim ? (sim.ok ? sellSimCheck(sim.value) : unavailable('sell_simulation', 'Sell simulation (honeypot)', 'The simulation did not complete.')) : sellSimCheck(null));
  checks.push(unavailable('holder_concentration', 'Holder concentration', 'Needs a holder index; free commercial sources are not available on EVM, so it is not checked.', true));
  checks.push(unavailable('lp_locked', 'LP locked or burned', 'Liquidity-lock status is not checked yet.'));
  if (marketSource === 'onchain_estimate') checks.push(...evmEstimatedChecks(market));
  else if (dexR.ok) checks.push(...marketChecks(market, established));
  else { checks.push(unavailable('liquidity', 'DEX liquidity', 'DexScreener was unavailable (rate limited or slow).', true)); checks.push(unavailable('token_age', 'Token age', 'DexScreener was unavailable.', true)); checks.push(unavailable('sell_activity', 'Sell activity (honeypot hint)', 'DexScreener was unavailable.')); }
  const token = {
    name: decodeString(nameW) || market?.name || null,
    symbol: decodeString(symbolW) || market?.symbol || null,
    decimals,
    supply: supplyRaw != null && decimals != null && decimals < 80 ? round(Number(supplyRaw) / 10 ** decimals, 2) : null,
    owner: ownerAddr,
    proxy_implementation: impl,
    known_issuer: issuer,
  };
  return { kind: 'token', rpc, checks, market, token, established, marketSource, nativeSymbol: EVM_DEX[chain]?.native };
}

function publicChecks(checks) { return checks.map(({ core, hard, cap, ...c }) => c); }

export async function computeVerdict(query, ctx = {}) {
  const fetchImpl = ctx.fetchImpl || globalThis.fetch.bind(globalThis);
  const nowMs = ctx.nowMs || Date.now();
  const { address, chain, kind } = query;
  const sources = [];
  let result;
  if (chain === 'solana') {
    const rpcUrl = ctx.config?.solanaRpcUrl || DEFAULT_SOLANA_RPC;
    const onHelius = /helius/i.test(new URL(rpcUrl).hostname);
    sources.push(onHelius ? 'Solana RPC (Helius)' : 'Solana public RPC');
    const acct = await solRpc(rpcUrl, 'getAccountInfo', [address, { encoding: 'jsonParsed' }], fetchImpl);
    const v = acct?.value || null;
    const owner = v?.owner;
    const ptype = v?.data?.parsed?.type;
    if ((owner === TOKEN_PROGRAM || owner === TOKEN_2022) && ptype === 'mint') {
      if (kind === 'wallet') throw new HttpError(400, 'not_a_wallet', 'That address is a token mint, not a wallet. Use kind token or auto.', { refund: true });
      const t = await solanaToken(address, v, owner, rpcUrl, fetchImpl, nowMs, onHelius, ctx.cacheDb ?? ctx.db);
      if (t.marketSource && t.marketSource.startsWith('dexscreener')) sources.push('DexScreener');
      if (t.marketSource === 'onchain_estimate') sources.push(t.market?.quote_asset ? 'Solana RPC (quote asset)' : 'On-chain DEX pool reserves', 'Coinbase (SOL price)');
      result = { kind: 'token', ...t };
    } else if ((owner === TOKEN_PROGRAM || owner === TOKEN_2022) && ptype === 'account') {
      throw new HttpError(400, 'token_account', 'That is a token account, not a mint or wallet. Its mint is ' + (v.data.parsed.info?.mint || 'unknown') + ' and its owner wallet is ' + (v.data.parsed.info?.owner || 'unknown') + '. You were not charged.', { refund: true });
    } else if (v && v.executable) {
      throw new HttpError(400, 'program_account', 'That address is a program, not a token or wallet. You were not charged.', { refund: true });
    } else if (v && owner && owner !== SYSTEM_PROGRAM) {
      throw new HttpError(400, 'unsupported_account', 'That address is owned by a program (not a token mint or a normal wallet). You were not charged.', { refund: true });
    } else {
      if (kind === 'token') throw new HttpError(404, 'token_not_found', 'No token mint at that address on Solana. You were not charged.', { refund: true });
      const w = await solanaWallet(address, v, rpcUrl, fetchImpl, nowMs);
      result = { kind: 'wallet', ...w, market: null };
    }
  } else {
    const extra = String(ctx.config?.evmRpc?.[chain] || '');
    const e = await evmVerdict(address, chain, kind, fetchImpl, nowMs, ctx.cacheDb ?? ctx.db, extra);
    sources.push(e.rpc === extra ? chain + ' RPC (private endpoint)' : 'Public ' + chain + ' RPC (' + new URL(e.rpc).hostname + ')');
    if (e.marketSource && e.marketSource.startsWith('dexscreener')) sources.push('DexScreener');
    if (e.marketSource === 'onchain_estimate') sources.push('On-chain DEX pool reserves', 'Coinbase (' + e.nativeSymbol + ' price)');
    result = { market: null, ...e };
  }
  const liq = result.checks.find((c) => c.id === 'liquidity');
  if (result.kind === 'token' && !result.established && liq && liq.status === 'unavailable') {
    result.checks.push({ ...check('grade_cap', 'Grade capped', 'warn', 'Liquidity could not be checked right now, so the grade is capped at C. Try again in a minute.', 0), cap: 69 });
  }
  if (result.marketSource === 'dexscreener_cached' && result.market?.stale_minutes) result.checks.push(check('market_data_age', 'Market data age', 'info', 'Market data is about ' + result.market.stale_minutes + ' minutes old because DexScreener was rate limiting.', 0));
  const g = grade(result.checks, result.kind);
  const m = result.market;
  return {
    object: 'token_verdict',
    address,
    chain,
    kind: result.kind,
    grade: g.grade,
    score: g.score,
    verdict: g.verdict,
    confidence: g.confidence,
    summary: g.summary,
    reasons: g.reasons,
    positives: g.positives,
    checks: publicChecks(result.checks),
    unavailable_checks: result.checks.filter((c) => c.status === 'unavailable').map((c) => c.id),
    token: result.token || null,
    wallet: result.wallet || null,
    market: m ? { source: result.marketSource || null, stale_minutes: result.marketSource === 'dexscreener_cached' ? (m.stale_minutes ?? null) : undefined, price_usd: m.price_usd, liquidity_usd: m.liquidity_usd, fdv_usd: m.fdv_usd, volume_24h_usd: m.volume_24h_usd, price_change_24h_pct: m.price_change_24h_pct, buys_24h: m.buys_24h, sells_24h: m.sells_24h, pair_count: m.pair_count, first_pair_created_at: m.first_pair_created_at, top_pair: m.top_pair } : null,
    established_token: Boolean(result.established),
    sources,
    attribution: sources.includes('DexScreener') ? 'Market data from DexScreener (dexscreener.com).' : undefined,
    disclaimer: VERDICT_DISCLAIMER,
    as_of: new Date(nowMs).toISOString(),
  };
}

async function sha256Short(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].slice(0, 12).map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** One row per paid verdict. No key id or wallet is stored, only a one-way hash for counting unique payers. */
export async function logVerdict(db, verdict, { channel = 'credits', payer = null, cached = false, nowMs = Date.now() } = {}) {
  if (!db?.prepare) return null;
  const id = 'vd_' + crypto.randomUUID().replace(/-/g, '').slice(0, 20);
  try {
    const m = verdict.market || {};
    await db.prepare('INSERT INTO verdicts (id, created_at, chain, address, kind, grade, score, confidence, reasons_json, price_usd, liquidity_usd, pair_address, pair_chain, pair_liquidity_usd, channel, payer_hash, cached) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(id, nowMs, verdict.chain, verdict.address, verdict.kind, verdict.grade, verdict.score, verdict.confidence, JSON.stringify(verdict.reasons || []).slice(0, 4000), m.price_usd ?? null, m.liquidity_usd ?? null, m.top_pair?.pair_address ?? null, m.top_pair?.chain ?? null, m.top_pair?.liquidity_usd ?? null, channel, payer ? await sha256Short('zt-verdict:' + payer) : null, cached ? 1 : 0)
      .run();
    return id;
  } catch (err) {
    console.log(JSON.stringify({ event: 'verdict_log_error', message: err instanceof Error ? err.message.slice(0, 200) : 'log failed' }));
    return null;
  }
}

export async function tokenVerdictTool(query, ctx = {}) {
  const key = 'verdict:' + query.chain + ':' + query.kind + ':' + query.address;
  let verdict = cacheGet(key);
  const cached = Boolean(verdict);
  if (!verdict) {
    verdict = await computeVerdict(query, ctx);
    cacheSet(key, verdict, CACHE_MS);
  }
  const verdictId = await logVerdict(ctx.db, verdict, { channel: ctx.channel || 'credits', payer: ctx.payer || null, cached });
  return { ...verdict, verdict_id: verdictId, cached };
}

const DAY = 86400000;
export const OUTCOME_WINDOWS = [{ col: '24h', ms: DAY }, { col: '7d', ms: 7 * DAY }];

/** Scheduled: compare price and liquidity 24 hours and 7 days after each token verdict. */
export async function checkVerdictOutcomes(db, fetchImpl, { nowMs = Date.now(), batch = 30 } = {}) {
  if (!db?.prepare) return { skipped: true };
  const summary = {};
  for (const w of OUTCOME_WINDOWS) {
    const due = nowMs - w.ms;
    const rows = (await db.prepare('SELECT id, pair_chain, pair_address, price_usd, pair_liquidity_usd, kind FROM verdicts WHERE checked_' + w.col + '_at IS NULL AND created_at <= ? ORDER BY created_at ASC LIMIT ?').bind(due, batch).all()).results || [];
    if (!rows.length) { summary[w.col] = 0; continue; }
    const byChain = new Map();
    for (const r of rows) {
      if (r.kind !== 'token' || !r.pair_address || !r.pair_chain || r.price_usd == null) continue;
      if (!byChain.has(r.pair_chain)) byChain.set(r.pair_chain, new Set());
      byChain.get(r.pair_chain).add(r.pair_address);
    }
    const pairs = new Map();
    let fetchFailed = false;
    for (const [chainId, set] of byChain) {
      try {
        const body = await fetchJson('https://api.dexscreener.com/latest/dex/pairs/' + chainId + '/' + [...set].join(','), fetchImpl, { timeoutMs: 8000 });
        for (const p of body?.pairs || (body?.pair ? [body.pair] : [])) if (p?.pairAddress) pairs.set(chainId + ':' + p.pairAddress, p);
      } catch { fetchFailed = true; }
    }
    if (fetchFailed && !pairs.size && byChain.size) { summary[w.col] = 'retry'; continue; }
    const stmts = [];
    for (const r of rows) {
      let outcome;
      if (r.kind !== 'token' || !r.pair_address || r.price_usd == null) outcome = { status: 'no_market' };
      else {
        const p = pairs.get(r.pair_chain + ':' + r.pair_address);
        if (!p) outcome = { status: 'pair_missing', rugged: null, note: 'The pool is no longer listed on DexScreener (often removed after liquidity is pulled, but not proof).' };
        else {
          const price = num(p.priceUsd);
          const liq = num(p.liquidity?.usd);
          const priceChange = price != null && r.price_usd ? round(((price - r.price_usd) / r.price_usd) * 100, 1) : null;
          const liqChange = liq != null && r.pair_liquidity_usd ? round(((liq - r.pair_liquidity_usd) / r.pair_liquidity_usd) * 100, 1) : null;
          const rugged = (liqChange != null && liqChange <= -90) || (priceChange != null && priceChange <= -90);
          outcome = { status: 'checked', price_usd: price, price_change_pct: priceChange, liquidity_usd: liq, liquidity_change_pct: liqChange, liquidity_pulled: liqChange != null && liqChange <= -90, rugged };
        }
      }
      stmts.push(db.prepare('UPDATE verdicts SET outcome_' + w.col + '_json = ?, checked_' + w.col + '_at = ? WHERE id = ?').bind(JSON.stringify(outcome), nowMs, r.id));
    }
    if (stmts.length) await db.batch(stmts);
    summary[w.col] = stmts.length;
  }
  return summary;
}
