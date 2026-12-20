'use strict';

/**
 * Разбор программ без запуска (src/core/reverse.js): вопрос, короткий набор
 * инструментов плагина, подключение только для этого чата. Плагин подставной
 * (test/helpers/fake-mcp.js --reverse). Запуск: node test/reverse.js (входит в npm test).
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'd3m3nk0-reverse-'));
process.env.D3M3NK0_HOME = path.join(TMP, 'home');
const WORK = path.join(TMP, 'work');
fs.mkdirSync(WORK);

const { SHORT_SET, Reverse, pickPlugin, shrink } = require('../src/core/reverse');
const { McpManager } = require('../src/core/mcp');
const rules = require('../src/core/rules');
const { runTool } = require('../src/core/tools');
const { Agent, buildSystemPrompt } = require('../src/core/agent');
const { loadConfig } = require('../src/core/config');
const { estimateTokens } = require('../src/core/providers');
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

const FAKE = path.join(__dirname, 'helpers', 'fake-mcp.js');
const LOG = path.join(TMP, 'calls.log');
const plugin = (extra = {}) => ({ command: process.execPath, args: [FAKE, '--reverse'], env: { FAKE_MCP_LOG: LOG }, disabled: true, ...extra });
const ping = (extra = {}) => ({ command: process.execPath, args: [FAKE], ...extra });
const calls = () => (fs.existsSync(LOG) ? fs.readFileSync(LOG, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const APP = path.join(WORK, 'app.exe');
fs.writeFileSync(APP, 'MZ учебный');

const base = { ...loadConfig(), provider: 'openai', baseUrl: 'http://127.0.0.1:1/v1', apiKey: 'test', workdir: WORK, permissionMode: 'ask', defenderActive: true };
const agents = [];
/** Агент с подставным плагином; asked — вопросы, answer — ответ на них. */
function makeAgent({ config = {}, answer = true } = {}) {
  const asked = [];
  const ended = [];
  const agent = new Agent({
    config: { ...base, mcpServers: { lab: plugin() }, ...config },
    mcp: new McpManager(),
    emit: (ev) => ev.type === 'tool_end' && ended.push(ev),
    askPermission: async (req) => (asked.push(req), answer),
  });
  agents.push(agent);
  return { agent, asked, ended };
}
const names = (agent) => agent.toolDefs.map((d) => d.name);
const call = (name, input) => `вызови ${JSON.stringify({ name, input })}`;

