import assert from 'node:assert/strict';
import test from 'node:test';
import { detectType, parseVerifyArgs, runSection, verifyAssetTool } from '../src/verify.js';
import { HttpError } from '../src/errors.js';
import { parseTokenVerdictArgs } from '../src/token-verdict.js';

const NOW = Date.parse('2026-12-17T12:00:00Z');
const MINT = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';

const permit = (name, ytdChange) => ({ area: { name }, latest_month: '2026-10', month: { total_units: 100 }, month_change_pct: -5, year_to_date: { total_units: 1000, total_value_usd: 1e8, single_family_units: 300, five_plus_units: 600 }, year_to_date_change_pct: ytdChange, notes: ['n'] });

function modules(over = {}) {
  return {
    propertyLookup: async () => ({
      matched_address: '1700 CONVENTION CENTER DR, MIAMI BEACH, FL, 33139',
      address: { street: '1700 CONVENTION CENTER DR', city: 'MIAMI BEACH', state: 'FL', zip: '33139' },
      location: { lat: 25.792247, lon: -80.134934 },
      geography: { state: 'FL', state_fips: '12', county: 'Miami-Dade County', county_fips: '12086', place: 'Miami Beach', census_tract: '12086004407', congressional_district: '24' },
      flood: { zone: 'AE', zone_subtype: null, special_flood_hazard_area: true },
      neighborhood: { median_home_value_usd: 500000 },
      warnings: [], attribution: 'Census attribution.', sources: ['US Census Geocoder', 'FEMA National Flood Hazard Layer'],
    }),
    propertyRiskTool: async () => ({ overall: { risk_rating: 'Relatively Low' }, top_hazards: ['Hurricane'], hazards: [{ hazard: 'Hurricane', code: 'HRCN', rating: 'Relatively High', score: 95.1 }, { hazard: 'Heat wave', code: 'HWAV', rating: 'Relatively Low', score: 30 }], california_fire_hazard_zone: null, warnings: [], notes: [] }),
    insuranceEstimateTool: async (q) => { assert.equal(q.resolved.county_fips, '12086'); assert.equal(q.resolved.zip, '33139'); return { homeowners: { annual_typical_usd: 2880, annual_low_usd: 2160, annual_high_usd: 3890 }, renters: {}, flood: { zone: 'AE', special_flood_hazard_area: true, likely_required_by_lender: true, nfip_policies_in_zip: { policies: 5 } }, earthquake: { rating: 'Very Low' }, warnings: [] }; },
    buildingPermitsTool: async (q) => (q.county_fips ? permit('Miami-Dade County', -30) : permit('Miami Beach city', 12)),
    zipHousingTrendsTool: async (q) => ({ zip: q.zip, prices: { fhfa_house_price_index: { area: '331xx (three-digit ZIP)', index_type: 'metro', latest_quarter: '2026Q3', change_1y_pct: -6.2, change_3y_pct: 10, change_5y_pct: 40 } }, census_trend: { latest: { survey: 'ACS 5-year 2020-2024', median_home_value_usd: 500000, median_gross_rent_usd: 2000, renter_share_pct: 60, vacancy_rate_pct: 17 }, home_value_change_5y_pct: 30, rent_change_5y_pct: 20 }, warnings: [] }),
    areaDemographicsTool: async () => ({ area: { name: 'ZCTA5 33139' }, people: { population: 30000 }, income: { median_household_income_usd: 80000 }, housing: { owner_occupied_pct: 40 }, survey: 'ACS 2024' }),
    parseAreaArgs: (a) => a,
    stockQuotes: async () => ({ quotes: [{ symbol: 'AAPL', price: 200, change_pct: 1.2 }], delayed: true, note: 'Delayed.' }),
    companyFinancialsTool: async () => ({ period_type: 'annual', currency: 'USD', periods: [{ period_end: '2026-09-26', revenue_usd: 80, net_income_usd: -5e6, free_cash_flow_usd: -2e6, shareholders_equity_usd: 10, total_liabilities_usd: 5 }, { period_end: '2025-09-27', revenue_usd: 100 }], shares_outstanding: null, notes: [] }),
    parseFinancialsArgs: (a) => a,
    insiderTradesTool: async () => ({ summary: { filings: 10, open_market_buys: 0, open_market_sales: 3, open_market_sale_value_usd: 5_000_000 }, filings: [], notes: [] }),
    earningsCalendarTool: async (q) => ({ companies: [{ ticker: q.tickers[0], next_earnings_estimate: { date: '2026-12-20' }, recent_earnings_releases: [], recent_reports: [] }], notes: [] }),
    parseTokenVerdictArgs,
    tokenVerdictTool: async (q) => ({ chain: q.chain, address: q.address, kind: 'token', grade: 'F', score: 12, verdict: 'high risk', confidence: 'high', summary: 'Grade F.', reasons: ['Mint authority active.'], checks: [{ id: 'mint_authority', label: 'Mint authority', status: 'fail', detail: 'Mint authority is still active.' }, { id: 'age', label: 'Token age', status: 'pass', detail: 'Old.' }], unavailable_checks: [], market: { price_usd: 1, liquidity_usd: 5000 }, token: { symbol: 'TKN' }, wallet: null, sources: ['Solana RPC', 'DexScreener'], disclaimer: 'Risk signal only.' }),
    ...over,
  };
}
const sec = (over = {}) => ({
  findCandidates: async () => [{ cik: '0000320193', ticker: 'AAPL', name: 'Apple Inc.' }],
  loadSubmission: async () => ({ name: 'Apple Inc.', sic: '3571', sicDescription: 'Electronic Computers', exchanges: ['Nasdaq'], stateOfIncorporation: 'CA', fiscalYearEnd: '0926', filings: { recent: { form: ['8-K', 'NT 10-Q', '8-K', '10-K'], filingDate: ['2026-12-01', '2026-11-20', '2026-03-01', '2026-11-01'], items: ['4.02,9.01', '', '4.01', ''] } } }),
  ...over,
});
const ctx = (over = {}) => ({ fetchImpl: () => { throw new Error('no network'); }, config: {}, now: NOW, providers: { sec_edgar: sec() }, modules: modules(), sectionTimeoutMs: 200, ...over });
const ids = (out) => out.verdict.flags.map((f) => f.id);

