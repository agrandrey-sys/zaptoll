/**
 * Built-in Solana USDC deposit watcher.
 * Polls JSON-RPC for the deposit wallet and its USDC token account, reads SPL
 * Memo instructions for a ZapToll key id, and credits the same payments row
 * the webhook uses (`provider=usdc`, `external_id=solana:<signature>`).
 */

const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

export const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
export const MEMO_PROGRAM_IDS = Object.freeze([
  'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr',
  'Memo1UhkJRfHyvLMcVucJwxXeuD728EqVDDwQDxFMNo',
]);
export const DEFAULT_SOLANA_RPC_URL = 'https://api.mainnet-beta.solana.com';
export const CREDITS_PER_USD = 1000;
export const MIN_AMOUNT_USD = '0.500';
export const MAX_AMOUNT_USD = '5000.000';
export const SIGNATURE_PAGE_SIZE = 20;

const MEMO_PROGRAMS = new Set(MEMO_PROGRAM_IDS);
const MIN_USDC_BASE_UNITS = 500_000n;
const MAX_USDC_BASE_UNITS = 5_000_000_000n;
const KEY_ID_RE = /key_[A-Za-z0-9_-]{8,80}/g;

export function decodeBase58(input) {
  if (typeof input !== 'string' || input.length === 0) return null;
  const bytes = [0];
  for (let i = 0; i < input.length; i += 1) {
    const value = BASE58.indexOf(input[i]);
    if (value === -1) return null;
    for (let j = 0; j < bytes.length; j += 1) bytes[j] *= 58;
    bytes[0] += value;
    let carry = 0;
    for (let j = 0; j < bytes.length; j += 1) {
      bytes[j] += carry;
      carry = bytes[j] >> 8;
      bytes[j] &= 0xff;
    }
    while (carry) {
      bytes.push(carry & 0xff);
      carry >>= 8;
    }
  }
  for (let i = 0; input[i] === '1' && i < input.length - 1; i += 1) bytes.push(0);
  return Uint8Array.from(bytes.reverse());
}

export function encodeBase58(input) {
  const bytes = input instanceof Uint8Array ? input : Uint8Array.from(input);
  let zeros = 0;
  while (zeros < bytes.length && bytes[zeros] === 0) zeros += 1;
  const digits = [0];
  for (let i = zeros; i < bytes.length; i += 1) {
    let carry = bytes[i];
    for (let j = 0; j < digits.length; j += 1) {
      carry += digits[j] << 8;
      digits[j] = carry % 58;
      carry = Math.floor(carry / 58);
    }
    while (carry > 0) {
      digits.push(carry % 58);
      carry = Math.floor(carry / 58);
    }
  }
  let out = '1'.repeat(zeros);
  for (let i = digits.length - 1; i >= 0; i -= 1) out += BASE58[digits[i]];
  return out;
}

export function quoteUsdcBaseUnits(baseUnits) {
  let units;
  try {
    units = typeof baseUnits === 'bigint' ? baseUnits : BigInt(baseUnits);
  } catch {
    return null;
  }
  if (units < MIN_USDC_BASE_UNITS || units > MAX_USDC_BASE_UNITS) return null;
  const credits = Math.round(Number(units) / 1000);
  const amountUsdCents = Math.round(Number(units) / 10_000);
  if (!Number.isSafeInteger(credits) || credits < 1 || !Number.isSafeInteger(amountUsdCents)) return null;
  return {
    credits,
    amountUsdCents,
    amountUsd: Number(units) / 1_000_000,
  };
}

export function extractKeyIds(text) {
  const found = [];
  const seen = new Set();
  for (const match of String(text).matchAll(KEY_ID_RE)) {
    if (seen.has(match[0])) continue;
    seen.add(match[0]);
    found.push(match[0]);
  }
  return found;
}

function cleanMemo(value) {
  return String(value).replace(/^\[[0-9]+\]\s*/, '').replace(/\u0000/g, '').trim();
}

