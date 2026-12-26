'use strict';

/**
 * Гранулярные права: файл agent.permissions.json в корне рабочей папки и
 * единая точка проверки checkAction() перед каждым действием агента.
 *
 * Файл: «шаблон → глагол → политика».
 *   paths:    [{ match: "src/**", read: "allow", write: "ask" }]
 *   commands: [{ match: "npm test*", run: "allow" }]
 *   tools:    [{ match: "mcp__rea__*", call: "ask" }]
 * Политики allow / ask / deny. Неизвестный ключ, глагол, политика или пустой
 * шаблон — ошибка файла (агент останавливается), а не «ничего» и не «всё».
 *
 * Порядок решения (первое сработавшее решает), см. checkAction():
 *   1. жёсткий слой: запреты режима создателя, ошибка в файле правил, запись
 *      агентом в сам файл правил — правилами не отключается;
 *   2. deny из файла — побеждает всегда, никакой allow его не снимает;
 *   3. вопрос: выход за рабочую папку в yolo, опасный список, команда с путём
 *      вне рабочей папки, ask из файла, неразборчивая команда при запретах на пути;
 *   4. режим «Защитник»: команды, запись и MCP спрашивают всегда, п. 5 и 6 не действуют;
 *      осмотр (security_scan) — без вопроса, но с облачной моделью спрашивает;
 *      проверка файла (file_check) — ещё и о каждом файле вне рабочей папки;
 *      проверка сети (network_check) — ещё и о портах роутера, с его адресом; другой адрес — отказ;
 *      разбор программы (reverse_open) — всегда вопрос; после него чтение этого файла
 *      инструментами плагина (reverse.js) идёт без вопроса, кроме смены модели на облачную;
 *      список «это моё» (security_known) меняется только через вопрос;
 *   4а. «Осторожный режим» (cautious.js): команды и MCP спрашивают каждый раз, чужой
 *      файл — один раз за чат, файл инструкций — всегда; п. 5 и 6 не действуют;
 *   4б. дела (todo): создать, показать и отметить — без вопроса; удалить больше одного за ход —
 *      вопрос всегда; изменить и удалить одно — по режиму;
 *   4в. интернет (web_search, web_read): выключен — отказ; незнакомый адрес, похожее на ключ или на
 *      прочитанное здесь — вопрос всегда; иначе ask спрашивает, allow-edits и yolo — нет;
 *   5. allow из файла — только если файл принят пользователем;
 *   6. «Разрешать всегда» и режим (ask / allow-edits / yolo); в allow-edits
 *      write_file поверх чужого непустого файла спрашивает.
 *
 * Нет файла — поведение в точности как без этого модуля (кроме жёсткого
 * запрета агенту создавать или менять сам agent.permissions.json).
 *
 * Это эвристика, а не песочница: команды разбираются приближённо (см. docs/SAFETY.md,
 * «Чего защита не делает»).
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { tr } = require('../i18n/i18n');
const { coveredByProgramRule, isAlwaysAllowed, isInterpreter, programOf } = require('./permissions');
const { isDangerous, fileDeletions, hiddenLaunches, gitDiscards, commandCwd, splitCommand, stripPrefixes, innerCommands, parseGit, baseProgram, WRITE_HINTS } = require('./dangerous');
const { alwaysAsks } = require('./command-risks');
const { outsidePaths } = require('./outside-paths');
const { creatorBlock } = require('./creator');
const { knownQuestion } = require('./scan-compare');
const { pathProblem } = require('./file-check');
const { routerQuestion } = require('./network-check');
const { deleteQuestion, isHarmless } = require('./tasks');
const { WEB_TOOLS } = require('./web-search');

const RULES_FILE = 'agent.permissions.json';
const RULES_KEY = RULES_FILE; // ключ пути файла правил после нормализации
const POLICIES = new Set(['allow', 'ask', 'deny']);
const SECTIONS = { paths: ['read', 'write'], commands: ['run'], tools: ['call'] };
const RANK = { deny: 3, ask: 2, none: 1, allow: 0 };

const READ_ONLY_TOOLS = new Set(['read_file', 'list_dir', 'glob_search', 'grep_search', 'view_image', 'read_pdf', 'file_check']);
// Память и скиллы остаются на все будущие чаты: указание из прочитанного файла
// не должно попасть туда молча, поэтому спрашивают и в allow-edits.
const LASTING_TOOLS = new Set(['memory', 'skill_save']);
const WRITE_TOOLS = new Set(['write_file', 'edit_file']);
// Эти файлы агент читает как правила в каждом новом чате (см. agent.js, projectRuleFiles).
const INSTRUCTION_FILES = ['D3M3NK0.md', 'AGENTS.md', 'CLAUDE.md'];
const INSTRUCTION_KEYS = new Set(INSTRUCTION_FILES.map((f) => f.toLowerCase()));
const PATH_TOOLS = new Set([...READ_ONLY_TOOLS, ...WRITE_TOOLS, 'reverse_open']);
// Осмотр компьютера: только читает, но пути в проекте у него нет — правила paths не про него.
READ_ONLY_TOOLS.add('security_scan');

/* ------------------------------ нормализация путей ------------------------------ */

/**
 * Один сегмент пути в форме для сравнения: NFC, без потока NTFS (`имя:поток`,
 * `::$DATA`), без точек и пробелов в конце (Windows их отбрасывает:
 * `.env.` — это `.env`), в нижнем регистре.
 */
