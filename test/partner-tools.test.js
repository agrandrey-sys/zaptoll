import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import test from 'node:test';
import { handleRequest } from '../src/worker.js';
import { createMemoryD1 } from '../support/d1-mock.js';
import { issueKey, startApp } from '../support/helpers.js';
import { PRICES } from '../src/prices.js';
import { UPSTREAM_TIMEOUT_MS, decodeImageBase64, MAX_IMAGE_BYTES } from '../src/partner-tools.js';

const SECRET = 'unit-test-partner-secret';
const IMAGE = Buffer.from('0123456789abcdef0123456789abcdef').toString('base64');

/**
 * Port of Fieldpanel src/payments.ts verifyPayment (ZapToll branch only).
 * Receipt header is plain JSON. Signature is t=,v1= over the raw body hash.
 */
function fieldpanelVerify({ rawBody, receiptHeader, signature, secret, nowMs, expectedTool, expectedCredits }) {
  let receipt;
  try {
    receipt = JSON.parse(receiptHeader);
  } catch {
    return 400;
  }
  if (!receipt || typeof receipt.receipt_id !== 'string' || typeof receipt.tool !== 'string' || typeof receipt.credits !== 'number') return 400;
  if (receipt.tool !== expectedTool || receipt.credits !== expectedCredits) return 402;
  if (receipt.mode === 'sandbox') return 200;
  const match = /^t=(\d+),v1=([0-9a-f]+)$/.exec(signature || '');
  if (!match) return 401;
  const timestamp = Number(match[1]);
  if (Math.abs(nowMs / 1000 - timestamp) > 300) return 401;
  const bodyHash = createHash('sha256').update(rawBody).digest('hex');
  const message = `${match[1]}.${receipt.receipt_id}.${receipt.credits}.${receipt.tool}.${bodyHash}`;
  const expected = createHmac('sha256', secret).update(message).digest('hex');
  if (expected !== match[2]) return 401;
  return 200;
}

function padBase64Url(value) {
  const b64 = value.replace(/-/g, '+').replace(/_/g, '/');
  return b64 + '='.repeat((4 - (b64.length % 4)) % 4);
}

/**
 * Port of Slipcheck src/pay.ts authorizeZaptoll on cursor/slipcheck-mvp-a149.
 * The receipt header is base64url canonical JSON. The signature is the hex HMAC
 * of that header value. A bad signature is 402 in that code, and mode other than
 * test is 403.
 */
function slipcheckVerify({ receiptHeader, signature, secret, nowMs }) {
  if (!receiptHeader || !signature) return 402;
  const expectedMac = createHmac('sha256', secret).update(receiptHeader).digest('hex');
  if (expectedMac !== String(signature).trim().toLowerCase()) return 402;
  let parsed;
  try {
    parsed = JSON.parse(Buffer.from(padBase64Url(receiptHeader), 'base64').toString('utf8'));
  } catch {
    return 402;
  }
  if (parsed.mode !== 'test') return 403;
  if (parsed.v !== 1 || parsed.endpoint !== 'receipt_check' || parsed.credits !== 30) return 402;
  if (typeof parsed.request_id !== 'string' || parsed.request_id.length < 8 || parsed.request_id.length > 80) return 402;
  if (typeof parsed.exp !== 'number' || parsed.exp * 1000 < nowMs || parsed.exp * 1000 > nowMs + 5 * 60 * 1000) return 402;
  const canonical = JSON.stringify({
    v: 1,
    endpoint: 'receipt_check',
    credits: 30,
    request_id: parsed.request_id,
    exp: parsed.exp,
    mode: 'test',
  });
  if (Buffer.from(padBase64Url(receiptHeader), 'base64').toString('utf8') !== canonical) return 402;
  return 200;
}

function panelBody(size = 120) {
  return {
    stimulus_type: 'headline_ab',
    audience: 'US adults who read market news',
    panel_size: size,
    variants: [
      { id: 'A', text: 'Get the report before the open' },
      { id: 'B', text: 'Morning report with five tickers' },
    ],
  };
}

