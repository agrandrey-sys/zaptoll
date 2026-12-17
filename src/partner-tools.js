import { HttpError } from './errors.js';
import { PRICES } from './prices.js';
import { PARTNER_LIVE_RELEASE } from './partner-gate.js';

/**
 * Fieldpanel and Slipcheck partner calls.
 *
 * ZAPTOLL_PARTNER_MODE=test signs mode "test" and is refused on production hosts.
 * ZAPTOLL_PARTNER_MODE=live is NOT enough to charge. Live mode also needs the
 * code-level release gate PARTNER_LIVE_RELEASE (committed as approved: false)
 * and ZAPTOLL_PARTNER_TERMS_VERSION equal to the release's termsVersion. Until a
 * reviewed commit flips the gate, live mode answers 403 partner_live_not_released
 * before any charge, on every host.
 * Slipcheck stays off in live mode unless SLIPCHECK_LIVE=true. A missing secret
 * or origin in live mode returns 403 and does not charge. Test mode still
 * returns 501 for a missing secret or origin.
 *
 * Fieldpanel (src/payments.ts verifyPayment on cursor/fieldpanel-mvp-78b3):
 *   POST {FIELDPANEL_ORIGIN}/v1/tests
 *   Body: the caller's test JSON. The receipt is NOT in the body.
 *   Header X-Zaptoll-Receipt: plain JSON {receipt_id, credits, tool, mode}.
 *   Header X-Zaptoll-Signature: t=<unix seconds>,v1=<lowercase hex>
 *   HMAC-SHA256 over `${t}.${receipt_id}.${credits}.${tool}.${sha256 hex of the raw body}`.
 *   At commit bbdc898, MODE=sandbox accepts a signed mode "test" receipt (unsigned
 *   mode "sandbox" is still accepted there). MODE=live accepts only a signed
 *   mode "live" receipt. Tool/credit mismatch is 402. A bad or stale signature
 *   (5 minutes) or a replayed receipt_id is rejected. HMAC format is unchanged.
 *
 * Slipcheck (src/pay.ts authorizeFieldpanel at commit d549c17) uses the same
 *   receipt shape. POST {SLIPCHECK_URL}/v1/check. The body is the image JSON.
 *   X-Zaptoll-Receipt is plain JSON {receipt_id, credits:30, tool:"slipcheck", mode}.
 *   X-Zaptoll-Signature is t=,v1= over the raw body hash. That verifier accepts
 *   only mode "test" (anything else is 403). A bad or stale signature is 401.
 *   credits other than 30, or a reused receipt_id, is 402. The older base64url
 *   receipt is no longer what we send. Live mode therefore leaves Slipcheck off
 *   unless SLIPCHECK_LIVE=true, and then still signs mode "live".
 *
 * The shared secret is read from ZAPTOLL_SHARED_SECRET. The caller's API key is never forwarded.
 */

const textEncoder = new TextEncoder();

export const RECEIPT_MAX_AGE_SEC = 300;
export const RECEIPT_HEADER = 'X-Zaptoll-Receipt';
export const SIGNATURE_HEADER = 'X-Zaptoll-Signature';
export const UPSTREAM_TIMEOUT_MS = 20_000;
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
export const MAX_SLIPCHECK_BODY_BYTES = 12 * 1024 * 1024;

const STIMULUS_TYPES = ['headline_ab', 'ad_copy', 'landing_page', 'price_offer', 'video'];
const HEADLINE_MAX = 300;
const LIVE_HOSTS = new Set([
  'zaptoll.com',
  'www.zaptoll.com',
  'api.zaptoll.com',
  'zaptoll.ai',
  'www.zaptoll.ai',
  'api.zaptoll.ai',
]);

