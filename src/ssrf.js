import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import { BlockList, isIP } from 'node:net';
import { brotliDecompressSync, gunzipSync, inflateSync } from 'node:zlib';
import { HttpError } from './errors.js';

const block = new BlockList();

function add4(subnet, prefix) {
  block.addSubnet(subnet, prefix, 'ipv4');
}
function add6(subnet, prefix) {
  block.addSubnet(subnet, prefix, 'ipv6');
}

add4('0.0.0.0', 8);
add4('10.0.0.0', 8);
add4('100.64.0.0', 10);
add4('127.0.0.0', 8);
add4('169.254.0.0', 16);
add4('172.16.0.0', 12);
add4('192.0.0.0', 24);
add4('192.0.2.0', 24);
add4('192.168.0.0', 16);
add4('198.18.0.0', 15);
add4('198.51.100.0', 24);
add4('203.0.113.0', 24);
add4('224.0.0.0', 3);
add6('::', 128);
add6('::1', 128);
add6('fc00::', 7);
add6('fe80::', 10);
add6('fec0::', 10);
add6('ff00::', 8);
add6('2001:db8::', 32);

const BLOCKED_HOSTS = new Set([
  'localhost',
  'localhost.localdomain',
  'metadata',
  'metadata.google.internal',
  'metadata.google',
]);

export function isBlockedIp(ip) {
  const family = isIP(ip);
  if (family === 0) return true;
  const kind = family === 6 ? 'ipv6' : 'ipv4';
  try {
    return block.check(ip, kind);
  } catch {
    return true;
  }
}

export function normalizeHost(hostname) {
  let host = String(hostname || '').trim().toLowerCase();
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
  host = host.replace(/\.+$/, '');
  return host;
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

export async function defaultResolve(hostname) {
  const looked = await dns.lookup(hostname, { all: true, verbatim: true });
  return looked.map((row) => ({ address: row.address, family: row.family }));
}

export async function validatePublicUrl(rawUrl, { resolveImpl = defaultResolve } = {}) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    throw new HttpError(400, 'invalid_url', 'url is required.');
  }
  if (rawUrl.length > 2048) {
    throw new HttpError(400, 'invalid_url', 'url is too long.');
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
  if (blockedHostname(host)) {
    throw new HttpError(400, 'ssrf_blocked', 'That host is not allowed.');
  }
  const family = isIP(host);
  if (family) {
    if (isBlockedIp(host)) {
      throw new HttpError(400, 'ssrf_blocked', 'URL target is a private, loopback, or link-local address.');
    }
    return { href: url.href, hostname: host, address: host, family };
  }
  let records;
  try {
    records = await resolveImpl(host);
  } catch (err) {
    throw new HttpError(400, 'dns_failed', `Could not resolve ${host}.`);
  }
  if (!Array.isArray(records) || records.length === 0) {
    throw new HttpError(400, 'dns_failed', `Could not resolve ${host}.`);
  }
  for (const record of records) {
    if (!record?.address || isBlockedIp(record.address)) {
      throw new HttpError(400, 'ssrf_blocked', 'URL resolves to a private, loopback, or link-local address.');
    }
  }
  const chosen = records[0];
  return {
    href: url.href,
    hostname: host,
    address: chosen.address,
    family: chosen.family === 6 ? 6 : 4,
  };
}

function decodeBody(buf, encoding) {
  const enc = (encoding || '').toLowerCase();
  if (!enc || enc === 'identity') return buf;
  if (enc.includes('br')) return brotliDecompressSync(buf);
  if (enc.includes('gzip')) return gunzipSync(buf);
  if (enc.includes('deflate')) return inflateSync(buf);
  throw new HttpError(415, 'unsupported_media', `Unsupported content encoding: ${enc}`, { refund: true });
}

export function pinnedFetch(urlString, { pinned, family = 4, headers = {}, timeoutMs = 12000, maxBytes = 1_500_000 } = {}) {
  const u = new URL(urlString);
  const lib = u.protocol === 'https:' ? https : http;
  let hostname = u.hostname;
  if (hostname.startsWith('[') && hostname.endsWith(']')) hostname = hostname.slice(1, -1);
  const pinnedFamily = family === 6 ? 6 : 4;

  return new Promise((resolve, reject) => {
    let settled = false;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };
    const succeed = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };

    const req = lib.request({
      method: 'GET',
      protocol: u.protocol,
      hostname,
      port: u.port || (u.protocol === 'https:' ? 443 : 80),
      path: `${u.pathname}${u.search}`,
      headers: {
        ...headers,
        host: u.host,
        'accept-encoding': 'gzip, deflate, br, identity',
      },
      servername: isIP(hostname) ? undefined : hostname,
      timeout: timeoutMs,
      lookup(_hostname, options, callback) {
        if (typeof options === 'function') {
          callback = options;
          options = {};
        }
        if (options?.all) callback(null, [{ address: pinned, family: pinnedFamily }]);
        else callback(null, pinned, pinnedFamily);
      },
    }, (res) => {
      const responseHeaders = new Headers();
      for (const [key, value] of Object.entries(res.headers)) {
        if (Array.isArray(value)) responseHeaders.set(key, value.join(', '));
        else if (value != null) responseHeaders.set(key, String(value));
      }
      if (res.statusCode >= 300 && res.statusCode < 400) {
        res.resume();
        succeed(new Response(null, { status: res.statusCode, headers: responseHeaders }));
        return;
      }
      const chunks = [];
      let size = 0;
      res.on('data', (chunk) => {
        size += chunk.length;
        if (size > maxBytes) {
          req.destroy();
          fail(new HttpError(413, 'payload_too_large', 'Page is too large.', { refund: true }));
          return;
        }
        chunks.push(chunk);
      });
      res.on('end', () => {
        try {
          const raw = Buffer.concat(chunks);
          const body = decodeBody(raw, res.headers['content-encoding']);
          if (body.length > maxBytes * 2) {
            fail(new HttpError(413, 'payload_too_large', 'Page is too large.', { refund: true }));
            return;
          }
          succeed(new Response(body, { status: res.statusCode || 502, headers: responseHeaders }));
        } catch (err) {
          fail(err instanceof HttpError ? err : new HttpError(502, 'upstream_error', 'Could not decode the page.', { refund: true }));
        }
      });
      res.on('error', (err) => fail(new HttpError(502, 'upstream_error', err.message, { refund: true })));
    });

    req.on('timeout', () => {
      req.destroy();
      fail(new HttpError(504, 'upstream_timeout', 'The origin did not respond in time.', { refund: true }));
    });
    req.on('error', (err) => fail(err instanceof HttpError ? err : new HttpError(502, 'upstream_error', err.message, { refund: true })));
    req.end();
  });
}