test('detectType and parseVerifyArgs recognise addresses, ZIPs, tickers and crypto addresses', () => {
  assert.equal(detectType('1700 Convention Center Dr, Miami Beach, FL 33139'), 'property');
  assert.equal(detectType('95603'), 'property');
  assert.equal(detectType('AAPL'), 'stock');
  assert.equal(detectType('BRK-B'), 'stock');
  assert.equal(detectType(MINT), 'crypto');
  assert.equal(detectType('0x' + 'ab'.repeat(20)), 'crypto');
  assert.equal(detectType('BTC'), null);
  assert.deepEqual(parseVerifyArgs({ target: ' aapl ' }), { type: 'stock', ticker: 'AAPL' });
  assert.deepEqual(parseVerifyArgs({ target: '95603-1234' }), { type: 'property', zip: '95603' });
  assert.deepEqual(parseVerifyArgs({ address: '233 S Wacker Dr, Chicago, IL 60606' }), { type: 'property', address: '233 S Wacker Dr, Chicago, IL 60606' });
  assert.deepEqual(parseVerifyArgs({ target: MINT, chain: 'Solana' }), { type: 'crypto', address: MINT, chain: 'solana' });
  assert.deepEqual(parseVerifyArgs({ target: 'AAPL', type: 'auto' }), { type: 'stock', ticker: 'AAPL' });
  assert.equal(parseVerifyArgs({ target: 'TSLA', type: 'equity' }).type, 'stock');
  assert.throws(() => parseVerifyArgs({}), /target is required/);
  assert.throws(() => parseVerifyArgs({ target: 'BTC' }), /coin symbol/);
  assert.throws(() => parseVerifyArgs({ target: 'hello world' }), /Could not tell/);
  assert.throws(() => parseVerifyArgs({ target: 'AAPL', type: 'bond' }), /type must be/);
  assert.throws(() => parseVerifyArgs({ target: 'Main Street', type: 'property' }), /house number/);
  assert.throws(() => parseVerifyArgs({ target: '123 Main', type: 'stock' }), /ticker/);
  assert.throws(() => parseVerifyArgs({ target: 'x'.repeat(201) }), /200 characters/);
});

test('runSection returns ok, a clean reason on failure, and gives up at the deadline', async () => {
  assert.deepEqual(await runSection('a', async () => 5), { name: 'a', ok: true, data: 5 });
  const failed = await runSection('b', async () => { throw new HttpError(502, 'upstream_error', 'Upstream x returned HTTP 503. You were not charged.'); });
  assert.deepEqual(failed, { name: 'b', ok: false, reason: 'Upstream x returned HTTP 503.' });
  assert.equal((await runSection('c', async () => { throw new Error('secret internals'); })).reason, 'failed unexpectedly');
  const slow = await runSection('d', () => new Promise(() => {}), 20);
  assert.equal(slow.ok, false);
  assert.match(slow.reason, /timed out/);
});

