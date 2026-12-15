import { HttpError } from './errors.js';
import { fetchJson, UPSTREAM_HOSTS } from './upstream.js';
import { cacheGet, cacheSet } from './cache.js';
import { FHFA_ZIP3 } from './fhfa-zip3.js';
import { ZIP3_STATES } from './zip3-states.js';
import { readPublicPageEdge } from './edge-read.js';
import { validateEdgeUrl } from './edge-ssrf.js';
import { parseTokenVerdictArgs, tokenVerdictTool } from './token-verdict.js';

/**
 * Data tools added in 1.4.0. Free public sources only:
 *   SEC EDGAR (Form 4 filings, company submissions), US Census Building Permits Survey,
 *   US Census ACS 5-year, FHFA House Price Index (public domain), and the public web for page_read.
 * Not built, on purpose: congressional trades (5 U.S.C. 13107 bars commercial use of the reports)
 * and FINRA short interest (FINRA's equity data terms forbid charging for it).
 */

const UA = 'ZapToll/1.5 (+https://zaptoll.com; admin@zaptoll.com)';

function bad(code, message) { return new HttpError(400, code, message); }
function str(v) { return v == null ? '' : String(v).replace(/\s+/g, ' ').trim(); }
function num(v) { if (v == null || v === '') return null; const n = Number(v); return Number.isFinite(n) ? n : null; }
function round(v, d = 1) { if (v == null || !Number.isFinite(Number(v))) return null; const f = 10 ** d; return Math.round(Number(v) * f) / f; }
function pctChange(a, b) { return a != null && b != null && b !== 0 ? round(((a - b) / b) * 100, 1) : null; }
function intArg(raw, def, min, max, name) {
  if (raw == null || raw === '') return def;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) throw bad('invalid_' + name, name + ' must be an integer from ' + min + ' to ' + max + '.');
  return n;
}
function boolArg(raw) { return raw === true || /^(1|true|yes)$/i.test(String(raw ?? '')); }
function tickerArg(raw, required) {
  const t = str(raw).toUpperCase();
  if (!t) { if (required) throw bad('invalid_query', 'ticker is required, for example AAPL.'); return null; }
  if (!/^[A-Z][A-Z0-9.\-]{0,9}$/.test(t)) throw bad('invalid_query', 'ticker must look like a stock symbol, for example AAPL or BRK-B.');
  return t;
}
function dayStr(ms) { return new Date(ms).toISOString().slice(0, 10); }

async function getText(url, fetchImpl, { timeoutMs = 15000, cacheTtl = 0, headers = {} } = {}) {
  const host = new URL(url).hostname;
  if (!UPSTREAM_HOSTS.has(host)) throw new HttpError(500, 'internal', 'Upstream host is not allowlisted.');
  let res;
  try {
    res = await fetchImpl(url, { headers: { 'user-agent': UA, ...headers }, redirect: 'error', signal: AbortSignal.timeout(timeoutMs), ...(cacheTtl ? { cf: { cacheTtl, cacheEverything: true } } : {}) });
  } catch (err) {
    throw new HttpError(502, 'upstream_error', err?.name === 'TimeoutError' ? 'Upstream timed out.' : 'Upstream request failed: ' + err.message, { refund: true });
  }
  if (res.status === 404) return null;
  if (res.status === 429) throw new HttpError(503, 'upstream_rate_limited', 'Upstream ' + host + ' is rate limiting right now. Retry in a few seconds. You were not charged.', { refund: true });
  if (!res.ok) throw new HttpError(502, 'upstream_error', 'Upstream ' + host + ' returned HTTP ' + res.status + '.', { refund: true });
  return res.text();
}

function secProvider(ctx) {
  const sec = ctx.providers?.sec_edgar;
  if (!sec) throw new HttpError(500, 'internal', 'SEC provider missing.');
  return sec;
}

async function resolveCompany(sec, ticker) {
  const hit = (await sec.findCandidates({ ticker }))[0];
  if (!hit) throw new HttpError(404, 'no_match', 'No SEC filer for ticker ' + ticker + '. You were not charged.', { refund: true });
  return hit;
}

/* ---------------- insider_trades: SEC Form 4 ---------------- */

