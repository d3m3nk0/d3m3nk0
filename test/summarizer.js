'use strict';

/**
 * Кот-суммаризатор (src/core/summarizer.js и его место в агенте): порог,
 * формат резюме, замена истории, целостность журнала, сбои фонового запроса,
 * правка резюме, маршрут free/paid.
 *
 * Модель не вызывается: фоновый запрос подменяется agent.summaryRunner.
 * Всё пишется во временные папки, D3M3NK0_HOME — тоже во временной папке.
 *
 * Запуск: node test/summarizer.js
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert');

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'd3m3nk0-summ-home-'));
process.env.D3M3NK0_HOME = HOME; // до require ядра

const S = require('../src/core/summarizer');
const { Agent } = require('../src/core/agent');
const { Session, backgroundUsage } = require('../src/core/session');
const profiles = require('../src/core/profiles');

let failed = false;
async function check(name, fn) {
  try {
    await fn();
    console.log(`ok   ${name}`);
  } catch (e) {
    console.log(`FAIL ${name}: ${e.stack || e.message}`);
    failed = true;
  }
}

const FENCE = '`'.repeat(3);
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'd3m3nk0-summ-work-'));

const REPLY = [
  '### TASK', 'Добавить кэш в loader.', '',
  '### DONE', 'Прочитан src/loader.js, добавлена функция:', FENCE + 'js', 'const cache = new Map(); // ### TASK внутри кода — не заголовок', FENCE, '',
  '### FILES', '- src/loader.js', '- test/loader.test.js', '',
  '### DECISIONS', '- Map вместо объекта: ключи — пути с любыми символами.', '',
  '### TODO', '- тесты на сброс кэша',
].join('\n');

const okRunner = (text = REPLY, usage = { input: 100, output: 40 }) => {
  const calls = [];
  const fn = async (opts) => {
    calls.push(opts);
    return { blocks: [{ type: 'text', text }], usage, stopReason: 'stop' };
  };
  fn.calls = calls;
  return fn;
};

const cfg = (extra = {}) => ({ workdir: WORK, provider: 'openai', model: 'main-model', baseUrl: 'https://api.example.com/v1', apiKey: '', contextBudget: 8000, maxTokens: 500, ...extra });

const user = (text) => ({ role: 'user', blocks: [{ type: 'text', text }] });
const assistant = (text) => ({ role: 'assistant', blocks: [{ type: 'text', text }] });

/** Агент с журналом и историей из n ходов; каждый ход с вызовом инструмента. */
function longAgent({ turns = 10, extra = {}, withTools = true } = {}) {
  const session = new Session(undefined, { workdir: WORK });
  const events = [];
  const agent = new Agent({ config: cfg(extra), session, emit: (e) => events.push(e) });
  for (let i = 0; i < turns; i++) {
    const push = (m) => {
      agent.messages.push(m);
      agent.record(m);
    };
    push(user(`ход ${i}: ${'подробности '.repeat(60)}`));
    if (withTools) {
      push({ role: 'assistant', blocks: [{ type: 'tool_use', id: `t${i}`, name: 'read_file', input: { path: `src/f${i}.js` } }] });
      push({ role: 'user', blocks: [{ type: 'tool_result', id: `t${i}`, content: `${FENCE}js\nconst x${i} = ${i};\n${FENCE}` }] });
    }
    push(assistant(`готово ${i}`));
  }
  return { agent, session, events };
}

const journalMessages = (file) => fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l).entry).filter((e) => e.kind === 'message').map((e) => e.message);
const journalKinds = (file, kind) => fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l).entry).filter((e) => e.kind === kind);

