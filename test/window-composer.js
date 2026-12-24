'use strict';

/**
 * Поле ввода в настоящем окне: просвечивает, в пустом виде — одна строка, растёт
 * вместе с текстом и не прячет конец разговора.
 * Нужен рабочий стол, D3M3NK0_NO_GUI=1 — пропустить. D3M3NK0_TEST_SHOTS — папка для снимков.
 *
 *   node test/window-composer.js
 */

const path = require('node:path');
const assert = require('node:assert');
const { withWindow, sleep } = require('./helpers/window');
const { startFakeLlm } = require('./helpers/fake-llm');

const SHOTS = process.env.D3M3NK0_TEST_SHOTS;
// Пёстрая картинка вместо рабочего стола: на снимке видно, читается ли текст на стекле.
const WALL = 'linear-gradient(120deg, #155a8a, #c0702a 35%, #7a2b55 60%, #e0a040 80%, #1c4c7c)';

async function main() {
  const fake = await startFakeLlm({ chunkDelayMs: 5 });
  return withWindow({ title: 'поле ввода', config: { baseUrl: fake.url('stream') } }, async ({ evaluate, until, check, shot }) => {
    const snap = (name) => (SHOTS ? shot(path.join(SHOTS, `composer-${name}.png`)) : null);
    const set = (key, value) => evaluate(`window.Look.set('${key}', '${value}') && undefined`);
    const type = (text) => evaluate(`(() => { const n = document.getElementById('input'); n.value = ${JSON.stringify(text)}; n.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    const height = () => evaluate(`document.getElementById('input').getBoundingClientRect().height`);
    /** Доля непрозрачности стекла: последнее число в color(srgb r g b / a). */
    const alpha = async () => {
      const color = await evaluate(`getComputedStyle(document.querySelector('.composer'), '::before').backgroundColor`);
      return Number(/\/\s*([\d.]+)\)$/.exec(color)?.[1] ?? 1);
    };
    await set('winter', 'always');

    await check('плашка просвечивает, а меню контекста внутри неё сохраняет своё размытие', async () => {
      assert.ok((await alpha()) < 0.7);
      assert.strictEqual(await evaluate(`getComputedStyle(document.querySelector('.composer')).backdropFilter`), 'none');
      assert.match(await evaluate(`getComputedStyle(document.querySelector('.composer'), '::before').backdropFilter`), /blur/);
    });

    await check('чем прозрачнее окно, тем прозрачнее поле', async () => {
      const seen = [];
      for (const mode of ['light', 'strong', 'max']) {
        await evaluate(`document.documentElement.dataset.glass = '${mode}'`);
        seen.push(await alpha());
      }
      await evaluate(`delete document.documentElement.dataset.glass`);
      assert.ok(seen[0] > seen[1] && (process.platform === 'linux' || seen[1] > seen[2]), seen.join());
    });

    await check('пустое поле — одна строка; растёт с текстом до предела и сжимается обратно', async () => {
      const empty = await height();
      assert.ok(empty <= 46, `высота пустого поля ${empty}`);
      await type('раз\nдва\nтри\nчетыре');
      const four = await height();
      assert.ok(four > empty + 40, `${empty} → ${four}`);
      await type('строка\n'.repeat(80));
      const full = await height();
      assert.ok(full > four && full <= 260, `предел: ${full}`);
      await type('');
      assert.strictEqual(await height(), empty);
    });

    for (const theme of ['dark', 'light']) {
      await set('theme', theme);
      await evaluate(`document.getElementById('input').focus()`);
      await sleep(700);
      await snap(`start-${theme}`);
      await evaluate(`document.documentElement.dataset.glass = 'max'; document.documentElement.style.background = ${JSON.stringify(WALL)}`);
      await type('Проверь длину балки и поправь формулу прогиба,\nпотом прогони тесты');
      await evaluate(`(() => { for (const f of startBg.snow.flakes()) { f.lands = true; f.v = 900; } })()`);
      await sleep(1500);
      await snap(`glass-${theme}`);
      await type('');
      await evaluate(`delete document.documentElement.dataset.glass; document.documentElement.style.background = ''`);
    }

    await check('в чате: поле растёт — конец разговора виден; листал выше — чат не прыгает', async () => {
      const fromEnd = `(() => { const t = document.getElementById('transcript'); return t.scrollHeight - t.scrollTop - t.clientHeight; })()`;
      await type('привет');
      await evaluate(`document.getElementById('send').click()`);
      await until(`document.querySelector('.msg.assistant') && !document.body.classList.contains('busy')`);
      await evaluate(`(() => { const n = document.createElement('div'); n.style.cssText = 'height:3000px;flex:none'; const t = document.getElementById('transcript'); t.prepend(n); t.scrollTop = t.scrollHeight; })()`);
      await sleep(200);
      await type('а\nб\nв\nг\nд\nе');
      await sleep(200);
      assert.ok((await evaluate(fromEnd)) < 2, 'конец разговора ушёл под поле');
      await snap('chat');
      await type('');
      await evaluate(`document.getElementById('transcript').scrollTop = 500`);
      await sleep(200);
      await type('а\nб\nв\nг');
      await sleep(200);
      assert.strictEqual(await evaluate(`document.getElementById('transcript').scrollTop`), 500);
      await type('');
    });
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
