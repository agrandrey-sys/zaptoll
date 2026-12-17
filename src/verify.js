import { HttpError } from './errors.js';

/**
 * verify_asset: one due-diligence call for a US property, a US-listed stock, or a crypto token or wallet.
 * It fans out in parallel across ZapToll's existing data modules and returns one envelope:
 *   { type, subject, verdict: { level, summary, flags[] }, sections, sources, missing, notes, disclaimer, as_of }
 * Each section is { status: 'ok' | 'unavailable', ... }. A slow or failing upstream makes its section
 * 'unavailable' (listed in missing) instead of failing the call. The call only fails (and is refunded) when
 * the subject cannot be resolved at all or every section is unavailable.
 * Not built on purpose (see data-tools-2.js): Congress trades and FINRA short interest, whose terms bar resale.
 * The data modules arrive in ctx.modules so this file has no import cycle and tests can stub them.
 */

export const VERIFY_TYPES = ['property', 'stock', 'crypto'];
export const VERIFY_DISCLAIMER = 'Automated checks of public data. A screening signal only, not financial, investment, legal, insurance or appraisal advice, and not a recommendation to buy, sell or lend. Sections marked unavailable were not checked.';
export const SECTION_TIMEOUT_MS = 15_000;

const EVM_ADDR = /^0x[0-9a-fA-F]{40}$/;
const B58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const TICKER = /^[A-Za-z][A-Za-z0-9.\-]{0,9}$/;
const COMMON_COINS = new Set(['BTC', 'ETH', 'SOL', 'USDT', 'USDC', 'XRP', 'BNB', 'DOGE', 'ADA', 'AVAX', 'SHIB', 'DOT', 'TRX', 'LINK', 'MATIC', 'LTC', 'PEPE']);

function bad(code, message) { return new HttpError(400, code, message); }
function str(v) { return v == null ? '' : String(v).replace(/\s+/g, ' ').trim(); }
function round(v, d = 1) { if (v == null || !Number.isFinite(Number(v))) return null; const f = 10 ** d; return Math.round(Number(v) * f) / f; }
function money(n) { if (n == null) return 'unknown'; const a = Math.abs(n); const s = a >= 1e9 ? round(a / 1e9, 2) + 'B' : a >= 1e6 ? round(a / 1e6, 2) + 'M' : a >= 1e3 ? round(a / 1e3, 1) + 'K' : String(round(a, 0)); return (n < 0 ? '-$' : '$') + s; }

/** Decide what kind of subject a target string is. Returns null when it cannot tell. */
export function detectType(target) {
  const t = str(target);
  if (EVM_ADDR.test(t) || (B58.test(t) && !/^\d+$/.test(t))) return 'crypto';
  if (/^\d{5}(-\d{4})?$/.test(t)) return 'property';
  if (/\d/.test(t) && /\s/.test(t) && t.length >= 8) return 'property';
  if (TICKER.test(t) && !COMMON_COINS.has(t.toUpperCase())) return 'stock';
  return null;
}

export function parseVerifyArgs(args = {}) {
  const target = str(args.target ?? args.address ?? args.ticker ?? args.symbol ?? args.zip ?? args.q);
  if (!target) throw bad('invalid_target', 'target is required: a US street address or ZIP, a US stock ticker such as AAPL, or a crypto token or wallet address.');
  if (target.length > 200) throw bad('invalid_target', 'target must be 200 characters or fewer.');
  let type = str(args.type).toLowerCase();
  if (type === 'auto') type = '';
  if (type === 'real_estate' || type === 'address') type = 'property';
  if (type === 'equity') type = 'stock';
  if (type === 'token') type = 'crypto';
  if (type && !VERIFY_TYPES.includes(type)) throw bad('invalid_type', 'type must be property, stock, crypto or auto.');
  if (!type) {
    type = detectType(target);
    if (!type) {
      if (COMMON_COINS.has(target.toUpperCase())) throw bad('invalid_target', target.toUpperCase() + ' looks like a coin symbol. For crypto, send the token contract or mint address and set chain. For a quick price use crypto_quote.');
      throw bad('invalid_target', 'Could not tell what that target is. Send a full US street address with house number, a 5-digit ZIP, a stock ticker, or a crypto address, or set type to property, stock or crypto.');
    }
  }
  if (type === 'property') {
    const zip = /^\d{5}(-\d{4})?$/.test(target) ? target.slice(0, 5) : null;
    if (zip) return { type, zip };
    if (target.length < 8 || !/\d/.test(target)) throw bad('invalid_target', 'A property target must be a full US street address with a house number, city and state or ZIP (8 to 200 characters), or a 5-digit ZIP.');
    return { type, address: target };
  }
  if (type === 'stock') {
    if (!TICKER.test(target)) throw bad('invalid_target', 'A stock target must look like a ticker symbol, for example AAPL or BRK-B.');
    return { type, ticker: target.toUpperCase() };
  }
  const chain = str(args.chain).toLowerCase();
  return { type, address: target, ...(chain ? { chain } : {}), ...(args.kind ? { kind: str(args.kind).toLowerCase() } : {}) };
}