async function main() {
  // AbortSignal.timeout не держит процесс: без этого Node вышел бы посреди проверки таймаута.
  const keepAlive = setInterval(() => {}, 1000);
  /* ------------------------------- порог ------------------------------- */
  await check('порог: по умолчанию 70%, неверные значения — тоже 70', () => {
    assert.strictEqual(S.thresholdOf({}), 70);
    assert.strictEqual(S.thresholdOf({ summarizeThreshold: 80 }), 80);
    for (const bad of [10, 99, 'abc', null]) assert.strictEqual(S.thresholdOf({ summarizeThreshold: bad }), 70);
  });

  await check('порог: не сжимать пустую историю, поток ответа, незавершённый вызов, историю ниже порога', () => {
    const base = { budget: 1000, threshold: 70 };
    assert.strictEqual(S.shouldSummarize({ ...base, messages: [], usedTokens: 900 }).reason, 'empty');
    assert.strictEqual(S.shouldSummarize({ ...base, messages: [user('a')], busy: true, usedTokens: 900 }).reason, 'busy');
    const orphan = [user('a'), { role: 'assistant', blocks: [{ type: 'tool_use', id: 'x', name: 'read_file', input: {} }] }];
    assert.strictEqual(S.shouldSummarize({ ...base, messages: orphan, usedTokens: 900 }).reason, 'orphan');
    assert.strictEqual(S.shouldSummarize({ ...base, messages: [user('a')], usedTokens: 699 }).reason, 'below');
    assert.ok(S.shouldSummarize({ ...base, messages: [user('a')], usedTokens: 700 }).ok);
  });

  await check('порог: если сжимать почти нечего (промпт и инструменты сами занимают бюджет), запроса нет', () => {
    const session = new Session(undefined, { workdir: WORK });
    const agent = new Agent({ config: cfg({ contextBudget: 3000 }), session });
    for (const m of [user('привет'), assistant('привет'), user('как дела'), assistant('хорошо')]) {
      agent.messages.push(m);
      agent.record(m);
    }
    assert.ok(agent.requestTokens() > 3000 * 0.7, 'промпт должен сам занимать больше порога');
    agent.summaryRunner = okRunner();
    assert.strictEqual(agent.maybeSummarize(), null);
  });

  await check('порог: агент ниже порога не запускает фоновый запрос, выше — запускает', async () => {
    const small = longAgent({ turns: 1 });
    small.agent.summaryRunner = okRunner();
    assert.strictEqual(small.agent.maybeSummarize(), null);
    assert.strictEqual(small.agent.summaryRunner.calls.length, 0);
    const big = longAgent({ turns: 10 });
    big.agent.summaryRunner = okRunner();
    assert.ok(big.agent.requestTokens() > 8000 * 0.7, 'история должна быть выше порога');
    const p = big.agent.maybeSummarize();
    assert.ok(p, 'сжатие не запустилось');
    await p;
    assert.strictEqual(big.agent.summaryRunner.calls.length, 1);
  });

  await check('порог: порог из профиля доходит до агента (effectiveConfig)', () => {
    const conf = { profiles: [{ id: 'p1', name: 'L', provider: 'openai', baseUrl: 'http://localhost:1/v1', model: 'm', summarizeThreshold: 50 }], activeProfile: 'p1', summarizeThreshold: 70 };
    assert.strictEqual(profiles.effectiveConfig(conf).summarizeThreshold, 50);
    assert.strictEqual(profiles.parseThreshold(''), null);
    assert.throws(() => profiles.parseThreshold('20'));
    assert.strictEqual(profiles.normalizeProfile({ name: 'a', baseUrl: 'http://localhost:1', model: 'm', summarizeThreshold: '60' }).summarizeThreshold, 60);
  });

  await check('сжатие не блокирует: maybeSummarize возвращается сразу, агент свободен', async () => {
    const { agent } = longAgent();
    let release;
    agent.summaryRunner = () => new Promise((r) => (release = () => r({ blocks: [{ type: 'text', text: REPLY }], usage: null })));
    const t0 = Date.now();
    const p = agent.maybeSummarize();
    assert.ok(Date.now() - t0 < 50, 'вызов ждал модель');
    assert.strictEqual(agent.busy, false);
    assert.ok(agent.memoryInfo().running, 'панель не видит, что идёт сжатие');
    assert.strictEqual(agent.maybeSummarize(), null, 'второе сжатие параллельно первому');
    release();
    await p;
    assert.ok(!agent.memoryInfo().running);
  });

  /* ------------------------------ /compact ------------------------------ */
  await check('/compact: ниже порога сжимает всё до последнего хода, журнал цел, после открытия то же', async () => {
    const { agent, session } = longAgent({ turns: 4, extra: { contextBudget: 120000 } });
    const journal = journalMessages(session.file);
    const lastTurn = agent.messages.slice(-4);
    agent.summaryRunner = okRunner();
    assert.strictEqual(agent.maybeSummarize(), null, 'до порога кот сам не сжимает');
    const before = agent.requestTokens();
    const run = agent.compact();
    assert.ok(agent.busy, 'агент не занят: сообщение ушло бы посреди сжатия');
    const res = await run;
    assert.strictEqual(res.outcome, 'done', res.message);
    const after = agent.requestTokens();
    assert.ok(after < before);
    assert.ok(res.message.includes(`~${before} `) && res.message.includes(`~${after}.`), res.message);
    assert.ok(agent.messages[0].summary);
    assert.deepStrictEqual(agent.messages.slice(1), lastTurn);
    assert.strictEqual(agent.busy, false);
    assert.deepStrictEqual(journalMessages(session.file), journal);
    const loaded = Session.load(session.id);
    const again = new Agent({ config: cfg() });
    again.loadHistory(loaded.messages, loaded);
    assert.deepStrictEqual(again.messages.map((m) => JSON.stringify(m.blocks)), agent.messages.map((m) => JSON.stringify(m.blocks)));
  });

  await check('/compact: запрос тот же, что у кота; повтор и короткий чат — «нечего», без запроса', async () => {
    const { agent } = longAgent();
    agent.summaryRunner = okRunner();
    await agent.compact();
    const [req] = agent.summaryRunner.calls;
    assert.strictEqual(req.system, S.buildRequest({ messages: [], lang: 'ru' }).system);
    assert.deepStrictEqual(req.tools, []);
    const again = await agent.compact();
    assert.match(again.message, /нечего/);
    const empty = new Agent({ config: cfg() });
    empty.summaryRunner = agent.summaryRunner;
    assert.match((await empty.compact()).message, /нечего/);
    assert.strictEqual(agent.summaryRunner.calls.length, 1);
  });

  await check('/compact: сбой — причина в ответе, история не тронута, агент свободен', async () => {
    const { agent } = longAgent();
    const history = agent.messages.slice();
    agent.summaryRunner = okRunner('без разделов');
    const bad = await agent.compact();
    assert.strictEqual(bad.outcome, 'error');
    assert.match(bad.message, /не по формату/);
    agent.config = { ...agent.config, summaryTimeoutMs: 1000 };
    agent.summaryRunner = ({ signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
    assert.match((await agent.compact()).message, /не ответила за 1 с/);
    assert.deepStrictEqual(agent.messages, history);
    assert.strictEqual(agent.busy, false);
  });

  await check('/compact: «Стоп» обрывает запрос, история не тронута', async () => {
    const { agent } = longAgent();
    const history = agent.messages.slice();
    agent.summaryRunner = ({ signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
    const run = agent.compact();
    agent.abort();
    assert.strictEqual((await run).outcome, 'stopped');
    assert.deepStrictEqual(agent.messages, history);
    assert.strictEqual(agent.busy, false);
  });

  await check('/compact: кот уже сжимает в фоне — ждём его итог, второго запроса нет; во время ответа — отказ', async () => {
    const { agent } = longAgent();
    let release;
    let calls = 0;
    agent.summaryRunner = () => new Promise((r) => { calls++; release = () => r({ blocks: [{ type: 'text', text: REPLY }], usage: null }); });
    agent.maybeSummarize();
    const run = agent.compact();
    release();
    assert.strictEqual((await run).outcome, 'done');
    assert.strictEqual(calls, 1);
    assert.ok(agent.messages[0].summary);
    agent.busy = true;
    await assert.rejects(agent.compact(), /уже работает/);
  });

  await check('/compact: резюме поправили во время сжатия — правка остаётся, об этом сказано', async () => {
    const { agent } = longAgent();
    agent.summaryRunner = okRunner();
    await agent.maybeSummarize();
    let release;
    agent.summaryRunner = () => new Promise((r) => (release = () => r({ blocks: [{ type: 'text', text: REPLY }], usage: null })));
    const run = agent.compact();
    agent.editSummary(agent.memoryInfo().text.replace('тесты на сброс кэша', 'ПРАВКА'));
    release();
    const res = await run;
    assert.strictEqual(res.outcome, 'error');
    assert.match(res.message, /оставлена ваша правка/);
    assert.ok(agent.messages[0].blocks[0].text.includes('ПРАВКА'));
  });

  /* ---------------------------- формат резюме ---------------------------- */
  await check('формат: пять разделов разбираются, код внутри остаётся дословно', () => {
    const s = S.parseSummary(REPLY);
    assert.ok(s, 'не разобрано');
    assert.deepStrictEqual(Object.keys(s), ['task', 'done', 'files', 'decisions', 'todo']);
    assert.ok(s.done.includes(`${FENCE}js\nconst cache = new Map(); // ### TASK внутри кода — не заголовок\n${FENCE}`), 'код пересказан или обрезан');
    assert.ok(s.files.includes('src/loader.js'));
  });

  await check('формат: без любого из разделов — сбой (null)', () => {
    assert.strictEqual(S.parseSummary(REPLY.replace('### TODO', '### NOTES')), null);
    assert.strictEqual(S.parseSummary('просто текст'), null);
  });

  await check('формат: переведённые заголовки (ru, en, fr) тоже разбираются — для правки в окне', () => {
    for (const lang of ['ru', 'en', 'fr']) {
      const text = S.renderSummary(S.parseSummary(REPLY), lang);
      assert.deepStrictEqual(S.parseSummary(text), S.parseSummary(REPLY), lang);
    }
  });

  await check('формат: длинный вывод режется по строкам, открытый блок кода закрывается', () => {
    const code = [FENCE + 'js', ...Array.from({ length: 2000 }, (_, i) => `const line${i} = ${i};`), FENCE].join('\n');
    const out = S.clipPreservingFormat(code, 3000);
    const lines = out.split('\n');
    assert.ok(out.length < 3200);
    assert.ok(lines.every((l) => /^(const line\d+ = \d+;|`{3}(js)?|\[… \d+ lines omitted …\])$/.test(l)), 'строка кода разрезана посередине');
    assert.strictEqual(lines.filter((l) => l.startsWith(FENCE)).length % 2, 0, 'блок кода не закрыт');
  });

  await check('формат: длинный JSON из MCP не превращается в «полуобъект» без пометки', () => {
    const json = JSON.stringify({ items: Array.from({ length: 800 }, (_, i) => ({ id: i, name: `item-${i}` })) });
    const out = S.clipPreservingFormat(json, 2000);
    assert.ok(out.startsWith(FENCE + 'json\n'));
    assert.ok(/\n`{3}\n\[… \d+ lines omitted …\]$/.test(out), out.slice(-80));
  });

  await check('формат: запрос суммаризатора без инструментов, с планом и кодом дословно', async () => {
    const { agent } = longAgent();
    agent.plan = '1. кэш\n2. тесты';
    agent.summaryRunner = okRunner();
    await agent.maybeSummarize();
    const req = agent.summaryRunner.calls[0];
    assert.deepStrictEqual(req.tools, []);
    assert.ok(!req.onText, 'фоновый запрос пишет в чат');
    const text = req.messages[0].blocks[0].text;
    assert.ok(text.startsWith('CURRENT PLAN:\n1. кэш'));
    assert.ok(text.includes(`${FENCE}js\nconst x0 = 0;\n${FENCE}`), 'вывод инструмента пересказан');
    for (const s of S.SECTIONS) assert.ok(req.system.includes(`### ${s.marker}`));
  });

  /* ---------------------------- замена истории ---------------------------- */
  await check('замена: резюме первым сообщением с меткой, хвост начинается с хода пользователя', async () => {
    const { agent, events } = longAgent({ turns: 16, extra: { contextBudget: 12000 } }); // промпт и схемы сами занимают больше 4000
    const before = agent.messages.length;
    agent.summaryRunner = okRunner();
    await agent.maybeSummarize();
    const [first, second] = agent.messages;
    assert.ok(first.summary);
    assert.match(first.blocks[0].text, /^\[Резюме ранней части сессии: \d+ сообщений сжато/);
    assert.ok(first.blocks[0].text.includes('Map вместо объекта'));
    assert.ok(agent.messages.length < before);
    assert.strictEqual(second.role, 'user');
    assert.ok(second.blocks.some((b) => b.type === 'text') && !second.blocks.some((b) => b.type === 'tool_result'), 'хвост начался с результата инструмента');
    assert.ok(events.some((e) => e.type === 'memory_status' && e.state === 'done'));
    assert.ok(agent.requestTokens() < 12000 * 0.7, 'после сжатия запрос всё ещё выше порога');
  });

  await check('замена: повторное сжатие включает прошлое резюме и оставляет одно', async () => {
    const { agent } = longAgent();
    agent.summaryRunner = okRunner();
    await agent.maybeSummarize();
    for (let i = 0; i < 8; i++) {
      for (const m of [user(`ещё ${i} ${'текст '.repeat(60)}`), assistant(`ок ${i}`)]) {
        agent.messages.push(m);
        agent.record(m);
      }
    }
    const runner = okRunner(REPLY.replace('тесты на сброс кэша', 'README'));
    agent.summaryRunner = runner;
    await agent.maybeSummarize();
    assert.ok(runner.calls[0].messages[0].blocks[0].text.includes('PREVIOUS SUMMARY:'));
    assert.strictEqual(agent.messages.filter((m) => m.summary).length, 1);
    assert.ok(agent.messages[0].blocks[0].text.includes('README'));
  });

  await check('замена: старое сжатие (compactIfNeeded) не выбрасывает резюме', async () => {
    const { agent } = longAgent();
    agent.summaryRunner = okRunner();
    await agent.maybeSummarize();
    agent.config = { ...agent.config, contextBudget: 5200 };
    for (let i = 0; i < 6; i++) agent.messages.push(user('x'.repeat(2000)), assistant('ok'));
    agent.compactIfNeeded();
    assert.ok(agent.messages[0].summary, 'резюме выброшено');
  });

  /* --------------------------- целостность журнала --------------------------- */
  await check('журнал: сообщения не теряются, резюме — отдельной записью; после открытия резюме на месте', async () => {
    const { agent, session } = longAgent();
    const before = journalMessages(session.file);
    agent.summaryRunner = okRunner();
    await agent.maybeSummarize();
    const after = journalMessages(session.file);
    assert.deepStrictEqual(after, before, 'журнал изменился');
    const [entry] = journalKinds(session.file, 'summary');
    assert.ok(entry && entry.summary.covered > 0);
    const loaded = Session.load(session.id);
    assert.strictEqual(loaded.messages.length, before.length);
    const again = new Agent({ config: cfg() });
    again.loadHistory(loaded.messages, loaded);
    assert.deepStrictEqual(again.messages.map((m) => JSON.stringify(m.blocks)), agent.messages.map((m) => JSON.stringify(m.blocks)));
    assert.deepStrictEqual(again.memoryInfo().text, agent.memoryInfo().text);
  });

  await check('журнал: «закрыл окно посреди ответа» после сжатия — показанное сохранено', async () => {
    const { agent, session } = longAgent();
    agent.summaryRunner = okRunner();
    await agent.maybeSummarize();
    const n = journalMessages(session.file).length;
    agent.busy = true;
    agent.live = { streamed: 'половина ответа', calls: null, results: null };
    agent.shutdown();
    const msgs = journalMessages(session.file);
    assert.strictEqual(msgs.length, n + 1);
    assert.match(msgs[msgs.length - 1].blocks[0].text, /^половина ответа\n\n\[прервано: окно закрыто\]/);
  });

  await check('журнал: новые сообщения после сжатия получают правильные номера — повторное открытие совпадает', async () => {
    const { agent, session } = longAgent();
    agent.summaryRunner = okRunner();
    await agent.maybeSummarize();
    for (let i = 0; i < 12; i++) {
      for (const m of [user(`дальше ${i} ${'слово '.repeat(60)}`), assistant(`ответ ${i}`)]) {
        agent.messages.push(m);
        agent.record(m);
      }
    }
    await agent.maybeSummarize();
    const loaded = Session.load(session.id);
    const again = new Agent({ config: cfg() });
    again.loadHistory(loaded.messages, loaded);
    assert.deepStrictEqual(again.messages.slice(1).map((m) => JSON.stringify(m.blocks)), agent.messages.slice(1).map((m) => JSON.stringify(m.blocks)));
  });

  /* ------------------------------ сбои запроса ------------------------------ */
  await check('сбой: 429 — история и журнал не тронуты, в чат ошибки нет, повтор на следующем ходе удаётся', async () => {
    const { agent, session, events } = longAgent();
    const history = agent.messages.slice();
    const journal = journalMessages(session.file);
    agent.summaryRunner = async () => {
      const e = new Error('Too Many Requests');
      e.status = 429;
      throw e;
    };
    await agent.maybeSummarize();
    assert.deepStrictEqual(agent.messages, history);
    assert.deepStrictEqual(journalMessages(session.file), journal);
    assert.strictEqual(agent.memoryInfo().error, '429');
    assert.ok(!events.some((e) => e.type === 'error'), 'сбой фона показан как ошибка сессии');
    assert.ok(events.some((e) => e.type === 'memory_status' && e.state === 'failed'));
    assert.strictEqual(journalKinds(session.file, 'background')[0].background.ok, false);
    agent.summaryRunner = okRunner();
    agent.afterTurn(); // как после следующего хода
    await agent.summarizing;
    assert.ok(agent.messages[0].summary, 'повтор не сработал');
    assert.strictEqual(agent.memoryInfo().error, null);
  });

  await check('сбой: таймаут — запрос обрывается, история не тронута', async () => {
    const { agent } = longAgent({ extra: { summaryTimeoutMs: 100 } });
    const history = agent.messages.slice();
    agent.summaryRunner = ({ signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(Object.assign(new Error('timeout'), { name: 'TimeoutError' }))));
    const t0 = Date.now();
    await agent.maybeSummarize();
    assert.ok(Date.now() - t0 < 2000);
    assert.deepStrictEqual(agent.messages, history);
    assert.strictEqual(agent.memoryInfo().error, 'TimeoutError');
  });

  await check('сбой: ответ не по формату — сбой, история не тронута', async () => {
    const { agent } = longAgent();
    const history = agent.messages.slice();
    agent.summaryRunner = okRunner('Вот краткое содержание: всё хорошо.');
    await agent.maybeSummarize();
    assert.deepStrictEqual(agent.messages, history);
    assert.strictEqual(agent.memoryInfo().error, 'format');
  });

  await check('резюме пришло во время хода — применяется на паузе, новые сообщения не теряются', async () => {
    const { agent } = longAgent();
    let release;
    agent.summaryRunner = () => new Promise((r) => (release = () => r({ blocks: [{ type: 'text', text: REPLY }], usage: null })));
    const p = agent.maybeSummarize();
    agent.busy = true; // пользователь отправил сообщение
    const fresh = user('новое сообщение во время сжатия');
    agent.messages.push(fresh);
    release();
    await p;
    assert.ok(!agent.messages[0].summary, 'история заменена посреди хода');
    assert.ok(agent.pendingSummary);
    agent.busy = false;
    agent.afterTurn();
    assert.ok(agent.messages[0].summary);
    assert.strictEqual(agent.messages[agent.messages.length - 1], fresh);
  });

  /* --------------------------- правка резюме --------------------------- */
  await check('правка: применяется к активной истории и пишется в журнал с пометкой', async () => {
    const { agent, session } = longAgent();
    agent.summaryRunner = okRunner();
    await agent.maybeSummarize();
    const text = agent.memoryInfo().text.replace('тесты на сброс кэша', 'тесты на сброс кэша и README');
    const info = agent.editSummary(text);
    assert.ok(info.edited);
    assert.ok(agent.messages[0].summary && agent.messages[0].blocks[0].text.includes('и README'));
    assert.strictEqual(agent.messages.filter((m) => m.summary).length, 1);
    const entries = journalKinds(session.file, 'summary');
    assert.strictEqual(entries.length, 2);
    assert.ok(entries[1].summary.edited);
    const loaded = Session.load(session.id);
    const again = new Agent({ config: cfg() });
    again.loadHistory(loaded.messages, loaded);
    assert.ok(again.messages[0].blocks[0].text.includes('и README'), 'правка не пережила перезапуск');
  });

  await check('правка: без разделов или без резюме — понятная ошибка, история не меняется', async () => {
    const { agent } = longAgent();
    assert.throws(() => agent.editSummary('что угодно'), /Резюме ещё нет/);
    agent.summaryRunner = okRunner();
    await agent.maybeSummarize();
    const before = agent.messages[0];
    assert.throws(() => agent.editSummary('только текст без разделов'), /пять разделов/);
    assert.strictEqual(agent.messages[0], before);
  });

  await check('правка во время сжатия: старый результат выбрасывается, правка пользователя остаётся', async () => {
    const { agent } = longAgent();
    agent.summaryRunner = okRunner();
    await agent.maybeSummarize();
    for (let i = 0; i < 10; i++) {
      for (const m of [user(`ещё ${i} ${'текст '.repeat(60)}`), assistant(`ок ${i}`)]) {
        agent.messages.push(m);
        agent.record(m);
      }
    }
    let release;
    agent.summaryRunner = () => new Promise((r) => (release = () => r({ blocks: [{ type: 'text', text: REPLY.replace('Map', 'WeakMap') }], usage: null })));
    const p = agent.maybeSummarize();
    agent.editSummary(agent.memoryInfo().text.replace('тесты на сброс кэша', 'ПРАВКА'));
    release();
    await p;
    assert.ok(agent.messages[0].blocks[0].text.includes('ПРАВКА'));
  });

  /* ------------------------- маршрут free / paid ------------------------- */
  await check('маршрут: локальная модель и «:free» — бесплатно, внешний API — платно', () => {
    assert.ok(S.isFreeRoute({ baseUrl: 'http://localhost:11434/v1', model: 'q' }));
    assert.ok(S.isFreeRoute({ baseUrl: 'http://127.0.0.1:8080/v1', model: 'q' }));
    assert.ok(S.isFreeRoute({ baseUrl: 'https://openrouter.ai/api/v1', model: 'meta/llama:free' }));
    assert.ok(!S.isFreeRoute({ baseUrl: 'https://api.anthropic.com', model: 'claude' }));
  });

  await check('маршрут: фоновый расход — отдельно от ответов чата, по маршруту, и считается из журнала', async () => {
    const paid = longAgent();
    paid.agent.summaryRunner = okRunner();
    await paid.agent.maybeSummarize();
    assert.deepStrictEqual(paid.agent.memoryInfo().background.paid, { input: 100, output: 40, requests: 1 });
    assert.strictEqual(paid.agent.memoryInfo().background.free.requests, 0);
    assert.ok(!paid.agent.messages.some((m) => m.usage), 'расход фона попал в сообщения чата');
    const [bg] = journalKinds(paid.session.file, 'background');
    assert.strictEqual(bg.background.route, 'paid');

    const free = longAgent({ extra: { backgroundConfig: { provider: 'openai', baseUrl: 'http://localhost:11434/v1', model: 'local-small' } } });
    free.agent.summaryRunner = okRunner();
    await free.agent.maybeSummarize();
    assert.strictEqual(free.agent.summaryRunner.calls[0].config.model, 'local-small', 'не та модель для фона');
    const loaded = Session.load(free.session.id);
    assert.deepStrictEqual(loaded.backgroundUsage.free, { input: 100, output: 40, requests: 1 });
    assert.deepStrictEqual(backgroundUsage(loaded.entries).paid.requests, 0);
  });

  await check('модель фона: по умолчанию модель сессии, отдельный профиль — из настроек', () => {
    const conf = { model: 'main', profiles: [{ id: 'bg', name: 'Фон', provider: 'openai', baseUrl: 'http://localhost:1/v1', model: 'small', apiKey: '' }], backgroundProfile: null };
    assert.strictEqual(profiles.effectiveConfig(conf).backgroundConfig, null);
    const withBg = profiles.effectiveConfig({ ...conf, backgroundProfile: 'bg' });
    assert.strictEqual(withBg.backgroundConfig.model, 'small');
    assert.strictEqual(withBg.model, 'main', 'фоновый профиль сменил модель сессии');
    const a = new Agent({ config: cfg() });
    assert.strictEqual(a.backgroundConfig.model, 'main-model');
  });

  clearInterval(keepAlive);
  fs.rmSync(HOME, { recursive: true, force: true });
  fs.rmSync(WORK, { recursive: true, force: true });
  console.log(failed ? '\nКот-суммаризатор: есть ошибки' : '\nКот-суммаризатор: всё в порядке');
  if (failed) process.exitCode = 1;
}

main();
