import { createEdgeBilling } from './edge-billing.js';
import { fingerprintHash, sha256Hex, verifyTimestampedHmacWeb, newEdgeId } from './edge-crypto.js';
import { readPublicPageEdge } from './edge-read.js';
import { resolveViaDoh, validateEdgeUrl } from './edge-ssrf.js';
import { errorType, HttpError } from './errors.js';
import { cryptoPulse } from './market.js';
import { parseSearchArgs, webSearch } from './search.js';
import { parseTickers, stockQuotes } from './quotes.js';
import { capturePageScreenshot, extractPdfText, parsePdfArgs, parseScreenshotArgs } from './premium.js';
import { parsePropertyArgs, propertyLookup } from './property.js';
import { DATA_TOOL_MAP, DATA_TOOLS } from './data-tools.js';
import { handleX402, X402_PATH } from './x402.js';
import { ACCEPTANCE_NOTICE, optionalAcceptance, readKeyAcceptance, requireExplicitAcceptance, termsHeaders, termsInfo } from './terms.js';
import { checkVerdictOutcomes } from './token-verdict.js';
import { deepHealth, usageMetrics } from './metrics.js';
import { claimDemoTry, demoLimits, demoStatus, parseDemoRequest, runDemoTool } from './demo.js';
import { assertEntityQuery, refreshSecTickersIfStale } from './edgar.js';
import { CREDIT_VALUE_USD, creditsToUsd, PRICES, pricingDocument, usdToCredits, wholeCents } from './prices.js';
import { PARTNER_BY_NAME, PARTNER_BY_PATH, openPartnerCall, parsePartnerInput, partnerConfigFromEnv, partnerPreflight, preparePartnerHmac, streamPartnerSuccess } from './partner-tools.js';
import { createProviders } from './providers.js';
import { DEFAULT_SOLANA_RPC_URL, pollSolanaUsdcDeposits, usdcTopupPayload } from './solana-usdc.js';
import { MCP_TOOLS } from './mcp-tools.js';
import { AGENT_INSTRUCTIONS, renderSite, renderTrackRecordPage } from './site.js';
import { cachedVerdictTrackRecord, TRACK_RECORD_JSON, TRACK_RECORD_PATH } from './track-record.js';
import { createCheckoutSession } from './stripe.js';
import { VERSION } from './version.js';

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'Authorization, Content-Type, Idempotency-Key, X-API-Key, Stripe-Signature, X-Zaptoll-Signature, Accept, Mcp-Session-Id',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-expose-headers': 'X-Credits-Charged, X-Credits-Balance, X-Request-Id, Mcp-Session-Id, Link, X-Terms-Version',
};

const STATIC = new Set(['/', '/index.html', '/styles.css', '/app.js', '/favicon.svg', '/favicon.ico']);

const buckets = new Map();

function hitLimit(key, limit, windowMs) {
  const now = Date.now();
  if (buckets.size > 10000) buckets.clear();
  const fresh = (buckets.get(key) || []).filter((stamp) => now - stamp < windowMs);
  if (fresh.length >= limit) {
    buckets.set(key, fresh);
    const retryAfter = Math.max(1, Math.ceil((fresh[0] + windowMs - now) / 1000));
    return { ok: false, retryAfter, limit, remaining: 0 };
  }
  fresh.push(now);
  buckets.set(key, fresh);
  return { ok: true, retryAfter: 0, limit, remaining: limit - fresh.length };
}

function intEnv(value, fallback) {
  if (value == null || value === '') return fallback;
  const n = Number(value);
  return Number.isInteger(n) && n >= 0 ? n : fallback;
}

function configFromEnv(env) {
  const production = env.ZAPTOLL_ENV === 'production';
  const flag = env.ZAPTOLL_SANDBOX_TOPUP;
  // Sandbox (free test credits) is OFF unless explicitly turned on, and never on in production.
  const sandboxRequested = ['1', 'true', 'yes', 'on'].includes(String(flag ?? '').toLowerCase());
  return {
    production,
    sandbox: production ? false : sandboxRequested,
    starterCredits: intEnv(env.ZAPTOLL_STARTER_CREDITS, 5000),
    rateLimitPerMin: intEnv(env.ZAPTOLL_RATE_LIMIT_PER_MIN, 60) || 60,
    keyCreatePerHour: intEnv(env.ZAPTOLL_KEY_CREATE_PER_HOUR, 30) || 30,
    stripeSecretKey: env.STRIPE_SECRET_KEY || '',
    stripeWebhookSecret: env.STRIPE_WEBHOOK_SECRET || '',
    usdcWebhookSecret: env.USDC_WEBHOOK_SECRET || '',
    usdcSolanaAddress: env.USDC_SOLANA_DEPOSIT_ADDRESS || '',
    usdcBaseAddress: env.USDC_BASE_DEPOSIT_ADDRESS || '',
    secUserAgent: env.SEC_USER_AGENT || 'ZapToll admin@zaptoll.com',
    tavilyKey: env.TAVILY_API_KEY || '',
    serperKey: env.SERPER_API_KEY || '',
    braveKey: env.BRAVE_API_KEY || '',
    searchProviders: env.SEARCH_PROVIDERS || '',
    finnhubKey: env.FINNHUB_API_KEY || '',
    stockProviders: env.STOCK_PROVIDERS || '',
    publicUrl: (env.ZAPTOLL_PUBLIC_URL || '').replace(/\/$/, ''),
    censusApiKey: env.CENSUS_API_KEY || '',
    acsYear: env.ACS_YEAR || '',
    solanaRpcUrl: env.SOLANA_RPC_URL || '',
    evmRpc: { ethereum: env.EVM_RPC_ETHEREUM || '', base: env.EVM_RPC_BASE || '', bsc: env.EVM_RPC_BSC || '', arbitrum: env.EVM_RPC_ARBITRUM || '', polygon: env.EVM_RPC_POLYGON || '' },
    x402PayTo: String(env.X402_PAY_TO || env.USDC_SOLANA_DEPOSIT_ADDRESS || '').trim(),
    x402PayToBase: String(env.X402_PAY_TO_BASE || '').trim(),
    x402Solana: String(env.X402_SOLANA || 'auto').trim(),
    x402Facilitator: (env.X402_FACILITATOR_URL || 'https://facilitator.payai.network').replace(/\/$/, ''),
    x402Enabled: !['0', 'false', 'no', 'off'].includes(String(env.X402_ENABLED ?? '1').toLowerCase()),
    cdpApiKeyId: String(env.CDP_API_KEY_ID || '').trim(),
    cdpApiKeySecret: String(env.CDP_API_KEY_SECRET || '').trim(),
    requireTermsAcceptance: ['1', 'true', 'yes', 'on'].includes(String(env.ZAPTOLL_REQUIRE_TERMS_ACCEPTANCE || '').toLowerCase()),
    metricsTokenSha256: String(env.METRICS_TOKEN_SHA256 || '').trim().toLowerCase(),
    partner: partnerConfigFromEnv(env),
  };
}

function cleanLabel(input) {
  if (input == null || input === '') return 'default';
  if (typeof input !== 'string') throw new HttpError(400, 'invalid_label', 'label must be a string.');
  const label = input.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  if (!label || label.length > 60) throw new HttpError(400, 'invalid_label', 'label must be 1–60 characters.');
  return label;
}

function jsonResponse(body, status, extra = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      ...termsHeaders(),
      ...CORS,
      ...extra,
    },
  });
}