test('Fieldpanel verifier accepts our signature, including the 5 minute limit', () => {
  assert.equal(PRICES.customerPanel120.credits, 5000);
  assert.equal(PRICES.customerPanel360.credits, 12000);
  assert.equal(PRICES.customerPanel960.credits, 25000);
  assert.equal(PRICES.slipcheck.credits, 30);
  assert.equal(PRICES.stockQuote.credits, 3);
  assert.ok(UPSTREAM_TIMEOUT_MS >= 15_000);

  const nowMs = 1_700_000_000_000;
  const raw = JSON.stringify(panelBody(120));
  const bodyHash = createHash('sha256').update(raw).digest('hex');
  const receipt = { receipt_id: 'rcpt_unit_test', credits: 5000, tool: 'customer_panel_test_120', mode: 'test' };
  const message = `1700000000.${receipt.receipt_id}.${receipt.credits}.${receipt.tool}.${bodyHash}`;
  const mac = createHmac('sha256', SECRET).update(message).digest('hex');
  const signature = `t=1700000000,v1=${mac}`;
  const receiptHeader = JSON.stringify(receipt);
  const args = { rawBody: raw, receiptHeader, signature, secret: SECRET, expectedTool: 'customer_panel_test_120', expectedCredits: 5000 };
  assert.equal(fieldpanelVerify({ ...args, nowMs }), 200);
  assert.equal(fieldpanelVerify({ ...args, nowMs: nowMs + 300_000 }), 200);
  assert.equal(fieldpanelVerify({ ...args, nowMs: nowMs + 301_000 }), 401);
  assert.equal(fieldpanelVerify({ ...args, nowMs, signature: `t=1700000000,v1=${'ab'.repeat(32)}` }), 401);
  const flipped = `${raw.slice(0, -1)} `;
  assert.equal(fieldpanelVerify({ ...args, nowMs, rawBody: flipped }), 401);
  const wrong = JSON.stringify({ ...receipt, credits: 50 });
  assert.equal(fieldpanelVerify({ ...args, nowMs, receiptHeader: wrong }), 402);
});

test('images over 8 MB are rejected before a partner call would be made', () => {
  assert.throws(() => decodeImageBase64(Buffer.alloc(MAX_IMAGE_BYTES + 1, 1).toString('base64')), (err) => err.status === 413);
  assert.equal(decodeImageBase64(IMAGE), IMAGE);
});

function partnerEnv(extra = {}) {
  return {
    ZAPTOLL_SANDBOX_TOPUP: '1',
    ZAPTOLL_RATE_LIMIT_PER_MIN: '5000',
    ZAPTOLL_KEY_CREATE_PER_HOUR: '5000',
    ZAPTOLL_STARTER_CREDITS: '5000',
    ZAPTOLL_PARTNER_MODE: 'test',
    ZAPTOLL_SHARED_SECRET: SECRET,
    FIELDPANEL_ORIGIN: 'https://fieldpanel.test',
    SLIPCHECK_URL: 'https://slipcheck.test',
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
    seen.push({ url, body: init.body, headers: init.headers });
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
    if (status === 0) throw new TypeError('network down');
    return new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } });
  };
  return { fetchImpl, seen };
}

async function issue(db, env) {
  const created = await call(db, '/v1/keys', { method: 'POST', body: { label: 'partner' }, env });
  assert.equal(created.status, 201);
  return { authorization: `Bearer ${created.json.api_key}`, key: created.json.api_key };
}

async function balance(db, authorization, env) {
  const wallet = await call(db, '/v1/wallet', { headers: { authorization }, env });
  assert.equal(wallet.status, 200);
  return wallet.json.balance_credits;
}

