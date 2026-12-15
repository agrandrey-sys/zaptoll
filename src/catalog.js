import { creditsToUsd, PRICES } from './prices.js';
import { SAMPLES } from './samples.js';

/**
 * One source of truth for the capability menu, daily workflows and the comparison table.
 * Sample outputs are real responses captured on MEASURED_ON (trimmed). Timings are end-to-end
 * single runs from our own test machine on that day, network included. They are not guarantees.
 */
export const MEASURED_ON = 'December 14, 2026';

const pick = (obj, keys) => Object.fromEntries(keys.filter((k) => obj && k in obj).map((k) => [k, obj[k]]));

export const TOOL_CARDS = [
  {
    tool: 'stock_quote',
    name: 'Stock quotes',
    plain: 'Price, daily change, day range and volume for up to 5 US stocks or ETFs in one call. Delayed up to 15 minutes.',
    useFor: 'a current stock or ETF price',
    input: { tickers: 'NVDA,AAPL,MSFT' },
    output: { quotes: (SAMPLES.stock.quotes || []).slice(0, 1) },
    priceKey: 'stockQuote',
    measured: '0.4–0.5 s',
    rest: 'GET /v1/stocks/quote?tickers=NVDA,AAPL,MSFT',
    page: '/stock-quote-mcp',
  },
  {
    tool: 'market_pulse',
    name: 'Crypto prices',
    plain: 'USD prices and 24-hour change for up to 8 coins (Coinbase first, CoinGecko as backup). Add a stock ticker for a quick SEC snapshot.',
    useFor: 'a crypto price',
    input: { assets: 'BTC,ETH,SOL' },
    output: { crypto: [{ symbol: 'BTC', pair: 'BTC-USD', price_usd: '45718.5', change_24h_pct: -4.38, source: 'coinbase' }] },
    priceKey: 'market',
    measured: '0.4 s',
    rest: 'GET /v1/market/pulse?assets=BTC,ETH,SOL',
    page: '/crypto-price-mcp',
  },
  {
    tool: 'web_search',
    name: 'Web search',
    plain: 'Search the web and get up to 10 results, each with a title, link and short snippet. Empty or failed searches are free.',
    useFor: 'finding pages, news, docs or sources',
    input: { query: 'NVIDIA quarterly results revenue', count: 3 },
    output: { provider: SAMPLES.searchStock.provider, results: (SAMPLES.searchStock.results || []).slice(0, 1) },
    priceKey: 'webSearch',
    measured: '0.5–1.0 s',
    rest: 'GET /v1/web/search?q=NVIDIA+quarterly+results&count=3',
    page: '/web-search-api-for-ai-agents',
  },
  {
    tool: 'web_read',
    name: 'Read a web page',
    plain: 'Turn one public web page into clean text (Markdown) with its title, description and links. Private addresses are blocked.',
    useFor: 'reading a page you already have a link to',
    input: { url: 'https://example.com' },
    output: { final_url: 'https://example.com/', title: 'Example Domain', markdown: 'This domain is for use in documentation examples without needing permission. …', word_count: 25, truncated: false },
    priceKey: 'webRead',
    measured: '0.35–0.45 s',
    rest: 'POST /v1/web/read {"url":"https://example.com"}',
    page: '/pay-per-call-web-scraping-mcp',
  },
  {
    tool: 'pdf_extract',
    name: 'Read a PDF',
    plain: 'Download a public PDF (up to 10 MB) and get its text page by page, plus title, author and dates.',
    useFor: 'reports, filings, contracts and papers you have a link to',
    input: { url: 'https://www.sec.gov/files/formd.pdf', max_chars: 1500 },
    output: pick(SAMPLES.pdf, ['url', 'bytes', 'pages', 'metadata', 'truncated']),
    priceKey: 'pdfExtract',
    measured: '1.3–1.8 s (15-page, 2.2 MB PDF)',
    rest: 'POST /v1/pdf/extract {"url":"https://…/file.pdf"}',
    page: null,
  },
  {
    tool: 'page_screenshot',
    name: 'Page screenshot',
    plain: 'Open a public page in a real Chrome browser and return a picture of it (JPEG or PNG, full page up to 6000 px tall).',
    useFor: 'seeing how a page looks: layout, charts, visual proof',
    input: { url: 'https://example.com', full_page: false },
    output: { mime_type: 'image/jpeg', width: 1280, height: 800, bytes: 53208, title: 'Example Domain', image: '(returned as an MCP image, or image_base64 over REST)' },
    priceKey: 'pageScreenshot',
    measured: '2.0–2.5 s',
    rest: 'POST /v1/web/screenshot {"url":"https://example.com"}',
    page: null,
  },
  {
    tool: 'records_entity',
    name: 'SEC company records',
    plain: 'Official record of a US public company by name, ticker or CIK: legal name, addresses, industry code and recent 10-K, 10-Q, 8-K and Form 4 filings with links.',
    useFor: 'a company\'s official filings and profile',
    input: { ticker: 'NVDA' },
    output: (() => { const m = (SAMPLES.records.matches || [])[0] || {}; return { matches: [{ ...pick(m, ['name', 'entity_id', 'jurisdiction', 'industry']), filings: (m.filings || []).slice(0, 1) }] }; })(),
    priceKey: 'records',
    measured: '0.8–1.3 s',
    rest: 'GET /v1/records/entity?ticker=NVDA',
    page: '/sec-filings-api-for-ai-agents',
  },
  {
    tool: 'property_lookup',
    name: 'US property check',
    plain: 'Check a US street address: the official matched address, location, county, FEMA flood zone, and neighborhood medians for home value, rent and income. No owner names, sale history or valuations.',
    useFor: 'verifying an address, flood risk and the neighborhood',
    input: { address: '233 S Wacker Dr, Chicago, IL 60606' },
    output: { ...pick(SAMPLES.propChicago, ['matched_address']), flood: pick(SAMPLES.propChicago.flood || {}, ['zone', 'zone_subtype', 'special_flood_hazard_area']), neighborhood: pick(SAMPLES.propChicago.neighborhood || {}, ['median_home_value_usd', 'median_gross_rent_usd', 'median_household_income_usd']) },
    priceKey: 'propertyLookup',
    measured: '1.2–1.4 s',
    rest: 'GET /v1/property/lookup?address=233+S+Wacker+Dr,+Chicago,+IL+60606',
    page: '/property-due-diligence-agent',
  },
  {
    tool: 'wallet_balance',
    name: 'Balance check',
    plain: 'How much credit your key has left. Free, so an agent can check before it spends.',
    useFor: 'checking what the key can still pay for',
    input: {},
    output: { balance_credits: 4995, balance_usd: '4.995', credit_value_usd: '0.001' },
    priceKey: null,
    measured: '0.3 s',
    rest: 'GET /v1/wallet',
    page: null,
  },
];

