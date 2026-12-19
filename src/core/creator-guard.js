'use strict';

/**
 * Запреты режима создателя: папки с ключами (.d3m3nk0, D3M3NK0_HOME) и
 * git-команды push, reset --hard, clean, удаление веток, смена remote.
 *
 * Своих разборов здесь нет: пути сравнивает rules.js (relKey, keysOf) с
 * раскрытыми ссылками из tools.js, команды делит outside-paths.js, git
 * разбирает dangerous.js. Здесь — только что именно запрещено:
 *   - путь, маска или ссылка, ведущие в папку с ключами, в том числе в
 *     аргументах MCP;
 *   - рекурсивное чтение папки, внутри которой лежат ключи (grep -r x .);
 *   - git-команда напрямую, через алиас, обёртку или код в python -c;
 *   - запись в .git и .gitconfig: там появляются алиасы, хуки и remote.
 *
 * Это эвристика, а не песочница: скрипт, который команда запускает, видит
 * весь диск (SECURITY_NOTES 3.1, 3.11).
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { fileURLToPath } = require('node:url');
const { execFileSync } = require('node:child_process');
const { tr } = require('../i18n/i18n');
const { HOME } = require('./config');
const { baseProgram, parseGit, gitLosesWork, WRITE_HINTS } = require('./dangerous');
const { outsidePaths } = require('./outside-paths');
const { realPath, toGlobRegex } = require('./tools');

const WIN = process.platform === 'win32';
const PATH_TOOLS = new Set(['read_file', 'write_file', 'edit_file', 'list_dir', 'glob_search', 'grep_search', 'read_pdf', 'view_image']);
const WRITE_TOOLS = new Set(['write_file', 'edit_file']);

const closed = () => tr('Режим создателя: папка настроек с ключами закрыта');
const closedPath = (p) => tr('Режим создателя: папка настроек с ключами закрыта ({path})', { path: p });
const gitReason = () => tr('Режим создателя: эта git-команда запрещена (push, reset --hard, clean, удаление веток, смена remote) — её выполняет только пользователь');
const gitSettingsReason = () => tr('Режим создателя: настройки и хуки git (.git, .gitconfig) агенту менять нельзя');
const walkReason = () => tr('Режим создателя: команда обходит папку вместе с настройками и ключами (.d3m3nk0). Укажи нужную папку (src, test) или маску файлов либо используй grep_search');

/* ----------------------------- папки с ключами ----------------------------- */

const SETTINGS_DIR = '.d3m3nk0';
const MASK = /[*?[]/;
// «*», «.*», «*.*» — маска «всё подряд»: сама папка под ней — ещё не её содержимое.
const ANY_NAME = /^[.*]+$/;
const MASK_LIMIT = 5000; // путей на один шаг маски
// Сетевой путь до ответа пользователя не открываем (как в outside-paths.js).
const isNetwork = (p) => /^[\\/]{2}(?![?.][\\/])/.test(p);

/** Маска одного имени; [abc] — любой символ: лучше узнать лишнее. */
const nameRegex = (seg) => toGlobRegex(seg.replace(/\[[^\]]*\]/g, '?'));

function listNames(dir) {
  try {
    return fs.readdirSync(dir);
  } catch {
    return [];
  }
}

