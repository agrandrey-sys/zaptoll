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

The public token-verdict track record (`/token-verdict-track-record` and `GET /v1/crypto/token-verdict/track-record`) reads the `verdicts` table from `migrations/0004_verdicts.sql`. It does not add a migration. If that table is missing, the page says the record could not be read and does not invent counts.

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
# Optional. Both are required together. When they are set, x402 verify/settle
# use the Coinbase CDP facilitator and the 402 carries Bazaar discovery metadata.
# When they are absent, x402 keeps settling through PayAI. Create the key at
# https://portal.cdp.coinbase.com/ (API key, not a wallet secret). Ed25519 is the
# current key type; a legacy P-256 PEM also works. Do not commit the values.
npx wrangler secret put CDP_API_KEY_ID
npx wrangler secret put CDP_API_KEY_SECRET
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

## Fieldpanel and Slipcheck

`ZAPTOLL_PARTNER_MODE=test` signs `mode:"test"` and refuses `zaptoll.com`, `www.zaptoll.com`, `api.zaptoll.com`, `zaptoll.ai`, `www.zaptoll.ai`, and `api.zaptoll.ai`. `ZAPTOLL_PARTNER_MODE=live` signs `mode:"live"` and allows those hosts. Do not put `ZAPTOLL_SHARED_SECRET` in `wrangler.jsonc` or in git. The committed `wrangler.jsonc` does not set partner mode, so a deploy of this repo alone does not turn the tools on. Live mode is also locked in code (PARTNER_LIVE_RELEASE in src/partner-tools.js, committed as not approved) until partner terms are approved, so ZAPTOLL_PARTNER_MODE=live alone returns 403 partner_live_not_released and charges nothing.

### Test mode (preview Worker or local `.dev.vars`)

```bash
npx wrangler secret put ZAPTOLL_SHARED_SECRET
```

Plain vars (not secrets): `ZAPTOLL_PARTNER_MODE=test`, `FIELDPANEL_ORIGIN` (calls `{origin}/v1/tests`), `SLIPCHECK_URL` (calls `{url}/v1/check`). Use the same secret name on the Fieldpanel Worker (`MODE=sandbox` there accepts a signed `mode:"test"` receipt). Leave `ZAPTOLL_SANDBOX_TOPUP` as it is (`0` when `ZAPTOLL_ENV=production`). A missing secret or origin in test mode is HTTP 501 and is not charged.

### Live mode (production Worker `zaptoll` only, and only when you choose to go live)

This repository does not deploy and does not set these. Set them on Worker `zaptoll` yourself:

| Name | Kind | Value |
| --- | --- | --- |
| `ZAPTOLL_PARTNER_MODE` | plain var | `live` |
| `ZAPTOLL_SHARED_SECRET` | secret | same value as the Fieldpanel Worker. Never commit it |
| `FIELDPANEL_ORIGIN` | plain var | live Fieldpanel origin only, no path. ZapToll calls `{origin}/v1/tests` |
| `ZAPTOLL_ENV` | already in `wrangler.jsonc` | `production` (keeps sandbox top-up off) |

Leave unset: `SLIPCHECK_LIVE`, `SLIPCHECK_URL`, `ZAPTOLL_SANDBOX_TOPUP`. Slipcheck stays disabled (HTTP 403, no charge) until its verifier accepts `mode:"live"` and you set `SLIPCHECK_LIVE=true` plus `SLIPCHECK_URL`.

```bash
npx wrangler secret put ZAPTOLL_SHARED_SECRET
# then set the plain vars above on Worker zaptoll (dashboard or wrangler.jsonc vars for that deploy)
npx wrangler deploy
```

On the Fieldpanel Worker at the same time: `MODE=live` and the same `ZAPTOLL_SHARED_SECRET`. That worker accepts only a signed `mode:"live"` receipt (5-minute window, single-use `receipt_id`, exact tool and credits).

If `ZAPTOLL_SHARED_SECRET` or `FIELDPANEL_ORIGIN` is missing or not https, partner tools return HTTP 403 and are not charged. `stock_quote` and the other existing tools keep working.

Both services read header `X-Zaptoll-Receipt` as plain JSON `{receipt_id, credits, tool, mode}` and `X-Zaptoll-Signature` as `t=<unix>,v1=<hex>` over `{t}.{receipt_id}.{credits}.{tool}.{sha256 of the raw body}`. Test mode sends `mode:"test"`. Live mode sends `mode:"live"`. A non-200 from either service refunds the ZapToll charge, including 401, 402, 403, 5xx, timeouts, and network errors. A fresh `receipt_id` is sent on every call. The caller `zt_live_` key is not forwarded.

## What stays on Node

`npm start` is still the Node 22 server on port 8787 with `./data/zaptoll.sqlite`. `npm test` runs those tests and the Worker tests. The Worker tests drive `handleRequest` against an in-memory D1 mock that executes `migrations/0001_init.sql` on Node's `node:sqlite`, so the production SQL is what the tests run.
