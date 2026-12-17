import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { usdToCredits } from '../src/prices.js';
import { HTML_FIXTURE, bearer, issueKey, mockUpstream, signBody, startApp } from '../support/helpers.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

test('price conversion uses one-tenth of a cent', () => {
  assert.equal(usdToCredits(5), 5000);
  assert.equal(usdToCredits(0.005), 5);
  assert.equal(usdToCredits(0.003), 3);
  assert.equal(usdToCredits(0.01), 10);
});

test('static UI and pricing are served', async () => {
  execFileSync(process.execPath, ['--check', path.join(root, 'public', 'app.js')], { stdio: 'pipe' });
  const ctx = await startApp();
  try {
    const home = await fetch(`${ctx.base}/`);
    const html = await home.text();
    assert.equal(home.status, 200);
    assert.match(html, /ZapToll/);
    assert.match(html, /Get your free key/);
    assert.match(html, /\/v1\/web\/read/);
    assert.match(html, /\/v1\/market\/pulse/);
    assert.match(html, /\/v1\/records\/entity/);
    const health = await (await fetch(`${ctx.base}/healthz`)).json();
    assert.equal(health.ok, true);
    const pricing = await (await fetch(`${ctx.base}/v1/pricing`)).json();
    assert.equal(pricing.credit_value_usd, '0.001');
    assert.equal(pricing.starter_grant.credits, 5000);
    assert.deepEqual(pricing.tools.map((tool) => tool.credits), [5, 3, 10, 10, 3, 5, 20, 50, 3, 10, 10, 3, 3, 3, 10, 10, 20, 25, 10, 10, 5, 5, 5, 2, 50, 20]);
    const spec = await (await fetch(`${ctx.base}/openapi.json`)).json();
    assert.ok(spec.paths['/v1/web/read']);
    const config = await (await fetch(`${ctx.base}/v1/config`)).json();
    assert.equal(config.sandbox_topup, true);
    assert.equal(config.entity_providers[0].id, 'sec_edgar');
  } finally {
    await ctx.close();
  }
});

