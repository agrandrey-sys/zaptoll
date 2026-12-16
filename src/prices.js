import { HttpError } from './errors.js';

/** 1 credit = $0.001 */
export const CREDIT_VALUE_USD = '0.001';

export const PRICES = {
  webRead: {
    id: 'web.read',
    method: 'POST',
    path: '/v1/web/read',
    credits: 5,
    summary: 'Fetch a public page and return clean Markdown, title, links, and word count.',
  },
  market: {
    id: 'market.pulse',
    method: 'GET',
    path: '/v1/market/pulse',
    credits: 3,
    summary: 'Live crypto prices (Coinbase, CoinGecko fallback) and an SEC equity snapshot.',
  },
  records: {
    id: 'records.entity',
    method: 'GET',
    path: '/v1/records/entity',
    credits: 10,
    summary: 'Public company profile: address, SIC, and recent 10-K, 10-Q, 8-K, and Form 4 filings.',
  },
  webSearch: {
    id: 'web.search',
    method: 'GET',
    path: '/v1/web/search',
    credits: 10,
    summary: 'Web search: up to 10 results with title, URL, and snippet.',
  },
  stockQuote: {
    id: 'stock.quote',
    method: 'GET',
    path: '/v1/stocks/quote',
    credits: 3,
    summary: 'Delayed US stock quotes: price, change, day range, volume, and timestamp for up to 5 tickers.',
  },
  pageScreenshot: {
    id: 'web.screenshot',
    method: 'POST',
    path: '/v1/web/screenshot',
    credits: 5,
    summary: 'Render a public page in a real browser and return a JPEG or PNG screenshot (base64).',
  },
  pdfExtract: {
    id: 'pdf.extract',
    method: 'POST',
    path: '/v1/pdf/extract',
    credits: 20,
    summary: 'Download a public PDF (up to 10 MB) and return its text as Markdown, with page count and metadata.',
  },
  propertyLookup: {
    id: 'property.lookup',
    method: 'GET',
    path: '/v1/property/lookup',
    credits: 50,
    summary: 'US address check: normalized address, coordinates, county and census tract, FEMA flood zone, and neighborhood home value, rent, and income.',
  },
  cryptoQuote: { id: 'crypto.quote', method: 'GET', path: '/v1/crypto/quote', credits: 3, summary: 'Crypto quotes from Coinbase: price, bid, ask, 24h change, high, low and volume for up to 10 coins.' },
  companyFinancials: { id: 'sec.financials', method: 'GET', path: '/v1/sec/financials', credits: 10, summary: 'Company financials from SEC XBRL: revenue, net income, EPS, cash flow, assets, liabilities and equity by year or quarter.' },
  secSearch: { id: 'sec.search', method: 'GET', path: '/v1/sec/search', credits: 10, summary: 'Full-text search of SEC EDGAR filings since 2001, with form, date and document links.' },
  economicIndicator: { id: 'economy.indicator', method: 'GET', path: '/v1/economy/indicator', credits: 3, summary: 'US economic data from FRED: rates, Treasury yields, mortgage rates, CPI inflation, unemployment, payrolls, GDP and more.' },
  fxRate: { id: 'fx.rate', method: 'GET', path: '/v1/fx/rate', credits: 3, summary: 'Currency exchange rates (European Central Bank reference rates), latest or historical since 1999.' },
  weatherForecast: { id: 'weather.forecast', method: 'GET', path: '/v1/weather/forecast', credits: 3, summary: 'US weather forecast and active alerts from the National Weather Service for an address or coordinates.' },
  floodZone: { id: 'property.flood_zone', method: 'GET', path: '/v1/property/flood-zone', credits: 10, summary: 'FEMA flood zone for a US address or coordinates, with what the zone means for insurance.' },
  fireZone: { id: 'property.fire_zone', method: 'GET', path: '/v1/property/fire-zone', credits: 10, summary: 'Wildfire risk for a US address: FEMA National Risk Index wildfire rating, plus the CAL FIRE hazard zone in California.' },
  propertyRisk: { id: 'property.risk', method: 'GET', path: '/v1/property/risk', credits: 20, summary: 'All-hazard risk for a US address: FEMA National Risk Index ratings for 18 hazards, flood zone, and CAL FIRE zone in California.' },
  insuranceEstimate: { id: 'property.insurance_estimate', method: 'GET', path: '/v1/property/insurance-estimate', credits: 25, summary: 'Estimated homeowners, renters and flood insurance cost range for a US address (an estimate, not a quote).' },
  areaDemographics: { id: 'area.demographics', method: 'GET', path: '/v1/area/demographics', credits: 10, summary: 'Census demographics for a ZIP code, county or state: population, income, poverty, unemployment, education, home values and rents.' },
  insiderTrades: { id: 'sec.insider_trades', method: 'GET', path: '/v1/sec/insider-trades', credits: 10, summary: 'Recent insider buys and sells from SEC Form 4 filings, for one ticker or the whole market, with who traded, shares, price and value.' },
  earningsCalendar: { id: 'sec.earnings_calendar', method: 'GET', path: '/v1/sec/earnings-calendar', credits: 5, summary: 'Past earnings release dates from SEC 8-K filings and an estimated next earnings date for up to 5 tickers.' },
  buildingPermits: { id: 'housing.building_permits', method: 'GET', path: '/v1/housing/building-permits', credits: 5, summary: 'New housing units permitted in a county, metro or city: latest month, year to date and change from a year ago (Census Building Permits Survey).' },
  zipHousingTrends: { id: 'housing.zip_trends', method: 'GET', path: '/v1/housing/zip-trends', credits: 5, summary: 'Home price index changes (FHFA) and 5- and 10-year home value and rent trends (Census) for a ZIP code.' },
  pageRead: { id: 'web.page', method: 'GET', path: '/v1/web/page', credits: 2, summary: 'Cheapest page reader: clean text and Markdown from a public URL, obeying robots.txt.' },
  tokenVerdict: { id: 'crypto.verdict', method: 'GET', path: '/v1/crypto/token-verdict', credits: 20, summary: 'Pre-trade risk grade (A to F) for a Solana or EVM token or wallet, with plain reasons. A risk signal, not advice.' },
  customerPanel120: { id: 'fieldpanel.panel_120', method: 'POST', path: '/v1/fieldpanel/customer-panel-test-120', credits: 5000, summary: 'Synthetic customer panel of 120 personas. Test mode signs mode test and is refused on zaptoll.com. Live mode signs mode live. Charged only when Fieldpanel returns HTTP 200; any other result is refunded.' },
  customerPanel360: { id: 'fieldpanel.panel_360', method: 'POST', path: '/v1/fieldpanel/customer-panel-test-360', credits: 12000, summary: 'Synthetic customer panel of 360 personas. Test mode signs mode test and is refused on zaptoll.com. Live mode signs mode live. Charged only when Fieldpanel returns HTTP 200; any other result is refunded.' },
  customerPanel960: { id: 'fieldpanel.panel_960', method: 'POST', path: '/v1/fieldpanel/customer-panel-test-960', credits: 25000, summary: 'Synthetic customer panel of 960 personas. Test mode signs mode test and is refused on zaptoll.com. Live mode signs mode live. Charged only when Fieldpanel returns HTTP 200; any other result is refunded.' },
  slipcheck: { id: 'slipcheck.check', method: 'POST', path: '/v1/slipcheck', credits: 30, summary: 'One receipt check at 30 credits ($0.03). Test mode signs mode test. Live mode leaves this tool off unless SLIPCHECK_LIVE=true. Charged only on HTTP 200; any other result is refunded.' },
};

