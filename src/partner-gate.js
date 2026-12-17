/**
 * Code-level lock for paid partner tools (Fieldpanel, Slipcheck).
 *
 * Production main ships no partner routes at all. When partner tools are added,
 * paid live mode must still need BOTH a code change here (approved: true and the
 * signed partner terms version) AND ZAPTOLL_PARTNER_TERMS_VERSION set to the same
 * version. ZAPTOLL_PARTNER_MODE=live alone never turns paid partner calls on.
 */
export const PARTNER_LIVE_RELEASE = Object.freeze({ approved: false, termsVersion: null });

/** Returns null when paid partner live mode may run, otherwise the reason it is blocked. */
export function partnerLiveBlockReason(env = {}, release = PARTNER_LIVE_RELEASE) {
  if (String(env.ZAPTOLL_PARTNER_MODE || '').toLowerCase() !== 'live') return 'partner_mode_not_live';
  if (!release?.approved || !release.termsVersion) return 'partner_live_not_released';
  if (String(env.ZAPTOLL_PARTNER_TERMS_VERSION || '') !== release.termsVersion) return 'partner_terms_version_mismatch';
  return null;
}
