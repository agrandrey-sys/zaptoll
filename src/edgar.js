import { HttpError } from './errors.js';
import { fetchJson, UPSTREAM_HOSTS } from './upstream.js';

const FILING_FORMS = new Set(['10-K', '10-Q', '8-K', '4', '10-K/A', '10-Q/A', '8-K/A', '4/A']);
const TICKER_URL = 'https://www.sec.gov/files/company_tickers.json';
const TICKER_TTL_MS = 6 * 60 * 60 * 1000;
// Persistent copy in D1 (cache_entries) so a records call does not re-download SEC's ~800 KB company list.
const TICKER_DB_KEY = 'sec:company_tickers';
const TICKER_DB_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
export const TICKER_REFRESH_MS = 24 * 60 * 60 * 1000;
const ENTITY_TTL_MS = 6 * 60 * 60 * 1000;
const ENTITY_MEMO_MAX = 300;

// Shared across requests in one Worker isolate (providers are created per request).
const sharedMemo = { tickers: { at: 0, rows: [] }, entities: new Map() };

export function resetEdgarCache() {
  sharedMemo.tickers = { at: 0, rows: [] };
  sharedMemo.entities.clear();
}

async function cacheRead(db, key) {
  if (!db?.prepare) return null;
  try {
    return await db.prepare('SELECT value, updated_at FROM cache_entries WHERE key = ?').bind(key).first();
  } catch {
    return null; // Table missing or D1 unavailable: behave as a cache miss.
  }
}

async function cacheWrite(db, key, value) {
  if (!db?.prepare) return;
  try {
    await db.prepare('INSERT INTO cache_entries (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at')
      .bind(key, value, Date.now()).run();
  } catch (err) {
    console.log(JSON.stringify({ event: 'sec_cache_write_failed', key, message: err instanceof Error ? err.message : 'write failed' }));
  }
}

function rowsFromPayload(payload) {
  return Object.values(payload || {}).map((row) => ({
    cik: String(row.cik_str).replace(/\D/g, '').padStart(10, '0'),
    ticker: String(row.ticker || '').toUpperCase(),
    name: String(row.title || ''),
  })).filter((row) => row.cik !== '0000000000');
}

function packRows(rows) {
  return JSON.stringify(rows.map((row) => [row.cik, row.ticker, row.name]));
}

function unpackRows(text) {
  const list = JSON.parse(text);
  return Array.isArray(list) ? list.map(([cik, ticker, name]) => ({ cik, ticker, name })) : [];
}

const secHits = [];

async function secGate() {
  const now = Date.now();
  while (secHits.length && now - secHits[0] > 1000) secHits.shift();
  if (secHits.length >= 8) {
    const wait = 1000 - (now - secHits[0]) + 5;
    await new Promise((resolve) => setTimeout(resolve, wait));
  }
  secHits.push(Date.now());
}

function secHeaders(userAgent) {
  return {
    'user-agent': userAgent,
    accept: 'application/json',
  };
}

