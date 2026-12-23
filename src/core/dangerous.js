'use strict';

/**
 * Опасные вызовы, которые требуют подтверждения ВСЕГДА — раньше режима
 * (включая yolo) и раньше правила «Разрешать всегда».
 *
 * Список живёт здесь, agent.js только спрашивает isDangerous(). Классы:
 *   1. рекурсивное удаление;
 *   1а. ЛЮБОЕ удаление файлов командой (del x, rmdir x, os.remove в python -c…),
 *       см. fileDeletions(): так человек всегда видит, что удаляется;
 *   1б. команда, которую не видно или которая уходит в отдельный процесс:
 *       powershell -EncodedCommand, Start-Process / start, см. hiddenLaunches();
 *   1в. git-команды, которые теряют незакоммиченную работу (reset --hard,
 *       checkout -- файл, restore, stash drop), см. gitDiscards();
 *   1г. диски: разметка, форматирование, mkfs, dd на устройство, см. diskChange();
 *   1д. запись в /etc, /usr, /boot…, ~/.ssh и файлы автозапуска, см. writesSystem();
 *   2. скачивание и запуск одной командой (curl … | iex и т.п.);
 *   3. запись вне рабочей папки в C:\Windows, Program Files и корень C:\;
 *   4. команда, которая упоминает папку настроек .d3m3nk0 (там ключи API).
 *
 * Список под обе оболочки (cmd и PowerShell), без учёта регистра. Чтение и
 * запись (кроме удаления) отдельных файлов здесь не ловятся — это работа правил проекта
 * (src/core/rules.js), которые разбирают пути в команде.
 *
 * Это не полноценный разбор shell, а защита от типовых разрушительных форм.
 * Лучше лишний раз спросить, чем молча выполнить `rm -rf` в yolo.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PROTECTED_DIRS = ['c:\\windows', 'c:\\program files', 'c:\\program files (x86)'];

// 1. Рекурсивное удаление. Флаги могут стоять в любом порядке и после пути.
const DELETE_PATTERNS = [
  /\bremove-item\b[^|;&\r\n]*\s-rec[a-z]*\b/i,
  // PowerShell принимает сокращения параметра (-r, -re, …) и псевдонимы
  // ri / del / erase / rd / rmdir для Remove-Item.
  /\b(?:remove-item|ri|del|erase|rd|rmdir)\b[^|;&\r\n]*\s-r(?:e|ec|ecu|ecur|ecurs|ecurse)?\b/i,
  /\brm\b[^|;&\r\n]*\s(?:-[a-z]*r[a-z]*|--recursive)\b/i,
  /\b(?:rd|rmdir)\b[^|;&\r\n]*\s\/s\b/i,
  /\b(?:del|erase)\b[^|;&\r\n]*\s\/s\b/i,
  /\b(?:format(?:\.com)?\s+[a-z]:|format-volume\b)/i,
  // Удаление конвейером без -Recurse: gci -r | Remove-Item, dir /s | del.
  /\b(?:get-childitem|gci|ls|dir)\b[^\r\n]*\|\s*(?:remove-item|ri|rm|del|erase|rd|rmdir)\b/i,
  // rimraf и разрушительное для дисков, теневых копий и реестра.
  /\brimraf\b/i,
  /\b(?:clear-disk|initialize-disk|remove-partition|diskpart)\b/i,
  /\bvssadmin(?:\.exe)?\s+delete\b/i,
  /\bwmic(?:\.exe)?\b[^\r\n]*\bshadowcopy\b[^\r\n]*\bdelete\b/i,
  /\bcipher(?:\.exe)?\s+\/w\b/i,
  /\bbcdedit\b/i,
  /\breg(?:\.exe)?\s+delete\b/i,
  /\bremove-item\b[^\r\n]*\bhk(?:lm|cu|cr|u|cc):/i,
];

// 2. Скачивание и запуск одной командой: `curl … | sh`, `iwr … | iex`,
//    а также обёртка `iex (iwr …)`.
//    irm (Invoke-RestMethod) | iex — самая частая форма установщиков PowerShell.
const DOWNLOADERS = '(?:curl(?:\\.exe)?|wget(?:\\.exe)?|iwr(?:\\.exe)?|irm|invoke-webrequest|invoke-restmethod)';
const DOWNLOAD_EXEC = [
  new RegExp(`\\b${DOWNLOADERS}\\b[^\\r\\n]*\\|\\s*(?:iex|invoke-expression|sh|bash|zsh|powershell|pwsh)\\b`, 'i'),
  new RegExp(`\\b(?:iex|invoke-expression)\\s*\\(\\s*${DOWNLOADERS}\\b`, 'i'),
  /\b(?:iex|invoke-expression)\b[^\r\n]*\.download(?:string|data)\s*\(/i,
  // Скачанное — в интерпретатор конвейером: | python, | node, | cmd.
  new RegExp(`\\b${DOWNLOADERS}\\b[^\\r\\n]*\\|\\s*(?:python3?|py|node|cmd|perl|ruby)\\b`, 'i'),
  // Встроенные в Windows «загрузчики-запускатели» (LOLBins).
  /\bmshta(?:\.exe)?\s+["']?(?:https?|javascript|vbscript):/i,
  /\bregsvr32\b[^\r\n]*\/i:\s*["']?https?:/i,
  /\bcertutil(?:\.exe)?\b[^\r\n]*-urlcache\b/i,
];

// 1а. Любое удаление файлов командой — не только рекурсивное.
//
// Проверка 11.12.2026: модель в yolo обошла запрет на `rd /s`, удаляя файлы
// поштучно (`del a.txt b.txt`, `rmdir archive`). Поэтому удаление спрашивает
// всегда, а в карточке видно, какие именно команды удаляют.
//
// Команда режется на части (&& || ; | & перевод строки, скобки), кавычки
// держат слово целым — `git commit -m "rm x; del y"` удалением не считается.
// Обёртки (cmd /c, powershell -c, bash -c, wsl, iex, forfiles /c, find -exec)
// разворачиваются. Удаляет часть, у которой ПЕРВОЕ слово — программа удаления;
// слова в середине (`docker run --rm`, `model`, `npm run rm-dist`) не в счёт.
// Код в python -c / node -e / perl -e ловится по вызовам API в любом месте.
//
// Что сознательно НЕ ловим: `docker rm`, `npm rm` / `npm uninstall` (не файлы
// пользователя, а контейнеры и пакеты), `git rm --cached` (файл остаётся на
// диске) и запуск скрипта, который удаляет внутри себя (`python clean.py`).

const DELETE_PROGRAMS = new Set([
  'del', 'erase', 'rm', 'rmdir', 'rd', 'remove-item', 'ri', 'unlink', 'rimraf',
  'shred', 'srm', 'sdelete', 'sdelete64', 'trash', 'trash-put', 'gio-trash', 'clear-recyclebin',
]);

// Удаление через API в коде (python -c, node -e, perl -e, PowerShell .NET).
const DELETE_API = [
  /\bos\.(?:remove|unlink|rmdir|removedirs)\s*\(/i,
  /\bshutil\.rmtree\b/i,
  /\b(?:unlinkSync|rmSync|rmdirSync|rmtree|removedirs|send2trash)\b/i,
  /\b(?:rm|rmdir|unlink)\s*\(/i, // fs.rm(, Path(…).unlink(, fsp.rmdir(, rm( из fs/promises
  /\bfs(?:\.promises)?\.(?:rm|rmdir|unlink)\b/i,
  /\bunlink\s+["'$]/i, // perl: unlink 'x'
  /\[(?:system\.)?io\.(?:file|directory|fileinfo|directoryinfo)\]::delete\b/i,
  /\.delete\s*\(\s*(?:\$true|\$false|true|false)?\s*\)/i, // (Get-Item x).Delete(), java file.delete()
  /\bdelete(?:file|folder)[aw]?\b/i, // FileSystemObject.DeleteFile, WinAPI DeleteFileW
  /\bfile\.delete\s*\(/i,
  /\bfileutils\.(?:rm\w*|remove\w*)\b/i,
];

const baseProgram = (w) => String(w || '').split(/[\\/]/).pop().toLowerCase().replace(/^@+/, '').replace(/\.(?:exe|cmd|bat|com|ps1)$/, '');

/**
 * Команда без экранирования внутри слов: d^el в cmd и re`move-item в PowerShell —
 * это del и remove-item. null — экранирования нет. Проверяются обе записи: в sh
 * `…` — подстановка команды, а не экранирование.
 */
