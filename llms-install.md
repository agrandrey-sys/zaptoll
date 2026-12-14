# ZapToll: install instructions for Cline and other MCP clients

ZapToll is a hosted (remote) MCP server. There is nothing to install or build. You only need an API key.

## 1. Get a free API key (includes $5 of starter credits, no card)

```bash
curl -s -X POST https://zaptoll.com/v1/keys
```

The response contains a key that starts with `zt_live_`. It is shown once, so save it.

## 2. Add the server to your MCP settings

For Cline, open "MCP Servers" > "Configure MCP Servers" and add:

```json
{
  "mcpServers": {
    "zaptoll": {
      "type": "streamableHttp",
      "url": "https://zaptoll.com/mcp",
      "headers": {
        "Authorization": "Bearer YOUR_ZAPTOLL_API_KEY"
      },
      "disabled": false
    }
  }
}
```

Replace `YOUR_ZAPTOLL_API_KEY` with the key from step 1. The transport is Streamable HTTP. An alternative host with the same service is `https://api.zaptoll.com/mcp`.

## 3. Check that it works

Ask the agent to call `wallet_balance` (free). It should report your remaining credits. Then try `web_search` or `stock_quote`.

## Tools and prices (1 credit = $0.001)

- `web_search`: 10 credits. Search results with title, URL and snippet.
- `web_read`: 5 credits. Any public URL as clean Markdown.
- `stock_quote`: 3 credits. Delayed US quotes for up to 5 tickers.
- `market_pulse`: 3 credits. Crypto USD prices.
- `records_entity`: 10 credits. SEC filer lookup with recent filings.
- `page_screenshot`: 5 credits. Real-browser screenshot of a public page (JPEG or PNG).
- `pdf_extract`: 20 credits. Public PDF (up to 10 MB) to Markdown text, by page.
- `property_lookup`: 50 credits. US address check: geocode, county and census tract, FEMA flood zone, neighborhood home value, rent, and income.
- `wallet_balance`: free.

Failed upstream calls are refunded. When credits run out the server answers 402 and charges nothing. Top up by card or with USDC on Solana: https://zaptoll.com/docs

Docs: https://zaptoll.com/docs · Site: https://zaptoll.com · Registry id: com.zaptoll/mcp