export function shapeEntity(submission) {
  const cik = String(submission.cik ?? '').replace(/\D/g, '').padStart(10, '0');
  const addresses = [];
  for (const kind of ['business', 'mailing']) {
    const address = submission.addresses?.[kind];
    if (!address) continue;
    const cityLine = [address.city, address.stateOrCountry, address.zipCode].filter(Boolean).join(', ');
    const lines = [address.street1, address.street2, cityLine].filter(Boolean);
    if (lines.length) addresses.push({ kind, lines });
  }
  const recent = submission.filings?.recent || {};
  const forms = recent.form || [];
  const filings = [];
  const cikInt = String(Number(cik) || 0);
  for (let i = 0; i < forms.length && filings.length < 12; i += 1) {
    const form = forms[i];
    if (!FILING_FORMS.has(form)) continue;
    const accession = recent.accessionNumber?.[i] || '';
    const accessionPath = accession.replace(/-/g, '');
    const primary = recent.primaryDocument?.[i] || '';
    const url = primary
      ? `https://www.sec.gov/Archives/edgar/data/${cikInt}/${accessionPath}/${primary}`
      : `https://www.sec.gov/Archives/edgar/data/${cikInt}/${accessionPath}/${accession}-index.html`;
    filings.push({
      form,
      filed_at: recent.filingDate?.[i] || '',
      accession,
      description: recent.primaryDocDescription?.[i] || primary || form,
      url,
    });
  }
  const identifiers = [{ type: 'cik', value: cik }];
  if (submission.ein) identifiers.push({ type: 'ein', value: String(submission.ein) });
  for (const ticker of submission.tickers || []) {
    identifiers.push({ type: 'ticker', value: ticker });
  }
  return {
    provider: 'sec_edgar',
    entity_id: cik,
    name: submission.name || '',
    jurisdiction: submission.stateOfIncorporationDescription || submission.stateOfIncorporation || '',
    entity_type: 'public_company',
    status: 'filer',
    addresses,
    identifiers,
    industry: {
      sic: submission.sic || '',
      sic_description: submission.sicDescription || '',
    },
    filings,
    exchanges: submission.exchanges || [],
    fiscal_year_end: submission.fiscalYearEnd || '',
  };
}

function scoreRow(row, needle) {
  const name = row.name.toLowerCase();
  const ticker = row.ticker.toLowerCase();
  if (ticker === needle) return 100;
  if (name === needle) return 90;
  if (name.startsWith(needle)) return 80;
  if (ticker.startsWith(needle)) return 70;
  if (name.includes(needle)) return 50;
  return 0;
}

export class EdgarProvider {
  constructor({ fetchImpl, userAgent, db = null, sharedCache = false }) {
    this.id = 'sec_edgar';
    this.fetchImpl = fetchImpl;
    this.userAgent = userAgent;
    this.db = db;
    this.memo = sharedCache ? sharedMemo : { tickers: { at: 0, rows: [] }, entities: new Map() };
  }

  async secFetch(url) {
    await secGate();
    try {
      return await fetchJson(url, this.fetchImpl, { headers: secHeaders(this.userAgent) });
    } catch (err) {
      if (!(err instanceof HttpError) || err.code !== 'upstream_rate_limited') throw err;
      // SEC throttles bursts. Back off once, then retry.
      await new Promise((resolve) => setTimeout(resolve, 1200));
      await secGate();
      return fetchJson(url, this.fetchImpl, { headers: secHeaders(this.userAgent) });
    }
  }

  /** Text fetch (Form 4 filings, Atom feeds) under the same 8-per-second gate and one retry. */
  async secText(url) {
    const once = async () => {
      await secGate();
      const host = new URL(url).hostname;
      if (!UPSTREAM_HOSTS.has(host)) throw new HttpError(500, 'internal', 'Upstream host is not allowlisted.');
      let res;
      try {
        res = await this.fetchImpl(url, { headers: { 'user-agent': this.userAgent, accept: '*/*' }, redirect: 'error', signal: AbortSignal.timeout(12000) });
      } catch (err) {
        throw new HttpError(502, 'upstream_error', err?.name === 'TimeoutError' ? 'Upstream timed out.' : 'Upstream request failed: ' + err.message, { refund: true });
      }
      if (res.status === 429) throw new HttpError(503, 'upstream_rate_limited', 'SEC is rate limiting right now. Retry in a few seconds. You were not charged.', { refund: true });
      if (res.status === 404) return null;
      if (!res.ok) throw new HttpError(502, 'upstream_error', 'Upstream ' + host + ' returned HTTP ' + res.status + '.', { refund: true });
      return res.text();
    };
    try {
      return await once();
    } catch (err) {
      if (!(err instanceof HttpError) || err.code !== 'upstream_rate_limited') throw err;
      await new Promise((resolve) => setTimeout(resolve, 1200));
      return once();
    }
  }

