const state = {
  key: localStorage.getItem('zaptoll_api_key') || '',
  starter: 5000,
  config: null,
  snippet: 'curl',
  client: 'claude-code',
};

const $ = (id) => document.getElementById(id);

function money(credits) {
  const sign = credits < 0 ? '-' : '';
  const abs = Math.abs(Number(credits) || 0);
  return `${sign}$${(abs / 1000).toFixed(3)}`;
}

function setBalance(credits) {
  const n = Number(credits);
  if (!Number.isFinite(n)) return;
  $('balance-pill').textContent = `Your balance: $${(n / 1000).toFixed(2)}`;
  $('balance-credits').textContent = n.toLocaleString();
  $('balance-usd').textContent = money(n);
  const pct = Math.max(0, Math.min(100, (n / state.starter) * 100));
  $('meter-bar').style.width = `${pct}%`;
  $('key-panel').hidden = !state.key;
}

function keyOrPlaceholder() {
  return state.key || 'zt_live_YOUR_KEY';
}

function connectConfig(key) {
  return {
    mcpServers: {
      zaptoll: {
        url: `${location.origin}/mcp`,
        headers: { Authorization: `Bearer ${key}` },
      },
    },
  };
}

function snippets() {
  const origin = location.origin;
  const key = keyOrPlaceholder();
  return {
    curl: `curl ${origin}/v1/web/read \\
  -H "Authorization: Bearer ${key}" \\
  -H "Content-Type: application/json" \\
  -d '{"url":"https://example.com"}'

curl "${origin}/v1/market/pulse?assets=BTC,ETH,SOL&ticker=AAPL" \\
  -H "Authorization: Bearer ${key}"

curl "${origin}/v1/web/search?q=model+context+protocol&count=5" \\
  -H "Authorization: Bearer ${key}"

curl "${origin}/v1/stocks/quote?tickers=AAPL,MSFT" \\
  -H "Authorization: Bearer ${key}"

curl "${origin}/v1/records/entity?q=Apple%20Inc" \\
  -H "Authorization: Bearer ${key}"`,
    python: `import requests

key = "${key}"
base = "${origin}"
headers = {"Authorization": f"Bearer {key}"}

page = requests.post(f"{base}/v1/web/read", headers=headers, json={"url": "https://example.com"})
pulse = requests.get(f"{base}/v1/market/pulse", headers=headers, params={"assets": "BTC,ETH,SOL"})
entity = requests.get(f"{base}/v1/records/entity", headers=headers, params={"q": "Apple Inc."})
print(page.status_code, page.json()["balance_credits"])`,
    js: `const key = ${JSON.stringify(key)};
const base = ${JSON.stringify(origin)};
const headers = { Authorization: \`Bearer \${key}\` };

const page = await fetch(\`\${base}/v1/web/read\`, {
  method: "POST",
  headers: { ...headers, "Content-Type": "application/json" },
  body: JSON.stringify({ url: "https://example.com" }),
});
const pulse = await fetch(\`\${base}/v1/market/pulse?assets=BTC,ETH,SOL\`, { headers });
const entity = await fetch(\`\${base}/v1/records/entity?q=Apple%20Inc.\`, { headers });
console.log(page.status, (await page.json()).balance_credits);`,
    mcp: JSON.stringify(connectConfig(key), null, 2),
  };
}

