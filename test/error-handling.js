'use strict';

/**
 * Обработка ошибок: места, где ошибка раньше молча терялась или ожидание
 * висело без предела. Модель не нужна: серверы — локальные заглушки.
 * Запуск: node test/error-handling.js
 *
 * Изоляция: D3M3NK0_HOME — временная папка, выставляется ДО загрузки ядра.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const assert = require('node:assert');

const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'd3m3nk0-errors-'));
const HOME = path.join(TMP_ROOT, 'home');
process.env.D3M3NK0_HOME = HOME; // до require ядра: config.js читает его при загрузке

const config = require('../src/core/config');
const { probeProfile } = require('../src/core/profiles');
const { ensureServer, launchServer } = require('../src/core/autostart');
const { McpManager, stderrSummary } = require('../src/core/mcp');

let failed = false;

async function check(name, fn) {
  try {
    await fn();
    console.log(`ok   ${name}`);
  } catch (e) {
    console.log(`FAIL ${name}: ${e.message}`);
    failed = true;
  }
}

/** Обещание или ошибка «зависло», если оно не решилось за ms. */
function within(ms, promise, what) {
  let timer;
  const hang = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what}: висит дольше ${ms} мс`)), ms);
  });
  return Promise.race([promise, hang]).finally(() => clearTimeout(timer));
}

/** HTTP-заглушка на 127.0.0.1. Возвращает { url, close }. */
function serve(handler) {
  return new Promise((resolve) => {
    const sockets = new Set();
    const srv = http.createServer(handler);
    srv.on('connection', (s) => {
      sockets.add(s);
      s.on('close', () => sockets.delete(s));
    });
    srv.listen(0, '127.0.0.1', () => {
      const url = `http://127.0.0.1:${srv.address().port}`;
      resolve({
        url,
        close: () => {
          for (const s of sockets) s.destroy();
          return new Promise((r) => srv.close(r));
        },
      });
    });
  });
}

/** Подавить console.warn на время fn (предупреждения config.js в выводе теста не нужны). */
function quiet(fn) {
  const orig = console.warn;
  const seen = [];
  console.warn = (...a) => seen.push(a.join(' '));
  try {
    return { result: fn(), warnings: seen };
  } finally {
    console.warn = orig;
  }
}

