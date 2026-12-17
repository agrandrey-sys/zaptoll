import assert from 'node:assert/strict';
import test from 'node:test';
import { handleRequest } from '../src/worker.js';
import { createMemoryD1 } from '../support/d1-mock.js';

const SECRET = 'unit-test-partner-secret';
const IMAGE = Buffer.from('0123456789abcdef0123456789abcdef').toString('base64');

// Awaited D1 round trips on a successful partner call before this change:
// key lookup, debit batch, ledger finalize (3). With Idempotency-Key, add the
// idempotency read and the idempotency write (5). The debit batch was already
// two statements (balance update + ledger insert) but still one round trip.
const BEFORE_SUCCESS_ROUND_TRIPS = 3;
const BEFORE_IDEMPOTENT_ROUND_TRIPS = 5;

function instrument(db) {
  const stats = { awaited: 0, delayMs: 0 };
  const origPrepare = db.prepare.bind(db);
  const origBatch = db.batch.bind(db);
  const count = async (fn, args) => {
    stats.awaited += 1;
    if (stats.delayMs) await new Promise((resolve) => setTimeout(resolve, stats.delayMs));
    return fn(...args);
  };
  db.prepare = (sql) => {
    const stmt = origPrepare(sql);
    for (const method of ['first', 'run', 'all']) {
      const orig = stmt[method].bind(stmt);
      stmt[method] = (...args) => count(orig, args);
    }
    return stmt;
  };
  db.batch = (...args) => count(origBatch, args);
  return stats;
}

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

function panelBody() {
  return {
    stimulus_type: 'headline_ab',
    audience: 'US adults who read market news',
    panel_size: 120,
    variants: [
      { id: 'A', text: 'Get the report before the open' },
      { id: 'B', text: 'Morning report with five tickers' },
    ],
  };
}

async function call(db, pathname, { method = 'GET', body, headers = {}, env = {}, fetchImpl, host = 'https://preview.zaptoll.test', deps = {} } = {}) {
  const request = new Request(`${host}${pathname}`, {
    method,
    headers: {
      'cf-connecting-ip': '203.0.113.50',
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...headers,
    },
    body: body == null ? undefined : JSON.stringify(body),
  });
  const response = await handleRequest(request, { DB: db, ...partnerEnv(env) }, {
    fetchImpl: fetchImpl || (async () => new Response('unexpected', { status: 599 })),
    ...deps,
  });
  const text = await response.text();
  let json = null;
  try { json = JSON.parse(text); } catch { json = null; }
  return { status: response.status, json, headers: response.headers };
}

function partnerFetch(status, payload) {
  const seen = [];
  const fetchImpl = async (url, init) => {
    seen.push({ url, body: init.body, headers: init.headers });
    return new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } });
  };
  return { fetchImpl, seen };
}

async function issue(db, env = {}) {
  const created = await call(db, '/v1/keys', { method: 'POST', body: { label: 'fast' }, env });
  assert.equal(created.status, 201);
  return { authorization: `Bearer ${created.json.api_key}`, id: created.json.key_id };
}

test('a successful partner call awaits one D1 round trip', async () => {
  const db = createMemoryD1();
  const stats = instrument(db);
  const key = await issue(db);
  const background = [];
  stats.awaited = 0;
  const mock = partnerFetch(200, { verdict: 'ok' });
  const started = performance.now();
  const paid = await call(db, '/v1/slipcheck', {
    method: 'POST',
    body: { image_base64: IMAGE },
    headers: { authorization: key.authorization, 'idempotency-key': 'fast-1' },
    fetchImpl: mock.fetchImpl,
    deps: { scheduleBackground: (fn) => background.push(fn) },
  });
  const elapsed = performance.now() - started;
  assert.equal(paid.status, 200);
  assert.equal(paid.json.credits_charged, 30);
  assert.equal(paid.json.balance_credits, 4970);
  assert.equal(stats.awaited, 1, `hot path round trips, was ${BEFORE_IDEMPOTENT_ROUND_TRIPS} with an idempotency key`);
  assert.equal(background.length, 1);
  assert.equal(mock.seen.length, 1);
  assert.ok(elapsed < 200, `local hot path took ${elapsed.toFixed(1)} ms`);

  const row = db.sqlite.prepare('SELECT status, credits_charged FROM ledger WHERE endpoint = ?').get('/v1/slipcheck');
  assert.equal(row.status, 102);
  await background[0]();
  const settled = db.sqlite.prepare('SELECT status, credits_charged FROM ledger WHERE endpoint = ?').get('/v1/slipcheck');
  assert.equal(settled.status, 200);
  assert.equal(settled.credits_charged, 30);
  const idem = db.sqlite.prepare('SELECT status FROM idempotency WHERE idem_key = ?').get('fast-1');
  assert.equal(idem.status, 200);

  stats.awaited = 0;
  const replay = await call(db, '/v1/slipcheck', {
    method: 'POST',
    body: { image_base64: IMAGE },
    headers: { authorization: key.authorization, 'idempotency-key': 'fast-1' },
    fetchImpl: mock.fetchImpl,
    deps: { scheduleBackground: (fn) => background.push(fn) },
  });
  assert.equal(replay.status, 200);
  assert.equal(replay.headers.get('x-idempotent-replay'), 'true');
  assert.equal(replay.json.result.verdict, 'ok');
  assert.equal(mock.seen.length, 1);
  assert.equal(stats.awaited, 1);
  const balance = db.sqlite.prepare('SELECT balance_credits FROM api_keys WHERE id = ?').get(key.id);
  assert.equal(balance.balance_credits, 4970);
});

