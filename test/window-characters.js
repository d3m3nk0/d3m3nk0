'use strict';

/**
 * Характеры в настоящем окне: выбор при создании агента и в его меню, что уходит модели, общая и
 * своя память, раздел настроек, чужой файл, голос, языки.
 * Нужен рабочий стол, D3M3NK0_NO_GUI=1 — пропустить. D3M3NK0_TEST_SHOTS — папка для снимков.
 *
 *   node test/window-characters.js
 */

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert');
const { withWindow, sleep } = require('./helpers/window');
const { startFakeLlm } = require('./helpers/fake-llm');

const SHOTS = process.env.D3M3NK0_TEST_SHOTS;

async function main() {
  const fake = await startFakeLlm({ chunkDelayMs: 5 });
  const prepare = ({ home }) => {
    fs.mkdirSync(path.join(home, 'memory'));
    fs.writeFileSync(path.join(home, 'memory', 'USER.md'), 'Живёт в Бельгии');
    // Свои характеры человека: просто файлы в папке настроек.
    fs.mkdirSync(path.join(home, 'characters'));
    fs.writeFileSync(path.join(home, 'characters', 'lira.md'), '---\nname: Лира\nassistant: true\n---\nТы — Лира, внимательная помощница.');
  };
  return withWindow({ title: 'характеры', config: { baseUrl: fake.url('stream') }, prepare, timeoutMs: 150000 }, async ({ evaluate, inMain, until, check, shot, home, tmp, page }) => {
    const name = `document.getElementById('agent-name').textContent`;
    const menu = (act) => evaluate(`document.getElementById('agent-card').click(); document.querySelector('#agent-menu [data-act=${act}]').click()`);
    const openNew = async () => {
      await menu('add');
      await until(`document.getElementById('agent-dialog').open`);
    };
    const val = (id) => evaluate(`document.getElementById('${id}').value`);
    const saved = () => JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8'));
    const learned = () => evaluate(`window.d3.learn().then((v) => v.user)`);
    const newChat = async () => {
      await evaluate(`newChatIn(null)`);
      await until(`document.body.classList.contains('starting')`);
    };
    const prompt = async (text) => {
      const n = fake.requests.length;
      await evaluate(`window.d3.send(${JSON.stringify(text)}).then(() => undefined)`);
      for (let i = 0; i < 100 && fake.requests.length === n; i++) await sleep(60);
      await until(`window.d3.agentNow().then((x) => !x.busy)`);
      return fake.requests.at(-1).system;
    };
    const setting = (id, value, event = 'change') => evaluate(`(() => { const f = document.getElementById('${id}'); f.value = ${JSON.stringify(value)}; f.dispatchEvent(new Event('${event}', { bubbles: true })); })()`);
    const click = (id) => evaluate(`document.getElementById('${id}').click()`);
    const state = () => evaluate(`document.getElementById('character-state').textContent`);
    const snap = async (name) => {
      if (!SHOTS) return;
      await sleep(450);
      await shot(path.join(SHOTS, `characters-${name}.png`));
    };
    await inMain(`globalThis.trashed = []; const fs = process.mainModule.require('node:fs');
      electron.shell.trashItem = async (f) => { globalThis.trashed.push(f); fs.rmSync(f, { recursive: true }); };`);
    const choose = (file) => inMain(`electron.dialog.showOpenDialog = async () => (${JSON.stringify(file ? { canceled: false, filePaths: [file] } : { canceled: true, filePaths: [] })});`);

    await check('без характера всё как раньше; на стартовом экране ничего не спрашивают', async () => {
      assert.ok(!(await evaluate(`document.querySelector('.start').textContent`)).includes('Лира'));
      assert.match(await prompt('привет'), /Держи ответы короткими/);
    });

    await check('главный агент: характер из меню, имя подписано само, открытый чат остаётся', async () => {
      const chat = await evaluate(`window.d3.usage().then((u) => u.sessionId)`);
      await menu('setup');
      await until(`document.getElementById('agent-dialog').open`);
      assert.ok(await evaluate(`document.getElementById('agent-shared-row').hidden`));
      await setting('agent-field-character', 'lira');
      await snap('main');
      await click('agent-save');
      await until(`!document.getElementById('agent-dialog').open && ${name} === 'Лира'`);
      assert.strictEqual(await evaluate(`window.d3.usage().then((u) => u.sessionId)`), chat);
      assert.strictEqual(saved().character, 'lira');
      assert.match(await prompt('я сегодня устал'), /Ты — Лира/);
      await newChat();
      const sent = await prompt('новый чат');
      assert.match(sent, /Ты — Лира/);
      assert.ok(!/Держи ответы короткими/.test(sent));
    });

    await check('свой характер из файла, положенного при открытом окне: имя и видимая галочка общей памяти подставились; пустое имя и отмена', async () => {
      fs.writeFileSync(path.join(home, 'characters', 'bosun.md'), '---\nname: Старый Боцман\nassistant: true\n---\nТы — Старый Боцман.');
      fs.writeFileSync(path.join(home, 'characters', 'Bad name.md'), 'x');
      await openNew();
      assert.deepStrictEqual(await evaluate(`[...document.getElementById('agent-field-character').options].map((o) => o.value)`), ['', 'bosun', 'lira', 'free', 'defender', 'heretic']);
      await setting('agent-field-character', 'bosun');
      assert.strictEqual(await val('agent-field-name'), 'Старый Боцман');
      assert.ok(await evaluate(`document.getElementById('agent-field-shared').checked && document.getElementById('agent-field-shared').checkVisibility()`));
      await click('agent-field-shared');
      assert.match(await evaluate(`document.getElementById('agent-memory-note').textContent`), /Своя память/, 'галочку нельзя снять');
      await snap('new');
      await click('agent-cancel');
      assert.deepStrictEqual(saved().agents || [], []);
      await openNew();
      await setting('agent-field-name', '  ', 'input');
      await click('agent-save');
      await until(`!document.getElementById('agent-error').hidden`);
      await setting('agent-field-name', 'Боцман', 'input');
      await setting('agent-field-character', 'bosun');
      assert.strictEqual(await val('agent-field-name'), 'Боцман', 'имя, которое ввёл человек, заменено');
      await click('agent-save');
      await until(`${name} === 'Боцман'`);
      const sent = await prompt('привет');
      assert.match(sent, /Живёт в Бельгии/);
      assert.match(sent, /Ты — Старый Боцман/);
      assert.ok(!/Лира/.test(sent));
    });

    await check('новый «Свободный»: памяти нет; чат старого агента возвращает его характер', async () => {
      const bosunChat = await evaluate(`window.d3.listSessions().then((l) => l.find((s) => s.current).id)`);
      await openNew();
      await setting('agent-field-character', 'free');
      assert.ok(!(await evaluate(`document.getElementById('agent-field-shared').checked`)));
      await click('agent-save');
      await until(`${name} === 'Свободный'`);
      const sent = await prompt('поговорим');
      assert.match(sent, /Ты — собеседник/);
      assert.ok(!/Живёт в Бельгии/.test(sent));
      await evaluate(`openSession('${bosunChat}')`);
      await until(`${name} === 'Боцман'`);
      assert.match(await prompt('ещё'), /Ты — Старый Боцман/);
      await evaluate(`useAgent(currentConfig.agents.find((a) => a.character === 'free').id)`);
      await until(`${name} === 'Свободный'`);
    });

    await check('настройки: правка видна как несохранённая, сохраняется в файл', async () => {
      await evaluate(`openSettings('learn')`);
      await until(`document.getElementById('character-text').value`);
      assert.strictEqual(await evaluate(`document.getElementById('character-pick').value`), 'free');
      await setting('character-text', 'Говори стихами.', 'input');
      await until(`/Характер/.test(document.getElementById('settings-state').textContent)`);
      await setting('character-pick', 'lira');
      assert.match(await state(), /Сначала сохраните/);
      assert.strictEqual(await evaluate(`document.getElementById('character-text').value`), 'Говори стихами.');
      await setting('character-name', 'Поэт', 'input');
      await click('character-save');
      await until(`/сохранён/.test(document.getElementById('character-state').textContent)`);
      assert.match(fs.readFileSync(path.join(home, 'characters', 'free.md'), 'utf8'), /name: Поэт\n---\nГовори стихами\./);
      await evaluate(`document.getElementById('character-pick').scrollIntoView()`);
      await snap('settings');
    });

    await check('свой характер в настройках: правка хранит признак помощника, «Вернуть как было» нет', async () => {
      await setting('character-pick', 'bosun');
      assert.ok(await evaluate(`document.getElementById('character-reset').hidden`));
      await setting('character-text', 'Ты — Старый Боцман. Коротко.', 'input');
      await click('character-save');
      await until(`/сохранён/.test(document.getElementById('character-state').textContent)`);
      const file = path.join(home, 'characters', 'bosun.md');
      assert.match(fs.readFileSync(file, 'utf8'), /assistant: true\n---\nТы — Старый Боцман\. Коротко\./);
      assert.ok(await evaluate(`document.getElementById('character-reset').hidden`));
      await evaluate(`window.d3.resetCharacter('bosun')`);
      assert.ok(fs.existsSync(file), 'единственный текст ушёл в Корзину');
      await setting('character-pick', 'free');
    });

    await check('чужой файл только показан в полях; «Вернуть как было» убирает свой текст в Корзину', async () => {
      const file = path.join(tmp, 'friend.md');
      fs.writeFileSync(file, '---\nname: Пират\n---\n<img src=x onerror="window.pwned=1"> Говори как пират.');
      await choose(file);
      await click('character-load');
      await until(`/пират/.test(document.getElementById('character-text').value)`);
      assert.match(fs.readFileSync(path.join(home, 'characters', 'free.md'), 'utf8'), /Поэт/, 'файл сохранился без человека');
      await click('character-save');
      await until(`currentConfig.characters.some((c) => c.name === 'Пират')`);
      assert.strictEqual(await evaluate(`window.pwned`), undefined);
      await click('character-reset');
      await until(`currentConfig.characters.some((c) => c.name === 'Свободный')`);
      assert.ok((await inMain(`return globalThis.trashed;`)).some((f) => f.endsWith('free.md')));
    });

    await check('память: скопировать от главного и из файла; отмена ничего не пишет, у главного всё прежнее', async () => {
      assert.strictEqual(await learned(), '');
      await choose(null);
      await setting('learn-from', 'file');
      await sleep(300);
      assert.strictEqual(await learned(), '');
      await setting('learn-from', 'main');
      await until(`document.getElementById('learn-user').value === 'Живёт в Бельгии'`);
      const file = path.join(tmp, 'extra.md');
      fs.writeFileSync(file, 'Любит кино');
      await choose(file);
      await setting('learn-from', 'file');
      await until(`/кино/.test(document.getElementById('learn-user').value)`);
      assert.strictEqual(await learned(), 'Живёт в Бельгии\n§\nЛюбит кино');
      assert.strictEqual(fs.readFileSync(path.join(home, 'memory', 'USER.md'), 'utf8'), 'Живёт в Бельгии');
    });

    await check('голос характера действует у его агента, общий не меняется', async () => {
      const voice = await evaluate(`speechSynthesis.getVoices().find((v) => v.localService)?.name || ''`);
      if (!voice) return console.log('     (голосов Windows нет — пропущено)');
      await setting('character-pick', 'free');
      await setting('character-voice', voice);
      await until(`currentConfig.voice.active === ${JSON.stringify(voice)}`);
      assert.strictEqual(await evaluate(`currentConfig.voice.voiceName`), '');
      await setting('character-voice', 'default');
      await until(`currentConfig.voice.active === ''`);
    });

    await check('языки: характеры переведены, введённые имена прежние; удалённый агент возвращает главного с памятью', async () => {
      await evaluate(`document.getElementById('settings').close()`);
      for (const [lang, want] of [['fr', 'Libre'], ['en', 'Free talk'], ['ru', 'Свободный']]) {
        await evaluate(`window.d3.setConfig({ language: '${lang}' }).then(() => refreshConfig())`);
        assert.strictEqual(await evaluate(`currentConfig.characters.find((c) => c.id === 'free').name`), want);
        assert.strictEqual(await evaluate(`currentConfig.characters[0].name`), 'Старый Боцман');
        assert.ok(await evaluate(`currentConfig.agents.some((a) => a.name === 'Боцман')`));
      }
      await evaluate(`useAgent(currentConfig.agents.find((a) => a.shared).id)`);
      await until(`${name} === 'Боцман'`);
      await evaluate(`window.confirm = () => true`);
      await menu('remove');
      await until(`${name} === 'Лира'`);
      assert.strictEqual(await learned(), 'Живёт в Бельгии', 'вместе с агентом пропала общая память');
    });
  }).finally(() => fake.close?.());
}

if (process.env.D3M3NK0_NO_GUI === '1') console.log('Характеры: пропущено (D3M3NK0_NO_GUI=1)');
else main().then((ok) => process.exit(ok ? 0 : 1), (e) => { console.error(e); process.exit(1); });