const TX_CODES = {
  P: 'open-market purchase', S: 'open-market sale', A: 'grant or award', M: 'option exercise', F: 'shares withheld for tax',
  G: 'gift', D: 'sale back to the company', C: 'conversion', X: 'option exercise (in the money)', J: 'other', W: 'inheritance', I: 'discretionary', V: 'voluntary report', K: 'equity swap', E: 'expiration', H: 'expiration', L: 'small acquisition', O: 'out-of-the-money exercise', U: 'tender of shares', Z: 'voting trust',
};

function tag(block, name) {
  const m = new RegExp('<' + name + '>([\\s\\S]*?)</' + name + '>', 'i').exec(block || '');
  if (!m) return null;
  const v = /<value>([\s\S]*?)<\/value>/i.exec(m[1]);
  const raw = v ? v[1] : m[1].replace(/<[^>]+>/g, '');
  return raw.replace(/&amp;/g, '&').trim() || null;
}

export function parseForm4(text) {
  const xmlMatch = /<ownershipDocument>[\s\S]*<\/ownershipDocument>/i.exec(text || '');
  if (!xmlMatch) return null;
  const xml = xmlMatch[0];
  const owners = [...xml.matchAll(/<reportingOwner>([\s\S]*?)<\/reportingOwner>/gi)].map((m) => {
    const b = m[1];
    const roles = [];
    if (/^(1|true)$/i.test(tag(b, 'isDirector') || '')) roles.push('director');
    if (/^(1|true)$/i.test(tag(b, 'isOfficer') || '')) roles.push(tag(b, 'officerTitle') || 'officer');
    if (/^(1|true)$/i.test(tag(b, 'isTenPercentOwner') || '')) roles.push('10% owner');
    if (/^(1|true)$/i.test(tag(b, 'isOther') || '')) roles.push(tag(b, 'otherText') || 'other');
    return { name: tag(b, 'rptOwnerName'), cik: tag(b, 'rptOwnerCik'), roles };
  });
  const tx = [...xml.matchAll(/<nonDerivativeTransaction>([\s\S]*?)<\/nonDerivativeTransaction>/gi)].map((m) => {
    const b = m[1];
    const code = tag(b, 'transactionCode');
    const shares = num(tag(b, 'transactionShares'));
    const price = num(tag(b, 'transactionPricePerShare'));
    const ad = tag(b, 'transactionAcquiredDisposedCode');
    return {
      date: tag(b, 'transactionDate'),
      code,
      type: TX_CODES[code] || 'other',
      security: tag(b, 'securityTitle'),
      shares,
      price_usd: price,
      value_usd: shares != null && price != null ? Math.round(shares * price) : null,
      direction: ad === 'A' ? 'acquired' : ad === 'D' ? 'disposed' : null,
      shares_owned_after: num(tag(b, 'sharesOwnedFollowingTransaction')),
      ownership: tag(b, 'directOrIndirectOwnership') === 'I' ? 'indirect' : 'direct',
    };
  });
  const derivativeCount = (xml.match(/<derivativeTransaction>/gi) || []).length;
  const plan = /<aff10b5One>\s*(1|true)\s*<\/aff10b5One>/i.test(xml);
  return {
    issuer: tag(xml, 'issuerName'),
    ticker: (tag(xml, 'issuerTradingSymbol') || '').toUpperCase() || null,
    issuer_cik: tag(xml, 'issuerCik'),
    period: tag(xml, 'periodOfReport'),
    owners,
    rule_10b5_1_plan: plan,
    transactions: tx,
    derivative_transactions: derivativeCount,
  };
}

export function parseInsiderArgs(args = {}) {
  const ticker = tickerArg(args.ticker, false);
  const limit = intArg(args.limit, 10, 1, 20, 'limit');
  return { ticker, limit, buys_only: boolArg(args.buys_only) };
}

function filingUrl(cik, acc) {
  return 'https://www.sec.gov/Archives/edgar/data/' + String(Number(cik)) + '/' + acc + '.txt';
}

