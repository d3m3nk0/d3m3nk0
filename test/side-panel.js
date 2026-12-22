'use strict';

/**
 * Боковая панель без окна: что понято из /metrics сервера модели и терминал с
 * настоящей оболочкой.
 *   node test/side-panel.js
 */

const assert = require('node:assert');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { parseMetrics, pickServer, readStats } = require('../src/core/server-stats');
const { createShell, openWindow, stripAnsi } = require('../src/core/shell');

const WIN = process.platform === 'win32';
let failed = 0;
async function check(name, fn) {
  try {
    await fn();
    console.log(`ok   ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${name}: ${e.message}`);
  }
}

async function withServer(handler, fn) {
  const server = http.createServer(handler);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    await fn({ baseUrl: `http://127.0.0.1:${server.address().port}/v1`, model: 'm', provider: 'openai', apiKey: '' });
  } finally {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  }
}

/** Терминал, где run() ждёт конца команды и отдаёт её вывод. */
function terminal() {
  let out = '';
  let done = null;
  const shell = createShell({ onOutput: (t) => (out += t), onState: (s) => !s.busy && done?.(s) });
  const wait = () => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`команда не закончилась, вывод: ${out}`)), 20000);
    done = (s) => {
      clearTimeout(timer);
      resolve({ ...s, out: out.replace(/\r/g, '') });
    };
  });
  return { shell, wait, output: () => out, run: (cmd, dir = os.tmpdir()) => {
    out = '';
    const w = wait();
    shell.run(cmd, dir);
    return w;
  } };
}

(async () => {
  await check('метрики: занятый сервер — контекст из запроса и ответа, мусор не роняет', () => {
    const s = parseMetrics({ engine: { model: 'm', max_context: 1000 }, live: { state: 'generating', prompt_tokens: 300, generated: 50, tok_s: 37.2 }, history: { tok_s: [null, 5, 'x'] } });
    assert.deepStrictEqual([s.state, s.context, s.tokS, s.speed, s.vram], ['generating', { used: 350, total: 1000 }, 37.2, [0, 5, 0], null]);
    for (const bad of [null, {}, [], 'x', { live: {} }, { live: { state: '<b>' } }]) assert.strictEqual(parseMetrics(bad), null);
  });

  await check('какой сервер показывать: свой локальный, иначе профиль с файлом запуска', () => {
    const cloud = { baseUrl: 'https://api.example.com/v1' };
    const local = { baseUrl: 'http://127.0.0.1:8080/v1', startCommand: 'C:\\run.bat' };
    assert.strictEqual(pickServer({ baseUrl: 'http://localhost:11434/v1', id: 1 }, [local]).id, 1);
    assert.strictEqual(pickServer(cloud, [cloud, local]), local);
    assert.strictEqual(pickServer(cloud, [cloud]), null);
    assert.strictEqual(pickServer(cloud, undefined), null);
  });

  await check('сервер без своих метрик — «работает», закрытый — «выключен», молчащий — «не успел»', async () => {
    await withServer((q, s) => (q.url === '/metrics' ? s.end('# TYPE x counter') : s.end('{"data":[]}')), async (p) => {
      assert.deepStrictEqual(await readStats(p), { state: 'on' });
    });
    await withServer(() => {}, async (p) => assert.deepStrictEqual(await readStats(p, { timeoutMs: 200 }), { state: 'slow' }));
    let gone;
    await withServer(() => {}, async (p) => (gone = p));
    assert.deepStrictEqual(await readStats(gone), { state: 'off' });
  });

  await check('адрес монитора — корень того же сервера', async () => {
    await withServer((q, s) => s.end(JSON.stringify({ live: { state: 'idle' } })), async (p) => {
      assert.strictEqual((await readStats(p)).monitor, p.baseUrl.replace(/v1$/, ''));
    });
  });

  await check('цвета и заголовки окна из вывода убраны', () => {
    assert.strictEqual(stripAnsi('\x1b[31mкрасный\x1b[0m \x1b]0;title\x07ok'), 'красный ok');
  });

  await check('терминал: кириллица, переменные, папка, код выхода, многострочная команда', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'd3m3nk0-shell-'));
    fs.mkdirSync(path.join(tmp, 'моя папка'));
    const t = terminal();
    try {
      await t.run(WIN ? '$x = "привет «мир»"; cd "моя папка"' : 'x="привет «мир»"; cd "моя папка"', tmp);
      assert.strictEqual(path.basename(t.shell.cwd), 'моя папка');
      assert.strictEqual((await t.run('echo "$x"')).out, 'привет «мир»\n');
      assert.strictEqual((await t.run(WIN ? 'cmd /c exit 7' : '(exit 7)')).code, 7);
      assert.strictEqual((await t.run(WIN ? 'if ($true) {\n  "a"\n  "b"\n}' : 'if true; then\n  echo a\n  echo b\nfi')).out, 'a\nb\n');
      assert.match((await t.run(WIN ? 'if (' : 'if')).out, /\S/); // ошибка разбора — сообщение, а не зависание
      assert.strictEqual((await t.run('echo ok')).out, 'ok\n');
    } finally {
      t.shell.stop({ sync: true });
      try {
        fs.rmSync(tmp, { recursive: true, force: true });
      } catch {
        // папка могла остаться занятой — не повод падать
      }
    }
  });

  await check('терминал: ответ на вопрос программы, остановка, новая оболочка после exit', async () => {
    const t = terminal();
    try {
      const asked = t.run(`node -e "console.log('жду');process.stdin.once('data',d=>{console.log('получил '+d);process.exit()})"`);
      for (const end = Date.now() + 15000; !t.output().includes('жду') && Date.now() < end; ) await new Promise((r) => setTimeout(r, 50));
      t.shell.run('ответ');
      assert.match((await asked).out, /получил ответ/);

      const long = t.run(WIN ? 'ping -n 60 127.0.0.1' : 'sleep 60');
      setTimeout(() => t.shell.interrupt(), 500);
      assert.strictEqual((await long).stopped, true);
      assert.strictEqual(t.shell.interrupt(), false);
      assert.strictEqual((await t.run('exit')).closed, true);
      assert.strictEqual((await t.run('echo ok')).out, 'ok\n');
    } finally {
      t.shell.stop({ sync: true });
    }
  });

  await check('окружение терминала — без внутренних переменных d3m3nk0; путь окна не вклеен в команду', () => {
    process.env.D3M3NK0_TEST_X = '1';
    let call = null;
    openWindow('C:\\a & calc', { spawnFn: (...a) => ((call = a), { on() {}, unref() {} }) });
    delete process.env.D3M3NK0_TEST_X;
    assert.ok(!call[1].join().includes('calc'));
    assert.strictEqual(call[2].env.SHELL_DIR, 'C:\\a & calc');
    assert.strictEqual(call[2].env.D3M3NK0_TEST_X, undefined);
  });

  console.log(failed ? `\nбоковая панель: провалено ${failed}` : '\nбоковая панель: всё пройдено');
  process.exit(failed ? 1 : 0);
})();