function cleanSegment(seg) {
  let s = String(seg).normalize('NFC');
  const colon = s.indexOf(':');
  if (colon > 0) s = s.slice(0, colon);
  if (s !== '.' && s !== '..') s = s.replace(/[. ]+$/, '');
  return s.toLowerCase();
}

/** Убрать префиксы `\\?\` и `\\.\` (длинные пути Windows). */
function stripLongPrefix(p) {
  return String(p).replace(/^[\\/]{2}[?.][\\/](?:unc[\\/])?/i, (m) => (/unc/i.test(m) ? '\\\\' : ''));
}

/** Абсолютный путь из сырого (относительно base). */
function absPath(base, raw) {
  const p = stripLongPrefix(String(raw ?? '.')).normalize('NFC');
  return path.isAbsolute(p) ? path.normalize(p) : path.resolve(base, p);
}

/**
 * Ключ пути относительно рабочей папки: «src/app.js». null — путь вне папки.
 * Сравнение без учёта регистра и с очисткой сегментов (см. cleanSegment).
 */
function relKey(workdir, abs) {
  const wd = path.resolve(String(workdir)).normalize('NFC');
  const a = path.resolve(stripLongPrefix(abs)).normalize('NFC');
  let rel = path.relative(wd, a);
  // На Linux relative чувствителен к регистру — сравниваем ещё и в нижнем.
  if (rel.startsWith('..') || path.isAbsolute(rel)) rel = path.relative(wd.toLowerCase(), a.toLowerCase());
  if (rel === '..' || rel.startsWith(`..${path.sep}`) || rel.startsWith('../') || path.isAbsolute(rel)) return null;
  // «\» — разделитель и там, где ОС считает его частью имени: «..» после него тоже сворачиваем.
  const out = [];
  for (const seg of rel.split(/[\\/]+/).map(cleanSegment)) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (!out.length) return null;
      out.pop();
    } else out.push(seg);
  }
  return out.join('/');
}

/**
 * Настоящий путь с раскрытыми ссылками (symlink, junction). Файла может ещё не
 * быть: раскрываем ближайшего существующего предка и дописываем хвост.
 */
function realPath(abs) {
  let head = abs;
  const tail = [];
  for (;;) {
    try {
      return path.join(fs.realpathSync.native(head), ...tail);
    } catch {
      const up = path.dirname(head);
      if (up === head) return abs;
      tail.unshift(path.basename(head));
      head = up;
    }
  }
}

/** Ключи пути: как написан и с раскрытыми ссылками (без повторов, без внешних). */
function keysOf(workdir, abs) {
  const keys = new Set();
  const lit = relKey(workdir, abs);
  if (lit !== null) keys.add(lit);
  const real = relKey(realPath(path.resolve(String(workdir))), realPath(abs));
  if (real !== null) keys.add(real);
  return [...keys];
}

/* ---------------------------------- шаблоны ---------------------------------- */

const err = (msg, vars) => new Error(tr(msg, vars));

/** Шаблон пути → { re, score }. Ошибка — пустой, абсолютный, с «..», с незакрытой «{». */
function compilePathGlob(raw) {
  if (typeof raw !== 'string' || !raw.trim()) throw err('пустой шаблон match');
  let p = raw.trim().normalize('NFC').replace(/\\/g, '/');
  if (/^(?:[a-z]:|\/|~)/i.test(p)) throw err('шаблон «{match}» должен быть путём относительно рабочей папки', { match: raw });
  p = p.replace(/^(?:\.\/)+/, '').replace(/\/+$/, '');
  if (!p) throw err('пустой шаблон match');
  if (p.split('/').some((s) => s === '..')) throw err('шаблон «{match}»: «..» в шаблоне не допускается', { match: raw });
  p = p.split('/').map((s) => (/[*?{]/.test(s) ? s.toLowerCase() : cleanSegment(s))).join('/');
  // Шаблон без «/» — имя на любой глубине, как в .gitignore.
  if (!p.includes('/')) p = `**/${p}`;
  return { re: new RegExp(`^${globBody(p, raw, true)}$`), score: literalScore(p) };
}

/** Шаблон команды или инструмента: `*` — что угодно, `?` — один символ. */
function compileTextGlob(raw) {
  if (typeof raw !== 'string' || !raw.trim()) throw err('пустой шаблон match');
  const p = normCommand(raw);
  return { re: new RegExp(`^${globBody(p, raw, false)}$`), score: literalScore(p) };
}

function globBody(p, raw, isPath) {
  let out = '';
  let inBrace = false;
  for (let i = 0; i < p.length; i++) {
    const c = p[i];
    if (c === '*') {
      if (isPath && p[i + 1] === '*') {
        if (p[i + 2] === '/') {
          out += '(?:.*/)?';
          i += 2;
        } else {
          out += '.*';
          i += 1;
        }
      } else out += isPath ? '[^/]*' : '.*';
    } else if (c === '?') out += isPath ? '[^/]' : '.';
    else if (c === '{') {
      if (inBrace) throw err('шаблон «{match}»: вложенные «{ }» не поддерживаются', { match: raw });
      inBrace = true;
      out += '(?:';
    } else if (c === '}' && inBrace) {
      inBrace = false;
      out += ')';
    } else if (c === ',' && inBrace) out += '|';
    else out += c.replace(/[.+^$()|[\]\\}]/g, '\\$&');
  }
  if (inBrace) throw err('шаблон «{match}»: незакрытая «{»', { match: raw });
  // Шаблон папки накрывает и её содержимое: «dist» и «dist/**» — одно и то же.
  return isPath ? `${out}(?:/.*)?` : out;
}

