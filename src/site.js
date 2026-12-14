import { faviconIco, iconPng, iconSvg } from './brand-icon.js';
import { MCP_TOOLS } from './mcp-tools.js';
import { buildOpenAPI } from './openapi.js';
import { creditsToUsd, PRICES } from './prices.js';
import { VERSION } from './version.js';

const ORIGIN = 'https://zaptoll.com';
const SUPPORT = 'support@zaptoll.com';
const OPERATOR = 'Selective Ventures LLC';

function esc(value) {
  return String(value).replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[ch]));
}

function layout({ title, description, path, body }) {
  const canonical = `${ORIGIN}${path}`;
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${esc(title)}</title>
  <meta name="description" content="${esc(description)}">
  <link rel="canonical" href="${canonical}">
  <meta property="og:title" content="${esc(title)}">
  <meta property="og:description" content="${esc(description)}">
  <meta property="og:url" content="${canonical}">
  <meta property="og:type" content="website">
  <meta property="og:image" content="${ORIGIN}/icon.png">
  <meta name="twitter:card" content="summary">
  <meta name="twitter:title" content="${esc(title)}">
  <meta name="twitter:description" content="${esc(description)}">
  <meta name="twitter:image" content="${ORIGIN}/icon.png">
  <link rel="icon" href="/favicon.ico" sizes="32x32">
  <link rel="icon" href="/icon.svg" type="image/svg+xml">
  <link rel="stylesheet" href="/styles.css">
</head>
<body>
  <header class="top">
    <a class="brand" href="/">
      <img src="/icon.svg" width="26" height="26" alt="">
      ZapToll
    </a>
    <nav>
      <a href="/docs">Docs</a>
      <a href="/pricing">Pricing</a>
      <a href="/#playground">Playground</a>
      <a href="/privacy">Privacy</a>
      <a href="/terms">Terms</a>
    </nav>
  </header>
  <main class="prose">
    ${body}
  </main>
  <footer>
    <span>ZapToll</span>
    <a href="/privacy">Privacy</a>
    <a href="/terms">Terms</a>
    <a href="mailto:${SUPPORT}">${SUPPORT}</a>
    <span>${esc(OPERATOR)}</span>
    <a class="glama-badge" href="https://glama.ai/mcp/connectors/com.zaptoll/mcp" rel="noopener"><img src="https://glama.ai/mcp/connectors/com.zaptoll/mcp/badges/score.svg" alt="ZapToll MCP server score on Glama" height="20" loading="lazy"><span>Listed on Glama</span></a>
  </footer>
</body>
</html>`;
}

function toolDocs() {
  return MCP_TOOLS.map((tool) => {
    const props = tool.inputSchema.properties || {};
    const required = new Set(tool.inputSchema.required || []);
    const params = Object.entries(props);
    const list = params.length
      ? `<ul>${params.map(([name, prop]) => {
        const bits = [prop.type, prop.format, required.has(name) ? 'required' : 'optional'].filter(Boolean).join(', ');
        const example = prop.examples ? ` Example: ${prop.examples[0]}.` : '';
        return `<li><code>${esc(name)}</code> (${esc(bits)}) — ${esc(prop.description || '')}${esc(example)}</li>`;
      }).join('')}</ul>`
      : '<p>No arguments. The Bearer key selects the wallet.</p>';
    return `<h2><code>${esc(tool.name)}</code></h2>
      <p><strong>${esc(tool.title)}</strong></p>
      <p>${esc(tool.description)}</p>
      ${list}`;
  }).join('\n');
}

function pageDocs() {
  const claude = `{
  "mcpServers": {
    "zaptoll": {
      "type": "http",
      "url": "${ORIGIN}/mcp",
      "headers": { "Authorization": "Bearer zt_live_YOUR_KEY" }
    }
  }
}`;
  const cursor = `{
  "mcpServers": {
    "zaptoll": {
      "url": "${ORIGIN}/mcp",
      "headers": { "Authorization": "Bearer zt_live_YOUR_KEY" }
    }
  }
}`;
  return layout({
    title: 'ZapToll docs: MCP tools, REST, and client setup',
    description: 'How to call ZapToll web_read, web_search, stock_quote, market_pulse, records_entity, page_screenshot, pdf_extract, property_lookup, and wallet_balance over MCP or REST. Connect Claude, Cursor, or any Streamable HTTP client.',
    path: '/docs',
    body: `<h1>Docs</h1>
<p>ZapToll is a pay-per-call MCP server for public web pages, web search, page screenshots, PDF text, US property address checks, delayed US stock quotes, crypto prices, and SEC filings. One credit is $0.001. A new key starts with a starter grant (5,000 credits, $5.00, unless this deployment overrides it). Failed upstream calls are refunded. A call you cannot afford returns HTTP 402 and does not change the balance.</p>
<p>Create a key with <code>POST /v1/keys</code>. Send it as <code>Authorization: Bearer zt_live_…</code>. The homepage playground mints one in the browser so you can try a call without a form.</p>
<p>The remote MCP endpoint is <code>POST ${ORIGIN}/mcp</code> (Streamable HTTP). <code>GET /mcp</code> returns 405 with <code>Allow: POST</code> because this server does not open an SSE stream on GET. <code>tools/list</code> does not require a key. <code>tools/call</code> does.</p>
<h2>Tools</h2>
${toolDocs()}
<h2>REST</h2>
<pre class="snippet">curl -s ${ORIGIN}/v1/keys -H 'content-type: application/json' -d '{"label":"agent"}'

curl -s ${ORIGIN}/v1/web/read \\
  -H "Authorization: Bearer zt_live_YOUR_KEY" \\
  -H 'content-type: application/json' \\
  -d '{"url":"https://example.com","max_chars":8000}'

curl -s "${ORIGIN}/v1/market/pulse?assets=BTC,ETH,SOL&amp;ticker=AAPL" \\
  -H "Authorization: Bearer zt_live_YOUR_KEY"

curl -s "${ORIGIN}/v1/web/search?q=model+context+protocol&amp;count=5" \\
  -H "Authorization: Bearer zt_live_YOUR_KEY"

curl -s "${ORIGIN}/v1/stocks/quote?tickers=AAPL,MSFT" \\
  -H "Authorization: Bearer zt_live_YOUR_KEY"

curl -s "${ORIGIN}/v1/records/entity?q=Apple%20Inc" \\
  -H "Authorization: Bearer zt_live_YOUR_KEY"

curl -s ${ORIGIN}/v1/wallet -H "Authorization: Bearer zt_live_YOUR_KEY"</pre>
<p>Machine-readable REST: <a href="/openapi.json">/openapi.json</a>. Live prices: <a href="/v1/pricing">/v1/pricing</a>.</p>
<h2>Claude</h2>
<p>Add a custom connector, or paste this into the Claude desktop MCP config. URL <code>${ORIGIN}/mcp</code>, transport Streamable HTTP, header <code>Authorization</code>.</p>
<pre class="snippet">${esc(claude)}</pre>
<h2>Cursor</h2>
<p>Paste this into <code>~/.cursor/mcp.json</code> or the project <code>.cursor/mcp.json</code>.</p>
<pre class="snippet">${esc(cursor)}</pre>
<h2>Generic MCP client</h2>
<pre class="snippet">curl -s ${ORIGIN}/mcp \\
  -H "Authorization: Bearer zt_live_YOUR_KEY" \\
  -H "Content-Type: application/json" \\
  -H "Accept: application/json, text/event-stream" \\
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"curl","version":"0"}}}'

