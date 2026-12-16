import { UPSTREAM_HOSTS } from './upstream.js';
import { DEFAULT_SOLANA_RPC } from './token-verdict.js';
import { cdpJwt } from './cdp-auth.js';
import { resolveFacilitator, USDC_SOLANA_MINT } from './x402.js';

/** Aggregate usage and revenue for the weekly report. Returns counts only; never key ids, emails or wallets. */
export async function usageMetrics(db, { days = 7, nowMs = Date.now() } = {}) {
  const sinceMs = nowMs - days * 86400000;
  const sinceIso = new Date(sinceMs).toISOString();
  const q = async (sql, ...binds) => (await db.prepare(sql).bind(...binds).all()).results || [];
  const one = async (sql, ...binds) => (await db.prepare(sql).bind(...binds).first()) || {};
  const safe = async (fn, fallback) => { try { return await fn(); } catch { return fallback; } };
  const calls = await q("SELECT endpoint, COUNT(*) AS calls, SUM(credits_charged) AS credits FROM ledger WHERE timestamp >= ? AND entry_type = 'usage' AND status = 200 AND credits_charged > 0 GROUP BY endpoint ORDER BY calls DESC", sinceIso);
  const payers = await one("SELECT COUNT(DISTINCT key_id) AS n FROM ledger WHERE timestamp >= ? AND entry_type = 'usage' AND status = 200 AND credits_charged > 0", sinceIso);
  const newKeys = await one("SELECT COUNT(*) AS n FROM api_keys WHERE created_at >= ?", sinceIso);
  const pay = await q("SELECT provider, COUNT(*) AS n, SUM(amount_usd_cents) AS cents FROM payments WHERE created_at >= ? AND provider != 'sandbox' GROUP BY provider", sinceIso);
  const x402 = await safe(() => one('SELECT COUNT(*) AS n, COUNT(DISTINCT payer_hash) AS payers FROM x402_payments WHERE created_at >= ?', sinceMs), {});
  const grades = await safe(() => q('SELECT grade, COUNT(*) AS n FROM verdicts WHERE created_at >= ? GROUP BY grade ORDER BY grade', sinceMs), []);
  const verdictPayers = await safe(() => one('SELECT COUNT(*) AS n, COUNT(DISTINCT payer_hash) AS payers FROM verdicts WHERE created_at >= ?', sinceMs), {});
  const outcomes = await safe(() => q(
    "SELECT grade, COUNT(*) AS checked, SUM(CASE WHEN json_extract(outcome_24h_json, '$.rugged') = 1 THEN 1 ELSE 0 END) AS rugged_24h, SUM(CASE WHEN json_extract(outcome_7d_json, '$.rugged') = 1 THEN 1 ELSE 0 END) AS rugged_7d, SUM(CASE WHEN outcome_7d_json IS NOT NULL THEN 1 ELSE 0 END) AS checked_7d, AVG(json_extract(outcome_24h_json, '$.price_change_pct')) AS avg_price_change_24h FROM verdicts WHERE kind = 'token' AND checked_24h_at IS NOT NULL GROUP BY grade ORDER BY grade"), []);
  const cardUsd = pay.reduce((s, p) => s + (p.cents || 0), 0) / 100;
  const x402Usd = (x402.n || 0) * 0.02;
  return {
    object: 'usage_metrics',
    window_days: days,
    since: sinceIso,
    paid_calls_total: calls.reduce((s, c) => s + c.calls, 0),
    calls_by_endpoint: calls,
    unique_paying_keys: payers.n || 0,
    new_keys: newKeys.n || 0,
    credits_used: calls.reduce((s, c) => s + (c.credits || 0), 0),
    credits_used_note: 'Includes free starter credits, so this is usage, not cash.',
    topups: pay.map((p) => ({ provider: p.provider, count: p.n, usd: (p.cents || 0) / 100 })),
    x402: { payments: x402.n || 0, unique_payers: x402.payers || 0, usd: x402Usd },
    cash_revenue_usd: Math.round((cardUsd + x402Usd) * 100) / 100,
    verdicts: { total: verdictPayers.n || 0, unique_payers: verdictPayers.payers || 0, by_grade: grades },
    verdict_outcomes_all_time: outcomes,
  };
}

let deepCache = { at: 0, value: null };
async function timed(fn) {
  const t = Date.now();
  try {
    const r = await fn();
    if (r && typeof r === 'object') return { ok: Boolean(r.ok), status: r.status ?? null, ms: Date.now() - t };
    return { ok: Boolean(r), ms: Date.now() - t };
  } catch (err) { return { ok: false, error: err?.name === 'TimeoutError' ? 'timeout' : 'fetch_failed', ms: Date.now() - t }; }
}

/** Deeper health check for uptime monitors. No secrets in the output. Cached 30 s. */
export async function deepHealth(env, config, fetchImpl, version) {
  if (deepCache.value && Date.now() - deepCache.at < 30_000) return deepCache.value;
  const rpc = config.solanaRpcUrl || DEFAULT_SOLANA_RPC;
  const post = (url, body) => fetchImpl(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(4000) });
  const [d1, solana, dexscreener, facilitator, payto] = await Promise.all([
    timed(async () => (await env.DB.prepare('SELECT 1 AS ok').first())?.ok === 1),
    timed(async () => { if (!UPSTREAM_HOSTS.has(new URL(rpc).hostname)) return false; const r = await post(rpc, { jsonrpc: '2.0', id: 1, method: 'getSlot' }); return { ok: r.ok && Number.isFinite((await r.json()).result), status: r.status }; }),
    timed(async () => { const r = await fetchImpl('https://api.dexscreener.com/token-pairs/v1/solana/' + USDC_SOLANA_MINT, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(4000) }); return { ok: r.ok, status: r.status }; }),
    timed(async () => {
      const facilitator = await resolveFacilitator(config);
      const headers = { accept: 'application/json' };
      if (facilitator.kind === 'cdp') {
        const url = new URL(facilitator.base + '/supported');
        headers.authorization = 'Bearer ' + await cdpJwt({ keyId: facilitator.keyId, keySecret: facilitator.keySecret, method: 'GET', host: url.host, path: url.pathname });
      }
      const r = await fetchImpl(facilitator.base + '/supported', { headers, signal: AbortSignal.timeout(4000) });
      return { ok: r.ok, status: r.status, facilitator: facilitator.kind };
    }),
    timed(async () => {
      if (!config.x402PayTo) return false;
      const r = await post(rpc, { jsonrpc: '2.0', id: 1, method: 'getTokenAccountsByOwner', params: [config.x402PayTo, { mint: USDC_SOLANA_MINT }, { encoding: 'jsonParsed' }] });
      return r.ok && ((await r.json()).result?.value || []).length > 0;
    }),
  ]);
  const core = d1.ok && solana.ok;
  const value = {
    ok: core,
    status: core ? (dexscreener.ok ? 'ok' : 'degraded') : 'down',
    service: 'zaptoll',
    version,
    checks: { d1, solana_rpc: solana, dexscreener, x402_facilitator: facilitator, x402_usdc_account_ready: payto, x402_base_ready: /^0x[0-9a-fA-F]{40}$/.test(String(config.x402PayToBase || '')) },
    note: 'ok (HTTP 200) covers D1 and Solana RPC. DexScreener being rate limited shows status degraded: verdicts still work and list market checks as unavailable or use cached data. x402 checks are informational.',
    as_of: new Date().toISOString(),
  };
  deepCache = { at: Date.now(), value };
  return value;
}