export async function insiderTradesTool(query, ctx) {
  const sec = secProvider(ctx);
  let filings = [];
  let company = null;
  if (query.ticker) {
    company = await resolveCompany(sec, query.ticker);
    const sub = await sec.loadSubmission(company.cik);
    const r = sub?.filings?.recent || {};
    for (let i = 0; i < (r.form || []).length && filings.length < (query.buys_only ? 40 : query.limit); i += 1) {
      if (r.form[i] === '4' || r.form[i] === '4/A') filings.push({ cik: company.cik, acc: r.accessionNumber[i], filed: r.filingDate[i], form: r.form[i] });
    }
  } else {
    const feed = await sec.secText('https://www.sec.gov/cgi-bin/browse-edgar?action=getcurrent&type=4&owner=include&count=100&output=atom');
    const seen = new Set();
    for (const m of (feed || '').matchAll(/<entry>([\s\S]*?)<\/entry>/g)) {
      const e = m[1];
      const t = /<title>([^<]*)<\/title>/.exec(e)?.[1] || '';
      const issuer = /\((\d{10})\)\s*\(Issuer\)/.exec(t);
      const acc = /accession-number=([\d-]+)/.exec(e)?.[1];
      const form = /term="([^"]+)"/.exec(e)?.[1];
      if (!issuer || !acc || seen.has(acc) || (form !== '4' && form !== '4/A')) continue;
      seen.add(acc);
      filings.push({ cik: issuer[1], acc, filed: /Filed:&lt;\/b&gt;\s*([\d-]+)/.exec(e)?.[1] || null, form });
    }
    filings = filings.slice(0, query.buys_only ? 30 : query.limit);
  }
  if (!filings.length) {
    return { scope: query.ticker ? 'ticker' : 'market', ticker: query.ticker, company: company?.name || null, filings: [], summary: { filings: 0 }, notes: ['No recent Form 4 filings found.'], source: 'SEC EDGAR Form 4 filings (sec.gov)' };
  }
  const docs = await Promise.allSettled(filings.map((f) => sec.secText(filingUrl(f.cik, f.acc))));
  const out = [];
  let failed = 0;
  docs.forEach((d, i) => {
    if (d.status !== 'fulfilled' || !d.value) { failed += 1; return; }
    const p = parseForm4(d.value);
    if (!p) { failed += 1; return; }
    const f = filings[i];
    out.push({ filed: f.filed, form: f.form, accession: f.acc, url: 'https://www.sec.gov/Archives/edgar/data/' + String(Number(f.cik)) + '/' + f.acc.replace(/-/g, '') + '/' + f.acc + '-index.htm', ...p });
  });
  if (!out.length) throw new HttpError(502, 'upstream_error', 'Could not read the Form 4 filings from SEC right now. You were not charged.', { refund: true });
  let list = out;
  if (query.buys_only) list = out.filter((f) => f.transactions.some((t) => t.code === 'P')).slice(0, query.limit);
  let buys = 0, sells = 0, buyCount = 0, sellCount = 0;
  for (const f of list) for (const t of f.transactions) {
    if (t.code === 'P') { buyCount += 1; buys += t.value_usd || 0; }
    if (t.code === 'S') { sellCount += 1; sells += t.value_usd || 0; }
  }
  const notes = ['Codes: P is an open-market buy and S is an open-market sale; A, M and F are awards, option exercises and tax withholding, which are routine.', 'Insiders must file Form 4 within 2 business days of a trade.'];
  if (query.buys_only) notes.push('buys_only scanned the ' + out.length + ' newest Form 4 filings and kept the ones with an open-market purchase.');
  if (failed) notes.push(failed + ' filing(s) could not be read and were skipped.');
  return {
    scope: query.ticker ? 'ticker' : 'market',
    ticker: query.ticker,
    company: company?.name || null,
    summary: { filings: list.length, open_market_buys: buyCount, open_market_buy_value_usd: buys, open_market_sales: sellCount, open_market_sale_value_usd: sells },
    filings: list,
    notes,
    source: 'SEC EDGAR Form 4 filings (sec.gov)',
  };
}

/* ---------------- earnings_calendar: SEC 8-K Item 2.02 history ---------------- */

export function parseEarningsArgs(args = {}) {
  const raw = str(args.tickers ?? args.ticker).toUpperCase();
  if (!raw) throw bad('invalid_query', 'Send tickers, for example AAPL or AAPL,MSFT (up to 5).');
  const tickers = [...new Set(raw.split(/[\s,]+/).filter(Boolean))];
  if (tickers.length > 5) throw bad('invalid_query', 'Send at most 5 tickers per call.');
  tickers.forEach((t) => tickerArg(t, true));
  return { tickers };
}