/** Run one section with a deadline. Never throws. */
export async function runSection(name, fn, timeoutMs = SECTION_TIMEOUT_MS) {
  let timer;
  try {
    const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new HttpError(504, 'section_timeout', 'timed out after ' + Math.round(timeoutMs / 1000) + ' seconds')), timeoutMs); });
    const data = await Promise.race([Promise.resolve().then(fn), timeout]);
    return { name, ok: true, data };
  } catch (err) {
    const reason = err instanceof HttpError ? err.message.replace(/\s*You were not charged\.?/i, '').trim() : 'failed unexpectedly';
    return { name, ok: false, reason: reason || 'failed' };
  } finally {
    clearTimeout(timer);
  }
}

const flag = (id, severity, section, message) => ({ id, severity, section, message });

function level(flags, okCount) {
  if (!okCount) return 'insufficient_data';
  if (flags.some((f) => f.severity === 'high')) return 'high_risk';
  if (flags.some((f) => f.severity === 'warn')) return 'caution';
  return 'clear';
}

const LEVEL_TEXT = { clear: 'No red flags in the checks that ran.', caution: 'Some things need a closer look.', high_risk: 'Serious red flags found.', insufficient_data: 'Not enough data to judge.' };

function assemble({ type, subject, parts, flags, notes = [], extraMissing = [], headline, forceLevel }) {
  const sections = {};
  const missing = [...extraMissing];
  const used = new Set();
  let okCount = 0;
  for (const p of parts) {
    if (p.skipped) { sections[p.name] = { status: 'skipped', reason: p.skipped }; missing.push({ section: p.name, reason: p.skipped }); continue; }
    if (p.ok) { okCount += 1; sections[p.name] = { status: 'ok', ...p.data }; for (const s of p.sources || []) used.add(s); }
    else { sections[p.name] = { status: 'unavailable', reason: p.reason }; missing.push({ section: p.name, reason: p.reason }); }
  }
  const lvl = forceLevel && okCount ? forceLevel : level(flags, okCount);
  const order = { high: 0, warn: 1, info: 2 };
  flags.sort((a, b) => order[a.severity] - order[b.severity]);
  const top = flags.filter((f) => f.severity !== 'info').slice(0, 3).map((f) => f.message);
  return {
    type,
    subject,
    verdict: { level: lvl, summary: [headline, LEVEL_TEXT[lvl], top.length ? 'Top flags: ' + top.join(' ') : ''].filter(Boolean).join(' '), flags, sections_checked: okCount, sections_total: parts.length },
    sections,
    sources: [...used],
    missing,
    notes,
    disclaimer: VERIFY_DISCLAIMER,
    as_of: new Date().toISOString(),
  };
}

function failIfNothing(parts, what) {
  if (!parts.some((p) => p.ok)) throw new HttpError(502, 'upstream_error', 'Every data source for this ' + what + ' was unavailable (' + parts.map((p) => p.reason).filter(Boolean)[0] + '). You were not charged.', { refund: true });
}

/* ---------------- property ---------------- */