function panelBodySized(size) {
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

test('a zero-balance replay of a paid idempotency key is not a 402', async () => {
  const db = createMemoryD1();
  const background = [];
  const deps = { scheduleBackground: (fn) => background.push(fn) };
  const key = await issue(db, { ZAPTOLL_STARTER_CREDITS: '25000' });
  const saved = partnerFetch(200, { collected_by_fieldpanel_usd: 0, panel_size_drawn: 960, winner: 'A' });
  const paid = await call(db, '/v1/fieldpanel/customer-panel-test-960', {
    method: 'POST',
    body: panelBodySized(960),
    headers: { authorization: key.authorization, 'idempotency-key': 'panel-960' },
    fetchImpl: saved.fetchImpl,
    deps,
  });
  assert.equal(paid.status, 200);
  assert.equal(paid.json.balance_credits, 0);
  assert.equal(paid.json.result.winner, 'A');
  assert.equal(background.length, 1);
  await background[0]();
  assert.equal(db.sqlite.prepare('SELECT balance_credits FROM api_keys WHERE id = ?').get(key.id).balance_credits, 0);

  const replay = await call(db, '/v1/fieldpanel/customer-panel-test-960', {
    method: 'POST',
    body: panelBodySized(960),
    headers: { authorization: key.authorization, 'idempotency-key': 'panel-960' },
    fetchImpl: saved.fetchImpl,
    deps,
  });
  assert.equal(replay.status, 200);
  assert.equal(replay.headers.get('x-idempotent-replay'), 'true');
  assert.equal(replay.json.result.winner, 'A');
  assert.equal(replay.json.credits_charged, 25000);
  assert.equal(saved.seen.length, 1);
  assert.equal(db.sqlite.prepare('SELECT balance_credits FROM api_keys WHERE id = ?').get(key.id).balance_credits, 0);

  const fresh = await call(db, '/v1/fieldpanel/customer-panel-test-960', {
    method: 'POST',
    body: panelBodySized(960),
    headers: { authorization: key.authorization, 'idempotency-key': 'panel-960-new' },
    fetchImpl: saved.fetchImpl,
    deps,
  });
  assert.equal(fresh.status, 402);
  assert.equal(fresh.json.error.code, 'insufficient_credits');
  assert.equal(fresh.json.error.credits_charged, 0);
  assert.equal(saved.seen.length, 1);
  assert.equal(db.sqlite.prepare('SELECT balance_credits FROM api_keys WHERE id = ?').get(key.id).balance_credits, 0);

  const largeKey = await issue(db, { ZAPTOLL_STARTER_CREDITS: '25000' });
  const huge = { collected_by_fieldpanel_usd: 0, pad: 'x'.repeat(20_000) };
  const large = partnerFetch(200, huge);
  const first = await call(db, '/v1/fieldpanel/customer-panel-test-960', {
    method: 'POST',
    body: panelBodySized(960),
    headers: { authorization: largeKey.authorization, 'idempotency-key': 'panel-960-large' },
    fetchImpl: large.fetchImpl,
    deps,
  });
  assert.equal(first.status, 200);
  assert.equal(first.json.result.pad.length, 20_000);
  await background.at(-1)();
  const stored = db.sqlite.prepare('SELECT response_json FROM idempotency WHERE idem_key = ?').get('panel-960-large');
  assert.equal(JSON.parse(stored.response_json).result_retained, false);
  assert.equal(db.sqlite.prepare('SELECT balance_credits FROM api_keys WHERE id = ?').get(largeKey.id).balance_credits, 0);

  const omitted = await call(db, '/v1/fieldpanel/customer-panel-test-960', {
    method: 'POST',
    body: panelBodySized(960),
    headers: { authorization: largeKey.authorization, 'idempotency-key': 'panel-960-large' },
    fetchImpl: large.fetchImpl,
    deps,
  });
  assert.equal(omitted.status, 200);
  assert.equal(omitted.headers.get('x-idempotent-replay'), 'true');
  assert.equal(omitted.json.result_retained, false);
  assert.equal(omitted.json.result, null);
  assert.equal(large.seen.length, 1);
  assert.equal(db.sqlite.prepare('SELECT balance_credits FROM api_keys WHERE id = ?').get(largeKey.id).balance_credits, 0);
});

test('partner refunds stay on the awaited path and concurrent calls cannot overspend', async () => {
  const db = createMemoryD1();
  const stats = instrument(db);
  const key = await issue(db, { ZAPTOLL_STARTER_CREDITS: '60' });
  stats.awaited = 0;
  const failed = partnerFetch(500, { error: 'no' });
  const refunded = await call(db, '/v1/slipcheck', {
    method: 'POST',
    body: { image_base64: IMAGE },
    headers: { authorization: key.authorization },
    fetchImpl: failed.fetchImpl,
  });
  assert.equal(refunded.status, 502);
  assert.equal(refunded.json.error.credits_charged, 0);
  assert.equal(refunded.json.error.balance_credits, 60);
  assert.equal(stats.awaited, 2, 'debit batch plus refund batch');
  assert.equal(db.sqlite.prepare('SELECT balance_credits FROM api_keys WHERE id = ?').get(key.id).balance_credits, 60);
  assert.equal(db.sqlite.prepare('SELECT credits_charged, status FROM ledger WHERE endpoint = ?').get('/v1/slipcheck').credits_charged, 0);

  const poor = await issue(db, { ZAPTOLL_STARTER_CREDITS: '30' });
  const mocks = [partnerFetch(200, { verdict: 'a' }), partnerFetch(200, { verdict: 'b' })];
  const raced = await Promise.all([0, 1].map((i) => call(db, '/v1/slipcheck', {
    method: 'POST',
    body: { image_base64: IMAGE },
    headers: { authorization: poor.authorization },
    fetchImpl: mocks[i].fetchImpl,
  })));
  const statuses = raced.map((item) => item.status).sort();
  assert.deepEqual(statuses, [200, 402]);
  assert.equal(db.sqlite.prepare('SELECT balance_credits FROM api_keys WHERE id = ?').get(poor.id).balance_credits, 0);
  assert.equal(mocks[0].seen.length + mocks[1].seen.length, 1);

  const bothFail = await issue(db, { ZAPTOLL_STARTER_CREDITS: '60' });
  const downs = [partnerFetch(401, { error: 'no' }), partnerFetch(401, { error: 'no' })];
  const refunds = await Promise.all([0, 1].map((i) => call(db, '/v1/slipcheck', {
    method: 'POST',
    body: { image_base64: IMAGE },
    headers: { authorization: bothFail.authorization },
    fetchImpl: downs[i].fetchImpl,
  })));
  assert.deepEqual(refunds.map((item) => item.status), [502, 502]);
  assert.equal(db.sqlite.prepare('SELECT balance_credits FROM api_keys WHERE id = ?').get(bothFail.id).balance_credits, 60);

  const idemKey = await issue(db, { ZAPTOLL_STARTER_CREDITS: '10000' });
  const background = [];
  const once = partnerFetch(200, { collected_by_fieldpanel_usd: 0 });
  const pair = await Promise.all([0, 1].map(() => call(db, '/v1/fieldpanel/customer-panel-test-120', {
    method: 'POST',
    body: panelBody(),
    headers: { authorization: idemKey.authorization, 'idempotency-key': 'same-panel' },
    fetchImpl: once.fetchImpl,
    deps: { scheduleBackground: (fn) => background.push(fn) },
  })));
  const pairStatuses = pair.map((item) => item.status).sort();
  assert.deepEqual(pairStatuses, [200, 409]);
  assert.equal(once.seen.length, 1);
  assert.equal(db.sqlite.prepare('SELECT balance_credits FROM api_keys WHERE id = ?').get(idemKey.id).balance_credits, 5000);
  assert.equal(background.length, 1);
  await background[0]();
  const again = await call(db, '/v1/fieldpanel/customer-panel-test-120', {
    method: 'POST',
    body: panelBody(),
    headers: { authorization: idemKey.authorization, 'idempotency-key': 'same-panel' },
    fetchImpl: once.fetchImpl,
  });
  assert.equal(again.status, 200);
  assert.equal(again.headers.get('x-idempotent-replay'), 'true');
  assert.equal(once.seen.length, 1);
  assert.equal(db.sqlite.prepare('SELECT balance_credits FROM api_keys WHERE id = ?').get(idemKey.id).balance_credits, 5000);
});

test('Fieldpanel streams the report and still awaits one D1 round trip', async () => {
  const db = createMemoryD1();
  const stats = instrument(db);
  const key = await issue(db);
  const background = [];
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const encoder = new TextEncoder();
  const seen = [];
  const fetchImpl = async (url, init) => {
    seen.push({ url, headers: init.headers });
    const body = new ReadableStream({
      async start(controller) {
        controller.enqueue(encoder.encode('{"panel_size_drawn":120,"people":['));
        await gate;
        controller.enqueue(encoder.encode('"p","q"]}'));
        controller.close();
      },
    });
    return new Response(body, { status: 200, headers: { 'content-type': 'application/json' } });
  };
  stats.awaited = 0;
  try {
  const pending = handleRequest(new Request('https://preview.zaptoll.test/v1/fieldpanel/customer-panel-test-120', {
    method: 'POST',
    headers: {
      authorization: key.authorization,
      'content-type': 'application/json',
      'cf-connecting-ip': '203.0.113.50',
      'idempotency-key': 'panel-stream',
    },
    body: JSON.stringify({
      stimulus_type: 'headline_ab',
      audience: 'US adults who read market news',
      panel_size: 120,
      variants: [
        { id: 'A', text: 'Get the report before the open' },
        { id: 'B', text: 'Morning report with five tickers' },
      ],
    }),
  }), { DB: db, ...partnerEnv() }, {
    fetchImpl,
    scheduleBackground: (fn) => background.push(fn),
  });
  const early = await Promise.race([
    pending.then((response) => ({ kind: 'response', response })),
    new Promise((resolve) => setTimeout(() => resolve({ kind: 'timeout' }), 80)),
  ]);
  assert.equal(early.kind, 'response');
  assert.equal(stats.awaited, 1);
  assert.equal(seen[0].headers['Idempotency-Key'], undefined);
  const reader = early.response.body.getReader();
  const first = await reader.read();
  assert.match(new TextDecoder().decode(first.value), /"service":"fieldpanel"/);
  release();
  let rest = '';
  while (true) {
    const chunk = await reader.read();
    if (chunk.done) break;
    rest += new TextDecoder().decode(chunk.value);
  }
  const json = JSON.parse(`${new TextDecoder().decode(first.value)}${rest}`);
  assert.equal(json.credits_charged, 5000);
  assert.equal(json.result.panel_size_drawn, 120);
  assert.deepEqual(json.result.people, ['p', 'q']);
  assert.equal(background.length, 1);
  } finally {
    release();
  }
});

test('injected D1 delay stays under 200 ms p50 on the partner hot path', async () => {
  const db = createMemoryD1();
  const stats = instrument(db);
  const key = await issue(db);
  const samples = [];
  stats.delayMs = 60;
  for (let i = 0; i < 9; i += 1) {
    stats.awaited = 0;
    const mock = partnerFetch(200, { verdict: 'ok' });
    const started = performance.now();
    const paid = await call(db, '/v1/slipcheck', {
      method: 'POST',
      body: { image_base64: IMAGE, kind: 'receipt' },
      headers: { authorization: key.authorization },
      fetchImpl: mock.fetchImpl,
      deps: { scheduleBackground: () => {} },
    });
    const elapsed = performance.now() - started;
    assert.equal(paid.status, 200);
    assert.equal(stats.awaited, 1);
    samples.push(elapsed);
  }
  samples.sort((a, b) => a - b);
  const p50 = samples[4];
  const modeledBefore = BEFORE_SUCCESS_ROUND_TRIPS * stats.delayMs;
  console.log(JSON.stringify({
    event: 'partner_hot_path_timing',
    delay_ms_per_round_trip: stats.delayMs,
    awaited_round_trips: 1,
    before_round_trips_without_idempotency: BEFORE_SUCCESS_ROUND_TRIPS,
    before_round_trips_with_idempotency: BEFORE_IDEMPOTENT_ROUND_TRIPS,
    p50_ms: Math.round(p50),
    modeled_before_p50_ms: modeledBefore,
  }));
  assert.ok(p50 < 200, `p50 ${p50.toFixed(1)} ms`);
  assert.ok(p50 < modeledBefore, `p50 ${p50.toFixed(1)} ms is not below the old ${modeledBefore} ms model`);
});
