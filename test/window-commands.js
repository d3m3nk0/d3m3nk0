'use strict';

/**
 * Палитра команд (Ctrl+K) и готовые фразы в настоящем окне: клавиши и мышь настоящие (через
 * отладчик), фокус, раскладка, недоступные действия, прежние вопросы у yolo и удаления чата.
 * Нужен рабочий стол, D3M3NK0_NO_GUI=1 — пропустить. D3M3NK0_TEST_SHOTS — папка для снимков.
 *
 *   node test/window-commands.js
 */

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert');
const { withWindow, sleep } = require('./helpers/window');
const { startFakeLlm } = require('./helpers/fake-llm');

const SHOTS = process.env.D3M3NK0_TEST_SHOTS;
const IDLE = `!document.body.classList.contains('busy')`;
const OPEN = `document.getElementById('commands').open`;
const FOCUS = `document.activeElement.id || document.activeElement.className || document.activeElement.tagName`;
const VK = { Enter: 13, Escape: 27, Tab: 9, ArrowDown: 40, ArrowUp: 38, PageDown: 34, PageUp: 33, KeyK: 75, KeyB: 66, Digit4: 52, Comma: 188 };

async function main() {
  const fake = await startFakeLlm({ slowDelayMs: 60 });
  const profile = { id: 'p1', name: 'Вторая', provider: 'openai', baseUrl: fake.url('stream'), model: 'model-ok', apiKey: 'test' };
  return withWindow({ title: 'палитра команд', config: { baseUrl: fake.url('stream'), profiles: [profile] }, timeoutMs: 180000 }, async ({ evaluate, inMain, until, check, shot, home, page }) => {
    const press = async (code, { ctrl = false, key = code, repeat = false, up = true } = {}) => {
      const base = { code, key, windowsVirtualKeyCode: VK[code], modifiers: ctrl ? 2 : 0 };
      await page.send('Input.dispatchKeyEvent', { ...base, autoRepeat: repeat, ...(key === 'Enter' ? { type: 'keyDown', text: '\r' } : { type: 'rawKeyDown' }) });
      if (up) await page.send('Input.dispatchKeyEvent', { ...base, type: 'keyUp' });
    };
    const ctrlK = (key = 'k') => press('KeyK', { ctrl: true, key });
    const type = (text) => page.send('Input.insertText', { text });
    const rows = () => evaluate(`[...document.querySelectorAll('#commands .cmd-item')].map((r) => r.dataset.id)`);
    const selected = () => evaluate(`document.querySelector('#commands [aria-selected="true"]')?.dataset.id`);
    /** Открыть палитру и набрать запрос. */
    const find = async (query) => {
      if (!(await evaluate(OPEN))) await ctrlK();
      await evaluate(`document.getElementById('commands-input').select()`);
      await type(query);
      return rows();
    };
    const pick = async (query, id) => {
      assert.strictEqual((await find(query))[0], id, `первым по «${query}»`);
      await press('Enter');
    };
    const inputValue = () => evaluate(`document.getElementById('input').value`);
    const say = (text) => evaluate(`document.getElementById('input').value = ${JSON.stringify(text)}; document.getElementById('send').click()`);
    const config = () => JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8'));
    const snap = async (name) => {
      if (!SHOTS) return;
      await sleep(350);
      await shot(path.join(SHOTS, `commands-${name}.png`));
    };

    await check('Ctrl+K открывает и закрывает, русская раскладка тоже; фокус и выделение возвращаются', async () => {
      await evaluate(`input.value = 'набранное'; input.focus(); input.setSelectionRange(2, 5)`);
      await ctrlK('л');
      assert.deepStrictEqual(await evaluate(`[${OPEN}, ${FOCUS}]`), [true, 'commands-input']);
      const list = await rows();
      assert.ok(list.includes('act:new') && list.includes('phrase:1'), 'пустая строка: действия и фразы');
      await ctrlK();
      assert.deepStrictEqual(await evaluate(`[${OPEN}, ${FOCUS}, input.selectionStart, input.selectionEnd, input.value]`), [false, 'input', 2, 5, 'набранное']);
      await ctrlK();
      await press('Tab');
      assert.strictEqual(await evaluate(FOCUS), 'commands-input');
      await press('Escape');
      assert.deepStrictEqual(await evaluate(`[${OPEN}, ${FOCUS}]`), [false, 'input']);
    });

    await check('фокус нигде не стоял: сразу после закрытия Ctrl+K открывает снова', async () => {
      const seen = await evaluate(`(() => {
        const key = (code, ctrlKey) => (document.activeElement || document.body).dispatchEvent(new KeyboardEvent('keydown', { code, key: code, ctrlKey, bubbles: true, cancelable: true }));
        document.activeElement.blur();
        const out = [];
        for (let i = 0; i < 3; i++) { key('KeyK', true); out.push(${OPEN}); key('Escape', false); out.push(${OPEN}, document.activeElement === document.body); }
        return out;
      })()`);
      assert.deepStrictEqual(seen, [true, false, true, true, false, true, true, false, true]);
    });

    await check('из терминала, со страницы и из меню: Esc закрывает только палитру, фокус — на прежнем месте', async () => {
      await evaluate(`showDock('terminal')`);
      await until(`document.activeElement.id === 'term-in'`);
      await ctrlK();
      assert.ok(await evaluate(OPEN));
      await press('Escape');
      assert.strictEqual(await evaluate(FOCUS), 'term-in');
      await evaluate(`hideDock()`);
      await evaluate(`showPage('library')`);
      await evaluate(`document.getElementById('page-search').focus()`);
      await ctrlK();
      await press('Escape');
      assert.deepStrictEqual(await evaluate(`[currentPage, ${FOCUS}]`), ['library', 'page-search']);
      await evaluate(`showPage('chats'); modeBtn.focus(); setModeMenu(true)`);
      await ctrlK();
      assert.ok(await evaluate(`${OPEN} && modeMenu.hidden`));
      await press('Escape');
      assert.strictEqual(await evaluate(FOCUS), 'input');
    });

    await check('не открывается поверх диалогов и заставки', async () => {
      await evaluate(`openSettings()`);
      await ctrlK();
      assert.ok(!(await evaluate(OPEN)));
      await evaluate(`settingsDlg.close(); showInfo('x', [])`);
      await ctrlK();
      assert.ok(!(await evaluate(OPEN)));
      await evaluate(`document.getElementById('info-dialog').close(); document.body.append(Object.assign(document.createElement('div'), { id: 'splash' }))`);
      await ctrlK();
      assert.ok(!(await evaluate(OPEN)));
      await evaluate(`document.getElementById('splash').remove()`);
    });

    await check('другая раскладка, разделы и сочетания рядом; стрелки по кругу; роли для диктора', async () => {
      assert.strictEqual((await find('yfcnhjqrb'))[0], 'nav:settings');
      assert.strictEqual((await find('ltkf'))[0], 'nav:tasks');
      assert.strictEqual(await evaluate(`document.querySelector('.cmd-item[aria-selected="true"] kbd').textContent`), 'Ctrl+4');
      const list = await find('тема');
      await press('ArrowDown');
      assert.strictEqual(await selected(), list[1]);
      await press('ArrowUp');
      await press('ArrowUp');
      assert.strictEqual(await selected(), list.at(-1));
      const a11y = await evaluate(`(() => { const i = commandsInput; const o = document.getElementById(i.getAttribute('aria-activedescendant'));
        return [i.getAttribute('role'), document.getElementById(i.getAttribute('aria-controls')).getAttribute('role'), o.getAttribute('role'), o.getAttribute('aria-selected'), document.querySelectorAll('[aria-selected="true"].cmd-item').length, commandsDlg.getAttribute('aria-label')]; })()`);
      assert.deepStrictEqual(a11y, ['combobox', 'listbox', 'option', 'true', 1, 'Палитра команд']);
      assert.match(await evaluate(`document.getElementById('commands-status').textContent`), /Найдено: \d/);
      await find('ыъыъ');
      assert.ok(await evaluate(`document.getElementById('commands-empty').checkVisibility() && !commandsInput.hasAttribute('aria-activedescendant')`));
      await press('Enter');
      assert.ok(await evaluate(OPEN));
      await press('Escape');
    });

    await check('Enter открывает раздел, отдельную настройку, тему; Ctrl+, из палитры — настройки', async () => {
      await pick('дела', 'nav:tasks');
      await until(`currentPage === 'tasks'`);
      await pick('чаты', 'nav:chats');
      await until(`currentPage === 'chats'`);
      assert.strictEqual(await evaluate(FOCUS), 'input');
      await pick('бюджет контекста', 'set:s-budget');
      await until(`document.activeElement.id === 's-budget'`);
      assert.ok(await evaluate(`(() => { const r = document.activeElement.getBoundingClientRect(); return r.top > 0 && r.bottom < innerHeight; })()`));
      await evaluate(`settingsDlg.close()`);
      await pick('тема светлая', 'theme:light');
      assert.strictEqual(await evaluate(`document.documentElement.dataset.theme`), 'light');
      await pick('тема темная', 'theme:dark');
      assert.strictEqual(await evaluate(`document.documentElement.dataset.theme`), 'dark');
      await ctrlK();
      await press('Comma', { ctrl: true, key: ',' });
      await until(`settingsDlg.open && !${OPEN}`);
      await evaluate(`settingsDlg.close()`);
    });

    await check('у каждой настройки и кнопки слева есть пункт; номера не повторяются', async () => {
      const bad = await evaluate(`(() => {
        const items = commandItems();
        const ids = items.map((x) => x.id);
        return [ids.filter((x, i) => ids.indexOf(x) !== i), items.filter((x) => !x.label || !x.id || typeof x.run !== 'function').map((x) => x.id),
          [...settingsDlg.querySelectorAll('[data-pane]')].map((p) => 'tab:' + p.dataset.pane).filter((id) => !ids.includes(id)),
          [...document.querySelectorAll('#nav .nav-label')].map((n) => n.textContent).filter((t) => !items.some((x) => x.label === t))];
      })()`);
      assert.deepStrictEqual(bad, [[], [], [], []]);
    });

    await check('фраза: встаёт к набранному, выделенное не стирает, ничего не уходит — и пока Enter держат', async () => {
      const before = fake.requests.length;
      await evaluate(`input.value = 'Вот файл'; input.focus(); input.select()`);
      await find('объясни просто');
      assert.strictEqual(await selected(), 'phrase:2');
      await press('Enter', { up: false });
      for (let i = 0; i < 3; i++) await press('Enter', { repeat: true, up: false });
      await press('Enter', { up: true, repeat: true });
      assert.strictEqual(await inputValue(), 'Вот файл Объясни простыми словами и на примере, как для новичка:');
      await sleep(200);
      assert.deepStrictEqual([fake.requests.length, await evaluate(`[${FOCUS}, ${IDLE}].join()`)], [before, 'input,true']);
      await evaluate(`showPage('tasks')`);
      await pick('объясни просто', 'phrase:2');
      assert.deepStrictEqual(await evaluate(`[currentPage, ${FOCUS}]`), ['chats', 'input']);
      await evaluate(`input.value = ''`);
    });

    await check('yolo: палитра только открывает прежнее меню; без второго нажатия режим не меняется', async () => {
      assert.strictEqual((await find('yolo'))[0], 'mode:yolo');
      await press('Enter', { up: false });
      await press('Enter', { repeat: true });
      assert.deepStrictEqual(await evaluate(`[modeMenu.hidden, document.activeElement.dataset.mode, modeBtn.textContent]`), [false, 'yolo', 'ask']);
      await press('Escape');
      await sleep(150);
      assert.deepStrictEqual([await evaluate(`modeMenu.hidden && modeBtn.textContent`), config().permissionMode], ['ask', 'ask']);
      // Мышью — то же самое: меню не закрывается тем же щелчком.
      await find('yolo');
      const at = await evaluate(`(() => { const r = document.querySelector('[data-id="mode:yolo"]').getBoundingClientRect(); return { x: r.x + 60, y: r.y + 12 }; })()`);
      for (const kind of ['mousePressed', 'mouseReleased']) await page.send('Input.dispatchMouseEvent', { type: kind, ...at, button: 'left', clickCount: 1 });
      assert.deepStrictEqual(await evaluate(`[${OPEN}, modeMenu.hidden, modeBtn.textContent]`), [false, false, 'ask']);
      await evaluate(`modeMenu.querySelector('[data-mode=yolo]').click()`);
      await until(`modeBtn.textContent === 'yolo'`);
      await pick('доступа ask', 'mode:ask');
      await until(`modeBtn.textContent === 'ask'`);
    });

    await check('yolo закрыт для модели без отказов и в «Защитнике»: пункт неактивен и говорит почему', async () => {
      const why = () => evaluate(`(() => { const r = document.querySelector('[data-id="mode:yolo"]'); return [r.getAttribute('aria-disabled'), r.querySelector('.cmd-hint').textContent]; })()`);
      await evaluate(`window.d3.setConfig({ model: 'qwen-abliterated' }).then(refreshConfig)`);
      await find('yolo');
      assert.match((await why()).join(' '), /true .*yolo закрыт/);
      await press('Enter');
      assert.ok(await evaluate(`${OPEN} && modeMenu.hidden`));
      await press('Escape');
      await evaluate(`window.d3.setConfig({ model: 'model-ok', defenderMode: true }).then(refreshConfig)`);
      await find('yolo');
      assert.match((await why()).join(' '), /true .*Защитник/);
      await press('Escape');
      await evaluate(`window.d3.setConfig({ defenderMode: false }).then(refreshConfig)`);
    });

    await check('посреди ответа: смена модели, режим и новая сессия неактивны с причиной; ответ кончился — снова можно', async () => {
      await say('расскажи долго');
      await until(`!${IDLE}`);
      await find('модель вторая');
      const row = () => evaluate(`(() => { const r = document.querySelector('.cmd-item[aria-selected="true"]'); return [r.dataset.id, r.getAttribute('aria-disabled'), r.querySelector('.cmd-hint').textContent]; })()`);
      const [id, off, hint] = await row();
      assert.deepStrictEqual([id, off], ['model:p1', 'true']);
      assert.match(hint, /после ответа/);
      await snap('busy');
      await press('Enter');
      assert.deepStrictEqual([await evaluate(OPEN), config().activeProfile || null], [true, null]);
      const locked = await evaluate(`commandItems().filter((x) => x.off).map((x) => x.id)`);
      for (const x of ['act:new', 'act:folder', 'act:compact', 'mode:allow-edits', 'act:creator', 'lang:en']) assert.ok(locked.includes(x), x);
      await until(IDLE, 20000);
      await until(`!document.querySelector('.cmd-item[aria-selected="true"]').hasAttribute('aria-disabled')`);
      assert.deepStrictEqual((await row())[0], 'model:p1');
      await press('Enter');
      await until(`document.getElementById('model-badge').textContent.startsWith('Вторая')`);
      assert.strictEqual(config().activeProfile, 'p1');
      await pick('без профиля', 'model:');
      await until(`!document.getElementById('model-badge').textContent.startsWith('Вторая')`);
    });

    await check('чаты: новый, найти по названию и открыть; недавнее — сверху при пустой строке', async () => {
      await until(`document.querySelector('#sessions .session.active')`);
      const first = await evaluate(`document.querySelector('#sessions .session.active').dataset.id`);
      await evaluate(`window.d3.renameSession('${first}', '<b>Сопромат</b>').then(refreshSessions)`);
      await pick('новый чат', 'act:new');
      await until(`!document.querySelector('.msg.user')`);
      await ctrlK();
      await until(`document.querySelector('[data-id="chat:${first}"]')`);
      assert.ok(await evaluate(`!document.querySelector('#commands .cmd-item b')`), 'название — текст, а не HTML');
      await type('cjghj');
      assert.strictEqual(await selected(), `chat:${first}`);
      await press('Enter');
      await until(`document.querySelector('.msg.user') && document.querySelector('#sessions .session.active')?.dataset.id === '${first}'`);
      await ctrlK();
      const recent = await evaluate(`[...document.querySelectorAll('.cmd-section')][0].getAttribute('aria-label') + '|' + [...document.querySelectorAll('.cmd-section:first-child .cmd-item')].map((r) => r.dataset.id).join()`);
      assert.match(recent, /^Недавнее и частое\|/);
      assert.ok(recent.includes(`chat:${first}`) && recent.includes('phrase:2') && !recent.includes('yolo'), recent);
      await press('Escape');
    });

    await check('удаление чата — через то же меню и тот же вопрос', async () => {
      const id = await evaluate(`document.querySelector('#sessions .session.active').dataset.id`);
      await inMain(`globalThis.asked = [];
        electron.Menu.prototype.popup = function (o) { this.items.at(-1).click(); o.callback(); };
        electron.dialog.showMessageBox = async (_w, o) => { globalThis.asked.push(o.message); return { response: 1 }; };`);
      await pick('удалить чат', 'act:chat');
      await sleep(400);
      assert.deepStrictEqual(await inMain(`return globalThis.asked`), ['Удалить эту сессию?']);
      assert.ok(fs.existsSync(path.join(home, 'sessions', `${id}.jsonl`)), 'ответили «Отмена» — чат цел');
    });

    await check('готовые фразы: создать из набранного, изменить, удалить; HTML остаётся текстом', async () => {
      const file = path.join(home, 'phrases.json');
      const saved = () => JSON.parse(fs.readFileSync(file, 'utf8')).items;
      await evaluate(`input.value = '<img src=x onerror=alert(1)> проверь'`);
      await pick('новая фраза', 'act:phrase-new');
      await until(`document.querySelectorAll('.phr-row').length === 5`);
      assert.strictEqual(await evaluate(FOCUS), 'phrase-name');
      await type('Моя');
      await press('Enter');
      await until(`document.querySelectorAll('.phr-row').length === 6`);
      assert.deepStrictEqual([saved().at(-1).title, saved().at(-1).text, await inputValue()], ['Моя', '<img src=x onerror=alert(1)> проверь', '<img src=x onerror=alert(1)> проверь']);
      assert.strictEqual(await evaluate(`document.querySelectorAll('#phrases-list img').length`), 0);
      await evaluate(`[...document.querySelectorAll('.phr-row')].at(-1).querySelector('[data-act=edit]').click()`);
      await evaluate(`phraseText.value = 'проверь ещё раз'; document.getElementById('phrase-save').click()`);
      await until(`[...document.querySelectorAll('.phr-row')].at(-1).textContent.includes('ещё раз')`);
      await snap('phrases');
      await evaluate(`phraseText.value = ''; document.getElementById('phrase-save').click()`);
      await until(`!document.getElementById('phrases-error').hidden`);
      // Набранное и не сохранённое — после вопроса.
      await evaluate(`phraseText.value = 'черновик'; window.confirm = () => { window.askedDrop = true; return false; }`);
      await press('Escape');
      assert.ok(await evaluate(`window.askedDrop && phrasesDlg.open && phraseText.value === 'черновик'`));
      await evaluate(`phraseText.value = ''`);
      const del = `[...document.querySelectorAll('.phr-row')].at(-1).querySelector('[data-act=delete]').click()`;
      await evaluate(del);
      await sleep(150);
      assert.strictEqual(saved().length, 6);
      await evaluate(del);
      await until(`document.querySelectorAll('.phr-row').length === 5`);
      assert.strictEqual(saved().length, 5);
      await press('Escape');
      assert.ok(!(await evaluate(`phrasesDlg.open`)));
      await evaluate(`input.value = ''`);
    });

    await check('видно в тёмной и светлой теме, на прозрачном и узком окне; английский и французский', async () => {
      for (const theme of ['dark', 'light']) {
        await evaluate(`window.Look.set('theme', '${theme}') && undefined`);
        await ctrlK();
        await snap(`${theme}-empty`);
        await type('ntvf');
        await snap(theme);
        await press('Escape');
        await evaluate(`document.documentElement.dataset.glass = 'max'`);
        await ctrlK();
        await snap(`${theme}-glass`);
        const bg = await evaluate(`getComputedStyle(commandsDlg).backgroundColor`);
        assert.ok(Number(/\/ ([\d.]+)\)/.exec(bg)?.[1] ?? 1) > 0.9, `фон палитры: ${bg}`);
        await press('Escape');
        await evaluate(`delete document.documentElement.dataset.glass`);
      }
      await page.send('Emulation.setDeviceMetricsOverride', { width: 760, height: 480, deviceScaleFactor: 1, mobile: false });
      for (const [lang, query] of [['en', 'settings'], ['fr', 'parametres']]) {
        await evaluate(`window.d3.setConfig({ language: '${lang}' }).then(() => refreshConfig())`);
        assert.strictEqual((await find(query))[0], 'nav:settings', lang);
        const texts = await evaluate(`commandItems().filter((x) => !/^(chat|phrase|model|lang|set:s-language)/.test(x.id)).map((x) => [x.label, x.hint, x.off, x.group].join(' ')).filter((t) => /[а-яё]/i.test(t))`);
        assert.deepStrictEqual(texts, [], lang);
        assert.ok(!/[а-яё]/i.test(await evaluate(`commandsInput.placeholder + document.querySelector('.cmd-foot').textContent`)));
        const box = await evaluate(`(() => { const r = commandsDlg.getBoundingClientRect(); return [r.left >= 0, r.right <= innerWidth, r.bottom <= innerHeight, commandsList.scrollWidth <= commandsList.clientWidth]; })()`);
        assert.deepStrictEqual(box, [true, true, true, true], lang);
        await snap(`narrow-${lang}`);
        await press('Escape');
      }
      await page.send('Emulation.clearDeviceMetricsOverride');
    });
  });
}

if (process.env.D3M3NK0_NO_GUI) {
  console.log('палитра команд: пропущено (D3M3NK0_NO_GUI)');
} else {
  main().then((ok) => process.exit(ok ? 0 : 1), (e) => {
    console.error(e);
    process.exit(1);
  });
}