curl -s ${ORIGIN}/mcp \\
  -H "Content-Type: application/json" \\
  -H "Accept: application/json, text/event-stream" \\
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}'</pre>
<p>A local stdio wrapper is <code>npm run mcp</code> with <code>ZAPTOLL_API_KEY</code> and <code>ZAPTOLL_BASE_URL</code>. The hosted server above is the one to list in a directory.</p>
<p>Questions: <a href="mailto:${SUPPORT}">${SUPPORT}</a>.</p>`,
  });
}

function pagePricing(starterCredits) {
  const rows = [
    ['web_read', 'POST /v1/web/read', PRICES.webRead.credits, 'Public URL to Markdown.'],
    ['market_pulse', 'GET /v1/market/pulse', PRICES.market.credits, 'Crypto USD prices and an optional thin SEC snapshot.'],
    ['web_search', 'GET /v1/web/search', PRICES.webSearch.credits, 'Web search: title, URL, and snippet for up to 10 results.'],
    ['stock_quote', 'GET /v1/stocks/quote', PRICES.stockQuote.credits, 'Delayed US stock quotes for up to 5 tickers.'],
    ['records_entity', 'GET /v1/records/entity', PRICES.records.credits, 'SEC filer profile and recent filings.'],
    ['page_screenshot', 'POST /v1/web/screenshot', PRICES.pageScreenshot.credits, 'Real-browser screenshot of a public page (JPEG or PNG).'],
    ['pdf_extract', 'POST /v1/pdf/extract', PRICES.pdfExtract.credits, 'Public PDF (up to 10 MB) to Markdown text, by page.'],
    ['property_lookup', 'GET /v1/property/lookup', PRICES.propertyLookup.credits, 'US address check: geocode, county and tract, FEMA flood zone, neighborhood home value, rent, and income.'],
    ['wallet_balance', 'GET /v1/wallet', 0, 'Credit balance. Free.'],
  ];
  const bodyRows = rows.map(([tool, path, credits, summary]) => `<tr><td><code>${esc(tool)}</code></td><td><code>${esc(path)}</code></td><td>${credits}</td><td>$${creditsToUsd(credits)}</td><td>${esc(summary)}</td></tr>`).join('');
  return layout({
    title: 'ZapToll pricing: pay per call, no monthly minimum',
    description: 'ZapToll prices: 5 credits to read or screenshot a page, 10 for a web search or an SEC filer, 20 to extract a PDF, 50 for a US property address check, 3 for a stock quote or a crypto market pulse, and free balance checks. 1 credit = $0.001.',
    path: '/pricing',
    body: `<h1>Pricing</h1>
