/**
 * Coinbase Developer Platform request JWTs for the x402 facilitator.
 * Secrets stay in Worker env (CDP_API_KEY_ID, CDP_API_KEY_SECRET). This module
 * never logs them. Ed25519 (current CDP keys) and P-256 (legacy EC PEM) both work.
 * Spec: https://docs.cdp.coinbase.com/get-started/authentication/jwt-authentication
 */

const ECDSA_P256_OID = new Uint8Array([0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07]);
const EC_PUBLIC_OID = new Uint8Array([0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01]);

export class CdpKeyError extends Error {
  constructor() {
    super('CDP API key secret is not a usable Ed25519 or P-256 key.');
    this.name = 'CdpKeyError';
  }
}

function concat(parts) {
  const size = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function derLen(length) {
  if (length < 128) return Uint8Array.of(length);
  if (length < 256) return Uint8Array.of(0x81, length);
  return Uint8Array.of(0x82, (length >> 8) & 0xff, length & 0xff);
}

function derSeq(chunks) {
  const body = concat(chunks);
  return concat([Uint8Array.of(0x30), derLen(body.length), body]);
}

function derOctet(bytes) {
  return concat([Uint8Array.of(0x04), derLen(bytes.length), bytes]);
}

/** Wrap an SEC1 EC private key (BEGIN EC PRIVATE KEY) as PKCS#8 for P-256. */
export function sec1ToPkcs8P256(sec1) {
  const version = Uint8Array.of(0x02, 0x01, 0x00);
  const algorithm = derSeq([EC_PUBLIC_OID, ECDSA_P256_OID]);
  return derSeq([version, algorithm, derOctet(sec1)]);
}

export function b64urlEncode(bytes) {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let bin = '';
  for (const b of data) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function b64urlDecode(text) {
  const pad = String(text).replace(/-/g, '+').replace(/_/g, '/');
  const padded = pad + '='.repeat((4 - (pad.length % 4)) % 4);
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

function pemBytes(pem) {
  const body = pem.replace(/-----BEGIN [^-]+-----/g, '').replace(/-----END [^-]+-----/g, '').replace(/\s+/g, '');
  if (!body) throw new CdpKeyError();
  return b64urlDecode(body);
}

function normalizeSecret(secret) {
  return String(secret || '').replace(/\\n/g, '\n').trim();
}

async function importSigningKey(secret) {
  const text = normalizeSecret(secret);
  if (/BEGIN [A-Z0-9 ]*PRIVATE KEY/.test(text)) {
    let pkcs8 = pemBytes(text);
    if (/BEGIN EC PRIVATE KEY/.test(text)) pkcs8 = sec1ToPkcs8P256(pkcs8);
    try {
      const key = await crypto.subtle.importKey('pkcs8', pkcs8, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
      return { alg: 'ES256', key };
    } catch {
      throw new CdpKeyError();
    }
  }
  let raw;
  try { raw = b64urlDecode(text.replace(/\s+/g, '')); } catch { throw new CdpKeyError(); }
  const seed = raw.length === 64 ? raw.subarray(0, 32) : raw;
  if (seed.length !== 32) throw new CdpKeyError();
  // RFC 8410 PKCS#8. Raw import of an Ed25519 private key is not portable
  // (Node treats a raw Ed25519 key as public-only), so the seed is wrapped.
  const prefix = Uint8Array.from([0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20]);
  const pkcs8 = new Uint8Array(48);
  pkcs8.set(prefix, 0);
  pkcs8.set(seed, 16);
  try {
    const key = await crypto.subtle.importKey('pkcs8', pkcs8, { name: 'Ed25519' }, false, ['sign']);
    return { alg: 'EdDSA', key };
  } catch {
    throw new CdpKeyError();
  }
}

function randomNonce() {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Bearer token bound to one CDP request.
 * `uri` is "METHOD host/path" (host and path joined with a space, no scheme).
 */
export async function cdpJwt({ keyId, keySecret, method, host, path, nowSec = Math.floor(Date.now() / 1000), expiresIn = 120 }) {
  const id = String(keyId || '').trim();
  if (!id || !keySecret || !method || !host || !path) throw new CdpKeyError();
  const { alg, key } = await importSigningKey(keySecret);
  const header = { alg, typ: 'JWT', kid: id, nonce: randomNonce() };
  const claims = {
    sub: id,
    iss: 'cdp',
    aud: ['cdp_service'],
    nbf: nowSec,
    exp: nowSec + expiresIn,
    uri: method.toUpperCase() + ' ' + host + path,
  };
  const signingInput = b64urlEncode(new TextEncoder().encode(JSON.stringify(header))) + '.' + b64urlEncode(new TextEncoder().encode(JSON.stringify(claims)));
  const algorithm = alg === 'EdDSA' ? 'Ed25519' : { name: 'ECDSA', hash: 'SHA-256' };
  const signature = new Uint8Array(await crypto.subtle.sign(algorithm, key, new TextEncoder().encode(signingInput)));
  return signingInput + '.' + b64urlEncode(signature);
}
