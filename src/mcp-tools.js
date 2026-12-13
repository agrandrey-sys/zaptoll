import { creditsToUsd, PRICES } from './prices.js';

/**
 * MCP tool definitions scored by Glama TDQS (https://tdqs.dev/spec):
 * human title, annotations, when-to-use text, and a documented JSON Schema
 * for every input plus outputSchema. Descriptions add cost, auth, and
 * exclusions that annotations and schemas cannot state.
 */

function priceLabel(credits) {
  return `${credits} credits ($${creditsToUsd(credits)})`;
}

const billed = {
  credits_charged: {
    type: 'integer',
    minimum: 0,
    description: 'Credits priced for this successful call. 1 credit = $0.001.',
    examples: [5],
  },
  balance_credits: {
    type: 'integer',
    minimum: 0,
    description: 'Credit balance after this call.',
    examples: [4995],
  },
  balance_usd: {
    type: 'string',
    pattern: '^-?\\d+\\.\\d{3}$',
    description: 'Balance in USD with three decimal places.',
    examples: ['4.995'],
  },
  latency_ms: {
    type: 'integer',
    minimum: 0,
    description: 'Server time for this call, in milliseconds.',
    examples: [120],
  },
  request_id: {
    type: 'string',
    minLength: 4,
    maxLength: 80,
    description: 'Support id for this call. Prefix req_.',
    examples: ['req_01J'],
  },
};

const authNote = 'Requires Authorization: Bearer with a zt_live API key from POST /v1/keys. 60 calls per minute per key.';
const balanceNote = 'A balance below the price returns an error and does not change the balance. Upstream failures are refunded.';

