import assert from 'node:assert/strict';
import test from 'node:test';
import { htmlToDocument } from '../src/reader.js';
import { HTML_FIXTURE } from '../support/helpers.js';

test('htmlToDocument strips chrome and emits markdown', () => {
  const doc = htmlToDocument(HTML_FIXTURE, 'https://example.com/page');
  assert.equal(doc.title, 'Acme & Co');
  assert.equal(doc.description, 'Widgets & things');
  assert.match(doc.markdown, /# Hello World/);
  assert.match(doc.markdown, /\[Docs\]\(https:\/\/example\.com\/docs\)/);
  assert.match(doc.markdown, /- One/);
  assert.match(doc.markdown, /- Two/);
  assert.doesNotMatch(doc.markdown, /Skip this navigation/);
  assert.doesNotMatch(doc.markdown, /copyright footer/);
  assert.doesNotMatch(doc.markdown, /leaked/);
  assert.doesNotMatch(doc.markdown, /\.secret/);
  assert.equal(doc.links[0].href, 'https://example.com/docs');
});
