import assert from 'node:assert/strict';
import test from 'node:test';
import { handleRequest } from '../src/worker.js';
import { createMemoryD1 } from '../support/d1-mock.js';
import { cacheClear } from '../src/cache.js';
import { resetEdgarCache } from '../src/edgar.js';
import { DATA_TOOLS, parseAreaArgs, parseFxArgs, parseIndicatorArgs, parseLocation, shapeFinancials } from '../src/data-tools.js';
import { PRICES } from '../src/prices.js';
import { MCP_TOOLS } from '../src/mcp-tools.js';

// Geocoder answers for a Miami Beach (FL, flood zone) and a Paradise (CA, fire zone) address.
function geocode(address) {
  const ca = /Paradise/.test(address);
  return {
    result: {
      addressMatches: [{
        matchedAddress: ca ? '5555 SKYWAY, PARADISE, CA, 95969' : '1700 CONVENTION CENTER DR, MIAMI BEACH, FL, 33139',
        coordinates: ca ? { x: -121.633438, y: 39.749169 } : { x: -80.134934, y: 25.792247 },
        addressComponents: { city: ca ? 'PARADISE' : 'MIAMI BEACH', state: ca ? 'CA' : 'FL', zip: ca ? '95969' : '33139' },
        geographies: {
          States: [{ STATE: ca ? '06' : '12', STUSAB: ca ? 'CA' : 'FL' }],
          Counties: [{ GEOID: ca ? '06007' : '12086', NAME: ca ? 'Butte County' : 'Miami-Dade County' }],
          'Census Tracts': [{ GEOID: ca ? '06007002200' : '12086004407', TRACT: '002200' }],
        },
      }],
    },
  };
}

const NRI = {
  TRACTFIPS: '12086004407', STATEABBRV: 'FL', COUNTY: 'Miami-Dade', RISK_SCORE: 53.7, RISK_RATNG: 'Relatively Low', EAL_RATNG: 'Relatively Low', EAL_SPCTL: 25,
  SOVI_RATNG: 'Very High', RESL_RATNG: 'Relatively Low', NRI_VER: 'December 2025',
  HRCN_RISKR: 'Relatively High', HRCN_RISKS: 95.1, CFLD_RISKR: 'Relatively Moderate', CFLD_RISKS: 95.2, WFIR_RISKR: 'Very Low', WFIR_RISKS: 10,
  TSUN_RISKR: 'Not Applicable', TSUN_RISKS: null, ERQK_RISKR: 'Very Low', ERQK_RISKS: 5, TRND_RISKR: 'Relatively Low', TRND_RISKS: 40,
};

