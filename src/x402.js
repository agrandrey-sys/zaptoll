import { HttpError } from './errors.js';
import { UPSTREAM_HOSTS } from './upstream.js';
import { logVerdict, parseTokenVerdictArgs, tokenVerdictTool, VERDICT_DISCLAIMER } from './token-verdict.js';

/**
 * Native x402 (HTTP 402 pay-per-request) for token_verdict: $0.02 in USDC on Solana, no API key.
 * Flow: validate input (free) -> 402 with requirements -> client retries with a signed payment ->
 * facilitator /verify -> run the verdict -> facilitator /settle -> 200 with PAYMENT-RESPONSE.
 * If verify or settle fails, no data is returned and nothing is charged.
 * Facilitator: PayAI (no signup). Bazaar/discovery extensions are deliberately NOT sent.
 */

export const X402_PATH = '/x402/token-verdict';
export const X402_PRICE_ATOMIC = '20000'; // $0.02, USDC has 6 decimals
export const USDC_SOLANA_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
export const SOLANA_CAIP2 = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp';
const DEFAULT_FEE_PAYER = 'CjNFTjvBhbJJd2B5ePPMHRLx1ELZpa8dwQgGL727eKww';
const DESCRIPTION = 'ZapToll token_verdict: pre-trade risk grade (A-F) for a Solana or EVM token or wallet. Risk signal only, not financial advice.';

let feePayerCache = { value: null, at: 0 };

function b64encode(obj) {
  const bytes = new TextEncoder().encode(JSON.stringify(obj));
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}
function b64decode(str) {
  const bin = atob(String(str).trim());
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return JSON.parse(new TextDecoder().decode(bytes));
}

async function facilitatorCall(base, path, body, fetchImpl, timeoutMs = 15000) {
  const url = base + path;
  if (!UPSTREAM_HOSTS.has(new URL(url).hostname)) throw new HttpError(500, 'internal', 'Facilitator host is not allowlisted.');
  let res;
  try {
    res = await fetchImpl(url, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw new HttpError(502, 'facilitator_unreachable', 'The payment facilitator did not answer. You were not charged.');
  }
  let data = null;
  try { data = await res.json(); } catch { data = null; }
  return { status: res.status, data };
}

export async function feePayer(config, fetchImpl, nowMs = Date.now()) {
  if (feePayerCache.value && nowMs - feePayerCache.at < 600_000) return feePayerCache.value;
  try {
    const { data } = await facilitatorCall(config.x402Facilitator, '/supported', undefined, fetchImpl, 4000);
    const kind = (data?.kinds || []).find((k) => k.x402Version === 2 && k.scheme === 'exact' && k.network === SOLANA_CAIP2);
    if (kind?.extra?.feePayer) { feePayerCache = { value: kind.extra.feePayer, at: nowMs }; return kind.extra.feePayer; }
  } catch { /* fall back */ }
  return feePayerCache.value || DEFAULT_FEE_PAYER;
}

export function requirementsV2(payTo, fee) {
  return { scheme: 'exact', network: SOLANA_CAIP2, amount: X402_PRICE_ATOMIC, asset: USDC_SOLANA_MINT, payTo, maxTimeoutSeconds: 60, extra: { feePayer: fee } };
}
export function requirementsV1(payTo, fee, resourceUrl) {
  return { scheme: 'exact', network: 'solana', maxAmountRequired: X402_PRICE_ATOMIC, resource: resourceUrl, description: DESCRIPTION, mimeType: 'application/json', payTo, maxTimeoutSeconds: 60, asset: USDC_SOLANA_MINT, extra: { feePayer: fee } };
}

function paymentRequired(resourceUrl, payTo, fee, error, extraHeaders = {}) {
  const v2 = { x402Version: 2, error, resource: { url: resourceUrl, description: DESCRIPTION, mimeType: 'application/json' }, accepts: [requirementsV2(payTo, fee)] };
  const body = {
    x402Version: 1,
    error,
    accepts: [requirementsV1(payTo, fee, resourceUrl)],
    price_usd: '0.02',
    how_to_pay: 'Standard x402: pay $0.02 USDC on Solana and retry with the PAYMENT-SIGNATURE (x402 v2) or X-PAYMENT (v1) header. Prefer an API key? POST https://zaptoll.com/v1/keys and call GET /v1/crypto/token-verdict.',
    disclaimer: VERDICT_DISCLAIMER,
  };
  return new Response(JSON.stringify(body), {
    status: 402,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'payment-required': b64encode(v2),
      'access-control-allow-origin': '*',
      'access-control-expose-headers': 'PAYMENT-REQUIRED, PAYMENT-RESPONSE, X-PAYMENT-RESPONSE',
      ...extraHeaders,
    },
  });
}