async function main() {
  const llm = await startFakeLlm();
  const url = { baseUrl: llm.url('stream') };

  await check('в коротком наборе нет ничего, что запускает, отлаживает или меняет файл', () => {
    const list = Object.keys(SHORT_SET);
    assert.ok(list.length >= 8 && list.length <= 12, String(list.length));
    const bad = /^(set_|unset_|annotate|open_|close_|start_|capture_|observe_|instrument|load_|resume_|extract_|export_|import_|update_|record_|act_on|goto_)|gdb|rizin|frida|adb|cutter|command|console|debug|execut|decompile_all/;
    assert.deepStrictEqual(list.filter((n) => bad.test(n)), []);
    for (const args of Object.values(SHORT_SET)) assert.ok(!args.some((a) => /path|file|command|snapshot|dir/.test(a)), 'путь задаёт программа, а не модель');
  });

  await check('плагин берётся из настроек: выключенный тоже; нет или несколько — сказано', () => {
    assert.strictEqual(pickPlugin({ mcpServers: { lab: plugin() } }).name, 'lab');
    assert.throws(() => pickPlugin({ mcpServers: {} }), /в настройках нет/i);
    const two = { mcpServers: { lab: plugin(), other: ping() } };
    assert.throws(() => pickPlugin(two), /lab, other/);
    assert.strictEqual(pickPlugin(two, 'lab').name, 'lab');
    assert.throws(() => pickPlugin(two, 'toString'), /lab, other/);
  });

  await check('права: вопрос каждый раз, вне режима и для сетевого пути — отказ', () => {
    const { agent } = makeAgent({ config: { alwaysAllow: [{ tool: 'reverse_open' }] } });
    const v = (p, config = {}) => {
      agent.config = { ...agent.config, ...config };
      return agent.checkAction({ tool: 'reverse_open', input: { path: p } });
    };
    const q = v('app.exe');
    assert.deepStrictEqual([q.verdict, q.offerAlways, !!q.outside], ['ask', false, false]);
    assert.match(q.reason, /lab/);
    assert.match(q.reason, /app\.exe/);
    assert.match(q.reason, /не запускается/);
    const away = v(path.join(TMP, 'x.exe'));
    assert.deepStrictEqual([away.verdict, away.outside], ['ask', true]);
    assert.strictEqual(v('\\\\server\\share\\a.exe').verdict, 'deny');
    const closed = { exists: true, rules: rules.parseRules(JSON.stringify({ paths: [{ match: 'app.exe', read: 'deny' }] })) };
    assert.strictEqual(agent.checkAction({ tool: 'reverse_open', input: { path: 'app.exe' } }, closed).verdict, 'deny');
    const cloud = v('app.exe', { baseUrl: 'https://api.example.com/v1' });
    assert.deepStrictEqual([cloud.verdict, cloud.source], ['ask', 'cloud']);
    assert.match(cloud.reason, /api\.example\.com/);
    assert.strictEqual(v('app.exe', { mcpServers: {} }).verdict, 'deny');
    for (const permissionMode of ['ask', 'allow-edits', 'yolo']) assert.strictEqual(v('app.exe', { defenderActive: false, permissionMode }).verdict, 'deny', permissionMode);
  });

  await check('отказ — плагин не подключён и не запускался', async () => {
    const { agent, asked } = makeAgent({ config: url, answer: false });
    await agent.send(call('reverse_open', { path: 'app.exe' }));
    assert.strictEqual(asked.length, 1);
    assert.deepStrictEqual(agent.mcp.status, []);
    assert.deepStrictEqual(calls(), []);
  });

  await check('согласие — короткий набор, путь подставлен, конфиг не изменён, чтение без вопросов', async () => {
    const { agent, asked, ended } = makeAgent({ config: url });
    const before = JSON.stringify(agent.config.mcpServers);
    assert.ok(names(agent).includes('reverse_open') && !names(agent).some((n) => n.startsWith('mcp__')));
    await agent.send(call('reverse_open', { path: 'app.exe' }));
    assert.ok(ended[0].ok, ended[0].output);
    assert.match(ended[0].output, /procedure_count.*2/);
    const got = names(agent).filter((n) => n.startsWith('mcp__'));
    assert.deepStrictEqual(got.sort(), ['inspect_pe_imports', 'list_procedures', 'list_strings', 'procedure_pseudo_code', 'read_bytes', 'search_strings', 'xrefs'].map((n) => `mcp__lab__${n}`).sort());
    assert.ok(!JSON.stringify(agent.toolDefs.filter((d) => d.name.startsWith('mcp__'))).match(/"(path|document|detail|analysis|max_dlls)"/), 'лишние параметры модели не показываем');
    assert.deepStrictEqual(calls().map(([n]) => n), ['open_binary', 'binary_overview']);
    assert.strictEqual(fs.realpathSync.native(calls()[0][1].path), fs.realpathSync.native(APP));

    // Модель пытается подсунуть другой файл и лишний параметр.
    await agent.send(call('mcp__lab__inspect_pe_imports', { path: 'C:\\other.exe', max_dlls: 1 }));
    assert.strictEqual(asked.length, 1, 'чтение открытого файла второй раз не спрашивает');
    assert.match(ended[1].output, /KERNEL32\.dll: CreateFileW, #7/);
    const args = calls().at(-1)[1];
    assert.deepStrictEqual(Object.keys(args), ['path']);
    assert.strictEqual(fs.realpathSync.native(args.path), fs.realpathSync.native(APP));

    // Инструмент плагина вне набора не выполняется, даже если модель знает имя.
    const n = calls().length;
    for (const bad of ['gdb_console', 'set_comment', 'procedure_assembly', 'open_binary']) await agent.send(call(`mcp__lab__${bad}`, { command: 'run' }));
    assert.strictEqual(calls().length, n);
    assert.ok(ended.slice(2).every((e) => !e.ok));
    assert.strictEqual(JSON.stringify(agent.config.mcpServers), before);
    assert.ok(!fs.existsSync(path.join(process.env.D3M3NK0_HOME, 'config.json')), 'настройки на диск не пишутся');
    assert.strictEqual(fs.readFileSync(APP, 'utf8'), 'MZ учебный');
  });

  await check('правила проекта и смена модели на облачную действуют и после согласия', async () => {
    const { agent } = makeAgent();
    await agent.reverse.open({ path: 'app.exe' }, { workdir: WORK });
    const tool = 'mcp__lab__list_strings';
    assert.strictEqual(agent.checkAction({ tool, input: {} }).verdict, 'allow');
    const deny = { exists: true, rules: rules.parseRules(JSON.stringify({ tools: [{ match: tool, call: 'deny' }] })) };
    assert.strictEqual(agent.checkAction({ tool, input: {} }, deny).verdict, 'deny');
    agent.config = { ...agent.config, baseUrl: 'https://api.example.com/v1' };
    const cloud = agent.checkAction({ tool, input: {} });
    assert.deepStrictEqual([cloud.verdict, cloud.source], ['ask', 'cloud']);
    agent.config = { ...agent.config, ...base };
    assert.strictEqual(agent.checkAction({ tool: 'mcp__other__x', input: {} }).verdict, 'ask', 'остальные плагины спрашивают как раньше');
    agent.updateConfig({ ...agent.config, defenderActive: false });
    await agent.reverse.close();
    assert.deepStrictEqual(agent.mcp.status, [], 'режим выключен — плагин отключён');
  });

  await check('включённый плагин на время разбора сужается, потом возвращается как был', async () => {
    const { agent } = makeAgent({ config: { mcpServers: { lab: plugin({ disabled: false }), other: ping() } } });
    await agent.mcp.connectAll(agent.config.mcpServers);
    const all = agent.mcp.status.find((s) => s.name === 'lab').tools;
    await agent.reverse.open({ path: 'app.exe', plugin: 'lab' }, { workdir: WORK });
    assert.ok(agent.mcp.status.find((s) => s.name === 'lab').tools < all);
    assert.ok(names(agent).includes('mcp__other__ping'));
    await agent.reverse.close();
    assert.strictEqual(agent.mcp.status.find((s) => s.name === 'lab').tools, all);
  });

  await check('не тот плагин, ошибка анализа, «Стоп» — понятная причина и ничего не остаётся', async () => {
    const wrong = makeAgent({ config: { mcpServers: { lab: ping() } } }).agent;
    await assert.rejects(wrong.reverse.open({ path: 'app.exe' }, { workdir: WORK }), /не умеет/);
    assert.deepStrictEqual(wrong.mcp.status, []);
    const sick = makeAgent({ config: { mcpServers: { lab: plugin({ env: { FAKE_MCP_FAIL: '1' } }) } } }).agent;
    await assert.rejects(sick.reverse.open({ path: 'app.exe' }, { workdir: WORK }), (e) => /нет анализатора/.test(e.message) && /нужна Java/.test(e.message) && e.message.length < 900);
    assert.deepStrictEqual(sick.mcp.status, []);
    const { agent } = makeAgent();
    const stop = new AbortController();
    const going = agent.reverse.open({ path: 'app.exe' }, { workdir: WORK, signal: stop.signal });
    stop.abort();
    await assert.rejects(going);
    assert.deepStrictEqual(agent.mcp.status, []);
    const n = calls().length;
    await assert.rejects(agent.reverse.open({ path: 'нет.exe' }, { workdir: WORK }), /не найден/);
    await assert.rejects(agent.reverse.open({ path: '.' }, { workdir: WORK }), /не файл/);
    assert.strictEqual(calls().length, n);
  });

  await check('ответ плагина: без служебного, по строкам, до 2 000 токенов, продолжение по from', async () => {
    const { agent } = makeAgent();
    await agent.reverse.open({ path: 'app.exe' }, { workdir: WORK });
    const first = await agent.reverse.call('mcp__lab__list_strings', {});
    assert.ok(estimateTokens(first) <= 2000, String(estimateTokens(first)));
    assert.match(first, /данные из файла/);
    assert.match(first, /0x3000 строка 0 вторая/);
    assert.ok(!/шум|evidence|\u202e/.test(first));
    const next = Number(first.match(/from: (\d+)/)[1]);
    const second = await agent.reverse.call('mcp__lab__list_strings', { from: next });
    assert.ok(second.includes(`строка ${next - 1} `) && !first.includes(`строка ${next - 1} `));
    assert.ok(!('from' in calls().at(-1)[1]), 'from — наш параметр, плагину не уходит');
    assert.match(await agent.reverse.call('mcp__lab__procedure_pseudo_code', { procedure: 'main' }), /int main\(void\)\n\{\n  return 0;\n\}/);
    assert.match(await agent.reverse.call('mcp__lab__list_procedures', {}), /KERNEL32\.DLL::CreateFileW \(внешняя\)\n0x1000 main/);
    assert.match(shrink('просто текст'), /просто текст/);
    assert.match(shrink(JSON.stringify({ normalized_result: [] })), /ничего не найдено/);
    assert.ok(shrink('x'.repeat(50000)).length < 8000, 'одна длинная строка тоже режется');
  });

  await check('байты: таблица с адресами, XOR считает программа, а не модель', async () => {
    const { agent } = makeAgent();
    await agent.reverse.open({ path: 'app.exe' }, { workdir: WORK });
    const read = (input) => agent.reverse.call('mcp__lab__read_bytes', { address: '0x140003260', length: 19, ...input });
    const plain = await read();
    assert.match(plain, /^0x140003260: 31 35 2e 36 77 68 6a 68 6c 00 .*15\.6whjhl/m);
    assert.match(plain, /^0x140003270: 00 41 42 .*\.AB/m);
    const solved = await read({ xor: '0x5A' });
    assert.match(solved, /^0x140003260: 6b 6f 74 6c 2d 32 30 32 36 5a .*kotl-2026Z/m);
    assert.match(solved, /^0x140003260: 31 35 2e 36 /m, 'исходные байты тоже видны: иначе модель их выдумывает');
    assert.ok(!('xor' in calls().at(-1)[1]), 'xor плагину не уходит');
    // Ключ из нескольких байтов идёт по кругу от начала.
    assert.match(await read({ xor: '31 35' }), /^0x140003260: 00 00 1f 03 46 5d/m);
    for (const bad of ['', 'пароль', '5', 'zz']) await assert.rejects(read({ xor: bad }), /xor/, bad);
    await read({ length: 1e9 });
    assert.ok(calls().at(-1)[1].length <= 1024);
  });

  await check('адрес, сдвинутый списком строк, исправляется по прочитанному коду', async () => {
    const { agent } = makeAgent();
    await agent.reverse.open({ path: 'app.exe' }, { workdir: WORK });
    const read = (address) => agent.reverse.call('mcp__lab__read_bytes', { address, length: 9, xor: '5a' });
    const sent = () => calls().at(-1)[1];
    await read('0x140003261');
    assert.strictEqual(sent().address, '0x140003261', 'код ещё не читали — исправлять не по чему');
    await agent.reverse.call('mcp__lab__procedure_pseudo_code', { procedure: 'check' });
    const fixed = await read('0x140003261');
    assert.deepStrictEqual(sent(), { address: '0x140003260', length: 9 });
    assert.match(fixed, /0x140003260, а не 0x140003261/);
    // Нужен именно этот адрес — повторный вызов его и прочитает.
    await read('0x140003261');
    assert.strictEqual(sent().address, '0x140003261');
    for (const far of ['0x140003260', '0x140003270', '0x14000325f', 'main']) {
      await read(far);
      assert.strictEqual(sent().address, far);
    }
  });

  await check('инструкция и скилл — только в режиме', async () => {
    assert.match(buildSystemPrompt(base), /reverse_open.*defender-reverse|defender-reverse.*reverse_open/);
    const { agent } = makeAgent({ config: { defenderActive: false } });
    assert.ok(!names(agent).includes('reverse_open'));
    assert.match(await runTool('skill_read', { name: 'defender-reverse' }, { workdir: WORK, defenderActive: true }), /reverse_open/);
    await assert.rejects(runTool('skill_read', { name: 'defender-reverse' }, { workdir: WORK }), /нет/);
  });

  await llm.close?.();
}

main().finally(async () => {
  for (const a of agents) await a.mcp.closeAll();
  fs.rmSync(TMP, { recursive: true, force: true });
  console.log(failed ? `\nРазбор программ: провалено ${failed}` : '\nРазбор программ: всё в порядке');
  process.exitCode = failed ? 1 : 0;
});