<p>Prepaid credits. 1 credit = $0.001. No monthly minimum and no seats. You pay the posted price of a successful call. If the upstream fails, the credits are refunded. If the balance cannot cover the call, the API returns 402 and the balance stays the same.</p>
<p>A new key on this server starts with <strong>${starterCredits.toLocaleString('en-US')} credits ($${creditsToUsd(starterCredits)})</strong>. <a href="/v1/pricing">GET /v1/pricing</a> is the live figure.</p>
<table>
  <thead><tr><th>Tool</th><th>REST</th><th>Credits</th><th>USD</th><th>What you get</th></tr></thead>
  <tbody>${bodyRows}</tbody>
</table>
<h2>Adding credits</h2>
<p>Card checkout (Stripe) accepts $0.50 to $500 when the operator has configured it. Solana USDC accepts $0.50 to $5,000 and credits 1,000 credits per $1.00. <code>GET /v1/billing/usdc</code> returns the deposit address and the memo, which is your key id. The same transaction is credited once.</p>
<p>Operated by ${esc(OPERATOR)}. Billing questions: <a href="mailto:${SUPPORT}">${SUPPORT}</a>. Tool details are on <a href="/docs">the docs</a>.</p>`,
  });
}

function pagePrivacy() {
  return layout({
    title: 'ZapToll privacy policy',
    description: 'What Selective Ventures LLC collects when you use ZapToll prepaid API credits: key hashes, a usage ledger, rate-limit IPs, and payment references.',
    path: '/privacy',
    body: `<h1>Privacy</h1>
<p>Last updated December 13, 2026. ZapToll is a prepaid API-credits service operated by ${esc(OPERATOR)}. Contact <a href="mailto:${SUPPORT}">${SUPPORT}</a>.</p>
<p>We collect only what we need to run the meter, stop abuse, and credit a payment.</p>
<ul>
  <li><strong>API keys.</strong> When you create a key we show the secret once. After that we store a SHA-256 hash and a short prefix, plus the label you chose. We cannot show the raw key again.</li>
  <li><strong>Usage ledger.</strong> Each call records the time, endpoint, HTTP status, latency, credits, and balance afterward. That ledger is how you and we can see what a key spent.</li>
  <li><strong>IP addresses.</strong> We use the caller IP to rate-limit key creation and, on the hosted service, to apply the per-key limit. We do not sell IP addresses and we do not use them for advertising.</li>
  <li><strong>Payments.</strong> A card top-up stores the Stripe event id, the amount, and the key id so the same event is not credited twice. A USDC top-up stores the chain, the transaction id, the amount, and the key id from the memo. We do not take custody of a wallet seed, and we do not see your card number.</li>
  <li><strong>Pages you ask us to read.</strong> The URL and the extracted text are returned to that call. We do not build a public search index from pages we fetch for you.</li>
  <li><strong>Playground.</strong> The homepage stores the starter key in your browser's localStorage. We do not set a tracking cookie for that.</li>