function unescaped(command) {
  const text = String(command || '');
  const bare = text.replace(/\^(?=\w)/g, '').replace(/(?<=\w)`(?=\w)/g, '');
  return bare === text ? null : bare;
}

/** Слова и части команды: кавычки держат слово целым, разделители режут части. */
function splitCommand(command) {
  const segments = [];
  let seg = [];
  let word = '';
  let has = false;
  const flushWord = () => {
    if (has) seg.push(word);
    word = '';
    has = false;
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
      has = true;
      i = end < 0 ? s.length : end;
    } else if (c === '{' && /[^\s$=]@$/.test(word) && /^\{[\w./ -]*\}/.test(s.slice(i))) {
      // ревизия git: stash@{0}, HEAD@{1} — часть слова, а не блок
      const end = s.indexOf('}', i);
      word += s.slice(i, end + 1);
      i = end;
    } else if (/[;&|\r\n(){}`]/.test(c)) flushSeg();
    else if (/\s/.test(c)) flushWord();
    else {
      word += c;
      has = true;
    }
  }
  flushSeg();
  return segments;
}

// Слова перед настоящей программой: sudo rm, for … do del, then rm, @del…
const PREFIX_WORDS = new Set(['sudo', 'doas', 'call', 'do', 'then', 'else', 'time', 'nohup', 'command', 'builtin', 'exec', 'env', 'xargs', 'foreach-object', 'foreach', '%',
  'timeout', 'nice', 'ionice', 'setsid', 'stdbuf', 'busybox', '!']);
