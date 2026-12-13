import { createHmac } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app.js';

export const HTML_FIXTURE = `<!doctype html>
<html><head>
  <title>Acme &amp; Co</title>
  <meta name="description" content="Widgets &amp; things">
  <style>.secret{color:red}</style>
  <script>var leaked = 1;</script>
</head><body>
  <nav>Skip this navigation</nav>
  <article>
    <h1>Hello World</h1>
    <p>A clean paragraph about widgets, documentation, and the public web reader.</p>
    <p>See the <a href="/docs">Docs</a> for more.</p>
    <ul><li>One</li><li>Two</li></ul>
  </article>
  <footer>copyright footer</footer>
</body></html>`;

export const TICKERS = {
  0: { cik_str: 320193, ticker: 'AAPL', title: 'Apple Inc.' },
  1: { cik_str: 789019, ticker: 'MSFT', title: 'MICROSOFT CORP' },
};

export const SUBMISSION = {
  cik: '320193',
  name: 'Apple Inc.',
  sic: '3571',
  sicDescription: 'Electronic Computers',
  tickers: ['AAPL'],
  exchanges: ['Nasdaq'],
  ein: '942404110',
  stateOfIncorporationDescription: 'CA',
  fiscalYearEnd: '0926',
  addresses: {
    business: {
      street1: 'One Apple Park Way',
      city: 'Cupertino',
      stateOrCountry: 'CA',
      zipCode: '95014',
    },
  },
  filings: {
    recent: {
      form: ['8-K', '4', '10-Q', 'S-1', '10-K'],
      filingDate: ['2024-11-01', '2024-10-02', '2024-08-02', '2024-01-01', '2023-11-03'],
      accessionNumber: [
        '0000320193-24-000100',
        '0000320193-24-000090',
        '0000320193-24-000080',
        '0000320193-24-000070',
        '0000320193-23-000106',
      ],
      primaryDocument: ['a8k.htm', 'form4.xml', 'a10q.htm', 's1.htm', 'a10k.htm'],
      primaryDocDescription: ['Current report', 'Statement of changes', 'Quarterly', 'Registration', 'Annual report'],
    },
  },
};

export function mockUpstream(url) {
  const parsed = new URL(url);
  if (parsed.hostname === 'api.exchange.coinbase.com') {
    const product = decodeURIComponent(parsed.pathname.split('/')[2] || '');
    const symbol = product.replace('-USD', '');
    const prices = { BTC: 100, ETH: 10, SOL: 1 };
    if (!prices[symbol]) return new Response('missing', { status: 404 });
    const last = prices[symbol];
    return Response.json({
      open: String(last - 1),
      high: String(last + 1),
      low: String(last - 2),
      last: String(last),
      volume: '5',
    });
  }
  if (parsed.hostname === 'www.sec.gov') return Response.json(TICKERS);
  if (parsed.hostname === 'data.sec.gov') return Response.json(SUBMISSION);
  if (parsed.hostname === 'api.stripe.com') {
    return Response.json({ id: 'cs_test_123', url: 'https://checkout.stripe.test/c/cs_test_123' });
  }
  return new Response(`unexpected ${parsed.hostname}`, { status: 500 });
}

export function publicResolve(hostname) {
  if (hostname === 'rebind.test') return [{ address: '10.0.0.5', family: 4 }];
  if (hostname === 'mixed.test') {
    return [
      { address: '93.184.216.34', family: 4 },
      { address: '192.168.1.9', family: 4 },
    ];
  }
  return [{ address: '93.184.216.34', family: 4 }];
}

export async function startApp(overrides = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'zaptoll-'));
  const dbPath = path.join(dir, 'test.sqlite');
  const app = createApp({
    dbPath,
    sandboxTopup: true,
    testMode: true,
    starterCredits: 5000,
    rateLimitPerMin: 1000,
    keyCreatePerHour: 1000,
    secUserAgent: 'ZapToll Test admin@zaptoll.com',
    upstreamFetch: mockUpstream,
    resolveImpl: publicResolve,
    pageFetch: async () => new Response(HTML_FIXTURE, {
      status: 200,
      headers: { 'content-type': 'text/html; charset=utf-8' },
    }),
    ...overrides,
  });
  const server = createServer((req, res) => {
    app.handle(req, res).catch((err) => {
      if (!res.headersSent) {
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { message: err.message } }));
      }
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    app,
    base: `http://127.0.0.1:${port}`,
    dbPath,
    async close() {
      await new Promise((resolve) => server.close(resolve));
      try { app.close(); } catch { /* closed */ }
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

export async function issueKey(base, label = 'test') {
  const response = await fetch(`${base}/v1/keys`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ label }),
  });
  const body = await response.json();
  if (!response.ok) throw new Error(`issue key ${response.status} ${JSON.stringify(body)}`);
  return body;
}

export function bearer(apiKey, extra = {}) {
  return {
    authorization: `Bearer ${apiKey}`,
    'content-type': 'application/json',
    ...extra,
  };
}

export function signBody(secret, raw, timestamp = Math.floor(Date.now() / 1000)) {
  const digest = createHmac('sha256', secret).update(`${timestamp}.${raw}`).digest('hex');
  return `t=${timestamp},v1=${digest}`;
}
