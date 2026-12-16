/** Shared upstream mock for token_verdict and x402 tests. Not a test file. */

export const VERDICT_RPC = 'https://mainnet.helius-rpc.com/?api-key=test';
export const VERDICT_NOW = Date.UTC(2026, 11, 14, 20, 0, 0);
const TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const T22 = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
export const RISKY = 'RiskyMint1111111111111111111111111111111111';
export const CLEAN = 'CxeanMint1111111111111111111111111111111111';
export const DELEG = 'DexegMint1111111111111111111111111111111111';
export const WALLET = 'EmptyWa11et11111111111111111111111111111111';
export const PAYTO = '8emY4QZBhzXCjakQoeovMJdyatXi6xN9HntrwNFvgHQL';

function mint(info, owner = TOKEN) { return { owner, lamports: 1, executable: false, data: { program: 'spl-token', parsed: { type: 'mint', info: { decimals: 6, supply: '1000000000000', isInitialized: true, ...info } } } }; }
const MINTS = {
  [RISKY]: mint({ mintAuthority: 'Auth111111111111111111111111111111111111111', freezeAuthority: 'Auth111111111111111111111111111111111111111' }),
  [CLEAN]: mint({ mintAuthority: null, freezeAuthority: null }),
  [DELEG]: mint({ mintAuthority: null, freezeAuthority: null, extensions: [{ extension: 'permanentDelegate', state: { delegate: 'De11111111111111111111111111111111111111111' } }] }, T22),
};
function pair(address, { liq, ageMs, buys, sells, price = 1, fdv = 1_000_000, change = 0, pairAddress = 'Pair' + address.slice(0, 6) }) {
  return { chainId: 'solana', dexId: 'raydium', pairAddress, url: 'https://dexscreener.com/solana/x', baseToken: { address, symbol: 'TKN', name: 'Token' }, quoteToken: { address: 'So11111111111111111111111111111111111111112', symbol: 'SOL' }, priceUsd: String(price), liquidity: { usd: liq }, fdv, volume: { h24: 1000 }, priceChange: { h24: change }, txns: { h24: { buys, sells } }, pairCreatedAt: VERDICT_NOW - ageMs };
}
const PAIRS = {
  [RISKY]: [pair(RISKY, { liq: 5000, ageMs: 2 * 3600e3, buys: 30, sells: 0 })],
  [CLEAN]: [pair(CLEAN, { liq: 3_000_000, ageMs: 400 * 86400e3, buys: 500, sells: 480, fdv: 50_000_000 })],
  [DELEG]: [pair(DELEG, { liq: 400_000, ageMs: 90 * 86400e3, buys: 50, sells: 40 })],
};

export function makeFetch(state = {}) {
  return async (url, init = {}) => {
    const u = new URL(url);
    if (u.hostname === 'mainnet.helius-rpc.com') {
      if (state.rpcDown) return new Response('down', { status: 503 });
      const { method, params } = JSON.parse(init.body);
      const ok = (result) => Response.json({ jsonrpc: '2.0', id: 1, result });
      if (method === 'getAccountInfo') return ok({ value: MINTS[params[0]] || null });
      if (method === 'getTokenLargestAccounts') return ok({ value: [{ address: 'Acc1', amount: '600000000000' }, { address: 'Acc2', amount: '100000000000' }, { address: 'Acc3', amount: '50000000000' }] });
      if (method === 'getAsset') return ok({ mutable: false, content: { metadata: { name: 'Token', symbol: 'TKN' } } });
      if (method === 'getMultipleAccounts') {
        if (params[0][0] === 'Acc1') return ok({ value: params[0].map((a) => ({ owner: TOKEN, data: { parsed: { info: { owner: a === 'Acc1' ? 'PoolPda' : 'Holder' + a } } } })) });
        return ok({ value: params[0].map((o) => (o === 'PoolPda' ? { owner: 'AmmProgram1111111111111111111111111111111111' } : null)) });
      }
      if (method === 'getSignaturesForAddress') return ok([]);
      if (method === 'getSlot') return ok(123);
      if (method === 'getTokenAccountsByOwner') return ok({ value: [] });
      return Response.json({ jsonrpc: '2.0', id: 1, error: { message: 'nope' } });
    }
    if (u.hostname === 'api.dexscreener.com') {
      if (state.dexDown) return new Response('error code: 1015', { status: 429 });
      if (u.pathname.startsWith('/token-pairs/v1/solana/')) return Response.json(PAIRS[u.pathname.split('/').pop()] || []);
      if (u.pathname.startsWith('/latest/dex/pairs/')) return Response.json({ pairs: state.outcomePairs || [] });
      return Response.json([]);
    }
    if (u.hostname === 'ethereum-rpc.publicnode.com') {
      const calls = JSON.parse(init.body);
      const word = (hex) => '0x' + hex.padStart(64, '0');
      const out = calls.map((c) => {
        let result = null;
        if (c.method === 'eth_getCode') result = c.params[0] === '0x' + 'b'.repeat(40) ? '0x6080604052' + '6340c10f19' + '63f9f92be4' : '0x';
        if (c.method === 'eth_getStorageAt') result = word('cafe'.repeat(10));
        if (c.method === 'eth_call') {
          const sel = c.params[0].data;
          result = { '0x8da5cb5b': word('1234'.repeat(10)), '0x313ce567': word('12'), '0x18160ddd': word('de0b6b3a7640000') }[sel] || '0x';
        }
        if (c.method === 'eth_getBalance') result = '0x0';
        if (c.method === 'eth_getTransactionCount') result = '0x0';
        return { jsonrpc: '2.0', id: c.id, result };
      });
      return Response.json(out);
    }
    if (u.hostname === 'facilitator.payai.network') {
      if (u.pathname === '/supported') return Response.json({ kinds: [{ x402Version: 2, scheme: 'exact', network: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', extra: { feePayer: 'FeePayer11111111111111111111111111111111111' } }] });
      const body = JSON.parse(init.body);
      state.facilitatorCalls = (state.facilitatorCalls || []).concat(u.pathname);
      state.lastBody = body;
      if (u.pathname === '/verify') return Response.json(state.verify || { isValid: false, invalidReason: 'invalid_payload' }, { status: state.verify ? 200 : 400 });
      if (u.pathname === '/settle') return Response.json(state.settle || { success: false, errorReason: 'settle_failed' });
    }
    return new Response('not mocked', { status: 503 });
  };
}
