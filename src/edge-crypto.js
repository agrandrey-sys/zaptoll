const textEncoder = new TextEncoder();

export function randomBase64Url(bytes) {
  const buffer = new Uint8Array(bytes);
  crypto.getRandomValues(buffer);
  let binary = '';
  for (const value of buffer) binary += String.fromCharCode(value);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

export function newEdgeId(prefix) {
  return `${prefix}_${randomBase64Url(12)}`;
}

export async function sha256Hex(value) {
  const digest = await crypto.subtle.digest('SHA-256', textEncoder.encode(String(value)));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function newEdgeApiKey() {
  const raw = `zt_live_${randomBase64Url(24)}`;
  return {
    raw,
    keyHash: await sha256Hex(raw),
    keyPrefix: `${raw.slice(0, 16)}…`,
  };
}

function stableString(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => stableString(item)).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableString(value[key])}`).join(',')}}`;
}

export async function fingerprintHash(value) {
  return sha256Hex(stableString(value));
}

function hexToBytes(hex) {
  const clean = String(hex).trim().toLowerCase();
  if (!/^[0-9a-f]+$/.test(clean) || clean.length % 2 !== 0) return null;
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i += 1) out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function timingSafeEqualBytes(left, right) {
  if (!left || !right || left.length !== right.length) return false;
  let diff = 0;
  for (let i = 0; i < left.length; i += 1) diff |= left[i] ^ right[i];
  return diff === 0;
}

/**
 * Stripe-style timestamped HMAC using Web Crypto.
 * Header: t=<unix>,v1=<hex hmac sha256 of `${t}.${rawBody}`>
 */
export async function verifyTimestampedHmacWeb(rawBody, header, secret, { toleranceSec = 300, now = Date.now() } = {}) {
  if (!secret || !header || rawBody == null) return false;
  let timestamp = '';
  const signatures = [];
  for (const piece of String(header).split(',')) {
    const idx = piece.indexOf('=');
    if (idx === -1) continue;
    const key = piece.slice(0, idx).trim();
    const value = piece.slice(idx + 1).trim();
    if (key === 't') timestamp = value;
    if (key === 'v1' && value) signatures.push(value);
  }
  const stamp = Number(timestamp);
  if (!timestamp || !signatures.length || !Number.isFinite(stamp)) return false;
  if (Math.abs(now / 1000 - stamp) > toleranceSec) return false;
  const key = await crypto.subtle.importKey(
    'raw',
    textEncoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const mac = await crypto.subtle.sign('HMAC', key, textEncoder.encode(`${timestamp}.${rawBody}`));
  const expected = new Uint8Array(mac);
  return signatures.some((sig) => timingSafeEqualBytes(expected, hexToBytes(sig)));
}