async function verifyProperty(query, ctx) {
  const m = ctx.modules;
  const flags = [];
  const notes = [];
  const timeoutMs = ctx.sectionTimeoutMs ?? SECTION_TIMEOUT_MS;
  let place = null;
  let zip = query.zip || null;
  let subject;
  const parts = [];
  if (query.address) {
    place = await m.propertyLookup({ address: query.address }, ctx.fetchImpl, ctx.config); // 404 no_match refunds
    zip = place.address?.zip || null;
    subject = { type: 'property', query: query.address, matched_address: place.matched_address, address: place.address, location: place.location, county: place.geography?.county || null, county_fips: place.geography?.county_fips || null, census_tract: place.geography?.census_tract || null, place: place.geography?.place || null, congressional_district: place.geography?.congressional_district || null };
    const loc = place.location || {};
    const resolved = { query: query.address, matched_address: place.matched_address, lat: loc.lat, lon: loc.lon, state: place.address?.state || place.geography?.state || null, state_fips: place.geography?.state_fips || null, county: place.geography?.county || null, county_fips: place.geography?.county_fips || null, census_tract: place.geography?.census_tract || null, zip };
    // Address facts already fetched by the geocode step: flood zone and tract neighborhood.
    parts.push({ name: 'address', ok: true, data: { flood_zone: place.flood, neighborhood: place.neighborhood, warnings: place.warnings || [] }, sources: place.sources });
    const stateAbbr = resolved.state;
    const tasks = [];
    tasks.push(runSection('hazards', async () => {
      const r = await m.propertyRiskTool({ lat: loc.lat, lon: loc.lon }, ctx);
      return { overall: r.overall, top_hazards: r.top_hazards, hazards: (r.hazards || []).slice(0, 6), california_fire_hazard_zone: r.california_fire_hazard_zone || null, warnings: r.warnings || [], notes: r.notes };
    }, timeoutMs).then((p) => ({ ...p, sources: p.ok ? ['FEMA National Risk Index', ...(stateAbbr === 'CA' ? ['CAL FIRE Fire Hazard Severity Zones'] : [])] : [] })));
    tasks.push(runSection('insurance', async () => {
      const r = await m.insuranceEstimateTool({ address: query.address, resolved }, ctx);
      return { estimate_not_quote: true, homeowners: r.homeowners, renters: r.renters, flood: r.flood ? { zone: r.flood.zone, special_flood_hazard_area: r.flood.special_flood_hazard_area, likely_required_by_lender: r.flood.likely_required_by_lender, nfip_policies_in_zip: r.flood.nfip_policies_in_zip } : null, earthquake: r.earthquake || null, warnings: r.warnings || [] };
    }, timeoutMs).then((p) => ({ ...p, sources: p.ok ? ['NAIC state average premiums (via III)', 'FEMA OpenFEMA NFIP policies'] : [] })));
    tasks.push(runSection('building_permits', async () => {
      const out = {};
      const [county, city] = await Promise.allSettled([
        resolved.county_fips ? m.buildingPermitsTool({ county_fips: resolved.county_fips }, ctx) : Promise.reject(new HttpError(404, 'no_match', 'No county for this address.')),
        place.geography?.place && stateAbbr ? m.buildingPermitsTool({ city: place.geography.place, state: stateAbbr }, ctx) : Promise.resolve(null),
      ]);
      if (county.status === 'fulfilled') out.county = permitBrief(county.value);
      if (city.status === 'fulfilled' && city.value) out.city = permitBrief(city.value);
      if (!out.county && !out.city) throw county.status === 'rejected' ? county.reason : new HttpError(404, 'no_match', 'No permit data.');
      out.note = 'New privately owned housing units authorized by building permits (Census Building Permits Survey). New residential construction only, not remodels, and not permit records for this parcel. Published about 6 to 7 weeks after month end.';
      return out;
    }, timeoutMs).then((p) => ({ ...p, sources: p.ok ? ['US Census Bureau Building Permits Survey'] : [] })));
    if (zip) {
      tasks.push(runSection('market_trends', async () => zipTrendBrief(await m.zipHousingTrendsTool({ zip }, ctx)), timeoutMs).then((p) => ({ ...p, sources: p.ok ? ['FHFA House Price Index', 'US Census Bureau ACS 5-year'] : [] })));
      tasks.push(runSection('area_demographics', async () => { const r = await m.areaDemographicsTool(m.parseAreaArgs({ zip }), ctx); return { area: r.area?.name || null, people: r.people, income: r.income, housing: r.housing, survey: r.survey }; }, timeoutMs).then((p) => ({ ...p, sources: p.ok ? ['US Census Bureau ACS 5-year'] : [] })));
    } else {
      parts.push({ name: 'market_trends', skipped: 'No ZIP code on the matched address.' });
    }
    parts.push(...await Promise.all(tasks));
  } else {
    subject = { type: 'property', query: zip, zip, scope: 'zip' };
    notes.push('ZIP-only target: address-level checks (flood zone, hazards, insurance, county permits) need a full street address and were skipped.');
    parts.push({ name: 'address', skipped: 'ZIP-only target; send a street address for address-level checks.' });
    for (const n of ['hazards', 'insurance', 'building_permits']) parts.push({ name: n, skipped: 'Needs a full street address.' });
    parts.push(...await Promise.all([
      runSection('market_trends', async () => zipTrendBrief(await m.zipHousingTrendsTool({ zip }, ctx)), timeoutMs).then((p) => ({ ...p, sources: p.ok ? ['FHFA House Price Index', 'US Census Bureau ACS 5-year'] : [] })),
      runSection('area_demographics', async () => { const r = await m.areaDemographicsTool(m.parseAreaArgs({ zip }), ctx); return { area: r.area?.name || null, people: r.people, income: r.income, housing: r.housing, survey: r.survey }; }, timeoutMs).then((p) => ({ ...p, sources: p.ok ? ['US Census Bureau ACS 5-year'] : [] })),
    ]));
  }
  const by = Object.fromEntries(parts.map((p) => [p.name, p]));
  // Flags.
  const flood = by.address?.ok ? by.address.data.flood_zone : null;
  if (flood?.special_flood_hazard_area) flags.push(flag('flood_sfha', 'high', 'address', 'In a FEMA Special Flood Hazard Area (zone ' + flood.zone + '); flood insurance is usually required for a federally backed mortgage.'));
  else if (flood?.zone && /0\.2/.test(flood.zone_subtype || '')) flags.push(flag('flood_moderate', 'warn', 'address', 'In the 0.2% annual chance (500-year) flood area (zone ' + flood.zone + ').'));
  const cal = by.hazards?.ok ? by.hazards.data.california_fire_hazard_zone : null;
  if (cal?.zone === 'Very High') flags.push(flag('cal_fire_very_high', 'high', 'hazards', 'CAL FIRE Very High fire hazard severity zone.'));
  else if (cal?.zone === 'High') flags.push(flag('cal_fire_high', 'warn', 'hazards', 'CAL FIRE High fire hazard severity zone.'));
  if (by.hazards?.ok) {
    const o = by.hazards.data.overall || {};
    if (o.risk_rating === 'Very High') flags.push(flag('nri_overall_very_high', 'high', 'hazards', 'FEMA National Risk Index overall risk is Very High for this census tract.'));
    else if (o.risk_rating === 'Relatively High') flags.push(flag('nri_overall_high', 'warn', 'hazards', 'FEMA National Risk Index overall risk is Relatively High for this census tract.'));
    for (const h of (by.hazards.data.hazards || []).filter((x) => x.rating === 'Very High' || x.rating === 'Relatively High').slice(0, 3)) flags.push(flag('hazard_' + String(h.code || h.hazard).toLowerCase(), h.rating === 'Very High' ? 'high' : 'warn', 'hazards', h.hazard + ' risk is ' + h.rating + ' (national percentile ' + h.score + ').'));
  }
  if (by.insurance?.ok) {
    const t = by.insurance.data.homeowners?.annual_typical_usd;
    if (t != null) flags.push(flag('insurance_estimate', 'info', 'insurance', 'Estimated homeowners insurance about ' + money(t) + ' a year (an estimate, not a quote).'));
  }
  if (by.building_permits?.ok) {
    const c = by.building_permits.data.county || by.building_permits.data.city;
    if (c?.year_to_date_change_pct != null && c.year_to_date_change_pct <= -25) flags.push(flag('permits_falling', 'info', 'building_permits', 'New-home permits are down ' + Math.abs(c.year_to_date_change_pct) + '% year to date in ' + c.area + '.'));
    if (c?.year_to_date_change_pct != null && c.year_to_date_change_pct >= 40) flags.push(flag('permits_surging', 'info', 'building_permits', 'New-home permits are up ' + c.year_to_date_change_pct + '% year to date in ' + c.area + ', so more supply is coming.'));
  }
  if (by.market_trends?.ok) {
    const p = by.market_trends.data.price_index;
    if (p?.change_1y_pct != null && p.change_1y_pct <= -5) flags.push(flag('prices_falling', 'warn', 'market_trends', 'Home prices in the ' + p.area + ' fell ' + Math.abs(p.change_1y_pct) + '% over the last year (FHFA).'));
    else if (p?.change_1y_pct != null && p.change_1y_pct <= -2) flags.push(flag('prices_softening', 'info', 'market_trends', 'Home prices in the ' + p.area + ' are down ' + Math.abs(p.change_1y_pct) + '% over the last year (FHFA).'));
    if (p?.change_1y_pct != null && p.change_1y_pct >= 0) flags.push(flag('prices_1y', 'info', 'market_trends', 'Home prices in the ' + p.area + ' are up ' + p.change_1y_pct + '% over the last year (FHFA).'));
    const vac = by.market_trends.data.census?.vacancy_rate_pct;
    if (vac != null && vac >= 15) flags.push(flag('vacancy_high', 'warn', 'market_trends', 'ZIP vacancy rate is ' + vac + '%.'));
  }
  const headline = place ? 'Property check for ' + (place.matched_address || query.address) + '.' : 'Market check for ZIP ' + zip + '.';
  const out = assemble({ type: 'property', subject, parts, flags, notes: [...notes, 'Parcel facts (owner, beds, baths, square feet, sale history, valuation) and permit records for the exact parcel are not included: those need a paid provider.', 'Hazard ratings describe the census tract, not the parcel.', ...(place?.attribution ? [place.attribution] : [])] });
  out.verdict.summary = [headline, out.verdict.summary].join(' ');
  failIfNothing(parts.filter((p) => !p.skipped), 'property');
  return out;
}

