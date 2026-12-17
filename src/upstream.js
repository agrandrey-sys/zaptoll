import { HttpError } from './errors.js';

export const UPSTREAM_HOSTS = new Set([
  'api.exchange.coinbase.com',
  'api.coingecko.com',
  'www.sec.gov',
  'data.sec.gov',
  'query1.finance.yahoo.com',
  'query2.finance.yahoo.com',
  'finnhub.io',
  'api.tavily.com',
  'google.serper.dev',
  'api.search.brave.com',
  'en.wikipedia.org',
  'geocoding.geo.census.gov',
  'api.census.gov',
  'hazards.fema.gov',
  // Data tools added in 1.3.0 (all free public sources).
  'efts.sec.gov',
  'fred.stlouisfed.org',
  'api.frankfurter.dev',
  'api.weather.gov',
  'services.arcgis.com',
  'services1.arcgis.com',
  'www.fema.gov',
  // 1.4.0
  'www2.census.gov',
  // 1.5.0 token_verdict and x402
  'mainnet.helius-rpc.com',
  'api.mainnet-beta.solana.com',
  'api.dexscreener.com',
  'ethereum-rpc.publicnode.com',
  'base-rpc.publicnode.com',
  'bsc-rpc.publicnode.com',
  'arbitrum-one-rpc.publicnode.com',
  'polygon-bor-rpc.publicnode.com',
  'facilitator.payai.network',
  'api.cdp.coinbase.com',
  // Optional private EVM RPCs (free-tier keys), used only when set as secrets.
  'eth-mainnet.g.alchemy.com',
  'base-mainnet.g.alchemy.com',
  'arb-mainnet.g.alchemy.com',
  'polygon-mainnet.g.alchemy.com',
  'bnb-mainnet.g.alchemy.com',
  'mainnet.base.org',
  'bsc-dataseed.bnbchain.org',
  'arb1.arbitrum.io',
]);

/** Hosts fetched outside the allowlist: card checkout, and DNS before a caller-named URL. */
export const DIRECT_FETCH_HOSTS = ['api.stripe.com', 'cloudflare-dns.com'];

export function workerFetchHosts() {
  return [...UPSTREAM_HOSTS, ...DIRECT_FETCH_HOSTS].sort();
}

export async function fetchJson(url, fetchImpl, { headers = {}, timeoutMs = 12000, method = 'GET', body } = {}) {
  const host = new URL(url).hostname;
  if (!UPSTREAM_HOSTS.has(host)) {
    throw new HttpError(500, 'internal', 'Upstream host is not allowlisted.');
  }
  let response;
  try {
    response = await fetchImpl(url, {
      method,
      headers,
      ...(body === undefined ? {} : { body }),
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    const message = err?.name === 'TimeoutError' ? 'Upstream timed out.' : `Upstream request failed: ${err.message}`;
    throw new HttpError(502, 'upstream_error', message, { refund: true });
  }
  if (response.status === 429) {
    throw new HttpError(503, 'upstream_rate_limited', `Upstream ${host} is rate limiting right now. Retry in a few seconds. You were not charged.`, { refund: true });
  }
  if (!response.ok) {
    throw new HttpError(502, 'upstream_error', `Upstream ${host} returned HTTP ${response.status}.`, { refund: true });
  }
  try {
    return await response.json();
  } catch {
    throw new HttpError(502, 'upstream_error', `Upstream ${host} returned invalid JSON.`, { refund: true });
  }
}
