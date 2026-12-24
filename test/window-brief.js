'use strict';

/**
 * Сводка дня в настоящем окне: раз в день, смена даты, дела и чаты, закрыть и открыть из
 * палитры, «Обсудить с агентом», пустой день, маленькое окно, языки, выключатель.
 * Нужен рабочий стол, D3M3NK0_NO_GUI=1 — пропустить. D3M3NK0_TEST_SHOTS — папка для снимков.
 *
 *   node test/window-brief.js
 */

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert');
const { withWindow, sleep } = require('./helpers/window');
const { startFakeLlm } = require('./helpers/fake-llm');

const SHOTS = process.env.D3M3NK0_TEST_SHOTS;
const BRIEF = `document.querySelector('.start .brief')`;
const HELLO = `document.querySelector('.start .brief-hello')?.textContent`;
const EVIL = '<img src=x onerror="window.pwned=1"> сопромат';

function files({ home, work }) {
  const dir = path.join(home, 'sessions');
  fs.mkdirSync(dir, { recursive: true });
  const text = (role, s) => ({ kind: 'message', message: { role, blocks: [{ type: 'text', text: s }] } });
  const chat = (id, name, outcome, hours, agent) => {
    const ts = Date.now() - hours * 3600000;
    const entries = [text('user', name), { kind: 'meta', meta: { name } }, { kind: 'meta', meta: { workdir: work, ...(agent && { agent }) } }, text('assistant', 'часть ответа'), { kind: 'turn', outcome }];
    fs.writeFileSync(path.join(dir, `${id}.jsonl`), entries.map((entry) => `${JSON.stringify({ ts, entry })}\n`).join(''));
  };
  chat('stopped', EVIL, 'stopped', 1);
  chat('foreign', 'Чертёж рамы', 'ask', 2, 'a-two');
  chat('finished', 'Законченный чат', 'done', 0.5);
  const day = 86400000;
  const task = (id, s, at) => ({ id, text: s, at: new Date(at).toISOString(), rule: null, snooze: null, told: null, done: null, created: new Date(Date.now() - 9 * day).toISOString() });
  const tonight = new Date().setHours(23, 59, 0, 0);
  const items = [task(1, EVIL, Date.now() - 2 * day), task(2, 'сдать отчёт', Date.now() - day), task(3, 'позвонить в банк', tonight), task(4, 'завтрашнее', tonight + day)];
  fs.writeFileSync(path.join(home, 'tasks.json'), JSON.stringify({ next: 5, items }));
}