test('property: one envelope with address facts, hazards, insurance, permits, market trends and flags', async () => {
  const out = await verifyAssetTool(parseVerifyArgs({ target: '1700 Convention Center Dr, Miami Beach, FL 33139' }), ctx());
  assert.equal(out.type, 'property');
  assert.equal(out.subject.county_fips, '12086');
  assert.equal(out.subject.address.zip, '33139');
  for (const s of ['address', 'hazards', 'insurance', 'building_permits', 'market_trends', 'area_demographics']) assert.equal(out.sections[s].status, 'ok', s);
  assert.equal(out.sections.address.flood_zone.zone, 'AE');
  assert.equal(out.sections.building_permits.county.area, 'Miami-Dade County');
  assert.equal(out.sections.building_permits.city.year_to_date_change_pct, 12);
  assert.equal(out.sections.market_trends.price_index.change_1y_pct, -6.2);
  assert.equal(out.sections.insurance.estimate_not_quote, true);
  assert.deepEqual(out.missing, []);
  assert.equal(out.verdict.level, 'high_risk');
  assert.equal(out.verdict.sections_checked, 6);
  for (const id of ['flood_sfha', 'hazard_hrcn', 'insurance_estimate', 'permits_falling', 'prices_falling', 'vacancy_high']) assert.ok(ids(out).includes(id), id);
  assert.equal(out.verdict.flags[0].severity, 'high');
  assert.match(out.verdict.summary, /1700 CONVENTION CENTER DR/);
  assert.match(out.verdict.summary, /Serious red flags/);
  assert.ok(out.sources.includes('FEMA National Risk Index') && out.sources.includes('FHFA House Price Index'));
  assert.match(out.disclaimer, /not financial/);
  assert.ok(out.notes.some((n) => /Parcel facts/.test(n)));
});

test('property: a failing or hanging source becomes a missing section, not a failed call', async () => {
  const m = modules({
    insuranceEstimateTool: async () => { throw new HttpError(502, 'upstream_error', 'Upstream www.fema.gov returned HTTP 503.', { refund: true }); },
    buildingPermitsTool: () => new Promise(() => {}),
    zipHousingTrendsTool: async () => { throw new Error('boom'); },
  });
  const out = await verifyAssetTool(parseVerifyArgs({ target: '1700 Convention Center Dr, Miami Beach, FL 33139' }), ctx({ modules: m }));
  assert.equal(out.sections.insurance.status, 'unavailable');
  assert.equal(out.sections.building_permits.status, 'unavailable');
  assert.match(out.sections.building_permits.reason, /timed out/);
  assert.equal(out.sections.market_trends.reason, 'failed unexpectedly');
  assert.deepEqual(out.missing.map((x) => x.section).sort(), ['building_permits', 'insurance', 'market_trends']);
  assert.equal(out.sections.hazards.status, 'ok');
  assert.equal(out.verdict.level, 'high_risk'); // the flood flag still stands
  assert.ok(out.verdict.sections_checked < out.verdict.sections_total);
});

test('property: county permits fail but the city answers, and a city failure is not fatal', async () => {
  const m = modules({ buildingPermitsTool: async (q) => { if (q.county_fips) throw new HttpError(404, 'no_match', 'no county'); return permit('Miami Beach city', 5); } });
  const out = await verifyAssetTool({ type: 'property', address: '1700 Convention Center Dr, Miami Beach, FL 33139' }, ctx({ modules: m }));
  assert.equal(out.sections.building_permits.status, 'ok');
  assert.equal(out.sections.building_permits.county, undefined);
  assert.equal(out.sections.building_permits.city.area, 'Miami Beach city');
  const m2 = modules({ buildingPermitsTool: async (q) => { if (q.city) throw new Error('x'); return permit('Miami-Dade County', 1); } });
  const out2 = await verifyAssetTool({ type: 'property', address: '1700 Convention Center Dr, Miami Beach, FL 33139' }, ctx({ modules: m2 }));
  assert.equal(out2.sections.building_permits.county.area, 'Miami-Dade County');
  assert.equal(out2.sections.building_permits.city, undefined);
});

