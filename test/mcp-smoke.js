'use strict';

/**
 * Проверка MCP-клиента на реальном сервере (REA).
 *
 * Конфигурация берётся НЕ из кода, а из docs/INSTALL.md: тест вырезает JSON-блок
 * из раздела «MCP servers» и подключается ровно по нему. Так пример в
 * документации проверяется как есть, а не по памяти автора.
 *
 * Программ из примера на компьютере нет (Linux, нет REA или Ghidra) — проверка
 * пропускается с кодом 0. Программы есть, а сервер не отвечает — провал.
 *
 * Запуск: node test/mcp-smoke.js
 */

const fs = require('node:fs');
const path = require('node:path');
const { McpManager } = require('../src/core/mcp');

const GUIDE = path.join(__dirname, '..', 'docs', 'INSTALL.md');

/** %ИМЯ% → значение переменной окружения: в примере нет путей конкретного компьютера. */
function expandEnv(value) {
  if (typeof value === 'string') return value.replace(/%([A-Za-z_][A-Za-z0-9_]*)%/g, (m, name) => process.env[name] ?? m);
  if (Array.isArray(value)) return value.map(expandEnv);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, expandEnv(v)]));
  return value;
}

/** Достаёт первый ```json-блок, в котором упоминается "rea". */
function guideMcpConfig() {
  const text = fs.readFileSync(GUIDE, 'utf8');
  const blocks = [...text.matchAll(/```json\s*\n([\s\S]*?)```/g)].map((m) => m[1]);
  for (const block of blocks) {
    if (!block.includes('"rea"')) continue;
    try {
      return expandEnv(JSON.parse(block));
    } catch (e) {
      throw new Error(`JSON в INSTALL.md не разбирается: ${e.message}`);
    }
  }
  throw new Error('В INSTALL.md не найден ```json-блок с конфигурацией "rea"');
}

async function main() {
  const servers = guideMcpConfig();
  const [name, cfg] = Object.entries(servers)[0];

  console.log(`конфиг из INSTALL.md: сервер "${name}"`);
  console.log(`  command: ${cfg.command}`);
  console.log(`  args:    ${JSON.stringify(cfg.args)}`);
  console.log(`  env:     ${JSON.stringify(cfg.env || {})}`);

  const problems = [];
  if (!cfg.command) problems.push('не задан command');
  if (!Array.isArray(cfg.args)) problems.push('args должен быть массивом');
  const missing = [];
  if (cfg.command && !fs.existsSync(cfg.command)) missing.push(`command: ${cfg.command}`);
  for (const arg of Array.isArray(cfg.args) ? cfg.args : []) {
    if (arg.endsWith('.mjs') || arg.endsWith('.js')) {
      if (!fs.existsSync(arg)) missing.push(`скрипт: ${arg}`);
    }
  }
  for (const [key, value] of Object.entries(cfg.env || {})) {
    if (key === 'GHIDRA_INSTALL_DIR' && !fs.existsSync(value)) {
      missing.push(`GHIDRA_INSTALL_DIR: ${value}`);
    }
  }
  if (problems.length) {
    console.error('FAIL: пример в INSTALL.md нерабочий:');
    for (const p of problems) console.error(`  - ${p}`);
    process.exit(1);
  }
  if (missing.length) {
    console.log('ПРОПУЩЕНО: на этом компьютере нет программ из примера в INSTALL.md, проверять нечем:');
    for (const m of missing) console.log(`  - ${m}`);
    return;
  }

  const mgr = new McpManager();
  const report = await mgr.connectAll(servers);
  console.log('подключение:', JSON.stringify(report));

  const defs = mgr.toolDefs;
  console.log('инструментов получено:', defs.length);
  console.log('примеры:', defs.slice(0, 3).map((t) => t.name).join(', '));

  const hasOpenBinary = defs.some((t) => t.name === `mcp__${name}__open_binary`);
  console.log('open_binary доступен:', hasOpenBinary);

  if (defs.some((t) => t.name === `mcp__${name}__binary_session`)) {
    const res = await mgr.call(`mcp__${name}__binary_session`, {});
    const open = /"open":\s*(true|false)/.exec(res);
    console.log('binary_session ответил, open =', open ? open[1] : '?', `(${res.length} символов)`);
  }

  await mgr.closeAll();

  if (!defs.length || !hasOpenBinary) {
    console.error('FAIL: сервер не отдал ожидаемые инструменты');
    process.exit(1);
  }
  console.log('ok   конфиг MCP из INSTALL.md рабочий');
}

main().catch((e) => {
  console.error('FAIL:', e.message);
  process.exit(1);
});
