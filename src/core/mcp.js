'use strict';
const { tr } = require('../i18n/i18n');

/**
 * MCP-клиент: подключает внешние серверы инструментов по stdio.
 *
 * Это тот же протокол, что использует Claude Code: агент не знает заранее,
 * какие инструменты существуют, — он спрашивает у сервера список и вызывает их.
 *
 * Имена инструментов префиксуются: mcp__<server>__<tool>.
 */

const path = require('node:path');
// Версия клиента для MCP-серверов — та же, что у приложения: только в package.json.
const { version: APP_VERSION } = require('../../package.json');
const { estimateTokens } = require('./providers');
const { childEnv } = require('./child-env');

// Сколько ждать, пока сервер запустится и отдаст список инструментов.
// REA с Ghidra стартует за секунды; 45 с — с большим запасом.
const STARTUP_TIMEOUT_MS = 45000;
// Сколько последних символов stderr сервера держать для текста ошибки.
const STDERR_TAIL_CHARS = 2000;

/**
 * Читать stderr сервера, оставляя только хвост: раньше поток (stderr: 'pipe')
 * никто не читал, и причина падения сервера при запуске терялась — в окне
 * было только «Connection closed». Хвост добавляется к тексту ошибки.
 */
function tailStderr(stream, max = STDERR_TAIL_CHARS) {
  const box = { text: '' };
  if (!stream) return box;
  stream.setEncoding?.('utf8');
  stream.on('data', (chunk) => {
    box.text = (box.text + chunk).slice(-max);
  });
  stream.on('error', () => {}); // поток закрылся вместе с процессом — читать больше нечего
  return box;
}

/**
 * Выжимка stderr для текста ошибки, не длиннее max. Одного хвоста мало: у Node
 * причина («Error: Cannot find module …») стоит в начале, а дальше — стек
 * node:internal, и последние символы её теряли. Поэтому первая строка с
 * ошибкой идёт первой, за ней — хвост.
 */
function stderrSummary(text, max = 600) {
  const s = String(text).trim();
  if (s.length <= max) return s;
  const line = (s.split(/\r?\n/).find((l) => /error|exception|cannot find|not found|no such file|traceback/i.test(l)) || '').trim().slice(0, 200);
  const tail = s.slice(-(max - line.length - 3));
  if (!line || tail.includes(line)) return `…${s.slice(-(max - 1))}`;
  return `${line}\n…${tail}`;
}

// Сколько ждать, что сервер закроется сам, прежде чем гасить дерево. Меньше 2 с SDK:
// потом он убьёт оболочку, и её потомков будет не найти.
const CLOSE_GRACE_MS = 1500;

/**
 * Закрыть соединение вместе с процессом. Windows: npx и .cmd — это cmd.exe, а сервер — его
 * потомок; SDK гасит только cmd.exe, и сервер, который не выходит сам, оставался жить.
 */
async function closeClient(client, transport) {
  const pid = transport?.pid;
  const { killTree } = require('./tools');
  const timer = process.platform === 'win32' && pid ? setTimeout(() => killTree({ pid, kill() {} }), CLOSE_GRACE_MS) : null;
  try {
    await client.close();
  } catch {
    // сервер мог уже умереть — это не повод падать
  } finally {
    clearTimeout(timer);
  }
}

/** Все страницы списка: длинный список сервер вправе отдавать частями (nextCursor). */
async function listAllTools(client) {
  const tools = [];
  const seen = new Set();
  let cursor;
  do {
    seen.add(cursor);
    const page = await client.listTools(cursor === undefined ? undefined : { cursor });
    tools.push(...(page.tools || []));
    cursor = page.nextCursor;
  } while (cursor && !seen.has(cursor)); // курсор по кругу — ошибка сервера, а не повод зависнуть
  return { tools };
}

class McpManager {
  constructor() {
    this.servers = new Map(); // name -> { client, tools: [{name, description, input_schema}] }
  }

