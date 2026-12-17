import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { handleRequest } from '../src/worker.js';
import { TERMS_URL, TERMS_VERSION } from '../src/terms.js';
import { createMemoryD1 } from '../support/d1-mock.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

function env(db, extra = {}) {
  return {
    DB: db,
    ZAPTOLL_SANDBOX_TOPUP: '1',
    ZAPTOLL_RATE_LIMIT_PER_MIN: '5000',
    ZAPTOLL_KEY_CREATE_PER_HOUR: '5000',
    ZAPTOLL_STARTER_CREDITS: '10',
    ZAPTOLL_PUBLIC_URL: 'https://zaptoll.com',
    ...extra,
  };
}

async function req(db, pathname, { method = 'GET', body, headers = {}, extra = {}, fetchImpl = async () => new Response('down', { status: 503 }) } = {}) {
  const res = await handleRequest(new Request('https://zaptoll.com' + pathname, {
    method,
    headers: { 'cf-connecting-ip': '203.0.113.9', ...(body ? { 'content-type': 'application/json' } : {}), ...headers },
    body: body == null ? undefined : JSON.stringify(body),
  }), env(db, extra), { fetchImpl });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { json = null; }
  return { res, status: res.status, json };
}

async function acceptances(db, keyId) {
  return (await db.prepare("SELECT terms_version, method, subject_type FROM terms_acceptances WHERE subject_id = ? ORDER BY method").bind(keyId).all()).results.map((row) => ({ ...row }));
}

test('TERMS_VERSION matches the Terms page date and the homepage button', () => {
  const site = readFileSync(path.join(root, 'src', 'site.js'), 'utf8');
  const m = /Last updated (\w+) (\d{1,2}), (\d{4})\. These terms/.exec(site);
  assert.ok(m, 'terms page date found');
  const month = ['January','February','March','April','May','June','July','August','September','October','November','December'].indexOf(m[1]) + 1;
  assert.equal(TERMS_VERSION, `${m[3]}-${String(month).padStart(2, '0')}-${m[2].padStart(2, '0')}`);
  const home = readFileSync(path.join(root, 'public', 'index.html'), 'utf8');
  assert.match(home, new RegExp(`data-terms-version="${TERMS_VERSION}"`));
  assert.match(home, />Create free key and accept Terms</);
  assert.match(home, /href="\/terms"/);
});

test('clickwrap key creation records the terms version, time, and method', async () => {
  const db = createMemoryD1();
  const clicked = await req(db, '/v1/keys', { method: 'POST', body: { label: 'playground', accept_terms: true, acceptance_source: 'web_button', terms_version: TERMS_VERSION } });
  assert.equal(clicked.status, 201);
  assert.equal(clicked.json.terms_version, TERMS_VERSION);
  assert.equal(clicked.json.terms_acceptance_method, 'clickwrap');
  assert.ok(Date.parse(clicked.json.terms_accepted_at) > 0);
  assert.equal(clicked.json.terms.terms_url, TERMS_URL);
  assert.match(clicked.res.headers.get('link'), /rel="terms-of-service"/);
  assert.equal(clicked.res.headers.get('x-terms-version'), TERMS_VERSION);
  assert.deepEqual(await acceptances(db, clicked.json.key_id), [{ terms_version: TERMS_VERSION, method: 'clickwrap', subject_type: 'key' }]);

  const api = await req(db, '/v1/keys', { method: 'POST', body: { terms_accepted: TERMS_VERSION } });
  assert.equal(api.status, 201);
  assert.equal(api.json.terms_acceptance_method, 'explicit_api');

  const agent = await req(db, '/v1/keys', { method: 'POST' });
  assert.equal(agent.status, 201);
  assert.equal(agent.json.terms_acceptance_method, 'api_key_create');
  assert.match(agent.json.terms.acceptance, /accept the ZapToll Terms/);
  assert.deepEqual(await acceptances(db, agent.json.key_id), [{ terms_version: TERMS_VERSION, method: 'api_key_create', subject_type: 'key' }]);
});