export function estimateNextEarnings(releaseDates, nowMs) {
  const days = releaseDates.map((d) => Date.parse(d + 'T00:00:00Z')).filter(Number.isFinite).sort((a, b) => b - a);
  if (!days.length) return null;
  const DAY = 86400000;
  const cutoff = nowMs - 3 * DAY;
  const yearAgo = days.map((d) => d + 364 * DAY).filter((d) => d >= cutoff).sort((a, b) => a - b);
  let est = yearAgo[0];
  let basis = 'same quarter last year plus 52 weeks';
  if (!est || est - nowMs > 100 * DAY) {
    est = days[0] + 91 * DAY;
    while (est < cutoff) est += 91 * DAY;
    basis = 'last release plus about 13 weeks';
  }
  return { date: dayStr(est), window_start: dayStr(est - 7 * DAY), window_end: dayStr(est + 7 * DAY), basis };
}

export async function earningsCalendarTool(query, ctx) {
  const sec = secProvider(ctx);
  const now = ctx.now ?? Date.now();
  const results = await Promise.all(query.tickers.map(async (ticker) => {
    try {
      const company = await resolveCompany(sec, ticker);
      const sub = await sec.loadSubmission(company.cik);
      const r = sub?.filings?.recent || {};
      const releases = [];
      const reports = [];
      for (let i = 0; i < (r.form || []).length; i += 1) {
        if ((r.form[i] === '8-K') && /(^|,)\s*2\.02/.test(r.items?.[i] || '')) releases.push({ filed: r.filingDate[i], accession: r.accessionNumber[i] });
        if (/^10-[QK]$/.test(r.form[i]) && reports.length < 4) reports.push({ form: r.form[i], filed: r.filingDate[i], period_end: r.reportDate[i] || null });
      }
      const next = estimateNextEarnings(releases.map((x) => x.filed), now);
      return {
        ticker,
        company: company.name || sub?.name || null,
        fiscal_year_end: sub?.fiscalYearEnd || null,
        next_earnings_estimate: next,
        recent_earnings_releases: releases.slice(0, 8).map((x) => ({ date: x.filed, url: 'https://www.sec.gov/Archives/edgar/data/' + String(Number(company.cik)) + '/' + x.accession.replace(/-/g, '') + '/' + x.accession + '-index.htm' })),
        recent_reports: reports,
      };
    } catch (err) {
      if (err instanceof HttpError && err.status === 404) return { ticker, error: 'No SEC filer for this ticker.' };
      throw err;
    }
  }));
  if (results.every((x) => x.error)) throw new HttpError(404, 'no_match', 'No SEC filer for those tickers. You were not charged.', { refund: true });
  return {
    companies: results,
    notes: [
      'next_earnings_estimate is our estimate from the dates the company filed its last earnings releases (SEC Form 8-K, Item 2.02). It is not a confirmed date; companies announce the official date on their investor-relations site, usually 2 to 4 weeks ahead.',
      'Dates are the SEC filing dates, which are normally the day of the earnings release.',
    ],
    source: 'SEC EDGAR company submissions (data.sec.gov)',
  };
}

/* ---------------- building_permits: Census Building Permits Survey ---------------- */

const BPS = 'https://www2.census.gov/econ/bps/';
const REGION = {};
for (const f of ['09', '23', '25', '33', '44', '50', '34', '36', '42']) REGION[f] = ['Northeast%20Region/', 'ne'];
for (const f of ['17', '18', '26', '39', '55', '19', '20', '27', '29', '31', '38', '46']) REGION[f] = ['Midwest%20Region/', 'mw'];
for (const f of ['10', '11', '12', '13', '24', '37', '45', '51', '54', '01', '21', '28', '47', '05', '22', '40', '48']) REGION[f] = ['South%20Region/', 'so'];
for (const f of ['04', '08', '16', '35', '30', '49', '32', '56', '02', '06', '15', '41', '53']) REGION[f] = ['West%20Region/', 'we'];
const STATE_FIPS = { AL: '01', AK: '02', AZ: '04', AR: '05', CA: '06', CO: '08', CT: '09', DE: '10', DC: '11', FL: '12', GA: '13', HI: '15', ID: '16', IL: '17', IN: '18', IA: '19', KS: '20', KY: '21', LA: '22', ME: '23', MD: '24', MA: '25', MI: '26', MN: '27', MS: '28', MO: '29', MT: '30', NE: '31', NV: '32', NH: '33', NJ: '34', NM: '35', NY: '36', NC: '37', ND: '38', OH: '39', OK: '40', OR: '41', PA: '42', RI: '44', SC: '45', SD: '46', TN: '47', TX: '48', UT: '49', VT: '50', VA: '51', WA: '53', WV: '54', WI: '55', WY: '56' };