const VARIANT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  description: 'One version of the stimulus. Headline tests need text on two variants.',
  properties: {
    id: {
      type: 'string',
      minLength: 1,
      maxLength: 16,
      pattern: '^[A-Za-z0-9_-]{1,16}$',
      description: 'Short id, 1 to 16 letters, numbers, dashes, or underscores. Defaults to A and B when omitted.',
      examples: ['A'],
    },
    text: {
      type: 'string',
      minLength: 1,
      maxLength: 4000,
      description: 'Copy the panel reads. Headlines must be 8 to 300 characters. Ad copy may be longer, up to 4000.',
      examples: ['Get the report before the open'],
    },
    url: {
      type: 'string',
      format: 'uri',
      maxLength: 2048,
      description: 'Public http(s) page for a landing page or video. Headline tests are scored from text, not from this URL.',
      examples: ['https://example.com/offer'],
    },
    price_usd: {
      type: 'number',
      exclusiveMinimum: 0,
      maximum: 100000,
      description: 'Offer price in US dollars. Required on both variants when stimulus_type is price_offer.',
      examples: [19],
    },
  },
};

function panelSchema(personas) {
  return {
    stimulus_type: {
      type: 'string',
      enum: STIMULUS_TYPES,
      description: 'What is being tested: headline_ab, ad_copy, landing_page, price_offer, or video. Only headline pairs are a measured domain.',
      examples: ['headline_ab'],
    },
    audience: {
      type: 'string',
      minLength: 3,
      maxLength: 500,
      description: 'Who the synthetic panel represents, in plain words. 3 to 500 characters. Very narrow audiences can be rejected.',
      examples: ['US adults who read market news'],
    },
    panel_size: {
      type: 'integer',
      enum: [personas],
      description: `Must be ${personas} for this tool. Omit it and ZapToll sends ${personas}. A different size is rejected and not charged.`,
      examples: [personas],
    },
    variants: {
      type: 'array',
      minItems: 1,
      maxItems: 2,
      description: 'One or two versions to compare. headline_ab and price_offer need exactly two. Each item has an id and text, a url, or a price.',
      items: VARIANT_SCHEMA,
      examples: [[{ id: 'A', text: 'Get the report before the open' }, { id: 'B', text: 'Morning report with five tickers' }]],
    },
    baseline_click_rate: {
      type: 'number',
      exclusiveMinimum: 0,
      exclusiveMaximum: 1,
      description: 'Optional assumed click rate between 0 and 1, exclusive. Used only to rescale an index. It is not a measured probability.',
      examples: [0.02],
    },
  };
}

function panelTool(name, priceKey, personas, usd) {
  return {
    name,
    priceKey,
    service: 'fieldpanel',
    personas,
    title: `Synthetic customer panel, ${personas} personas (test mode)`,
    summary: `Synthetic reactions from ${personas} personas. ZapToll charges ${PRICES[priceKey].credits} credits ($${usd}), then POSTs your JSON to Fieldpanel with a signed receipt in X-Zaptoll-Receipt. Test mode signs mode test. Live mode signs mode live. Fieldpanel does not collect the money. Any non-200 is refunded. Not real shoppers. Headline pairs are the only measured domain.`,
    inputProperties: panelSchema(personas),
    required: ['stimulus_type', 'audience', 'variants'],
  };
}

const SAMPLE_IMAGE = 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=';

export const PARTNER_TOOLS = [
  panelTool('customer_panel_test_120', 'customerPanel120', 120, '5.000'),
  panelTool('customer_panel_test_360', 'customerPanel360', 360, '12.000'),
  panelTool('customer_panel_test_960', 'customerPanel960', 960, '25.000'),
  {
    name: 'slipcheck',
    priceKey: 'slipcheck',
    service: 'slipcheck',
    personas: null,
    title: 'Fake receipt check (test mode)',
    summary: 'One receipt image check for 30 credits ($0.03). Send image_base64 (max 8 MB), optional kind (receipt or refund_photo), and an optional purchase record. Images over 8 MB are rejected before any charge. Any non-200 from Slipcheck is refunded. Stays off in live mode unless SLIPCHECK_LIVE=true. A signal, not proof a receipt is real.',
    inputProperties: {
      image_base64: {
        type: 'string',
        minLength: 44,
        maxLength: 12_000_000,
        description: 'JPEG, PNG, or GIF as base64, or a data:image URL. Decoded image must be at least 32 bytes and at most 8 MB. Larger images are rejected and not charged.',
        examples: [SAMPLE_IMAGE],
      },
      kind: {
        type: 'string',
        enum: ['receipt', 'refund_photo'],
        description: 'receipt (default) or refund_photo. Refund-photo scores are not covered by the published receipt benchmark.',
        examples: ['receipt'],
      },
      purchase: {
        type: 'object',
        description: 'Optional merchant, date, and total from the card or the books. When all three are present, Slipcheck can compare them with the image.',
        examples: [{ merchant: 'Cafe North', date: '2026-12-16', total: '4.50' }],
      },
    },
    required: ['image_base64'],
  },
];