function permitBrief(r) {
  return {
    area: r.area?.name || null,
    latest_month: r.latest_month,
    month_units: r.month?.total_units ?? null,
    month_change_pct: r.month_change_pct ?? null,
    year_to_date_units: r.year_to_date?.total_units ?? null,
    year_to_date_value_usd: r.year_to_date?.total_value_usd ?? null,
    year_to_date_change_pct: r.year_to_date_change_pct ?? null,
    single_family_units_ytd: r.year_to_date?.single_family_units ?? null,
    five_plus_units_ytd: r.year_to_date?.five_plus_units ?? null,
    notes: r.notes,
  };
}

function zipTrendBrief(r) {
  const f = r.prices?.fhfa_house_price_index;
  const c = r.census_trend || {};
  return {
    zip: r.zip,
    price_index: f ? { area: f.area, index_type: f.index_type, latest_quarter: f.latest_quarter, change_1y_pct: f.change_1y_pct, change_3y_pct: f.change_3y_pct, change_5y_pct: f.change_5y_pct } : null,
    census: c.latest ? { survey: c.latest.survey, median_home_value_usd: c.latest.median_home_value_usd, median_gross_rent_usd: c.latest.median_gross_rent_usd, renter_share_pct: c.latest.renter_share_pct, vacancy_rate_pct: c.latest.vacancy_rate_pct, home_value_change_5y_pct: c.home_value_change_5y_pct, rent_change_5y_pct: c.rent_change_5y_pct, home_value_change_10y_pct: c.home_value_change_10y_pct, rent_change_10y_pct: c.rent_change_10y_pct } : null,
    warnings: r.warnings || [],
  };
}