function errorResponse(err, requestId) {
  const status = err instanceof HttpError ? err.status : 500;
  const extra = err instanceof HttpError ? { ...err.extra } : {};
  const headers = { 'x-request-id': requestId };
  if (status === 429 && extra.retry_after) headers['retry-after'] = String(extra.retry_after);
  return jsonResponse({
    error: {
      type: errorType(status),
      code: err instanceof HttpError ? err.code : 'internal',
      message: err instanceof HttpError ? err.message : 'Internal error.',
      request_id: requestId,
      ...extra,
      ...(status === 402 ? termsInfo() : {}),
    },
  }, status, headers);
}

function walletPayload(key) {
  return {
    object: 'wallet',
    key_id: key.id,
    key_prefix: key.key_prefix,
    label: key.label,
    balance_credits: key.balance_credits,
    balance_usd: creditsToUsd(key.balance_credits),
    credit_value_usd: CREDIT_VALUE_USD,
    created_at: key.created_at,
    last_used_at: key.last_used_at,
  };
}

function publicConfig(config) {
  return {
    service: 'zaptoll',
    version: VERSION,
    runtime: 'cloudflare-workers',
    credit_value_usd: CREDIT_VALUE_USD,
    starter_credits: config.starterCredits,
    starter_usd: creditsToUsd(config.starterCredits),
    sandbox_topup: config.sandbox,
    stripe_configured: Boolean(config.stripeSecretKey && config.stripeWebhookSecret),
    stripe_checkout_configured: Boolean(config.stripeSecretKey),
    usdc_configured: Boolean(config.usdcSolanaAddress || config.usdcWebhookSecret),
    usdc_solana_deposit_address: config.usdcSolanaAddress,
    usdc_base_deposit_address: config.usdcBaseAddress,
    base_url: config.publicUrl || null,
    entity_providers: [
      { id: 'sec_edgar', status: 'ready' },
      { id: 'county_parcel', status: 'not_configured' },
    ],
  };
}

function readApiKey(request) {
  const header = request.headers.get('authorization') || '';
  return header.toLowerCase().startsWith('bearer ')
    ? header.slice(7).trim()
    : (request.headers.get('x-api-key') || '').trim();
}

const MISSING_KEY = 'Missing API key. Get a free one (5,000 credits = $5, no card) with POST https://zaptoll.com/v1/keys, then send it as Authorization: Bearer <key>.';

async function requireKey(request, billing, config) {
  const raw = readApiKey(request);
  if (!raw) throw new HttpError(401, 'unauthorized', MISSING_KEY);
  const keyHash = await sha256Hex(raw);
  const key = await billing.getKeyByHash(keyHash);
  if (!key) throw new HttpError(401, 'unauthorized', 'Invalid API key.');
  const rate = hitLimit(`key:${keyHash}`, config.rateLimitPerMin, 60_000);
  if (!rate.ok) throw new HttpError(429, 'rate_limited', 'Too many requests. Slow down and retry.', { retry_after: rate.retryAfter });
  return key;
}

function readIdempotency(request) {
  const value = request.headers.get('idempotency-key');
  if (!value) return null;
  if (!/^[A-Za-z0-9._:-]{1,128}$/.test(value)) {
    throw new HttpError(400, 'invalid_idempotency_key', 'Idempotency-Key must be 1–128 characters: letters, numbers, and . _ : -.');
  }
  return value;
}

function parseAssets(raw) {
  if (!raw) return [];
  const assets = raw.split(',').map((part) => part.trim().toUpperCase()).filter(Boolean);
  if (assets.length > 8) throw new HttpError(400, 'invalid_query', 'Ask for at most 8 assets.');
  for (const asset of assets) {
    if (!/^[A-Z0-9]{2,10}$/.test(asset)) throw new HttpError(400, 'invalid_query', `Invalid asset symbol: ${asset}.`);
  }
  return assets;
}

async function metered(ctx, spec, exec) {
  const started = Date.now();
  if (ctx.idempotencyKey) {
    const existing = await ctx.billing.findIdempotency(ctx.key.id, ctx.idempotencyKey);
    if (existing?.status === 200 && existing.endpoint === spec.endpoint && existing.request_hash === spec.hash) {
      return {
        status: 200,
        body: JSON.parse(existing.response_json),
        headers: { 'x-idempotent-replay': 'true' },
      };
    }
    if (existing?.status === 200) {
      throw new HttpError(409, 'idempotency_conflict', 'Idempotency-Key was already used for a different request.');
    }
  }
  const decision = await ctx.billing.charge({
    keyId: ctx.key.id,
    credits: spec.credits,
    endpoint: spec.endpoint,
    method: spec.method,
    requestId: ctx.requestId,
  });
  if (decision.type === 'insufficient') {
    throw new HttpError(402, 'insufficient_credits', `This call costs ${spec.credits} credits. Balance is ${decision.balance}.`, {
      credits_required: spec.credits,
      balance_credits: decision.balance,
      credits_charged: 0,
      topup: '/v1/billing/stripe/checkout',
      topup_usdc: '/v1/billing/usdc',
      x402: 'Or pay per call in USDC without a key: GET /x402/token-verdict (token_verdict only).',
    });
  }
  try {
    const { charge_free: chargeFree, ...produced } = await exec();
    const latency = Date.now() - started;
    if (chargeFree === true) {
      const balance = await ctx.billing.refund({
        keyId: ctx.key.id,
        credits: spec.credits,
        ledgerId: decision.ledgerId,
        status: 200,
        latencyMs: latency,
        meta: { refunded: true, reason: 'free_fallback' },
      });
      return {
        status: 200,
        body: { ...produced, credits_charged: 0, balance_credits: balance, balance_usd: creditsToUsd(balance), latency_ms: latency, request_id: ctx.requestId },
        headers: { 'x-credits-charged': '0', 'x-credits-balance': String(balance) },
      };
    }
    const payload = {
      ...produced,
      credits_charged: spec.credits,
      balance_credits: decision.balance,
      balance_usd: creditsToUsd(decision.balance),
      latency_ms: latency,
      request_id: ctx.requestId,
    };
    await ctx.billing.finalize({ ledgerId: decision.ledgerId, status: 200, latencyMs: latency });
    if (ctx.idempotencyKey) {
      await ctx.billing.saveIdempotency({
        keyId: ctx.key.id,
        idemKey: ctx.idempotencyKey,
        endpoint: spec.endpoint,
        requestHash: spec.hash,
        status: 200,
        responseJson: JSON.stringify(payload),
      });
    }
    return {
      status: 200,
      body: payload,
      headers: {
        'x-credits-charged': String(spec.credits),
        'x-credits-balance': String(decision.balance),
      },
    };
  } catch (err) {
    const status = err instanceof HttpError ? err.status : 500;
    const refundable = err instanceof HttpError ? err.refund === true : true;
    const latency = Date.now() - started;
    if (refundable) {
      const balance = await ctx.billing.refund({
        keyId: ctx.key.id,
        credits: spec.credits,
        ledgerId: decision.ledgerId,
        status,
        latencyMs: latency,
        meta: { refunded: true, error: err instanceof HttpError ? err.code : 'internal' },
      });
      if (err instanceof HttpError) {
        err.extra = { ...err.extra, credits_charged: 0, balance_credits: balance };
        throw err;
      }
      throw new HttpError(500, 'internal', 'The call failed and credits were refunded.', {
        credits_charged: 0,
        balance_credits: balance,
      });
    }
    await ctx.billing.finalize({ ledgerId: decision.ledgerId, status, latencyMs: latency });
    throw err;
  }
}

function partnerChargeSpec(tool) {
  const price = PRICES[tool.priceKey];
  return { credits: price.credits, endpoint: price.path, method: 'POST' };
}