export const PARTNER_BY_NAME = new Map(PARTNER_TOOLS.map((tool) => [tool.name, tool]));
export const PARTNER_BY_PATH = new Map(PARTNER_TOOLS.map((tool) => [PRICES[tool.priceKey].path, tool]));

/**
 * Release gate for paid partner calls (Fieldpanel, Slipcheck) in live mode.
 *
 * This is deliberately a committed constant, not an environment variable, so a
 * single env change cannot start charging. Turning live on requires a reviewed
 * commit that sets approved: true and termsVersion to the partner terms version
 * counsel approved, plus ZAPTOLL_PARTNER_TERMS_VERSION set to that same value on
 * the Worker. test/partner-live-gate.test.js fails if this is flipped without
 * updating the test, so the change is visible in review.
 *
 * Status on 2026-12-16: partner terms do not exist yet. Keep approved: false.
 */
// The one committed release flag lives in src/partner-gate.js (shared with main).
export { PARTNER_LIVE_RELEASE };

function truthy(value) {
  return ['1', 'true', 'yes', 'on'].includes(String(value || '').trim().toLowerCase());
}

/** Why live mode is blocked, or null when the release gate is open. */
export function partnerLiveBlockReason(env = {}, release = PARTNER_LIVE_RELEASE) {
  if (!release || release.approved !== true) return 'release_gate_closed';
  const releaseTerms = typeof release.termsVersion === 'string' ? release.termsVersion.trim() : '';
  if (!releaseTerms) return 'release_gate_closed';
  const envTerms = String(env.ZAPTOLL_PARTNER_TERMS_VERSION || '').trim();
  if (envTerms !== releaseTerms) return 'terms_version_mismatch';
  return null;
}

// The release argument exists only so tests can model a future approved
// release. Production code always calls this with the committed constant.
export function partnerConfigFromEnv(env = {}, release = PARTNER_LIVE_RELEASE) {
  const requested = String(env.ZAPTOLL_PARTNER_MODE || '').trim().toLowerCase();
  let timeoutMs = null;
  if (env.PARTNER_TIMEOUT_MS != null && env.PARTNER_TIMEOUT_MS !== '') {
    const n = Number(env.PARTNER_TIMEOUT_MS);
    if (Number.isInteger(n) && n >= 20 && n <= 120_000) timeoutMs = n;
  }
  let mode = requested === 'test' || requested === 'live' ? requested : 'off';
  let liveBlocked = null;
  if (mode === 'live') {
    liveBlocked = partnerLiveBlockReason(env, release);
    if (liveBlocked) mode = 'live_blocked';
  }
  return {
    mode,
    liveBlocked,
    secret: typeof env.ZAPTOLL_SHARED_SECRET === 'string' ? env.ZAPTOLL_SHARED_SECRET : '',
    fieldpanelOrigin: String(env.FIELDPANEL_ORIGIN || '').trim(),
    slipcheckUrl: String(env.SLIPCHECK_URL || '').trim(),
    slipcheckLive: truthy(env.SLIPCHECK_LIVE),
    timeoutMs,
  };
}

export function hostnameOf(hostHeader) {
  return String(hostHeader || '').split(':')[0].trim().toLowerCase();
}