/* ---------------- stock ---------------- */

const EVENT_ITEMS = {
  '1.03': ['high', 'bankruptcy or receivership'],
  '3.01': ['high', 'notice of delisting or failure to meet a listing rule'],
  '4.02': ['high', 'non-reliance on previously issued financial statements'],
  '4.01': ['warn', 'change of auditor'],
  '2.06': ['warn', 'material impairment'],
  '1.05': ['warn', 'cybersecurity incident'],
  '2.04': ['warn', 'triggering event that accelerates a financial obligation'],
  '5.02': ['info', 'executive or director departure or appointment'],
};

function recentEvents(sub, nowMs) {
  const r = sub?.filings?.recent || {};
  const events = [];
  const late = [];
  const cutoff = nowMs - 180 * 86400_000;
  for (let i = 0; i < (r.form || []).length; i += 1) {
    const filed = r.filingDate?.[i];
    if (!filed || Date.parse(filed + 'T00:00:00Z') < cutoff) continue;
    const form = r.form[i];
    if (/^NT 10-[KQ]/.test(form)) late.push({ form, filed });
    if (form === '8-K' || form === '8-K/A') {
      for (const item of String(r.items?.[i] || '').split(',').map((x) => x.trim())) {
        if (EVENT_ITEMS[item]) events.push({ filed, item, severity: EVENT_ITEMS[item][0], meaning: EVENT_ITEMS[item][1] });
      }
    }
  }
  return { events: events.slice(0, 12), late };
}