test('issues a key, meters calls, blocks SSRF, and records the ledger', async () => {
  let fetches = 0;
  const ctx = await startApp({
    pageFetch: async (url, options) => {
      fetches += 1;
      assert.equal(options.pinned, '93.184.216.34');
      if (url.includes('bounce')) {
        return new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/' } });
      }
      if (url.includes('file.pdf')) {
        return new Response('%PDF', { status: 200, headers: { 'content-type': 'application/pdf' } });
      }
      return new Response(HTML_FIXTURE, {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      });
    },
  });
  try {
    const unauth = await fetch(`${ctx.base}/v1/wallet`);
    assert.equal(unauth.status, 401);

    const created = await issueKey(ctx.base, 'playground');
    assert.equal(created.balance_credits, 5000);
    assert.equal(created.balance_usd, '5.000');
    assert.match(created.api_key, /^zt_live_/);
    assert.match(created.warning, /Store this key/);
    const bogus = await fetch(`${ctx.base}/v1/wallet`, { headers: bearer('zt_live_nope') });
    assert.equal(bogus.status, 401);

    ctx.app.db.exec('PRAGMA wal_checkpoint(FULL)');
    let stored = Buffer.alloc(0);
    for (const suffix of ['', '-wal', '-shm']) {
      const file = `${ctx.dbPath}${suffix}`;
      if (existsSync(file)) stored = Buffer.concat([stored, readFileSync(file)]);
    }
    assert.equal(stored.includes(Buffer.from(created.api_key)), false);

    const wallet = await (await fetch(`${ctx.base}/v1/wallet`, { headers: bearer(created.api_key) })).json();
    assert.equal(wallet.balance_credits, 5000);
    assert.equal(wallet.label, 'playground');

    const page = await fetch(`${ctx.base}/v1/web/read`, {
      method: 'POST',
      headers: bearer(created.api_key),
      body: JSON.stringify({ url: 'https://example.com/hello' }),
    });
    const pageBody = await page.json();
    assert.equal(page.status, 200);
    assert.equal(page.headers.get('x-credits-charged'), '5');
    assert.equal(pageBody.balance_credits, 4995);
    assert.equal(pageBody.title, 'Acme & Co');
    assert.match(pageBody.markdown, /Hello World/);
    assert.ok(pageBody.word_count > 5);
    assert.equal(fetches, 1);

    const blockedUrls = [
      'http://127.0.0.1/',
      'http://169.254.169.254/latest/meta-data/',
      'http://10.1.2.3/',
      'http://192.168.1.20/',
      'http://172.16.4.4/',
      'http://[::1]/',
      'http://localhost/',
      'file:///etc/passwd',
      'http://2130706433/',
      'http://rebind.test/secret',
    ];
    for (const url of blockedUrls) {
      const response = await fetch(`${ctx.base}/v1/web/read`, {
        method: 'POST',
        headers: bearer(created.api_key),
        body: JSON.stringify({ url }),
      });
      const body = await response.json();
      assert.equal(response.status, 400, url);
      assert.equal(body.error.code === 'ssrf_blocked' || body.error.code === 'invalid_url', true, url);
    }
    assert.equal(fetches, 1, 'blocked URLs must not be fetched');

    const redirect = await fetch(`${ctx.base}/v1/web/read`, {
      method: 'POST',
      headers: bearer(created.api_key),
      body: JSON.stringify({ url: 'https://example.com/bounce' }),
    });
    const redirectBody = await redirect.json();
    assert.equal(redirect.status, 400);
    assert.equal(redirectBody.error.code, 'ssrf_blocked');
    assert.equal(redirectBody.error.credits_charged, 0);
    assert.equal(redirectBody.error.balance_credits, 4995);

    const pdf = await fetch(`${ctx.base}/v1/web/read`, {
      method: 'POST',
      headers: bearer(created.api_key),
      body: JSON.stringify({ url: 'https://example.com/file.pdf' }),
    });
    assert.equal(pdf.status, 415);
    const afterRefund = await (await fetch(`${ctx.base}/v1/wallet`, { headers: bearer(created.api_key) })).json();
    assert.equal(afterRefund.balance_credits, 4995);

    const pulse = await fetch(`${ctx.base}/v1/market/pulse?assets=BTC,ETH,SOL`, { headers: bearer(created.api_key) });
    const pulseBody = await pulse.json();
    assert.equal(pulse.status, 200);
    assert.equal(pulseBody.credits_charged, 3);
    assert.equal(pulseBody.balance_credits, 4992);
    assert.deepEqual(pulseBody.crypto.map((row) => row.symbol), ['BTC', 'ETH', 'SOL']);
    assert.equal(pulseBody.crypto[0].price_usd, '100');
    assert.equal(pulseBody.crypto[0].source, 'coinbase');
    assert.equal(pulseBody.crypto[0].change_24h_pct, 1.01);

    const equity = await fetch(`${ctx.base}/v1/market/pulse?ticker=AAPL`, { headers: bearer(created.api_key) });
    const equityBody = await equity.json();
    assert.equal(equity.status, 200);
    assert.equal(equityBody.equity.name, 'Apple Inc.');
    assert.equal(equityBody.equity.sic, '3571');
    assert.ok(equityBody.equity.recent_filings.some((filing) => filing.form === '10-K'));
    assert.equal(equityBody.equity.recent_filings.some((filing) => filing.form === 'S-1'), false);

    const records = await fetch(`${ctx.base}/v1/records/entity?q=Apple`, { headers: bearer(created.api_key) });
    const recordsBody = await records.json();
    assert.equal(records.status, 200);
    assert.equal(recordsBody.credits_charged, 10);
    assert.equal(recordsBody.provider, 'sec_edgar');
    assert.equal(recordsBody.matches[0].name, 'Apple Inc.');
    assert.match(recordsBody.matches[0].addresses[0].lines.join(' '), /Cupertino/);
    const forms = recordsBody.matches[0].filings.map((filing) => filing.form);
    assert.deepEqual(forms, ['8-K', '4', '10-Q', '10-K']);

    const parcel = await fetch(`${ctx.base}/v1/records/entity?q=Ada&provider=county_parcel`, {
      headers: bearer(created.api_key),
    });
    const parcelBody = await parcel.json();
    assert.equal(parcel.status, 501);
    assert.equal(parcelBody.error.code, 'provider_not_configured');

    const topup = await fetch(`${ctx.base}/v1/billing/sandbox-topup`, {
      method: 'POST',
      headers: bearer(created.api_key),
      body: JSON.stringify({ amount_usd: 5 }),
    });
    const topupBody = await topup.json();
    assert.equal(topup.status, 200);
    assert.equal(topupBody.sandbox, true);
    assert.equal(topupBody.credits_added, 5000);

    const usage = await (await fetch(`${ctx.base}/v1/usage?limit=20`, { headers: bearer(created.api_key) })).json();
    const endpoints = usage.data.map((row) => `${row.endpoint}:${row.status}:${row.credits_charged}`);
    assert.ok(endpoints.some((row) => row === '/v1/web/read:200:5'));
    assert.ok(endpoints.some((row) => row.startsWith('/v1/web/read:400:0')));
    assert.ok(endpoints.some((row) => row === '/v1/market/pulse:200:3'));
    assert.ok(endpoints.some((row) => row === '/v1/records/entity:200:10'));
    assert.ok(endpoints.some((row) => row.startsWith('/v1/billing/sandbox-topup:200:')));
    assert.ok(usage.data.some((row) => row.entry_type === 'grant' && row.credits_charged === -5000));
    const walletAfter = await (await fetch(`${ctx.base}/v1/wallet`, { headers: bearer(created.api_key) })).json();
    assert.equal(walletAfter.balance_credits, 4995 - 3 - 3 - 10 + 5000);
  } finally {
    await ctx.close();
  }
});