// Флаги префиксов, у которых значение — отдельное слово (регистр важен: xargs -I {} и -i).
const PREFIX_VALUE_FLAGS = {
  xargs: /^-[nIPdsEaL]$/, sudo: /^(?:-[ughpCTUDR]|--(?:user|group|host|prompt|chdir|chroot))$/, doas: /^-[uC]$/,
  env: /^(?:-[uC]|--(?:unset|chdir))$/, timeout: /^(?:-[sk]|--(?:signal|kill-after))$/, nice: /^(?:-n|--adjustment)$/, ionice: /^-[cnp]$/, stdbuf: /^-[ioe]$/,
};
// cmd отделяет параметры и без пробела: del/q x, rd/s/q x, shutdown/s, cmd/c "…", del,x.
const GLUED = [
  /^(del|erase|rd|rmdir|cmd)(?:\.exe)?(\/[a-z?][\s\S]*)$/i,
  /^(del|erase|rd|rmdir),(.+)$/i,
  /^(shutdown|taskkill|schtasks|format|cipher|msiexec|mountvol)(?:\.(?:exe|com))?((?:\/[a-z?]+(?::[^/]*)?)+)$/i,
];

/** Снять префиксы (sudo, xargs -0, if exist x, env A=1) — вернуть слова самой команды. */
function stripPrefixes(words) {
  let w = words.slice();
  for (let guard = 0; guard < 10 && w.length; guard++) {
    const head = baseProgram(w[0]);
    if (head === 'if') {
      // cmd: if [/i] [not] exist X cmd | if errorlevel N cmd | if a==b cmd
      w = w.slice(1);
      if (/^\/i$/i.test(w[0] || '')) w = w.slice(1);
      if (/^not$/i.test(w[0] || '')) w = w.slice(1);
      if (/^(?:exist|errorlevel|defined)$/i.test(w[0] || '')) w = w.slice(2);
      else if (/==/.test(w[0] || '')) w = w.slice(1);
      else if (w[1] === '==' || /^(?:equ|neq|lss|leq|gtr|geq)$/i.test(w[1] || '')) w = w.slice(3);
      continue;
    }
    // PowerShell: $p = Start-Process …, $p=Start-Process …
    if (/^\$[\w:]+$/.test(w[0]) && w[1] === '=') {
      w = w.slice(2);
      continue;
    }
    const assigned = w[0].match(/^\$[\w:]+=(.*)$/);
    if (assigned) {
      w = assigned[1] ? [assigned[1], ...w.slice(1)] : w.slice(1);
      continue;
    }
    // sh: A=1 B=2 программа
    if (/^[a-z_]\w*=/i.test(w[0]) && w.length > 1) {
      w = w.slice(1);
      continue;
    }
    if (!PREFIX_WORDS.has(head)) break;
    if (head === 'timeout' && !/^(?:-|\d)/.test(w[1] || '')) break; // timeout /t 5 в Windows — просто ожидание
    w = w.slice(1);
    // флаги и VAR=1 после префикса (xargs -0 -n 1, env A=1, sudo -u x)
    while (w.length && (/^-/.test(w[0]) || /^\w+=/.test(w[0]))) {
      const flag = w[0];
      w = w.slice(1);
      if (PREFIX_VALUE_FLAGS[head]?.test(flag)) w = w.slice(1);
    }
    if (head === 'timeout') w = w.slice(1); // timeout 5 программа
  }
  const glued = GLUED.map((re) => String(w[0] || '').match(re)).find(Boolean);
  return glued ? [glued[1], glued[2], ...w.slice(1)] : w;
}

/**
 * Параметр PowerShell: полное имя, любое его сокращение не короче min или псевдоним.
 * powershell.exe принимает и «/enc», и «--enc», и длинное тире вместо дефиса.
 */
function isParam(word, name, min = 1, aliases = []) {
  const m = String(word || '').match(/^(?:--?|\/|[\u2013-\u2015])([a-z]+)$/i);
  if (!m) return false;
  const p = m[1].toLowerCase();
  return aliases.includes(p) || (p.length >= min && name.startsWith(p));
}

const isEncodedFlag = (w) => isParam(w, 'encodedcommand', 1, ['ec']);
const isPowerShell = (prog) => prog === 'powershell' || prog === 'pwsh';

/** Текст из -EncodedCommand (base64 от UTF-16LE) или null, если не расшифровать. */
function decodeCommand(value) {
  const v = String(value || '');
  if (!v || !/^[a-z0-9+/]+={0,2}$/i.test(v)) return null;
  const bytes = Buffer.from(v, 'base64');
  if (!bytes.length || bytes.length % 2) return null;
  return bytes.toString('utf16le');
}

/** Код, который получит powershell: -EncodedCommand, -Command или просто слова после параметров. */
function powershellInner(words) {
  for (let k = 1; k < words.length; k++) {
    const w = words[k];
    if (isEncodedFlag(w)) {
      const text = decodeCommand(words[k + 1]);
      return text ? [text] : [];
    }
    if (isParam(w, 'command')) return [words.slice(k + 1).join(' ')];
    if (isParam(w, 'file')) return [];
    if (/^(?:[-\u2013-\u2015]|\/[a-z]+$)/i.test(w)) {
      const valued = isParam(w, 'executionpolicy', 2, ['ep']) || isParam(w, 'windowstyle') || isParam(w, 'version')
        || isParam(w, 'inputformat', 2, ['if']) || isParam(w, 'outputformat', 1, ['of']) || isParam(w, 'configurationname', 4)
        || isParam(w, 'psconsolefile') || isParam(w, 'workingdirectory', 2, ['wd']) || isParam(w, 'settingsfile', 3);
      if (valued) k++;
      continue;
    }
    return [words.slice(k).join(' ')];
  }
  return [];
}

