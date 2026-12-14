import assert from 'node:assert/strict';
import test from 'node:test';
import { handleRequest } from '../src/worker.js';
import { createMemoryD1 } from '../support/d1-mock.js';
import { splitMarkdownPdf } from '../src/premium.js';

const PDF_BYTES = new TextEncoder().encode('%PDF-1.7\n1 0 obj << /Type /Page >> endobj\n%%EOF');
const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

const GEOCODE = {
  result: {
    addressMatches: [{
      matchedAddress: '1600 PENNSYLVANIA AVE NW, WASHINGTON, DC, 20500',
      coordinates: { x: -77.035189204737, y: 38.898702605245 },
      addressComponents: { city: 'WASHINGTON', state: 'DC', zip: '20500' },
      geographies: {
        States: [{ STATE: '11', STUSAB: 'DC', NAME: 'District of Columbia' }],
        Counties: [{ GEOID: '11001', NAME: 'District of Columbia' }],
        'Census Tracts': [{ GEOID: '11001980000', TRACT: '980000', STATE: '11' }],
        '2020 Census Blocks': [{ GEOID: '110019800001034' }],
        'Incorporated Places': [{ NAME: 'Washington city' }],
        '120th Congressional Districts': [{ BASENAME: 'Delegate District (at Large)' }],
      },
    }],
  },
};

function fetchMock(url) {
  const u = new URL(url);
  if (u.hostname === 'example.com' && u.pathname === '/doc.pdf') return new Response(PDF_BYTES, { headers: { 'content-type': 'application/pdf' } });
  if (u.hostname === 'example.com' && u.pathname === '/page.html') return new Response('<html>hi</html>', { headers: { 'content-type': 'text/html' } });
  if (u.hostname === 'geocoding.geo.census.gov') {
    if (/Nowhere/.test(u.searchParams.get('address'))) return Response.json({ result: { addressMatches: [] } });
    return Response.json(GEOCODE);
  }
  if (u.hostname === 'api.census.gov') {
    return Response.json([
      ['B25077_001E', 'B25064_001E', 'B19013_001E', 'B25035_001E', 'B01003_001E', 'B25002_001E', 'B25002_003E', 'B25003_001E', 'B25003_002E', 'state', 'county', 'tract'],
      ['650000', '2100', '-666666666', '1960', '1200', '600', '60', '540', '270', '11', '001', '980000'],
    ]);
  }
  if (u.hostname === 'hazards.fema.gov') return Response.json({ features: [{ attributes: { FLD_ZONE: 'AE', ZONE_SUBTY: null, SFHA_TF: 'T', STATIC_BFE: 12, DFIRM_ID: '110001' } }] });
  return new Response('down', { status: 503 });
}

async function call(db, pathname, { method = 'GET', body, headers = {}, env = {}, deps = {} } = {}) {
  const request = new Request('https://zaptoll.com' + pathname, {
    method,
    headers: { 'cf-connecting-ip': '203.0.113.77', ...(body ? { 'content-type': 'application/json' } : {}), ...headers },
    body: body == null ? undefined : JSON.stringify(body),
  });
  const response = await handleRequest(request, {
    DB: db, ZAPTOLL_SANDBOX_TOPUP: '1', ZAPTOLL_RATE_LIMIT_PER_MIN: '5000', ZAPTOLL_KEY_CREATE_PER_HOUR: '5000', ZAPTOLL_STARTER_CREDITS: '5000', CENSUS_API_KEY: 'test-key', ...env,
  }, {
    fetchImpl: fetchMock,
    resolveImpl: async () => ['93.184.216.34'],
    screenshotImpl: async (target, opts) => ({ image_base64: PNG_B64, final_url: target, title: 'Example', height: opts.height }),
    toMarkdownImpl: async () => ({ name: 'document.pdf', format: 'markdown', data: '# document.pdf\n## Metadata\n- Title=Test Report\n- Author=Ann\n## Contents\n### Page 1\nHello premium world.\n### Page 2\nSecond page text here.' }),
    ...deps,
  });
  const text = await response.text();
  let json = null;
  try { json = JSON.parse(text); } catch { json = null; }
  return { status: response.status, json, text };
}

async function newKey(db) {
  const created = await call(db, '/v1/keys', { method: 'POST', body: { label: 'premium' } });
  return { authorization: 'Bearer ' + created.json.api_key };
}

async function balanceOf(db, auth) {
  return (await call(db, '/v1/wallet', { headers: auth })).json.balance_credits;
}

function mcp(name, args) {
  return { jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name, arguments: args } };
}

test('page_screenshot charges 5 credits and returns an MCP image block', async () => {
  const db = createMemoryD1();
  const auth = await newKey(db);
  const rest = await call(db, '/v1/web/screenshot', { method: 'POST', headers: auth, body: { url: 'https://example.com/', format: 'png' } });
  assert.equal(rest.status, 200);
  assert.equal(rest.json.credits_charged, 5);
  assert.equal(rest.json.mime_type, 'image/png');
  assert.equal(rest.json.image_base64, PNG_B64);
  const viaMcp = await call(db, '/mcp', { method: 'POST', headers: auth, body: mcp('page_screenshot', { url: 'https://example.com/' }) });
  assert.equal(viaMcp.json.result.isError, false);
  assert.equal(viaMcp.json.result.content[0].type, 'image');
  assert.equal(viaMcp.json.result.content[0].mimeType, 'image/jpeg');
  assert.doesNotMatch(viaMcp.json.result.content[1].text, /image_base64/);
  assert.equal(await balanceOf(db, auth), 4990);
});

