import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBilling } from './billing.js';
import { loadConfig } from './config.js';
import { openDatabase } from './db.js';
import { assertEntityQuery } from './edgar.js';
import { errorType, HttpError } from './errors.js';
import { hashKey, newId } from './ids.js';
import { cryptoPulse } from './market.js';
import { parseSearchArgs, webSearch } from './search.js';
import { parseTickers, stockQuotes } from './quotes.js';
import { CREDIT_VALUE_USD, creditsToUsd, PRICES, pricingDocument, usdToCredits, wholeCents } from './prices.js';
import { PARTNER_BY_PATH, parsePartnerInput, partnerPreflight, runPartnerTool } from './partner-tools.js';
import { renderSite } from './site.js';
import { createProviders, providerStatus } from './providers.js';
import { createRateLimiter } from './ratelimit.js';
import { readPublicPage } from './reader.js';
import { verifyTimestampedHmac } from './signatures.js';
import { defaultResolve, pinnedFetch, validatePublicUrl } from './ssrf.js';
import { usdcTopupPayload } from './solana-usdc.js';
import { createCheckoutSession } from './stripe.js';

function providerConfigFromProcessEnv() {
  const e = process.env;
  return {
    tavilyKey: e.TAVILY_API_KEY || '',
    serperKey: e.SERPER_API_KEY || '',
    braveKey: e.BRAVE_API_KEY || '',
    searchProviders: e.SEARCH_PROVIDERS || '',
    finnhubKey: e.FINNHUB_API_KEY || '',
    stockProviders: e.STOCK_PROVIDERS || '',
  };
}

const publicDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const STATIC = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/styles.css': ['styles.css', 'text/css; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/favicon.svg': ['favicon.svg', 'image/svg+xml'],
  '/favicon.ico': ['favicon.svg', 'image/svg+xml'],
};

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'Authorization, Content-Type, Idempotency-Key, X-API-Key, Stripe-Signature, X-Zaptoll-Signature',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-expose-headers': 'X-Credits-Charged, X-Credits-Balance, X-Request-Id, X-RateLimit-Limit, X-RateLimit-Remaining, X-Idempotent-Replay, Retry-After',
};

function clientIp(req, trustProxy) {
  if (trustProxy) {
    const forwarded = req.headers['x-forwarded-for'];
    if (typeof forwarded === 'string' && forwarded.trim()) return forwarded.split(',')[0].trim();
  }
  return req.socket?.remoteAddress || 'unknown';
}

function cleanLabel(input) {
  if (input == null || input === '') return 'default';
  if (typeof input !== 'string') throw new HttpError(400, 'invalid_label', 'label must be a string.');
  const label = input.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  if (!label || label.length > 60) throw new HttpError(400, 'invalid_label', 'label must be 1–60 characters.');
  return label;
}

function readIdempotency(req) {
  const value = req.headers['idempotency-key'];
  if (value == null || value === '') return null;
  if (typeof value !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(value)) {
    throw new HttpError(400, 'invalid_idempotency_key', 'Idempotency-Key must be 1–128 characters: letters, numbers, and . _ : -.');
  }
  return value;
}

function parseAssets(raw) {
  if (!raw) return [];
  const assets = raw.split(',').map((part) => part.trim().toUpperCase()).filter(Boolean);
  if (assets.length > 8) throw new HttpError(400, 'invalid_query', 'Ask for at most 8 assets.');
  for (const asset of assets) {
    if (!/^[A-Z0-9]{2,10}$/.test(asset)) {
      throw new HttpError(400, 'invalid_query', `Invalid asset symbol: ${asset}.`);
    }
  }
  return assets;
}

