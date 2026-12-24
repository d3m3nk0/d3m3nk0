'use strict';

/**
 * Поиск в интернете в настоящем окне: включение и сервисы в настройках, карточка с точным
 * запросом, отказ и согласие, незнакомый адрес, строка о лимите, ссылки. Интернет поддельный.
 * Нужен рабочий стол, D3M3NK0_NO_GUI=1 — пропустить. D3M3NK0_TEST_SHOTS — папка для снимков.
 *
 *   node test/window-web.js
 */

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert');
const { withWindow, sleep } = require('./helpers/window');
const { startFakeLlm } = require('./helpers/fake-llm');
const { startFakeWeb } = require('./helpers/fake-web');

const SHOTS = process.env.D3M3NK0_TEST_SHOTS;

async function main() {
  const fake = await startFakeLlm({ chunkDelayMs: 10 });
  const web = await startFakeWeb();
  web.services.exa = { status: 429, headers: { 'retry-after': '600' } };
  web.pages['meteo.example/bruxelles'] = { body: `<title>Погода</title><main><h1>Брюссель</h1><p>${'Дождь весь день. '.repeat(30)}</p></main>` };
  const ok = await withWindow({ title: 'поиск в интернете', config: { baseUrl: fake.url('stream') }, timeoutMs: 120000 }, async ({ evaluate, inMain, until, check, shot, home, page }) => {
    const saved = () => JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8'));
    const click = (sel) => evaluate(`document.querySelector(${JSON.stringify(sel)}).click()`);
    const snap = async (name) => {
      if (!SHOTS) return;
      await sleep(400);
      await shot(path.join(SHOTS, `web-${name}.png`));
    };
    const send = (name, input) => evaluate(`(() => { document.getElementById('input').value = ${JSON.stringify(`вызови ${JSON.stringify({ name, input }).replaceAll('/', '\\/')}`)}; document.getElementById('send').click(); })()`);
    const idle = () => until(`!document.body.classList.contains('busy')`);
    const card = () => until(`document.querySelector('.perm')?.innerText`);
    const cardTools = () => evaluate(`[...document.querySelectorAll('.tool')].map((n) => [n.dataset.tool, n.className])`);
    const openWork = async () => {
      await evaluate(`openSettings('work')`);
      await until(`document.getElementById('s-web').checkVisibility()`);
    };
    const boxes = () => evaluate(`[...document.querySelectorAll('#web-services input:checked')].map((b) => b.value)`);
    await inMain(web.code('process.mainModule.require'));
    await inMain(`globalThis.opened = []; electron.shell.openExternal = async (u) => { opened.push(u); };`);

    await check('по умолчанию выключен: модель зовёт инструмент — отказ, в сеть ничего не ушло', async () => {
      await send('web_search', { query: 'погода' });
      await until(`document.querySelector('.tool')`).catch(() => {});
      await idle();
      assert.strictEqual(await evaluate(`document.querySelectorAll('.perm').length`), 0);
      assert.deepStrictEqual(web.asked, []);
      assert.ok(!saved().webSearch);
    });

    await check('настройки: включается, сервисы выбираются; без единого сервиса — ошибка у поля', async () => {
      await openWork();
      assert.strictEqual(await evaluate(`document.getElementById('s-web').checked`), false);
      assert.deepStrictEqual(await boxes(), ['exa', 'keenable', 'firecrawl', 'tavily']);
      await click('#s-web');
      await evaluate(`document.getElementById('s-web').scrollIntoView({ block: 'center' })`);
      await snap('settings');
      await evaluate(`for (const b of document.querySelectorAll('#web-services input')) b.click()`);
      assert.match(await evaluate(`document.getElementById('settings-state').textContent`), /Поиск в интернете, Сервисы поиска/);
      await click('#save-settings');
      await until(`document.querySelector('.field-error.saved')?.textContent.includes('хотя бы один')`);
      await evaluate(`for (const v of ['keenable', 'exa']) document.querySelector('#web-services input[value=' + v + ']').click()`);
      await click('#save-settings');
      await until(`!document.getElementById('settings').open`);
      assert.deepStrictEqual([saved().webSearch, saved().searchServices], [true, ['exa', 'keenable']]);
      await openWork();
      assert.deepStrictEqual(await boxes(), ['exa', 'keenable']);
      await click('#settings-close');
    });

    await check('карточка: точный запрос и кому уйдёт; «Отклонить» — в сеть ничего не ушло', async () => {
      await send('web_search', { query: 'погода <b>Брюссель</b>' });
      const text = await card();
      assert.match(text, /Отправит запрос в интернет/);
      assert.match(text, /Exa → Keenable\./);
      assert.strictEqual(await evaluate(`document.querySelector('.perm pre').textContent`), 'погода <b>Брюссель</b>');
      await snap('card');
      await evaluate(`document.querySelector('.perm-actions .ghost').click()`);
      await idle();
      assert.deepStrictEqual(web.asked, []);
    });

    await check('согласие: лимит у первого — строка в чате, ответил второй; карточка инструмента с результатом', async () => {
      await send('web_search', { query: 'погода Брюссель' });
      await card();
      await evaluate(`[...document.querySelectorAll('.perm-actions button')].pop().click()`);
      await until(`document.getElementById('transcript').innerText.includes('кончился бесплатный лимит')`);
      await idle();
      assert.deepStrictEqual(web.asked.map((r) => r.host), ['mcp.exa.ai', 'api.keenable.ai']);
      assert.ok((await cardTools()).some(([name, cls]) => name === 'web_search' && /\bok\b|done/.test(cls)), JSON.stringify(await cardTools()));
      await snap('result');
    });

    await check('адрес из результатов — обычный вопрос; незнакомый — с предупреждением и без «Разрешать всегда»', async () => {
      await send('web_read', { url: 'https://meteo.example/bruxelles' });
      assert.ok(!/не было ни в результатах/.test(await card()));
      assert.match(await evaluate(`document.querySelector('.perm-actions').innerText`), /Разрешать всегда/);
      await evaluate(`[...document.querySelectorAll('.perm-actions button')].pop().click()`);
      await until(`!document.querySelector('.perm')`);
      await idle();
      assert.strictEqual(web.asked.at(-1).host, 'meteo.example');
      const count = web.asked.length;
      await send('web_read', { url: 'https://evil.example/?d=1' });
      assert.match(await card(), /не было ни в результатах/);
      assert.ok(!/Разрешать всегда/.test(await evaluate(`document.querySelector('.perm-actions').innerText`)));
      await snap('unknown');
      await evaluate(`document.querySelector('.perm-actions .ghost').click()`);
      await idle();
      assert.strictEqual(web.asked.length, count);
    });

    await check('ссылка на источник открывается обычным браузером', async () => {
      await evaluate(`(() => { const box = document.createElement('div'); box.id = 'probe'; window.Markdown.renderMarkdownInto(box, '[Погода](https://meteo.example/bruxelles)', mdHooks); document.body.append(box); document.querySelector('#probe a').click(); box.remove(); })()`);
      for (let i = 0; i < 40 && !(await inMain(`return opened.length`)); i++) await sleep(50);
      assert.deepStrictEqual(await inMain(`return opened`), ['https://meteo.example/bruxelles']);
    });

    await check('узкое окно, английский и французский: ничего не вылезает, русского нет', async () => {
      await page.send('Emulation.setDeviceMetricsOverride', { width: 900, height: 640, deviceScaleFactor: 1, mobile: false });
      for (const lang of ['en', 'fr']) {
        await evaluate(`window.d3.setConfig({ language: '${lang}' }).then(() => refreshConfig())`);
        await openWork();
        const row = `document.getElementById('web-services').closest('.look-row')`;
        await until(`!/[а-яё]/i.test(${row}.innerText + ${row}.previousElementSibling.innerText)`);
        assert.strictEqual(await evaluate(`${row}.scrollWidth <= ${row}.clientWidth + 1`), true, lang);
        await evaluate(`${row}.scrollIntoView({ block: 'center' })`);
        await snap(`settings-${lang}`);
        await click('#settings-close');
      }
      await page.send('Emulation.clearDeviceMetricsOverride');
    });
  });
  web.close();
  return ok;
}

if (process.env.D3M3NK0_NO_GUI) {
  console.log('поиск в интернете: пропущено (D3M3NK0_NO_GUI)');
} else {
  main().then((ok) => process.exit(ok ? 0 : 1), (e) => {
    console.error(e);
    process.exit(1);
  });
}