const calls = [];
function fetchMock(url) {
  const u = new URL(url);
  calls.push(u.hostname + u.pathname);
  const json = (v) => Response.json(v);
  if (u.hostname === 'geocoding.geo.census.gov') {
    const address = u.searchParams.get('address') || '';
    if (/Nowhere/.test(address)) return json({ result: { addressMatches: [] } });
    return json(geocode(address));
  }
  if (u.hostname === 'services.arcgis.com') {
    const ca = u.searchParams.get('geometry').startsWith('-121');
    return json({ features: [{ attributes: ca ? { ...NRI, STATEABBRV: 'CA', COUNTY: 'Butte', TRACTFIPS: '06007002200', WFIR_RISKR: 'Relatively High', WFIR_RISKS: 98.8 } : NRI }] });
  }
  if (u.hostname === 'services1.arcgis.com') {
    if (u.pathname.includes('FHSALRA25')) return json({ features: [{ attributes: { SRA: 'LRA', FHSZ: 3, FHSZ_Description: 'Very High' } }] });
    return json({ features: [] });
  }
  if (u.hostname === 'hazards.fema.gov') return json({ features: [{ attributes: { FLD_ZONE: 'AE', ZONE_SUBTY: null, SFHA_TF: 'T', STATIC_BFE: 8, DFIRM_ID: '12086C' } }] });
  if (u.hostname === 'www.fema.gov') {
    assert.match(u.searchParams.get('$filter'), /occupancyType eq 11/);
    return json({ NfipPolicies: [2000, 2500, 3000, 3500, 4000].map((c) => ({ policyCost: c, ratedFloodZone: 'AE' })) });
  }
  if (u.hostname === 'api.census.gov') {
    return json([
      ['NAME', 'B01003_001E', 'B01002_001E', 'B11001_001E', 'B19013_001E', 'B19301_001E', 'B17001_001E', 'B17001_002E', 'B23025_003E', 'B23025_005E', 'B15003_001E', 'B15003_022E', 'B15003_023E', 'B15003_024E', 'B15003_025E', 'B25077_001E', 'B25064_001E', 'B25035_001E', 'B25002_001E', 'B25002_003E', 'B25003_001E', 'B25003_002E', 'zip code tabulation area'],
      ['ZCTA5 95603', '28432', '48.6', '11738', '85357', '51603', '27720', '3470', '12870', '610', '21579', '4331', '1800', '700', '400', '650500', '1565', '1978', '12467', '720', '11747', '8178', '95603'],
    ]);
  }
  if (u.hostname === 'fred.stlouisfed.org') {
    const rows = ['observation_date,CPIAUCSL'];
    for (let i = 0; i < 14; i += 1) rows.push('2025-' + String((i % 12) + 1).padStart(2, '0') + '-01,' + (300 + i));
    rows.push('2026-03-01,.');
    return new Response(rows.join('\n'), { headers: { 'content-type': 'text/csv' } });
  }
  if (u.hostname === 'api.frankfurter.dev') return json({ amount: 100, base: 'USD', date: '2026-12-14', rates: { EUR: 92.99, JPY: 16187 } });
  if (u.hostname === 'api.weather.gov') {
    if (u.pathname.startsWith('/points/51')) return new Response('{}', { status: 404 });
    if (u.pathname.startsWith('/points/')) return json({ properties: { forecast: 'https://api.weather.gov/gridpoints/LOT/76,73/forecast', timeZone: 'America/Chicago', relativeLocation: { properties: { city: 'Chicago', state: 'IL' } } } });
    if (u.pathname.startsWith('/gridpoints/')) return json({ properties: { periods: [{ name: 'Tonight', startTime: '2026-12-14T18:00:00-06:00', temperature: 28, temperatureUnit: 'F', probabilityOfPrecipitation: { value: 66 }, windSpeed: '10 mph', windDirection: 'NNW', shortForecast: 'Snow Likely', detailedForecast: 'Snow likely.' }] } });
    if (u.pathname.startsWith('/alerts/')) return json({ features: [] });
  }
  if (u.hostname === 'api.exchange.coinbase.com') {
    if (u.pathname.includes('NOPE')) return new Response('not found', { status: 404 });
    if (u.pathname.endsWith('/ticker')) return json({ price: '45588.59', bid: '45588.59', ask: '45588.6', time: '2026-12-15T00:50:00Z' });
    return json({ open: '47694.73', high: '47863.48', low: '45000', last: '45588.59', volume: '13087.9', volume_30day: '580431.5' });
  }
  if (u.hostname === 'efts.sec.gov') {
    return json({ hits: { total: { value: 59 }, hits: [{ _id: '0001193125-26-476040:clsk-20260930.htm', _source: { ciks: ['0000827876'], display_names: ['CLEANSPARK, INC. (CLSK) (CIK 0000827876)'], form: '10-K', file_date: '2026-11-24', period_ending: '2026-09-30', biz_locations: ['Henderson, NV'] } }] } });
  }
  if (u.hostname === 'www.sec.gov' && u.pathname === '/files/company_tickers.json') return json({ 0: { cik_str: 320193, ticker: 'AAPL', title: 'Apple Inc.' } });
  if (u.hostname === 'data.sec.gov' && u.pathname.includes('/companyconcept/')) {
    const tag = u.pathname.split('/').pop().replace('.json', '');
    const annual = (val, end, start) => ({ start, end, val, form: '10-K', filed: end.slice(0, 4) + '-11-01', fy: Number(end.slice(0, 4)), fp: 'FY' });
    const flows = {
      RevenueFromContractWithCustomerExcludingAssessedTax: [annual(478834e6, '2026-09-26', '2025-09-28'), annual(416161e6, '2025-09-27', '2024-09-29')],
      NetIncomeLoss: [annual(132175e6, '2026-09-26', '2025-09-28'), annual(112010e6, '2025-09-27', '2024-09-29'), { ...annual(30e9, '2026-06-27', '2026-03-29'), form: '10-Q' }],
      NetCashProvidedByUsedInOperatingActivities: [annual(145097e6, '2026-09-26', '2025-09-28')],
      PaymentsToAcquirePropertyPlantAndEquipment: [annual(9041e6, '2026-09-26', '2025-09-28')],
      EarningsPerShareDiluted: [annual(8.98, '2026-09-26', '2025-09-28')],
    };
    if (tag === 'Assets') return json({ entityName: 'Apple Inc.', units: { USD: [{ end: '2026-09-26', val: 404548e6, form: '10-K', filed: '2026-11-03' }] } });
    if (tag === 'EntityCommonStockSharesOutstanding') return json({ units: { shares: [{ end: '2026-10-23', val: 14532182000, form: '10-K', filed: '2026-11-03' }] } });
    if (!flows[tag]) return new Response('not found', { status: 404 });
    return json({ entityName: 'Apple Inc.', units: { [tag === 'EarningsPerShareDiluted' ? 'USD/shares' : 'USD']: flows[tag] } });
  }
  return new Response('down', { status: 503 });
}