async function readRaw(req, maxBytes = 262144) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) throw new HttpError(413, 'payload_too_large', 'Request body is too large.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export function createApp(overrides = {}) {
  const base = loadConfig(overrides.env ?? process.env);
  const config = {
    ...base,
    dbPath: overrides.dbPath ?? base.dbPath,
    starterCredits: overrides.starterCredits ?? base.starterCredits,
    sandboxTopup: overrides.sandboxTopup ?? base.sandboxTopup,
    testMode: overrides.testMode ?? base.testMode,
    rateLimitPerMin: overrides.rateLimitPerMin ?? base.rateLimitPerMin,
    keyCreatePerHour: overrides.keyCreatePerHour ?? base.keyCreatePerHour,
    trustProxy: overrides.trustProxy ?? base.trustProxy,
    stripeSecretKey: overrides.stripeSecretKey ?? base.stripeSecretKey,
    stripeWebhookSecret: overrides.stripeWebhookSecret ?? base.stripeWebhookSecret,
    stripeSuccessUrl: overrides.stripeSuccessUrl ?? base.stripeSuccessUrl,
    stripeCancelUrl: overrides.stripeCancelUrl ?? base.stripeCancelUrl,
    usdcWebhookSecret: overrides.usdcWebhookSecret ?? base.usdcWebhookSecret,
    usdcSolanaAddress: overrides.usdcSolanaAddress ?? base.usdcSolanaAddress,
    usdcBaseAddress: overrides.usdcBaseAddress ?? base.usdcBaseAddress,
    secUserAgent: overrides.secUserAgent ?? base.secUserAgent,
    parcelBaseUrl: overrides.parcelBaseUrl ?? base.parcelBaseUrl,
    parcelApiKey: overrides.parcelApiKey ?? base.parcelApiKey,
    publicUrl: overrides.publicUrl ?? base.publicUrl,
  };
  if (!Number.isInteger(config.starterCredits) || config.starterCredits < 0 || config.starterCredits > 1_000_000) {
    throw new Error('starter credits out of range');
  }

  const db = openDatabase(config.dbPath);
  const billing = createBilling(db);
  const limiter = createRateLimiter();
  const upstreamFetch = overrides.upstreamFetch ?? ((...args) => globalThis.fetch(...args));
  const pageFetch = overrides.pageFetch ?? pinnedFetch;
  const resolveImpl = overrides.resolveImpl ?? defaultResolve;
  const providers = createProviders({
    fetchImpl: upstreamFetch,
    userAgent: config.secUserAgent,
    parcelBaseUrl: config.parcelBaseUrl,
    parcelApiKey: config.parcelApiKey,
  });

  function originOf(req) {
    if (config.publicUrl) return config.publicUrl;
    const proto = config.trustProxy && req.headers['x-forwarded-proto']
      ? String(req.headers['x-forwarded-proto']).split(',')[0].trim()
      : 'http';
    return `${proto}://${req.headers.host || `localhost:${config.port}`}`;
  }

  function hitLimit(bucket, limit, windowMs) {
    const rate = limiter(bucket, limit, windowMs);
    if (!rate.ok) {
      throw new HttpError(429, 'rate_limited', 'Too many requests. Slow down and retry.', {
        retry_after: rate.retryAfter,
      });
    }
    return rate;
  }

  async function handle(req, res) {
    const started = Date.now();
    const requestId = newId('req');
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathName = url.pathname;
    let rate = null;
    let sent = false;

    function send(status, body, extraHeaders = {}) {
      if (sent) return;
      sent = true;
      const payload = JSON.stringify(body);
      const headers = {
        'content-type': 'application/json; charset=utf-8',
        'content-length': Buffer.byteLength(payload),
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
        'referrer-policy': 'no-referrer',
        'x-request-id': requestId,
        ...CORS,
        ...extraHeaders,
      };
      if (rate) {
        headers['x-ratelimit-limit'] = String(rate.limit);
        headers['x-ratelimit-remaining'] = String(rate.remaining);
      }
      res.writeHead(status, headers);
      res.end(payload);
    }

    function sendError(err) {
      const status = err instanceof HttpError ? err.status : 500;
      if (!(err instanceof HttpError)) console.error(err);
      const extra = err instanceof HttpError ? { ...err.extra } : {};
      if (status === 429 && extra.retry_after) {
        send(status, {
          error: {
            type: errorType(status),
            code: err.code,
            message: err.message,
            request_id: requestId,
            ...extra,
          },
        }, { 'retry-after': String(extra.retry_after) });
        return;
      }
      send(status, {
        error: {
          type: errorType(status),
          code: err instanceof HttpError ? err.code : 'internal',
          message: err instanceof HttpError ? err.message : 'Internal error.',
          request_id: requestId,
          ...extra,
        },
      });
    }

    function requireKey() {
      const header = req.headers.authorization || '';
      const headerKey = req.headers['x-api-key'];
      let raw = null;
      if (typeof header === 'string' && header.toLowerCase().startsWith('bearer ')) raw = header.slice(7).trim();
      else if (typeof headerKey === 'string' && headerKey.trim()) raw = headerKey.trim();
      if (!raw) throw new HttpError(401, 'unauthorized', 'Missing API key. Get a free one (5,000 credits = $5, no card) with POST https://zaptoll.com/v1/keys, then send it as Authorization: Bearer <key>.');
      const key = billing.getKeyByHash(hashKey(raw));
      if (!key) throw new HttpError(401, 'unauthorized', 'Invalid API key.');
      rate = hitLimit(`key:${key.id}`, config.rateLimitPerMin, 60_000);
      return key;
    }

    try {
      if (req.method === 'OPTIONS') {
        sent = true;
        res.writeHead(204, CORS);
        res.end();
        return;
      }

      if (req.method === 'GET' || req.method === 'HEAD') {
        const page = renderSite(pathName, { starterCredits: config.starterCredits });
        if (page) {
          const payload = typeof page.body === 'string' ? Buffer.from(page.body) : Buffer.from(page.body);
          sent = true;
          res.writeHead(200, {
            'content-type': page.contentType,
            'content-length': payload.length,
            'cache-control': page.cacheControl,
            'x-content-type-options': 'nosniff',
            ...CORS,
          });
          if (req.method === 'HEAD') res.end();
          else res.end(payload);
          return;
        }
      }

      const staticFile = req.method === 'GET' ? STATIC[pathName] : null;
      if (staticFile) {
        const filePath = path.join(publicDir, staticFile[0]);
        const body = readFileSync(filePath);
        sent = true;
        res.writeHead(200, {
          'content-type': staticFile[1],
          'content-length': body.length,
          'cache-control': 'no-cache',
          'x-content-type-options': 'nosniff',
          ...CORS,
        });
        res.end(body);
        return;
      }

      if (req.method === 'GET' && pathName === '/healthz') {
        send(200, { ok: true, service: 'zaptoll', version: config.version });
        return;
      }
      if (req.method === 'GET' && pathName === '/v1/pricing') {
        send(200, pricingDocument(config.starterCredits));
        return;
      }
      if (req.method === 'GET' && pathName === '/v1/config') {
        send(200, publicConfig());
        return;
      }
      const raw = await readRaw(req, pathName === '/v1/slipcheck' ? 12 * 1024 * 1024 : 262144);
      let json = null;
      if (raw.length) {
        const contentType = String(req.headers['content-type'] || '');
        if (!contentType.includes('json')) {
          throw new HttpError(400, 'invalid_content_type', 'Send JSON with Content-Type: application/json.');
        }
        try {
          json = JSON.parse(raw.toString('utf8'));
        } catch {
          throw new HttpError(400, 'invalid_json', 'Request body must be valid JSON.');
        }
      }

      if (req.method === 'POST' && pathName === '/v1/keys') {
        rate = hitLimit(`create:${clientIp(req, config.trustProxy)}`, config.keyCreatePerHour, 3_600_000);
        const created = billing.createKey({
          label: cleanLabel(json?.label),
          starterCredits: config.starterCredits,
          requestId,
        });
        send(201, {
          object: 'api_key',
          ...created,
          balance_usd: creditsToUsd(created.balance_credits),
          credit_value_usd: CREDIT_VALUE_USD,
          starter_credits: config.starterCredits,
          warning: 'Store this key now. ZapToll cannot show it again.',
        });
        return;
      }

      if (req.method === 'POST' && pathName === '/v1/billing/stripe/webhook') {
        rate = hitLimit(`webhook:${clientIp(req, config.trustProxy)}`, 120, 60_000);
        await stripeWebhook(raw.toString('utf8'), json);
        return;
      }
      if (req.method === 'POST' && pathName === '/v1/billing/usdc/webhook') {
        rate = hitLimit(`webhook:${clientIp(req, config.trustProxy)}`, 120, 60_000);
        usdcWebhook(raw.toString('utf8'), json);
        return;
      }

      if (req.method === 'GET' && pathName === '/v1/wallet') {
        const key = requireKey();
        send(200, walletPayload(key));
        return;
      }
      if (req.method === 'GET' && pathName === '/v1/usage') {
        const key = requireKey();
        const requested = url.searchParams.get('limit');
        let limit = 25;
        if (requested != null) {
          limit = Number(requested);
          if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
            throw new HttpError(400, 'invalid_limit', 'limit must be an integer from 1 to 100.');
          }
        }
        send(200, { object: 'list', data: billing.listUsage(key.id, limit) });
        return;
      }
      if (req.method === 'GET' && pathName === '/v1/billing/usdc') {
        const key = requireKey();
        if (!config.usdcSolanaAddress) {
          throw new HttpError(501, 'usdc_not_configured', 'Set USDC_SOLANA_DEPOSIT_ADDRESS to accept Solana USDC top-ups.');
        }
        send(200, usdcTopupPayload({ depositAddress: config.usdcSolanaAddress, keyId: key.id }));
        return;
      }
      if (req.method === 'GET' && pathName === '/v1/billing') {
        const key = requireKey();
        send(200, { ...publicConfig(), balance_credits: key.balance_credits, balance_usd: creditsToUsd(key.balance_credits) });
        return;
      }
      if (req.method === 'POST' && pathName === '/v1/billing/sandbox-topup') {
        const key = requireKey();
        if (!config.sandboxTopup) {
          throw new HttpError(403, 'sandbox_disabled', 'Sandbox top-up is disabled. Set ZAPTOLL_SANDBOX_TOPUP=1 for local demos, or use Stripe / USDC.');
        }
        const credits = usdToCredits(json?.amount_usd);
        if (credits > 100_000) throw new HttpError(400, 'invalid_amount', 'Sandbox top-ups are capped at $100 per call.');
        const granted = billing.grant({
          keyId: key.id,
          provider: 'sandbox',
          externalId: newId('sandbox'),
          credits,
          amountUsdCents: Math.round(json.amount_usd * 100),
          endpoint: '/v1/billing/sandbox-topup',
          requestId,
        });
        send(200, {
          object: 'topup',
          provider: 'sandbox',
          credits_added: granted.credits,
          amount_usd: creditsToUsd(granted.credits),
          balance_credits: granted.balance_credits,
          balance_usd: creditsToUsd(granted.balance_credits),
          payment_id: granted.payment_id,
          sandbox: true,
        });
        return;
      }
      if (req.method === 'POST' && pathName === '/v1/billing/stripe/checkout') {
        const key = requireKey();
        if (!config.stripeSecretKey) {
          throw new HttpError(501, 'stripe_not_configured', 'Set STRIPE_SECRET_KEY to enable card checkout. Sandbox top-up is available for local testing.');
        }
        const credits = usdToCredits(json?.amount_usd);
        const cents = wholeCents(json.amount_usd);
        if (cents < 50) throw new HttpError(400, 'invalid_amount', 'Card checkout minimum is $0.50.');
        if (cents > 50_000) throw new HttpError(400, 'invalid_amount', 'Card checkout maximum is $500.');
        const origin = originOf(req);
        const session = await createCheckoutSession({
          secretKey: config.stripeSecretKey,
          amountCents: cents,
          credits,
          keyId: key.id,
          successUrl: json?.success_url || config.stripeSuccessUrl || `${origin}/?billing=success`,
          cancelUrl: json?.cancel_url || config.stripeCancelUrl || `${origin}/?billing=cancel`,
          fetchImpl: upstreamFetch,
        });
        send(200, { object: 'checkout', provider: 'stripe', id: session.id, url: session.url, credits, amount_usd: creditsToUsd(credits) });
        return;
      }
      if (req.method === 'POST' && pathName === '/v1/web/read') {
        const key = requireKey();
        if (!json || typeof json.url !== 'string' || !json.url.trim()) {
          throw new HttpError(400, 'invalid_url', 'url is required.');
        }
        let maxChars = 20000;
        if (json.max_chars != null) {
          maxChars = json.max_chars;
          if (!Number.isInteger(maxChars) || maxChars < 500 || maxChars > 50_000) {
            throw new HttpError(400, 'invalid_max_chars', 'max_chars must be an integer from 500 to 50000.');
          }
        }
        await validatePublicUrl(json.url, { resolveImpl });
        const result = await billing.run({
          key,
          requestId,
          idempotencyKey: readIdempotency(req),
          spec: {
            credits: PRICES.webRead.credits,
            endpoint: PRICES.webRead.path,
            method: 'POST',
            fingerprint: { url: json.url, max_chars: maxChars },
          },
          exec: () => readPublicPage(json.url, { resolveImpl, pageFetch, maxChars, userAgent: 'ZapTollBot/1.0' }),
        });
        send(result.status, result.body, result.headers);
        return;
      }
      if (req.method === 'GET' && pathName === '/v1/market/pulse') {
        const key = requireKey();
        let assets = parseAssets(url.searchParams.get('assets') || url.searchParams.get('symbols') || '');
        const ticker = (url.searchParams.get('ticker') || '').trim().toUpperCase();
        if (ticker && !/^[A-Z][A-Z0-9.\-]{0,7}$/.test(ticker)) {
          throw new HttpError(400, 'invalid_query', 'ticker must look like a stock symbol.');
        }
        if (!assets.length && !ticker) assets = ['BTC', 'ETH', 'SOL'];
        const result = await billing.run({
          key,
          requestId,
          idempotencyKey: readIdempotency(req),
          spec: {
            credits: PRICES.market.credits,
            endpoint: PRICES.market.path,
            method: 'GET',
            fingerprint: { assets, ticker },
          },
          exec: () => runMarket(assets, ticker),
        });
        send(result.status, result.body, result.headers);
        return;
      }
      if (req.method === 'GET' && pathName === '/v1/web/search') {
        const key = requireKey();
        const search = parseSearchArgs({ query: url.searchParams.get('q') || url.searchParams.get('query'), count: url.searchParams.get('count') });
        const result = await billing.run({
          key,
          requestId,
          idempotencyKey: readIdempotency(req),
          spec: { credits: PRICES.webSearch.credits, endpoint: PRICES.webSearch.path, method: 'GET', fingerprint: search },
          exec: async () => {
            const { charge_free: _free, ...out } = await webSearch(search, upstreamFetch, providerConfigFromProcessEnv());
            return out;
          },
        });
        send(result.status, result.body, result.headers);
        return;
      }
      if (req.method === 'GET' && pathName === '/v1/stocks/quote') {
        const key = requireKey();
        const tickers = parseTickers(url.searchParams.get('tickers') || url.searchParams.get('ticker') || '');
        const result = await billing.run({
          key,
          requestId,
          idempotencyKey: readIdempotency(req),
          spec: { credits: PRICES.stockQuote.credits, endpoint: PRICES.stockQuote.path, method: 'GET', fingerprint: { tickers } },
          exec: () => stockQuotes(tickers, upstreamFetch, providerConfigFromProcessEnv()),
        });
        send(result.status, result.body, result.headers);
        return;
      }
      if (req.method === 'GET' && pathName === '/v1/records/entity') {
        const key = requireKey();
        const query = {
          q: (url.searchParams.get('q') || '').trim(),
          cik: (url.searchParams.get('cik') || '').trim(),
          ticker: (url.searchParams.get('ticker') || '').trim(),
        };
        const providerName = (url.searchParams.get('provider') || 'sec_edgar').trim();
        assertEntityQuery(query);
        if (!providers[providerName]) throw new HttpError(400, 'unknown_provider', 'Unknown records provider.');
        if (providerName === 'county_parcel') {
          await providers.county_parcel.lookup(query);
        }
        const result = await billing.run({
          key,
          requestId,
          idempotencyKey: readIdempotency(req),
          spec: {
            credits: PRICES.records.credits,
            endpoint: PRICES.records.path,
            method: 'GET',
            fingerprint: { ...query, provider: providerName },
          },
          exec: async () => {
            const found = await providers[providerName].lookup(query);
            return { provider: providerName, query, ...found };
          },
        });
        send(result.status, result.body, result.headers);
        return;
      }
      const partnerTool = req.method === 'POST' ? PARTNER_BY_PATH.get(pathName) : null;
      if (partnerTool) {
        const key = requireKey();
        const input = parsePartnerInput(partnerTool, json || {});
        const price = PRICES[partnerTool.priceKey];
        const host = String(req.headers.host || '').split(':')[0];
        partnerPreflight(config.partner, host, partnerTool);
        const result = await billing.run({
          key,
          requestId,
          idempotencyKey: readIdempotency(req),
          spec: {
            credits: price.credits,
            endpoint: price.path,
            method: 'POST',
            fingerprint: { tool: partnerTool.name, ...input },
          },
          exec: () => runPartnerTool({
            tool: partnerTool,
            input,
            partner: config.partner,
            fetchImpl: upstreamFetch,
            receiptId: newId('rcpt'),
            idempotencyKey: readIdempotency(req),
          }),
        });
        send(result.status, result.body, result.headers);
        return;
      }

      if (req.method === 'POST' && pathName === '/v1/_test/ping') {
        if (!config.testMode) throw new HttpError(404, 'not_found', 'No such endpoint.');
        const key = requireKey();
        const credits = json?.credits == null ? 1 : json.credits;
        if (!Number.isInteger(credits) || credits < 1 || credits > 1000) {
          throw new HttpError(400, 'invalid_credits', 'credits must be an integer from 1 to 1000.');
        }
        const echo = json?.echo ?? null;
        const result = await billing.run({
          key,
          requestId,
          idempotencyKey: readIdempotency(req),
          spec: {
            credits,
            endpoint: '/v1/_test/ping',
            method: 'POST',
            fingerprint: { credits, echo },
          },
          exec: async () => ({ ok: true, echo }),
        });
        send(result.status, result.body, result.headers);
        return;
      }

      if (pathName.startsWith('/v1/') || pathName === '/v1') {
        throw new HttpError(404, 'not_found', 'No such endpoint.');
      }
      sent = true;
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8', ...CORS });
      res.end('Not found');
    } catch (err) {
      sendError(err);
    } finally {
      res.on('finish', () => {
        if (pathName.startsWith('/v1/') || pathName === '/healthz') {
          console.log(`${req.method} ${pathName} ${res.statusCode} ${Date.now() - started}ms ${requestId}`);
        }
      });
    }

    function publicConfig() {
      return {
        service: 'zaptoll',
        version: config.version,
        credit_value_usd: CREDIT_VALUE_USD,
        starter_credits: config.starterCredits,
        starter_usd: creditsToUsd(config.starterCredits),
        sandbox_topup: config.sandboxTopup,
        stripe_configured: Boolean(config.stripeSecretKey && config.stripeWebhookSecret),
        stripe_checkout_configured: Boolean(config.stripeSecretKey),
        usdc_configured: Boolean(config.usdcSolanaAddress || config.usdcWebhookSecret),
        usdc_solana_deposit_address: config.usdcSolanaAddress,
        usdc_base_deposit_address: config.usdcBaseAddress,
        entity_providers: providerStatus(providers, config.parcelBaseUrl),
        test_mode: config.testMode,
      };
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

    async function stripeWebhook(rawBody, event) {
      if (!config.stripeWebhookSecret) {
        throw new HttpError(501, 'stripe_not_configured', 'Set STRIPE_WEBHOOK_SECRET to verify Stripe webhooks.');
      }
      if (!verifyTimestampedHmac(rawBody, req.headers['stripe-signature'], config.stripeWebhookSecret)) {
        throw new HttpError(400, 'invalid_signature', 'Stripe signature verification failed.');
      }
      const interesting = event?.type === 'checkout.session.completed' || event?.type === 'checkout.session.async_payment_succeeded';
      if (!interesting) {
        send(200, { received: true, ignored: true });
        return;
      }
      const session = event.data?.object || {};
      if (event.type === 'checkout.session.completed' && session.payment_status && session.payment_status !== 'paid') {
        send(200, { received: true, ignored: true, reason: 'unpaid' });
        return;
      }
      const keyId = session.metadata?.key_id || session.client_reference_id;
      const amountTotal = session.amount_total;
      let credits = Number(session.metadata?.credits);
      if (Number.isInteger(amountTotal) && amountTotal > 0) credits = amountTotal * 10;
      if (!event.id || typeof event.id !== 'string') {
        throw new HttpError(400, 'invalid_event', 'Stripe event id is required.');
      }
      if (!keyId || !Number.isInteger(credits) || credits < 1) {
        send(200, { received: true, ignored: true, reason: 'missing_metadata' });
        return;
      }
      const granted = billing.grant({
        keyId,
        provider: 'stripe',
        externalId: event.id,
        credits,
        amountUsdCents: Number.isInteger(amountTotal) ? amountTotal : Math.round(credits / 10),
        endpoint: '/v1/billing/stripe/webhook',
        requestId,
      });
      if (granted.unknownKey) {
        console.warn(`stripe webhook for unknown key ${keyId}`);
        send(200, { received: true, ignored: true, reason: 'unknown_key' });
        return;
      }
      send(200, {
        received: true,
        duplicate: Boolean(granted.duplicate),
        credits: granted.credits,
        balance_credits: granted.balance_credits,
      });
    }

    function usdcWebhook(rawBody, event) {
      if (!config.usdcWebhookSecret) {
        throw new HttpError(501, 'usdc_not_configured', 'Set USDC_WEBHOOK_SECRET to verify USDC deposit webhooks.');
      }
      if (!verifyTimestampedHmac(rawBody, req.headers['x-zaptoll-signature'], config.usdcWebhookSecret)) {
        throw new HttpError(400, 'invalid_signature', 'USDC webhook signature verification failed.');
      }
      const chain = String(event?.chain || '').toLowerCase();
      const asset = String(event?.asset || '').toUpperCase();
      if (!event?.id || typeof event.id !== 'string') throw new HttpError(400, 'invalid_event', 'id is required.');
      if (chain !== 'solana' && chain !== 'base') throw new HttpError(400, 'invalid_event', 'chain must be solana or base.');
      if (asset !== 'USDC') throw new HttpError(400, 'invalid_event', 'asset must be USDC.');
      if (!event.tx_hash || typeof event.tx_hash !== 'string') throw new HttpError(400, 'invalid_event', 'tx_hash is required.');
      if (!event.key_id || typeof event.key_id !== 'string') throw new HttpError(400, 'invalid_event', 'key_id is required.');
      const amount = typeof event.amount_usd === 'string' ? Number(event.amount_usd) : event.amount_usd;
      const credits = usdToCredits(amount);
      const granted = billing.grant({
        keyId: event.key_id,
        provider: 'usdc',
        externalId: `${chain}:${event.tx_hash}`,
        credits,
        amountUsdCents: Math.round(amount * 100),
        endpoint: '/v1/billing/usdc/webhook',
        requestId,
      });
      if (granted.unknownKey) {
        console.warn(`usdc webhook for unknown key ${event.key_id}`);
        send(200, { received: true, ignored: true, reason: 'unknown_key' });
        return;
      }
      send(200, {
        received: true,
        duplicate: Boolean(granted.duplicate),
        chain,
        credits: granted.credits,
        balance_credits: granted.balance_credits,
        balance_usd: creditsToUsd(granted.balance_credits ?? 0),
      });
    }

    async function runMarket(assets, ticker) {
      const crypto = assets.length ? await cryptoPulse(assets, upstreamFetch) : { assets: [], warnings: [] };
      const warnings = [...crypto.warnings];
      let equity = null;
      if (ticker) {
        try {
          equity = await providers.sec_edgar.snapshot(ticker);
          if (!equity) warnings.push(`No SEC filer for ticker ${ticker}.`);
        } catch (err) {
          if (!crypto.assets.length) throw err;
          warnings.push(err instanceof Error ? err.message : 'Equity snapshot failed.');
        }
      }
      if (!crypto.assets.length && !equity) {
        throw new HttpError(502, 'upstream_error', warnings.join(' ') || 'Market data unavailable.', { refund: true });
      }
      return {
        crypto: crypto.assets,
        equity,
        warnings,
        as_of: new Date().toISOString(),
      };
    }
  }

  return {
    handle,
    config,
    db,
    billing,
    close() {
      db.close();
    },
  };
}
