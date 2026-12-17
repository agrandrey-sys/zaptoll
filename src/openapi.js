import { CREDIT_VALUE_USD, creditsToUsd, PRICES, pricingDocument } from './prices.js';
import { VERSION } from './version.js';
import { DATA_TOOLS } from './data-tools.js';
import { dataToolDefs } from './mcp-data-tools.js';

function dataToolPaths() {
  const defs = new Map(dataToolDefs({ priceLabel: (c) => c + ' credits', billed: {}, authNote: '', balanceNote: '' }).map((d) => [d.name, d]));
  const out = {};
  for (const tool of DATA_TOOLS) {
    const price = PRICES[tool.priceKey];
    const def = defs.get(tool.name);
    const required = new Set(def.inputSchema.required || []);
    out[price.path] = {
      get: {
        summary: def.title,
        description: price.credits + ' credits ($' + creditsToUsd(price.credits) + '). ' + price.summary + ' MCP tool: ' + tool.name + '.',
        security: [{ bearer: [] }],
        parameters: Object.entries(def.inputSchema.properties).map(([name, schema]) => ({ name, in: 'query', required: required.has(name), schema: { type: schema.type, examples: schema.examples }, description: schema.description })),
        responses: { '200': { description: 'Result, credits charged, and remaining balance' }, '400': { description: 'Invalid input (not charged)' }, '402': { description: 'Insufficient credits' }, '404': { description: 'No match or no coverage (not charged)' }, '502': { description: 'Upstream failed (refunded)' } },
      },
    };
  }
  return out;
}