export const MAX_GRANT_CREDITS = 10_000_000;
export const MAX_BALANCE_CREDITS = 100_000_000;

export function creditsToUsd(credits) {
  const sign = credits < 0 ? '-' : '';
  const abs = Math.abs(credits);
  const whole = Math.floor(abs / 1000);
  const frac = String(abs % 1000).padStart(3, '0');
  return `${sign}${whole}.${frac}`;
}

export function usdToCredits(amount) {
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0) {
    throw new HttpError(400, 'invalid_amount', 'amount_usd must be a positive number.');
  }
  const credits = Math.round(amount * 1000);
  if (credits < 1 || Math.abs(amount * 1000 - credits) > 0.01) {
    throw new HttpError(400, 'invalid_amount', 'amount_usd must be a multiple of $0.001.');
  }
  if (credits > MAX_GRANT_CREDITS) {
    throw new HttpError(400, 'invalid_amount', `amount_usd cannot exceed $${creditsToUsd(MAX_GRANT_CREDITS)}.`);
  }
  return credits;
}

export function wholeCents(amount) {
  const cents = Math.round(amount * 100);
  if (!Number.isFinite(amount) || Math.abs(amount * 100 - cents) > 0.001) {
    throw new HttpError(400, 'invalid_amount', 'Card checkout amounts must be whole cents.');
  }
  return cents;
}

export function pricingDocument(starterCredits) {
  return {
    object: 'pricing',
    currency: 'USD',
    credit_value_usd: CREDIT_VALUE_USD,
    minimum_monthly_usd: '0.000',
    starter_grant: {
      credits: starterCredits,
      usd: creditsToUsd(starterCredits),
    },
    tools: Object.values(PRICES).map((tool) => ({
      id: tool.id,
      method: tool.method,
      path: tool.path,
      credits: tool.credits,
      usd: creditsToUsd(tool.credits),
      summary: tool.summary,
    })),
    billing_notes: [
      'Credits are reserved before the upstream call and refunded when the upstream fails.',
      'Validation errors, including SSRF blocks, are not charged.',
      'A 402 is returned when the balance cannot cover the call. The balance is unchanged.',
    ],
  };
}
