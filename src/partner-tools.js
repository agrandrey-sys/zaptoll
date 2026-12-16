import { HttpError } from './errors.js';
import { PRICES } from './prices.js';

/**
 * Test-mode paid tools that charge on ZapToll, then call Fieldpanel or Slipcheck
 * with a signed receipt. The signature contract (must match those services):
 *
 *   Header: X-Zaptoll-Signature: t=<unix seconds>,v1=<lowercase hex>
 *   HMAC-SHA256 key: ZAPTOLL_SHARED_SECRET
 *   Signed string: `${t}.${receipt_id}.${credits}.${tool}.${sha256 hex of the raw JSON body}`
 *   Reject when |now - t| > 300 seconds (401).
 *   Reject when tool or credits do not match the price table (402).
 *   mode in the JSON body is always "test".
 *
 * ZapToll refunds the charge on any non-200 response, network error, or timeout.
 * These tools stay off unless ZAPTOLL_PARTNER_MODE=test, and they refuse the
 * production hosts even then. The shared secret is read from the environment only.
 */

const textEncoder = new TextEncoder();

export const RECEIPT_MAX_AGE_SEC = 300;
export const RECEIPT_HEADER = 'X-Zaptoll-Signature';
export const RECEIPT_MODE = 'test';

const LIVE_HOSTS = new Set([
  'zaptoll.com',
  'www.zaptoll.com',
  'api.zaptoll.com',
  'zaptoll.ai',
  'www.zaptoll.ai',
  'api.zaptoll.ai',
]);

const panelInput = {
  stimulus: {
    type: 'string',
    minLength: 1,
    maxLength: 4000,
    description: 'The headline, ad, or offer the synthetic customers react to. 1 to 4000 characters.',
    examples: ['Longer headline: Get the report before the market opens'],
  },
  question: {
    type: 'string',
    minLength: 1,
    maxLength: 500,
    description: 'Optional question to ask the panel. Defaults to which version they would click.',
    examples: ['Which headline would you click?'],
  },
};

function panelTool(name, priceKey, personas, usd) {
  return {
    name,
    priceKey,
    service: 'fieldpanel',
    personas,
    title: `Synthetic customer panel, ${personas} personas (test mode)`,
    summary: `TEST MODE ONLY. Synthetic reactions from ${personas} personas. ZapToll charges ${PRICES[priceKey].credits} credits ($${usd}), then sends a signed test receipt to Fieldpanel. Fieldpanel does not collect the money (collected_by_fieldpanel_usd is 0 on a match). Any non-200 is refunded. Not real shoppers and not a live charge.`,
    inputProperties: panelInput,
    required: ['stimulus'],
  };
}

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
    summary: 'TEST MODE ONLY. One receipt check for $0.03 (30 credits): inside the $0.02–$0.05 band, above a 1–2 cent image flag and under a 5 cent ceiling. ZapToll charges 30 credits, then sends a signed test receipt to Slipcheck. Any non-200 is refunded. A test signal about the receipt text, not proof a receipt is real and not a live charge.',
    inputProperties: {
      text: {
        type: 'string',
        minLength: 1,
        maxLength: 8000,
        description: 'The receipt text to check: merchant, date, lines, and total, as plain text. 1 to 8000 characters. This test tool does not accept a card number.',
        examples: ['Cafe North\n2026-12-16\nCoffee 4.50\nTotal 4.50'],
      },
    },
    required: ['text'],
  },
];

export const PARTNER_BY_NAME = new Map(PARTNER_TOOLS.map((tool) => [tool.name, tool]));
export const PARTNER_BY_PATH = new Map(PARTNER_TOOLS.map((tool) => [PRICES[tool.priceKey].path, tool]));