async function main() {
  const fake = await startFakeLlm({ chunkDelayMs: 5 });
  const config = { baseUrl: fake.url('stream'), agents: [{ id: 'a-two', name: 'Инженер' }], activeAgent: null };
  return withWindow({ title: 'сводка дня', config, prepare: files, timeoutMs: 150000 }, async ({ evaluate, until, check, shot, home, page }) => {
    const names = (group) => evaluate(`[...document.querySelectorAll('.brief [data-group="${group}"] .brief-name')].map((n) => n.textContent)`);
    const act = (key) => evaluate(`document.querySelector('.brief [data-key="${key}"]').click()`);
    const button = (name) => evaluate(`document.querySelector('.brief [data-act="${name}"]').click()`);
    const newChat = async () => {
      await evaluate(`newChatIn(null)`);
      await until(onStart);
      await sleep(250);
    };
    const onStart = `document.body.classList.contains('starting')`;
    const palette = async () => {
      await evaluate(`openCommands()`);
      await evaluate(`runCommand('act:brief')`);
      await until(BRIEF);
    };
    /** Часы окна: сдвиг в днях от настоящих. */
    const shiftDays = (n) => evaluate(`(() => {
      const Real = window.RealDate ||= Date;
      const shift = ${n} * 86400000;
      window.Date = class extends Real {
        constructor(...a) { if (a.length) super(...a); else super(Real.now() + shift); }
        static now() { return Real.now() + shift; }
      };
    })()`);
    const size = (width, height) => page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    const look = (key, value) => evaluate(`window.Look.set('${key}', '${value}') && undefined`);
    const snap = async (name) => {
      if (!SHOTS) return;
      await sleep(450);
      await shot(path.join(SHOTS, `brief-${name}.png`));
    };

    await check('первое открытие за день: приветствие, дела, незаконченные чаты и чей чат; разметка — текстом', async () => {
      await until(BRIEF);
      assert.match(await evaluate(HELLO), /^(Доброе утро|Добрый день|Добрый вечер)!$/);
      assert.deepStrictEqual([await names('overdue'), await names('today'), await names('chats')], [[EVIL, 'сдать отчёт'], ['позвонить в банк'], [EVIL, 'Чертёж рамы']]);
      const notes = await evaluate(`[...document.querySelectorAll('.brief [data-group=chats] .brief-note')].map((n) => n.textContent)`);
      assert.match(notes[0], / · ответ прерван$/);
      assert.strictEqual(notes[1], 'Инженер · агент ждал вашего решения');
      assert.deepStrictEqual(await evaluate(`[!!window.pwned, !!${BRIEF}.querySelector('img'), window.d3.getConfig().then((c) => c.reminders)].slice(0, 2)`), [false, false]);
      assert.strictEqual(await evaluate(`window.d3.getConfig().then((c) => c.reminders)`), false);
      assert.match(await evaluate(`${BRIEF}.textContent`), /Напоминания выключены/);
    });

    await check('вид: темы, зима, 900×600 — поле ввода на месте, список прокручивается', async () => {
      const fits = async (label, wantCat = true) => assert.deepStrictEqual(await evaluate(`(() => {
        const box = document.querySelector('.composer').getBoundingClientRect();
        const send = document.getElementById('send').getBoundingClientRect();
        const brief = ${BRIEF}.getBoundingClientRect();
        const cat = document.querySelector('.start-cat').getBoundingClientRect();
        const bar = document.getElementById('statusbar').getBoundingClientRect();
        return { composer: box.bottom <= bar.top && box.top >= Math.min(brief.bottom, document.getElementById('transcript').getBoundingClientRect().bottom), send: document.elementFromPoint(send.x + 5, send.y + 5)?.closest('#send') !== null, brief: brief.height >= 90, cat: !${wantCat} || cat.top >= document.querySelector('header').getBoundingClientRect().bottom - 1 };
      })()`), { composer: true, send: true, brief: true, cat: true }, label);
      await look('winter', 'off');
      for (const theme of ['dark', 'light']) {
        await look('theme', theme);
        await snap(theme);
        await fits(theme);
      }
      await look('winter', 'always');
      await snap('light-winter');
      await look('theme', 'dark');
      await size(900, 600);
      await sleep(200);
      await fits('900×600, зима');
      await snap('small-dark-winter');
      await look('winter', 'off');
      await look('theme', 'light');
      await evaluate(`input.value = 'а\\n'.repeat(12); input.dispatchEvent(new Event('input', { bubbles: true }))`);
      await fits('900×600, длинный черновик', false); // места совсем нет: ленту можно прокрутить, кот бывает выше края
      await evaluate(`input.value = ''; input.dispatchEvent(new Event('input', { bubbles: true }))`);
      await snap('small-light');
      await page.send('Emulation.clearDeviceMetricsOverride');
    });

    await check('«Обсудить с агентом»: текст в поле ввода, не отправлен; чужих чатов в нём нет; второй раз не дублирует', async () => {
      await evaluate(`input.value = 'моё'`);
      await button('discuss');
      await button('discuss');
      const text = await evaluate(`input.value`);
      assert.ok(text.startsWith('моё ') && text.includes('сдать отчёт') && text.includes('позвонить в банк') && text.includes('ответ прерван'), text);
      assert.ok(!text.includes('Чертёж рамы'), text);
      assert.strictEqual(text.split('Помоги спланировать').length, 2);
      assert.deepStrictEqual(await evaluate(`[busy, document.querySelectorAll('.msg.user').length]`), [false, 0]);
      assert.strictEqual(fake.requests?.length || 0, 0);
      await evaluate(`input.value = ''`);
    });

    await check('дело: отметить сделанным — ушло из сводки и из файла; щелчок открывает его в разделе «Дела»', async () => {
      await act('done:2');
      await until(`!document.querySelector('.brief [data-key="done:2"]')`);
      assert.deepStrictEqual(await names('overdue'), [EVIL]);
      assert.ok(JSON.parse(fs.readFileSync(path.join(home, 'tasks.json'), 'utf8')).items.find((x) => x.id === 2).done);
      await act('task:3');
      await until(`currentPage === 'tasks' && document.querySelector('.task-hot')`);
      assert.strictEqual(await evaluate(`document.querySelector('.task-hot').dataset.id`), '3');
      await evaluate(`document.querySelector('.task-hot [data-act=done]').click()`);
      await until(`document.querySelector('[data-group=done] .task[data-id="3"]')`);
      await evaluate(`showPage('chats')`);
      await until(`!document.querySelector('.brief [data-group=today]')`); // вернулись — сводка свежая
    });

    await check('чат: щелчок открывает его и ничего не отправляет; чужой — у своего агента', async () => {
      await act('chat:foreign');
      await until(`!${onStart} && document.querySelector('.msg.user')`);
      assert.deepStrictEqual(await evaluate(`[busy, input.value, currentConfig.activeAgent, document.querySelectorAll('.msg.user').length]`), [false, '', 'a-two', 1]);
      assert.strictEqual(await evaluate(`document.querySelectorAll('.brief, .brief-hello').length`), 0);
      await evaluate(`useAgent('main')`);
      await until(onStart);
    });

    await check('раз в день: в новом чате того же дня её нет; из палитры открывается, закрывается крестиком', async () => {
      await newChat();
      await evaluate(`window.dispatchEvent(new Event('focus'))`);
      await sleep(200);
      assert.deepStrictEqual(await evaluate(`[!!${BRIEF}, !!${HELLO}]`), [false, false]);
      await palette();
      await evaluate(`document.querySelector('.brief-close').click()`);
      assert.deepStrictEqual(await evaluate(`[!!${BRIEF}, document.activeElement.id]`), [false, 'input']);
      await evaluate(`window.dispatchEvent(new Event('focus'))`);
      await sleep(200);
      assert.strictEqual(await evaluate(`!!${BRIEF}`), false, 'закрытая не возвращается');
    });

    await check('через полночь: посреди разговора не появляется, на пустом экране — когда вернулись', async () => {
      await evaluate(`input.value = 'привет'; document.getElementById('send').click()`);
      await until(`!busy && document.querySelector('.msg.assistant')`);
      await shiftDays(1);
      for (const e of ['focus', 'splash-closed']) await evaluate(`window.dispatchEvent(new Event('${e}'))`);
      await sleep(300);
      assert.strictEqual(await evaluate(`document.querySelectorAll('.brief, .brief-hello').length`), 0);
      await newChat();
      await until(BRIEF);
      // Окно стоит на пустом экране ещё ночь: человек вернулся и шевельнул мышью — кот проснулся.
      await newChat();
      assert.strictEqual(await evaluate(`!!${BRIEF}`), false);
      await shiftDays(2);
      await evaluate(`catState.sleepAfter(1)`);
      await until(`catState.state === 'sleep'`);
      assert.strictEqual(await evaluate(`!!${BRIEF}`), false, 'пока никого нет — не показываем');
      await evaluate(`catState.sleepAfter(240000); catState.activity()`);
      await until(BRIEF);
      await until(`catState.state === 'happy'`);
    });

    await check('палитра из разговора: новый чат со сводкой; английский и французский без русских слов', async () => {
      await evaluate(`openSession('finished')`);
      await until(`!${onStart}`);
      await palette();
      for (const lang of ['en', 'fr']) {
        await evaluate(`window.d3.setConfig({ language: '${lang}' }).then(() => refreshConfig())`);
        await until(`${BRIEF}?.getAttribute('aria-label') === ${JSON.stringify({ en: 'Daily brief', fr: 'Résumé du jour' }[lang])}`);
        const words = await evaluate(`[${HELLO}, ...[...document.querySelectorAll('.brief h4, .brief .pane-note, .brief-foot button, .brief-note')].map((n) => n.textContent)].join(' ')`);
        assert.ok(!/[а-яё]/i.test(words.replace('Инженер', '')), words);
        await snap(lang);
      }
      await evaluate(`window.d3.setConfig({ language: 'ru' }).then(() => refreshConfig())`);
    });

    await check('пустой день: только приветствие; из палитры — одна строка', async () => {
      fs.rmSync(path.join(home, 'tasks.json'));
      for (const id of ['stopped', 'foreign']) fs.rmSync(path.join(home, 'sessions', `${id}.jsonl`));
      await shiftDays(3);
      await newChat();
      await until(HELLO);
      await sleep(200);
      assert.strictEqual(await evaluate(`!!${BRIEF}`), false);
      assert.ok(await evaluate(`document.querySelector('.start-sub').checkVisibility()`));
      await snap('empty');
      await palette();
      assert.deepStrictEqual(await evaluate(`[document.querySelectorAll('.brief h4, .brief-foot').length, ${BRIEF}.textContent]`), [0, 'Всё спокойно: на сегодня дел нет, незаконченных чатов тоже.']);
    });

    await check('выключатель в настройках: сама не появляется, из палитры — да', async () => {
      await evaluate(`openSettings('work')`);
      await until(`document.getElementById('s-brief').checkVisibility()`);
      assert.strictEqual(await evaluate(`document.getElementById('s-brief').checked`), true);
      await evaluate(`document.getElementById('s-brief').click(); document.getElementById('save-settings').click()`);
      await until(`!document.getElementById('settings').open && currentConfig.brief === false`);
      await shiftDays(4);
      await newChat();
      await evaluate(`window.dispatchEvent(new Event('focus'))`);
      await sleep(200);
      assert.strictEqual(await evaluate(`!!${HELLO}`), false);
      await palette();
    });
  });
}

if (process.env.D3M3NK0_NO_GUI) {
  console.log('сводка дня: пропущено (D3M3NK0_NO_GUI)');
} else {
  main().then((ok) => process.exit(ok ? 0 : 1), (e) => {
    console.error(e);
    process.exit(1);
  });
}
