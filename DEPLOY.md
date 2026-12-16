# Deploy ZapToll on Cloudflare

The Worker in `src/worker.js` serves the playground and the API. D1 (`zaptoll-db`, binding `DB`) stores keys, the usage ledger, and top-ups. `ZAPTOLL_ENV=production` turns the sandbox top-up off. The local Node server is unchanged and does not use these files.

Custom domains in `wrangler.jsonc`:

- `https://zaptoll.com` — docs and the live playground. Snippets use `location.origin`, so they call this host.
- `https://api.zaptoll.com` — the same Worker, for agents that want a dedicated API host.
- `POST https://zaptoll.com/mcp` — streamable HTTP MCP. Send `Authorization: Bearer zt_live_...`.

`zaptoll.ai` can be added the same way (apex route, or a redirect to `zaptoll.com`) once that zone is on the same Cloudflare account.

## One-shot setup

From the repo root, logged into the Cloudflare account that owns the Registrar zones (`npx wrangler login`).

`wrangler.jsonc` already points at D1 database `zaptoll-db` (`ac5b3533-79f4-4e06-b46b-a6869a8b9353`). The minutely cron `* * * * *` is declared there for the Solana USDC watcher.

```bash
npx wrangler d1 migrations apply zaptoll-db --remote
npx wrangler deploy
```

`wrangler deploy` publishes the Worker and attaches `zaptoll.com` and `api.zaptoll.com`. Cloudflare issues the certificates. No other host is required.

Migration `0003_demo.sql` adds the `demo_usage` counters table for the homepage live demo (`POST /v1/demo`). Apply it before deploying. The demo is off (and the homepage hides it) if the table is missing. Env vars: `DEMO_IP_DAILY` (default 5), `DEMO_GLOBAL_DAILY` (default 300), `DEMO_DISABLED=1` to switch it off.

Confirm:

```bash
curl -s https://zaptoll.com/health
curl -s https://api.zaptoll.com/v1/pricing
curl -s https://zaptoll.com/v1/keys -H 'content-type: application/json' -d '{"label":"first"}'
```

The key starts with `zt_live_` and has 5,000 credits.

## Secrets

Sandbox credits are off in production. Card and USDC top-ups need secrets (they are not in `wrangler.jsonc`):

```bash
npx wrangler secret put STRIPE_SECRET_KEY
npx wrangler secret put STRIPE_WEBHOOK_SECRET
npx wrangler secret put USDC_WEBHOOK_SECRET
# Optional data providers: web_search uses the first key set, stock_quote falls back to Finnhub if Yahoo fails
npx wrangler secret put TAVILY_API_KEY
npx wrangler secret put SERPER_API_KEY
npx wrangler secret put BRAVE_API_KEY
npx wrangler secret put FINNHUB_API_KEY
npx wrangler secret put USDC_SOLANA_DEPOSIT_ADDRESS
# property_lookup neighborhood figures (free key: https://api.census.gov/data/key_signup.html)
npx wrangler secret put CENSUS_API_KEY
```

`wrangler.jsonc` also declares the `BROWSER` (Cloudflare Browser Rendering) and `AI` (Workers AI) bindings used by `page_screenshot` and `pdf_extract`. Without them those tools return 503 `not_configured` and refund the call. On the Workers Free plan Browser Rendering allows 10 browser minutes a day, 3 concurrent browsers, and one new browser every 20 seconds; idle sessions are reused, and a busy browser returns `browser_busy` (refunded). `property_lookup` works without `CENSUS_API_KEY` but then omits the neighborhood figures.

`migrations/0002_cache.sql` adds `cache_entries`, where `records_entity` keeps SEC's company list (refreshed at most daily by the minutely cron, separate from the USDC watcher) and 6-hour copies of filer profiles. If SEC throttles a request, the call retries once and then serves the last cached copy; with nothing cached it fails and is refunded. The table is safe to empty. Set `SEC_USER_AGENT` to a company name and contact email, as SEC requires.

`USDC_SOLANA_DEPOSIT_ADDRESS` is the Solana wallet that receives USDC. With it set, the cron in `wrangler.jsonc` (`* * * * *`) polls Solana every minute and credits a key when the SPL Memo contains that key’s id. Each run reads the 20 newest confirmed or finalized signatures on that wallet and on its USDC token account. No third-party watcher is required. Optional: `npx wrangler secret put SOLANA_RPC_URL` if you do not want the public mainnet endpoint `https://api.mainnet-beta.solana.com`.

`compatibility_flags` includes `fetch_redirect_error` next to `nodejs_compat`. Production needs that flag so `fetch(..., { redirect: 'error' })` does not surface as a 502.

Agents top up with `GET /v1/billing/usdc` (`Authorization: Bearer zt_live_…`). The body has the deposit address, mint `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v`, and `memo` (the key id). Send USDC on Solana with that memo. $0.50 to $5,000 becomes 1,000 credits per $1.00. The same `solana:<signature>` payment cannot be applied twice.

Point Stripe at `https://api.zaptoll.com/v1/billing/stripe/webhook`.

External USDC deposits (including Base) still POST to `https://api.zaptoll.com/v1/billing/usdc/webhook` with `X-Zaptoll-Signature: t=<unix>,v1=<hex hmac-sha256 of "${t}.${rawBody}">`. A Solana webhook for a signature the cron already booked returns `duplicate: true`.

## Local Worker preview

```bash
npx wrangler d1 migrations apply zaptoll-db --local
npx wrangler dev
```

`--local` uses a SQLite file under `.wrangler/` and does not set `ZAPTOLL_ENV=production` unless you put that in `.dev.vars`. Omit `ZAPTOLL_ENV` there if you want the sandbox button.

## Fieldpanel and Slipcheck (test mode only)

These four tools charge a key only when `ZAPTOLL_PARTNER_MODE=test` and the request host is not `zaptoll.com`, `api.zaptoll.com`, or `zaptoll.ai`. Do not set that variable on the production Worker `zaptoll`. Do not put the secret in `wrangler.jsonc` or in git.

On a separate preview Worker (or in local `.dev.vars`, which wrangler does not upload):

```bash
npx wrangler secret put ZAPTOLL_SHARED_SECRET
```

Use the same secret name `ZAPTOLL_SHARED_SECRET` on the Fieldpanel Worker and the Slipcheck Worker. Also set plain vars (not secrets) `ZAPTOLL_PARTNER_MODE=test`, `FIELDPANEL_ORIGIN` (calls `{origin}/v1/tests`), and `SLIPCHECK_URL` (calls `{url}/v1/check`). Leave `ZAPTOLL_SANDBOX_TOPUP` as it is (`0` in production).

Both services read the receipt from header `X-Zaptoll-Receipt`. Fieldpanel wants that value as plain JSON and `X-Zaptoll-Signature` as `t=<unix>,v1=<hex>` over the raw test body. Slipcheck, on branch `cursor/slipcheck-mvp-a149`, wants the receipt as base64url JSON and `X-Zaptoll-Signature` as the hex HMAC of that header value. A non-200 from either service refunds the ZapToll charge. Receipt `mode` sent to Fieldpanel is `test`, which requires the signature. Slipcheck accepts `mode` `test` only.

## What stays on Node

`npm start` is still the Node 22 server on port 8787 with `./data/zaptoll.sqlite`. `npm test` runs those tests and the Worker tests. The Worker tests drive `handleRequest` against an in-memory D1 mock that executes `migrations/0001_init.sql` on Node's `node:sqlite`, so the production SQL is what the tests run.