const literalScore = (p) => p.replace(/[*?{},]/g, '').length;

/** Команда для сравнения: NFC, нижний регистр, пробелы схлопнуты. */
function normCommand(s) {
  return String(s ?? '').normalize('NFC').toLowerCase().replace(/\s+/g, ' ').trim();
}

/* ------------------------------- разбор файла ------------------------------- */

/**
 * Текст файла → правила. Бросает Error с понятной причиной; для битого JSON —
 * сообщение JSON.parse (в Node 22 в нём строка и столбец).
 */
function parseRules(text) {
  let data;
  try {
    data = JSON.parse(String(text).replace(/^﻿/, ''));
  } catch (e) {
    throw err('битый JSON: {error}', { error: e.message });
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw err('ожидается объект { "paths": [...], "commands": [...], "tools": [...] }');
  for (const key of Object.keys(data)) {
    if (key !== 'version' && key !== 'comment' && !SECTIONS[key]) throw err('неизвестный раздел «{key}»', { key });
  }
  if (data.version !== undefined && data.version !== 1) throw err('неизвестная версия {version} (поддерживается 1)', { version: JSON.stringify(data.version) });
  const rules = { paths: [], commands: [], tools: [] };
  for (const [section, verbs] of Object.entries(SECTIONS)) {
    const list = data[section];
    if (list === undefined) continue;
    if (!Array.isArray(list)) throw err('раздел «{section}» должен быть списком', { section });
    list.forEach((r, i) => {
      const where = `${section}[${i}]`;
      if (!r || typeof r !== 'object' || Array.isArray(r)) throw err('{where}: правило должно быть объектом', { where });
      let compiled;
      try {
        compiled = section === 'paths' ? compilePathGlob(r.match) : compileTextGlob(r.match);
      } catch (e) {
        throw err('{where}: {error}', { where, error: e.message });
      }
      const policies = {};
      for (const [k, v] of Object.entries(r)) {
        if (k === 'match' || k === 'comment') continue;
        if (!verbs.includes(k)) throw err('{where}: неизвестный глагол «{verb}» (можно: {verbs})', { where, verb: k, verbs: verbs.join(', ') });
        if (!POLICIES.has(v)) throw err('{where}: неизвестная политика «{policy}» (можно: allow, ask, deny)', { where, policy: String(v) });
        policies[k] = v;
      }
      if (!Object.keys(policies).length) throw err('{where}: нет ни одного глагола ({verbs})', { where, verbs: verbs.join(', ') });
      rules[section].push({ match: String(r.match).trim(), ...compiled, policies, index: i });
    });
  }
  return rules;
}

/** Строки allow для диалога принятия: «писать в dist/**». */
/**
 * run: allow для интерпретатора или оболочки (`python …`, `node …`,
 * `powershell …`) не действует никогда: такие команды спрашивают всегда
 * (coveredByProgramRule). В диалоге принятия их нельзя показывать как
 * «разрешает без вопроса».
 */
function allowHasNoEffect(verb, match) {
  if (verb !== 'run') return false;
  const program = programOf(match).replace(/[*?]+$/, '');
  return !!program && isInterpreter(program);
}

/** allow-строки для диалога принятия: { allows, ignored } — действующие и те, что не действуют. */
function allowLines(rules) {
  const allows = [];
  const ignored = [];
  const say = { read: 'читать {match}', write: 'писать в {match}', run: 'запускать {match}', call: 'вызывать {match}' };
  for (const section of Object.keys(SECTIONS)) {
    for (const r of rules[section]) {
      for (const [verb, policy] of Object.entries(r.policies)) {
        if (policy !== 'allow') continue;
        (allowHasNoEffect(verb, r.match) ? ignored : allows).push(tr(say[verb], { match: r.match }));
      }
    }
  }
  return { allows, ignored };
}

const parsedCache = new Map(); // hash → rules

/**
 * Снимок правил рабочей папки. Читается каждый раз (файл маленький) и
 * разбирается заново только при смене содержимого. Снимок неизменен: правка
 * файла посреди вызова на этот вызов не влияет.
 *   { exists: false } — файла нет, поведение как раньше;
 *   { exists: true, file, hash, rules, allows, ignored } — правила (ignored —
 *     allow, которые не действуют: интерпретаторы);
 *   { exists: true, file, hash, error } — файл с ошибкой: агент останавливается.
 */
function loadRules(workdir) {
  if (!workdir) return Object.freeze({ exists: false });
  const file = path.join(workdir, RULES_FILE);
  let text;
  try {
    const st = fs.statSync(file);
    if (!st.isFile()) return Object.freeze({ exists: true, file, hash: '', error: tr('{file} — не файл', { file: RULES_FILE }) });
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return Object.freeze({ exists: false });
    return Object.freeze({ exists: true, file, hash: '', error: tr('не удалось прочитать: {error}', { error: e.message }) });
  }
  const hash = crypto.createHash('sha256').update(text).digest('hex');
  try {
    let rules = parsedCache.get(hash);
    if (!rules) {
      rules = parseRules(text);
      if (parsedCache.size > 20) parsedCache.clear();
      parsedCache.set(hash, rules);
    }
    return Object.freeze({ exists: true, file, hash, rules, ...allowLines(rules) });
  } catch (e) {
    return Object.freeze({ exists: true, file, hash, error: e.message });
  }
}

/* ------------------------------- политики путей ------------------------------- */

/**
 * Политика одного глагола для набора ключей пути.
 * Внутри ключа: любой deny побеждает; между allow и ask — самый конкретный
 * шаблон, при равенстве ask. Между ключами (путь как написан и настоящий) —
 * худшее: deny > ask > нет правила > allow (allow нужен для каждого ключа).
 */
function pathPolicy(rules, verb, keys) {
  if (!rules || !keys.length) return { policy: 'none' };
  let worst = null;
  for (const key of keys) {
    const ancestors = [key];
    for (let k = key; k.includes('/'); ) ancestors.push((k = k.slice(0, k.lastIndexOf('/'))));
    let best = null;
    let deny = null;
    for (const r of rules.paths) {
      const policy = r.policies[verb];
      if (!policy) continue;
      if (!ancestors.some((a) => r.re.test(a))) continue;
      if (policy === 'deny') {
        deny = deny || r;
        continue;
      }
      if (!best || r.score > best.rule.score || (r.score === best.rule.score && policy === 'ask')) best = { policy, rule: r };
    }
    const cur = deny ? { policy: 'deny', rule: deny } : best || { policy: 'none' };
    if (!worst || RANK[cur.policy] > RANK[worst.policy]) worst = cur;
  }
  return { ...worst, verb };
}

/** Политика для текста (команда или имя инструмента): та же логика. */
function textPolicy(list, verb, texts) {
  let worst = null;
  for (const text of texts) {
    let best = null;
    let deny = null;
    for (const r of list) {
      const policy = r.policies[verb];
      if (!policy || !r.re.test(text)) continue;
      if (policy === 'deny') {
        deny = deny || r;
        continue;
      }
      if (!best || r.score > best.rule.score || (r.score === best.rule.score && policy === 'ask')) best = { policy, rule: r };
    }
    const cur = deny ? { policy: 'deny', rule: deny } : best || { policy: 'none' };
    if (!worst || RANK[cur.policy] > RANK[worst.policy]) worst = cur;
  }
  return { ...(worst || { policy: 'none' }), verb };
}

/** Скрыть ли путь от list_dir / glob_search / grep_search (read: deny). */
function readDenied(snap, workdir, abs) {
  if (!snap?.rules) return false;
  return pathPolicy(snap.rules, 'read', keysOf(workdir, abs)).policy === 'deny';
}

/* ------------------------------- разбор команды ------------------------------- */

/**
 * Грубый токенайзер оболочки: сегменты (по && || ; | & и переводу строки),
 * в сегменте — слова и перенаправления. Кавычки "…" и '…' держат слово целым.
 */
function tokenize(command) {
  const segments = [];
  let seg = [];
  let word = '';
  let quoted = false;
  let redir = null; // '>' или '<' — следующее слово будет его целью
  const flushWord = () => {
    if (word || quoted) {
      seg.push(redir ? { redir, v: word } : { v: word });
      redir = null;
    }
    word = '';
    quoted = false;
  };
  const flushSeg = () => {
    flushWord();
    if (seg.length) segments.push(seg);
    seg = [];
  };
  const s = String(command || '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '"' || c === "'") {
      const end = s.indexOf(c, i + 1);
      word += end < 0 ? s.slice(i + 1) : s.slice(i + 1, end);
      quoted = true;
      i = end < 0 ? s.length : end;
    } else if (/\s/.test(c) && c !== '\n' && c !== '\r') flushWord();
    else if (c === '\n' || c === '\r' || c === ';' || c === '|' || c === '&') {
      flushSeg();
      if ((c === '|' || c === '&') && s[i + 1] === c) i++;
    } else if (c === '>' || c === '<') {
      // 2> / *> / 1>> — цифра или * перед стрелкой относится к ней.
      if (/^[0-9*]$/.test(word) && !quoted) word = '';
      flushWord();
      if (s[i + 1] === '>') i++;
      if (s[i + 1] === '&' && /[0-9]/.test(s[i + 2] || '')) {
        i += 2; // 2>&1 — не файл
        continue;
      }
      redir = c;
    } else word += c;
  }
  flushSeg();
  return segments;
}

