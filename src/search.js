import { cacheGet, cacheSet } from './cache.js';
import { HttpError } from './errors.js';
import { fetchJson } from './upstream.js';

export const SEARCH_TTL_MS = 60_000;
export const DEFAULT_SEARCH_COUNT = 5;
export const MAX_SEARCH_COUNT = 10;

export function parseSearchArgs({ query, q, count } = {}) {
  const text = String(query ?? q ?? '').replace(/\s+/g, ' ').trim();
  if (text.length < 2) throw new HttpError(400, 'invalid_query', 'query is required (2 to 400 characters).');
  if (text.length > 400) throw new HttpError(400, 'invalid_query', 'query must be at most 400 characters.');
  let n = DEFAULT_SEARCH_COUNT;
  if (count != null && count !== '') {
    n = Number(count);
    if (!Number.isInteger(n) || n < 1 || n > MAX_SEARCH_COUNT) {
      throw new HttpError(400, 'invalid_query', `count must be an integer from 1 to ${MAX_SEARCH_COUNT}.`);
    }
  }
  return { query: text, count: n };
}

function clean(text, max) {
  const t = String(text ?? '')
    .replace(/<[^>]*>/g, '')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

function shape(rows, count) {
  const out = [];
  const seen = new Set();
  for (const row of rows) {
    let url;
    try {
      const u = new URL(String(row.url || ''));
      if (u.protocol !== 'http:' && u.protocol !== 'https:') continue;
      url = u.toString();
    } catch {
      continue;
    }
    if (seen.has(url)) continue;
    seen.add(url);
    out.push({ title: clean(row.title, 200) || url, url, snippet: clean(row.snippet, 400) });
    if (out.length >= count) break;
  }
  return out;
}

async function tavily({ query, count }, fetchImpl, key) {
  const data = await fetchJson('https://api.tavily.com/search', fetchImpl, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
    // basic depth = 1 Tavily credit per search (advanced costs 2). No answer, images, or raw content.
    body: JSON.stringify({ query, max_results: count, search_depth: 'basic', include_answer: false, include_images: false, include_raw_content: false }),
  });
  return shape((data?.results || []).map((r) => ({ title: r.title, url: r.url, snippet: r.content })), count);
}

async function serper({ query, count }, fetchImpl, key) {
  const data = await fetchJson('https://google.serper.dev/search', fetchImpl, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': key },
    body: JSON.stringify({ q: query, num: count }),
  });
  return shape((data?.organic || []).map((r) => ({ title: r.title, url: r.link, snippet: r.snippet })), count);
}

async function brave({ query, count }, fetchImpl, key) {
  const data = await fetchJson(
    `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${count}`,
    fetchImpl,
    { headers: { accept: 'application/json', 'x-subscription-token': key } },
  );
  return shape((data?.web?.results || []).map((r) => ({ title: r.title, url: r.url, snippet: r.description })), count);
}

/** Keyless fallback. Encyclopedia articles only, so it is labelled as such in the response. */
async function wikipedia({ query, count }, fetchImpl) {
  const data = await fetchJson(
    `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&srlimit=${count}&format=json&utf8=1`,
    fetchImpl,
    { headers: { 'user-agent': 'ZapToll/1.0 (https://zaptoll.com; admin@zaptoll.com)', accept: 'application/json' } },
  );
  return shape((data?.query?.search || []).map((r) => ({
    title: r.title,
    url: `https://en.wikipedia.org/wiki/${encodeURIComponent(String(r.title).replace(/ /g, '_'))}`,
    snippet: r.snippet,
  })), count);
}

const KEYED = {
  tavily: { key: 'tavilyKey', run: tavily },
  serper: { key: 'serperKey', run: serper },
  brave: { key: 'braveKey', run: brave },
};

export function searchProviderOrder(config = {}) {
  const wanted = String(config.searchProviders || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  const names = wanted.length ? wanted : ['tavily', 'serper', 'brave'];
  const order = names.filter((id) => KEYED[id] && config[KEYED[id].key]);
  order.push('wikipedia');
  return order;
}

export function searchProviderStatus(config = {}) {
  return searchProviderOrder(config);
}

export async function webSearch(args, fetchImpl, config = {}) {
  const { query, count } = args;
  let lastError = null;
  let sawEmpty = false;
  for (const id of searchProviderOrder(config)) {
    const cacheKey = `search:${id}:${count}:${query.toLowerCase()}`;
    const cached = cacheGet(cacheKey);
    if (cached) return id === 'wikipedia' ? { ...cached, cached: true, charge_free: true } : { ...cached, cached: true };
    try {
      const results = id === 'wikipedia'
        ? await wikipedia({ query, count }, fetchImpl)
        : await KEYED[id].run({ query, count }, fetchImpl, config[KEYED[id].key]);
      if (!results.length) {
        sawEmpty = true;
        continue;
      }
      const body = {
        query,
        provider: id,
        results,
        result_count: results.length,
        ...(id === 'wikipedia' ? { note: 'The web search provider was unavailable, so this came from the keyless encyclopedia index (Wikipedia) and was not charged.' } : {}),
        as_of: new Date().toISOString(),
      };
      cacheSet(cacheKey, body, SEARCH_TTL_MS);
      // The Wikipedia fallback is free: metered() refunds a result that carries charge_free.
      return id === 'wikipedia' ? { ...body, charge_free: true } : body;
    } catch (err) {
      lastError = err;
    }
  }
  if (sawEmpty && !(lastError instanceof HttpError)) {
    throw new HttpError(404, 'no_results', 'No results for this query. You were not charged.', { refund: true });
  }
  if (lastError instanceof HttpError) throw lastError;
  throw new HttpError(502, 'upstream_error', 'Search is unavailable right now. You were not charged.', { refund: true });
}
