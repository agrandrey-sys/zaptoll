import assert from 'node:assert/strict';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import test from 'node:test';
import { handleRequest } from '../src/worker.js';
import { createMemoryD1 } from '../support/d1-mock.js';
import { issueKey, startApp } from '../support/helpers.js';
import { PRICES } from '../src/prices.js';
import { signPartnerReceipt, verifyPartnerReceipt } from '../src/partner-tools.js';

const SECRET = 'unit-test-partner-secret';
const PRICE_TABLE = {
  customer_panel_test_120: 5000,
  customer_panel_test_360: 12000,
  customer_panel_test_960: 25000,
  slipcheck: 30,
};

/**
 * Independent verifier. Uses node:crypto, not the Web Crypto helper in src/partner-tools.js.
 * This is the Fieldpanel / Slipcheck contract from the task: HMAC-SHA256 over
 * `${t}.${receipt_id}.${credits}.${tool}.${sha256 hex of the raw body}`, header
 * `t=<unix seconds>,v1=<hex>`, reject when older than 300 seconds, 402 on a
 * tool/credit mismatch, 401 on a bad signature or a mode other than test.
 * The sibling repos (cursor/fieldpanel-mvp-78b3, cursor/slipcheck-mvp-a149) were
 * not readable from this checkout, so this function is the cross-check.
 */
function independentVerify(rawBody, header, secret, nowSec) {
  let timestamp = '';
  let signature = '';
  for (const piece of String(header || '').split(',')) {
    const idx = piece.indexOf('=');
    if (idx === -1) continue;
    const key = piece.slice(0, idx).trim();
    const value = piece.slice(idx + 1).trim();
    if (key === 't') timestamp = value;
    if (key === 'v1') signature = value.toLowerCase();
  }
  const stamp = Number(timestamp);
  if (!secret || !timestamp || !signature || !Number.isFinite(stamp)) return 401;
  if (Math.abs(nowSec - stamp) > 300) return 401;
  let body;
  try {
    body = JSON.parse(rawBody);
  } catch {
    return 401;
  }
  if (!body || body.mode !== 'test' || !Number.isInteger(body.credits)) return 401;
  if (typeof body.receipt_id !== 'string' || typeof body.tool !== 'string') return 401;
  const bodyHash = createHash('sha256').update(rawBody).digest('hex');
  const payload = `${stamp}.${body.receipt_id}.${body.credits}.${body.tool}.${bodyHash}`;
  const expected = createHmac('sha256', secret).update(payload).digest('hex');
  const left = Buffer.from(expected);
  const right = Buffer.from(signature);
  if (left.length !== right.length || !timingSafeEqual(left, right)) return 401;
  if (PRICE_TABLE[body.tool] !== body.credits) return 402;
  return 200;
}

