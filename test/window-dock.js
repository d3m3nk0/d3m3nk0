'use strict';

/**
 * Боковая панель справа в настоящем окне: сервер модели (поддельный /metrics, как у
 * PolyStrata), терминал с настоящей оболочкой и встроенная страница монитора.
 *   node test/window-dock.js        снимки — D3M3NK0_TEST_SHOTS=папка
 */

const assert = require('node:assert');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { withWindow, sleep } = require('./helpers/window');

if (process.env.D3M3NK0_NO_GUI === '1') {
  console.log('боковая панель: пропущено (нужен рабочий стол)');
  process.exit(0);
}

const SHOTS = process.env.D3M3NK0_TEST_SHOTS;
const WIN = process.platform === 'win32';
const GIB = 1024 ** 3;

const metrics = (live) => ({
  engine: { model: 'm-local', max_context: 65536 },
  live: { state: 'idle', queued: 0, ...live },
  requests: [{ prompt_total: 9000, output_tokens: 1000, decode_tok_s: 36.4, prompt: 'СЕКРЕТНЫЙ ТЕКСТ' }],
  totals: { requests: 12, output_tokens: 34567 },
  hardware: { gpu_util: 83, gpu_mem_used: 7.7 * GIB, gpu_mem_total: 8 * GIB, gpu_temp: 64, cpu: 41, ram_used: 24 * GIB, ram_total: 31.2 * GIB },
  history: { tok_s: Array.from({ length: 60 }, (_, i) => (i < 20 ? 0 : 30 + 8 * Math.sin(i / 4))) },
});

