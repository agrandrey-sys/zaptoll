import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { handleRequest } from '../src/worker.js';
import { createMemoryD1 } from '../support/d1-mock.js';
import { HOW_TO_PATHS, renderSite } from '../src/site.js';
import { PRICES } from '../src/prices.js';
import { cachedVerdictTrackRecord, resetTrackRecordCache, TRACK_RECORD_JSON, TRACK_RECORD_PATH, verdictTrackRecord } from '../src/track-record.js';

const NOW = Date.UTC(2026, 11, 16, 12, 0, 0);
const ADDRESS = 'TokenAddressThatMustNotAppearInThePublicRecord111';

function insert(db, row) {
  return db.prepare('INSERT INTO verdicts (id, created_at, chain, address, kind, grade, score, price_usd, liquidity_usd, pair_address, pair_chain, pair_liquidity_usd, channel, outcome_24h_json, checked_24h_at, outcome_7d_json, checked_7d_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(row.id, row.created_at, 'solana', ADDRESS, row.kind, row.grade, row.score, row.price_usd, row.liquidity_usd, row.pair_address, 'solana', row.pair_liquidity_usd, 'credits', row.outcome_24h, row.checked_24h, row.outcome_7d ?? null, row.checked_7d ?? null)
    .run();
}

test('track record counts every grade, keeps pair_missing out of rugged, and hides addresses', async () => {
  const db = createMemoryD1();
  const old = NOW - 8 * 86400000;
  await insert(db, { id: 'vd_a', created_at: old, kind: 'token', grade: 'A', score: 90, price_usd: 1, liquidity_usd: 1000, pair_address: 'p1', pair_liquidity_usd: 1000, outcome_24h: JSON.stringify({ status: 'checked', rugged: false, price_change_pct: 4.2 }), checked_24h: old + 86400000, outcome_7d: JSON.stringify({ status: 'checked', rugged: false, price_change_pct: 1 }), checked_7d: NOW });
  await insert(db, { id: 'vd_f', created_at: old, kind: 'token', grade: 'F', score: 10, price_usd: 1, liquidity_usd: 1000, pair_address: 'p2', pair_liquidity_usd: 1000, outcome_24h: JSON.stringify({ status: 'checked', rugged: true, price_change_pct: -95 }), checked_24h: old + 86400000, outcome_7d: JSON.stringify({ status: 'checked', rugged: true, price_change_pct: -99 }), checked_7d: NOW });
  await insert(db, { id: 'vd_b', created_at: old, kind: 'token', grade: 'B', score: 75, price_usd: 1, liquidity_usd: 1000, pair_address: 'p3', pair_liquidity_usd: 1000, outcome_24h: JSON.stringify({ status: 'pair_missing', rugged: null }), checked_24h: old + 86400000 });
  await insert(db, { id: 'vd_w', created_at: old, kind: 'wallet', grade: 'C', score: 60, price_usd: null, liquidity_usd: null, pair_address: null, pair_liquidity_usd: null, outcome_24h: JSON.stringify({ status: 'no_market' }), checked_24h: old + 86400000 });
  await insert(db, { id: 'vd_new', created_at: NOW - 3600000, kind: 'token', grade: 'A', score: 92, price_usd: 2, liquidity_usd: 5000, pair_address: 'p4', pair_liquidity_usd: 5000, outcome_24h: null, checked_24h: null });

  const record = await verdictTrackRecord(db, NOW);
  assert.equal(record.available, true);
  assert.equal(record.sample.thin_24h, true);
  assert.equal(record.totals.logged, 5);
  assert.equal(record.totals.token_verdicts, 4);
  assert.equal(record.totals.other_verdicts, 1);
  assert.equal(record.totals.scored_24h, 2);
  assert.equal(record.totals.rugged_24h, 1);
  assert.equal(record.totals.pair_missing_24h, 1);
  const by = Object.fromEntries(record.by_grade.map((row) => [row.grade, row]));
  assert.equal(by.A.logged, 2);
  assert.equal(by.A.window_24h.scored, 1);
  assert.equal(by.A.window_24h.rugged, 0);
  assert.equal(by.A.window_24h.not_yet_due, 1);
  assert.equal(by.F.window_24h.rugged_rate_pct, 100);
  assert.equal(by.F.window_7d.rugged, 1);
  assert.equal(by.B.window_24h.pair_missing, 1);
  assert.equal(by.B.window_24h.rugged, 0);
  assert.equal(by.B.window_24h.scored, 0);
  assert.equal(by.C.logged, 0);
  assert.equal(by.D.logged, 0);
  assert.match(record.caveats[0], /thin/i);
  assert.equal(JSON.stringify(record).includes(ADDRESS), false);

  resetTrackRecordCache();
  const e = { DB: db };
  const page = await handleRequest(new Request('https://zaptoll.com' + TRACK_RECORD_PATH), e);
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /Token risk check track record/);
  assert.match(html, /thin/i);
  assert.match(html, new RegExp(TRACK_RECORD_JSON));
  assert.equal(html.includes(ADDRESS), false);
  const json = await handleRequest(new Request('https://zaptoll.com' + TRACK_RECORD_JSON), e);
  assert.equal(json.status, 200);
  const body = await json.json();
  assert.equal(body.totals.scored_24h, 2);
  assert.equal(body.totals.rugged_24h, 1);
  assert.equal(JSON.stringify(body).includes(ADDRESS), false);
});