async function partnerIdempotencyResult(ctx, keyHash, idempotencyKey, spec, requestHash) {
  const existing = await ctx.billing.findPartnerIdempotency(keyHash, idempotencyKey);
  if (existing?.status === 200 && existing.endpoint === spec.endpoint && existing.request_hash === requestHash && existing.response_json) {
    return {
      status: 200,
      body: JSON.parse(existing.response_json),
      headers: { 'x-idempotent-replay': 'true' },
    };
  }
  if (existing?.status === 200) {
    throw new HttpError(409, 'idempotency_conflict', 'Idempotency-Key was already used for a different request.');
  }
  throw new HttpError(409, 'idempotency_in_progress', 'A request with this Idempotency-Key is still running.');
}

async function meterPartner(request, ctx, tool, input, exec) {
  const rawKey = readApiKey(request);
  if (!rawKey) throw new HttpError(401, 'unauthorized', MISSING_KEY);
  const started = Date.now();
  const spec = partnerChargeSpec(tool);
  const idempotencyKey = readIdempotency(request);
  const [keyHash, requestHash] = await Promise.all([
    sha256Hex(rawKey),
    fingerprintHash({ tool: tool.name, ...input }),
    preparePartnerHmac(ctx.config.partner?.secret),
  ]);
  const rate = hitLimit(`key:${keyHash}`, ctx.config.rateLimitPerMin, 60_000);
  if (!rate.ok) throw new HttpError(429, 'rate_limited', 'Too many requests. Slow down and retry.', { retry_after: rate.retryAfter });
  const chargeArgs = {
    keyHash,
    credits: spec.credits,
    endpoint: spec.endpoint,
    method: spec.method,
    requestId: ctx.requestId,
    idemKey: idempotencyKey,
    requestHash,
  };
  let decision = await ctx.billing.beginPartnerCharge(chargeArgs);
  if (decision.type === 'replay') {
    return {
      status: 200,
      body: JSON.parse(decision.existing.response_json),
      headers: { 'x-idempotent-replay': 'true' },
    };
  }
  if (decision.type === 'idem_conflict') {
    throw new HttpError(409, 'idempotency_conflict', 'Idempotency-Key was already used for a different request.');
  }
  if (decision.type === 'idem_pending') {
    throw new HttpError(409, 'idempotency_in_progress', 'A request with this Idempotency-Key is still running.');
  }
  if (decision.type === 'idem_collision') {
    return partnerIdempotencyResult(ctx, keyHash, idempotencyKey, spec, requestHash);
  }
  if (decision.type !== 'charged') {
    const why = await ctx.billing.explainPartnerRejection({ ...chargeArgs });
    if (why.type === 'unauthorized') throw new HttpError(401, 'unauthorized', 'Invalid API key.');
    if (why.balance >= spec.credits) decision = await ctx.billing.beginPartnerCharge(chargeArgs);
    if (decision.type === 'idem_collision') {
      return partnerIdempotencyResult(ctx, keyHash, idempotencyKey, spec, requestHash);
    }
    if (decision.type !== 'charged') {
      throw new HttpError(402, 'insufficient_credits', `This call costs ${spec.credits} credits. Balance is ${why.balance}.`, {
        credits_required: spec.credits,
        balance_credits: why.balance,
        credits_charged: 0,
        topup: '/v1/billing/stripe/checkout',
        topup_usdc: '/v1/billing/usdc',
        x402: 'Or pay per call in USDC without a key: GET /x402/token-verdict (token_verdict only).',
      });
    }
  }
  try {
    const opened = await exec({ keyId: decision.key.id });
    const latency = Date.now() - started;
    const meta = {
      object: opened.object,
      service: opened.service,
      tool: opened.tool,
      mode: opened.mode,
      receipt_id: opened.receipt_id,
      partner_status: 200,
    };
    const tail = {
      credits_charged: spec.credits,
      balance_credits: decision.balance,
      balance_usd: creditsToUsd(decision.balance),
      latency_ms: latency,
      request_id: ctx.requestId,
    };
    let resolveRetained;
    const retained = new Promise((resolve) => { resolveRetained = resolve; });
    const headers = {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'x-request-id': ctx.requestId,
      'x-credits-charged': String(spec.credits),
      'x-credits-balance': String(decision.balance),
      ...CORS,
    };
    const streamed = streamPartnerSuccess({
      upstream: opened.upstream,
      meta,
      tail,
      headers,
      onRetained: resolveRetained,
    });
    ctx.scheduleBackground(async () => {
      const rawResult = await retained;
      let result = null;
      let resultRetained = false;
      if (rawResult != null) {
        try {
          result = JSON.parse(rawResult);
          resultRetained = true;
        } catch {
          result = null;
        }
      }
      const replay = { ...meta, result, result_retained: resultRetained, ...tail };
      await ctx.billing.settlePartner({
        ledgerId: decision.ledgerId,
        status: 200,
        latencyMs: latency,
        keyId: decision.key.id,
        idemKey: idempotencyKey,
        responseJson: idempotencyKey ? JSON.stringify(replay) : null,
      });
    });
    return { streamed };
  } catch (err) {
    const status = err instanceof HttpError ? err.status : 500;
    const refundable = err instanceof HttpError ? err.refund === true : true;
    const latency = Date.now() - started;
    if (refundable) {
      const balance = await ctx.billing.refund({
        keyId: decision.key.id,
        credits: spec.credits,
        ledgerId: decision.ledgerId,
        status,
        latencyMs: latency,
        idemKey: idempotencyKey,
        meta: { refunded: true, error: err instanceof HttpError ? err.code : 'internal' },
      });
      if (err instanceof HttpError) {
        err.extra = { ...err.extra, credits_charged: 0, balance_credits: balance };
        throw err;
      }
      throw new HttpError(500, 'internal', 'The call failed and credits were refunded.', {
        credits_charged: 0,
        balance_credits: balance,
      });
    }
    await ctx.billing.settlePartner({
      ledgerId: decision.ledgerId,
      status,
      latencyMs: latency,
      keyId: decision.key.id,
      idemKey: idempotencyKey,
      responseJson: null,
    });
    throw err;
  }
}

async function serveAsset(request, env, url) {
  if (!env.ASSETS?.fetch) {
    if (url.pathname === '/' || url.pathname === '/index.html') {
      const origin = new URL(request.url).origin;
      return new Response(`<!doctype html><title>ZapToll</title><p>ZapToll playground. API origin ${origin}.</p>`, {
        headers: { 'content-type': 'text/html; charset=utf-8', ...CORS },
      });
    }
    return jsonResponse({ error: { code: 'not_found', message: 'Not found.' } }, 404);
  }
  const assetUrl = new URL(request.url);
  if (assetUrl.pathname === '/favicon.ico') assetUrl.pathname = '/favicon.svg';
  const response = await env.ASSETS.fetch(new Request(assetUrl, request));
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(CORS)) headers.set(key, value);
  return new Response(response.body, { status: response.status, headers });
}

function mcpResult(id, result, stream) {
  const message = { jsonrpc: '2.0', id, result };
  if (!stream) return jsonResponse(message, 200);
  return new Response(`event: message\ndata: ${JSON.stringify(message)}\n\n`, {
    status: 200,
    headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-store', ...CORS },
  });
}

const MCP_TOOLS_WITH_TERMS = MCP_TOOLS.map((tool) => ({
  ...tool,
  _meta: { ...(tool._meta || {}), 'com.zaptoll/terms': { terms_url: termsInfo().terms_url, terms_version: termsInfo().terms_version } },
}));