export function parsePermitArgs(args = {}) {
  const county = str(args.county_fips).replace(/\D/g, '');
  const cbsa = str(args.cbsa ?? args.metro_code).replace(/\D/g, '');
  const city = str(args.city);
  const state = str(args.state).toUpperCase();
  const given = [county, cbsa, city].filter(Boolean).length;
  if (given !== 1) throw bad('invalid_area', 'Send exactly one of county_fips (5 digits), cbsa (5-digit metro code), or city with state.');
  if (county && county.length !== 5) throw bad('invalid_area', 'county_fips must be 5 digits (state + county), for example 06061 for Placer County, CA.');
  if (cbsa && cbsa.length !== 5) throw bad('invalid_area', 'cbsa must be a 5-digit metro code, for example 40900 for Sacramento.');
  if (city) {
    if (!STATE_FIPS[state]) throw bad('invalid_area', 'city needs state as a 2-letter code, for example city Austin and state TX.');
    if (city.length < 2 || city.length > 60) throw bad('invalid_area', 'city must be 2 to 60 characters.');
  }
  return city ? { city, state } : county ? { county_fips: county } : { cbsa };
}

function bpsUrl(query, yymm, kind) {
  if (query.county_fips) return BPS + 'County/co' + yymm + kind + '.txt';
  if (query.cbsa) return BPS + 'CBSA%20(beginning%20Jan%202024)/cbsa' + yymm + kind + '.txt';
  const [dir, prefix] = REGION[STATE_FIPS[query.state]];
  return BPS + 'Place/' + dir + prefix + yymm + kind + '.txt';
}

function bpsRows(text) {
  const lines = (text || '').split(/\r?\n/);
  if (lines.length < 3) return { rows: [], nameIdx: -1 };
  const h2 = lines[1].split(',').map((x) => x.trim());
  const nameIdx = h2.indexOf('Name');
  return { rows: lines.slice(2).filter((l) => /^\d/.test(l)).map((l) => l.split(',')), nameIdx, h1: lines[0].split(',').map((x) => x.trim()) };
}

function bpsMatch(parsed, query) {
  const { rows, nameIdx, h1 } = parsed;
  if (nameIdx < 0) return null;
  const norm = (s) => s.toLowerCase().replace(/\s+(city|town|village|borough|township|cdp)$/, '').replace(/[^a-z0-9]/g, '');
  if (query.county_fips) return rows.find((r) => r[1] === query.county_fips.slice(0, 2) && r[2] === query.county_fips.slice(2));
  if (query.cbsa) return rows.find((r) => r[2] === query.cbsa);
  const stIdx = h1.indexOf('State');
  const want = norm(query.city);
  const inState = rows.filter((r) => r[stIdx] === STATE_FIPS[query.state]);
  return inState.find((r) => norm(r[nameIdx]) === want) || inState.find((r) => norm(r[nameIdx]).startsWith(want));
}

function bpsShape(row, nameIdx, valueScale) {
  const n = (i) => num(row[nameIdx + 1 + i]) || 0;
  const group = (k) => ({ buildings: n(k * 3), units: n(k * 3 + 1), value_usd: Math.round(n(k * 3 + 2) * valueScale) });
  const g = [group(0), group(1), group(2), group(3)];
  const units = g.reduce((s, x) => s + x.units, 0);
  return {
    total_units: units,
    total_value_usd: g.reduce((s, x) => s + x.value_usd, 0),
    single_family_units: g[0].units,
    two_to_four_units: g[1].units + g[2].units,
    five_plus_units: g[3].units,
    by_structure: { one_unit: g[0], two_units: g[1], three_four_units: g[2], five_plus_units: g[3] },
  };
}

async function bpsLatest(query, ctx) {
  const now = new Date(ctx.now ?? Date.now());
  const key = 'bps:latest:' + (query.county_fips ? 'co' : query.cbsa ? 'cbsa' : 'place:' + STATE_FIPS[query.state]);
  const cached = cacheGet(key);
  const tries = [];
  for (let back = 1; back <= 5; back += 1) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back, 1));
    tries.push(String(d.getUTCFullYear()).slice(2) + String(d.getUTCMonth() + 1).padStart(2, '0'));
  }
  const order = cached ? [cached, ...tries.filter((t) => t !== cached)] : tries;
  for (const yymm of order) {
    const text = await getText(bpsUrl(query, yymm, 'c'), ctx.fetchImpl, { cacheTtl: 21600, timeoutMs: 20000 });
    if (text && /^\d/m.test(text)) { cacheSet(key, yymm, 6 * 3600 * 1000); return { yymm, text }; }
  }
  throw new HttpError(502, 'upstream_error', 'Census Building Permits files were not available right now. You were not charged.', { refund: true });
}

