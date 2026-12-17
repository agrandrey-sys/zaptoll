import { CdpKeyError, cdpJwt } from './cdp-auth.js';
import { HttpError } from './errors.js';
import { recordX402Acceptance, termsHeaders, termsInfo } from './terms.js';
import { UPSTREAM_HOSTS } from './upstream.js';
import { DATA_TOOL_MAP } from './data-tools.js';
import { parseVerifyArgs, VERIFY_DISCLAIMER } from './verify.js';
import { DEFAULT_SOLANA_RPC, logVerdict, parseTokenVerdictArgs, tokenVerdictTool, VERDICT_DISCLAIMER } from './token-verdict.js';

/**
 * Native x402 (HTTP 402 pay-per-request) for token_verdict: $0.02 in USDC on Solana and/or Base, no API key.
 * A network is offered only when it is ready: Solana needs the payTo USDC token account to exist
 * (X402_SOLANA=auto checks it; on/off force it), Base needs X402_PAY_TO_BASE. If none is ready: 503.
 * Flow: validate input (free) -> 402 with requirements -> client retries with a signed payment ->
 * facilitator /verify -> run the verdict -> facilitator /settle -> 200 with PAYMENT-RESPONSE.
 * If verify or settle fails, no data is returned and nothing is charged.
 * Facilitator: Coinbase CDP (https://api.cdp.coinbase.com/platform/v2/x402) when CDP_API_KEY_ID and
 * CDP_API_KEY_SECRET are set and the secret can sign a request JWT. Otherwise PayAI, unchanged.
 * CDP responses carry the Bazaar discovery extension so a settled payment can be listed.
 * PayAI responses omit it, so a client that echoes extensions still sends PayAI the body it gets today.
 */

export const X402_PATH = '/x402/token-verdict';
export const X402_PRICE_ATOMIC = '20000'; // $0.02, USDC has 6 decimals
export const USDC_SOLANA_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
export const SOLANA_CAIP2 = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp';
export const USDC_BASE = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
export const BASE_CAIP2 = 'eip155:8453';
const DEFAULT_FEE_PAYER = 'CjNFTjvBhbJJd2B5ePPMHRLx1ELZpa8dwQgGL727eKww';
export const PAYAI_FACILITATOR_URL = 'https://facilitator.payai.network';
export const CDP_FACILITATOR_URL = 'https://api.cdp.coinbase.com/platform/v2/x402';
const DESCRIPTION = 'ZapToll token risk check: a pre-trade risk grade from A to F for one Solana or EVM token or wallet, with the checks behind the grade. A risk signal only, not financial advice or a buy or sell recommendation.';
const SERVICE_NAME = 'ZapToll';
const SERVICE_TAGS = ['crypto', 'token-risk', 'solana'];
const ICON_URL = 'https://zaptoll.com/icon.png';
const EXAMPLE_ADDRESS = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';

let feePayerCache = { key: '', value: null, versions: null, at: 0 };
let solanaReadyCache = { key: '', value: false, at: 0 };

/** Bazaar discovery extension (x402 v2). `info` validates against `schema`. Description stays under 500 characters. */
export function bazaarDiscoveryExtension() {
  return {
    info: {
      input: {
        type: 'http',
        method: 'GET',
        queryParams: { address: EXAMPLE_ADDRESS, chain: 'solana' },
      },
      output: {
        type: 'json',
        example: {
          grade: 'A',
          score: 90,
          verdict: 'low risk',
          confidence: 'high',
          summary: 'Grade A (90/100, low risk) for this token. No red flags in the checks we could run.',
          reasons: [],
          checks: [{ id: 'mint_authority', status: 'pass', detail: 'Mint authority is revoked.' }],
          disclaimer: VERDICT_DISCLAIMER,
        },
      },
    },
    schema: {
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      type: 'object',
      properties: {
        input: {
          type: 'object',
          properties: {
            type: { type: 'string', const: 'http' },
            method: { type: 'string', enum: ['GET', 'HEAD', 'DELETE'] },
            queryParams: {
              type: 'object',
              properties: {
                address: { type: 'string', description: 'Solana token mint or wallet (base58), or an EVM 0x token or wallet address.' },
                chain: { type: 'string', description: 'solana, ethereum, base, bsc, arbitrum, or polygon. Defaults from the address.' },
                kind: { type: 'string', description: 'auto, token, or wallet. Default auto.' },
              },
              required: ['address'],
            },
          },
          required: ['type', 'method'],
          additionalProperties: false,
        },
        output: {
          type: 'object',
          properties: {
            type: { type: 'string' },
            example: { type: 'object' },
          },
          required: ['type'],
        },
      },
      required: ['input'],
    },
  };
}