export function partnerConfigFromEnv(env = {}) {
  const requested = String(env.ZAPTOLL_PARTNER_MODE || '').trim().toLowerCase();
  let timeoutMs = null;
  if (env.PARTNER_TIMEOUT_MS != null && env.PARTNER_TIMEOUT_MS !== '') {
    const n = Number(env.PARTNER_TIMEOUT_MS);
    if (Number.isInteger(n) && n >= 20 && n <= 120_000) timeoutMs = n;
  }
  return {
    mode: requested === 'test' ? 'test' : 'off',
    secret: typeof env.ZAPTOLL_SHARED_SECRET === 'string' ? env.ZAPTOLL_SHARED_SECRET : '',
    fieldpanelUrl: String(env.FIELDPANEL_RECEIPT_URL || '').trim(),
    slipcheckUrl: String(env.SLIPCHECK_RECEIPT_URL || '').trim(),
    timeoutMs,
  };
}

export function hostnameOf(hostHeader) {
  return String(hostHeader || '').split(':')[0].trim().toLowerCase();
}

export function assertPartnerCallable(partner, hostname) {
  if (!partner || partner.mode !== 'test') {
    throw new HttpError(403, 'partner_test_only', 'Fieldpanel and Slipcheck run only when ZAPTOLL_PARTNER_MODE=test. This call was not charged.');
  }
  if (LIVE_HOSTS.has(hostnameOf(hostname))) {
    throw new HttpError(403, 'partner_test_only', 'Fieldpanel and Slipcheck are not callable on the production host. Use a preview worker or a local server with ZAPTOLL_PARTNER_MODE=test. This call was not charged.');
  }
}

function cleanText(value, name, max) {
  if (typeof value !== 'string') throw new HttpError(400, 'invalid_input', `${name} must be a string.`);
  const text = value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim();
  if (!text) throw new HttpError(400, 'invalid_input', `${name} is required.`);
  if (text.length > max) throw new HttpError(400, 'invalid_input', `${name} must be at most ${max} characters.`);
  return text;
}

export function parsePartnerInput(tool, body) {
  const input = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  if (tool.service === 'fieldpanel') {
    const stimulus = cleanText(input.stimulus, 'stimulus', 4000);
    const parsed = { stimulus };
    if (input.question != null && input.question !== '') parsed.question = cleanText(input.question, 'question', 500);
    return parsed;
  }
  return { text: cleanText(input.text, 'text', 8000) };
}

