import { creditsToUsd, PRICES } from './prices.js';
import { DATA_TOOL_EXAMPLES, dataToolDefs } from './mcp-data-tools.js';
import { PARTNER_EXAMPLES, partnerToolMcpDefs } from './partner-tools.js';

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

const authNote = 'Requires Authorization: Bearer with a zt_live API key. No key yet? POST https://zaptoll.com/v1/keys (no body, no card) returns a free key with $5 of credits. 60 calls per minute per key.';
const balanceNote = 'A balance below the price returns an error and does not change the balance. Upstream failures are refunded.';

const RAW_TOOLS = [
  {
    name: 'web_read',
    title: 'Read a public web page as Markdown',
    description: `Fetch one public http(s) page and return Markdown, title, description, links, and word count. Use it when you already have a specific public URL and need the page text. Do not use it to search for pages (web_search), for stock prices (stock_quote), for crypto prices (market_pulse), an SEC filer profile or filing list (records_entity), or this key's credit balance (wallet_balance). Rejects URL credentials, private, loopback, and link-local hosts, and ports other than 80 and 443. Price: ${priceLabel(PRICES.webRead.credits)} on success. ${balanceNote} ${authNote} The JSON result matches outputSchema.`,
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
    description: `Quote USD prices for up to 8 crypto symbols (Coinbase, then CoinGecko; default BTC, ETH, and SOL) and, only when ticker is set, a thin SEC snapshot with CIK, SIC, and five recent filings. Use it for a current price or a quick ticker check. Do not use it for stock quotes (stock_quote), a full company profile, addresses, or a longer filing list (records_entity), for the body of a web page (web_read), or for the credit balance (wallet_balance). Price: ${priceLabel(PRICES.market.credits)} on success. ${balanceNote} ${authNote} The JSON result matches outputSchema.`,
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
    name: 'web_search',
    title: 'Search the web for pages',
    description: `Search the web for a query and return up to 10 results, each with a title, URL, and short snippet. Use it when you do not yet have a URL and need to find pages, news, docs, or sources. Do not use it to read the text of a page you already have (web_read), for stock prices (stock_quote), crypto prices (market_pulse), SEC filings (records_entity), or the credit balance (wallet_balance). Results come from a hosted search provider and are cached for 60 seconds. Price: ${priceLabel(PRICES.webSearch.credits)} on success. A query with no results returns an error and is not charged. If the search provider is unavailable, results come from a free Wikipedia fallback (credits_charged 0, see note). ${balanceNote} ${authNote} The JSON result matches outputSchema.`,
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      description: 'Arguments for one web search.',
      properties: {
        query: {
          type: 'string',
          minLength: 2,
          maxLength: 400,
          description: 'Search query, 2 to 400 characters. Plain words work best. Example: model context protocol servers.',
          examples: ['model context protocol servers'],
        },
        count: {
          type: 'integer',
          minimum: 1,
          maximum: 10,
          default: 5,
          description: 'Number of results to return, 1 to 10. Default 5. The price is the same for any count.',
          examples: [5],
        },
      },
      required: ['query'],
    },
    outputSchema: {
      type: 'object',
      additionalProperties: false,
      description: 'Search results plus the price and remaining balance.',
      properties: {
        query: { type: 'string', description: 'The query that was searched, trimmed.', examples: ['model context protocol servers'] },
        provider: { type: 'string', enum: ['tavily', 'serper', 'brave', 'wikipedia'], description: 'Search provider that answered. wikipedia is the keyless fallback and covers encyclopedia articles only.', examples: ['tavily'] },
        results: {
          type: 'array',
          maxItems: 10,
          description: 'Results, best first, with duplicate URLs removed.',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['title', 'url', 'snippet'],
            properties: {
              title: { type: 'string', maxLength: 200, description: 'Page title.', examples: ['Model Context Protocol'] },
              url: { type: 'string', format: 'uri', description: 'Absolute http or https URL. Pass it to web_read for the full text.', examples: ['https://modelcontextprotocol.io/'] },
              snippet: { type: 'string', maxLength: 400, description: 'Short text excerpt that matched the query.', examples: ['An open protocol that connects AI apps to tools and data.'] },
            },
          },
        },
        result_count: { type: 'integer', minimum: 0, maximum: 10, description: 'Number of results returned.', examples: [5] },
        note: { type: 'string', description: 'Present only when a limited fallback provider answered. Explains the coverage.', examples: ['Only the keyless encyclopedia index (Wikipedia) was available for this call.'] },
        cached: { type: 'boolean', description: 'True when the answer came from the 60-second cache. Credits are still charged.', examples: [false] },
        as_of: { type: 'string', format: 'date-time', description: 'ISO-8601 time the results were fetched.', examples: ['2026-12-13T20:00:00.000Z'] },
        ...billed,
      },
      required: ['query', 'provider', 'results', 'result_count', 'as_of', 'credits_charged', 'balance_credits', 'balance_usd', 'latency_ms', 'request_id'],
    },
  },
  {
    name: 'stock_quote',
    title: 'Get delayed US stock quotes',
    description: `Quote one to five US stock tickers and return price, change, percent change, open, day high and low, previous close, volume, and the market timestamp for each. Quotes are delayed up to 15 minutes, cached for 30 seconds, and are not investment advice. Use it for a current stock or ETF price. Do not use it for crypto prices (market_pulse), a company's filings or profile (records_entity), or news and pages (web_search, web_read). Unknown tickers come back as warnings. Price: ${priceLabel(PRICES.stockQuote.credits)} on success, whatever the number of tickers. ${balanceNote} ${authNote} The JSON result matches outputSchema.`,
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      description: 'US tickers to quote.',
      properties: {
        tickers: {
          type: 'string',
          minLength: 1,
          maxLength: 60,
          pattern: '^[A-Za-z][A-Za-z0-9.\\-]{0,9}([,\\s]+[A-Za-z][A-Za-z0-9.\\-]{0,9}){0,4}$',
          description: 'One to five US tickers separated by commas. Case is ignored. Example: AAPL,MSFT,BRK-B. Duplicates are merged.',
          examples: ['AAPL,MSFT'],
        },
      },
      required: ['tickers'],
    },
    outputSchema: {
      type: 'object',
      additionalProperties: false,
      description: 'Delayed quotes plus the price and remaining balance.',
      properties: {
        quotes: {
          type: 'array',
          minItems: 1,
          maxItems: 5,
          description: 'One quote per ticker that resolved, in request order.',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['symbol', 'price', 'change', 'change_pct', 'day_high', 'day_low', 'volume', 'market_time', 'delayed', 'source'],
            properties: {
              symbol: { type: 'string', description: 'Upper-case ticker.', examples: ['AAPL'] },
              name: { type: ['string', 'null'], description: 'Company or fund name when the provider gives one.', examples: ['Apple Inc.'] },
              price: { type: 'number', description: 'Last price.', examples: [338.65] },
              change: { type: ['number', 'null'], description: 'Price minus previous close.', examples: [-7.22] },
              change_pct: { type: ['number', 'null'], description: 'Change as a percent of previous close, two decimals.', examples: [-2.09] },
              open: { type: ['number', 'null'], description: 'Opening price, when the provider gives it.', examples: [341.0] },
              day_high: { type: ['number', 'null'], description: 'Highest price of the current or latest session.', examples: [342.35] },
              day_low: { type: ['number', 'null'], description: 'Lowest price of the current or latest session.', examples: [338.17] },
              previous_close: { type: ['number', 'null'], description: 'Previous session close.', examples: [345.87] },
              volume: { type: ['integer', 'null'], description: 'Shares traded in the session. Null when the provider does not give it.', examples: [41328814] },
              currency: { type: 'string', description: 'Quote currency.', examples: ['USD'] },
              exchange: { type: ['string', 'null'], description: 'Listing exchange.', examples: ['NasdaqGS'] },
              market_time: { type: ['string', 'null'], format: 'date-time', description: 'ISO-8601 time of the last trade.', examples: ['2026-12-12T21:00:01.000Z'] },
              delayed: { type: 'boolean', enum: [true], description: 'Always true. Quotes are delayed.', examples: [true] },
              source: { type: 'string', enum: ['yahoo_finance', 'finnhub'], description: 'Data provider.', examples: ['yahoo_finance'] },
            },
          },
        },
        warnings: {
          type: 'array',
          description: 'Tickers that did not resolve or whose provider failed. Does not refund a call that returned other quotes.',
          items: { type: 'string', description: 'One warning.', examples: ['ZZZZ: no quote found for this ticker.'] },
        },
        delayed: { type: 'boolean', enum: [true], description: 'Always true.', examples: [true] },
        note: { type: 'string', description: 'Delay and disclaimer text.', examples: ['Prices are delayed up to 15 minutes and cached for up to 30 seconds. For information only, not investment advice.'] },
        as_of: { type: 'string', format: 'date-time', description: 'ISO-8601 time the response was built.', examples: ['2026-12-13T20:00:00.000Z'] },
        ...billed,
      },
      required: ['quotes', 'warnings', 'delayed', 'note', 'as_of', 'credits_charged', 'balance_credits', 'balance_usd', 'latency_ms', 'request_id'],
    },
  },
  {
    name: 'page_screenshot',
    title: 'Screenshot a public web page',
    description: `Render one public http(s) page in a real Chromium browser (Cloudflare Browser Rendering) and return a screenshot as an MCP image (JPEG by default, PNG on request) plus JSON with the final URL, page title, size, and price. Use it when you need to see how a page looks: layout, charts, visual checks, proof a page showed something at a time. Do not use it for the page text (web_read is cheaper), to find pages (web_search), or for PDFs (pdf_extract). The viewport defaults to 1280x800. full_page captures up to 6000 pixels tall. Pages that take longer than 20 seconds to load fail and are refunded. If the browser is busy the call fails with browser_busy and is refunded; retry in about 20 seconds. Price: ${priceLabel(PRICES.pageScreenshot.credits)} on success. ${balanceNote} ${authNote} Over REST, POST /v1/web/screenshot returns the image as image_base64.`,
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      description: 'Arguments for one screenshot.',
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
        width: { type: 'integer', minimum: 320, maximum: 1920, default: 1280, description: 'Viewport width in pixels, 320 to 1920. Default 1280.', examples: [1280] },
        height: { type: 'integer', minimum: 240, maximum: 1600, default: 800, description: 'Viewport height in pixels, 240 to 1600. Default 800. With full_page this is the minimum height.', examples: [800] },
        full_page: { type: 'boolean', default: false, description: 'Capture the whole scrolling page, up to 6000 pixels tall. Default false (viewport only).', examples: [false] },
        format: { type: 'string', enum: ['jpeg', 'png'], default: 'jpeg', description: 'Image format. jpeg (default, smaller) or png (lossless).', examples: ['jpeg'] },
      },
      required: ['url'],
    },
    outputSchema: {
      type: 'object',
      additionalProperties: false,
      description: 'Screenshot metadata plus the price and remaining balance. Over MCP the image itself is a separate image content block; over REST it is image_base64.',
      properties: {
        url: { type: 'string', format: 'uri', description: 'URL that was requested.', examples: ['https://example.com/'] },
        final_url: { type: 'string', format: 'uri', description: 'URL after redirects.', examples: ['https://example.com/'] },
        title: { type: 'string', maxLength: 300, description: 'Page title, or an empty string.', examples: ['Example Domain'] },
        format: { type: 'string', enum: ['jpeg', 'png'], description: 'Image format.', examples: ['jpeg'] },
        mime_type: { type: 'string', enum: ['image/jpeg', 'image/png'], description: 'Image MIME type.', examples: ['image/jpeg'] },
        width: { type: 'integer', description: 'Image width in pixels.', examples: [1280] },
        height: { type: 'integer', description: 'Image height in pixels.', examples: [800] },
        full_page: { type: 'boolean', description: 'True when the whole page was captured.', examples: [false] },
        bytes: { type: 'integer', minimum: 1, description: 'Image size in bytes.', examples: [48211] },
        image_base64: { type: 'string', description: 'REST only: the image, base64 encoded. Over MCP the image is a separate image content block.', examples: ['/9j/4AAQ'] },
        as_of: { type: 'string', format: 'date-time', description: 'ISO-8601 time the screenshot was taken.', examples: ['2026-12-14T20:00:00.000Z'] },
        ...billed,
      },
      required: ['url', 'final_url', 'title', 'format', 'mime_type', 'width', 'height', 'full_page', 'bytes', 'as_of', 'credits_charged', 'balance_credits', 'balance_usd', 'latency_ms', 'request_id'],
    },
  },
  {
    name: 'pdf_extract',
    title: 'Extract text from a public PDF',
    description: `Download one public PDF by URL (up to 10 MB) and return its text as Markdown, split by page, with the page count and document metadata (title, author, dates). Use it for reports, filings, contracts, research papers, and forms you have a link to. Do not use it for HTML pages (web_read is cheaper), screenshots (page_screenshot), or finding documents (web_search). Scanned image-only PDFs may return little or no text. A URL that is not a PDF, is larger than 10 MB, or cannot be parsed fails and is refunded. Price: ${priceLabel(PRICES.pdfExtract.credits)} on success. ${balanceNote} ${authNote} The JSON result matches outputSchema.`,
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      description: 'Arguments for extracting one PDF.',
      properties: {
        url: {
          type: 'string',
          format: 'uri',
          minLength: 8,
          maxLength: 2048,
          pattern: '^https?://',
          description: 'Absolute http or https URL of a public PDF file, at most 2048 characters. Ports 80 and 443 only. No username or password in the URL. Private, loopback, and link-local hosts are rejected.',
          examples: ['https://arxiv.org/pdf/1706.03762'],
        },
        max_chars: { type: 'integer', minimum: 1000, maximum: 200000, default: 50000, description: 'Maximum Markdown characters to return, 1000 to 200000. Default 50000. Longer text is cut and marked truncated. The price is the same.', examples: [50000] },
      },
      required: ['url'],
    },
    outputSchema: {
      type: 'object',
      additionalProperties: false,
      description: 'PDF text plus the price and remaining balance.',
      properties: {
        url: { type: 'string', format: 'uri', description: 'URL that was requested.', examples: ['https://arxiv.org/pdf/1706.03762'] },
        final_url: { type: 'string', format: 'uri', description: 'URL after redirects. Each hop is checked for private addresses.', examples: ['https://arxiv.org/pdf/1706.03762'] },
        bytes: { type: 'integer', minimum: 1, description: 'PDF size in bytes.', examples: [2215244] },
        pages: { type: ['integer', 'null'], description: 'Number of pages found, or null when unknown.', examples: [15] },
        metadata: { type: 'object', description: 'Document metadata when present: title, author, subject, created, modified, producer.', examples: [{ title: 'Attention Is All You Need' }] },
        markdown: { type: 'string', description: 'Document text as Markdown with ### Page N headings. Cut to max_chars when truncated is true.', examples: ['### Page 1\nAttention Is All You Need'] },
        word_count: { type: 'integer', minimum: 0, description: 'Words in the returned Markdown.', examples: [6012] },
        truncated: { type: 'boolean', description: 'True when Markdown was cut to max_chars.', examples: [false] },
        note: { type: 'string', description: 'Present when very little text was found, for example a scanned PDF.', examples: ['Very little text was found.'] },
        as_of: { type: 'string', format: 'date-time', description: 'ISO-8601 time of the extraction.', examples: ['2026-12-14T20:00:00.000Z'] },
        ...billed,
      },
      required: ['url', 'final_url', 'bytes', 'pages', 'metadata', 'markdown', 'word_count', 'truncated', 'as_of', 'credits_charged', 'balance_credits', 'balance_usd', 'latency_ms', 'request_id'],
    },
  },
  {
    name: 'property_lookup',
    title: 'Look up a US property address',
    description: `Check one US street address and return the official normalized address, latitude and longitude, county, city, census tract and block, congressional district, the FEMA flood zone at that point (and whether it is in a special flood hazard area), and census-tract neighborhood figures: median home value, median rent, median household income, median year built, owner-occupied and vacancy rates. Use it to verify an address exists, geocode it, screen flood risk, or size up a neighborhood for lending, insurance, real estate, or delivery. It does not return parcel facts such as owner, beds, baths, square feet, sale history, or a valuation. Do not use it for company records (records_entity), web pages (web_read), or finding listings (web_search). Data comes from the US Census Geocoder, Census ACS 5-year estimates, and FEMA's National Flood Hazard Layer; it uses the Census Bureau Data API but is not endorsed or certified by the Census Bureau. An address with no match fails with no_match and is not charged. If the flood or neighborhood source is down, the rest is returned with a warning. Price: ${priceLabel(PRICES.propertyLookup.credits)} on success. ${balanceNote} ${authNote} The JSON result matches outputSchema.`,
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      description: 'The US address to check.',
      properties: {
        address: {
          type: 'string',
          minLength: 8,
          maxLength: 200,
          description: 'Full US street address with house number, street, city, and state or ZIP. Example: 1600 Pennsylvania Ave NW, Washington, DC 20500.',
          examples: ['1600 Pennsylvania Ave NW, Washington, DC 20500'],
        },
      },
      required: ['address'],
    },
    outputSchema: {
      type: 'object',
      additionalProperties: false,
      description: 'Address facts plus the price and remaining balance.',
      properties: {
        query: { type: 'string', description: 'Address as sent.', examples: ['1600 Pennsylvania Ave NW, Washington, DC 20500'] },
        matched_address: { type: 'string', description: 'Normalized address from the Census Geocoder.', examples: ['1600 PENNSYLVANIA AVE NW, WASHINGTON, DC, 20500'] },
        address: { type: 'object', description: 'street, city, state, zip.', examples: [{ street: '1600 PENNSYLVANIA AVE NW', city: 'WASHINGTON', state: 'DC', zip: '20500' }] },
        location: { type: 'object', description: 'lat and lon in decimal degrees (WGS84).', examples: [{ lat: 38.898703, lon: -77.035189 }] },
        geography: { type: 'object', description: 'state, state_fips, county, county_fips, place, census_tract, tract, census_block, congressional_district.', examples: [{ state: 'DC', county: 'District of Columbia', census_tract: '11001980000' }] },
        flood: { type: ['object', 'null'], description: 'FEMA flood zone: zone, zone_subtype, special_flood_hazard_area, base_flood_elevation_ft, firm_id. Null when FEMA was unavailable.', examples: [{ zone: 'X', special_flood_hazard_area: false }] },
        neighborhood: { type: ['object', 'null'], description: 'Census tract figures: median_home_value_usd, median_gross_rent_usd, median_household_income_usd, median_year_built, population, housing_units, owner_occupied_pct, vacancy_pct. Null when unavailable.', examples: [{ median_home_value_usd: 650000 }] },
        not_included: { type: 'string', description: 'What this tool does not cover.', examples: ['Parcel facts are not part of this tool.'] },
        attribution: { type: 'string', description: 'Required Census attribution.', examples: ['This product uses the Census Bureau Data API but is not endorsed or certified by the Census Bureau.'] },
        sources: { type: 'array', items: { type: 'string', description: 'Source name.' }, description: 'Data sources used.', examples: [['US Census Geocoder']] },
        warnings: { type: 'array', items: { type: 'string', description: 'One warning.' }, description: 'Parts that were unavailable for this call.', examples: [[]] },
        as_of: { type: 'string', format: 'date-time', description: 'ISO-8601 time of the lookup.', examples: ['2026-12-14T20:00:00.000Z'] },
        ...billed,
      },
      required: ['query', 'matched_address', 'address', 'location', 'geography', 'flood', 'neighborhood', 'attribution', 'sources', 'warnings', 'as_of', 'credits_charged', 'balance_credits', 'balance_usd', 'latency_ms', 'request_id'],
    },
  },
  ...dataToolDefs({ priceLabel, billed, authNote, balanceNote }),
  ...partnerToolMcpDefs({ priceLabel, billed, authNote, balanceNote }),
  {
    name: 'wallet_balance',
    title: 'Read this key’s credit balance',
    description: `Read the prepaid credit balance for the Bearer API key on this connection. Price: 0 credits. The balance does not change. Use it before web_read (${PRICES.webRead.credits} credits), web_search (${PRICES.webSearch.credits} credits), stock_quote (${PRICES.stockQuote.credits} credits), market_pulse (${PRICES.market.credits} credits), records_entity (${PRICES.records.credits} credits), page_screenshot (${PRICES.pageScreenshot.credits} credits), pdf_extract (${PRICES.pdfExtract.credits} credits), property_lookup (${PRICES.propertyLookup.credits} credits), or any other priced tool when you need to know whether the key can pay. Do not use it to fetch a page, a crypto price, or an SEC filing. It reads only this ZapToll key, not the public web. ${authNote} The JSON result matches outputSchema.`,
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

/**
 * One realistic call per tool. Shown in tool descriptions, /llms-full.txt and the server card,
 * so a model sees how to fill the arguments before it calls.
 */
export const TOOL_EXAMPLES = {
  web_read: { arguments: { url: 'https://example.com/pricing' }, note: 'Returns the page as Markdown. Chain it after web_search: search to find a URL, then read it.' },
  web_search: { arguments: { query: 'NVIDIA latest quarterly results', count: 5 }, note: 'Returns titles, URLs and snippets. Follow up with web_read on the best URL.' },
  stock_quote: { arguments: { tickers: 'NVDA,AAPL,MSFT' }, note: 'One charge covers up to 5 tickers. Delayed up to 15 minutes.' },
  market_pulse: { arguments: { assets: 'BTC,ETH,SOL' }, note: 'Crypto prices in USD. Leave arguments empty for BTC, ETH and SOL.' },
  records_entity: { arguments: { ticker: 'NVDA' }, note: 'Use q for a company name ("Apple Inc") or cik for a number. Returns official SEC identity and recent filings.' },
  page_screenshot: { arguments: { url: 'https://example.com', full_page: false }, note: 'Returns an image. Use web_read instead when you only need the text.' },
  pdf_extract: { arguments: { url: 'https://www.sec.gov/files/formd.pdf', max_chars: 5000 }, note: 'Returns text split by page. Public PDFs up to 10 MB.' },
  property_lookup: { arguments: { address: '233 S Wacker Dr, Chicago, IL 60606' }, note: 'Returns the verified address, FEMA flood zone and census-tract neighborhood figures. Not owner or sale data.' },
  ...DATA_TOOL_EXAMPLES,
  ...PARTNER_EXAMPLES,
  wallet_balance: { arguments: {}, note: 'Free. Returns the credit balance for the key on this connection.' },
};

export const MCP_TOOLS = RAW_TOOLS.map((tool) => {
  const example = TOOL_EXAMPLES[tool.name];
  if (!example) return tool;
  return {
    ...tool,
    description: tool.description + ' Example arguments: ' + JSON.stringify(example.arguments) + '. ' + example.note,
  };
});
