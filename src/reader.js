import { HttpError } from './errors.js';
import { validatePublicUrl } from './ssrf.js';
import { htmlToDocument } from './html.js';

export { htmlToDocument };

export async function readPublicPage(rawUrl, deps) {
  const maxChars = deps.maxChars ?? 20000;
  let current;
  try {
    current = await validatePublicUrl(rawUrl, deps);
  } catch (err) {
    if (err instanceof HttpError) err.refund = true;
    throw err;
  }

  for (let hop = 0; hop < 4; hop += 1) {
    const response = await deps.pageFetch(current.href, {
      pinned: current.address,
      family: current.family,
      timeoutMs: deps.timeoutMs ?? 12000,
      maxBytes: deps.maxBytes ?? 1_500_000,
      headers: {
        'user-agent': deps.userAgent || 'ZapTollBot/1.0',
        accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.1',
        'accept-language': 'en',
      },
    });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location');
      if (!location) {
        throw new HttpError(502, 'upstream_error', 'Redirect was missing a Location header.', { refund: true });
      }
      let next;
      try {
        next = new URL(location, current.href).href;
      } catch {
        throw new HttpError(502, 'upstream_error', 'Redirect location was invalid.', { refund: true });
      }
      try {
        current = await validatePublicUrl(next, deps);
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
    const html = await response.text();
    const doc = htmlToDocument(html, current.href);
    let truncated = false;
    if (doc.markdown.length > maxChars) {
      doc.markdown = `${doc.markdown.slice(0, maxChars).trimEnd()}\n\n[truncated]`;
      truncated = true;
    }
    const wordCount = doc.markdown.split(/\s+/).filter(Boolean).length;
    return {
      url: rawUrl,
      final_url: current.href,
      title: doc.title,
      description: doc.description,
      markdown: doc.markdown,
      links: doc.links,
      word_count: wordCount,
      truncated,
    };
  }
  throw new HttpError(502, 'too_many_redirects', 'Too many redirects.', { refund: true });
}
