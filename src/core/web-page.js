'use strict';

/**
 * Страницы из интернета: проверка адреса, загрузка с пределами, основной текст.
 *
 * Адрес присылает модель, а страницу пишет кто угодно, поэтому:
 *  - только http и https на обычных портах, без имени и пароля в адресе;
 *  - закрыты этот компьютер, домашняя сеть и служебные адреса. Имя разрешаем сами,
 *    проверяем каждый его IP и подключаемся к проверенному IP, а не к имени: второй
 *    ответ DNS ничего не подменит. Каждое перенаправление проверяется заново;
 *  - без кук, входа, скриптов и файлов на диске; размер, время и число перенаправлений ограничены.
 */

const dns = require('node:dns');
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const os = require('node:os');
const zlib = require('node:zlib');
const { tr } = require('../i18n/i18n');

const LIMITS = { url: 2000, bytes: 3 << 20, redirects: 5, addresses: 3 };
const TIMEOUT_MS = 20000;
const CONNECT_MS = 5000;
const USER_AGENT = 'Mozilla/5.0 (compatible; d3m3nk0; personal assistant)';
const REDIRECTS = new Set([301, 302, 303, 307, 308]);

// Тесты подменяют сеть здесь: DNS и само соединение. Проверки адреса — нет.
const deps = {
  lookup: (host) => dns.promises.lookup(host, { all: true, verbatim: true }),
  open: (protocol, options) => (protocol === 'https:' ? https : http).request(options),
  interfaces: () => os.networkInterfaces(),
};

/* -------------------------------- адреса -------------------------------- */

const CLOSED = new net.BlockList();
for (const [ip, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
]) CLOSED.addSubnet(ip, bits, 'ipv4');
// Внутри обычных адресов 2000::/3: Teredo и служебные, документация, 6to4 (в нём спрятан адрес IPv4).
for (const [ip, bits] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]]) CLOSED.addSubnet(ip, bits, 'ipv6');
const GLOBAL6 = new net.BlockList();
GLOBAL6.addSubnet('2000::', 3, 'ipv6'); // всё остальное в IPv6 — местное, служебное или обёртка над IPv4

/** Сети, в которых стоит сам компьютер: у домашних устройств бывают и настоящие адреса IPv6. */
function ownNetworks() {
  const own = new net.BlockList();
  for (const { address, cidr, family, internal } of Object.values(deps.interfaces()).flat()) {
    if (internal) continue; // закрыты и так, а «::1/64» накрыла бы заодно все адреса IPv4
    const type = family === 'IPv6' || family === 6 ? 'ipv6' : 'ipv4';
    const bits = Number(String(cidr || '').split('/')[1]) || (type === 'ipv6' ? 128 : 32);
    own.addSubnet(address.split('%')[0], type === 'ipv6' ? Math.min(bits, 64) : bits, type);
  }
  return own;
}

function isPublicAddress(ip, own = ownNetworks()) {
  const family = net.isIP(ip);
  if (!family) return false;
  const type = `ipv${family}`;
  if (CLOSED.check(ip, type) || own.check(ip, type)) return false;
  return family === 4 || GLOBAL6.check(ip, type);
}

const LOCAL_NAMES = /(?:^|\.)(?:localhost|localdomain|local|internal|intranet|private|corp|home|lan|home\.arpa|test|invalid|onion)$/;
const bare = (host) => host.replace(/^\[|\]$/g, '');
const closed = (host) => new Error(tr('Адрес закрыт: {host} — этот компьютер, домашняя сеть или служебный адрес', { host }));

