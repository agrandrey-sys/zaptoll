#!/usr/bin/env node
/**
 * ZapToll MCP server.
 * Stdio JSON-RPC (newline-delimited) wrapping the ZapToll tools.
 *
 *   ZAPTOLL_API_KEY   required for tool calls
 *   ZAPTOLL_BASE_URL  default http://127.0.0.1:8787
 */

import readline from 'node:readline';
import { MCP_TOOLS } from '../src/mcp-tools.js';
import { DATA_TOOL_MAP } from '../src/data-tools.js';
import { PARTNER_BY_NAME } from '../src/partner-tools.js';
import { PRICES } from '../src/prices.js';
import { VERSION } from '../src/version.js';

const PROTOCOL_VERSIONS = new Set(['2024-11-05', '2025-03-26', '2025-06-18']);
const baseUrl = (process.env.ZAPTOLL_BASE_URL || 'http://127.0.0.1:8787').replace(/\/$/, '');
const apiKey = process.env.ZAPTOLL_API_KEY || '';
const tools = MCP_TOOLS;

function respond(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function toolError(text) {
  return { content: [{ type: 'text', text }], isError: true };
}

async function callApi(path, { method = 'GET', body } = {}) {
  if (!apiKey) {
    throw new Error('ZAPTOLL_API_KEY is not set.');
  }
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${apiKey}`,
      accept: 'application/json',
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  let payload;
  try {
    payload = JSON.parse(text);
  } catch {
    payload = { error: { message: text || `HTTP ${response.status}` } };
  }
  if (!response.ok) {
    const message = payload?.error?.message || `HTTP ${response.status}`;
    const code = payload?.error?.code ? ` (${payload.error.code})` : '';
    throw new Error(`${message}${code}`);
  }
  return payload;
}

async function callTool(name, args = {}) {
  if (name === 'wallet_balance') {
    return { content: [{ type: 'text', text: JSON.stringify(await callApi('/v1/wallet'), null, 2) }], isError: false };
  }
  if (name === 'web_read') {
    if (!args.url || typeof args.url !== 'string') return toolError('url is required.');
    const body = { url: args.url };
    if (args.max_chars != null) body.max_chars = args.max_chars;
    return { content: [{ type: 'text', text: JSON.stringify(await callApi('/v1/web/read', { method: 'POST', body }), null, 2) }], isError: false };
  }
  if (name === 'market_pulse') {
    const params = new URLSearchParams();
    if (args.assets) params.set('assets', String(args.assets));
    if (args.ticker) params.set('ticker', String(args.ticker));
    const qs = params.toString();
    return { content: [{ type: 'text', text: JSON.stringify(await callApi(`/v1/market/pulse${qs ? `?${qs}` : ''}`), null, 2) }], isError: false };
  }
  if (name === 'web_search') {
    if (!args.query || typeof args.query !== 'string') return toolError('query is required.');
    const params = new URLSearchParams({ q: args.query });
    if (args.count != null) params.set('count', String(args.count));
    return { content: [{ type: 'text', text: JSON.stringify(await callApi('/v1/web/search?' + params), null, 2) }], isError: false };
  }
  if (name === 'stock_quote') {
    if (!args.tickers) return toolError('tickers is required, for example AAPL,MSFT.');
    const params = new URLSearchParams({ tickers: Array.isArray(args.tickers) ? args.tickers.join(',') : String(args.tickers) });
    return { content: [{ type: 'text', text: JSON.stringify(await callApi('/v1/stocks/quote?' + params), null, 2) }], isError: false };
  }
  if (name === 'records_entity') {
    const params = new URLSearchParams();
    if (args.q) params.set('q', String(args.q));
    if (args.cik) params.set('cik', String(args.cik));
    if (args.ticker) params.set('ticker', String(args.ticker));
    if (![...params.keys()].length) return toolError('Provide q, cik, or ticker.');
    return { content: [{ type: 'text', text: JSON.stringify(await callApi(`/v1/records/entity?${params}`), null, 2) }], isError: false };
  }
  if (name === 'page_screenshot') {
    if (!args.url || typeof args.url !== 'string') return toolError('url is required.');
    const body = { url: args.url };
    for (const k of ['width', 'height', 'full_page', 'format']) if (args[k] != null) body[k] = args[k];
    const { image_base64: image, ...meta } = await callApi('/v1/web/screenshot', { method: 'POST', body });
    const content = [];
    if (image) content.push({ type: 'image', data: image, mimeType: meta.mime_type || 'image/jpeg' });
    content.push({ type: 'text', text: JSON.stringify(meta, null, 2) });
    return { content, isError: false };
  }
  if (name === 'pdf_extract') {
    if (!args.url || typeof args.url !== 'string') return toolError('url is required.');
    const body = { url: args.url };
    if (args.max_chars != null) body.max_chars = args.max_chars;
    return { content: [{ type: 'text', text: JSON.stringify(await callApi('/v1/pdf/extract', { method: 'POST', body }), null, 2) }], isError: false };
  }
  if (name === 'property_lookup') {
    if (!args.address || typeof args.address !== 'string') return toolError('address is required, for example 1600 Pennsylvania Ave NW, Washington, DC 20500.');
    const params = new URLSearchParams({ address: args.address });
    return { content: [{ type: 'text', text: JSON.stringify(await callApi('/v1/property/lookup?' + params), null, 2) }], isError: false };
  }
  if (PARTNER_BY_NAME.has(name)) {
    const price = PRICES[PARTNER_BY_NAME.get(name).priceKey];
    return { content: [{ type: 'text', text: JSON.stringify(await callApi(price.path, { method: 'POST', body: args }), null, 2) }], isError: false };
  }
  if (DATA_TOOL_MAP.has(name)) {
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(args || {})) if (v != null && v !== '') params.set(k, Array.isArray(v) ? v.join(',') : String(v));
    const path = PRICES[DATA_TOOL_MAP.get(name).priceKey].path;
    return { content: [{ type: 'text', text: JSON.stringify(await callApi(path + '?' + params), null, 2) }], isError: false };
  }
  return toolError(`Unknown tool: ${name}`);
}

async function handleMessage(message) {
  if (!message || message.jsonrpc !== '2.0' || !message.method) return;
  const { id, method, params } = message;
  const reply = (result) => {
    if (id === undefined || id === null) return;
    respond({ jsonrpc: '2.0', id, result });
  };
  const fail = (code, messageText) => {
    if (id === undefined || id === null) return;
    respond({ jsonrpc: '2.0', id, error: { code, message: messageText } });
  };

  if (method === 'initialize') {
    const requested = params?.protocolVersion;
    reply({
      protocolVersion: PROTOCOL_VERSIONS.has(requested) ? requested : '2024-11-05',
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: 'zaptoll', version: VERSION },
    });
    return;
  }
  if (method === 'notifications/initialized' || method === 'initialized') return;
  if (method === 'ping') {
    reply({});
    return;
  }
  if (method === 'tools/list') {
    reply({ tools });
    return;
  }
  if (method === 'tools/call') {
    try {
      reply(await callTool(params?.name, params?.arguments || {}));
    } catch (err) {
      reply(toolError(err.message));
    }
    return;
  }
  fail(-32601, `Method not found: ${method}`);
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let message;
  try {
    message = JSON.parse(trimmed);
  } catch {
    respond({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
    return;
  }
  handleMessage(message).catch((err) => {
    console.error(err);
    if (message.id != null) {
      respond({ jsonrpc: '2.0', id: message.id, error: { code: -32603, message: 'Internal error' } });
    }
  });
});