export function assertPartnerCallable(partner, hostname, tool) {
  if (partner?.mode === 'live_blocked') {
    throw new HttpError(403, 'partner_live_not_released', 'Paid partner tools are locked in code until their terms are approved. ZAPTOLL_PARTNER_MODE=live alone does not enable them. This call was not charged.');
  }
  if (!partner || (partner.mode !== 'test' && partner.mode !== 'live')) {
    throw new HttpError(403, 'partner_test_only', 'Fieldpanel and Slipcheck run only when ZAPTOLL_PARTNER_MODE is test or live. This call was not charged.');
  }
  if (partner.mode === 'test' && LIVE_HOSTS.has(hostnameOf(hostname))) {
    throw new HttpError(403, 'partner_test_only', 'Fieldpanel and Slipcheck are not callable on the production host while ZAPTOLL_PARTNER_MODE=test. This call was not charged.');
  }
  if (partner.mode === 'live' && tool?.service === 'slipcheck' && !partner.slipcheckLive) {
    throw new HttpError(403, 'slipcheck_not_live', 'Slipcheck stays off while ZAPTOLL_PARTNER_MODE=live unless SLIPCHECK_LIVE=true. This call was not charged.');
  }
}

function isRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function cleanCopy(value, name, min, max) {
  if (typeof value !== 'string') throw new HttpError(400, 'invalid_input', `${name} must be a string.`);
  const text = value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim();
  if (text.length < min || text.length > max) {
    throw new HttpError(400, 'invalid_input', `${name} must be ${min} to ${max} characters.`);
  }
  return text;
}

function variantFrom(value, fallbackId) {
  if (!isRecord(value)) throw new HttpError(400, 'invalid_input', 'Each variant must be an object.');
  const id = typeof value.id === 'string' && value.id.trim() ? value.id.trim() : fallbackId;
  if (!/^[A-Za-z0-9_-]{1,16}$/.test(id)) {
    throw new HttpError(400, 'invalid_input', 'Variant ids must be 1–16 letters, numbers, dashes, or underscores.');
  }
  const text = typeof value.text === 'string' ? value.text.trim() : '';
  const url = typeof value.url === 'string' ? value.url.trim() : '';
  if (text.length > 4000) throw new HttpError(400, 'invalid_input', 'Variant text must be 4000 characters or fewer.');
  let priceUsd;
  if (value.price_usd != null && value.price_usd !== '') {
    if (typeof value.price_usd !== 'number' || !Number.isFinite(value.price_usd) || value.price_usd <= 0 || value.price_usd > 100_000) {
      throw new HttpError(400, 'invalid_input', 'price_usd must be a number greater than 0 and at most 100000.');
    }
    priceUsd = value.price_usd;
  }
  const variant = { id };
  if (text) variant.text = text;
  if (url) variant.url = url;
  if (priceUsd != null) variant.price_usd = priceUsd;
  return variant;
}

function parsePanelInput(tool, input) {
  const stimulus = input.stimulus_type;
  if (typeof stimulus !== 'string' || !STIMULUS_TYPES.includes(stimulus)) {
    throw new HttpError(400, 'invalid_input', 'stimulus_type must be headline_ab, ad_copy, landing_page, price_offer, or video.');
  }
  const audience = cleanCopy(input.audience, 'audience', 3, 500);
  const panelSize = input.panel_size == null ? tool.personas : input.panel_size;
  if (panelSize !== tool.personas) {
    throw new HttpError(400, 'panel_size_mismatch', `${tool.name} requires panel_size ${tool.personas}. This call was not charged.`);
  }
  if (!Array.isArray(input.variants) || input.variants.length < 1 || input.variants.length > 2) {
    throw new HttpError(400, 'invalid_input', 'variants must be an array of one or two items.');
  }
  const variants = input.variants.map((item, index) => variantFrom(item, index === 0 ? 'A' : 'B'));
  if (new Set(variants.map((item) => item.id)).size !== variants.length) {
    throw new HttpError(400, 'invalid_input', 'Variant ids must be unique.');
  }
  if (stimulus === 'headline_ab') {
    if (variants.length !== 2) throw new HttpError(400, 'invalid_input', 'A headline test needs exactly two variants.');
    for (const variant of variants) {
      if (!variant.text || variant.text.length < 8 || variant.text.length > HEADLINE_MAX) {
        throw new HttpError(400, 'invalid_input', `Each headline must be 8–${HEADLINE_MAX} characters. Longer copy uses stimulus_type ad_copy, which is outside the measured domain.`);
      }
    }
    const [left, right] = variants;
    if (left.text.replace(/\s+/g, ' ') === right.text.replace(/\s+/g, ' ')) {
      throw new HttpError(400, 'invalid_input', 'The two headlines are the same text.');
    }
  }
  if (stimulus === 'ad_copy' && variants.some((variant) => !variant.text)) {
    throw new HttpError(400, 'invalid_input', 'Ad copy needs text on every variant.');
  }
  if ((stimulus === 'landing_page' || stimulus === 'video') && variants.some((variant) => !variant.url && !variant.text)) {
    throw new HttpError(400, 'invalid_input', 'Each variant needs a URL or text.');
  }
  if (stimulus === 'price_offer') {
    if (variants.length !== 2) throw new HttpError(400, 'invalid_input', 'A price test needs exactly two offers.');
    if (variants.some((variant) => variant.price_usd == null)) throw new HttpError(400, 'invalid_input', 'Each offer needs price_usd.');
  }
  const body = { stimulus_type: stimulus, audience, panel_size: panelSize, variants };
  if (input.baseline_click_rate != null) {
    const rate = input.baseline_click_rate;
    if (typeof rate !== 'number' || rate <= 0 || rate >= 1) {
      throw new HttpError(400, 'invalid_input', 'baseline_click_rate must be between 0 and 1, exclusive.');
    }
    body.baseline_click_rate = rate;
  }
  return body;
}