test('test mode is required, panel_size must match, and failures refund', async () => {
  const db = createMemoryD1();
  const key = await issue(db);
  assert.equal(await balance(db, key.authorization), 5000);

  const off = await call(db, '/v1/slipcheck', {
    method: 'POST',
    body: { image_base64: IMAGE },
    headers: { authorization: key.authorization },
    env: { ZAPTOLL_PARTNER_MODE: '' },
  });
  assert.equal(off.status, 403);
  assert.equal(await balance(db, key.authorization), 5000);

  const liveHost = await call(db, '/v1/fieldpanel/customer-panel-test-120', {
    method: 'POST',
    body: panelBody(120),
    headers: { authorization: key.authorization },
    host: 'https://api.zaptoll.com',
  });
  assert.equal(liveHost.status, 403);
  assert.equal(await balance(db, key.authorization), 5000);

  const mismatch = await call(db, '/v1/fieldpanel/customer-panel-test-120', {
    method: 'POST',
    body: panelBody(360),
    headers: { authorization: key.authorization },
  });
  assert.equal(mismatch.status, 400);
  assert.equal(mismatch.json.error.code, 'panel_size_mismatch');
  assert.equal(await balance(db, key.authorization), 5000);

  const tooBig = await call(db, '/v1/fieldpanel/customer-panel-test-360', {
    method: 'POST',
    body: panelBody(360),
    headers: { authorization: key.authorization },
  });
  assert.equal(tooBig.status, 402);
  assert.equal(tooBig.json.error.code, 'insufficient_credits');
  assert.equal(await balance(db, key.authorization), 5000);

  for (const status of [401, 402, 500]) {
    const mock = partnerFetch(status, { error: 'no' });
    const failed = await call(db, '/v1/slipcheck', {
      method: 'POST',
      body: { image_base64: IMAGE, kind: 'receipt' },
      headers: { authorization: key.authorization, 'idempotency-key': `idem-${status}` },
      fetchImpl: mock.fetchImpl,
    });
    assert.equal(failed.status, 502, `partner ${status}`);
    assert.equal(failed.json.error.credits_charged, 0);
    assert.equal(await balance(db, key.authorization), 5000);
    assert.equal(mock.seen.length, 1);
    assert.equal(mock.seen[0].headers.Authorization, undefined);
    assert.equal(mock.seen[0].headers['Idempotency-Key'], `idem-${status}`);
    assert.equal(JSON.stringify(mock.seen[0].headers).includes(key.key), false);
    const nowMs = Date.now();
    assert.equal(slipcheckVerify({
      receiptHeader: mock.seen[0].headers['X-Zaptoll-Receipt'],
      signature: mock.seen[0].headers['X-Zaptoll-Signature'],
      secret: SECRET,
      nowMs,
    }), 200);
    const sent = JSON.parse(mock.seen[0].body);
    assert.equal(sent.image_base64, IMAGE);
    assert.equal(sent.receipt_id, undefined);
  }

  const hung = partnerFetch(200, { ok: true }, { hang: true });
  const timed = await call(db, '/v1/slipcheck', {
    method: 'POST',
    body: { image_base64: IMAGE },
    headers: { authorization: key.authorization },
    fetchImpl: hung.fetchImpl,
  });
  assert.equal(timed.status, 504);
  assert.equal(await balance(db, key.authorization), 5000);

  const down = partnerFetch(0, {});
  const network = await call(db, '/v1/slipcheck', {
    method: 'POST',
    body: { image_base64: IMAGE },
    headers: { authorization: key.authorization },
    fetchImpl: down.fetchImpl,
  });
  assert.equal(network.status, 502);
  assert.equal(await balance(db, key.authorization), 5000);

  const ok = partnerFetch(200, { verdict: 'unconfirmed' });
  const paid = await call(db, '/v1/slipcheck', {
    method: 'POST',
    body: { image_base64: IMAGE },
    headers: { authorization: key.authorization },
    fetchImpl: ok.fetchImpl,
  });
  assert.equal(paid.status, 200);
  assert.equal(paid.json.credits_charged, 30);
  assert.equal(paid.json.balance_credits, 4970);
  assert.equal(paid.json.mode, 'test');
  assert.equal(ok.seen[0].url, 'https://slipcheck.test/v1/check');
  assert.equal(await balance(db, key.authorization), 4970);

  const panel = partnerFetch(200, { collected_by_fieldpanel_usd: 0, panel_size_drawn: 120 });
  const panelKey = await issue(db);
  const panelCall = await call(db, '/v1/fieldpanel/customer-panel-test-120', {
    method: 'POST',
    body: { stimulus_type: 'headline_ab', audience: 'US adults who read market news', variants: panelBody().variants },
    headers: { authorization: panelKey.authorization, 'idempotency-key': 'panel-120' },
    fetchImpl: panel.fetchImpl,
  });
  assert.equal(panelCall.status, 200);
  assert.equal(panelCall.json.credits_charged, 5000);
  assert.equal(panelCall.json.balance_credits, 0);
  assert.equal(panel.seen[0].url, 'https://fieldpanel.test/v1/tests');
  assert.equal(panel.seen[0].headers['Idempotency-Key'], 'panel-120');
  assert.equal(panel.seen[0].headers.Authorization, undefined);
  const sent = JSON.parse(panel.seen[0].body);
  assert.equal(sent.panel_size, 120);
  assert.equal(sent.stimulus_type, 'headline_ab');
  assert.equal(sent.receipt_id, undefined);
  const receipt = JSON.parse(panel.seen[0].headers['X-Zaptoll-Receipt']);
  assert.equal(receipt.mode, 'test');
  assert.equal(receipt.tool, 'customer_panel_test_120');
  assert.equal(receipt.credits, 5000);
  assert.equal(fieldpanelVerify({
    rawBody: panel.seen[0].body,
    receiptHeader: panel.seen[0].headers['X-Zaptoll-Receipt'],
    signature: panel.seen[0].headers['X-Zaptoll-Signature'],
    secret: SECRET,
    nowMs: Date.now(),
    expectedTool: 'customer_panel_test_120',
    expectedCredits: 5000,
  }), 200);

  const mcp = partnerFetch(200, { verdict: 'ok' });
  const mcpCall = await call(db, '/mcp', {
    method: 'POST',
    headers: { authorization: key.authorization },
    body: { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'slipcheck', arguments: { image_base64: IMAGE } } },
    fetchImpl: mcp.fetchImpl,
  });
  assert.equal(mcpCall.json.result.isError, false);
  assert.match(mcpCall.json.result.content[0].text, /"credits_charged": 30/);
  assert.equal(await balance(db, key.authorization), 4940);
});