test('returns 402 and does not call upstream when credits run out', async () => {
  let fetches = 0;
  const ctx = await startApp({
    starterCredits: 4,
    pageFetch: async () => {
      fetches += 1;
      return new Response('nope', { status: 200, headers: { 'content-type': 'text/html' } });
    },
  });
  try {
    const created = await issueKey(ctx.base);
    const pulse = await fetch(`${ctx.base}/v1/market/pulse?assets=BTC`, { headers: bearer(created.api_key) });
    assert.equal(pulse.status, 200);
    const denied = await fetch(`${ctx.base}/v1/web/read`, {
      method: 'POST',
      headers: bearer(created.api_key),
      body: JSON.stringify({ url: 'https://example.com/' }),
    });
    const body = await denied.json();
    assert.equal(denied.status, 402);
    assert.equal(body.error.code, 'insufficient_credits');
    assert.equal(body.error.credits_required, 5);
    assert.equal(body.error.balance_credits, 1);
    assert.equal(fetches, 0);
    const usage = await (await fetch(`${ctx.base}/v1/usage`, { headers: bearer(created.api_key) })).json();
    assert.ok(usage.data.some((row) => row.status === 402 && row.credits_charged === 0 && row.endpoint === '/v1/web/read'));
  } finally {
    await ctx.close();
  }
});

test('idempotency charges once and conflicts on a different body', async () => {
  const ctx = await startApp();
  try {
    const created = await issueKey(ctx.base);
    const headers = bearer(created.api_key, { 'idempotency-key': 'job-1' });
    const first = await fetch(`${ctx.base}/v1/_test/ping`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ credits: 1, echo: 'a' }),
    });
    const firstBody = await first.json();
    const second = await fetch(`${ctx.base}/v1/_test/ping`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ credits: 1, echo: 'a' }),
    });
    const secondBody = await second.json();
    assert.equal(first.status, 200);
    assert.equal(second.status, 200);
    assert.equal(second.headers.get('x-idempotent-replay'), 'true');
    assert.equal(secondBody.request_id, firstBody.request_id);
    const conflict = await fetch(`${ctx.base}/v1/_test/ping`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ credits: 1, echo: 'b' }),
    });
    assert.equal(conflict.status, 409);
    const wallet = await (await fetch(`${ctx.base}/v1/wallet`, { headers: bearer(created.api_key) })).json();
    assert.equal(wallet.balance_credits, 4999);
  } finally {
    await ctx.close();
  }
});