async function call(db, pathname, { method = 'GET', body, headers = {}, env = {} } = {}) {
  const request = new Request('https://zaptoll.com' + pathname, {
    method,
    headers: { 'cf-connecting-ip': '203.0.113.78', ...(body ? { 'content-type': 'application/json' } : {}), ...headers },
    body: body == null ? undefined : JSON.stringify(body),
  });
  const response = await handleRequest(request, {
    DB: db, ZAPTOLL_SANDBOX_TOPUP: '1', ZAPTOLL_RATE_LIMIT_PER_MIN: '5000', ZAPTOLL_KEY_CREATE_PER_HOUR: '5000', ZAPTOLL_STARTER_CREDITS: '5000', CENSUS_API_KEY: 'test-key', ...env,
  }, { fetchImpl: fetchMock, resolveImpl: async () => ['93.184.216.34'], retryDelayMs: 1 });
  const text = await response.text();
  let json = null;
  try { json = JSON.parse(text); } catch { json = null; }
  return { status: response.status, json, text };
}

async function newKey(db) {
  const created = await call(db, '/v1/keys', { method: 'POST', body: { label: 'data' } });
  return { authorization: 'Bearer ' + created.json.api_key };
}

async function balanceOf(db, auth) {
  return (await call(db, '/v1/wallet', { headers: auth })).json.balance_credits;
}

const mcp = (name, args) => ({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name, arguments: args } });
const q = (o) => '?' + new URLSearchParams(o).toString();
const MIAMI = '1700 Convention Center Dr, Miami Beach, FL 33139';
const PARADISE = '5555 Skyway, Paradise, CA 95969';

