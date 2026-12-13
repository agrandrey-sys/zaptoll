import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { usdToCredits } from '../src/prices.js';
import {
  CREDITS_PER_USD,
  DEFAULT_SOLANA_RPC_URL,
  MEMO_PROGRAM_IDS,
  SIGNATURE_PAGE_SIZE,
  USDC_MINT,
  decodeBase58,
  encodeBase58,
  extractKeyIds,
  parseSolanaUsdcDeposit,
  quoteUsdcBaseUnits,
  usdcInflowBaseUnits,
} from '../src/solana-usdc.js';
import worker, { handleRequest, handleScheduled } from '../src/worker.js';
import { createMemoryD1 } from '../support/d1-mock.js';
import { startApp } from '../support/helpers.js';

const OWNER = '9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin';
const ATA = 'AtaUsdc11111111111111111111111111111111111';
const OTHER = 'OtherOwner111111111111111111111111111111111';
const KEY_A = 'key_abcDEF1234567890';
const KEY_B = 'key_zzzZZZ1234567890';

function textBytes(value) {
  return new TextEncoder().encode(value);
}

function tokenBalance(accountIndex, amount, { owner = OWNER, mint = USDC_MINT, pubkey } = {}) {
  return {
    accountIndex,
    mint,
    owner,
    pubkey,
    uiTokenAmount: { amount: String(amount), decimals: 6, uiAmount: Number(amount) / 1e6 },
  };
}

function memoInstruction(memo, { programId = MEMO_PROGRAM_IDS[0], encoding = 'parsed' } = {}) {
  if (encoding === 'base58') {
    return { programId, data: encodeBase58(textBytes(memo)) };
  }
  return { program: 'spl-memo', programId, parsed: memo };
}

function depositTx({
  pre = 0n,
  post = 1_000_000n,
  memo = KEY_A,
  memoProgram = MEMO_PROGRAM_IDS[0],
  memoEncoding = 'parsed',
  memoInner = false,
  owner = OWNER,
  mint = USDC_MINT,
  accountIndex = 1,
  accountPubkey = ATA,
  failed = false,
  extraBalances = null,
  omitOwner = false,
  decoyInstruction = null,
} = {}) {
  const preRows = extraBalances?.pre || [tokenBalance(accountIndex, pre, { owner: omitOwner ? undefined : owner, mint, pubkey: accountPubkey })];
  const postRows = extraBalances?.post || [tokenBalance(accountIndex, post, { owner: omitOwner ? undefined : owner, mint, pubkey: accountPubkey })];
  if (omitOwner) {
    for (const row of [...preRows, ...postRows]) delete row.owner;
  }
  const memoIx = memo == null ? null : memoInstruction(memo, { programId: memoProgram, encoding: memoEncoding });
  const outer = [];
  if (decoyInstruction) outer.push(decoyInstruction);
  outer.push({
    program: 'spl-token',
    programId: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
    parsed: {
      type: 'transferChecked',
      info: {
        source: 'source-ata',
        destination: accountPubkey,
        mint,
        tokenAmount: { amount: String(post - pre), decimals: 6 },
      },
    },
  });
  if (memoIx && !memoInner) outer.push(memoIx);
  return {
    meta: {
      err: failed ? { InstructionError: [0, { Custom: 1 }] } : null,
      preTokenBalances: preRows,
      postTokenBalances: postRows,
      innerInstructions: memoIx && memoInner ? [{ index: 0, instructions: [memoIx] }] : [],
    },
    transaction: {
      signatures: ['sig'],
      message: {
        accountKeys: [
          { pubkey: 'payer', signer: true, writable: true },
          { pubkey: accountPubkey, signer: false, writable: true },
        ],
        instructions: outer,
      },
    },
  };
}

test('base58 round-trips memo text and a known vector', () => {
  assert.equal(new TextDecoder().decode(decodeBase58('JxF12TrwUP45BMd')), 'Hello World');
  const memo = 'key_abcDEF1234567890';
  assert.equal(new TextDecoder().decode(decodeBase58(encodeBase58(textBytes(memo)))), memo);
  assert.equal(decodeBase58('0'), null);
  assert.equal(decodeBase58(''), null);
});

