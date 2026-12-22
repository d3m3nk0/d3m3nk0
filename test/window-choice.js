'use strict';

/**
 * Настоящее окно и настоящие процессы: выбор модели на заставке, смена сервера
 * (старый закрывается, новый поднимается) и смена профиля в настройках.
 * Серверы моделей — маленькие node-программы в своих окнах cmd. Только Windows.
 *   node test/window-choice.js
 */

const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { withWindow } = require('./helpers/window');
const { findServers, trayServer, listProcesses, killTree } = require('../src/core/server-switch');
const { copyId, wakeHidden, SERVER } = require('../src/main/tray');

if (process.env.D3M3NK0_NO_GUI === '1' || process.platform !== 'win32') {
  console.log('выбор модели: пропущено (нужны Windows и рабочий стол)');
  process.exit(0);
}

const SHOTS = process.env.D3M3NK0_TEST_SHOTS;
const GONE = `!document.getElementById('splash')`;
const stage = (name) => `document.getElementById('splash')?.dataset.stage === '${name}'`;
const PROFILES = [
  { id: 'good', name: 'PolyStrata Qwen4 Q4_K_XL', provider: 'openai', model: 'm-good', apiKey: '' },
  { id: 'bad', name: 'PolyStrata Qwen4 Heretic', provider: 'openai', model: 'm-heretic', apiKey: '' },
];