export async function buildingPermitsTool(query, ctx) {
  const { yymm, text } = await bpsLatest(query, ctx);
  const prevYear = String(Number(yymm.slice(0, 2)) - 1).padStart(2, '0') + yymm.slice(2);
  const [ytd, lastYear, lastYtd] = await Promise.all([
    getText(bpsUrl(query, yymm, 'y'), ctx.fetchImpl, { cacheTtl: 21600, timeoutMs: 20000 }),
    getText(bpsUrl(query, prevYear, 'c'), ctx.fetchImpl, { cacheTtl: 86400, timeoutMs: 20000 }).catch(() => null),
    getText(bpsUrl(query, prevYear, 'y'), ctx.fetchImpl, { cacheTtl: 86400, timeoutMs: 20000 }).catch(() => null),
  ]);
  const scale = query.cbsa ? 1000 : 1;
  const cur = bpsRows(text);
  const row = bpsMatch(cur, query);
  if (!row) throw new HttpError(404, 'no_match', 'That area is not in the Census Building Permits Survey file. Check the code or city name. You were not charged.', { refund: true });
  const pick = (t) => { if (!t) return null; const p = bpsRows(t); const r = bpsMatch(p, query); return r ? bpsShape(r, p.nameIdx, scale) : null; };
  const month = bpsShape(row, cur.nameIdx, scale);
  const ytdS = pick(ytd);
  const lastM = pick(lastYear);
  const lastY = pick(lastYtd);
  const monthLabel = '20' + yymm.slice(0, 2) + '-' + yymm.slice(2);
  const notes = ['Counts are new privately owned housing units authorized by building permits, from the Census Bureau Building Permits Survey. They cover new residential construction only, not remodels or commercial work.', 'Census publishes each month about 6 to 7 weeks after it ends. Values are construction cost as reported on the permits.'];
  if (query.city) notes.push('City figures cover places that issue their own permits; unincorporated areas are counted under the county.');
  if (query.cbsa) notes.push('Metro figures use the 2023 metro definitions that Census adopted in January 2024.');
  return {
    area: { ...query, name: str(row[cur.nameIdx]) },
    latest_month: monthLabel,
    month,
    month_year_ago: lastM,
    month_change_pct: lastM ? pctChange(month.total_units, lastM.total_units) : null,
    year_to_date: ytdS,
    year_to_date_prior_year: lastY,
    year_to_date_change_pct: ytdS && lastY ? pctChange(ytdS.total_units, lastY.total_units) : null,
    notes,
    source: 'US Census Bureau Building Permits Survey (www2.census.gov/econ/bps)',
  };
}

/* ---------------- zip_housing_trends: ACS 5-year + FHFA HPI (3-digit ZIP) ---------------- */

export function parseZipTrendArgs(args = {}) {
  const zip = str(args.zip);
  if (!/^\d{5}$/.test(zip)) throw bad('invalid_area', 'zip must be 5 digits, for example 95603.');
  return { zip };
}

function fhfaTrend(zip) {
  const z = FHFA_ZIP3.zips[zip.slice(0, 3)];
  if (!z) return null;
  const [type, ...vals] = z;
  const n = vals.length;
  const at = (back) => vals[n - 1 - back] ?? null;
  const [y, q] = FHFA_ZIP3.as_of.split('Q').map(Number);
  return {
    area: zip.slice(0, 3) + 'xx (three-digit ZIP)',
    index_type: FHFA_ZIP3.types[type],
    latest_quarter: FHFA_ZIP3.as_of,
    index_latest: at(0),
    change_1y_pct: pctChange(at(0), at(4)),
    change_3y_pct: pctChange(at(0), at(12)),
    change_5y_pct: pctChange(at(0), at(20)),
    last_8_quarters: vals.slice(-8).map((v, i) => { const k = y * 4 + (q - 1) - 7 + i; return { quarter: Math.floor(k / 4) + 'Q' + ((k % 4) + 1), index: v }; }),
  };
}

const ZIP_VARS = { B25077_001E: 'median_home_value_usd', B25064_001E: 'median_gross_rent_usd', B25003_001E: 'occupied_units', B25003_003E: 'renter_units', B25002_003E: 'vacant_units', B25002_001E: 'housing_units' };

