import assert from 'node:assert/strict';
import test from 'node:test';
import { isBlockedIp, validatePublicUrl } from '../src/ssrf.js';

test('blocks private, loopback, link-local, and reserved addresses', () => {
  for (const ip of [
    '127.0.0.1', '127.0.0.8', '10.1.2.3', '192.168.0.5', '172.16.0.1', '172.31.255.255',
    '169.254.169.254', '0.0.0.0', '100.64.1.1', '224.0.0.1', '255.255.255.255',
    '::1', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1', '::ffff:7f00:1',
  ]) {
    assert.equal(isBlockedIp(ip), true, ip);
  }
});

test('allows public addresses', () => {
  for (const ip of ['8.8.8.8', '1.1.1.1', '93.184.216.34', '172.15.0.1', '172.32.0.1', '11.0.0.1']) {
    assert.equal(isBlockedIp(ip), false, ip);
  }
});

test('rejects non-http schemes, credentials, odd ports, and local names', async () => {
  const resolveImpl = async () => [{ address: '93.184.216.34', family: 4 }];
  const blocked = [
    'file:///etc/passwd',
    'gopher://example.com/',
    'http://user:pass@example.com/',
    'http://example.com:22/',
    'http://localhost/',
    'http://localhost:80/',
    'http://metadata.google.internal/computeMetadata/v1/',
    'http://127.0.0.1/',
    'http://127.0.0.1:8080/',
    'http://2130706433/',
    'http://0x7f000001/',
    'http://0177.0.0.1/',
    'http://10.0.0.1/',
    'http://192.168.1.1/',
    'http://172.16.5.4/',
    'http://169.254.169.254/latest/meta-data/',
    'http://[::1]/',
    'http://[fd00::1]/',
    'http://0.0.0.0/',
  ];
  for (const url of blocked) {
    await assert.rejects(() => validatePublicUrl(url, { resolveImpl }), (err) => {
      assert.equal(err.status, 400, url);
      assert.ok(err.code === 'ssrf_blocked' || err.code === 'invalid_url', `${url} -> ${err.code}`);
      return true;
    });
  }
});

test('rejects names that resolve to private or mixed addresses', async () => {
  await assert.rejects(() => validatePublicUrl('http://rebind.test/', {
    resolveImpl: async () => [{ address: '10.0.0.5', family: 4 }],
  }), (err) => err.code === 'ssrf_blocked');
  await assert.rejects(() => validatePublicUrl('https://mixed.test/a', {
    resolveImpl: async () => [
      { address: '93.184.216.34', family: 4 },
      { address: '192.168.0.2', family: 4 },
    ],
  }), (err) => err.code === 'ssrf_blocked');
});

test('accepts a public URL and pins the resolved address', async () => {
  const checked = await validatePublicUrl('https://example.com/docs?q=1', {
    resolveImpl: async (host) => {
      assert.equal(host, 'example.com');
      return [{ address: '93.184.216.34', family: 4 }];
    },
  });
  assert.equal(checked.address, '93.184.216.34');
  assert.equal(checked.family, 4);
  const literal = await validatePublicUrl('https://8.8.8.8/path');
  assert.equal(literal.address, '8.8.8.8');
});