</ul>
<p>We do not sell personal information. We share it with the infrastructure that runs the service (Cloudflare for the hosted API, Stripe if you pay by card, and the public sources you asked us to read: the page itself, Coinbase or CoinGecko, and SEC EDGAR) and when the law requires it.</p>
<p>We keep the ledger and key record while the key exists and as long as we need them for accounting, refunds, and abuse prevention. Email ${SUPPORT} if you want us to look up or delete the records for a key id you control. Deleting a key removes the ability to spend its balance.</p>
<p>ZapToll is not directed at children, and we do not knowingly collect information from children.</p>
<p>If this policy changes, the new text will be on this page with a new date.</p>`,
  });
}

function pageTerms() {
  return layout({
    title: 'ZapToll terms of service',
    description: 'Terms for ZapToll prepaid API credits, operated by Selective Ventures LLC. Pay per successful call. No monthly minimum.',
    path: '/terms',
    body: `<h1>Terms</h1>
<p>Last updated December 13, 2026. These terms are an agreement between you and ${esc(OPERATOR)} for ZapToll, the prepaid API at zaptoll.com. Questions: <a href="mailto:${SUPPORT}">${SUPPORT}</a>.</p>
<h2>The service</h2>
<p>ZapToll sells prepaid credits you spend on the tools listed on <a href="/pricing">the pricing page</a>. 1 credit = $0.001. There is no monthly minimum. A new key may include a starter grant. The grant amount is whatever <code>GET /v1/pricing</code> reports for that server, and we can change the grant for keys created later.</p>
<h2>Calls and refunds</h2>
<p>A successful call costs the posted number of credits. If the upstream source fails, we refund that call. If your balance cannot cover the price, we reject the call and do not change the balance. Validation errors, including blocked private URLs, are not charged. Credits are not cash, not a bank deposit, and not transferable to another key. Unused credits do not expire while the service is operating, and they are not redeemable for cash except where the law requires it.</p>
<h2>Payments</h2>
<p>Card top-ups, when enabled, run through Stripe for amounts from $0.50 to $500. Solana USDC top-ups, when a deposit address is configured, credit 1,000 credits per $1.00 for amounts from $0.50 to $5,000. You must put your key id in the transfer memo. A transaction is credited once. You are responsible for sending the right asset on the right network.</p>
<h2>Acceptable use</h2>
<p>Do not use ZapToll to reach private networks, to hammer the starter grant, or to disrupt the service. The web reader blocks loopback, link-local, and private addresses on purpose. Do not ask the service to fetch a URL you are not allowed to access. We may suspend a key that abuses rate limits or the starter grant. The rate limit is 60 calls per minute per key, and key creation is limited per IP.</p>
<h2>Data and uptime</h2>
<p>Prices, pages, and filings come from public sources: the URL you name, Coinbase, CoinGecko as a fallback, and SEC EDGAR. We do not promise that upstream data is complete, current, or fit for a trading or legal decision. The service is provided as available. We will try not to change a documented request shape without a note on <a href="/docs">the docs</a>.</p>
<h2>Liability</h2>
<p>To the extent the law allows, ${esc(OPERATOR)} is not liable for lost profits or upstream data, and our total liability related to the service is limited to the amount you paid us for credits in the three months before the claim. The starter grant is not a payment.</p>
<h2>Disputes</h2>
<p>Email ${SUPPORT} first. If we cannot resolve a dispute that way, it will be handled in a court that has jurisdiction over ${esc(OPERATOR)}. These terms do not name a venue we have not established in this document.</p>`,
  });
}

function landing({ path, title, description, heading, lede, body }) {
  return layout({
    title,
    description,
    path,
    body: `<h1>${esc(heading)}</h1><p>${lede}</p>${body}<p><a href="/docs">Read the docs</a> · <a href="/#playground">Try it in the playground</a> · <a href="/pricing">Pricing</a></p>`,
  });
}

function pageSec() {
  return landing({
    path: '/sec-filings-api-for-ai-agents',
    title: 'SEC filings API for AI agents | ZapToll',
    description: 'Look up a public company by name, CIK, or ticker. Addresses, SIC, and recent 10-K, 10-Q, 8-K, and Form 4 filings. 10 credits per call.',
    heading: 'SEC filings API for AI agents',
    lede: 'records_entity looks up one SEC filer and returns the profile an agent can cite: legal name, business and mailing addresses, SIC, CIK and tickers, and recent 10-K, 10-Q, 8-K, and Form 4 filings with archive URLs.',
    body: `<p>Price: ${PRICES.records.credits} credits ($${creditsToUsd(PRICES.records.credits)}) per successful lookup. Use it when the task is the filing record. For a live crypto price, or a five-filing snapshot attached to a quote, use market_pulse instead. To read the text of a filing URL this tool returns, pass that URL to web_read.</p>
