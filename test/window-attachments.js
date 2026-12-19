'use strict';

/**
 * Вложения в чат в НАСТОЯЩЕМ окне: Ctrl+V картинки, перетаскивание файла,
 * отправка сообщения. Окно ведётся через отладочный порт Electron (CDP),
 * поэтому проверяется не только ядро, но и рендерер, IPC и preload.
 *
 * Нужен рабочий стол: Electron открывает видимое окно. Без графики тест
 * пропускается (D3M3NK0_NO_GUI=1 — пропустить принудительно).
 *
 * Своё D3M3NK0_HOME и своя рабочая папка во временном каталоге: настоящий
 * ~/.d3m3nk0 и проект не трогаются. Модель недоступна (baseUrl 127.0.0.1:9),
 * поэтому ключ и лимит токенов не расходуются — проверяется пузырь сообщения
 * и сообщение об ошибке, а не ответ модели.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert');
const { spawn } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'd3m3nk0-window-'));
const HOME = path.join(TMP, 'home');
const WORK = path.join(TMP, 'work');
const PROFILE = path.join(TMP, 'profile'); // свой localStorage: вид настоящего окна (свёрнутая панель) не мешает и не меняется
const PDF = path.join(TMP, 'схема задачи.pdf');

const CHECK_TIMEOUT_MS = 90000; // дольше — что-то зависло, окно всё равно закроем

/* ------------------------------- вспомогательное ------------------------------ */

const { pngBytes, sleep, connect, killApp, AWAKE } = require('./helpers/window');

