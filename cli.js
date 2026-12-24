'use strict';

/**
 * CLI-режим: тот же агент без Electron. Удобно для отладки ядра
 * и для работы на машинах без графической оболочки.
 *
 *   node cli.js                 интерактивно
 *   node cli.js "задача"        один запрос и выход
 *   node cli.js --help          справка: модель и её сервер не запускаются
 *
 * Команды: /undo — вернуть файлы как до ответа, /todo — дела и напоминания, /compact — сжать разговор в резюме, /new — начать новый чат, /exit — выход.
 */

const readline = require('node:readline/promises');
const { stdin, stdout } = require('node:process');
const { loadConfig } = require('./src/core/config');
const { effectiveConfig, findProfile } = require('./src/core/profiles');
const { ensureServer } = require('./src/core/autostart');
const { agentConfig, findAgent } = require('./src/core/agents');
const { creatorConfig } = require('./src/core/creator');
const { defenderConfig } = require('./src/core/defender');
const { cautiousState } = require('./src/core/cautious');
const I18N = require('./src/i18n/i18n');

const { tr } = I18N;
const { Session } = require('./src/core/session');
const { pruneHistory } = require('./src/core/edit-history');
const { McpManager } = require('./src/core/mcp');
const { Agent } = require('./src/core/agent');
const tasks = require('./src/core/tasks');

const HELP = [
  'node cli.js — разговор в терминале',
  'node cli.js "задача" — один запрос и выход',
  'node cli.js --help — эта справка',
  '',
  'Команды в разговоре:',
  '/undo — вернуть файлы как до последнего ответа',
  '/todo — дела и напоминания',
  '/compact — сжать разговор в резюме',
  '/new — начать новый чат',
  '/exit — выход',
];

