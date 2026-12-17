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

function receiptModeAccepted(workerMode, receiptMode) {
  if (workerMode === 'sandbox') return receiptMode === 'sandbox' || receiptMode === 'test';
  return receiptMode === 'live';
}

/**
 * Port of Fieldpanel src/payments.ts at commit bbdc898.
 * MODE=sandbox accepts receipt mode sandbox (unsigned) or test (signed).
 * MODE=live accepts only a signed mode live receipt.
 */
function fieldpanelVerify({ rawBody, receiptHeader, signature, secret, nowMs, expectedTool, expectedCredits, workerMode = 'sandbox' }) {
  let receipt;
  try {
    receipt = JSON.parse(receiptHeader);
  } catch {
    return 400;
  }
  if (!receipt || typeof receipt.receipt_id !== 'string' || typeof receipt.tool !== 'string' || typeof receipt.credits !== 'number') return 400;
  if (!receiptModeAccepted(workerMode, receipt.mode)) return 403;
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

/**
 * Port of Slipcheck src/pay.ts authorizeFieldpanel at commit d549c17.
 * Plain JSON receipt. Signature is t=,v1= HMAC over the raw body hash.
 * mode other than test is 403. A bad or stale signature is 401.
 * tool other than slipcheck, or credits other than 30, is 402.
 */
function slipcheckVerify({ rawBody, receiptHeader, signature, secret, nowMs }) {
  let parsed;
  try {
    parsed = JSON.parse(receiptHeader);
  } catch {
    return 401;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return 401;
  if (parsed.mode !== 'test') return 403;
  const signed = /^t=(\d+),v1=([0-9a-f]{64})(?:,v2=([0-9a-f]{64}))?$/.exec(String(signature || '').trim());
  const receiptId = typeof parsed.receipt_id === 'string' ? parsed.receipt_id : '';
  const tool = typeof parsed.tool === 'string' ? parsed.tool : '';
  const credits = typeof parsed.credits === 'number' ? parsed.credits : Number.NaN;
  if (!signed || !receiptId || !tool || !Number.isFinite(credits)) return 401;
  const t = Number(signed[1]);
  const bodyHash = createHash('sha256').update(rawBody).digest('hex');
  const expected = createHmac('sha256', secret).update(`${t}.${receiptId}.${credits}.${tool}.${bodyHash}`).digest('hex');
  if (expected !== signed[2]) return 401;
  if (parsed.customer !== undefined) {
    if (typeof parsed.customer !== 'string' || !/^[0-9a-f]{32}$/.test(parsed.customer) || !signed[3]) return 401;
    const v2 = createHmac('sha256', secret).update(`${t}.${receiptId}.${credits}.${tool}.${parsed.mode}.${parsed.customer}.${bodyHash}`).digest('hex');
    if (v2 !== signed[3]) return 401;
  }
  const ageMs = nowMs - t * 1000;
  if (ageMs > 5 * 60 * 1000 || t * 1000 - nowMs > 5 * 60 * 1000) return 401;
  if (tool !== 'slipcheck' || credits !== 30) return 402;
  if (receiptId.length > 200) return 402;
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
  assert.equal(fieldpanelVerify({ ...args, nowMs, workerMode: 'live' }), 403);
  const liveReceipt = { ...receipt, mode: 'live' };
  const liveMac = createHmac('sha256', SECRET).update(`1700000000.${liveReceipt.receipt_id}.${liveReceipt.credits}.${liveReceipt.tool}.${bodyHash}`).digest('hex');
  const liveArgs = { ...args, nowMs, receiptHeader: JSON.stringify(liveReceipt), signature: `t=1700000000,v1=${liveMac}` };
  assert.equal(fieldpanelVerify({ ...liveArgs, workerMode: 'sandbox' }), 403);
  assert.equal(fieldpanelVerify({ ...liveArgs, workerMode: 'live' }), 200);

  const slipRaw = JSON.stringify({ image_base64: IMAGE, kind: 'receipt' });
  const slipHash = createHash('sha256').update(slipRaw).digest('hex');
  const slipReceipt = { receipt_id: 'rcpt_slip_unit', credits: 30, tool: 'slipcheck', mode: 'test' };
  const slipMac = createHmac('sha256', SECRET).update(`1700000000.${slipReceipt.receipt_id}.30.slipcheck.${slipHash}`).digest('hex');
  const slipArgs = {
    rawBody: slipRaw,
    receiptHeader: JSON.stringify(slipReceipt),
    signature: `t=1700000000,v1=${slipMac}`,
    secret: SECRET,
    nowMs,
  };
  assert.equal(slipcheckVerify(slipArgs), 200);
  assert.equal(slipcheckVerify({ ...slipArgs, nowMs: nowMs + 301_000 }), 401);
  assert.equal(slipcheckVerify({ ...slipArgs, rawBody: `${slipRaw} ` }), 401);
  const priced = { ...slipReceipt, credits: 50 };
  const pricedMac = createHmac('sha256', SECRET).update(`1700000000.${priced.receipt_id}.50.slipcheck.${slipHash}`).digest('hex');
  assert.equal(slipcheckVerify({ ...slipArgs, receiptHeader: JSON.stringify(priced), signature: `t=1700000000,v1=${pricedMac}` }), 402);
  assert.equal(slipcheckVerify({ ...slipArgs, receiptHeader: JSON.stringify({ ...slipReceipt, mode: 'live' }) }), 403);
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

async function call(db, pathname, { method = 'GET', body, headers = {}, env = {}, fetchImpl, host = 'https://preview.zaptoll.test', release } = {}) {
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
    ...(release ? { partnerLiveRelease: release } : {}),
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

  for (const status of [400, 401, 402, 500]) {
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
      rawBody: mock.seen[0].body,
      receiptHeader: mock.seen[0].headers['X-Zaptoll-Receipt'],
      signature: mock.seen[0].headers['X-Zaptoll-Signature'],
      secret: SECRET,
      nowMs,
    }), 200);
    const slipReceipt = JSON.parse(mock.seen[0].headers['X-Zaptoll-Receipt']);
    assert.equal(slipReceipt.tool, 'slipcheck');
    assert.equal(slipReceipt.credits, 30);
    assert.equal(slipReceipt.mode, 'test');
    // Slipcheck gets a signed per-customer reference (v2 covers mode and customer).
    assert.match(mock.seen[0].headers['X-Zaptoll-Signature'], /^t=\d+,v1=[0-9a-f]{64},v2=[0-9a-f]{64}$/);
    assert.match(slipReceipt.customer, /^[0-9a-f]{32}$/);
    assert.equal(JSON.stringify(mock.seen[0].headers).includes(key.key), false);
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
  assert.equal(panel.seen[0].headers['Idempotency-Key'], undefined);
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
  assert.match(mcpCall.json.result.content[0].text, /"credits_charged": ?30/);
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
    assert.equal(seen[0].headers['Idempotency-Key'], undefined);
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

test('with an approved release in code, live mode signs mode live on production hosts and disables a bad config', async () => {
  const db = createMemoryD1();
  const RELEASE = Object.freeze({ approved: true, termsVersion: 'partner-terms-test-1' });
  const liveEnv = { ZAPTOLL_PARTNER_MODE: 'live', ZAPTOLL_PARTNER_TERMS_VERSION: 'partner-terms-test-1' };
  const liveCall = (d, p, o = {}) => call(d, p, { ...o, release: RELEASE });

  const testHost = await liveCall(db, '/v1/fieldpanel/customer-panel-test-120', {
    method: 'POST',
    body: panelBody(120),
    headers: { authorization: (await issue(db, liveEnv)).authorization },
    host: 'https://api.zaptoll.com',
    env: { ZAPTOLL_PARTNER_MODE: 'test' },
  });
  assert.equal(testHost.status, 403);
  assert.equal(testHost.json.error.code, 'partner_test_only');

  for (const host of ['https://zaptoll.com', 'https://api.zaptoll.com', 'https://preview.zaptoll.test']) {
    const key = await issue(db, liveEnv);
    const mock = partnerFetch(200, { collected_by_fieldpanel_usd: 0, panel_size_drawn: 120 });
    const paid = await liveCall(db, '/v1/fieldpanel/customer-panel-test-120', {
      method: 'POST',
      body: panelBody(120),
      headers: { authorization: key.authorization, 'idempotency-key': 'live-panel' },
      env: liveEnv,
      host,
      fetchImpl: mock.fetchImpl,
    });
    assert.equal(paid.status, 200, host);
    assert.equal(paid.json.mode, 'live');
    assert.equal(paid.json.credits_charged, 5000);
    assert.equal(await balance(db, key.authorization, liveEnv), 0);
    const receipt = JSON.parse(mock.seen[0].headers['X-Zaptoll-Receipt']);
    assert.equal(receipt.mode, 'live');
    assert.equal(receipt.tool, 'customer_panel_test_120');
    assert.equal(receipt.credits, 5000);
    assert.equal(mock.seen[0].headers.Authorization, undefined);
    assert.equal(mock.seen[0].headers['Idempotency-Key'], undefined);
    assert.equal(mock.seen[0].url, 'https://fieldpanel.test/v1/tests');
    assert.equal(fieldpanelVerify({
      rawBody: mock.seen[0].body,
      receiptHeader: mock.seen[0].headers['X-Zaptoll-Receipt'],
      signature: mock.seen[0].headers['X-Zaptoll-Signature'],
      secret: SECRET,
      nowMs: Date.now(),
      expectedTool: 'customer_panel_test_120',
      expectedCredits: 5000,
      workerMode: 'live',
    }), 200);
    assert.equal(fieldpanelVerify({
      rawBody: mock.seen[0].body,
      receiptHeader: mock.seen[0].headers['X-Zaptoll-Receipt'],
      signature: mock.seen[0].headers['X-Zaptoll-Signature'],
      secret: SECRET,
      nowMs: Date.now(),
      expectedTool: 'customer_panel_test_120',
      expectedCredits: 5000,
      workerMode: 'sandbox',
    }), 403);
  }

  const refundKey = await issue(db, liveEnv);
  const rejected = partnerFetch(401, { error: 'stale' });
  const refunded = await liveCall(db, '/v1/fieldpanel/customer-panel-test-120', {
    method: 'POST',
    body: panelBody(120),
    headers: { authorization: refundKey.authorization },
    env: liveEnv,
    host: 'https://zaptoll.com',
    fetchImpl: rejected.fetchImpl,
  });
  assert.equal(refunded.status, 502);
  assert.equal(refunded.json.error.credits_charged, 0);
  assert.equal(await balance(db, refundKey.authorization, liveEnv), 5000);

  const slipKey = await issue(db, liveEnv);
  const slipBlocked = partnerFetch(200, { verdict: 'should-not-run' });
  const slipOff = await liveCall(db, '/v1/slipcheck', {
    method: 'POST',
    body: { image_base64: IMAGE },
    headers: { authorization: slipKey.authorization },
    env: liveEnv,
    host: 'https://api.zaptoll.com',
    fetchImpl: slipBlocked.fetchImpl,
  });
  assert.equal(slipOff.status, 403);
  assert.equal(slipOff.json.error.code, 'slipcheck_not_live');
  assert.equal(slipBlocked.seen.length, 0);
  assert.equal(await balance(db, slipKey.authorization, liveEnv), 5000);

  const slipLive = partnerFetch(403, { error: 'live' });
  const slipOn = await liveCall(db, '/v1/slipcheck', {
    method: 'POST',
    body: { image_base64: IMAGE },
    headers: { authorization: slipKey.authorization },
    env: { ...liveEnv, SLIPCHECK_LIVE: 'true' },
    host: 'https://api.zaptoll.com',
    fetchImpl: slipLive.fetchImpl,
  });
  assert.equal(slipOn.status, 502);
  assert.equal(slipOn.json.error.credits_charged, 0);
  assert.equal(await balance(db, slipKey.authorization, liveEnv), 5000);
  const slipReceipt = JSON.parse(slipLive.seen[0].headers['X-Zaptoll-Receipt']);
  assert.equal(slipReceipt.mode, 'live');
  assert.equal(slipcheckVerify({
    rawBody: slipLive.seen[0].body,
    receiptHeader: slipLive.seen[0].headers['X-Zaptoll-Receipt'],
    signature: slipLive.seen[0].headers['X-Zaptoll-Signature'],
    secret: SECRET,
    nowMs: Date.now(),
  }), 403);

  const brokenKey = await issue(db, liveEnv);
  const brokenEnv = { ...liveEnv, ZAPTOLL_SHARED_SECRET: '', FIELDPANEL_ORIGIN: '' };
  const missing = await liveCall(db, '/v1/fieldpanel/customer-panel-test-120', {
    method: 'POST',
    body: panelBody(120),
    headers: { authorization: brokenKey.authorization },
    env: brokenEnv,
    host: 'https://zaptoll.com',
    fetchImpl: partnerFetch(200, {}).fetchImpl,
  });
  assert.equal(missing.status, 403);
  assert.equal(missing.json.error.code, 'partner_not_configured');
  assert.equal(await balance(db, brokenKey.authorization, brokenEnv), 5000);

  const badOrigin = await liveCall(db, '/v1/fieldpanel/customer-panel-test-120', {
    method: 'POST',
    body: panelBody(120),
    headers: { authorization: brokenKey.authorization },
    env: { ...liveEnv, FIELDPANEL_ORIGIN: 'http://fieldpanel.example' },
    host: 'https://api.zaptoll.com',
  });
  assert.equal(badOrigin.status, 403);
  assert.equal(badOrigin.json.error.code, 'partner_not_configured');
  assert.equal(await balance(db, brokenKey.authorization, brokenEnv), 5000);

  const wallet = await liveCall(db, '/v1/wallet', {
    headers: { authorization: brokenKey.authorization },
    env: brokenEnv,
    host: 'https://zaptoll.com',
  });
  assert.equal(wallet.status, 200);
  assert.equal(wallet.json.balance_credits, 5000);

  const pricing = await liveCall(db, '/v1/pricing', { env: brokenEnv, host: 'https://zaptoll.com' });
  assert.equal(pricing.status, 200);
  const usage = await liveCall(db, '/v1/usage', {
    headers: { authorization: brokenKey.authorization },
    env: brokenEnv,
    host: 'https://api.zaptoll.com',
  });
  assert.equal(usage.status, 200);

  const testMissing = await liveCall(db, '/v1/slipcheck', {
    method: 'POST',
    body: { image_base64: IMAGE },
    headers: { authorization: brokenKey.authorization },
    env: { ZAPTOLL_PARTNER_MODE: 'test', ZAPTOLL_SHARED_SECRET: '' },
    host: 'https://preview.zaptoll.test',
  });
  assert.equal(testMissing.status, 501);
  assert.equal(testMissing.json.error.code, 'partner_not_configured');
});
