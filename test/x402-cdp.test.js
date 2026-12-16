import assert from 'node:assert/strict';
import test from 'node:test';
import { b64urlDecode, cdpJwt, CdpKeyError } from '../src/cdp-auth.js';
import { bazaarDiscoveryExtension, PAYAI_FACILITATOR_URL, resetX402Caches, resolveFacilitator, resourceInfo } from '../src/x402.js';
import { handleRequest } from '../src/worker.js';
import { createMemoryD1 } from '../support/d1-mock.js';
import { cacheClear } from '../src/cache.js';
import { CLEAN, makeFetch as verdictFetch, PAYTO, VERDICT_RPC as RPC } from '../support/verdict-fetch.js';

const CDP_FEE = 'CdPFeePayer1111111111111111111111111111111';
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64');
const unb64 = (s) => JSON.parse(Buffer.from(s, 'base64').toString('utf8'));

function decodeJwt(token) {
  const [h, p, s] = token.split('.');
  return { header: JSON.parse(new TextDecoder().decode(b64urlDecode(h))), claims: JSON.parse(new TextDecoder().decode(b64urlDecode(p))), signature: b64urlDecode(s) };
}

async function ed25519Secret() {
  const pair = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
  const pkcs8 = new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey));
  const seed = pkcs8.subarray(pkcs8.length - 32);
  const pub = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  const packed = new Uint8Array(64);
  packed.set(seed, 0);
  packed.set(pub, 32);
  return { secret: Buffer.from(packed).toString('base64'), publicKey: pair.publicKey };
}

function env(db, extra = {}) {
  return { DB: db, ZAPTOLL_RATE_LIMIT_PER_MIN: '5000', ZAPTOLL_PUBLIC_URL: 'https://zaptoll.com', SOLANA_RPC_URL: RPC, USDC_SOLANA_DEPOSIT_ADDRESS: PAYTO, X402_SOLANA: 'on', ...extra };
}

test('CDP JWT: Ed25519 secret signs the method, host, and path', async () => {
  const { secret, publicKey } = await ed25519Secret();
  const nowSec = 1_700_000_000;
  const token = await cdpJwt({ keyId: 'key-1', keySecret: secret, method: 'post', host: 'api.cdp.coinbase.com', path: '/platform/v2/x402/verify', nowSec });
  const decoded = decodeJwt(token);
  assert.equal(decoded.header.alg, 'EdDSA');
  assert.equal(decoded.header.kid, 'key-1');
  assert.equal(decoded.header.typ, 'JWT');
  assert.equal(decoded.claims.sub, 'key-1');
  assert.equal(decoded.claims.iss, 'cdp');
  assert.deepEqual(decoded.claims.aud, ['cdp_service']);
  assert.equal(decoded.claims.uri, 'POST api.cdp.coinbase.com/platform/v2/x402/verify');
  assert.equal(decoded.claims.nbf, nowSec);
  assert.equal(decoded.claims.exp, nowSec + 120);
  const [h, p] = token.split('.');
  const ok = await crypto.subtle.verify('Ed25519', publicKey, decoded.signature, new TextEncoder().encode(h + '.' + p));
  assert.equal(ok, true);
  await assert.rejects(() => cdpJwt({ keyId: 'key-1', keySecret: 'not-a-key', method: 'GET', host: 'api.cdp.coinbase.com', path: '/x' }), CdpKeyError);
});

test('CDP JWT: P-256 PKCS8 and SEC1 PEM both verify', async () => {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const pkcs8 = new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey));
  const pem = '-----BEGIN PRIVATE KEY-----\\n' + Buffer.from(pkcs8).toString('base64') + '\\n-----END PRIVATE KEY-----';
  const token = await cdpJwt({ keyId: 'ec-1', keySecret: pem, method: 'GET', host: 'api.cdp.coinbase.com', path: '/platform/v2/x402/supported', nowSec: 1_700_000_100 });
  const decoded = decodeJwt(token);
  assert.equal(decoded.header.alg, 'ES256');
  assert.equal(decoded.claims.uri, 'GET api.cdp.coinbase.com/platform/v2/x402/supported');
  const [h, p] = token.split('.');
  assert.equal(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pair.publicKey, decoded.signature, new TextEncoder().encode(h + '.' + p)), true);
});