async function main() {
  const args = process.argv.slice(2);
  if (args.length === 1 && ['--help', '-h'].includes(args[0])) {
    I18N.setLang(loadConfig().language);
    console.log(HELP.map((line) => line && tr(line)).join('\n'));
    return;
  }
  // Активный профиль накладывается так же, как в окне: иначе CLI молча шёл бы
  // в модель из обычных настроек, а не в ту, что выбрана в «Профилях».
  const config = defenderConfig(creatorConfig(agentConfig(effectiveConfig(loadConfig()))));
  I18N.setLang(config.language); // язык сообщений CLI и ядра — как в настройках
  // Сервер активного профиля не запущен, а файл запуска задан — поднимаем его.
  const raw = loadConfig();
  const active = findProfile(raw, raw.activeProfile);
  if (active?.startCommand) {
    const r = await ensureServer(active, { onStatus: (m) => console.log(m) });
    if (!r.ok) console.log(r.error);
  }
  if (cautiousState(config).active) console.log(tr('Осторожный режим: модель без отказов. Команды спрашивают каждый раз, ваши файлы — один раз за чат, yolo закрыт.'));
  pruneHistory(); // старые копии для отката правок
  const mcp = new McpManager();
  const rl = readline.createInterface({ input: stdin, output: stdout });
  // Задания из трубы приходят раньше, чем их спросят (пока подключаются MCP или идёт
  // ответ): без очереди они терялись. На вопрос «Разрешить?» они не отвечают.
  const early = [];
  if (!stdin.isTTY) rl.on('line', (line) => early.push(line));
  // Задача в командной строке: Ctrl+C, пока подключаются MCP, отменяет и её. Без обработчика
  // readline лишь закрывался, а задача после подключения всё равно уходила модели.
  const once = args.join(' ').trim();
  const quit = () => process.exit(130);
  if (once) rl.on('SIGINT', quit);

  const report = await mcp.connectAll(config.mcpServers, { envPassthrough: config.envPassthrough });
  for (const r of report) {
    if (!r.ok) {
      console.log(tr('MCP {server}: ошибка — {error}', { server: r.server, error: r.error }));
      continue;
    }
    const kTokens = Math.ceil(r.tokens / 1000);
    console.log(tr('MCP {server}: {tools} из {total} инструментов (~{k}k токенов)', { server: r.server, tools: r.tools, total: r.total, k: kTokens }));
  }

  let printing = false;
  const emit = (ev) => {
    if (ev.type === 'assistant_text') {
      printing = true;
      stdout.write(ev.text);
    } else if (ev.type === 'assistant_message') {
      if (ev.partial || ev.truncated) {
        // Ответ оборван или обрезан по длине: показываем пометку, с которой
        // он сохранён в историю (последняя строка последнего текста).
        const texts = ev.message.blocks.filter((b) => b.type === 'text');
        const last = (texts[texts.length - 1]?.text || '').split('\n').pop();
        stdout.write(`${printing ? '\n' : ''}${last}`);
        printing = true;
      }
      if (printing) stdout.write('\n');
      printing = false;
    } else if (ev.type === 'tool_call_start') {
      // Модель начала вызов: аргументы ещё генерируются. Рассуждение
      // (assistant_reasoning) в терминал намеренно не печатаем.
      stdout.write(`${printing ? '\n' : ''}${tr('▸ Вызываю инструмент: {name}…', { name: ev.name })}\n`);
      printing = false;
    } else if (ev.type === 'tool_start') {
      console.log(`→ ${ev.name} ${JSON.stringify(ev.input)}`);
      if (ev.name === 'todo' && ev.input?.action === 'add' && (ev.input.in_minutes || ev.input.time)) console.log(`  · ${tr('Напоминания приходят, пока открыто окно d3m3nk0')}`);
    } else if (ev.type === 'tool_end') {
      console.log(`${ev.ok ? '✓' : '✗'} ${ev.name}: ${ev.output.split('\n')[0].slice(0, 120)}`);
    } else if (ev.type === 'turn_end') {
      // Расход за ход. Прочерк — если провайдер usage не прислал.
      const u = ev.usage;
      const parts = u ? [`↑ ${u.input}`, `↓ ${u.output}`] : [];
      if (u?.cacheRead) parts.push(tr('кэш {n}', { n: u.cacheRead }));
      console.log(`  · ${u ? tr('токены: {parts}', { parts: parts.join(' · ') }) : tr('токены: —')}`);
    } else if (ev.type === 'error') {
      console.error(`\n${tr('Ошибка: {message}', { message: ev.message })}`);
    } else if (ev.type === 'guard_stop') {
      console.log(`\n⚠ ${ev.message}`);
    } else if (ev.type === 'info' && (ev.notice || /повтор|переключаюсь|запасная|без вопроса/.test(ev.message))) {
      // Повторы, запасная модель, «Разрешать всегда» — остальное (MCP, контекст) не шумит.
      console.log(`  · ${ev.message}`);
    }
  };

  // Текущий вопрос readline (приглашение «›» или запрос разрешения). Ctrl+C должен
  // уметь его отменить: rl.close() сам по себе ожидающий rl.question() не завершает,
  // и цикл ниже повис бы на await навсегда.
  let questionAbort = null;
  // Ввод кончился (Ctrl+D, конец трубы): readline сам ожидающий вопрос не завершает.
  rl.on('close', () => questionAbort?.abort());
  const ask = async (prompt) => {
    questionAbort = new AbortController();
    try {
      return await rl.question(prompt, { signal: questionAbort.signal });
    } finally {
      questionAbort = null;
    }
  };

  const askPermission = async ({ name, input, kind, reason, explain }) => {
    let ans;
    try {
      if (kind === 'rules_trust') {
        const lines = (input?.allow || []).map((l) => `  - ${l}`).join('\n');
        ans = await ask(`\n${tr('Этот проект ({file}) разрешает агенту без вопроса:', { file: name })}\n${lines}\n${tr('Принять правила проекта? [y/N] ')}`);
        return /^y/i.test(ans.trim());
      }
      for (const e of explain?.items || []) console.log(`\n${tr('Что сделает:')} ${e.what}\n${tr('Чем грозит:')} ${e.risk}\n${tr('Можно вернуть:')} ${e.undo}`);
      if (explain?.more) console.log(tr('… и ещё действий: {n}', { n: explain.more }));
      if (reason) console.log(`\n${reason}`);
      if (kind === 'history_cloud') return /^y/i.test((await ask(`${tr('Отправить историю в облако?')} [y/N] `)).trim());
      // Команду показываем целиком: удаление в хвосте длинной цепочки не должно прятаться за обрезкой.
      const shown = ['run_command', 'web_search', 'web_read'].includes(name) ? JSON.stringify(input) : JSON.stringify(input).slice(0, 200);
      ans = await ask(`\n${tr('Разрешить {name} {input}? [y/N] ', { name, input: shown })}`);
    } catch {
      return false; // вопрос отменён через Ctrl+C — считаем отказом
    }
    return /^y/i.test(ans.trim());
  };

  const newAgent = () => new Agent({ config, session: new Session(undefined, { agent: config.agentId }), mcp, emit, askPermission });
  let agent = newAgent();

  // Ctrl+C во время генерации — «Стоп»: запрос прерывается, полученный текст
  // сохраняется. Ctrl+C на «Разрешить …? [y/N]» — отказ от этого вызова, ход
  // продолжается. Ctrl+C без активного запроса — выход, как раньше.
  const onInterrupt = () => {
    if (agent.busy) {
      if (questionAbort) {
        // Висит запрос разрешения: снимаем только его. agent.abort() здесь не
        // нужен — его сигнал живёт до конца send(), и следующий запрос модели
        // (с отказом инструмента) упал бы с AbortError.
        questionAbort.abort();
      } else {
        agent.abort();
      }
      return;
    }
    // Покой: делаем то же, что readline делает сам, когда своего обработчика нет, —
    // закрываем интерфейс и отменяем ожидающий вопрос. Цикл выходит, MCP закрывается,
    // процесс завершается с кодом 0.
    questionAbort?.abort();
    rl.close();
    if (once) process.exit(130);
  };
  rl.off('SIGINT', quit);
  rl.on('SIGINT', onInterrupt); // терминал: readline перехватывает Ctrl+C сам
  process.on('SIGINT', onInterrupt); // stdin не терминал (pipe)
  const profileTag = config.activeProfileName ? ` · ${tr('профиль «{name}»', { name: config.activeProfileName })}` : '';
  const agentTag = config.agentId ? ` · ${tr('агент «{name}»', { name: findAgent(config, config.agentId).name })}` : '';
  console.log(`d3m3nk0${agentTag} · ${config.provider}/${config.model}${profileTag} · ${config.workdir}`);
  console.log(`${tr('Сессия: {id}', { id: agent.session.id })}\n`);

  if (once) {
    await agent.send(once);
    await mcp.closeAll();
    rl.close();
    return;
  }

  for (;;) {
    let line;
    try {
      line = early.length ? early.shift() : await ask('› ');
    } catch {
      break;
    }
    const text = line.trim();
    if (!text) continue;
    if (text === '/exit' || text === '/quit') break;
    if (text === '/new') {
      await agent.reverse.close(); // плагин разбора — только на один чат
      // Свой журнал у каждого чата: резюме считает сообщения от начала журнала.
      // shutdown() — чтобы фоновое сжатие прежнего чата не дописало сюда своё.
      agent.shutdown();
      agent = newAgent();
      console.log(tr('Новый чат. Прежний сохранён.'));
      console.log(`${tr('Сессия: {id}', { id: agent.session.id })}\n`);
      continue;
    }
    if (text === '/undo') {
      const turn = agent.edits.lastTurn();
      if (!turn) {
        console.log(`${tr('Возвращать нечего: в этом чате агент файлов не менял или всё уже возвращено')}\n`);
        continue;
      }
      const changed = agent.edits.plan({ turn }).filter((f) => f.changed);
      if (changed.length) {
        console.log(`${tr('После этой правки файлы менялись ещё. Всё равно вернуть?')}\n${changed.map((f) => `  ${f.file}`).join('\n')}`);
        const ans = await ask('[y/N] ').catch(() => '');
        if (!/^y/i.test(ans.trim())) continue;
      }
      const res = agent.undoEdits({ turn });
      for (const f of res.done) console.log(tr('Возвращено как было: {files}', { files: `${f.file}${f.removed ? ` (${tr('файла больше нет')})` : ''}` }));
      for (const f of res.failed) console.log(tr('Не удалось вернуть: {error}', { error: `${f.file} — ${f.error}` }));
      console.log('');
      continue;
    }
    if (text === '/todo') {
      try {
        console.log(`${await tasks.tool.run({ action: 'list' })}\n`);
      } catch (e) {
        console.log(`${tr('Ошибка: {message}', { message: e.message })}\n`);
      }
      continue;
    }
    if (text === '/compact') {
      console.log(tr('Сжимаю разговор…'));
      console.log(`${(await agent.compact()).message}\n`);
      continue;
    }
    await agent.send(text);
    console.log('');
  }

  await mcp.closeAll();
  rl.close();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