test('property: an address that does not match is a 404 refund, and every extra source down leaves only the address facts', async () => {
  const noMatch = modules({ propertyLookup: async () => { throw new HttpError(404, 'no_match', 'No US address matched.', { refund: true }); } });
  await assert.rejects(() => verifyAssetTool({ type: 'property', address: '1 Nowhere Rd, Atlantis, ZZ' }, ctx({ modules: noMatch })), (e) => e.status === 404 && e.refund === true);
  const down = () => { throw new HttpError(502, 'upstream_error', 'down', { refund: true }); };
  const m = modules({ propertyRiskTool: down, insuranceEstimateTool: down, buildingPermitsTool: down, zipHousingTrendsTool: down, areaDemographicsTool: down });
  const out = await verifyAssetTool({ type: 'property', address: '1700 Convention Center Dr, Miami Beach, FL 33139' }, ctx({ modules: m }));
  assert.equal(out.sections.address.status, 'ok'); // the geocode and flood step itself answered
  assert.equal(out.missing.length, 5);
});

test('property: a ZIP-only target checks market and demographics and skips address-level sections', async () => {
  const out = await verifyAssetTool({ type: 'property', zip: '33139' }, ctx());
  assert.equal(out.subject.scope, 'zip');
  assert.equal(out.sections.market_trends.status, 'ok');
  assert.equal(out.sections.area_demographics.status, 'ok');
  for (const s of ['address', 'hazards', 'insurance', 'building_permits']) assert.equal(out.sections[s].status, 'skipped', s);
  assert.equal(out.missing.length, 4);
  assert.ok(out.notes.some((n) => /ZIP-only/.test(n)));
  assert.equal(out.verdict.level, 'caution');
});

test('property: California addresses surface the CAL FIRE zone', async () => {
  const m = modules({ propertyRiskTool: async () => ({ overall: { risk_rating: 'Very High' }, top_hazards: ['Wildfire'], hazards: [{ hazard: 'Wildfire', code: 'WFIR', rating: 'Very High', score: 99 }], california_fire_hazard_zone: { zone: 'Very High', responsibility_area: 'LRA' }, warnings: [], notes: [] }), propertyLookup: async () => ({ ...(await modules().propertyLookup()), flood: { zone: 'X', special_flood_hazard_area: false }, address: { state: 'CA', zip: '95969' }, geography: { state: 'CA', county_fips: '06007', place: 'Paradise' } }) });
  const out = await verifyAssetTool({ type: 'property', address: '5555 Skyway, Paradise, CA 95969' }, ctx({ modules: m }));
  assert.ok(ids(out).includes('cal_fire_very_high'));
  assert.ok(ids(out).includes('nri_overall_very_high'));
  assert.ok(out.sources.includes('CAL FIRE Fire Hazard Severity Zones'));
});

test('stock: quote, SEC red flags, financials, insiders and earnings in one verdict', async () => {
  const out = await verifyAssetTool(parseVerifyArgs({ target: 'aapl' }), ctx());
  assert.equal(out.type, 'stock');
  assert.equal(out.subject.name, 'Apple Inc.');
  assert.equal(out.subject.cik, '0000320193');
  assert.equal(out.subject.price_usd, 200);
  for (const s of ['quote', 'company', 'financials', 'insider_activity', 'earnings']) assert.equal(out.sections[s].status, 'ok', s);
  assert.equal(out.sections.company.recent_8k_events.length, 1); // the 2026-03-01 4.01 is older than 180 days
  assert.equal(out.sections.company.late_filing_notices[0].form, 'NT 10-Q');
  assert.equal(out.verdict.level, 'high_risk');
  for (const id of ['8k_item_4.02', 'late_filing', 'net_loss', 'revenue_decline', 'insider_selling', 'earnings_soon', 'negative_fcf']) assert.ok(ids(out).includes(id), id);
  assert.ok(out.notes.some((n) => /Congress trades and short interest are not included/.test(n)));
  assert.ok(out.sources.includes('SEC EDGAR Form 4 filings'));
});

