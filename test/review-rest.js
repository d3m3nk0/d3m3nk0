'use strict';

/**
 * Тесты на остаток docs/archive/REVIEW.md (средняя и низкая важность), модель не нужна.
 * Запуск: node test/review-rest.js (входит в npm test).
 *
 * Каждый тест падал до своего исправления:
 *  11. «Разрешать всегда» на git/node/powershell разрешало git push --force и любой код;
 *  14. разбор Markdown квадратичный на тексте с незакрытыми ** / __ / \( ;
 *  15. LoopGuard не считал таймаут команды ошибкой;
 *  16. ошибка «путь вне рабочей папки» обещала настройку, которой нет;
 *  17. вложение из папки «..data» внутри рабочей папки считалось внешним;
 *  19. параллельные вызовы с одним index в потоке склеивались в один;
 *  20. любая ошибка 400/422 со словом «stream» («upstream…») вела к повтору без стрима;
 *  21. MCP-сервер с «__» в имени: вызов уходил не тому серверу;
 *  бэклог: read_file с limit ≤ 0 отдавал почти весь файл или весь;
 *  23. автозапуск на Windows вклеивал путь в строку cmd («%…%» раскрывался).
 */

const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'd3m3nk0-review-rest-'));
process.env.D3M3NK0_HOME = path.join(TMP, 'home'); // до require ядра: настоящие настройки не трогаем

const perms = require('../src/core/permissions');
const { needsApproval, LoopGuard } = require('../src/core/agent');
const { runTool } = require('../src/core/tools');
const I18N = require('../src/i18n/i18n');
const { parseInline } = require('../src/renderer/markdown');
const { attachFile } = require('../src/core/attachments');
const { McpManager } = require('../src/core/mcp');
const { launchServer } = require('../src/core/autostart');
const { findServers, listProcesses, killTree } = require('../src/core/server-switch');
const { runTurn, noStreaming, toOpenAIMessages, toAnthropicMessages } = require('../src/core/providers');
const { runWithRetry } = require('../src/core/resilience');
const { truncateToolResult } = require('../src/core/context');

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

/** Сервер OpenAI на один тест: reply(body, res) отвечает на каждый запрос. */
async function withServer(reply, fn) {
  const seen = [];
  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const part of req) raw += part;
    seen.push(JSON.parse(raw));
    reply(seen.at(-1), res);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const config = { provider: 'openai', model: 'm', apiKey: 'test', baseUrl: `http://127.0.0.1:${server.address().port}/v1`, maxTokens: 100 };
  const started = [];
  try {
    const turn = () => runTurn({ config, system: 's', messages: [{ role: 'user', blocks: [{ type: 'text', text: 'а' }] }], tools: [], onToolStart: (c) => started.push(c.id) });
    await fn({ turn, seen, started, config });
  } finally {
    server.closeAllConnections();
    server.close();
  }
}

