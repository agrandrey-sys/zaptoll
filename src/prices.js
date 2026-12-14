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
