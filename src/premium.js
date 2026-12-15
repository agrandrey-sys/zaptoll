import { HttpError } from './errors.js';
import { validateEdgeUrl } from './edge-ssrf.js';

/**
 * Premium tools: page_screenshot (Cloudflare Browser Rendering binding BROWSER)
 * and pdf_extract (Workers AI binding AI, toMarkdown). Both are optional bindings.
 * Without them the tools answer 503 not_configured and the call is refunded.
 */

export const SCREENSHOT_DEFAULTS = Object.freeze({ width: 1280, height: 800, format: 'jpeg', quality: 70 });
export const SCREENSHOT_MAX_FULL_HEIGHT = 6000;
export const PDF_MAX_BYTES = 10 * 1024 * 1024;
export const PDF_DEFAULT_CHARS = 50_000;
export const PDF_MAX_CHARS = 200_000;

function intArg(value, name, min, max, fallback) {
  if (value == null || value === '') return fallback;
  const n = typeof value === 'string' && /^\d+$/.test(value.trim()) ? Number(value) : value;
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new HttpError(400, 'invalid_' + name, name + ' must be an integer from ' + min + ' to ' + max + '.');
  }
  return n;
}

function boolArg(value) {
  return value === true || value === 'true' || value === '1' || value === 1;
}

export function parseScreenshotArgs(args = {}) {
  const url = typeof args.url === 'string' ? args.url.trim() : '';
  if (!url) throw new HttpError(400, 'invalid_url', 'url is required.');
  const format = args.format == null || args.format === '' ? SCREENSHOT_DEFAULTS.format : String(args.format).toLowerCase();
  if (format !== 'jpeg' && format !== 'png') throw new HttpError(400, 'invalid_format', 'format must be jpeg or png.');
  return {
    url,
    width: intArg(args.width, 'width', 320, 1920, SCREENSHOT_DEFAULTS.width),
    height: intArg(args.height, 'height', 240, 1600, SCREENSHOT_DEFAULTS.height),
    full_page: boolArg(args.full_page),
    format,
  };
}

export function parsePdfArgs(args = {}) {
  const url = typeof args.url === 'string' ? args.url.trim() : '';
  if (!url) throw new HttpError(400, 'invalid_url', 'url is required.');
  return { url, max_chars: intArg(args.max_chars, 'max_chars', 1000, PDF_MAX_CHARS, PDF_DEFAULT_CHARS) };
}

async function safeValidate(rawUrl, deps) {
  try {
    return await validateEdgeUrl(rawUrl, deps);
  } catch (err) {
    if (err instanceof HttpError) err.refund = true;
    throw err;
  }
}

async function connectIdle(puppeteer, binding) {
  try {
    const sessions = await puppeteer.sessions(binding);
    for (const session of sessions) {
      if (session.connectionId) continue;
      try {
        return await puppeteer.connect(binding, session.sessionId);
      } catch {
        // Session went away or was taken; try the next one.
      }
    }
  } catch {
    // Listing sessions failed.
  }
  return null;
}

// Browsers are closed after every screenshot, so a call right after another can hit the
// free plan's new-browser rate limit. Retry the launch for about 20 seconds before giving up.
export const LAUNCH_RETRY_DELAYS_MS = [2000, 4000, 6000, 8000];

export async function openBrowser(puppeteer, binding, delays = LAUNCH_RETRY_DELAYS_MS) {
  // Pick up a leftover idle session if one exists, otherwise launch a fresh browser.
  const idle = await connectIdle(puppeteer, binding);
  if (idle) return idle;
  let lastError;
  for (let attempt = 0; attempt <= delays.length; attempt += 1) {
    try {
      return await puppeteer.launch(binding);
    } catch (err) {
      lastError = err;
      if (attempt === delays.length) break;
      await new Promise((resolve) => setTimeout(resolve, delays[attempt]));
      const again = await connectIdle(puppeteer, binding);
      if (again) return again;
    }
  }
  throw lastError;
}