test('quotes USDC base units at 1,000 credits per dollar inside $0.50–$5000', () => {
  assert.equal(CREDITS_PER_USD, 1000);
  for (const usd of [0.5, 1, 10, 10.25, 10.5, 5000]) {
    const units = BigInt(Math.round(usd * 1_000_000));
    const quote = quoteUsdcBaseUnits(units);
    assert.equal(quote.credits, usdToCredits(usd), String(usd));
    assert.equal(quote.amountUsdCents, Math.round(usd * 100));
  }
  assert.equal(quoteUsdcBaseUnits(500_000n).credits, 500);
  assert.equal(quoteUsdcBaseUnits(5_000_000_000n).credits, 5_000_000);
  assert.equal(quoteUsdcBaseUnits(499_999n), null);
  assert.equal(quoteUsdcBaseUnits(5_000_000_001n), null);
  assert.equal(quoteUsdcBaseUnits(0n), null);
  assert.equal(quoteUsdcBaseUnits(-1n), null);
});

test('parser reads both memo programs, inner memos, base58 data, and embedded key ids', () => {
  const embedded = parseSolanaUsdcDeposit(depositTx({ memo: `top up ${KEY_A} thanks` }), { owner: OWNER });
  assert.deepEqual(embedded.keyIds, [KEY_A]);
  assert.equal(embedded.quote.credits, 1000);
  assert.equal(embedded.baseUnits, 1_000_000n);

  const legacy = parseSolanaUsdcDeposit(depositTx({
    memo: KEY_B,
    memoProgram: MEMO_PROGRAM_IDS[1],
    post: 500_000n,
  }), { owner: OWNER });
  assert.deepEqual(legacy.keyIds, [KEY_B]);
  assert.equal(legacy.quote.credits, 500);
  assert.equal(legacy.quote.amountUsdCents, 50);

  const inner = parseSolanaUsdcDeposit(depositTx({ memo: `[20] ${KEY_A}`, memoInner: true, post: 5_000_000_000n }), { owner: OWNER });
  assert.deepEqual(inner.keyIds, [KEY_A]);
  assert.equal(inner.quote.credits, 5_000_000);

  const raw = parseSolanaUsdcDeposit(depositTx({ memo: `memo ${KEY_A}`, memoEncoding: 'base58' }), { owner: OWNER });
  assert.deepEqual(raw.keyIds, [KEY_A]);

  const both = parseSolanaUsdcDeposit(depositTx({ memo: `${KEY_A} ${KEY_B}` }), { owner: OWNER });
  assert.deepEqual(both.keyIds, [KEY_A, KEY_B]);
  assert.deepEqual(extractKeyIds(` ${KEY_A} and ${KEY_A} `), [KEY_A]);
});

