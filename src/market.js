import { fetchJson } from './upstream.js';

const COINGECKO_IDS = {
  BTC: 'bitcoin',
  ETH: 'ethereum',
  SOL: 'solana',
  DOGE: 'dogecoin',
  XRP: 'ripple',
  ADA: 'cardano',
  AVAX: 'avalanche-2',
  LINK: 'chainlink',
  DOT: 'polkadot',
  BCH: 'bitcoin-cash',
  LTC: 'litecoin',
  UNI: 'uniswap',
  ATOM: 'cosmos',
  NEAR: 'near',
  APT: 'aptos',
  SUI: 'sui',
  TON: 'the-open-network',
  USDT: 'tether',
  USDC: 'usd-coin',
};

function round2(value) {
  if (!Number.isFinite(value)) return null;
  return Math.round(value * 100) / 100;
}

function fromCoinbase(symbol, stats) {
  const last = Number(stats.last);
  const open = Number(stats.open);
  if (!Number.isFinite(last)) throw new Error('missing price');
  const change = open > 0 ? ((last - open) / open) * 100 : null;
  return {
    symbol,
    pair: `${symbol}-USD`,
    price_usd: String(stats.last),
    change_24h_pct: round2(change),
    open_24h: stats.open ?? null,
    high_24h: stats.high ?? null,
    low_24h: stats.low ?? null,
    volume_24h: stats.volume ?? null,
    source: 'coinbase',
  };
}

async function fromCoinGecko(symbol, fetchImpl) {
  const id = COINGECKO_IDS[symbol];
  if (!id) return null;
  const payload = await fetchJson(
    `https://api.coingecko.com/api/v3/simple/price?ids=${encodeURIComponent(id)}&vs_currencies=usd&include_24hr_change=true`,
    fetchImpl,
  );
  const row = payload?.[id];
  if (!row || row.usd == null) return null;
  return {
    symbol,
    pair: `${symbol}-USD`,
    price_usd: String(row.usd),
    change_24h_pct: round2(Number(row.usd_24h_change)),
    open_24h: null,
    high_24h: null,
    low_24h: null,
    volume_24h: null,
    source: 'coingecko',
  };
}

export async function cryptoPulse(symbols, fetchImpl) {
  const assets = [];
  const warnings = [];
  for (const symbol of symbols) {
    try {
      const stats = await fetchJson(
        `https://api.exchange.coinbase.com/products/${encodeURIComponent(symbol)}-USD/stats`,
        fetchImpl,
      );
      assets.push(fromCoinbase(symbol, stats));
      continue;
    } catch {
      // Fall through to CoinGecko for symbols Coinbase does not list.
    }
    try {
      const fallback = await fromCoinGecko(symbol, fetchImpl);
      if (!fallback) {
        warnings.push(`${symbol}: no public USD market found.`);
        continue;
      }
      assets.push(fallback);
    } catch {
      warnings.push(`${symbol}: market data unavailable.`);
    }
  }
  return { assets, warnings };
}
