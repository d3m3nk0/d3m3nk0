'use strict';

/**
 * Тесты на исправления из docs/archive/REVIEW.md. Модель не нужна: отвечает маленький
 * поддельный OpenAI-совместимый сервер прямо в этом файле.
 * Запуск: node test/review-fixes.js (входит в npm test).
 *
 * Каждый тест падал до своего исправления:
 *  1–2. run_command: таймаут и «Стоп» не завершали команду с потомками;
 *  3.   «Стоп», пока висит запрос доступа, не останавливал агента (и при
 *       нескольких вызовах в ходе выдавал себя за защиту от метаний);
 *  4.   вызов без результата в истории ломал каждый следующий запрос (400);
 *  5.   5xx (и 429 без слов «rate limit») не повторялись, когда интерфейс по-французски;
 *  6.   id сессии из окна мог вывести журнал из папки сессий.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const assert = require('node:assert');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'd3m3nk0-review-'));
process.env.D3M3NK0_HOME = path.join(TMP, 'home'); // до require ядра: настоящие настройки не трогаем

const I18N = require('../src/i18n/i18n');
const { runTool } = require('../src/core/tools');
const { Agent } = require('../src/core/agent');
const { Session } = require('../src/core/session');
const { runTurn } = require('../src/core/providers');
const { runWithRetry, classify } = require('../src/core/resilience');
const { prepareForRequest, ORPHAN_RESULT } = require('../src/core/context');

let failed = false;
async function check(name, fn) {
  try {
    await fn();
    console.log(`ok   ${name}`);
  } catch (e) {
    console.log(`FAIL ${name}: ${e.message}`);
    failed = true;
  }
}

/* --------------------------- поддельный сервер --------------------------- */

/**
 * Ведёт себя как строгий API: если у вызова инструмента нет результата в
 * следующем сообщении — 400 (так отвечают Anthropic и OpenAI).
 * Модель «m-503» всегда недоступна (сервер ещё грузит её). Текст «команда» — вызов run_command.
 */
function startServer() {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    const payload = JSON.parse(body || '{}');
    requests.push(payload);
    if (payload.model === 'm-503') {
      res.writeHead(503, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ error: { message: 'model is loading' } }));
    }
    const msgs = payload.messages || [];
    for (let i = 0; i < msgs.length; i++) {
      for (const tc of msgs[i].tool_calls || []) {
        let j = i + 1;
        let found = false;
        while (j < msgs.length && msgs[j].role === 'tool') if (msgs[j++].tool_call_id === tc.id) found = true;
        if (!found) {
          res.writeHead(400, { 'content-type': 'application/json' });
          return res.end(JSON.stringify({ error: { message: `tool_call ${tc.id} has no tool result` } }));
        }
      }
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const sse = (o) => res.write(`data: ${JSON.stringify(o)}\n\n`);
    const last = msgs[msgs.length - 1];
    if (last?.role === 'user' && /три команды/.test(String(last.content))) {
      const calls = [1, 2, 3].map((n) => ({
        index: n - 1, id: `call_${n}`, type: 'function',
        function: { name: 'run_command', arguments: JSON.stringify({ command: `echo ${n} > ran${n}.txt` }) },
      }));
      sse({ choices: [{ index: 0, delta: { tool_calls: calls } }] });
      sse({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] });
    } else if (last?.role === 'user' && /команда/.test(String(last.content))) {
      const fn = { name: 'run_command', arguments: JSON.stringify({ command: 'echo выполнено > ran.txt' }) };
      sse({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_cmd', type: 'function', function: fn }] } }] });
      sse({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] });
    } else {
      sse({ choices: [{ index: 0, delta: { content: 'готово' } }] });
      sse({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] });
    }
    res.end('data: [DONE]\n\n');
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ url: `http://127.0.0.1:${port}/v1`, requests, close: () => new Promise((r) => server.close(r)) });
    });
  });
}