export async function sha256HexBytes(bytes) {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function hmacSha256Hex(secret, payload) {
  const key = await crypto.subtle.importKey(
    'raw',
    textEncoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const mac = await crypto.subtle.sign('HMAC', key, textEncoder.encode(payload));
  return [...new Uint8Array(mac)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function signaturePayload(timestampSec, receipt) {
  return `${timestampSec}.${receipt.receipt_id}.${receipt.credits}.${receipt.tool}`;
}

/**
 * Build the header Fieldpanel and Slipcheck verify.
 * `bodyHash` is the hex SHA-256 of the exact raw JSON bytes that will be sent.
 */
export async function signPartnerReceipt({ timestampSec, receipt, bodyHash, secret }) {
  if (!secret) throw new HttpError(501, 'partner_not_configured', 'ZAPTOLL_SHARED_SECRET is not set. This call was not charged.');
  const payload = `${signaturePayload(timestampSec, receipt)}.${bodyHash}`;
  const mac = await hmacSha256Hex(secret, payload);
  return `t=${timestampSec},v1=${mac}`;
}

function parseSignatureHeader(header) {
  let timestamp = '';
  let signature = '';
  for (const piece of String(header || '').split(',')) {
    const idx = piece.indexOf('=');
    if (idx === -1) continue;
    const key = piece.slice(0, idx).trim();
    const value = piece.slice(idx + 1).trim();
    if (key === 't') timestamp = value;
    if (key === 'v1' && value) signature = value;
  }
  const stamp = Number(timestamp);
  if (!timestamp || !signature || !Number.isFinite(stamp)) return null;
  return { stamp, signature: signature.toLowerCase() };
}

/**
 * Reference verifier for the receipt Fieldpanel and Slipcheck check.
 * Returns 200, 401, or 402. `prices` maps tool name to the integer credit price.
 */
export async function verifyPartnerReceipt(rawBody, header, secret, { nowSec = Math.floor(Date.now() / 1000), maxAgeSec = RECEIPT_MAX_AGE_SEC, prices = null } = {}) {
  const parsed = parseSignatureHeader(header);
  if (!secret || !parsed) return 401;
  if (Math.abs(nowSec - parsed.stamp) > maxAgeSec) return 401;
  let body;
  try {
    body = JSON.parse(rawBody);
  } catch {
    return 401;
  }
  if (!body || typeof body !== 'object' || typeof body.receipt_id !== 'string' || typeof body.tool !== 'string') return 401;
  if (!Number.isInteger(body.credits)) return 401;
  if (body.mode !== RECEIPT_MODE) return 401;
  const bodyHash = await sha256HexBytes(textEncoder.encode(rawBody));
  const expected = await hmacSha256Hex(secret, `${parsed.stamp}.${body.receipt_id}.${body.credits}.${body.tool}.${bodyHash}`);
  if (expected.length !== parsed.signature.length) return 401;
  let diff = 0;
  for (let i = 0; i < expected.length; i += 1) diff |= expected.charCodeAt(i) ^ parsed.signature.charCodeAt(i);
  if (diff !== 0) return 401;
  const table = prices || Object.fromEntries(PARTNER_TOOLS.map((tool) => [tool.name, PRICES[tool.priceKey].credits]));
  if (table[body.tool] !== body.credits) return 402;
  return 200;
}

function receiptUrl(partner, tool) {
  const url = tool.service === 'fieldpanel' ? partner.fieldpanelUrl : partner.slipcheckUrl;
  if (!url) {
    const name = tool.service === 'fieldpanel' ? 'FIELDPANEL_RECEIPT_URL' : 'SLIPCHECK_RECEIPT_URL';
    throw new HttpError(501, 'partner_not_configured', `${name} is not set. This call was not charged.`);
  }
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new HttpError(501, 'partner_not_configured', 'The partner receipt URL is not a valid URL. This call was not charged.');
  }
  const local = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && local)) {
    throw new HttpError(501, 'partner_not_configured', 'The partner receipt URL must be https. This call was not charged.');
  }
  return parsed.toString();
}

function assertReady(partner, tool) {
  if (!partner?.secret) {
    throw new HttpError(501, 'partner_not_configured', 'ZAPTOLL_SHARED_SECRET is not set. This call was not charged.');
  }
  return receiptUrl(partner, tool);
}

export function partnerPreflight(partner, hostname, tool) {
  assertPartnerCallable(partner, hostname);
  return assertReady(partner, tool);
}

function partnerError(status, code, message) {
  throw new HttpError(status, code, message, { refund: true });
}

export async function runPartnerTool({ tool, input, partner, fetchImpl, receiptId, nowMs = Date.now() }) {
  const url = assertReady(partner, tool);
  const price = PRICES[tool.priceKey];
  const receipt = {
    receipt_id: receiptId,
    tool: tool.name,
    credits: price.credits,
    mode: RECEIPT_MODE,
    input,
  };
  const raw = JSON.stringify(receipt);
  const bodyBytes = textEncoder.encode(raw);
  const bodyHash = await sha256HexBytes(bodyBytes);
  const timestampSec = Math.floor(nowMs / 1000);
  const signature = await signPartnerReceipt({ timestampSec, receipt, bodyHash, secret: partner.secret });
  const timeoutMs = partner.timeoutMs || (tool.service === 'slipcheck' ? 20_000 : 55_000);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response;
  try {
    response = await fetchImpl(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'X-Zaptoll-Signature': signature,
      },
      body: raw,
      signal: controller.signal,
    });
  } catch (err) {
    const aborted = err?.name === 'AbortError' || err?.name === 'TimeoutError';
    if (aborted) partnerError(504, 'partner_timeout', `${tool.service} did not answer within ${timeoutMs} ms. Credits were refunded.`);
    partnerError(502, 'partner_unreachable', `${tool.service} could not be reached. Credits were refunded.`);
  } finally {
    clearTimeout(timer);
  }
  const text = await response.text();
  if (response.status !== 200) {
    const code = response.status === 401 ? 'partner_unauthorized' : response.status === 402 ? 'partner_price_mismatch' : 'partner_rejected';
    partnerError(502, code, `${tool.service} returned HTTP ${response.status}. Credits were refunded.`);
  }
  let result;
  try {
    result = text ? JSON.parse(text) : {};
  } catch {
    result = { raw: text.slice(0, 4000) };
  }
  if (!result || typeof result !== 'object' || Array.isArray(result)) result = { value: result };
  return {
    object: 'partner_result',
    service: tool.service,
    tool: tool.name,
    mode: RECEIPT_MODE,
    receipt_id: receiptId,
    partner_status: 200,
    result,
  };
}