test('a stale terms version is refused and no key is created', async () => {
  const db = createMemoryD1();
  const stale = await req(db, '/v1/keys', { method: 'POST', body: { accept_terms: true, terms_version: '2020-01-01' } });
  assert.equal(stale.status, 409);
  assert.equal(stale.json.error.code, 'terms_version_mismatch');
  assert.equal(stale.json.error.terms_version, TERMS_VERSION);
  const count = await db.prepare('SELECT COUNT(*) AS n FROM api_keys').first();
  assert.equal(count.n, 0);
});

test('ZAPTOLL_REQUIRE_TERMS_ACCEPTANCE makes the explicit field mandatory', async () => {
  const db = createMemoryD1();
  const extra = { ZAPTOLL_REQUIRE_TERMS_ACCEPTANCE: 'true' };
  const missing = await req(db, '/v1/keys', { method: 'POST', extra });
  assert.equal(missing.status, 400);
  assert.equal(missing.json.error.code, 'terms_not_accepted');
  const ok = await req(db, '/v1/keys', { method: 'POST', body: { accept_terms: true }, extra });
  assert.equal(ok.status, 201);
});

test('top-ups record acceptance once per method and return the terms', async () => {
  const db = createMemoryD1();
  const key = await req(db, '/v1/keys', { method: 'POST', body: { accept_terms: true } });
  const auth = { authorization: 'Bearer ' + key.json.api_key };
  for (let i = 0; i < 2; i++) {
    const top = await req(db, '/v1/billing/sandbox-topup', { method: 'POST', body: { amount_usd: 1 }, headers: auth });
    assert.equal(top.status, 200);
    assert.equal(top.json.terms.terms_version, TERMS_VERSION);
  }
  const clicked = await req(db, '/v1/billing/sandbox-topup', { method: 'POST', body: { amount_usd: 1, terms_accepted: TERMS_VERSION }, headers: auth });
  assert.equal(clicked.status, 200);
  const stale = await req(db, '/v1/billing/sandbox-topup', { method: 'POST', body: { amount_usd: 1, terms_accepted: '2020-01-01' }, headers: auth });
  assert.equal(stale.status, 409);
  const rows = await acceptances(db, key.json.key_id);
  assert.deepEqual(rows.map((r) => r.method), ['explicit_api', 'sandbox_topup', 'sandbox_topup_explicit']);
});

test('every 402 carries the terms link and version', async () => {
  const db = createMemoryD1();
  const extra = { ZAPTOLL_STARTER_CREDITS: '0' };
  const key = await req(db, '/v1/keys', { method: 'POST', extra });
  assert.equal(key.json.balance_credits, 0);
  const short = await req(db, '/v1/market/pulse?assets=BTC', { headers: { authorization: 'Bearer ' + key.json.api_key }, extra });
  assert.equal(short.status, 402);
  assert.equal(short.json.error.code, 'insufficient_credits');
  assert.equal(short.json.error.terms_url, TERMS_URL);
  assert.equal(short.json.error.terms_version, TERMS_VERSION);
  assert.match(short.res.headers.get('link'), /<https:\/\/zaptoll\.com\/terms>/);
});

test('MCP initialize and tools/list carry the terms and the accept-by-use notice', async () => {
  const db = createMemoryD1();
  const call = async (method) => (await req(db, '/mcp', { method: 'POST', body: { jsonrpc: '2.0', id: 1, method, params: { protocolVersion: '2025-06-18' } } })).json;
  const init = await call('initialize');
  assert.equal(init.result._meta['com.zaptoll/terms'].terms_version, TERMS_VERSION);
  assert.match(init.result.instructions, /accept the ZapToll Terms at https:\/\/zaptoll\.com\/terms/);
  const list = await call('tools/list');
  assert.equal(list.result._meta['com.zaptoll/terms'].terms_url, TERMS_URL);
  assert.ok(list.result.tools.every((t) => t._meta['com.zaptoll/terms'].terms_version === TERMS_VERSION));
});

