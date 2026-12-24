'use strict';

/**
 * Раздел «Дела» и напоминания в настоящем окне: добавить, изменить, отметить, отложить и
 * удалить руками, уведомление в срок и клик по нему, правка дел агентом и другим процессом.
 * Нужен рабочий стол, D3M3NK0_NO_GUI=1 — пропустить. D3M3NK0_TEST_SHOTS — папка для снимков.
 *
 *   node test/window-tasks.js
 */

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const { withWindow, sleep } = require('./helpers/window');
const { startFakeLlm } = require('./helpers/fake-llm');

const SHOTS = process.env.D3M3NK0_TEST_SHOTS;
const CORE = path.join(__dirname, '..', 'src', 'core', 'tasks.js');

async function main() {
  const fake = await startFakeLlm();
  return withWindow({ title: 'дела', config: { baseUrl: fake.url('stream') }, timeoutMs: 150000 }, async ({ evaluate, inMain, until, check, shot, home, page }) => {
    const file = path.join(home, 'tasks.json');
    const saved = () => JSON.parse(fs.readFileSync(file, 'utf8')).items;
    const group = (key) => evaluate(`[...document.querySelectorAll('[data-group="${key}"] .task-body .task-text')].map((n) => n.textContent)`);
    const act = (text, name) => evaluate(`[...document.querySelectorAll('.task')].find((r) => r.querySelector('.task-body .task-text')?.textContent === ${JSON.stringify(text)}).querySelector('[data-act="${name}"]').click()`);
    const fill = (form, values) => evaluate(`(() => {
      const f = document.querySelector('${form}');
      for (const [k, v] of Object.entries(${JSON.stringify(values)})) { f.elements[k].value = v; f.elements[k].dispatchEvent(new Event('change')); }
      f.requestSubmit();
    })()`);
    /** То же, что сделал бы CLI или вторая копия: другой процесс с той же папкой настроек. */
    const other = (code) => {
      const r = spawnSync(process.execPath, ['-e', `const T = require(${JSON.stringify(CORE)}); ${code}`], { env: { ...process.env, D3M3NK0_HOME: home }, encoding: 'utf8' });
      assert.strictEqual(r.status, 0, r.stderr);
    };
    const snap = async (name) => {
      if (!SHOTS) return;
      await sleep(400);
      await shot(path.join(SHOTS, `tasks-${name}.png`));
    };
    const notified = () => inMain(`return globalThis.notified.map((n) => [n.title, n.body])`);
    const nav = `document.querySelector('#nav [data-page=tasks]')`;

    await check('по умолчанию выключено: раздел говорит об этом, срок прошёл — уведомления нет; включается в настройках', async () => {
      await evaluate(`showPage('tasks')`);
      await until(`document.querySelector('.task-off button')`);
      assert.match(await evaluate(`document.getElementById('page-sub').textContent`), /выключены/);
      await snap('off');
      const { task } = await evaluate(`window.d3.taskChange('add', null, { text: 'молча', in_minutes: 0.01 })`);
      await sleep(1500);
      assert.deepStrictEqual(await notified(), []);
      await evaluate(`document.querySelector('.task-off button').click()`);
      await until(`document.getElementById('settings').open && document.getElementById('s-reminders').checkVisibility()`);
      assert.strictEqual(await evaluate(`document.getElementById('s-reminders').checked`), false);
      await evaluate(`document.getElementById('s-reminders').click(); document.getElementById('save-settings').click()`);
      await until(`!document.getElementById('settings').open && !document.querySelector('.task-off')`);
      assert.deepStrictEqual((await notified()).map((n) => n[1]), ['молча']);
      await evaluate(`window.d3.taskChange('delete', ${task.id}).then(() => showPage('chats'))`);
      fs.rmSync(file);
    });

    await check('раздел: пустой, честно говорит, когда приходят напоминания; Ctrl+4', async () => {
      await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { code: 'Digit4', key: '4', ctrlKey: true, bubbles: true }))`);
      await until(`currentPage === 'tasks' && document.querySelector('.page-empty')`);
      assert.match(await evaluate(`document.getElementById('page-sub').textContent`), /пока d3m3nk0 запущен/);
      assert.ok(!fs.existsSync(file));
      await snap('empty');
    });

    await check('руками: добавить без срока, со сроком и с повтором; ошибка видна, набранное цело', async () => {
      await fill('.task-add form', { text: 'купить кабель' });
      await until(`document.querySelectorAll('.task').length === 1`);
      assert.strictEqual(await evaluate(`document.activeElement.name + document.activeElement.value`), 'text');
      const year = new Date().getFullYear() + 1;
      await fill('.task-add form', { text: 'отчёт', date: `${year}-03-01` });
      await until(`document.querySelectorAll('.task').length === 2`);
      assert.match(await evaluate(`document.querySelector('[data-group=later] .task-when').textContent`), new RegExp(`1 марта ${year}.*09:00`));
      await fill('.task-add form', { text: 'лекция', date: `${year}-03-02`, time: '08:00', repeat: 'week' });
      await until(`document.querySelectorAll('.task').length === 3`);
      await fill('.task-add form', { text: 'прошлое', date: '2020-01-01', time: '08:00' });
      await until(`!document.getElementById('page-error').hidden`);
      assert.match(await evaluate(`document.getElementById('page-error').textContent`), /уже прошло/);
      assert.strictEqual(await evaluate(`document.querySelector('.task-add form').elements.text.value`), 'прошлое');
      await evaluate(`document.querySelector('.task-add form').reset()`);
      assert.deepStrictEqual([await group('none'), await group('later')], [['купить кабель'], ['отчёт', 'лекция']]);
    });

    await check('руками: изменить текст, не задев срок; Esc отменяет правку; сделано и обратно', async () => {
      const due = saved().find((x) => x.text === 'отчёт').at;
      await act('отчёт', 'edit');
      await fill('.task .task-form', { text: 'отчёт по сопромату' });
      await until(`!document.querySelector('.task .task-form')`);
      assert.strictEqual(saved().find((x) => x.text === 'отчёт по сопромату').at, due);
      await act('лекция', 'edit');
      await evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
      assert.deepStrictEqual(await evaluate(`[currentPage, !!document.querySelector('.task .task-form')]`), ['tasks', false]);
      await act('купить кабель', 'done');
      await until(`document.querySelector('[data-group=done] .task')`);
      await act('купить кабель', 'done');
      await until(`!document.querySelector('[data-group=done]')`);
      assert.deepStrictEqual(await group('none'), ['купить кабель']);
    });

    await check('в срок: уведомление при окне в фокусе, со звуком remind; повторно не приходит; число у «Дел»', async () => {
      await evaluate(`window.d3.onSound((s) => (window.heard = [...(window.heard || []), s.kind]))`);
      await evaluate(`document.querySelector('#nav [data-page=chats]').click()`);
      await inMain(`electron.BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('index.html')).isFocused = () => true; globalThis.notified.length = 0;`);
      assert.strictEqual((await evaluate(`window.d3.taskChange('add', null, { text: 'выключить чайник', in_minutes: 0.02 })`)).ok, true);
      await until(`!document.getElementById('nav-overdue').hidden`, 6000);
      assert.deepStrictEqual(await notified(), [['d3m3nk0: напоминание', 'выключить чайник']]);
      await evaluate(`window.d3.taskChange('add', null, { text: 'просто дело' })`); // проверка сроков проходит ещё раз
      assert.strictEqual((await notified()).length, 1);
      assert.deepStrictEqual(await evaluate(`window.heard`), ['remind']);
      assert.strictEqual(await evaluate(`${nav}.querySelector('.nav-overdue').textContent`), '1');
    });

    await check('клик по уведомлению: открывает дело с кнопками; отложить — уходит из просроченных', async () => {
      await inMain(`globalThis.notified[0].emit('click');`);
      await until(`currentPage === 'tasks' && document.querySelector('.task-hot')`);
      assert.deepStrictEqual(await group('overdue'), ['выключить чайник']);
      assert.strictEqual(await evaluate(`document.activeElement.closest('.task-hot') !== null`), true);
      assert.deepStrictEqual(await evaluate(`[...document.querySelectorAll('.task-hot .task-snooze button')].map((b) => b.textContent)`), ['10 минут', 'Час', 'Завтра утром']);
      await evaluate(`window.Look.set('theme', 'dark') && undefined`);
      await snap('dark');
      await evaluate(`window.Look.set('theme', 'light') && undefined`);
      await snap('light');
      await act('выключить чайник', '1h');
      await until(`!document.querySelector('[data-group=overdue]')`);
      const x = saved().find((t) => t.text === 'выключить чайник');
      assert.ok(Math.abs(Date.parse(x.snooze) - Date.now() - 3600000) < 60000);
      assert.strictEqual(await evaluate(`document.getElementById('nav-overdue').hidden`), true);
    });

    await check('пропущенные: пачка просроченных из другого процесса — одно уведомление, список обновился сам', async () => {
      await inMain(`globalThis.notified.length = 0;`);
      other(`for (const text of ['раз', 'два', 'три', 'четыре']) T.addTask({ text, in_minutes: 1 }, { now: Date.now() - 3600000 });`);
      await until(`document.querySelectorAll('[data-group=overdue] .task').length === 4`, 20000);
      const list = await notified();
      assert.strictEqual(list.length, 1);
      assert.strictEqual(list[0][0], 'd3m3nk0: пропущенные напоминания, 4');
      await snap('many');
    });

    await check('агент добавляет дело инструментом — раздел показывает сразу; открытая правка не сбивается', async () => {
      await act('раз', 'edit');
      await evaluate(`document.querySelector('.task .task-form').elements.text.value = 'набираю'`);
      await evaluate(`(() => { document.getElementById('input').value = 'вызови {"name":"todo","input":{"action":"add","text":"от агента"}}'; document.getElementById('send').click(); })()`);
      await until(`document.body.classList.contains('busy') === false && window.d3.tasks().then((v) => v.none.some((x) => x.text === 'от агента'))`);
      await sleep(300);
      assert.strictEqual(await evaluate(`document.querySelector('.task .task-form').elements.text.value`), 'набираю');
      await evaluate(`document.querySelector('.task .task-form .ghost').click()`);
      await evaluate(`refreshTasks()`);
      assert.ok((await group('none')).includes('от агента'));
      assert.strictEqual(await evaluate(`document.querySelectorAll('.perm').length`), 0);
    });

    await check('удаление — вторым щелчком', async () => {
      const count = saved().length;
      await act('два', 'delete');
      await sleep(200);
      assert.strictEqual(saved().length, count);
      await act('два', 'delete');
      await until(`![...document.querySelectorAll('.task-text')].some((n) => n.textContent === 'два')`);
      assert.strictEqual(saved().length, count - 1);
    });

    await check('узкое окно: ничего не вылезает; английский и французский', async () => {
      await page.send('Emulation.setDeviceMetricsOverride', { width: 900, height: 640, deviceScaleFactor: 1, mobile: false });
      for (const lang of ['en', 'fr']) {
        await evaluate(`window.d3.setConfig({ language: '${lang}' }).then(() => refreshConfig())`);
        await until(`document.querySelector('.task-host')?.dataset.lang === '${lang}'`);
        assert.ok(!/[а-яё]/i.test(await evaluate(`[...document.querySelectorAll('#page h1, #page-sub, #page h2, #page button, #page option, .task-when')].map((n) => n.textContent + n.title).join(' ')`)), lang);
        assert.deepStrictEqual(await evaluate(`[...document.querySelectorAll('#page .task, #page .task-form > *, #page .task-tools')].filter((n) => n.getBoundingClientRect().right > innerWidth || n.scrollWidth > n.clientWidth + 1).map((n) => n.className)`), [], lang);
        await snap(`narrow-${lang}`);
      }
      await page.send('Emulation.clearDeviceMetricsOverride');
    });
  });
}

if (process.env.D3M3NK0_NO_GUI) {
  console.log('дела: пропущено (D3M3NK0_NO_GUI)');
} else {
  main().then((ok) => process.exit(ok ? 0 : 1), (e) => {
    console.error(e);
    process.exit(1);
  });
}