  /** Download SEC's company list and save it to D1. Used by the cron and on a cold cache. */
  async refreshTickers() {
    const rows = rowsFromPayload(await this.secFetch(TICKER_URL));
    if (rows.length < 1000 && rows.length < (this.memo.tickers.rows.length || 0)) {
      throw new HttpError(502, 'upstream_error', 'SEC company list looked incomplete.', { refund: true });
    }
    this.memo.tickers = { at: Date.now(), rows };
    await cacheWrite(this.db, TICKER_DB_KEY, packRows(rows));
    return rows.length;
  }

  async tickerCacheAge() {
    if (!this.db?.prepare) return null;
    try {
      const row = await this.db.prepare('SELECT updated_at FROM cache_entries WHERE key = ?').bind(TICKER_DB_KEY).first();
      return row ? Date.now() - Number(row.updated_at) : null;
    } catch {
      return null;
    }
  }

  async loadTickers() {
    const memo = this.memo.tickers;
    if (memo.rows.length && Date.now() - memo.at < TICKER_TTL_MS) return memo.rows;
    const hit = await cacheRead(this.db, TICKER_DB_KEY);
    if (hit && Date.now() - Number(hit.updated_at) < TICKER_DB_MAX_AGE_MS) {
      try {
        const rows = unpackRows(hit.value);
        if (rows.length) {
          this.memo.tickers = { at: Date.now(), rows };
          return rows;
        }
      } catch {
        // Corrupt cache row: fall through to SEC.
      }
    }
    try {
      await this.refreshTickers();
      return this.memo.tickers.rows;
    } catch (err) {
      if (memo.rows.length) return memo.rows; // Serve the stale in-memory list.
      if (hit) {
        try {
          const rows = unpackRows(hit.value);
          if (rows.length) return rows; // Serve the stale D1 list.
        } catch { /* ignore */ }
      }
      throw err;
    }
  }

  async loadSubmission(cik) {
    const padded = String(cik).replace(/\D/g, '').padStart(10, '0');
    return this.secFetch(`https://data.sec.gov/submissions/CIK${padded}.json`);
  }

  /** Shaped entity for one CIK, cached in memory and D1 for 6 hours; a stale copy is served if SEC fails. */
  async loadEntity(cik) {
    const padded = String(cik).replace(/\D/g, '').padStart(10, '0');
    const key = `sec:entity:${padded}`;
    const mem = this.memo.entities.get(padded);
    if (mem && Date.now() - mem.at < ENTITY_TTL_MS) return mem.entity;
    const hit = mem ? null : await cacheRead(this.db, key);
    let stale = mem?.entity || null;
    if (hit) {
      try {
        const entity = JSON.parse(hit.value);
        if (Date.now() - Number(hit.updated_at) < ENTITY_TTL_MS) {
          this.rememberEntity(padded, entity, Number(hit.updated_at));
          return entity;
        }
        stale = entity;
      } catch { /* ignore */ }
    }
    try {
      const entity = shapeEntity(await this.loadSubmission(padded));
      this.rememberEntity(padded, entity, Date.now());
      await cacheWrite(this.db, key, JSON.stringify(entity));
      return entity;
    } catch (err) {
      if (stale) return stale;
      throw err;
    }
  }

  rememberEntity(cik, entity, at) {
    const map = this.memo.entities;
    map.delete(cik);
    map.set(cik, { entity, at });
    while (map.size > ENTITY_MEMO_MAX) map.delete(map.keys().next().value);
  }