test('parser ignores failed transactions, other mints, other owners, dust, and non-memo text', () => {
  const watched = { owner: OWNER };
  assert.equal(parseSolanaUsdcDeposit(depositTx({ failed: true }), watched), null);
  assert.equal(parseSolanaUsdcDeposit(depositTx({ mint: 'So11111111111111111111111111111111111111112' }), watched), null);
  assert.equal(parseSolanaUsdcDeposit(depositTx({ owner: OTHER }), watched), null);
  assert.equal(parseSolanaUsdcDeposit(depositTx({ pre: 2_000_000n, post: 1_000_000n }), watched), null);
  assert.equal(parseSolanaUsdcDeposit(depositTx({ post: 100_000n }), watched).quote, null);
  assert.equal(parseSolanaUsdcDeposit(depositTx({ post: 5_000_000_001n }), watched).quote, null);

  const decoy = parseSolanaUsdcDeposit(depositTx({
    memo: null,
    decoyInstruction: { programId: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', parsed: KEY_A },
  }), watched);
  assert.deepEqual(decoy.keyIds, []);

  const summed = usdcInflowBaseUnits({
    meta: {
      err: null,
      preTokenBalances: [
        tokenBalance(1, 0n),
        tokenBalance(2, 1_000_000n),
      ],
      postTokenBalances: [
        tokenBalance(1, 2_000_000n),
        tokenBalance(2, 500_000n),
      ],
    },
    transaction: { message: { accountKeys: [] } },
  }, { owner: OWNER });
  assert.equal(summed, 1_500_000n);

  const byAta = usdcInflowBaseUnits(depositTx({ omitOwner: true, post: 2_500_000n }), {
    owner: OWNER,
    tokenAccounts: [ATA],
  });
  assert.equal(byAta, 2_500_000n);
  assert.equal(usdcInflowBaseUnits(depositTx({ omitOwner: true }), { owner: OWNER, tokenAccounts: [] }), 0n);
});

function rpcFetch({ tokenAccounts = [ATA], signatures = {}, transactions = {}, failTokenAccounts = false, status = 200 } = {}) {
  const calls = [];
  const impl = async (url, init) => {
    const payload = JSON.parse(init.body);
    const batch = Array.isArray(payload);
    const requests = batch ? payload : [payload];
    calls.push({ url, requests });
    if (status !== 200) return new Response('nope', { status });
    const results = requests.map((call) => {
      if (call.method === 'getTokenAccountsByOwner') {
        if (failTokenAccounts) return { jsonrpc: '2.0', id: call.id, error: { message: 'token accounts unavailable' } };
        return {
          jsonrpc: '2.0',
          id: call.id,
          result: { value: tokenAccounts.map((pubkey) => ({ pubkey })) },
        };
      }
      if (call.method === 'getSignaturesForAddress') {
        const address = call.params[0];
        const limit = call.params[1]?.limit;
        const commitment = call.params[1]?.commitment;
        assert.equal(limit, SIGNATURE_PAGE_SIZE);
        assert.equal(commitment, 'confirmed');
        return { jsonrpc: '2.0', id: call.id, result: signatures[address] || [] };
      }
      if (call.method === 'getTransaction') {
        const [signature, options] = call.params;
        assert.equal(options.encoding, 'jsonParsed');
        assert.equal(options.commitment, 'confirmed');
        assert.equal(options.maxSupportedTransactionVersion, 0);
        return { jsonrpc: '2.0', id: call.id, result: transactions[signature] ?? null };
      }
      return { jsonrpc: '2.0', id: call.id, error: { message: `unknown ${call.method}` } };
    });
    return Response.json(batch ? results : results[0]);
  };
  impl.calls = calls;
  return impl;
}

function testEnv(db, extra = {}) {
  return {
    DB: db,
    ZAPTOLL_SANDBOX_TOPUP: '0',
    ZAPTOLL_ENV: 'production',
    ZAPTOLL_RATE_LIMIT_PER_MIN: '5000',
    ZAPTOLL_KEY_CREATE_PER_HOUR: '5000',
    ZAPTOLL_STARTER_CREDITS: '5000',
    USDC_SOLANA_DEPOSIT_ADDRESS: OWNER,
    SOLANA_RPC_URL: 'https://rpc.test/solana',
    ...extra,
  };
}

async function call(db, pathname, { method = 'GET', body, headers = {}, env = {} } = {}) {
  const request = new Request(`https://zaptoll.com${pathname}`, {
    method,
    headers: {
      'cf-connecting-ip': '203.0.113.80',
      ...(body != null ? { 'content-type': 'application/json' } : {}),
      ...headers,
    },
    body: body == null ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)),
  });
  const response = await handleRequest(request, testEnv(db, env));
  const text = await response.text();
  let json = null;
  try { json = JSON.parse(text); } catch { json = null; }
  return { status: response.status, json, text, headers: response.headers };
}

function sign(secret, raw, timestamp = Math.floor(Date.now() / 1000)) {
  const digest = createHmac('sha256', secret).update(`${timestamp}.${raw}`).digest('hex');
  return `t=${timestamp},v1=${digest}`;
}

async function issueKey(db, env = {}) {
  const created = await call(db, '/v1/keys', {
    method: 'POST',
    body: { label: 'usdc' },
    headers: { 'cf-connecting-ip': '203.0.113.81' },
    env,
  });
  assert.equal(created.status, 201);
  return created.json;
}