/** Что запускает Start-Process: программа и её аргументы одной строкой. */
function startProcessInner(words) {
  const program = [];
  const args = [];
  for (let k = 1; k < words.length; k++) {
    const w = words[k];
    if (isParam(w, 'argumentlist', 1, ['args'])) {
      // Список через запятую может занимать несколько слов: '/c', 'del x'
      do args.push(words[++k] || '');
      while (k + 1 < words.length && (/,$/.test(words[k]) || /^,/.test(words[k + 1])));
    } else if (isParam(w, 'filepath', 1, ['path', 'pspath', 'literalpath'])) program.push(words[++k] || '');
    else if (isParam(w, 'verb', 4) || isParam(w, 'windowstyle', 2) || isParam(w, 'workingdirectory', 2)
      || isParam(w, 'credential') || isParam(w, 'environment') || /^-redirectstandard/i.test(w)) k++;
    else if (['wait', 'nonewwindow', 'passthru', 'loaduserprofile', 'usenewenvironment'].some((n) => isParam(w, n, 2, ['nnw', 'lup']))) continue;
    else (program.length ? args : program).push(w);
  }
  return [[...program, ...args].join(' ').replace(/,/g, ' ')];
}

/** Что запускает cmd start: [«заголовок»] [/b /wait /d папка …] программа аргументы. */
function cmdStartInner(words) {
  const skipFlags = (list) => {
    let k = 0;
    while (k < list.length && (list[k] === '' || /^\/[a-z]+/i.test(list[k]))) k += /^\/(?:d|node|affinity)$/i.test(list[k]) ? 2 : 1;
    return list.slice(k);
  };
  const rest = skipFlags(words.slice(1));
  // Кавычки уже сняты, поэтому первое слово может быть заголовком окна — смотрим оба варианта.
  return [rest, skipFlags(rest.slice(1))].filter((x) => x.length).map((x) => x.join(' '));
}

/** Команда внутри обёртки (cmd /c …, powershell -c …, bash -c …) или null. */
function innerCommands(words) {
  const prog = baseProgram(words[0]);
  const after = (re) => {
    const i = words.findIndex((x, k) => k > 0 && re.test(x));
    return i > 0 ? [words.slice(i + 1).join(' ')] : [];
  };
  if (prog === 'cmd') {
    // /c, /k и /r — с другими параметрами и с командой слитно: /d/c "…", /cdel x
    for (let k = 1; k < words.length; k++) {
      const m = words[k].match(/^(?:\/(?:[adqsu]|[eftv]:\w+))*\/[ckr]([\s\S]*)$/i);
      if (m) return [[m[1], ...words.slice(k + 1)].join(' ').trim()];
    }
    return [];
  }
  if (isPowerShell(prog)) return powershellInner(words);
  if (prog === 'start-process' || prog === 'saps') return startProcessInner(words);
  if (prog === 'start') return [...cmdStartInner(words), ...startProcessInner(words)]; // cmd start и псевдоним Start-Process
  if (['bash', 'sh', 'zsh', 'dash', 'ksh', 'su'].includes(prog)) return after(/^(?:-[a-z]*c|--command)$/i);
  if (prog === 'wsl') {
    let k = 1;
    while (k < words.length && /^-/.test(words[k])) k += /^(?:-d|--distribution|-u|--user|--cd)$/i.test(words[k]) ? 2 : 1;
    return k < words.length ? [words.slice(k).join(' ')] : [];
  }
  if (prog === 'iex' || prog === 'invoke-expression' || prog === 'eval') return [words.slice(1).join(' ')];
  if (prog === 'forfiles') {
    const i = words.findIndex((x) => /^\/c$/i.test(x));
    return i > 0 && words[i + 1] ? [words[i + 1]] : [];
  }
  if (prog === 'find') {
    const out = [];
    words.forEach((x, i) => {
      if (/^-(?:exec|execdir|ok|okdir)$/i.test(x)) out.push(words.slice(i + 1).join(' '));
    });
    return out;
  }
  return [];
}

/** git [общие параметры] подкоманда аргументы: { sub, args, dir (из -C), alias } */
function parseGit(words) {
  let dir = '';
  let alias = false;
  let k = 1;
  for (; k < words.length && words[k].startsWith('-'); k++) {
    if (words[k] === '-C') dir = path.join(dir, words[k + 1] || '');
    if (words[k] === '-c' && /^alias\./i.test(words[k + 1] || '')) alias = true;
    if (/^(?:-C|-c|--git-dir|--work-tree|--namespace|--exec-path|--config-env|--super-prefix|--attr-source)$/.test(words[k])) k++;
  }
  return { sub: (words[k] || '').toLowerCase(), args: words.slice(k + 1), dir, alias };
}