export function cardCredits(card) {
  return card.priceKey ? PRICES[card.priceKey].credits : 0;
}

export function priceText(credits) {
  return credits === 0 ? 'free' : credits + ' credits ($' + creditsToUsd(credits) + ')';
}

const c = (key) => PRICES[key].credits;

export const WORKFLOWS = [
  {
    id: 'morning-brief',
    name: 'Morning market brief',
    plain: 'Prices for your watchlist, the crypto backdrop, then the biggest mover\'s latest SEC filing and the news behind the move.',
    steps: [['stock_quote', 'up to 5 tickers'], ['market_pulse', 'BTC, ETH'], ['records_entity', 'biggest mover'], ['web_search', 'news on the mover']],
    credits: c('stockQuote') + c('market') + c('records') + c('webSearch'),
    cadence: 'once a day',
    runsPerDay: 1,
    guide: '/guides/stock-watchlist-agent-mcp',
  },
  {
    id: 'watchlist-alerts',
    name: 'Watchlist alerts',
    plain: 'Check 5 stocks and your coins every hour while the US market is open, and alert only on big moves.',
    steps: [['stock_quote', '5 tickers'], ['market_pulse', 'your coins']],
    credits: c('stockQuote') + c('market'),
    cadence: 'hourly, 7 checks per trading day',
    runsPerDay: 7,
    guide: '/guides/stock-watchlist-agent-mcp',
  },
  {
    id: 'sec-check',
    name: 'SEC filing check',
    plain: 'Look up each company you follow and flag new 10-K, 10-Q, 8-K or insider (Form 4) filings since yesterday.',
    steps: [['records_entity', 'one per company']],
    credits: c('records'),
    cadence: 'daily, per company (10 companies = 10 runs)',
    runsPerDay: 10,
    guide: '/stock-research-agent',
  },
  {
    id: 'property-lead',
    name: 'Property due diligence on a new lead',
    plain: 'Verify the address, check the FEMA flood zone and neighborhood numbers, then search for public context. Optionally read a PDF like a listing sheet.',
    steps: [['property_lookup', 'the address'], ['web_search', 'public context']],
    credits: c('propertyLookup') + c('webSearch'),
    cadence: 'per lead',
    runsPerDay: 1,
    guide: '/property-due-diligence-agent',
  },
  {
    id: 'research',
    name: 'Research with sources',
    plain: 'Search, read the two best pages, read the PDF report, and take one screenshot as visual proof.',
    steps: [['web_search', 'find sources'], ['web_read', 'two pages'], ['pdf_extract', 'the report'], ['page_screenshot', 'visual proof']],
    credits: c('webSearch') + 2 * c('webRead') + c('pdfExtract') + c('pageScreenshot'),
    cadence: 'per question',
    runsPerDay: 1,
    guide: '/guides',
  },
];

/**
 * Honest comparison: facts quoted from each company's public pricing page on CHECKED_ON, linked.
 * We do not claim speed numbers for other services because we did not measure them.
 */
export const CHECKED_ON = 'December 14, 2026';
export const COMPARE = [
  { name: 'ZapToll', url: '/pricing', covers: 'Web search, web pages, PDFs, screenshots, US stock quotes, crypto prices, SEC filings, US property checks', search: '$0.010 per search', key: 'One POST request, no account, no card. $5 free.' },
  { name: 'Tavily', url: 'https://docs.tavily.com/documentation/api-credits', covers: 'Web search, extract, crawl and map', search: '1 credit per basic search; pay-as-you-go $0.008 per credit', key: '1,000 free credits a month' },
  { name: 'Exa', url: 'https://exa.ai/pricing', covers: 'Web search, contents, answers, monitors, agents', search: 'From $4 per 1,000 requests', key: 'Key from their dashboard; new accounts start with free credits' },
  { name: 'You.com', url: 'https://you.com/business/pricing', covers: 'Web search and related APIs', search: 'See their pricing page', key: '$100 free credit to get started' },
  { name: 'Keenable', url: 'https://docs.keenable.ai/pricing', covers: 'Web search, fetch, monitors', search: 'Free without a key (per-IP limits); with a key 100,000 free a month, then $4 per 1,000', key: 'Search works with no key' },
  { name: 'Crustdata', url: 'https://docs.crustdata.com/general/pricing', covers: 'Company and people data', search: 'Credit-based; not a web search API', key: 'Credits, valid 12 months' },
];