async function handleMcp(request, ctx) {
  const accept = request.headers.get('accept') || '';
  const stream = accept.includes('text/event-stream') && !accept.includes('application/json');
  let message;
  try {
    message = await request.json();
  } catch {
    return jsonResponse({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }, 400);
  }
  const { id, method, params } = message || {};
  if (!method) return jsonResponse({ jsonrpc: '2.0', id: id ?? null, error: { code: -32600, message: 'Invalid request' } }, 400);
  if (id == null && method.startsWith('notifications/')) return new Response(null, { status: 202, headers: CORS });

  if (method === 'initialize') {
    const requested = params?.protocolVersion;
    const supported = ['2024-11-05', '2025-03-26', '2025-06-18'];
    return mcpResult(id, {
      protocolVersion: supported.includes(requested) ? requested : '2025-03-26',
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: 'zaptoll', version: VERSION },
      instructions: AGENT_INSTRUCTIONS + ' ' + ACCEPTANCE_NOTICE,
      _meta: { 'com.zaptoll/terms': termsInfo() },
    }, stream);
  }
  if (method === 'ping') return mcpResult(id, {}, stream);
  if (method === 'tools/list') return mcpResult(id, { tools: MCP_TOOLS_WITH_TERMS, _meta: { 'com.zaptoll/terms': termsInfo() } }, stream);
  if (method === 'tools/call') {
    try {
      const name = params?.name;
      const args = params?.arguments || {};
      if (PARTNER_BY_NAME.has(name)) {
        const tool = PARTNER_BY_NAME.get(name);
        const input = parsePartnerInput(tool, args);
        partnerPreflight(ctx.config.partner, new URL(request.url).hostname, tool);
        const result = await meterPartner(request, ctx, tool, input, ({ keyId }) => openPartnerCall({
          customerKeyId: keyId,
          tool,
          input,
          partner: ctx.config.partner,
          fetchImpl: ctx.deps.fetchImpl,
          receiptId: newEdgeId('rcpt'),
          idempotencyKey: readIdempotency(request),
        }));
        const text = result.streamed ? await result.streamed.text() : JSON.stringify(result.body, null, 2);
        return mcpResult(id, { content: [{ type: 'text', text }], isError: result.status >= 400 }, stream);
      }
      const key = await requireKey(request, ctx.billing, ctx.config);
      const callCtx = { ...ctx, key, idempotencyKey: null };
      let result;
      if (name === 'wallet_balance') {
        const fresh = await ctx.billing.getKeyByHash(key.key_hash);
        result = { status: 200, body: walletPayload(fresh || key) };
      } else if (name === 'web_read') {
        if (!args.url) throw new HttpError(400, 'invalid_url', 'url is required.');
        await validateEdgeUrl(args.url, ctx.deps);
        result = await metered(callCtx, {
          credits: PRICES.webRead.credits,
          endpoint: PRICES.webRead.path,
          method: 'POST',
          hash: await fingerprintHash({ url: args.url }),
        }, () => readPublicPageEdge(args.url, { ...ctx.deps, maxChars: args.max_chars || 20000 }));
      } else if (name === 'market_pulse') {
        let assets = parseAssets(args.assets || '');
        const ticker = String(args.ticker || '').trim().toUpperCase();
        if (!assets.length && !ticker) assets = ['BTC', 'ETH', 'SOL'];
        result = await metered(callCtx, {
          credits: PRICES.market.credits,
          endpoint: PRICES.market.path,
          method: 'GET',
          hash: await fingerprintHash({ assets, ticker }),
        }, () => runMarket(ctx, assets, ticker));
      } else if (name === 'web_search') {
        const search = parseSearchArgs({ query: args.query, count: args.count });
        result = await metered(callCtx, {
          credits: PRICES.webSearch.credits,
          endpoint: PRICES.webSearch.path,
          method: 'GET',
          hash: await fingerprintHash(search),
        }, () => webSearch(search, ctx.deps.fetchImpl, ctx.config));
      } else if (name === 'stock_quote') {
        const tickers = parseTickers(args.tickers);
        result = await metered(callCtx, {
          credits: PRICES.stockQuote.credits,
          endpoint: PRICES.stockQuote.path,
          method: 'GET',
          hash: await fingerprintHash({ tickers }),
        }, () => stockQuotes(tickers, ctx.deps.fetchImpl, ctx.config));
      } else if (name === 'records_entity') {
        const query = { q: String(args.q || '').trim(), cik: String(args.cik || '').trim(), ticker: String(args.ticker || '').trim() };
        assertEntityQuery(query);
        result = await metered(callCtx, {
          credits: PRICES.records.credits,
          endpoint: PRICES.records.path,
          method: 'GET',
          hash: await fingerprintHash(query),
        }, async () => {
          const found = await ctx.providers.sec_edgar.lookup(query);
          return { provider: 'sec_edgar', query, ...found };
        });
      } else if (name === 'page_screenshot') {
        const opts = parseScreenshotArgs(args);
        await validateEdgeUrl(opts.url, ctx.deps);
        result = await metered(callCtx, {
          credits: PRICES.pageScreenshot.credits,
          endpoint: PRICES.pageScreenshot.path,
          method: 'POST',
          hash: await fingerprintHash(opts),
        }, () => capturePageScreenshot(opts, ctx.env, ctx.deps));
        const { image_base64: image, ...meta } = result.body;
        if (image) {
          return mcpResult(id, {
            content: [
              { type: 'image', data: image, mimeType: meta.mime_type || 'image/jpeg' },
              { type: 'text', text: JSON.stringify(meta, null, 2) },
            ],
            isError: false,
          }, stream);
        }
      } else if (name === 'pdf_extract') {
        const opts = parsePdfArgs(args);
        await validateEdgeUrl(opts.url, ctx.deps);
        result = await metered(callCtx, {
          credits: PRICES.pdfExtract.credits,
          endpoint: PRICES.pdfExtract.path,
          method: 'POST',
          hash: await fingerprintHash(opts),
        }, () => extractPdfText(opts, ctx.env, ctx.deps));
      } else if (name === 'property_lookup') {
        const query = parsePropertyArgs(args);
        result = await metered(callCtx, {
          credits: PRICES.propertyLookup.credits,
          endpoint: PRICES.propertyLookup.path,
          method: 'GET',
          hash: await fingerprintHash(query),
        }, () => propertyLookup(query, ctx.deps.fetchImpl, ctx.config));
      } else if (DATA_TOOL_MAP.has(name)) {
        const tool = DATA_TOOL_MAP.get(name);
        const query = tool.parse(args);
        const price = PRICES[tool.priceKey];
        result = await metered(callCtx, {
          credits: price.credits,
          endpoint: price.path,
          method: 'GET',
          hash: await fingerprintHash({ tool: name, ...query }),
        }, () => tool.run(query, { fetchImpl: ctx.deps.fetchImpl, resolveImpl: ctx.deps.resolveImpl, config: ctx.config, providers: ctx.providers, retryDelayMs: ctx.deps.retryDelayMs, db: ctx.env.DB, payer: callCtx.key.id }));
      } else {
        return mcpResult(id, { content: [{ type: 'text', text: `Unknown tool: ${name}` }], isError: true }, stream);
      }
      const text = JSON.stringify(result.body, null, 2);
      return mcpResult(id, { content: [{ type: 'text', text }], isError: result.status >= 400 }, stream);
    } catch (err) {
      const message = err instanceof HttpError ? err.message : 'Tool call failed.';
      return mcpResult(id, { content: [{ type: 'text', text: message }], isError: true }, stream);
    }
  }
  return jsonResponse({ jsonrpc: '2.0', id: id ?? null, error: { code: -32601, message: `Method not found: ${method}` } }, 200);
}

async function runMarket(ctx, assets, ticker) {
  const crypto = assets.length ? await cryptoPulse(assets, ctx.deps.fetchImpl) : { assets: [], warnings: [] };
  const warnings = [...crypto.warnings];
  let equity = null;
  if (ticker) {
    try {
      equity = await ctx.providers.sec_edgar.snapshot(ticker);
      if (!equity) warnings.push(`No SEC filer for ticker ${ticker}.`);
    } catch (err) {
      if (!crypto.assets.length) throw err;
      warnings.push(err instanceof Error ? err.message : 'Equity snapshot failed.');
    }
  }
  if (!crypto.assets.length && !equity) {
    throw new HttpError(502, 'upstream_error', warnings.join(' ') || 'Market data unavailable.', { refund: true });
  }
  return { crypto: crypto.assets, equity, warnings, as_of: new Date().toISOString() };
}

