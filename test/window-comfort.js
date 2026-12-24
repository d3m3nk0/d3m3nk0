'use strict';

/**
 * Удобство окна в настоящем Electron: фото профиля, режим доступа в шапке,
 * сворачивание работы агента, очередь сообщений, контекст, поиск, память.
 * Как в window-attachments.js: нужен рабочий стол, D3M3NK0_NO_GUI=1 — пропустить.
 */

const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const assert = require('node:assert');
const { withWindow, pngBytes } = require('./helpers/window');
const { startFakeLlm } = require('./helpers/fake-llm');

const SHOTS = process.env.D3M3NK0_TEST_SHOTS; // папка для снимков, если нужно посмотреть глазами
const say = (text) => `document.getElementById('input').value = ${JSON.stringify(text)}; document.getElementById('send').click();`;
const IDLE = `!document.body.classList.contains('busy')`;

async function main() {
  const fake = await startFakeLlm({ chunkDelayMs: 20, slowDelayMs: 60 });
  // Поддельный Whisper: каждый запрос берёт следующий ответ из heard.
  const heard = [];
  let asked = 0;
  const whisper = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      asked++;
      const next = heard.shift() ?? '';
      if (typeof next === 'number') res.writeHead(next);
      res.end(JSON.stringify({ text: String(next) }));
    });
  });
  await new Promise((r) => whisper.listen(0, '127.0.0.1', r));
  whisper.unref();
  const opts = {
    title: 'удобство окна',
    timeoutMs: 210000,
    config: { baseUrl: fake.url('stream'), voice: { apiKey: 'test', baseUrl: `http://127.0.0.1:${whisper.address().port}/v1` } },
    prepare: ({ tmp }) => fs.writeFileSync(path.join(tmp, 'me.png'), pngBytes(90, 60, [40, 120, 200])),
  };
  return withWindow(opts, async ({ evaluate, inMain, until, check, shot, tmp, home, work, page: cdp }) => {
    const snap = (name) => (SHOTS ? shot(path.join(SHOTS, `${name}.png`)) : null);

    await check('фото профиля: выбрать в настройках, видно внизу слева, убрать — снова буква', async () => {
      await inMain(`electron.dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [${JSON.stringify(path.join(tmp, 'me.png'))}] });`);
      await evaluate(`document.getElementById('profile').click()`);
      assert.deepStrictEqual(await evaluate(`[...document.querySelectorAll('#profile-menu .pop-item')].filter((b) => b.checkVisibility()).map((b) => b.dataset.act)`), ['pick'], 'фото ещё нет — убирать нечего');
      await evaluate(`document.querySelector('#profile-menu [data-act=pick]').click()`);
      await until(`document.querySelector('#pf-avatar img')?.naturalWidth === 256 && !!document.querySelector('#s-avatar img')`);
      assert.ok(fs.existsSync(path.join(home, 'avatar.png')));
      await evaluate(`document.getElementById('profile').click()`);
      await snap('avatar');
      await evaluate(`setProfileMenu(false); openSettings('profile'); document.getElementById('avatar-clear').click()`);
      await until(`!document.querySelector('#pf-avatar img') && document.getElementById('pf-avatar').textContent.length === 1`);
      assert.ok(!fs.existsSync(path.join(home, 'avatar.png')), 'файл фото остался');
      await evaluate(`document.getElementById('settings').close()`);
    });

    await check('откат правок: кнопка у правки и у ответа, отмена возврата, после перезагрузки страницы кнопки на месте', async () => {
      const file = path.join(work, 'undo-me.txt');
      const read = () => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null);
      fs.writeFileSync(file, 'мой текст');
      await evaluate(`window.d3.setMode('allow-edits').then(refreshConfig)`);
      await evaluate(say(`вызови ${JSON.stringify({ name: 'edit_file', input: { path: 'undo-me.txt', old_string: 'мой', new_string: 'чужой' } })}`));
      await until(`${IDLE} && !!document.querySelector('.undo-turn')`);
      assert.strictEqual(read(), 'чужой текст');
      assert.match(await evaluate(`document.querySelector('.undo-turn').textContent`), /: 1$/);
      await snap('undo');
      await evaluate(`document.querySelector('.undo-turn').click()`);
      await until(`document.querySelector('.undo-turn').textContent === tr('Отменить возврат')`);
      assert.strictEqual(read(), 'мой текст');
      await evaluate(`document.querySelector('.undo-turn').click()`);
      await until(`document.querySelector('.undo-turn').textContent !== tr('Отменить возврат')`);
      assert.strictEqual(read(), 'чужой текст');

      await evaluate(`window.d3.history().then(renderHistory)`);
      await until(`document.querySelectorAll('.undo-turn').length === 1 && document.querySelectorAll('.undo-row').length === 1`);
      // Файл изменил человек: сначала вопрос, отказ ничего не трогает.
      fs.writeFileSync(file, 'моя поздняя правка');
      await inMain(`globalThis.asked = []; globalThis.box = electron.dialog.showMessageBox; electron.dialog.showMessageBox = async (w, o) => { globalThis.asked.push(o.detail); return { response: globalThis.asked.length === 1 ? 1 : 0 }; };`);
      const one = `document.querySelector('.undo-row .undo-edit')`;
      await evaluate(`${one}.click()`);
      await until(`!${one}.disabled`);
      assert.strictEqual(read(), 'моя поздняя правка');
      await evaluate(`${one}.click()`);
      await until(`${one}.textContent === tr('Отменить возврат')`);
      assert.strictEqual(read(), 'мой текст');
      assert.match(await inMain(`electron.dialog.showMessageBox = globalThis.box; return globalThis.asked[1];`), /undo-me\.txt/);
      await snap('undo-done');

      // Модель узнаёт о возврате, а в чате служебной пометки нет.
      await evaluate(say('привет'));
      await until(`${IDLE} && document.querySelectorAll('.msg.user').length === 2`);
      assert.match(fake.requests.at(-1).text, /undo-me\.txt/);
      await evaluate(`window.d3.history().then(renderHistory)`);
      await until(`document.querySelectorAll('.msg.user').length === 2`);
      const chat = await evaluate(`window.d3.listSessions().then((l) => l.find((x) => x.current).id)`);
      await evaluate(`window.d3.setMode('ask').then(refreshConfig).then(() => window.d3.newSession()).then(() => { renderHistory([]); return refreshSessions(); })`);
      fs.rmSync(path.join(home, 'sessions', `${chat}.jsonl`)); // чат в «Библиотеке» и списке следующим проверкам не нужен
      await evaluate(`refreshSessions()`);
    });

    await check('режим доступа: в строке состояния, меняется без настроек, yolo красный, сохраняется', async () => {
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

    await check('осторожный режим: метка внизу, yolo закрыт, после смены модели всё как было', async () => {
      const look = `[document.getElementById('cautious-badge').checkVisibility(), document.getElementById('mode-badge').textContent]`;
      const model = await evaluate(`currentConfig.model`);
      const use = (m, mode) => evaluate(`window.d3.setConfig(${JSON.stringify({ model: m, permissionMode: mode })}).then(refreshConfig)`);
      assert.deepStrictEqual(await evaluate(look), [false, 'ask']);
      try {
        await use('q-abl-x', 'yolo');
        assert.deepStrictEqual(await evaluate(look), [true, 'allow-edits']);
        assert.strictEqual(await evaluate(`document.getElementById('mode-badge').dataset.mode`), 'allow-edits', 'цвет как у yolo');
        assert.match((await evaluate(`window.d3.setMode('yolo')`)).error, /yolo закрыт/);
        await snap('cautious');
      } finally {
        await use(model, 'ask');
      }
      assert.deepStrictEqual(await evaluate(look), [false, 'ask']);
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

    // Плагин, который две секунды подключается и выходит: столько длится пересборка агента.
    const SLOW = { mcpServers: { slow: { command: process.execPath, args: ['-e', 'setTimeout(() => {}, 2000)'] } } };
    const rebuild = (patch) => evaluate(`window.rebuilt = false; void window.d3.setConfig(${JSON.stringify(patch)}).then(() => (window.rebuilt = true))`);
    const currentChat = () => evaluate(`window.d3.listSessions().then((l) => l.find((s) => s.current)?.id)`);

    await check('пересборка агента: сообщение ждёт нового агента, «Стоп» его отменяет, при смене чата оно возвращается в поле', async () => {
      const first = await currentChat();
      const asked = () => fake.requests.filter((r) => /пересборк/.test(r.text)).length;
      try {
        await rebuild(SLOW);
        await evaluate(say('ответь во время пересборки'));
        await until(IDLE);
        assert.ok(await evaluate(`window.rebuilt`), 'ответил прежний агент');
        assert.strictEqual((await evaluate(`window.d3.usage()`)).messages, (await evaluate(`window.d3.history()`)).length, 'новый агент не знает о сообщении');

        const before = asked();
        await rebuild({ maxTokens: 5001 });
        await evaluate(say('отменю до пересборки'));
        await evaluate(`document.getElementById('stop').click()`);
        await until(`${IDLE} && window.rebuilt`);
        await evaluate(`window.d3.usage()`);
        assert.strictEqual(asked(), before, 'остановленное сообщение ушло модели');

        await evaluate(`newChatIn(null)`);
        await rebuild({ maxTokens: 5002 });
        await evaluate(say('для нового чата, пересборка'));
        await evaluate(`openSession(${JSON.stringify(first)})`);
        await until(`${IDLE} && document.getElementById('input').value === 'для нового чата, пересборка'`);
        assert.strictEqual(asked(), before, 'сообщение ушло в другой чат');
      } finally {
        await evaluate(`document.getElementById('input').value = ''; window.d3.setConfig({ mcpServers: {} }).then(refreshConfig)`);
      }
    });

    await check('чат и настройки посреди ответа: конец хода пишется в свой чат, новый агент его помнит', async () => {
      const run = async () => {
        await evaluate(say('долгая команда'));
        await until(`document.querySelector('#transcript > .tool.running')`);
      };
      const first = await currentChat();
      try {
        await evaluate(`window.d3.setMode('yolo').then(refreshConfig)`);
        await run();
        await evaluate(`window.d3.setConfig({ maxTokens: 5003 })`);
        await until(IDLE);
        assert.strictEqual((await evaluate(`window.d3.usage()`)).messages, (await evaluate(`window.d3.history()`)).length, 'агент забыл прерванный вызов');

        await evaluate(`newChatIn(null)`);
        await run();
        // Отправленное после открытия другого чата: события прежнего хода сюда не приходят.
        await evaluate(`window.late = []; window.opened = false; window.d3.onEvent((e) => window.opened && window.late.push(e.type))`);
        await evaluate(`openSession(${JSON.stringify(first)}).then(() => (window.opened = true))`);
        await new Promise((r) => setTimeout(r, 1000));
        assert.deepStrictEqual(await evaluate(`window.late.filter((t) => t !== 'mcp_status')`), []);
        assert.ok(await evaluate(IDLE));
      } finally {
        await evaluate(`window.d3.setMode('ask').then(refreshConfig)`);
      }
    });

    await check('перезагрузка страницы (Ctrl+R): чат на месте, вопрос агента и «Стоп» — тоже', async () => {
      const reload = async () => {
        await evaluate(`window.stale = true`);
        await cdp.send('Page.reload');
        await until(`!window.stale && document.readyState === 'complete' && !document.getElementById('splash') && !!document.querySelector('#transcript .msg.user')`, 15000);
      };
      const first = await currentChat();
      await evaluate(`newChatIn(null)`);
      await evaluate(say('ответь до перезагрузки'));
      await until(`${IDLE} && document.querySelector('.msg.assistant')`);
      await reload();
      assert.deepStrictEqual(await evaluate(`[...document.querySelectorAll('#transcript > .msg')].map((n) => n.className.split(' ')[1])`), ['user', 'assistant']);
      assert.ok(await evaluate(IDLE));

      fs.writeFileSync(path.join(work, 'b.txt'), 'раз');
      await evaluate(say('вызови {"name":"edit_file","input":{"path":"b.txt","old_string":"раз","new_string":"два"}}'));
      await until(`document.querySelector('.perm')`);
      await reload();
      await until(`!${IDLE} && !document.getElementById('stop').hidden && document.querySelectorAll('.perm').length === 1`);
      await evaluate(`[...document.querySelectorAll('.perm button')].pop().click()`);
      await until(`${IDLE} && document.querySelector('details.work')`);
      assert.strictEqual(fs.readFileSync(path.join(work, 'b.txt'), 'utf8'), 'два');
      assert.strictEqual(await evaluate(`document.querySelectorAll('.tool').length`), 1, 'карточка вызова задвоилась');
      await evaluate(`openSession(${JSON.stringify(first)})`);
    });

    await check('щелчок по открытому чату посреди ответа его не прерывает', async () => {
      await evaluate(say('расскажи долго'));
      await until(`currentAssistant && rawText.get(currentAssistant).includes('слово')`);
      await evaluate(`openSession(${JSON.stringify(await currentChat())})`);
      assert.ok(!(await evaluate(IDLE)));
      await until(IDLE, 15000);
      assert.match(await evaluate(`rawText.get([...document.querySelectorAll('#transcript > .msg.assistant')].at(-1))`), /слово60 $/);
    });

    await check('история: у вызовов с одинаковым id в разных ходах — свои результаты', async () => {
      const turn = (n) => [
        { role: 'user', blocks: [{ type: 'text', text: `ход ${n}` }] },
        { role: 'assistant', blocks: [{ type: 'tool_use', id: 'call_0', name: 'list_dir', input: { path: String(n) } }] },
        { role: 'user', blocks: [{ type: 'tool_result', id: 'call_0', content: `вывод ${n}`, is_error: n === 1 }] },
      ];
      try {
        await evaluate(`renderHistory(${JSON.stringify([...turn(1), ...turn(2)])})`);
        assert.deepStrictEqual(await evaluate(`[...document.querySelectorAll('.tool')].map((n) => [n.querySelector('.tool-output').textContent, n.classList.contains('err')])`), [['вывод 1', true], ['вывод 2', false]]);
      } finally {
        await evaluate(`window.d3.history().then(renderHistory)`);
      }
    });

    await check('вложение не отправили, а папка сменилась — файл едет в новую', async () => {
      const first = await currentChat();
      const other = path.join(tmp, 'другая');
      fs.mkdirSync(other);
      await evaluate(`addAttachment(window.d3.attachFile(${JSON.stringify(path.join(tmp, 'me.png'))}))`);
      await evaluate(`newChatIn(${JSON.stringify(other)})`);
      await evaluate(say('что на картинке'));
      await until(IDLE);
      const rel = fake.requests.at(-1).text.match(/^- (.+?) \(картинка/m)?.[1];
      assert.ok(rel && fs.existsSync(path.join(other, rel)), `агенту назвали файл, которого в папке нет: ${rel}`);
      const extra = await currentChat();
      await evaluate(`openSession(${JSON.stringify(first)})`);
      fs.rmSync(path.join(home, 'sessions', `${extra}.jsonl`)); // библиотеку проверяют дальше: файл этого чата там лишний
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

    await check('прозрачность окна: сквозят фон и диалог (с размытием); чужое значение отклонено; выключается', async () => {
      const bg = (sel) => evaluate(`getComputedStyle(document.querySelector('${sel}')).backgroundColor`);
      const solid = await bg('main');
      const { glassSupported } = require('../src/main/glass');
      await evaluate(`openSettings('appearance')`);
      await evaluate(`(() => { const s = document.getElementById('look-glass'); s.value = 'strong'; s.onchange(); })()`);
      if (glassSupported()) {
        await until(`document.documentElement.dataset.glass === 'strong'`);
        const alpha = async (sel) => Number((await bg(sel)).match(/\/ ([\d.]+)\)/)?.[1] ?? 1);
        assert.deepStrictEqual([await alpha('main'), await alpha('#sidebar'), await alpha('#settings')], [0.5, 0.5, 0.7]);
        assert.match(await evaluate(`getComputedStyle(document.getElementById('settings')).backdropFilter`), /blur/, 'чат просвечивает сквозь настройки без размытия');
        await evaluate(`document.querySelector('#look-glass + .seg [data-value="max"]').click()`);
        await until(`document.documentElement.dataset.glass === 'max'`);
        assert.ok((await alpha('main')) < 0.3);
      } else if (process.platform === 'linux') {
        const file = () => JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8')).uiGlass;
        await until(`document.getElementById('glass-restart').checkVisibility()`);
        assert.ok(!(await evaluate(`document.documentElement.dataset.glass`)), 'до перезапуска окно сплошное');
        assert.strictEqual(file(), true);
        await evaluate(`document.querySelector('#look-glass + .seg [data-value="off"]').click()`);
        await until(`!document.getElementById('glass-restart').checkVisibility()`);
        assert.strictEqual(file(), false);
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

    if (process.platform === 'linux') {
      await check('прозрачность на Linux: окно, созданное прозрачным, сквозит сразу и выключается без перезапуска', async () => {
        await withWindow({ title: 'прозрачное окно', config: { baseUrl: fake.url('stream'), uiGlass: true } }, async (w) => {
          const bg = () => w.evaluate(`getComputedStyle(document.querySelector('main')).backgroundColor`);
          await w.evaluate(`window.Look.set('glass', 'strong')`);
          await w.until(`document.documentElement.dataset.glass === 'strong'`);
          assert.match(await bg(), /\/ 0\.85\)/);
          assert.strictEqual(await w.inMain(`return electron.BrowserWindow.getAllWindows()[0].getBackgroundColor()`), '#000000');
          await w.evaluate(`window.Look.set('glass', 'off')`);
          await w.until(`!document.documentElement.dataset.glass`);
          assert.doesNotMatch(await bg(), /\//);
        }).then((ok) => assert.ok(ok));
      });
    }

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
      const live = await region('header button, .brand button, header select, .nav-head button, #sidebar-resizer, #find-bar, dialog');
      assert.ok(live.length >= 10 && live.every((r) => r === 'no-drag'), live.join());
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
      await evaluate(`document.getElementById('cautious-badge').hidden = false`);
      const bar = await evaluate(`[...document.querySelectorAll('#statusbar .badge')].map((n) => n.getBoundingClientRect()).flatMap((r) => [Math.round(r.left), Math.round(r.right)])`);
      assert.deepStrictEqual(bar, [...bar].sort((a, b) => a - b), 'строка состояния: значки налезают');
      await evaluate(`document.getElementById('cautious-badge').hidden = true`);
      assert.ok(bar.length === 10 && bar.at(-1) <= size.inner.width && (await box('#statusbar')).bottom <= size.inner.height);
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

    const RAIL = `document.body.classList.contains('rail')`;
    const width = (sel) => evaluate(`document.querySelector('${sel}').getBoundingClientRect().width`);
    const ctrlB = `document.dispatchEvent(new KeyboardEvent('keydown', { ctrlKey: true, code: 'KeyB', key: 'и', bubbles: true, cancelable: true }))`;

    await check('полоса иконок: кнопка и Ctrl+B сворачивают, чат шире, прежняя ширина возвращается', async () => {
      await evaluate(`setSidebarWidth(300); document.getElementById('chat-search').focus()`);
      const chat = await width('main');
      await evaluate(ctrlB);
      assert.ok(await evaluate(RAIL));
      assert.strictEqual(await width('#sidebar'), 60);
      assert.strictEqual(await width('main'), chat + 240);
      assert.strictEqual(await evaluate(`document.activeElement.id`), 'sidebar-toggle', 'фокус остался в спрятанном поле');
      assert.strictEqual(await evaluate(`document.activeElement.getAttribute('aria-expanded')`), 'false');
      assert.strictEqual(await width('#sidebar-resizer'), 0, 'полоса ширины мешает');
      await evaluate(`window.dispatchEvent(new Event('resize'))`);
      assert.strictEqual(await width('#sidebar'), 60);
      await evaluate(`document.getElementById('sidebar-toggle').click()`);
      assert.strictEqual(await width('#sidebar'), 300);
      assert.strictEqual(await evaluate(`document.getElementById('sidebar-toggle').getAttribute('aria-expanded')`), 'true');
      await evaluate(`openSettings('profile')`);
      await evaluate(ctrlB);
      assert.ok(!(await evaluate(RAIL)), 'сочетание сработало под диалогом');
      await evaluate(`document.getElementById('settings').close()`);
    });

    await check('полоса иконок: все значки видны, с подсказками и одной ширины; меню профиля не обрезано', async () => {
      await evaluate(`setRail(true)`);
      const icons = await evaluate(`[...document.querySelectorAll('#sidebar button')].filter((b) => b.checkVisibility()).map((b) => {
        const r = b.getBoundingClientRect();
        const side = document.getElementById('sidebar').getBoundingClientRect();
        return { id: b.id, tip: !!b.title && !!b.ariaLabel, inside: r.left >= side.left && r.right <= side.right, w: r.width, pic: !!b.querySelector('svg, .avatar')?.checkVisibility() };
      })`);
      assert.deepStrictEqual(icons.map((i) => i.id), ['agent-card', 'sidebar-toggle', 'new-session', 'new-folder', 'rail-search', 'rail-chats', 'profile']);
      for (const i of icons) assert.ok(i.tip && i.inside && i.pic && i.w === icons[0].w, JSON.stringify(i));
      assert.strictEqual(await evaluate(`getComputedStyle(document.querySelector('.brand')).webkitAppRegion`), 'drag');
      await evaluate(`document.getElementById('profile').click()`);
      // Каждый пункт меню — верхний элемент в своих углах: ни полоса, ни чат его не закрывают.
      assert.deepStrictEqual(await evaluate(`[...document.querySelectorAll('#profile-menu .pop-item:not([hidden])')].filter((b) => {
        const r = b.getBoundingClientRect();
        return ![r.left + 4, r.right - 4].every((x) => b.contains(document.elementFromPoint(x, r.top + r.height / 2))) || b.scrollWidth > b.clientWidth;
      }).map((b) => b.dataset.act)`), []);
      await snap('rail-menu');
      await evaluate(`setProfileMenu(false)`);
    });

    await check('полоса иконок: поиск (и Ctrl+Shift+F) и чаты разворачивают панель', async () => {
      const at = () => evaluate(`[${RAIL}, document.activeElement.id]`);
      await evaluate(`document.getElementById('rail-search').click()`);
      assert.deepStrictEqual(await at(), [false, 'chat-search']);
      await evaluate(`setRail(true); document.dispatchEvent(new KeyboardEvent('keydown', { ctrlKey: true, shiftKey: true, code: 'KeyF', bubbles: true, cancelable: true }))`);
      assert.deepStrictEqual(await at(), [false, 'chat-search']);
      await evaluate(`chatSearch.value = 'нет такого'; runChatSearch()`);
      await evaluate(`setRail(true); document.getElementById('rail-chats').click()`);
      assert.ok(await evaluate(`!${RAIL} && !document.getElementById('sessions').hidden && chatSearch.value === ''`));
      assert.ok(await evaluate(`document.getElementById('sessions').contains(document.activeElement)`));
    });

    await check('полоса иконок: состояние переживает перезапуск окна, ширина — тоже', async () => {
      await evaluate(`setRail(true)`);
      await evaluate(`setTimeout(() => location.reload(), 50); window.stale = true`);
      await until(`!window.stale && !!document.querySelector('.start-chip, .msg.user') && !!document.getElementById('app-version').textContent && !document.getElementById('splash')`);
      assert.strictEqual(await width('#sidebar'), 60);
      await evaluate(`setRail(false)`);
      assert.strictEqual(await width('#sidebar'), 300);
      // Самая узкая панель: карточка агента и кнопка в верхней строке не налезают друг на друга.
      await evaluate(`setSidebarWidth(0)`);
      assert.ok(await evaluate(`document.getElementById('agent-card').getBoundingClientRect().right <= document.getElementById('sidebar-toggle').getBoundingClientRect().left && document.getElementById('sidebar-toggle').getBoundingClientRect().right <= document.getElementById('sidebar').getBoundingClientRect().right`));
      await evaluate(`setSidebarWidth(SIDEBAR.def)`);
    });

    await check('карточка агента: состояние — готов, работает, ждёт разрешения и снова готов', async () => {
      const card = () => evaluate(`[document.getElementById('agent-card').dataset.state, document.getElementById('agent-state').textContent, document.getElementById('agent-card').title]`);
      assert.deepStrictEqual(await card(), ['ready', 'Готов', 'd3m3nk0 · Готов']);
      await evaluate(say('расскажи долго'));
      assert.deepStrictEqual((await card()).slice(0, 2), ['busy', 'Работает…']);
      await evaluate(`document.getElementById('stop').click()`);
      await until(IDLE);
      assert.strictEqual((await card())[0], 'ready');
      fs.writeFileSync(path.join(work, 'b.txt'), 'раз');
      await evaluate(say('вызови {"name":"edit_file","input":{"path":"b.txt","old_string":"раз","new_string":"два"}}'));
      await until(`document.querySelector('.perm')`);
      assert.deepStrictEqual((await card()).slice(0, 2), ['wait', 'Ждёт разрешения']);
      assert.deepStrictEqual(await evaluate(`[...document.querySelectorAll('.perm-explain b')].map((b) => b.textContent)`), ['Что сделает:', 'Чем грозит:', 'Можно вернуть:']);
      assert.match(await evaluate(`document.querySelector('.perm-explain').textContent`), /Изменит часть файла/);
      await snap('agent-wait');
      await evaluate(`[...document.querySelectorAll('.perm button')].pop().click()`);
      await until(`document.getElementById('agent-card').dataset.state !== 'wait'`);
      await until(`${IDLE} && document.getElementById('agent-card').dataset.state === 'ready'`);
    });

    await check('карточка агента: меню не обрезано и в полосе, закрывается Esc и кнопкой профиля, пункты открывают окна', async () => {
      const item = (act) => evaluate(`document.getElementById('agent-card').click(); document.querySelector('#agent-menu [data-act=${act}]').click()`);
      const closed = () => evaluate(`document.getElementById('agent-menu').hidden`);
      for (const rail of [false, true]) {
        await evaluate(`setRail(${rail}); document.getElementById('agent-card').click()`);
        assert.deepStrictEqual(await evaluate(`[...document.querySelectorAll('#agent-menu .pop-item')].filter((b) => b.checkVisibility()).filter((b) => {
          const r = b.getBoundingClientRect();
          return ![r.left + 4, r.right - 4].every((x) => b.contains(document.elementFromPoint(x, r.top + r.height / 2)));
        }).map((b) => b.dataset.act)`), []);
        assert.ok(await evaluate(`document.getElementById('agent-menu').getBoundingClientRect().top >= document.querySelector('header').getBoundingClientRect().bottom`), 'меню под зоной шапки: клики съест Windows');
        await snap(`agent-menu-${rail ? 'icons' : 'full'}`);
        await evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
        assert.ok(await closed());
        assert.strictEqual(await evaluate(`document.activeElement.id`), 'agent-card');
      }
      await evaluate(`document.getElementById('agent-card').click(); document.getElementById('profile').click()`);
      assert.ok(await closed(), 'открыты два меню сразу');
      await evaluate(`setProfileMenu(false)`);
      await item('memory');
      await until(`document.getElementById('memory-dialog').open`);
      await evaluate(`document.getElementById('memory-dialog').close()`);
      await item('learn');
      await until(`document.getElementById('settings').open && !document.querySelector('[data-pane=learn]').hidden`);
      await evaluate(`document.getElementById('settings').close()`);
      await item('about');
      await until(`document.getElementById('info-dialog').open`);
      await evaluate(`document.getElementById('info-dialog').close()`);
    });

    await check('карточка агента: имя меняется из полосы, Esc отменяет, пустое — исходное, модели не уходит', async () => {
      const rename = (text, key) => evaluate(`(() => {
        document.getElementById('agent-card').click();
        document.querySelector('#agent-menu [data-act=rename]').click();
        const f = document.querySelector('.agent-rename');
        f.value = ${JSON.stringify(text)};
        f.dispatchEvent(new KeyboardEvent('keydown', { key: '${key}', bubbles: true, cancelable: true }));
        return document.getElementById('agent-name').textContent;
      })()`);
      await evaluate(`setRail(true)`);
      assert.strictEqual(await rename('  Мурзик <b>1</b>  ', 'Enter'), 'Мурзик <b>1</b>');
      assert.ok(!(await evaluate(RAIL)), 'поле имени спрятано в полосе');
      assert.strictEqual(await rename('Другой', 'Escape'), 'Мурзик <b>1</b>');
      assert.ok(!fs.readFileSync(path.join(home, 'config.json'), 'utf8').includes('Мурзик'));
      await evaluate(`document.getElementById('agent-card').click(); document.querySelector('#agent-menu [data-act=rename]').click()`);
      await snap('agent-rename');
      await evaluate(`document.querySelector('.agent-rename').blur()`);
      assert.strictEqual(await evaluate(`document.getElementById('agent-name').textContent`), 'Мурзик <b>1</b>');
      const long = await rename('Очень длинное имя агента, сорок символов', 'Enter');
      await evaluate(`setSidebarWidth(0)`);
      assert.strictEqual(await evaluate(`document.getElementById('agent-name').textContent`), long);
      assert.ok(await evaluate(`document.getElementById('agent-card').getBoundingClientRect().right <= document.getElementById('sidebar-toggle').getBoundingClientRect().left`), 'длинное имя вытолкнуло кнопку');
      await snap('agent-long');
      await evaluate(`setSidebarWidth(SIDEBAR.def)`);
      assert.strictEqual(await rename('   ', 'Enter'), 'd3m3nk0');
      assert.strictEqual(await evaluate(`localStorage.getItem('d3m3nk0.agentName')`), null);
    });

    await check('агенты: новый — с пустой памятью и своим чатом, имя в карточке; старый чат возвращает главного; удаление', async () => {
      const act = (sel) => evaluate(`document.getElementById('agent-card').click(); document.querySelector('#agent-menu ${sel}').click()`);
      const name = `document.getElementById('agent-name').textContent`;
      const saved = () => JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8'));
      const old = await evaluate(`window.d3.learn()`); // вернуть в конце: память проверяют и дальше
      await evaluate(`window.d3.saveLearn({ user: 'Любит чай', notes: '' }).then(() => window.d3.enableLearn(true))`);
      await evaluate(say('чат главного'));
      await until(IDLE);
      const mainChat = await evaluate(`window.d3.listSessions().then((l) => l.find((s) => s.current).id)`);
      const before = await evaluate(`window.d3.usage().then((u) => u.sessionId)`);
      await evaluate(`setAgentMenu(true)`);
      assert.ok(await evaluate(`!document.getElementById('agent-remove').checkVisibility()`), 'главного предлагают удалить');
      await evaluate(`setAgentMenu(false)`);
      await act('[data-act=add]');
      await until(`!!document.querySelector('.agent-rename')`);
      await evaluate(`(() => { const f = document.querySelector('.agent-rename'); f.value = 'Код'; f.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`);
      await until(`${name} === 'Код'`);
      assert.notStrictEqual(await evaluate(`window.d3.usage().then((u) => u.sessionId)`), before);
      assert.strictEqual(await evaluate(`window.d3.learn().then((v) => v.user)`), '', 'новый агент знает о пользователе');
      assert.strictEqual(saved().agents[0].name, 'Код');
      await evaluate(`document.getElementById('agent-card').click()`);
      assert.deepStrictEqual(await evaluate(`[...document.querySelectorAll('.agent-item')].map((b) => [b.textContent, b.getAttribute('aria-checked')])`), [['d3m3nk0', 'false'], ['Код', 'true']]);
      await snap('agents');
      await evaluate(`setAgentMenu(false)`);
      await evaluate(say('чат кода'));
      await until(IDLE);
      const codeChat = await evaluate(`window.d3.listSessions().then((l) => l.find((s) => s.current).id)`);
      await evaluate(`openSession('${mainChat}')`);
      await until(`${name} === 'd3m3nk0'`);
      assert.strictEqual(await evaluate(`window.d3.learn().then((v) => v.user)`), 'Любит чай');
      await evaluate(`openSession('${codeChat}')`);
      await until(`${name} === 'Код'`);
      await evaluate(`window.confirm = () => true`);
      await act('[data-act=remove]');
      await until(`${name} === 'd3m3nk0'`);
      assert.deepStrictEqual([saved().agents, saved().activeAgent], [[], null]);
      await evaluate(`openSession('${codeChat}')`);
      assert.strictEqual(await evaluate(name), 'd3m3nk0', 'чат удалённого агента открывается у главного');
      await evaluate(`window.d3.saveLearn(${JSON.stringify({ user: old.user, notes: old.notes })}).then(() => window.d3.enableLearn(${old.enabled}))`);
    });

    if (SHOTS) await check('полоса иконок: снимки в двух темах, со стеклом и без, 900×600', async () => {
      await inMain(`const win = electron.BrowserWindow.getAllWindows()[0]; win.setSize(900, 600);`);
      await until(`innerWidth <= 900`);
      for (const theme of ['dark', 'light']) for (const glass of ['off', 'strong']) for (const rail of [false, true]) {
        await evaluate(`window.Look.set('theme', '${theme}'); window.Look.set('glass', '${glass}'); setRail(${rail})`);
        await new Promise((r) => setTimeout(r, 400));
        await snap(`rail-${theme}-${glass}-${rail ? 'icons' : 'full'}`);
      }
      await evaluate(`window.Look.set('theme', 'dark'); window.Look.set('glass', 'off'); setRail(false)`);
    });

    const page = (name) => evaluate(`document.querySelector('#nav [data-page=${name}]').click()`);
    const chord = (code, shift = false) => evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { ctrlKey: true, shiftKey: ${shift}, code: '${code}', bubbles: true, cancelable: true }))`);

    await check('разделы: сворачиваются до значков кнопкой и Ctrl+Shift+B, панель с чатами не трогают', async () => {
      const side = await width('#sidebar');
      await evaluate(`setNav(false)`);
      assert.strictEqual(await width('#nav'), 190);
      const chat = await width('main');
      await chord('KeyB', true);
      assert.deepStrictEqual([await width('#nav'), await width('#sidebar'), await width('main')], [56, side, chat + 134]);
      assert.strictEqual(await evaluate(`document.getElementById('nav-toggle').getAttribute('aria-expanded')`), 'false');
      const bad = await evaluate(`[...document.querySelectorAll('#nav button')].filter((b) => { const r = b.getBoundingClientRect(); return !b.title || !b.querySelector('svg').checkVisibility() || r.left < 0 || r.right > 56; }).map((b) => b.title)`);
      assert.deepStrictEqual(bad, []);
      assert.strictEqual(await evaluate(`localStorage.getItem('d3m3nk0.navCollapsed')`), '1');
      await evaluate(`document.getElementById('nav-toggle').click()`);
      assert.strictEqual(await width('#nav'), 190);
    });

    await check('библиотека: вложение, файл агента и ссылка; поиск, вкладки, просмотр картинки, переход в чат', async () => {
      fs.mkdirSync(path.join(work, 'Вложения'), { recursive: true });
      fs.writeFileSync(path.join(work, 'Вложения', 'схема.png'), pngBytes(120, 80, [200, 90, 40]));
      const { attachmentNote } = require('../src/core/attachments');
      await evaluate(`newChatIn(null)`);
      await until(`!!document.querySelector('.start-chip')`);
      await evaluate(say(`посмотри https://example.com/doc.${attachmentNote([{ rel: 'Вложения\\\\схема.png'.replace('\\\\', path.sep), kind: 'image' }])}`));
      await until(`${IDLE} && document.querySelectorAll('#transcript > .msg.assistant').length > 0`);
      await page('library');
      const names = (sel) => evaluate(`[...document.querySelectorAll('${sel} .lib-name')].map((n) => n.textContent)`);
      await until(`document.querySelector('.lib-pic img')?.naturalWidth === 120`);
      assert.deepStrictEqual(await names('.lib-grid'), ['схема.png']);
      assert.deepStrictEqual((await names('.lib-list')).sort(), ['a.txt', 'b.txt', 'example.com']);
      assert.strictEqual(await evaluate(`document.querySelector('a.lib-main').href`), 'https://example.com/doc');
      assert.ok(await evaluate(`document.getElementById('page').contains(document.elementFromPoint(innerWidth / 2, innerHeight / 2)) && !document.getElementById('input').checkVisibility({ visibilityProperty: true })`), 'чат виден под страницей');
      await snap('library');
      await evaluate(`document.querySelector('[data-tab=file]').click()`);
      assert.deepStrictEqual((await names('#page-body')).sort(), ['a.txt', 'b.txt']);
      assert.strictEqual(await evaluate(`document.activeElement.dataset.tab`), 'file');
      await evaluate(`document.querySelector('[data-tab=all]').click(); document.getElementById('page-search').value = 'СХЕМА'; document.getElementById('page-search').dispatchEvent(new Event('input'))`);
      // Чат назван по первому сообщению: в нём есть и ссылка, поэтому смотрим картинку.
      assert.deepStrictEqual(await names('.lib-grid'), ['схема.png']);
      await until(`document.querySelector('.lib-pic img')`);
      await evaluate(`document.querySelector('.lib-pic').click()`);
      await until(`document.getElementById('lightbox').open && document.getElementById('lightbox-img').naturalWidth === 120`);
      await evaluate(`document.getElementById('lightbox').close(); document.getElementById('page-search').value = ''; drawLibrary()`);
      assert.strictEqual((await evaluate(`window.d3.revealLibrary('нет такого')`)).ok, false);
      await evaluate(`[...document.querySelectorAll('.lib-row')].find((r) => r.textContent.includes('b.txt')).querySelector('.lib-chat').click()`);
      await until(`currentPage === 'chats' && document.getElementById('page').hidden && !!document.querySelector('details.work')`);
    });

    await check('страницы: память карточками, Ctrl+1–3 и Esc, прокрутка чата цела, агент ждёт — видно и ведёт в чат', async () => {
      await evaluate(`transcript.style.flex = '0 0 120px'; transcript.scrollTop = 40`);
      const top = await evaluate(`transcript.scrollTop`);
      assert.ok(top > 0);
      await chord('Digit3');
      await until(`document.querySelectorAll('.mem-card').length === 3`);
      assert.deepStrictEqual(await evaluate(`[...document.querySelectorAll('.mem-card')].map((n) => n.firstChild.textContent)`), ['Любит короткие ответы', 'Node 22, окно', 'make-pdf']);
      assert.strictEqual(await evaluate(`document.querySelector('#nav [aria-current]').dataset.page`), 'memory');
      await snap('page-memory');
      await chord('KeyB');
      assert.ok(!(await evaluate(RAIL)), 'Ctrl+B свернул невидимую панель');
      await evaluate(`document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
      assert.strictEqual(await evaluate(`currentPage`), 'chats');
      assert.strictEqual(await evaluate(`transcript.scrollTop`), top, 'чат потерял прокрутку');
      await evaluate(`transcript.style.flex = ''`);

      fs.writeFileSync(path.join(work, 'b.txt'), 'раз');
      await evaluate(say('вызови {"name":"edit_file","input":{"path":"b.txt","old_string":"раз","new_string":"два"}}'));
      await chord('Digit2');
      await until(`document.getElementById('page-wait').checkVisibility() && document.getElementById('nav-state').checkVisibility()`);
      await snap('page-wait');
      // Меню режима — поверх страницы, целиком в окне.
      await evaluate(`document.getElementById('mode-badge').click()`);
      assert.deepStrictEqual(await evaluate(`[...document.querySelectorAll('#mode-menu .mode-item')].filter((b) => { const r = b.getBoundingClientRect(); return ![r.left + 4, r.right - 4].every((x) => b.contains(document.elementFromPoint(x, r.top + r.height / 2))); }).map((b) => b.dataset.mode)`), []);
      await snap('page-mode');
      await evaluate(`setModeMenu(false); document.getElementById('page-wait').click()`);
      assert.ok(await evaluate(`document.querySelector('.perm').checkVisibility({ visibilityProperty: true })`));
      await evaluate(`[...document.querySelectorAll('.perm button')].pop().click()`);
      await until(`${IDLE} && !document.getElementById('nav-state').checkVisibility()`);
      assert.strictEqual(await evaluate(`getComputedStyle(document.querySelector('.page-drag')).webkitAppRegion`), 'drag');
    });

    await check('уведомление: одно на всю очередь, в фокусе и после «Стоп» молчит, клик открывает тот чат', async () => {
      const count = () => inMain(`return globalThis.notified.length`);
      const focus = (on) => inMain(`const w = electron.BrowserWindow.getAllWindows()[0]; w.isFocused = () => ${on}; globalThis.notified.length = 0;`);
      await focus(true);
      await evaluate(say('ответь в фокусе'));
      await until(IDLE);
      await evaluate(`window.d3.appInfo()`); // запрос turn:done уже дошёл
      assert.strictEqual(await count(), 0);

      await focus(false);
      await evaluate(say('ответь раз'));
      await evaluate(say('ответь два'));
      await until(`${IDLE} && document.getElementById('queue').hidden`);
      await evaluate(`window.d3.appInfo()`);
      assert.strictEqual(await count(), 1);
      assert.strictEqual(await inMain(`return globalThis.notified[0].title`), 'd3m3nk0: ответ готов');

      // Чат уже другой, открыта другая страница: клик возвращает в тот, где ответ.
      const id = await evaluate(`window.d3.listSessions().then((l) => l.find((s) => s.current).id)`);
      await evaluate(`newChatIn()`);
      await chord('Digit2');
      await until(`currentPage === 'library'`);
      await inMain(`globalThis.notified[0].emit('click');`);
      await until(`currentPage === 'chats' && [...document.querySelectorAll('.msg.user .msg-text')].at(-1)?.textContent === 'ответь два'`);
      assert.strictEqual(await evaluate(`window.d3.listSessions().then((l) => l.find((s) => s.current).id)`), id);

      await focus(false);
      await evaluate(say('расскажи долго'));
      await until(`currentAssistant && rawText.get(currentAssistant).includes('слово')`);
      await evaluate(`document.getElementById('stop').click()`);
      await until(IDLE);
      await evaluate(`window.d3.appInfo()`);
      assert.strictEqual(await count(), 0);
      await inMain(`delete electron.BrowserWindow.getAllWindows()[0].isFocused;`);
    });

    await check('аура создателя: светится у всех котов, пока режим включён; без движения — неподвижна', async () => {
      const copy = path.join(tmp, 'creator-copy');
      fs.mkdirSync(copy);
      fs.writeFileSync(path.join(copy, 'package.json'), JSON.stringify({ name: 'd3m3nk0' }));
      const auras = `[...document.querySelectorAll('#brand-cat .cat-aura, .companion .cat-aura')].map((g) => getComputedStyle(g).display !== 'none')`;
      assert.deepStrictEqual(await evaluate(auras), [false, false], 'аура без режима создателя');
      assert.strictEqual((await evaluate(`window.d3.setConfig({ creatorMode: true, creatorRepo: ${JSON.stringify(copy)} })`)).ok, true);
      await evaluate('refreshConfig()');
      assert.deepStrictEqual(await evaluate(auras), [true, true]);
      const moving = `getComputedStyle(document.querySelector('.companion .cat-glow')).animationName`;
      // Задаём оба значения: на сервере CI анимации Windows выключены.
      const motion = (value) => cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value }] });
      try {
        await motion('no-preference');
        assert.strictEqual(await evaluate(moving), 'aura-breathe');
        await motion('reduce');
        assert.strictEqual(await evaluate(moving), 'none');
      } finally {
        // Иначе следующие проверки шли бы в папке копии.
        await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
        await evaluate(`window.d3.setConfig({ creatorMode: false }).then(refreshConfig)`);
      }
      assert.deepStrictEqual(await evaluate(auras), [false, false], 'аура осталась после выключения');
    });

    await check('«Защитник» и «Создатель»: переключаются в шапке по очереди, рамка и кот зелёные, доступ ask', async () => {
      const state = `['creator', 'defender'].map((m) => [document.body.classList.contains(m), document.getElementById(m + '-toggle').getAttribute('aria-checked')].join())`;
      const click = async (id, cls, on) => {
        await evaluate(`document.getElementById('${id}').click()`);
        await until(`document.body.classList.contains('${cls}') === ${on} && !document.getElementById('${id}').disabled`);
      };
      const saved = () => {
        const c = JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8'));
        return [c.creatorMode, c.defenderMode];
      };
      const color = (expr) => evaluate(`getComputedStyle(${expr}`);
      const before = JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8')).permissionMode;
      try {
        await evaluate(`window.d3.setMode('allow-edits').then(refreshConfig)`);
        await click('creator-toggle', 'creator', true); // папка копии осталась от проверки ауры
        assert.deepStrictEqual(await evaluate(state), ['true,true', 'false,false']);
        const blue = await color(`document.querySelector('.companion .cat-eyes')).fill`);
        const frame = await color(`document.querySelector('main')).boxShadow`);

        await click('defender-toggle', 'defender', true);
        assert.deepStrictEqual(await evaluate(state), ['false,false', 'true,true']);
        assert.deepStrictEqual(saved(), [false, true]);
        assert.strictEqual(await evaluate(`[...document.querySelectorAll('#brand-cat .cat-aura, .companion .cat-aura')].every((g) => g.checkVisibility())`), true, 'кот не светится');
        assert.notStrictEqual(await color(`document.querySelector('.companion .cat-eyes')).fill`), blue, 'цвет кота как у «Создателя»');
        assert.notStrictEqual(await color(`document.querySelector('main')).boxShadow`), frame, 'цвет рамки как у «Создателя»');
        assert.strictEqual(await evaluate(`document.getElementById('mode-badge').textContent`), 'ask');
        await evaluate(`document.getElementById('mode-badge').click()`);
        assert.strictEqual(await evaluate(`document.getElementById('mode-menu').hidden`), true, 'выбор доступа в режиме ничего бы не изменил');
        await snap('defender');

        await click('creator-toggle', 'creator', true);
        assert.deepStrictEqual(await evaluate(state), ['true,true', 'false,false']);
        assert.deepStrictEqual(saved(), [true, false]);

        // В настройках включение одного сразу снимает второй.
        await evaluate(`openSettings('work')`);
        await evaluate(`document.getElementById('s-defender').click()`);
        assert.deepStrictEqual(await evaluate(`['s-creator', 's-defender'].map((id) => document.getElementById(id).checked)`), [false, true]);
        await snap('defender-settings');
        await evaluate(`document.getElementById('save-settings').click()`);
        await until(`!document.getElementById('settings').open && document.body.classList.contains('defender')`);
        await click('defender-toggle', 'defender', false);
        assert.deepStrictEqual(await evaluate(state), ['false,false', 'false,false']);
        assert.strictEqual(await evaluate(`document.getElementById('mode-badge').textContent`), 'allow-edits', 'прежний доступ вернулся');
      } finally {
        await evaluate(`document.getElementById('settings').close(); window.d3.setConfig({ creatorMode: false, defenderMode: false, permissionMode: '${before}' }).then(refreshConfig)`);
      }
    });

    await check('шапка: оба переключателя помещаются при любой ширине чата на трёх языках', async () => {
      const win = `const win = electron.BrowserWindow.getAllWindows()[0];`;
      const before = await inMain(`${win} return win.getBounds();`);
      const side = await evaluate(`document.getElementById('sidebar').getBoundingClientRect().width`);
      try {
        for (const width of [1400, 1150, 1000, 900]) {
          const inner = await inMain(`${win} win.setSize(${width}, 600); return win.getContentBounds().width;`);
          await until(`innerWidth === ${inner}`);
          for (const lang of ['ru', 'en', 'fr']) {
            await evaluate(`window.d3.setConfig({ language: '${lang}' }).then(refreshConfig)`);
            for (const panel of [240, 320, 9999]) {
              const bad = await evaluate(`(() => {
                setSidebarWidth(${panel});
                const h = document.querySelector('header');
                const right = h.getBoundingClientRect().right - parseFloat(getComputedStyle(h).paddingRight);
                const items = [...h.querySelectorAll('.badge')].map((n) => n.getBoundingClientRect());
                return items.filter((r, i) => r.right > right + 1 || (i && r.left < items[i - 1].right - 1)).map((r) => [r.left, r.right, right]);
              })()`);
              assert.deepStrictEqual(bad, [], `окно ${width}, панель ${panel}, ${lang}`);
            }
          }
          await evaluate(`setSidebarWidth(240)`);
          await snap(`header-${width}`);
        }
      } finally {
        await inMain(`${win} win.setBounds(${JSON.stringify(before)}); return true;`);
        await evaluate(`setSidebarWidth(${side}); window.d3.setConfig({ language: 'ru' }).then(refreshConfig)`);
      }
    });

    await check('/compact: команда и кнопка сжимают, чат цел, сообщение ждёт в очереди, «Стоп» отменяет', async () => {
      const infos = `[...document.querySelectorAll('#transcript > .msg.info')].map((n) => n.textContent)`;
      const covered = `window.d3.memory().then((m) => m.covered)`;
      const long = 'подробности '.repeat(120);
      await evaluate(`newChatIn()`);
      await until(`!document.querySelector('.msg.user')`);
      await evaluate(say('/compact'));
      await until(`(${infos}).some((t) => t.includes('нечего')) && ${IDLE}`);
      for (const text of [`ответь раз ${long}`, 'ответь два']) {
        await evaluate(say(text));
        await until(IDLE);
      }
      const sent = fake.requests.length;
      // Одним вызовом: поддельная модель сжимает быстрее, чем тест успевает спросить окно.
      const queued = await evaluate(`${say('/compact')} ${say('ответь три')} document.querySelectorAll('.queue-row').length`);
      assert.strictEqual(queued, 1, 'сообщение не дождалось конца сжатия');
      await until(`[...document.querySelectorAll('.msg.user')].length === 3 && ${IDLE}`);
      assert.ok((await evaluate(infos)).some((t) => t.startsWith('Разговор сжат')));
      assert.strictEqual(await evaluate(covered), 2);
      assert.strictEqual(fake.requests.length - sent, 2);
      assert.strictEqual(fake.requests.at(-1).roles.join(), 'system,user,user,assistant,user', 'модель видит не резюме с последним ходом');
      assert.strictEqual((await evaluate(`window.d3.history()`)).length, 6, 'журнал изменился или в нём команда');
      await snap('compact');

      // «Стоп» и кнопка в окошке «контекст».
      await evaluate(say(`сожми медленно ${long}`));
      await until(IDLE);
      await evaluate(say('ответь пять'));
      await until(IDLE);
      const press = async () => {
        await evaluate(`document.getElementById('ctx-status').click()`);
        await until(`!document.getElementById('ctx-menu').hidden`);
        await snap('compact-button');
        await evaluate(`document.getElementById('ctx-compact').click()`);
      };
      await press();
      assert.ok(!(await evaluate(IDLE)), 'окно не занято, пока идёт сжатие');
      await evaluate(`document.getElementById('stop').click()`);
      await until(IDLE);
      assert.ok((await evaluate(infos)).some((t) => t.startsWith('Остановлено')));
      assert.strictEqual(await evaluate(covered), 2, 'после «Стопа» резюме применилось');
      await press();
      await until(`${IDLE} && (${infos}).filter((t) => t.startsWith('Разговор сжат')).length === 2`);
      assert.strictEqual(await evaluate(covered), 8);
    });

    await check('«Повторить ответ»: то же сообщение и вложения, история цела; после ошибки, «Стоп» и в старом чате', async () => {
      const buttons = `[...document.querySelectorAll('.msg-retry')].map((b) => !!b.closest('.retry-row'))`;
      const retry = `document.querySelector('.msg-retry').click()`;
      const users = `window.d3.history().then((h) => h.filter((m) => m.role === 'user').map((m) => m.blocks[0].text))`;
      const tiles = `[...document.querySelectorAll('.msg.user')].map((n) => n.querySelectorAll('.att').length)`;
      await evaluate(`newChatIn()`);
      await until(`!document.querySelector('.msg.user')`);
      assert.deepStrictEqual(await evaluate(buttons), []);

      await evaluate(`addAttachment(window.d3.attachBytes('схема.png', new Uint8Array(${JSON.stringify([...pngBytes(4, 3, [200, 40, 40])])})))`);
      await until(`pending.length === 1`);
      await evaluate(say('ответь про схему'));
      assert.deepStrictEqual(await evaluate(buttons), [], 'кнопка видна, пока агент работает');
      await until(IDLE);
      assert.deepStrictEqual(await evaluate(buttons), [false], 'кнопка не в строке ответа');
      await snap('retry');
      await evaluate(`document.getElementById('input').value = 'черновик'`);
      const sent = fake.requests.length;
      await evaluate(retry);
      assert.deepStrictEqual(await evaluate(buttons), []);
      await until(IDLE);
      const [first, second, ...rest] = await evaluate(users);
      assert.match(first, /^ответь про схему\n\nВложения:\n- .*схема\.png \(картинка/);
      assert.deepStrictEqual([second, rest], [first, []]);
      assert.deepStrictEqual(fake.requests.slice(sent).map((r) => [r.text.replace(/^\[[^\]\n]+, \d\d:\d\d\]\n/, ''), r.roles.join()]), [[first, 'system,user,assistant,user']], 'история усечена или ушло не то');
      assert.deepStrictEqual(await evaluate(tiles), [1, 1]);
      assert.strictEqual(await evaluate(`document.getElementById('input').value`), 'черновик');

      // Старый чат: текст берётся из журнала.
      await evaluate(`window.d3.history().then(renderHistory)`);
      assert.deepStrictEqual(await evaluate(buttons), [false]);
      await evaluate(retry);
      await until(IDLE);
      assert.deepStrictEqual(await evaluate(users), [first, first, first]);

      // Ошибка: ответа нет, кнопка — своей строкой под сообщением об ошибке.
      const rules = path.join(work, 'agent.permissions.json');
      fs.writeFileSync(rules, '{');
      try {
        await evaluate(say('ответь после ошибки'));
        await until(`document.querySelector('.msg.error') && ${IDLE}`);
      } finally {
        fs.rmSync(rules);
      }
      assert.deepStrictEqual(await evaluate(buttons), [true]);
      await snap('retry-error');
      await evaluate(retry);
      await until(`${IDLE} && document.querySelector('#transcript').lastElementChild.matches('.msg-tools')`);
      assert.strictEqual((await evaluate(users)).at(-1), 'ответь после ошибки');
      assert.deepStrictEqual(await evaluate(buttons), [false]);
      assert.strictEqual(await evaluate(`document.querySelectorAll('.retry-row').length`), 0);

      // Обрыв посреди ответа и «Стоп».
      await evaluate(say('оборви'));
      await until(IDLE);
      assert.deepStrictEqual(await evaluate(buttons), [true]);
      await evaluate(say('расскажи долго'));
      await until(`currentAssistant && rawText.get(currentAssistant).includes('слово')`);
      await evaluate(`document.getElementById('stop').click()`);
      await until(IDLE);
      assert.deepStrictEqual(await evaluate(buttons), [true]);
      await evaluate(retry);
      await until(`currentAssistant && rawText.get(currentAssistant).includes('слово')`);
      await evaluate(`document.getElementById('stop').click()`);
      await until(IDLE);
      assert.deepStrictEqual((await evaluate(users)).slice(-2), ['расскажи долго', 'расскажи долго']);
    });

    // Микрофон и голос Windows подменены: tone(true) — пользователь говорит, said — что прочитано.
    const TALK = `(() => {
      const ctx = new AudioContext();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      gain.gain.value = 0;
      osc.connect(gain);
      osc.start();
      const t = window.talkTest = { said: [], tracks: [], opened: 0, fail: null, readMs: 300 };
      t.say = (ms) => { gain.gain.value = 0.3; return new Promise((r) => setTimeout(() => { gain.gain.value = 0; r(); }, ms)); };
      t.live = () => t.tracks.some((x) => x.readyState === 'live');
      navigator.mediaDevices.getUserMedia = async () => {
        if (t.fail) throw Object.assign(new Error('x'), { name: t.fail });
        t.opened++;
        const out = ctx.createMediaStreamDestination();
        gain.connect(out);
        t.tracks.push(...out.stream.getTracks());
        return out.stream;
      };
      window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; } };
      speechSynthesis.getVoices = () => ['ru', 'en', 'fr'].map((lang) => ({ name: lang, lang, localService: true }));
      speechSynthesis.speak = (u) => {
        t.said.push(u.text);
        t.heardSelf ||= t.live();
        setTimeout(() => { t.heardSelf ||= t.live(); t.breakVoice ? u.onerror() : u.onend?.(); }, t.readMs);
      };
    })()`;
    const talkOn = `!document.getElementById('talk-bar').hidden`;
    const phase = (name) => `document.getElementById('talk-bar').dataset.phase === '${name}'`;
    const LISTENS = `${talkOn} && ${phase('listen')} && voiceState === 'recording'`;
    const DARK = `!talkTest.live() && voiceState === 'idle'`; // микрофон выключен
    const mineLast = `[...document.querySelectorAll('.msg.user .msg-text')].at(-1)?.textContent`;
    const key = (k) => `document.dispatchEvent(new KeyboardEvent('keydown', { ${k}, bubbles: true, cancelable: true }))`;
    const TOGGLE = key(`ctrlKey: true, shiftKey: true, code: 'KeyM', key: 'M'`);

    await check('разговор: две реплики без мыши; тишина не отправляется, себя не слышит, черновик цел, Esc выключает', async () => {
      await evaluate(`newChatIn(null)`);
      assert.ok(!(await evaluate(talkOn)), 'режим включён сам');
      await evaluate(TALK);
      await evaluate(TOGGLE);
      await until(LISTENS);
      await snap('talk');
      await evaluate(`document.getElementById('input').value = 'черновик'`);
      await evaluate(`new Promise((r) => setTimeout(r, 2500))`);
      assert.strictEqual(asked, 0, 'тишина ушла на распознавание');
      for (const [i, text] of ['ответь раз', 'ответь два'].entries()) {
        heard.push(text);
        await until(LISTENS);
        await evaluate(`new Promise((r) => setTimeout(r, 500)).then(() => talkTest.say(700))`);
        await until(`${mineLast} === ${JSON.stringify(text)}`);
        await until(`talkTest.said.filter((s) => /третий кусок/.test(s)).length === ${i + 1}`);
      }
      await until(LISTENS);
      assert.strictEqual(asked, 2);
      assert.ok(!(await evaluate(`talkTest.heardSelf`)), 'микрофон был включён во время чтения');
      assert.strictEqual(await evaluate(`document.getElementById('input').value`), 'черновик');
      await evaluate(`document.getElementById('input').value = ''`);
      await evaluate(key(`key: 'Escape'`));
      await until(`!(${talkOn}) && ${DARK}`);
    });

    await check('разговор: карточка доступа ждёт решения с выключенным микрофоном; «Стоп» возвращает к слушанию', async () => {
      heard.push('запиши файл');
      await evaluate(TOGGLE);
      await until(LISTENS);
      await evaluate(`new Promise((r) => setTimeout(r, 500)).then(() => talkTest.say(700))`);
      await until(`document.querySelector('.perm') && ${phase('confirm')}`);
      const opened = await evaluate(`talkTest.opened`);
      await evaluate(`talkTest.say(1500)`);
      assert.deepStrictEqual(await evaluate(`[!!document.querySelector('.perm'), ${DARK}, talkTest.opened]`), [true, true, opened]);
      assert.ok(await evaluate(`talkTest.said.some((s) => /Нужно ваше решение/.test(s))`));
      await evaluate(`document.getElementById('stop').click()`);
      await until(LISTENS);
      assert.ok(!fs.existsSync(path.join(work, 'denied.txt')));
    });

    await check('разговор: настройки ставят на паузу, набранное уходит сразу, смена чата выключает', async () => {
      const before = asked;
      await evaluate(`openSettings('voice')`);
      await until(`${phase('pause')} && ${DARK}`);
      await evaluate(`document.getElementById('settings').close()`);
      await until(LISTENS);
      await evaluate(say('ответь набранному'));
      await until(`${mineLast} === 'ответь набранному' && ${phase('read')}`);
      await until(LISTENS);
      await evaluate(`newChatIn(null)`);
      await until(`!(${talkOn}) && ${DARK}`);
      assert.strictEqual(asked, before);
    });

    await check('диктовка: окно ушло в трей — микрофон выключается, запись не распознаётся', async () => {
      const before = asked;
      await evaluate(`micBtn.click()`);
      await until(`voiceState === 'recording'`);
      await evaluate(`talkTest.say(600)`);
      await inMain(`electron.BrowserWindow.getAllWindows()[0].webContents.send('window:hidden')`);
      await until(DARK, 3000);
      assert.strictEqual(asked, before);
    });

    await check('разговор: сбой микрофона, распознавания, озвучки и шум выключают режим и микрофон', async () => {
      const off = async (re) => {
        await until(`!(${talkOn}) && ${DARK}`, 20000);
        assert.match(await evaluate(`[...document.querySelectorAll('.msg.info')].at(-1).textContent`), re);
        await until(`!window.Voice.isSpeaking()`);
      };
      const speak = async () => {
        await until(LISTENS);
        await evaluate(`new Promise((r) => setTimeout(r, 500)).then(() => talkTest.say(600))`);
      };
      await evaluate(`talkTest.fail = 'NotFoundError'`);
      await evaluate(TOGGLE);
      await off(/Микрофон не найден\. Разговор выключен/);
      await evaluate(`talkTest.fail = null`);

      heard.push(500);
      await evaluate(TOGGLE);
      await speak();
      await off(/500\. Разговор выключен/);

      heard.push('', '', '');
      const before = asked;
      await evaluate(TOGGLE);
      for (let i = 1; i <= 3; i++) {
        await speak();
        for (let n = 0; n < 100 && asked < before + i; n++) await evaluate(`new Promise((r) => setTimeout(r, 50))`);
      }
      await off(/шум, но не речь/);
      assert.strictEqual(asked, before + 3);

      heard.push('ответь');
      await evaluate(`talkTest.breakVoice = true`);
      await evaluate(TOGGLE);
      await speak();
      await off(/Озвучка не сработала/);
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
