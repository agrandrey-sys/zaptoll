/**
 * Terms version and acceptance plumbing (clickwrap plus accept-by-use for agents).
 *
 * TERMS_VERSION must equal the "Last updated" date on the /terms page
 * (test/terms-acceptance.test.js checks this). When counsel's rewritten terms
 * ship, update the page and this constant in the same commit. Every acceptance
 * row records the version in effect at that moment.
 * PUBLISH STEP (done for 2026-12-16): node scripts/bump-terms-version.mjs YYYY-MM-DD --write [--privacy]
 * bumps this constant, the /terms date and the homepage button together.
 * BEFORE PUBLISHING: strip all bracketed counsel notes before publishing (any "[COUNSEL ...]",
 * "[proposed – for counsel]" or "[ownership effective upon IP assignment — for counsel]" text
 * copied in from the attorney-packet drafts). The Terms/Privacy text on this branch has none today.
 *
 * The notice text below is a pointer to the Terms, not legal language. The
 * binding wording lives on the Terms page and is counsel's to write.
 */
export const TERMS_VERSION = '2026-12-16';
export const TERMS_URL = 'https://zaptoll.com/terms';
export const PRIVACY_URL = 'https://zaptoll.com/privacy';

export const ACCEPTANCE_NOTICE = `Creating a key, calling a tool with a key, or paying (card, USDC or x402) means you accept the ZapToll Terms at ${TERMS_URL} (version ${TERMS_VERSION}). If an AI agent or script does this for you, it does so on your behalf. If you do not accept, do not continue.`;

/** Methods recorded in terms_acceptances.method. "explicit" means a click or a terms_accepted field with the current version. */
export const ACCEPTANCE_METHODS = Object.freeze([
  'clickwrap',                  // explicit: homepage button "Create free key and accept Terms"
  'explicit_api',               // explicit: POST /v1/keys with accept_terms: true (or terms_accepted: version)
  'api_key_create',             // accept-by-use: POST /v1/keys from an agent or script, notice returned
  'stripe_checkout_explicit',   // explicit: card checkout created with terms_accepted: version (required)
  'usdc_instructions_explicit', // explicit: GET /v1/billing/usdc?terms_accepted=version
  'usdc_instructions',          // accept-by-use: GET /v1/billing/usdc without terms_accepted, notice returned
  'usdc_deposit',               // accept-by-use: on-chain USDC deposit credited to a key
  'sandbox_topup_explicit',     // explicit: test-only top-up button or terms_accepted
  'sandbox_topup',              // accept-by-use: test-only top-up without terms_accepted
  'x402_payment',               // accept-by-use: settled x402 payment (payer stored as a one-way hash)
]);

export function termsInfo() {
  return {
    terms_url: TERMS_URL,
    terms_version: TERMS_VERSION,
    privacy_url: PRIVACY_URL,
    acceptance: ACCEPTANCE_NOTICE,
  };
}

/** RFC 8288 Link header pointing at the Terms, plus a plain version header. */
export function termsHeaders() {
  return {
    link: `<${TERMS_URL}>; rel="terms-of-service"; title="ZapToll Terms ${TERMS_VERSION}"`,
    'x-terms-version': TERMS_VERSION,
  };
}

function versionError() {
  return { status: 409, code: 'terms_version_mismatch', message: `The current Terms version is ${TERMS_VERSION}. Read ${TERMS_URL} and send that version.` };
}

/**
 * Reads the acceptance fields on POST /v1/keys. Free keys stay accept-by-use so
 * agents are not blocked. accept_terms: true (or terms_accepted: <version>) marks
 * explicit assent; acceptance_source: "web_button" marks the homepage click.
 * A stale terms_version or terms_accepted is refused (409).
 */
export function readKeyAcceptance(body, { require = false } = {}) {
  const version = body?.terms_version ?? (typeof body?.terms_accepted === 'string' ? body.terms_accepted : undefined);
  if (version != null && version !== TERMS_VERSION) return { error: versionError() };
  const accepted = body?.accept_terms === true || body?.terms_accepted === TERMS_VERSION;
  if (require && !accepted) {
    return { error: { status: 400, code: 'terms_not_accepted', message: `Send "terms_accepted": "${TERMS_VERSION}" after reading ${TERMS_URL}.` } };
  }
  if (!accepted) return { method: 'api_key_create' };
  return { method: body?.acceptance_source === 'web_button' ? 'clickwrap' : 'explicit_api' };
}

/**
 * Paid top-ups (card checkout) require terms_accepted equal to the current
 * version. Missing gives 400 terms_not_accepted, stale gives 409; both carry
 * the Terms URL. Returns null when accepted.
 */
export function requireExplicitAcceptance(value) {
  if (value === TERMS_VERSION) return null;
  if (value == null || value === '' || value === false) {
    return { status: 400, code: 'terms_not_accepted', message: `Card top-ups need explicit acceptance. Read ${TERMS_URL} and send "terms_accepted": "${TERMS_VERSION}".` };
  }
  return versionError();
}

/** Optional explicit acceptance (USDC instructions, sandbox): explicit, by_use, or an error for a stale version. */
export function optionalAcceptance(value) {
  if (value == null || value === '') return { kind: 'by_use' };
  if (value === TERMS_VERSION) return { kind: 'explicit' };
  return { error: versionError() };
}

/** Records that a settled x402 payment accepted the current Terms. payerHash is a one-way hash, never the address. */
export async function recordX402Acceptance(db, payerHash, requestId) {
  const id = 'tos_' + crypto.randomUUID().replace(/-/g, '').slice(0, 20);
  await db.prepare(`
    INSERT OR IGNORE INTO terms_acceptances (id, created_at, terms_version, subject_type, subject_id, method, request_id)
    VALUES (?, ?, ?, 'x402_payer', ?, 'x402_payment', ?)
  `).bind(id, new Date().toISOString(), TERMS_VERSION, payerHash, requestId || null).run();
}