async function sha256Short(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].slice(0, 12).map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function handleX402(request, url, { config, env, fetchImpl, requestId, verdictImpl = tokenVerdictTool }) {
  const json = (body, status, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'access-control-allow-origin': '*', 'access-control-expose-headers': 'PAYMENT-REQUIRED, PAYMENT-RESPONSE, X-PAYMENT-RESPONSE', 'x-request-id': requestId, ...headers } });
  if (!config.x402Enabled || !config.x402PayTo) return json({ error: { code: 'x402_unavailable', message: 'x402 payments are not enabled right now. Use an API key instead: POST https://zaptoll.com/v1/keys.' } }, 503);
  // Input is validated before any payment is asked for.
  const query = parseTokenVerdictArgs(Object.fromEntries(url.searchParams.entries()));
  const resourceUrl = url.origin + url.pathname + url.search;
  const fee = await feePayer(config, fetchImpl);
  const v2Header = request.headers.get('payment-signature');
  const v1Header = request.headers.get('x-payment');
  if (!v2Header && !v1Header) return paymentRequired(resourceUrl, config.x402PayTo, fee, 'Payment required: $0.02 USDC on Solana.');
  let paymentPayload;
  try { paymentPayload = b64decode(v2Header || v1Header); } catch { return paymentRequired(resourceUrl, config.x402PayTo, fee, 'The payment header is not valid base64 JSON.'); }
  const version = v2Header ? 2 : 1;
  const paymentRequirements = version === 2 ? requirementsV2(config.x402PayTo, fee) : requirementsV1(config.x402PayTo, fee, resourceUrl);
  const reqBody = { x402Version: version, paymentPayload, paymentRequirements };
  const verify = await facilitatorCall(config.x402Facilitator, '/verify', reqBody, fetchImpl);
  if (!verify.data?.isValid) {
    return paymentRequired(resourceUrl, config.x402PayTo, fee, 'Payment was not accepted: ' + String(verify.data?.invalidReason || verify.data?.error || ('facilitator HTTP ' + verify.status)).slice(0, 200));
  }
  let result;
  try {
    result = await verdictImpl(query, { fetchImpl, config, db: null, cacheDb: env?.DB });
  } catch (err) {
    // Not settled, so the payer is not charged.
    const status = err instanceof HttpError ? err.status : 500;
    return json({ error: { code: err instanceof HttpError ? err.code : 'internal', message: (err instanceof HttpError ? err.message : 'The verdict failed.') + ' Payment was not settled, so you were not charged.' } }, status >= 400 && status < 600 ? status : 500);
  }
  const settle = await facilitatorCall(config.x402Facilitator, '/settle', reqBody, fetchImpl, 25000);
  if (!settle.data?.success) {
    return paymentRequired(resourceUrl, config.x402PayTo, fee, 'Payment could not be settled: ' + String(settle.data?.errorReason || settle.data?.error || ('facilitator HTTP ' + settle.status)).slice(0, 200));
  }
  const payer = settle.data.payer || verify.data.payer || null;
  const db = env?.DB;
  // Log the verdict (channel x402) and the payment; payer is stored only as a one-way hash.
  const { verdict_id: _ignored, cached, ...verdict } = result;
  const verdictId = await logVerdict(db, verdict, { channel: 'x402', payer: payer ? 'x402:' + payer : null, cached });
  if (db?.prepare) {
    try {
      await db.prepare('INSERT INTO x402_payments (id, created_at, network, asset, amount_atomic, transaction_sig, payer_hash, resource, verdict_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .bind('x4_' + crypto.randomUUID().replace(/-/g, '').slice(0, 20), Date.now(), SOLANA_CAIP2, USDC_SOLANA_MINT, X402_PRICE_ATOMIC, settle.data.transaction || null, payer ? await sha256Short('zt-verdict:x402:' + payer) : null, X402_PATH, verdictId)
        .run();
    } catch { /* logging must not break a paid response */ }
  }
  const receipt = { success: true, transaction: settle.data.transaction || null, network: settle.data.network || SOLANA_CAIP2, payer };
  return json({ ...verdict, verdict_id: verdictId, cached, paid_via: 'x402', price_usd: '0.02', transaction: receipt.transaction }, 200, version === 2 ? { 'payment-response': b64encode(receipt) } : { 'x-payment-response': b64encode(receipt) });
}