function makeWork(name) {
  const dir = path.join(TMP, name);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function makeAgent(url, workdir, extra = {}) {
  const events = [];
  const config = {
    provider: 'openai', model: 'm-ok', baseUrl: url, apiKey: '', maxTokens: 512, temperature: 0,
    workdir, permissionMode: 'ask', contextBudget: 120000, toolResultTruncateTokens: 400,
    retryDelayMs: 0, fallbackModels: [], language: 'ru', ...extra.config,
  };
  const agent = new Agent({ config, emit: (e) => events.push(e), askPermission: extra.askPermission });
  return { agent, events };
}

/* --------------------------------- тесты --------------------------------- */

async function main() {
  const NODE = JSON.stringify(process.execPath);
  // Две команды подряд: оболочка остаётся родителем node и не подменяется им (exec).
  const longCmd = `${NODE} -e "setTimeout(()=>{},8000)" && ${NODE} -e "0"`;

  await check('run_command: по таймауту команда с потомками завершается сразу, а не после их конца', async () => {
    const t0 = Date.now();
    const out = await runTool('run_command', { command: longCmd, timeout_ms: 400 }, { workdir: makeWork('rc1') });
    const ms = Date.now() - t0;
    assert.match(out, /таймаут/);
    assert.ok(ms < 4000, `ждали ${ms} мс`);
  });

  await check('run_command: «Стоп» (signal) прерывает команду', async () => {
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 300);
    const t0 = Date.now();
    const out = await runTool('run_command', { command: longCmd, timeout_ms: 60000 }, { workdir: makeWork('rc2'), signal: ac.signal });
    const ms = Date.now() - t0;
    assert.match(out, /прервано пользователем/);
    assert.ok(ms < 4000, `ждали ${ms} мс`);
  });

  const srv = await startServer();
  try {
    await check('«Стоп» во время запроса доступа: агент освобождается, вызов не выполняется', async () => {
      const work = makeWork('perm');
      let asked = null;
      // Пользователь не отвечает на карточку, а жмёт «Стоп»; потом всё же «Разрешить».
      const { agent } = makeAgent(srv.url, work, {
        askPermission: () => new Promise((resolve) => (asked = resolve)),
      });
      const sending = agent.send('выполни команда');
      for (let i = 0; i < 100 && !asked; i++) await new Promise((r) => setTimeout(r, 20));
      assert.ok(asked, 'запрос доступа не пришёл');
      agent.abort();
      const settled = await Promise.race([sending.then(() => 'done'), new Promise((r) => setTimeout(() => r('hang'), 2000))]);
      asked(true); // запоздалое «Разрешить»
      if (settled === 'hang') await sending;
      assert.strictEqual(settled, 'done', 'send() не завершился после «Стопа»');
      assert.strictEqual(agent.busy, false);
      await new Promise((r) => setTimeout(r, 300));
      assert.ok(!fs.existsSync(path.join(work, 'ran.txt')), 'команда выполнилась после «Стопа»');
      const results = agent.history.flatMap((m) => m.blocks).filter((b) => b.type === 'tool_result');
      assert.strictEqual(results.length, 1, 'у вызова нет результата-отказа');
      assert.ok(results[0].is_error);
    });

    await check('«Стоп» при трёх вызовах в ходе: «Остановлено пользователем», а не защита от метаний', async () => {
      const work = makeWork('perm3');
      let agent;
      // Пользователь жмёт «Стоп», пока висит карточка первого вызова, и не отвечает.
      ({ agent } = makeAgent(srv.url, work, {
        askPermission: () => {
          agent.abort();
          return new Promise(() => {});
        },
      }));
      const events = [];
      agent.emit = (e) => events.push(e);
      await agent.send('выполни три команды');
      assert.ok(!events.some((e) => e.type === 'guard_stop'), 'сработала защита от метаний');
      assert.ok(events.some((e) => e.type === 'info' && /Остановлено пользователем/.test(e.message)), 'нет «Остановлено пользователем»');
      const texts = agent.history.flatMap((m) => m.blocks).filter((b) => b.type === 'text').map((b) => b.text);
      assert.ok(!texts.some((t) => /защитой от метаний/.test(t)), 'заметка защиты попала в историю');
      const results = agent.history.flatMap((m) => m.blocks).filter((b) => b.type === 'tool_result');
      assert.strictEqual(results.length, 3, 'не у каждого вызова есть результат');
      for (const n of [1, 2, 3]) assert.ok(!fs.existsSync(path.join(work, `ran${n}.txt`)), `команда ${n} выполнилась`);
    });

    await check('вызов без результата в истории (окно закрыли посреди инструмента): следующий запрос проходит', async () => {
      const work = makeWork('orphan');
      const { agent, events } = makeAgent(srv.url, work);
      agent.loadHistory([
        { role: 'user', blocks: [{ type: 'text', text: 'запусти тесты' }] },
        { role: 'assistant', blocks: [{ type: 'tool_use', id: 'call_lost', name: 'run_command', input: { command: 'npm test' } }] },
      ]);
      await agent.send('ну что там?');
      const errors = events.filter((e) => e.type === 'error').map((e) => e.message);
      assert.deepStrictEqual(errors, []);
      const last = agent.history[agent.history.length - 1];
      assert.strictEqual(last.blocks[0].text, 'готово');
    });

    await check('prepareForRequest: недостающий результат добавляется перед текстом, исходник не меняется', () => {
      const msgs = [
        { role: 'assistant', blocks: [{ type: 'tool_use', id: 'a' }, { type: 'tool_use', id: 'b' }] },
        { role: 'user', blocks: [{ type: 'tool_result', id: 'a', content: 'ok' }, { type: 'text', text: 'дальше' }] },
        { role: 'assistant', blocks: [{ type: 'tool_use', id: 'c' }] },
        { role: 'assistant', blocks: [{ type: 'text', text: 'x' }] },
      ];
      const copy = JSON.stringify(msgs);
      const out = prepareForRequest(msgs, 0);
      assert.strictEqual(JSON.stringify(msgs), copy, 'исходный массив изменён');
      assert.deepStrictEqual(out[1].blocks.map((b) => b.id || b.type), ['a', 'b', 'text']);
      assert.strictEqual(out[1].blocks[1].content, ORPHAN_RESULT);
      assert.strictEqual(out[3].role, 'user');
      assert.deepStrictEqual(out[3].blocks.map((b) => b.id), ['c']);
      assert.strictEqual(out.length, 5);
      const whole = [msgs[0], { role: 'user', blocks: [{ type: 'tool_result', id: 'a' }, { type: 'tool_result', id: 'b' }] }];
      assert.strictEqual(prepareForRequest(whole, 0)[1], whole[1], 'целая пара тронута');
    });

    await check('интерфейс по-французски: 503 OpenAI-совместимого сервера → запасная модель', async () => {
      const prev = I18N.getLang();
      I18N.setLang('fr');
      try {
        const infos = [];
        const res = await runWithRetry({
          runTurn,
          config: { provider: 'openai', model: 'm-503', baseUrl: srv.url, apiKey: '', maxTokens: 64, temperature: 0, fallbackModels: ['m-ok'], retryDelayMs: 0 },
          opts: { system: 's', messages: [{ role: 'user', blocks: [{ type: 'text', text: 'привет' }] }], tools: [] },
          onInfo: (m) => infos.push(m),
        });
        assert.strictEqual(res.model, 'm-ok');
        assert.strictEqual(res.blocks[0].text, 'готово');
      } finally {
        I18N.setLang(prev);
      }
    });

    await check('classify: решает по коду HTTP, а не по тексту', () => {
      assert.strictEqual(classify(Object.assign(new Error('API compatible OpenAI 503 : x'), { status: 503 })), 'server');
      assert.strictEqual(classify(Object.assign(new Error('irgendwas'), { status: 429 })), 'busy');
      assert.strictEqual(classify(Object.assign(new Error('bad request'), { status: 400 })), null);
    });
  } finally {
    await srv.close();
  }

  await check('журнал: после оборванной последней строки новые записи не пропадают', () => {
    const say = (text) => ({ kind: 'message', message: { role: 'user', blocks: [{ type: 'text', text }] } });
    const id = '20261205-120000-torn';
    const tear = () => fs.appendFileSync(Session.fileOf(id), '{"ts":1,"entry":{"kind":"mess');
    new Session(id).append(say('один'));
    tear();
    new Session(id).append(say('два'));
    tear();
    Session.rename(id, 'Моё имя');
    const { messages, meta } = Session.load(id);
    assert.deepStrictEqual(messages.map((m) => m.blocks[0].text), ['один', 'два']);
    assert.strictEqual(meta.name, 'Моё имя');
    assert.ok(!/\n\n/.test(fs.readFileSync(Session.fileOf(id), 'utf8')), 'лишние пустые строки');
  });

  await check('id сессии с «../» отвергается: new Session, load, exists', () => {
    for (const bad of ['../evil', '..\\evil', 'a/b', '']) {
      if (bad) assert.throws(() => new Session(bad), /id/, `new Session(${bad})`);
      assert.throws(() => Session.load(bad), /id/, `load(${bad})`);
      assert.throws(() => Session.exists(bad), /id/, `exists(${bad})`);
    }
    assert.ok(!fs.existsSync(path.join(TMP, 'home', 'evil.jsonl')));
    const s = new Session('20261205-120000-abcd');
    assert.strictEqual(Session.load(s.id).messages.length, 0);
  });
}

main()
  .catch((e) => {
    console.log(`FAIL ${e.stack || e}`);
    failed = true;
  })
  .finally(() => {
    fs.rmSync(TMP, { recursive: true, force: true });
    if (failed) process.exitCode = 1;
  });