test('scheduled watcher credits a memo deposit once and shares the webhook payment id', async () => {
  const db = createMemoryD1();
  const key = await issueKey(db);
  const signature = 'sig-usdc-once';
  const tx = depositTx({ memo: `ZapToll ${key.key_id}`, post: 2_000_000n });
  const fetchImpl = rpcFetch({
    signatures: {
      [OWNER]: [{ signature: 'sig-processed', confirmationStatus: 'processed', err: null }],
      [ATA]: [
        { signature, confirmationStatus: 'finalized', err: null },
        { signature: 'sig-failed', confirmationStatus: 'finalized', err: { InstructionError: [] } },
        { signature: 'sig-dust', confirmationStatus: 'confirmed', err: null },
        { signature: 'sig-unknown', confirmationStatus: 'confirmed', err: null },
      ],
    },
    transactions: {
      [signature]: tx,
      'sig-dust': depositTx({ memo: key.key_id, post: 100_000n }),
      'sig-unknown': depositTx({ memo: 'key_doesnotexist000', post: 1_000_000n }),
    },
  });
  const env = testEnv(db);
  const first = await handleScheduled({}, env, { fetchImpl });
  assert.equal(first.credited, 1);
  assert.equal(first.skipped, false);
  assert.equal(fetchImpl.calls[0].url, 'https://rpc.test/solana');
  assert.equal(fetchImpl.calls.some((call) => call.requests.some((req) => req.method === 'getTransaction' && req.params[0] === 'sig-processed')), false);
  assert.equal(fetchImpl.calls.some((call) => call.requests.some((req) => req.method === 'getTransaction' && req.params[0] === 'sig-failed')), false);

  const balance = await call(db, '/v1/wallet', { headers: { authorization: `Bearer ${key.api_key}` } });
  assert.equal(balance.json.balance_credits, 7000);
  const payment = db.sqlite.prepare('SELECT provider, external_id, credits, amount_usd_cents, key_id FROM payments').get();
  assert.equal(payment.provider, 'usdc');
  assert.equal(payment.external_id, `solana:${signature}`);
  assert.equal(payment.credits, 2000);
  assert.equal(payment.amount_usd_cents, 200);
  assert.equal(payment.key_id, key.key_id);
  const ledger = db.sqlite.prepare("SELECT endpoint, entry_type, credits_charged, method FROM ledger WHERE entry_type = 'topup'").get();
  assert.equal(ledger.endpoint, '/v1/billing/usdc');
  assert.equal(ledger.entry_type, 'topup');
  assert.equal(ledger.credits_charged, -2000);
  assert.equal(ledger.method, 'POST');

  const second = await handleScheduled({}, env, { fetchImpl });
  assert.equal(second.credited, 0);
  assert.equal(second.duplicates, 1);
  const again = await call(db, '/v1/wallet', { headers: { authorization: `Bearer ${key.api_key}` } });
  assert.equal(again.json.balance_credits, 7000);
  assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS n FROM payments').get().n, 1);
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM ledger WHERE entry_type = 'topup'").get().n, 1);

  const deposit = JSON.stringify({
    id: 'evt_same_sig',
    chain: 'solana',
    tx_hash: signature,
    amount_usd: 2,
    key_id: key.key_id,
    asset: 'USDC',
  });
  const replay = await call(db, '/v1/billing/usdc/webhook', {
    method: 'POST',
    body: deposit,
    headers: { 'x-zaptoll-signature': sign('usdc_edge', deposit) },
    env: { USDC_WEBHOOK_SECRET: 'usdc_edge' },
  });
  assert.equal(replay.status, 200);
  assert.equal(replay.json.duplicate, true);
  assert.equal(replay.json.balance_credits, 7000);
});