<pre class="snippet">curl -s "${ORIGIN}/v1/records/entity?ticker=AAPL" \\
  -H "Authorization: Bearer zt_live_YOUR_KEY"</pre>
<p>The same lookup is the MCP tool <code>records_entity</code> at <code>${ORIGIN}/mcp</code>.</p>`,
  });
}

function pageScrape() {
  return landing({
    path: '/pay-per-call-web-scraping-mcp',
    title: 'Pay-per-call web scraping MCP | ZapToll',
    description: 'Read one public URL as Markdown from Claude, Cursor, or any MCP client. 5 credits per page. No monthly minimum. Private hosts are blocked.',
    heading: 'Pay-per-call web scraping MCP',
    lede: 'web_read fetches one public http(s) page and returns Markdown, the title, the meta description, links, and a word count. You pay 5 credits ($0.005) when the read succeeds.',
    body: `<p>There is no crawl queue and no monthly plan. Point the tool at a URL you already have. It refuses credentials in the URL, ports other than 80 and 443, and any host that resolves to a loopback, link-local, or private address. It follows at most three redirects and checks each hop.</p>
<pre class="snippet">curl -s ${ORIGIN}/v1/web/read \\
  -H "Authorization: Bearer zt_live_YOUR_KEY" \\
  -H 'content-type: application/json' \\
  -d '{"url":"https://example.com","max_chars":8000}'</pre>
<p>Connect Claude or Cursor to <code>${ORIGIN}/mcp</code> and call <code>web_read</code>. A short balance returns 402 and is not billed.</p>`,
  });
}

function pageCrypto() {
  return landing({
    path: '/crypto-price-mcp',
    title: 'Crypto price MCP for AI agents | ZapToll',
    description: 'BTC, ETH, SOL, and other USD prices for MCP clients, from Coinbase with a CoinGecko fallback. 3 credits per call. Optional SEC ticker snapshot.',
    heading: 'Crypto price MCP',
    lede: 'market_pulse quotes up to eight USD crypto pairs. Coinbase is the first source and CoinGecko is the fallback. Omit the arguments and it quotes BTC, ETH, and SOL.',
    body: `<p>Price: ${PRICES.market.credits} credits ($${creditsToUsd(PRICES.market.credits)}) per successful call. Pass <code>ticker</code> only when you also want a thin SEC snapshot (CIK, SIC, five filings). A full filer profile is records_entity, not this tool. These quotes are not a trading recommendation.</p>
<pre class="snippet">curl -s "${ORIGIN}/v1/market/pulse?assets=BTC,ETH,SOL" \\
  -H "Authorization: Bearer zt_live_YOUR_KEY"</pre>
<p>MCP name: <code>market_pulse</code>. Endpoint: <code>${ORIGIN}/mcp</code>.</p>`,
  });
}

function pageSearch() {
  return landing({
    path: '/web-search-api-for-ai-agents',
    title: 'Web search API for AI agents | ZapToll',
    description: 'Search the web from Claude, Cursor, or any MCP client. Title, URL, and snippet for up to 10 results. 10 credits ($0.01) per search, prepaid, no monthly minimum.',
    heading: 'Web search API for AI agents',
    lede: 'web_search takes a query and returns up to 10 clean results, each with a title, URL, and snippet. You pay 10 credits ($0.010) when the search succeeds. A search that errors or finds nothing is not charged.',
    body: `<p>Use it when you do not have a URL yet. Pass a result URL to <code>web_read</code> to get the full page as Markdown. Results are cached for 60 seconds, so a repeated query is fast.</p>
