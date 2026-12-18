# ZapToll

**The data toolbox for finance and real estate AI agents, over MCP and REST: 30 pay-per-call tools for pre-trade crypto token risk grades, insider trades, earnings dates, stocks, crypto, company financials, SEC filings, economic data, FX, weather, flood and fire zones, property risk, insurance estimates, demographics and the web, plus Slipcheck receipt checks (a risk score for one receipt image, $0.03) and Fieldpanel synthetic customer panels (120, 360 or 960 personas, $5, $12 or $25).** Operated by Northwest Enterprises Inc. One API key, prepaid credits, no subscription. Every new key starts with **$5 in free credits** and needs no card.

- Website: [zaptoll.com](https://zaptoll.com)
- Remote MCP endpoint (Streamable HTTP): `https://api.zaptoll.com/mcp`
- MCP Registry: `com.zaptoll/mcp`
- Glama: <https://glama.ai/mcp/connectors/com.zaptoll/mcp>

[![ZapToll MCP connector](https://glama.ai/mcp/connectors/com.zaptoll/mcp/badges/score.svg)](https://glama.ai/mcp/connectors/com.zaptoll/mcp)

<a href="https://glama.ai/mcp/servers/agrandrey-sys/zaptoll">
  <img width="380" height="200" src="https://glama.ai/mcp/servers/agrandrey-sys/zaptoll/badges/card.svg" alt="agrandrey-sys/zaptoll MCP server" />
</a>

Glama server listing: <https://glama.ai/mcp/servers/agrandrey-sys/zaptoll>

On Glama you can browse the tools, check the quality score, and try the server in the browser with the MCP Inspector.

## Tools

| MCP tool | Price | What it does |
| --- | --- | --- |
| `web_read` | 5 credits ($0.005) | Fetch a public URL and return Markdown, title, description, links and word count |
| `web_search` | 10 credits ($0.01) | Search the web: up to 10 results with title, URL and snippet |
| `stock_quote` | 3 credits ($0.003) | Delayed US stock quotes for up to 5 tickers: price, change, day high/low, volume, timestamp |
| `market_pulse` | 3 credits ($0.003) | USD prices for BTC, ETH, SOL or any Coinbase pair, plus an optional SEC ticker snapshot |
| `records_entity` | 10 credits ($0.01) | Look up an SEC filer by name, CIK or ticker: addresses, SIC, recent 10-K / 10-Q / 8-K / Form 4 |
| `page_screenshot` | 5 credits ($0.005) | Render a public page in a real browser and return a JPEG or PNG screenshot |
| `pdf_extract` | 20 credits ($0.02) | Download a public PDF (up to 10 MB) and return its text as Markdown, by page, with metadata |
| `property_lookup` | 50 credits ($0.05) | US address check: normalized address, coordinates, county and census tract, FEMA flood zone, census neighborhood home value / rent / income |
| `crypto_quote` | 3 credits ($0.003) | Coinbase crypto quotes for up to 10 coins: price, bid, ask, 24h change, high, low, volume |
| `company_financials` | 10 credits ($0.01) | SEC XBRL financials by year or quarter: revenue, net income, operating income, EPS, cash flow, free cash flow, assets, liabilities, equity, cash |
| `sec_search` | 10 credits ($0.01) | Full-text search of SEC EDGAR filings since 2001, with form, date and document links |
| `economic_indicator` | 3 credits ($0.003) | FRED series: fed funds, prime, Treasury yields, 10y-2y spread, mortgage rates (Freddie Mac), CPI, core CPI, PCE, unemployment, payrolls, jobless claims, GDP, housing starts, retail sales |
| `fx_rate` | 3 credits ($0.003) | ECB reference exchange rates for about 30 currencies, latest or historical since 1999 |
| `weather_forecast` | 3 credits ($0.003) | National Weather Service forecast and active alerts for a US address or coordinates |
| `flood_zone` | 10 credits ($0.01) | FEMA flood zone, special flood hazard area, base flood elevation and plain-English meaning |
| `fire_zone` | 10 credits ($0.01) | FEMA National Risk Index wildfire rating (all states) plus CAL FIRE Fire Hazard Severity Zone (2025 maps) in California |
| `property_risk` | 20 credits ($0.02) | FEMA National Risk Index: overall risk and 18 hazard ratings for the census tract, plus flood zone and CAL FIRE zone |
| `insurance_estimate` | 25 credits ($0.025) | Estimated homeowners, renters and flood insurance cost range (an estimate, never a quote) from NAIC state averages, FEMA hazards and real NFIP policy costs in the ZIP |
| `area_demographics` | 10 credits ($0.01) | Census ACS figures for a ZIP, county or state: population, age, income, poverty, unemployment, education, home value, rent, vacancy |
| `insider_trades` | 10 credits ($0.01) | Insider buys and sells from SEC Form 4 filings, for one ticker or market-wide (buys_only for open-market purchases): who, role, shares, price, value, 10b5-1 flag |
| `earnings_calendar` | 5 credits ($0.005) | Past earnings release dates (SEC 8-K Item 2.02) and an estimated next earnings date for up to 5 tickers |
| `building_permits` | 5 credits ($0.005) | New housing units permitted by county, metro or city (Census Building Permits Survey): latest month, year to date, change from last year |
| `zip_housing_trends` | 5 credits ($0.005) | FHFA home price index for the ZIP area plus Census home value and rent trends over 5 and 10 years |
| `page_read` | 2 credits ($0.002) | Cheapest page reader: title and main text as Markdown, robots.txt respected, no links list |
| `token_verdict` | 20 credits ($0.02) | Pre-trade risk grade A to F for a Solana or EVM token or wallet, with plain reasons and a list of checks that could not run. A risk signal, not financial advice or a guarantee |
| `slipcheck` | 10 credits ($0.01), Launch price through Jan 1, 2027 | Slipcheck: check one receipt image (JPEG, PNG, GIF or BMP, max 8 MB). Returns a risk score 0-100, a label and machine-readable reasons. An indicator, not a fraud verdict. Paid through ZapToll at `POST https://zaptoll.com/v1/slipcheck` |
| `customer_panel_test_120` | 2,000 credits ($2), Launch price through Jan 1, 2027 | Fieldpanel: 120 synthetic customers react to a headline pair, ad text, landing page, video link or price. Personas are synthetic, not real shoppers. Measured only on headline pairs |
| `customer_panel_test_360` | 5,000 credits ($5), Launch price through Jan 1, 2027 | Fieldpanel: the same panel test with 360 synthetic personas |
| `customer_panel_test_960` | 10,000 credits ($10), Launch price through Jan 1, 2027 | Fieldpanel: the same panel test with 960 synthetic personas |
| `wallet_balance` | free | Read the credit balance of your key |

All data sources are free public sources (SEC, FRED, ECB, NWS, FEMA, CAL FIRE, US Census, FHFA, Coinbase); each result names its source. 1 credit = $0.001. Calls that fail upstream are refunded. If your balance is too low the call returns `402 Payment Required` and nothing is charged. Top up by card (Stripe) or with USDC on Solana.

## Try it free, then connect in a minute

Get a key in one line (no account, no card, $1 of credits):

```bash
curl -s -X POST https://zaptoll.com/v1/keys
```

Every tool with input, a real sample output, price and measured time: [zaptoll.com/capabilities](https://zaptoll.com/capabilities). Daily agent workflows and their cost per run are on the same page.

- **Live demo, no key:** the homepage [zaptoll.com/#demo](https://zaptoll.com/#demo) runs four real tools (stock quote, crypto price, web search, property check). Limits: 5 tries per visitor per day, plus a small daily cap for everyone. The same thing over HTTP: `POST https://zaptoll.com/v1/demo` with `{"tool":"stock_quote","arguments":{"tickers":"NVDA"}}`, and `GET /v1/demo/status` for tries left.
- **Free key:** `POST https://zaptoll.com/v1/keys` returns a key with **$1 (1,000 credits, about 100 searches), no card, no signup** (Launch price through Jan 1, 2027).
- **Connect (copy and paste):**
  - Claude Code: `claude mcp add --transport http zaptoll https://zaptoll.com/mcp --header "Authorization: Bearer YOUR_KEY"`
  - Claude Desktop: `mcp-remote` config, shown on the homepage with your key filled in
  - Cursor: one-click "Add to Cursor" deeplink on the homepage, or `.cursor/mcp.json` below
  - OpenAI API: Responses API `mcp` tool with an `Authorization` header. The ChatGPT app connector screen needs OAuth, which ZapToll does not offer yet.
- **Guides with real sample output:** [stock research agent](https://zaptoll.com/stock-research-agent), [property due-diligence agent](https://zaptoll.com/property-due-diligence-agent).
- **For agents and crawlers:** [/llms.txt](https://zaptoll.com/llms.txt), [/llms-full.txt](https://zaptoll.com/llms-full.txt) (every tool, arguments, prices, sample calls), [/.well-known/mcp.json](https://zaptoll.com/.well-known/mcp.json), [/.well-known/mcp/server-card.json](https://zaptoll.com/.well-known/mcp/server-card.json) (with the tool list and input schemas, for Smithery), [/openapi.json](https://zaptoll.com/openapi.json). The MCP `initialize` reply includes plain instructions on which tool to pick and how to get a free key.

## Guides

- [Build a daily stock and crypto watchlist agent over MCP](docs/guides/stock-watchlist-agent-mcp.md) ([web version](https://zaptoll.com/guides/stock-watchlist-agent-mcp)): raw MCP calls, a 50-line Python client, Claude Code and Cursor setup
- [Build a stock research agent](https://zaptoll.com/stock-research-agent)
- [Build a property due-diligence agent](https://zaptoll.com/property-due-diligence-agent)

## Quick start

1. Get a key (includes $1 free credits):

```bash
curl -s https://api.zaptoll.com/v1/keys \
  -H 'content-type: application/json' \
  -d '{"label":"my-agent"}'
```

The raw `zt_live_...` key is shown once. Keep it private.

2. Add ZapToll to your MCP client.

**Cursor** (`~/.cursor/mcp.json`):

```json
{
  "mcpServers": {
    "zaptoll": {
      "url": "https://api.zaptoll.com/mcp",
      "headers": { "Authorization": "Bearer zt_live_YOUR_KEY" }
    }
  }
}
```

**Claude Code**:

```bash
claude mcp add --transport http zaptoll https://api.zaptoll.com/mcp \
  --header "Authorization: Bearer zt_live_YOUR_KEY"
```

**Claude Desktop** (via the `mcp-remote` bridge, in `claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "zaptoll": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "https://api.zaptoll.com/mcp",
               "--header", "Authorization: Bearer ${ZAPTOLL_API_KEY}"],
      "env": { "ZAPTOLL_API_KEY": "zt_live_YOUR_KEY" }
    }
  }
}
```

3. Ask your agent to read a page, check the BTC price, or look up an SEC filer.

REST is available too: `GET /v1/pricing`, `GET /v1/usage`, and the OpenAPI spec at <https://api.zaptoll.com/openapi.json>.

## Pay per call with x402 (token_verdict)

How `token_verdict` gets EVM market data: DexScreener first; if DexScreener is unavailable or has no data, liquidity is read straight from DEX pool contracts on-chain (Uniswap v2/v3, SushiSwap, PancakeSwap, QuickSwap, Aerodrome) and priced with Coinbase. Each EVM token also gets a sell simulation (an `eth_call` only, nothing is sent): a throwaway wallet is given a small balance through a state override, and we check whether a transfer into the trading pool, the first step of a sell, is blocked while a normal transfer works. It does not measure the sell tax.

`token_verdict` can also be paid per request with [x402](https://x402.org), no API key: $0.02 in USDC on Base or Solana. The 402 response lists the networks that are ready right now; if none is ready the endpoint answers 503 and you can use an API key instead.

```bash
curl -i "https://zaptoll.com/x402/token-verdict?address=JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN&chain=solana"
# HTTP 402 with a PAYMENT-REQUIRED header (x402 v2) and a v1-style JSON body.
# An x402 client signs the USDC payment and retries with PAYMENT-SIGNATURE (v2) or X-PAYMENT (v1).
```

When `CDP_API_KEY_ID` and `CDP_API_KEY_SECRET` are set, the payment is verified and settled through the Coinbase CDP facilitator (`https://api.cdp.coinbase.com/platform/v2/x402`), and the 402 response includes Bazaar discovery metadata so the endpoint can be listed. If those secrets are missing, or the secret cannot sign a CDP request, settlement stays on the PayAI facilitator and the 402 body is unchanged. If the verdict fails, the payment is not settled.
token_verdict is a risk signal only: not financial advice, not a recommendation and not a guarantee.

### x402 conformance

[![Tested with x402-conformance](https://img.shields.io/badge/tested%20with-x402--conformance-2ea44f)](https://github.com/atsp-protocol/x402-conformance)

The x402 route is checked with the open [x402-conformance](https://github.com/atsp-protocol/x402-conformance) suite in url mode: unpaid requests only against `https://api.zaptoll.com/x402/token-verdict`, weekly and on demand. `https://api.zaptoll.com/.well-known/x402` lists the paid route, its live terms and this repository. Every response, 402s included, carries `Strict-Transport-Security`.

**Consent:** ZapToll (Northwest Enterprises Inc) agrees to be listed in the x402-conformance matrix and adoption list, to its results being published under the matrix data licence (CC BY 4.0), to showing the badge, and to unpaid live checks (GET and HEAD) of the route above. Matrix row slug: `zaptoll`.

## Topping up

- **Card:** `POST /v1/billing/stripe/checkout` with `{"amount_usd": 5, "terms_accepted": "2026-12-16"}` returns a Stripe Checkout link ($0.50 to $500). `terms_accepted` must be the current [Terms](https://zaptoll.com/terms) version.
- **USDC on Solana:** `GET /v1/billing/usdc` returns the deposit address and a memo to include. Credits land within about a minute.

## License

MIT. See [LICENSE](LICENSE).

---

# Self-hosting and development

This repository is the full server behind the hosted service (Cloudflare Workers + D1, or Node + SQLite).

Pay-per-call tools for AI agents. Live at [zaptoll.com](https://zaptoll.com) and [zaptoll.ai](https://zaptoll.ai). One API key, one micro-credit balance, no monthly minimum.

1 credit = **$0.001**. A new key starts with **1,000 credits ($1.00)** ($1 free to start, Launch price through Jan 1, 2027). Calls that fail upstream are refunded. Calls you cannot afford return **402 Payment Required** and do not touch the balance.

| Tool | Price | What you get |
| --- | --- | --- |
| `POST /v1/web/read` | 5 credits · $0.005 | Public URL → Markdown, title, description, links, word count |
| `GET /v1/web/search` | 10 credits · $0.01 | Web search: title, URL, snippet for up to 10 results |
| `GET /v1/stocks/quote` | 3 credits · $0.003 | Delayed US quotes for up to 5 tickers |
| `GET /v1/market/pulse` | 3 credits · $0.003 | BTC/ETH/SOL (or any Coinbase USD pair) and an optional SEC ticker snapshot |
| `GET /v1/records/entity` | 10 credits · $0.01 | SEC filer: address, SIC, recent 10-K / 10-Q / 8-K / Form 4 |
| `POST /v1/web/screenshot` | 5 credits · $0.005 | Real-browser screenshot (`url`, optional `width`, `height`, `full_page`, `format`) as `image_base64` |
| `POST /v1/pdf/extract` | 20 credits · $0.02 | Public PDF (≤10 MB) → Markdown by page, page count, metadata |
| `GET /v1/property/lookup` | 50 credits · $0.05 | `?address=` → normalized address, lat/lon, county, tract, FEMA flood zone, ACS neighborhood figures |

Upstream data: the page itself, Coinbase Exchange, CoinGecko as a fallback, SEC EDGAR, Yahoo Finance chart data for stock quotes (keyless; Finnhub is the optional fallback), and a pluggable search provider (see below). Quotes are delayed up to 15 minutes and are not investment advice.

### Search and quote providers

Both tools pick a provider from the environment (Worker secrets on Cloudflare), so no code change is needed to switch:

| Variable | Used by | Notes |
| --- | --- | --- |
| `TAVILY_API_KEY` | `web_search` | Tavily free plan, 1,000 searches a month, no card |
| `SERPER_API_KEY` | `web_search` | Serper free credits |
| `BRAVE_API_KEY` | `web_search` | Brave Search API |
| `SEARCH_PROVIDERS` | `web_search` | Optional order, for example `tavily,serper,brave` |
| `FINNHUB_API_KEY` | `stock_quote` | Optional fallback when Yahoo Finance is unavailable (free key, no volume) |
| `STOCK_PROVIDERS` | `stock_quote` | Optional order, for example `yahoo,finnhub` |

### Premium tools

- `page_screenshot` uses Cloudflare Browser Rendering through the Worker binding `BROWSER` (bundled `@cloudflare/puppeteer` in `src/vendor/`). Idle browser sessions are reused. If the browser is busy the call is refunded with `browser_busy`.
- `pdf_extract` uses the Workers AI binding `AI` (`toMarkdown`, free for PDFs). Files over 10 MB, non-PDFs, and unreadable files are refunded.
- `property_lookup` uses public-domain US data: the Census Geocoder, Census ACS 5-year estimates (`CENSUS_API_KEY`, free key; optional `ACS_YEAR`, default 2024), and the FEMA National Flood Hazard Layer. It does not include parcel facts (owner, beds, baths, sale history, valuation). This product uses the Census Bureau Data API but is not endorsed or certified by the Census Bureau.

These three run on the Cloudflare Worker. The local Node server lists their prices but does not serve them.

With no search key set, `web_search` falls back to the keyless Wikipedia index and says so in the response. Quotes are cached for 30 seconds and searches for 60 seconds. A call that finds nothing or whose provider fails is refunded.

## Run it

Node.js 22.13 or newer. No npm dependencies.

```bash
npm test
npm start
```

Open http://localhost:8787 . **Generate instant API key** stores the key in the browser, shows the live balance, and the playground spends credits against the three tools. **Add $5.00 sandbox credits** tops the wallet up without Stripe or a wallet.

Production on Cloudflare Workers + D1 (custom domains `zaptoll.com` and `api.zaptoll.com`) is in [DEPLOY.md](DEPLOY.md). `npm test` covers both the Node server and the Worker.

```bash
curl -s http://127.0.0.1:8787/v1/keys \
  -H 'content-type: application/json' \
  -d '{"label":"local"}'
```

```bash
curl -s http://127.0.0.1:8787/v1/web/read \
  -H "authorization: Bearer zt_live_..." \
  -H 'content-type: application/json' \
  -d '{"url":"https://example.com"}'

curl -s "http://127.0.0.1:8787/v1/market/pulse?assets=BTC,ETH,SOL&ticker=AAPL" \
  -H "authorization: Bearer zt_live_..."

curl -s "http://127.0.0.1:8787/v1/records/entity?q=Apple%20Inc" \
  -H "authorization: Bearer zt_live_..."
```

`npm run smoke` hits a running server (live example.com, Coinbase, and EDGAR) and prints the balance after each call.

The ledger is `GET /v1/usage`. Every row has a timestamp, endpoint, HTTP status, latency, credits charged, and balance after. Starter grants and top-ups show a negative `credits_charged` (credits added). Pricing and the machine-readable spec are `GET /v1/pricing` and `GET /openapi.json`.

Send `Idempotency-Key` on a metered call to make a retry free. Reusing the key with a different body returns 409.

## MCP

From a checkout, drop this into Cursor or Claude Desktop (`mcp.json`). Paths can be absolute.

```json
{
  "mcpServers": {
    "zaptoll": {
      "command": "node",
      "args": ["./mcp/server.js"],
      "env": {
        "ZAPTOLL_API_KEY": "zt_live_...",
        "ZAPTOLL_BASE_URL": "http://127.0.0.1:8787"
      }
    }
  }
}
```

Tools: `web_read`, `web_search`, `stock_quote`, `market_pulse`, `records_entity`, `page_screenshot`, `pdf_extract`, `property_lookup`, and `wallet_balance` (free). The same file is `npm run mcp`. A copy lives at `mcp/example.json`.

## Environment

token_verdict and x402 (1.5.0): `SOLANA_RPC_URL` (secret, Solana RPC used for verdicts and the USDC watcher), `X402_PAY_TO` (optional, defaults to `USDC_SOLANA_DEPOSIT_ADDRESS`), `X402_PAY_TO_BASE` (optional 0x address that receives Base USDC; turns on the Base option), `X402_SOLANA` (`auto` by default: offer Solana only once the payTo USDC token account exists; `on`/`off` force it), `X402_FACILITATOR_URL` (PayAI URL, used only when CDP keys are absent; default `https://facilitator.payai.network`), `X402_ENABLED` (default on), `CDP_API_KEY_ID` and `CDP_API_KEY_SECRET` (optional secrets; when both are set and the secret can sign, x402 verify/settle use the Coinbase CDP facilitator and the 402 advertises Bazaar discovery metadata; when they are absent, PayAI is unchanged), `METRICS_TOKEN_SHA256` (secret, SHA-256 of the admin token for `GET /v1/admin/metrics`), and optional `EVM_RPC_ETHEREUM`, `EVM_RPC_BASE`, `EVM_RPC_BSC`, `EVM_RPC_ARBITRUM`, `EVM_RPC_POLYGON` (secrets: private Alchemy RPC URLs tried before the free public RPCs). Sandbox top-ups are off unless `ZAPTOLL_SANDBOX_TOPUP=1` and never on when `ZAPTOLL_ENV=production`.

Copy `.env.example`. The process reads the environment directly. There is no dotenv loader.

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` / `HOST` | `8787` / `0.0.0.0` | Listen address |
| `ZAPTOLL_DB_PATH` | `./data/zaptoll.sqlite` | SQLite ledger. Put this on a persistent disk. |
| `ZAPTOLL_STARTER_CREDITS` | `5000` | Grant on `POST /v1/keys` |
| `ZAPTOLL_SANDBOX_TOPUP` | `1` | Demo top-up. **Set to `0` in production.** |
| `ZAPTOLL_RATE_LIMIT_PER_MIN` | `60` | Per API key |
| `ZAPTOLL_KEY_CREATE_PER_HOUR` | `30` | Per IP, so the starter grant cannot be minted without limit |
| `ZAPTOLL_TRUST_PROXY` | `0` | Honor `X-Forwarded-For` / `X-Forwarded-Proto` |
| `ZAPTOLL_PUBLIC_URL` | request host | Base URL used for Stripe return links |
| `SEC_USER_AGENT` | a placeholder | EDGAR requires a descriptive User-Agent with contact info |
| `STRIPE_SECRET_KEY` | empty | Enables `POST /v1/billing/stripe/checkout` |
| `STRIPE_WEBHOOK_SECRET` | empty | Verifies `Stripe-Signature` on `POST /v1/billing/stripe/webhook` |
| `STRIPE_WEBHOOK_SECRET_NORTHWEST` | empty | Optional. Signing secret of the Northwest Enterprises Stripe account's webhook. `STRIPE_WEBHOOK_SECRET` stays the original account's secret; an event signed by either is accepted (event ids are deduplicated, so nothing credits twice) |
| `USDC_WEBHOOK_SECRET` | empty | Verifies `X-Zaptoll-Signature` on `POST /v1/billing/usdc/webhook` |
| `USDC_SOLANA_DEPOSIT_ADDRESS` / `USDC_BASE_DEPOSIT_ADDRESS` | empty | Solana address the Worker cron watches (and shows in `/v1/config`). Base is display-only and still uses the webhook |
| `SOLANA_RPC_URL` | `https://api.mainnet-beta.solana.com` | JSON-RPC for the Worker’s built-in Solana USDC watcher |
| `PARCEL_PROVIDER_URL` | empty | Reserved for a county parcel adapter |
| `DEMO_IP_DAILY` / `DEMO_GLOBAL_DAILY` | `5` / `300` | Live demo tries per visitor and for everyone, per UTC day. Per-tool caps are in `src/demo.js`. Web search is kept low (15/day) because it costs real money upstream |
| `DEMO_DISABLED` | empty | Set to `1` to switch the homepage demo off |
| `ZAPTOLL_TEST_MODE` | `0` | Enables `POST /v1/_test/ping`. Leave off. |

API keys are stored as SHA-256 hashes. The raw `zt_live_…` value is returned once.

### Stripe

Checkout stays off until `STRIPE_SECRET_KEY` is set. Amounts are whole cents, from $0.50 to $500. The session metadata carries `key_id` and `credits`. Point Stripe at:

`POST /v1/billing/stripe/webhook`

The handler checks `Stripe-Signature` (`t=<unix>,v1=<hmac sha256 of "${t}.${rawBody}">` using `STRIPE_WEBHOOK_SECRET`, five-minute tolerance). `checkout.session.completed` and `checkout.session.async_payment_succeeded` add credits from `amount_total` (cents × 10). The same Stripe event id is applied once.

### USDC on Solana

Set `USDC_SOLANA_DEPOSIT_ADDRESS` on the Cloudflare Worker. A cron runs every minute, polls Solana JSON-RPC (`SOLANA_RPC_URL`, or `https://api.mainnet-beta.solana.com`), and credits deposits with no Helius, Alchemy, or other watcher.

`GET /v1/billing/usdc` with `Authorization: Bearer zt_live_…` returns the deposit address, the USDC mint `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v`, and `memo` set to that key’s `key_id`. Send USDC to the deposit wallet and add an SPL Memo instruction (`MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr` or `Memo1UhkJRfHyvLMcVucJwxXeuD728EqVDDwQDxFMNo`) whose text contains that key id. The watcher reads USDC balance increases on the deposit owner (the associated token account, or the wallet itself) for confirmed or finalized transactions. Amounts from $0.50 to $5,000 credit 1,000 credits per $1.00.

The payment id is `solana:<signature>`, the same id the webhook uses, so a second poll or a matching webhook does not credit twice. `/v1/config` reports `usdc_configured: true` when the deposit address is set, even if `USDC_WEBHOOK_SECRET` is empty.

### USDC webhook (Solana or Base)

An external watcher can still POST a JSON body:

```json
{
  "id": "evt_usdc_123",
  "chain": "solana",
  "tx_hash": "5h…",
  "amount_usd": 10,
  "key_id": "key_…",
  "asset": "USDC"
}
```

Sign it with the same scheme as Stripe and send the header `X-Zaptoll-Signature: t=<unix>,v1=<hex>`. The secret is `USDC_WEBHOOK_SECRET`. `chain` is `solana` or `base`. The same `chain:tx_hash` credits the wallet once. Without the secret the route returns 501, so an open endpoint cannot mint credits. Base deposits use this webhook; the built-in cron covers Solana.

### County parcel records

`GET /v1/records/entity?provider=county_parcel` returns 501 until you implement `ParcelRecordsProvider.lookup()` in `src/providers.js`. The SEC provider is the reference: `lookup({ q, cik, ticker })` returns `{ matches, warnings }` where each match has addresses, identifiers, industry, and filings. Set `PARCEL_PROVIDER_URL` when an adapter exists. The call is rejected before any credits are reserved.

## SSRF

`/v1/web/read` allows `http` and `https` on ports 80 and 443 only. It rejects credentials in the URL, localhost-style names, and any literal or resolved address that is loopback, link-local, private (RFC1918), CGNAT, multicast, or otherwise non-public. Decimal, hex, and octal IPs are normalized by the URL parser and then blocked. If any DNS answer is private, the whole lookup is blocked. The fetch connects to the address that was checked (pinned lookup), follows up to three redirects, and re-checks each hop. A redirect onto a private address is rejected and the reserved credits are refunded.

## Tests

```bash
npm test
```

The suite covers key issuance (the raw key is not in the database), atomic debits under parallel load, 402 handling, idempotency, rate limits, SSRF blocks, refunds, Stripe and USDC signature checks, the Solana USDC memo parser and cron crediting, the MCP stdio server, and mocked responses for the three tools. It does not call the public internet. `npm run smoke` does.

## Deploy

The container listens on 8787 and stores the database at `/data/zaptoll.sqlite`. Sandbox top-up is **off** in the image.

```bash
docker build -t zaptoll .
docker run --rm -p 8787:8787 \
  -e SEC_USER_AGENT="Your Name you@example.com" \
  -v zaptoll-data:/data \
  zaptoll
```

Any Node 22 host works the same way: `npm start` behind HTTPS, a persistent volume for the sqlite file, and a reverse proxy. Set `ZAPTOLL_TRUST_PROXY=1` only when that proxy overwrites `X-Forwarded-For`. Set `ZAPTOLL_PUBLIC_URL` to the public origin so Stripe return URLs are right.

Before real traffic:

1. `ZAPTOLL_SANDBOX_TOPUP=0` and `ZAPTOLL_TEST_MODE=0`.
2. Set `SEC_USER_AGENT` to a real contact. EDGAR will reject a placeholder.
3. Put Stripe and USDC secrets in the host environment, not in the repo.
4. Serve HTTPS. The playground keeps the API key in `localStorage`, which is fine on localhost and a bad idea on a shared origin.
5. One Node process owns the sqlite file. Rate limits are in memory. A second instance needs its own disk or a later move to a shared store.

## Layout

```
src/server.js          HTTP entry
src/app.js             routes
src/billing.js         keys, atomic debits, ledger, grants
src/solana-usdc.js     Solana USDC memo parser and deposit poller
src/worker.js          Cloudflare Worker: API, cron, playground
src/ssrf.js            address policy and pinned fetch
src/reader.js          HTML to Markdown
src/market.js          Coinbase / CoinGecko
src/edgar.js           SEC company and filing lookup
src/providers.js       entity provider interface
mcp/server.js          stdio MCP server
public/                landing page and playground
```

SQLite tables: `api_keys`, `ledger`, `payments`, `idempotency`. A debit is one `UPDATE … WHERE balance_credits >= cost`. In-flight rows older than two minutes are refunded on the next boot.