test('signature matches an independent verifier, including the 5 minute limit', async () => {
  assert.equal(PRICES.customerPanel120.credits, 5000);
  assert.equal(PRICES.customerPanel360.credits, 12000);
  assert.equal(PRICES.customerPanel960.credits, 25000);
  assert.equal(PRICES.slipcheck.credits, 30);
  assert.equal(PRICES.stockQuote.credits, 3);

  const nowSec = 1_700_000_000;
  const receipt = {
    receipt_id: 'rcpt_unit',
    tool: 'slipcheck',
    credits: 30,
    mode: 'test',
    input: { text: 'Cafe North\nTotal 4.50' },
  };
  const raw = JSON.stringify(receipt);
  const bodyHash = createHash('sha256').update(raw).digest('hex');
  const header = await signPartnerReceipt({ timestampSec: nowSec, receipt, bodyHash, secret: SECRET });
  assert.match(header, /^t=1700000000,v1=[0-9a-f]{64}$/);
  assert.equal(independentVerify(raw, header, SECRET, nowSec), 200);
  assert.equal(await verifyPartnerReceipt(raw, header, SECRET, { nowSec, prices: PRICE_TABLE }), 200);
  assert.equal(independentVerify(raw, header, SECRET, nowSec + 300), 200);
  assert.equal(await verifyPartnerReceipt(raw, header, SECRET, { nowSec: nowSec + 300, prices: PRICE_TABLE }), 200);
  assert.equal(independentVerify(raw, header, SECRET, nowSec + 301), 401);
  assert.equal(await verifyPartnerReceipt(raw, header, SECRET, { nowSec: nowSec + 301, prices: PRICE_TABLE }), 401);
  assert.equal(independentVerify(raw, header, 'other-secret', nowSec), 401);
  const flipped = raw.slice(0, -1) + (raw.endsWith('}') ? ' ' : '}');
  assert.equal(independentVerify(flipped, header, SECRET, nowSec), 401);

  const mismatch = JSON.stringify({ ...receipt, credits: 50 });
  const mismatchHash = createHash('sha256').update(mismatch).digest('hex');
  const mismatchHeader = await signPartnerReceipt({
    timestampSec: nowSec,
    receipt: { ...receipt, credits: 50 },
    bodyHash: mismatchHash,
    secret: SECRET,
  });
  assert.equal(independentVerify(mismatch, mismatchHeader, SECRET, nowSec), 402);
  assert.equal(await verifyPartnerReceipt(mismatch, mismatchHeader, SECRET, { nowSec, prices: PRICE_TABLE }), 402);

  const live = JSON.stringify({ ...receipt, mode: 'live' });
  const liveHash = createHash('sha256').update(live).digest('hex');
  const liveHeader = await signPartnerReceipt({
    timestampSec: nowSec,
    receipt: { ...receipt, mode: 'live' },
    bodyHash: liveHash,
    secret: SECRET,
  });
  assert.equal(independentVerify(live, liveHeader, SECRET, nowSec), 401);
});

function partnerEnv(extra = {}) {
  return {
    ZAPTOLL_SANDBOX_TOPUP: '1',
    ZAPTOLL_RATE_LIMIT_PER_MIN: '5000',
    ZAPTOLL_KEY_CREATE_PER_HOUR: '5000',
    ZAPTOLL_STARTER_CREDITS: '5000',
    ZAPTOLL_PARTNER_MODE: 'test',
    ZAPTOLL_SHARED_SECRET: SECRET,
    FIELDPANEL_RECEIPT_URL: 'https://fieldpanel.test/v1/receipts',
    SLIPCHECK_RECEIPT_URL: 'https://slipcheck.test/v1/checks',
    PARTNER_TIMEOUT_MS: '80',
    ...extra,
  };
}

async function call(db, pathname, { method = 'GET', body, headers = {}, env = {}, fetchImpl, host = 'https://preview.zaptoll.test' } = {}) {
  const request = new Request(`${host}${pathname}`, {
    method,
    headers: {
      'cf-connecting-ip': '203.0.113.40',
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...headers,
    },
    body: body == null ? undefined : JSON.stringify(body),
  });
  const response = await handleRequest(request, { DB: db, ...partnerEnv(env) }, {
    fetchImpl: fetchImpl || (async () => new Response('unexpected', { status: 599 })),
  });
  const text = await response.text();
  let json = null;
  try { json = JSON.parse(text); } catch { json = null; }
  return { status: response.status, json, text };
}

function partnerFetch(status, payload, { hang = false } = {}) {
  const seen = [];
  const fetchImpl = async (url, init) => {
    seen.push({ url, body: init.body, signature: init.headers['X-Zaptoll-Signature'] });
    if (hang) {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, 5000);
        init.signal?.addEventListener('abort', () => {
          clearTimeout(timer);
          const err = new Error('aborted');
          err.name = 'AbortError';
          reject(err);
        });
      });
    }
    if (status === 0) {
      const err = new TypeError('network down');
      throw err;
    }
    return new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } });
  };
  return { fetchImpl, seen };
}

async function issue(db, env) {
  const created = await call(db, '/v1/keys', { method: 'POST', body: { label: 'partner' }, env });
  assert.equal(created.status, 201);
  return { authorization: `Bearer ${created.json.api_key}`, balance: created.json.balance_credits };
}

