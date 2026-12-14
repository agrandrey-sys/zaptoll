import { HttpError } from './errors.js';

const V4_RANGES = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 3],
];

const BLOCKED_HOSTS = new Set([
  'localhost',
  'localhost.localdomain',
  'metadata',
  'metadata.google.internal',
  'metadata.google',
]);

function ipv4ToInt(ip) {
  const parts = String(ip).split('.');
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (n > 255) return null;
    value = (value * 256) + n;
  }
  return value >>> 0;
}

function inCidr(ip, base, bits) {
  const left = ipv4ToInt(ip);
  const right = ipv4ToInt(base);
  if (left == null || right == null) return false;
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return (left & mask) === (right & mask);
}

function mappedV4(ip) {
  const lower = ip.toLowerCase();
  if (!lower.startsWith('::ffff:')) return null;
  const rest = lower.slice('::ffff:'.length);
  if (rest.includes('.')) return rest;
  const parts = rest.split(':');
  if (parts.length !== 2) return null;
  const hex = parts.join('');
  if (!/^[0-9a-f]{1,8}$/.test(hex)) return null;
  const n = Number.parseInt(hex, 16);
  return [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
}

export function isBlockedIp(ip) {
  if (!ip) return true;
  if (ipv4ToInt(ip) != null) return V4_RANGES.some(([base, bits]) => inCidr(ip, base, bits));
  const lower = ip.toLowerCase();
  const mapped = mappedV4(lower);
  if (mapped) return isBlockedIp(mapped);
  if (lower === '::' || lower === '::1') return true;
  const head = lower.split(':')[0];
  if (!/^[0-9a-f]{0,4}$/.test(head) && head !== '') return true;
  const first = Number.parseInt(head || '0', 16);
  if (Number.isNaN(first)) return true;
  if ((first & 0xfe00) === 0xfc00) return true;
  if ((first & 0xffc0) === 0xfe80) return true;
  if ((first & 0xff00) === 0xff00) return true;
  if (lower.startsWith('2001:db8:')) return true;
  return false;
}

function normalizeHost(hostname) {
  let host = String(hostname || '').trim().toLowerCase();
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
  return host.replace(/\.+$/, '');
}

function blockedHostname(host) {
  if (!host || host.includes('%')) return true;
  if (BLOCKED_HOSTS.has(host)) return true;
  return (
    host.endsWith('.localhost')
    || host.endsWith('.local')
    || host.endsWith('.internal')
    || host.endsWith('.lan')
    || host.endsWith('.home.arpa')
    || host.endsWith('.localdomain')
    || host.endsWith('.arpa')
  );
}

function isIpLiteral(host) {
  return ipv4ToInt(host) != null || host.includes(':');
}

export async function validateEdgeUrl(rawUrl, { resolveImpl } = {}) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim() || rawUrl.length > 2048) {
    throw new HttpError(400, 'invalid_url', 'url must be an absolute http(s) URL.');
  }
  let url;
  try {
    url = new URL(rawUrl.trim());
  } catch {
    throw new HttpError(400, 'invalid_url', 'url must be an absolute http(s) URL.');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new HttpError(400, 'ssrf_blocked', 'Only http and https URLs are allowed.');
  }
  if (url.username || url.password) {
    throw new HttpError(400, 'ssrf_blocked', 'URLs with credentials are not allowed.');
  }
  const port = url.port ? Number(url.port) : (url.protocol === 'https:' ? 443 : 80);
  if (port !== 80 && port !== 443) {
    throw new HttpError(400, 'ssrf_blocked', 'Only ports 80 and 443 are allowed.');
  }
  const host = normalizeHost(url.hostname);
  if (blockedHostname(host)) throw new HttpError(400, 'ssrf_blocked', 'That host is not allowed.');
  if (isIpLiteral(host)) {
    if (isBlockedIp(host)) {
      throw new HttpError(400, 'ssrf_blocked', 'URL target is a private, loopback, or link-local address.');
    }
    return { href: url.href, hostname: host };
  }
  if (!resolveImpl) throw new HttpError(400, 'dns_failed', `Could not resolve ${host}.`);
  let records;
  try {
    records = await resolveImpl(host);
  } catch {
    throw new HttpError(400, 'dns_failed', `Could not resolve ${host}.`);
  }
  const addresses = (records || []).map((row) => (typeof row === 'string' ? row : row.address)).filter(Boolean);
  if (!addresses.length) throw new HttpError(400, 'dns_failed', `Could not resolve ${host}.`);
  if (addresses.some((address) => isBlockedIp(address))) {
    throw new HttpError(400, 'ssrf_blocked', 'URL resolves to a private, loopback, or link-local address.');
  }
  return { href: url.href, hostname: host };
}

export async function resolveViaDoh(hostname, fetchImpl = globalThis.fetch) {
  async function query(type) {
    const response = await fetchImpl(
      `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(hostname)}&type=${type}`,
      { headers: { accept: 'application/dns-json' } },
    );
    if (!response.ok) throw new Error(`DNS ${type} failed`);
    const body = await response.json();
    // Keep only address records. CNAME rows (type 5) carry a hostname, which isBlockedIp treats as blocked.
    const wanted = type === 'A' ? 1 : 28;
    return (body.Answer || []).filter((row) => row.type == null || row.type === wanted).map((row) => row.data).filter(Boolean);
  }
  const [v4, v6] = await Promise.all([query('A'), query('AAAA')]);
  return [...v4, ...v6];
}