export function resourceInfo(resourceUrl, { discover = false, route = null } = {}) {
  const resource = { url: resourceUrl, description: route?.description ?? DESCRIPTION, mimeType: 'application/json' };
  if (discover) {
    resource.serviceName = SERVICE_NAME;
    resource.tags = route?.tags ?? SERVICE_TAGS;
    resource.iconUrl = ICON_URL;
  }
  return resource;
}

/** CDP when both secrets are set and the secret can sign. Otherwise PayAI, including a secret that cannot sign. */
export async function resolveFacilitator(config) {
  const keyId = String(config?.cdpApiKeyId || '').trim();
  const keySecret = String(config?.cdpApiKeySecret || '').trim();
  if (keyId && keySecret) {
    try {
      await cdpJwt({ keyId, keySecret, method: 'GET', host: 'api.cdp.coinbase.com', path: '/platform/v2/x402/supported' });
      return { kind: 'cdp', base: CDP_FACILITATOR_URL, keyId, keySecret };
    } catch (err) {
      if (!(err instanceof CdpKeyError)) throw err;
      console.log(JSON.stringify({ event: 'cdp_facilitator_fallback', message: 'CDP API key could not be used. x402 is using the PayAI facilitator.' }));
    }
  }
  return { kind: 'payai', base: String(config?.x402Facilitator || PAYAI_FACILITATOR_URL).replace(/\/$/, '') };
}