const CLIENTS = {
  'claude-code': {
    file: 'terminal',
    note: 'Run this once in your terminal. Claude Code has the tools in your next session.',
    text: (key, origin) => 'claude mcp add --transport http zaptoll ' + origin + '/mcp --header "Authorization: Bearer ' + key + '"',
  },
  'claude-desktop': {
    file: 'claude_desktop_config.json',
    note: 'Claude Desktop: Settings, Developer, Edit Config. Paste this, save, restart. Needs Node.js installed (it uses the mcp-remote helper).',
    text: (key, origin) => JSON.stringify({
      mcpServers: {
        zaptoll: {
          command: 'npx',
          args: ['-y', 'mcp-remote', origin + '/mcp', '--header', 'Authorization:${ZAPTOLL_AUTH}'],
          env: { ZAPTOLL_AUTH: 'Bearer ' + key },
        },
      },
    }, null, 2),
  },
  cursor: {
    file: '.cursor/mcp.json',
    note: 'Press Add to Cursor and confirm. Or paste this into .cursor/mcp.json.',
    text: (key, origin) => JSON.stringify({ mcpServers: { zaptoll: { url: origin + '/mcp', headers: { Authorization: 'Bearer ' + key } } } }, null, 2),
  },
  openai: {
    file: 'python',
    note: 'Works with the OpenAI API (Responses API). The ChatGPT app connector screen only supports OAuth sign-in, which ZapToll does not offer yet, so use the API.',
    text: (key, origin) => 'from openai import OpenAI\n\nclient = OpenAI()\nresp = client.responses.create(\n    model="gpt-4.1",\n    tools=[{\n        "type": "mcp",\n        "server_label": "zaptoll",\n        "server_url": "' + origin + '/mcp",\n        "headers": {"Authorization": "Bearer ' + key + '"},\n        "require_approval": "never",\n    }],\n    input="What is NVDA trading at, and what are the latest SEC filings?",\n)\nprint(resp.output_text)',
  },
  generic: {
    file: 'mcp.json',
    note: 'Any client that supports remote MCP (Streamable HTTP) with a custom header.',
    text: (key, origin) => JSON.stringify({ mcpServers: { zaptoll: { url: origin + '/mcp', headers: { Authorization: 'Bearer ' + key } } } }, null, 2),
  },
};

function cursorLink(key) {
  const config = btoa(JSON.stringify({ url: location.origin + '/mcp', headers: { Authorization: 'Bearer ' + key } }));
  return 'cursor://anysphere.cursor-deeplink/mcp/install?name=zaptoll&config=' + encodeURIComponent(config);
}

function renderConnect() {
  const node = $('connect-snippet');
  if (!node) return;
  const key = keyOrPlaceholder();
  const client = CLIENTS[state.client] || CLIENTS['claude-code'];
  node.textContent = client.text(key, location.origin);
  $('connect-file').textContent = client.file;
  $('connect-note').textContent = client.note;
  const add = $('cursor-add');
  add.hidden = state.client !== 'cursor';
  add.href = cursorLink(key);
}

function renderSnippet() {
  $('snippet').textContent = snippets()[state.snippet];
  renderConnect();
}

async function copyText(text, button) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const area = document.createElement('textarea');
    area.value = text;
    document.body.appendChild(area);
    area.select();
    document.execCommand('copy');
    area.remove();
  }
  const previous = button.textContent;
  button.textContent = 'Copied';
  setTimeout(() => { button.textContent = previous; }, 1200);
}

function showResult(label, payload, ok) {
  $('result-label').textContent = label;
  $('result').textContent = typeof payload === 'string' ? payload : JSON.stringify(payload, null, 2);
  $('result').classList.toggle('error', !ok);
}

function formatCredits(row) {
  const n = row.credits_charged;
  if (row.entry_type === 'grant' || row.entry_type === 'topup' || n < 0) return `+${Math.abs(n).toLocaleString()}`;
  if (!n) return row.meta?.refunded ? '0 refunded' : '0';
  return `−${n.toLocaleString()}`;
}

function renderUsage(rows) {
  const body = $('usage-body');
  body.replaceChildren();
  if (!rows?.length) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = 6;
    td.className = 'empty';
    td.textContent = 'No calls yet.';
    tr.appendChild(td);
    body.appendChild(tr);
    return;
  }
  for (const row of rows) {
    const tr = document.createElement('tr');
    const statusClass = row.status >= 200 && row.status < 300 ? 'ok' : row.status === 402 ? 'warn' : 'bad';
    const cells = [
      new Date(row.timestamp).toLocaleTimeString(),
      row.endpoint,
      String(row.status),
      `${row.latency_ms} ms`,
      formatCredits(row),
      Number(row.balance_after).toLocaleString(),
    ];
    cells.forEach((value, index) => {
      const td = document.createElement('td');
      td.textContent = value;
      if (index === 2) td.className = `status ${statusClass}`;
      tr.appendChild(td);
    });
    body.appendChild(tr);
  }
}