export const MCP_TOOLS = [
  {
    name: 'web_read',
    title: 'Read a public web page as Markdown',
    description: `Fetch one public http(s) page and return Markdown, title, description, links, and word count. Use it when you already have a specific public URL and need the page text. Do not use it for crypto prices (market_pulse), an SEC filer profile or filing list (records_entity), or this key's credit balance (wallet_balance). Rejects URL credentials, private, loopback, and link-local hosts, and ports other than 80 and 443. Price: ${priceLabel(PRICES.webRead.credits)} on success. ${balanceNote} ${authNote} The JSON result matches outputSchema.`,
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      description: 'Arguments for reading one public page.',
      properties: {
        url: {
          type: 'string',
          format: 'uri',
          minLength: 8,
          maxLength: 2048,
          pattern: '^https?://',
          description: 'Absolute http or https URL of a public page, at most 2048 characters. Ports 80 and 443 only. No username or password in the URL. Private, loopback, and link-local hosts are rejected.',
          examples: ['https://example.com/'],
        },
        max_chars: {
          type: 'integer',
          minimum: 500,
          maximum: 50000,
          default: 20000,
          description: 'Maximum Markdown characters to return. Integer from 500 to 50000. Default 20000. Longer text is cut and the result is marked truncated.',
          examples: [8000],
        },
      },
      required: ['url'],
    },
    outputSchema: {
      type: 'object',
      additionalProperties: false,
      description: 'Readable page plus the price and remaining balance.',
      properties: {
        url: {
          type: 'string',
          format: 'uri',
          description: 'URL that was requested.',
          examples: ['https://example.com/'],
        },
        final_url: {
          type: 'string',
          format: 'uri',
          description: 'URL after at most three redirects. Each hop is checked for private addresses.',
          examples: ['https://example.com/'],
        },
        title: { type: 'string', maxLength: 500, description: 'Document title, or an empty string when the page has none.', examples: ['Example Domain'] },
        description: { type: 'string', description: 'Meta description, or an empty string when the page has none.', examples: [''] },
        markdown: { type: 'string', description: 'Page text as Markdown, with scripts and boilerplate removed. Cut to max_chars when truncated is true.', examples: ['# Example Domain'] },
        links: {
          type: 'array',
          maxItems: 40,
          description: 'Up to 40 unique links from the page.',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['text', 'href'],
            properties: {
              text: { type: 'string', maxLength: 180, description: 'Visible link text, at most 180 characters.', examples: ['Docs'] },
              href: { type: 'string', format: 'uri', description: 'Absolute link URL.', examples: ['https://example.com/docs'] },
            },
          },
        },
        word_count: { type: 'integer', minimum: 0, description: 'Words in the returned Markdown.', examples: [12] },
        truncated: { type: 'boolean', description: 'True when Markdown was cut to max_chars.', examples: [false] },
        ...billed,
      },
      required: ['url', 'final_url', 'title', 'description', 'markdown', 'links', 'word_count', 'truncated', 'credits_charged', 'balance_credits', 'balance_usd', 'latency_ms', 'request_id'],
    },
  },
  {
    name: 'market_pulse',
    title: 'Live crypto prices and a thin SEC snapshot',
    description: `Quote USD prices for up to 8 crypto symbols (Coinbase, then CoinGecko; default BTC, ETH, and SOL) and, only when ticker is set, a thin SEC snapshot with CIK, SIC, and five recent filings. Use it for a current price or a quick ticker check. Do not use it for a full company profile, addresses, or a longer filing list (records_entity), for the body of a web page (web_read), or for the credit balance (wallet_balance). Price: ${priceLabel(PRICES.market.credits)} on success. ${balanceNote} ${authNote} The JSON result matches outputSchema.`,
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      description: 'Crypto symbols and an optional equity ticker. Omit both to quote BTC, ETH, and SOL.',
      properties: {
        assets: {
          type: 'string',
          minLength: 0,
          maxLength: 100,
          pattern: '^$|^[A-Za-z0-9]{2,10}(,[ ]*[A-Za-z0-9]{2,10}){0,7}$',
          description: 'Comma-separated crypto symbols, 1 to 8, each 2–10 letters or digits. Case is ignored. Example: BTC,ETH,SOL. Omit this and ticker to default to BTC, ETH, and SOL.',
          examples: ['BTC,ETH,SOL'],
        },
        ticker: {
          type: 'string',
          minLength: 1,
          maxLength: 8,
          pattern: '^[A-Za-z][A-Za-z0-9.\\-]{0,7}$',
          description: 'Equity ticker for a thin SEC snapshot bundled with the crypto quotes. 1–8 characters, starting with a letter. Example: AAPL. Omit it when you only want crypto prices. For addresses and more filings, use records_entity.',
          examples: ['AAPL'],
        },
      },
      required: [],
    },
    outputSchema: {
      type: 'object',
      additionalProperties: false,
      description: 'Crypto quotes, an optional thin equity snapshot, and the remaining balance.',
      properties: {
        crypto: {
          type: 'array',
          maxItems: 8,
          description: 'One quote per symbol that resolved. Missing symbols are listed in warnings.',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['symbol', 'pair', 'price_usd', 'source'],
            properties: {
              symbol: { type: 'string', minLength: 2, maxLength: 10, description: 'Uppercase crypto symbol.', examples: ['BTC'] },
              pair: { type: 'string', description: 'USD pair name.', examples: ['BTC-USD'] },
              price_usd: { type: 'string', description: 'Last USD price, as reported by the source.', examples: ['100'] },
              change_24h_pct: { type: ['number', 'null'], description: 'Percent change versus the 24h open, rounded to two decimals, or null.', examples: [1.01] },
              open_24h: { type: ['string', 'null'], description: '24h open, or null when the fallback source has no open.', examples: ['99'] },
              high_24h: { type: ['string', 'null'], description: '24h high, or null on the fallback source.', examples: ['100'] },
              low_24h: { type: ['string', 'null'], description: '24h low, or null on the fallback source.', examples: ['98'] },
              volume_24h: { type: ['string', 'null'], description: '24h base volume, or null on the fallback source.', examples: ['4'] },
              source: { type: 'string', enum: ['coinbase', 'coingecko'], description: 'coinbase when the exchange answered, otherwise coingecko.', examples: ['coinbase'] },
            },
          },
        },
        equity: {
          type: ['object', 'null'],
          description: 'Thin SEC snapshot when ticker was set and a filer exists. Null when ticker was omitted or no filer matched.',
          properties: {
            ticker: { type: 'string', description: 'Ticker that matched.', examples: ['AAPL'] },
            cik: { type: 'string', description: 'Zero-padded SEC CIK.', examples: ['0000320193'] },
            name: { type: 'string', description: 'Filer name.', examples: ['Apple Inc.'] },
            sic: { type: 'string', description: 'SIC code, or empty.', examples: ['3571'] },
            sic_description: { type: 'string', description: 'SIC description, or empty.', examples: ['Electronic Computers'] },
            recent_filings: {
              type: 'array',
              maxItems: 5,
              description: 'At most five recent 10-K, 10-Q, 8-K, or Form 4 filings.',
              items: { type: 'object', additionalProperties: true, description: 'Filing form, date, accession, and SEC URL.' },
            },
          },
        },
        warnings: {
          type: 'array',
          description: 'Symbols or tickers that did not resolve. A warning does not by itself refund a call that still returned data.',
          items: { type: 'string', description: 'One unresolved symbol or ticker.', examples: ['NOPE: no public USD market found.'] },
        },
        as_of: { type: 'string', format: 'date-time', description: 'ISO-8601 time when the quote was assembled.', examples: ['2026-12-13T18:00:00.000Z'] },
        ...billed,
      },
      required: ['crypto', 'equity', 'warnings', 'as_of', 'credits_charged', 'balance_credits', 'balance_usd', 'latency_ms', 'request_id'],
    },
  },
  {
    name: 'records_entity',
    title: 'SEC filer profile and recent filings',
    description: `Look up one SEC filer by company name, CIK, or ticker and return legal name, addresses, SIC, identifiers, and recent 10-K, 10-Q, 8-K, and Form 4 filings. Use it when you need the filing record rather than a live price. Do not use it for crypto quotes or the five-filing snapshot bundled with prices (market_pulse), for the text of a filing URL (web_read), or for the credit balance (wallet_balance). Provide one of q, cik, or ticker. Price: ${priceLabel(PRICES.records.credits)} on success. ${balanceNote} ${authNote} The JSON result matches outputSchema.`,
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      minProperties: 1,
      description: 'Identify one SEC filer. Send at least one of q, cik, or ticker.',
      required: [],
      properties: {
        q: {
          type: 'string',
          minLength: 2,
          maxLength: 120,
          description: 'Company name search, 2–120 characters. Example: Apple Inc. Matched against SEC company names.',
          examples: ['Apple Inc'],
        },
        cik: {
          type: 'string',
          minLength: 1,
          maxLength: 10,
          pattern: '^\\d{1,10}$',
          description: 'SEC Central Index Key, 1–10 digits. Leading zeros are optional. Example: 320193.',
          examples: ['320193'],
        },
        ticker: {
          type: 'string',
          minLength: 1,
          maxLength: 8,
          pattern: '^[A-Za-z][A-Za-z0-9.\\-]{0,7}$',
          description: 'Stock ticker, 1–8 characters, starting with a letter. Example: AAPL. Returns the full filer profile, not the thin snapshot from market_pulse.',
          examples: ['AAPL'],
        },
      },
      anyOf: [{ required: ['q'] }, { required: ['cik'] }, { required: ['ticker'] }],
    },
    outputSchema: {
      type: 'object',
      additionalProperties: false,
      description: 'SEC matches for the query, plus the price and remaining balance.',
      properties: {
        provider: { type: 'string', enum: ['sec_edgar'], description: 'Records source. The MCP tool always uses sec_edgar.', examples: ['sec_edgar'] },
        query: {
          type: 'object',
          additionalProperties: false,
          description: 'Echo of the lookup arguments after trimming.',
          properties: {
            q: { type: 'string', description: 'Company name that was searched, or empty.', examples: ['Apple Inc'] },
            cik: { type: 'string', description: 'CIK that was searched, or empty.', examples: [''] },
            ticker: { type: 'string', description: 'Ticker that was searched, or empty.', examples: [''] },
          },
          required: ['q', 'cik', 'ticker'],
        },
        matches: {
          type: 'array',
          maxItems: 5,
          description: 'Best filer first, fully loaded. Further rows are short name-and-CIK summaries. Empty when nothing matched.',
          items: {
            type: 'object',
            additionalProperties: true,
            required: ['provider', 'entity_id', 'name'],
            properties: {
              provider: { type: 'string', description: 'sec_edgar.', examples: ['sec_edgar'] },
              entity_id: { type: 'string', description: 'Zero-padded CIK.', examples: ['0000320193'] },
              name: { type: 'string', description: 'Filer name.', examples: ['Apple Inc.'] },
              jurisdiction: { type: 'string', description: 'State of incorporation when the full record loaded.', examples: ['CA'] },
              entity_type: { type: 'string', enum: ['public_company'], description: 'Always public_company for this provider.', examples: ['public_company'] },
              status: { type: 'string', description: 'Filer status.', examples: ['filer'] },
              addresses: {
                type: 'array',
                description: 'Business and mailing addresses on the full record. Empty on summary rows.',
                items: {
                  type: 'object',
                  additionalProperties: false,
                  required: ['kind', 'lines'],
                  properties: {
                    kind: { type: 'string', enum: ['business', 'mailing'], description: 'Address kind.', examples: ['business'] },
                    lines: { type: 'array', items: { type: 'string', description: 'One address line.' }, description: 'Street and city lines.' },
                  },
                },
              },
              identifiers: {
                type: 'array',
                description: 'CIK, ticker, and EIN when present.',
                items: {
                  type: 'object',
                  additionalProperties: false,
                  required: ['type', 'value'],
                  properties: {
                    type: { type: 'string', enum: ['cik', 'ticker', 'ein'], description: 'Identifier kind.', examples: ['cik'] },
                    value: { type: 'string', description: 'Identifier value.', examples: ['0000320193'] },
                  },
                },
              },
              industry: {
                type: 'object',
                description: 'SIC industry. Empty on summary rows.',
                properties: {
                  sic: { type: 'string', description: 'SIC code.', examples: ['3571'] },
                  sic_description: { type: 'string', description: 'SIC description.', examples: ['Electronic Computers'] },
                },
              },
              filings: {
                type: 'array',
                maxItems: 12,
                description: 'Recent 10-K, 10-Q, 8-K, and Form 4 filings, at most 12, on the full record.',
                items: {
                  type: 'object',
                  additionalProperties: false,
                  required: ['form', 'filed_at', 'accession', 'url'],
                  properties: {
                    form: { type: 'string', description: 'SEC form type.', examples: ['10-K'] },
                    filed_at: { type: 'string', description: 'Filing date, YYYY-MM-DD.', examples: ['2023-11-03'] },
                    accession: { type: 'string', description: 'SEC accession number.', examples: ['0000320193-23-000106'] },
                    description: { type: 'string', description: 'Document description.', examples: ['Annual report'] },
                    url: { type: 'string', format: 'uri', description: 'SEC archive URL. Pass it to web_read when you need the filing text.', examples: ['https://www.sec.gov/Archives/edgar/data/320193/000032019323000106/a10k.htm'] },
                  },
                },
              },
            },
          },
        },
        warnings: {
          type: 'array',
          description: 'Lookup notes. Contains a no-match message when matches is empty.',
          items: { type: 'string', description: 'One warning.', examples: ['No matching SEC filer.'] },
        },
        ...billed,
      },
      required: ['provider', 'query', 'matches', 'warnings', 'credits_charged', 'balance_credits', 'balance_usd', 'latency_ms', 'request_id'],
    },
  },
  {
    name: 'wallet_balance',
    title: 'Read this key’s credit balance',
    description: `Read the prepaid credit balance for the Bearer API key on this connection. Price: 0 credits. The balance does not change. Use it before web_read (${PRICES.webRead.credits} credits), market_pulse (${PRICES.market.credits} credits), or records_entity (${PRICES.records.credits} credits) when you need to know whether the key can pay. Do not use it to fetch a page, a crypto price, or an SEC filing. It reads only this ZapToll key, not the public web. ${authNote} The JSON result matches outputSchema.`,
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      description: 'No arguments. The Bearer API key selects the wallet.',
      properties: {},
      required: [],
    },
    outputSchema: {
      type: 'object',
      additionalProperties: false,
      description: 'Wallet for the API key. This call is free, so there is no credits_charged field.',
      properties: {
        object: { type: 'string', enum: ['wallet'], description: 'Always wallet.', examples: ['wallet'] },
        key_id: { type: 'string', minLength: 4, maxLength: 80, description: 'Stable key id. Also the Solana USDC memo.', examples: ['key_01J'] },
        key_prefix: { type: 'string', description: 'Non-secret prefix of the API key.', examples: ['zt_live_ab'] },
        label: { type: 'string', minLength: 1, maxLength: 60, description: 'Label set when the key was created.', examples: ['playground'] },
        balance_credits: { type: 'integer', minimum: 0, description: 'Spendable credits. 1 credit = $0.001.', examples: [5000] },
        balance_usd: { type: 'string', pattern: '^\\d+\\.\\d{3}$', description: 'Balance in USD with three decimal places.', examples: ['5.000'] },
        credit_value_usd: { type: 'string', enum: ['0.001'], description: 'USD value of one credit.', examples: ['0.001'] },
        created_at: { type: 'string', format: 'date-time', description: 'ISO-8601 time the key was created.', examples: ['2026-12-13T18:00:00.000Z'] },
        last_used_at: { type: ['string', 'null'], format: 'date-time', description: 'ISO-8601 time of the last metered call, or null if this key has not called a priced tool.', examples: [null] },
      },
      required: ['object', 'key_id', 'key_prefix', 'label', 'balance_credits', 'balance_usd', 'credit_value_usd', 'created_at', 'last_used_at'],
    },
  },
];
