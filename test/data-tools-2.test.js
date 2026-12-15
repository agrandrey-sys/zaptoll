import test from 'node:test';
import assert from 'node:assert/strict';
import { parseForm4, robotsAllows, estimateNextEarnings, parseInsiderArgs, parseEarningsArgs, parsePermitArgs, parseZipTrendArgs, parsePageReadArgs, buildingPermitsTool, zipHousingTrendsTool, insiderTradesTool, earningsCalendarTool, pageReadTool } from '../src/data-tools-2.js';

const FORM4 = '<SEC-DOCUMENT><XML><?xml version="1.0"?><ownershipDocument><issuer><issuerCik>0001650372</issuerCik><issuerName>Atlassian Corp</issuerName><issuerTradingSymbol>team</issuerTradingSymbol></issuer>'
  + '<reportingOwner><reportingOwnerId><rptOwnerCik>0001666120</rptOwnerCik><rptOwnerName>Cannon-Brookes Michael</rptOwnerName></reportingOwnerId><reportingOwnerRelationship><isDirector>1</isDirector><isOfficer>1</isOfficer><officerTitle>CEO</officerTitle><isTenPercentOwner>0</isTenPercentOwner></reportingOwnerRelationship></reportingOwner>'
  + '<aff10b5One>1</aff10b5One><nonDerivativeTable><nonDerivativeTransaction><securityTitle><value>Class A</value></securityTitle><transactionDate><value>2026-12-11</value></transactionDate><transactionCoding><transactionCode>P</transactionCode></transactionCoding>'
  + '<transactionAmounts><transactionShares><value>100</value><footnoteId id="F1"/></transactionShares><transactionPricePerShare><value>120.5</value><footnoteId id="F2"/></transactionPricePerShare><transactionAcquiredDisposedCode><value>A</value></transactionAcquiredDisposedCode></transactionAmounts>'
  + '<postTransactionAmounts><sharesOwnedFollowingTransaction><value>5100</value></sharesOwnedFollowingTransaction></postTransactionAmounts><ownershipNature><directOrIndirectOwnership><value>I</value></directOrIndirectOwnership></ownershipNature></nonDerivativeTransaction></nonDerivativeTable></ownershipDocument></XML></SEC-DOCUMENT>';

test('parseForm4 reads owners, roles, prices with footnotes and the 10b5-1 flag', () => {
  const p = parseForm4(FORM4);
  assert.equal(p.ticker, 'TEAM');
  assert.deepEqual(p.owners[0].roles, ['director', 'CEO']);
  assert.equal(p.rule_10b5_1_plan, true);
  const t = p.transactions[0];
  assert.equal(t.type, 'open-market purchase');
  assert.equal(t.price_usd, 120.5);
  assert.equal(t.value_usd, 12050);
  assert.equal(t.direction, 'acquired');
  assert.equal(t.ownership, 'indirect');
  assert.equal(parseForm4('not xml'), null);
});

test('robotsAllows honors our own group, the * group, Allow overrides and wildcards', () => {
  const txt = 'User-agent: *\nDisallow: /private\nAllow: /private/ok\nDisallow: /*.pdf$\n\nUser-agent: Googlebot\nDisallow: /';
  assert.equal(robotsAllows(txt, '/'), true);
  assert.equal(robotsAllows(txt, '/private/x'), false);
  assert.equal(robotsAllows(txt, '/private/ok/1'), true);
  assert.equal(robotsAllows(txt, '/a/b.pdf'), false);
  assert.equal(robotsAllows('User-agent: ZapTollBot\nDisallow: /\n\nUser-agent: *\nAllow: /', '/x'), false);
  assert.equal(robotsAllows('', '/x'), true);
});

test('estimateNextEarnings uses last year plus 52 weeks, then a 13-week step', () => {
  const now = Date.parse('2026-12-14T00:00:00Z');
  const e = estimateNextEarnings(['2026-11-02', '2026-07-30', '2026-04-30', '2026-01-29'], now);
  assert.equal(e.date, '2027-01-28');
  assert.equal(e.window_start, '2027-01-21');
  const f = estimateNextEarnings(['2026-11-02'], now);
  assert.match(f.basis, /13 weeks/);
  assert.equal(f.date, '2027-02-01');
  assert.equal(estimateNextEarnings([], now), null);
});

test('argument validation rejects bad input before any charge', () => {
  assert.throws(() => parseInsiderArgs({ ticker: '1BAD' }), /ticker/);
  assert.throws(() => parseInsiderArgs({ limit: 50 }), /limit/);
  assert.equal(parseInsiderArgs({ buys_only: 'true' }).buys_only, true);
  assert.throws(() => parseEarningsArgs({ tickers: 'A,B,C,D,E,F' }), /at most 5/);
  assert.throws(() => parsePermitArgs({}), /exactly one/);
  assert.throws(() => parsePermitArgs({ city: 'Austin' }), /state/);
  assert.deepEqual(parsePermitArgs({ cbsa: '40900' }), { cbsa: '40900' });
  assert.throws(() => parseZipTrendArgs({ zip: '9560' }), /5 digits/);
  assert.throws(() => parsePageReadArgs({ url: 'ftp://x.com' }), /http/);
  assert.equal(parsePageReadArgs({ url: 'https://example.com' }).max_chars, 8000);
});