const stripeFetch = async (url) => {
  if (String(url).includes('api.stripe.com')) return new Response(JSON.stringify({ id: 'cs_test_1', url: 'https://checkout.stripe.test/c/cs_test_1' }), { status: 200, headers: { 'content-type': 'application/json' } });
  return new Response('down', { status: 503 });
};

test('card checkout requires terms_accepted with the current version and records explicit acceptance', async () => {
  const db = createMemoryD1();
  const extra = { STRIPE_SECRET_KEY: 'sk_test_123' };
  const key = await req(db, '/v1/keys', { method: 'POST', extra });
  const auth = { authorization: 'Bearer ' + key.json.api_key };
  const missing = await req(db, '/v1/billing/stripe/checkout', { method: 'POST', body: { amount_usd: 5 }, headers: auth, extra, fetchImpl: stripeFetch });
  assert.equal(missing.status, 400);
  assert.equal(missing.json.error.code, 'terms_not_accepted');
  assert.equal(missing.json.error.terms_url, TERMS_URL);
  assert.match(missing.json.error.message, /terms_accepted/);
  const stale = await req(db, '/v1/billing/stripe/checkout', { method: 'POST', body: { amount_usd: 5, terms_accepted: '2020-01-01' }, headers: auth, extra, fetchImpl: stripeFetch });
  assert.equal(stale.status, 409);
  assert.equal(stale.json.error.terms_url, TERMS_URL);
  const ok = await req(db, '/v1/billing/stripe/checkout', { method: 'POST', body: { amount_usd: 5, terms_accepted: TERMS_VERSION }, headers: auth, extra, fetchImpl: stripeFetch });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.url, 'https://checkout.stripe.test/c/cs_test_1');
  const rows = await acceptances(db, key.json.key_id);
  assert.deepEqual(rows.map((r) => r.method), ['api_key_create', 'stripe_checkout_explicit']);
});

test('USDC deposit instructions stay accept-by-use for agents, with an optional explicit flag', async () => {
  const db = createMemoryD1();
  const extra = { USDC_SOLANA_DEPOSIT_ADDRESS: 'So1anaDeposit1111111111111111111111111111111' };
  const key = await req(db, '/v1/keys', { method: 'POST', extra });
  const auth = { authorization: 'Bearer ' + key.json.api_key };
  const plain = await req(db, '/v1/billing/usdc', { headers: auth, extra });
  assert.equal(plain.status, 200, JSON.stringify(plain.json));
  assert.match(plain.json.terms.acceptance, /accept the ZapToll Terms/);
  const explicit = await req(db, '/v1/billing/usdc?terms_accepted=' + TERMS_VERSION, { headers: auth, extra });
  assert.equal(explicit.status, 200);
  const stale = await req(db, '/v1/billing/usdc?terms_accepted=2020-01-01', { headers: auth, extra });
  assert.equal(stale.status, 409);
  const rows = await acceptances(db, key.json.key_id);
  assert.deepEqual(rows.map((r) => r.method), ['api_key_create', 'usdc_instructions', 'usdc_instructions_explicit']);
});

test('an on-chain USDC deposit records accept-by-use acceptance with the credit', async () => {
  const { createEdgeBilling } = await import('../src/edge-billing.js');
  const db = createMemoryD1();
  const key = await req(db, '/v1/keys', { method: 'POST' });
  const billing = createEdgeBilling(db);
  const granted = await billing.grant({ keyId: key.json.key_id, provider: 'usdc', externalId: 'solana:sig1', credits: 1000, amountUsdCents: 100, endpoint: '/v1/billing/usdc', requestId: 'cron_1' });
  assert.equal(granted.balance_credits, key.json.balance_credits + 1000);
  const again = await billing.grant({ keyId: key.json.key_id, provider: 'usdc', externalId: 'solana:sig1', credits: 1000, amountUsdCents: 100, endpoint: '/v1/billing/usdc', requestId: 'cron_2' });
  assert.equal(again.duplicate, true);
  const rows = await acceptances(db, key.json.key_id);
  assert.deepEqual(rows.map((r) => r.method), ['api_key_create', 'usdc_deposit']);
});
