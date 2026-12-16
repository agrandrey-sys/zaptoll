import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { issueKey, startApp } from '../support/helpers.js';

const serverPath = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'mcp', 'server.js');

function startMcp(env) {
  const child = spawn(process.execPath, [serverPath], {
    env: { ...process.env, ...env },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let buffer = '';
  const pending = new Map();
  child.stdout.on('data', (chunk) => {
    buffer += chunk.toString();
    let newline = buffer.indexOf('\n');
    while (newline >= 0) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      newline = buffer.indexOf('\n');
      if (!line) continue;
      const message = JSON.parse(line);
      const waiter = pending.get(message.id);
      if (waiter) {
        pending.delete(message.id);
        waiter(message);
      }
    }
  });
  child.stderr.on('data', () => {});
  let nextId = 1;
  return {
    request(method, params) {
      const id = nextId;
      nextId += 1;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`timed out waiting for ${method}`)), 5000);
        pending.set(id, (message) => {
          clearTimeout(timer);
          resolve(message);
        });
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
      });
    },
    notify(method) {
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method })}\n`);
    },
    stop() {
      child.kill();
    },
  };
}

test('MCP server lists tools and calls the API', async () => {
  const ctx = await startApp();
  const created = await issueKey(ctx.base, 'mcp');
  const mcp = startMcp({
    ZAPTOLL_API_KEY: created.api_key,
    ZAPTOLL_BASE_URL: ctx.base,
  });
  try {
    const init = await mcp.request('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'test', version: '0' },
    });
    assert.equal(init.result.serverInfo.name, 'zaptoll');
    assert.equal(init.result.protocolVersion, '2024-11-05');
    mcp.notify('notifications/initialized');
    const listed = await mcp.request('tools/list', {});
    const names = listed.result.tools.map((tool) => tool.name).sort();
    assert.deepEqual(names, ['area_demographics', 'building_permits', 'company_financials', 'crypto_quote', 'customer_panel_test_120', 'customer_panel_test_360', 'customer_panel_test_960', 'earnings_calendar', 'economic_indicator', 'fire_zone', 'flood_zone', 'fx_rate', 'insider_trades', 'insurance_estimate', 'market_pulse', 'page_read', 'page_screenshot', 'pdf_extract', 'property_lookup', 'property_risk', 'records_entity', 'sec_search', 'slipcheck', 'stock_quote', 'token_verdict', 'wallet_balance', 'weather_forecast', 'web_read', 'web_search', 'zip_housing_trends']);
    for (const tool of listed.result.tools) {
      assert.equal(tool.annotations.readOnlyHint, true);
      assert.equal(tool.annotations.destructiveHint, false);
      assert.equal(tool.annotations.idempotentHint, true);
      assert.equal(typeof tool.annotations.openWorldHint, 'boolean');
      assert.ok(tool.title && tool.title.length > tool.name.length);
      assert.equal(tool.outputSchema.type, 'object');
      assert.match(tool.description, /Do not use/);
    }
    const wallet = await mcp.request('tools/call', { name: 'wallet_balance', arguments: {} });
    assert.equal(wallet.result.isError, false);
    assert.match(wallet.result.content[0].text, /5000/);
    const page = await mcp.request('tools/call', {
      name: 'web_read',
      arguments: { url: 'https://example.com/' },
    });
    assert.equal(page.result.isError, false);
    assert.match(page.result.content[0].text, /Hello World/);
    const pulse = await mcp.request('tools/call', {
      name: 'market_pulse',
      arguments: { assets: 'BTC,ETH' },
    });
    assert.equal(pulse.result.isError, false);
    assert.match(pulse.result.content[0].text, /"symbol": "BTC"/);
  } finally {
    mcp.stop();
    await ctx.close();
  }
});

test('MCP tool call explains a missing API key', async () => {
  const mcp = startMcp({ ZAPTOLL_API_KEY: '', ZAPTOLL_BASE_URL: 'http://127.0.0.1:9' });
  try {
    await mcp.request('initialize', { protocolVersion: '2025-06-18', capabilities: {} });
    const result = await mcp.request('tools/call', {
      name: 'records_entity',
      arguments: { q: 'Apple' },
    });
    assert.equal(result.result.isError, true);
    assert.match(result.result.content[0].text, /ZAPTOLL_API_KEY/);
  } finally {
    mcp.stop();
  }
});