async function verifyStock(query, ctx) {
  const m = ctx.modules;
  const t = query.ticker;
  const timeoutMs = ctx.sectionTimeoutMs ?? SECTION_TIMEOUT_MS;
  const nowMs = ctx.now ?? Date.now();
  const sec = ctx.providers?.sec_edgar;
  const [quote, company, financials, insiders, earnings] = await Promise.all([
    runSection('quote', async () => {
      const r = await m.stockQuotes([t], ctx.fetchImpl, ctx.config);
      const q = r.quotes[0];
      return { ...q, delayed: r.delayed, note: r.note };
    }, timeoutMs),
    runSection('company', async () => {
      if (!sec) throw new HttpError(500, 'internal', 'SEC provider missing.');
      const hit = (await sec.findCandidates({ ticker: t }))[0];
      if (!hit) throw new HttpError(404, 'no_match', 'No SEC filer for ticker ' + t + '.');
      const sub = await sec.loadSubmission(hit.cik);
      const ev = recentEvents(sub, nowMs);
      return { name: sub?.name || hit.name || null, cik: String(hit.cik).padStart(10, '0'), ticker: t, exchanges: sub?.exchanges || [], sic: sub?.sic || null, sic_description: sub?.sicDescription || null, state_of_incorporation: sub?.stateOfIncorporation || null, fiscal_year_end: sub?.fiscalYearEnd || null, recent_8k_events: ev.events, late_filing_notices: ev.late, sec_filings_url: 'https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=' + hit.cik };
    }, timeoutMs),
    runSection('financials', async () => {
      const r = await m.companyFinancialsTool(m.parseFinancialsArgs({ ticker: t, period: 'annual', limit: 3 }), ctx);
      return { period_type: r.period_type, currency: r.currency, periods: r.periods, shares_outstanding: r.shares_outstanding, notes: r.notes };
    }, timeoutMs),
    runSection('insider_activity', async () => {
      const r = await m.insiderTradesTool({ ticker: t, limit: 10, buys_only: false }, ctx);
      return { summary: r.summary, filings: (r.filings || []).slice(0, 5).map((f) => ({ filed: f.filed, form: f.form, owners: f.owners, transactions: (f.transactions || []).slice(0, 3), url: f.url })), notes: r.notes };
    }, timeoutMs),
    runSection('earnings', async () => {
      const r = await m.earningsCalendarTool({ tickers: [t] }, ctx);
      const c = r.companies?.[0];
      if (!c || c.error) throw new HttpError(404, 'no_match', c?.error || 'No earnings data.');
      return { next_earnings_estimate: c.next_earnings_estimate, recent_earnings_releases: (c.recent_earnings_releases || []).slice(0, 3), recent_reports: c.recent_reports, notes: r.notes };
    }, timeoutMs),
  ]);
  const parts = [quote, company, financials, insiders, earnings];
  const srcOf = { quote: 'Yahoo Finance / Finnhub delayed quote', company: 'SEC EDGAR company submissions', financials: 'SEC EDGAR XBRL company concepts', insider_activity: 'SEC EDGAR Form 4 filings', earnings: 'SEC EDGAR 8-K Item 2.02 filings' };
  for (const p of parts) if (p.ok) p.sources = [srcOf[p.name]];
  if (!company.ok && !quote.ok && /no SEC filer|no quote|no match|not found/i.test((company.reason || '') + (quote.reason || ''))) {
    throw new HttpError(404, 'no_match', 'No US-listed company or quote found for ' + t + '. You were not charged.', { refund: true });
  }
  failIfNothing(parts, 'ticker');
  const flags = [];
  if (company.ok) {
    for (const e of company.data.recent_8k_events) {
      if (e.severity === 'info') continue;
      flags.push(flag('8k_item_' + e.item, e.severity, 'company', 'SEC 8-K Item ' + e.item + ' filed ' + e.filed + ': ' + e.meaning + '.'));
    }
    for (const l of company.data.late_filing_notices.slice(0, 2)) flags.push(flag('late_filing', 'warn', 'company', 'Filed a late-filing notice (' + l.form + ') on ' + l.filed + '.'));
    if (company.data.recent_8k_events.some((e) => e.item === '5.02')) flags.push(flag('exec_change', 'info', 'company', 'Executive or director change reported in the last 180 days (8-K Item 5.02).'));
  }
  if (financials.ok) {
    const [cur, prev] = financials.data.periods;
    if (cur?.net_income_usd != null && cur.net_income_usd < 0) flags.push(flag('net_loss', 'warn', 'financials', 'Net loss of ' + money(cur.net_income_usd) + ' in the fiscal year ending ' + cur.period_end + '.'));
    if (cur?.free_cash_flow_usd != null && cur.free_cash_flow_usd < 0) flags.push(flag('negative_fcf', 'info', 'financials', 'Free cash flow was ' + money(cur.free_cash_flow_usd) + ' in the fiscal year ending ' + cur.period_end + '.'));
    if (cur?.revenue_usd != null && prev?.revenue_usd) {
      const ch = round(((cur.revenue_usd - prev.revenue_usd) / Math.abs(prev.revenue_usd)) * 100, 1);
      if (ch <= -10) flags.push(flag('revenue_decline', 'warn', 'financials', 'Revenue fell ' + Math.abs(ch) + '% year over year.'));
      else if (ch >= 10) flags.push(flag('revenue_growth', 'info', 'financials', 'Revenue grew ' + ch + '% year over year.'));
    }
    if (cur?.total_liabilities_usd != null && cur?.shareholders_equity_usd != null && cur.shareholders_equity_usd < 0) flags.push(flag('negative_equity', 'warn', 'financials', 'Shareholders equity is negative (' + money(cur.shareholders_equity_usd) + ').'));
  }
  if (insiders.ok) {
    const s = insiders.data.summary || {};
    if ((s.open_market_buys || 0) > 0) flags.push(flag('insider_buying', 'info', 'insider_activity', 'Insiders made ' + s.open_market_buys + ' open-market purchase(s) worth ' + money(s.open_market_buy_value_usd) + ' in the latest filings.'));
    if ((s.open_market_sale_value_usd || 0) >= 1_000_000 && !(s.open_market_buys > 0)) flags.push(flag('insider_selling', 'info', 'insider_activity', 'Insiders sold ' + money(s.open_market_sale_value_usd) + ' on the open market in the latest filings with no open-market buys.'));
  }
  if (earnings.ok && earnings.data.next_earnings_estimate) {
    const days = Math.round((Date.parse(earnings.data.next_earnings_estimate.date + 'T00:00:00Z') - nowMs) / 86400_000);
    if (days >= -1 && days <= 10) flags.push(flag('earnings_soon', 'info', 'earnings', 'Earnings expected around ' + earnings.data.next_earnings_estimate.date + ' (our estimate, not a confirmed date).'));
  }
  if (quote.ok && Math.abs(Number(quote.data.change_pct ?? quote.data.percent_change ?? 0)) >= 8) flags.push(flag('big_move', 'info', 'quote', 'Moved ' + round(quote.data.change_pct ?? quote.data.percent_change, 1) + '% in the latest session.'));
  const subject = { type: 'stock', ticker: t, name: company.ok ? company.data.name : null, cik: company.ok ? company.data.cik : null, exchanges: company.ok ? company.data.exchanges : [], price_usd: quote.ok ? (quote.data.price ?? quote.data.price_usd ?? null) : null };
  return assemble({
    type: 'stock', subject, parts, flags,
    headline: 'Due diligence on ' + (subject.name || t) + ' (' + t + ').',
    notes: ['Insider trades, filings and financials come from SEC EDGAR. Quotes are delayed up to 15 minutes.', 'Congress trades and short interest are not included: their data terms bar resale.', 'A screening signal from public filings, not a buy or sell recommendation.'],
  });
}