async function main() {
  const probe = http.createServer();
  await new Promise((r) => probe.listen(0, '127.0.0.1', r));
  const { port } = probe.address();
  await new Promise((r) => probe.close(r));
  const serving = () => fetch(`http://127.0.0.1:${port}/v1/models`).then((r) => r.json()).then((d) => d.data[0].id).catch(() => null);

  let saved = [];
  const prepare = ({ tmp, home }) => {
    const js = path.join(tmp, 'model server.js'); // пробел в пути — как у настоящих папок
    fs.writeFileSync(js, `require('http').createServer((q, s) => s.end(JSON.stringify({ data: [{ id: process.argv[2] }] }))).listen(${port}, '127.0.0.1'); setTimeout(() => process.exit(), 120000);`);
    const cfg = JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8'));
    for (const p of cfg.profiles) {
      p.startCommand = path.join(tmp, `run ${p.id}.cmd`);
      p.baseUrl = `http://127.0.0.1:${port}/v1`;
      fs.writeFileSync(p.startCommand, `@"${process.execPath}" "${js}" ${p.model}\r\n`);
    }
    fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify(cfg));
    saved = cfg.profiles;
  };
  const servers = async () => findServers(saved, await listProcesses());

  try {
    return await withWindow({ title: 'выбор модели', config: { activeProfile: 'good', profiles: PROFILES }, prepare, keepSplash: true, timeoutMs: 120000 }, async ({ evaluate, inMain, until, check, shot, page, home, tmp }) => {
      // Значок и его меню тест держит сам: щёлкнуть по настоящему трею нельзя.
      await inMain(`electron.Tray.prototype.setToolTip = function (t) { globalThis.tray = this; globalThis.tip = t; }; electron.Tray.prototype.popUpContextMenu = (m) => { globalThis.menu = m; }; const set = electron.BrowserWindow.prototype.setIcon; electron.BrowserWindow.prototype.setIcon = function (f) { globalThis.icon = f; return set.call(this, f); };`);
      const menu = (label) => inMain(`globalThis.tray.emit('right-click'); const items = globalThis.menu.items; ${label ? `items.find((i) => i.label === ${JSON.stringify(label)}).click();` : ''} return items.filter((i) => i.visible && i.enabled && i.label).map((i) => i.label);`);
      const visible = () => inMain(`return electron.BrowserWindow.getAllWindows()[0].isVisible()`);
      const wait = async (fn, ms = 15000) => {
        for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 100))) if (await fn()) return;
        throw new Error(`не дождались: ${fn}`);
      };
      const snap = async (name) => {
        if (!SHOTS) return;
        await new Promise((r) => setTimeout(r, 2500)); // кот собрался, цвет сменился
        await shot(path.join(SHOTS, `${name}.png`));
      };
      const key = async (k, code = k, vk = 0) => {
        for (const type of ['keyDown', 'keyUp']) await page.send('Input.dispatchKeyEvent', { type, key: k, code, windowsVirtualKeyCode: vk });
      };
      const active = () => JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8')).activeProfile;

      await check('две модели на одном адресе: заставка спрашивает, до ответа ничего не запущено', async () => {
        await until(stage('choose'), 15000);
        const at = await evaluate(`({ kinds: [...document.querySelectorAll('.card-kind')].map((n) => n.textContent), focus: document.activeElement.dataset.id })`);
        assert.deepStrictEqual(at, { kinds: ['Хороший кот', 'Плохой кот'], focus: 'good' });
        assert.strictEqual(await serving(), null);
        await snap('choice-good');
      });

      await check('случайная клавиша не закрывает вопрос, стрелка переходит на другую карточку', async () => {
        await key('q', 'KeyQ', 81);
        assert.strictEqual(await evaluate(stage('choose')), true);
        await key('ArrowRight', 'ArrowRight', 39);
        assert.strictEqual(await evaluate(`document.activeElement.dataset.id`), 'bad');
        await snap('choice-bad');
      });

      await check('карточки и кнопка помещаются в самое маленькое окно', async () => {
        await page.send('Emulation.setDeviceMetricsOverride', { width: 900, height: 600, deviceScaleFactor: 1, mobile: false });
        await snap('choice-small');
        const fits = await evaluate(`[...document.querySelectorAll('.splash-card, #splash-skip, #splash-title')].every((n) => { const r = n.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth; })`);
        await page.send('Emulation.clearDeviceMetricsOverride');
        assert.ok(fits, 'что-то ушло за край');
      });

      await check('выбрали «плохого»: поднялся его сервер, профиль сохранён, осторожный режим включён', async () => {
        await evaluate(`document.querySelector('.splash-card.bad').click()`);
        await until(GONE, 30000);
        assert.strictEqual(await serving(), 'm-heretic');
        assert.strictEqual(active(), 'bad');
        assert.match(await inMain(`return globalThis.icon`), /icon-bad\.ico$/);
        assert.match(await inMain(`return globalThis.tip`), /^PolyStrata Qwen4 Heretic/);
        assert.strictEqual(trayServer(saved, await listProcesses(), copyId(home))?.profile.id, 'bad', 'сервер не узнан как запущенный без окна');
        await until(`/m-heretic/.test(document.getElementById('model-badge').textContent) && !document.getElementById('cautious-badge').hidden`);
      });

      const look = `({ cat: document.documentElement.dataset.cat || '', horns: [...document.querySelectorAll('.start-cat .evil-horns')].some((n) => getComputedStyle(n.parentNode).display !== 'none'), title: document.querySelector('.start h3').textContent, badge: document.getElementById('cautious-badge').hidden ? '' : document.getElementById('cautious-badge').textContent })`;
      await check('всё окно показывает «плохого кота»: рожки, красный акцент, метка; нажатия проходят сквозь отсвет', async () => {
        assert.deepStrictEqual(await evaluate(look), { cat: 'bad', horns: true, title: 'Что натворим?', badge: 'Плохой кот · осторожный режим' });
        assert.ok(await evaluate(`(() => { const r = document.getElementById('send').getBoundingClientRect(); return document.elementFromPoint(r.x + 5, r.y + 5).closest('#send') !== null; })()`));
        await snap('bad-window');
        await evaluate(`window.wasTheme = Look.load().theme; Look.set('theme', 'light') && undefined`);
        await snap('bad-window-light');
        await evaluate(`Look.set('theme', window.wasTheme) && undefined`);
        await evaluate(`window.d3.cautiousProfile('bad', 'off').then(refreshConfig)`);
        assert.strictEqual((await evaluate(look)).badge, 'Плохой кот · осторожный режим выключен');
        await evaluate(`window.d3.cautiousProfile('bad', 'auto').then(refreshConfig)`);
      });

      await check('настройки: без согласия модель та же, с согласия — прежний сервер закрыт, поднят новый', async () => {
        await evaluate(`openSettings()`);
        const pick = (answer) => evaluate(`(() => { window.asked = 0; window.confirm = () => { window.asked++; return ${answer}; }; const s = document.getElementById('prov-active'); s.value = 'good'; s.onchange(); })()`);
        await pick(false);
        await until(`window.asked === 1 && !document.getElementById('prov-active').disabled`, 15000);
        assert.deepStrictEqual([await serving(), active()], ['m-heretic', 'bad']);
        await pick(true);
        await until(`/m-good/.test(document.getElementById('model-badge').textContent)`, 40000);
        assert.deepStrictEqual([await serving(), active()], ['m-good', 'good']);
        assert.deepStrictEqual((await servers()).map((s) => s.profile.id), ['good']);
        await evaluate(`document.getElementById('settings').close()`);
        assert.deepStrictEqual(await evaluate(look), { cat: '', horns: false, title: 'Чем займёмся?', badge: '' });
        assert.match(await inMain(`return globalThis.icon`), /icon\.ico$/);
        await snap('good-window');
      });

      await check('модель на сервере сменил кто-то другой — окно переходит на неё до отправки запроса', async () => {
        const [mine] = await servers();
        await killTree(mine.pid);
        await wait(async () => (await serving()) === null);
        const other = spawn('cmd.exe', ['/d', '/c', saved[1].startCommand], { stdio: 'ignore', windowsHide: true });
        await wait(async () => (await serving()) === 'm-heretic');
        await evaluate(`window.d3.send('привет') && undefined`);
        await until(`document.documentElement.dataset.cat === 'bad' && !document.getElementById('cautious-badge').hidden`, 5000);
        assert.strictEqual(active(), 'bad');
        assert.match(await inMain(`return globalThis.icon`), /icon-bad\.ico$/);
        await killTree(other.pid);
        await wait(async () => (await serving()) === null);
        await until(`!document.body.classList.contains('busy')`, 20000);
        await menu('Запустить модель…');
        await until(stage('choose'), 15000);
        await evaluate(`document.querySelector('.splash-card:not(.bad)').click()`);
        await until(GONE, 30000);
      });

      await check('настройка «отдельный значок»: свой значок уходит, живёт отдельный, и обратно; ярлык ведёт на него', async () => {
        const separate = () => wakeHidden(`${copyId(home)}${SERVER}-alive`);
        // Пока ответа нет, переключатель заблокирован и щелчок пропал бы: ждём итога в строке под ним.
        const toggle = async (done) => {
          await evaluate(`document.getElementById('s-separate').click()`);
          await until(`!document.getElementById('s-separate').disabled && document.getElementById('prov-status').textContent.includes(${JSON.stringify(done)})`, 20000);
        };
        assert.strictEqual(await separate(), false);
        await evaluate(`openSettings('profiles')`);
        await toggle('Сервер модели отделён');
        await wait(separate);
        assert.strictEqual(await inMain(`return globalThis.tray.isDestroyed()`), true);
        assert.strictEqual(JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8')).separateServer, true);
        // Рабочий стол человека не трогаем.
        await inMain(`const get = electron.app.getPath; electron.app.getPath = function (n) { return n === 'desktop' ? ${JSON.stringify(tmp)} : get.call(this, n); };`);
        await evaluate(`document.getElementById('server-shortcut').click()`);
        const file = path.join(tmp, 'Сервер модели.lnk');
        await wait(() => fs.existsSync(file));
        const link = await inMain(`return electron.shell.readShortcutLink(${JSON.stringify(file)})`);
        assert.ok(link.args.includes('server-tray.js') && link.args.includes(`--home=${home}`) && link.args.includes('--pick'), link.args);
        await evaluate(`document.getElementById('s-separate').scrollIntoView({ block: 'center' })`);
        await snap('separate');
        await toggle('снова под управлением');
        await wait(async () => !(await separate()));
        await wait(() => inMain(`return !globalThis.tray.isDestroyed()`));
        assert.strictEqual(await serving(), 'm-good');
        await evaluate(`document.getElementById('settings').close()`);
      });

      await check('закрыли окно при работающей модели — оно в трее; повторный запуск показывает его, а не второе', async () => {
        await inMain(`electron.BrowserWindow.getAllWindows()[0].close()`);
        await wait(async () => !(await visible()));
        assert.strictEqual(await serving(), 'm-good');
        // Среди уведомлений бывает и «ответ прерван» от прошлой проверки: считаем только своё.
        assert.strictEqual(await inMain(`return globalThis.notified.filter((n) => /трее/.test(n.title)).length`), 1);
        assert.strictEqual(await wakeHidden(copyId(home)), true);
        assert.strictEqual(await visible(), true);
        assert.strictEqual(await wakeHidden(copyId(home)), false, 'открытое окно не должно перехватывать запуск');
      });

      await check('меню трея: остановить модель, потом снова выбрать на заставке', async () => {
        assert.deepStrictEqual(await menu(), ['Открыть d3m3nk0', 'Сменить модель…', 'Журнал сервера', 'Остановить модель', 'Выйти и остановить модель']);
        await menu('Остановить модель');
        await wait(async () => (await serving()) === null);
        assert.deepStrictEqual(await menu(), ['Открыть d3m3nk0', 'Запустить модель…', 'Журнал сервера', 'Выйти']);
        await menu('Запустить модель…');
        await until(stage('choose'), 15000);
        await evaluate(`document.querySelector('.splash-card:not(.bad)').click()`);
        await until(GONE, 30000);
        assert.strictEqual(await serving(), 'm-good');
      });

      await check('боковая панель: остановить модель и запустить её снова', async () => {
        await evaluate(`document.querySelector('#nav [data-dock="server"]').click()`);
        await until(`!document.getElementById('srv-stop').hidden && document.getElementById('dock').dataset.state === 'on'`);
        await evaluate(`document.getElementById('srv-stop').click()`);
        await wait(async () => (await serving()) === null);
        await until(`!document.getElementById('srv-start').hidden && document.getElementById('dock').dataset.state === 'off'`, 15000);
        await evaluate(`document.getElementById('srv-start').click()`);
        await until(stage('choose'), 15000);
        await evaluate(`document.querySelector('.splash-card:not(.bad)').click()`);
        await until(GONE, 30000);
        assert.strictEqual(await serving(), 'm-good');
      });

      await check('сервер закрылся сразу после запуска — ошибка сразу, а не через пять минут', async () => {
        await menu('Остановить модель');
        await wait(async () => (await serving()) === null);
        fs.writeFileSync(saved[0].startCommand, `@echo off\r\n"${process.execPath}" -e "console.log('no memory'); process.exit(3)"\r\nif errorlevel 1 pause\r\n`);
        await menu('Запустить модель…');
        await until(stage('choose'), 15000);
        await evaluate(`document.querySelector('.splash-card:not(.bad)').click()`);
        await until(stage('error'), 20000);
        assert.match(await evaluate(`document.getElementById('splash-note').textContent`), /закрылся, не запустившись/);
        assert.match(fs.readFileSync(path.join(home, 'server.log'), 'latin1'), /no memory/);
        await evaluate(`document.getElementById('splash-skip').click()`);
        await until(GONE);
      });
    });
  } finally {
    for (const s of await servers()) await killTree(s.pid);
  }
}

main().then((ok) => process.exit(ok ? 0 : 1), (e) => {
  console.error(e);
  process.exit(1);
});