test('an empty track record says so, and a broken table does not invent zeros', async () => {
  const empty = await verdictTrackRecord(createMemoryD1(), NOW);
  assert.equal(empty.available, true);
  assert.equal(empty.totals.logged, 0);
  assert.match(empty.caveats[0], /No verdicts have been logged/);
  const broken = await verdictTrackRecord({ prepare() { throw new Error('missing table'); } }, NOW);
  assert.equal(broken.available, false);
  assert.equal(broken.totals, null);
  assert.match(broken.caveats[0], /does not substitute/);
  resetTrackRecordCache();
  const res = await handleRequest(new Request('https://zaptoll.com' + TRACK_RECORD_JSON), { DB: { prepare() { throw new Error('missing table'); } } });
  assert.equal(res.status, 503);
  assert.equal((await res.json()).available, false);
});

test('cached track record is reused for the same database', async () => {
  resetTrackRecordCache();
  const db = createMemoryD1();
  const first = await cachedVerdictTrackRecord(db, NOW);
  await insert(db, { id: 'vd_late', created_at: NOW - 86400000, kind: 'token', grade: 'F', score: 1, price_usd: 1, liquidity_usd: 1, pair_address: 'p', pair_liquidity_usd: 1, outcome_24h: JSON.stringify({ status: 'checked', rugged: true, price_change_pct: -91 }), checked_24h: NOW });
  const second = await cachedVerdictTrackRecord(db, NOW + 1000);
  assert.equal(second.totals.logged, first.totals.logged);
  resetTrackRecordCache();
  const third = await cachedVerdictTrackRecord(db, NOW + 1000);
  assert.equal(third.totals.rugged_24h, 1);
});

test('how-to pages, sitemap, llms.txt, and the homepage name the searches', () => {
  const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  const phrases = [
    ['/insider-trades-api-for-ai-agents', 'Insider trades API for AI agents', 'insiderTrades'],
    ['/sec-filings-mcp-server', 'SEC filings MCP server', 'records'],
    ['/flood-zone-api', 'Flood zone API', 'floodZone'],
    ['/check-a-solana-token-before-buying', 'Check a Solana token before buying', 'tokenVerdict'],
    ['/company-financials-api-for-ai-agents', 'Company financials API for AI agents', 'companyFinancials'],
    ['/earnings-calendar-api-for-ai-agents', 'Earnings calendar API for AI agents', 'earningsCalendar'],
    ['/wildfire-risk-api', 'Wildfire risk API', 'fireZone'],
  ];
  assert.deepEqual(HOW_TO_PATHS, phrases.map(([path]) => path));
  const sitemap = renderSite('/sitemap.xml').body;
  const llms = renderSite('/llms.txt').body;
  for (const [path, phrase, priceKey] of phrases) {
    assert.ok(html.includes('href="' + path + '">' + phrase), phrase);
    const page = renderSite(path);
    assert.ok(page, path);
    assert.match(page.body, new RegExp('<h1>' + phrase + '</h1>'));
    assert.match(page.body, /tools\/call/);
    assert.match(page.body, /curl -s/);
    assert.match(page.body, new RegExp(PRICES[priceKey].credits + ' credits'));
    assert.match(page.body, /5,000 free credits/);
    assert.match(page.body, /\/v1\/keys/);
    assert.match(page.body, /Honest limits/);
    assert.ok(sitemap.includes(path), path);
    assert.ok(llms.includes(path), path);
  }
  assert.match(renderSite('/check-a-solana-token-before-buying').body, /not financial advice/i);
  assert.match(renderSite('/flood-zone-api').body, /does not resell MLS/i);
  assert.match(renderSite('/sec-filings-mcp-server').body, /zaptoll\.com\/mcp/);
  assert.ok(sitemap.includes(TRACK_RECORD_PATH));
  assert.ok(llms.includes(TRACK_RECORD_PATH));
  assert.ok(html.includes('href="' + TRACK_RECORD_PATH + '">Token risk check track record'));
  assert.match(renderSite('/guides').body, /Insider trades API for AI agents/);
  assert.doesNotMatch(renderSite('/insider-trades-api-for-ai-agents').body, /testimonial|customers love|trusted by \d/i);
});