const GLAMA_CLAIM_PATHS = new Set(['/.well-known/glama.json', '/mcp/.well-known/glama.json']);
const DEFAULT_GLAMA_CLAIM = Object.freeze({
  $schema: 'https://glama.ai/mcp/schemas/connector.json',
  claim: 'glama_claim_Dr8el_v7D0qYyphx-Zc4LEYyG9hi_TQE',
});

export async function handleRequest(request, env = {}, deps = {}) {
  const requestId = newEdgeId('req');
  const config = configFromEnv(env);
  // Tests only: model a future approved partner release. The Worker entry never passes this.
  if (deps.partnerLiveRelease) config.partner = partnerConfigFromEnv(env, deps.partnerLiveRelease);
  const url = new URL(request.url);
  const fetchImpl = deps.fetchImpl || globalThis.fetch.bind(globalThis);
  const resolveImpl = deps.resolveImpl || ((host) => resolveViaDoh(host, fetchImpl));
  const billing = createEdgeBilling(env.DB);
  const providers = createProviders({ fetchImpl, userAgent: config.secUserAgent, db: env.DB, sharedCache: deps.sharedSecCache ?? !deps.fetchImpl });
  const ctx = {
    requestId,
    config,
    billing,
    providers,
    env,
    deps: { fetchImpl, resolveImpl, userAgent: 'ZapTollBot/1.0', screenshotImpl: deps.screenshotImpl, toMarkdownImpl: deps.toMarkdownImpl, retryDelayMs: deps.retryDelayMs },
    scheduleBackground(fn) {
      if (typeof deps.scheduleBackground === 'function') {
        deps.scheduleBackground(fn);
        return;
      }
      const promise = Promise.resolve().then(fn).catch((err) => {
        console.log(JSON.stringify({
          event: 'partner_settle_error',
          message: err instanceof Error ? err.message.slice(0, 200) : 'settle failed',
        }));
      });
      if (typeof deps.waitUntil === 'function') deps.waitUntil(promise);
    },
  };

  try {
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
    if ((request.method === 'GET' || request.method === 'HEAD') && GLAMA_CLAIM_PATHS.has(url.pathname)) {
      // Glama ownership claim (public token). GLAMA_CLAIM_JSON overrides the built-in claim.
      let claim = DEFAULT_GLAMA_CLAIM;
      const rawClaim = String(env.GLAMA_CLAIM_JSON || '').trim();
      if (rawClaim) {
        try { claim = JSON.parse(rawClaim); } catch { claim = null; }
      }
      const found = claim !== null && typeof claim === 'object';
      const payload = found ? claim : { error: { type: 'not_found', code: 'glama_claim_not_configured', message: 'No Glama claim is published.' } };
      return new Response(request.method === 'HEAD' ? null : JSON.stringify(payload, null, 2), {
        status: found ? 200 : 404,
        headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': found ? 'public, max-age=300' : 'no-store', ...CORS },
      });
    }

    if (request.method === 'GET' && (url.pathname === '/health' || url.pathname === '/healthz')) {
      return jsonResponse({ ok: true, service: 'zaptoll', version: VERSION, runtime: 'cloudflare-workers' }, 200, { 'x-request-id': requestId });
    }
    if (request.method === 'GET' && url.pathname === '/health/deep') {
      const h = await deepHealth(env, config, fetchImpl, VERSION);
      return jsonResponse(h, h.ok ? 200 : 503, { 'x-request-id': requestId });
    }
    if (request.method === 'GET' && url.pathname === '/v1/admin/metrics') {
      const header = request.headers.get('authorization') || '';
      const token = header.toLowerCase().startsWith('bearer ') ? header.slice(7).trim() : '';
      if (!config.metricsTokenSha256 || !token || (await sha256Hex(token)) !== config.metricsTokenSha256) {
        throw new HttpError(401, 'unauthorized', 'Metrics need the admin metrics token.');
      }
      const days = Math.min(90, Math.max(1, Number.parseInt(url.searchParams.get('days') || '7', 10) || 7));
      return jsonResponse(await usageMetrics(env.DB, { days }), 200, { 'x-request-id': requestId });
    }
    if ((request.method === 'GET' || request.method === 'HEAD') && url.pathname === X402_PATH) {
      return await handleX402(request, url, { config, env, fetchImpl, requestId });
    }
    if (request.method === 'GET' && url.pathname === TRACK_RECORD_JSON) {
      const record = await cachedVerdictTrackRecord(env.DB);
      return jsonResponse(record, record.available ? 200 : 503, { 'cache-control': 'public, max-age=300', 'x-request-id': requestId });
    }
    if ((request.method === 'GET' || request.method === 'HEAD') && url.pathname === TRACK_RECORD_PATH) {
      const record = await cachedVerdictTrackRecord(env.DB);
      const page = renderTrackRecordPage(record);
      return new Response(request.method === 'HEAD' ? null : page.body, {
        status: 200,
        headers: { 'content-type': page.contentType, 'cache-control': 'public, max-age=300', 'x-content-type-options': 'nosniff', ...CORS },
      });
    }
    if (request.method === 'GET' && url.pathname === '/v1/demo/status') {
      const ip = request.headers.get('cf-connecting-ip') || 'unknown';
      return jsonResponse(await demoStatus(env.DB, ip, env), 200);
    }
    if (request.method === 'GET' && url.pathname === '/v1/pricing') return jsonResponse(pricingDocument(config.starterCredits), 200);
    if (request.method === 'GET' && url.pathname === '/v1/config') return jsonResponse(publicConfig(config), 200);
    if (url.pathname === '/mcp' && (request.method === 'GET' || request.method === 'HEAD')) {
      return new Response(JSON.stringify({
        error: {
          code: 'method_not_allowed',
          message: 'MCP Streamable HTTP accepts POST. This server does not offer an SSE stream on GET.',
        },
      }), {
        status: 405,
        headers: {
          allow: 'POST',
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
          ...CORS,
        },
      });
    }
    if (request.method === 'POST' && url.pathname === '/mcp') return await handleMcp(request, ctx);
    if (request.method === 'GET' || request.method === 'HEAD') {
      const page = renderSite(url.pathname, { starterCredits: config.starterCredits });
      if (page) {
        const headers = {
          'content-type': page.contentType,
          'cache-control': page.cacheControl,
          'x-content-type-options': 'nosniff',
          ...CORS,
        };
        return new Response(request.method === 'HEAD' ? null : page.body, { status: 200, headers });
      }
    }
    if (request.method === 'GET' && STATIC.has(url.pathname)) return serveAsset(request, env, url);

    const raw = request.method === 'GET' || request.method === 'HEAD' ? '' : await request.text();
    let body = null;
    if (raw) {
      const type = request.headers.get('content-type') || '';
      if (!type.includes('json')) throw new HttpError(400, 'invalid_content_type', 'Send JSON with Content-Type: application/json.');
      try { body = JSON.parse(raw); } catch { throw new HttpError(400, 'invalid_json', 'Request body must be valid JSON.'); }
    }

    if (request.method === 'POST' && url.pathname === '/v1/keys') {
      const ip = request.headers.get('cf-connecting-ip') || 'unknown';
      const rate = hitLimit(`create:${ip}`, config.keyCreatePerHour, 3_600_000);
      if (!rate.ok) throw new HttpError(429, 'rate_limited', 'Too many keys from this address.', { retry_after: rate.retryAfter });
      const acceptance = readKeyAcceptance(body, { require: config.requireTermsAcceptance });
      if (acceptance.error) throw new HttpError(acceptance.error.status, acceptance.error.code, acceptance.error.message, termsInfo());
      const created = await billing.createKey({
        label: cleanLabel(body?.label),
        starterCredits: config.starterCredits,
        requestId,
        acceptanceMethod: acceptance.method,
      });
      return jsonResponse({
        object: 'api_key',
        ...created,
        balance_usd: creditsToUsd(created.balance_credits),
        credit_value_usd: CREDIT_VALUE_USD,
        starter_credits: config.starterCredits,
        warning: 'Store this key now. ZapToll cannot show it again.',
        terms: termsInfo(),
      }, 201, { 'x-request-id': requestId });
    }

    if (request.method === 'POST' && url.pathname === '/v1/billing/stripe/webhook') {
      return await stripeWebhook(raw, body, request, ctx);
    }
    if (request.method === 'POST' && url.pathname === '/v1/billing/usdc/webhook') {
      return await usdcWebhook(raw, body, request, ctx);
    }

    if (request.method === 'GET' && url.pathname === '/v1/billing/usdc') {
      const key = await requireKey(request, billing, config);
      if (!config.usdcSolanaAddress) {
        throw new HttpError(501, 'usdc_not_configured', 'Set USDC_SOLANA_DEPOSIT_ADDRESS to accept Solana USDC top-ups.');
      }
      const usdcAcceptance = optionalAcceptance(url.searchParams.get('terms_accepted'));
      if (usdcAcceptance.error) throw new HttpError(usdcAcceptance.error.status, usdcAcceptance.error.code, usdcAcceptance.error.message, termsInfo());
      await billing.recordTermsAcceptance({ subjectType: 'key', subjectId: key.id, method: usdcAcceptance.kind === 'explicit' ? 'usdc_instructions_explicit' : 'usdc_instructions', requestId });
      return jsonResponse({
        ...usdcTopupPayload({ depositAddress: config.usdcSolanaAddress, keyId: key.id }),
        terms: termsInfo(),
      }, 200, { 'x-request-id': requestId });
    }
    if (request.method === 'GET' && (url.pathname === '/v1/balance' || url.pathname === '/v1/wallet')) {
      const key = await requireKey(request, billing, config);
      const fresh = await billing.getKeyByHash(await sha256Hex(
        (request.headers.get('authorization') || '').replace(/^bearer\s+/i, '').trim() || request.headers.get('x-api-key'),
      ));
      return jsonResponse(walletPayload(fresh || key), 200, { 'x-request-id': requestId });
    }
    if (request.method === 'GET' && url.pathname === '/v1/usage') {
      const key = await requireKey(request, billing, config);
      let limit = 25;
      const requested = url.searchParams.get('limit');
      if (requested != null) {
        limit = Number(requested);
        if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
          throw new HttpError(400, 'invalid_limit', 'limit must be an integer from 1 to 100.');
        }
      }
      return jsonResponse({ object: 'list', data: await billing.listUsage(key.id, limit) }, 200, { 'x-request-id': requestId });
    }
    if (request.method === 'POST' && url.pathname === '/v1/billing/sandbox-topup') {
      const key = await requireKey(request, billing, config);
      if (!config.sandbox) {
        throw new HttpError(403, 'sandbox_disabled', 'Sandbox top-up is disabled in production. Use Stripe or USDC.');
      }
      const credits = usdToCredits(body?.amount_usd);
      if (credits > 100_000) throw new HttpError(400, 'invalid_amount', 'Sandbox top-ups are capped at $100 per call.');
      const sandboxAcceptance = optionalAcceptance(body?.terms_accepted);
      if (sandboxAcceptance.error) throw new HttpError(sandboxAcceptance.error.status, sandboxAcceptance.error.code, sandboxAcceptance.error.message, termsInfo());
      await billing.recordTermsAcceptance({ subjectType: 'key', subjectId: key.id, method: sandboxAcceptance.kind === 'explicit' ? 'sandbox_topup_explicit' : 'sandbox_topup', requestId });
      const granted = await billing.grant({
        keyId: key.id,
        provider: 'sandbox',
        externalId: newEdgeId('sandbox'),
        credits,
        amountUsdCents: Math.round(body.amount_usd * 100),
        endpoint: '/v1/billing/sandbox-topup',
        requestId,
      });
      return jsonResponse({
        object: 'topup',
        provider: 'sandbox',
        credits_added: granted.credits,
        amount_usd: creditsToUsd(granted.credits),
        balance_credits: granted.balance_credits,
        balance_usd: creditsToUsd(granted.balance_credits),
        payment_id: granted.payment_id,
        sandbox: true,
        terms: termsInfo(),
      }, 200, { 'x-request-id': requestId });
    }
    if (request.method === 'POST' && url.pathname === '/v1/billing/stripe/checkout') {
      const key = await requireKey(request, billing, config);
      if (!config.stripeSecretKey) {
        throw new HttpError(501, 'stripe_not_configured', 'Set STRIPE_SECRET_KEY to enable card checkout.');
      }
      const termsError = requireExplicitAcceptance(body?.terms_accepted);
      if (termsError) throw new HttpError(termsError.status, termsError.code, termsError.message, termsInfo());
      const credits = usdToCredits(body?.amount_usd);
      const cents = wholeCents(body.amount_usd);
      if (cents < 50 || cents > 50_000) throw new HttpError(400, 'invalid_amount', 'Card checkout must be between $0.50 and $500.');
      const origin = config.publicUrl || new URL(request.url).origin;
      const session = await createCheckoutSession({
        secretKey: config.stripeSecretKey,
        amountCents: cents,
        credits,
        keyId: key.id,
        successUrl: body?.success_url || `${origin}/?billing=success`,
        cancelUrl: body?.cancel_url || `${origin}/?billing=cancel`,
        fetchImpl,
      });
      await billing.recordTermsAcceptance({ subjectType: 'key', subjectId: key.id, method: 'stripe_checkout_explicit', requestId });
      return jsonResponse({ object: 'checkout', provider: 'stripe', id: session.id, url: session.url, credits, amount_usd: creditsToUsd(credits), terms: termsInfo() }, 200);
    }
    if (request.method === 'POST' && url.pathname === '/v1/web/read') {
      const key = await requireKey(request, billing, config);
      if (!body || typeof body.url !== 'string' || !body.url.trim()) throw new HttpError(400, 'invalid_url', 'url is required.');
      let maxChars = 20000;
      if (body.max_chars != null) {
        maxChars = body.max_chars;
        if (!Number.isInteger(maxChars) || maxChars < 500 || maxChars > 50_000) {
          throw new HttpError(400, 'invalid_max_chars', 'max_chars must be an integer from 500 to 50000.');
        }
      }
      await validateEdgeUrl(body.url, { resolveImpl });
      const result = await metered({
        key, billing, requestId, idempotencyKey: readIdempotency(request),
      }, {
        credits: PRICES.webRead.credits,
        endpoint: PRICES.webRead.path,
        method: 'POST',
        hash: await fingerprintHash({ url: body.url, max_chars: maxChars }),
      }, () => readPublicPageEdge(body.url, { fetchImpl, resolveImpl, maxChars, userAgent: 'ZapTollBot/1.0' }));
      return jsonResponse(result.body, result.status, { 'x-request-id': requestId, ...result.headers });
    }
    if (request.method === 'GET' && url.pathname === '/v1/market/pulse') {
      const key = await requireKey(request, billing, config);
      let assets = parseAssets(url.searchParams.get('assets') || url.searchParams.get('symbols') || '');
      const ticker = (url.searchParams.get('ticker') || '').trim().toUpperCase();
      if (ticker && !/^[A-Z][A-Z0-9.\-]{0,7}$/.test(ticker)) throw new HttpError(400, 'invalid_query', 'ticker must look like a stock symbol.');
      if (!assets.length && !ticker) assets = ['BTC', 'ETH', 'SOL'];
      const result = await metered({
        key, billing, requestId, idempotencyKey: readIdempotency(request),
      }, {
        credits: PRICES.market.credits,
        endpoint: PRICES.market.path,
        method: 'GET',
        hash: await fingerprintHash({ assets, ticker }),
      }, () => runMarket({ ...ctx, deps: { fetchImpl } }, assets, ticker));
      return jsonResponse(result.body, result.status, { 'x-request-id': requestId, ...result.headers });
    }
    if (request.method === 'GET' && url.pathname === '/v1/web/search') {
      const key = await requireKey(request, billing, config);
      const search = parseSearchArgs({ query: url.searchParams.get('q') || url.searchParams.get('query'), count: url.searchParams.get('count') });
      const result = await metered({
        key, billing, requestId, idempotencyKey: readIdempotency(request),
      }, {
        credits: PRICES.webSearch.credits,
        endpoint: PRICES.webSearch.path,
        method: 'GET',
        hash: await fingerprintHash(search),
      }, () => webSearch(search, fetchImpl, config));
      return jsonResponse(result.body, result.status, { 'x-request-id': requestId, ...result.headers });
    }
    if (request.method === 'POST' && url.pathname === '/v1/demo') {
      // Free homepage demo. No key, no ledger. Limits live in D1 (see src/demo.js).
      const ip = request.headers.get('cf-connecting-ip') || 'unknown';
      const burst = hitLimit(`demo:${ip}`, 20, 60_000);
      if (!burst.ok) throw new HttpError(429, 'rate_limited', 'Too many requests. Slow down and retry.', { retry_after: burst.retryAfter });
      const parsed = parseDemoRequest(body || {});
      const release = await claimDemoTry(env.DB, ip, parsed.tool, env);
      let output;
      try {
        output = await runDemoTool(parsed, { fetchImpl, config, runMarket: (assets) => runMarket({ ...ctx, deps: { fetchImpl } }, assets, '') });
      } catch (err) {
        await release();
        throw err;
      }
      const { charge_free: _free, ...result } = output;
      const status = await demoStatus(env.DB, ip, env);
      const limits = demoLimits(env);
      return jsonResponse({
        demo: true,
        tool: parsed.tool,
        result,
        remaining: status.remaining,
        limit_per_visitor: limits.ip,
        resets_at: status.resets_at,
        get_a_key: { url: `${config.publicUrl || new URL(request.url).origin}/#connect`, message: 'Free key: $5 of credits, no card.' },
      }, 200, { 'x-request-id': requestId });
    }
    if (request.method === 'POST' && url.pathname === '/v1/web/screenshot') {
      const key = await requireKey(request, billing, config);
      const opts = parseScreenshotArgs(body || {});
      await validateEdgeUrl(opts.url, { resolveImpl });
      const result = await metered({
        key, billing, requestId, idempotencyKey: readIdempotency(request),
      }, {
        credits: PRICES.pageScreenshot.credits,
        endpoint: PRICES.pageScreenshot.path,
        method: 'POST',
        hash: await fingerprintHash(opts),
      }, () => capturePageScreenshot(opts, env, ctx.deps));
      return jsonResponse(result.body, result.status, { 'x-request-id': requestId, ...result.headers });
    }
    if (request.method === 'POST' && url.pathname === '/v1/pdf/extract') {
      const key = await requireKey(request, billing, config);
      const opts = parsePdfArgs(body || {});
      await validateEdgeUrl(opts.url, { resolveImpl });
      const result = await metered({
        key, billing, requestId, idempotencyKey: readIdempotency(request),
      }, {
        credits: PRICES.pdfExtract.credits,
        endpoint: PRICES.pdfExtract.path,
        method: 'POST',
        hash: await fingerprintHash(opts),
      }, () => extractPdfText(opts, env, ctx.deps));
      return jsonResponse(result.body, result.status, { 'x-request-id': requestId, ...result.headers });
    }
    const partnerTool = request.method === 'POST' ? PARTNER_BY_PATH.get(url.pathname) : null;
    if (partnerTool) {
      if (!readApiKey(request)) throw new HttpError(401, 'unauthorized', MISSING_KEY);
      const input = parsePartnerInput(partnerTool, body || {});
      partnerPreflight(config.partner, url.hostname, partnerTool);
      const result = await meterPartner(request, ctx, partnerTool, input, ({ keyId }) => openPartnerCall({
        customerKeyId: keyId,
        tool: partnerTool,
        input,
        partner: config.partner,
        fetchImpl,
        receiptId: newEdgeId('rcpt'),
        idempotencyKey: readIdempotency(request),
      }));
      if (result.streamed) return result.streamed;
      return jsonResponse(result.body, result.status, { 'x-request-id': requestId, ...result.headers });
    }
    if (request.method === 'GET' && url.pathname === '/v1/property/lookup') {
      const key = await requireKey(request, billing, config);
      const query = parsePropertyArgs({ address: url.searchParams.get('address') || url.searchParams.get('q') });
      const result = await metered({
        key, billing, requestId, idempotencyKey: readIdempotency(request),
      }, {
        credits: PRICES.propertyLookup.credits,
        endpoint: PRICES.propertyLookup.path,
        method: 'GET',
        hash: await fingerprintHash(query),
      }, () => propertyLookup(query, fetchImpl, config));
      return jsonResponse(result.body, result.status, { 'x-request-id': requestId, ...result.headers });
    }
    const dataTool = request.method === 'GET' ? DATA_TOOLS.find((t) => PRICES[t.priceKey].path === url.pathname) : null;
    if (dataTool) {
      const key = await requireKey(request, billing, config);
      const args = Object.fromEntries(url.searchParams.entries());
      const query = dataTool.parse(args);
      const price = PRICES[dataTool.priceKey];
      const result = await metered({
        key, billing, requestId, idempotencyKey: readIdempotency(request),
      }, {
        credits: price.credits,
        endpoint: price.path,
        method: 'GET',
        hash: await fingerprintHash({ tool: dataTool.name, ...query }),
      }, () => dataTool.run(query, { fetchImpl, resolveImpl, config, providers, retryDelayMs: deps.retryDelayMs, db: env.DB, payer: key.id }));
      return jsonResponse(result.body, result.status, { 'x-request-id': requestId, ...result.headers });
    }
    if (request.method === 'GET' && url.pathname === '/v1/stocks/quote') {
      const key = await requireKey(request, billing, config);
      const tickers = parseTickers(url.searchParams.get('tickers') || url.searchParams.get('ticker') || '');
      const result = await metered({
        key, billing, requestId, idempotencyKey: readIdempotency(request),
      }, {
        credits: PRICES.stockQuote.credits,
        endpoint: PRICES.stockQuote.path,
        method: 'GET',
        hash: await fingerprintHash({ tickers }),
      }, () => stockQuotes(tickers, fetchImpl, config));
      return jsonResponse(result.body, result.status, { 'x-request-id': requestId, ...result.headers });
    }
    if (request.method === 'GET' && url.pathname === '/v1/records/entity') {
      const key = await requireKey(request, billing, config);
      const query = {
        q: (url.searchParams.get('q') || '').trim(),
        cik: (url.searchParams.get('cik') || '').trim(),
        ticker: (url.searchParams.get('ticker') || '').trim(),
      };
      const providerName = (url.searchParams.get('provider') || 'sec_edgar').trim();
      assertEntityQuery(query);
      if (providerName === 'county_parcel') {
        throw new HttpError(501, 'provider_not_configured', 'County parcel records are not configured. Set PARCEL_PROVIDER_URL on the Node server, or add an adapter.');
      }
      if (providerName !== 'sec_edgar') throw new HttpError(400, 'unknown_provider', 'Unknown records provider.');
      const result = await metered({
        key, billing, requestId, idempotencyKey: readIdempotency(request),
      }, {
        credits: PRICES.records.credits,
        endpoint: PRICES.records.path,
        method: 'GET',
        hash: await fingerprintHash({ ...query, provider: providerName }),
      }, async () => {
        const found = await providers.sec_edgar.lookup(query);
        return { provider: providerName, query, ...found };
      });
      return jsonResponse(result.body, result.status, { 'x-request-id': requestId, ...result.headers });
    }

    return jsonResponse({ error: { type: 'invalid_request', code: 'not_found', message: 'No such endpoint.', request_id: requestId } }, 404);
  } catch (err) {
    if (!(err instanceof HttpError)) console.error(err);
    return errorResponse(err, requestId);
  }
}

