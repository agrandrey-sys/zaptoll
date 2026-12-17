import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { MCP_TOOLS, TOOL_EXAMPLES } from '../src/mcp-tools.js';
import { AGENT_INSTRUCTIONS, renderSite } from '../src/site.js';

test('use-case pages render real samples and are in sitemap and llms.txt', () => {
  for (const path of ['/stock-research-agent', '/property-due-diligence-agent']) {
    const page = renderSite(path);
    assert.ok(page, path);
    assert.match(page.body, /Real output, captured December 14, 2026/);
    assert.match(page.body, /Honest limits/);
    assert.match(page.body, /Get a free key/);
    assert.match(page.body, /At a glance/);
    assert.ok(renderSite('/sitemap.xml').body.includes(path));
    assert.ok(renderSite('/llms.txt').body.includes(path));
  }
  assert.match(renderSite('/stock-research-agent').body, /NVIDIA/);
  assert.match(renderSite('/property-due-diligence-agent').body, /FEMA/);
});

test('every tool has a sample call whose arguments exist in its schema', () => {
  for (const tool of MCP_TOOLS) {
    const example = TOOL_EXAMPLES[tool.name];
    assert.ok(example, tool.name);
    for (const key of Object.keys(example.arguments)) {
      assert.ok(tool.inputSchema.properties[key], tool.name + '.' + key);
    }
    assert.match(tool.description, /Example arguments:/);
    assert.match(tool.description, /Do not use/);
  }
});

test('llms-full.txt documents every tool and the free key', () => {
  const body = renderSite('/llms-full.txt').body;
  for (const tool of MCP_TOOLS) assert.ok(body.includes('### ' + tool.name), tool.name);
  assert.match(body, /POST https:\/\/zaptoll\.com\/v1\/keys|-X POST https:\/\/zaptoll\.com\/v1\/keys/);
  assert.match(body, /5,000 credits/);
  assert.doesNotMatch(body, /zt_live_[A-Za-z0-9]{20}/);
});

test('/.well-known/mcp.json and the server card list tools', () => {
  const found = JSON.parse(renderSite('/.well-known/mcp.json').body);
  assert.equal(found.endpoint, 'https://zaptoll.com/mcp');
  assert.equal(found.auth.keyEndpoint, 'https://zaptoll.com/v1/keys');
  assert.equal(found.tools.length, MCP_TOOLS.length);
  const card = JSON.parse(renderSite('/.well-known/mcp/server-card.json').body);
  assert.equal(card.tools.length, MCP_TOOLS.length);
  assert.ok(card.tools.every((tool) => tool.name && tool.description && tool.inputSchema));
  assert.equal(card.serverInfo.name, 'com.zaptoll/mcp');
  assert.equal(card.authentication.required, true);
  assert.match(AGENT_INSTRUCTIONS, /POST https:\/\/zaptoll\.com\/v1\/keys/);
});

test('homepage headlines the free tier, has the demo and every client tab', () => {
  const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.match(html, /\$5 free<\/strong> · about 500 searches · no card/);
  assert.match(html, /id="demo"/);
  assert.match(html, /How it works/);
  assert.ok(html.indexOf('class="hero"') < html.indexOf('id="demo"') && html.indexOf('id="demo"') < html.indexOf('id="how"') && html.indexOf('id="how"') < html.indexOf('id="connect"'));
  for (const client of ['claude-code', 'claude-desktop', 'cursor', 'openai', 'generic']) assert.ok(html.includes('data-client="' + client + '"'), client);
  assert.ok(html.includes('/stock-research-agent') && html.includes('/property-due-diligence-agent'));
  const js = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(js, /cursor:\/\/anysphere\.cursor-deeplink\/mcp\/install/);
});


test('watchlist MCP guide renders, is in sitemap and llms.txt', () => {
  const page = renderSite('/guides/stock-watchlist-agent-mcp');
  assert.ok(page && page.body.includes('tools/call') && page.body.includes('watchlist_brief.py'));
  assert.ok(page.body.includes('{item[&#39;title&#39;]}\\n') || page.body.includes("\\n    {item"));
  assert.ok(renderSite('/guides').body.includes('/guides/stock-watchlist-agent-mcp'));
  assert.ok(renderSite('/sitemap.xml').body.includes('/guides/stock-watchlist-agent-mcp'));
  assert.ok(renderSite('/llms.txt').body.includes('/guides/stock-watchlist-agent-mcp'));
});

