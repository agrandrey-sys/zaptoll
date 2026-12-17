import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { MCP_TOOLS } from '../src/mcp-tools.js';
import { handleRequest } from '../src/worker.js';
import { createMemoryD1 } from '../support/d1-mock.js';
import { startApp } from '../support/helpers.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

function workerEnv(db) {
  return {
    DB: db,
    ZAPTOLL_SANDBOX_TOPUP: '1',
    ZAPTOLL_STARTER_CREDITS: '5000',
    ZAPTOLL_PUBLIC_URL: 'https://zaptoll.com',
    ASSETS: {
      async fetch(request) {
        const name = new URL(request.url).pathname === '/' ? 'index.html' : new URL(request.url).pathname.slice(1);
        return new Response(readFileSync(path.join(root, 'public', name)), {
          headers: { 'content-type': 'text/html; charset=utf-8' },
        });
      },
    },
  };
}

async function workerCall(pathname, { method = 'GET' } = {}) {
  const response = await handleRequest(new Request(`https://zaptoll.com${pathname}`, { method }), workerEnv(createMemoryD1()));
  const bytes = new Uint8Array(await response.arrayBuffer());
  const text = new TextDecoder().decode(bytes);
  return { status: response.status, headers: response.headers, text, bytes };
}

test('MCP tool definitions carry titles, annotations, and full schemas', () => {
  assert.deepEqual(MCP_TOOLS.map((tool) => tool.name).sort(), ['area_demographics', 'building_permits', 'company_financials', 'crypto_quote', 'earnings_calendar', 'economic_indicator', 'fire_zone', 'flood_zone', 'fx_rate', 'insider_trades', 'insurance_estimate', 'market_pulse', 'page_read', 'page_screenshot', 'pdf_extract', 'property_lookup', 'property_risk', 'records_entity', 'sec_search', 'stock_quote', 'token_verdict', 'wallet_balance', 'weather_forecast', 'web_read', 'web_search', 'zip_housing_trends']);
  for (const tool of MCP_TOOLS) {
    assert.notEqual(tool.title, tool.name);
    assert.ok(tool.title.length > tool.name.length);
    assert.match(tool.description, /Do not use/);
    assert.match(tool.description, /credit/i);
    assert.match(tool.description, /Bearer/);
    assert.equal(tool.annotations.readOnlyHint, true);
    assert.equal(tool.annotations.destructiveHint, false);
    assert.equal(tool.annotations.idempotentHint, true);
    assert.equal(typeof tool.annotations.openWorldHint, 'boolean');
    assert.equal(tool.inputSchema.type, 'object');
    assert.equal(tool.inputSchema.additionalProperties, false);
    assert.ok(Array.isArray(tool.inputSchema.required));
    for (const prop of Object.values(tool.inputSchema.properties)) {
      assert.equal(typeof prop.type, 'string');
      assert.equal(typeof prop.description, 'string');
      assert.ok(prop.description.length > 20);
      assert.ok(Array.isArray(prop.examples) && prop.examples.length > 0);
    }
    assert.equal(tool.outputSchema.type, 'object');
    assert.ok(Object.keys(tool.outputSchema.properties).length >= 5);
    for (const prop of Object.values(tool.outputSchema.properties)) {
      assert.ok(prop.description);
    }
  }
  const byName = Object.fromEntries(MCP_TOOLS.map((tool) => [tool.name, tool]));
  assert.deepEqual(byName.web_read.inputSchema.required, ['url']);
  assert.equal(byName.web_read.inputSchema.properties.url.format, 'uri');
  assert.equal(byName.web_read.inputSchema.properties.url.maxLength, 2048);
  assert.equal(byName.web_read.inputSchema.properties.max_chars.minimum, 500);
  assert.equal(byName.web_read.inputSchema.properties.max_chars.maximum, 50000);
  assert.equal(byName.web_read.annotations.openWorldHint, true);
  assert.equal(byName.market_pulse.annotations.openWorldHint, true);
  assert.equal(byName.records_entity.annotations.openWorldHint, true);
  assert.equal(byName.wallet_balance.annotations.openWorldHint, false);
  assert.equal(byName.records_entity.inputSchema.minProperties, 1);
  assert.equal(byName.wallet_balance.inputSchema.properties && Object.keys(byName.wallet_balance.inputSchema.properties).length, 0);
});