async function stripeWebhook(raw, event, request, ctx) {
  if (!ctx.config.stripeWebhookSecret) {
    throw new HttpError(501, 'stripe_not_configured', 'Set STRIPE_WEBHOOK_SECRET to verify Stripe webhooks.');
  }
  const ok = await verifyTimestampedHmacWeb(raw, request.headers.get('stripe-signature'), ctx.config.stripeWebhookSecret);
  if (!ok) throw new HttpError(400, 'invalid_signature', 'Stripe signature verification failed.');
  const interesting = event?.type === 'checkout.session.completed' || event?.type === 'checkout.session.async_payment_succeeded';
  if (!interesting) return jsonResponse({ received: true, ignored: true }, 200);
  const session = event.data?.object || {};
  if (event.type === 'checkout.session.completed' && session.payment_status && session.payment_status !== 'paid') {
    return jsonResponse({ received: true, ignored: true, reason: 'unpaid' }, 200);
  }
  if (!event.id || typeof event.id !== 'string') throw new HttpError(400, 'invalid_event', 'Stripe event id is required.');
  const keyId = session.metadata?.key_id || session.client_reference_id;
  let credits = Number(session.metadata?.credits);
  if (Number.isInteger(session.amount_total) && session.amount_total > 0) credits = session.amount_total * 10;
  if (!keyId || !Number.isInteger(credits) || credits < 1) return jsonResponse({ received: true, ignored: true, reason: 'missing_metadata' }, 200);
  const granted = await ctx.billing.grant({
    keyId,
    provider: 'stripe',
    externalId: event.id,
    credits,
    amountUsdCents: Number.isInteger(session.amount_total) ? session.amount_total : Math.round(credits / 10),
    endpoint: '/v1/billing/stripe/webhook',
    requestId: ctx.requestId,
  });
  if (granted.unknownKey) return jsonResponse({ received: true, ignored: true, reason: 'unknown_key' }, 200);
  return jsonResponse({ received: true, duplicate: Boolean(granted.duplicate), credits: granted.credits, balance_credits: granted.balance_credits }, 200);
}