test('every data tool has a price, an MCP definition, an example and a REST path', () => {
  assert.equal(MCP_TOOLS.length, 27);
  const names = new Set(MCP_TOOLS.map((t) => t.name));
  for (const tool of DATA_TOOLS) {
    assert.ok(names.has(tool.name), tool.name);
    const price = PRICES[tool.priceKey];
    assert.ok(price.credits >= 2 && price.credits <= 50, tool.name);
    assert.match(price.path, /^\/v1\//);
    const def = MCP_TOOLS.find((t) => t.name === tool.name);
    assert.match(def.description, new RegExp('Price: ' + price.credits + ' credits'));
    assert.match(def.description, /Example arguments/);
  }
  assert.equal(new Set(DATA_TOOLS.map((t) => PRICES[t.priceKey].path)).size, DATA_TOOLS.length);
});

test('input parsers reject bad input with clear messages', () => {
  assert.throws(() => parseLocation({}), /address/);
  assert.throws(() => parseLocation({ address: 'no number street' }), /house number/);
  assert.deepEqual(parseLocation({ lat: '38.8977', lon: '-77.0365' }), { lat: 38.8977, lon: -77.0365 });
  assert.throws(() => parseLocation({ lat: 'x', lon: '1' }), /decimal degrees/);
  assert.throws(() => parseLocation({ lat: 38, lon: -77 }, { requireAddress: true }), /address is required/);
  assert.equal(parseIndicatorArgs({ indicator: 'Mortgage 30y' }).indicator, 'MORTGAGE30US');
  assert.equal(parseIndicatorArgs({ indicator: 'inflation' }).indicator, 'CPIAUCSL');
  assert.throws(() => parseIndicatorArgs({ indicator: 'bitcoin' }), /indicator must be one of/);
  assert.throws(() => parseIndicatorArgs({ indicator: 'cpi', observations: 99 }), /1 to 60/);
  assert.deepEqual(parseFxArgs({ base: 'usd', symbols: 'eur, jpy' }), { base: 'USD', symbols: ['EUR', 'JPY'], amount: 1, date: null });
  assert.throws(() => parseFxArgs({ symbols: 'DOGE' }), /Unsupported currency/);
  assert.throws(() => parseFxArgs({ date: '1990-01-01' }), /1999/);
  assert.deepEqual(parseAreaArgs({ zip: '95603' }), { zip: '95603' });
  assert.throws(() => parseAreaArgs({ zip: '95603', state: 'CA' }), /exactly one/);
  assert.throws(() => parseAreaArgs({ state: 'ZZ' }), /2-letter/);
});

test('financial statements keep fiscal-year rows and compute free cash flow', () => {
  const rows = shapeFinancials({
    revenue: [{ start: '2025-09-28', end: '2026-09-26', val: 100, form: '10-K', filed: '2026-11-01' }, { start: '2025-09-28', end: '2026-09-26', val: 101, form: '10-K/A', filed: '2026-12-01' }, { start: '2026-03-29', end: '2026-06-27', val: 20, form: '10-Q', filed: '2026-08-01' }],
    operating_cash_flow: [{ start: '2025-09-28', end: '2026-09-26', val: 50, form: '10-K', filed: '2026-11-01' }],
    capex: [{ start: '2025-09-28', end: '2026-09-26', val: 8, form: '10-K', filed: '2026-11-01' }],
    total_assets: [{ end: '2026-09-26', val: 900, form: '10-K', filed: '2026-11-01' }],
  }, 'annual', 4);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].revenue_usd, 101);
  assert.equal(rows[0].free_cash_flow_usd, 42);
  assert.equal(rows[0].total_assets_usd, 900);
  assert.equal(shapeFinancials({ revenue: [{ start: '2026-03-29', end: '2026-06-27', val: 20, form: '10-Q', filed: '2026-08-01' }] }, 'quarterly', 4)[0].revenue_usd, 20);
});