/** True when the Solana payTo can receive USDC (its USDC token account exists). Cached 1 h when ready, 60 s when not. */
export async function solanaReady(config, fetchImpl, nowMs = Date.now()) {
  const mode = String(config.x402Solana || 'auto').toLowerCase();
  if (!config.x402PayTo || ['off', '0', 'false', 'no'].includes(mode)) return false;
  if (['on', '1', 'true', 'yes'].includes(mode)) return true;
  const key = config.x402PayTo;
  if (solanaReadyCache.key === key && nowMs - solanaReadyCache.at < (solanaReadyCache.value ? 3_600_000 : 60_000)) return solanaReadyCache.value;
  let ready = false;
  try {
    const rpc = config.solanaRpcUrl || DEFAULT_SOLANA_RPC;
    if (UPSTREAM_HOSTS.has(new URL(rpc).hostname)) {
      const r = await fetchImpl(rpc, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getTokenAccountsByOwner', params: [key, { mint: USDC_SOLANA_MINT }, { encoding: 'jsonParsed' }] }), signal: AbortSignal.timeout(4000) });
      ready = r.ok && ((await r.json()).result?.value || []).length > 0;
    }
  } catch { ready = false; }
  solanaReadyCache = { key, value: ready, at: nowMs };
  return ready;
}

export function resetX402Caches() { feePayerCache = { key: '', value: null, versions: null, at: 0 }; solanaReadyCache = { key: '', value: false, at: 0 }; }

export const X402_MANIFEST_PATH = '/.well-known/x402';
export const X402_REPOSITORY = 'github.com/agrandrey-sys/zaptoll';

/** The origin's /.well-known/x402 manifest. Built from the same offers as the live 402, so its terms always match it.
 * 'repository' names the public repo whose CI runs the x402-conformance suite against this origin (url mode). */
export async function x402Manifest(url, { config, fetchImpl }) {
  const base = { x402Version: 2, name: 'ZapToll', repository: X402_REPOSITORY, documentation: 'https://zaptoll.com/docs', resources: [] };
  if (!config.x402Enabled || (!config.x402PayTo && !validBasePayTo(config.x402PayToBase))) return base;
  let offers = [];
  try { offers = await x402Offers(config, fetchImpl); } catch { offers = []; }
  if (!offers.length) return base;
  base.resources.push({ url: url.origin + X402_PATH, method: 'GET', description: DESCRIPTION, mimeType: 'application/json', accepts: offers.map((o) => o.v2()) });
  if (config.x402VerifyEnabled !== false) base.resources.push({ url: url.origin + X402_VERIFY_PATH, method: 'GET', description: VERIFY_ROUTE.description, mimeType: 'application/json', accepts: offers.map(repriceOffer).map((o) => o.v2()) });
  return base;
}

export function validBasePayTo(v) { return /^0x[0-9a-fA-F]{40}$/.test(String(v || '')); }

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

async function facilitatorCall(facilitator, path, body, fetchImpl, timeoutMs = 15000) {
  const url = facilitator.base + path;
  const parsed = new URL(url);
  if (!UPSTREAM_HOSTS.has(parsed.hostname)) throw new HttpError(500, 'internal', 'Facilitator host is not allowlisted.');
  const headers = { 'content-type': 'application/json', accept: 'application/json' };
  if (facilitator.kind === 'cdp') {
    try {
      headers.authorization = 'Bearer ' + await cdpJwt({
        keyId: facilitator.keyId,
        keySecret: facilitator.keySecret,
        method: body === undefined ? 'GET' : 'POST',
        host: parsed.host,
        path: parsed.pathname,
      });
    } catch {
      throw new HttpError(502, 'facilitator_unreachable', 'The payment facilitator could not be authenticated. You were not charged.');
    }
  }
  let res;
  try {
    res = await fetchImpl(url, {
      method: body === undefined ? 'GET' : 'POST',
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw new HttpError(502, 'facilitator_unreachable', 'The payment facilitator did not answer. You were not charged.');
  }
  let data = null;
  try { data = await res.json(); } catch { data = null; }
  return { status: res.status, data, headers: res.headers };
}

export async function feePayer(facilitator, fetchImpl, nowMs = Date.now()) {
  const cacheKey = facilitator.base;
  if (feePayerCache.key === cacheKey && feePayerCache.value && nowMs - feePayerCache.at < 600_000) {
    return { feePayer: feePayerCache.value, transactionVersions: feePayerCache.versions };
  }
  try {
    const { data } = await facilitatorCall(facilitator, '/supported', undefined, fetchImpl, 4000);
    const kind = (data?.kinds || []).find((k) => k.x402Version === 2 && k.scheme === 'exact' && k.network === SOLANA_CAIP2);
    if (kind?.extra?.feePayer) {
      const versions = Array.isArray(kind.extra.transactionVersions) ? kind.extra.transactionVersions : null;
      feePayerCache = { key: cacheKey, value: kind.extra.feePayer, versions, at: nowMs };
      return { feePayer: kind.extra.feePayer, transactionVersions: versions };
    }
  } catch { /* PayAI falls back to its known fee payer. CDP does not invent one. */ }
  if (facilitator.kind === 'payai') return { feePayer: (feePayerCache.key === cacheKey && feePayerCache.value) || DEFAULT_FEE_PAYER, transactionVersions: null };
  return null;
}

export function baseRequirementsV2(payTo) {
  return { scheme: 'exact', network: BASE_CAIP2, amount: X402_PRICE_ATOMIC, asset: USDC_BASE, payTo, maxTimeoutSeconds: 60, extra: { name: 'USD Coin', version: '2' } };
}
export function baseRequirementsV1(payTo, resourceUrl) {
  return { scheme: 'exact', network: 'base', maxAmountRequired: X402_PRICE_ATOMIC, resource: resourceUrl, description: DESCRIPTION, mimeType: 'application/json', payTo, maxTimeoutSeconds: 60, asset: USDC_BASE, extra: { name: 'USD Coin', version: '2' } };
}

function solanaExtra(fee) {
  const extra = { feePayer: fee.feePayer };
  if (fee.transactionVersions) extra.transactionVersions = fee.transactionVersions;
  return extra;
}

/** Offers for every ready network. Solana is omitted when the active facilitator has no fee payer. */
export async function x402Offers(config, fetchImpl, facilitator) {
  const fac = facilitator || await resolveFacilitator(config);
  const offers = [];
  if (await solanaReady(config, fetchImpl)) {
    const fee = await feePayer(fac, fetchImpl);
    if (fee) offers.push({ id: 'solana', network: SOLANA_CAIP2, asset: USDC_SOLANA_MINT, v2: () => ({ ...requirementsV2(config.x402PayTo, fee.feePayer), extra: solanaExtra(fee) }), v1: (u) => ({ ...requirementsV1(config.x402PayTo, fee.feePayer, u), extra: solanaExtra(fee) }) });
  }
  if (validBasePayTo(config.x402PayToBase)) {
    offers.push({ id: 'base', network: BASE_CAIP2, asset: USDC_BASE, v2: () => baseRequirementsV2(config.x402PayToBase), v1: (u) => baseRequirementsV1(config.x402PayToBase, u) });
  }
  return offers;
}

function pickOffer(offers, payload, version) {
  const net = String((version === 2 ? (payload?.accepted?.network || payload?.network) : payload?.network) || '').toLowerCase();
  if (net) return offers.find((o) => o.network.toLowerCase() === net || o.id === net) || null;
  return offers.length === 1 ? offers[0] : null;
}

export function requirementsV2(payTo, fee) {
  return { scheme: 'exact', network: SOLANA_CAIP2, amount: X402_PRICE_ATOMIC, asset: USDC_SOLANA_MINT, payTo, maxTimeoutSeconds: 60, extra: { feePayer: fee } };
}
export function requirementsV1(payTo, fee, resourceUrl) {
  return { scheme: 'exact', network: 'solana', maxAmountRequired: X402_PRICE_ATOMIC, resource: resourceUrl, description: DESCRIPTION, mimeType: 'application/json', payTo, maxTimeoutSeconds: 60, asset: USDC_SOLANA_MINT, extra: { feePayer: fee } };
}

function paymentRequired(resourceUrl, offers, error, extraHeaders = {}, { discover = false, route = null } = {}) {
  const bazaar = discover ? (route?.bazaar ? route.bazaar() : bazaarDiscoveryExtension()) : null;
  const v2 = {
    x402Version: 2,
    error,
    resource: resourceInfo(resourceUrl, { discover, route }),
    accepts: offers.map((o) => o.v2()),
    ...(bazaar ? { extensions: { bazaar } } : {}),
  };
  const nets = offers.map((o) => (o.id === 'base' ? 'Base' : 'Solana')).join(' or ');
  const body = {
    x402Version: 1,
    error,
    accepts: offers.map((o) => o.v1(resourceUrl)),
    price_usd: route?.priceUsd ?? '0.02',
    how_to_pay: route ? route.howToPay(nets) : 'Standard x402: pay $0.02 USDC on ' + nets + ' and retry with the PAYMENT-SIGNATURE (x402 v2) or X-PAYMENT (v1) header. Prefer an API key? POST https://zaptoll.com/v1/keys and call GET /v1/crypto/token-verdict.',
    disclaimer: route?.disclaimer ?? VERDICT_DISCLAIMER,
    ...termsInfo(),
  };
  return new Response(JSON.stringify(body), {
    status: 402,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'payment-required': b64encode(v2),
      'access-control-allow-origin': '*',
      'access-control-expose-headers': 'PAYMENT-REQUIRED, PAYMENT-RESPONSE, X-PAYMENT-RESPONSE, LINK, X-TERMS-VERSION',
      ...termsHeaders(),
      ...extraHeaders,
    },
  });
}

async function sha256Short(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].slice(0, 12).map((b) => b.toString(16).padStart(2, '0')).join('');
}

function facilitatorPayload(paymentPayload, resourceUrl, discover, route = null) {
  if (!discover || paymentPayload?.x402Version === 1) return paymentPayload;
  return {
    ...paymentPayload,
    resource: resourceInfo(resourceUrl, { discover: true, route }),
    extensions: { ...(paymentPayload?.extensions || {}), bazaar: route?.bazaar ? route.bazaar() : bazaarDiscoveryExtension() },
  };
}

export async function handleX402(request, url, { config, env, fetchImpl, requestId, verdictImpl = tokenVerdictTool }) {
  const json = (body, status, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'access-control-allow-origin': '*', 'access-control-expose-headers': 'PAYMENT-REQUIRED, PAYMENT-RESPONSE, X-PAYMENT-RESPONSE', 'x-request-id': requestId, ...headers } });
  if (!config.x402Enabled || (!config.x402PayTo && !validBasePayTo(config.x402PayToBase))) return json({ error: { code: 'x402_unavailable', message: 'x402 payments are not enabled right now. Use an API key instead: POST https://zaptoll.com/v1/keys.' } }, 503);
  // Input is validated before any payment is asked for.
  const query = parseTokenVerdictArgs(Object.fromEntries(url.searchParams.entries()));
  const resourceUrl = url.origin + url.pathname + url.search;
  const facilitator = await resolveFacilitator(config);
  const discover = facilitator.kind === 'cdp';
  const offers = await x402Offers(config, fetchImpl, facilitator);
  if (!offers.length) return json({ error: { code: 'x402_unavailable', message: 'x402 payments are temporarily unavailable (no payment network is ready). Use an API key instead: POST https://zaptoll.com/v1/keys, then GET /v1/crypto/token-verdict.' } }, 503);
  const label = offers.map((o) => (o.id === 'base' ? 'Base' : 'Solana')).join(' or ');
  const v2Header = request.headers.get('payment-signature');
  const v1Header = request.headers.get('x-payment');
  if (!v2Header && !v1Header) return paymentRequired(resourceUrl, offers, 'Payment required: $0.02 USDC on ' + label + '.', {}, { discover });
  let paymentPayload;
  try { paymentPayload = b64decode(v2Header || v1Header); } catch { return paymentRequired(resourceUrl, offers, 'The payment header is not valid base64 JSON.', {}, { discover }); }
  const version = v2Header ? 2 : 1;
  const offer = pickOffer(offers, paymentPayload, version);
  if (!offer) return paymentRequired(resourceUrl, offers, 'That payment network is not accepted here. Pay on ' + label + '.', {}, { discover });
  const paymentRequirements = version === 2 ? offer.v2() : offer.v1(resourceUrl);
  const reqBody = { x402Version: version, paymentPayload: facilitatorPayload(paymentPayload, resourceUrl, discover && version === 2), paymentRequirements };
  const verify = await facilitatorCall(facilitator, '/verify', reqBody, fetchImpl);
  if (!verify.data?.isValid) {
    return paymentRequired(resourceUrl, offers, 'Payment was not accepted: ' + String(verify.data?.invalidReason || verify.data?.error || ('facilitator HTTP ' + verify.status)).slice(0, 200), {}, { discover });
  }
  let result;
  try {
    result = await verdictImpl(query, { fetchImpl, config, db: null, cacheDb: env?.DB });
  } catch (err) {
    // Not settled, so the payer is not charged.
    const status = err instanceof HttpError ? err.status : 500;
    return json({ error: { code: err instanceof HttpError ? err.code : 'internal', message: (err instanceof HttpError ? err.message : 'The verdict failed.') + ' Payment was not settled, so you were not charged.' } }, status >= 400 && status < 600 ? status : 500);
  }
  const settle = await facilitatorCall(facilitator, '/settle', reqBody, fetchImpl, 25000);
  if (!settle.data?.success) {
    return paymentRequired(resourceUrl, offers, 'Payment could not be settled: ' + String(settle.data?.errorReason || settle.data?.error || ('facilitator HTTP ' + settle.status)).slice(0, 200), {}, { discover });
  }
  const payer = settle.data.payer || verify.data.payer || null;
  const db = env?.DB;
  // Log the verdict (channel x402) and the payment; payer is stored only as a one-way hash.
  const { verdict_id: _ignored, cached, ...verdict } = result;
  const verdictId = await logVerdict(db, verdict, { channel: 'x402', payer: payer ? 'x402:' + payer : null, cached });
  if (db?.prepare) {
    try {
      await db.prepare('INSERT INTO x402_payments (id, created_at, network, asset, amount_atomic, transaction_sig, payer_hash, resource, verdict_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .bind('x4_' + crypto.randomUUID().replace(/-/g, '').slice(0, 20), Date.now(), offer.network, offer.asset, X402_PRICE_ATOMIC, settle.data.transaction || null, payer ? await sha256Short('zt-verdict:x402:' + payer) : null, X402_PATH, verdictId)
        .run();
    } catch { /* logging must not break a paid response */ }
  }
  if (db && payer) {
    try { await recordX402Acceptance(db, await sha256Short('zt-terms:x402:' + payer), requestId); } catch { /* acceptance log must not fail a settled payment */ }
  }
  const receipt = { success: true, transaction: settle.data.transaction || null, network: settle.data.network || offer.network, payer };
  return json({ ...verdict, verdict_id: verdictId, cached, paid_via: 'x402', price_usd: '0.02', transaction: receipt.transaction, terms: termsInfo() }, 200, version === 2 ? { 'payment-response': b64encode(receipt) } : { 'x-payment-response': b64encode(receipt) });
}