/* ---------------- crypto ---------------- */

async function verifyCrypto(query, ctx) {
  const m = ctx.modules;
  const q = m.parseTokenVerdictArgs({ address: query.address, ...(query.chain ? { chain: query.chain } : {}), ...(query.kind ? { kind: query.kind } : {}) });
  const p = await runSection('token_verdict', () => m.tokenVerdictTool(q, { ...ctx, channel: ctx.channel || 'credits' }), ctx.sectionTimeoutMs ?? 25_000);
  if (!p.ok) throw new HttpError(502, 'upstream_error', 'The token checks were unavailable (' + p.reason + '). You were not charged.', { refund: true });
  const v = p.data;
  const flags = [];
  for (const c of v.checks || []) {
    if (c.status === 'fail') flags.push(flag('check_' + c.id, 'high', 'token_verdict', (c.label ? c.label + ': ' : '') + (c.detail || 'failed')));
    else if (c.status === 'warn') flags.push(flag('check_' + c.id, 'warn', 'token_verdict', (c.label ? c.label + ': ' : '') + (c.detail || 'warning')));
  }
  if (v.market?.liquidity_usd != null && v.market.liquidity_usd < 50_000) flags.push(flag('thin_liquidity', 'warn', 'token_verdict', 'Liquidity is only ' + money(v.market.liquidity_usd) + '. Expect heavy slippage.'));
  const lvl = ['A', 'B'].includes(v.grade) ? 'clear' : v.grade === 'C' ? 'caution' : 'high_risk';
  if (lvl === 'high_risk' && !flags.some((f) => f.severity === 'high')) flags.push(flag('grade_' + v.grade, 'high', 'token_verdict', 'Risk grade ' + v.grade + ' (' + v.score + '/100).'));
  if (lvl === 'caution' && !flags.some((f) => f.severity !== 'info')) flags.push(flag('grade_C', 'warn', 'token_verdict', 'Risk grade C (' + v.score + '/100).'));
  const subject = { type: 'crypto', address: q.address, chain: q.chain, kind: v.kind || q.kind, token: v.token || null, wallet: v.wallet || null };
  const { sources, ...rest } = v;
  const out = assemble({
    type: 'crypto', subject, parts: [{ ...p, data: rest, sources: sources || [] }], flags, forceLevel: lvl,
    headline: 'Crypto ' + (subject.kind === 'wallet' ? 'wallet' : 'token') + ' check on ' + q.chain + ': grade ' + v.grade + ' (' + v.score + '/100, ' + v.verdict + ').',
    notes: ['The grade and checks come from ZapToll token_verdict (on-chain authority, holder, liquidity and sell-simulation checks plus DexScreener market data).', 'Risk signal only, not a recommendation to buy or sell.'],
  });
  out.verdict.grade = v.grade;
  out.verdict.score = v.score;
  return out;
}

export async function verifyAssetTool(query, ctx = {}) {
  if (!ctx.modules) throw new HttpError(500, 'internal', 'verify_asset data modules are not wired.');
  if (query.type === 'property') return verifyProperty(query, ctx);
  if (query.type === 'stock') return verifyStock(query, ctx);
  if (query.type === 'crypto') return verifyCrypto(query, ctx);
  throw bad('invalid_type', 'type must be property, stock or crypto.');
}