test('market and economy tools charge their price over REST and MCP', async () => {
  cacheClear();
  resetEdgarCache();
  const db = createMemoryD1();
  const auth = await newKey(db);
  const crypto = await call(db, '/v1/crypto/quote' + q({ symbols: 'BTC,NOPE' }), { headers: auth });
  assert.equal(crypto.status, 200);
  assert.equal(crypto.json.credits_charged, 3);
  assert.equal(crypto.json.quotes[0].ask_usd, 45588.6);
  assert.equal(crypto.json.quotes[0].change_24h_pct, -4.42);
  assert.match(crypto.json.warnings[0], /NOPE/);
  const noCoin = await call(db, '/v1/crypto/quote' + q({ symbols: 'NOPE' }), { headers: auth });
  assert.equal(noCoin.status, 404);

  const econ = await call(db, '/mcp', { method: 'POST', headers: auth, body: mcp('economic_indicator', { indicator: 'cpi', observations: 3 }) });
  assert.equal(econ.json.result.isError, false);
  const e = JSON.parse(econ.json.result.content[0].text);
  assert.equal(e.indicator, 'CPIAUCSL');
  assert.deepEqual(e.latest, { date: '2025-02-01', value: 313 });
  assert.equal(e.observations.length, 3);
  assert.equal(e.yoy_change_pct, 3.99); // (313 - 301) / 301
  assert.match(e.attribution, /FRED/);

  const fx = await call(db, '/v1/fx/rate' + q({ base: 'USD', symbols: 'EUR,JPY', amount: '100' }), { headers: auth });
  assert.equal(fx.json.rates.EUR, 92.99);
  assert.equal(fx.json.credits_charged, 3);

  const fin = await call(db, '/v1/sec/financials' + q({ ticker: 'AAPL', limit: '2' }), { headers: auth });
  assert.equal(fin.status, 200);
  assert.equal(fin.json.credits_charged, 10);
  assert.equal(fin.json.cik, '0000320193');
  assert.equal(fin.json.periods.length, 2);
  assert.equal(fin.json.periods[0].revenue_usd, 478834e6);
  assert.equal(fin.json.periods[0].free_cash_flow_usd, 145097e6 - 9041e6);
  assert.equal(fin.json.periods[0].total_assets_usd, 404548e6);
  assert.equal(fin.json.shares_outstanding.value, 14532182000);
  const unknown = await call(db, '/v1/sec/financials' + q({ ticker: 'ZZZZ' }), { headers: auth });
  assert.equal(unknown.status, 404);

  const sec = await call(db, '/v1/sec/search' + q({ query: '"data center" capacity', forms: '10-K' }), { headers: auth });
  assert.equal(sec.json.total_matches, 59);
  assert.equal(sec.json.hits[0].document_url, 'https://www.sec.gov/Archives/edgar/data/827876/000119312526476040/clsk-20260930.htm');
  assert.equal(sec.json.hits[0].filing_index_url, 'https://www.sec.gov/Archives/edgar/data/827876/000119312526476040/0001193125-26-476040-index.html');

  const wx = await call(db, '/v1/weather/forecast' + q({ lat: '41.88', lon: '-87.64', periods: '1' }), { headers: auth });
  assert.equal(wx.json.near, 'Chicago, IL');
  assert.equal(wx.json.periods[0].precipitation_chance_pct, 66);
  const abroad = await call(db, '/v1/weather/forecast' + q({ lat: '51.5', lon: '-0.12' }), { headers: auth });
  assert.equal(abroad.status, 404);
  assert.equal(abroad.json.error.code, 'no_coverage');

  const badInput = await call(db, '/v1/economy/indicator' + q({ indicator: 'bitcoin' }), { headers: auth });
  assert.equal(badInput.status, 400);
  assert.equal(await balanceOf(db, auth), 5000 - 3 - 3 - 3 - 10 - 10 - 3);
});