async function browserScreenshot(target, opts, env, deps) {
  if (!env.BROWSER) {
    throw new HttpError(503, 'not_configured', 'Screenshots are not configured on this server. You were not charged.', { refund: true });
  }
  const { default: puppeteer } = await import('./vendor/puppeteer.js');
  let browser;
  try {
    browser = await openBrowser(puppeteer, env.BROWSER);
  } catch (err) {
    console.error('browser launch failed', err?.message);
    throw new HttpError(503, 'browser_busy', 'The screenshot browser is busy. Retry in about 20 seconds. You were not charged.', { refund: true, retry_after: 20 });
  }
  let page;
  try {
    page = await browser.newPage();
    await page.setViewport({ width: opts.width, height: opts.height });
    let response;
    try {
      response = await page.goto(target, { waitUntil: 'load', timeout: deps.timeoutMs ?? 20_000 });
    } catch (err) {
      const timedOut = /timeout/i.test(String(err?.message || ''));
      throw new HttpError(timedOut ? 504 : 502, 'upstream_error', timedOut ? 'The page took too long to load.' : 'The page could not be loaded.', { refund: true });
    }
    const status = response ? response.status() : null;
    if (status != null && status >= 400) {
      throw new HttpError(502, 'upstream_error', 'Origin responded with HTTP ' + status + '.', { refund: true });
    }
    const finalUrl = page.url();
    if (finalUrl && finalUrl !== target) await safeValidate(finalUrl, deps);
    const title = await page.title().catch(() => '');
    const shot = { type: opts.format, encoding: 'base64' };
    if (opts.format === 'jpeg') shot.quality = SCREENSHOT_DEFAULTS.quality;
    let height = opts.height;
    if (opts.full_page) {
      const docHeight = await page.evaluate(() => Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0)).catch(() => opts.height);
      height = Math.max(opts.height, Math.min(Number(docHeight) || opts.height, SCREENSHOT_MAX_FULL_HEIGHT));
      shot.clip = { x: 0, y: 0, width: opts.width, height };
      shot.captureBeyondViewport = true;
    }
    const data = await page.screenshot(shot);
    return { image_base64: String(data), final_url: finalUrl || target, title: String(title || '').slice(0, 300), height };
  } finally {
    if (page) await page.close().catch(() => {});
    // Close the browser now instead of leaving it alive: saves the daily browser allowance.
    try { await browser.close(); } catch { try { browser.disconnect(); } catch { /* ignore */ } }
  }
}

export async function capturePageScreenshot(opts, env = {}, deps = {}) {
  const checked = await safeValidate(opts.url, deps);
  const capture = deps.screenshotImpl || ((target, o) => browserScreenshot(target, o, env, deps));
  const shot = await capture(checked.href, opts);
  if (!shot || typeof shot.image_base64 !== 'string' || !shot.image_base64) {
    throw new HttpError(502, 'upstream_error', 'The browser returned no image.', { refund: true });
  }
  const bytes = Math.floor(shot.image_base64.length * 3 / 4);
  if (bytes > 6_000_000) throw new HttpError(413, 'payload_too_large', 'Screenshot is too large. Try without full_page.', { refund: true });
  return {
    url: opts.url,
    final_url: shot.final_url || checked.href,
    title: shot.title || '',
    format: opts.format,
    mime_type: opts.format === 'png' ? 'image/png' : 'image/jpeg',
    width: opts.width,
    height: shot.height || opts.height,
    full_page: opts.full_page,
    bytes,
    image_base64: shot.image_base64,
    as_of: new Date().toISOString(),
  };
}

async function readBytesLimited(response, maxBytes) {
  const declared = Number(response.headers.get('content-length') || 0);
  if (declared > maxBytes) throw new HttpError(413, 'payload_too_large', 'PDF is larger than ' + Math.round(maxBytes / 1048576) + ' MB.', { refund: true });
  const reader = response.body?.getReader?.();
  if (!reader) {
    const buf = new Uint8Array(await response.arrayBuffer());
    if (buf.byteLength > maxBytes) throw new HttpError(413, 'payload_too_large', 'PDF is too large.', { refund: true });
    return buf;
  }
  const chunks = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      throw new HttpError(413, 'payload_too_large', 'PDF is larger than ' + Math.round(maxBytes / 1048576) + ' MB.', { refund: true });
    }
    chunks.push(value);
  }
  const merged = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { merged.set(chunk, offset); offset += chunk.byteLength; }
  return merged;
}