function accountPubkey(tx, index) {
  const messageKeys = tx?.transaction?.message?.accountKeys || [];
  const key = messageKeys[index];
  if (typeof key === 'string') return key;
  if (key && typeof key.pubkey === 'string') return key.pubkey;
  const loaded = [
    ...(tx?.meta?.loadedAddresses?.writable || []),
    ...(tx?.meta?.loadedAddresses?.readonly || []),
  ];
  const fallback = loaded[index - messageKeys.length];
  return typeof fallback === 'string' ? fallback : null;
}

function rawAmount(row) {
  const amount = row?.uiTokenAmount?.amount ?? row?.tokenAmount?.amount;
  if (typeof amount === 'bigint' && amount >= 0n) return amount;
  if (typeof amount === 'number' && Number.isSafeInteger(amount) && amount >= 0) return BigInt(amount);
  if (typeof amount === 'string' && /^\d+$/.test(amount)) return BigInt(amount);
  return 0n;
}

function relevantBalance(row, tx, owner, tokenAccounts) {
  if (!row || row.mint !== USDC_MINT) return false;
  if (owner && row.owner === owner) return true;
  const pubkey = accountPubkey(tx, row.accountIndex);
  return Boolean(pubkey && tokenAccounts.has(pubkey));
}

export function usdcInflowBaseUnits(tx, { owner, tokenAccounts = [] } = {}) {
  if (!tx || tx.meta?.err) return 0n;
  const accounts = new Set(tokenAccounts);
  const pre = new Map();
  const post = new Map();
  for (const row of tx.meta?.preTokenBalances || []) {
    if (!relevantBalance(row, tx, owner, accounts)) continue;
    pre.set(row.accountIndex, (pre.get(row.accountIndex) || 0n) + rawAmount(row));
  }
  for (const row of tx.meta?.postTokenBalances || []) {
    if (!relevantBalance(row, tx, owner, accounts)) continue;
    post.set(row.accountIndex, (post.get(row.accountIndex) || 0n) + rawAmount(row));
  }
  let delta = 0n;
  for (const index of new Set([...pre.keys(), ...post.keys()])) {
    delta += (post.get(index) || 0n) - (pre.get(index) || 0n);
  }
  return delta > 0n ? delta : 0n;
}

function allInstructions(tx) {
  const outer = tx?.transaction?.message?.instructions || [];
  const inner = [];
  for (const group of tx?.meta?.innerInstructions || []) {
    for (const instruction of group?.instructions || []) inner.push(instruction);
  }
  return [...outer, ...inner];
}

function isMemoInstruction(instruction) {
  if (!instruction || typeof instruction !== 'object') return false;
  const programId = instruction.programId || instruction.program_id || '';
  if (MEMO_PROGRAMS.has(programId)) return true;
  return instruction.program === 'spl-memo';
}

function memoTextsFromInstruction(instruction) {
  const texts = [];
  const parsed = instruction.parsed;
  if (typeof parsed === 'string') texts.push(parsed);
  else if (parsed && typeof parsed === 'object') {
    if (typeof parsed.memo === 'string') texts.push(parsed.memo);
    if (typeof parsed.info === 'string') texts.push(parsed.info);
  }
  if (typeof instruction.data === 'string' && instruction.data) {
    texts.push(instruction.data);
    const decoded = decodeBase58(instruction.data);
    if (decoded) texts.push(new TextDecoder().decode(decoded));
  }
  return texts;
}

export function parseSolanaUsdcDeposit(tx, options = {}) {
  const baseUnits = usdcInflowBaseUnits(tx, options);
  if (baseUnits <= 0n) return null;
  const memoTexts = [];
  const keyIds = [];
  const seen = new Set();
  for (const instruction of allInstructions(tx)) {
    if (!isMemoInstruction(instruction)) continue;
    for (const text of memoTextsFromInstruction(instruction)) {
      const clean = cleanMemo(text);
      if (!clean) continue;
      memoTexts.push(clean);
      for (const keyId of extractKeyIds(clean)) {
        if (seen.has(keyId)) continue;
        seen.add(keyId);
        keyIds.push(keyId);
      }
    }
  }
  return {
    baseUnits,
    keyIds,
    memoTexts,
    quote: quoteUsdcBaseUnits(baseUnits),
  };
}