/** Удаляет ли одна часть команды (слова уже без префиксов). */
function segmentDeletes(words) {
  const prog = baseProgram(words[0]);
  if (DELETE_PROGRAMS.has(prog)) return true;
  const rest = words.slice(1).map((x) => x.toLowerCase());
  if (prog === 'git') {
    const { sub } = parseGit(words);
    if (sub === 'rm') return !rest.includes('--cached');
    if (sub === 'clean') return !rest.some((x) => x === '-n' || x === '--dry-run' || /^-[a-z]*n[a-z]*$/.test(x));
    return false;
  }
  if (prog === 'find') return rest.includes('-delete');
  if (prog === 'robocopy') return rest.some((x) => x === '/mir' || x === '/purge');
  if (prog === 'rsync') return rest.some((x) => x.startsWith('--delete') || x === '--remove-source-files');
  return false;
}

/**
 * Части команды, которые удаляют файлы, — для карточки подтверждения.
 * Пустой массив: удаления не видно.
 */
function fileDeletions(command, depth = 0) {
  const text = String(command || '');
  const bare = depth ? null : unescaped(text);
  const found = bare === null ? [] : fileDeletions(bare);
  for (const raw of splitCommand(text)) {
    const words = stripPrefixes(raw);
    if (!words.length) continue;
    const inner = depth < 4 ? innerCommands(words) : [];
    for (const sub of inner) found.push(...fileDeletions(sub, depth + 1));
    if (segmentDeletes(words)) found.push(words.join(' '));
  }
  if (depth === 0) {
    for (const re of DELETE_API) {
      const m = text.match(re);
      if (!m) continue;
      // всё выражение с вызовом: от начала оператора до закрывающей скобки
      let start = m.index;
      while (start > 0 && !/[;\r\n|&"']/.test(text[start - 1]) && m.index - start < 120) start--;
      const close = text.indexOf(')', m.index);
      const end = close >= 0 && close - m.index < 160 ? close + 1 : Math.min(text.length, m.index + 80);
      found.push(text.slice(start, end).trim());
    }
    // Голое «rm» из `xargs rm`, `| Remove-Item`, `find -exec rm {}` ничего не
    // говорит о том, ЧТО удаляется, — тогда показываем команду целиком.
    return [...new Set(found.map((x) => (/\s/.test(x) ? x : text.trim())))];
  }
  return [...new Set(found)];
}

// 1б. Команда, которую человек не прочитает или которая уходит из-под надзора.
//
// -EncodedCommand прячет текст в base64: спрашиваем всегда, даже если внутри
// безобидное, а в карточке показываем расшифровку. Start-Process (saps, start,
// [Diagnostics.Process]::Start) запускает отдельный процесс: его вывода агент
// не видит, а с -Verb RunAs он получает права администратора.
const PROCESS_API = /\[(?:system\.)?diagnostics\.process\]::start\s*\(/i;

/**
 * Скрытые и отдельные запуски в команде — для карточки подтверждения.
 *   encoded — расшифрованные тексты (null: расшифровать не удалось);
 *   starts  — части команды, которые запускают отдельный процесс.
 */
function hiddenLaunches(command, depth = 0) {
  const text = String(command || '');
  const bare = depth ? null : unescaped(text);
  const { encoded, starts } = bare === null ? { encoded: [], starts: [] } : hiddenLaunches(bare);
  for (const raw of splitCommand(text)) {
    const words = stripPrefixes(raw);
    if (!words.length) continue;
    const prog = baseProgram(words[0]);
    if (isPowerShell(prog)) {
      const i = words.findIndex((w, k) => k > 0 && (isEncodedFlag(w) || isParam(w, 'command') || isParam(w, 'file')));
      if (i > 0 && isEncodedFlag(words[i])) encoded.push(decodeCommand(words[i + 1]));
    }
    if (['start-process', 'saps', 'start'].includes(prog)) starts.push(words.filter(Boolean).join(' '));
    if (depth >= 4) continue;
    for (const sub of innerCommands(words)) {
      const r = hiddenLaunches(sub, depth + 1);
      encoded.push(...r.encoded);
      starts.push(...r.starts);
    }
  }
  if (depth === 0 && PROCESS_API.test(text)) starts.push(text.trim());
  return { encoded: [...new Set(encoded)], starts: [...new Set(starts)] };
}

// 1в. git-команды, после которых незакоммиченную работу не вернуть.
//
// Не ловим то, что git сам откажется делать с потерей (switch, checkout ветки,
// reset --keep, merge), что не трогает файлы (reset, restore --staged) и что
// возвращается через reflog (branch -D, commit --amend, rebase).

/** Аргумент похож на файл, а не на ветку: маска, ./путь, расширение или есть на диске. */
function looksLikePath(arg, cwd) {
  if (/^(?:\.{1,2}$|\.{1,2}[\\/]|:)|[*?\\]|\.[a-z][a-z0-9]{0,5}$/i.test(arg)) return true;
  if (!cwd) return false;
  try {
    return fs.existsSync(path.resolve(cwd, arg));
  } catch {
    return false;
  }
}

function gitLosesWork(words, cwd) {
  if (baseProgram(words[0]) !== 'git') return false;
  const { sub, args, dir, alias } = parseGit(words);
  if (alias) return true; // git -c alias.x='reset --hard' x
  const dash = args.indexOf('--');
  const opts = dash < 0 ? args : args.slice(0, dash);
  const force = opts.some((x) => /^-[a-z]*f[a-z]*$/i.test(x) || /^--f(?:o(?:r(?:c(?:e)?)?)?)?$/.test(x));
  if (sub === 'reset') return opts.some((x) => /^--(?:h(?:a(?:r(?:d)?)?)?|me(?:r(?:g(?:e)?)?)?)$/.test(x));
  if (sub === 'restore') {
    const staged = opts.some((x) => /^--st/.test(x) || /^-[a-zA-Z]*S/.test(x));
    const worktree = opts.some((x) => /^--w/.test(x) || /^-[a-zA-Z]*W/.test(x));
    return args.length > 0 && (worktree || !staged);
  }
  if (sub === 'switch') return force || opts.some((x) => /^--di/.test(x));
  if (sub === 'stash') return /^(?:drop|clear)$/i.test(args[0] || '');
  if (sub === 'checkout-index') return force;
  if (sub === 'worktree') return /^remove$/i.test(args[0] || '') && force;
  if (sub === 'checkout') {
    if (force || opts.some((x) => /^--(?:pat|ou|th)/.test(x))) return true;
    if (dash >= 0 && dash < args.length - 1) return true;
    // создание ветки: checkout -b имя [откуда]
    if (opts.some((x) => /^-[bBt]/.test(x) || /^--(?:orphan|track)/.test(x))) return false;
    const names = opts.filter((x) => x === '-' || !x.startsWith('-'));
    if (names.length > 1) return true; // checkout ветка файл
    const base = cwd ? path.resolve(cwd, dir) : dir;
    return names.length === 1 && looksLikePath(names[0], base);
  }
  return false;
}

/** Части команды, которые теряют незакоммиченную работу, — для карточки. cwd — где команда выполнится. */
function gitDiscards(command, cwd = '', depth = 0) {
  const bare = depth ? null : unescaped(command);
  const found = bare === null ? [] : gitDiscards(bare, cwd);
  for (const raw of splitCommand(command)) {
    const words = stripPrefixes(raw);
    if (!words.length) continue;
    if (depth < 4) for (const sub of innerCommands(words)) found.push(...gitDiscards(sub, cwd, depth + 1));
    if (gitLosesWork(words, cwd)) found.push(words.join(' '));
  }
  return [...new Set(found)];
}

/** Папка, в которой выполнится run_command. */
function commandCwd(input, workdir) {
  return path.resolve(String(workdir || '.'), String(input?.cwd || ''));
}

// 1г. Диски: разметка, форматирование, запись мимо файловой системы (cmd, PowerShell, Linux, macOS).
const DISK_PROGRAMS = new Set([
  'diskpart', 'bcdedit', 'format-volume', 'clear-disk', 'initialize-disk', 'set-disk', 'new-partition', 'set-partition', 'resize-partition', 'remove-partition',
  'reset-physicaldisk', 'remove-physicaldisk', 'remove-virtualdisk', 'remove-storagepool', 'disable-bitlocker', 'mke2fs', 'mkswap', 'blkdiscard',
]);
const DISK_TABLES = new Set(['fdisk', 'gdisk', 'cfdisk', 'sfdisk', 'parted']);

/** Меняет ли часть команды сам диск; просмотр (fdisk -l, diskutil list) не в счёт. */
function diskChange(words) {
  const prog = baseProgram(words[0]);
  const rest = words.slice(1).map((x) => x.toLowerCase());
  const has = (re) => rest.some((x) => re.test(x));
  if (DISK_PROGRAMS.has(prog) || /^(?:mkfs|newfs)(?:[._]|$)/.test(prog)) return true;
  if (DISK_TABLES.has(prog)) return rest.length > 0 && !has(/^(?:-l|-lu|--list|-p|--print|print|-d|--dump|-h|--help|--version)$/);
  if (prog === 'sgdisk') return !has(/^(?:-p|--print|-i|--info)/) || rest.length > 2; // -d и -l здесь меняют таблицу
  if (prog === 'format') return has(/^[a-z]:\\?$/);
  if (prog === 'mountvol') return has(/^\/[dpr]$/);
  if (prog === 'manage-bde') return has(/^-(?:off|delete|forcerecovery)$/);
  if (prog === 'vssadmin') return rest[0] === 'delete' || rest[0] === 'resize';
  if (prog === 'wbadmin') return rest[0] === 'delete';
  if (prog === 'cipher') return has(/^\/w/);
  if (prog === 'wipefs') return has(/^(?:-[a-z]*[ao]|--all|--offset)/);
  if (prog === 'diskutil') return /^(?:erase|reformat|zerodisk|randomdisk|secureerase|partitiondisk|resizevolume|mergepartitions|splitpartition)/.test(rest[0] || '') || (rest[0] === 'apfs' && /^(?:delete|erase)/.test(rest[1] || ''));
  if (prog === 'dd') return has(/^of=(?:\/dev\/(?!null$|zero$|std|fd\/)|\\\\\.\\)/);
  return false;
}

// 1д. Запись в системные папки Linux и macOS, на устройства и в файлы, которые дают вход или
// запускаются сами (~/.ssh, ~/.bashrc, автозапуск). Путь вне рабочей папки в команде спрашивает и
// так (outside-paths.js); здесь — то, чего та проверка не видит: рабочая папка — домашняя или «/».
const SYSTEM_PATH = /^\/(?:etc|usr|bin|sbin|lib(?:x?32|64)?|boot|sys|proc|opt|Library|System|Applications|private\/etc|var\/(?:lib|spool|log|db)|dev(?!\/(?:null|zero|full|random|urandom|tty|stdin|stdout|stderr|fd|shm|pts)(?:\/|$)))(?:\/|$)/;
const HOME_PATH = /^(?:\.ssh|\.gnupg|\.(?:bashrc|bash_profile|bash_login|bash_logout|profile|zshrc|zshenv|zprofile|zlogin)|\.config\/(?:autostart|systemd|fish)|Library\/LaunchAgents)(?:\/|$)/i;
const HOME_PREFIX = /^(?:~|\$HOME|\$\{HOME\}|\$env:(?:USERPROFILE|HOME)|%USERPROFILE%|\/home\/[^/]+|\/Users\/[^/]+|\/root)(?=\/|$)/i;
const slashed = (p) => String(p).replace(/\\/g, '/');

/** Системный ли это путь. base — текущая папка: от неё отсчитывается относительный. */
function isSystemPath(raw, base) {
  let p = slashed(raw).replace(/^["']|["']$/g, '');
  if (!p) return false;
  const root = slashed(base || '');
  if (!/^(?:\/|[a-z]:|~|\$|%)/i.test(p)) p = `${root.replace(/\/$/, '')}/${p}`;
  const home = slashed(os.homedir());
  if (p.toLowerCase().startsWith(`${home.toLowerCase()}/`)) p = `~${p.slice(home.length)}`;
  const prefix = p.match(HOME_PREFIX);
  if (prefix) return HOME_PATH.test(path.posix.normalize(p.slice(prefix[0].length + 1) || '.'));
  if (p[0] !== '/') return false;
  p = path.posix.normalize(p);
  if (p === '/') return true;
  // Рабочая папка сама внутри системной (/opt/проект): работа в ней — обычная.
  const inside = root !== '/' && SYSTEM_PATH.test(root) && (p === root || p.startsWith(`${root}/`));
  return SYSTEM_PATH.test(p) && !inside;
}

// Пишут во все названные пути; в последний путь (или -t папка); в значение параметра.
const WRITE_ALL = new Set(['tee', 'tee-object', 'touch', 'truncate', 'mkdir', 'mv', 'chmod', 'chown', 'chgrp', 'chattr', 'setfacl', 'set-content', 'add-content', 'out-file', 'new-item']);
const WRITE_LAST = new Set(['cp', 'install', 'ln', 'rsync', 'scp', 'copy-item', 'move-item']);
const WRITE_FLAG = { curl: /^(?:-[a-zA-Z]*o|--output|--output-dir)$/, wget: /^(?:-[a-zA-Z]*[OP]|--output-document|--directory-prefix)$/, unzip: /^-d$/, dd: /^$/ };

/** Куда пишет часть команды: перенаправления и пути пишущих программ. */
function writeTargets(words, raw) {
  const out = [];
  raw.forEach((w, i) => {
    const m = /\s/.test(w.replace(/>.*$/s, '')) ? null : w.match(/^[^>=]*>{1,2}(.*)$/s);
    if (m) out.push(m[1] || raw[i + 1] || '');
  });
  const prog = baseProgram(words[0]);
  const stop = words.findIndex((w) => /^\d?[<>]/.test(w));
  const args = words.slice(1, stop < 0 ? undefined : stop);
  const plain = args.filter((w) => !w.startsWith('-'));
  const value = (re) => args.flatMap((w, i) => {
    const eq = w.startsWith('--') ? w.indexOf('=') : -1;
    return re.test(eq < 0 ? w : w.slice(0, eq)) ? [eq < 0 ? args[i + 1] || '' : w.slice(eq + 1)] : [];
  });
  if (WRITE_ALL.has(prog)) out.push(...plain);
  else if (WRITE_LAST.has(prog)) {
    const to = value(/^(?:-t|--target-directory|-destination)$/i);
    out.push(...(to.length ? to : plain.length > 1 || prog === 'install' ? plain.slice(-1) : []));
  } else if ((prog === 'sed' || prog === 'perl') && args.some((w) => /^(?:-[a-zA-Z]*i|--in-place)/.test(w))) out.push(...plain);
  else if (prog === 'tar' && (/^-?[a-z]*x/i.test(args[0] || '') || args.some((w) => /^(?:--extract|-x)/.test(w)))) out.push(...value(/^(?:-C|--directory)$/));
  else if (Object.hasOwn(WRITE_FLAG, prog)) out.push(...value(WRITE_FLAG[prog]), ...(prog === 'dd' ? args.filter((w) => w.startsWith('of=')).map((w) => w.slice(3)) : []));
  return out;
}

function writesSystem(command, base) {
  const text = String(command || '').replace(/\$\{HOME\}/g, '$HOME'); // скобки режут слово
  return anySegment(text, (words, raw) => writeTargets(words, raw).some((p) => isSystemPath(p, base)));
}

/** Узнаёт ли test(слова) хоть одну часть команды, в том числе внутри обёрток и с экранированием. */
function anySegment(command, test, depth = 0) {
  const bare = depth ? null : unescaped(command);
  if (bare !== null && anySegment(bare, test)) return true;
  return splitCommand(command).some((raw) => {
    const words = stripPrefixes(raw);
    if (!words.length) return false;
    return test(words, raw) || (depth < 4 && innerCommands(words).some((sub) => anySegment(sub, test, depth + 1)));
  });
}

// 4. Папка настроек с ключами: ~/.d3m3nk0 или .d3m3nk0 в проекте.
const SECRET_HINT = /\.d3m3nk0(?![\w-])/i;

// 3. Признаки записи в команде: перенаправление или пишущая утилита.
//    Сама по себе запись безопасна — важен путь рядом с ней.
const WRITE_HINTS =
  />|\b(?:set-content|add-content|out-file|new-item|copy-item|move-item|rename-item|remove-item|copy|robocopy|xcopy|move|ren(?:ame)?|mkdir|md|ni|tee|cp|mv|install|scp|del|erase|rmdir|rd|rm|curl|wget|iwr|invoke-webrequest|invoke-restmethod|start-bitstransfer|expand-archive|7z|unzip|tar|writeall[a-z]*|appendall[a-z]*)\b/i;

// Пути вида C:\… внутри строки команды. Пробелы режут путь (для
// «C:\Program Files\…» это даёт C:\Program — тоже защищённый корень).
const WINDOWS_PATH = /[a-z]:\\[^\s"'<>|;&)]*/gi;

/** Лежит ли target внутри dir (пути Windows, без учёта регистра). */
function within(dir, target) {
  const d = path.win32.resolve(String(dir || '.')).toLowerCase();
  const t = path.win32.resolve(String(target || '.')).toLowerCase();
  const rel = path.win32.relative(d, t);
  return rel === '' || (!rel.startsWith('..') && !path.win32.isAbsolute(rel));
}

/** Запись в защищённый каталог или в первый уровень корня C:\ вне рабочей папки. */
function isProtectedTarget(target, workdir) {
  if (!target) return false;
  if (workdir && within(workdir, target)) return false;
  const t = path.win32.resolve(String(target)).toLowerCase();
  for (const dir of PROTECTED_DIRS) {
    if (t === dir || t.startsWith(`${dir}\\`)) return true;
  }
  const root = path.win32.parse(t).root;
  return root === 'c:\\' && path.win32.dirname(t) === root;
}

/** Все абсолютные Windows-пути, упомянутые в команде. */
function pathsIn(command) {
  const text = String(command || '').replace(/\//g, '\\');
  return (text.match(WINDOWS_PATH) || []).map((p) => p.replace(/[.,;:]+$/, ''));
}

function writesProtected(command, workdir) {
  const text = String(command || '');
  if (!WRITE_HINTS.test(text)) return false;
  return pathsIn(text).some((p) => isProtectedTarget(p, workdir));
}

/**
 * Требует ли вызов подтверждения всегда.
 * workdir — рабочая папка агента; запись внутри неё опасной не считается,
 * даже если она лежит в C:\Windows (например, песочница в C:\Windows\Temp).
 */
function isDangerous(toolName, input, workdir) {
  if (toolName === 'run_command') {
    const command = String(input?.command || '');
    const texts = [command, unescaped(command) ?? command];
    const seen = (list) => texts.some((t) => list.some((re) => re.test(t)));
    if (seen(DELETE_PATTERNS)) return true;
    if (fileDeletions(command).length) return true;
    if (anySegment(command, diskChange)) return true;
    if (gitDiscards(command, commandCwd(input, workdir)).length) return true;
    const hidden = hiddenLaunches(command);
    if (hidden.encoded.length || hidden.starts.length) return true;
    if (seen(DOWNLOAD_EXEC) || seen([SECRET_HINT])) return true;
    return writesSystem(command, commandCwd(input, workdir)) || writesProtected(command, workdir);
  }
  if (toolName === 'write_file' || toolName === 'edit_file') {
    if (!input?.path) return false;
    const target = path.win32.resolve(String(workdir || '.'), String(input.path));
    return isProtectedTarget(target, workdir) || isSystemPath(input.path, path.resolve(String(workdir || '.')));
  }
  return false;
}

module.exports = { isDangerous, diskChange, fileDeletions, hiddenLaunches, gitDiscards, commandCwd, splitCommand, stripPrefixes, innerCommands, baseProgram, parseGit, gitLosesWork, DELETE_PROGRAMS, DELETE_API, PROTECTED_DIRS, DELETE_PATTERNS, DOWNLOAD_EXEC, SECRET_HINT, WRITE_HINTS };
