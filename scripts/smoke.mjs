const base = (process.env.ZAPTOLL_BASE_URL || 'http://127.0.0.1:8787').replace(/\/$/, '');

async function call(path, options = {}) {
  const response = await fetch(`${base}${path}`, options);
  const text = await response.text();
  let body;
  try { body = JSON.parse(text); } catch { body = { raw: text }; }
  return { status: response.status, body };
}

const key = await call('/v1/keys', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ label: 'smoke' }),
});
if (key.status !== 201) {
  console.error('key creation failed', key.status, key.body);
  process.exit(1);
}
const headers = { authorization: `Bearer ${key.body.api_key}` };
console.log(`key ${key.body.key_id} balance ${key.body.balance_credits}`);

const page = await call('/v1/web/read', {
  method: 'POST',
  headers: { ...headers, 'content-type': 'application/json' },
  body: JSON.stringify({ url: 'https://example.com' }),
});
console.log('web/read', page.status, page.body.title, `words=${page.body.word_count}`, `balance=${page.body.balance_credits}`);
if (page.status !== 200 || !page.body.markdown) process.exit(1);

const blocked = await call('/v1/web/read', {
  method: 'POST',
  headers: { ...headers, 'content-type': 'application/json' },
  body: JSON.stringify({ url: 'http://127.0.0.1/' }),
});
console.log('ssrf', blocked.status, blocked.body.error?.code);
if (blocked.status !== 400) process.exit(1);

const pulse = await call('/v1/market/pulse?assets=BTC,ETH,SOL', { headers });
console.log('market', pulse.status, pulse.body.crypto?.map((row) => `${row.symbol}=${row.price_usd}`).join(' '), `balance=${pulse.body.balance_credits}`);
if (pulse.status !== 200 || !pulse.body.crypto?.length) process.exit(1);

const entity = await call('/v1/records/entity?ticker=AAPL', { headers });
const top = entity.body.matches?.[0];
console.log('entity', entity.status, top?.name, top?.industry?.sic, `filings=${top?.filings?.length}`, `balance=${entity.body.balance_credits}`);
if (entity.status !== 200 || !top?.filings?.length) process.exit(1);

const usage = await call('/v1/usage?limit=5', { headers });
console.log('ledger', usage.body.data?.map((row) => `${row.endpoint} ${row.status} ${row.credits_charged}`).join(' | '));
console.log('smoke ok');