test('parallel debits cannot drive the balance negative', async () => {
  const ctx = await startApp({ starterCredits: 10, rateLimitPerMin: 5000 });
  try {
    const created = await issueKey(ctx.base);
    const responses = await Promise.all(Array.from({ length: 25 }, () => fetch(`${ctx.base}/v1/_test/ping`, {
      method: 'POST',
      headers: bearer(created.api_key),
      body: JSON.stringify({ credits: 1 }),
    })));
    const statuses = responses.map((response) => response.status);
    assert.equal(statuses.filter((status) => status === 200).length, 10);
    assert.equal(statuses.filter((status) => status === 402).length, 15);
    const wallet = await (await fetch(`${ctx.base}/v1/wallet`, { headers: bearer(created.api_key) })).json();
    assert.equal(wallet.balance_credits, 0);
  } finally {
    await ctx.close();
  }
});

test('rate limits keys and key creation', async () => {
  const ctx = await startApp({ rateLimitPerMin: 2, keyCreatePerHour: 2 });
  try {
    const created = await issueKey(ctx.base);
    await issueKey(ctx.base);
    const ok1 = await fetch(`${ctx.base}/v1/wallet`, { headers: bearer(created.api_key) });
    const ok2 = await fetch(`${ctx.base}/v1/wallet`, { headers: bearer(created.api_key) });
    const limited = await fetch(`${ctx.base}/v1/wallet`, { headers: bearer(created.api_key) });
    assert.equal(ok1.status, 200);
    assert.equal(ok2.status, 200);
    assert.equal(limited.status, 429);
    assert.ok(Number(limited.headers.get('retry-after')) >= 1);
    const thirdKey = await fetch(`${ctx.base}/v1/keys`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    assert.equal(thirdKey.status, 429);
  } finally {
    await ctx.close();
  }
});

test('sandbox can be disabled and test ping is hidden', async () => {
  const ctx = await startApp({ sandboxTopup: false, testMode: false });
  try {
    const created = await issueKey(ctx.base);
    const topup = await fetch(`${ctx.base}/v1/billing/sandbox-topup`, {
      method: 'POST',
      headers: bearer(created.api_key),
      body: JSON.stringify({ amount_usd: 1 }),
    });
    assert.equal(topup.status, 403);
    const ping = await fetch(`${ctx.base}/v1/_test/ping`, {
      method: 'POST',
      headers: bearer(created.api_key),
      body: '{}',
    });
    assert.equal(ping.status, 404);
    const checkout = await fetch(`${ctx.base}/v1/billing/stripe/checkout`, {
      method: 'POST',
      headers: bearer(created.api_key),
      body: JSON.stringify({ amount_usd: 5 }),
    });
    assert.equal(checkout.status, 501);
  } finally {
    await ctx.close();
  }
});

test('node app: stripe webhook accepts the original and Northwest secrets, dedupes by event id', async () => {
  const ctx = await startApp({
    stripeSecretKey: 'sk_test_123',
    stripeWebhookSecret: 'whsec_orig',
    stripeWebhookSecretNorthwest: 'whsec_nw',
    upstreamFetch: async (url) => mockUpstream(url),
  });
  try {
    const created = await issueKey(ctx.base);
    const mk = (id) => JSON.stringify({
      id,
      type: 'checkout.session.completed',
      data: { object: { id: 'cs_x', payment_status: 'paid', amount_total: 250, metadata: { key_id: created.key_id, credits: '2500' } } },
    });
    const post = (ev, secret) => fetch(ctx.base + '/v1/billing/stripe/webhook', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'stripe-signature': signBody(secret, ev) },
      body: ev,
    });
    const o = mk('evt_o1');
    const n = mk('evt_n1');
    assert.equal((await post(o, 'whsec_orig')).status, 200);
    const nb = await (await post(n, 'whsec_nw')).json();
    assert.equal(nb.duplicate, false);
    const again = await (await post(n, 'whsec_nw')).json();
    assert.equal(again.duplicate, true);
    assert.equal(again.balance_credits, nb.balance_credits);
    assert.equal((await post(mk('evt_bad'), 'whsec_nope')).status, 400);
  } finally {
    await ctx.close();
  }
});

