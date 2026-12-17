/**
 * Terms version and acceptance plumbing (clickwrap plus accept-by-use for agents).
 *
 * TERMS_VERSION must equal the "Last updated" date on the /terms page
 * (test/terms-acceptance.test.js checks this). When counsel's rewritten terms
 * ship, update the page and this constant in the same commit. Every acceptance
 * row records the version in effect at that moment.
 *
 * The notice text below is a pointer to the Terms, not legal language. The
 * binding wording lives on the Terms page and is counsel's to write.
 */
export const TERMS_VERSION = '2026-12-14';
export const TERMS_URL = 'https://zaptoll.com/terms';
export const PRIVACY_URL = 'https://zaptoll.com/privacy';

export const ACCEPTANCE_NOTICE = `Creating a key, calling a tool with a key, or paying (card, USDC or x402) means you accept the ZapToll Terms at ${TERMS_URL} (version ${TERMS_VERSION}). If an AI agent or script does this for you, it does so on your behalf. If you do not accept, do not continue.`;

/** Methods recorded in terms_acceptances.method. */
export const ACCEPTANCE_METHODS = Object.freeze([
  'clickwrap',            // homepage button "Create free key and accept Terms"
  'api_key_create',       // POST /v1/keys from an agent or script (accept-by-use notice returned)
  'stripe_checkout',      // card top-up session created
  'usdc_instructions',    // Solana USDC top-up instructions requested
  'sandbox_topup',        // test-only top-up
  'x402_payment',         // settled x402 payment (payer stored as a one-way hash)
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

/**
 * Reads the optional clickwrap fields on POST /v1/keys.
 * accept_terms: true marks an explicit click. terms_version, when sent, must be
 * the current version, so a page or agent holding stale terms is refused
 * instead of silently recorded against the wrong text.
 */
export function readKeyAcceptance(body, { require = false } = {}) {
  const accepted = body?.accept_terms === true;
  const version = body?.terms_version;
  if (version != null && version !== TERMS_VERSION) {
    return { error: { status: 409, code: 'terms_version_mismatch', message: `The current Terms version is ${TERMS_VERSION}. Read ${TERMS_URL} and send that version.` } };
  }
  if (require && !accepted) {
    return { error: { status: 400, code: 'terms_not_accepted', message: `Send "accept_terms": true after reading ${TERMS_URL} (version ${TERMS_VERSION}).` } };
  }
  return { method: accepted ? 'clickwrap' : 'api_key_create' };
}

/** Records that a settled x402 payment accepted the current Terms. payerHash is a one-way hash, never the address. */
export async function recordX402Acceptance(db, payerHash, requestId) {
  const id = 'tos_' + crypto.randomUUID().replace(/-/g, '').slice(0, 20);
  await db.prepare(`
    INSERT OR IGNORE INTO terms_acceptances (id, created_at, terms_version, subject_type, subject_id, method, request_id)
    VALUES (?, ?, ?, 'x402_payer', ?, 'x402_payment', ?)
  `).bind(id, new Date().toISOString(), TERMS_VERSION, payerHash, requestId || null).run();
}