import { TOOL_CARDS, WORKFLOWS } from '../src/catalog.js';
import { formatUsd, PRICES } from '../src/prices.js';

test('capabilities page lists every live tool with input, sample output and price', () => {
  const body = renderSite('/capabilities').body;
  for (const tool of MCP_TOOLS) assert.ok(body.includes('id="' + tool.name + '"'), tool.name);
  assert.equal(TOOL_CARDS.length, MCP_TOOLS.length);
  assert.match(body, /Sample output \(real, trimmed\)/);
  assert.match(body, /id="compare"/);
  assert.match(body, /curl -s -X POST https:\/\/zaptoll\.com\/v1\/keys/);
  assert.ok(renderSite('/sitemap.xml').body.includes('/capabilities'));
});

test('homepage workflow prices match the price list', () => {
  const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  for (const w of WORKFLOWS) {
    assert.ok(html.includes(w.name.replace(/'/g, '&#39;')) || html.includes(w.name), w.name);
    assert.ok(html.includes('$' + formatUsd(w.credits) + '</strong> per run'), w.name + ' cost');
  }
  assert.equal(PRICES.stockQuote.credits, 3);
  assert.match(html, /class="nav-cta" href="#connect">Get key/);
  assert.match(html, /curl -s -X POST https:\/\/zaptoll\.com\/v1\/keys/);
});

test('llms.txt opens with the key command and the capability table', () => {
  const body = renderSite('/llms.txt').body;
  assert.ok(body.indexOf('curl -s -X POST https://zaptoll.com/v1/keys') < 800);
  for (const tool of MCP_TOOLS) assert.ok(body.includes('| ' + tool.name + ' |'), tool.name);
  assert.match(body, /Daily workflows/);
  assert.match(renderSite('/llms-full.txt').body, /Daily workflows and cost per run/);
  assert.match(renderSite('/docs').body, /ZapToll in one pass/);
});

test('every guide and tool page opens with At a glance and a key CTA', () => {
  for (const path of ['/guides/stock-watchlist-agent-mcp', '/guides/insider-trade-alerts-agent', '/stock-research-agent', '/property-due-diligence-agent', '/stock-quote-mcp', '/crypto-price-mcp', '/web-search-api-for-ai-agents', '/pay-per-call-web-scraping-mcp', '/sec-filings-api-for-ai-agents']) {
    const body = renderSite(path).body;
    assert.match(body, /<caption>At a glance<\/caption>/, path);
    assert.match(body, /v1\/keys/, path);
  }
  assert.match(renderSite('/property-due-diligence-agent').body, /Owner names, beds, baths, square feet, sale history, valuations/);
});

test('site surfaces show every tool and the right tool count', async () => {
  const { buildOpenAPI } = await import('../src/openapi.js');
  const { PRICES } = await import('../src/prices.js');
  const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.match(html, /<li><strong>26<\/strong> live tools<\/li>/);
  assert.match(html, /Twenty-six tools, one key/);
  assert.equal(MCP_TOOLS.length, 26);
  for (const tool of MCP_TOOLS) assert.ok(html.includes('/capabilities#' + tool.name), 'tile ' + tool.name);
  const pricing = renderSite('/pricing').body;
  const spec = buildOpenAPI(5000);
  for (const price of Object.values(PRICES)) {
    assert.ok(pricing.includes(price.path), 'pricing ' + price.path);
    assert.ok(html.includes(price.path), 'homepage ' + price.path);
    assert.ok(spec.paths[price.path], 'openapi ' + price.path);
  }
  const card = JSON.parse(renderSite('/.well-known/mcp/server-card.json').body);
  assert.equal(card.tools.length, 26);
  assert.match(card.description, /insurance estimates/);
  const docs = renderSite('/docs').body;
  for (const tool of MCP_TOOLS) assert.ok(docs.includes(tool.name), 'docs ' + tool.name);
  for (const path of ['/capabilities', '/docs', '/llms.txt', '/llms-full.txt', '/guides']) assert.doesNotMatch(renderSite(path).body, /\bnine (live )?tools\b/i, path);
  assert.match(renderSite('/llms-full.txt').body, /insurance_estimate is an estimate/);
  assert.match(renderSite('/property-due-diligence-agent').body, /Go deeper: hazards, insurance and the market/);
});
