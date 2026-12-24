'use strict';

/**
 * Живой и классический кот в настоящем окне: выбор, взгляд за курсором, состояния по
 * ходу работы агента, сон, «уменьшение движения», свёрнутое окно, рожки и шапка.
 * Нужен рабочий стол, D3M3NK0_NO_GUI=1 — пропустить. D3M3NK0_TEST_SHOTS — папка для снимков.
 *
 *   node test/window-cat.js
 */

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert');
const { withWindow, sleep } = require('./helpers/window');
const { startFakeLlm } = require('./helpers/fake-llm');

const SHOTS = process.env.D3M3NK0_TEST_SHOTS;
const MOODS = ['idle', 'work', 'wait', 'happy', 'error', 'sleep'];

async function main() {
  const fake = await startFakeLlm({ chunkDelayMs: 40, slowDelayMs: 60 });
  return withWindow({ title: 'кот', config: { baseUrl: fake.url('stream') }, timeoutMs: 150000 }, async ({ evaluate, inMain, until, check, page }) => {
    const set = (key, value) => evaluate(`window.Look.set('${key}', '${value}') && undefined`);
    const media = (value) => page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: value || 'no-preference' }] });
    const mouse = (x, y) => page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    const say = (text) => evaluate(`(() => { document.getElementById('input').value = ${JSON.stringify(text)}; document.getElementById('send').click(); })()`);
    const state = `document.documentElement.dataset.mood`;
    const box = (sel) => evaluate(`(() => { const b = document.querySelector('${sel}').getBoundingClientRect(); return { x: b.x, y: b.y, width: b.width, height: b.height }; })()`);
    const gaze = (sel) => evaluate(`['--gx', '--gy'].map((k) => Number(document.querySelector('${sel}').style.getPropertyValue(k)))`);
    const running = (sel) => evaluate(`document.querySelector('${sel}').getAnimations({ subtree: true }).filter((a) => a.playState === 'running').length`);
    /** Снимок кота крупно. */
    const snap = async (sel, name) => {
      if (!SHOTS) return;
      const b = await box(sel);
      const clip = { x: b.x - 24, y: b.y - 20, width: b.width + 48, height: b.height + 30, scale: 260 / (b.width + 48) };
      const { data } = await page.send('Page.captureScreenshot', { format: 'png', clip });
      fs.writeFileSync(path.join(SHOTS, `cat-${name}.png`), Buffer.from(data, 'base64'));
    };
    const force = (mood) => evaluate(`document.documentElement.dataset.mood = '${mood}'`);

    await media('no-preference'); // на сервере CI анимации Windows выключены
    await set('winter', 'off');

    await check('по умолчанию кот живой; в настройках переключается сразу и в обе стороны, логотип не меняется', async () => {
      assert.strictEqual(await evaluate(`document.querySelector('.start-cat').classList.contains('cat-live') && document.querySelector('.companion-cat').classList.contains('cat-live')`), true);
      assert.strictEqual(await evaluate(`document.querySelector('#brand-cat svg').classList.contains('cat-live')`), false);
      await evaluate(`openSettings('appearance')`);
      assert.deepStrictEqual(await evaluate(`[...document.getElementById('look-cat').options].map((o) => o.text)`), ['Живой', 'Классический']);
      const pick = (v) => evaluate(`(() => { const s = document.getElementById('look-cat'); s.value = '${v}'; s.dispatchEvent(new Event('change')); })()`);
      await pick('classic');
      await until(`!document.querySelector('.cat-live')`);
      // Классический — ровно копия прежнего шаблона, с его анимациями.
      const same = await evaluate(`['.start-cat', '.companion-cat'].map((sel) => {
        const n = document.querySelector(sel);
        return n.innerHTML === window.StartScreen.catLogo().innerHTML && getComputedStyle(n.querySelector('.cat-tail')).animationName + ' ' + getComputedStyle(n.querySelector('.cat-lid')).animationName;
      })`);
      assert.deepStrictEqual(same, ['cat-tail cat-blink', 'cat-tail cat-blink']);
      await pick('live');
      await until(`document.querySelectorAll('.cat-live').length === 2`);
      await evaluate(`document.getElementById('look-cat').closest('.look-row').scrollIntoView({ block: 'center' })`);
      if (SHOTS) {
        await sleep(300);
        const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
        fs.writeFileSync(path.join(SHOTS, 'cat-settings.png'), Buffer.from(data, 'base64'));
      }
      await evaluate(`document.getElementById('settings').close()`);
    });

    await check('глаза следят за курсором; курсор ушёл из окна — смотрит прямо', async () => {
      const b = await box('.start-cat');
      await mouse(b.x - 400, b.y + 30);
      await until(`Number(document.querySelector('.start-cat').style.getPropertyValue('--gx')) < -0.9`);
      await sleep(300);
      const pupil = `document.querySelector('.start-cat .lc-pupil').getBoundingClientRect().x`;
      const left = await evaluate(pupil);
      await snap('.start-cat', 'gaze-left');
      await mouse(b.x + b.width + 300, b.y + 300); // дальше вправо — уже за краем окна
      await until(`Number(document.querySelector('.start-cat').style.getPropertyValue('--gx')) > 0.5`);
      await sleep(400);
      assert.ok((await gaze('.start-cat'))[1] > 0.4, 'не смотрит вниз');
      assert.ok((await evaluate(pupil)) - left > 2, 'зрачок не сдвинулся');
      await snap('.start-cat', 'gaze-right');
      await evaluate(`document.documentElement.dispatchEvent(new MouseEvent('mouseleave'))`);
      await until(`Number(document.querySelector('.start-cat').style.getPropertyValue('--gx')) === 0`);
    });

    await check('засыпает без действий, просыпается от мыши и от ввода', async () => {
      const doze = async () => {
        await evaluate(`catState.sleepAfter(150)`);
        await until(`${state} === 'sleep'`);
        await evaluate(`catState.sleepAfter(window.CatState.SLEEP_AFTER_MS)`);
      };
      await doze();
      await mouse(300, 300);
      await until(`${state} === 'idle'`, 1000);
      await doze();
      await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'a', code: 'KeyA', text: 'a' });
      await until(`${state} === 'idle'`, 1000);
    });

    for (const theme of ['dark', 'light']) {
      await check(`${theme}: состояния отличаются видом, рожки и шапка на месте`, async () => {
        await set('theme', theme);
        const faces = new Set();
        for (const mood of MOODS) {
          await force(mood);
          await sleep(700);
          faces.add(await evaluate(`getComputedStyle(document.querySelector('.start-cat .lc-face')).d + [...document.querySelectorAll('.start-cat .lc-mark')].filter((n) => getComputedStyle(n).display !== 'none').map((n) => n.classList[1])`));
          await snap('.start-cat', `${theme}-${mood}`);
        }
        assert.strictEqual(faces.size, MOODS.length);
        await set('winter', 'always');
        await force('idle');
        await sleep(300);
        await snap('.start-cat', `${theme}-hat`);
        await evaluate(`document.documentElement.dataset.cat = 'bad'`);
        for (const mood of MOODS) {
          await force(mood);
          await sleep(mood === 'happy' ? 260 : 500);
          await snap('.start-cat', `${theme}-bad-${mood}`);
          // Рожки ничем не перекрыты: ни шапкой, ни знаком настроения.
          const covered = await evaluate(`(() => {
            const cat = document.querySelector('.start-cat');
            const horns = cat.querySelector('.evil-horns');
            const h = horns.getBoundingClientRect();
            const shown = (n) => n.checkVisibility();
            const parts = [...cat.querySelectorAll('.cat-hat :is(path, rect, circle), .lc-mark, .lc-mark :is(path, circle)')].filter((n) => n.isPointInFill && shown(n));
            const covers = (n, x, y) => n.isPointInFill(new DOMPoint(x, y).matrixTransform(n.getScreenCTM().inverse()));
            let bad = 0;
            for (let x = h.left; x <= h.right; x++) for (let y = h.top; y <= h.bottom; y++) if (covers(horns, x, y) && parts.some((n) => covers(n, x, y))) bad++;
            return shown(horns) && h.width > 5 ? bad : 'рожек нет';
          })()`);
          assert.strictEqual(covered, 0, mood);
        }
        await set('cat', 'classic');
        await until(`!document.querySelector('.cat-live')`);
        await snap('.start-cat', `${theme}-classic-bad`);
        await evaluate(`delete document.documentElement.dataset.cat`);
        await snap('.start-cat', `${theme}-classic-hat`);
        await set('winter', 'off');
        await snap('.start-cat', `${theme}-classic`);
        await set('cat', 'live');
        await until(`document.querySelector('.cat-live')`);
        await force('idle');
      });
    }

    await check('ход агента: работа → радость → покой', async () => {
      await evaluate(`window.moods = []; catState.on((s) => window.moods.push(s)); undefined`);
      await say('привет');
      await until(`${state} === 'happy'`);
      await snap('.companion', 'companion-happy');
      await until(`${state} === 'idle'`);
      assert.deepStrictEqual(await evaluate(`window.moods`), ['idle', 'work', 'happy', 'idle']);
    });

    await check('вопрос агента: ждёт решения; клик по коту открывает память', async () => {
      await say('запиши файл');
      await until(`${state} === 'wait'`);
      await sleep(400);
      await snap('.companion', 'companion-wait');
      const b = await box('.companion');
      for (const type of ['mousePressed', 'mouseReleased']) await page.send('Input.dispatchMouseEvent', { type, x: b.x + b.width / 2, y: b.y + b.height * 0.6, button: 'left', clickCount: 1 });
      await until(`document.getElementById('memory-dialog').open`);
      await evaluate(`document.getElementById('memory-dialog').close()`);
      await evaluate(`document.querySelector('#permission-area .ghost').click()`);
      await until(`${state} === 'happy'`);
    });

    await check('«Стоп» — ни радости, ни ошибки', async () => {
      await until(`${state} === 'idle'`);
      await evaluate(`window.moods.length = 0`);
      await say('долго');
      await until(`document.querySelector('.msg.assistant:last-of-type') && ${state} === 'work'`);
      await sleep(400);
      await snap('.companion', 'companion-work');
      await evaluate(`document.getElementById('stop').click()`);
      await until(`!document.body.classList.contains('busy')`);
      await sleep(300);
      assert.deepStrictEqual(await evaluate(`window.moods`), ['work', 'idle']);
    });

    await check('сбой ответа: кот огорчён', async () => {
      await say('оборви');
      await until(`${state} === 'error'`, 20000);
      await sleep(400);
      await snap('.companion', 'companion-error');
      await evaluate(`catState.finish('stopped')`);
      await until(`${state} === 'idle'`);
    });

    await check('«уменьшение движения»: ни анимаций, ни взгляда, но выражение видно', async () => {
      await mouse(900, 200);
      await sleep(200);
      assert.ok((await running('.companion-cat')) > 0);
      await media('reduce');
      await until(`Number(document.querySelector('.companion-cat').style.getPropertyValue('--gx')) === 0`);
      await mouse(100, 100);
      const place = `['.lc-body', '.lc-nod', '.lc-pupils', '.cat-tail'].map((n) => { const m = document.querySelector('.companion-cat ' + n).getScreenCTM(); return [m.a, m.b, m.e, m.f].map((v) => v.toFixed(2)).join(); }).join(' ')`;
      const first = await evaluate(place);
      for (const mood of MOODS) {
        await force(mood);
        assert.strictEqual(await running('.companion-cat'), 0, mood);
        assert.strictEqual(await evaluate(place), first, `кот сдвинулся: ${mood}`);
      }
      assert.deepStrictEqual(await gaze('.companion-cat'), [0, 0]);
      assert.strictEqual(await evaluate(`getComputedStyle(document.querySelector('.companion-cat .lc-zzz')).display`), 'inline');
      await force('idle');
      await media('no-preference');
    });

    await check('свёрнутое окно: живой кот замирает, развёрнутое — оживает', async () => {
      assert.ok((await running('.companion-cat')) > 0);
      await inMain(`electron.BrowserWindow.getAllWindows()[0].minimize();`);
      try {
        await until(`document.documentElement.hasAttribute('data-hidden')`);
        assert.strictEqual(await running('.companion-cat'), 0);
      } finally {
        await inMain(`electron.BrowserWindow.getAllWindows()[0].restore();`);
      }
      await until(`!document.hidden`);
      assert.ok((await running('.companion-cat')) > 0);
    });

    if (process.env.D3M3NK0_TEST_CPU) {
      // Замер, а не проверка: время главного потока страницы, фон выключен; по кругу, чтобы сгладить шум.
      await page.send('Performance.enable');
      await set('bg', 'off');
      const busy = async () => Object.fromEntries((await page.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value])).TaskDuration;
      const sum = {};
      for (let round = 0; round < 5; round++) {
        for (const [cat, mood] of [['classic', 'idle'], ['live', 'idle'], ['live', 'sleep']]) {
          await set('cat', cat);
          await force(mood);
          await sleep(500);
          const a = await busy();
          await sleep(2500);
          if (round) (sum[`${cat}, ${mood}`] ??= []).push((((await busy()) - a) / 0.025).toFixed(1)); // первый круг — прогрев
        }
      }
      for (const [name, list] of Object.entries(sum)) console.log(`     ${name}: занято ${list.join(' / ')} % ядра`);
    }
  });
}

if (process.env.D3M3NK0_NO_GUI) {
  console.log('Пропущено: D3M3NK0_NO_GUI');
} else {
  main().then(
    (ok) => process.exit(ok ? 0 : 1),
    (e) => {
      console.log(`FAIL ${e.message}`);
      process.exit(1);
    },
  );
}