const WRITE_PROGRAMS = new Set([
  'out-file', 'set-content', 'sc', 'add-content', 'ac', 'clear-content', 'clc', 'new-item', 'ni', 'tee', 'tee-object',
  'touch', 'mkdir', 'md', 'del', 'erase', 'rm', 'ri', 'remove-item', 'rd', 'rmdir', 'move', 'mv', 'mi', 'move-item',
  'ren', 'rename', 'rename-item', 'rni', 'copy', 'cp', 'cpi', 'copy-item', 'xcopy', 'robocopy', 'expand-archive',
  'tar', '7z', 'unzip', 'truncate', 'dd', 'sed', 'attrib', 'icacls', 'mklink', 'curl', 'wget', 'iwr', 'invoke-webrequest',
  'irm', 'invoke-restmethod', 'start-bitstransfer',
]);

const baseName = (w) => String(w).split(/[\\/]/).pop().toLowerCase().replace(/\.(exe|cmd|bat|com|ps1)$/, '');

/** Та же часть команды без обёрток: (git push), git.exe push, sudo git push, git -C . push → git push. */
function plainSegments(command) {
  return splitCommand(command).flatMap((raw) => {
    const words = stripPrefixes(raw);
    if (!words.length) return [];
    const prog = baseProgram(words[0]);
    const out = [[prog, ...words.slice(1)]];
    if (prog === 'git') {
      const { sub, args } = parseGit(words);
      out.push([prog, sub, ...args]);
    }
    return out.map((w) => normCommand(w.join(' ')));
  });
}

