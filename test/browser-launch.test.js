import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openBrowser } from '../src/premium.js';

function fakePuppeteer({ failures = 0, idle = [] } = {}) {
  const calls = { launch: 0, connect: 0, launchArgs: [] };
  return {
    calls,
    async sessions() { return idle; },
    async connect(_binding, id) { calls.connect += 1; return { id }; },
    async launch(binding, opts) {
      calls.launch += 1;
      calls.launchArgs.push(opts);
      if (calls.launch <= failures) throw new Error('429 rate limit');
      return { id: 'fresh' };
    },
  };
}

test('openBrowser launches without keep_alive', async () => {
  const p = fakePuppeteer();
  const browser = await openBrowser(p, {}, [1, 1]);
  assert.equal(browser.id, 'fresh');
  assert.equal(p.calls.launchArgs[0], undefined);
});

test('openBrowser retries the launch when the rate limit is hit', async () => {
  const p = fakePuppeteer({ failures: 2 });
  const browser = await openBrowser(p, {}, [1, 1, 1]);
  assert.equal(browser.id, 'fresh');
  assert.equal(p.calls.launch, 3);
});

test('openBrowser gives up after the retry window', async () => {
  const p = fakePuppeteer({ failures: 10 });
  await assert.rejects(() => openBrowser(p, {}, [1, 1]), /rate limit/);
  assert.equal(p.calls.launch, 3);
});

test('openBrowser reuses an idle leftover session', async () => {
  const p = fakePuppeteer({ idle: [{ sessionId: 's1' }] });
  const browser = await openBrowser(p, {}, [1]);
  assert.equal(browser.id, 's1');
  assert.equal(p.calls.launch, 0);
});