  /** Закрыть и забыть сервер, если он подключён. Ошибки закрытия не важны. */
  async disconnect(name) {
    const old = this.servers.get(name);
    if (!old) return;
    this.servers.delete(name);
    await closeClient(old.client, old.transport);
  }

  /**
   * opts.signal — «Стоп»: сервер не останется подключённым.
   * opts.adapt(tool) → { description, input_schema } | null — чем инструмент будет
   * для модели; null — не показывать (разбор программ, reverse.js).
   */
  async connect(name, cfg, opts = {}) {
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
    const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js');

    // Повторное подключение под тем же именем не должно оставлять старый
    // процесс без ссылки: closeAll() его бы уже не нашёл.
    await this.disconnect(name);

    const transport = new StdioClientTransport({
      command: cfg.command,
      args: cfg.args || [],
      // Белый список + env сервера из конфига как есть; остальное окружение
      // d3m3nk0 (и ключи в нём) серверу не передаётся (issue #6).
      env: childEnv({ passthrough: opts.envPassthrough, extra: cfg.env }),
      cwd: cfg.cwd || process.cwd(),
      stderr: 'pipe',
    });
    const stderr = tailStderr(transport.stderr);
    const client = new Client({ name: 'd3m3nk0', version: APP_VERSION }, { capabilities: {} });
    // Сервер, который запустился и молчит, иначе держал бы сборку агента вечно:
    // окно ждало бы «Сохранить» без конца. Предел — startupTimeoutMs в конфиге.
    const limitMs = Number(cfg.startupTimeoutMs) > 0 ? Number(cfg.startupTimeoutMs) : STARTUP_TIMEOUT_MS;
    let timer;
    let onAbort;
    const stopped = new Promise((_, reject) => {
      if (!opts.signal) return;
      onAbort = () => reject(new Error(tr('прервано')));
      if (opts.signal.aborted) onAbort();
      else opts.signal.addEventListener('abort', onAbort, { once: true });
    });
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(tr('не ответил за {sec} с (проверьте команду запуска)', { sec: Math.round(limitMs / 1000) }))),
        limitMs,
      );
    });
    let listed;
    try {
      listed = await Promise.race([
        (async () => {
          await client.connect(transport);
          return listAllTools(client);
        })(),
        timeout,
        stopped,
      ]);
    } catch (e) {
      // Процесс сервера мог уже запуститься. В servers он ещё не попал,
      // поэтому closeAll() о нём не узнает — закрываем здесь.
      await closeClient(client, transport);
      // Причина обычно в stderr сервера (нет python, неверный путь) — добавляем его выжимку.
      const text = stderr.text.trim();
      if (text && e instanceof Error) e.message += `\nstderr: ${stderrSummary(text)}`;
      throw e;
    } finally {
      clearTimeout(timer);
      if (onAbort) opts.signal.removeEventListener('abort', onAbort);
    }

    // Сервер может отдавать сотни инструментов, а они уходят в каждый запрос
    // к модели и съедают контекст (у REA это ~82 000 токенов на 263 схемы).
    // Поэтому набор можно ограничить: tools — белый список, exclude — чёрный.
    const allow = Array.isArray(cfg.tools) && cfg.tools.length ? new Set(cfg.tools) : null;
    const deny = new Set(cfg.exclude || []);

    const tools = (listed.tools || [])
      .filter((t) => (!allow || allow.has(t.name)) && !deny.has(t.name))
      .map((t) => {
        const own = { description: t.description || '', input_schema: t.inputSchema || { type: 'object', properties: {} } };
        const shown = opts.adapt ? opts.adapt(t) : own;
        return shown && { name: `mcp__${name}__${t.name}`, rawName: t.name, ...shown };
      })
      .filter(Boolean);
    this.servers.set(name, { client, transport, tools, total: (listed.tools || []).length, stderr });
    return tools;
  }

  async connectAll(serversCfg = {}, opts = {}) {
    const report = [];
    for (const [name, cfg] of Object.entries(serversCfg)) {
      if (!cfg || cfg.disabled) continue;
      try {
        const tools = await this.connect(name, cfg, opts);
        const total = this.servers.get(name)?.total ?? tools.length;
        const schemas = JSON.stringify(tools);
        report.push({ server: name, ok: true, tools: tools.length, total, chars: schemas.length, tokens: estimateTokens(schemas) });
      } catch (e) {
        report.push({ server: name, ok: false, error: String(e.message || e) });
      }
    }
    return report;
  }

  get toolDefs() {
    const out = [];
    for (const [, s] of this.servers) out.push(...s.tools);
    return out;
  }

  get status() {
    return [...this.servers.entries()].map(([name, s]) => ({ name, tools: s.tools.length }));
  }

  /**
   * Какой сервер и инструмент стоят за именем mcp__<server>__<tool>.
   * Делить строку по «__» нельзя: «__» бывает и в имени сервера (my__srv),
   * и в имени инструмента. Поэтому ищем среди известных инструментов, а если
   * не нашли — берём сервер с самым длинным подходящим префиксом.
   */
  route(fullName) {
    const name = String(fullName || '');
    for (const [serverName, entry] of this.servers) {
      const tool = entry.tools.find((t) => t.name === name);
      if (tool) return { serverName, entry, tool };
    }
    let best = null;
    for (const [serverName, entry] of this.servers) {
      const prefix = `mcp__${serverName}__`;
      if (name.startsWith(prefix) && (!best || serverName.length > best.serverName.length)) {
        best = { serverName, entry, tool: { rawName: name.slice(prefix.length) } };
      }
    }
    if (best) return best;
    const [, serverName = ''] = name.split('__');
    return { serverName, entry: null, tool: null };
  }

  /** Без timeoutMs действует предел SDK — минута. */
  async call(fullName, input, { signal, timeoutMs } = {}) {
    const { serverName, entry, tool } = this.route(fullName);
    if (!entry) throw new Error(tr('MCP-сервер не подключён: {name}', { name: serverName }));
    const res = await entry.client.callTool({ name: tool.rawName, arguments: input || {} }, undefined, {
      ...(signal ? { signal } : {}),
      ...(timeoutMs ? { timeout: timeoutMs } : {}),
    });
    const parts = (res.content || [])
      // Вложенный файл (resource) с текстом — это и есть ответ; двоичное — только пометка.
      .map((c) => (c.type === 'text' ? c.text : c.type === 'resource' && typeof c.resource?.text === 'string' ? c.resource.text : `[${c.type}]`))
      .filter(Boolean);
    const text = parts.join('\n') || tr('(пустой ответ)');
    if (res.isError) throw new Error(text);
    return text;
  }

  async closeAll() {
    for (const [, s] of this.servers) await closeClient(s.client, s.transport);
    this.servers.clear();
  }
}

/**
 * Сводка плагинов для окна настроек: каждый сервер из конфига и его
 * состояние по последнему отчёту connectAll().
 *   state: 'off' (выключен) | 'ok' (подключён) | 'error' | 'pending' (ещё не подключали)
 */
function describePlugins(serversCfg = {}, report = []) {
  const byName = new Map(report.map((r) => [r.server, r]));
  return Object.entries(serversCfg).map(([name, cfg]) => {
    const c = cfg || {};
    const r = byName.get(name);
    const base = {
      name,
      enabled: !c.disabled,
      command: c.command || '',
      filtered: Array.isArray(c.tools) && c.tools.length ? c.tools.length : null,
    };
    if (c.disabled) return { ...base, state: 'off' };
    if (!r) return { ...base, state: 'pending' };
    if (!r.ok) return { ...base, state: 'error', error: r.error };
    return { ...base, state: 'ok', tools: r.tools, total: r.total };
  });
}

module.exports = { McpManager, describePlugins, tailStderr, stderrSummary };