test('stock: clean company is clear, partial sources are listed as missing', async () => {
  const quiet = sec({ loadSubmission: async () => ({ name: 'Calm Co', filings: { recent: { form: ['10-K'], filingDate: ['2026-11-01'], items: [''] } } }) });
  const m = modules({
    companyFinancialsTool: async () => ({ period_type: 'annual', currency: 'USD', periods: [{ period_end: '2026-09-26', revenue_usd: 120, net_income_usd: 9, free_cash_flow_usd: 4 }, { period_end: '2025-09-27', revenue_usd: 100 }] }),
    insiderTradesTool: async () => { throw new HttpError(502, 'upstream_error', 'SEC down.', { refund: true }); },
    earningsCalendarTool: async (q) => ({ companies: [{ ticker: q.tickers[0], next_earnings_estimate: { date: '2027-02-01' } }], notes: [] }),
  });
  const out = await verifyAssetTool({ type: 'stock', ticker: 'CALM' }, ctx({ modules: m, providers: { sec_edgar: quiet } }));
  assert.equal(out.verdict.level, 'clear');
  assert.deepEqual(out.missing.map((x) => x.section), ['insider_activity']);
  assert.ok(ids(out).includes('revenue_growth'));
  assert.equal(out.sections.insider_activity.status, 'unavailable');
});

test('stock: unknown ticker is a 404 refund; no sources at all is a 502 refund', async () => {
  const none = sec({ findCandidates: async () => [] });
  const m = modules({ stockQuotes: async () => { throw new HttpError(404, 'not_found', 'ZZZZ: no quote found for this ticker.', { refund: true }); }, companyFinancialsTool: async () => { throw new HttpError(404, 'no_match', 'No SEC filer.', { refund: true }); }, insiderTradesTool: async () => { throw new HttpError(404, 'no_match', 'No SEC filer.', { refund: true }); }, earningsCalendarTool: async () => { throw new HttpError(404, 'no_match', 'No SEC filer.', { refund: true }); } });
  await assert.rejects(() => verifyAssetTool({ type: 'stock', ticker: 'ZZZZ' }, ctx({ modules: m, providers: { sec_edgar: none } })), (e) => e.status === 404 && e.refund === true);
  const dead = () => { throw new HttpError(502, 'upstream_error', 'Upstream down.', { refund: true }); };
  const m2 = modules({ stockQuotes: dead, companyFinancialsTool: dead, insiderTradesTool: dead, earningsCalendarTool: dead });
  const sec2 = sec({ findCandidates: dead });
  await assert.rejects(() => verifyAssetTool({ type: 'stock', ticker: 'AAPL' }, ctx({ modules: m2, providers: { sec_edgar: sec2 } })), (e) => e.status === 502 && e.refund === true);
});

test('crypto: wraps the token verdict, maps the grade to a level, and surfaces failing checks', async () => {
  const bad = await verifyAssetTool(parseVerifyArgs({ target: MINT }), ctx());
  assert.equal(bad.type, 'crypto');
  assert.equal(bad.subject.chain, 'solana');
  assert.equal(bad.verdict.level, 'high_risk');
  assert.equal(bad.verdict.grade, 'F');
  assert.equal(bad.verdict.score, 12);
  assert.ok(ids(bad).includes('check_mint_authority'));
  assert.ok(ids(bad).includes('thin_liquidity'));
  assert.equal(bad.sections.token_verdict.status, 'ok');
  assert.equal(bad.sections.token_verdict.grade, 'F');
  assert.deepEqual(bad.sources, ['Solana RPC', 'DexScreener']);
  const good = await verifyAssetTool({ type: 'crypto', address: MINT }, ctx({ modules: modules({ tokenVerdictTool: async (q) => ({ chain: q.chain, address: q.address, kind: 'token', grade: 'A', score: 95, verdict: 'low risk', checks: [], reasons: [], market: { liquidity_usd: 3e6 }, sources: [], disclaimer: 'd' }) }) }));
  assert.equal(good.verdict.level, 'clear');
  const c = await verifyAssetTool({ type: 'crypto', address: MINT }, ctx({ modules: modules({ tokenVerdictTool: async (q) => ({ chain: q.chain, address: q.address, kind: 'token', grade: 'C', score: 60, verdict: 'moderate risk', checks: [], reasons: ['x'], market: null, sources: [], disclaimer: 'd' }) }) }));
  assert.equal(c.verdict.level, 'caution');
  await assert.rejects(() => verifyAssetTool({ type: 'crypto', address: MINT }, ctx({ modules: modules({ tokenVerdictTool: async () => { throw new HttpError(502, 'upstream_error', 'RPC down.', { refund: true }); } }) })), (e) => e.status === 502 && e.refund === true);
  await assert.rejects(() => verifyAssetTool({ type: 'crypto', address: 'nope' }, ctx()), /valid Solana address/);
});

test('verifyAssetTool refuses to run without wired modules', async () => {
  await assert.rejects(() => verifyAssetTool({ type: 'stock', ticker: 'AAPL' }, {}), /not wired/);
});
