// Live smoke test for verify_asset. Read-only calls to public data sources, an in-memory database, no payment.
// Usage: node scripts/verify-smoke.mjs [property-address] [ticker] [token-address]
import { handleRequest } from '../src/worker.js';
import { createMemoryD1 } from '../support/d1-mock.js';

const [address = '1600 Pennsylvania Ave NW, Washington, DC 20500', ticker = 'AAPL', token = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN'] = process.argv.slice(2);
const db = createMemoryD1();
const env = { DB: db, ZAPTOLL_RATE_LIMIT_PER_MIN: '5000', ZAPTOLL_KEY_CREATE_PER_HOUR: '5000', ZAPTOLL_STARTER_CREDITS: '5000', CENSUS_API_KEY: process.env.CENSUS_API_KEY || '' };
const call = async (path, init = {}) => {
  const res = await handleRequest(new Request('https://zaptoll.com' + path, { ...init, headers: { 'cf-connecting-ip': '203.0.113.9', ...(init.headers || {}) } }), env, {});
  return { status: res.status, json: await res.json().catch(() => null) };
};
const key = (await call('/v1/keys', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"label":"smoke"}' })).json.api_key;
const auth = { authorization: 'Bearer ' + key };
let failed = 0;
for (const target of [address, ticker, token]) {
  const t0 = Date.now();
  const r = await call('/v1/verify?target=' + encodeURIComponent(target), { headers: auth });
  const j = r.json || {};
  const secs = Object.entries(j.sections || {}).map(([k, v]) => k + ':' + v.status).join(' ');
  console.log(JSON.stringify({ target, status: r.status, ms: Date.now() - t0, type: j.type, level: j.verdict?.level, charged: j.credits_charged, sections: secs, flags: (j.verdict?.flags || []).map((f) => f.severity + ':' + f.id), missing: (j.missing || []).map((m) => m.section + ' (' + m.reason + ')'), error: j.error?.message }, null, 1));
  if (r.status !== 200) failed += 1;
}
process.exit(failed ? 1 : 0);
