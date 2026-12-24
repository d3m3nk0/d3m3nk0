'use strict';

/**
 * Настоящее окно d3m3nk0 для тестов: запуск Electron, отладчики страницы (CDP)
 * и главного процесса, проверки с отчётом. Своё D3M3NK0_HOME и рабочая папка —
 * во временном каталоге; модель — поддельный сервер из fake-llm.js.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { spawn, spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..', '..');

/**
 * Настоящий PNG без зависимостей: сигнатура, IHDR, IDAT (zlib), IEND.
 * Нужен именно корректный файл — nativeImage иначе не построит превью.
 */
function pngBytes(width, height, rgb) {
  // rgb — [r, g, b] на всю картинку или функция (x, y) => [r, g, b].
  const colorAt = typeof rgb === 'function' ? rgb : () => rgb;
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf) => {
    let c = 0xffffffff;
    for (const byte of buf) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc(body));
    return Buffer.concat([len, body, sum]);
  };

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // бит на канал
  ihdr[9] = 2; // truecolor RGB
  const raw = Buffer.alloc((width * 3 + 1) * height); // фильтр 0 в начале каждой строки
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * (width * 3 + 1) + 1 + x * 3;
      const [r, g, b] = colorAt(x, y);
      raw[i] = r;
      raw[i + 1] = g;
      raw[i + 2] = b;
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Подключение к вкладке по WebSocket + обещания на ответы CDP. */
function connect(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const waiting = new Map();
    const events = [];
    let nextId = 1;
    ws.onmessage = (m) => {
      const msg = JSON.parse(m.data);
      if (msg.id && waiting.has(msg.id)) {
        const { resolve: res, reject: rej } = waiting.get(msg.id);
        waiting.delete(msg.id);
        if (msg.error) rej(new Error(JSON.stringify(msg.error)));
        else res(msg.result);
      } else if (msg.method) {
        events.push(msg);
      }
    };
    ws.onerror = (e) => reject(new Error(String(e.message || e)));
    ws.onopen = () =>
      resolve({
        events,
        send(method, params = {}) {
          const id = nextId++;
          return new Promise((res, rej) => {
            waiting.set(id, { resolve: res, reject: rej });
            ws.send(JSON.stringify({ id, method, params }));
          });
        },
        close: () => ws.close(),
      });
  });
}

function killApp(child) {
  if (!child || child.exitCode != null) return;
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
  else child.kill('SIGKILL');
}

// Окно, перекрытое другим, Chromium усыпляет: анимации и кадры встают. Тесты
// идут рядом с другими окнами, поэтому это выключено.
const AWAKE = ['--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-features=CalculateNativeWinOcclusion'];

/**
 * Поднять окно и выполнить run({ evaluate, inMain, until, check, attach, child, tmp, home, work }).
 * attach(часть адреса) — отладчик другого окна программы: { evaluate, send }.
 * detach() — отключить отладчики: пока они есть, Node не даёт программе выйти.
 * prepare({ home, work }) — файлы до запуска, config — правки config.json.
 * keepSplash — не ждать, пока уйдёт заставка запуска.
 * @returns {Promise<boolean>} все проверки прошли
 */