/* ---------------- /x402/verify: verify_asset paid per request ---------------- */

export const X402_VERIFY_PATH = '/x402/verify';
export const X402_VERIFY_PRICE_ATOMIC = '50000'; // $0.05, same price as 50 credits
const VERIFY_EXAMPLE_ADDRESS = '233 S Wacker Dr, Chicago, IL 60606';

function verifyBazaarExtension() {
  return {
    info: {
      input: { type: 'http', method: 'GET', queryParams: { target: VERIFY_EXAMPLE_ADDRESS } },
      output: {
        type: 'json',
        example: {
          type: 'property',
          subject: { type: 'property', matched_address: '233 S WACKER DR, CHICAGO, IL, 60606' },
          verdict: { level: 'caution', summary: 'Property check for 233 S WACKER DR, CHICAGO, IL, 60606. Some things need a closer look.', flags: [{ id: 'insurance_estimate', severity: 'info', section: 'insurance', message: 'Estimated homeowners insurance about $1.7K a year (an estimate, not a quote).' }] },
          sections: { hazards: { status: 'ok' }, building_permits: { status: 'ok' }, market_trends: { status: 'ok' } },
          sources: ['US Census Geocoder', 'FEMA National Risk Index'],
          missing: [],
          disclaimer: VERIFY_DISCLAIMER,
        },
      },
    },
    schema: {
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      type: 'object',
      properties: {
        input: {
          type: 'object',
          properties: {
            type: { type: 'string', const: 'http' },
            method: { type: 'string', enum: ['GET', 'HEAD', 'DELETE'] },
            queryParams: {
              type: 'object',
              properties: {
                target: { type: 'string', description: 'A full US street address or 5-digit ZIP, a US stock ticker such as AAPL, or a crypto token or wallet address.' },
                type: { type: 'string', description: 'property, stock, crypto or auto (default: detected from the target).' },
                chain: { type: 'string', description: 'Crypto only: solana, ethereum, base, bsc, arbitrum or polygon.' },
              },
              required: ['target'],
            },
          },
          required: ['type', 'method'],
          additionalProperties: false,
        },
        output: { type: 'object', properties: { type: { type: 'string' }, example: { type: 'object' } }, required: ['type'] },
      },
      required: ['input'],
    },
  };
}