test('worker tools/list returns the shared definitions and GET /mcp is 405', async () => {
  const listed = await handleRequest(new Request('https://zaptoll.com/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
  }), workerEnv(createMemoryD1()));
  const payload = await listed.json();
  assert.deepEqual(payload.result.tools.map(({ _meta, ...tool }) => tool), MCP_TOOLS);
  for (const tool of payload.result.tools) assert.equal(tool._meta['com.zaptoll/terms'].terms_url, 'https://zaptoll.com/terms');

  const get = await workerCall('/mcp');
  assert.equal(get.status, 405);
  assert.equal(get.headers.get('allow'), 'POST');
  assert.match(get.text, /POST/);

  const head = await workerCall('/mcp', { method: 'HEAD' });
  assert.equal(head.status, 405);
  assert.equal(head.headers.get('allow'), 'POST');
});

test('worker serves docs, policies, discovery files, and icons', async () => {
  const home = await workerCall('/');
  assert.equal(home.status, 200);
  assert.match(home.text, /ZapToll: live stock, crypto, web and property data for AI assistants/);
  assert.match(home.text, /name="description"/);
  assert.match(home.text, /rel="canonical" href="https:\/\/zaptoll.com\/"/);
  assert.match(home.text, /property="og:title"/);
  assert.match(home.text, /name="twitter:card" content="summary"/);
  assert.match(home.text, /"@type": "SoftwareApplication"/);
  assert.match(home.text, /Connect in Claude \/ Cursor/);
  assert.match(home.text, /https:\/\/zaptoll.com\/mcp/);
  assert.match(home.text, /free starter key/i);
  const playground = readFileSync(path.join(root, 'public', 'app.js'), 'utf8');
  assert.match(playground, /const keyReady = \(async/);
  assert.match(playground, /\/v1\/keys/);
  // Clickwrap: no automatic key; the button names the Terms and sends accept_terms.
  assert.doesNotMatch(playground, /Minting a free starter key/);
  assert.match(playground, /accept_terms: true/);

  const docs = await workerCall('/docs');
  assert.equal(docs.status, 200);
  assert.match(docs.headers.get('content-type'), /text\/html/);
  for (const name of ['web_read', 'web_search', 'stock_quote', 'market_pulse', 'records_entity', 'page_screenshot', 'pdf_extract', 'property_lookup', 'wallet_balance']) {
    assert.match(docs.text, new RegExp(name));
  }
  assert.match(docs.text, /Claude/);
  assert.match(docs.text, /Cursor/);
  assert.match(docs.text, /Generic MCP/);
  assert.match(docs.text, /support@zaptoll.com/);

  const pricing = await workerCall('/pricing');
  assert.match(pricing.text, /5/);
  assert.match(pricing.text, /No monthly minimum/);
  assert.match(pricing.text, /Selective Ventures LLC/);

  const termsPage = await workerCall('/terms');
  assert.match(termsPage.text, /agreement between you and Northwest Enterprises Inc, a California corporation/);
  assert.doesNotMatch(termsPage.text, /agreement between you and Selective/);

  const privacy = await workerCall('/privacy');
  assert.match(privacy.text, /Northwest Enterprises Inc, a California corporation/);
  assert.doesNotMatch(privacy.text, /operated by Selective Ventures LLC/);
  assert.match(privacy.text, /support@zaptoll.com/);
  assert.match(privacy.text, /SHA-256/);

  const terms = await workerCall('/terms');
  assert.match(terms.text, /prepaid/);
  assert.match(terms.text, /support@zaptoll.com/);

  for (const path of ['/sec-filings-api-for-ai-agents', '/pay-per-call-web-scraping-mcp', '/crypto-price-mcp', '/web-search-api-for-ai-agents', '/stock-quote-mcp']) {
    const page = await workerCall(path);
    assert.equal(page.status, 200, path);
    assert.match(page.headers.get('content-type'), /text\/html/);
    assert.match(page.text, /rel="canonical"/);
  }

  const llms = await workerCall('/llms.txt');
  assert.match(llms.headers.get('content-type'), /text\/plain/);
  assert.match(llms.text, /# ZapToll/);
  assert.match(llms.text, /web_read/);

  const robots = await workerCall('/robots.txt');
  assert.match(robots.text, /Sitemap: https:\/\/zaptoll.com\/sitemap\.xml/);

  const sitemap = await workerCall('/sitemap.xml');
  assert.match(sitemap.headers.get('content-type'), /xml/);
  assert.match(sitemap.text, /https:\/\/zaptoll.com\/docs/);
  assert.match(sitemap.text, /sec-filings-api-for-ai-agents/);

  const spec = await workerCall('/openapi.json');
  const openapi = JSON.parse(spec.text);
  assert.equal(openapi.openapi, '3.1.0');
  assert.equal(openapi.info.contact.email, 'support@zaptoll.com');
  assert.ok(openapi.paths['/v1/web/read'].post.requestBody);
  assert.equal(openapi.paths['/v1/web/read'].post.requestBody.content['application/json'].schema.properties.url.format, 'uri');

  const card = JSON.parse((await workerCall('/.well-known/mcp/server-card.json')).text);
  assert.equal(card.name, 'com.zaptoll/mcp');
  assert.equal(card.serverInfo.name, 'com.zaptoll/mcp');
  assert.equal(card.transport.type, 'streamable-http');
  assert.equal(card.transport.url, 'https://zaptoll.com/mcp');
  assert.equal(card.remotes[0].type, 'streamable-http');
  assert.equal(card.remotes[0].url, 'https://zaptoll.com/mcp');
  assert.deepEqual(card.authentication.schemes, ['bearer']);

  const svg = await workerCall('/icon.svg');
  assert.match(svg.headers.get('content-type'), /svg/);
  assert.match(svg.text, /<svg/);
  assert.match(svg.text, /ZapToll/);

  const png = await workerCall('/icon.png');
  assert.equal(png.headers.get('content-type'), 'image/png');
  assert.equal(png.bytes[0], 0x89);
  assert.equal(String.fromCharCode(...png.bytes.slice(1, 4)), 'PNG');

  const ico = await workerCall('/favicon.ico');
  assert.match(ico.headers.get('content-type'), /icon/);
  assert.equal(ico.bytes[0], 0);
  assert.equal(ico.bytes[1], 0);
  assert.equal(ico.bytes[2], 1);
  assert.equal(ico.bytes[3], 0);
});

test('node server serves the same discovery routes and homepage', async () => {
  const ctx = await startApp();
  try {
    const home = await (await fetch(`${ctx.base}/`)).text();
    assert.match(home, /Connect in Claude \/ Cursor/);
    assert.match(home, /https:\/\/zaptoll.com\/mcp/);
    assert.match(home, /SoftwareApplication/);
    const docs = await (await fetch(`${ctx.base}/docs`)).text();
    assert.match(docs, /records_entity/);
    const card = await (await fetch(`${ctx.base}/.well-known/mcp/server-card.json`)).json();
    assert.equal(card.name, 'com.zaptoll/mcp');
    assert.equal(card.authentication.schemes[0], 'bearer');
    const spec = await (await fetch(`${ctx.base}/openapi.json`)).json();
    assert.equal(spec.openapi, '3.1.0');
    assert.equal(spec.info.termsOfService, 'https://zaptoll.com/terms');
    const robots = await (await fetch(`${ctx.base}/robots.txt`)).text();
    assert.match(robots, /Sitemap: https:\/\/zaptoll.com\/sitemap\.xml/);
    const icon = await fetch(`${ctx.base}/favicon.ico`);
    assert.equal(icon.status, 200);
    assert.match(icon.headers.get('content-type'), /icon/);
  } finally {
    await ctx.close();
  }
});

test('homepage and site pages link to the Glama listing', async () => {
  const home = await workerCall('/');
  assert.match(home.text, /glama\.ai\/mcp\/connectors\/com\.zaptoll\/mcp/);
  assert.match(home.text, /Listed on Glama/);
  const docs = await workerCall('/docs');
  assert.match(docs.text, /badges\/score\.svg/);
});

test('402index domain verification is the exact token as text/plain', async () => {
  const token = '41804756a831eaf56fe13b744da531ea3e907102e58aad6658922282b0d67b02';
  const res = await workerCall('/.well-known/402index-verify.txt');
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'text/plain');
  assert.equal(res.text, token);
  assert.equal(Buffer.from(res.bytes).toString('utf8'), token);
});

test('Glama claim is served at both well-known paths ahead of MCP', async () => {
  for (const p of ['/.well-known/glama.json', '/mcp/.well-known/glama.json']) {
    const res = await handleRequest(new Request('https://zaptoll.com' + p), workerEnv(createMemoryD1()));
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), {
      $schema: 'https://glama.ai/mcp/schemas/connector.json',
      claim: 'glama_claim_Dr8el_v7D0qYyphx-Zc4LEYyG9hi_TQE',
    });
  }
  const env = { ...workerEnv(createMemoryD1()), GLAMA_CLAIM_JSON: '{"maintainers":["agrandrey-sys"]}' };
  const over = await handleRequest(new Request('https://zaptoll.com/.well-known/glama.json'), env);
  assert.deepEqual(await over.json(), { maintainers: ['agrandrey-sys'] });
});
