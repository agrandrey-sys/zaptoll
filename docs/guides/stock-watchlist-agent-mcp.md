# Build a daily stock and crypto watchlist agent over MCP

Live version with formatting: https://zaptoll.com/guides/stock-watchlist-agent-mcp

This guide builds a script that prints a morning brief for up to five tickers: prices, the crypto backdrop, and a closer look at the day's biggest mover (its latest SEC filing and the news behind the move). It also shows the raw MCP messages underneath, so you can wire the same tools into any agent framework.

Everything was run against the live service on December 14, 2026. Outputs are real and trimmed.

## What it costs

| Step | Tool | Credits | USD |
|---|---|---|---|
| Prices for up to 5 tickers | `stock_quote` | 3 | $0.003 |
| BTC and ETH | `market_pulse` | 3 | $0.003 |
| SEC record of the biggest mover | `records_entity` | 10 | $0.010 |
| News on the biggest mover | `web_search` | 10 | $0.010 |
| Balance check | `wallet_balance` | 0 | free |
| **One brief** | | **26** | **$0.026** |

The free $5 starter key covers about 190 daily briefs. Failed calls are refunded.

## Step 1. Get a key (free, no card, no signup)

```bash
curl -s -X POST https://zaptoll.com/v1/keys -H "Content-Type: application/json" -d '{"label":"watchlist"}'
export ZAPTOLL_KEY=zt_live_YOUR_KEY   # shown once, store it
```

## Step 2. Talk to the MCP server by hand

MCP over Streamable HTTP is JSON-RPC in a POST.

```bash
H=(-H "Authorization: Bearer $ZAPTOLL_KEY" -H "Content-Type: application/json" -H "Accept: application/json, text/event-stream")
curl -s https://zaptoll.com/mcp "${H[@]}" -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"watchlist","version":"1"}}}'
curl -s https://zaptoll.com/mcp "${H[@]}" -d '{"jsonrpc":"2.0","id":2,"method":"tools/list"}'
curl -s https://zaptoll.com/mcp "${H[@]}" -d '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"stock_quote","arguments":{"tickers":"NVDA,MSFT"}}}'
```

`tools/list` returns nine tools: web_search, web_read, stock_quote, market_pulse, records_entity, property_lookup, pdf_extract, page_screenshot, wallet_balance. A `tools/call` result carries the tool's JSON in `content[0].text`. Real output, trimmed:

```json
{
  "quotes": [
    {
      "symbol": "NVDA",
      "name": "NVIDIA Corporation",
      "price": 123.62,
      "change_pct": -3.07,
      "market_time": "2026-12-14T21:00:00.000Z",
      "delayed": true,
      "source": "yahoo_finance"
    },
    {
      "symbol": "MSFT",
      "name": "Microsoft Corporation",
      "price": 428.19,
      "change_pct": -2.66,
      "market_time": "2026-12-14T21:00:01.000Z",
      "delayed": true,
      "source": "yahoo_finance"
    }
  ],
  "delayed": true,
  "credits_charged": 3,
  "balance_usd": "4.997"
}
```

## Step 3. The watchlist script

[`examples/watchlist_brief.py`](../examples/watchlist_brief.py) is a tiny MCP client: one helper that sends `tools/call`, then four calls.

```bash
pip install requests
python examples/watchlist_brief.py NVDA MSFT AAPL TSLA AMZN
```

Real output from December 14, 2026 (after the US close):

```
WATCHLIST
  NVDA       123.62  -3.07%
  MSFT       428.19  -2.66%
  AAPL       332.67  -1.77%
  TSLA       362.57  +3.84%
  AMZN       253.28  +0.35%
CRYPTO
  BTC      45383.56  -4.59%
  ETH       1378.51  -6.16%
BIGGEST MOVER: TSLA (Tesla, Inc.)
  Latest SEC filing: 4 filed 2026-12-08  https://www.sec.gov/Archives/edgar/data/1318605/000110465926135696/xslF345X06/tm2631517-1_4seq1.xml
  - Why Tesla (TSLA) Stock Is Trading Up Today
    https://finance.yahoo.com/news/why-tesla-tsla-stock-trading-200550001.html
  - Tesla (TSLA) Shares Rise on Trade Agreement News
    https://www.gurufocus.com/news/2845433/tesla-tsla-shares-rise-on-trade-agreement-news
  - Why Is Tesla (TSLA) Stock Soaring Today
    https://finviz.com/news/165078/why-is-tesla-tsla-stock-soaring-today
Balance left: 4.974 USD
```

## Step 4. Let an AI assistant do it instead

Claude Code:

```bash
claude mcp add --transport http zaptoll https://zaptoll.com/mcp --header "Authorization: Bearer $ZAPTOLL_KEY"
```

Cursor (`~/.cursor/mcp.json`):

```json
{ "mcpServers": { "zaptoll": { "url": "https://zaptoll.com/mcp", "headers": { "Authorization": "Bearer zt_live_YOUR_KEY" } } } }
```

Then ask: *"Give me a morning brief for NVDA, MSFT, AAPL, TSLA and AMZN plus BTC and ETH. For the biggest mover, check its latest SEC filing and find the news behind the move. Cite sources."*

## Step 5. Run it every morning

```
45 6 * * 1-5  ZAPTOLL_KEY=zt_live_YOUR_KEY /usr/bin/python3 /path/to/watchlist_brief.py NVDA MSFT AAPL TSLA AMZN >> ~/watchlist.log 2>&1
```

## Honest limits

- Stock quotes are delayed up to 15 minutes. This is a research helper, not a trading feed, and nothing here is investment advice.
- SEC data covers US public filers only.
- Search results are third-party pages. Have your agent cite and check them.
- 60 calls per minute per key. Out of credits returns HTTP 402.