async function api(path, options = {}) {
  const headers = { accept: 'application/json', ...(options.headers || {}) };
  if (state.key) headers.authorization = `Bearer ${state.key}`;
  const started = performance.now();
  const response = await fetch(path, { ...options, headers });
  const text = await response.text();
  let body;
  try { body = JSON.parse(text); } catch { body = { error: { message: text || response.statusText } }; }
  body.__status = response.status;
  body.__ms = Math.round(performance.now() - started);
  return body;
}

async function refreshUsage() {
  if (!state.key) return;
  const body = await api('/v1/usage?limit=12');
  if (body.data) renderUsage(body.data);
}

async function refreshWallet() {
  if (!state.key) return;
  const body = await api('/v1/wallet');
  if (body.error) {
    if (body.error.code === 'unauthorized') {
      state.key = '';
      localStorage.removeItem('zaptoll_api_key');
      $('balance-pill').textContent = 'Key rejected';
      $('key-panel').hidden = true;
    }
    return;
  }
  setBalance(body.balance_credits);
  $('key-value').textContent = state.key;
  await refreshUsage();
}

function rememberKey(key) {
  state.key = key;
  localStorage.setItem('zaptoll_api_key', key);
  $('key-value').textContent = key;
  $('key-panel').hidden = false;
  renderSnippet();
}

async function mintKey() {
  const body = await api('/v1/keys', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    // Clickwrap: the key is created only from the button, which names the Terms.
    body: JSON.stringify({ label: 'playground', accept_terms: true, acceptance_source: 'web_button', terms_version: $('generate-key').dataset.termsVersion }),
  });
  if (body.error) return body;
  rememberKey(body.api_key);
  if (body.starter_credits) state.starter = body.starter_credits;
  setBalance(body.balance_credits);
  return body;
}

async function generateKey() {
  await keyReady;
  if (state.key && !window.confirm('Generate a new key? The current browser key stays valid, with its own balance.')) return;
  const button = $('generate-key');
  button.disabled = true;
  try {
    const body = await mintKey();
    if (body.error) {
      showResult('Key error', body, false);
      return;
    }
    $('status-line').textContent = 'Key ready. Calls below spend this balance.';
    showResult('API key', {
      key_id: body.key_id,
      balance_credits: body.balance_credits,
      balance_usd: body.balance_usd,
      warning: body.warning,
    }, true);
    await refreshUsage();
  } finally {
    button.disabled = false;
  }
}

const keyReady = (async () => {
  if (state.key) {
    await refreshWallet();
    return;
  }
  // No automatic key: a key is created only when the visitor presses
  // "Create free key and accept Terms" (clickwrap).
  $('status-line').textContent = 'Press "Create free key and accept Terms" to get a free key with $5 of use.';
})();

async function runTool(label, path, options) {
  await keyReady;
  if (!state.key) {
    showResult(label, { error: { message: 'Press "Create free key and accept Terms" first.' } }, false);
    return;
  }
  $('status-line').textContent = 'Calling…';
  const body = await api(path, options);
  const ok = !body.error && body.__status < 400;
  const meta = [];
  if (body.__status) meta.push(`HTTP ${body.__status}`);
  if (body.latency_ms != null) meta.push(`${body.latency_ms} ms`);
  else if (body.__ms != null) meta.push(`${body.__ms} ms client`);
  if (body.credits_charged != null) meta.push(`${body.credits_charged} credits`);
  if (body.error?.credits_charged != null) meta.push(`${body.error.credits_charged} credits`);
  $('result-meta').textContent = meta.join(' · ');
  if (body.balance_credits != null) setBalance(body.balance_credits);
  if (body.error?.balance_credits != null) setBalance(body.error.balance_credits);
  if (label === 'Web read' && ok) {
    const view = [
      body.title ? `# ${body.title}` : '',
      body.description || '',
      body.final_url ? `Source: ${body.final_url}` : '',
      body.word_count != null ? `${body.word_count} words · balance ${body.balance_credits}` : '',
      '',
      body.markdown || '',
    ].filter((line, index, all) => line || index > 3).join('\n');
    showResult(label, view, true);
  } else {
    const clone = { ...body };
    delete clone.__status;
    delete clone.__ms;
    showResult(label, clone, ok);
  }
  $('status-line').textContent = ok ? 'Call finished. Ledger updated.' : (body.error?.message || 'Call failed.');
  await refreshUsage();
}

