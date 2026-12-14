import { cacheGet, cacheSet } from './cache.js';
import { HttpError } from './errors.js';
import { fetchJson } from './upstream.js';

export const QUOTE_TTL_MS = 30_000;
export const MAX_QUOTE_TICKERS = 5;
export const QUOTE_NOTE = 'Prices are delayed up to 15 minutes and cached for up to 30 seconds. For information only, not investment advice.';

const TICKER_RE = /^[A-Z][A-Z0-9]{0,6}([.\-][A-Z0-9]{1,2})?$/;

/** Accepts "AAPL,MSFT", ["AAPL","MSFT"], or a single ticker. Returns unique upper-case symbols (BRK.B becomes BRK-B). */
export function parseTickers(raw) {
  const parts = Array.isArray(raw) ? raw : String(raw ?? '').split(/[,\s]+/);
  const out = [];
  for (const part of parts) {
    const symbol = String(part ?? '').trim().toUpperCase();
    if (!symbol) continue;
    if (!TICKER_RE.test(symbol)) throw new HttpError(400, 'invalid_query', `Invalid ticker: ${symbol.slice(0, 12)}. Use US tickers such as AAPL or BRK-B.`);
    const normalized = symbol.replace('.', '-');
    if (!out.includes(normalized)) out.push(normalized);
  }
  if (!out.length) throw new HttpError(400, 'invalid_query', 'tickers is required. Example: AAPL,MSFT.');
  if (out.length > MAX_QUOTE_TICKERS) throw new HttpError(400, 'invalid_query', `Ask for at most ${MAX_QUOTE_TICKERS} tickers per call.`);
  return out;
}

function num(value) {
  const n = typeof value === 'string' ? Number(value) : value;
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
}

function round(value, places = 4) {
  if (value == null) return null;
  const f = 10 ** places;
  return Math.round(value * f) / f;
}

function build(symbol, f) {
  const price = num(f.price);
  if (price == null) return null;
  const prev = num(f.previous_close);
  const change = f.change != null ? num(f.change) : prev != null ? price - prev : null;
  const pct = f.change_pct != null ? num(f.change_pct) : change != null && prev ? (change / prev) * 100 : null;
  return {
    symbol,
    name: f.name || null,
    price: round(price),
    change: round(change),
    change_pct: round(pct, 2),
    open: round(num(f.open)),
    day_high: round(num(f.day_high)),
    day_low: round(num(f.day_low)),
    previous_close: round(prev),
    volume: num(f.volume),
    currency: f.currency || 'USD',
    exchange: f.exchange || null,
    market_time: Number.isFinite(f.time) && f.time > 0 ? new Date(f.time * 1000).toISOString() : null,
    delayed: true,
    source: f.source,
  };
}

const YAHOO_HOSTS = ['query1.finance.yahoo.com', 'query2.finance.yahoo.com'];

async function yahooChart(symbol, fetchImpl) {
  let lastError = null;
  for (const host of YAHOO_HOSTS) {
    try {
      return await fetchJson(
        `https://${host}/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1d&range=1d`,
        fetchImpl,
        { headers: { 'user-agent': 'Mozilla/5.0 (compatible; ZapTollBot/1.0; +https://zaptoll.com)', accept: 'application/json' } },
      );
    } catch (err) {
      lastError = lastError || err;
      if (err instanceof HttpError && err.status === 404) throw err;
    }
  }
  throw lastError;
}

async function yahooQuote(symbol, fetchImpl) {
  const payload = await yahooChart(symbol, fetchImpl);
  const meta = payload?.chart?.result?.[0]?.meta;
  if (!meta) return null;
  return build(symbol, {
    name: meta.longName || meta.shortName,
    price: meta.regularMarketPrice,
    previous_close: meta.chartPreviousClose ?? meta.previousClose,
    day_high: meta.regularMarketDayHigh,
    day_low: meta.regularMarketDayLow,
    volume: meta.regularMarketVolume,
    currency: meta.currency,
    exchange: meta.fullExchangeName || meta.exchangeName,
    time: meta.regularMarketTime,
    source: 'yahoo_finance',
  });
}

async function finnhubQuote(symbol, fetchImpl, token) {
  const q = await fetchJson(
    `https://finnhub.io/api/v1/quote?symbol=${encodeURIComponent(symbol)}&token=${encodeURIComponent(token)}`,
    fetchImpl,
  );
  if (!q || !num(q.c)) return null; // Finnhub returns zeros for an unknown symbol
  return build(symbol, {
    price: q.c,
    change: q.d,
    change_pct: q.dp,
    open: q.o,
    day_high: q.h,
    day_low: q.l,
    previous_close: q.pc,
    volume: null, // not in Finnhub's free quote
    time: q.t,
    source: 'finnhub',
  });
}

function providerOrder(config) {
  const wanted = String(config.stockProviders || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  const order = wanted.length ? wanted : ['yahoo', 'finnhub'];
  return order.filter((id) => (id === 'finnhub' ? Boolean(config.finnhubKey) : id === 'yahoo'));
}

async function quoteOne(symbol, fetchImpl, config) {
  const cached = cacheGet(`quote:${symbol}`);
  if (cached) return { quote: cached, cached: true };
  let lastError = null;
  let sawEmpty = false;
  for (const id of providerOrder(config)) {
    try {
      const quote = id === 'finnhub' ? await finnhubQuote(symbol, fetchImpl, config.finnhubKey) : await yahooQuote(symbol, fetchImpl);
      if (quote) {
        cacheSet(`quote:${symbol}`, quote, QUOTE_TTL_MS);
        return { quote, cached: false };
      }
      sawEmpty = true;
    } catch (err) {
      lastError = err;
    }
  }
  if (sawEmpty || !lastError) return { quote: null, error: null };
  return { quote: null, error: lastError };
}

export async function stockQuotes(symbols, fetchImpl, config = {}) {
  const results = await Promise.all(symbols.map((s) => quoteOne(s, fetchImpl, config)));
  const quotes = [];
  const warnings = [];
  let firstError = null;
  results.forEach((r, i) => {
    if (r.quote) quotes.push(r.quote);
    else if (r.error) {
      firstError ||= r.error;
      warnings.push(`${symbols[i]}: quote provider unavailable.`);
    } else warnings.push(`${symbols[i]}: no quote found for this ticker.`);
  });
  if (!quotes.length) {
    if (firstError instanceof HttpError) throw firstError;
    throw new HttpError(404, 'not_found', warnings.join(' ') || 'No quotes found.', { refund: true });
  }
  return { quotes, warnings, delayed: true, note: QUOTE_NOTE, as_of: new Date().toISOString() };
}