/** Разобранный адрес, который можно запрашивать, или ошибка. Другие записи IP (0x7f.1, 2130706433) URL сам приводит к обычной. */
function checkUrl(raw) {
  const text = String(raw ?? '').trim();
  let url;
  try {
    if (!text || text.length > LIMITS.url || /[\p{Cc}\p{Cf}\s\\]/u.test(text)) throw new Error();
    url = new URL(text);
  } catch {
    throw new Error(tr('Неверный адрес страницы: нужен полный адрес, начиная с https://'));
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error(tr('Открываются только адреса http и https'));
  if (url.username || url.password) throw new Error(tr('Адрес с именем и паролем не открывается'));
  if (url.port && !['80', '443'].includes(url.port)) throw new Error(tr('Открываются только обычные порты сайтов: 80 и 443'));
  const host = bare(url.hostname).toLowerCase().replace(/\.$/, '');
  if (net.isIP(host) ? !isPublicAddress(host) : !host.includes('.') || LOCAL_NAMES.test(host)) throw closed(host);
  url.hash = '';
  return url;
}

/** IP, к которым можно подключаться. Хоть один закрытый — отказ целиком: это подмена, а не сайт. */
async function addressesOf(url, { ipv4 = false } = {}) {
  const host = bare(url.hostname);
  if (net.isIP(host)) return [host];
  let list;
  try {
    list = (await deps.lookup(host)).map((a) => a.address);
  } catch {
    throw new Error(tr('Сайт не найден: {host}', { host }));
  }
  const own = ownNetworks();
  if (!list.length || !list.every((ip) => isPublicAddress(ip, own))) throw closed(host);
  const v4 = list.filter((ip) => net.isIP(ip) === 4);
  return (ipv4 ? v4 : [...v4, ...list.filter((ip) => net.isIP(ip) === 6)]).slice(0, LIMITS.addresses);
}

/* ------------------------------- загрузка ------------------------------- */

/** Один запрос к одному проверенному IP → ответ (поток). e.unreached — соединения не было, можно пробовать следующий IP. */
function send(url, ip, { method, headers, body, signal }) {
  return new Promise((resolve, reject) => {
    const host = bare(url.hostname);
    let connected = false;
    const req = deps.open(url.protocol, {
      host: ip,
      port: Number(url.port) || (url.protocol === 'https:' ? 443 : 80),
      ...(net.isIP(host) ? {} : { servername: host }), // сертификат сверяется с именем сайта
      path: url.pathname + url.search,
      method,
      headers: { host: url.host, ...headers, ...(body ? { 'content-length': Buffer.byteLength(body) } : {}) },
      agent: false,
      signal,
    });
    const timer = setTimeout(() => req.destroy(new Error('connect timeout')), CONNECT_MS);
    req.on('socket', (s) => {
      const ready = () => {
        connected = true;
        clearTimeout(timer);
      };
      if (s.connecting === false) ready();
      else s.once('connect', ready);
    });
    req.on('error', (e) => {
      clearTimeout(timer);
      reject(Object.assign(e, { unreached: !connected }));
    });
    req.on('response', (res) => {
      clearTimeout(timer);
      resolve(res);
    });
    req.end(body);
  });
}

const DECODERS = { gzip: zlib.createGunzip, 'x-gzip': zlib.createGunzip, deflate: zlib.createInflate, br: zlib.createBrotliDecompress };

/** Тело ответа не длиннее max (считаем распакованное): { data, cut }. */
async function readBody(res, max) {
  const coding = String(res.headers['content-encoding'] || 'identity').toLowerCase();
  let stream = res;
  if (coding !== 'identity') {
    if (!Object.hasOwn(DECODERS, coding)) throw new Error(tr('Страница пришла в неизвестном сжатии'));
    stream = DECODERS[coding]();
    res.on('error', (e) => stream.destroy(e));
    res.pipe(stream);
  }
  const parts = [];
  let size = 0;
  try {
    for await (const part of stream) {
      parts.push(part);
      size += part.length;
      if (size > max) return { data: Buffer.concat(parts).subarray(0, max), cut: true };
    }
    return { data: Buffer.concat(parts), cut: false };
  } finally {
    res.destroy();
  }
}

/** Причина сбоя сети — человеческими словами, без тела ответа и заголовков. */
function netError(e, host, signal, limit) {
  if (signal?.aborted) return Object.assign(new Error(tr('Прервано пользователем')), { name: 'AbortError' });
  if (limit.aborted || e.message === 'connect timeout') return new Error(tr('Сайт не ответил вовремя: {host}', { host }));
  if (/CERT|SSL|TLS|self.signed|ALTNAME/i.test(`${e.code} ${e.message}`)) return new Error(tr('У сайта неверный сертификат: {host}', { host }));
  if (e.code || e.message === 'aborted') return new Error(tr('Нет связи с сайтом: {host}', { host }));
  return e;
}

/**
 * Запрос с проверкой каждого адреса: { url, status, headers, data, cut }. Тело читается
 * только у нужного ответа (accept(res) не бросил). redirects: 0 — перенаправление — ошибка.
 */
async function request(raw, { method = 'GET', headers = {}, body, signal, maxBytes = LIMITS.bytes, redirects = LIMITS.redirects, timeoutMs = TIMEOUT_MS, ipv4 = false, accept } = {}) {
  const limit = AbortSignal.timeout(timeoutMs);
  const both = signal ? AbortSignal.any([signal, limit]) : limit;
  let onAbort;
  const stopped = new Promise((_, reject) => {
    onAbort = () => reject(both.reason);
    if (both.aborted) onAbort();
    else both.addEventListener('abort', onAbort, { once: true });
  });
  stopped.catch(() => {});
  let url = checkUrl(raw);
  try {
    for (let hop = 0; ; hop++) {
      const ips = await Promise.race([addressesOf(url, { ipv4 }), stopped]); // DNS сам не прерывается
      let res;
      for (let i = 0; !res; i++) {
        if (i >= ips.length) throw new Error(tr('Нет связи с сайтом: {host}', { host: url.hostname }));
        try {
          res = await send(url, ips[i], { method, headers: { 'user-agent': USER_AGENT, 'accept-encoding': 'gzip, deflate, br', ...headers }, body, signal: both });
        } catch (e) {
          if (both.aborted || !e.unreached || i + 1 >= ips.length) throw e;
        }
      }
      res.on('error', () => {}); // обрыв после destroy() никого не касается
      if (REDIRECTS.has(res.statusCode) && res.headers.location) {
        res.destroy();
        if (hop >= redirects) throw new Error(tr('Слишком много перенаправлений: {host}', { host: url.hostname }));
        let next;
        try {
          next = new URL(res.headers.location, url).href;
        } catch {
          throw new Error(tr('Сайт перенаправил на неверный адрес: {host}', { host: url.hostname }));
        }
        url = checkUrl(next);
        continue;
      }
      try {
        accept?.(res, url);
      } catch (e) {
        res.destroy();
        throw e;
      }
      return { url: url.href, status: res.statusCode, headers: res.headers, ...(await readBody(res, maxBytes)) };
    }
  } catch (e) {
    throw netError(e, url.hostname, signal, limit);
  } finally {
    both.removeEventListener('abort', onAbort);
  }
}

/* -------------------------------- текст --------------------------------- */

const TEXT_TYPE = /^(?:text\/(?:html|plain|markdown|xml|csv)|application\/(?:xhtml\+xml|xml|json|(?:rss|atom|ld|problem)\+(?:xml|json)))$/;

// Именованные знаки: сначала U+00A0…U+00FF по порядку, потом частые остальные.
const LATIN = 'nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn sup2 sup3 acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest Agrave Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN szlig agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ecirc euml igrave iacute icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml yacute thorn yuml';
const NAMED = new Map(LATIN.split(' ').map((name, i) => [name, String.fromCharCode(160 + i)]));
for (const [name, char] of Object.entries({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", ndash: '–', mdash: '—', lsquo: '‘', rsquo: '’', sbquo: '‚', ldquo: '“', rdquo: '”', bdquo: '„', hellip: '…', bull: '•', euro: '€', trade: '™', rarr: '→', larr: '←', minus: '−', le: '≤', ge: '≥', ne: '≠', asymp: '≈', oelig: 'œ', OElig: 'Œ', lsaquo: '‹', rsaquo: '›', thinsp: ' ', ensp: ' ', emsp: ' ' })) NAMED.set(name, char);

const decodeEntities = (s) => s.replace(/&(?:#(\d{1,7})|#x([\da-f]{1,6})|([a-z][a-z\d]{1,7}));/gi, (all, dec, hex, name) => {
  if (name) return NAMED.get(name) ?? all;
  const code = dec ? Number(dec) : parseInt(hex, 16);
  return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code < 0xe000) ? String.fromCodePoint(code) : ' ';
});

/** Без управляющих и невидимых знаков: ими прячут текст от человека. */
const visible = (s) => s.replace(/\r\n?/g, '\n').replace(/[^\P{C}\n\t]/gu, '');

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
const RAW = new Set(['script', 'style', 'title', 'textarea', 'noscript', 'iframe', 'xmp', 'noembed', 'noframes']);
const NEVER = new Set(['script', 'style', 'svg', 'math', 'template', 'object', 'canvas', 'audio', 'video', 'select', 'datalist', 'dialog', 'head']);
const AROUND = new Set(['nav', 'aside', 'footer', 'form', 'button', 'menu']); // вокруг текста, а не сам текст
const BLOCK = new Set('address article aside blockquote body br dd details div dl dt fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hr legend li main nav ol p pre section summary table tbody tfoot thead tr ul'.split(' '));
const JUNK = /(?:^|[\s_-])(?:ads?|advert\w*|banner|cookies?|consent|sidebar|breadcrumbs?|share|sharing|social|newsletter|promo|related|menu|navbar|popup|modal)(?:$|[\s_-])/i;
const MAX_DEPTH = 400;

function attrsOf(source) {
  const attrs = {};
  for (const m of source.slice(0, 4000).matchAll(/([^\s=/"'>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g)) attrs[m[1].toLowerCase()] ??= m[2] ?? m[3] ?? m[4] ?? '';
  return attrs;
}

/** Куски текста страницы: { text, links, article, main }. loose — и меню с подвалом тоже. */
function blocksOf(html, loose) {
  const blocks = [];
  const stack = [{ name: '', skip: false, article: 0, main: false, link: false, pre: false }];
  let title = '';
  let articles = 0;
  let cur = { text: '', links: 0 };
  let prefix = '';
  const top = () => stack[stack.length - 1];
  const flush = () => {
    const text = cur.pre ? cur.text.replace(/^\n+|\s+$/g, '') : cur.text.replace(/\s+/g, ' ').trim();
    if (text) blocks.push({ ...cur, text: cur.prefix + text, size: text.length });
    cur = { text: '', links: 0 };
  };
  const add = (raw) => {
    const at = top();
    if (at.skip || !raw) return;
    const text = visible(decodeEntities(raw));
    if (!cur.text) Object.assign(cur, { article: at.article, main: at.main, pre: at.pre, prefix });
    if (text.trim()) prefix = '';
    cur.text += text;
    if (at.link) cur.links += text.trim().length;
  };
  const lower = html.toLowerCase();
  const noQuote = {}; // закрывающей кавычки дальше нет — второй раз до конца не ищем

  for (let i = 0; i < html.length; ) {
    const lt = html.indexOf('<', i);
    if (lt < 0) {
      add(html.slice(i));
      break;
    }
    add(html.slice(i, lt));
    if (html.startsWith('<!--', lt)) {
      const end = html.indexOf('-->', lt + 4);
      if (end < 0) break;
      i = end + 3;
      continue;
    }
    if (!/[a-z/!?]/i.test(html[lt + 1] || '')) {
      add('<');
      i = lt + 1;
      continue;
    }
    // Конец тега: «>» внутри кавычек не в счёт.
    let end = lt + 1;
    for (; end < html.length && html[end] !== '>'; end++) {
      const q = html[end];
      if ((q !== '"' && q !== "'") || noQuote[q] || html[end - 1] !== '=') continue;
      const close = html.indexOf(q, end + 1);
      if (close < 0) noQuote[q] = true;
      else end = close;
    }
    const tag = html.slice(lt + 1, end);
    i = end + 1;
    const [, slash, word] = /^(\/?)([a-z][a-z\d:-]{0,40})/i.exec(tag) || [];
    if (!word) continue;
    const name = word.toLowerCase();
    if (BLOCK.has(name)) flush();
    if (name === 'td' || name === 'th') {
      if (!slash && cur.text.trim()) add(' | ');
      continue;
    }

    if (slash) {
      let k = stack.length - 1;
      while (k > 0 && stack[k].name !== name) k--;
      if (k > 0) stack.length = k;
      continue;
    }
    if (RAW.has(name)) {
      let close = lower.indexOf(`</${name}`, i);
      if (close < 0) close = html.length;
      if (name === 'title' && !title) title = visible(decodeEntities(html.slice(i, close))).replace(/\s+/g, ' ').trim().slice(0, 200);
      const gt = html.indexOf('>', close);
      i = gt < 0 ? html.length : gt + 1;
      continue;
    }
    if (name === 'li') prefix = '- ';
    else if (/^h[1-6]$/.test(name)) prefix = `${'#'.repeat(Number(name[1]))} `;
    else if (BLOCK.has(name) && name !== 'p' && name !== 'div') prefix = '';
    if (VOID.has(name) || tag.endsWith('/') || stack.length > MAX_DEPTH) continue;

    const at = top();
    const attrs = attrsOf(tag.slice(word.length));
    const hidden = 'hidden' in attrs || attrs['aria-hidden'] === 'true' || /display\s*:\s*none|visibility\s*:\s*hidden|font-size\s*:\s*0(?![.\d])|opacity\s*:\s*0(?![.\d])/i.test(attrs.style || '');
    const inside = at.article > 0 || at.main;
    const around = !loose && !['html', 'body', 'main', 'article'].includes(name)
      && (AROUND.has(name) || (name === 'header' && !inside) || /^(?:navigation|banner|contentinfo|complementary|search|dialog)$/.test(attrs.role || '') || JUNK.test(`${attrs.class || ''} ${attrs.id || ''}`));
    stack.push({
      name,
      skip: at.skip || hidden || NEVER.has(name) || around,
      article: at.article || (name === 'article' ? ++articles : 0),
      main: at.main || name === 'main' || attrs.role === 'main',
      link: at.link || name === 'a',
      pre: at.pre || name === 'pre',
    });
  }
  flush();
  return { title, blocks };
}

const sizeOf = (blocks) => blocks.reduce((n, b) => n + b.size, 0);

/** Главное на странице: самая большая статья, иначе <main>, иначе всё. */
function mainBlocks(blocks) {
  const main = blocks.filter((b) => b.main);
  const base = sizeOf(main) >= 300 ? main : blocks;
  const byArticle = Map.groupBy(blocks.filter((b) => b.article), (b) => b.article);
  const best = [...byArticle.values()].sort((a, b) => sizeOf(b) - sizeOf(a))[0];
  return best && sizeOf(best) >= 300 && sizeOf(best) * 2 >= sizeOf(base) ? best : base;
}

/** Без меню из ссылок: четыре и больше коротких строк-ссылок подряд. Осталось мало — это и была страница. */
function withoutMenus(blocks) {
  const isLink = (b) => b.size < 80 && b.links > b.size * 0.8;
  const kept = [];
  for (let i = 0; i < blocks.length; ) {
    let j = i;
    while (j < blocks.length && isLink(blocks[j])) j++;
    if (j - i < 4) kept.push(...blocks.slice(i, Math.max(j, i + 1)));
    i = Math.max(j, i + 1);
  }
  return sizeOf(kept) >= 500 ? kept : blocks;
}

/** Основной текст HTML: { title, text }. Скрипты не выполняются, спрятанное от человека выбрасывается. */
function htmlToText(html) {
  const render = (blocks) => blocks.map((b) => b.text).join('\n');
  const strict = blocksOf(html, false);
  const text = render(withoutMenus(mainBlocks(strict.blocks)));
  if (text.length >= 300) return { title: strict.title, text };
  const all = render(blocksOf(html, true).blocks);
  return { title: strict.title, text: all.length > text.length * 2 ? all : text };
}

function decodeText(data, type) {
  const head = data.subarray(0, 2048).toString('latin1');
  const label = data[0] === 0xef && data[1] === 0xbb ? 'utf-8'
    : /charset\s*=\s*["']?([\w-]+)/i.exec(type)?.[1] || /<meta[^>]{0,200}charset\s*=\s*["']?([\w-]+)/i.exec(head)?.[1] || /^<\?xml[^>]{0,100}encoding=["']([\w-]+)/i.exec(head)?.[1];
  try {
    return new TextDecoder(label || 'utf-8').decode(data);
  } catch {
    return new TextDecoder().decode(data);
  }
}

function pageStatus(status, host) {
  if (status === 404 || status === 410) return tr('Такой страницы нет (HTTP {status}): {host}', { status, host });
  if (status === 401 || status === 403 || status === 429 || status === 451) return tr('Сайт не отдаёт страницу программам (HTTP {status}): {host}', { status, host });
  return tr('Сайт ответил ошибкой HTTP {status}: {host}', { status, host });
}

/** Прочитать страницу: { url — конечный адрес, title, text, cut }. */
async function readPage(raw, { signal, language = 'ru' } = {}) {
  const res = await request(raw, {
    signal,
    headers: { accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,application/json;q=0.8,*/*;q=0.1', 'accept-language': `${language},en;q=0.7` },
    accept(r, url) {
      if (r.statusCode < 200 || r.statusCode > 299) throw new Error(pageStatus(r.statusCode, url.hostname));
      const type = String(r.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
      if (!TEXT_TYPE.test(type) || /^\s*attachment/i.test(r.headers['content-disposition'] || '')) throw new Error(tr('Это не страница с текстом, а файл ({type}). Файлы из интернета не скачиваются.', { type: visible(type).slice(0, 60) || '?' }));
    },
  });
  const type = String(res.headers['content-type'] || '');
  const source = decodeText(res.data, type);
  const page = /html/i.test(type) ? htmlToText(source) : { title: '', text: visible(source).trim() };
  return { url: res.url, cut: res.cut, ...page };
}

module.exports = { deps, checkUrl, isPublicAddress, request, readPage, htmlToText, visible };
