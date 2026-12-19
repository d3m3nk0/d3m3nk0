'use strict';

/**
 * Режим «Защитник» (src/core/defender.js): настройки, соседство с «Создателем»,
 * вопросы, которые не снимает «Разрешать всегда», инструкция в промпте.
 * Запуск: node test/defender.js (входит в npm test). Модель — поддельный сервер,
 * настоящий компьютер не осматривается.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'd3m3nk0-defender-'));
process.env.D3M3NK0_HOME = path.join(TMP, 'home');

const { defenderConfig } = require('../src/core/defender');
const { creatorConfig } = require('../src/core/creator');
const { cleanSettings } = require('../src/core/settings');
const { loadConfig } = require('../src/core/config');
const { buildSystemPrompt, Agent } = require('../src/core/agent');
const rules = require('../src/core/rules');
const { startFakeLlm } = require('./helpers/fake-llm');

let failed = 0;
async function check(name, fn) {
  try {
    await fn();
    console.log(`ok   ${name}`);
  } catch (e) {
    console.log(`FAIL ${name}: ${e.stack || e.message}`);
    failed++;
  }
}

const live = (config) => defenderConfig(creatorConfig(config));

async function main() {
  await check('настройки: по умолчанию выключен; включён — права ask, рабочая папка та же', () => {
    assert.strictEqual(loadConfig().defenderMode, false);
    const base = { workdir: 'C:\\work', permissionMode: 'yolo' };
    const off = live({ ...base, defenderMode: false });
    assert.deepStrictEqual([off.defenderActive, off.permissionMode], [false, 'yolo']);
    for (const permissionMode of ['ask', 'allow-edits', 'yolo']) {
      const on = live({ ...base, permissionMode, defenderMode: true });
      assert.deepStrictEqual([on.defenderActive, on.permissionMode, on.workdir], [true, 'ask', 'C:\\work']);
    }
  });

  await check('с «Создателем» не вместе: в конфиге оба — работает «Создатель»; включили один — второй выключен', () => {
    const both = live({ workdir: 'C:\\work', permissionMode: 'allow-edits', creatorMode: true, creatorRepo: 'C:\\copy', defenderMode: true });
    assert.deepStrictEqual([both.creatorActive, both.defenderActive, both.permissionMode, both.workdir], [true, false, 'allow-edits', 'C:\\copy']);
    // Папка копии не указана — «Создатель» не работает и «Защитнику» не мешает.
    assert.strictEqual(live({ creatorMode: true, creatorRepo: '', defenderMode: true }).defenderActive, true);

    assert.deepStrictEqual(cleanSettings({ defenderMode: true }), { defenderMode: true, creatorMode: false });
    assert.deepStrictEqual(cleanSettings({ creatorMode: true }), { creatorMode: true, defenderMode: false });
    assert.deepStrictEqual(cleanSettings({ creatorMode: true, defenderMode: true }), { creatorMode: true, defenderMode: false });
    assert.deepStrictEqual(cleanSettings({ defenderMode: false }), { defenderMode: false }, 'выключение второй режим не трогает');
  });

  await check('права: «Разрешать всегда», режим и allow из файла правил вопрос не снимают', () => {
    const snap = {
      exists: true,
      rules: rules.parseRules(JSON.stringify({
        paths: [{ match: '**', read: 'allow', write: 'allow' }],
        commands: [{ match: 'npm test*', run: 'allow' }],
        tools: [{ match: 'mcp__*', call: 'allow' }],
      })),
    };
    const calls = [
      ['run_command', { command: 'npm test' }],
      ['write_file', { path: 'a.txt' }],
      ['edit_file', { path: 'a.txt' }],
      ['mcp__fs__any', {}],
      ['memory', {}],
    ];
    for (const [tool, input] of calls) {
      const always = [tool === 'run_command' ? { tool, program: 'npm' } : { tool }];
      for (const ctx of [{ alwaysAllow: always }, { snap, trusted: true }, { mode: 'yolo' }, { mode: 'allow-edits' }]) {
        const full = { mode: 'ask', workdir: TMP, ...ctx };
        const d = rules.checkAction({ tool, input }, { ...full, defenderActive: true });
        assert.deepStrictEqual([d.verdict, d.offerAlways], ['ask', false], `${tool} ${Object.keys(ctx)}`);
      }
      // Без режима те же правила действуют — проверяем, что они вообще настоящие.
      assert.strictEqual(rules.checkAction({ tool, input }, { mode: 'ask', workdir: TMP, alwaysAllow: always }).verdict, 'allow', tool);
    }
    const read = (ctx) => rules.checkAction({ tool: 'read_file', input: { path: 'a.txt' } }, { workdir: TMP, defenderActive: true, ...ctx }).verdict;
    assert.strictEqual(read({}), 'allow', 'чтение спрашивать не должно');
    const closed = { exists: true, rules: rules.parseRules(JSON.stringify({ paths: [{ match: '**', read: 'deny' }] })) };
    assert.strictEqual(read({ snap: closed }), 'deny', 'запреты из файла правил действуют');
  });

  await check('агент: вопрос каждый раз, «Разрешать всегда» не предлагается и не запоминается', async () => {
    const llm = await startFakeLlm();
    const workdir = path.join(TMP, 'work');
    fs.mkdirSync(workdir);
    // Файл правил с allow: принимать его в этом режиме незачем, вопроса о нём нет.
    fs.writeFileSync(path.join(workdir, rules.RULES_FILE), JSON.stringify({ paths: [{ match: '**', write: 'allow' }] }));
    const config = live({
      ...loadConfig(), provider: 'openai', baseUrl: llm.url('stream'), apiKey: 'test', workdir, permissionMode: 'yolo', defenderMode: true, alwaysAllow: [{ tool: 'write_file' }],
    });
    const asked = [];
    const saved = [];
    const agent = new Agent({ config, askPermission: async (req) => (asked.push([req.name, req.always]), 'always'), onConfigChange: (p) => saved.push(p) });
    try {
      await agent.send('запиши файл');
      await agent.send('запиши ещё раз');
    } finally {
      await llm.close?.();
    }
    assert.deepStrictEqual(asked, [['write_file', null], ['write_file', null]]);
    assert.deepStrictEqual(saved, []);
  });

  await check('промпт: инструкция только в режиме, до «Чьи указания выполнять», переведена', () => {
    const cfg = { provider: 'openai', model: 'm', workdir: TMP, memory: false };
    const on = buildSystemPrompt({ ...cfg, defenderActive: true });
    assert.match(on, /Режим «Защитник»: помогаешь с безопасностью/);
    assert.match(on, /Подозрительный файл не запускай/);
    assert.ok(on.indexOf('Режим «Защитник»') < on.indexOf('Чьи указания выполнять:'));
    assert.ok(!/Защитник/.test(buildSystemPrompt(cfg)));
    assert.ok(!/Защитник/.test(buildSystemPrompt({ ...cfg, defenderMode: true })), 'решает defenderActive, а не поле настроек');
    for (const language of ['en', 'fr']) {
      const added = buildSystemPrompt({ ...cfg, language, defenderActive: true }).replace(buildSystemPrompt({ ...cfg, language }).split('\n').at(-1), '');
      assert.match(added, /Defender|Défenseur/);
      assert.ok(!/Защитник|пользовател/.test(added), language);
    }
  });
}

main().finally(() => {
  fs.rmSync(TMP, { recursive: true, force: true });
  console.log(failed ? `\nЗащитник: провалено ${failed}` : '\nЗащитник: всё в порядке');
  process.exitCode = failed ? 1 : 0;
});