async function usdcWebhook(raw, event, request, ctx) {
  if (!ctx.config.usdcWebhookSecret) {
    throw new HttpError(501, 'usdc_not_configured', 'Set USDC_WEBHOOK_SECRET to verify USDC deposit webhooks.');
  }
  const ok = await verifyTimestampedHmacWeb(raw, request.headers.get('x-zaptoll-signature'), ctx.config.usdcWebhookSecret);
  if (!ok) throw new HttpError(400, 'invalid_signature', 'USDC webhook signature verification failed.');
  const chain = String(event?.chain || '').toLowerCase();
  const asset = String(event?.asset || '').toUpperCase();
  if (!event?.id) throw new HttpError(400, 'invalid_event', 'id is required.');
  if (chain !== 'solana' && chain !== 'base') throw new HttpError(400, 'invalid_event', 'chain must be solana or base.');
  if (asset !== 'USDC') throw new HttpError(400, 'invalid_event', 'asset must be USDC.');
  if (!event.tx_hash || !event.key_id) throw new HttpError(400, 'invalid_event', 'tx_hash and key_id are required.');
  const amount = typeof event.amount_usd === 'string' ? Number(event.amount_usd) : event.amount_usd;
  const credits = usdToCredits(amount);
  const granted = await ctx.billing.grant({
    keyId: event.key_id,
    provider: 'usdc',
    externalId: `${chain}:${event.tx_hash}`,
    credits,
    amountUsdCents: Math.round(amount * 100),
    endpoint: '/v1/billing/usdc/webhook',
    requestId: ctx.requestId,
  });
  if (granted.unknownKey) return jsonResponse({ received: true, ignored: true, reason: 'unknown_key' }, 200);
  return jsonResponse({
    received: true,
    duplicate: Boolean(granted.duplicate),
    chain,
    credits: granted.credits,
    balance_credits: granted.balance_credits,
  }, 200);
}

