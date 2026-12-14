import { HttpError } from './errors.js';
import { sha256Hex } from './edge-crypto.js';
import { parseSearchArgs, webSearch } from './search.js';
import { parseTickers, stockQuotes } from './quotes.js';
import { parsePropertyArgs, propertyLookup } from './property.js';

/**
 * Free demo for the homepage: no key, strict limits.
 * Limits are counted in D1 (table demo_usage) per UTC day:
 *   - per visitor (hashed IP, IPv6 by /64): DEMO_IP_DAILY, default 5
 *   - per tool across everyone: web_search 15, property_lookup 100, stock_quote 150, market_pulse 150
 *   - all tools together: DEMO_GLOBAL_DAILY, default 300
 * Screenshots and PDFs are not offered. DEMO_DISABLED=1 turns the demo off.
 */

export const DEMO_TOOLS = ['stock_quote', 'market_pulse', 'web_search', 'property_lookup'];
const TOOL_DAILY = { web_search: 15, property_lookup: 100, stock_quote: 150, market_pulse: 150 };
const DEFAULT_IP_DAILY = 5;
const DEFAULT_GLOBAL_DAILY = 300;

function intEnv(value, fallback) {
  if (value == null || value === '') return fallback;
  const n = Number(value);
  return Number.isInteger(n) && n >= 0 ? n : fallback;
}

export function demoLimits(env = {}) {
  return {
    enabled: !['1', 'true', 'yes', 'on'].includes(String(env.DEMO_DISABLED || '').toLowerCase()),
    ip: intEnv(env.DEMO_IP_DAILY, DEFAULT_IP_DAILY),
    global: intEnv(env.DEMO_GLOBAL_DAILY, DEFAULT_GLOBAL_DAILY),
    tool: TOOL_DAILY,
  };
}

export function utcDay(now = Date.now()) {
  return new Date(now).toISOString().slice(0, 10);
}

export function nextResetIso(now = Date.now()) {
  const d = new Date(now);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1)).toISOString();
}

function ipBucket(raw) {
  const ip = String(raw || 'unknown').trim().toLowerCase();
  if (ip.includes(':')) {
    // IPv6: one visitor can rotate inside their /64, so count the whole /64.
    const parts = ip.split(':');
    return parts.slice(0, 4).join(':');
  }
  return ip;
}

export async function visitorScope(ip, day) {
  return 'ip:' + (await sha256Hex('zaptoll-demo:' + day + ':' + ipBucket(ip))).slice(0, 24);
}

async function bump(db, day, scope, limit) {
  const res = await db.prepare(
    'INSERT INTO demo_usage (day, scope, count) VALUES (?, ?, 1) ON CONFLICT(day, scope) DO UPDATE SET count = count + 1 WHERE count < ?',
  ).bind(day, scope, limit).run();
  return (res?.meta?.changes ?? 0) > 0;
}

async function unbump(db, day, scope) {
  try {
    await db.prepare('UPDATE demo_usage SET count = count - 1 WHERE day = ? AND scope = ? AND count > 0').bind(day, scope).run();
  } catch { /* best effort */ }
}

async function readCount(db, day, scope) {
  const row = await db.prepare('SELECT count FROM demo_usage WHERE day = ? AND scope = ?').bind(day, scope).first();
  return row ? Number(row.count) : 0;
}

export async function demoStatus(db, ip, env, now = Date.now()) {
  const limits = demoLimits(env);
  const day = utcDay(now);
  let used = 0;
  let globalUsed = 0;
  if (db?.prepare) {
    try {
      used = await readCount(db, day, await visitorScope(ip, day));
      globalUsed = await readCount(db, day, 'all');
    } catch { /* table missing: treat as unused */ }
  }
  return {
    enabled: limits.enabled && Boolean(db?.prepare),
    tools: DEMO_TOOLS,
    limit_per_visitor: limits.ip,
    remaining: Math.max(0, limits.ip - used),
    demo_full_today: globalUsed >= limits.global,
    resets_at: nextResetIso(now),
  };
}

/** Reserve one demo try. Throws a 429 HttpError when any limit is hit. Returns a release() function. */
export async function claimDemoTry(db, ip, tool, env, now = Date.now()) {
  const limits = demoLimits(env);
  if (!limits.enabled || !db?.prepare) throw new HttpError(503, 'demo_unavailable', 'The live demo is switched off right now. Get a free key to try ZapToll: it comes with $5 of credits.', { refund: false });
  const day = utcDay(now);
  const mine = await visitorScope(ip, day);
  const taken = [];
  const fail = async (status, code, message) => {
    for (const scope of taken) await unbump(db, day, scope);
    throw new HttpError(status, code, message, { refund: false, resets_at: nextResetIso(now) });
  };
  if (!(await bump(db, day, mine, limits.ip))) {
    return fail(429, 'demo_limit_reached', 'You have used today\'s ' + limits.ip + ' free demo tries. Get a free key for $5 of credits, no card, and keep going.');
  }
  taken.push(mine);
  const toolScope = 'tool:' + tool;
  if (!(await bump(db, day, toolScope, limits.tool[tool] ?? 0))) {
    return fail(429, 'demo_tool_full', 'The free demo for this tool is full for today. Get a free key to run it now, or try another demo tool.');
  }
  taken.push(toolScope);
  if (!(await bump(db, day, 'all', limits.global))) {
    return fail(429, 'demo_full', 'The free demo is full for today and resets at midnight UTC. Get a free key to keep going: $5 of credits, no card.');
  }
  taken.push('all');
  if (Math.random() < 0.02) {
    try { await db.prepare('DELETE FROM demo_usage WHERE day < ?').bind(utcDay(now - 3 * 86400000)).run(); } catch { /* ignore */ }
  }
  let released = false;
  return async () => {
    if (released) return;
    released = true;
    for (const scope of taken) await unbump(db, day, scope);
  };
}

export function parseDemoRequest(body) {
  const tool = String(body?.tool || '');
  if (!DEMO_TOOLS.includes(tool)) {
    throw new HttpError(400, 'invalid_tool', 'The demo supports: ' + DEMO_TOOLS.join(', ') + '.');
  }
  const args = body?.arguments && typeof body.arguments === 'object' ? body.arguments : {};
  if (tool === 'stock_quote') return { tool, args: { tickers: parseTickers(args.tickers) } };
  if (tool === 'web_search') return { tool, args: { search: parseSearchArgs({ query: args.query, count: 3 }) } };
  if (tool === 'property_lookup') return { tool, args: { query: parsePropertyArgs({ address: args.address }) } };
  const assets = String(args.assets || 'BTC,ETH,SOL').split(',').map((part) => part.trim().toUpperCase()).filter(Boolean);
  if (!assets.length || assets.length > 4 || assets.some((asset) => !/^[A-Z0-9]{2,10}$/.test(asset))) {
    throw new HttpError(400, 'invalid_query', 'Give 1 to 4 crypto symbols, for example BTC,ETH,SOL.');
  }
  return { tool, args: { assets } };
}

export async function runDemoTool({ tool, args }, { fetchImpl, config, runMarket }) {
  if (tool === 'stock_quote') return stockQuotes(args.tickers, fetchImpl, config);
  if (tool === 'web_search') return webSearch(args.search, fetchImpl, config);
  if (tool === 'property_lookup') return propertyLookup(args.query, fetchImpl, config);
  return runMarket(args.assets);
}
