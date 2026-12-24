'use strict';

/**
 * Зимняя тема в настоящем окне: снег вместо звёзд, сугроб на поле ввода, шапка
 * и рожки, настройка, неподвижный кадр при «уменьшении движения».
 * Нужен рабочий стол, D3M3NK0_NO_GUI=1 — пропустить. D3M3NK0_TEST_SHOTS — папка для снимков.
 *
 *   node test/window-winter.js
 */

const path = require('node:path');
const assert = require('node:assert');
const { withWindow, sleep } = require('./helpers/window');
const { startFakeLlm } = require('./helpers/fake-llm');

const SHOTS = process.env.D3M3NK0_TEST_SHOTS;

async function main() {
  const fake = await startFakeLlm({ chunkDelayMs: 5 });
  return withWindow({ title: 'зимняя тема', config: { baseUrl: fake.url('stream') } }, async ({ evaluate, until, check, shot, page }) => {
    const snap = (name) => (SHOTS ? shot(path.join(SHOTS, `winter-${name}.png`)) : null);
    const set = (key, value) => evaluate(`window.Look.set('${key}', '${value}') && undefined`);
    const hats = `[...document.querySelectorAll('.cat-hat')].filter((n) => getComputedStyle(n).display !== 'none').length`;
    const capShown = `document.getElementById('snow-cap').checkVisibility()`;
    /** Досыпать сугроб, не дожидаясь снега. */
    const heap = () => evaluate(`(() => { for (const f of startBg.snow.flakes()) { f.lands = true; f.v = 900; } })()`);
    const pixels = `document.getElementById('start-bg').toDataURL()`;

    await check('выключена: звёзды, без шапки и сугроба; «Всегда» включает сразу', async () => {
      await set('winter', 'off');
      await until(`!${capShown}`);
      assert.strictEqual(await evaluate(hats), 0);
      await evaluate(`openSettings('appearance')`);
      const labels = await evaluate(`[...document.getElementById('look-winter').options].map((o) => o.text)`);
      assert.deepStrictEqual(labels, ['Сама в праздники', 'Всегда', 'Выключена']);
      await evaluate(`(() => { const s = document.getElementById('look-winter'); s.value = 'always'; s.dispatchEvent(new Event('change')); })()`);
      await until(capShown);
      assert.strictEqual(await evaluate(hats), 2, 'шапка у стартового кота и у спутника, в логотипе — нет');
      await evaluate(`document.getElementById('look-winter').scrollIntoView({ block: 'center' })`);
      await snap('settings');
      await evaluate(`document.getElementById('settings').close()`);
    });

    await check('снег идёт, сугроб растёт сам и не выше предела', async () => {
      const first = await evaluate(pixels);
      await until(`${pixels} !== ${JSON.stringify(first)}`);
      await until(`startBg.snow.share() > 0`, 15000);
      await heap();
      await until(`startBg.snow.share() > 0.8`, 20000);
      assert.ok((await evaluate(`startBg.snow.share()`)) <= 1);
    });

    await check('сугроб не закрывает поле и кнопки', async () => {
      const top = await evaluate(`(() => {
        const box = document.querySelector('.composer').getBoundingClientRect();
        const hit = (x, y) => document.elementFromPoint(x, y)?.closest('#snow-cap') ? 'снег' : 'ок';
        const send = document.getElementById('send').getBoundingClientRect();
        return [hit(box.x + box.width / 2, box.y + 2), hit(box.x + box.width / 2, box.y - 4), document.elementFromPoint(send.x + 5, send.y + 5).id, getComputedStyle(document.getElementById('snow-cap')).zIndex];
      })()`);
      assert.deepStrictEqual(top, ['ок', 'ок', 'send', '-1']);
      // Слой сугроба не занимает места: поле стоит там же, где без него.
      const y = `document.querySelector('.composer').getBoundingClientRect().y`;
      const on = await evaluate(y);
      await set('winter', 'off');
      await until(`!${capShown}`);
      assert.strictEqual(await evaluate(y), on);
      await set('winter', 'always');
      await until(capShown);
    });

    for (const theme of ['dark', 'light']) {
      await check(`${theme}: старт и рожки «плохого кота» видны рядом с шапкой`, async () => {
        await set('theme', theme);
        await sleep(500);
        await snap(`start-${theme}`);
        await evaluate(`document.documentElement.dataset.cat = 'bad'`);
        await sleep(300);
        await snap(`start-bad-${theme}`);
        const clear = await evaluate(`(() => {
          const h = document.querySelector('.start-cat .evil-horns').getBoundingClientRect();
          const parts = [...document.querySelectorAll('.start-cat .cat-hat :is(path, rect, circle)')];
          const covers = (n, x, y) => { const p = new DOMPoint(x, y).matrixTransform(n.getScreenCTM().inverse()); return n.isPointInFill(p); };
          let bad = 0;
          const horns = document.querySelector('.start-cat .evil-horns');
          for (let x = h.left; x <= h.right; x++) for (let y = h.top; y <= h.bottom; y++) if (covers(horns, x, y) && parts.some((n) => covers(n, x, y))) bad++;
          return { bad, seen: h.width > 0 };
        })()`);
        assert.deepStrictEqual(clear, { bad: 0, seen: true });
        await evaluate(`delete document.documentElement.dataset.cat`);
      });
    }

    await check('в чате: снег и сугроб остаются, «Только на старте» и «Выключен» их убирают', async () => {
      await evaluate(`document.getElementById('input').value = 'привет'; document.getElementById('send').click()`);
      await until(`document.querySelector('.msg.assistant') && !document.body.classList.contains('busy')`);
      assert.strictEqual(await evaluate(capShown), true);
      await sleep(900);
      for (const theme of ['light', 'dark']) {
        await set('theme', theme);
        await sleep(500);
        await snap(`chat-${theme}`);
        await evaluate(`document.documentElement.dataset.cat = 'bad'`);
        await sleep(200);
        await snap(`chat-bad-${theme}`);
        await evaluate(`delete document.documentElement.dataset.cat`);
      }
      for (const [bg, shown] of [['start', false], ['chats', true], ['off', false]]) {
        await set('bg', bg);
        await until(`${capShown} === ${shown}`);
      }
      const still = await evaluate(pixels);
      await sleep(300);
      assert.strictEqual(await evaluate(pixels), still, 'фон выключен, а холст рисуется');
      await set('bg', 'chats');
    });

    await check('«уменьшение движения»: неподвижный кадр со снегом и сугробом', async () => {
      await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
      await sleep(300);
      const a = await evaluate(pixels);
      await sleep(400);
      assert.strictEqual(await evaluate(pixels), a, 'кадр меняется');
      assert.ok((await evaluate(`startBg.snow.share()`)) >= 0.69);
      await set('theme', 'light');
      await until(`${pixels} !== ${JSON.stringify(a)}`);
      await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
    });

    if (process.env.D3M3NK0_TEST_CPU) {
      // Замер, а не проверка: сколько времени страницы уходит на фон за 5 секунд.
      await page.send('Performance.enable');
      const busy = async () => Object.fromEntries((await page.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));
      for (const [winter, bg] of [['always', 'chats'], ['off', 'chats'], ['off', 'off']]) {
        await set('winter', winter);
        await set('bg', bg);
        await sleep(1000);
        const a = await busy();
        await sleep(5000);
        const b = await busy();
        console.log(`     зима ${winter}, фон ${bg}: занято ${((b.TaskDuration - a.TaskDuration) * 20).toFixed(1)}% ядра, скрипты ${((b.ScriptDuration - a.ScriptDuration) * 20).toFixed(1)}%`);
      }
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