/** Похожие на путь части слова: @файл, имя=@файл, --opt=файл, -Param:файл, (gc файл). */
function pathCandidates(word) {
  let w = String(word || '').trim();
  if (!w || /:\/\//.test(w)) return [];
  const out = [];
  const at = w.match(/^[^@=]*=@(.+)$/) || w.match(/^@(.+)$/);
  if (at) w = at[1].split(';')[0];
  else {
    const opt = w.match(/^--?[a-z][\w-]*[=:](.+)$/i);
    if (opt) w = opt[1];
  }
  w = w.replace(/^\$?\(+/, '').replace(/\)+$/, '').replace(/^["']|["']$/g, '');
  if (!w || w.startsWith('-') || /^\/[a-z?]{1,2}$/i.test(w) || /^\$|^%/.test(w)) return out;
  out.push(w);
  return out;
}

/** Признаки, что пути в команде не прочитать: переменные, экранирование, склейка строк, base64. */
const OPAQUE = /\$[\w{(:]|%[\w]+%|`|\^|-e(?:nc|ncodedcommand)?\s|frombase64string|\biex\b|invoke-expression|["']\s*\+|\+\s*["']|-join\b|\[char\]/i;

/**
 * Что команда читает и пишет (эвристика).
 *   segments — нормализованные команды (с развёрнутыми cmd /c, powershell -c, bash -c…);
 *   reads / writes — абсолютные пути; opaque — пути могли не распознаться.
 */
function analyzeCommand(command, cwd, depth = 0) {
  const res = { segments: [], reads: [], writes: [], opaque: OPAQUE.test(String(command || '')), writeish: false };
  res.segments.push(...plainSegments(command));
  for (const words of tokenize(command)) {
    const own = stripPrefixes(words.filter((w) => !w.redir).map((w) => w.v));
    const inner = depth < 4 && own.length ? innerCommands(own).filter((x) => x.trim()) : [];
    for (const text of inner) {
      const sub = analyzeCommand(text, cwd, depth + 1);
      res.segments.push(...sub.segments);
      res.reads.push(...sub.reads);
      res.writes.push(...sub.writes);
      res.opaque = res.opaque || sub.opaque;
      res.writeish = res.writeish || sub.writeish;
    }
    const text = words.map((w) => w.v).join(' ');
    res.segments.push(normCommand(text));
    const prog = baseName(words[0]?.v || '');
    const writeSeg = WRITE_PROGRAMS.has(prog) || words.some((w) => w.redir === '>') || WRITE_HINTS.test(text);
    if (writeSeg) res.writeish = true;
    for (const w of words) {
      for (const cand of pathCandidates(w.v)) {
        const abs = absPath(cwd, cand);
        if (w.redir === '>') res.writes.push(abs);
        else {
          res.reads.push(abs);
          if (writeSeg) res.writes.push(abs);
        }
      }
    }
  }
  return res;
}

/* ---------------------------------- решение ---------------------------------- */

const VERB_OF = (tool) => (WRITE_TOOLS.has(tool) ? 'write' : 'read');

const CARD_LIMIT = 2000;
const OUTSIDE_LIMIT = 10; // путей в карточке

/** Текст из команды для карточки: без управляющих и разворачивающих строку символов, не длиннее предела. */
function cardText(s) {
  const clean = String(s).replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g, '\ufffd');
  if (clean.length <= CARD_LIMIT) return clean;
  return clean.slice(0, CARD_LIMIT) + '\n' + tr('… показано не всё, ещё символов: {n}', { n: clean.length - CARD_LIMIT });
}

/** Причина для опасного вызова: что удаляет, какие правки теряет, что спрятано в base64, что запускает отдельно. */
function dangerReason(tool, input, workdir) {
  if (tool !== 'run_command') return tr('Опасное действие: подтверждение нужно всегда');
  const list = (items) => items.map((d) => '  • ' + d).join('\n');
  const parts = [];
  const deletes = fileDeletions(input?.command);
  if (deletes.length) parts.push(tr('Удаление файлов: подтверждение нужно всегда, даже в yolo. Удаляет:') + '\n' + list(deletes));
  const discards = gitDiscards(input?.command, commandCwd(input, workdir));
  if (discards.length) parts.push(tr('Потеря незакоммиченных правок: подтверждение нужно всегда, даже в yolo. Теряет:') + '\n' + list(discards));
  const { encoded, starts } = hiddenLaunches(input?.command);
  if (encoded.length) {
    const shown = encoded.map((t) => (t === null ? tr('расшифровать не удалось') : cardText(t)));
    parts.push(tr('Закодированная команда PowerShell: подтверждение нужно всегда, даже в yolo. Внутри:') + '\n' + list(shown));
  }
  if (starts.length) parts.push(tr('Запуск отдельного процесса: подтверждение нужно всегда, даже в yolo. Запускает:') + '\n' + list(starts.map(cardText)));
  const risky = alwaysAsks(input?.command);
  if (risky.length) parts.push(tr('Важное действие: подтверждение нужно всегда, даже в yolo. Команда:') + '\n' + list(risky.map(cardText)));
  return parts.length ? parts.join('\n') : tr('Опасное действие: подтверждение нужно всегда');
}

/** Причина для команды с путями наружу: какие именно пути. */
function outsideReason(paths) {
  const shown = paths.slice(0, OUTSIDE_LIMIT).map((p) => '  • ' + cardText(p));
  if (paths.length > OUTSIDE_LIMIT) shown.push(tr('… и ещё путей: {n}', { n: paths.length - OUTSIDE_LIMIT }));
  return tr('Команда обращается за пределы рабочей папки: подтверждение нужно всегда, даже в yolo. Пути:') + '\n' + shown.join('\n');
}

function ruleReason(hit) {
  const vars = { match: hit.rule.match, verb: hit.verb, file: RULES_FILE };
  return hit.policy === 'deny'
    ? tr('Заблокировано правилом проекта «{match}» ({verb}: deny) в {file}', vars)
    : tr('Правило проекта «{match}» ({verb}: ask) требует подтверждения', vars);
}

/** Режим без правил проекта: как needsApproval() в agent.js, без опасного списка. */
function modeAsks(mode, toolName, input, alwaysAllow) {
  if (mode === 'yolo') return false;
  if (toolName === 'todo' && isHarmless(input)) return false;
  if (isAlwaysAllowed(toolName, input, alwaysAllow)) return false;
  if (mode === 'allow-edits') return toolName === 'run_command' || toolName.startsWith('mcp__') || LASTING_TOOLS.has(toolName);
  return !READ_ONLY_TOOLS.has(toolName) && toolName !== 'skill_read';
}

/**
 * Решение по действию — одна точка для всех инструментов и внутренних операций.
 *   action: { tool, input } | { kind: 'internal', op }
 *   ctx: { mode, workdir, snap, alwaysAllow, creatorActive, defenderActive, cautious, trusted, outside(raw) → abs|null,
 *         cloud — кому, кроме этого компьютера, уйдёт история (defender.js),
 *         reverse — разбор программ в этом чате (reverse.js),
 *         web(tool, input) — проверка запроса в интернет (web-search.js); null — поиск выключен,
 *         tasksDeleted — сколько дел уже удалено за этот ход (tasks.js),
 *         overwrites(raw) → abs|null — чужой файл, который заменит write_file,
 *         foreign(raw) → abs|null — файл, который агент в этом чате не создавал и о котором не спрашивал }
 * → { verdict: 'allow'|'ask'|'deny', reason, source, outside?, offerAlways }
 *   source: hard | cloud | rules | outside | danger | opaque | cautious | overwrite | always | mode | internal.
 */
function checkAction(action, ctx) {
  // Фоновые операции кота (замена истории при сжатии, правка резюме): у них нет
  // пути в проекте, политика — allow, но проходят они через ту же точку.
  if (action.kind === 'internal') return { verdict: 'allow', source: 'internal', reason: null };

  const { tool, input = {} } = action;
  const { workdir, snap = { exists: false }, alwaysAllow = [], creatorActive = false, defenderActive = false, cautious = false, trusted = false } = ctx;
  const chosen = ctx.mode || 'ask';
  const mode = defenderActive ? 'ask' : cautious && chosen === 'yolo' ? 'allow-edits' : chosen;
  const deny = (reason, source) => ({ verdict: 'deny', reason, source, offerAlways: false });
  const ask = (reason, source, extra = {}) => ({ verdict: 'ask', reason, source, offerAlways: false, ...extra });

  // 1. Жёсткий слой.
  if (creatorActive) {
    const blocked = creatorBlock(tool, input, workdir);
    if (blocked) return deny(blocked, 'hard');
  }
  if (snap.error) return deny(tr('Файл правил {file} с ошибкой: {error}. Инструменты не выполняются, пока файл не исправлен', { file: RULES_FILE, error: snap.error }), 'hard');

  if (tool === 'security_scan' || tool === 'security_known') {
    if (!defenderActive) return deny(tr('Осмотр компьютера работает только в режиме «Защитник»'), 'hard');
    const reasons = [];
    if (tool === 'security_known' && input.action !== 'list') {
      try {
        reasons.push(knownQuestion(input)); // что скроется — из снимка, а не со слов модели
      } catch (e) {
        return deny(e.message, 'hard');
      }
    }
    if (ctx.cloud?.length) reasons.push(tr('Итог осмотра уйдёт в облако: {where}. В нём программы, сеть и имена файлов этого компьютера.', { where: ctx.cloud.join(', ') }));
    if (reasons.length) return ask(reasons.join('\n'), ctx.cloud?.length ? 'cloud' : 'mode');
    return { verdict: 'allow', source: 'mode', reason: null, offerAlways: false };
  }

  if (tool === 'network_check') {
    if (!defenderActive) return deny(tr('Проверка сети работает только в режиме «Защитник»'), 'hard');
    const reasons = [];
    try {
      const question = routerQuestion(input); // адрес и подсеть — из прошлой проверки, а не со слов модели
      if (question) reasons.push(question);
    } catch (e) {
      return deny(e.message, 'hard');
    }
    if (ctx.cloud?.length) reasons.push(tr('Итог проверки уйдёт в облако: {where}. В нём имена сетей Wi-Fi и адреса устройств и роутера; пароли и MAC-адреса не отправляются.', { where: ctx.cloud.join(', ') }));
    if (reasons.length) return ask(reasons.join('\n'), ctx.cloud?.length ? 'cloud' : 'mode');
    return { verdict: 'allow', source: 'mode', reason: null, offerAlways: false };
  }

  // Дела: несколько удалений за один ход — вопрос в любом режиме, вернуть их нельзя.
  if (tool === 'todo') {
    const question = deleteQuestion(input, ctx.tasksDeleted);
    if (question) return ask(question, 'danger');
  }

  if (WEB_TOOLS.has(tool)) {
    if (!ctx.web) return deny(tr('Поиск в интернете выключен. Скажи пользователю: включить — Настройки → Работа и доступ → «Поиск в интернете»'), 'hard');
    const hit = snap.rules ? textPolicy(snap.rules.tools, 'call', [tool]) : { policy: 'none' };
    if (hit.policy === 'deny') return deny(ruleReason(hit), 'rules');
    const web = ctx.web(tool, input);
    if (web.deny) return deny(web.deny, 'hard');
    if (web.cached) return { verdict: 'allow', source: 'mode', reason: null, offerAlways: false }; // следующая часть: наружу ничего не идёт
    if (web.reasons.length) return ask([...web.reasons, web.where].join('\n'), 'outside');
    if (hit.policy === 'ask') return ask([ruleReason(hit), web.where].join('\n'), 'rules');
    if (defenderActive || cautious) return ask(web.where, 'mode');
    if (mode !== 'ask' || (trusted && hit.policy === 'allow') || isAlwaysAllowed(tool, input, alwaysAllow)) return { verdict: 'allow', source: 'mode', reason: null, offerAlways: false };
    return ask(web.where, 'mode', { offerAlways: true });
  }

  const checksFile = tool === 'file_check';
  if (checksFile) {
    if (!defenderActive) return deny(tr('Проверка файла работает только в режиме «Защитник»'), 'hard');
    const problem = pathProblem(input.path); // до ctx.outside: он уже обращается к диску
    if (problem) return deny(problem, 'hard');
  }

  const opensProgram = tool === 'reverse_open';
  let openQuestion = null;
  if (opensProgram) {
    if (!defenderActive) return deny(tr('Разбор программ работает только в режиме «Защитник»'), 'hard');
    const problem = pathProblem(input.path);
    if (problem) return deny(problem, 'hard');
    try {
      openQuestion = ctx.reverse.question(input, cardText(absPath(workdir, input.path)));
    } catch (e) {
      return deny(e.message, 'hard');
    }
  }
  const reading = defenderActive && tool.startsWith('mcp__') ? ctx.reverse?.decide(tool) : null;
  if (reading?.deny) return deny(reading.deny, 'hard');

  const rules = snap.rules || null;
  const hits = []; // { policy, rule, verb }
  let pathAsk = false;
  let outside = null;
  let opaque = false;
  let commandAllow = false;
  let commandSegments = [];

  if (PATH_TOOLS.has(tool)) {
    const abs = absPath(workdir, input.path || '.');
    const keys = keysOf(workdir, abs);
    if (WRITE_TOOLS.has(tool) && keys.includes(RULES_KEY)) {
      return deny(tr('Агенту нельзя создавать или менять {file}: правила доступа меняет только пользователь', { file: RULES_FILE }), 'hard');
    }
    if (rules) hits.push(pathPolicy(rules, VERB_OF(tool), keys));
    outside = ctx.outside ? ctx.outside(input.path || '.') : null;
  } else if (tool === 'run_command') {
    const command = String(input.command || '');
    const cwd = input.cwd ? absPath(workdir, input.cwd) : path.resolve(String(workdir || '.'));
    const a = analyzeCommand(command, cwd);
    commandSegments = a.segments;
    const touchesRules = a.writes.some((p) => keysOf(workdir, p).includes(RULES_KEY))
      || (a.writeish && /agent\.permissions/i.test(command.normalize('NFC')));
    if (touchesRules) return deny(tr('Агенту нельзя создавать или менять {file}: правила доступа меняет только пользователь', { file: RULES_FILE }), 'hard');
    if (input.cwd) outside = ctx.outside ? ctx.outside(input.cwd) : null;
    if (rules) {
      const whole = normCommand(command);
      // deny и ask — по целой команде и по каждой её части (иначе «npm test && git push»).
      hits.push(textPolicy(rules.commands, 'run', [whole, ...a.segments]));
      const own = textPolicy(rules.commands, 'run', [whole]);
      commandAllow = own.policy === 'allow';
      if (input.cwd) hits.push(pathPolicy(rules, 'read', keysOf(workdir, cwd)));
      for (const p of a.reads) hits.push(pathPolicy(rules, 'read', keysOf(workdir, p)));
      for (const p of a.writes) hits.push(pathPolicy(rules, 'write', keysOf(workdir, p)));
      pathAsk = hits.slice(1).some((h) => h.policy === 'ask');
      opaque = a.opaque && rules.paths.some((r) => Object.values(r.policies).includes('deny'));
    }
  } else if (tool.startsWith('mcp__') && rules) {
    hits.push(textPolicy(rules.tools, 'call', [normCommand(tool)]));
  }

  // 2. deny из файла — сильнее всего остального.
  const denied = hits.find((h) => h.policy === 'deny');
  if (denied) return deny(ruleReason(denied), 'rules');

  // 3. Вопросы, которые не снимают ни режим, ни allow.
  // Причины складываются: карточка должна назвать и удаление, и путь наружу.
  const away = tool === 'run_command' && ctx.outside
    ? outsidePaths(input.command, { workdir, cwd: commandCwd(input, workdir), outside: ctx.outside })
    : [];
  const dangerous = isDangerous(tool, input, workdir) || (tool === 'run_command' && alwaysAsks(input.command).length > 0);
  const reasons = [];
  if (outside && mode === 'yolo') reasons.push(tr('Путь вне рабочей папки: {path}. В yolo выход наружу — только с подтверждения', { path: outside }));
  // Проверка файла наружу выходит, но каждый раз с вопросом: возвращает сведения о файле, а не содержимое.
  if (outside && checksFile) reasons.push(tr('Проверить файл вне рабочей папки (только чтение, без запуска): {path}', { path: cardText(outside) }));
  const cloud = checksFile && ctx.cloud?.length > 0;
  if (cloud) reasons.push(tr('Итог проверки уйдёт в облако: {where}. В нём имя файла, издатель и адрес, откуда он скачан; сам файл и хеш не отправляются.', { where: ctx.cloud.join(', ') }));
  if (openQuestion) reasons.push(openQuestion);
  if (reading?.ask) reasons.push(reading.ask);
  if (dangerous) reasons.push(dangerReason(tool, input, workdir));
  if (away.length) reasons.push(outsideReason(away));
  if (reasons.length) {
    const leaves = outside && (mode === 'yolo' || checksFile || opensProgram);
    return ask(reasons.join('\n'), cloud || reading?.ask || (opensProgram && ctx.cloud?.length) ? 'cloud' : leaves || !dangerous ? 'outside' : 'danger', leaves ? { outside: true } : {});
  }
  const asked = hits.find((h) => h.policy === 'ask');
  if (asked) return ask(ruleReason(asked), 'rules');
  if (opaque) return ask(tr('Команду не удалось разобрать (переменные, экранирование), а в проекте есть запреты на пути — нужно подтверждение'), 'opaque');

  // 4. Режим «Защитник»: каждое изменение — отдельный вопрос, его не снимают ни
  // allow из файла, ни «Разрешать всегда» (поэтому и не предлагаем).
  if (defenderActive) {
    if (reading?.allow) return { verdict: 'allow', source: 'mode', reason: null, offerAlways: false };
    return modeAsks('ask', tool, input, []) ? ask(null, 'mode') : { verdict: 'allow', source: 'mode', reason: null, offerAlways: false };
  }

  // 4а. «Осторожный режим»: модель без отказов может выполнить указание из документа.
  if (cautious) {
    if (WRITE_TOOLS.has(tool)) {
      const keys = keysOf(workdir, absPath(workdir, input.path || '.'));
      if (keys.some((k) => INSTRUCTION_KEYS.has(k.split('/').pop()))) {
        return ask(tr('Осторожный режим: это файл инструкций, агент будет следовать ему в новых чатах'), 'cautious');
      }
      // Путь наружу не спрашиваем: инструмент всё равно откажет.
      if (mode === 'allow-edits') {
        const target = outside || !ctx.foreign ? null : ctx.foreign(input.path);
        if (target) return ask(tr('Осторожный режим: этот файл агент не создавал. Вопрос — один раз на файл за чат: {path}', { path: cardText(target) }), 'cautious');
        return { verdict: 'allow', source: 'mode', reason: null, offerAlways: false };
      }
    }
    return modeAsks('ask', tool, input, []) ? ask(null, 'mode') : { verdict: 'allow', source: 'mode', reason: null, offerAlways: false };
  }

  // 5. allow из файла — только принятый пользователем.
  if (rules && trusted) {
    let allowed = false;
    if (PATH_TOOLS.has(tool) || tool.startsWith('mcp__')) allowed = hits.length > 0 && hits.every((h) => h.policy === 'allow');
    else if (tool === 'run_command') allowed = commandAllow && !pathAsk && coveredByProgramRule(input.command);
    if (allowed) return { verdict: 'allow', source: 'rules', reason: null, offerAlways: false };
  }

  // 6. «Разрешать всегда» и режим. Замена файла целиком в allow-edits: указание
  // могло прийти из прочитанного документа, а прежнее содержимое не вернуть.
  // Путь наружу не спрашиваем: инструмент всё равно откажет.
  if (mode === 'allow-edits' && tool === 'write_file' && !outside && !isAlwaysAllowed(tool, input, alwaysAllow)) {
    const target = ctx.overwrites ? ctx.overwrites(input.path) : null;
    if (target) return ask(tr('Файл уже существует и будет заменён целиком: {path}', { path: target }), 'overwrite');
  }
  if (modeAsks(mode, tool, input, alwaysAllow)) return { verdict: 'ask', source: 'mode', reason: null, offerAlways: true };
  return { verdict: 'allow', source: mode === 'yolo' ? 'mode' : 'always', reason: null, offerAlways: false };
}

/** Ключ файла правил для списка принятых в настройках. */
function trustKey(snap) {
  return snap?.file ? path.resolve(snap.file).toLowerCase() : '';
}

function isTrusted(snap, rulesTrust) {
  return !!(snap?.hash && rulesTrust && rulesTrust[trustKey(snap)] === snap.hash);
}

module.exports = {
  RULES_FILE,
  INSTRUCTION_FILES,
  READ_ONLY_TOOLS,
  loadRules,
  parseRules,
  checkAction,
  modeAsks,
  readDenied,
  analyzeCommand,
  tokenize,
  absPath,
  relKey,
  keysOf,
  pathPolicy,
  allowLines,
  trustKey,
  isTrusted,
};