test('stripe and usdc webhooks verify signatures and credit once', async () => {
  let stripeBody = '';
  const ctx = await startApp({
    stripeSecretKey: 'sk_test_123',
    stripeWebhookSecret: 'whsec_test',
    usdcWebhookSecret: 'usdc_test',
    upstreamFetch: async (url, options = {}) => {
      if (String(url).includes('api.stripe.com')) {
        stripeBody = options.body;
        return mockUpstream(url);
      }
      return mockUpstream(url);
    },
  });
  try {
    const created = await issueKey(ctx.base);
    const checkout = await fetch(`${ctx.base}/v1/billing/stripe/checkout`, {
      method: 'POST',
      headers: bearer(created.api_key),
      body: JSON.stringify({ amount_usd: 2.5 }),
    });
    const session = await checkout.json();
    assert.equal(checkout.status, 200);
    assert.equal(session.url, 'https://checkout.stripe.test/c/cs_test_123');
    const decodedStripe = decodeURIComponent(stripeBody);
    assert.ok(decodedStripe.includes(created.key_id));
    assert.ok(decodedStripe.includes('[unit_amount]=250'));
    assert.ok(decodedStripe.includes('[credits]=2500'));
    const beforeWebhook = await (await fetch(`${ctx.base}/v1/wallet`, { headers: bearer(created.api_key) })).json();
    assert.equal(beforeWebhook.balance_credits, 5000);

    const event = JSON.stringify({
      id: 'evt_1',
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_test_123',
          payment_status: 'paid',
          amount_total: 250,
          metadata: { key_id: created.key_id, credits: '2500' },
        },
      },
    });
    const bad = await fetch(`${ctx.base}/v1/billing/stripe/webhook`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'stripe-signature': signBody('wrong', event),
      },
      body: event,
    });
    assert.equal(bad.status, 400);

    const good = await fetch(`${ctx.base}/v1/billing/stripe/webhook`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'stripe-signature': signBody('whsec_test', event),
      },
      body: event,
    });
    const goodBody = await good.json();
    assert.equal(good.status, 200);
    assert.equal(goodBody.duplicate, false);
    assert.equal(goodBody.balance_credits, 7500);
    const again = await fetch(`${ctx.base}/v1/billing/stripe/webhook`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'stripe-signature': signBody('whsec_test', event),
      },
      body: event,
    });
    const againBody = await again.json();
    assert.equal(againBody.duplicate, true);
    assert.equal(againBody.balance_credits, 7500);

    const deposit = JSON.stringify({
      id: 'evt_usdc_1',
      chain: 'solana',
      tx_hash: '5hTxHash',
      amount_usd: 1.5,
      key_id: created.key_id,
      asset: 'USDC',
    });
    const unsigned = await fetch(`${ctx.base}/v1/billing/usdc/webhook`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-zaptoll-signature': 't=1,v1=00' },
      body: deposit,
    });
    assert.equal(unsigned.status, 400);
    const paid = await fetch(`${ctx.base}/v1/billing/usdc/webhook`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-zaptoll-signature': signBody('usdc_test', deposit),
      },
      body: deposit,
    });
    const paidBody = await paid.json();
    assert.equal(paid.status, 200);
    assert.equal(paidBody.balance_credits, 9000);
    const replay = await fetch(`${ctx.base}/v1/billing/usdc/webhook`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-zaptoll-signature': signBody('usdc_test', deposit),
      },
      body: deposit,
    });
    const replayBody = await replay.json();
    assert.equal(replayBody.duplicate, true);
    assert.equal(replayBody.balance_credits, 9000);

    const open = await startApp();
    try {
      const missing = await fetch(`${open.base}/v1/billing/usdc/webhook`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: deposit,
      });
      assert.equal(missing.status, 501);
    } finally {
      await open.close();
    }
  } finally {
    await ctx.close();
  }
});

test('upstream failure is refunded', async () => {
  const ctx = await startApp({
    upstreamFetch: async () => new Response('down', { status: 503 }),
  });
  try {
    const created = await issueKey(ctx.base);
    const response = await fetch(`${ctx.base}/v1/market/pulse?assets=BTC`, { headers: bearer(created.api_key) });
    const body = await response.json();
    assert.equal(response.status, 502);
    assert.equal(body.error.credits_charged, 0);
    assert.equal(body.error.balance_credits, 5000);
  } finally {
    await ctx.close();
  }
});