test('a webhook credit is not applied again by the watcher', async () => {
  const db = createMemoryD1();
  const key = await issueKey(db);
  const signature = 'sig-webhook-first';
  const deposit = JSON.stringify({
    id: 'evt_first',
    chain: 'solana',
    tx_hash: signature,
    amount_usd: 1,
    key_id: key.key_id,
    asset: 'USDC',
  });
  const paid = await call(db, '/v1/billing/usdc/webhook', {
    method: 'POST',
    body: deposit,
    headers: { 'x-zaptoll-signature': sign('usdc_edge', deposit) },
    env: { USDC_WEBHOOK_SECRET: 'usdc_edge' },
  });
  assert.equal(paid.json.balance_credits, 6000);
  const fetchImpl = rpcFetch({
    signatures: { [ATA]: [{ signature, confirmationStatus: 'confirmed', err: null }] },
    transactions: { [signature]: depositTx({ memo: key.key_id, post: 1_000_000n }) },
  });
  const polled = await handleScheduled({}, testEnv(db), { fetchImpl });
  assert.equal(polled.credited, 0);
  assert.equal(polled.duplicates, 1);
  assert.equal(fetchImpl.calls.some((call) => call.requests.some((req) => req.method === 'getTransaction')), false);
  const balance = await call(db, '/v1/wallet', { headers: { authorization: `Bearer ${key.api_key}` } });
  assert.equal(balance.json.balance_credits, 6000);
});

test('watcher credits the wallet when only the owner address is visible', async () => {
  const db = createMemoryD1();
  const key = await issueKey(db);
  const signature = 'sig-owner-only';
  let waited = null;
  const fetchImpl = rpcFetch({
    failTokenAccounts: true,
    signatures: {
      [OWNER]: [{ signature, confirmationStatus: 'confirmed', err: null }],
    },
    transactions: {
      [signature]: depositTx({ memo: key.key_id, post: 500_000n, memoEncoding: 'base58', memoProgram: MEMO_PROGRAM_IDS[1] }),
    },
  });
  const env = testEnv(db);
  await worker.scheduled({}, env, {
    fetchImpl,
    waitUntil(promise) { waited = promise; },
  });
  await waited;
  const balance = await call(db, '/v1/wallet', { headers: { authorization: `Bearer ${key.api_key}` } });
  assert.equal(balance.json.balance_credits, 5500);
});

test('ambiguous memos and out-of-range amounts are not credited', async () => {
  const db = createMemoryD1();
  const first = await issueKey(db);
  const second = await issueKey(db, {});
  const fetchImpl = rpcFetch({
    signatures: {
      [ATA]: [
        { signature: 'sig-both', confirmationStatus: 'finalized', err: null },
        { signature: 'sig-max', confirmationStatus: 'finalized', err: null },
        { signature: 'sig-over', confirmationStatus: 'finalized', err: null },
      ],
    },
    transactions: {
      'sig-both': depositTx({ memo: `${first.key_id} ${second.key_id}`, post: 1_000_000n }),
      'sig-max': depositTx({ memo: first.key_id, post: 5_000_000_000n }),
      'sig-over': depositTx({ memo: first.key_id, post: 5_000_000_001n }),
    },
  });
  const result = await handleScheduled({}, testEnv(db), { fetchImpl });
  assert.equal(result.credited, 1);
  const balance = await call(db, '/v1/wallet', { headers: { authorization: `Bearer ${first.api_key}` } });
  assert.equal(balance.json.balance_credits, 5_000_000 + 5000);
  const other = await call(db, '/v1/wallet', { headers: { authorization: `Bearer ${second.api_key}` } });
  assert.equal(other.json.balance_credits, 5000);
  assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS n FROM payments').get().n, 1);
});

test('empty deposit address is a no-op and RPC failures do not throw', async () => {
  const db = createMemoryD1();
  const skipped = await handleScheduled({}, { DB: db, USDC_SOLANA_DEPOSIT_ADDRESS: '  ' }, {
    fetchImpl() { throw new Error('should not fetch'); },
  });
  assert.equal(skipped.skipped, true);
  const missing = await handleScheduled({}, { USDC_SOLANA_DEPOSIT_ADDRESS: OWNER }, {});
  assert.equal(missing.error, true);
  const failed = await handleScheduled({}, testEnv(db), {
    fetchImpl: rpcFetch({ status: 503 }),
  });
  assert.equal(failed.error, true);
  assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS n FROM payments').get().n, 0);
});