async function withWindow({ title, config = {}, prepare, timeoutMs = 90000, keepSplash = false }, run) {
  const electron = require('electron');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'd3m3nk0-window-'));
  const home = path.join(tmp, 'home');
  const work = path.join(tmp, 'work');
  fs.mkdirSync(home);
  fs.mkdirSync(work);
  const base = { provider: 'openai', model: 'model-ok', baseUrl: 'http://127.0.0.1:9', apiKey: 'test', workdir: work, permissionMode: 'ask', retryDelayMs: 100, fallbackModels: [] };
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ ...base, ...config }));
  await prepare?.({ tmp, home, work });

  // Порт страницы Electron сам пишет в DevToolsActivePort: параллельные тесты не столкнутся.
  const profile = path.join(tmp, 'profile');
  const env = { ...process.env, D3M3NK0_HOME: home, ELECTRON_ENABLE_LOGGING: '0' };
  for (const k of ['D3M3NK0_SCREENSHOT', 'D3M3NK0_SMOKE', 'D3M3NK0_SHOT_PROMPT']) delete env[k];
  const child = spawn(electron, ['--inspect=127.0.0.1:0', '.', '--remote-debugging-port=0', ...AWAKE, `--user-data-dir=${profile}`], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  child.stdout.on('data', (d) => (log += d));
  child.stderr.on('data', (d) => (log += d));
  const watchdog = setTimeout(() => {
    console.log(`FAIL ${title}: не уложилось в ${timeoutMs / 1000} с`);
    killApp(child);
    process.exit(1);
  }, timeoutMs);

  let page = null;
  let main = null;
  const others = [];
  const results = [];
  try {
    const findPage = async (name) => {
      for (let i = 0; i < 100; i++) {
        await sleep(200);
        const port = log.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/)?.[1];
        if (!port) continue;
        const list = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json()).catch(() => []);
        const found = list.find((t) => t.type === 'page' && t.url.includes(name));
        if (found) return found;
      }
      return null;
    };
    const target = await findPage('/index.html');
    if (!target) throw new Error(`окно не поднялось за 20 с:\n${log.slice(-1200)}`);
    page = await connect(target.webSocketDebuggerUrl);
    await page.send('Runtime.enable');
    await page.send('Log.enable');
    await page.send('Page.enable');
    // На сервере GitHub анимации Windows выключены, и снег с котом там стоят, как и задумано.
    // Тест не зависит от настройки компьютера: движение включено, пока он сам его не выключит.
    await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
    main = await connect(log.match(/Debugger listening on (ws:\/\/\S+)/)[1]);

    const value = (who, res) => {
      if (res.exceptionDetails) throw new Error(`${who}: ${res.exceptionDetails.exception?.description}`);
      return res.result.value;
    };
    const evaluate = async (expression) => value('окно', await page.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }));
    const inMain = async (body) =>
      value('главный процесс', await main.send('Runtime.evaluate', {
        expression: `(() => { const electron = process.mainModule.require('electron'); ${body} })()`, returnByValue: true,
      }));
    const attach = async (name) => {
      const other = await connect((await findPage(name)).webSocketDebuggerUrl);
      others.push(other);
      await other.send('Runtime.enable');
      return { ...other, evaluate: async (expression) => value(name, await other.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })) };
    };
    const detach = () => [main, page, ...others].forEach((c) => c.close());
    /** Ждать, пока выражение в окне не станет истинным; вернуть его значение. */
    const until = async (expression, ms = 8000) => {
      for (const end = Date.now() + ms; Date.now() < end; await sleep(60)) {
        const v = await evaluate(expression);
        if (v) return v;
      }
      throw new Error(`не дождались: ${expression}`);
    };
    const check = async (name, fn) => {
      try {
        await fn();
        results.push(true);
        console.log(`ok   ${name}`);
      } catch (e) {
        results.push(false);
        console.log(`FAIL ${name}: ${e.message}`);
      }
    };
    /** Снимок окна в файл — посмотреть глазами. */
    const shot = async (file) => {
      const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(file, Buffer.from(data, 'base64'));
    };
    await until(`document.getElementById('app-version')?.textContent && document.querySelector('.start-chip')`, 15000);
    if (!keepSplash) await until(`!document.getElementById('splash')`);
    // Настоящие уведомления не показываем: тест складывает их в globalThis.notified.
    await inMain(`globalThis.notified = []; electron.Notification.prototype.show = function () { globalThis.notified.push(this); };`);
    await run({ evaluate, inMain, until, check, shot, attach, detach, child, tmp, home, work, page });
    await check('в консоли окна нет ошибок', async () => {
      const errors = page.events
        .filter((e) => e.method === 'Runtime.exceptionThrown' || (e.method === 'Log.entryAdded' && e.params.entry.level === 'error'))
        .map((e) => e.params.exceptionDetails?.exception?.description || e.params.entry?.text);
      if (errors.length) throw new Error(errors.join(' | '));
    });
    const failed = results.filter((ok) => !ok).length;
    if (failed) {
      const file = path.join(os.tmpdir(), 'd3m3nk0-window-fail.png');
      await shot(file).then(() => console.log(`снимок окна: ${file}`)).catch(() => {});
    }
    console.log(`\n${title}: ${results.length - failed}/${results.length} проверок пройдено`);
    return failed === 0;
  } finally {
    clearTimeout(watchdog);
    page?.close();
    main?.close();
    for (const o of others) o.close();
    killApp(child);
    await sleep(400);
    try {
      fs.rmSync(tmp, { recursive: true, force: true });
    } catch {
      // на Windows файл мог остаться заблокированным — не повод падать
    }
  }
}

module.exports = { pngBytes, sleep, connect, killApp, AWAKE, withWindow };