export function partnerToolMcpDefs({ priceLabel, billed, authNote, balanceNote }) {
  return PARTNER_TOOLS.map((tool) => {
    const credits = PRICES[tool.priceKey].credits;
    const testNote = 'TEST MODE ONLY: the call is refused unless ZAPTOLL_PARTNER_MODE=test, and it is refused on zaptoll.com and api.zaptoll.com even then. Nothing is charged on that refusal.';
    return {
      name: tool.name,
      title: tool.title,
      description: `${tool.summary} Price: ${priceLabel(credits)} on a partner HTTP 200. A 401, 402, 5xx, timeout, or network error from ${tool.service} is refunded. ${testNote} ${balanceNote} ${authNote} Do not use it for live card charges, stock quotes, web search, or as proof a result is real. The JSON result matches outputSchema.`,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        description: `Arguments for ${tool.name}. The server adds the signed receipt. Do not send a receipt or a secret.`,
        properties: tool.inputProperties,
        required: tool.required,
      },
      outputSchema: {
        type: 'object',
        additionalProperties: false,
        description: 'Partner result plus the price and remaining balance. mode is test.',
        properties: {
          object: { type: 'string', enum: ['partner_result'], description: 'Always partner_result.', examples: ['partner_result'] },
          service: { type: 'string', enum: [tool.service], description: 'Upstream service that accepted the receipt.', examples: [tool.service] },
          tool: { type: 'string', enum: [tool.name], description: 'Tool name on the receipt.', examples: [tool.name] },
          mode: { type: 'string', enum: ['test'], description: 'Always test. Live mode is not enabled.', examples: ['test'] },
          receipt_id: { type: 'string', description: 'Receipt id ZapToll signed.', examples: ['rcpt_01J'] },
          partner_status: { type: 'integer', enum: [200], description: 'Upstream HTTP status. Non-200 calls are refunded and do not return this object.', examples: [200] },
          result: { type: 'object', description: 'JSON body from the partner. Fieldpanel includes collected_by_fieldpanel_usd: 0 on a match.', examples: [{ collected_by_fieldpanel_usd: 0 }] },
          ...billed,
        },
        required: ['object', 'service', 'tool', 'mode', 'receipt_id', 'partner_status', 'result', 'credits_charged', 'balance_credits', 'balance_usd', 'latency_ms', 'request_id'],
      },
    };
  });
}

export const PARTNER_EXAMPLES = {
  customer_panel_test_120: { arguments: { stimulus: 'Longer headline: Get the report before the market opens' }, note: 'Test mode only. 5,000 credits ($5) for 120 synthetic personas. Refunded unless Fieldpanel returns 200.' },
  customer_panel_test_360: { arguments: { stimulus: 'Shorter headline: Morning report', question: 'Which headline would you click?' }, note: 'Test mode only. 12,000 credits ($12) for 360 synthetic personas.' },
  customer_panel_test_960: { arguments: { stimulus: 'Two headlines for a market brief' }, note: 'Test mode only. 25,000 credits ($25) for 960 synthetic personas. A new key starts at 5,000 credits, so this call needs a top-up.' },
  slipcheck: { arguments: { text: 'Cafe North\n2026-12-16\nCoffee 4.50\nTotal 4.50' }, note: 'Test mode only. 30 credits ($0.03) per receipt. Refunded unless Slipcheck returns 200.' },
};