test('GET /v1/billing/usdc returns the mint, deposit address, and exact memo', async () => {
  const db = createMemoryD1();
  const key = await issueKey(db, { USDC_SOLANA_DEPOSIT_ADDRESS: '' });
  const denied = await call(db, '/v1/billing/usdc');
  assert.equal(denied.status, 401);

  const unconfigured = await call(db, '/v1/billing/usdc', {
    headers: { authorization: `Bearer ${key.api_key}` },
    env: { USDC_SOLANA_DEPOSIT_ADDRESS: '' },
  });
  assert.equal(unconfigured.status, 501);
  assert.equal(unconfigured.json.error.code, 'usdc_not_configured');

  const off = await call(db, '/v1/config', { env: { USDC_SOLANA_DEPOSIT_ADDRESS: '', USDC_WEBHOOK_SECRET: '' } });
  assert.equal(off.json.usdc_configured, false);
  const secretOnly = await call(db, '/v1/config', {
    env: { USDC_SOLANA_DEPOSIT_ADDRESS: '', USDC_WEBHOOK_SECRET: 'hook' },
  });
  assert.equal(secretOnly.json.usdc_configured, true);
  const addressOnly = await call(db, '/v1/config', {
    env: { USDC_SOLANA_DEPOSIT_ADDRESS: OWNER, USDC_WEBHOOK_SECRET: '' },
  });
  assert.equal(addressOnly.json.usdc_configured, true);
  assert.equal(addressOnly.json.usdc_solana_deposit_address, OWNER);

  const topup = await call(db, '/v1/billing/usdc', {
    headers: { authorization: `Bearer ${key.api_key}` },
  });
  assert.equal(topup.status, 200);
  assert.equal(topup.json.object, 'usdc_deposit');
  assert.equal(topup.json.chain, 'solana');
  assert.equal(topup.json.asset, 'USDC');
  assert.equal(topup.json.mint, USDC_MINT);
  assert.equal(topup.json.mint, 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v');
  assert.equal(topup.json.deposit_address, OWNER);
  assert.equal(topup.json.memo, key.key_id);
  assert.equal(topup.json.key_id, key.key_id);
  assert.equal(topup.json.credits_per_usd, 1000);
  assert.equal(topup.json.min_amount_usd, '0.500');
  assert.equal(topup.json.max_amount_usd, '5000.000');
  assert.match(topup.json.instructions, new RegExp(key.key_id));

  const home = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.match(home, /GET \/v1\/billing\/usdc/);
  assert.match(home, /EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v/);
  assert.match(home, /SPL Memo/);
  const ui = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(ui, /GET \/v1\/billing\/usdc/);
  const wrangler = readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8');
  assert.match(wrangler, /nodejs_compat/);
  assert.match(wrangler, /fetch_redirect_error/);
  assert.match(wrangler, /"crons":\s*\[\s*"\* \* \* \* \*"\s*\]/);
  assert.equal(DEFAULT_SOLANA_RPC_URL, 'https://api.mainnet-beta.solana.com');
});

test('node /v1/config and /v1/billing/usdc follow the Solana deposit address', async () => {
  const missing = await startApp();
  try {
    const config = await (await fetch(`${missing.base}/v1/config`)).json();
    assert.equal(config.usdc_configured, false);
    const created = await (await fetch(`${missing.base}/v1/keys`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.90' },
      body: '{}',
    })).json();
    const blocked = await fetch(`${missing.base}/v1/billing/usdc`, {
      headers: { authorization: `Bearer ${created.api_key}` },
    });
    assert.equal(blocked.status, 501);
  } finally {
    await missing.close();
  }

  const ctx = await startApp({ usdcSolanaAddress: OWNER });
  try {
    const config = await (await fetch(`${ctx.base}/v1/config`)).json();
    assert.equal(config.usdc_configured, true);
    assert.equal(config.usdc_solana_deposit_address, OWNER);
    const created = await (await fetch(`${ctx.base}/v1/keys`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.91' },
      body: '{}',
    })).json();
    const topup = await (await fetch(`${ctx.base}/v1/billing/usdc`, {
      headers: { authorization: `Bearer ${created.api_key}` },
    })).json();
    assert.equal(topup.deposit_address, OWNER);
    assert.equal(topup.mint, 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v');
    assert.equal(topup.memo, created.key_id);
    const spec = await (await fetch(`${ctx.base}/openapi.json`)).json();
    assert.equal(typeof spec.paths['/v1/billing/usdc'].get.summary, 'string');
  } finally {
    await ctx.close();
  }
});