export function decodeImageBase64(value) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new HttpError(400, 'invalid_input', 'image_base64 is required.');
  }
  const trimmed = value.replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/, '').replace(/\s/g, '');
  if (trimmed.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4 + 8) {
    throw new HttpError(413, 'too_large', 'Image exceeds 8 MB. This call was not charged.');
  }
  let binary;
  try {
    binary = atob(trimmed);
  } catch {
    throw new HttpError(400, 'invalid_input', 'image_base64 is not valid base64.');
  }
  if (binary.length < 32) throw new HttpError(400, 'empty_image', 'Image is empty or shorter than 32 bytes. This call was not charged.');
  if (binary.length > MAX_IMAGE_BYTES) throw new HttpError(413, 'too_large', 'Image exceeds 8 MB. This call was not charged.');
  return trimmed;
}

function parseSlipcheckInput(input) {
  const image = decodeImageBase64(input.image_base64);
  const body = { image_base64: image };
  if (input.kind != null && input.kind !== '') {
    if (input.kind !== 'receipt' && input.kind !== 'refund_photo') {
      throw new HttpError(400, 'invalid_input', 'kind must be receipt or refund_photo.');
    }
    body.kind = input.kind;
  }
  if (input.purchase != null) {
    if (!isRecord(input.purchase)) throw new HttpError(400, 'invalid_input', 'purchase must be an object.');
    body.purchase = input.purchase;
  }
  return body;
}

export function parsePartnerInput(tool, body) {
  const input = isRecord(body) ? body : {};
  if (tool.service === 'fieldpanel') return parsePanelInput(tool, input);
  return parseSlipcheckInput(input);
}