async function main() {
  /* ---- 19, 20. Поток OpenAI ---- */

  /** Вызовы, собранные из кусков tool_calls. */
  const collect = async (parts) => {
    let out;
    await withServer((_body, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      for (const tc of parts) res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { tool_calls: [tc] } }] })}\n\n`);
      res.end('data: [DONE]\n\n');
    }, async ({ turn, started }) => {
      const { blocks } = await turn();
      out = { calls: blocks.map((b) => [b.id, b.name, b.input]), started };
    });
    return out;
  };
  const A = ['a', 'read_file', { path: '1' }];
  const B = ['b', 'read_file', { path: '2' }];

  await check('поток: параллельные вызовы с одним index или без него не склеиваются', async () => {
    for (const at of [{ index: 0 }, {}]) {
      const got = await collect([
        { ...at, id: 'a', function: { name: 'read_file', arguments: '{"path":' } },
        { ...at, function: { arguments: '"1"}' } },
        { ...at, id: 'b', function: { name: 'read_file', arguments: '{"path":"2"}' } },
      ]);
      assert.deepStrictEqual(got, { calls: [A, B], started: ['a', 'b'] });
    }
  });

  await check('поток: обычные вызовы как раньше — вперемешку, с повтором id и имени, без id', async () => {
    assert.deepStrictEqual((await collect([
      { index: 1, id: 'b', function: { name: 'read_file', arguments: '{"path":' } },
      { index: 0, id: 'a', function: { name: 'read_file', arguments: '{"path":' } },
      { index: 1, function: { arguments: '"2"}' } },
      { index: 0, function: { arguments: '"1"}' } },
    ])).calls, [A, B]);
    assert.deepStrictEqual((await collect([
      { index: 0, id: 'a', function: { name: 'read_file', arguments: '{"path":' } },
      { index: 0, id: 'a', function: { name: 'read_file', arguments: '"1"}' } },
    ])).calls, [A]);
    // Сервер id не дал: свой, и в следующем ответе — другой, иначе в истории спутались бы результаты.
    const noId = async () => (await collect([{ index: 0, function: { name: 'read_file', arguments: '{"path":"1"}' } }])).calls[0];
    const [one, two] = [await noId(), await noId()];
    assert.deepStrictEqual([one.slice(1), two.slice(1)], [A.slice(1), A.slice(1)]);
    assert.ok(/^call_\w+$/.test(one[0]) && one[0] !== two[0], `${one[0]} ${two[0]}`);
  });

  await check('поток: без стрима повторяем только отказ в стриминге, остальные ошибки видны сразу', async () => {
    for (const s of ['stream is not supported', 'This model does not support streaming', "server doesn't support stream", 'Unsupported parameter: stream', 'Unrecognized request argument supplied: stream', '{"loc":["body","stream"],"msg":"Extra inputs are not permitted"}', 'stream must be false']) assert.ok(noStreaming(s), s);
    for (const s of ['upstream error: model not loaded', 'Invalid request to upstream', 'context is too long to stream', 'max_tokens is not valid. Request had stream enabled', 'bitstream not found']) assert.ok(!noStreaming(s), s);
    const text = 'upstream error: context length not enough';
    await withServer((_body, res) => { res.writeHead(400); res.end(text); }, async ({ turn, seen }) => {
      await assert.rejects(turn(), (e) => e.message.includes(text));
      assert.strictEqual(seen.length, 1, 'повтор скрыл бы настоящую ошибку');
    });
  });
  await check('поток: долгие аргументы вызова (большой файл) — не тишина, тайм-аут их не обрывает', async () => {
    const pause = () => new Promise((r) => setTimeout(r, 100));
    const parts = ['{"path":"a","content":"', ...Array(10).fill('строка '), '"}'];
    const wire = {
      openai: (p, i) => ({ choices: [{ delta: { tool_calls: [{ index: 0, ...(i ? {} : { id: 'a' }), function: { ...(i ? {} : { name: 'write_file' }), arguments: p } }] } }] }),
      anthropic: (p) => ({ type: 'content_block_delta', delta: { type: 'input_json_delta', partial_json: p } }),
    };
    for (const provider of ['openai', 'anthropic']) {
      await withServer(async (_body, res) => {
        const send = (o) => res.write(`data: ${JSON.stringify(o)}\n\n`);
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        if (provider === 'anthropic') send({ type: 'content_block_start', content_block: { type: 'tool_use', id: 'a', name: 'write_file' } });
        for (const [i, p] of parts.entries()) {
          send(wire[provider](p, i));
          await pause();
        }
        if (provider === 'anthropic') {
          send({ type: 'content_block_stop' });
          send({ type: 'message_delta', delta: { stop_reason: 'tool_use' } });
        } else send({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] });
        res.end();
      }, async ({ config }) => {
        const r = await runWithRetry({ runTurn, config: { ...config, provider, idleTimeoutMs: 600, responseTimeoutMs: 5000 }, opts: { system: 's', messages: [], tools: [] } });
        assert.strictEqual(r.blocks[0].input.content, 'строка '.repeat(10), provider);
      });
    }
  });

  await check('поток: ошибка сервера посреди потока видна, а не превращается в пустой ответ', async () => {
    const cases = [
      [{ error: { code: 500, message: 'context size exceeded', type: 'server_error' } }, 500, /context size exceeded/],
      [{ error: { code: 'rate_limited', message: 'slow down' } }, undefined, /slow down/],
      [{ error: 'boom' }, undefined, /boom/],
    ];
    for (const [ev, status, text] of cases) {
      await withServer((_body, res) => {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.end(`data: ${JSON.stringify(ev)}\n\ndata: [DONE]\n\n`);
      }, async ({ turn }) => {
        await assert.rejects(turn(), (e) => text.test(e.message) && e.status === status);
      });
    }
  });

  await check('поток: сервер закрыл соединение, не завершив ответ, — обрыв, а не готовый ответ', async () => {
    const half = {
      openai: [{ choices: [{ delta: { content: 'полов' } }] }, { choices: [{ delta: { tool_calls: [{ index: 0, id: 'a', function: { name: 'list_dir', arguments: '{"path":"sr' } }] } }] }],
      anthropic: [{ type: 'content_block_start', content_block: { type: 'text' } }, { type: 'content_block_delta', delta: { type: 'text_delta', text: 'полов' } }],
    };
    for (const provider of ['openai', 'anthropic']) {
      await withServer((_body, res) => {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.end(half[provider].map((e) => `data: ${JSON.stringify(e)}\n\n`).join(''));
      }, async ({ config }) => {
        await assert.rejects(runTurn({ config: { ...config, provider }, system: 's', messages: [], tools: [] }), (e) => e.code === 'D3_NETWORK', provider);
      });
    }
  });

  await check('история: пустой ответ модели не уходит OpenAI-совместимому серверу', () => {
    const user = (text) => ({ role: 'user', blocks: [{ type: 'text', text }] });
    const sent = toOpenAIMessages('s', [user('а'), { role: 'assistant', blocks: [] }, user('б')]);
    assert.deepStrictEqual(sent.map((m) => [m.role, m.content]), [['system', 's'], ['user', 'а'], ['user', 'б']]);
    const call = toOpenAIMessages('s', [{ role: 'assistant', blocks: [{ type: 'tool_use', id: 'a', name: 'x', input: {} }] }]);
    assert.strictEqual(call[1].tool_calls.length, 1, 'вызов без текста остаётся');
  });

  await check('история для Anthropic: нет текста из одних пробелов, id вызовов — из разрешённых знаков', () => {
    const [ask, answer] = toAnthropicMessages([
      { role: 'assistant', blocks: [{ type: 'text', text: '\n\n' }, { type: 'tool_use', id: 'functions.read_file:0', name: 'read_file', input: {} }] },
      { role: 'user', blocks: [{ type: 'tool_result', id: 'functions.read_file:0', content: 'ok' }] },
    ]);
    assert.deepStrictEqual(ask.content.map((b) => b.type), ['tool_use']);
    assert.match(ask.content[0].id, /^[A-Za-z0-9_-]+$/);
    assert.strictEqual(answer.content[0].tool_use_id, ask.content[0].id);
  });

  await check('запрос: половинка эмодзи после обрезки вывода не уходит на сервер', async () => {
    const content = truncateToolResult('x' + '😀'.repeat(3000), 300);
    assert.ok(!content.isWellFormed(), 'обрезка не задела эмодзи — проверка ни о чём');
    for (const provider of ['openai', 'anthropic']) {
      await withServer((_body, res) => {
        res.writeHead(400);
        res.end('x');
      }, async ({ config, seen }) => {
        const messages = [{ role: 'user', blocks: [{ type: 'tool_result', id: 'a', content }] }];
        await assert.rejects(runTurn({ config: { ...config, provider }, system: 's', messages, tools: [] }));
        const m = seen[0].messages.at(-1);
        const sent = provider === 'openai' ? m.content : m.content[0].content;
        assert.ok(sent.isWellFormed() && sent.includes('😀'), provider);
      });
    }
  });

  /* ---- 11. «Разрешать всегда» для оболочек и git ---- */

  await check('разрешать всегда: для интерпретаторов и оболочек правило не предлагается и не действует', () => {
    for (const command of ['node -e "1"', 'powershell -Command Get-Date', 'cmd /c dir', 'python script.py', 'C:\\Python\\python.exe a.py', 'bash -c ls', 'pwsh.exe -c x']) {
      assert.strictEqual(perms.suggestRule('run_command', { command }), null, `предложено правило для ${command}`);
      const program = perms.programOf(command);
      // Правило могло остаться в настройках с прежних версий — всё равно спрашиваем.
      assert.strictEqual(needsApproval('allow-edits', 'run_command', { command }, [{ tool: 'run_command', program }]), true, `без вопроса: ${command}`);
    }
  });

  await check('разрешать всегда: правило «git» не покрывает push, reset, clean и псевдонимы через -c', () => {
    const rule = perms.suggestRule('run_command', { command: 'git status' });
    assert.deepStrictEqual(rule?.rule, { tool: 'run_command', program: 'git' });
    const ask = (command) => needsApproval('allow-edits', 'run_command', { command }, [rule.rule]);
    for (const ok of ['git status', 'git log --oneline -5', 'git diff', 'git show HEAD']) assert.strictEqual(ask(ok), false, `спросил на ${ok}`);
    for (const bad of ['git push --force', 'git reset --hard HEAD~3', 'git clean -fdx', 'git -c alias.p=push p', 'git branch -D main', 'git checkout -- .', 'git -C ../other status']) {
      assert.strictEqual(ask(bad), true, `без вопроса: ${bad}`);
      assert.strictEqual(perms.suggestRule('run_command', { command: bad }), null, `предложено правило для ${bad}`);
    }
  });

  await check('разрешать всегда: обычная программа по-прежнему разрешается правилом', () => {
    const s = perms.suggestRule('run_command', { command: 'RDM\\outils\\generer.cmd --type torsion' });
    assert.ok(s);
    assert.strictEqual(needsApproval('allow-edits', 'run_command', { command: 'rdm/outils/GENERER.cmd --n 2' }, [s.rule]), false);
  });

  /* ---- 14. Markdown: линейное время на незакрытых метках ---- */

  await check('Markdown: незакрытые **, __, \\(, \\[ и [ не дают квадратичного разбора', () => {
    // До исправления 40 КБ «**a » разбирались ~0,5 с, 160 КБ — секунды.
    for (const unit of ['**a ', '__a ', '\\( x ', '\\[ x ', '[ x ']) {
      const text = unit.repeat(40000);
      const t0 = process.hrtime.bigint();
      const out = parseInline(text);
      const ms = Number(process.hrtime.bigint() - t0) / 1e6;
      assert.ok(ms < 400, `${JSON.stringify(unit)}: ${Math.round(ms)} мс на ${text.length} символов`);
      assert.ok(out.length === 1 && out[0].t === 'text' && out[0].v === text, `${JSON.stringify(unit)}: текст изменился`);
    }
  });

  await check('Markdown: память о незакрытых метках не ломает обычный разбор', () => {
    const types = (s) => parseInline(s).map((t) => t.t).join(',');
    assert.strictEqual(types('** a **b**'), 'text,bold', 'после «** » (пробел) жирный дальше всё равно находится');
    assert.strictEqual(types('**a и **b** c'), 'bold,text');
    assert.strictEqual(types('$$ нет пары, а **жирный** есть'), 'text,bold,text');
    assert.strictEqual(types('\\( x и \\(y\\)'), 'math', 'первая \\( закрывается дальше');
    assert.strictEqual(types('\\(нет пары \\[a\\]'), 'text,math');
    assert.strictEqual(types('__a__ и __b__'), 'bold,text,bold');
    assert.strictEqual(types('$$a$$ и $$b'), 'math,text');
    assert.strictEqual(types('[a [b](https://x.org) [c](javascript:x) [d](mailto:a@b.c)'), 'link,text,link');
  });

  /* ---- 17. Вложение из папки «..data» ---- */

  await check('вложение из подпапки «..data» рабочей папки не копируется как внешнее', async () => {
    const wd = path.join(TMP, 'wd');
    fs.mkdirSync(path.join(wd, '..data'), { recursive: true });
    const src = path.join(wd, '..data', 'отчёт.txt');
    fs.writeFileSync(src, 'x');
    const a = await attachFile({ workdir: wd, src });
    assert.strictEqual(a.rel, path.join('..data', 'отчёт.txt'));
    assert.ok(!fs.existsSync(path.join(wd, 'Вложения')), 'файл скопирован во «Вложения»');

    const outside = path.join(TMP, 'снаружи.txt');
    fs.writeFileSync(outside, 'y');
    const b = await attachFile({ workdir: wd, src: outside });
    assert.ok(b.rel.startsWith('Вложения'), `внешний файл не скопирован: ${b.rel}`);
  });

  /* ---- 21. MCP: «__» в имени сервера ---- */

  await check('MCP: вызов доходит до сервера с «__» в имени и до инструмента с «__»', async () => {
    const calls = [];
    const fake = (server) => ({ callTool: async ({ name }) => (calls.push(`${server}:${name}`), { content: [{ type: 'text', text: 'ok' }] }) });
    const m = new McpManager();
    m.servers.set('my', { client: fake('my'), tools: [{ name: 'mcp__my__x', rawName: 'x' }] });
    m.servers.set('my__srv', { client: fake('my__srv'), tools: [{ name: 'mcp__my__srv__open__file', rawName: 'open__file' }] });
    assert.strictEqual(await m.call('mcp__my__srv__open__file', {}), 'ok');
    assert.strictEqual(await m.call('mcp__my__x', {}), 'ok');
    assert.deepStrictEqual(calls, ['my__srv:open__file', 'my:x']);
    await assert.rejects(m.call('mcp__none__x', {}), /none/);
  });

  /* ---- 15. Таймаут команды — тоже ошибка ---- */

  await check('LoopGuard: три таймаута подряд останавливают агента', async () => {
    // Текст берём у настоящей команды: на Windows и Linux код после таймаута разный.
    const command = `${JSON.stringify(process.execPath)} -e "setTimeout(()=>{}, 5000)"`;
    const real = await runTool('run_command', { command, timeout_ms: 200 }, { workdir: TMP, allowOutside: false });
    for (const content of [real, 'exit code: null (таймаут)']) {
      const guard = new LoopGuard();
      const step = (i) => guard.check([{ id: `c${i}`, name: 'run_command', input: { command: `cmd${i}` } }], [{ id: `c${i}`, content, is_error: false }]);
      assert.strictEqual(step(1), null);
      assert.strictEqual(step(2), null);
      assert.match(step(3) || '', /3 неудачных/, `таймаут не посчитан: ${content}`);
    }
  });

  /* ---- 16. Ошибка о пути наружу говорит, что делать на самом деле ---- */

  await check('путь вне рабочей папки: ошибка не обещает настройку, которой нет, на всех языках', async () => {
    const outside = path.join(TMP, 'other', 'x.txt');
    const workdir = path.join(TMP, 'wd');
    fs.mkdirSync(workdir, { recursive: true });
    const expected = { ru: /скопирует его в рабочую папку/, en: /copy it into the working folder/, fr: /le copier dans le dossier de travail/ };
    try {
      for (const [lang, re] of Object.entries(expected)) {
        I18N.setLang(lang);
        const err = await runTool('read_file', { path: outside }, { workdir, allowOutside: false }).then(() => null, (e) => e);
        assert.ok(err, 'чтение снаружи прошло');
        assert.ok(err.message.includes(outside) && err.message.includes(workdir), err.message);
        assert.doesNotMatch(err.message, /настройк|settings|paramètres/i);
        assert.match(err.message, re);
      }
    } finally {
      I18N.setLang('ru');
    }
  });

  /* ---- read_file: limit меньше единицы ---- */

  await check('read_file: limit ≤ 0 и не число — понятная ошибка, а не весь файл', async () => {
    const ctx = { workdir: TMP, allowOutside: false };
    fs.writeFileSync(path.join(TMP, 'lines.txt'), ['l1', 'l2', 'l3', 'l4', 'l5'].join('\n'));
    const read = (extra) => runTool('read_file', { path: 'lines.txt', ...extra }, ctx);
    for (const limit of [0, -2, 0.5, 'много']) {
      const err = await read({ limit }).then(() => null, (e) => e);
      assert.ok(err, `limit ${limit}: ошибки нет`);
      assert.match(err.message, /limit/);
      assert.ok(err.message.includes(String(limit)), err.message);
    }
    const two = await read({ offset: 2, limit: 2 });
    assert.ok(/l2/.test(two) && /l3/.test(two) && !/l1|l4/.test(two), two);
    // Не задан (или null, как присылают некоторые модели) — по умолчанию.
    for (const extra of [{}, { limit: null }]) assert.match(await read(extra), /l1[^]*l5/);
  });

  /* ---- 23. Автозапуск на Windows: путь не вклеивается в строку cmd ---- */

  await check('автозапуск (Windows): путь с % и & передаётся через окружение, а не в строке cmd', () => {
    const file = 'D:\\Модели\\100% & co\\start.bat';
    let seen;
    const spawnFn = (cmd, args, opts) => {
      seen = { cmd, args, opts };
      return { on() {}, unref() {} };
    };
    launchServer(file, { spawnFn, platform: 'win32' });
    assert.strictEqual(seen.cmd, 'cmd.exe');
    const line = seen.args.join(' ');
    assert.ok(!line.includes('100%') && !line.includes('& co'), `путь в строке cmd: ${line}`);
    assert.strictEqual(seen.opts.env.D3M3NK0_START_FILE, file);
    assert.strictEqual(seen.opts.env.D3M3NK0_START_DIR, path.dirname(file));
    assert.match(line, /"%D3M3NK0_START_FILE%"/);
    // Без окна путь стоит в команде целиком, поэтому такой файл идёт прежним способом.
    launchServer(file, { spawnFn, platform: 'win32', tray: 'x1' });
    assert.strictEqual(seen.args.join(' '), line);
    launchServer('C:\\a b\\go.bat', { spawnFn, platform: 'win32', tray: 'x1' });
    assert.match(seen.args.join(' '), /title d3m3nk0-tray-x1& call "C:\\a b\\go\.bat" \|\|/);
  });

  if (process.platform === 'win32') {
    await check('автозапуск (Windows): имя папки с &, ^, % не выполняется как команда, файл запускается и узнаётся', async () => {
      const base = path.join(TMP, 'start');
      const files = ['a&mkdir PWN&b', 'c^d', '100% & co', 'x%OS%y'].map((d) => path.join(base, d, 'start.bat'));
      const ran = (f) => fs.existsSync(path.join(path.dirname(f), 'ran.txt'));
      for (const f of files) {
        fs.mkdirSync(path.dirname(f), { recursive: true });
        fs.writeFileSync(f, '@echo ok> "%~dp0ran.txt"\r\n@ping -n 5 127.0.0.1 >nul\r\n@exit\r\n');
        launchServer(f);
      }
      let procs = [];
      try {
        for (const until = Date.now() + 15000; !files.every(ran) && Date.now() < until; ) await new Promise((r) => setTimeout(r, 100));
        procs = await listProcesses();
        assert.deepStrictEqual(files.filter((f) => !ran(f)), [], 'файл не запустился');
        assert.ok(!fs.existsSync(path.join(path.dirname(files[0]), 'PWN')), 'выполнена команда из имени папки');
        const found = findServers([{ startCommand: files[0] }], procs);
        assert.strictEqual(found.length, 1, 'свой сервер не узнан');
      } finally {
        // Окна закрываются сами; при неудаче остались бы открытыми.
        for (const p of procs) if (/^cmd\.exe$/i.test(p.name || '') && String(p.command).includes(base)) await killTree(p.pid);
        await new Promise((r) => setTimeout(r, 4500));
      }
    });
  }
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