function bindTabs(selector, attr, onPick) {
  document.querySelectorAll(selector).forEach((button) => {
    button.addEventListener('click', () => {
      document.querySelectorAll(selector).forEach((item) => {
        item.classList.toggle('active', item === button);
        item.setAttribute('aria-selected', item === button ? 'true' : 'false');
      });
      onPick(button.dataset[attr]);
    });
  });
}

$('generate-key').addEventListener('click', generateKey);
$('copy-key').addEventListener('click', () => copyText(state.key, $('copy-key')));
$('copy-snippet').addEventListener('click', () => copyText($('snippet').textContent, $('copy-snippet')));
$('copy-connect').addEventListener('click', () => copyText($('connect-snippet').textContent, $('copy-connect')));
$('paste-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const key = $('paste-key').value.trim();
  if (!key.startsWith('zt_live_')) {
    showResult('Key', { error: { message: 'Keys start with zt_live_.' } }, false);
    return;
  }
  rememberKey(key);
  await refreshWallet();
});
$('topup').addEventListener('click', async () => {
  await keyReady;
  if (!state.key) return generateKey();
  $('topup').disabled = true;
  try {
    const body = await api('/v1/billing/sandbox-topup', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ amount_usd: 5, terms_accepted: $('generate-key').dataset.termsVersion }),
    });
    if (body.balance_credits != null) setBalance(body.balance_credits);
    showResult('Sandbox top-up', body.error ? body : {
      credits_added: body.credits_added,
      balance_credits: body.balance_credits,
      balance_usd: body.balance_usd,
      sandbox: true,
    }, !body.error);
    await refreshUsage();
  } finally {
    $('topup').disabled = false;
  }
});

document.querySelectorAll('[data-panel]').forEach((form) => {
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const panel = form.dataset.panel;
    if (panel === 'web') {
      runTool('Web read', '/v1/web/read', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ url: $('web-url').value.trim() }),
      });
    } else if (panel === 'search') {
      const params = new URLSearchParams({ q: $('search-q').value.trim() });
      runTool('Web search', '/v1/web/search?' + params, { method: 'GET' });
    } else if (panel === 'stocks') {
      const params = new URLSearchParams({ tickers: $('stock-tickers').value.trim() });
      runTool('Stock quote', '/v1/stocks/quote?' + params, { method: 'GET' });
    } else if (panel === 'market') {
      const params = new URLSearchParams();
      if ($('market-assets').value.trim()) params.set('assets', $('market-assets').value.trim());
      if ($('market-ticker').value.trim()) params.set('ticker', $('market-ticker').value.trim());
      runTool('Market pulse', `/v1/market/pulse?${params}`, { method: 'GET' });
    } else {
      const raw = $('entity-q').value.trim();
      const params = new URLSearchParams();
      if (/^\d{1,10}$/.test(raw)) params.set('cik', raw);
      else if (/^[A-Za-z][A-Za-z0-9.\-]{0,7}$/.test(raw) && !raw.includes(' ')) params.set('ticker', raw);
      else params.set('q', raw);
      runTool('Entity records', `/v1/records/entity?${params}`, { method: 'GET' });
    }
  });
});

bindTabs('#playground .tab', 'tab', (tab) => {
  document.querySelectorAll('[data-panel]').forEach((panel) => {
    panel.hidden = panel.dataset.panel !== tab;
  });
});
bindTabs('#docs .tab', 'snippet', (name) => {
  state.snippet = name;
  renderSnippet();
});

$('footer-origin').textContent = location.origin;
renderSnippet();