const VERIFY_ROUTE = {
  description: 'ZapToll verify_asset: one due-diligence verdict for a US property (address or ZIP), a US-listed stock (ticker) or a crypto token or wallet, with flags, a breakdown by section, sources and anything that could not be checked. A screening signal, not advice.',
  priceUsd: '0.05',
  tags: ['due-diligence', 'real-estate', 'stocks', 'crypto'],
  disclaimer: VERIFY_DISCLAIMER,
  bazaar: verifyBazaarExtension,
  howToPay: (nets) => 'Standard x402: pay $0.05 USDC on ' + nets + ' and retry with the PAYMENT-SIGNATURE (x402 v2) or X-PAYMENT (v1) header. Prefer an API key? POST https://zaptoll.com/v1/keys and call GET /v1/verify.',
};

/** The same payment offers as token_verdict, repriced to the verify_asset amount. */
function repriceOffer(o) {
  return {
    ...o,
    v2: () => ({ ...o.v2(), amount: X402_VERIFY_PRICE_ATOMIC }),
    v1: (u) => ({ ...o.v1(u), maxAmountRequired: X402_VERIFY_PRICE_ATOMIC, description: VERIFY_ROUTE.description }),
  };
}

export async function handleX402Verify(request, url, { config, env, fetchImpl, requestId, providers, verifyImpl }) {
  const route = VERIFY_ROUTE;
  const json = (body, status, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'access-control-allow-origin': '*', 'access-control-expose-headers': 'PAYMENT-REQUIRED, PAYMENT-RESPONSE, X-PAYMENT-RESPONSE', 'x-request-id': requestId, ...headers } });
  if (config.x402VerifyEnabled === false) return json({ error: { code: 'not_found', message: 'This x402 route is not enabled. Use GET /v1/verify with an API key.' } }, 404);
  if (!config.x402Enabled || (!config.x402PayTo && !validBasePayTo(config.x402PayToBase))) return json({ error: { code: 'x402_unavailable', message: 'x402 payments are not enabled right now. Use an API key instead: POST https://zaptoll.com/v1/keys.' } }, 503);
  // Input is validated before any payment is asked for.
  const query = parseVerifyArgs(Object.fromEntries(url.searchParams.entries()));
  const resourceUrl = url.origin + url.pathname + url.search;
  const facilitator = await resolveFacilitator(config);
  const discover = facilitator.kind === 'cdp';
  const offers = (await x402Offers(config, fetchImpl, facilitator)).map(repriceOffer);
  if (!offers.length) return json({ error: { code: 'x402_unavailable', message: 'x402 payments are temporarily unavailable (no payment network is ready). Use an API key instead: POST https://zaptoll.com/v1/keys, then GET /v1/verify.' } }, 503);
  const label = offers.map((o) => (o.id === 'base' ? 'Base' : 'Solana')).join(' or ');
  const opts = { discover, route };
  const v2Header = request.headers.get('payment-signature');
  const v1Header = request.headers.get('x-payment');
  if (!v2Header && !v1Header) return paymentRequired(resourceUrl, offers, 'Payment required: $0.05 USDC on ' + label + '.', {}, opts);
  let paymentPayload;
  try { paymentPayload = b64decode(v2Header || v1Header); } catch { return paymentRequired(resourceUrl, offers, 'The payment header is not valid base64 JSON.', {}, opts); }
  const version = v2Header ? 2 : 1;
  const offer = pickOffer(offers, paymentPayload, version);
  if (!offer) return paymentRequired(resourceUrl, offers, 'That payment network is not accepted here. Pay on ' + label + '.', {}, opts);
  const paymentRequirements = version === 2 ? offer.v2() : offer.v1(resourceUrl);
  const reqBody = { x402Version: version, paymentPayload: facilitatorPayload(paymentPayload, resourceUrl, discover && version === 2, route), paymentRequirements };
  const verify = await facilitatorCall(facilitator, '/verify', reqBody, fetchImpl);
  if (!verify.data?.isValid) {
    return paymentRequired(resourceUrl, offers, 'Payment was not accepted: ' + String(verify.data?.invalidReason || verify.data?.error || ('facilitator HTTP ' + verify.status)).slice(0, 200), {}, opts);
  }
  let result;
  try {
    const run = verifyImpl || DATA_TOOL_MAP.get('verify_asset').run;
    // db stays null so a crypto check is not logged to the verdict track record before the payment settles.
    result = await run(query, { fetchImpl, config, providers, db: null, cacheDb: env?.DB, channel: 'x402' });
  } catch (err) {
    // Not settled, so the payer is not charged.
    const status = err instanceof HttpError ? err.status : 500;
    return json({ error: { code: err instanceof HttpError ? err.code : 'internal', message: (err instanceof HttpError ? err.message : 'The check failed.') + ' Payment was not settled, so you were not charged.' } }, status >= 400 && status < 600 ? status : 500);
  }
  const settle = await facilitatorCall(facilitator, '/settle', reqBody, fetchImpl, 25000);
  if (!settle.data?.success) {
    return paymentRequired(resourceUrl, offers, 'Payment could not be settled: ' + String(settle.data?.errorReason || settle.data?.error || ('facilitator HTTP ' + settle.status)).slice(0, 200), {}, opts);
  }
  const payer = settle.data.payer || verify.data.payer || null;
  const db = env?.DB;
  if (db?.prepare) {
    try {
      await db.prepare('INSERT INTO x402_payments (id, created_at, network, asset, amount_atomic, transaction_sig, payer_hash, resource, verdict_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .bind('x4_' + crypto.randomUUID().replace(/-/g, '').slice(0, 20), Date.now(), offer.network, offer.asset, X402_VERIFY_PRICE_ATOMIC, settle.data.transaction || null, payer ? await sha256Short('zt-verdict:x402:' + payer) : null, X402_VERIFY_PATH, null)
        .run();
    } catch { /* logging must not break a paid response */ }
  }
  if (db && payer) {
    try { await recordX402Acceptance(db, await sha256Short('zt-terms:x402:' + payer), requestId); } catch { /* acceptance log must not fail a settled payment */ }
  }
  const receipt = { success: true, transaction: settle.data.transaction || null, network: settle.data.network || offer.network, payer };
  return json({ ...result, paid_via: 'x402', price_usd: '0.05', transaction: receipt.transaction, terms: termsInfo() }, 200, version === 2 ? { 'payment-response': b64encode(receipt) } : { 'x-payment-response': b64encode(receipt) });
}
