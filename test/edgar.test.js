import assert from 'node:assert/strict';
import test from 'node:test';
import { shapeEntity } from '../src/edgar.js';
import { SUBMISSION } from '../support/helpers.js';

test('shapeEntity keeps 10-K, 10-Q, 8-K, and Form 4 filings', () => {
  const entity = shapeEntity(SUBMISSION);
  assert.equal(entity.provider, 'sec_edgar');
  assert.equal(entity.entity_id, '0000320193');
  assert.equal(entity.name, 'Apple Inc.');
  assert.equal(entity.industry.sic, '3571');
  assert.equal(entity.industry.sic_description, 'Electronic Computers');
  assert.deepEqual(entity.addresses[0].lines[0], 'One Apple Park Way');
  assert.ok(entity.identifiers.some((item) => item.type === 'ein' && item.value === '942404110'));
  const forms = entity.filings.map((filing) => filing.form);
  assert.deepEqual(forms, ['8-K', '4', '10-Q', '10-K']);
  assert.match(entity.filings.at(-1).url, /\/Archives\/edgar\/data\/320193\/000032019323000106\/a10k\.htm$/);
});