fetch('/v1/config').then((res) => res.json()).then((config) => {
  state.config = config;
  if (config.starter_credits) {
    state.starter = config.starter_credits;
    const amount = Number(config.starter_usd);
    const pretty = Number.isFinite(amount)
      ? (amount.toFixed(3).endsWith('0') ? `$${amount.toFixed(2)}` : `$${amount.toFixed(3)}`)
      : `$${config.starter_usd}`;
    $('generate-key').textContent = state.key ? `Make a new key and accept Terms (${pretty} free)` : `Create free key and accept Terms (${pretty} free)`;
  }
  $('sandbox-banner').hidden = !config.sandbox_topup;
  $('topup').hidden = !config.sandbox_topup;
  const rails = [];
  rails.push(config.stripe_checkout_configured ? 'Stripe Checkout is configured.' : 'Stripe Checkout is off until STRIPE_SECRET_KEY is set.');
  if (config.usdc_solana_deposit_address) {
    rails.push(`Solana USDC auto-credit is on. Send USDC to ${config.usdc_solana_deposit_address} with an SPL Memo of your key id. GET /v1/billing/usdc returns the address, the USDC mint, and the exact memo.`);
  } else {
    rails.push('Solana USDC auto-credit is off until USDC_SOLANA_DEPOSIT_ADDRESS is set.');
  }
  if (config.usdc_base_deposit_address) rails.push(`Base USDC: ${config.usdc_base_deposit_address}`);
  $('rail-note').textContent = rails.join(' ');
}).catch(() => {});


/* ---- Live demo (no key) ---- */
const DEMO = {
  stock_quote: { label: 'Stock symbols, up to 5 (for example NVDA for Nvidia)', value: 'NVDA,AAPL,MSFT', field: 'tickers', hint: 'Prices are up to 15 minutes delayed. With your key this costs $0.003.' },
  market_pulse: { label: 'Crypto symbols, up to 4', value: 'BTC,ETH,SOL', field: 'assets', hint: 'Prices in US dollars. With your key this costs $0.003.' },
  web_search: { label: 'What should it search the web for?', value: 'latest news on NVIDIA earnings', field: 'query', hint: 'Top 3 results here, up to 10 with your key. With your key this costs $0.01.' },
  property_lookup: { label: 'US street address', value: '233 S Wacker Dr, Chicago, IL 60606', field: 'address', hint: 'Checks the address, the official flood zone and neighborhood home values, rent and income. With your key this costs $0.05.' },
};
const demoState = { tool: 'stock_quote', busy: false };

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function usd(value) {
  const n = Number(value);
  return Number.isFinite(n) ? '$' + n.toLocaleString(undefined, { maximumFractionDigits: n < 1 ? 4 : 2 }) : String(value);
}

function kv(rows) {
  const list = el('dl', 'kv');
  for (const [k, v] of rows) {
    if (v === null || v === undefined || v === '') continue;
    list.append(el('dt', '', k), el('dd', '', String(v)));
  }
  return list;
}

function renderDemoResult(tool, result) {
  const out = $('demo-out');
  out.replaceChildren();
  if (tool === 'stock_quote') {
    for (const q of result.quotes || []) {
      const card = el('div', 'dcard');
      card.append(el('div', 'dsym', q.symbol), el('div', 'dname', q.name || ''), el('div', 'dprice', usd(q.price)));
      const pct = Number(q.change_pct);
      card.append(el('div', 'dchg ' + (pct >= 0 ? 'up' : 'down'), (pct >= 0 ? '+' : '') + (Number.isFinite(pct) ? pct.toFixed(2) : '?') + '% today'));
      card.append(el('div', 'dmeta', 'Day range ' + usd(q.day_low) + ' to ' + usd(q.day_high)));
      out.append(card);
    }
    if (!(result.quotes || []).length) out.append(el('p', 'hint', 'No quotes came back for those tickers.'));
  } else if (tool === 'market_pulse') {
    for (const q of result.crypto || []) {
      const card = el('div', 'dcard');
      card.append(el('div', 'dsym', q.symbol), el('div', 'dprice', usd(q.price_usd)));
      const pct = Number(q.change_24h_pct);
      if (Number.isFinite(pct)) card.append(el('div', 'dchg ' + (pct >= 0 ? 'up' : 'down'), (pct >= 0 ? '+' : '') + pct.toFixed(2) + '% in 24h'));
      out.append(card);
    }
    if (!(result.crypto || []).length) out.append(el('p', 'hint', 'No prices came back for those symbols.'));
  } else if (tool === 'web_search') {
    const list = el('ol', 'hits');
    for (const r of result.results || []) {
      const li = el('li');
      const a = el('a', '', r.title || r.url);
      a.href = /^https?:\/\//.test(r.url) ? r.url : '#';
      a.rel = 'noopener nofollow';
      a.target = '_blank';
      li.append(a, el('div', 'dmeta', r.url), el('div', '', r.snippet || ''));
      list.append(li);
    }
    out.append(list);
    if (!(result.results || []).length) out.append(el('p', 'hint', 'No results for that search.'));
  } else if (tool === 'property_lookup') {
    const f = result.flood || {};
    const n = result.neighborhood || {};
    const g = result.geography || {};
    const card = el('div', 'dcard wide');
    card.append(el('div', 'dsym', result.matched_address || 'Address'));
    card.append(kv([
      ['County', g.county], ['City', g.place], ['Census tract', g.census_tract],
      ['FEMA flood zone', f.zone ? f.zone + (f.zone_subtype ? ' (' + f.zone_subtype.toLowerCase() + ')' : '') : 'unavailable right now'],
      ['In a special flood hazard area', f.zone ? (f.special_flood_hazard_area ? 'Yes' : 'No') : null],
      ['Neighborhood median home value', n.median_home_value_usd ? usd(n.median_home_value_usd) : null],
      ['Neighborhood median rent', n.median_gross_rent_usd ? usd(n.median_gross_rent_usd) : null],
      ['Neighborhood median income', n.median_household_income_usd ? usd(n.median_household_income_usd) : null],
    ]));
    out.append(card);
  }
}

