import { HttpError } from './errors.js';
import { htmlToDocument } from './html.js';
import { validateEdgeUrl } from './edge-ssrf.js';

async function readLimited(response, maxBytes) {
  const reader = response.body?.getReader?.();
  if (!reader) {
    const text = await response.text();
    if (text.length > maxBytes) throw new HttpError(413, 'payload_too_large', 'Page is too large.', { refund: true });
    return text;
  }
  const chunks = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      throw new HttpError(413, 'payload_too_large', 'Page is too large.', { refund: true });
    }
    chunks.push(value);
  }
  const merged = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(merged);
}

export async function readPublicPageEdge(rawUrl, deps) {
  const maxChars = deps.maxChars ?? 20000;
  const maxBytes = deps.maxBytes ?? 1_500_000;
  const fetchImpl = deps.fetchImpl;
  let current;
  try {
    current = await validateEdgeUrl(rawUrl, deps);
  } catch (err) {
    if (err instanceof HttpError) err.refund = true;
    throw err;
  }
  for (let hop = 0; hop < 4; hop += 1) {
    const response = await fetchImpl(current.href, {
      method: 'GET',
      redirect: 'manual',
      headers: {
        'user-agent': deps.userAgent || 'ZapTollBot/1.0',
        accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.1',
        'accept-language': 'en',
        'accept-encoding': 'identity',
      },
      signal: AbortSignal.timeout(deps.timeoutMs ?? 12000),
    });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location');
      if (!location) throw new HttpError(502, 'upstream_error', 'Redirect was missing a Location header.', { refund: true });
      let next;
      try {
        next = new URL(location, current.href).href;
      } catch {
        throw new HttpError(502, 'upstream_error', 'Redirect location was invalid.', { refund: true });
      }
      try {
        current = await validateEdgeUrl(next, deps);
      } catch (err) {
        if (err instanceof HttpError) err.refund = true;
        throw err;
      }
      continue;
    }
    if (response.status >= 400) {
      throw new HttpError(502, 'upstream_error', `Origin responded with HTTP ${response.status}.`, { refund: true });
    }
    const contentType = (response.headers.get('content-type') || '').toLowerCase();
    if (contentType && !/text\/html|application\/xhtml\+xml|text\/plain/.test(contentType)) {
      throw new HttpError(415, 'unsupported_media', `Unsupported content type: ${contentType.split(';')[0]}.`, { refund: true });
    }
    const html = await readLimited(response, maxBytes);
    const doc = htmlToDocument(html, current.href);
    let truncated = false;
    if (doc.markdown.length > maxChars) {
      doc.markdown = `${doc.markdown.slice(0, maxChars).trimEnd()}\n\n[truncated]`;
      truncated = true;
    }
    return {
      url: rawUrl,
      final_url: current.href,
      title: doc.title,
      description: doc.description,
      markdown: doc.markdown,
      links: doc.links,
      word_count: doc.markdown.split(/\s+/).filter(Boolean).length,
      truncated,
    };
  }
  throw new HttpError(502, 'too_many_redirects', 'Too many redirects.', { refund: true });
}