async function balance(db, authorization, env) {
  const wallet = await call(db, '/v1/wallet', { headers: { authorization }, env });
  assert.equal(wallet.status, 200);
  return wallet.json.balance_credits;
}

test('test mode is required, production hosts stay off, and failures refund', async () => {
  const db = createMemoryD1();
  const key = await issue(db);
  assert.equal(key.balance, 5000);

  const off = await call(db, '/v1/slipcheck', {
    method: 'POST',
    body: { text: 'Cafe North\nTotal 4.50' },
    headers: { authorization: key.authorization },
    env: { ZAPTOLL_PARTNER_MODE: '' },
  });
  assert.equal(off.status, 403);
  assert.equal(off.json.error.code, 'partner_test_only');
  assert.equal(await balance(db, key.authorization), 5000);

  const liveHost = await call(db, '/v1/slipcheck', {
    method: 'POST',
    body: { text: 'Cafe North\nTotal 4.50' },
    headers: { authorization: key.authorization },
    host: 'https://api.zaptoll.com',
  });
  assert.equal(liveHost.status, 403);
  assert.equal(await balance(db, key.authorization), 5000);

  const noSecret = await call(db, '/v1/slipcheck', {
    method: 'POST',
    body: { text: 'Cafe North\nTotal 4.50' },
    headers: { authorization: key.authorization },
    env: { ZAPTOLL_SHARED_SECRET: '' },
  });
  assert.equal(noSecret.status, 501);
  assert.equal(await balance(db, key.authorization), 5000);

  const tooBig = await call(db, '/v1/fieldpanel/customer-panel-test-360', {
    method: 'POST',
    body: { stimulus: 'A headline' },
    headers: { authorization: key.authorization },
  });
  assert.equal(tooBig.status, 402);
  assert.equal(tooBig.json.error.code, 'insufficient_credits');
  assert.equal(await balance(db, key.authorization), 5000);

  for (const status of [401, 402, 500]) {
    const mock = partnerFetch(status, { error: 'no' });
    const failed = await call(db, '/v1/slipcheck', {
      method: 'POST',
      body: { text: 'Cafe North\nTotal 4.50' },
      headers: { authorization: key.authorization },
      fetchImpl: mock.fetchImpl,
    });
    assert.equal(failed.status, 502, `partner ${status}`);
    assert.equal(failed.json.error.credits_charged, 0);
    assert.equal(await balance(db, key.authorization), 5000);
    assert.equal(mock.seen.length, 1);
    const sent = JSON.parse(mock.seen[0].body);
    assert.equal(sent.mode, 'test');
    assert.equal(sent.tool, 'slipcheck');
    assert.equal(sent.credits, 30);
    assert.equal(independentVerify(mock.seen[0].body, mock.seen[0].signature, SECRET, Math.floor(Date.now() / 1000)), 200);
  }

  const hung = partnerFetch(200, { ok: true }, { hang: true });
  const timed = await call(db, '/v1/slipcheck', {
    method: 'POST',
    body: { text: 'Cafe North\nTotal 4.50' },
    headers: { authorization: key.authorization },
    fetchImpl: hung.fetchImpl,
  });
  assert.equal(timed.status, 504);
  assert.equal(timed.json.error.credits_charged, 0);
  assert.equal(await balance(db, key.authorization), 5000);

  const down = partnerFetch(0, {});
  const network = await call(db, '/v1/slipcheck', {
    method: 'POST',
    body: { text: 'Cafe North\nTotal 4.50' },
    headers: { authorization: key.authorization },
    fetchImpl: down.fetchImpl,
  });
  assert.equal(network.status, 502);
  assert.equal(await balance(db, key.authorization), 5000);

  const ok = partnerFetch(200, { verdict: 'looks_consistent', collected_by_slipcheck_usd: 0 });
  const paid = await call(db, '/v1/slipcheck', {
    method: 'POST',
    body: { text: 'Cafe North\nTotal 4.50' },
    headers: { authorization: key.authorization },
    fetchImpl: ok.fetchImpl,
  });
  assert.equal(paid.status, 200);
  assert.equal(paid.json.credits_charged, 30);
  assert.equal(paid.json.balance_credits, 4970);
  assert.equal(paid.json.mode, 'test');
  assert.equal(paid.json.result.verdict, 'looks_consistent');
  assert.equal(ok.seen[0].url, 'https://slipcheck.test/v1/checks');
  assert.equal(independentVerify(ok.seen[0].body, ok.seen[0].signature, SECRET, Math.floor(Date.now() / 1000)), 200);
  assert.equal(await balance(db, key.authorization), 4970);
  assert.equal(JSON.stringify(ok.seen[0]).includes(SECRET), false);

  const panelKey = await issue(db);
  const panel = partnerFetch(200, { collected_by_fieldpanel_usd: 0, personas: 120 });
  const panelCall = await call(db, '/v1/fieldpanel/customer-panel-test-120', {
    method: 'POST',
    body: { stimulus: 'Longer headline: Get the report before the market opens' },
    headers: { authorization: panelKey.authorization },
    fetchImpl: panel.fetchImpl,
  });
  assert.equal(panelCall.status, 200);
  assert.equal(panelCall.json.credits_charged, 5000);
  assert.equal(panelCall.json.balance_credits, 0);
  assert.equal(panelCall.json.result.collected_by_fieldpanel_usd, 0);
  const sent = JSON.parse(panel.seen[0].body);
  assert.equal(sent.tool, 'customer_panel_test_120');
  assert.equal(sent.credits, 5000);
  assert.equal(sent.mode, 'test');
  assert.equal(sent.input.stimulus.startsWith('Longer headline'), true);
  assert.equal(panel.seen[0].url, 'https://fieldpanel.test/v1/receipts');
  assert.equal(independentVerify(panel.seen[0].body, panel.seen[0].signature, SECRET, Math.floor(Date.now() / 1000)), 200);

  const mcp = partnerFetch(200, { verdict: 'ok' });
  const mcpCall = await call(db, '/mcp', {
    method: 'POST',
    headers: { authorization: key.authorization },
    body: { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'slipcheck', arguments: { text: 'Cafe North\nTotal 4.50' } } },
    fetchImpl: mcp.fetchImpl,
  });
  assert.equal(mcpCall.status, 200);
  assert.equal(mcpCall.json.result.isError, false);
  assert.match(mcpCall.json.result.content[0].text, /"credits_charged": 30/);
  assert.equal(await balance(db, key.authorization), 4940);
});

