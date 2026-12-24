'use strict';

/**
 * Настоящее окно: заставка запуска — этапы сервера модели, ошибка, выход раньше
 * времени, настройка показа. Движение не проверяется: на сервере CI оно выключено.
 *   node test/window-splash.js
 */

const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { withWindow } = require('./helpers/window');

if (process.env.D3M3NK0_NO_GUI === '1') {
  console.log('заставка: пропущено (D3M3NK0_NO_GUI=1)');
  process.exit(0);
}

const SHOTS = process.env.D3M3NK0_TEST_SHOTS; // папка для снимков, если нужно посмотреть глазами
const GONE = `!document.getElementById('splash')`;
const stage = (name) => `document.getElementById('splash')?.dataset.stage === '${name}'`;
const chat = `[...document.querySelectorAll('#transcript .msg.info')].map((n) => n.textContent)`;

/** Свободный порт: сервер на нём тест поднимет сам, когда окно начнёт ждать модель. */
async function freePort() {
  const s = http.createServer();
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  const { port } = s.address();
  await new Promise((r) => s.close(r));
  return port;
}

async function main() {
  const port = await freePort();
  let loading = true; // сначала 503, как у llama.cpp, пока модель читается с диска
  const server = http.createServer((_req, res) => {
    if (loading) res.writeHead(503).end('{"error":"Loading model"}');
    else res.end(JSON.stringify({ data: [{ id: 'm-test' }] }));
  });
  server.unref();

  const file = process.platform === 'win32' ? 'run-model.cmd' : 'run-model.sh';
  const config = { activeProfile: 'p1', profiles: [{ id: 'p1', name: 'Местный', provider: 'openai', baseUrl: `http://127.0.0.1:${port}/v1`, model: 'm-test', apiKey: '' }] };
  const prepare = ({ tmp, home }) => {
    const script = path.join(tmp, file);
    fs.writeFileSync(script, process.platform === 'win32' ? '@exit\r\n' : '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    const cfg = JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8'));
    cfg.profiles[0].startCommand = script;
    fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify(cfg));
  };

  const waiting = () => withWindow({ title: 'заставка: сервер поднимается', config, prepare, keepSplash: true }, async ({ evaluate, until, check, shot, page, inMain }) => {
    const snap = (name) => (SHOTS ? shot(path.join(SHOTS, `${name}.png`)) : null);
    const send = (state) => inMain(`electron.BrowserWindow.getAllWindows()[0].webContents.send('startup', ${JSON.stringify(state)})`);
    const reload = async (splash) => {
      await evaluate(`Look.set('splash', '${splash}') && undefined`);
      await page.send('Page.reload');
      await until(`document.readyState === 'complete' && !!document.querySelector('.start-chip')`);
    };

    await check('пока модель грузится, видно этап, название модели и выход; окно под заставкой не нажать', async () => {
      await until(stage('load'), 15000);
      const at = await evaluate(`({ title: document.getElementById('splash-title').textContent, note: document.getElementById('splash-note').textContent, skip: document.activeElement.id, inert: document.querySelector('main').inert })`);
      assert.deepStrictEqual([at.title, at.skip, at.inert], ['Загружаю модель', 'splash-skip', true]);
      assert.match(at.note, /m-test · \d+ с/);
      await snap('splash-load');
    });

    await check('ответ 503 «модель читается» — ещё не ошибка; готова — заставка уходит сама, чат чистый', async () => {
      await new Promise((r) => server.listen(port, '127.0.0.1', r));
      await new Promise((r) => setTimeout(r, 2600)); // хотя бы одна проверка с 503
      assert.strictEqual(await evaluate(stage('load')), true);
      loading = false;
      await until(GONE, 10000);
      const at = await evaluate(`({ inert: document.querySelector('main').inert, focus: document.activeElement.id, chat: ${chat}, last: Number(localStorage.getItem('d3m3nk0.modelStartSec:m-test')) })`);
      assert.deepStrictEqual([at.inert, at.focus, at.chat], [false, 'input', []]);
      assert.ok(at.last > 0, 'время загрузки не запомнилось');
    });

    await check('сервер уже работает — заставка короткая и уходит сама', async () => {
      await reload('always');
      await until(GONE, 5000);
      assert.deepStrictEqual(await evaluate(chat), []);
    });

    await check('ошибка остаётся на экране, клавиша открывает окно, текст ошибки — в чате', async () => {
      await reload('always');
      await send({ stage: 'error', error: 'файла нет' });
      await until(stage('error'));
      await new Promise((r) => setTimeout(r, 2200));
      assert.strictEqual(await evaluate(`document.getElementById('splash-note').textContent`), 'файла нет');
      await snap('splash-error');
      for (const type of ['keyDown', 'keyUp']) await page.send('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
      await until(GONE);
      assert.deepStrictEqual(await evaluate(chat), ['файла нет']);
    });

    await check('закрыли раньше — о готовности скажет чат', async () => {
      await reload('always');
      await send({ stage: 'load', model: 'm-test', since: Date.now() });
      await until(`!document.getElementById('splash-skip').hidden`);
      await evaluate(`document.getElementById('splash-skip').click()`);
      await until(GONE);
      await send({ stage: 'ready', sec: 42 });
      const lines = await until(`(() => { const c = ${chat}; return c.length === 2 && c; })()`);
      assert.match(lines[0], /ещё загружается/);
      assert.match(lines[1], /готов за 42 с/);
    });

    await check('настройка: «Пока запускается модель» и «Выключена» — при готовом сервере заставки нет', async () => {
      for (const v of ['server', 'off']) {
        await reload(v);
        await until(GONE, 1000);
      }
      await evaluate(`Look.set('splash', 'always') && undefined`);
    });

    await check('«Уменьшение движения»: кот неподвижен, закрытие без ошибок, даже если кадр начался раньше него', async () => {
      await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
      await reload('always');
      await send({ stage: 'error', error: 'файла нет' });
      await until(stage('error'));
      const pixels = `document.getElementById('splash-cat').toDataURL()`;
      await new Promise((r) => setTimeout(r, 300));
      const before = await evaluate(pixels);
      await new Promise((r) => setTimeout(r, 300));
      assert.ok(before.length > 5000, 'кота нет');
      assert.strictEqual(await evaluate(`${pixels} === ${JSON.stringify(before)}`), true, 'кот двигается');
      // Время закрытия позже времени кадра: так бывает, когда кадр уже начался.
      await evaluate(`new Promise((done) => {
        const now = performance.now.bind(performance);
        const later = window.setTimeout;
        window.setTimeout = (fn) => later(fn, 200); // заставка живёт ещё кадр
        performance.now = () => now() + 1000;
        document.getElementById('splash-skip').click();
        window.dispatchEvent(new Event('resize'));
        window.setTimeout = later;
        later(() => { performance.now = now; done(); }, 150);
      })`);
      await until(GONE);
      await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
    });

    await check('раздел настроек открывается и закрывается с переходом, содержимое на месте', async () => {
      await evaluate(`openSettings()`);
      await evaluate(`document.querySelector('.sv2-nav [data-tab=appearance]').click()`);
      assert.strictEqual(await evaluate(`document.querySelector('[data-pane=appearance]').checkVisibility()`), true);
      assert.strictEqual(await evaluate(`(() => { const p = document.querySelector('.sv2-pane'); return p.scrollWidth <= p.clientWidth; })()`), true, 'при переходе появилась прокрутка вбок');
      await until(`document.querySelector('.sv2-body').getAnimations({ subtree: true }).length === 0`);
      await snap('settings-look');
      await evaluate(`document.getElementById('settings-back').click()`);
      assert.strictEqual(await evaluate(`document.getElementById('settings-home').checkVisibility()`), true);
      await evaluate(`document.getElementById('settings').close()`);
    });
  });

  const ok = await waiting();
  server.close();
  return ok;
}

main().then((ok) => process.exit(ok ? 0 : 1), (e) => {
  console.error(e);
  process.exit(1);
});