test('property tools: flood, fire, all-hazard risk, insurance estimate and demographics', async () => {
  cacheClear();
  const db = createMemoryD1();
  const auth = await newKey(db);
  const flood = await call(db, '/v1/property/flood-zone' + q({ address: MIAMI }), { headers: auth });
  assert.equal(flood.status, 200);
  assert.equal(flood.json.credits_charged, 10);
  assert.equal(flood.json.zone, 'AE');
  assert.equal(flood.json.special_flood_hazard_area, true);
  assert.match(flood.json.meaning, /100-year/);

  const fire = await call(db, '/v1/property/fire-zone' + q({ address: PARADISE }), { headers: auth });
  assert.equal(fire.json.credits_charged, 10);
  assert.equal(fire.json.california_fire_hazard_zone.zone, 'Very High');
  assert.equal(fire.json.california_fire_hazard_zone.responsibility_area, 'LRA');
  assert.equal(fire.json.wildfire_risk.rating, 'Relatively High');
  assert.match(fire.json.summary, /CAL FIRE zone: Very High/);
  const fireFl = await call(db, '/mcp', { method: 'POST', headers: auth, body: mcp('fire_zone', { address: MIAMI }) });
  const ff = JSON.parse(fireFl.json.result.content[0].text);
  assert.equal(ff.california_fire_hazard_zone, null);
  assert.match(ff.notes[1], /California only/);

  const risk = await call(db, '/v1/property/risk' + q({ address: MIAMI }), { headers: auth });
  assert.equal(risk.json.credits_charged, 20);
  assert.deepEqual(risk.json.top_hazards, ['Hurricane']);
  assert.equal(risk.json.hazards[0].hazard, 'Coastal flooding');
  assert.ok(!risk.json.hazards.some((h) => h.rating === 'Not Applicable'));
  assert.equal(risk.json.flood_zone.zone, 'AE');

  const ins = await call(db, '/v1/property/insurance-estimate' + q({ address: MIAMI }), { headers: auth });
  assert.equal(ins.status, 200);
  assert.equal(ins.json.credits_charged, 25);
  assert.equal(ins.json.estimate_not_quote, true);
  assert.match(ins.json.disclaimer, /not a quote/);
  // 2779 x (0.85 + 0.3 x 0.25) x 1.12 (hurricane Relatively High) = 2879 -> 2880
  assert.equal(ins.json.homeowners.annual_typical_usd, 2880);
  assert.equal(ins.json.homeowners.annual_low_usd, 2160);
  assert.equal(ins.json.homeowners.annual_high_usd, 3890);
  assert.equal(ins.json.homeowners.state_average_usd, 2779);
  assert.equal(ins.json.flood.likely_required_by_lender, true);
  assert.equal(ins.json.flood.nfip_policies_in_zip.median_usd, 3000);
  assert.equal(ins.json.flood.nfip_policies_in_zip.policies, 5);
  assert.ok(ins.json.sources.some((s) => /NAIC/.test(s)));
  const noAddr = await call(db, '/v1/property/insurance-estimate' + q({ lat: '25.79', lon: '-80.13' }), { headers: auth });
  assert.equal(noAddr.status, 400);
  const none = await call(db, '/v1/property/flood-zone' + q({ address: '1 Nowhere Rd, Atlantis, ZZ' }), { headers: auth });
  assert.equal(none.status, 404);

  const area = await call(db, '/v1/area/demographics' + q({ zip: '95603' }), { headers: auth });
  assert.equal(area.json.credits_charged, 10);
  assert.equal(area.json.people.population, 28432);
  assert.equal(area.json.income.unemployment_rate_pct, 4.7);
  assert.equal(area.json.housing.owner_occupied_pct, 69.6);
  assert.match(area.json.attribution, /not endorsed/);
  const noKey = await call(db, '/v1/area/demographics' + q({ zip: '95603' }), { headers: auth, env: { CENSUS_API_KEY: '' } });
  assert.equal(noKey.status, 501);
  assert.equal(await balanceOf(db, auth), 5000 - 10 - 10 - 10 - 20 - 25 - 10);
});

