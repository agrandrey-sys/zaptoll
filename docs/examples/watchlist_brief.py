"""Daily market watchlist brief over ZapToll MCP.

Usage:
  export ZAPTOLL_KEY=zt_live_...      # free key: curl -X POST https://zaptoll.com/v1/keys
  python watchlist_brief.py NVDA MSFT AAPL
"""
import json, os, sys
import requests

MCP_URL = "https://zaptoll.com/mcp"
HEADERS = {
    "Authorization": "Bearer " + os.environ["ZAPTOLL_KEY"],
    "Content-Type": "application/json",
    "Accept": "application/json, text/event-stream",
}
_next_id = 0


def call_tool(name, **arguments):
    """One MCP tools/call. Returns the tool's JSON result as a dict."""
    global _next_id
    _next_id += 1
    body = {"jsonrpc": "2.0", "id": _next_id, "method": "tools/call",
            "params": {"name": name, "arguments": arguments}}
    r = requests.post(MCP_URL, headers=HEADERS, json=body, timeout=60)
    r.raise_for_status()
    result = r.json()["result"]
    data = json.loads(result["content"][0]["text"])
    if result.get("isError"):
        raise RuntimeError(name + " failed: " + json.dumps(data)[:300])
    return data


tickers = [t.upper() for t in sys.argv[1:6]] or ["NVDA", "MSFT", "AAPL"]

# 1. Prices: one call covers up to 5 tickers (3 credits)
quotes = call_tool("stock_quote", tickers=",".join(tickers))["quotes"]
# 2. Crypto backdrop (3 credits)
crypto = call_tool("market_pulse", assets="BTC,ETH")["crypto"]
# 3. Biggest mover today gets a closer look
mover = max(quotes, key=lambda q: abs(q["change_pct"] or 0))
filer = call_tool("records_entity", ticker=mover["symbol"])["matches"][0]    # 10 credits
news = call_tool("web_search", query=filer["name"] + " stock news today", count=3)["results"]  # 10 credits

print("WATCHLIST")
for q in quotes:
    print(f"  {q['symbol']:<6} {q['price']:>10.2f}  {q['change_pct']:+.2f}%")
print("CRYPTO")
for c in crypto:
    print(f"  {c['symbol']:<6} {float(c['price_usd']):>10.2f}  {c['change_24h_pct']:+.2f}%")
print(f"BIGGEST MOVER: {mover['symbol']} ({filer['name']})")
latest = filer["filings"][0]
print(f"  Latest SEC filing: {latest['form']} filed {latest['filed_at']}  {latest['url']}")
for item in news:
    print(f"  - {item['title']}\n    {item['url']}")
print("Balance left:", call_tool("wallet_balance")["balance_usd"], "USD")