export async function sha256HexBytes(bytes) {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

const hmacKeyCache = new Map();

export async function preparePartnerHmac(secret) {
  if (!secret || hmacKeyCache.has(secret)) return;
  if (hmacKeyCache.size >= 4) hmacKeyCache.clear();
  const key = await crypto.subtle.importKey(
    'raw',
    textEncoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  hmacKeyCache.set(secret, key);
}

async function hmacSha256Hex(secret, payload) {
  let key = hmacKeyCache.get(secret);
  if (!key) {
    await preparePartnerHmac(secret);
    key = hmacKeyCache.get(secret);
  }
  const mac = await crypto.subtle.sign('HMAC', key, textEncoder.encode(payload));
  return [...new Uint8Array(mac)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

function originOf(value, name) {
  if (!value) throw new HttpError(501, 'partner_not_configured', `${name} is not set. This call was not charged.`);
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw new HttpError(501, 'partner_not_configured', `${name} is not a valid URL. This call was not charged.`);
  }
  const local = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && local)) {
    throw new HttpError(501, 'partner_not_configured', `${name} must be https. This call was not charged.`);
  }
  return parsed.origin;
}

function upstreamUrl(partner, tool) {
  if (!partner?.secret) {
    throw new HttpError(501, 'partner_not_configured', 'ZAPTOLL_SHARED_SECRET is not set. This call was not charged.');
  }
  if (tool.service === 'fieldpanel') return `${originOf(partner.fieldpanelOrigin, 'FIELDPANEL_ORIGIN')}/v1/tests`;
  return `${originOf(partner.slipcheckUrl, 'SLIPCHECK_URL')}/v1/check`;
}

export function partnerPreflight(partner, hostname, tool) {
  assertPartnerCallable(partner, hostname, tool);
  try {
    return upstreamUrl(partner, tool);
  } catch (err) {
    if (partner?.mode === 'live') {
      throw new HttpError(403, 'partner_not_configured', 'Partner tools are off until the live origin and ZAPTOLL_SHARED_SECRET are set. This call was not charged.');
    }
    throw err;
  }
}

function partnerError(status, code, message) {
  throw new HttpError(status, code, message, { refund: true });
}

/**
 * Opaque, stable per-customer reference for Slipcheck's previously_seen scope.
 * HMAC of the ZapToll key id under the shared secret, 32 hex. Slipcheck never
 * sees the key or key id, and the value is the same for every call by one key.
 */
export async function customerReference(secret, keyId) {
  if (!secret || !keyId) return null;
  return (await hmacSha256Hex(secret, `zaptoll-customer:v1:${keyId}`)).slice(0, 32);
}

async function signedReceiptHeaders({ input, receiptId, tool, secret, nowMs, idempotencyKey, partnerMode, customerKeyId }) {
  const raw = JSON.stringify(input);
  const bodyHash = await sha256HexBytes(textEncoder.encode(raw));
  const timestampSec = Math.floor(nowMs / 1000);
  const receiptMode = partnerMode === 'live' ? 'live' : 'test';
  const receipt = {
    receipt_id: receiptId,
    credits: PRICES[tool.priceKey].credits,
    tool: tool.name,
    mode: receiptMode,
  };
  const payload = `${timestampSec}.${receipt.receipt_id}.${receipt.credits}.${receipt.tool}.${bodyHash}`;
  let signature = `t=${timestampSec},v1=${await hmacSha256Hex(secret, payload)}`;
  // Slipcheck scopes reuse per payer, so it gets a signed per-customer reference.
  // v2 covers mode and customer as well as the v1 fields.
  if (tool.service === 'slipcheck') {
    const customer = await customerReference(secret, customerKeyId);
    if (customer) {
      receipt.customer = customer;
      const v2 = `${timestampSec}.${receipt.receipt_id}.${receipt.credits}.${receipt.tool}.${receipt.mode}.${customer}.${bodyHash}`;
      signature += `,v2=${await hmacSha256Hex(secret, v2)}`;
    }
  }
  const headers = {
    'content-type': 'application/json',
    [RECEIPT_HEADER]: JSON.stringify(receipt),
    [SIGNATURE_HEADER]: signature,
  };
  // Fieldpanel stores the full report in KV before it responds, and stores it
  // again when Idempotency-Key is present. Slipcheck's body is small, so the
  // header stays. ZapToll still claims the key itself, so a retry is not charged twice.
  if (idempotencyKey && tool.service !== 'fieldpanel') headers['Idempotency-Key'] = idempotencyKey;
  return { raw, headers };
}

const PARTNER_RETAIN_BYTES = 16 * 1024;

export function streamPartnerSuccess({ upstream, meta, tail, headers, onRetained }) {
  const encoder = new TextEncoder();
  const prefix = `${JSON.stringify(meta).slice(0, -1)},"result":`;
  const suffix = `,${JSON.stringify(tail).slice(1)}`;
  let retained = [];
  let retainedBytes = 0;
  let dropped = false;
  let finished = false;
  const finish = () => {
    if (finished || typeof onRetained !== 'function') return;
    finished = true;
    if (dropped) {
      onRetained(null);
      return;
    }
    const raw = new TextDecoder().decode(concatBytes(retained));
    onRetained(raw.length ? raw : 'null');
  };
  if (!upstream) {
    finish();
    return new Response(`${prefix}null${suffix}`, { status: 200, headers });
  }
  const reader = upstream.getReader();
  const stream = new ReadableStream({
    async start(controller) {
      controller.enqueue(encoder.encode(prefix));
      try {
        let any = false;
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value || !value.byteLength) continue;
          any = true;
          controller.enqueue(value);
          if (!dropped) {
            retainedBytes += value.byteLength;
            if (retainedBytes > PARTNER_RETAIN_BYTES) {
              dropped = true;
              retained = [];
            } else {
              retained.push(value);
            }
          }
        }
        if (!any) controller.enqueue(encoder.encode('null'));
        controller.enqueue(encoder.encode(suffix));
        controller.close();
        finish();
      } catch (err) {
        finish();
        controller.error(err);
      }
    },
    cancel() {
      finish();
      return reader.cancel();
    },
  });
  return new Response(stream, { status: 200, headers });
}