export function buildOpenAPI(starterCredits) {
  const pricing = pricingDocument(starterCredits);
  return {
    openapi: '3.1.0',
    info: {
      title: 'ZapToll',
      version: VERSION,
      summary: 'Pay-per-call MCP and REST tools for AI agents.',
      description: 'One API key, one credit balance. 1 credit = $0.001. No monthly minimum. Data tools for finance and real estate agents: markets, insider trades, earnings dates, SEC financials and filings, economic data, FX, weather, flood and fire zones, property risk, insurance estimates, demographics, building permits, ZIP housing trends, and the web. MCP lives at POST /mcp.',
      contact: { name: 'ZapToll support', email: 'support@zaptoll.com', url: 'https://zaptoll.com/docs' },
      termsOfService: 'https://zaptoll.com/terms',
    },
    servers: [
      { url: 'https://zaptoll.com', description: 'Production' },
      { url: '/', description: 'This host' },
    ],
    components: {
      securitySchemes: {
        bearer: { type: 'http', scheme: 'bearer', description: 'API key issued by POST /v1/keys. Example: zt_live_…' },
      },
    },
    paths: {
      '/v1/keys': {
        post: {
          summary: 'Create an API key',
          description: `Returns the secret once and grants ${pricing.starter_grant.credits} starter credits ($${pricing.starter_grant.usd}).`,
          responses: { '201': { description: 'Key created' }, '429': { description: 'Rate limited' } },
        },
      },
      '/v1/wallet': {
        get: {
          summary: 'Read the credit balance',
          security: [{ bearer: [] }],
          responses: { '200': { description: 'Wallet' }, '401': { description: 'Unauthorized' } },
        },
      },
      '/v1/usage': {
        get: {
          summary: 'Usage ledger',
          security: [{ bearer: [] }],
          parameters: [{ name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100 } }],
          responses: { '200': { description: 'Ledger entries, newest first' } },
        },
      },
      '/v1/web/read': {
        post: {
          summary: 'Read a public web page',
          description: `${pricing.tools[0].credits} credits ($${pricing.tools[0].usd}). Rejects private and loopback URLs. Upstream failures are refunded.`,
          security: [{ bearer: [] }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  additionalProperties: false,
                  required: ['url'],
                  properties: {
                    url: { type: 'string', format: 'uri', minLength: 8, maxLength: 2048, description: 'Absolute http(s) URL.', examples: ['https://example.com/'] },
                    max_chars: { type: 'integer', minimum: 500, maximum: 50000, default: 20000, description: 'Markdown character cap.', examples: [8000] },
                  },
                },
              },
            },
          },
          responses: {
            '200': { description: 'Markdown document, credits charged, and remaining balance' },
            '400': { description: 'Invalid URL or SSRF block' },
            '402': { description: 'Insufficient credits' },
          },
        },
      },
      '/v1/market/pulse': {
        get: {
          summary: 'Crypto and equity pulse',
          description: `${pricing.tools[1].credits} credits ($${pricing.tools[1].usd}). Defaults to BTC, ETH, and SOL.`,
          security: [{ bearer: [] }],
          parameters: [
            { name: 'assets', in: 'query', schema: { type: 'string', maxLength: 100, examples: ['BTC,ETH,SOL'] }, description: 'Comma-separated symbols, at most 8. Defaults to BTC,ETH,SOL when assets and ticker are omitted.' },
            { name: 'ticker', in: 'query', schema: { type: 'string', minLength: 1, maxLength: 8, examples: ['AAPL'] }, description: 'Equity ticker for a thin SEC snapshot.' },
          ],
          responses: { '200': { description: 'Market pulse' }, '402': { description: 'Insufficient credits' } },
        },
      },
      '/v1/web/search': {
        get: {
          summary: 'Web search',
          description: `${pricing.tools[3].credits} credits ($${pricing.tools[3].usd}). Up to 10 results with title, URL, and snippet. Not charged when the search fails or finds nothing.`,
          security: [{ bearer: [] }],
          parameters: [
            { name: 'q', in: 'query', required: true, schema: { type: 'string', minLength: 2, maxLength: 400, examples: ['model context protocol servers'] }, description: 'Search query.' },
            { name: 'count', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 10, default: 5 }, description: 'Number of results, 1 to 10.' },
          ],
          responses: { '200': { description: 'Results, credits charged, and remaining balance' }, '400': { description: 'Invalid query' }, '402': { description: 'Insufficient credits' }, '404': { description: 'No results (not charged)' }, '503': { description: 'Provider rate limited (not charged)' } },
        },
      },
      '/v1/stocks/quote': {
        get: {
          summary: 'Delayed US stock quotes',
          description: `${pricing.tools[4].credits} credits ($${pricing.tools[4].usd}). One to five tickers. Quotes are delayed up to 15 minutes and cached for 30 seconds. Not investment advice.`,
          security: [{ bearer: [] }],
          parameters: [
            { name: 'tickers', in: 'query', required: true, schema: { type: 'string', maxLength: 60, examples: ['AAPL,MSFT'] }, description: 'Comma-separated US tickers, at most 5.' },
          ],
          responses: { '200': { description: 'Quotes, credits charged, and remaining balance' }, '400': { description: 'Invalid ticker list' }, '402': { description: 'Insufficient credits' }, '404': { description: 'No quote found (not charged)' }, '503': { description: 'Provider rate limited (not charged)' } },
        },
      },
      '/v1/web/screenshot': {
        post: {
          summary: 'Screenshot a public page',
          description: `${PRICES.pageScreenshot.credits} credits (${creditsToUsd(PRICES.pageScreenshot.credits)}). Renders the page in a real browser. Returns image_base64 (JPEG by default).`,
          security: [{ bearer: [] }],
          requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['url'], properties: { url: { type: 'string', format: 'uri' }, width: { type: 'integer', minimum: 320, maximum: 1920, default: 1280 }, height: { type: 'integer', minimum: 240, maximum: 1600, default: 800 }, full_page: { type: 'boolean', default: false }, format: { type: 'string', enum: ['jpeg', 'png'], default: 'jpeg' } } } } } },
          responses: { '200': { description: 'Screenshot, credits charged, and remaining balance' }, '400': { description: 'Invalid or blocked URL (not charged)' }, '402': { description: 'Insufficient credits' }, '502': { description: 'Page failed to load (refunded)' }, '503': { description: 'Browser busy or not configured (refunded)' } },
        },
      },
      '/v1/pdf/extract': {
        post: {
          summary: 'Extract text from a public PDF',
          description: `${PRICES.pdfExtract.credits} credits (${creditsToUsd(PRICES.pdfExtract.credits)}). PDFs up to 10 MB. Returns Markdown split by page, page count, and metadata.`,
          security: [{ bearer: [] }],
          requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['url'], properties: { url: { type: 'string', format: 'uri' }, max_chars: { type: 'integer', minimum: 1000, maximum: 200000, default: 50000 } } } } } },
          responses: { '200': { description: 'Text, credits charged, and remaining balance' }, '402': { description: 'Insufficient credits' }, '413': { description: 'Larger than 10 MB (refunded)' }, '415': { description: 'Not a PDF (refunded)' }, '422': { description: 'Unreadable PDF (refunded)' } },
        },
      },
      ...dataToolPaths(),
      '/v1/property/lookup': {
        get: {
          summary: 'US property address check',
          description: `${PRICES.propertyLookup.credits} credits (${creditsToUsd(PRICES.propertyLookup.credits)}). Census Geocoder, Census ACS tract figures, and FEMA flood zone. No parcel facts. Uses the Census Bureau Data API but is not endorsed or certified by the Census Bureau.`,
          security: [{ bearer: [] }],
          parameters: [
            { name: 'address', in: 'query', required: true, schema: { type: 'string', minLength: 8, maxLength: 200, examples: ['1600 Pennsylvania Ave NW, Washington, DC 20500'] }, description: 'Full US street address.' },
          ],
          responses: { '200': { description: 'Address facts, credits charged, and remaining balance' }, '400': { description: 'Invalid address' }, '402': { description: 'Insufficient credits' }, '404': { description: 'No match (not charged)' } },
        },
      },
      '/v1/records/entity': {
        get: {
          summary: 'Entity and filings lookup',
          description: `${pricing.tools[2].credits} credits ($${pricing.tools[2].usd}). Provider defaults to sec_edgar. Provide q, cik, or ticker.`,
          security: [{ bearer: [] }],
          parameters: [
            { name: 'q', in: 'query', schema: { type: 'string', minLength: 2, maxLength: 120, examples: ['Apple Inc'] }, description: 'Company name search.' },
            { name: 'cik', in: 'query', schema: { type: 'string', pattern: '^\\d{1,10}$', examples: ['320193'] }, description: 'SEC CIK, 1–10 digits.' },
            { name: 'ticker', in: 'query', schema: { type: 'string', maxLength: 8, examples: ['AAPL'] }, description: 'Ticker symbol.' },
            { name: 'provider', in: 'query', schema: { type: 'string', enum: ['sec_edgar', 'county_parcel'], default: 'sec_edgar' }, description: 'Records provider. county_parcel returns 501 until configured.' },
          ],
          responses: { '200': { description: 'Matches' }, '402': { description: 'Insufficient credits' }, '501': { description: 'Provider not configured' } },
        },
      },
      '/v1/billing/sandbox-topup': {
        post: {
          summary: 'Sandbox top-up (disabled on zaptoll.com)',
          description: 'Local development only. Off unless ZAPTOLL_SANDBOX_TOPUP=1 and never on in production; zaptoll.com returns 403. Use Stripe checkout or USDC to add credits.',
          security: [{ bearer: [] }],
          responses: { '200': { description: 'Balance increased' }, '403': { description: 'Sandbox disabled' } },
        },
      },
      '/x402/token-verdict': {
        get: {
          summary: 'token_verdict paid per request with x402 (no API key)',
          description: 'Returns HTTP 402 with a PAYMENT-REQUIRED header (x402 v2) and a v1 JSON body asking for $0.02 USDC on each ready network (Base and/or Solana, listed in accepts). Returns 503 x402_unavailable when no network is ready. Retry with PAYMENT-SIGNATURE (v2) or X-PAYMENT (v1). Settled through the Coinbase CDP facilitator when CDP_API_KEY_ID and CDP_API_KEY_SECRET are set (the 402 then includes Bazaar discovery metadata). Otherwise settled through PayAI. If the verdict fails the payment is not settled. A risk signal, not financial advice.',
          parameters: [
            { name: 'address', in: 'query', required: true, schema: { type: 'string', examples: ['JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN'] }, description: 'Token mint or contract, or wallet address.' },
            { name: 'chain', in: 'query', schema: { type: 'string', enum: ['solana', 'ethereum', 'base', 'bsc', 'arbitrum', 'polygon'] }, description: 'Chain; defaults from the address format.' },
            { name: 'kind', in: 'query', schema: { type: 'string', enum: ['auto', 'token', 'wallet'], default: 'auto' }, description: 'Force token or wallet.' },
          ],
          responses: { '200': { description: 'Verdict, with PAYMENT-RESPONSE (v2) or X-PAYMENT-RESPONSE (v1) receipt header' }, '400': { description: 'Invalid input (no payment asked)' }, '402': { description: 'Payment required or not accepted' } },
        },
      },
      '/x402/verify': {
        get: {
          summary: 'verify_asset paid per request with x402 (no API key)',
          description: 'Same check as GET /v1/verify, paid with $0.05 USDC per request. Returns HTTP 402 with a PAYMENT-REQUIRED header (x402 v2) and a v1 JSON body listing each ready network (Base and/or Solana) in accepts. Returns 503 x402_unavailable when no network is ready and 404 when the route is switched off. Retry with PAYMENT-SIGNATURE (v2) or X-PAYMENT (v1). Input is validated before any payment is requested. If the check fails the payment is not settled. A screening signal, not advice.',
          parameters: [
            { name: 'target', in: 'query', required: true, schema: { type: 'string', examples: ['233 S Wacker Dr, Chicago, IL 60606', 'AAPL'] }, description: 'A full US street address or 5-digit ZIP, a US stock ticker, or a crypto token or wallet address.' },
            { name: 'type', in: 'query', schema: { type: 'string', enum: ['auto', 'property', 'stock', 'crypto'], default: 'auto' }, description: 'What the target is; detected when omitted.' },
            { name: 'chain', in: 'query', schema: { type: 'string', enum: ['solana', 'ethereum', 'base', 'bsc', 'arbitrum', 'polygon'] }, description: 'Crypto only.' },
          ],
          responses: { '200': { description: 'Verdict envelope, with PAYMENT-RESPONSE (v2) or X-PAYMENT-RESPONSE (v1) receipt header' }, '400': { description: 'Invalid input (no payment asked)' }, '402': { description: 'Payment required or not accepted' } },
        },
      },
      '/health/deep': {
        get: { summary: 'Deep health: 200 when D1 and Solana RPC work (503 otherwise); status degraded when DexScreener is rate limited. Cached 30 s.' },
      },
      '/v1/billing/stripe/checkout': {
        post: { summary: 'Create a Stripe Checkout session', description: 'Body: { "amount_usd": 5, "terms_accepted": "2026-12-16" }. terms_accepted must equal the current Terms version (https://zaptoll.com/terms); missing gives 400 terms_not_accepted, an old version gives 409 terms_version_mismatch.', security: [{ bearer: [] }] },
      },
      '/v1/billing/stripe/webhook': {
        post: { summary: 'Stripe webhook. Verifies Stripe-Signature with STRIPE_WEBHOOK_SECRET.' },
      },
      '/v1/billing/usdc': {
        get: {
          summary: 'Solana USDC top-up instructions',
          description: 'Returns the deposit address, USDC mint EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v, and the caller key id to put in an SPL Memo. Requires USDC_SOLANA_DEPOSIT_ADDRESS. 1,000 credits per $1.00, from $0.50 to $5,000. Optional ?terms_accepted=<Terms version> records explicit acceptance; without it, requesting the address and depositing means you accept the Terms (notice returned).',
          security: [{ bearer: [] }],
        },
      },
      '/v1/billing/usdc/webhook': {
        post: { summary: 'USDC deposit webhook. Verifies X-Zaptoll-Signature with USDC_WEBHOOK_SECRET. The same solana:<signature> id the built-in watcher uses, so a replay does not double-credit.' },
      },
    },
    'x-zaptoll-credit-value-usd': CREDIT_VALUE_USD,
  };
}
