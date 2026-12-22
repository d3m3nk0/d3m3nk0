'use strict';

/**
 * Отдельный значок сервера модели (src/main/server-tray.js): настоящая программа без
 * окна и настоящие процессы — d3m3nk0 не запущен. Серверы — маленькие node-программы.
 * Только Windows.
 *   node test/window-server.js
 */

const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { connect, killApp, sleep } = require('./helpers/window');
const { findServers, listProcesses, killTree } = require('../src/core/server-switch');
const { copyId, wakeHidden, SERVER, SERVER_QUIT } = require('../src/main/tray');

if (process.env.D3M3NK0_NO_GUI === '1' || process.platform !== 'win32') {
  console.log('отдельный значок сервера: пропущено (нужны Windows и рабочий стол)');
  process.exit(0);
}

const ROOT = path.join(__dirname, '..');

async function wait(fn, what, ms = 20000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) if (await fn()) return;
  throw new Error(`не дождались: ${what}`);
}

async function main() {
  const probe = http.createServer();
  await new Promise((r) => probe.listen(0, '127.0.0.1', r));
  const { port } = probe.address();
  await new Promise((r) => probe.close(r));
  const serving = () => fetch(`http://127.0.0.1:${port}/v1/models`).then((r) => r.json()).then((d) => d.data[0].id).catch(() => null);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'd3m3nk0-server-'));
  const home = path.join(tmp, 'home dir'); // пробел в пути
  fs.mkdirSync(home);
  const js = path.join(tmp, 'model server.js');
  fs.writeFileSync(js, `require('http').createServer((q, s) => s.end(JSON.stringify({ data: [{ id: process.argv[2] }] }))).listen(${port}, '127.0.0.1'); setTimeout(() => process.exit(), 120000);`);
  const profiles = [['good', 'Qwen4', 'm-good'], ['bad', 'Qwen4 Heretic', 'm-heretic']].map(([id, name, model]) => {
    const startCommand = path.join(tmp, `run ${id}.cmd`);
    fs.writeFileSync(startCommand, `@"${process.execPath}" "${js}" ${model}\r\n`);
    return { id, name, model, provider: 'openai', apiKey: '', baseUrl: `http://127.0.0.1:${port}/v1`, startCommand };
  });
  const configFile = path.join(home, 'config.json');
  fs.writeFileSync(configFile, JSON.stringify({ language: 'ru', activeProfile: 'good', profiles, separateServer: true }));
  const before = fs.readFileSync(configFile, 'utf8');

  const children = [];
  const launch = (...args) => {
    const env = { ...process.env };
    delete env.D3M3NK0_HOME; // папку настроек значок берёт из --home, как в ярлыке
    const child = spawn(require('electron'), [...args.filter((a) => a.startsWith('--inspect')), path.join(ROOT, 'src', 'main', 'server-tray.js'), `--home=${home}`, ...args.filter((a) => !a.startsWith('--inspect'))], { cwd: tmp, env, stdio: ['ignore', 'pipe', 'pipe'] });
    child.log = '';
    for (const s of [child.stdout, child.stderr]) s.on('data', (d) => (child.log += d));
    children.push(child);
    return child;
  };
  const id = copyId(home);
  const results = [];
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
  const watchdog = setTimeout(() => {
    console.log('FAIL отдельный значок сервера: не уложилось в 90 с');
    children.forEach(killApp);
    process.exit(1);
  }, 90000);

  let dbg = null;
  try {
    const first = launch('--inspect=127.0.0.1:0');
    await wait(() => /Debugger listening on ws:/.test(first.log), 'отладчик');
    dbg = await connect(first.log.match(/Debugger listening on (ws:\/\/\S+)/)[1]);
    await wait(() => wakeHidden(`${id}${SERVER}-alive`), 'значок');
    const inMain = async (body) => {
      const r = await dbg.send('Runtime.evaluate', { expression: `(() => { const electron = process.mainModule.require('electron'); ${body} })()`, returnByValue: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description);
      return r.result.value;
    };
    // Меню, всплывающие сообщения и вопрос тест держит сам.
    await inMain(`globalThis.said = []; const T = electron.Tray.prototype; const img = T.setImage; T.setImage = function (f) { globalThis.icon = f; return img.call(this, f); };
      T.setToolTip = function (t) { globalThis.tray = this; globalThis.tip = t; }; T.popUpContextMenu = (m) => { globalThis.menu = m; }; T.displayBalloon = (b) => { globalThis.said.push(b.title + ': ' + b.content); };
      electron.dialog.showMessageBox = async (o) => { globalThis.asked = o.buttons; return { response: 1 }; };`);
    await wakeHidden(`${id}${SERVER}-alive`);
    await wait(() => inMain(`return !!globalThis.tray`), 'подсказка значка');
    const menu = (label) => inMain(`globalThis.tray.emit('right-click'); const items = globalThis.menu.items; ${label ? `items.find((i) => i.label === ${JSON.stringify(label)}).click();` : ''} return items.filter((i) => i.label && i.enabled).map((i) => (i.checked ? '* ' : '') + i.label);`);
    const icon = async () => path.basename(await inMain(`return globalThis.icon`));

    await check('модель не работает: серый значок, в меню обе модели', async () => {
      assert.strictEqual(await icon(), 'server-off.ico');
      assert.deepStrictEqual(await menu(), ['Qwen4', 'Qwen4 Heretic', 'Открыть d3m3nk0', 'Журнал сервера', 'Выйти']);
    });

    await check('выбрали модель в меню — она поднялась без d3m3nk0', async () => {
      await menu('Qwen4');
      await wait(async () => (await inMain(`return globalThis.said.join()`)).includes('Модель готова'), 'модель готова');
      assert.strictEqual(await serving(), 'm-good');
      assert.strictEqual(await icon(), 'server.ico');
      assert.ok((await menu()).includes('* Qwen4'));
    });

    await check('выбрали другую — прежняя закрыта, значок красный', async () => {
      await menu('Qwen4 Heretic');
      await wait(async () => (await serving()) === 'm-heretic', 'вторая модель');
      await wait(async () => (await inMain(`return globalThis.said.join()`)).includes('Qwen4 Heretic: Модель готова'), 'модель готова');
      assert.ok((await menu()).includes('* Qwen4 Heretic'));
      assert.strictEqual(await icon(), 'server-bad.ico');
      assert.deepStrictEqual(findServers(profiles, await listProcesses()).map((s) => s.profile.id), ['bad']);
    });

    await check('ярлык при живом значке: второго не появляется, работающую модель не трогает', async () => {
      const second = launch('--pick');
      await wait(() => second.exitCode !== null, 'выход второго запуска');
      await wait(async () => (await inMain(`return globalThis.said.join()`)).includes('Модель уже работает'), 'сообщение');
      assert.strictEqual(await inMain(`return globalThis.asked`), undefined);
      assert.strictEqual(await serving(), 'm-heretic');
    });

    await check('остановили; ярлык спрашивает модель и поднимает выбранную', async () => {
      await menu('Остановить модель');
      await wait(async () => (await serving()) === null, 'остановка');
      await wait(async () => (await icon()) === 'server-off.ico', 'серый значок'); // перекрашивается после выхода процесса
      launch('--pick');
      await wait(async () => (await serving()) === 'm-heretic', 'выбранная модель');
      assert.deepStrictEqual(await inMain(`return globalThis.asked`), ['Qwen4', 'Qwen4 Heretic', 'Отмена']);
    });

    await check('d3m3nk0 забирает сервер себе: значок уходит, модель работает, настройки не тронуты', async () => {
      dbg.close(); // с подключённым отладчиком Node не завершается
      assert.strictEqual(await wakeHidden(id + SERVER_QUIT), true);
      await wait(() => first.exitCode !== null, 'выход значка');
      assert.strictEqual(await serving(), 'm-heretic');
      assert.strictEqual(fs.readFileSync(configFile, 'utf8'), before);
    });

    await check('настройку выключили, пока значок загружался, — он не остаётся', async () => {
      fs.writeFileSync(configFile, JSON.stringify({ ...JSON.parse(before), separateServer: false }));
      const late = launch();
      await wait(() => late.exitCode !== null, 'выход опоздавшего значка', 10000);
      assert.strictEqual(await wakeHidden(`${id}${SERVER}-alive`), false);
      assert.strictEqual(await serving(), 'm-heretic', 'модель остановлена');
    });
  } finally {
    clearTimeout(watchdog);
    dbg?.close();
    children.forEach(killApp);
    for (const s of findServers(profiles, await listProcesses())) await killTree(s.pid);
    await sleep(400);
    try {
      fs.rmSync(tmp, { recursive: true, force: true });
    } catch {
      // на Windows файл мог остаться заблокированным — не повод падать
    }
  }
  const failed = results.filter((ok) => !ok).length;
  console.log(`\nотдельный значок сервера: ${results.length - failed}/${results.length} проверок пройдено`);
  return failed === 0;
}

main().then((ok) => process.exit(ok ? 0 : 1), (e) => {
  console.error(e);
  process.exit(1);
});