  async findCandidates({ q = '', cik = '', ticker = '' }) {
    const rows = await this.loadTickers();
    if (cik) {
      const padded = cik.replace(/\D/g, '').padStart(10, '0');
      const found = rows.filter((row) => row.cik === padded);
      return found.length ? found.slice(0, 5) : [{ cik: padded, ticker: ticker.toUpperCase(), name: '' }];
    }
    if (ticker) {
      const wanted = ticker.toUpperCase();
      return rows.filter((row) => row.ticker === wanted).slice(0, 5);
    }
    const needle = q.trim().toLowerCase();
    return rows
      .map((row) => ({ row, score: scoreRow(row, needle) }))
      .filter((item) => item.score > 0)
      .sort((a, b) => b.score - a.score || a.row.name.localeCompare(b.row.name))
      .slice(0, 5)
      .map((item) => item.row);
  }

  summary(row) {
    return {
      provider: 'sec_edgar',
      entity_id: row.cik,
      name: row.name,
      jurisdiction: '',
      entity_type: 'public_company',
      status: 'filer',
      addresses: [],
      identifiers: [
        { type: 'cik', value: row.cik },
        ...(row.ticker ? [{ type: 'ticker', value: row.ticker }] : []),
      ],
      industry: {},
      filings: [],
      partial: true,
    };
  }

  async lookup({ q = '', cik = '', ticker = '' }) {
    const candidates = await this.findCandidates({ q, cik, ticker });
    if (!candidates.length) {
      return { matches: [], warnings: ['No matching SEC filer.'] };
    }
    const full = structuredClone(await this.loadEntity(candidates[0].cik));
    if (!full.name && candidates[0].name) full.name = candidates[0].name;
    if (candidates[0].ticker && !full.identifiers.some((item) => item.type === 'ticker' && item.value === candidates[0].ticker)) {
      full.identifiers.push({ type: 'ticker', value: candidates[0].ticker });
    }
    return {
      matches: [full, ...candidates.slice(1).map((row) => this.summary(row))],
      warnings: [],
    };
  }

  async snapshot(ticker) {
    const candidates = await this.findCandidates({ ticker });
    if (!candidates.length) return null;
    const entity = await this.loadEntity(candidates[0].cik);
    return {
      ticker: candidates[0].ticker || ticker.toUpperCase(),
      cik: entity.entity_id,
      name: entity.name || candidates[0].name,
      sic: entity.industry.sic || '',
      sic_description: entity.industry.sic_description || '',
      recent_filings: entity.filings.slice(0, 5),
    };
  }
}

export function assertEntityQuery({ q = '', cik = '', ticker = '' }) {
  if (!q && !cik && !ticker) {
    throw new HttpError(400, 'invalid_query', 'Provide q, cik, or ticker.');
  }
  if (q && (q.length < 2 || q.length > 120)) {
    throw new HttpError(400, 'invalid_query', 'q must be 2–120 characters.');
  }
  if (cik && !/^\d{1,10}$/.test(cik)) {
    throw new HttpError(400, 'invalid_query', 'cik must be 1–10 digits.');
  }
  if (ticker && !/^[A-Za-z][A-Za-z0-9.\-]{0,7}$/.test(ticker)) {
    throw new HttpError(400, 'invalid_query', 'ticker must look like a stock symbol.');
  }
}

let lastRefreshCheck = 0;

/**
 * Cron helper: keep SEC's company list in D1 at most a day old.
 * Checks at most every 10 minutes per isolate and never throws.
 */
export async function refreshSecTickersIfStale({ db, fetchImpl, userAgent, now = Date.now(), force = false }) {
  if (!db?.prepare) return { skipped: true, reason: 'no_db' };
  if (!force && now - lastRefreshCheck < 10 * 60 * 1000) return { skipped: true, reason: 'checked_recently' };
  lastRefreshCheck = now;
  const provider = new EdgarProvider({ fetchImpl, userAgent, db });
  try {
    const age = await provider.tickerCacheAge();
    if (!force && age != null && age < TICKER_REFRESH_MS) return { skipped: true, reason: 'fresh', age_ms: age };
    const count = await provider.refreshTickers();
    return { refreshed: true, count };
  } catch (err) {
    return { refreshed: false, error: err instanceof Error ? err.message : 'refresh failed' };
  }
}