test('the node server signs a Fieldpanel receipt and refunds a non-200', async () => {
  const seen = [];
  const ctx = await startApp({
    env: {
      ZAPTOLL_PARTNER_MODE: 'test',
      ZAPTOLL_SHARED_SECRET: SECRET,
      FIELDPANEL_ORIGIN: 'https://fieldpanel.test',
      SLIPCHECK_URL: 'https://slipcheck.test',
    },
    upstreamFetch: async (url, init) => {
      seen.push({ url: String(url), body: init.body, headers: init.headers });
      return new Response(JSON.stringify({ error: 'no' }), { status: 401 });
    },
  });
  try {
    const key = await issueKey(ctx.base);
    const response = await fetch(`${ctx.base}/v1/fieldpanel/customer-panel-test-120`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${key.api_key}`,
        'content-type': 'application/json',
        'idempotency-key': 'node-panel',
      },
      body: JSON.stringify(panelBody(120)),
    });
    const json = await response.json();
    assert.equal(response.status, 502);
    assert.equal(json.error.credits_charged, 0);
    const wallet = await (await fetch(`${ctx.base}/v1/wallet`, { headers: { authorization: `Bearer ${key.api_key}` } })).json();
    assert.equal(wallet.balance_credits, 5000);
    assert.equal(seen[0].url, 'https://fieldpanel.test/v1/tests');
    assert.equal(seen[0].headers['Idempotency-Key'], 'node-panel');
    assert.equal(seen[0].headers.authorization, undefined);
    assert.equal(fieldpanelVerify({
      rawBody: seen[0].body,
      receiptHeader: seen[0].headers['X-Zaptoll-Receipt'],
      signature: seen[0].headers['X-Zaptoll-Signature'],
      secret: SECRET,
      nowMs: Date.now(),
      expectedTool: 'customer_panel_test_120',
      expectedCredits: 5000,
    }), 200);
  } finally {
    await ctx.close();
  }
});
