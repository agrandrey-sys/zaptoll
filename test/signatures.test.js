import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import test from 'node:test';
import { verifyTimestampedHmac } from '../src/signatures.js';

const secret = 'whsec_test';
const raw = '{"id":"evt_1","amount":5}';
const now = 1_700_000_000_000;

function header(body, timestamp, key = secret) {
  const digest = createHmac('sha256', key).update(`${timestamp}.${body}`).digest('hex');
  return `t=${timestamp},v1=${digest}`;
}

test('accepts a fresh timestamped HMAC and rejects tampering', () => {
  const stamp = String(now / 1000);
  assert.equal(verifyTimestampedHmac(raw, header(raw, stamp), secret, { now }), true);
  assert.equal(verifyTimestampedHmac(`${raw} `, header(raw, stamp), secret, { now }), false);
  assert.equal(verifyTimestampedHmac(raw, header(raw, stamp, 'other'), secret, { now }), false);
  assert.equal(verifyTimestampedHmac(raw, header(raw, '1000'), secret, { now }), false);
  assert.equal(verifyTimestampedHmac(raw, '', secret, { now }), false);
  assert.equal(verifyTimestampedHmac(raw, header(raw, stamp), '', { now }), false);
});
