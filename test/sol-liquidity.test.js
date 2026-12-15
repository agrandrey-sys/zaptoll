import test from 'node:test';
import assert from 'node:assert/strict';
import { b58encode, findSolanaPools, valueSolanaPools, WSOL } from '../src/sol-liquidity.js';

const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function b58decode(s) {
  let n = 0n; for (const c of s) n = n * 58n + BigInt(ALPHABET.indexOf(c));
  const out = []; while (n > 0n) { out.unshift(Number(n & 255n)); n >>= 8n; }
  for (const c of s) { if (c === '1') out.unshift(0); else break; }
  while (out.length < 32) out.unshift(0);
  return Uint8Array.from(out);
}
const addr = (n) => b58encode(Uint8Array.from({ length: 32 }, (_, i) => (i * 7 + n * 13 + 1) % 256));
const MINT = addr(1);
const VAULT_GOOD = addr(2);
const VAULT_IDLE = addr(3);
const VAULT_SPAM = addr(4);
const OTHER = addr(5);

// Raydium CPMM slice starts at 72: vault0 @72, vault1 @104, mint0 @168, mint1 @200 (slice length 160).
function cpmmSlice(mint0, mint1, vault1) {
  const d = new Uint8Array(160);
  d.set(b58decode(vault1), 104 - 72); d.set(b58decode(mint0), 168 - 72); d.set(b58decode(mint1), 200 - 72);
  return btoa(String.fromCharCode(...d));
}

function fakeRpc({ failCpmm = false } = {}) {
  const calls = [];
  const rpc = async (method, params) => {
    calls.push(method);
    if (method === 'getProgramAccounts') {
      const [program, cfg] = params;
      if (program !== 'CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C' || cfg.filters[1].memcmp.offset !== 168) return [];
      if (failCpmm) throw new Error('rate limited');
      return [
        { pubkey: 'PoolGood', account: { data: [cpmmSlice(MINT, WSOL, VAULT_GOOD), 'base64'] } },
        { pubkey: 'PoolIdle', account: { data: [cpmmSlice(MINT, WSOL, VAULT_IDLE), 'base64'] } },
        { pubkey: 'PoolSpam', account: { data: [cpmmSlice(MINT, OTHER, VAULT_SPAM), 'base64'] } },
      ];
    }
    if (method === 'getMultipleAccounts') {
      return { value: params[0].map((v) => ({ data: { parsed: { info: { mint: WSOL, tokenAmount: { uiAmountString: v === VAULT_GOOD ? '1000' : '5000' } } } } })) };
    }
    if (method === 'getSignaturesForAddress') {
      const now = Date.UTC(2026, 11, 14) / 1000;
      return [{ blockTime: params[0] === 'PoolGood' ? now - 60 : now - 20 * 86400 }];
    }
    throw new Error('unexpected ' + method);
  };
  return { rpc, calls };
}

test('base58 encoding matches known addresses', () => {
  assert.equal(b58encode(new Uint8Array(32)), '11111111111111111111111111111111');
  assert.equal(b58encode(b58decode(WSOL)), WSOL);
});

test('Solana pools: keeps SOL/USDC/USDT pairs, values the quote side x2, and leaves idle pools out', async () => {
  const { rpc } = fakeRpc();
  const found = await findSolanaPools(MINT, rpc);
  assert.equal(found.failed, 0);
  assert.equal(found.pools.length, 2); // the junk-quoted pool is dropped
  const v = await valueSolanaPools(found, rpc, 100, Date.UTC(2026, 11, 14));
  assert.equal(v.liquidity_usd, 200000); // 1,000 SOL x $100 x 2, active pool only
  assert.equal(v.idle_usd, 1000000); // 5,000 SOL pool with no trades for 20 days is not counted
  assert.equal(v.idle_days, 20);
  assert.equal(v.pools, 1);
  assert.equal(v.top.pool, 'PoolGood');
});

test('Solana pools: a failed scan is reported as incomplete, not as zero liquidity', async () => {
  const { rpc } = fakeRpc({ failCpmm: true });
  const found = await findSolanaPools(MINT, rpc);
  assert.equal(found.failed, 1);
  const v = await valueSolanaPools(found, rpc, 100, Date.UTC(2026, 11, 14));
  assert.equal(v.complete, false);
});