test('CDP JWT: a SEC1 PEM round-trips through the P-256 wrapper', async () => {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const pkcs8 = new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey));
  // The last OCTET STRING in a P-256 PKCS8 is the SEC1 private key.
  let sec1 = null;
  for (let i = pkcs8.length - 2; i > 0; i -= 1) {
    if (pkcs8[i] === 0x04) {
      const len = pkcs8[i + 1];
      if (len > 32 && i + 2 + len === pkcs8.length) { sec1 = pkcs8.subarray(i + 2, i + 2 + len); break; }
    }
  }
  assert.ok(sec1, 'expected a trailing SEC1 octet string');
  const pem = '-----BEGIN EC PRIVATE KEY-----\n' + Buffer.from(sec1).toString('base64') + '\n-----END EC PRIVATE KEY-----';
  const token = await cdpJwt({ keyId: 'ec-sec1', keySecret: pem, method: 'POST', host: 'api.cdp.coinbase.com', path: '/platform/v2/x402/settle', nowSec: 50 });
  const decoded = decodeJwt(token);
  assert.equal(decoded.header.alg, 'ES256');
  const [h, p] = token.split('.');
  assert.equal(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pair.publicKey, decoded.signature, new TextEncoder().encode(h + '.' + p)), true);
});

function makeFetch(state, { supportedKinds } = {}) {
  const upstream = verdictFetch(state);
  return async (url, init = {}) => {
    const u = new URL(url);
    if (u.hostname === 'api.cdp.coinbase.com') {
      state.hosts = (state.hosts || []).concat(u.hostname + u.pathname);
      state.auth = init.headers?.authorization || init.headers?.Authorization || '';
      if (u.pathname.endsWith('/supported')) {
        const kinds = supportedKinds || [{ x402Version: 2, scheme: 'exact', network: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', extra: { feePayer: CDP_FEE, transactionVersions: [0] } }];
        return Response.json({ kinds });
      }
      const body = JSON.parse(init.body);
      state.lastBody = body;
      if (u.pathname.endsWith('/verify')) return Response.json(state.verify || { isValid: false, invalidReason: 'nope' });
      if (u.pathname.endsWith('/settle')) return Response.json(state.settle || { success: false, errorReason: 'nope' });
    }
    return upstream(url, init);
  };
}

test('Bazaar extension describes the token check and stays within CDP limits', () => {
  const ext = bazaarDiscoveryExtension();
  assert.equal(ext.info.input.method, 'GET');
  assert.equal(ext.info.input.queryParams.chain, 'solana');
  assert.ok(ext.info.input.queryParams.address);
  assert.equal(ext.info.output.type, 'json');
  assert.equal(typeof ext.info.output.example.grade, 'string');
  assert.ok(ext.schema.properties.input.required.includes('type'));
  assert.equal(ext.info.input.type, 'http');
  const description = resourceInfo('https://zaptoll.com/x402/token-verdict').description;
  assert.ok(description.length <= 500);
  assert.ok(description.length > 40);
  assert.equal(resourceInfo('https://zaptoll.com/x402/token-verdict', { discover: true }).serviceName, 'ZapToll');
});

test('missing CDP keys keep PayAI and omit Bazaar metadata', async () => {
  const fac = await resolveFacilitator({ x402Facilitator: PAYAI_FACILITATOR_URL });
  assert.equal(fac.kind, 'payai');
  assert.equal(fac.base, PAYAI_FACILITATOR_URL);
  const onlyId = await resolveFacilitator({ cdpApiKeyId: 'key-1', cdpApiKeySecret: '' });
  assert.equal(onlyId.kind, 'payai');
});

test('x402 uses the CDP facilitator, advertises Bazaar, and does not call PayAI when keys sign', async () => {
  cacheClear();
  resetX402Caches();
  const { secret } = await ed25519Secret();
  const db = createMemoryD1();
  const e = env(db, { CDP_API_KEY_ID: 'org/key-1', CDP_API_KEY_SECRET: secret });
  const state = {};
  const url = 'https://zaptoll.com/x402/token-verdict?address=' + CLEAN + '&chain=solana';
  const res = await handleRequest(new Request(url), e, { fetchImpl: makeFetch(state) });
  assert.equal(res.status, 402);
  const reqd = unb64(res.headers.get('payment-required'));
  assert.equal(reqd.accepts[0].amount, '20000');
  assert.equal(reqd.accepts[0].extra.feePayer, CDP_FEE);
  assert.deepEqual(reqd.accepts[0].extra.transactionVersions, [0]);
  assert.equal(reqd.extensions.bazaar.info.input.method, 'GET');
  assert.equal(reqd.resource.serviceName, 'ZapToll');
  assert.equal(reqd.resource.iconUrl, 'https://zaptoll.com/icon.png');
  assert.ok(reqd.resource.description.length <= 500);
  assert.ok(state.auth.startsWith('Bearer '));
  assert.ok(state.hosts.includes('api.cdp.coinbase.com/platform/v2/x402/supported'));
  assert.equal(state.payai, undefined);

  const st = { verify: { isValid: true, payer: 'PayerWallet' }, settle: { success: true, transaction: 'SigCDP', network: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', payer: 'PayerWallet' } };
  const paid = await handleRequest(new Request(url, { headers: { 'payment-signature': b64({ x402Version: 2, accepted: reqd.accepts[0], payload: { transaction: 'x' } }) } }), e, { fetchImpl: makeFetch(st) });
  assert.equal(paid.status, 200);
  assert.equal((await paid.json()).price_usd, '0.02');
  assert.equal(st.lastBody.paymentPayload.extensions.bazaar.info.input.queryParams.address, 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN');
  assert.equal(st.lastBody.paymentPayload.resource.url, url);
  assert.ok(st.hosts.some((h) => h.endsWith('/verify')));
  assert.ok(st.hosts.some((h) => h.endsWith('/settle')));
  assert.equal(st.payai, undefined);
  const jwt = decodeJwt(st.auth.slice('Bearer '.length));
  assert.equal(jwt.claims.uri, 'POST api.cdp.coinbase.com/platform/v2/x402/settle');
});

test('a CDP secret that cannot sign falls back to PayAI and still returns a 402', async () => {
  cacheClear();
  resetX402Caches();
  const db = createMemoryD1();
  const e = env(db, { CDP_API_KEY_ID: 'key-1', CDP_API_KEY_SECRET: '%%%not-a-key%%%' });
  const state = {};
  const res = await handleRequest(new Request('https://zaptoll.com/x402/token-verdict?address=' + CLEAN), e, { fetchImpl: makeFetch(state) });
  assert.equal(res.status, 402);
  const reqd = unb64(res.headers.get('payment-required'));
  assert.equal(reqd.extensions, undefined);
  assert.equal(reqd.accepts[0].extra.feePayer, 'FeePayer11111111111111111111111111111111111');
  assert.equal(state.hosts, undefined);
  assert.equal(reqd.accepts[0].amount, '20000');
});

test('CDP with no Solana fee payer still settles Base and does not invent a PayAI fee payer', async () => {
  cacheClear();
  resetX402Caches();
  const { secret } = await ed25519Secret();
  const db = createMemoryD1();
  const base = '0x' + 'ab'.repeat(20);
  const e = env(db, { CDP_API_KEY_ID: 'key-1', CDP_API_KEY_SECRET: secret, X402_SOLANA: 'on', X402_PAY_TO_BASE: base });
  const state = { verify: { isValid: true, payer: '0xabc' }, settle: { success: true, transaction: '0xcdp', network: 'eip155:8453', payer: '0xabc' } };
  const fetchImpl = makeFetch(state, { supportedKinds: [] });
  const url = 'https://zaptoll.com/x402/token-verdict?address=' + CLEAN;
  const res = await handleRequest(new Request(url), e, { fetchImpl });
  assert.equal(res.status, 402);
  const reqd = unb64(res.headers.get('payment-required'));
  assert.deepEqual(reqd.accepts.map((a) => a.network), ['eip155:8453']);
  assert.equal(reqd.accepts[0].amount, '20000');
  const paid = await handleRequest(new Request(url, { headers: { 'payment-signature': b64({ x402Version: 2, accepted: reqd.accepts[0], payload: { signature: '0x1' } }) } }), e, { fetchImpl });
  assert.equal(paid.status, 200);
});
