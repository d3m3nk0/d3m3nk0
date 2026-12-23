'use strict';

/**
 * Настоящее окно: настройки — сохранение, несохранённые правки, поиск, клавиатура.
 *   node test/window-settings.js
 */

const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { withWindow } = require('./helpers/window');

if (process.env.D3M3NK0_NO_GUI === '1') {
  console.log('настройки: пропущено (D3M3NK0_NO_GUI=1)');
  process.exit(0);
}

const PROFILE = { id: 'p1', name: 'Запасной', provider: 'openai', baseUrl: 'http://127.0.0.1:9', model: 'm2', apiKey: '' };

withWindow({ title: 'настройки', config: { profiles: [PROFILE, { ...PROFILE, id: 'h1', name: 'Быстрая', model: 'q-heretic' }] } }, async ({ evaluate, until, check, home, page, inMain, shot }) => {
  const saved = () => JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8'));
  const open = (tab) => evaluate(`openSettings(${tab ? `'${tab}'` : ''})`);
  const close = () => evaluate(`document.getElementById('settings').close()`);
  const type = (id, value) => evaluate(`(() => { const f = document.getElementById('${id}'); f.value = ${JSON.stringify(value)}; f.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  const value = (id) => evaluate(`document.getElementById('${id}').value`);
  const text = (id) => evaluate(`document.getElementById('${id}').textContent`);
  const isOpen = () => evaluate(`document.getElementById('settings').open`);
  const CODES = { Escape: 27, Enter: 13, ArrowRight: 39 };
  const key = async (name) => {
    const k = { key: name, code: name, windowsVirtualKeyCode: CODES[name], ...(name === 'Enter' ? { text: '\r' } : {}) };
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', ...k });
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', ...k });
  };

  await check('«Настройки» слева открывают главную, карточки «Справки» работают', async () => {
    await evaluate(`document.querySelector('#nav [data-icon=gear]').click()`);
    await until(`document.getElementById('settings').open`);
    assert.deepStrictEqual(await evaluate(`[document.getElementById('settings-home').checkVisibility(), document.getElementById('settings-back').hidden]`), [true, true]);
    for (const act of ['usage', 'about']) {
      await evaluate(`document.querySelector('#settings-home [data-act=${act}]').click()`);
      await until(`document.getElementById('info-dialog').open`);
      await evaluate(`document.getElementById('info-dialog').close()`);
    }
    assert.strictEqual(await isOpen(), true);
    await close();
  });

  await check('«Использование»: совет про кабинет провайдера — только когда модель в сети', async () => {
    const note = async (baseUrl) => {
      await evaluate(`window.d3.setConfig({ baseUrl: '${baseUrl}' }).then(showUsage)`);
      const shown = await evaluate(`document.querySelector('#info-body .info-note').textContent`);
      await evaluate(`document.getElementById('info-dialog').close()`);
      return shown;
    };
    assert.strictEqual(await note('http://127.0.0.1:9/v1'), 'Это оценка размера текущего разговора.');
    assert.match(await note('https://api.example.com/v1'), /разговора\. Сколько запросов осталось .*NVIDIA/);
    await evaluate(`window.d3.setConfig({ baseUrl: 'http://127.0.0.1:9' }).then(refreshConfig)`);
  });

  await check('карточка «Отправить историю в облако?»: причина с адресом, без имени инструмента, два ответа', async () => {
    const card = await evaluate(`(() => {
      showPermission({ id: 'h1', kind: 'history_cloud', name: 'history', input: { where: ['api.example.com'] }, always: null, reason: 'уйдёт в облако: api.example.com' });
      const box = document.querySelector('#permission-area .perm, .perm');
      const seen = { title: box.querySelector('.perm-title').textContent, reason: box.querySelector('.perm-reason').textContent, pre: !!box.querySelector('pre'), buttons: [...box.querySelectorAll('button')].map((b) => b.textContent) };
      box.querySelector('button').click();
      return { ...seen, left: document.querySelectorAll('.perm').length };
    })()`);
    assert.deepStrictEqual(card, { title: 'Отправить историю в облако?', reason: 'уйдёт в облако: api.example.com', pre: false, buttons: ['Отклонить', 'Разрешить'], left: 0 });
  });

  await check('«Проверить обновление»: из меню агента и из настроек, итог — в окошке, вопрос — без него', async () => {
    const answer = (res) => inMain(`electron.ipcMain.removeHandler('update:check'); electron.ipcMain.handle('update:check', () => (${JSON.stringify(res)}));`);
    const shown = `document.getElementById('info-dialog').open && document.getElementById('info-body').textContent`;
    await answer({ ok: true, message: 'Последняя' });
    await evaluate(`document.querySelector('#agent-menu [data-act=update]').click()`);
    await until(`(${shown}) === 'Последняя'`);
    await evaluate(`document.getElementById('info-dialog').close()`);
    await answer({ ok: false, error: 'Нет связи' });
    await open();
    await evaluate(`document.querySelector('#settings-home [data-act=update]').click()`);
    await until(`(${shown}) === 'Нет связи'`);
    await evaluate(`document.getElementById('info-dialog').close()`);
    await answer({ ok: true, message: '' });
    await evaluate(`checkUpdate()`);
    assert.strictEqual(await evaluate(shown), false);
    await close();
  });

  await check('новые поля сохраняются, в файл уходит только изменённое', async () => {
    await open('model');
    assert.strictEqual(await evaluate(`document.getElementById('save-settings').hidden`), true, '«Сохранить» без правок');
    for (const [id, v] of [['s-maxtokens', '4096'], ['s-budget', '32000'], ['s-temperature', '0.7'], ['s-idle', '45'], ['s-truncate', '0']]) await type(id, v);
    await evaluate(`document.getElementById('s-notify').click()`);
    assert.match(await text('settings-state'), /Длина ответа.*Уведомления/);
    assert.deepStrictEqual(await evaluate(`[...document.querySelectorAll('.sv2-nav .dirty')].map((b) => b.dataset.tab)`), ['model', 'work']);
    await evaluate(`document.getElementById('save-settings').click()`);
    await until(`!document.getElementById('settings').open`);
    const c = saved();
    assert.deepStrictEqual([c.maxTokens, c.contextBudget, c.temperature, c.idleTimeoutMs, c.toolResultTruncateTokens, c.notify], [4096, 32000, 0.7, 45000, 0, false]);
    assert.strictEqual(c.creatorRepo || '', '', 'подсказанная папка копии сохранилась сама');
  });

  await check('уведомление выключено — не приходит, включено — приходит', async () => {
    await inMain(`electron.BrowserWindow.getAllWindows()[0].isFocused = () => false; electron.Notification.isSupported = () => true;`);
    assert.strictEqual(await evaluate(`window.d3.turnDone('done')`), false);
    await evaluate(`window.d3.setConfig({ notify: true })`);
    assert.strictEqual(await evaluate(`window.d3.turnDone('done')`), true);
  });

  await check('звуки: три события в четырёх стилях, слышны и не хрипят; с уведомлением, выключаются отдельно', async () => {
    const heard = await evaluate(`Promise.all(Sounds.STYLES.flatMap((style) => Sounds.KINDS.map((kind) => [style, kind])).map(async ([style, kind]) => {
      const ctx = new OfflineAudioContext(1, 48000 * 1.5, 48000);
      Sounds.build(ctx, kind, style, 0);
      const data = (await ctx.startRendering()).getChannelData(0);
      let peak = 0, sum = 0, last = 0, cross = 0;
      data.forEach((v, i) => { const a = Math.abs(v); peak = Math.max(peak, a); sum += v * v; if (a > 0.01) last = i; if (i && (v > 0) !== (data[i - 1] > 0)) cross++; });
      return { style, kind, peak, rms: Math.sqrt(sum / last), sec: last / 48000, cross };
    }))`);
    if (process.env.D3M3NK0_TEST_VERBOSE) console.log(heard);
    for (const h of heard) assert.ok(h.peak > 0.1 && h.peak < 1 && h.sec > 0.2 && h.sec < 1.3, JSON.stringify(h));
    await evaluate(`globalThis.played = []; Sounds.play = (kind, style) => played.push(kind + ' ' + style); 0`);
    await evaluate(`window.d3.setConfig({ soundAsk: 'wood' })`);
    await evaluate(`window.d3.turnDone('done')`);
    await until(`played.length === 1`);
    await evaluate(`window.d3.setConfig({ notifySound: false })`);
    assert.strictEqual(await evaluate(`window.d3.turnDone('guard')`), true);
    await evaluate(`window.d3.setConfig({ notifySound: true })`);
    await evaluate(`window.d3.turnDone('guard')`);
    await until(`played.length > 1`);
    assert.deepStrictEqual(await evaluate(`played`), ['ready cat', 'ask wood']);
    // В настройках выбранное слышно сразу, сохраняется по кнопке.
    await open('work');
    await evaluate(`document.querySelector('#s-sound-update + .seg [data-value=demon]').click()`);
    assert.strictEqual(await evaluate(`played.at(-1)`), 'update demon');
    await evaluate(`document.getElementById('save-settings').click()`);
    await until(`!document.getElementById('settings').open`);
    assert.strictEqual(saved().soundUpdate, 'demon');
    assert.strictEqual((await evaluate(`window.d3.setConfig({ soundAsk: 'сирена' })`)).ok, false);
  });

  await check('новая версия: пометка у номера внизу, клик по ней и по уведомлению — проверка', async () => {
    await inMain(`globalThis.asked = 0; electron.ipcMain.removeHandler('update:check'); electron.ipcMain.handle('update:check', () => { globalThis.asked++; return { ok: true, message: '' }; });
      electron.BrowserWindow.getAllWindows()[0].webContents.send('update:available', '9.9');`);
    await until(`/→ 9\\.9/.test(document.getElementById('sb-version').textContent)`);
    await evaluate(`document.getElementById('sb-version').click()`);
    await until(`!document.getElementById('info-dialog').open`);
    await inMain(`electron.BrowserWindow.getAllWindows()[0].webContents.send('update:open');`);
    for (let i = 0; i < 50 && (await inMain(`return globalThis.asked`)) < 2; i++) await new Promise((r) => setTimeout(r, 60));
    assert.strictEqual(await inMain(`return globalThis.asked`), 2);
  });

  await check('неверное число: окно открыто, ошибка у поля, в файле прежнее', async () => {
    await open('profile');
    await type('s-temperature', '5');
    await evaluate(`document.getElementById('save-settings').click()`);
    await until(`document.getElementById('s-temperature').getAttribute('aria-invalid') === 'true'`);
    const at = await evaluate(`({ shown: !document.querySelector('[data-pane=model]').hidden, more: document.querySelector('details.more').open, focus: document.activeElement.id, err: document.querySelector('.field-error.saved').textContent })`);
    assert.deepStrictEqual([at.shown, at.more, at.focus], [true, true, 's-temperature']);
    assert.match(at.err, /от 0 до 2/);
    assert.strictEqual(saved().temperature, 0.7);
    await type('s-temperature', '0.7');
    assert.strictEqual(await evaluate(`!!document.querySelector('.field-error.saved')`), false, 'ошибка осталась после правки');
    await close();
  });

  await check('Esc с правками спрашивает, второй Esc возвращает, без правок закрывает', async () => {
    await open('work');
    await type('s-name', 'Ада');
    await key('Escape');
    assert.strictEqual(await isOpen(), true);
    assert.match(await text('settings-state'), /Пропадёт: Ваше имя/);
    await key('Escape');
    assert.strictEqual(await evaluate(`document.getElementById('settings-discard').hidden`), true);
    assert.strictEqual(await value('s-name'), 'Ада');
    await evaluate(`document.getElementById('settings-close').click()`);
    await evaluate(`document.getElementById('settings-discard').click()`);
    assert.strictEqual(await isOpen(), false);
    await open('work');
    assert.strictEqual(await value('s-name'), '', 'отброшенная правка вернулась');
    await key('Escape');
    assert.strictEqual(await isOpen(), false);
  });

  await check('Enter в поле сохраняет, а не закрывает окно с потерей правки', async () => {
    await open('profile');
    await evaluate(`document.getElementById('s-name').focus()`);
    await type('s-name', 'Ада');
    await key('Enter');
    await until(`!document.getElementById('settings').open`);
    assert.strictEqual(saved().displayName, 'Ада');
  });

  await check('смена профиля и переключатель голоса не стирают набранное', async () => {
    await open('profiles');
    await type('s-model', 'другая');
    await type('voice-key', 'недописан');
    await evaluate(`(() => { const s = document.getElementById('prov-background'); s.value = 'p1'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await until(`currentConfig.backgroundProfile === 'p1'`);
    await evaluate(`document.getElementById('voice-autosend').click()`);
    await until(`currentConfig.voice.autoSend === true`);
    assert.deepStrictEqual([await value('s-model'), await value('voice-key')], ['другая', 'недописан']);
    assert.match(await text('settings-state'), /Модель, Ключ Groq/);
    await close();
  });

  await check('сегменты: стрелки меняют значение, фокус остаётся, пояснение доступа следует', async () => {
    await open('work');
    await evaluate(`document.querySelector('#s-permission + .seg .on').focus()`);
    await key('ArrowRight');
    const at = await evaluate(`({ value: document.getElementById('s-permission').value, focus: document.activeElement.dataset.value, note: document.getElementById('permission-note').textContent })`);
    assert.deepStrictEqual([at.value, at.focus], ['allow-edits', 'allow-edits']);
    assert.match(at.note, /allow-edits/);
    await close();
    assert.strictEqual(saved().permissionMode, 'ask', 'применилось без «Сохранить»');
  });

  await check('пауза разговора применяется сразу', async () => {
    await open('voice');
    await evaluate(`document.querySelector('#voice-pause + .seg [data-value="3000"]').click()`);
    await until(`currentConfig.voice.pauseMs === 3000`);
    assert.strictEqual(saved().voice.pauseMs, 3000);
    assert.strictEqual(await evaluate(`document.querySelector('#voice-pause + .seg .on').dataset.value`), '3000');
    await close();
  });

  await check('главная: группы карточек, раздел в одну ступень, назад — к своей карточке', async () => {
    await evaluate('openSettings()');
    const at = () => evaluate(`({ home: !document.getElementById('settings-home').hidden, pane: document.querySelector('[data-pane]:not([hidden])')?.dataset.pane || null, back: !document.getElementById('settings-back').hidden, crumb: document.querySelector('.sv2-head h2').textContent, focus: document.activeElement.dataset.tab || null })`);
    assert.deepStrictEqual(await at(), { home: true, pane: null, back: false, crumb: 'Настройки', focus: 'profile' });
    await evaluate(`document.querySelector('[data-tab="appearance"]').click()`);
    assert.deepStrictEqual(await at(), { home: false, pane: 'appearance', back: true, crumb: 'Настройки › Внешний вид', focus: null });
    await evaluate(`document.getElementById('settings-back').click()`);
    assert.deepStrictEqual(await at(), { home: true, pane: null, back: false, crumb: 'Настройки', focus: 'appearance' });
    await close();
  });

  await check('поиск: строки из всех разделов, свёрнутое раскрывается, Esc возвращает раздел', async () => {
    await open('work');
    await evaluate(`document.querySelector('details.more').open = false`);
    const visible = `[...document.querySelectorAll('.sv2-pane .look-row')].filter((r) => r.checkVisibility()).map((r) => r.querySelector('.lr-title').textContent)`;
    await evaluate(`document.getElementById('settings-search').focus()`);
    await type('settings-search', 'температ');
    assert.deepStrictEqual(await evaluate(visible), ['Температура']);
    await type('settings-search', 'нет такого');
    assert.strictEqual(await evaluate(`document.getElementById('settings-nothing').hidden`), false);
    await key('Escape');
    assert.strictEqual(await isOpen(), true);
    assert.ok((await evaluate(visible)).includes('Рабочая папка'));
    assert.strictEqual(await evaluate(`document.querySelector('details.more').open`), false, 'раскрытое поиском не свернулось');
    await close();
  });

  await check('«Осторожный режим» профиля: сохраняется; выключить для модели без отказов — после предупреждения', async () => {
    const pick = (id, v) => evaluate(`(() => { const s = document.querySelector('#prov-list [data-id=${id}] .prov-cautious'); s.value = '${v}'; s.dispatchEvent(new Event('change', { bubbles: true })); return s.value; })()`);
    const stored = (id) => saved().profiles.find((p) => p.id === id).cautious;
    await open('profiles');
    await evaluate(`window.asked = []; window.realConfirm = window.confirm; window.confirm = (t) => { asked.push(t); return false; }; 0`);
    try {
      await pick('p1', 'on');
      await until(`document.getElementById('prov-status').textContent.includes('Запасной')`);
      assert.strictEqual(stored('p1'), 'on');
      assert.strictEqual(await pick('h1', 'off'), 'auto', 'отказ в предупреждении возвращает прежнее');
      assert.deepStrictEqual([await evaluate(`asked.length`), stored('h1')], [1, undefined]);
      await evaluate(`window.confirm = () => true; 0`);
      await pick('h1', 'off');
      await until(`document.getElementById('prov-status').textContent.includes('Быстрая')`);
      assert.strictEqual(stored('h1'), 'off');
      if (process.env.D3M3NK0_TEST_SHOTS) await shot(path.join(process.env.D3M3NK0_TEST_SHOTS, 'cautious-profiles.png'));
    } finally {
      await evaluate(`window.confirm = window.realConfirm; 0`);
      await close();
    }
  });

  await check('окно 900×600, три языка: ничего не вылезает вбок', async () => {
    await page.send('Emulation.setDeviceMetricsOverride', { width: 900, height: 600, deviceScaleFactor: 1, mobile: false });
    for (const lang of ['ru', 'en', 'fr']) {
      await evaluate(`window.d3.setConfig({ language: '${lang}' }).then(refreshConfig)`);
      await open('creator');
      await until(`document.querySelector('.sv2-body').getAnimations({ subtree: true }).length === 0`); // переход ещё сдвигает строки
      const bad = await evaluate(`(() => {
        const pane = document.querySelector('.sv2-pane');
        const out = [];
        for (const b of settingsNav) {
          selectTab(b.dataset.tab);
          for (const d of pane.querySelectorAll('section:not([hidden]) details')) d.open = true;
          const right = pane.getBoundingClientRect().left + pane.clientWidth;
          if (pane.scrollWidth > pane.clientWidth) out.push(b.dataset.tab + ': прокрутка вбок');
          for (const n of pane.querySelectorAll('section:not([hidden]) :is(input, select, button, textarea)')) if (n.checkVisibility() && n.getBoundingClientRect().right > right) out.push(b.dataset.tab + ': ' + n.id);
        }
        return out;
      })()`);
      assert.deepStrictEqual(bad, [], lang);
      await close();
    }
  });
}).then((ok) => process.exit(ok ? 0 : 1));
