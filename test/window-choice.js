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
const { withWindow } = require('./helpers/window');
const { findServers, listProcesses, killTree } = require('../src/core/server-switch');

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
    return await withWindow({ title: 'выбор модели', config: { activeProfile: 'good', profiles: PROFILES }, prepare, keepSplash: true }, async ({ evaluate, until, check, shot, page, home }) => {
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
        await snap('good-window');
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
