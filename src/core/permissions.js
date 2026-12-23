'use strict';

/**
 * «Разрешать всегда»: правила, по которым инструмент не спрашивает подтверждения.
 *
 * Правило — { tool } или для run_command { tool: 'run_command', program }.
 * program — первое слово команды (путь к программе), в нижнем регистре, с «\».
 *
 * Безопасность: команда со склейкой или перенаправлением (& | ; < > ` $( перенос
 * строки) под правило не подпадает НИКОГДА — иначе «разрешённый generer.cmd &
 * del *» выполнился бы без вопроса. Такие команды всегда спрашивают.
 */

const UNSAFE = /[&|;<>`\r\n]|\$\(/;

/**
 * Интерпретаторы и оболочки: в аргументах у них — любой код (`node -e`,
 * `powershell -Command`, `cmd /c`, `python script.py`). Правило «на программу»
 * для них разрешило бы что угодно, поэтому его не предлагаем и не применяем:
 * такие команды всегда спрашивают.
 */
const INTERPRETERS = new Set([
  'cmd', 'powershell', 'pwsh', 'bash', 'sh', 'zsh', 'dash', 'fish', 'wsl', 'busybox',
  'node', 'deno', 'bun', 'python', 'python3', 'py', 'pythonw', 'perl', 'ruby', 'php', 'lua',
  'wscript', 'cscript', 'mshta', 'rundll32', 'regsvr32', 'env', 'sudo', 'runas', 'start', 'call', 'npx',
  // запускают то, что названо в аргументах
  'iex', 'invoke-expression', 'eval', 'exec', 'command', 'nohup', 'nice', 'timeout', 'time', 'setsid', 'stdbuf', 'xargs', 'forfiles',
  'doas', 'su', 'ssh', 'start-process', 'saps', 'tsx', 'ts-node', 'uvx', 'bunx', 'pypy', 'awk', 'gawk',
]);
// С номером версии в имени: python3.12, php8.2, lua5.4.
const VERSIONED = /^(python|pypy|php|lua|perl|ruby|node)w?-?\d[\d.]*$/;

/**
 * Подкоманды git, которые теряют работу или уходят наружу: под правило
 * «git» не подпадают, спрашивают каждый раз. `-c` / `--config-env` позволяют
 * завести псевдоним (`git -c alias.p=push p`), поэтому тоже спрашиваем.
 */
const GIT_RISKY = /(?:^|\s)(?:push|reset|clean|rebase|filter-branch|filter-repo|gc|prune|reflog|update-ref|checkout|restore|switch|stash|rm|mv|branch|tag|remote|config|submodule|worktree|am|apply|cherry-pick|revert|merge|pull|fetch|clone|-c|--config-env(?:=\S*)?|--exec-path(?:=\S*)?|-C)(?=\s|$)/i;

/** Первое слово команды: "C:\Program Files\x.exe" arg → c:\program files\x.exe */
function programOf(command) {
  const m = String(command || '').match(/^\s*(?:"([^"]+)"|(\S+))/);
  if (!m) return '';
  return (m[1] || m[2]).replace(/\//g, '\\').toLowerCase();
}

function isPlainCommand(command) {
  return !UNSAFE.test(String(command || ''));
}

/** Имя программы без папки и расширения: c:\\python\\python.exe → python */
function baseProgram(program) {
  const last = String(program || '').split('\\').pop();
  return last.replace(/\.(exe|cmd|bat|com|ps1)$/i, '');
}

/** Интерпретатор или оболочка — правило на программу для них не годится. */
function isInterpreter(program) {
  const name = baseProgram(program);
  return INTERPRETERS.has(name) || VERSIONED.test(name) || /^cmd(?:\.exe)?\\[a-z]/.test(program); // cmd/c слитно
}

/** Аргументы команды после первого слова. */
function argsOf(command) {
  return String(command || '').replace(/^\s*(?:"[^"]+"|\S+)/, '');
}

/**
 * Можно ли под правило «на программу» выполнить эту команду без вопроса.
 * false — спрашивать: склейка, интерпретатор, рискованная подкоманда git.
 */
function coveredByProgramRule(command) {
  if (!isPlainCommand(command)) return false;
  const program = programOf(command);
  if (!program || isInterpreter(program)) return false;
  if (baseProgram(program) === 'find' && /\s-(?:exec|ok)/.test(command)) return false;
  if (baseProgram(program) === 'git' && GIT_RISKY.test(argsOf(command))) return false;
  return true;
}

/** Подходит ли вызов под одно из правил. */
function isAlwaysAllowed(toolName, input, rules) {
  if (!Array.isArray(rules) || !rules.length) return false;
  for (const r of rules) {
    if (!r || r.tool !== toolName) continue;
    if (toolName !== 'run_command') return true;
    const cmd = input?.command;
    if (r.program && coveredByProgramRule(cmd) && programOf(cmd) === r.program) return true;
  }
  return false;
}

/**
 * Какое правило предложить для кнопки «Разрешать всегда».
 * null — для этого вызова не предлагаем (например, команда со склейкой).
 */
function suggestRule(toolName, input) {
  if (toolName === 'run_command') {
    const cmd = input?.command;
    const program = programOf(cmd);
    if (!program || !coveredByProgramRule(cmd)) return null;
    return { rule: { tool: 'run_command', program }, label: `команды «${program}»` };
  }
  return { rule: { tool: toolName }, label: `все вызовы ${toolName}` };
}

/** Человекочитаемая подпись правила (для списка в настройках). */
function ruleLabel(r) {
  if (r.tool === 'run_command') return `run_command: ${r.program}`;
  return r.tool;
}

function sameRule(a, b) {
  return a && b && a.tool === b.tool && (a.program || '') === (b.program || '');
}

module.exports = { programOf, isPlainCommand, isInterpreter, coveredByProgramRule, isAlwaysAllowed, suggestRule, ruleLabel, sameRule };