async function fetchPdf(rawUrl, deps) {
  let current = await safeValidate(rawUrl, deps);
  for (let hop = 0; hop < 4; hop += 1) {
    let response;
    try {
      response = await deps.fetchImpl(current.href, {
        method: 'GET',
        redirect: 'manual',
        headers: { 'user-agent': deps.userAgent || 'ZapTollBot/1.0', accept: 'application/pdf,*/*;q=0.5', 'accept-encoding': 'identity' },
        signal: AbortSignal.timeout(deps.timeoutMs ?? 20_000),
      });
    } catch (err) {
      const timedOut = err?.name === 'TimeoutError';
      throw new HttpError(timedOut ? 504 : 502, 'upstream_error', timedOut ? 'The PDF download timed out.' : 'The PDF could not be downloaded.', { refund: true });
    }
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location');
      if (!location) throw new HttpError(502, 'upstream_error', 'Redirect was missing a Location header.', { refund: true });
      let next;
      try { next = new URL(location, current.href).href; } catch { throw new HttpError(502, 'upstream_error', 'Redirect location was invalid.', { refund: true }); }
      current = await safeValidate(next, deps);
      continue;
    }
    if (response.status >= 400) throw new HttpError(502, 'upstream_error', 'Origin responded with HTTP ' + response.status + '.', { refund: true });
    const bytes = await readBytesLimited(response, deps.maxBytes ?? PDF_MAX_BYTES);
    const magic = new TextDecoder().decode(bytes.subarray(0, 1024));
    if (!magic.includes('%PDF-')) {
      const type = (response.headers.get('content-type') || 'unknown').split(';')[0];
      throw new HttpError(415, 'not_a_pdf', 'The URL did not return a PDF (content type ' + type + ').', { refund: true });
    }
    return { bytes, finalUrl: current.href };
  }
  throw new HttpError(502, 'too_many_redirects', 'Too many redirects.', { refund: true });
}

const META_KEYS = { Title: 'title', Author: 'author', Subject: 'subject', CreationDate: 'created', ModDate: 'modified', Producer: 'producer' };

export function splitMarkdownPdf(raw) {
  const text = String(raw || '');
  const metadata = {};
  const metaMatch = text.match(/## Metadata\n((?:- .*(?:\n|$))*)/);
  if (metaMatch) {
    for (const line of metaMatch[1].split('\n')) {
      const m = line.match(/^- ([A-Za-z]+)=(.*)$/);
      if (m && META_KEYS[m[1]] && !metadata[META_KEYS[m[1]]]) metadata[META_KEYS[m[1]]] = m[2].trim().slice(0, 300);
    }
  }
  const idx = text.indexOf('## Contents');
  let body = idx >= 0 ? text.slice(idx + '## Contents'.length) : text.replace(/^# .*\n/, '').replace(/## Metadata\n(?:- .*(?:\n|$))*/, '');
  body = body.replace(/^\s+/, '');
  const pages = (body.match(/^### Page \d+/gm) || []).length || null;
  return { metadata, markdown: body.trim(), pages };
}

export async function extractPdfText(opts, env = {}, deps = {}) {
  const convert = deps.toMarkdownImpl || (env.AI && typeof env.AI.toMarkdown === 'function'
    ? (doc) => env.AI.toMarkdown(doc)
    : null);
  if (!convert) throw new HttpError(503, 'not_configured', 'PDF extraction is not configured on this server. You were not charged.', { refund: true });
  const { bytes, finalUrl } = await fetchPdf(opts.url, deps);
  let converted;
  try {
    converted = await convert({ name: 'document.pdf', blob: new Blob([bytes], { type: 'application/pdf' }) });
  } catch (err) {
    console.error('toMarkdown failed', err?.message);
    throw new HttpError(502, 'upstream_error', 'PDF conversion failed.', { refund: true });
  }
  const result = Array.isArray(converted) ? converted[0] : converted;
  if (!result || result.format === 'error' || typeof result.data !== 'string') {
    throw new HttpError(422, 'unreadable_pdf', 'The PDF could not be read' + (result?.error ? ': ' + String(result.error).slice(0, 200) : '.'), { refund: true });
  }
  const parts = splitMarkdownPdf(result.data);
  let markdown = parts.markdown;
  let truncated = false;
  if (markdown.length > opts.max_chars) {
    markdown = markdown.slice(0, opts.max_chars).trimEnd() + '\n\n[truncated]';
    truncated = true;
  }
  const wordCount = markdown.split(/\s+/).filter(Boolean).length;
  return {
    url: opts.url,
    final_url: finalUrl,
    bytes: bytes.byteLength,
    pages: parts.pages,
    metadata: parts.metadata,
    markdown,
    word_count: wordCount,
    truncated,
    note: wordCount < 20 ? 'Very little text was found. Scanned or image-only PDFs and fillable XFA forms may have no extractable text.' : undefined,
    as_of: new Date().toISOString(),
  };
}
