'use strict';

/**
 * Удобство окна в настоящем Electron: фото профиля, режим доступа в шапке,
 * сворачивание работы агента, очередь сообщений, контекст, поиск, память.
 * Как в window-attachments.js: нужен рабочий стол, D3M3NK0_NO_GUI=1 — пропустить.
 */

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert');
const { withWindow, pngBytes } = require('./helpers/window');
const { startFakeLlm } = require('./helpers/fake-llm');

const SHOTS = process.env.D3M3NK0_TEST_SHOTS; // папка для снимков, если нужно посмотреть глазами
const say = (text) => `document.getElementById('input').value = ${JSON.stringify(text)}; document.getElementById('send').click();`;
const IDLE = `!document.body.classList.contains('busy')`;

async function main() {
  const fake = await startFakeLlm({ chunkDelayMs: 20, slowDelayMs: 60 });
  const opts = {
    title: 'удобство окна',
    config: { baseUrl: fake.url('stream') },
    prepare: ({ tmp }) => fs.writeFileSync(path.join(tmp, 'me.png'), pngBytes(90, 60, [40, 120, 200])),
  };
  return withWindow(opts, async ({ evaluate, inMain, until, check, shot, tmp, home, work }) => {
    const snap = (name) => (SHOTS ? shot(path.join(SHOTS, `${name}.png`)) : null);

    await check('фото профиля: выбрать в настройках, видно внизу слева, убрать — снова буква', async () => {
      await inMain(`electron.dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [${JSON.stringify(path.join(tmp, 'me.png'))}] });`);
      await evaluate(`openSettings('profile')`);
      await evaluate(`document.getElementById('avatar-pick').click()`);
      await until(`document.querySelector('#pf-avatar img')?.naturalWidth === 256 && !!document.querySelector('#s-avatar img')`);
      assert.ok(fs.existsSync(path.join(home, 'avatar.png')));
      await snap('avatar');
      await evaluate(`document.getElementById('avatar-clear').click()`);
      await until(`!document.querySelector('#pf-avatar img') && document.getElementById('pf-avatar').textContent.length === 1`);
      assert.ok(!fs.existsSync(path.join(home, 'avatar.png')), 'файл фото остался');
      await evaluate(`document.getElementById('settings').close()`);
    });

    await check('режим доступа: в шапке, меняется без настроек, yolo красный, сохраняется', async () => {
      assert.strictEqual(await evaluate(`document.getElementById('mode-badge').textContent`), 'ask');
      const before = await evaluate(`getComputedStyle(document.getElementById('mode-badge')).color`);
      await evaluate(`document.getElementById('mode-badge').click()`);
      assert.deepStrictEqual(await evaluate(`[...document.querySelectorAll('#mode-menu .mode-item')].map((b) => b.dataset.mode)`), ['ask', 'allow-edits', 'yolo']);
      await snap('mode');
      await evaluate(`document.querySelector('#mode-menu [data-mode=yolo]').click()`);
      await until(`document.getElementById('mode-badge').textContent === 'yolo' && document.getElementById('mode-menu').hidden`);
      await until(`getComputedStyle(document.getElementById('mode-badge')).color !== ${JSON.stringify(before)}`, 2000); // цвет меняется плавно
      assert.strictEqual(JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8')).permissionMode, 'yolo');
      assert.strictEqual((await evaluate(`window.d3.setMode('root')`)).ok, false);
      await evaluate(`window.d3.setMode('ask').then(refreshConfig)`);
    });

    await check('работа агента складывается после ответа, раскрывается кликом; в истории — тоже', async () => {
      fs.writeFileSync(path.join(work, 'a.txt'), 'раз');
      await evaluate(say('вызови {"name":"edit_file","input":{"path":"a.txt","old_string":"раз","new_string":"два"}}'));
      await until(`document.querySelector('.perm')`);
      await evaluate(`[...document.querySelectorAll('.perm button')].pop().click()`);
      const look = `(() => {
        const d = document.querySelector('#transcript > details.work');
        return d && { label: d.firstChild.textContent, open: d.open, tools: d.querySelectorAll('.tool').length, loose: document.querySelectorAll('#transcript > .tool').length, answer: document.querySelector('#transcript > .msg.assistant')?.textContent };
      })()`;
      const live = await until(look);
      assert.match(live.label, /^Работал \d+ с · действий: 1 · изменено файлов: 1$/);
      assert.deepStrictEqual([live.open, live.tools, live.loose], [false, 1, 0]);
      assert.ok(live.answer, 'итоговый ответ спрятан');
      await evaluate(`document.querySelector('details.work > summary').click()`);
      assert.ok(await evaluate(`document.querySelector('details.work .diff').getBoundingClientRect().height > 0`), 'diff не виден после раскрытия');
      await snap('fold');
      await evaluate(`window.d3.history().then(renderHistory)`);
      assert.strictEqual((await evaluate(look)).label, 'Ход работы · действий: 1 · изменено файлов: 1');
    });

    await check('очередь: пишется во время ответа, уходит сама, «Стоп» ставит на паузу, правка возвращает текст', async () => {
      const mine = `[...document.querySelectorAll('.msg.user .msg-text')].map((n) => n.textContent)`;
      const rows = `[...document.querySelectorAll('.queue-text')].map((n) => n.textContent)`;
      await evaluate(say('ответь раз'));
      await evaluate(say('ответь два')); // агент ещё занят первым
      assert.deepStrictEqual(await evaluate(rows), ['ответь два']);
      await until(`(${mine}).at(-1) === 'ответь два' && ${IDLE} && document.getElementById('queue').hidden`);

      await evaluate(say('расскажи долго'));
      // По данным, а не по отрисовке: перекрытое окно Chromium не рисует кадры.
      await until(`currentAssistant && rawText.get(currentAssistant).includes('слово')`);
      await evaluate(say('первое'));
      await evaluate(say('второе'));
      await snap('queue');
      await evaluate(`document.getElementById('stop').click()`);
      await until(IDLE);
      assert.deepStrictEqual(await evaluate(rows), ['первое', 'второе'], 'после «Стопа» очередь ушла или пропала');
      await evaluate(`document.getElementById('input').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }))`);
      assert.strictEqual(await evaluate(`document.getElementById('input').value`), 'второе');
      await evaluate(`document.getElementById('input').value = ''; document.querySelector('.queue-head button').click()`);
      await until(`(${mine}).at(-1) === 'первое' && ${IDLE}`);
      assert.ok(!(await evaluate(mine)).includes('второе'));
    });

    await check('файл правил с ошибкой: сообщение показано, окно не остаётся занятым', async () => {
      const file = path.join(work, 'agent.permissions.json');
      fs.writeFileSync(file, '{');
      try {
        await evaluate(say('привет'));
        await until(`document.querySelector('.msg.error') && ${IDLE}`);
      } finally {
        fs.rmSync(file);
      }
    });

    await check('контекст: клик по полоске показывает состав, сумма сходится, правила видны по именам', async () => {
      fs.writeFileSync(path.join(work, 'AGENTS.md'), 'Отступ — два пробела.');
      await evaluate(`document.getElementById('ctx-status').click()`);
      await until(`!document.getElementById('ctx-menu').hidden`);
      const parts = await evaluate(`[...document.querySelectorAll('.ctx-row')].map((r) => r.dataset.part)`);
      assert.deepStrictEqual(parts, ['system', 'rules', 'memory', 'skills', 'tools', 'history', 'reserve', 'free']);
      assert.match(await evaluate(`document.querySelector('[data-part=rules]').textContent`), /AGENTS\.md/);
      await snap('context');
      await evaluate(`document.body.click()`);
      assert.ok(await evaluate(`document.getElementById('ctx-menu').hidden`));
      fs.rmSync(path.join(work, 'AGENTS.md'));
      const u = await evaluate(`window.d3.usage()`);
      assert.strictEqual(u.contextParts.reduce((n, p) => n + p.tokens, 0), u.contextTokens);
    });

    await check('поиск: Ctrl+F находит через границы разметки и раскрывает сложенное, поиск по чатам открывает нужный', async () => {
      const key = (shift) => `document.dispatchEvent(new KeyboardEvent('keydown', { ctrlKey: true, shiftKey: ${shift}, code: 'KeyF', key: 'а', bubbles: true, cancelable: true }))`;
      const type = (id, text) => `(() => { const i = document.getElementById('${id}'); i.value = ${JSON.stringify(text)}; i.dispatchEvent(new Event('input')); })()`;
      await evaluate(key(false));
      assert.strictEqual(await evaluate(`document.activeElement.id`), 'find-input');
      await evaluate(type('find-input', 'ВТОРОЙ кусок'));
      const count = await evaluate(`document.getElementById('find-count').textContent`);
      assert.match(count, /^(\d+) \/ \1$/);
      assert.ok(await evaluate(`CSS.highlights.get('find').size > 1`));
      await evaluate(type('find-input', 'заменено 1 вхождений')); // вывод инструмента в сложенной работе
      assert.ok(await evaluate(`document.querySelector('details.work').open && document.querySelector('details.work .tool').classList.contains('open')`));
      await evaluate(`void addAssistant('сила **реакции** \`опоры\` A')`);
      await evaluate(type('find-input', 'сила реакции опоры'));
      assert.strictEqual(await evaluate(`document.getElementById('find-count').textContent`), '1 / 1');
      assert.strictEqual(await evaluate(`findRanges[0].toString()`), 'сила реакции опоры');
      await evaluate(type('find-input', 'нет такого'));
      assert.strictEqual(await evaluate(`document.getElementById('find-count').textContent`), '0 / 0');
      await evaluate(`document.getElementById('find-close').click()`);
      assert.ok(await evaluate(`document.getElementById('find-bar').hidden && !CSS.highlights.has('find')`));

      await evaluate(`newChatIn(null)`);
      await until(`!!document.querySelector('.start-chip')`);
      await evaluate(key(true));
      assert.strictEqual(await evaluate(`document.activeElement.id`), 'chat-search');
      await evaluate(type('chat-search', 'ответь ДВА'));
      await until(`document.querySelectorAll('.chat-hit').length === 1 && document.querySelector('.chat-hit mark').textContent === 'ответь два'`);
      await evaluate(`document.querySelector('.chat-hit').click()`);
      await until(`document.getElementById('find-count').textContent === '1 / 1'`);
      await snap('search');
      await evaluate(`closeFind(); document.getElementById('chat-search').value = ''; runChatSearch()`);
      assert.ok(await evaluate(`!document.getElementById('sessions').hidden`));
    });

    await check('память: карточка показывает текст, запись видна в настройках и правится; скилл виден в списке', async () => {
      await evaluate(say('вызови {"name":"memory","input":{"action":"add","target":"user","text":"Любит короткие ответы"}}'));
      await until(`document.querySelector('.perm pre')?.textContent === 'USER.md\\n+ Любит короткие ответы'`);
      await evaluate(`[...document.querySelectorAll('.perm button')].pop().click()`);
      await until(IDLE);
      fs.mkdirSync(path.join(home, 'skills', 'make-pdf'), { recursive: true });
      fs.writeFileSync(path.join(home, 'skills', 'make-pdf', 'SKILL.md'), '---\nname: make-pdf\ndescription: Собрать PDF из отчёта\n---\n\n1. шаг');
      await evaluate(`openSettings('learn')`);
      await until(`document.getElementById('learn-user').value === 'Любит короткие ответы' && document.querySelectorAll('#skill-list .plugin').length === 1`);
      await snap('memory');
      await evaluate(`document.getElementById('learn-notes').value = 'Node 22'; document.getElementById('learn-save').click()`);
      await until(`document.getElementById('learn-state').classList.contains('ok')`);
      assert.strictEqual(fs.readFileSync(path.join(home, 'memory', 'MEMORY.md'), 'utf8'), 'Node 22\n');
      await evaluate(`document.getElementById('learn-notes').value = 'x'.repeat(9000); document.getElementById('learn-save').click()`);
      await until(`document.getElementById('learn-state').classList.contains('err')`);
      assert.strictEqual(fs.readFileSync(path.join(home, 'memory', 'MEMORY.md'), 'utf8'), 'Node 22\n', 'неудачная запись испортила файл');
      // Общая кнопка «Сохранить» тоже записывает правку памяти и закрывает окно.
      await evaluate(`document.getElementById('learn-notes').value = 'Node 22, окно'; document.getElementById('save-settings').click()`);
      await until(`!document.getElementById('settings').open`);
      assert.strictEqual(fs.readFileSync(path.join(home, 'memory', 'MEMORY.md'), 'utf8'), 'Node 22, окно\n');
      await evaluate(`openSettings('learn')`);
      await until(`document.querySelectorAll('#skill-list .plugin').length === 1`);
      await evaluate(`document.querySelector('#skill-list button').click()`);
      await until(`document.querySelector('#info-body pre')?.textContent === '1. шаг'`);
      await evaluate(`document.getElementById('info-dialog').close(); document.getElementById('learn-on').click()`);
      await until(`window.d3.usage().then((u) => !u.contextParts.some((p) => p.key === 'memory'))`);
      await evaluate(`document.getElementById('settings').close()`);
    });

    await check('плашка поиска — у правого края, а не на всю ширину', async () => {
      await evaluate(`openFind('')`);
      assert.ok(await evaluate(`document.getElementById('find-bar').getBoundingClientRect().width < 420`));
      await evaluate(`closeFind()`);
    });

    await check('прозрачность окна: сквозит фон, но не диалог; чужое значение отклонено; выключается', async () => {
      const bg = (sel) => evaluate(`getComputedStyle(document.querySelector('${sel}')).backgroundColor`);
      const solid = await bg('main');
      const { glassSupported } = require('../src/main/glass');
      await evaluate(`openSettings('appearance')`);
      await evaluate(`(() => { const s = document.getElementById('look-glass'); s.value = 'strong'; s.onchange(); })()`);
      if (glassSupported()) {
        await until(`document.documentElement.dataset.glass === 'strong'`);
        assert.match(await bg('main'), /\/ 0\.64\)/);
        assert.match(await bg('#sidebar'), /\/ 0\.64\)/);
        assert.doesNotMatch(await bg('#settings'), /\/ 0|rgba/);
      } else {
        await evaluate(`window.d3.setGlass('strong')`);
        assert.ok(!(await evaluate(`document.documentElement.dataset.glass`)));
      }
      assert.strictEqual((await evaluate(`window.d3.setGlass('mica')`)).ok, false);
      await snap('glass');
      await evaluate(`window.Look.set('glass', 'off'); document.getElementById('settings').close()`);
      await until(`!document.documentElement.dataset.glass`);
      assert.strictEqual(await bg('main'), solid);
    });

    await check('без рамок: нет линий у шапки и поля ввода, ввод и кнопки — одна плашка', async () => {
      const css = (sel, prop) => evaluate(`getComputedStyle(document.querySelector('${sel}')).${prop}`);
      assert.strictEqual(await css('header', 'borderBottomWidth'), '0px');
      assert.strictEqual(await css('main > footer', 'borderTopWidth'), '0px');
      assert.strictEqual(await css('#input', 'borderTopWidth'), '0px');
      assert.ok(await evaluate(`['input', 'send', 'mic', 'ctx-status'].every((id) => document.getElementById(id).closest('.composer'))`));
      assert.ok(await evaluate(`document.querySelector('.composer').getBoundingClientRect().width <= 820`), 'плашка шире колонки чата');
    });

    await check('без рамок: за шапку и логотип окно тащится, кнопки и полоса панели — нет', async () => {
      const region = (sel) => evaluate(`[...document.querySelectorAll('${sel}')].map((n) => getComputedStyle(n).webkitAppRegion)`);
      assert.deepStrictEqual(await region('header, .brand'), ['drag', 'drag']);
      const live = await region('header button, header select, #mode-menu, #sidebar-resizer, #find-bar, dialog');
      assert.ok(live.length >= 9 && live.every((r) => r === 'no-drag'), live.join());
      assert.strictEqual(await evaluate(`getComputedStyle(document.getElementById('settings'), '::before').webkitAppRegion`), 'drag', 'при открытых настройках окно не сдвинуть');
      assert.ok(await evaluate(`document.getElementById('sidebar-resizer').getBoundingClientRect().right <= document.querySelector('header').getBoundingClientRect().left`), 'шапка накрывает полосу');
    });

    await check('без рамок: на 900×600 шапка, диалог и ввод не заходят под системные кнопки', async () => {
      const win = `const win = electron.BrowserWindow.getAllWindows()[0];`;
      const before = await inMain(`${win} const b = win.getBounds(); win.setSize(500, 300); return b;`);
      const size = await inMain(`${win} return { outer: win.getBounds(), inner: win.getContentBounds() };`);
      if (process.platform === 'win32') {
        assert.deepStrictEqual([size.outer.width, size.outer.height], [900, 600]);
        assert.strictEqual(size.inner.height, size.outer.height, 'системная полоса заголовка осталась');
        await until(`innerWidth === 900 && navigator.windowControlsOverlay.getTitlebarAreaRect().width < 800`);
      }
      const free = await evaluate(`(() => { const o = navigator.windowControlsOverlay; return o?.visible ? { x: o.getTitlebarAreaRect().right, y: o.getTitlebarAreaRect().bottom } : { x: innerWidth, y: 0 }; })()`);
      const box = (sel) => evaluate(`document.querySelector('${sel}').getBoundingClientRect().toJSON()`);
      assert.ok((await box('#lang-switch')).right <= free.x, 'язык под кнопками окна');
      assert.strictEqual((await box('header')).height, 44, 'шапка не в одну строку');
      assert.ok((await box('.composer')).bottom <= size.inner.height);
      // Самое тесное: широкая боковая панель и длинные подписи — значки не налезают друг на друга.
      const mode = await evaluate(`document.getElementById('mode-badge').textContent`);
      await evaluate(`document.getElementById('mode-badge').textContent = 'allow-edits'; document.getElementById('mcp-badge').textContent = 'MCP: 128 инстр.'`);
      for (const w of [240, 280, 320, 9999]) {
        await evaluate(`setSidebarWidth(${w})`);
        const edges = await evaluate(`[...document.querySelectorAll('header .badge')].map((n) => n.getBoundingClientRect()).filter((r) => r.width).flatMap((r) => [Math.round(r.left), Math.round(r.right)])`);
        assert.deepStrictEqual(edges, [...edges].sort((a, b) => a - b), `панель ${w}: значки налезают`);
        assert.ok(edges.at(-1) <= free.x, `панель ${w}: язык под кнопками окна`);
      }
      await snap('narrow');
      await evaluate(`setSidebarWidth(SIDEBAR.def); document.getElementById('mode-badge').textContent = ${JSON.stringify(mode)}; void refreshConfig()`);
      await evaluate(`openSettings('appearance')`);
      assert.ok((await box('#settings')).top >= free.y, 'настройки под кнопками окна');
      await snap('small');
      await evaluate(`document.getElementById('settings').close()`);
      await inMain(`${win} win.setBounds(${JSON.stringify(before)});`);
    });

    await check('без рамок: главный процесс не принимает чужой формат цвета', async () => {
      assert.strictEqual((await evaluate(`window.d3.setTitleBar({ bg: '#101010', text: 'red' })`)).ok, false);
      assert.strictEqual((await evaluate(`window.d3.setTitleBar({ bg: '#101010', text: '#eeeeee' })`)).ok, true);
      await evaluate(`void window.Look.apply()`);
    });

    // --- следующие проверки ---
  });
}

if (process.env.D3M3NK0_NO_GUI) {
  console.log('пропущено: D3M3NK0_NO_GUI=1 (нужен рабочий стол для окна Electron)');
} else {
  main().then(
    (ok) => process.exit(ok ? 0 : 1),
    (e) => {
      console.log(`FAIL удобство окна: ${e.message}`);
      process.exit(1);
    },
  );
}