test('the node server signs the same receipt and refunds a non-200', async () => {
  const seen = [];
  const ctx = await startApp({
    env: {
      ZAPTOLL_PARTNER_MODE: 'test',
      ZAPTOLL_SHARED_SECRET: SECRET,
      FIELDPANEL_RECEIPT_URL: 'https://fieldpanel.test/v1/receipts',
      SLIPCHECK_RECEIPT_URL: 'https://slipcheck.test/v1/checks',
    },
    upstreamFetch: async (url, init) => {
      seen.push({ url: String(url), body: init.body, signature: init.headers['X-Zaptoll-Signature'] });
      return new Response(JSON.stringify({ error: 'no' }), { status: 401 });
    },
  });
  try {
    const key = await issueKey(ctx.base);
    const response = await fetch(`${ctx.base}/v1/slipcheck`, {
      method: 'POST',
      headers: { authorization: `Bearer ${key.api_key}`, 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'Cafe North\nTotal 4.50' }),
    });
    const json = await response.json();
    assert.equal(response.status, 502);
    assert.equal(json.error.credits_charged, 0);
    const wallet = await (await fetch(`${ctx.base}/v1/wallet`, { headers: { authorization: `Bearer ${key.api_key}` } })).json();
    assert.equal(wallet.balance_credits, 5000);
    assert.equal(seen.length, 1);
    assert.equal(independentVerify(seen[0].body, seen[0].signature, SECRET, Math.floor(Date.now() / 1000)), 200);
  } finally {
    await ctx.close();
  }
});
