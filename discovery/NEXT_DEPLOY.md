# Discovery files for the next deploy

Already served by the Worker today (no action): `/llms.txt`, `/robots.txt`, `/sitemap.xml`, `/openapi.json`, `/.well-known/mcp/server-card.json`, `/.well-known/glama.json`.

Optional additions at the next Worker deploy (kept out of this repo's server code on purpose):

1. `/.well-known/mcp.json` currently returns 404. Some crawlers look there. Suggested body:

```json
{
  "name": "com.zaptoll/mcp",
  "title": "ZapToll",
  "endpoint": "https://zaptoll.com/mcp",
  "transport": "streamable-http",
  "auth": { "type": "bearer", "keyEndpoint": "https://zaptoll.com/v1/keys", "freeCredits": "5 USD" },
  "serverCard": "https://zaptoll.com/.well-known/mcp/server-card.json",
  "docs": "https://zaptoll.com/docs",
  "llms": "https://zaptoll.com/llms.txt"
}
```

2. Smithery reads a static server card when it cannot scan an auth-protected server. Its format is `{ "serverInfo": {"name","version"}, "authentication": {...}, "tools": [{name, description, inputSchema}] }`. Add `serverInfo`, `authentication` and a `tools` list (with the new premium tools) to the existing card so the Smithery page shows the tools.