test('a data tool returns 402 when the balance is short and does not call upstream', async () => {
  const db = createMemoryD1();
  const auth = await newKey(db);
  db.sqlite.prepare('UPDATE api_keys SET balance_credits = 5').run();
  const before = calls.length;
  const short = await call(db, '/v1/property/insurance-estimate' + q({ address: MIAMI }), { headers: auth });
  assert.equal(short.status, 402);
  assert.equal(calls.length, before);
  assert.equal(await balanceOf(db, auth), 5);
});

test('verify_asset over REST and MCP: one 50-credit call, partial results, refunds on no match', async () => {
  cacheClear();
  resetEdgarCache();
  const db = createMemoryD1();
  const auth = await newKey(db);
  const prop = await call(db, '/v1/verify' + q({ target: MIAMI }), { headers: auth });
  assert.equal(prop.status, 200);
  assert.equal(prop.json.credits_charged, 50);
  assert.equal(prop.json.type, 'property');
  assert.equal(prop.json.subject.matched_address, '1700 CONVENTION CENTER DR, MIAMI BEACH, FL, 33139');
  assert.equal(prop.json.sections.address.flood_zone.zone, 'AE');
  assert.equal(prop.json.sections.hazards.status, 'ok');
  assert.deepEqual(prop.json.sections.hazards.top_hazards, ['Hurricane']);
  assert.equal(prop.json.sections.insurance.homeowners.annual_typical_usd, 2880);
  assert.equal(prop.json.sections.area_demographics.status, 'ok');
  // The Census permit files are not reachable in this mock: that section is reported, the call still succeeds.
  assert.equal(prop.json.sections.building_permits.status, 'unavailable');
  assert.ok(prop.json.missing.some((m) => m.section === 'building_permits'));
  assert.equal(prop.json.verdict.level, 'high_risk');
  assert.ok(prop.json.verdict.flags.some((f) => f.id === 'flood_sfha' && f.severity === 'high'));
  assert.ok(prop.json.sources.includes('FEMA National Risk Index'));
  assert.equal(await balanceOf(db, auth), 5000 - 50);

  const viaMcp = await call(db, '/mcp', { method: 'POST', headers: auth, body: mcp('verify_asset', { target: PARADISE, type: 'property' }) });
  const m = JSON.parse(viaMcp.json.result.content[0].text);
  assert.equal(m.credits_charged, 50);
  assert.equal(m.sections.hazards.california_fire_hazard_zone.zone, 'Very High');
  assert.ok(m.verdict.flags.some((f) => f.id === 'cal_fire_very_high'));
  assert.equal(await balanceOf(db, auth), 5000 - 100);

  const stock = await call(db, '/v1/verify' + q({ target: 'AAPL' }), { headers: auth });
  assert.equal(stock.status, 200);
  assert.equal(stock.json.type, 'stock');
  assert.equal(stock.json.sections.financials.status, 'ok');
  assert.equal(stock.json.sections.financials.periods[0].revenue_usd, 478834e6);
  assert.equal(stock.json.sections.quote.status, 'unavailable');
  assert.ok(stock.json.missing.length >= 1);

  const before = await balanceOf(db, auth);
  const nowhere = await call(db, '/v1/verify' + q({ target: '1 Nowhere Rd, Atlantis, ZZ' }), { headers: auth });
  assert.equal(nowhere.status, 404);
  const badTarget = await call(db, '/v1/verify' + q({ target: 'BTC' }), { headers: auth });
  assert.equal(badTarget.status, 400);
  assert.equal(badTarget.json.error.code, 'invalid_target');
  assert.equal(await balanceOf(db, auth), before);

  db.sqlite.prepare('UPDATE api_keys SET balance_credits = 20').run();
  const callsBefore = calls.length;
  const short = await call(db, '/v1/verify' + q({ target: MIAMI }), { headers: auth });
  assert.equal(short.status, 402);
  assert.equal(calls.length, callsBefore);
});