async function main() {
  let live = {};
  let polls = 0;
  const handler = (q, s) => {
    if (q.url === '/metrics') {
      polls++;
      s.setHeader('content-type', 'application/json');
      return s.end(JSON.stringify(metrics(live)));
    }
    if (q.url === '/') {
      s.setHeader('content-type', 'text/html');
      return s.end('<title>monitor</title><body style="background:#204060;color:#fff"><h1>Monitor</h1><a id="out" href="http://example.invalid/">x</a>');
    }
    s.end(JSON.stringify({ data: [{ id: 'm-local' }] }));
  };
  let server = http.createServer(handler);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  const down = () => new Promise((r) => {
    server.close(r);
    server.closeAllConnections();
  });

  const ok = await withWindow({ title: 'боковая панель', config: { model: 'm-local', baseUrl: `http://127.0.0.1:${port}/v1` } }, async ({ evaluate, inMain, until, check, shot, work, page }) => {
    const nav = (name) => `document.querySelector('#nav [data-dock="${name}"]')`;
    const text = (id) => evaluate(`document.getElementById('${id}').textContent`);
    const snap = async (name) => {
      if (!SHOTS) return;
      await sleep(900);
      await shot(path.join(SHOTS, `dock-${name}.png`));
    };
    const views = () => inMain(`return electron.BrowserWindow.getAllWindows()[0].contentView.children.filter((v) => v.webContents && v.webContents.getURL().startsWith('http')).map((v) => ({ url: v.webContents.getURL(), shown: v.getVisible(), box: v.getBounds() }))`);

    await check('панель закрыта, а значок уже знает, что сервер ждёт', async () => {
      await until(`${nav('server')}.dataset.server === 'idle'`);
      assert.strictEqual(await evaluate(`document.getElementById('dock').hidden`), true);
    });

    await check('кнопка открывает панель: контекст, память, счётчики', async () => {
      await evaluate(`${nav('server')}.click()`);
      await until(`document.querySelectorAll('.srv-meter').length === 3`);
      assert.strictEqual(await text('srv-title'), 'Ждёт задачу');
      const rows = await evaluate(`[...document.querySelectorAll('.srv-meter')].map((n) => n.textContent.replace(/\\s/g, ' '))`);
      assert.match(rows[0], /Контекст.*10 000 \/ 65 536/);
      assert.match(rows[1], /7,7 из 8 ГБ/);
      assert.ok(!(await evaluate(`window.d3.serverState(true).then((s) => JSON.stringify(s))`)).includes('СЕКРЕТНЫЙ'), 'текст запроса попал в окно');
      await snap('idle');
    });

    await check('читает запрос: видно, сколько прочитано', async () => {
      live = { state: 'reading', prompt_read: 6000, prompt_total: 24000, elapsed_s: 5 };
      await until(`document.getElementById('srv-title').textContent === 'Читает запрос · 25%'`);
      assert.strictEqual(await evaluate(`document.getElementById('srv-read').hidden`), false);
      await snap('reading');
    });

    await check('пишет ответ: сервачок бежит, и тем быстрее, чем выше скорость', async () => {
      const run = `parseFloat(document.getElementById('buddy').style.getPropertyValue('--run'))`;
      live = { state: 'generating', prompt_tokens: 24000, generated: 512, tok_s: 37.2 };
      await until(`document.getElementById('srv-title').textContent === 'Пишет · 37,2 ток/с'`);
      const slow = await evaluate(run);
      // На машине GitHub анимации Windows выключены, поэтому настройку задаёт сам тест.
      const motion = (value) => page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value }] });
      const legs = `getComputedStyle(document.querySelector('.bd-leg')).animationName`;
      await motion('reduce');
      assert.strictEqual(await evaluate(legs), 'none', 'при «уменьшении движения» сервачок бежит');
      await motion('no-preference');
      assert.strictEqual(await evaluate(`${nav('server')}.dataset.server`), 'generating');
      assert.notStrictEqual(await evaluate(legs), 'none');
      await snap('generating');
      live = { ...live, tok_s: 93 };
      await until(`${run} < ${slow}`);
      await evaluate(`document.documentElement.dataset.cat = 'bad'`);
      await snap('bad');
      await evaluate(`delete document.documentElement.dataset.cat`);
      await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
    });

    await check('монитор: своя страница без моста d3, наружу не уходит, под диалогом прячется', async () => {
      await evaluate(`document.getElementById('dock-tab-monitor').click()`);
      for (const end = Date.now() + 8000; Date.now() < end && !(await views()).length; ) await sleep(100);
      const [v] = await views();
      assert.strictEqual(v.url, `http://127.0.0.1:${port}/`);
      const box = await evaluate(`(() => { const r = document.getElementById('dock-monitor').getBoundingClientRect(); return { x: r.x, w: r.width }; })()`);
      assert.ok(Math.abs(v.box.x - box.x) <= 2 && Math.abs(v.box.width - box.w) <= 2, JSON.stringify([v.box, box]));
      const inView = (js) => inMain(`const v = electron.BrowserWindow.getAllWindows()[0].contentView.children.find((c) => c.webContents.getURL().startsWith('http')); globalThis.got = null; v.webContents.executeJavaScript(${JSON.stringify(js)}).then((r) => { globalThis.got = r; }); return true;`);
      await inView(`document.getElementById('out').click(); String(typeof window.d3) + String(window.open('http://127.0.0.1:${port}/'))`);
      await sleep(600);
      assert.strictEqual(await inMain(`return globalThis.got`), 'undefinednull');
      assert.strictEqual((await views())[0].url, `http://127.0.0.1:${port}/`);
      await evaluate(`openSettings()`);
      await sleep(300);
      assert.strictEqual((await views())[0].shown, false, 'страница закрыла собой настройки');
      await evaluate(`document.getElementById('settings').close()`);
      await sleep(300);
      assert.strictEqual((await views())[0].shown, true);
    });

    await check('монитор: открыли и закрыли несколько раз — обработчики не копятся', async () => {
      const at = () => views().then((v) => v.length);
      for (let i = 0; i < 3; i++) {
        await evaluate(`${nav('terminal')}.click(); document.getElementById('dock-tab-monitor').click()`);
        for (const end = Date.now() + 5000; Date.now() < end && !(await at()); ) await sleep(50);
      }
      assert.strictEqual(await inMain(`return electron.session.fromPartition('server-monitor').listenerCount('will-download')`), 1);
    });

    await check('терминал: команда, папка и переменные живут между командами', async () => {
      await evaluate(`${nav('terminal')}.click()`);
      assert.deepStrictEqual(await views(), [], 'монитор остался поверх терминала');
      await until(`document.activeElement.id === 'term-in' && document.getElementById('term-cwd').textContent`);
      const run = (cmd) => evaluate(`(() => { const t = document.getElementById('term-in'); t.value = ${JSON.stringify(cmd)}; t.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); })()`);
      fs.mkdirSync(path.join(work, 'папка'));
      await run(WIN ? '$x = "привет"; cd папка' : 'x=привет; cd папка');
      await until(`/папка/.test(document.getElementById('term-cwd').textContent)`, 15000);
      await run('echo "=$x="');
      await until(`document.getElementById('term-out').textContent.includes('=привет=')`);
      await snap('terminal');
      await run(WIN ? 'ping -n 60 127.0.0.1' : 'sleep 60');
      await until(`!document.getElementById('term-stop').hidden`);
      await evaluate(`document.getElementById('term-stop').click()`);
      await until(`document.getElementById('term-stop').hidden && /Остановлено/.test(document.getElementById('term-out').textContent)`);
      await run('echo снова');
      await until(`/\\nснова/.test(document.getElementById('term-out').textContent)`, 15000);
    });

    await check('перезагрузка окна: панель открыта на той же вкладке, вывод на месте', async () => {
      await page.send('Page.reload');
      await sleep(500);
      await until(`!document.getElementById('splash')`, 15000);
      await until(`typeof dockTab !== 'undefined' && dockTab === 'terminal' && !document.getElementById('dock').hidden && document.getElementById('term-out').textContent.includes('=привет=')`, 15000);
    });

    await check('узкое окно: панель поверх чата, а не вместо него; Ctrl+J закрывает', async () => {
      await page.send('Emulation.setDeviceMetricsOverride', { width: 900, height: 600, deviceScaleFactor: 1, mobile: false });
      await until(`document.body.classList.contains('dock-over')`);
      assert.ok(await evaluate(`document.querySelector('main').offsetWidth > 420`));
      await evaluate(`${nav('server')}.click()`);
      await snap('narrow');
      await page.send('Emulation.clearDeviceMetricsOverride');
      await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyJ', ctrlKey: true, cancelable: true }))`);
      assert.strictEqual(await evaluate(`document.getElementById('dock').hidden`), true);
    });

    await check('сервер закрылся — значок гаснет; закрытая панель спрашивает реже', async () => {
      const was = polls;
      await sleep(4000);
      assert.ok(polls - was <= 2, `опросов за 4 с: ${polls - was}`);
      await down();
      await until(`${nav('server')}.dataset.server === 'off'`);
    });
  });
  if (server.listening) await down();
  return ok;
}

main().then((ok) => process.exit(ok ? 0 : 1), (e) => {
  console.error(e);
  process.exit(1);
});