test('page_screenshot without a browser binding is refunded, bad input is free', async () => {
  const db = createMemoryD1();
  const auth = await newKey(db);
  const res = await call(db, '/v1/web/screenshot', { method: 'POST', headers: auth, body: { url: 'https://example.com/' }, deps: { screenshotImpl: undefined } });
  assert.equal(res.status, 503);
  assert.equal(res.json.error.code, 'not_configured');
  const bad = await call(db, '/v1/web/screenshot', { method: 'POST', headers: auth, body: { url: 'http://127.0.0.1/' } });
  assert.equal(bad.status, 400);
  const badWidth = await call(db, '/v1/web/screenshot', { method: 'POST', headers: auth, body: { url: 'https://example.com/', width: 99999 } });
  assert.equal(badWidth.status, 400);
  assert.equal(await balanceOf(db, auth), 5000);
});

test('pdf_extract charges 20 credits, splits pages, and refunds non-PDFs', async () => {
  const db = createMemoryD1();
  const auth = await newKey(db);
  const ok = await call(db, '/v1/pdf/extract', { method: 'POST', headers: auth, body: { url: 'https://example.com/doc.pdf' } });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.credits_charged, 20);
  assert.equal(ok.json.pages, 2);
  assert.equal(ok.json.metadata.title, 'Test Report');
  assert.match(ok.json.markdown, /Hello premium world/);
  const notPdf = await call(db, '/v1/pdf/extract', { method: 'POST', headers: auth, body: { url: 'https://example.com/page.html' } });
  assert.equal(notPdf.status, 415);
  assert.equal(notPdf.json.error.code, 'not_a_pdf');
  const failed = await call(db, '/v1/pdf/extract', { method: 'POST', headers: auth, body: { url: 'https://example.com/doc.pdf' }, deps: { toMarkdownImpl: async () => ({ format: 'error', error: 'Invalid PDF' }) } });
  assert.equal(failed.status, 422);
  const viaMcp = await call(db, '/mcp', { method: 'POST', headers: auth, body: mcp('pdf_extract', { url: 'https://example.com/doc.pdf', max_chars: 1000 }) });
  assert.equal(viaMcp.json.result.isError, false);
  assert.equal(await balanceOf(db, auth), 4960);
});

test('property_lookup charges 50 credits, refunds no-match, and returns 402 when short', async () => {
  const db = createMemoryD1();
  const auth = await newKey(db);
  const ok = await call(db, '/v1/property/lookup?address=' + encodeURIComponent('1600 Pennsylvania Ave NW, Washington, DC 20500'), { headers: auth });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.credits_charged, 50);
  assert.equal(ok.json.geography.county_fips, '11001');
  assert.equal(ok.json.flood.zone, 'AE');
  assert.equal(ok.json.flood.special_flood_hazard_area, true);
  assert.equal(ok.json.neighborhood.median_home_value_usd, 650000);
  assert.equal(ok.json.neighborhood.median_household_income_usd, null);
  assert.equal(ok.json.neighborhood.owner_occupied_pct, 50);
  assert.equal(ok.json.neighborhood.vacancy_pct, 10);
  const none = await call(db, '/v1/property/lookup?address=' + encodeURIComponent('1 Nowhere Rd, Atlantis, ZZ'), { headers: auth });
  assert.equal(none.status, 404);
  assert.equal(none.json.error.code, 'no_match');
  const noAcs = await call(db, '/mcp', { method: 'POST', headers: auth, body: mcp('property_lookup', { address: '1600 Pennsylvania Ave NW, Washington, DC 20500' }), env: { CENSUS_API_KEY: '' } });
  assert.equal(noAcs.json.result.isError, false);
  assert.match(noAcs.json.result.content[0].text, /not configured/);
  assert.equal(await balanceOf(db, auth), 4900);
  db.sqlite.prepare('UPDATE api_keys SET balance_credits = 10').run();
  const short = await call(db, '/v1/property/lookup?address=' + encodeURIComponent('1600 Pennsylvania Ave NW, Washington, DC 20500'), { headers: auth });
  assert.equal(short.status, 402);
  assert.equal(await balanceOf(db, auth), 10);
});

test('DoH resolution ignores CNAME rows so CDN-hosted sites are not blocked', async () => {
  const { resolveViaDoh } = await import('../src/edge-ssrf.js');
  const doh = async (url) => {
    const type = new URL(url).searchParams.get('type');
    const Answer = type === 'A'
      ? [{ type: 5, data: 'dyna.wikimedia.org.' }, { type: 1, data: '198.35.26.224' }]
      : [{ type: 5, data: 'dyna.wikimedia.org.' }, { type: 28, data: '2620:0:863:ed1a::1' }];
    return Response.json({ Answer });
  };
  assert.deepEqual(await resolveViaDoh('en.wikipedia.org', doh), ['198.35.26.224', '2620:0:863:ed1a::1']);
});

test('splitMarkdownPdf handles output without a contents heading', () => {
  const parts = splitMarkdownPdf('# x.pdf\n## Metadata\n- Title=T\n### Page 1\nabc');
  assert.equal(parts.metadata.title, 'T');
  assert.equal(parts.pages, 1);
  assert.match(parts.markdown, /abc/);
});
