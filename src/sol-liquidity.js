/**
 * On-chain Solana DEX liquidity without DexScreener. Finds pools for a mint with getProgramAccounts
 * (memcmp on the mint, a fixed account size, and a small data slice so responses stay tiny) on
 * Raydium AMM v4, Raydium CPMM, Raydium CLMM, Orca Whirlpools and Meteora DLMM, keeps pools paired with
 * SOL, USDC or USDT, then reads the quote-side vault balances. Liquidity = 2 x the quote side.
 * PumpSwap and other venues are not scanned here (PumpSwap is too large for getProgramAccounts on
 * free RPC plans); pools among the top holders are still caught by the holder-based fallback.
 */

const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
export function b58encode(bytes) {
  let n = 0n;
  for (const b of bytes) n = (n << 8n) + BigInt(b);
  let out = '';
  while (n > 0n) { out = ALPHABET[Number(n % 58n)] + out; n /= 58n; }
  for (const b of bytes) { if (b === 0) out = '1' + out; else break; }
  return out;
}
function b64bytes(s) { const bin = atob(s); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return u; }

export const WSOL = 'So11111111111111111111111111111111111111112';
export const SOL_QUOTES = { [WSOL]: 'SOL', EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: 'USD', Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: 'USD' };

// [name, program, account size, slice start, slice length, mintA, vaultA, mintB, vaultB] (absolute byte offsets)
export const SOL_AMMS = [
  ['Raydium AMM', '675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8', 752, 336, 128, 400, 336, 432, 368],
  ['Raydium CPMM', 'CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C', 637, 72, 160, 168, 72, 200, 104],
  ['Raydium CLMM', 'CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK', 1544, 73, 128, 73, 137, 105, 169],
  ['Orca Whirlpool', 'whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc', 653, 101, 144, 101, 133, 181, 213],
  ['Meteora DLMM', 'LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo', 904, 88, 128, 88, 152, 120, 184],
];
export const SOL_VENUES = SOL_AMMS.map((a) => a[0]);

/** Find pools (quote vaults) for a mint. rpc(method, params) returns the JSON-RPC result or throws. */
export async function findSolanaPools(mint, rpc) {
  const jobs = [];
  for (const [name, program, size, sliceAt, sliceLen, mintA, vaultA, mintB, vaultB] of SOL_AMMS) {
    for (const side of ['A', 'B']) jobs.push({ name, program, size, sliceAt, sliceLen, mineAt: side === 'A' ? mintA : mintB, otherAt: side === 'A' ? mintB : mintA, otherVault: side === 'A' ? vaultB : vaultA });
  }
  const pools = []; let failed = 0;
  // Two waves of five keeps us well inside free RPC rate limits.
  for (let i = 0; i < jobs.length; i += 5) {
    const wave = jobs.slice(i, i + 5);
    const res = await Promise.all(wave.map((j) => rpc('getProgramAccounts', [j.program, { encoding: 'base64', filters: [{ dataSize: j.size }, { memcmp: { offset: j.mineAt, bytes: mint } }], dataSlice: { offset: j.sliceAt, length: j.sliceLen } }]).then((r) => r, () => null)));
    wave.forEach((j, k) => {
      const list = res[k];
      if (!Array.isArray(list)) { failed += 1; return; }
      for (const acc of list) {
        const raw = acc?.account?.data?.[0];
        if (!raw) continue;
        const d = b64bytes(raw);
        const other = b58encode(d.slice(j.otherAt - j.sliceAt, j.otherAt - j.sliceAt + 32));
        if (!SOL_QUOTES[other]) continue;
        pools.push({ venue: j.name, pool: acc.pubkey, quoteMint: other, quoteVault: b58encode(d.slice(j.otherVault - j.sliceAt, j.otherVault - j.sliceAt + 32)) });
      }
    });
  }
  return { pools, failed, scanned: jobs.length };
}

/** Value the quote side of each pool. Returns null when nothing could be read. */
export async function valueSolanaPools(found, rpc, solUsd, nowMs = Date.now()) {
  const pools = found.pools.slice(0, 200);
  if (!pools.length) return { liquidity_usd: 0, idle_usd: 0, idle_days: null, pools: 0, pools_found: 0, complete: found.failed === 0, top: null };
  const vaults = [...new Set(pools.map((p) => p.quoteVault))];
  const bal = new Map();
  for (let i = 0; i < vaults.length; i += 100) {
    const chunk = vaults.slice(i, i + 100);
    const r = await rpc('getMultipleAccounts', [chunk, { encoding: 'jsonParsed' }]);
    (r?.value || []).forEach((a, k) => { const inf = a?.data?.parsed?.info; if (inf) bal.set(chunk[k], { mint: inf.mint, amt: Number(inf.tokenAmount?.uiAmountString || 0) }); });
  }
  const valued = [];
  for (const p of pools) {
    const b = bal.get(p.quoteVault);
    if (!b || b.mint !== p.quoteMint || !Number.isFinite(b.amt)) continue;
    const usdVal = SOL_QUOTES[p.quoteMint] === 'SOL' ? b.amt * solUsd : b.amt;
    if (usdVal < 50) continue; // dust and spam pools
    valued.push({ ...p, liq: usdVal * 2 });
  }
  valued.sort((x, y) => y.liq - x.liq);
  // The biggest pools must also be trading: a pool with no transactions for days is parked money, not exit liquidity.
  const checkN = valued.filter((p) => p.liq >= 200).slice(0, 16);
  const lastTx = new Map();
  for (let i = 0; i < checkN.length; i += 4) {
    const wave = checkN.slice(i, i + 4);
    const res = await Promise.all(wave.map((p) => rpc('getSignaturesForAddress', [p.pool, { limit: 1 }]).then((r) => r, () => null)));
    wave.forEach((p, k) => { const t = Array.isArray(res[k]) && res[k][0]?.blockTime; lastTx.set(p.pool, Array.isArray(res[k]) ? (t ? t * 1000 : 0) : null); });
  }
  let total = 0; let idle = 0; let withLiq = 0; let top = null; let idleDays = null;
  for (const p of valued) {
    const t = lastTx.get(p.pool);
    if (t != null && nowMs - t > 3 * 86400000) { idle += p.liq; const d = t ? Math.round((nowMs - t) / 86400000) : null; idleDays = idleDays == null || (d != null && d < idleDays) ? d : idleDays; continue; }
    total += p.liq; withLiq += 1;
    if (!top || p.liq > top.liquidity_usd) top = { venue: p.venue, pool: p.pool, liquidity_usd: Math.round(p.liq), last_trade_at: t ? new Date(t).toISOString() : null };
  }
  return { liquidity_usd: Math.round(total), idle_usd: Math.round(idle), idle_days: idleDays, pools: withLiq, pools_found: found.pools.length, complete: found.failed === 0, top };
}
