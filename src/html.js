const SKIP_TAGS = new Set([
  'script', 'style', 'noscript', 'svg', 'iframe', 'canvas', 'template',
  'object', 'embed', 'form', 'nav', 'footer', 'aside',
]);
const VOID_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
const NAMED_ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', hellip: '…',
  mdash: '—', ndash: '–', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“',
  copy: '©', reg: '®', trade: '™', middot: '·', bull: '•',
};

function decode(value) {
  return String(value).replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (all, entity) => {
    if (entity[0] === '#') {
      const hex = entity[1] === 'x' || entity[1] === 'X';
      const code = hex ? Number.parseInt(entity.slice(2), 16) : Number.parseInt(entity.slice(1), 10);
      if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return all;
      try {
        return String.fromCodePoint(code);
      } catch {
        return all;
      }
    }
    return NAMED_ENTITIES[entity.toLowerCase()] ?? all;
  });
}

function attr(tag, name) {
  const re = new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s"'=<>]+))`, 'i');
  const match = tag.match(re);
  if (!match) return '';
  return match[2] ?? match[3] ?? match[4] ?? '';
}

function tokenize(html) {
  const re = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\/?([a-zA-Z][\w:-]*)\b[^>]*>|[^<]+/g;
  const tokens = [];
  for (const match of html.matchAll(re)) {
    const raw = match[0];
    if (raw.startsWith('<!--') || raw.startsWith('<![')) continue;
    if (raw.startsWith('<')) {
      const name = (match[1] || '').toLowerCase();
      const closing = raw.startsWith('</');
      const selfClosing = raw.endsWith('/>') || VOID_TAGS.has(name);
      tokens.push({ type: 'tag', name, closing, selfClosing, raw });
    } else if (raw.trim()) {
      tokens.push({ type: 'text', text: raw });
    }
  }
  return tokens;
}

function textLen(tokens) {
  return tokens.reduce((sum, token) => sum + (token.type === 'text' ? token.text.length : 0), 0);
}

function sliceRegion(tokens, tagName) {
  let start = -1;
  let depth = 0;
  let best = null;
  let bestLen = 0;
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (token.type !== 'tag' || token.name !== tagName) continue;
    if (!token.closing && !token.selfClosing && start < 0) {
      start = i + 1;
      depth = 1;
      continue;
    }
    if (start < 0) continue;
    if (!token.closing && !token.selfClosing) depth += 1;
    else if (token.closing) {
      depth -= 1;
      if (depth === 0) {
        const slice = tokens.slice(start, i);
        const len = textLen(slice);
        if (len > bestLen) {
          best = slice;
          bestLen = len;
        }
        start = -1;
      }
    }
  }
  return best;
}

function extractTitle(html) {
  const match = html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  if (!match) return '';
  return decode(match[1].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim().slice(0, 200);
}

function extractDescription(html) {
  const metas = html.match(/<meta\b[^>]*>/gi) || [];
  for (const tag of metas) {
    const name = (attr(tag, 'name') || attr(tag, 'property') || '').toLowerCase();
    if (name === 'description' || name === 'og:description') {
      return decode(attr(tag, 'content')).replace(/\s+/g, ' ').trim().slice(0, 300);
    }
  }
  return '';
}

function resolveHref(href, baseUrl) {
  if (!href) return '';
  const clean = decode(href).trim();
  if (!clean || clean.startsWith('#') || /^(javascript|data|mailto|vbscript):/i.test(clean)) return '';
  try {
    const url = new URL(clean, baseUrl);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
    return url.href;
  } catch {
    return '';
  }
}

export function htmlToDocument(html, baseUrl) {
  const title = extractTitle(html);
  const description = extractDescription(html);
  const tokens = tokenize(String(html || ''));
  const article = sliceRegion(tokens, 'article');
  const main = sliceRegion(tokens, 'main');
  const body = sliceRegion(tokens, 'body');
  const region = (article && textLen(article) > 40)
    ? article
    : (main && textLen(main) > 40)
      ? main
      : (body || tokens);

  let skip = 0;
  let inPre = false;
  let linkHref = null;
  let linkText = '';
  let out = '';
  const links = [];
  const seen = new Set();

  const push = (text) => {
    out += text;
  };

  const flushLink = () => {
    const text = linkText.replace(/\s+/g, ' ').trim();
    const href = resolveHref(linkHref, baseUrl);
    if (text && href) {
      push(`[${text}](${href})`);
      if (!seen.has(href) && links.length < 40) {
        seen.add(href);
        links.push({ text: text.slice(0, 180), href });
      }
    } else if (text) {
      push(text);
    }
    linkHref = null;
    linkText = '';
  };

  for (const token of region) {
    if (token.type === 'tag') {
      if (SKIP_TAGS.has(token.name)) {
        if (token.closing) skip = Math.max(0, skip - 1);
        else if (!token.selfClosing) skip += 1;
        continue;
      }
      if (skip) continue;
      if (token.name === 'a') {
        if (token.closing) flushLink();
        else {
          if (linkHref !== null) flushLink();
          linkHref = attr(token.raw, 'href');
          linkText = '';
        }
        continue;
      }
      if (!token.closing && /^h[1-6]$/.test(token.name)) {
        push(`\n\n${'#'.repeat(Number(token.name[1]))} `);
        continue;
      }
      if (token.name === 'br' || token.name === 'hr') {
        push('\n');
        continue;
      }
      if (!token.closing && (token.name === 'p' || token.name === 'div' || token.name === 'section' || token.name === 'tr' || token.name === 'table')) {
        push('\n\n');
        continue;
      }
      if (!token.closing && token.name === 'li') {
        push('\n- ');
        continue;
      }
      if (!token.closing && token.name === 'blockquote') {
        push('\n\n> ');
        continue;
      }
      if (token.name === 'pre') {
        inPre = !token.closing;
        push(token.closing ? '\n```\n\n' : '\n\n```\n');
        continue;
      }
      continue;
    }
    if (skip) continue;
    const text = decode(inPre ? token.text.replace(/\r\n/g, '\n') : token.text.replace(/\s+/g, ' '));
    if (linkHref !== null) linkText += text;
    else push(text);
  }
  if (linkHref !== null) flushLink();

  let markdown = out.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  return { title, description, markdown, links };
}
