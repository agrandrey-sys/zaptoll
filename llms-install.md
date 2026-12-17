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
- `crypto_quote`: 3 credits. Coinbase price, bid, ask, 24h change and volume for up to 10 coins.
- `company_financials`: 10 credits. SEC XBRL revenue, net income, EPS, cash flow and balance sheet by year or quarter.
- `sec_search`: 10 credits. Full-text search of SEC filings since 2001.
- `economic_indicator`: 3 credits. FRED rates, Treasury yields, mortgage rates, CPI, unemployment, payrolls, GDP.
- `fx_rate`: 3 credits. ECB reference exchange rates, latest or historical.
- `weather_forecast`: 3 credits. National Weather Service forecast and alerts (US).
- `flood_zone`: 10 credits. FEMA flood zone and what it means.
- `fire_zone`: 10 credits. FEMA wildfire risk plus CAL FIRE hazard zone in California.
- `property_risk`: 20 credits. FEMA National Risk Index for 18 hazards plus flood zone.
- `insurance_estimate`: 25 credits. Homeowners, renters and flood insurance cost range (an estimate, not a quote).
- `area_demographics`: 10 credits. Census figures for a ZIP, county or state.
- `insider_trades`: 10 credits. Insider buys and sells from SEC Form 4, one ticker or market-wide.
- `earnings_calendar`: 5 credits. Past earnings dates and an estimated next date for up to 5 tickers.
- `building_permits`: 5 credits. New housing units permitted by county, metro or city (Census).
- `zip_housing_trends`: 5 credits. FHFA price index plus Census value and rent trends for a ZIP.
- `page_read`: 2 credits. Cheapest page text as Markdown; respects robots.txt.
- `token_verdict`: 20 credits. Pre-trade risk grade A to F for a crypto token or wallet (Solana, Ethereum, Base, BSC, Arbitrum, Polygon). A risk signal, not advice. Also payable without a key over x402 ($0.02 USDC on Base or Solana, whichever the 402 response lists) at https://zaptoll.com/x402/token-verdict.
- `customer_panel_test_120`: 5,000 credits ($5). 120 synthetic personas. Test mode is not callable on zaptoll.com. Live mode (`ZAPTOLL_PARTNER_MODE=live`) signs mode live and is. Live mode is also locked in code (PARTNER_LIVE_RELEASE in src/partner-tools.js, committed as not approved) until partner terms are approved, so ZAPTOLL_PARTNER_MODE=live alone returns 403 partner_live_not_released and charges nothing.
- `customer_panel_test_360`: 12,000 credits ($12). 360 synthetic personas. Same mode rule.
- `customer_panel_test_960`: 25,000 credits ($25). 960 synthetic personas. Same mode rule.
- `slipcheck`: 30 credits ($0.03). One receipt image (image_base64, max 8 MB). Off in live mode unless `SLIPCHECK_LIVE=true`.
- `wallet_balance`: free.

Failed upstream calls are refunded. When credits run out the server answers 402 and charges nothing. Top up by card or with USDC on Solana: https://zaptoll.com/docs

Docs: https://zaptoll.com/docs · Site: https://zaptoll.com · Registry id: com.zaptoll/mcp
