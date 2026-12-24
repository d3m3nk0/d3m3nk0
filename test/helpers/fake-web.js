'use strict';

/**
 * Поддельный интернет для поиска: все сайты и сервисы — на одном локальном сервере.
 * Подменяются только DNS и соединение (deps в src/core/web-page.js), проверки адресов настоящие.
 *
 *   const web = await startFakeWeb();
 *   web.install(require('../src/core/web-page').deps);  // или web.code(…) — текст для другого процесса: окна, CLI
 *   web.dns['evil.example'] = ['192.168.1.1'];
 *   web.pages['site.example/a'] = { body, type, status, headers };
 *   web.services.exa = { status: 429, headers: { 'retry-after': '60' } };
 *   web.asked — [{ host, path, ip, headers, body }]
 */

const http = require('node:http');
const path = require('node:path');

const PAGE = path.join(__dirname, '..', '..', 'src', 'core', 'web-page.js');

const HOSTS = { 'mcp.exa.ai': 'exa', 'api.keenable.ai': 'keenable', 'api.firecrawl.dev': 'firecrawl', 'api.tavily.com': 'tavily' };
const PUBLIC = '93.184.216.34';

const FOUND = [
  { title: 'Погода в Брюсселе', url: 'https://meteo.example/bruxelles', text: 'Дождь, 9 °C.' },
  { title: 'Météo Bruxelles', url: 'https://meteo.example/fr', text: 'Pluie, 9 °C.' },
];
const ANSWERS = {
  exa: (list) => `event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: list.map((r) => `Title: ${r.title}\nURL: ${r.url}\nPublished: ${r.date || 'N/A'}\nAuthor: N/A\nHighlights:\n${r.text}`).join('\n\n---\n\n') }] } })}\n\n`,
  keenable: (list) => JSON.stringify({ results: list.map((r) => ({ title: r.title, url: r.url, snippet: r.text, published_at: r.date })) }),
  firecrawl: (list) => JSON.stringify({ success: true, data: { web: list.map((r) => ({ title: r.title, url: r.url, description: r.text })) } }),
  tavily: (list) => JSON.stringify({ results: list.map((r) => ({ title: r.title, url: r.url, content: r.text })) }),
};

/** Подменить сеть в этом процессе. Функция самодостаточна: в окно она уходит текстом. */
function patch(deps, port, table, plainHttp) {
  deps.lookup = async (host) => {
    const list = Object.hasOwn(table, host) ? table[host] : ['93.184.216.34'];
    if (!list.length) throw Object.assign(new Error('nx'), { code: 'ENOTFOUND' });
    return list.map((address) => ({ address }));
  };
  deps.open = (protocol, options) => plainHttp.request({ ...options, host: '127.0.0.1', port, headers: { ...options.headers, 'x-ip': options.host, 'x-tls': protocol === 'https:' ? options.servername || 'ip' : '' } });
  deps.interfaces = () => ({ eth: [{ address: '2a02:a03f:1:2::5', cidr: '2a02:a03f:1:2::5/64', family: 'IPv6' }], lo: [{ address: '::1', cidr: '::1/128', family: 'IPv6', internal: true }] });
}

async function startFakeWeb() {
  const web = { dns: {}, pages: {}, services: {}, found: FOUND, asked: [] };
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const part of req) body += part;
    const { 'x-ip': ip, 'x-tls': tls, ...headers } = req.headers;
    web.asked.push({ host: headers.host, path: req.url, method: req.method, ip, tls, headers, body });
    const id = HOSTS[headers.host];
    if (id) {
      const s = { status: 200, headers: {}, ...web.services[id] };
      if (s.hang) return;
      res.writeHead(s.status, { 'content-type': 'application/json', ...s.headers });
      return res.end(s.body ?? ANSWERS[id](s.found || web.found));
    }
    const page = web.pages[headers.host + req.url];
    if (!page) return res.writeHead(404, { 'content-type': 'text/html' }).end('нет');
    if (page.hang) return;
    if (page.run) return page.run(req, res);
    res.writeHead(page.status || 200, { 'content-type': page.type ?? 'text/html; charset=utf-8', ...page.headers });
    res.end(page.body || '');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  web.install = (deps) => patch(deps, port, web.dns, http);
  web.code = (load = 'require') => `(${patch})(${load}(${JSON.stringify(PAGE)}).deps, ${port}, ${JSON.stringify(web.dns)}, ${load}('node:http'))`;
  web.close = () => {
    server.closeAllConnections();
    server.close();
  };
  return web;
}

module.exports = { startFakeWeb, PUBLIC, FOUND };