export async function zipHousingTrendsTool(query, ctx) {
  const key = ctx.config?.censusApiKey;
  if (!key) throw new HttpError(501, 'not_configured', 'Census data is not configured on this server. You were not charged.', { refund: true });
  const latest = Number(ctx.config?.acsYear || 2024);
  const years = [latest, latest - 5, latest - 10];
  const stateFips = (ZIP3_STATES[query.zip.slice(0, 3)] || [])[0];
  const fetched = await Promise.all(years.map(async (yr) => {
    if (yr < 2020 && !stateFips) return null;
    const url = 'https://api.census.gov/data/' + yr + '/acs/acs5?get=' + Object.keys(ZIP_VARS).join(',') + '&for=zip%20code%20tabulation%20area:' + query.zip + (yr < 2020 ? '&in=state:' + stateFips : '') + '&key=' + encodeURIComponent(key);
    try {
      const rows = await fetchJson(url, ctx.fetchImpl, { timeoutMs: 12000, headers: { 'user-agent': UA } });
      if (!Array.isArray(rows) || rows.length < 2) return null;
      const [h, v] = rows;
      const o = { year: yr };
      for (const [code, name] of Object.entries(ZIP_VARS)) { const x = num(v[h.indexOf(code)]); o[name] = x != null && x > -100000 ? x : null; }
      return o;
    } catch (err) {
      if (err instanceof HttpError && err.code === 'upstream_error') return null;
      throw err;
    }
  }));
  const acs = fetched.filter(Boolean);
  const fhfa = fhfaTrend(query.zip);
  if (!acs.length && !fhfa) throw new HttpError(404, 'no_match', 'No Census or FHFA housing data for ZIP ' + query.zip + '. You were not charged.', { refund: true });
  const now = acs.find((x) => x.year === latest) || null;
  const ago5 = acs.find((x) => x.year === latest - 5) || null;
  const ago10 = acs.find((x) => x.year === latest - 10) || null;
  const warnings = [];
  if (!now) warnings.push('The Census Bureau has no recent ACS data for this ZIP.');
  return {
    zip: query.zip,
    prices: fhfa ? { fhfa_house_price_index: fhfa } : null,
    census_trend: {
      latest: now ? { survey: 'ACS 5-year ' + (latest - 4) + '-' + latest, median_home_value_usd: now.median_home_value_usd, median_gross_rent_usd: now.median_gross_rent_usd, renter_share_pct: now.occupied_units ? round((now.renter_units / now.occupied_units) * 100, 1) : null, vacancy_rate_pct: now.housing_units ? round((now.vacant_units / now.housing_units) * 100, 1) : null } : null,
      five_years_earlier: ago5 ? { survey: 'ACS 5-year ' + (latest - 9) + '-' + (latest - 5), median_home_value_usd: ago5.median_home_value_usd, median_gross_rent_usd: ago5.median_gross_rent_usd } : null,
      ten_years_earlier: ago10 ? { survey: 'ACS 5-year ' + (latest - 14) + '-' + (latest - 10), median_home_value_usd: ago10.median_home_value_usd, median_gross_rent_usd: ago10.median_gross_rent_usd } : null,
      home_value_change_5y_pct: now && ago5 ? pctChange(now.median_home_value_usd, ago5.median_home_value_usd) : null,
      rent_change_5y_pct: now && ago5 ? pctChange(now.median_gross_rent_usd, ago5.median_gross_rent_usd) : null,
      home_value_change_10y_pct: now && ago10 ? pctChange(now.median_home_value_usd, ago10.median_home_value_usd) : null,
      rent_change_10y_pct: now && ago10 ? pctChange(now.median_gross_rent_usd, ago10.median_gross_rent_usd) : null,
    },
    notes: [
      'FHFA index: repeat sales and appraisals on Fannie Mae and Freddie Mac mortgages for the three-digit ZIP area (developmental index; small areas fall back to the metro or rest-of-state index, shown in index_type). Updated quarterly.',
      'Census figures are 5-year survey averages for the exact ZIP area, so they trail the market by 1 to 3 years. Use them for the long-run trend, not this month.',
    ],
    warnings,
    sources: ['FHFA House Price Index, three-digit ZIP, all-transactions (fhfa.gov)', 'US Census Bureau ACS 5-year (api.census.gov)'],
  };
}

/* ---------------- page_read: cheap text reader that obeys robots.txt ---------------- */

const ROBOT_NAMES = ['zaptollbot', 'zaptoll'];