async function main() {
  /* ------------------------------ config.json ------------------------------ */

  await check('config: нет файла — умолчания без ошибки', () => {
    fs.rmSync(config.CONFIG_FILE, { force: true });
    const { result, warnings } = quiet(() => config.loadConfig());
    assert.strictEqual(result.provider, config.DEFAULTS.provider);
    assert.strictEqual(config.configLoadError(), null);
    assert.deepStrictEqual(warnings, []);
  });

  await check('config: битый config.json не затирается молча — копия .broken-* и предупреждение', () => {
    const broken = '{ "apiKey": "test-not-a-key", "profiles": [ { "id": "p1" ,, ] }';
    fs.writeFileSync(config.CONFIG_FILE, broken);
    const { result, warnings } = quiet(() => config.loadConfig());
    assert.strictEqual(result.provider, config.DEFAULTS.provider, 'при битом файле — умолчания');
    assert.ok(config.configLoadError(), 'ошибка чтения не видна через configLoadError()');
    assert.ok(warnings.some((w) => w.includes('config.json')), 'нет предупреждения о битом файле');

    const saved = quiet(() => config.saveConfig({ language: 'en' }));
    const backups = fs.readdirSync(HOME).filter((f) => f.startsWith('config.json.broken-'));
    assert.strictEqual(backups.length, 1, 'нет резервной копии битого файла');
    assert.strictEqual(fs.readFileSync(path.join(HOME, backups[0]), 'utf8'), broken, 'копия не совпадает с прежним файлом');
    assert.strictEqual(saved.result.language, 'en');
    assert.strictEqual(JSON.parse(fs.readFileSync(config.CONFIG_FILE, 'utf8')).language, 'en');
    assert.strictEqual(config.configLoadError(), null, 'после сохранения файл снова читается');

    // Второе сохранение уже не плодит копий: файл исправен.
    quiet(() => config.saveConfig({ language: 'ru' }));
    assert.strictEqual(fs.readdirSync(HOME).filter((f) => f.startsWith('config.json.broken-')).length, 1);
  });

  await check('config: файл с BOM (сохранён Блокнотом или PowerShell) читается', () => {
    fs.writeFileSync(config.CONFIG_FILE, '\ufeff{ "model": "своя" }');
    const { result, warnings } = quiet(() => config.loadConfig());
    assert.strictEqual(result.model, 'своя');
    assert.deepStrictEqual(warnings, []);
  });

  await check('config: сбой посреди записи (кончилось место) не стирает прежние настройки', () => {
    quiet(() => config.saveConfig({ model: 'прежняя' }));
    const real = fs.writeFileSync;
    fs.writeFileSync = (file, text, ...rest) => {
      real(file, String(text).slice(0, 40), ...rest);
      throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' });
    };
    try {
      assert.throws(() => config.saveConfig({ model: 'новая' }), /ENOSPC/);
    } finally {
      fs.writeFileSync = real;
    }
    assert.strictEqual(quiet(() => config.loadConfig()).result.model, 'прежняя');
    assert.strictEqual(config.configLoadError(), null);
    assert.deepStrictEqual(fs.readdirSync(config.SESSIONS_DIR).filter((f) => f.endsWith('.tmp')), [], 'остался черновик с ключами');
    config.saveConfig({ model: 'новая' });
    assert.strictEqual(config.loadConfig().model, 'новая');
  });

  await check('config: JSON не объект (массив, null) — тоже ошибка, а не «пустые настройки»', () => {
    for (const text of ['[]', 'null', '"строка"']) {
      fs.writeFileSync(config.CONFIG_FILE, text);
      quiet(() => config.loadConfig());
      assert.ok(config.configLoadError(), `не замечено: ${text}`);
    }
    fs.rmSync(config.CONFIG_FILE, { force: true });
    for (const f of fs.readdirSync(HOME)) if (f.startsWith('config.json.broken-')) fs.rmSync(path.join(HOME, f));
  });

  /* --------------------------- проверка профиля --------------------------- */

  await check('профиль: сервер отдал заголовки и замолчал — проверка кончается по таймауту', async () => {
    const srv = await serve((req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.write('{"data": ['); // и тишина: тело не дописано
    });
    try {
      const t0 = Date.now();
      const r = await within(3000, probeProfile({ provider: 'openai', baseUrl: srv.url, model: 'fake' }, { timeoutMs: 300 }), 'probeProfile');
      assert.strictEqual(r.ok, false, JSON.stringify(r));
      assert.ok(Date.now() - t0 < 2000, 'таймаут не сработал');
      assert.ok(String(r.error).includes(srv.url), r.error);
    } finally {
      await srv.close();
    }
  });

  await check('профиль: ошибка 500 с бесконечным телом — тоже по таймауту', async () => {
    const srv = await serve((req, res) => {
      res.writeHead(500, { 'content-type': 'text/plain' });
      res.write('internal error, still writing');
    });
    try {
      const r = await within(3000, probeProfile({ provider: 'openai', baseUrl: srv.url, model: 'fake' }, { timeoutMs: 300 }), 'probeProfile');
      assert.strictEqual(r.ok, false, JSON.stringify(r));
    } finally {
      await srv.close();
    }
  });

  await check('профиль: обычные ответы не изменились (модель есть / нет / 404)', async () => {
    const srv = await serve((req, res) => {
      if (req.headers['x-case'] === '404') {
        res.writeHead(404);
        return res.end('nope');
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'fake' }, { id: 'other' }] }));
    });
    try {
      assert.deepStrictEqual(await probeProfile({ provider: 'openai', baseUrl: srv.url, model: 'fake' }), { ok: true, models: 2 });
      const miss = await probeProfile({ provider: 'openai', baseUrl: srv.url, model: 'absent' });
      assert.strictEqual(miss.ok, false);
      assert.ok(miss.error.includes('absent'));
    } finally {
      await srv.close();
    }
  });

  await check('профиль: Ollama — «qwen3-8b» находится как «qwen3-8b:latest» и наоборот', async () => {
    const srv = await serve((req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'qwen3-8b:latest' }, { id: 'heretic:q4' }, { id: 'gemma' }] }));
    });
    try {
      for (const model of ['qwen3-8b', 'qwen3-8b:latest', 'gemma:latest', 'heretic:q4']) {
        const r = await probeProfile({ provider: 'openai', baseUrl: srv.url, model });
        assert.strictEqual(r.ok, true, `${model}: ${r.error}`);
      }
      // Другой тег — другая модель.
      assert.strictEqual((await probeProfile({ provider: 'openai', baseUrl: srv.url, model: 'heretic' })).ok, false);
    } finally {
      await srv.close();
    }
  });

  /* ------------------------- автозапуск сервера ------------------------- */

  const notRunning = async () => ({ ok: false, reachable: false, error: 'нет соединения' });

  await check('автозапуск: процесс не запустился — ошибка сразу, а не ожидание до таймаута', async () => {
    const file = path.join(TMP_ROOT, 'start-server.cmd');
    fs.writeFileSync(file, 'echo');
    const t0 = Date.now();
    const r = await within(
      3000,
      ensureServer(
        { baseUrl: 'http://127.0.0.1:1/a', startCommand: file },
        {
          probe: notRunning,
          launch: (f, { onError } = {}) => setImmediate(() => typeof onError === 'function' && onError(Object.assign(new Error('spawn EACCES'), { code: 'EACCES' }))),
          pollMs: 10,
          timeoutMs: 4000,
        },
      ),
      'ensureServer',
    );
    assert.strictEqual(r.ok, false);
    assert.ok(r.error.includes('EACCES'), r.error);
    assert.ok(Date.now() - t0 < 1000, 'ждали ответа сервера, который не запустился');
  });

  if (process.platform !== 'win32') {
    await check('автозапуск: настоящий launchServer передаёт ошибку запуска (файл без права на исполнение)', async () => {
      const file = path.join(TMP_ROOT, 'not-executable.sh');
      fs.writeFileSync(file, '#!/bin/sh\necho hi\n');
      fs.chmodSync(file, 0o644);
      const err = await within(3000, new Promise((resolve) => launchServer(file, { onError: resolve })), 'launchServer');
      assert.ok(err instanceof Error && /EACCES|ENOENT|EPERM/.test(err.code || err.message), String(err));
    });
  }

  await check('автозапуск: удачный запуск по-прежнему ждёт ответа сервера', async () => {
    const file = path.join(TMP_ROOT, 'start-ok.cmd');
    fs.writeFileSync(file, 'echo');
    let calls = 0;
    const r = await ensureServer(
      { baseUrl: 'http://127.0.0.1:1/b', startCommand: file },
      {
        probe: async () => (++calls < 3 ? { ok: false, reachable: false } : { ok: true, models: 1 }),
        launch: () => {},
        pollMs: 5,
        timeoutMs: 5000,
      },
    );
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.started, true);
  });

  await check('автозапуск: сервер открыл порт, но молчит, пока читает модель, — ждём дальше', async () => {
    const file = path.join(TMP_ROOT, 'start-slow.cmd');
    fs.writeFileSync(file, 'echo');
    let asked = 0;
    const srv = await serve((_req, res) => {
      if (++asked > 2) res.end(JSON.stringify({ data: [{ id: 'm' }] }));
    });
    let first = true;
    try {
      const r = await ensureServer({ baseUrl: srv.url, model: 'm', startCommand: file }, {
        probe: async (p, o) => {
          if (!first) return probeProfile(p, o);
          first = false;
          return notRunning();
        },
        launch: () => {}, pollMs: 5, probeTimeoutMs: 300, timeoutMs: 10000,
      });
      assert.deepStrictEqual([r.ok, r.started], [true, true], r.error);
    } finally {
      await srv.close();
    }
  });

  /* --------------------------------- MCP --------------------------------- */

  const FAKE_MCP = path.join(__dirname, 'helpers', 'fake-mcp.js');

  await check('MCP: сервер упал при запуске — в ошибке есть его stderr', async () => {
    const mcp = new McpManager();
    try {
      const report = await within(
        10000,
        mcp.connectAll({
          broken: {
            command: process.execPath,
            args: ['-e', "process.stderr.write('boom: module rea-agents not found\\n'); process.exit(3)"],
            startupTimeoutMs: 5000,
          },
        }),
        'connectAll',
      );
      assert.strictEqual(report[0].ok, false);
      assert.ok(report[0].error.includes('boom: module rea-agents not found'), report[0].error);
    } finally {
      await mcp.closeAll();
    }
  });

  await check('MCP: чтение stderr не мешает работе — болтливый сервер подключается и отвечает', async () => {
    const mcp = new McpManager();
    const script = `process.stderr.write('x'.repeat(1 << 20) + '\\n'); require(${JSON.stringify(FAKE_MCP)});`;
    try {
      const report = await within(
        15000,
        mcp.connectAll({ noisy: { command: process.execPath, args: ['-e', script], cwd: path.join(__dirname, '..'), startupTimeoutMs: 8000 } }),
        'connectAll',
      );
      assert.strictEqual(report[0].ok, true, report[0].error);
      assert.strictEqual(await within(5000, mcp.call('mcp__noisy__ping', {}), 'call'), 'pong');
    } finally {
      await mcp.closeAll();
    }
  });

  await check('MCP: нет модуля — в ошибке строка «Cannot find module», хотя за ней длинный стек', async () => {
    const mcp = new McpManager();
    try {
      const report = await within(
        10000,
        mcp.connectAll({ nomod: { command: process.execPath, args: [path.join(TMP_ROOT, 'нет-такого', 'server.js')], startupTimeoutMs: 5000 } }),
        'connectAll',
      );
      assert.strictEqual(report[0].ok, false);
      assert.match(report[0].error, /Cannot find module/, report[0].error);
      assert.ok(report[0].error.length < 1200, `ошибка длиной ${report[0].error.length}`);
    } finally {
      await mcp.closeAll();
    }
  });

  await check('MCP: выжимка stderr — короткий целиком, длинный: строка ошибки + хвост', () => {
    assert.strictEqual(stderrSummary('  коротко  '), 'коротко');
    const head = "Error: Cannot find module 'C:\\x\\server.js'";
    const long = `node:internal/modules/cjs/loader:1\n  throw err;\n${head}\n${'    at Module._load (node:internal)\n'.repeat(40)}Node.js v22`;
    const s = stderrSummary(long);
    assert.ok(s.length <= 600, `длина ${s.length}`);
    assert.ok(s.startsWith(head), s.slice(0, 80));
    assert.ok(s.endsWith('Node.js v22'));
    // Ошибка уже в хвосте (Python: Traceback… последней строкой) — без повтора.
    const py = `${'x'.repeat(900)}\nModuleNotFoundError: No module named 'rea'`;
    assert.strictEqual(stderrSummary(py).split('ModuleNotFoundError').length, 2);
  });
}

main()
  .catch((e) => {
    console.error(e);
    failed = true;
  })
  .finally(() => {
    fs.rmSync(TMP_ROOT, { recursive: true, force: true });
    if (failed) process.exitCode = 1;
  });