const BPS_HEAD = 'Survey,CSA,CBSA,HHEADER,CBSA,,1-unit,,,2-units,,,3-4 units,,,5+ units\nDate,Code,Code,,Name,Bldgs,Units,Value,Bldgs,Units,Value,Bldgs,Units,Value,Bldgs,Units,Value\n \n';
test('building_permits finds the newest month and computes year-over-year change', async () => {
  const seen = [];
  const fetchImpl = async (url) => {
    seen.push(url);
    const m = /cbsa(\d{4})([cy])\.txt/.exec(url);
    if (!m || Number(m[1]) > 2610) return new Response('nope', { status: 404 });
    const ytd = m[2] === 'y';
    const old = m[1].startsWith('25');
    const units = ytd ? (old ? 900 : 1000) : (old ? 100 : 80);
    return new Response(BPS_HEAD + '2026' + m[1].slice(2) + ',472,40900,2,Sacramento-Roseville-Folsom  CA ,' + units + ',' + units + ',' + (units * 300) + ',0,0,0,0,0,0,0,0,0\n');
  };
  const out = await buildingPermitsTool({ cbsa: '40900' }, { fetchImpl, now: Date.parse('2026-12-14T00:00:00Z') });
  assert.equal(out.latest_month, '2026-10');
  assert.equal(out.month.total_units, 80);
  assert.equal(out.month.total_value_usd, 24000000);
  assert.equal(out.month_change_pct, -20);
  assert.equal(out.year_to_date_change_pct, 11.1);
  assert.equal(out.area.name, 'Sacramento-Roseville-Folsom CA');
  assert.ok(seen.every((u) => u.startsWith('https://www2.census.gov/econ/bps/')));
});

test('zip_housing_trends combines FHFA and three Census vintages', async () => {
  const fetchImpl = async (url) => {
    const yr = Number(/data\/(\d{4})\//.exec(url)[1]);
    if (yr < 2020) assert.match(url, /in=state:06/);
    const value = { 2024: 650500, 2019: 426300, 2014: 327800 }[yr];
    return Response.json([['B25077_001E', 'B25064_001E', 'B25003_001E', 'B25003_003E', 'B25002_003E', 'B25002_001E', 'zip code tabulation area'], [String(value), '1500', '1000', '300', '50', '1050', '95603']]);
  };
  const out = await zipHousingTrendsTool({ zip: '95603' }, { fetchImpl, config: { censusApiKey: 'k', acsYear: '2024' } });
  assert.equal(out.census_trend.home_value_change_5y_pct, 52.6);
  assert.equal(out.census_trend.latest.renter_share_pct, 30);
  assert.ok(out.prices.fhfa_house_price_index.change_1y_pct != null);
  await assert.rejects(zipHousingTrendsTool({ zip: '95603' }, { fetchImpl, config: {} }), /not configured/);
});

test('insider_trades and earnings_calendar read SEC through the provider', async () => {
  const sub = { name: 'Atlassian Corp', fiscalYearEnd: '0630', filings: { recent: { form: ['4', '8-K', '10-Q', '8-K'], accessionNumber: ['0001666120-26-000054', '0001650372-26-000001', '0001650372-26-000002', '0001650372-25-000009'], filingDate: ['2026-12-14', '2026-10-30', '2026-10-31', '2025-07-31'], items: ['', '2.02,9.01', '', '2.02'], reportDate: ['', '', '2026-09-30', ''] } } };
  const sec = {
    findCandidates: async ({ ticker }) => (ticker === 'TEAM' ? [{ cik: '0001650372', ticker: 'TEAM', name: 'Atlassian Corp' }] : []),
    loadSubmission: async () => sub,
    secText: async (url) => { assert.match(url, /^https:\/\/www\.sec\.gov\/Archives\/edgar\/data\/1650372\/0001666120-26-000054\.txt$/); return FORM4; },
  };
  const ins = await insiderTradesTool({ ticker: 'TEAM', limit: 5, buys_only: false }, { providers: { sec_edgar: sec } });
  assert.equal(ins.summary.open_market_buys, 1);
  assert.equal(ins.summary.open_market_buy_value_usd, 12050);
  await assert.rejects(insiderTradesTool({ ticker: 'NOPE', limit: 5 }, { providers: { sec_edgar: sec } }), /No SEC filer/);
  const earn = await earningsCalendarTool({ tickers: ['TEAM'] }, { providers: { sec_edgar: sec }, now: Date.parse('2026-12-14T00:00:00Z') });
  assert.equal(earn.companies[0].recent_earnings_releases.length, 2);
  assert.equal(earn.companies[0].next_earnings_estimate.date, '2027-01-29');
  assert.equal(earn.companies[0].recent_reports[0].form, '10-Q');
});

test('page_read refuses pages robots.txt disallows without fetching them', async () => {
  const calls = [];
  const fetchImpl = async (url) => { calls.push(String(url)); return new Response('User-agent: *\nDisallow: /secret', { status: 200 }); };
  const resolveImpl = async () => ['93.184.216.34'];
  await assert.rejects(pageReadTool({ url: 'https://robots-test.example.org/secret/page', max_chars: 8000 }, { fetchImpl, resolveImpl }), /robots\.txt/);
  assert.deepEqual(calls, ['https://robots-test.example.org/robots.txt']);
});