export async function handleScheduled(_event, env = {}, deps = {}) {
  const address = String(env.USDC_SOLANA_DEPOSIT_ADDRESS || '').trim();
  if (!address) return { skipped: true, scanned: 0, credited: 0, duplicates: 0, ignored: 0 };
  if (!env.DB?.prepare) {
    console.log(JSON.stringify({ event: 'usdc_solana_watcher_error', message: 'D1 binding DB is missing' }));
    return { skipped: false, error: true, scanned: 0, credited: 0, duplicates: 0, ignored: 0 };
  }
  const billing = createEdgeBilling(env.DB);
  try {
    return await pollSolanaUsdcDeposits({
      db: env.DB,
      grant: (input) => billing.grant(input),
      depositAddress: address,
      rpcUrl: env.SOLANA_RPC_URL || DEFAULT_SOLANA_RPC_URL,
      fetchImpl: deps.fetchImpl || globalThis.fetch.bind(globalThis),
      requestId: newEdgeId('cron'),
    });
  } catch (err) {
    console.log(JSON.stringify({
      event: 'usdc_solana_watcher_error',
      message: err instanceof Error ? err.message : 'watcher failed',
    }));
    return { skipped: false, error: true, scanned: 0, credited: 0, duplicates: 0, ignored: 0 };
  }
}

export default {
  async fetch(request, env, ctx) {
    return handleRequest(request, env, {
      waitUntil: ctx?.waitUntil ? (promise) => ctx.waitUntil(promise) : undefined,
    });
  },
  async scheduled(event, env, ctx) {
    const work = handleScheduled(event, env, { fetchImpl: ctx?.fetchImpl });
    if (ctx?.waitUntil) ctx.waitUntil(work);
    // Separate from the USDC watcher: keeps SEC's company list cached in D1. Never throws.
    const sec = refreshSecTickersIfStale({
      db: env.DB,
      fetchImpl: globalThis.fetch.bind(globalThis),
      userAgent: env.SEC_USER_AGENT || 'ZapToll admin@zaptoll.com',
    }).then((result) => {
      if (result.refreshed !== undefined) console.log(JSON.stringify({ event: 'sec_tickers_refresh', ...result }));
    }).catch(() => {});
    if (ctx?.waitUntil) ctx.waitUntil(sec);
    // token_verdict track record: 24-hour and 7-day outcome checks. Never throws.
    const outcomes = checkVerdictOutcomes(env.DB, globalThis.fetch.bind(globalThis)).then((result) => {
      if (Object.values(result || {}).some((v) => v && v !== 0)) console.log(JSON.stringify({ event: 'verdict_outcomes', ...result }));
    }).catch((err) => console.log(JSON.stringify({ event: 'verdict_outcomes_error', message: err instanceof Error ? err.message.slice(0, 200) : 'failed' })));
    if (ctx?.waitUntil) ctx.waitUntil(outcomes);
    await work;
  },
};