async function main() {
  // В Node require('electron') — это путь к исполняемому файлу, а не API.
  const electron = require('electron');
  if (typeof electron !== 'string') throw new Error('тест запускается через node, а не через electron');

  fs.mkdirSync(HOME, { recursive: true });
  fs.mkdirSync(WORK, { recursive: true });
  fs.writeFileSync(PDF, '%PDF-1.4\n');
  const png = pngBytes(4, 3, [200, 40, 40]);

  // Поддельный Whisper: запись с поддельного микрофона Chromium приходит сюда.
  const speech = [];
  const whisper = require('node:http').createServer((req, res) => {
    let bytes = 0;
    req.on('data', (d) => (bytes += d.length));
    req.on('end', () => {
      speech.push({ url: req.url, auth: req.headers.authorization, bytes });
      res.end(JSON.stringify({ text: 'распознанный текст' }));
    });
  });
  await new Promise((r) => whisper.listen(0, '127.0.0.1', r));
  whisper.unref();

  // Заведомо недоступный baseUrl: отправка не тратит ни ключ, ни лимит.
  fs.writeFileSync(
    path.join(HOME, 'config.json'),
    JSON.stringify(
      {
        provider: 'openai',
        model: 'test-model',
        baseUrl: 'http://127.0.0.1:9',
        apiKey: 'test',
        workdir: WORK,
        permissionMode: 'ask',
        responseTimeoutMs: 5000,
        retryDelayMs: 100,
        fallbackModels: [],
        voice: { apiKey: 'test-voice-key', baseUrl: `http://127.0.0.1:${whisper.address().port}/v1` },
      },
      null,
      2
    )
  );

  const port = 9333 + Math.floor(Math.random() * 500);
  const env = { ...process.env, D3M3NK0_HOME: HOME, ELECTRON_ENABLE_LOGGING: '0' };
  delete env.D3M3NK0_SCREENSHOT;
  delete env.D3M3NK0_SMOKE;
  delete env.D3M3NK0_SHOT_PROMPT;

  const child = spawn(electron, ['--inspect=127.0.0.1:0', '.', `--remote-debugging-port=${port}`, '--use-fake-device-for-media-stream', ...AWAKE, `--user-data-dir=${PROFILE}`], {
    cwd: ROOT,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let appLog = '';
  child.stdout.on('data', (d) => (appLog += d.toString()));
  child.stderr.on('data', (d) => (appLog += d.toString()));

  let cdp = null;
  let mainCdp = null; // отладчик главного процесса: настройки окна и подмена браузера
  const watchdog = setTimeout(() => {
    console.log(`FAIL проверка окна не уложилась в ${CHECK_TIMEOUT_MS / 1000} с`);
    killApp(child);
    process.exit(1);
  }, CHECK_TIMEOUT_MS);

  try {
    let target = null;
    for (let i = 0; i < 80 && !target; i++) {
      await sleep(250);
      try {
        const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
        target = list.find((t) => t.type === 'page' && /index\.html/.test(t.url));
      } catch {
        // окно ещё поднимается
      }
    }
    if (!target) throw new Error(`окно не поднялось за 20 с:\n${appLog.slice(-1200)}`);

    cdp = await connect(target.webSocketDebuggerUrl);
    await cdp.send('Runtime.enable');
    await cdp.send('Log.enable');
    await cdp.send('Page.enable');

    const evaluate = async (expression) => {
      const res = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (res.exceptionDetails) throw new Error(`исключение в окне: ${res.exceptionDetails.exception?.description}`);
      return res.result.value;
    };

    const results = [];
    const check = async (name, fn) => {
      try {
        await fn();
        results.push(true);
        console.log(`ok   ${name}`);
      } catch (e) {
        results.push(false);
        console.log(`FAIL ${name}: ${e.message}`);
      }
    };

    await sleep(900);

    await check('окно загрузилось', async () => {
      assert.strictEqual(await evaluate('document.title'), 'd3m3nk0');
      assert.strictEqual(await evaluate('document.getElementById("input") != null'), true, 'нет поля ввода');
    });

    await check('версия в меню агента — из package.json (major.minor)', async () => {
      const short = require('../package.json').version.split('.').slice(0, 2).join('.');
      let shown = '';
      for (let i = 0; i < 20 && !shown; i++) {
        shown = await evaluate(`document.getElementById('app-version').textContent`);
        if (!shown) await sleep(150);
      }
      assert.strictEqual(shown, short, `в меню агента «${shown}», а в package.json ${short}`);
      assert.strictEqual(await evaluate(`document.querySelector('#agent-menu .pop-head').textContent`), `d3m3nk0 ${short}`);
    });

    // 1. Ctrl+V картинки: как настоящий скриншот — File без пути, только байты.
    let pastedFile = '';
    await check('Ctrl+V картинки → чип с превью, файл сохраняется во «Вложения»', async () => {
      const res = await evaluate(`(async () => {
        const bytes = Uint8Array.from(atob(${JSON.stringify(png.toString('base64'))}), (c) => c.charCodeAt(0));
        const dt = new DataTransfer();
        dt.items.add(new File([bytes], 'image.png', { type: 'image/png' }));
        document.getElementById('input').dispatchEvent(
          new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })
        );
        for (let i = 0; i < 60; i++) {
          await new Promise((r) => setTimeout(r, 50));
          if (document.querySelectorAll('#attachments .chip').length) break;
        }
        const chip = document.querySelector('#attachments .chip');
        return {
          chips: document.querySelectorAll('#attachments .chip').length,
          preview: chip ? !!chip.querySelector('img') : false,
          rel: chip ? chip.title : '',
          hidden: document.getElementById('attachments').hidden,
        };
      })()`);
      assert.strictEqual(res.chips, 1, 'чипа нет');
      assert.ok(res.preview, 'у картинки нет превью');
      assert.ok(!res.hidden, 'блок вложений скрыт');
      assert.ok(/^Вложения[\\/]\d{8}-\d{6}-скриншот\.png$/.test(res.rel), `странное имя: ${res.rel}`);
      pastedFile = path.join(WORK, res.rel);
      assert.ok(fs.existsSync(pastedFile), 'файла нет на диске');
      assert.deepStrictEqual(fs.readFileSync(pastedFile), png, 'байты картинки изменились');
    });

    // 2. Перетаскивание настоящего файла с диска: путь есть только у реального файла,
    // поэтому событие отправляем через CDP с files, а не синтетическим DataTransfer.
    await check('перетаскивание файла → подсветка поля и чип «PDF»', async () => {
      const box = await evaluate(`(() => {
        const r = document.getElementById('input').getBoundingClientRect();
        return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
      })()`);
      const data = { items: [], files: [PDF], dragOperationsMask: 1 };
      await cdp.send('Input.dispatchDragEvent', { type: 'dragEnter', x: box.x, y: box.y, data });
      await cdp.send('Input.dispatchDragEvent', { type: 'dragOver', x: box.x, y: box.y, data });
      const highlighted = await evaluate('document.body.classList.contains("dropping")');
      await cdp.send('Input.dispatchDragEvent', { type: 'drop', x: box.x, y: box.y, data });
      await sleep(900);
      const res = await evaluate(`(() => {
        const chips = [...document.querySelectorAll('#attachments .chip')];
        return {
          chips: chips.length,
          rel: chips.length > 1 ? chips[1].title : '',
          icon: chips.length > 1 ? chips[1].querySelector('.chip-icon')?.textContent : null,
          dropping: document.body.classList.contains('dropping'),
        };
      })()`);
      assert.ok(highlighted, 'поле не подсветилось при перетаскивании');
      assert.strictEqual(res.dropping, false, 'подсветка не снялась после drop');
      assert.strictEqual(res.chips, 2, 'второго чипа нет');
      assert.strictEqual(res.icon, 'PDF', 'у PDF не тот значок');
      assert.ok(/^Вложения[\\/]\d{8}-\d{6}-схема задачи\.pdf$/.test(res.rel), `странное имя: ${res.rel}`);
      assert.ok(fs.existsSync(path.join(WORK, res.rel)), 'PDF не скопирован в рабочую папку');
    });

    // 3. Отправка: модель недоступна, но пузырь пользователя и ошибка уже видны.
    await check('отправка: вместо служебного списка — миниатюра и карточка PDF, клик открывает картинку крупно', async () => {
      await evaluate(`document.getElementById('input').value = 'Проверка вложений'; document.getElementById('send').click();`);
      await sleep(2500);
      const res = await evaluate(`(() => {
        const bubble = document.querySelector('.msg.user');
        return {
          text: bubble ? bubble.querySelector('.msg-text').textContent : '',
          all: bubble ? bubble.textContent : '',
          thumb: !!bubble?.querySelector('.att-image img[src^="data:image/"]'),
          pdf: bubble?.querySelector('.att-pdf')?.textContent || '',
          chips: document.querySelectorAll('#attachments .chip').length,
        };
      })()`);
      assert.ok(/Проверка вложений/.test(res.text), 'текста пользователя нет в пузыре');
      assert.strictEqual(res.text, 'Проверка вложений', 'в тексте сообщения лишнее');
      assert.ok(!/view_image|read_pdf/.test(res.all), 'служебные подсказки видны пользователю');
      assert.ok(res.thumb, 'нет миниатюры картинки');
      assert.strictEqual(res.pdf, 'PDFсхема задачи.pdf');
      assert.strictEqual(res.chips, 0, 'чипы остались после отправки');
      const big = await evaluate(`(async () => {
        document.querySelector('.msg.user .att-image').click();
        const box = document.getElementById('lightbox');
        for (let i = 0; i < 40 && !box.open; i++) await new Promise((r) => setTimeout(r, 50));
        const out = { open: box.open, src: document.getElementById('lightbox-img').src.slice(0, 11) };
        document.getElementById('lightbox-close').click();
        return { ...out, closed: !box.open };
      })()`);
      assert.deepStrictEqual(big, { open: true, src: 'data:image/', closed: true });
      // Модель получила прежний текст: пути и чем открыть.
      const sent = await evaluate(`window.d3.history().then((h) => h[0].blocks[0].text)`);
      assert.ok(/Вложения:/.test(sent) && /view_image/.test(sent) && /read_pdf/.test(sent), sent);
      const bad = await evaluate(`Promise.all(['../home/config.json', ${JSON.stringify(PDF)}].map((p) => window.d3.viewAttachment(p))).then((r) => r.map((x) => x.ok))`);
      assert.deepStrictEqual(bad, [false, false], 'окно получило файл вне рабочей папки');
    });

    await check('ошибка модели показана, окно вернулось в рабочее состояние', async () => {
      const res = await evaluate(`(() => ({
        err: [...document.querySelectorAll('.msg.error')].map((e) => e.textContent).join(' | '),
        busy: document.body.classList.contains('busy'),
      }))()`);
      assert.ok(/Сеть недоступна|не ответила|Ошибка/i.test(res.err), `нет сообщения об ошибке: ${res.err}`);
      assert.strictEqual(res.busy, false, 'окно осталось занятым');
    });

    await check('счётчик токенов под ответом: вход, выход, кэш', async () => {
      // Переключаем окно на поддельный сервер — настоящая сеть и ключ не нужны.
      const { startFakeLlm, STREAM_CHUNKS } = require('./helpers/fake-llm');
      const fake = await startFakeLlm({ chunkDelayMs: 30 });
      try {
        const switched = await evaluate(`window.d3.setConfig({ baseUrl: ${JSON.stringify(fake.url('stream'))}, model: 'model-ok' })`);
        assert.ok(switched && switched.ok, `окно не переключилось: ${JSON.stringify(switched)}`);
        await sleep(700);

        await evaluate(`document.getElementById('input').value = 'ответь'; document.getElementById('send').click();`);
        // Ждём ответ, а не фиксированные 2,5 с: стриминг может начаться позже.
        let res = null;
        for (let i = 0; i < 40; i++) {
          await sleep(250);
          res = await evaluate(`(() => {
            const answers = [...document.querySelectorAll('#transcript .msg.assistant')];
            const metas = [...document.querySelectorAll('#transcript .msg-meta')];
            return {
              answer: answers.length ? answers[answers.length - 1].textContent : '',
              meta: metas.length ? metas[metas.length - 1].textContent : '',
            };
          })()`);
          if (res.answer) break;
        }
        const diag = JSON.stringify({ requests: fake.requests.length, ...res });
        assert.strictEqual(res.answer, STREAM_CHUNKS.join(''), `ответ модели не отрисован: ${diag}`);
        // Строка расхода — сразу под ответом, а не где-то в конце ленты.
        assert.strictEqual(
          await evaluate(`(() => {
            const a = [...document.querySelectorAll('#transcript .msg.assistant')].pop();
            return a && a.nextElementSibling ? a.nextElementSibling.className : '';
          })()`),
          'msg-tools assistant',
          'строки кнопок и расхода нет под ответом'
        );
        assert.match(res.meta, /токены: ↑ 1\s200 · ↓ 34 · кэш 900/, `строка расхода: «${res.meta}»`);
      } finally {
        await fake.close();
      }
    });

    await check('копирование: кнопки у каждого сообщения, вставка не теряет черновик, ↑ — последнее своё', async () => {
      // Буфер обмена подменён: тест не должен затирать настоящий.
      const res = await evaluate(`(async () => {
        const copied = [];
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (t) => { copied.push(t); } } });
        const box = document.getElementById('transcript');
        const last = (sel) => [...box.querySelectorAll(sel)].pop();
        last('.msg-tools.assistant .msg-tool[aria-label="Копировать сообщение"]').click();
        last('.msg-tools.user .msg-tool[aria-label="Копировать сообщение"]').click();
        await new Promise((r) => setTimeout(r, 50));
        const input = document.getElementById('input');
        input.value = 'черновик';
        last('.msg-tools.user .msg-tool[aria-label="Вставить в поле ввода"]').click();
        const reused = input.value;
        input.value = '';
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }));
        const up = input.value;
        input.value = '';
        renderHistory([{ role: 'user', blocks: [{ type: 'text', text: 'a' }] }, { role: 'assistant', blocks: [{ type: 'text', text: 'b' }] }]);
        const history = box.querySelectorAll('.msg-tools').length;
        renderHistory(await window.d3.history());
        return { copied, reused, up, history };
      })()`);
      const { STREAM_CHUNKS } = require('./helpers/fake-llm');
      assert.deepStrictEqual(res.copied, [STREAM_CHUNKS.join(''), 'ответь']);
      assert.strictEqual(res.reused, 'черновик\n\nответь');
      assert.strictEqual(res.up, 'ответь');
      assert.strictEqual(res.history, 2, 'в истории без usage нет кнопок');
    });

    await check('голос: запись → текст в место курсора; Esc отменяет; ключ в окно не попадает; камера запрещена', async () => {
      const res = await evaluate(`(async () => {
        const wait = async (f) => { for (let i = 0; i < 80 && !f(); i++) await new Promise((r) => setTimeout(r, 100)); return f(); };
        const mic = document.getElementById('mic');
        const input = document.getElementById('input');
        input.value = 'до после';
        input.setSelectionRange(2, 2);
        mic.click();
        const started = await wait(() => mic.classList.contains('on'));
        await new Promise((r) => setTimeout(r, 1500));
        mic.click();
        await wait(() => /распознанный/.test(input.value));
        const text = input.value;
        mic.click();
        await wait(() => mic.classList.contains('on'));
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        await wait(() => !mic.classList.contains('on') && !mic.disabled);
        const afterCancel = input.value;
        input.value = '';
        const camera = await navigator.mediaDevices.getUserMedia({ video: true }).then(() => 'дали', (e) => e.name);
        return { started, text, afterCancel, camera, config: JSON.stringify(await window.d3.getConfig()) };
      })()`);
      assert.ok(res.started, 'запись не началась');
      assert.strictEqual(res.text, 'до распознанный текст после');
      assert.strictEqual(res.afterCancel, res.text, 'отменённая запись изменила поле');
      assert.strictEqual(speech.length, 1, 'отменённая запись ушла на сервер');
      assert.strictEqual(speech[0].url, '/v1/audio/transcriptions');
      assert.strictEqual(speech[0].auth, 'Bearer test-voice-key');
      assert.ok(speech[0].bytes > 1000, `запись пустая: ${speech[0].bytes}`);
      assert.strictEqual(res.camera, 'NotAllowedError');
      assert.ok(!res.config.includes('test-voice-key'), 'ключ распознавания ушёл в окно');
    });

    await check('нейронный голос: не скачан — в настройках кнопка загрузки, ответ дочитывает голос Windows', async () => {
      const res = await evaluate(`(async () => {
        await saveVoice(window.d3.saveVoice({ voiceName: 'neural:irina' }));
        const get = document.getElementById('voice-get');
        const shown = { picked: document.getElementById('voice-name').value, hidden: get.hidden, label: get.textContent };
        const said = [];
        const real = speechSynthesis.speak; // вслух на компьютере разработчика не читаем
        speechSynthesis.speak = (u) => { said.push(u.text); setTimeout(() => u.onend?.(), 10); };
        const hasWindowsVoice = !!window.Voice.pickVoice(speechSynthesis.getVoices(), 'ru', '');
        const error = await new Promise((done) => {
          let failed = null;
          speakText('Раз. Два.', () => done(failed), (e) => (failed = e.message));
        });
        speechSynthesis.speak = real;
        await saveVoice(window.d3.saveVoice({ voiceName: '' }));
        return { shown, said, error, hasWindowsVoice, hiddenAfter: get.hidden };
      })()`);
      assert.deepStrictEqual(res.shown, { picked: 'neural:irina', hidden: false, label: 'Скачать голос (64 МБ)' });
      assert.match(res.error, /не скачан/);
      assert.deepStrictEqual(res.said, res.hasWindowsVoice ? ['Раз. Два.'] : []);
      assert.strictEqual(res.hiddenAfter, true);
    });

    await check('онлайн-голос: поля Azure, ключ в окно не возвращается, сбой → запасной нейронный → Windows', async () => {
      const res = await evaluate(`(async () => {
        const box = document.getElementById('voice-azure');
        const before = box.hidden;
        await saveVoice(window.d3.saveVoice({ voiceName: 'azure:ru-RU-SvetlanaNeural' }));
        const shown = !box.hidden;
        const errors = [];
        const said = [];
        const asked = [];
        const real = speechSynthesis.speak;
        speechSynthesis.speak = (u) => { said.push(u.text); setTimeout(() => u.onend?.(), 10); };
        const hasWindowsVoice = !!window.Voice.pickVoice(speechSynthesis.getVoices(), 'ru', '');
        await new Promise((done) => speakText('Раз. Два.', done, (e) => errors.push(e.message))); // ключа нет: запрос не уходит
        let n = 0;
        await new Promise((done) => window.Voice.speak('а'.repeat(300) + '. Конец.', {
          lang: 'ru', voiceName: 'azure:x', backup: 'neural:y', onEnd: done, onError: () => {},
          synth: async (name) => { asked.push(name); if (n++ !== 1) throw new Error('сбой'); return { samples: new Float32Array(100), sampleRate: 24000 }; },
        }));
        speechSynthesis.speak = real;
        document.getElementById('voice-azure-key').value = 'test-azure-key';
        document.getElementById('voice-azure-region').value = 'West Europe';
        await document.getElementById('voice-azure-save').onclick();
        const config = JSON.stringify(await window.d3.getConfig());
        const field = document.getElementById('voice-azure-key').value;
        const region = document.getElementById('voice-azure-region').value;
        // Общая «Сохранить» не теряет введённый ключ; ошибка оставляет окно настроек открытым.
        await window.d3.saveVoice({ azureKey: '', azureRegion: '' });
        await openSettings('voice');
        document.getElementById('voice-azure-key').value = 'test-azure-key';
        document.getElementById('voice-azure-region').value = 'a.b';
        const save = () => document.getElementById('save-settings').onclick(new Event('click'));
        await save();
        const keptOpen = document.getElementById('settings').open;
        document.getElementById('voice-azure-region').value = 'francecentral';
        await save();
        const viaMain = { open: document.getElementById('settings').open, ...(await window.d3.getConfig()).voice };
        const other = await window.d3.say('azure:ru-RU-DmitryNeural', 'текст'); // не выбран — в сеть нельзя
        await saveVoice(window.d3.saveVoice({ voiceName: '', azureKey: '', azureRegion: '' }));
        return { before, shown, errors, said, asked, hasWindowsVoice, config, field, region, other, keptOpen, viaMain, after: box.hidden };
      })()`);
      assert.deepStrictEqual([res.before, res.shown, res.after], [true, true, true]);
      assert.match(res.errors.join(), /задайте ключ/);
      assert.deepStrictEqual(res.asked.slice(0, 3), ['azure:x', 'neural:y', 'neural:y']);
      if (res.hasWindowsVoice) assert.ok(res.said[0] === 'Раз. Два.' && /Конец/.test(res.said.at(-1)), JSON.stringify(res.said));
      assert.ok(!res.config.includes('test-azure-key'), 'ключ Azure ушёл в окно');
      assert.strictEqual(res.field, '');
      assert.strictEqual(res.region, 'westeurope');
      assert.strictEqual(res.other.ok, false);
      assert.strictEqual(res.keptOpen, true, 'ошибка региона пропала вместе с окном');
      assert.deepStrictEqual([res.viaMain.open, res.viaMain.hasAzureKey, res.viaMain.azureRegion], [false, true, 'francecentral']);
    });

    // Кроп view_image — настоящий nativeImage в главном процессе: картинка 40×30,
    // левая половина красная, правая синяя; модель просит правую половину.
    await check('view_image region: nativeImage вырезает фрагмент, увеличивает, за краем — ошибка', async () => {
      fs.writeFileSync(path.join(WORK, 'crop.png'), pngBytes(40, 30, (x) => (x < 20 ? [220, 0, 0] : [0, 0, 220])));
      const { startFakeLlm } = require('./helpers/fake-llm');
      const fake = await startFakeLlm({ chunkDelayMs: 20 });
      try {
        const switched = await evaluate(`window.d3.setConfig({ baseUrl: ${JSON.stringify(fake.url('stream'))}, model: 'model-ok' })`);
        assert.ok(switched && switched.ok, `окно не переключилось: ${JSON.stringify(switched)}`);
        await sleep(700);

        const ask = async (text) => {
          const before = await evaluate(`document.querySelectorAll('#transcript .tool').length`);
          await evaluate(`document.getElementById('input').value = ${JSON.stringify(text)}; document.getElementById('send').click();`);
          for (let i = 0; i < 40; i++) {
            await sleep(250);
            const st = await evaluate(`({ n: document.querySelectorAll('#transcript .tool').length, busy: document.body.classList.contains('busy') })`);
            if (st.n > before && !st.busy) break;
          }
        };

        // 1) Правая половина: 20×30 → увеличение ×3 → 60×90, и в ней только синий.
        await ask('обрежь картинку');
        const res = await evaluate(`(async () => {
          const card = [...document.querySelectorAll('#transcript .tool')].pop();
          const img = card && card.querySelector('.tool-image');
          if (!img) return { status: card ? card.querySelector('.tool-status').textContent : 'нет карточки', out: card ? card.querySelector('.tool-output').textContent : '' };
          if (!img.complete) await new Promise((r) => (img.onload = r));
          const c = document.createElement('canvas');
          c.width = img.naturalWidth;
          c.height = img.naturalHeight;
          const g = c.getContext('2d');
          g.drawImage(img, 0, 0);
          const px = (x, y) => [...g.getImageData(x, y, 1, 1).data.slice(0, 3)];
          return {
            status: card.querySelector('.tool-status').textContent,
            out: card.querySelector('.tool-output').textContent,
            w: img.naturalWidth,
            h: img.naturalHeight,
            corners: [px(1, 1), px(img.naturalWidth - 2, 1), px(1, img.naturalHeight - 2), px(img.naturalWidth - 2, img.naturalHeight - 2)],
          };
        })()`);
        assert.strictEqual(res.status, 'готово', `инструмент: ${res.status} — ${res.out}`);
        assert.deepStrictEqual([res.w, res.h], [60, 90], 'размер вырезки не 60×90');
        for (const [r, g, b] of res.corners) assert.ok(b > 150 && r < 60 && g < 60, `в вырезке не только синий: ${JSON.stringify(res.corners)}`);
        assert.ok(/фрагмент x=20, y=0, 20×30 из картинки 40×30/.test(res.out) && /увеличен до 60×90/.test(res.out), res.out);
        const sent = fake.requests.find((r) => r.images.length);
        assert.ok(sent, 'модели картинка не ушла');
        const png = Buffer.from(sent.images[0].split(',')[1], 'base64');
        assert.deepStrictEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [60, 90], 'модели ушла не вырезка');

        // 2) Region за краем: ошибка инструмента с настоящим размером картинки.
        await ask('обрежь за краем');
        const bad = await evaluate(`(() => {
          const card = [...document.querySelectorAll('#transcript .tool')].pop();
          return { status: card.querySelector('.tool-status').textContent, out: card.querySelector('.tool-output').textContent };
        })()`);
        assert.strictEqual(bad.status, 'ошибка', `region за краем не дал ошибку: ${bad.out}`);
        assert.ok(/она 40×30 px/.test(bad.out), bad.out);

        // 3) Страница скана PDF: canvas работает и внутри Electron.
        const draw = 'q 612 0 0 792 0 0 cm /I Do Q';
        fs.writeFileSync(path.join(WORK, 'scan.pdf'), [
          '%PDF-1.4', '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj', '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj',
          '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /XObject << /I 5 0 R >> >> /Contents 4 0 R >>\nendobj',
          `4 0 obj\n<< /Length ${draw.length} >>\nstream\n${draw}\nendstream\nendobj`,
          '5 0 obj\n<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /ASCIIHexDecode /Length 7 >>\nstream\n0000DC>\nendstream\nendobj',
          'trailer\n<< /Size 6 /Root 1 0 R >>\n%%EOF\n',
        ].join('\n'));
        await ask('вызови {"name": "view_image", "input": {"path": "scan.pdf", "page": 1}}');
        const page = await evaluate(`(async () => {
          const card = [...document.querySelectorAll('#transcript .tool')].pop();
          const img = card.querySelector('.tool-image');
          const out = card.querySelector('.tool-output').textContent;
          if (!img) return { out };
          if (!img.complete) await new Promise((r) => (img.onload = r));
          const c = document.createElement('canvas');
          c.width = img.naturalWidth;
          c.height = img.naturalHeight;
          c.getContext('2d').drawImage(img, 0, 0);
          return { out, w: c.width, h: c.height, px: [...c.getContext('2d').getImageData(600, 800, 1, 1).data.slice(0, 3)] };
        })()`);
        assert.deepStrictEqual([page.w, page.h, page.px], [1236, 1600, [0, 0, 220]], page.out);
      } finally {
        await fake.close();
      }
    });

    // Переименование сессии в списке. Пункт «Переименовать…» — в нативном меню
    // правого клика, CDP его не нажмёт; поле открываем той же startRename(), что и меню.
    await check('переименование в списке: Enter сохраняет в журнал, пустое — нельзя, Esc — отмена', async () => {
      const sessionsDir = path.join(HOME, 'sessions');
      const open = async () =>
        evaluate(`(async () => {
          const list = await window.d3.listSessions();
          const s = list[0];
          const btn = document.querySelector('#sessions .session[data-id="' + s.id + '"]');
          startRename(btn, s);
          return { id: s.id, field: !!document.querySelector('#sessions .session-rename'), focused: document.activeElement?.className };
        })()`);
      const key = (k, value) =>
        evaluate(`(() => {
          const f = document.querySelector('#sessions .session-rename');
          if (${JSON.stringify(value)} !== null) f.value = ${JSON.stringify(value)};
          f.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(k)}, bubbles: true }));
        })()`);

      // 1) Ввести имя и Enter.
      const first = await open();
      assert.ok(first.field && first.focused === 'session-rename', `поле не открылось: ${JSON.stringify(first)}`);
      await key('Enter', 'Окно: моё имя');
      await sleep(500);
      const after = await evaluate(`(() => {
        const b = document.querySelector('#sessions .session[data-id="${first.id}"]');
        return { label: b ? b.textContent : null, tip: b ? b.title : '', field: !!document.querySelector('#sessions .session-rename') };
      })()`);
      assert.strictEqual(after.label, 'Окно: моё имя', `в списке: ${after.label}`);
      assert.ok(!after.field, 'поле не закрылось');
      assert.ok(after.tip.includes(first.id), 'при наведении нет id');
      const journal = fs.readFileSync(path.join(sessionsDir, `${first.id}.jsonl`), 'utf8');
      assert.ok(journal.includes('"name":"Окно: моё имя","source":"manual"'), 'имя не записано в журнал');

      // 2) Пустое имя: поле остаётся и подсвечено, журнал не меняется; Esc — отмена.
      await open();
      await key('Enter', '   ');
      await sleep(300);
      const empty = await evaluate(`(() => {
        const f = document.querySelector('#sessions .session-rename');
        return { field: !!f, invalid: f ? f.classList.contains('invalid') : false };
      })()`);
      assert.ok(empty.field && empty.invalid, `пустое имя: ${JSON.stringify(empty)}`);
      await key('Escape', null);
      await sleep(400);
      const label = await evaluate(`document.querySelector('#sessions .session[data-id="${first.id}"]')?.textContent`);
      assert.strictEqual(label, 'Окно: моё имя', 'после Esc имя изменилось');
      assert.strictEqual(fs.readFileSync(path.join(sessionsDir, `${first.id}.jsonl`), 'utf8'), journal, 'журнал изменился от пустого имени или Esc');
    });

    // Профили провайдеров (Пункт 11): форма → выбор в списке → следующий запрос уходит
    // на новый сервер без заголовка ключа, счётчик токенов виден; недоступный профиль
    // не включается, прежний остаётся. Ключ профиля в окно не попадает.
    await check('профили: добавить и выбрать в окне, запрос без ключа, счётчик; недоступный — не включается', async () => {
      const { startFakeLlm } = require('./helpers/fake-llm');
      const local = await startFakeLlm({ chunkDelayMs: 20, models: ['local-model'] });
      const closedPort = await new Promise((resolve) => {
        const srv = require('node:net').createServer().listen(0, '127.0.0.1', () => {
          const { port } = srv.address();
          srv.close(() => resolve(port));
        });
      });
      const waitStatus = async () => {
        for (let i = 0; i < 40; i++) {
          await sleep(150);
          const st = await evaluate(`({ text: document.getElementById('prov-status').textContent, cls: document.getElementById('prov-status').className, disabled: document.getElementById('prov-active').disabled })`);
          if (!st.disabled && !/Проверяю|Переключаю/.test(st.text)) return st;
        }
        throw new Error('статус профиля не обновился');
      };
      const addProfile = async (p) =>
        evaluate(`(async () => {
          document.getElementById('prov-add').open = true;
          document.getElementById('prov-name').value = ${JSON.stringify(p.name)};
          document.getElementById('prov-provider').value = 'openai';
          document.getElementById('prov-baseurl').value = ${JSON.stringify(p.baseUrl)};
          document.getElementById('prov-model').value = ${JSON.stringify(p.model)};
          document.getElementById('prov-key').value = ${JSON.stringify(p.apiKey || '')};
          document.getElementById('prov-add-btn').click();
          await new Promise((r) => setTimeout(r, 400));
          const opt = [...document.getElementById('prov-active').options].find((o) => o.textContent.startsWith(${JSON.stringify(p.name)}));
          return { id: opt ? opt.value : null, err: document.getElementById('prov-error').hidden ? '' : document.getElementById('prov-error').textContent };
        })()`);
      const choose = async (id) =>
        evaluate(`(() => { const s = document.getElementById('prov-active'); s.value = ${JSON.stringify(id)}; s.dispatchEvent(new Event('change')); })()`);
      try {
        await evaluate(`openSettings('profiles')`);
        await sleep(300);

        // 1) Добавить локальный профиль без ключа и выбрать его.
        const added = await addProfile({ name: 'Локальная модель', baseUrl: local.url('stream'), model: 'local-model' });
        assert.ok(added.id && !added.err, `профиль не добавлен: ${JSON.stringify(added)}`);
        await choose(added.id);
        const st = await waitStatus();
        assert.ok(/prov-ok/.test(st.cls) && /Локальная модель/.test(st.text), `профиль не включился: ${st.text}`);
        assert.ok((await evaluate(`document.getElementById('model-badge').textContent`)).startsWith('Локальная модель · local-model'), 'шапка не показывает профиль');

        // 2) Следующий запрос — на новый сервер, без Authorization; счётчик токенов виден.
        await evaluate(`document.getElementById('settings').close()`);
        await evaluate(`document.getElementById('input').value = 'ответь через профиль'; document.getElementById('send').click();`);
        let meta = '';
        for (let i = 0; i < 40 && !meta; i++) {
          await sleep(250);
          meta = await evaluate(`(() => { const m = [...document.querySelectorAll('#transcript .msg-meta')].pop(); return m && !document.body.classList.contains('busy') ? m.textContent : ''; })()`);
        }
        assert.strictEqual(local.requests.length, 1, `запросов к профилю: ${local.requests.length}`);
        assert.deepStrictEqual([local.requests[0].model, local.requests[0].authorization], ['local-model', null], 'ушёл заголовок ключа или не та модель');
        assert.match(meta, /токены: ↑ 1\s200 · ↓ 34 · кэш 900/, `строка расхода: «${meta}»`);

        // 3) Недоступный профиль (с ключом): не включается, прежний остаётся; ключ не в окне.
        await evaluate(`openSettings('profiles')`);
        await sleep(300);
        const dead = await addProfile({ name: 'Не запущен', baseUrl: `http://127.0.0.1:${closedPort}/v1`, model: 'x', apiKey: 'sk-window-secret' });
        assert.ok(dead.id, 'второй профиль не добавлен');
        await choose(dead.id);
        const st2 = await waitStatus();
        assert.ok(/prov-err/.test(st2.cls) && /Профиль не включён: Сервер не отвечает/.test(st2.text), `нет понятной ошибки: ${st2.text}`);
        assert.strictEqual(await evaluate(`document.getElementById('prov-active').value`), added.id, 'в списке остался недоступный профиль');
        assert.ok((await evaluate(`document.getElementById('model-badge').textContent`)).startsWith('Локальная модель'), 'шапка сменилась');
        const saved = JSON.parse(fs.readFileSync(path.join(HOME, 'config.json'), 'utf8'));
        assert.strictEqual(saved.activeProfile, added.id, 'активным стал недоступный профиль');
        assert.ok(JSON.stringify(saved.profiles).includes('sk-window-secret'), 'ключ не сохранён в config.json');
        const inWindow = await evaluate(`(async () => document.body.innerHTML.includes('sk-window-secret') || JSON.stringify(await window.d3.getConfig()).includes('sk-window-secret'))()`);
        assert.strictEqual(inWindow, false, 'ключ профиля попал в окно');
        await evaluate(`document.getElementById('settings').close()`);
      } finally {
        await local.close();
      }
    });

    // Опасные команды в yolo: модель просит, окно показывает карточку с причиной; отказ — команда не выполнена.
    await check('yolo: карточка показывает расшифровку -EncodedCommand, Start-Process и потерю правок git, путь наружу', async () => {
      const { startFakeLlm } = require('./helpers/fake-llm');
      const llm = await startFakeLlm({ chunkDelayMs: 20 });
      const before = await evaluate('window.d3.getConfig().then((c) => ({ mode: c.permissionMode, active: c.activeProfile, profiles: c.profiles.map((p) => p.id) }))');
      const marker = path.join(WORK, 'marker.txt');
      fs.writeFileSync(marker, 'цел');
      const encoded = Buffer.from('Remove-Item marker.txt', 'utf16le').toString('base64');
      try {
        const id = await evaluate(`(async () => {
          await window.d3.setConfig({ permissionMode: 'yolo' });
          openSettings('profiles');
          await new Promise((r) => setTimeout(r, 300));
          document.getElementById('prov-add').open = true;
          document.getElementById('prov-name').value = 'Cards';
          document.getElementById('prov-provider').value = 'openai';
          document.getElementById('prov-baseurl').value = ${JSON.stringify(llm.url('stream'))};
          document.getElementById('prov-model').value = 'model-ok';
          document.getElementById('prov-key').value = '';
          document.getElementById('prov-add-btn').click();
          await new Promise((r) => setTimeout(r, 400));
          const s = document.getElementById('prov-active');
          s.value = [...s.options].find((o) => o.textContent.startsWith('Cards')).value;
          s.dispatchEvent(new Event('change'));
          return s.value;
        })()`);
        for (let i = 0; i < 40; i++) {
          await sleep(150);
          if (JSON.parse(fs.readFileSync(path.join(HOME, 'config.json'), 'utf8')).activeProfile === id) break;
        }
        await evaluate("document.getElementById('settings').close()");
        for (const [command, reason] of [
          [`powershell -enc ${encoded}`, /Удаление файлов[\s\S]*Закодированная команда[\s\S]*• Remove-Item marker\.txt/],
          ['powershell -c "Start-Process notepad"', /Запуск отдельного процесса[\s\S]*• Start-Process notepad/],
          ['git reset --hard', /Потеря незакоммиченных правок[\s\S]*• git reset --hard/],
          [process.platform === 'win32' ? 'type ..\\far.txt' : 'cat ../far.txt', /за пределы рабочей папки[\s\S]*• .*far\.txt/],
        ]) {
          const text = `вызови ${JSON.stringify({ name: 'run_command', input: { command } })}`;
          await evaluate(`document.getElementById('input').value = ${JSON.stringify(text)}; document.getElementById('send').click();`);
          let card = null;
          for (let i = 0; i < 40 && !card; i++) {
            await sleep(150);
            card = await evaluate("(() => { const c = document.querySelector('.perm'); return c && { reason: c.querySelector('.perm-reason')?.textContent || '', buttons: c.querySelectorAll('button').length }; })()");
          }
          assert.ok(card, `нет карточки: ${command}`);
          assert.match(card.reason, reason);
          assert.strictEqual(card.buttons, 2, '«Разрешать всегда» здесь не предлагается');
          if (process.env.D3M3NK0_SHOT_DIR) {
            const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
            fs.writeFileSync(path.join(process.env.D3M3NK0_SHOT_DIR, `card-${command.split(' ')[1].replace(/\W/g, '')}.png`), Buffer.from(shot.data, 'base64'));
          }
          await evaluate("document.querySelector('.perm button').click()"); // первая — «Отклонить»
          for (let i = 0; i < 40 && (await evaluate("document.body.classList.contains('busy') || !!document.querySelector('.perm')")); i++) await sleep(150);
        }
        assert.strictEqual(fs.readFileSync(marker, 'utf8'), 'цел', 'отклонённая команда выполнилась');
      } finally {
        await evaluate(`window.d3.setConfig({ permissionMode: ${JSON.stringify(before.mode)} })`);
        await llm.close();
      }
    });

    await check('язык: RU → FR → EN → RU в шапке — кнопки, подсказки, меню, история и config.json', async () => {
      const ui = () =>
        evaluate(`({
          send: document.getElementById('send').textContent,
          placeholder: document.getElementById('input').placeholder,
          newSession: document.getElementById('new-session').textContent,
          settingsTab: document.querySelector('[data-tab="work"] .nav-title').textContent,
          lang: document.documentElement.lang,
          bubbles: [...document.querySelectorAll('#transcript .msg.info')].map((n) => n.textContent),
        })`);
      const pick = async (lang) => {
        await evaluate(`(async () => {
          const s = document.getElementById('lang-switch');
          s.value = '${lang}';
          await s.onchange();
        })()`);
        return ui();
      };
      const fr = await pick('fr');
      assert.deepStrictEqual([fr.send, fr.newSession, fr.settingsTab, fr.lang], ['Envoyer', '+ Nouvelle session', 'Travail et accès', 'fr']);
      assert.match(fr.placeholder, /^Décrivez la tâche/);
      assert.ok(fr.bubbles.includes('Langue : Français'), fr.bubbles.join(' | '));
      assert.strictEqual(JSON.parse(fs.readFileSync(path.join(HOME, 'config.json'), 'utf8')).language, 'fr', 'язык не сохранён');
      // Все разделы настроек (и скрытые) — без русского текста, кроме названия языка «Русский»
      // и данных пользователя: имена профилей из проверки выше («Локальная модель», «Не запущен»).
      const leftovers = await evaluate(`(async () => {
        await openSettings('appearance');
        const d = document.getElementById('settings');
        const texts = [d.textContent, ...[...d.querySelectorAll('[placeholder],[title],[aria-label]')]
          .flatMap((n) => ['placeholder', 'title', 'aria-label'].map((a) => n.getAttribute(a) || ''))];
        d.close();
        return texts.join('\\n').replace(/Русский|[ЛН]?(Локальная модель|Не запущен)/g, '').match(/[А-Яа-яЁё][^\\n]{0,40}/g) || [];
      })()`);
      assert.deepStrictEqual(leftovers, [], 'русский текст в настройках на французском: ' + JSON.stringify(leftovers));
      const en = await pick('en');
      assert.deepStrictEqual([en.send, en.newSession, en.settingsTab], ['Send', '+ New session', 'Work and access']);
      const ru = await pick('ru');
      assert.deepStrictEqual([ru.send, ru.newSession, ru.settingsTab, ru.lang], ['Отправить', '+ Новая сессия', 'Работа и доступ', 'ru']);
    });

    // Защита окна: чужая страница на месте нашей получила бы window.d3.
    await check('окно: песочница включена, страница не уходит, новых окон нет, ссылки — в браузер', async () => {
      const inspector = appLog.match(/Debugger listening on (ws:\/\/\S+)/)?.[1];
      assert.ok(inspector, 'нет отладчика главного процесса');
      mainCdp = await connect(inspector);
      const inMain = async (body) => {
        const res = await mainCdp.send('Runtime.evaluate', {
          expression: `(() => { const { BrowserWindow, shell } = process.mainModule.require('electron'); ${body} })()`,
          returnByValue: true,
        });
        if (res.exceptionDetails) throw new Error(`главный процесс: ${res.exceptionDetails.exception?.description}`);
        return res.result.value;
      };
      // Браузер подменён: тест не открывает вкладок на компьютере разработчика.
      await inMain('globalThis.opened = []; shell.openExternal = async (u) => { opened.push(u); };');
      const prefs = await inMain('const p = BrowserWindow.getAllWindows()[0].webContents.getLastWebPreferences(); return { sandbox: p.sandbox, contextIsolation: p.contextIsolation, nodeIntegration: p.nodeIntegration };');
      assert.deepStrictEqual(prefs, { sandbox: true, contextIsolation: true, nodeIntegration: false });

      // Куда страницу пытаются увести: локальный сервер считает запросы.
      const hits = [];
      const away = require('node:http').createServer((req, res) => {
        hits.push(req.url);
        res.end('<title>чужая</title>');
      });
      await new Promise((r) => away.listen(0, '127.0.0.1', r));
      const url = `http://127.0.0.1:${away.address().port}`;
      const other = require('node:url').pathToFileURL(path.join(TMP, 'other.html')).href;
      fs.writeFileSync(path.join(TMP, 'other.html'), '<title>чужая</title>');
      try {
        await evaluate('window.samePage = true');
        const own = await evaluate('location.href');
        for (const code of [
          `location.href = '${url}/assign'`,
          `location.href = ${JSON.stringify(other)}`,
          `(() => { const a = document.createElement('a'); a.href = '${url}/link'; a.onclick = (e) => e.stopPropagation(); document.body.append(a); a.click(); a.remove(); })()`,
          `(() => { const f = document.createElement('form'); f.action = '${url}/form'; document.body.append(f); f.submit(); f.remove(); })()`,
        ]) {
          await evaluate(`${code}; undefined`);
          await sleep(300);
          assert.strictEqual(await evaluate('location.href'), own, code);
          assert.strictEqual(await evaluate('window.samePage'), true, `страница перезагрузилась: ${code}`);
        }
        assert.strictEqual(await evaluate(`window.open('${url}/open') === null`), true, 'window.open вернул окно');
        assert.strictEqual(await evaluate(`window.open('about:blank') === null`), true, 'window.open вернул пустое окно');

        // Настоящие клики: ссылка из ответа модели и обычная ссылка интерфейса.
        await evaluate(`(() => {
          const box = document.createElement('div');
          box.id = 'guard-links';
          box.style.cssText = 'position:fixed;left:20px;top:20px;z-index:99999;background:#fff;padding:10px';
          window.Markdown.renderMarkdownInto(box, '[модель](${url}/model)', mdHooks);
          const a = document.createElement('a');
          a.href = '${url}/ui';
          a.textContent = 'интерфейс';
          box.append(a);
          document.body.append(box);
        })()`);
        for (const [i, button] of [[0, 'left'], [1, 'left'], [0, 'middle'], [1, 'middle']]) {
          const at = await evaluate(`(() => { const r = document.querySelectorAll('#guard-links a')[${i}].getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
          for (const type of ['mousePressed', 'mouseReleased']) {
            await cdp.send('Input.dispatchMouseEvent', { type, ...at, button, clickCount: 1 });
          }
          await sleep(200);
        }
        await evaluate(`document.getElementById('guard-links').remove()`);
        assert.deepStrictEqual(await inMain('return opened;'), ['/model', '/ui', '/model', '/ui'].map((p) => url + p));
        assert.strictEqual(await inMain('return BrowserWindow.getAllWindows().length;'), 1, 'открылось новое окно');
        assert.strictEqual(await evaluate('location.href'), own);
        assert.deepStrictEqual(hits, [], 'запрос к чужому адресу ушёл');
      } finally {
        away.closeAllConnections();
        away.close();
      }
    });

    await check('режим создателя: вложение ложится в копию и видно и в нём, и после выключения', async () => {
      const copy = path.join(TMP, 'creator-copy');
      fs.mkdirSync(copy, { recursive: true });
      fs.writeFileSync(path.join(copy, 'package.json'), JSON.stringify({ name: 'd3m3nk0' }));
      const inCopy = path.join(copy, 'свой.txt');
      fs.writeFileSync(inCopy, 'x');
      const before = fs.readdirSync(path.join(WORK, 'Вложения')).length;
      const res = await evaluate(`(async () => {
        const on = await window.d3.setConfig({ creatorMode: true, creatorRepo: ${JSON.stringify(copy)} });
        const shot = await window.d3.attachBytes('копия.png', Uint8Array.from(atob(${JSON.stringify(png.toString('base64'))}), (c) => c.charCodeAt(0)));
        const own = await window.d3.attachFile(${JSON.stringify(inCopy)});
        const seen = await window.d3.viewAttachment(shot.rel);
        const off = await window.d3.setConfig({ creatorMode: false });
        const later = await window.d3.viewAttachment(shot.rel);
        const bad = await window.d3.viewAttachment('../home/config.json');
        return { on: on.ok, off: off.ok, abs: shot.abs, own: own.rel, seen: seen.ok, later: later.ok, bad: bad.ok };
      })()`);
      assert.ok(res.abs?.startsWith(path.join(copy, 'Вложения')), `вложение не в копии: ${res.abs}`);
      assert.ok(fs.existsSync(res.abs), 'файла нет на диске');
      assert.deepStrictEqual({ ...res, abs: '' }, { on: true, off: true, abs: '', own: 'свой.txt', seen: true, later: true, bad: false });
      assert.strictEqual(fs.readdirSync(path.join(WORK, 'Вложения')).length, before, 'файл попал и в обычную рабочую папку');
    });

    await check('в консоли окна нет ошибок (CSP, обработчики)', async () => {
      const errors = cdp.events
        .filter((e) => e.method === 'Runtime.exceptionThrown' || (e.method === 'Log.entryAdded' && e.params.entry.level === 'error'))
        .map((e) => (e.params.exceptionDetails?.exception?.description || e.params.entry?.text || '').split('\n')[0])
        .filter(Boolean);
      assert.deepStrictEqual(errors, []);
    });

    const failed = results.filter((ok) => !ok).length;
    if (failed) {
      // Снимок окна помогает понять, что было на экране в момент падения.
      try {
        const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
        const file = path.join(TMP, 'window.png');
        fs.writeFileSync(file, Buffer.from(shot.data, 'base64'));
        console.log(`снимок окна: ${file}`);
      } catch {
        // без снимка отчёт всё равно есть
      }
    }
    console.log(`\n${results.length - failed}/${results.length} проверок окна пройдено`);
    return failed === 0;
  } finally {
    clearTimeout(watchdog);
    cdp?.close();
    mainCdp?.close();
    killApp(child);
    await sleep(500);
    // Временные файлы убираем: рабочая папка теста никому больше не нужна.
    try {
      fs.rmSync(TMP, { recursive: true, force: true });
    } catch {
      // на Windows файл мог остаться заблокированным — не повод падать
    }
  }
}

if (process.env.D3M3NK0_NO_GUI) {
  console.log('пропущено: D3M3NK0_NO_GUI=1 (нужен рабочий стол для окна Electron)');
  process.exit(0);
}

main().then(
  (ok) => process.exit(ok ? 0 : 1),
  (e) => {
    console.log(`FAIL проверка окна: ${e.message}`);
    process.exit(2);
  }
);