export function robotsAllows(robotsTxt, path) {
  const groups = [];
  let cur = null;
  let lastWasAgent = false;
  for (const raw of String(robotsTxt || '').split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim();
    const m = /^([A-Za-z-]+)\s*:\s*(.*)$/.exec(line);
    if (!m) continue;
    const field = m[1].toLowerCase();
    const value = m[2].trim();
    if (field === 'user-agent') {
      if (!lastWasAgent || !cur) { cur = { agents: [], rules: [] }; groups.push(cur); }
      cur.agents.push(value.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (cur && (field === 'allow' || field === 'disallow')) cur.rules.push({ allow: field === 'allow', path: value });
  }
  const mine = groups.filter((g) => g.agents.some((a) => ROBOT_NAMES.some((n) => a.includes(n))));
  const use = mine.length ? mine : groups.filter((g) => g.agents.includes('*'));
  let best = null;
  for (const g of use) for (const r of g.rules) {
    if (!r.path) continue;
    const re = new RegExp('^' + r.path.replace(/[.+?^(){}|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\\\$$|\$$/, '$'));
    if (re.test(path) && (!best || r.path.length > best.path.length || (r.path.length === best.path.length && r.allow))) best = r;
  }
  return best ? best.allow : true;
}

export function parsePageReadArgs(args = {}) {
  const url = str(args.url);
  if (!url) throw bad('invalid_url', 'url is required, for example https://example.com.');
  let u;
  try { u = new URL(url); } catch { throw bad('invalid_url', 'url must be a full http or https address.'); }
  if (!/^https?:$/.test(u.protocol)) throw bad('invalid_url', 'url must start with http:// or https://.');
  return { url: u.href, max_chars: intArg(args.max_chars, 8000, 500, 20000, 'max_chars') };
}

async function fetchRobots(origin, ctx) {
  const hit = cacheGet('robots:' + origin);
  if (hit !== undefined) return hit;
  let txt = '';
  try {
    await validateEdgeUrl(origin + '/robots.txt', ctx);
    const res = await ctx.fetchImpl(origin + '/robots.txt', { headers: { 'user-agent': 'ZapTollBot/1.0' }, redirect: 'follow', signal: AbortSignal.timeout(5000) });
    if (res.ok) txt = (await res.text()).slice(0, 200000);
    else if (res.status === 401 || res.status === 403) txt = 'User-agent: *\nDisallow: /';
  } catch {
    txt = '';
  }
  cacheSet('robots:' + origin, txt, 30 * 60 * 1000);
  return txt;
}

export async function pageReadTool(query, ctx) {
  const u = new URL(query.url);
  const robots = await fetchRobots(u.origin, ctx);
  if (!robotsAllows(robots, u.pathname + u.search)) {
    throw new HttpError(403, 'robots_disallowed', 'This site asks bots not to read that page (robots.txt), so ZapToll will not fetch it. You were not charged.', { refund: true });
  }
  const page = await readPublicPageEdge(query.url, { fetchImpl: ctx.fetchImpl, resolveImpl: ctx.resolveImpl, userAgent: 'ZapTollBot/1.0', maxChars: query.max_chars, maxBytes: 1_500_000 });
  return {
    url: page.url,
    final_url: page.final_url,
    title: page.title,
    description: page.description,
    markdown: page.markdown,
    word_count: page.word_count,
    truncated: page.truncated,
    robots_txt: robots ? 'checked, allowed' : 'none found',
    note: 'Plain text and Markdown only; no links list and no JavaScript rendering. Use web_read for links, or page_screenshot for pages that need a browser.',
  };
}

export const DATA_TOOLS_2 = [
  { name: 'insider_trades', priceKey: 'insiderTrades', parse: parseInsiderArgs, run: insiderTradesTool },
  { name: 'earnings_calendar', priceKey: 'earningsCalendar', parse: parseEarningsArgs, run: earningsCalendarTool },
  { name: 'building_permits', priceKey: 'buildingPermits', parse: parsePermitArgs, run: buildingPermitsTool },
  { name: 'zip_housing_trends', priceKey: 'zipHousingTrends', parse: parseZipTrendArgs, run: zipHousingTrendsTool },
  { name: 'page_read', priceKey: 'pageRead', parse: parsePageReadArgs, run: pageReadTool },
  { name: 'token_verdict', priceKey: 'tokenVerdict', parse: parseTokenVerdictArgs, run: tokenVerdictTool },
];