<pre class="snippet">curl -s "${ORIGIN}/v1/web/search?q=model+context+protocol&amp;count=5" \\
  -H "Authorization: Bearer zt_live_YOUR_KEY"</pre>
<p>MCP name: <code>web_search</code>. Endpoint: <code>${ORIGIN}/mcp</code>.</p>`,
  });
}

function pageStocks() {
  return landing({
    path: '/stock-quote-mcp',
    title: 'Stock quote MCP for AI agents | ZapToll',
    description: 'Delayed US stock quotes for MCP clients: price, change, day range, volume, and timestamp for up to 5 tickers. 3 credits per call.',
    heading: 'Stock quote MCP',
    lede: 'stock_quote returns price, change, percent change, open, day high and low, previous close, volume, and the market timestamp for up to five US tickers in one call. Quotes are delayed up to 15 minutes and cached for 30 seconds. They are not investment advice.',
    body: `<p>Price: ${PRICES.stockQuote.credits} credits ($${creditsToUsd(PRICES.stockQuote.credits)}) per successful call, whatever the number of tickers. Unknown tickers come back as warnings. For crypto, use <code>market_pulse</code>. For a company's filings, use <code>records_entity</code>.</p>
<pre class="snippet">curl -s "${ORIGIN}/v1/stocks/quote?tickers=AAPL,MSFT" \\
  -H "Authorization: Bearer zt_live_YOUR_KEY"</pre>
<p>MCP name: <code>stock_quote</code>. Endpoint: <code>${ORIGIN}/mcp</code>.</p>`,
  });
}

function serverCard() {
  return {
    $schema: 'https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json',
    name: 'com.zaptoll/mcp',
    title: 'ZapToll',
    version: VERSION,
    description: 'Pay-per-call MCP server for public web pages, web search, delayed US stock quotes, crypto prices, and SEC filings. Prepaid credits, no monthly minimum.',
    websiteUrl: ORIGIN,
    documentationUrl: `${ORIGIN}/docs`,
    privacyPolicyUrl: `${ORIGIN}/privacy`,
    termsOfServiceUrl: `${ORIGIN}/terms`,
    contactEmail: SUPPORT,
    icons: [
      { src: `${ORIGIN}/icon.svg`, mimeType: 'image/svg+xml', sizes: ['any'] },
      { src: `${ORIGIN}/icon.png`, mimeType: 'image/png', sizes: ['32x32'] },
    ],
    remotes: [
      {
        type: 'streamable-http',
        url: `${ORIGIN}/mcp`,
        supportedProtocolVersions: ['2024-11-05', '2025-03-26', '2025-06-18'],
        headers: [
          {
            name: 'Authorization',
            description: 'Bearer API key from POST /v1/keys. Send the value as "Bearer zt_live_…".',
            isRequired: true,
            isSecret: true,
          },
        ],
      },
    ],
    transport: {
      type: 'streamable-http',
      url: `${ORIGIN}/mcp`,
    },
    authentication: {
      required: true,
      schemes: ['bearer'],
    },
    serverInfo: {
      name: 'com.zaptoll/mcp',
      title: 'ZapToll',
      version: VERSION,
    },
  };
}

const HTML_PATHS = {
  '/docs': pageDocs,
  '/pricing': pagePricing,
  '/privacy': pagePrivacy,
  '/terms': pageTerms,
  '/sec-filings-api-for-ai-agents': pageSec,
  '/pay-per-call-web-scraping-mcp': pageScrape,
  '/crypto-price-mcp': pageCrypto,
  '/web-search-api-for-ai-agents': pageSearch,
  '/stock-quote-mcp': pageStocks,
};

function llmsTxt() {
  return `# ZapToll

> Pay-per-call MCP server for public web pages, web search, delayed US stock quotes, crypto prices, and SEC filings. Operated by ${OPERATOR}. 1 credit = $0.001. No monthly minimum. Support: ${SUPPORT}.

The MCP endpoint is POST ${ORIGIN}/mcp (Streamable HTTP). Send Authorization: Bearer zt_live_…. Create a key with POST ${ORIGIN}/v1/keys. GET /mcp returns 405 with Allow: POST.

## Docs