function setDemoTool(tool) {
  demoState.tool = tool;
  const spec = DEMO[tool];
  $('demo-label').textContent = spec.label;
  $('demo-input').value = spec.value;
  $('demo-hint').textContent = spec.hint;
  $('demo-out').replaceChildren();
  $('demo-cta').hidden = true;
  $('demo-raw').hidden = true;
}

function setDemoLeft(remaining) {
  if (typeof remaining === 'number') $('demo-left').textContent = String(remaining);
}

async function runDemo(event) {
  event.preventDefault();
  if (demoState.busy) return;
  demoState.busy = true;
  const run = $('demo-run');
  run.disabled = true;
  run.textContent = 'Running…';
  const tool = demoState.tool;
  const spec = DEMO[tool];
  const out = $('demo-out');
  try {
    const res = await fetch('/v1/demo', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ tool, arguments: { [spec.field]: $('demo-input').value.trim() } }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      out.replaceChildren(el('p', 'hint warn', (body.error && body.error.message) || 'The demo could not run that. Try again in a moment.'));
      $('demo-cta').hidden = false;
      $('demo-raw').hidden = true;
      return;
    }
    renderDemoResult(tool, body.result || {});
    setDemoLeft(body.remaining);
    $('demo-raw').textContent = JSON.stringify(body.result, null, 2);
    $('demo-cta').hidden = false;
  } catch {
    out.replaceChildren(el('p', 'hint warn', 'Could not reach the demo. Check your connection and try again.'));
  } finally {
    demoState.busy = false;
    run.disabled = false;
    run.textContent = 'Run it';
  }
}

fetch('/v1/demo/status').then((res) => (res.ok ? res.json() : null)).then((status) => {
  if (!status || !status.enabled) return;
  $('demo').hidden = false;
  $('nav-demo').hidden = false;
  setDemoLeft(status.remaining);
  if (status.remaining <= 0 || status.demo_full_today) {
    $('demo-out').replaceChildren(el('p', 'hint warn', status.remaining <= 0
      ? 'You have used today\'s free tries. Your free key has $5 of credits and no daily cap.'
      : 'Today\'s free demo is used up for everyone. Your free key has $5 of credits.'));
    $('demo-cta').hidden = false;
  }
}).catch(() => {});

$('demo-form').addEventListener('submit', runDemo);
bindTabs('#demo-tabs .tab', 'demo', setDemoTool);
$('demo-raw-toggle').addEventListener('click', () => {
  const raw = $('demo-raw');
  raw.hidden = !raw.hidden;
  $('demo-raw-toggle').textContent = raw.hidden ? 'Show the raw data (for developers)' : 'Hide the raw data';
});
bindTabs('#connect-tabs .tab', 'client', (name) => {
  state.client = name;
  renderConnect();
});

keyReady.catch(() => {});