function concatBytes(parts) {
  const size = parts.reduce((sum, part) => sum + part.byteLength, 0);
  const out = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

async function fetchPartner({ tool, input, partner, fetchImpl, receiptId, nowMs = Date.now(), idempotencyKey, customerKeyId }) {
  const url = upstreamUrl(partner, tool);
  const timeoutMs = partner.timeoutMs ?? UPSTREAM_TIMEOUT_MS;
  const signed = await signedReceiptHeaders({
    input,
    receiptId,
    tool,
    secret: partner.secret,
    nowMs,
    idempotencyKey,
    partnerMode: partner.mode,
    customerKeyId,
  });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url, {
      method: 'POST',
      headers: signed.headers,
      body: signed.raw,
      signal: controller.signal,
    });
    if (response.status !== 200) {
      clearTimeout(timer);
      try { await response.body?.cancel(); } catch { /* already closed */ }
      const code = response.status === 401 ? 'partner_unauthorized' : response.status === 402 ? 'partner_price_mismatch' : response.status === 403 ? 'partner_forbidden' : 'partner_rejected';
      partnerError(502, code, `${tool.service} returned HTTP ${response.status}. Credits were refunded.`);
    }
    const upstream = response.body;
    if (upstream) {
      const reader = upstream.getReader();
      const wrapped = new ReadableStream({
        async pull(controllerOut) {
          try {
            const chunk = await reader.read();
            if (chunk.done) {
              clearTimeout(timer);
              controllerOut.close();
              return;
            }
            controllerOut.enqueue(chunk.value);
          } catch (err) {
            clearTimeout(timer);
            controllerOut.error(err);
          }
        },
        cancel(reason) {
          clearTimeout(timer);
          return reader.cancel(reason);
        },
      });
      return { upstream: wrapped, mode: partner.mode === 'live' ? 'live' : 'test', receiptId, tool };
    }
    clearTimeout(timer);
    return { upstream: null, mode: partner.mode === 'live' ? 'live' : 'test', receiptId, tool };
  } catch (err) {
    clearTimeout(timer);
    if (err instanceof HttpError) throw err;
    const aborted = err?.name === 'AbortError' || err?.name === 'TimeoutError';
    if (aborted) partnerError(504, 'partner_timeout', `${tool.service} did not answer within ${timeoutMs} ms. Credits were refunded.`);
    partnerError(502, 'partner_unreachable', `${tool.service} could not be reached. Credits were refunded.`);
  }
}

export async function openPartnerCall(args) {
  const opened = await fetchPartner(args);
  return {
    object: 'partner_result',
    service: args.tool.service,
    tool: args.tool.name,
    mode: opened.mode,
    receipt_id: opened.receiptId,
    partner_status: 200,
    upstream: opened.upstream,
  };
}

export async function runPartnerTool(args) {
  const opened = await openPartnerCall(args);
  const text = opened.upstream ? await new Response(opened.upstream).text() : '';
  let result;
  try {
    result = text ? JSON.parse(text) : {};
  } catch {
    result = { raw: text.slice(0, 4000) };
  }
  if (!result || typeof result !== 'object' || Array.isArray(result)) result = { value: result };
  return {
    object: opened.object,
    service: opened.service,
    tool: opened.tool,
    mode: opened.mode,
    receipt_id: opened.receipt_id,
    partner_status: 200,
    result,
  };
}

