import { HttpError } from './errors.js';
import { fetchJson } from './upstream.js';

const FILING_FORMS = new Set(['10-K', '10-Q', '8-K', '4', '10-K/A', '10-Q/A', '8-K/A', '4/A']);
const TICKER_URL = 'https://www.sec.gov/files/company_tickers.json';
const TICKER_TTL_MS = 6 * 60 * 60 * 1000;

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
  constructor({ fetchImpl, userAgent }) {
    this.id = 'sec_edgar';
    this.fetchImpl = fetchImpl;
    this.userAgent = userAgent;
    this.cache = { at: 0, rows: [] };
  }

  async loadTickers() {
    if (this.cache.rows.length && Date.now() - this.cache.at < TICKER_TTL_MS) return this.cache.rows;
    await secGate();
    const payload = await fetchJson(TICKER_URL, this.fetchImpl, { headers: secHeaders(this.userAgent) });
    const rows = Object.values(payload || {}).map((row) => ({
      cik: String(row.cik_str).replace(/\D/g, '').padStart(10, '0'),
      ticker: String(row.ticker || '').toUpperCase(),
      name: String(row.title || ''),
    })).filter((row) => row.cik !== '0000000000');
    this.cache = { at: Date.now(), rows };
    return rows;
  }

  async loadSubmission(cik) {
    const padded = String(cik).replace(/\D/g, '').padStart(10, '0');
    await secGate();
    return fetchJson(`https://data.sec.gov/submissions/CIK${padded}.json`, this.fetchImpl, {
      headers: secHeaders(this.userAgent),
    });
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
    let submission;
    try {
      submission = await this.loadSubmission(candidates[0].cik);
    } catch (err) {
      if (cik && candidates.length === 1 && !candidates[0].name) throw err;
      throw err;
    }
    const full = shapeEntity(submission);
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
    const submission = await this.loadSubmission(candidates[0].cik);
    const entity = shapeEntity(submission);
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
