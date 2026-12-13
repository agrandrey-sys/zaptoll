import { CREDIT_VALUE_USD, pricingDocument } from './prices.js';
import { VERSION } from './version.js';

export function buildOpenAPI(starterCredits) {
  const pricing = pricingDocument(starterCredits);
  return {
    openapi: '3.1.0',
    info: {
      title: 'ZapToll',
      version: VERSION,
      summary: 'Pay-per-call MCP and REST tools for AI agents.',
      description: 'One API key, one credit balance. 1 credit = $0.001. No monthly minimum. Web reading, crypto prices, and SEC filings. MCP lives at POST /mcp.',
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
          summary: 'Sandbox top-up',
          description: 'Adds credits without a real payment. Disable with ZAPTOLL_SANDBOX_TOPUP=0.',
          security: [{ bearer: [] }],
          responses: { '200': { description: 'Balance increased' }, '403': { description: 'Sandbox disabled' } },
        },
      },
      '/v1/billing/stripe/checkout': {
        post: { summary: 'Create a Stripe Checkout session', security: [{ bearer: [] }] },
      },
      '/v1/billing/stripe/webhook': {
        post: { summary: 'Stripe webhook. Verifies Stripe-Signature with STRIPE_WEBHOOK_SECRET.' },
      },
      '/v1/billing/usdc': {
        get: {
          summary: 'Solana USDC top-up instructions',
          description: 'Returns the deposit address, USDC mint EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v, and the caller key id to put in an SPL Memo. Requires USDC_SOLANA_DEPOSIT_ADDRESS. 1,000 credits per $1.00, from $0.50 to $5,000.',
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