export function usdcTopupPayload({ depositAddress, keyId }) {
  return {
    object: 'usdc_deposit',
    chain: 'solana',
    asset: 'USDC',
    mint: USDC_MINT,
    deposit_address: depositAddress,
    memo: keyId,
    key_id: keyId,
    credits_per_usd: CREDITS_PER_USD,
    min_amount_usd: MIN_AMOUNT_USD,
    max_amount_usd: MAX_AMOUNT_USD,
    instructions: `Send USDC (mint ${USDC_MINT}) on Solana to ${depositAddress}. Include an SPL Memo instruction with the exact text ${keyId}. Amounts from $${MIN_AMOUNT_USD} to $${MAX_AMOUNT_USD} credit ${CREDITS_PER_USD} credits per $1.00.`,
  };
}

function externalId(signature) {
  return `solana:${signature}`;
}

async function solanaRpc(fetchImpl, rpcUrl, method, params) {
  const response = await fetchImpl(rpcUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  if (!response.ok) throw new Error(`Solana RPC ${method} failed with HTTP ${response.status}`);
  const body = await response.json();
  if (body?.error) throw new Error(body.error.message || `Solana RPC ${method} error`);
  return body.result;
}

async function solanaRpcBatch(fetchImpl, rpcUrl, calls) {
  if (!calls.length) return [];
  const response = await fetchImpl(rpcUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(calls.map((call, index) => ({
      jsonrpc: '2.0',
      id: index + 1,
      method: call.method,
      params: call.params,
    }))),
  });
  if (!response.ok) throw new Error(`Solana RPC batch failed with HTTP ${response.status}`);
  const body = await response.json();
  const rows = Array.isArray(body) ? body : [body];
  const byId = new Map(rows.map((row) => [Number(row?.id), row]));
  return calls.map((_, index) => {
    const row = byId.get(index + 1);
    if (!row || row.error) return null;
    return row.result;
  });
}

async function listUsdcTokenAccounts(fetchImpl, rpcUrl, owner) {
  const result = await solanaRpc(fetchImpl, rpcUrl, 'getTokenAccountsByOwner', [
    owner,
    { mint: USDC_MINT },
    { encoding: 'jsonParsed', commitment: 'confirmed' },
  ]);
  const value = Array.isArray(result?.value) ? result.value : [];
  return value.map((row) => row?.pubkey).filter((pubkey) => typeof pubkey === 'string' && pubkey);
}

function acceptedStatus(status) {
  return status == null || status === 'confirmed' || status === 'finalized';
}

async function listSignatures(fetchImpl, rpcUrl, address) {
  const rows = await solanaRpc(fetchImpl, rpcUrl, 'getSignaturesForAddress', [
    address,
    { limit: SIGNATURE_PAGE_SIZE, commitment: 'confirmed' },
  ]);
  return Array.isArray(rows) ? rows : [];
}

async function matchingKeyId(db, keyIds) {
  const matches = [];
  for (const keyId of keyIds) {
    const row = await db.prepare('SELECT id FROM api_keys WHERE id = ?').bind(keyId).first();
    if (row?.id && !matches.includes(row.id)) matches.push(row.id);
  }
  return matches.length === 1 ? matches[0] : null;
}

async function creditSignature({ db, grant, tx, signature, owner, tokenAccounts, requestId }) {
  if (!tx || tx.meta?.err) return 'ignored';
  const parsed = parseSolanaUsdcDeposit(tx, { owner, tokenAccounts });
  if (!parsed?.quote || parsed.keyIds.length === 0) return 'ignored';
  const keyId = await matchingKeyId(db, parsed.keyIds);
  if (!keyId) return 'ignored';
  const granted = await grant({
    keyId,
    provider: 'usdc',
    externalId: externalId(signature),
    credits: parsed.quote.credits,
    amountUsdCents: parsed.quote.amountUsdCents,
    endpoint: '/v1/billing/usdc',
    requestId,
  });
  if (granted?.unknownKey) return 'ignored';
  console.log(JSON.stringify({
    event: 'usdc_solana_deposit',
    chain: 'solana',
    signature,
    key_id: keyId,
    credits: granted.credits,
    duplicate: Boolean(granted.duplicate),
  }));
  return granted.duplicate ? 'duplicate' : 'credited';
}