/** Раскрыть {a,b}: splitCommand режет команду по скобкам. */
function expandBraces(text) {
  let out = String(text);
  for (let i = 0; i < 6; i++) {
    const next = out.replace(/([^\s{}"']*)\{([^\s{}]*,[^\s{}]*)\}([^\s{}"']*)/g, (_, a, list, b) => list.split(',').map((x) => a + x + b).join(' '));
    if (next === out || next.length > 20000) break;
    out = next;
  }
  return out;
}

/**
 * Проверки папок с ключами: .d3m3nk0 (на любой глубине) и D3M3NK0_HOME.
 *   hit(abs) — ведёт ли путь или маска внутрь, как бы он ни был записан;
 *   under(root, names) — лежит ли папка с ключами под root и есть ли в ней
 *   файлы с такими именами (names: null — любые).
 */
function secretPaths(repo, home) {
  const { absPath, relKey, keysOf } = require('./rules'); // rules.js сам подключает режим создателя
  const homeName = relKey(path.dirname(home), home);
  const dirs = [path.join(repo, SETTINGS_DIR), home];
  const named = (root, p) => (relKey(root, p) ?? relKey(path.parse(p).root, p) ?? '').split('/').includes(SETTINGS_DIR);

  const inside = (abs) => {
    if (named(repo, abs)) return true;
    if (isNetwork(abs)) return false;
    return named(realPath(repo), realPath(abs))
      || keysOf(home, abs).length > 0
      || keysOf(path.dirname(home), abs).some((k) => k === homeName || k.startsWith(`${homeName}/`));
  };

  const under = (root, names = null) => !isNetwork(root) && dirs.some((d) => {
    if (!keysOf(root, d).length) return false;
    let files;
    try {
      files = fs.readdirSync(d, { recursive: true });
    } catch {
      return false; // папки нет — и ключей в ней нет
    }
    return names ? files.some((f) => names.some((re) => re.test(path.basename(f)))) : files.length > 0;
  });

  /** Во что на диске раскроется маска. dots: false — «*» не берёт имена с точки, «**» не обходится. */
  const maskReaches = (abs, dots) => {
    if (isNetwork(abs)) return false;
    const { root } = path.parse(abs);
    const segs = abs.slice(root.length).split(/[\\/]+/).filter(Boolean);
    const last = segs.at(-1) || '';
    let found = [root];
    for (const seg of segs) {
      if (seg === '**') return found.some((d) => (inside(d) && fs.existsSync(d)) || (dots && under(d, last === '**' ? null : [nameRegex(last)])));
      if (!MASK.test(seg)) {
        found = found.map((d) => path.join(d, seg));
        continue;
      }
      const any = /^\*+(?:\.\*)?$/.test(seg); // «*.*» в Windows — тоже «всё»
      const re = nameRegex(any ? '*' : seg);
      const fits = (n) => re.test(n) && (dots || !any || !n.startsWith('.'));
      found = found.flatMap((d) => listNames(d).filter(fits).map((n) => path.join(d, n))).slice(0, MASK_LIMIT);
    }
    return found.some((p) => inside(p) && fs.existsSync(p) && !(ANY_NAME.test(last) && !inside(path.dirname(p))));
  };

  const hit = (raw, { dots = true } = {}) => {
    const abs = absPath(repo, raw);
    return inside(abs) || (MASK.test(abs) && maskReaches(abs, dots));
  };
  return { hit, under };
}

/* ------------------ команды, которые читают папку целиком ------------------ */

const COPY_PS = new Set(['copy-item', 'cpi', 'copy']);
const COPY_WIN = new Set(['xcopy', 'robocopy']);
const COPY_SH = new Set(['cp', 'rsync', 'scp']);
const PIPE_READERS = new Set(['get-content', 'gc', 'cat', 'type', 'select-string', 'sls', 'compress-archive', 'cp', ...COPY_PS]);

/**
 * Рекурсивное чтение или копирование: { roots, names } или null.
 * names — маски имён файлов (null — все). Список имён без содержимого
 * (dir /s, ls -R) не в счёт. piped — в команде есть конвейер.
 */
function recursiveRead({ words, later }, piped) {
  const prog = baseProgram(words[0]);
  const args = words.slice(1);
  const has = (re) => args.some((a) => re.test(a));
  /** Значения параметров: --include=X, -Filter X. */
  const values = (re) => args.flatMap((a, i) => {
    const eq = a.indexOf('=');
    if (!re.test(eq < 0 ? a : a.slice(0, eq))) return [];
    return [eq < 0 ? args[i + 1] || '' : a.slice(eq + 1)];
  });
  /** Слова без параметров и без значений перечисленных параметров. */
  const operands = (valued) => {
    const skip = new Set(valued ? values(valued) : []);
    return args.filter((a) => !/^-|^\/[a-z]+(?::.*)?$/i.test(a) && !skip.has(a));
  };
  /** «src/*.js» → папка и имя; без маски — вся папка. */
  const split = (list) => {
    const masked = (a) => MASK.test(path.basename(a));
    return {
      roots: list.length ? list.map((a) => (masked(a) ? path.dirname(a) : a)) : ['.'],
      names: list.length && list.every(masked) ? list.map((a) => path.basename(a)) : null,
    };
  };
  const masks = (re) => {
    const list = values(re).filter((v) => v && !v.startsWith('!')).flatMap((v) => v.split(','));
    return list.length ? list : null;
  };
  const goesTo = (set) => piped && later.some((w) => w.some((x) => set.has(baseProgram(x))));

  if (['grep', 'egrep', 'fgrep'].includes(prog)) {
    if (!has(/^-[a-z]*r|^--(?:dereference-)?recursive$/i)) return null;
    const list = operands(/^--(?:include|exclude|exclude-dir)$/);
    return { ...split(has(/^(?:-[a-z]*[ef]|--regexp|--file)(?:=|$)/) ? list : list.slice(1)), names: masks(/^--include$/) };
  }
  if (prog === 'rg') {
    if (!has(/^--hidden$|^-[a-z]*\.|^-[a-z]*uu/i)) return null; // без них rg скрытые папки пропускает
    return { ...split(operands(/^(?:-g|--i?glob|-t|--type)$/).slice(1)), names: masks(/^(?:-g|--i?glob)$/) };
  }
  if (prog === 'findstr') {
    if (!has(/^\/[a-z]*s[a-z]*$/i)) return null;
    return split(has(/^\/[cg]:/i) ? operands() : operands().slice(1));
  }
  if (COPY_PS.has(prog) || COPY_WIN.has(prog) || COPY_SH.has(prog)) {
    const deep = COPY_PS.has(prog) ? /^-r(?:ec?\w*)?$/i : COPY_WIN.has(prog) ? /^\/(?:s|e|mir)$/i : /^-[a-z]*[ra]|^--(?:recursive|archive)$/i;
    if (!has(deep)) return null;
    const named = has(/^-dest/i);
    const from = operands(/^-dest/i); // куда копируем — не чтение
    if (prog === 'robocopy') return split(from.slice(0, 1));
    return split(named || from.length < 2 ? from : from.slice(0, -1));
  }
  if (prog === 'tar') return /^-?[a-z]*c[a-z]*$/.test(args[0] || '') || has(/^--create$/) ? split(operands()) : null;
  if (prog === 'zip') return has(/^-[a-z]*r/) ? split(operands().slice(1)) : null;
  if (prog === '7z' || prog === '7za') return args[0] === 'a' ? split(operands().slice(2)) : null;
  if (prog === 'compress-archive') return split(operands(/^-dest/i));
  if (['get-childitem', 'gci', 'ls', 'dir'].includes(prog)) {
    const deep = prog === 'ls' && !WIN ? /^-rec/i : /^-r(?:ec?\w*)?$/i;
    if (!has(deep) || !goesTo(PIPE_READERS)) return null;
    const filter = /^-(?:fi\w*|inc\w*|exc\w*)$/i;
    const s = split(operands(filter));
    return { roots: s.roots, names: masks(/^-(?:fi\w*|inc\w*)$/i) || s.names };
  }
  if (prog === 'find') {
    if (!has(/^-(?:exec|execdir|ok|okdir)$/) && !goesTo(new Set(['xargs']))) return null;
    const first = args.findIndex((a) => a.startsWith('-'));
    const roots = first < 0 ? args : args.slice(0, first);
    return { roots: roots.length ? roots : ['.'], names: masks(/^-i?name$/) };
  }
  // for /r [папка] %f in (*.json) do type %f
  if (prog === 'for' && /^\/r$/i.test(args[0] || '')) return { roots: [/^%|^$/.test(args[1] || '') ? '.' : args[1]], names: later[0] || null };
  if (prog === 'git') { // принудительное добавление игнорируемых файлов кладёт ключи в историю
    const g = parseGit(words);
    if (g.sub !== 'add' || !g.args.some((a) => /^-[a-z]*f|^--force$/i.test(a))) return null;
    const list = g.args.filter((a) => !a.startsWith('-'));
    return { roots: (list.length ? list : ['.']).map((a) => path.join(g.dir, a)), names: null };
  }
  return null;
}

/* ----------------------------------- git ----------------------------------- */

// Для мест, которые не разобрать на слова: код в python -c и node -e, git rebase -x "…".
const BLOCKED_GIT = /\bgit\b[^\r\n|;&]*\s(?:push|send-pack|clean|reset\s+--h(?:a(?:rd?)?)?|branch\s+(?:-[a-z]*d|--d(?:elete)?)|update-ref\s+(?:-d|--stdin)|remote\s+(?:add|set-url|remove|rm|rename))(?![\w-])/i;
const blockedText = (text) => BLOCKED_GIT.test(text) || BLOCKED_GIT.test(text.replace(/['",()[\]]+/g, ' '));
// Ищут текст, а не выполняют его — если результат не уходит в оболочку.
const SEARCHERS = new Set(['grep', 'egrep', 'fgrep', 'rg', 'findstr', 'select-string', 'sls']);
const TO_SHELL = /\|\s*(?:&\s*)?(?:\S*[\\/])?(?:sh|bash|zsh|cmd|powershell|pwsh|iex|invoke-expression|xargs|python\w*|node)\b/i;
// Встроенные команды, которые не запускают чужих строк; алиасом git их не подменяет.
const PLAIN_GIT = new Set(['', 'status', 'diff', 'log', 'show', 'add', 'commit', 'checkout', 'switch', 'restore', 'stash', 'tag', 'fetch', 'pull',
  'merge', 'rev-parse', 'rev-list', 'ls-files', 'ls-tree', 'blame', 'init', 'clone', 'rm', 'mv', 'cherry-pick', 'revert', 'describe',
  'grep', 'show-ref', 'shortlog', 'reflog', 'cat-file', 'apply', 'format-patch', 'worktree', 'help', 'version']);
const CONFIG_KEYS = /^(?:alias|remote|url|include|includeif)(?:\.|$)/i;
const CONFIG_ENV = /\bGIT_CONFIG_\w+["']?\s*[=,]/i; // алиас из переменной окружения

/** Значение алиаса или null. Читает сам git: алиас мог появиться любым путём. */
function gitAlias(sub, dir) {
  if (isNetwork(dir)) return 'push'; // к серверу не обращаемся, а проверить нечем — запрет
  try {
    return execFileSync('git', ['-C', dir, 'config', '--get', `alias.${sub}`], {
      encoding: 'utf8', windowsHide: true, timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'],
    }).trim() || null;
  } catch {
    return null; // алиаса нет (код 1) или нет самой папки
  }
}

/** git config …: меняет ли алиасы, remote и подключаемые файлы настроек. */
function configWrites(args) {
  if (args.some((a) => /^(?:-e|--edit|edit)$/.test(a))) return true;
  const at = args.findIndex((a) => CONFIG_KEYS.test(a));
  if (at < 0) return false;
  if (args.some((a) => /^(?:--)?(?:unset|unset-all|remove-section|rename-section)$/.test(a))) return true;
  if (args.some((a) => /^(?:--get.*|-l|--list)$/.test(a)) || /^(?:get|list)$/.test(args.find((a) => !a.startsWith('-')) || '')) return false;
  return args.slice(at + 1).some((a) => !a.startsWith('-'));
}

/** Запрещённая ли git-команда. check(text) — проверить команду из алиаса «!…». */
function gitForbidden(words, base, check, depth = 0) {
  const direct = baseProgram(words[0]).match(/^git-([\w-]+)$/); // git-core\git-push.exe
  const w = direct ? ['git', direct[1], ...words.slice(1)] : words;
  const { sub, args, dir, alias } = parseGit(w);
  const globals = w.slice(1, w.length - args.length - (sub ? 1 : 0));
  if (alias || globals.some((g) => /^(?:--config-env=)?(?:alias|include|includeif)\./i.test(g))) return true;
  if (blockedText(`git ${globals.join(' ')}`)) return true; // -c core.pager="git push"
  if (/[$%!]/.test(sub)) return true; // подкоманда в переменной — не прочитать
  const opts = args.filter((a) => a.startsWith('-'));
  const names = args.filter((a) => !a.startsWith('-'));
  switch (sub) {
    case 'push': case 'send-pack': case 'http-push': case 'clean': case 'for-each-repo': return true;
    case 'lfs': case 'subtree': case 'svn': return ['push', 'dcommit'].includes(names[0]);
    case 'reset': return gitLosesWork(['git', 'reset', ...args], base);
    case 'read-tree': return opts.includes('--reset');
    case 'branch': return opts.some((o) => /^-[a-tv-z]*d/i.test(o) || /^--d(?:e(?:l(?:e(?:te?)?)?)?)?$/.test(o));
    case 'update-ref': return opts.some((o) => o === '-d' || o === '--stdin');
    case 'symbolic-ref': return opts.some((o) => o === '-d' || o === '--delete');
    case 'remote': return ['add', 'set-url', 'remove', 'rm', 'rename', 'set-branches'].includes(names[0]);
    case 'config': return configWrites(args);
    default:
  }
  if (PLAIN_GIT.has(sub)) return false;
  if (blockedText(`git ${args.join(' ')}`)) return true; // rebase -x "git push", submodule foreach git clean
  const value = gitAlias(sub, path.resolve(base, dir));
  if (!value) return false;
  if (depth >= 5) return true;
  if (value.startsWith('!')) return check(`${value.slice(1)} ${args.join(' ')}`);
  const expanded = value.split(/\s+/).map((x) => x.replace(/["']/g, ''));
  return gitForbidden(['git', ...globals, ...expanded, ...args], base, check, depth + 1);
}

/** Запись в настройки и хуки git: алиас и remote меняются и без git config. */
function writesGitSettings(words, base) {
  const text = words.join(' ');
  if (!WRITE_HINTS.test(text) && !/\bsed\b/i.test(text)) return false;
  return words.some((x) => /[\\/]\.git[\\/](?:config|hooks)(?:[\\/.]|$)|[\\/]\.gitconfig$/i.test(path.resolve(base, x.split('>').pop() || '.')));
}

/* ---------------------------------- решение ---------------------------------- */

/** Команда и её варианты без экранирования (cmd ^, PowerShell `, sh \) и со скобками {a,b}. */
function variantsOf(text) {
  const bare = text.replace(/[\^`]\r?\n/g, ' ').replace(/[\^`]/g, '');
  const list = [text, bare, expandBraces(bare)];
  if (!WIN) list.push(expandBraces(text.replace(/\\\n/g, ' ').replace(/\\(?=\S)/g, '')));
  return new Set(list);
}

/** Причина запрета для команды оболочки или null. */
function commandBlock(command, cwd, repo, home, depth = 0) {
  const { hit, under } = secretPaths(repo, home);
  const homeText = path.resolve(home).toLowerCase();
  for (const text of variantsOf(String(command || ''))) {
    if (/\.d3m3nk0/i.test(text) || text.replace(/[\\/]/g, path.sep).toLowerCase().includes(homeText)) return closed();
    if (CONFIG_ENV.test(text)) return gitReason();
    const piped = /\|(?!\|)/.test(text);
    let reason = null;
    const visit = (part) => {
      if (reason) return;
      const { words, raw, base, later } = part;
      const prog = baseProgram(words[0]);
      const check = (inner) => depth >= 4 || !!commandBlock(inner, base, repo, home, depth + 1);
      const isGit = /^git(?:-[\w-]+)?$/.test(prog);
      const hiddenGit = /^\$|^%.+%$/.test(words[0]) && /\bgit\b/i.test(text); // $g='git'; & $g push
      if (isGit || hiddenGit) {
        // «& ('git') push»: скобки отделили программу от подкоманды
        const full = words.length === 1 && later[0] ? [words[0], ...later[0]] : words;
        const fromPipe = words.length === 1 && raw.some((x) => baseProgram(x) === 'xargs'); // echo push | xargs git
        if (fromPipe || gitForbidden(hiddenGit ? ['git', ...full.slice(1)] : full, base, check)) reason = gitReason();
      } else if (!(SEARCHERS.has(prog) && !TO_SHELL.test(text)) && blockedText(words.join(' '))) reason = gitReason();
      if (!reason && writesGitSettings(words, base)) reason = gitSettingsReason();
      const walk = reason ? null : recursiveRead(part, piped);
      if (walk) {
        const names = walk.names ? walk.names.map(nameRegex) : null;
        if (walk.roots.some((r) => under(path.resolve(base, r), names))) reason = walkReason();
      }
    };
    const secret = outsidePaths(text, { workdir: repo, cwd, outside: (p) => (hit(p) ? p : null), visit });
    if (secret.length) return closed();
    if (reason) return reason;
  }
  return null;
}

const COMMAND_KEY = /^(?:command|cmd|commandline|command_line|script|shell)$/i;

/** Причина запрета для аргументов MCP: любая строка может быть путём, command и script — командой. */
function mcpBlock(input, repo, home) {
  const { hit } = secretPaths(repo, home);
  const strings = [];
  const commands = [];
  const collect = (v, key = '') => {
    if (typeof v === 'string') {
      strings.push(v);
      if (COMMAND_KEY.test(key)) commands.push(v);
    } else if (Array.isArray(v)) {
      if (COMMAND_KEY.test(key)) commands.push(v.filter((x) => typeof x === 'string').join(' '));
      v.forEach((x) => collect(x));
    } else if (v && typeof v === 'object') {
      const program = Object.keys(v).find((k) => COMMAND_KEY.test(k) && typeof v[k] === 'string');
      const args = v.args ?? v.arguments;
      if (program && Array.isArray(args)) commands.push([v[program], ...args].join(' '));
      for (const [k, x] of Object.entries(v)) collect(x, k);
    }
  };
  collect(input);

  const paths = [];
  for (const s of strings) {
    if (!s || s.length > 2000 || /[\r\n\0]/.test(s)) continue; // текст, а не путь
    if (/^file:/i.test(s)) {
      try {
        paths.push(fileURLToPath(s));
      } catch {
        paths.push(s.replace(/^file:\/*/i, ''));
      }
    } else if (!/^[a-z][\w+.-]+:\/\//i.test(s)) paths.push(s.replace(/^~(?=$|[\\/])/, () => os.homedir()));
  }
  // Относительный путь и маска отсчитываются от папки из соседнего аргумента или от папки сервера.
  const bases = new Set([repo, process.cwd()]);
  for (const p of paths) {
    const abs = path.resolve(repo, p);
    try {
      if (!isNetwork(abs) && fs.statSync(abs).isDirectory()) bases.add(abs);
    } catch {
      // не папка
    }
  }
  for (const p of paths) {
    const variants = p.includes('{') ? expandBraces(p).split(' ') : [p];
    for (const base of bases) if (variants.some((v) => hit(path.resolve(base, v)))) return closedPath(p);
  }
  for (const c of commands) {
    const blocked = commandBlock(c, repo, repo, home);
    if (blocked) return blocked;
  }
  return null;
}

/** Причина запрета для файлового инструмента или null. */
function toolBlock(toolName, input, repo, home) {
  const { hit } = secretPaths(repo, home);
  const abs = path.resolve(repo, input?.path ? String(input.path) : '.');
  if (hit(abs)) return closedPath(abs);
  // Маска, нацеленная на папку ключей. «**/*.json» не в счёт: сам поиск в неё не заходит.
  const mask = toolName === 'glob_search' ? input?.pattern : toolName === 'grep_search' ? input?.include : null;
  for (const one of mask ? expandBraces(mask).split(/\s+/) : []) {
    const p = path.resolve(abs, one.replace(/\*\*[\\/]+/g, ''));
    if (hit(p, { dots: false })) return closedPath(p);
  }
  if (WRITE_TOOLS.has(toolName)) {
    const { keysOf } = require('./rules');
    if (keysOf(repo, abs).some((k) => k.split('/').includes('.git')) || /[\\/]\.gitconfig$/i.test(abs)) return gitSettingsReason();
  }
  return null;
}

/**
 * Запрет режима создателя для вызова инструмента: текст причины или null.
 * Срабатывает раньше вопроса пользователю — такие вызовы не выполняются вовсе.
 */
function creatorBlock(toolName, input, repo, home = HOME) {
  if (PATH_TOOLS.has(toolName)) return toolBlock(toolName, input, repo, home);
  if (toolName === 'run_command') {
    const cwd = path.resolve(repo, String(input?.cwd || '.'));
    if (secretPaths(repo, home).hit(cwd)) return closedPath(cwd);
    return commandBlock(input?.command, cwd, repo, home);
  }
  if (String(toolName).startsWith('mcp__')) return mcpBlock(input, repo, home);
  return null;
}

module.exports = { creatorBlock };
