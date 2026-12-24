'use strict';

/**
 * Питомец в настоящем окне: появление, клики сквозь прозрачное, перетаскивание, прогулки,
 * состояния агента, раздел настроек с каталогом, выход. Каталог поддельный.
 * Нужен рабочий стол, D3M3NK0_NO_GUI=1 — пропустить. D3M3NK0_TEST_SHOTS — папка для снимков.
 *
 *   node test/window-pets.js
 */

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert');
const { withWindow, sleep } = require('./helpers/window');
const { startFakeLlm } = require('./helpers/fake-llm');
const { entry, sheetPng, webpHeader, startFakePetdex } = require('./helpers/fake-petdex');

const SHOTS = process.env.D3M3NK0_TEST_SHOTS;
const PET = `electron.BrowserWindow.getAllWindows().find((w) => /pet\\.html/.test(w.webContents.getURL()))`;
const MAIN = `electron.BrowserWindow.getAllWindows().find((w) => /index\\.html/.test(w.webContents.getURL()))`;

async function main() {
  const fake = await startFakeLlm({ chunkDelayMs: 40, slowDelayMs: 60 });
  const petdex = await startFakePetdex();
  petdex.setCatalog([entry('round', { displayName: 'Кругляш <img src=x onerror=alert(1)>', license: 'cc-by' }), entry('fake'), ...Array.from({ length: 28 }, (_, i) => entry(`pet-${i}`, { submittedBy: null }))]);
  petdex.addPet('round', { sheet: sheetPng(11), json: { displayName: 'Кругляш' } });
  petdex.addPet('fake', { sheet: webpHeader(1536, 1872) }); // размер верный, картинки внутри нет

  const first = await withWindow({ title: 'питомцы', config: { baseUrl: fake.url('stream') }, timeoutMs: 150000 }, async ({ evaluate, inMain, until, check, attach, home, page }) => {
    const saved = () => JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8')).pet;
    const bounds = () => inMain(`return ${PET}?.getBounds()`);
    const wait = async (what, fn, ms = 8000) => {
      for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) {
        const v = await fn();
        if (v) return v;
      }
      throw new Error(`не дождались: ${what}`);
    };
    const click = (sel) => evaluate(`document.querySelector(${JSON.stringify(sel)}).click()`);
    const shot = async (who, name) => {
      if (!SHOTS) return;
      const { data } = await who.send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.join(SHOTS, `pet-${name}.png`), Buffer.from(data, 'base64'));
    };
    await inMain(petdex.mainFetch);
    await inMain(`const P = electron.BrowserWindow.prototype; const real = P.setShape; P.setShape = function (r) { globalThis.shape = r; real.call(this, r); };`);
    let pet = null;

    await check('по умолчанию питомца нет, каталог не запрашивается, пока не открыт раздел «Питомцы»', async () => {
      assert.strictEqual(await inMain(`return electron.BrowserWindow.getAllWindows().length`), 1);
      await evaluate(`openSettings()`);
      await evaluate(`(() => { const s = document.getElementById('settings-search'); s.value = 'питом'; s.dispatchEvent(new Event('input')); s.value = ''; s.dispatchEvent(new Event('input')); })()`);
      assert.deepStrictEqual(await inMain(`return globalThis.asked`), []);
      await click('#settings-home [data-tab=pets]');
      await until(`document.querySelectorAll('#pets-catalog .pet-card').length === 24`);
      assert.strictEqual((await inMain(`return globalThis.asked`))[0], 'https://petdex.dev/api/manifest');
      assert.strictEqual(await evaluate(`document.getElementById('pets-on').checked`), false);
      assert.deepStrictEqual(await evaluate(`[...document.querySelectorAll('#pets-own .pet-name')].map((n) => n.textContent)`), ['Кот d3m3nk0']);
    });

    await check('включили — свой кот на столе: поверх окон, без фокуса, узкий мост, своя песочница', async () => {
      await inMain(`${MAIN}.focus()`);
      await click('#pets-on');
      pet = await attach('/pet.html');
      await wait('питомец виден', () => inMain(`return ${PET}.isVisible()`));
      const w = await inMain(`const w = ${PET}; const p = w.webContents.getLastWebPreferences(); return { top: w.isAlwaysOnTop(), focusable: w.isFocusable(), focused: w.isFocused(), resizable: w.isResizable(), sandbox: p.sandbox, isolated: p.contextIsolation, node: !!p.nodeIntegration, size: w.getSize() }`);
      // В X11 окно без фокуса не подчиняется оконному менеджеру: оно всегда сверху, а isAlwaysOnTop() врёт.
      if (process.platform === 'linux') w.top = true;
      assert.deepStrictEqual(w, { top: true, focusable: false, focused: false, resizable: false, sandbox: true, isolated: true, node: false, size: [132, 143] });
      assert.deepStrictEqual(await pet.evaluate(`[typeof window.d3, typeof require, Object.keys(window.pet), !!document.querySelector('#cat .cat-live')]`), ['undefined', 'undefined', ['on', 'send'], true]);
      assert.strictEqual(saved().on, true);
      await shot(pet, 'cat');
    });

    // Дальше — без случайностей: прогулка через 2 секунды, на 80 px, влево.
    await inMain(`Math.random = () => 0;`);
    await pet.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
    const mouse = (type, x, y, more = {}) => pet.send('Input.dispatchMouseEvent', { type, x, y, ...more });

    await check('мышь: над рисунком окно ловит клики, над прозрачным местом пропускает', async () => {
      if (process.platform === 'linux') { // здесь это делает форма окна
        const rects = await wait('форма окна', () => inMain(`return globalThis.shape`));
        const inside = (x, y) => rects.some((r) => x >= r.x && y >= r.y && x < r.x + r.width && y < r.y + r.height);
        assert.deepStrictEqual([inside(66, 100), inside(66, 50), inside(3, 60), inside(125, 60)], [true, true, false, false]);
        // Шапку надели позже, чем посчитали форму: она не срезана.
        const top = async () => Math.min(...(await inMain(`return globalThis.shape`)).map((r) => r.y));
        await evaluate(`delete document.documentElement.dataset.winter`);
        await sleep(300);
        const bare = await top();
        await evaluate(`document.documentElement.dataset.winter = ''`);
        await wait('форма с шапкой', async () => (await top()) < bare);
        return;
      }
      await inMain(`const w = ${PET}; globalThis.ignore = []; const real = w.setIgnoreMouseEvents.bind(w); w.setIgnoreMouseEvents = (on, o) => { globalThis.ignore.push(on); real(on, o); };`);
      const last = (v) => wait(`пропуск мыши ${v}`, async () => (await inMain(`return globalThis.ignore.at(-1)`)) === v);
      await mouse('mouseMoved', 66, 100);
      await last(false);
      await mouse('mouseMoved', 3, 60);
      await last(true);
      await mouse('mousePressed', 3, 60, { button: 'left', clickCount: 1 });
      assert.strictEqual(await pet.evaluate(`document.documentElement.style.cursor`), '');
      await mouse('mouseReleased', 3, 60, { button: 'left', clickCount: 1 });
    });

    await check('перетаскивание: едет за курсором, за край экрана не уходит, место запоминается', async () => {
      const at = await bounds();
      const cursor = (x, y) => inMain(`electron.screen.getCursorScreenPoint = () => ({ x: ${Math.round(x)}, y: ${Math.round(y)} })`);
      await cursor(at.x + 66, at.y + 100);
      await mouse('mouseMoved', 66, 100);
      await mouse('mousePressed', 66, 100, { button: 'left', clickCount: 1 });
      await sleep(100);
      await cursor(at.x + 66 - 300, at.y + 100 - 200);
      await mouse('mouseMoved', 60, 98, { button: 'left', buttons: 1 });
      await wait('питомец переехал', async () => (await bounds()).x === at.x - 300);
      assert.deepStrictEqual(await bounds(), { ...at, x: at.x - 300, y: at.y - 200 });
      await cursor(-99999, -99999);
      await mouse('mouseMoved', 61, 98, { button: 'left', buttons: 1 });
      const areas = await inMain(`return electron.screen.getAllDisplays().map((d) => d.workArea)`);
      const inside = (b) => areas.some((a) => b.x >= a.x && b.y >= a.y && b.x + b.width <= a.x + a.width && b.y + b.height <= a.y + a.height);
      await wait('у края', async () => (await bounds()).x !== at.x - 300);
      assert.ok(inside(await bounds()), JSON.stringify(await bounds()));
      await cursor(at.x + 66 - 300, at.y + 100 - 200);
      await mouse('mouseMoved', 60, 98, { button: 'left', buttons: 1 });
      await mouse('mouseReleased', 60, 98, { button: 'left', clickCount: 1 });
      await wait('место записано', () => saved().x === at.x - 300 && saved().y === at.y - 200);
      await mouse('mouseMoved', 2, 2);
    });

    await check('состояния приходят из основного окна; ответ агента — работа, потом радость', async () => {
      for (const mood of ['wait', 'error', 'happy', 'idle']) {
        await evaluate(`document.documentElement.dataset.mood = '${mood}'`);
        await wait(mood, () => pet.evaluate(`document.documentElement.dataset.mood === '${mood}'`));
        await sleep(300);
        await shot(pet, `cat-${mood}`);
      }
      const seen = pet.evaluate(`new Promise((done) => { const seen = []; const o = new MutationObserver(() => { seen.push(document.documentElement.dataset.mood); if (seen.at(-1) === 'happy') { o.disconnect(); done(seen); } }); o.observe(document.documentElement, { attributeFilter: ['data-mood'] }); setTimeout(() => done(seen), 20000); })`);
      await evaluate(`(() => { document.getElementById('input').value = 'привет'; document.getElementById('send').click(); })()`);
      assert.deepStrictEqual((await seen).filter((m, i, a) => m !== a[i - 1]), ['work', 'happy']);
    });

    await check('сон: спит, только когда за компьютером никого; во сне анимаций нет', async () => {
      await until(`document.documentElement.dataset.mood === 'idle'`);
      await inMain(`electron.powerMonitor.getSystemIdleTime = () => 5;`);
      await evaluate(`document.documentElement.dataset.mood = 'sleep'`);
      await sleep(300);
      assert.strictEqual(await pet.evaluate(`document.documentElement.dataset.mood`), 'idle');
      await evaluate(`document.documentElement.dataset.mood = 'idle'`);
      await sleep(100);
      await inMain(`electron.powerMonitor.getSystemIdleTime = () => 3600;`);
      await evaluate(`document.documentElement.dataset.mood = 'sleep'`);
      await wait('спит', () => pet.evaluate(`document.documentElement.dataset.mood === 'sleep'`));
      await sleep(400);
      assert.strictEqual(await pet.evaluate(`document.getAnimations().filter((a) => a.playState === 'running').length`), 0);
      await shot(pet, 'cat-sleep');
    });

    const work = (on) => evaluate(`document.documentElement.dataset.mood = '${on ? 'work' : 'idle'}'`);
    await check('за работой ходит по горизонтали и не растёт; «уменьшение движения» — сидит', async () => {
      const at = await bounds();
      await work(true);
      await wait('пошёл', () => pet.evaluate(`'walk' in document.documentElement.dataset`));
      await wait('дошёл', async () => (await bounds()).x === at.x - 80);
      assert.deepStrictEqual(await bounds(), { ...at, x: at.x - 80 });
      await pet.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
      await sleep(300);
      const still = await bounds();
      await sleep(3000);
      assert.deepStrictEqual(await bounds(), still);
      assert.strictEqual(await pet.evaluate(`document.getAnimations().filter((a) => a.playState === 'running').length`), 0);
      await work(false);
    });

    await check('монитор отключили — питомец возвращается на видимый экран', async () => {
      await inMain(`globalThis.realNearest = electron.screen.getDisplayNearestPoint; electron.screen.getDisplayNearestPoint = () => ({ workArea: { x: 10, y: 20, width: 400, height: 300 } }); electron.screen.emit('display-removed');`);
      const b = await bounds();
      assert.ok(b.x >= 10 && b.y >= 20 && b.x + b.width <= 410 && b.y + b.height <= 320, JSON.stringify(b));
      await inMain(`electron.screen.getDisplayNearestPoint = globalThis.realNearest;`);
    });

    await check('каталог: чужой текст — текстом, автор и лицензия честно, список частями, поиск', async () => {
      const first = await evaluate(`(() => { const c = document.querySelector('#pets-catalog [data-id=round]'); return { name: c.querySelector('.pet-name').textContent, tags: c.querySelectorAll('.pet-name *').length, subs: [...c.querySelectorAll('.pet-sub')].map((n) => n.textContent) }; })()`);
      assert.deepStrictEqual(first, { name: 'Кругляш <img src=x onerror=alert(1)>', tags: 0, subs: ['Автор: Автор', 'Лицензия: CC BY'] });
      assert.deepStrictEqual(await evaluate(`[...document.querySelectorAll('#pets-catalog [data-id=pet-0] .pet-sub')].map((n) => n.textContent)`), ['Автор не указан', 'Лицензия не указана']);
      await click('#pets-more');
      await until(`document.querySelectorAll('#pets-catalog .pet-card').length === 30`);
      assert.strictEqual(await evaluate(`document.getElementById('pets-more').hidden`), true);
      await evaluate(`(() => { const s = document.getElementById('pets-search'); s.value = 'кругл'; s.dispatchEvent(new Event('input', { bubbles: true })); })()`);
      await until(`document.querySelectorAll('#pets-catalog .pet-card').length === 1`);
      assert.strictEqual(await evaluate(`document.getElementById('save-settings').hidden`), true, 'поиск посчитан правкой настроек');
    });

    const alpha = `document.getElementById('sprite').getContext('2d').getImageData(Math.round(66 * devicePixelRatio), Math.round(85 * devicePixelRatio), 1, 1).data`;
    await check('щелчок по карточке: скачался, сразу активен и нарисован; пустые кадры не мигают', async () => {
      await pet.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
      await click('#pets-catalog [data-id=round] .pet-pick');
      await until(`document.querySelector('#pets-own .pet-card.on')?.dataset.id === 'round'`);
      assert.strictEqual(saved().id, 'round');
      assert.ok(fs.existsSync(path.join(home, 'pets', 'round', 'spritesheet.png')));
      await wait('лист кадров', () => pet.evaluate(`!document.getElementById('sprite').hidden && ${alpha}[3] === 255`));
      assert.deepStrictEqual(await evaluate(`[...document.querySelectorAll('#pets-catalog [data-id=round] .pet-have')].map((n) => n.textContent)`), ['Установлен']);
      // У каждого состояния своя строка листа — свой цвет; кадр всегда есть.
      const colors = new Set();
      for (const mood of ['idle', 'work', 'wait', 'happy', 'error']) {
        await evaluate(`document.documentElement.dataset.mood = '${mood}'`);
        await wait(mood, () => pet.evaluate(`document.documentElement.dataset.mood === '${mood}'`));
        const row = await pet.evaluate(`(async () => { const out = []; for (let i = 0; i < 12; i++) { await new Promise((r) => setTimeout(r, 90)); out.push([...${alpha}].join()); } return [...new Set(out)]; })()`);
        assert.strictEqual(row.length, 1, `${mood}: ${row.join(' | ')}`);
        assert.match(row[0], /,255$/);
        colors.add(row[0]);
      }
      assert.strictEqual(colors.size, 5);
      await shot(pet, 'sheet');
      await shot(page, 'settings');
      await evaluate(`document.documentElement.dataset.mood = 'idle'`);
    });

    await check('переключение туда и обратно, испорченная картинка — кот, «Удалить» возвращает кота', async () => {
      const cat = () => pet.evaluate(`!!document.querySelector('#cat .cat-live') && document.getElementById('sprite').hidden`);
      await click('#pets-own [data-id="@cat"] .pet-pick');
      await wait('кот', cat);
      await click('#pets-own [data-id=round] .pet-pick');
      await wait('кругляш', async () => !(await cat()));
      await evaluate(`(() => { const s = document.getElementById('pets-search'); s.value = 'fake'; s.dispatchEvent(new Event('input', { bubbles: true })); })()`);
      await until(`document.querySelector('#pets-catalog .pet-card')?.dataset.id === 'fake'`);
      await click('#pets-catalog [data-id=fake] .pet-pick');
      await until(`document.querySelector('#pets-own .pet-card.on')?.dataset.id === 'fake'`);
      await wait('вместо испорченного — кот', cat);
      await click('#pets-own [data-id=round] .pet-pick');
      await until(`document.querySelector('#pets-own .pet-card.on')?.dataset.id === 'round'`);
      await click('#pets-own [data-id=round] .pet-remove');
      await until(`document.querySelector('#pets-own .pet-card.on')?.dataset.id === '@cat'`);
      await wait('кот', cat);
      assert.ok(!fs.existsSync(path.join(home, 'pets', 'round')));
    });

    await check('каталог недоступен: сообщение и «Попробовать снова», питомец на месте', async () => {
      await inMain(`globalThis.petdexDown = true; Date.now = ((real) => () => real() + 3600000)(Date.now);`);
      await evaluate(`Pets.open()`);
      assert.match(await evaluate(`document.getElementById('pets-status').textContent`), /недоступен\. Установленные питомцы работают/);
      assert.strictEqual(await evaluate(`document.getElementById('pets-retry').hidden`), false);
      assert.ok(await bounds());
      await inMain(`globalThis.petdexDown = false;`);
      await click('#pets-retry');
      await until(`document.querySelectorAll('#pets-catalog .pet-card').length > 0 && document.getElementById('pets-retry').hidden`);
    });

    await check('окно настроек питомца не меняет через config:set; чужой отправитель не управляет питомцем', async () => {
      await evaluate(`window.d3.setConfig({ pet: { on: true, id: '../../x' }, displayName: 'Ада' })`);
      assert.strictEqual(saved().id, '@cat');
      assert.strictEqual((await evaluate(`window.d3.petUse('../../x')`)).ok, false);
      assert.strictEqual((await evaluate(`window.d3.petInstall('../../x')`)).ok, false);
    });

    await check('правый щелчок: меню из двух пунктов; «Спрятать» убирает питомца и выключает настройку', async () => {
      await inMain(`electron.Menu.buildFromTemplate = (t) => { globalThis.petMenu = t; return { popup: (o) => (globalThis.menuClosed = o.callback) }; };`);
      await mouse('mouseMoved', 66, 100);
      await mouse('mousePressed', 66, 100, { button: 'right', clickCount: 1 });
      await mouse('mouseReleased', 66, 100, { button: 'right', clickCount: 1 });
      await wait('меню', () => inMain(`return !!globalThis.petMenu`));
      assert.deepStrictEqual(await inMain(`return globalThis.petMenu.map((i) => i.label)`), ['Открыть d3m3nk0', 'Спрятать питомца']);
      // Меню закрыли щелчком мимо: страница не должна думать, что мышь ещё над питомцем.
      assert.strictEqual(await pet.evaluate(`document.documentElement.style.cursor`), 'grab');
      await inMain(`globalThis.menuClosed();`);
      await wait('мышь отпущена', () => pet.evaluate(`document.documentElement.style.cursor === ''`));
      await inMain(`${MAIN}.minimize(); globalThis.petMenu[0].click();`);
      await wait('окно открыто', () => inMain(`return !${MAIN}.isMinimized() && ${MAIN}.isVisible()`));
      await inMain(`globalThis.petMenu[1].click();`);
      await wait('питомца нет', async () => !(await bounds()));
      await until(`document.getElementById('pets-on').checked === false`);
      assert.strictEqual(saved().on, false);
    });
  });

  // Второй запуск: питомец появляется сам, место из-за края поправлено, окно закрыли — программы нет.
  const second = await withWindow({ title: 'питомцы: выход', config: { baseUrl: fake.url('stream'), pet: { on: true, id: 'gone', x: 99999, y: -99999 } }, timeoutMs: 60000 }, async ({ inMain, check, attach, detach, child }) => {
    await check('при запуске питомец на видимом экране; папки нет — стоит кот; окно спрятали — остаётся', async () => {
      const pet = await attach('/pet.html');
      for (let i = 0; i < 60 && !(await inMain(`return ${PET}.isVisible()`)); i++) await sleep(50);
      assert.strictEqual(await pet.evaluate(`!!document.querySelector('#cat .cat-live')`), true);
      assert.ok(await inMain(`const b = ${PET}.getBounds(); return electron.screen.getAllDisplays().some(({ workArea: a }) => b.x >= a.x && b.y >= a.y && b.x + b.width <= a.x + a.width && b.y + b.height <= a.y + a.height)`));
      await inMain(`${MAIN}.hide()`);
      assert.strictEqual(await inMain(`return ${PET}.isVisible()`), true);
    });
    await check('основное окно закрыли — питомец не держит программу', async () => {
      await inMain(`setTimeout(() => ${MAIN}.close(), 500)`);
      detach();
      for (let i = 0; i < 100 && child.exitCode === null; i++) await sleep(100);
      assert.strictEqual(child.exitCode, 0);
    });
  });

  await petdex.close();
  await fake.close?.();
  return first && second;
}

if (process.env.D3M3NK0_NO_GUI === '1') console.log('питомцы: пропущено (D3M3NK0_NO_GUI=1)');
else main().then((ok) => process.exit(ok ? 0 : 1), (e) => {
  console.error('FAIL', e);
  process.exit(1);
});