- [Tool and client docs](${ORIGIN}/docs): per-tool reference, REST, and Claude, Cursor, and generic MCP setup
- [Pricing](${ORIGIN}/pricing): credit prices and the starter grant
- [Privacy](${ORIGIN}/privacy): what the prepaid API stores
- [Terms](${ORIGIN}/terms): prepaid credit terms
- [OpenAPI](${ORIGIN}/openapi.json): REST API, OpenAPI 3.1
- [MCP server card](${ORIGIN}/.well-known/mcp/server-card.json): name com.zaptoll/mcp, Streamable HTTP, Bearer auth

## Tools

- web_read: one public URL to Markdown. ${PRICES.webRead.credits} credits.
- web_search: web search results (title, URL, snippet). ${PRICES.webSearch.credits} credits.
- stock_quote: delayed US stock quotes for up to 5 tickers. ${PRICES.stockQuote.credits} credits.
- market_pulse: crypto USD prices and an optional thin SEC snapshot. ${PRICES.market.credits} credits.
- records_entity: SEC filer profile and recent filings. ${PRICES.records.credits} credits.
- page_screenshot: real-browser screenshot of a public page. ${PRICES.pageScreenshot.credits} credits.
- pdf_extract: public PDF to Markdown text, by page. ${PRICES.pdfExtract.credits} credits.
- property_lookup: US address check with FEMA flood zone and census neighborhood figures. ${PRICES.propertyLookup.credits} credits.
- wallet_balance: credit balance for this key. Free.

## Topics

- [SEC filings API for AI agents](${ORIGIN}/sec-filings-api-for-ai-agents)
- [Pay-per-call web scraping MCP](${ORIGIN}/pay-per-call-web-scraping-mcp)
- [Crypto price MCP](${ORIGIN}/crypto-price-mcp)
- [Web search API for AI agents](${ORIGIN}/web-search-api-for-ai-agents)
- [Stock quote MCP](${ORIGIN}/stock-quote-mcp)
`;
}

function sitemapXml() {
  const paths = ['/', '/docs', '/pricing', '/privacy', '/terms', '/sec-filings-api-for-ai-agents', '/pay-per-call-web-scraping-mcp', '/crypto-price-mcp', '/web-search-api-for-ai-agents', '/stock-quote-mcp', '/openapi.json', '/llms.txt'];
  const urls = paths.map((path) => `  <url><loc>${ORIGIN}${path}</loc><lastmod>2026-12-13</lastmod></url>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls}
</urlset>
`;
}

function robotsTxt() {
  return `User-agent: *
Allow: /

Sitemap: ${ORIGIN}/sitemap.xml
`;
}

export function renderSite(pathname, { starterCredits = 5000 } = {}) {
  if (pathname === '/openapi.json') {
    return {
      contentType: 'application/json; charset=utf-8',
      cacheControl: 'public, max-age=3600',
      body: JSON.stringify(buildOpenAPI(starterCredits), null, 2),
    };
  }
  if (pathname === '/.well-known/mcp/server-card.json') {
    return {
      contentType: 'application/json; charset=utf-8',
      cacheControl: 'public, max-age=3600',
      body: JSON.stringify(serverCard(), null, 2),
    };
  }
  if (pathname === '/llms.txt') {
    return { contentType: 'text/plain; charset=utf-8', cacheControl: 'public, max-age=3600', body: llmsTxt() };
  }
  if (pathname === '/sitemap.xml') {
    return { contentType: 'application/xml; charset=utf-8', cacheControl: 'public, max-age=3600', body: sitemapXml() };
  }
  if (pathname === '/robots.txt') {
    return { contentType: 'text/plain; charset=utf-8', cacheControl: 'public, max-age=3600', body: robotsTxt() };
  }
  if (pathname === '/icon.svg' || pathname === '/favicon.svg') {
    return { contentType: 'image/svg+xml', cacheControl: 'public, max-age=86400', body: iconSvg };
  }
  if (pathname === '/icon.png') {
    return { contentType: 'image/png', cacheControl: 'public, max-age=86400', body: iconPng };
  }
  if (pathname === '/favicon.ico') {
    return { contentType: 'image/x-icon', cacheControl: 'public, max-age=86400', body: faviconIco };
  }
  const render = HTML_PATHS[pathname];
  if (!render) return null;
  const body = pathname === '/pricing' ? render(starterCredits) : render();
  return { contentType: 'text/html; charset=utf-8', cacheControl: 'public, max-age=300', body };
}