export async function pollSolanaUsdcDeposits({
  db,
  grant,
  depositAddress,
  rpcUrl = DEFAULT_SOLANA_RPC_URL,
  fetchImpl = globalThis.fetch.bind(globalThis),
  requestId = 'cron',
}) {
  const owner = String(depositAddress || '').trim();
  if (!owner) return { skipped: true, scanned: 0, credited: 0, duplicates: 0, ignored: 0 };

  let tokenAccounts = [];
  try {
    tokenAccounts = await listUsdcTokenAccounts(fetchImpl, rpcUrl, owner);
  } catch (err) {
    console.log(JSON.stringify({
      event: 'usdc_solana_token_accounts_error',
      message: err instanceof Error ? err.message : 'token account lookup failed',
    }));
  }

  const addresses = [];
  const seenAddresses = new Set();
  for (const address of [owner, ...tokenAccounts]) {
    if (!address || seenAddresses.has(address)) continue;
    seenAddresses.add(address);
    addresses.push(address);
  }

  const bySignature = new Map();
  let lookupErrors = 0;
  for (const address of addresses) {
    try {
      const rows = await listSignatures(fetchImpl, rpcUrl, address);
      for (const row of rows) {
        if (!row?.signature) continue;
        const prev = bySignature.get(row.signature);
        const better = !prev
          || (row.err == null && prev.err != null)
          || (!acceptedStatus(prev.confirmationStatus) && acceptedStatus(row.confirmationStatus));
        if (better) bySignature.set(row.signature, row);
      }
    } catch (err) {
      lookupErrors += 1;
      console.log(JSON.stringify({
        event: 'usdc_solana_signature_error',
        message: err instanceof Error ? err.message : 'signature lookup failed',
      }));
    }
  }
  if (lookupErrors === addresses.length) {
    return { skipped: false, error: true, scanned: 0, credited: 0, duplicates: 0, ignored: 0 };
  }
  const candidates = [];
  for (const row of bySignature.values()) {
    if (row.err) continue;
    if (!acceptedStatus(row.confirmationStatus)) continue;
    candidates.push(row.signature);
  }

  const pending = [];
  let duplicates = 0;
  for (const signature of candidates) {
    const existing = await db.prepare(
      'SELECT id FROM payments WHERE provider = ? AND external_id = ?',
    ).bind('usdc', externalId(signature)).first();
    if (existing) {
      duplicates += 1;
      continue;
    }
    pending.push(signature);
  }

  const transactions = await solanaRpcBatch(fetchImpl, rpcUrl, pending.map((signature) => ({
    method: 'getTransaction',
    params: [signature, {
      encoding: 'jsonParsed',
      commitment: 'confirmed',
      maxSupportedTransactionVersion: 0,
    }],
  })));

  let credited = 0;
  let ignored = 0;
  for (let i = 0; i < pending.length; i += 1) {
    try {
      const outcome = await creditSignature({
        db,
        grant,
        tx: transactions[i],
        signature: pending[i],
        owner,
        tokenAccounts,
        requestId,
      });
      if (outcome === 'credited') credited += 1;
      else if (outcome === 'duplicate') duplicates += 1;
      else ignored += 1;
    } catch (err) {
      ignored += 1;
      console.log(JSON.stringify({
        event: 'usdc_solana_credit_error',
        signature: pending[i],
        message: err instanceof Error ? err.message : 'credit failed',
      }));
    }
  }

  return { skipped: false, scanned: candidates.length, credited, duplicates, ignored };
}
