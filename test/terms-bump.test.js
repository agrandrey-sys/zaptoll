import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bumpTermsVersion, longDate } from '../scripts/bump-terms-version.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (f) => readFileSync(path.join(root, f), 'utf8');

test('the Terms publish step bumps version, /terms date and the homepage button together (in memory only)', () => {
  const files = { terms: read('src/terms.js'), site: read('src/site.js'), home: read('public/index.html') };
  const out = bumpTermsVersion(files, '2027-01-05', { privacy: true });
  assert.match(out.terms, /export const TERMS_VERSION = '2027-01-05';/);
  assert.match(out.site, /Last updated January 5, 2027\. These terms/);
  assert.match(out.site, /Last updated January 5, 2027\. ZapToll is a prepaid/);
  assert.match(out.home, /data-terms-version="2027-01-05"/);
  assert.equal(longDate('2026-12-20'), 'December 20, 2026');
  assert.throws(() => longDate('12/20/2026'));
  // The real files are untouched by the in-memory bump: the published version is still in place.
  assert.match(read('src/terms.js'), /export const TERMS_VERSION = '2026-12-16';/);
});
