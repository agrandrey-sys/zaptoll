import { createHash, randomBytes } from 'node:crypto';

export function newId(prefix) {
  return `${prefix}_${randomBytes(12).toString('base64url')}`;
}

export function newApiKey() {
  const raw = `zt_live_${randomBytes(24).toString('base64url')}`;
  return {
    raw,
    keyHash: hashKey(raw),
    keyPrefix: `${raw.slice(0, 16)}…`,
  };
}

export function hashKey(raw) {
  return createHash('sha256').update(String(raw)).digest('hex');
}

export function stableHash(value) {
  return createHash('sha256').update(stableString(value)).digest('hex');
}

function stableString(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => stableString(item)).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableString(value[key])}`).join(',')}}`;
}
