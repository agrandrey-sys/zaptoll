import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { formatUsd } from '../src/prices.js';
import { renderSite } from '../src/site.js';
import { workerFetchHosts } from '../src/upstream.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const srcDir = path.join(root, 'src');

test('dollar amounts drop trailing zeros', () => {
  assert.equal(formatUsd(5000), '5');
  assert.equal(formatUsd(12000), '12');
  assert.equal(formatUsd(25000), '25');
  assert.equal(formatUsd(10), '0.01');
  assert.equal(formatUsd(20), '0.02');
  assert.equal(formatUsd(50), '0.05');
  assert.equal(formatUsd(3), '0.003');
  assert.equal(formatUsd(5), '0.005');
  assert.equal(formatUsd(25), '0.025');
  assert.equal(formatUsd(2), '0.002');
  const html = readFileSync(path.join(root, 'public/index.html'), 'utf8');
  assert.doesNotMatch(html, /\$\d+\.000\b/);
  assert.doesNotMatch(html, /\$0\.0[0-9]0\b/);
  assert.match(html, />\$5</);
  assert.match(html, />\$0\.01</);
  assert.match(html, />\$0\.02</);
  assert.match(html, />\$0\.05</);
  const pricing = renderSite('/pricing', { starterCredits: 5000 }).body;
  assert.match(pricing, /5,000 credits \(\$5\)/);
  assert.doesNotMatch(pricing, /\$\d+\.000\b/);
});

function hostsInWorkerSource() {
  const skip = new Set(['site.js', 'catalog.js', 'samples.js', 'mcp-tools.js', 'openapi.js', 'mcp-data-tools.js']);
  const found = new Set();
  for (const name of readdirSync(srcDir)) {
    if (!name.endsWith('.js') || skip.has(name)) continue;
    const text = readFileSync(path.join(srcDir, name), 'utf8');
    for (const match of text.matchAll(/https:\/\/((?:[a-z0-9-]+\.)+[a-z]{2,})/gi)) found.add(match[1].toLowerCase());
  }
  return found;
}

test('the privacy page names every external host the Worker calls', () => {
  const page = renderSite('/privacy').body;
  const listed = workerFetchHosts();
  for (const host of listed) assert.ok(page.includes(host), `privacy page missing ${host}`);
  const ignore = new Set([
    'zaptoll.com',
    'example.com',
    'www.example.com',
    'github.com',
    'glama.ai',
    'json-schema.org',
    'static.modelcontextprotocol.io',
    'docs.cdp.coinbase.com',
    'tdqs.dev',
    'modelcontextprotocol.io',
    'arxiv.org',
  ]);
  for (const host of hostsInWorkerSource()) {
    if (ignore.has(host)) continue;
    if (host.endsWith('.sec.gov') || listed.includes(host)) {
      assert.ok(page.includes(host), host);
      continue;
    }
    assert.ok(listed.includes(host), `Worker source calls ${host}, which is not on the privacy host list`);
  }
  assert.match(page, /Token verdict log/);
  assert.match(page, /does not delete these rows/);
  assert.match(page, /api\.dexscreener\.com/);
  assert.match(page, /api\.mainnet-beta\.solana\.com/);
});