export function partnerToolMcpDefs({ priceLabel, billed, authNote, balanceNote }) {
  return PARTNER_TOOLS.map((tool) => {
    const credits = PRICES[tool.priceKey].credits;
    const testNote = 'Runs when ZAPTOLL_PARTNER_MODE is test or live. Test mode is refused on zaptoll.com and api.zaptoll.com. Live mode is locked in code until partner terms are approved: ZAPTOLL_PARTNER_MODE=live alone returns 403 partner_live_not_released and does not charge. Slipcheck stays off in live mode unless SLIPCHECK_LIVE=true. A missing live origin or secret returns 403 and does not charge. The caller API key is not forwarded.';
    return {
      name: tool.name,
      title: tool.title,
      description: `${tool.summary} Price: ${priceLabel(credits)} when the partner returns HTTP 200. Any other partner response, including 401, 402, 403, 5xx, and timeouts, is refunded. Upstream timeout is ${UPSTREAM_TIMEOUT_MS / 1000} seconds. ${testNote} ${balanceNote} ${authNote} Do not use it for live card charges, stock quotes, web search, or as proof a result is real. The JSON result matches outputSchema.`,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        description: `Arguments for ${tool.name}. ZapToll adds the signed receipt headers. Do not send a receipt, a signature, or an API key.`,
        properties: tool.inputProperties,
        required: tool.required,
      },
      outputSchema: {
        type: 'object',
        additionalProperties: false,
        description: 'Partner result plus the price and remaining balance. mode is test or live.',
        properties: {
          object: { type: 'string', enum: ['partner_result'], description: 'Always partner_result.', examples: ['partner_result'] },
          service: { type: 'string', enum: [tool.service], description: 'Upstream service that accepted the receipt.', examples: [tool.service] },
          tool: { type: 'string', enum: [tool.name], description: 'Tool name on the receipt.', examples: [tool.name] },
          mode: { type: 'string', enum: ['test', 'live'], description: 'test when ZAPTOLL_PARTNER_MODE=test, live when it is live.', examples: ['test', 'live'] },
          receipt_id: { type: 'string', description: 'Fresh receipt id for this call. Slipcheck treats the same id as single-use.', examples: ['rcpt_01J'] },
          partner_status: { type: 'integer', enum: [200], description: 'Upstream HTTP status. Non-200 calls are refunded and do not return this object.', examples: [200] },
          result: { type: 'object', description: 'JSON body from the partner. Fieldpanel reports collected_by_fieldpanel_usd 0.', examples: [{ collected_by_fieldpanel_usd: 0 }] },
          ...billed,
        },
        required: ['object', 'service', 'tool', 'mode', 'receipt_id', 'partner_status', 'result', 'credits_charged', 'balance_credits', 'balance_usd', 'latency_ms', 'request_id'],
      },
    };
  });
}

const headlineExample = (size) => ({
  arguments: {
    stimulus_type: 'headline_ab',
    audience: 'US adults who read market news',
    panel_size: size,
    variants: [
      { id: 'A', text: 'Get the report before the open' },
      { id: 'B', text: 'Morning report with five tickers' },
    ],
  },
});

export const PARTNER_EXAMPLES = {
  customer_panel_test_120: { ...headlineExample(120), note: 'Test mode only. panel_size must be 120. 5,000 credits ($5). Refunded unless Fieldpanel returns 200.' },
  customer_panel_test_360: { ...headlineExample(360), note: 'Test mode only. panel_size must be 360. 12,000 credits ($12). A new key starts at 5,000 credits.' },
  customer_panel_test_960: { ...headlineExample(960), note: 'Test mode only. panel_size must be 960. 25,000 credits ($25).' },
  slipcheck: {
    arguments: { image_base64: SAMPLE_IMAGE, kind: 'receipt' },
    note: 'Test mode only. 30 credits ($0.03). image_base64 max 8 MB. Refunded unless Slipcheck returns 200.',
  },
};
