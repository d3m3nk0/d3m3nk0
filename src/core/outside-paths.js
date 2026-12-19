'use strict';

/**
 * Пути вне рабочей папки в тексте команды (SECURITY_NOTES 3.1, 1.12).
 *
 * Файловые инструменты наружу не ходят, а команда оболочки видит весь диск:
 * `type C:\Users\…\.ssh\id_rsa`, `copy секрет D:\`, `curl -d @..\файл`.
 * outsidePaths() находит такие пути, checkAction() по ним спрашивает всегда.
 *
 * Разбираются: абсолютные пути и UNC, `..`, `~`, переменные окружения с путём
 * (%USERPROFILE%, $env:TEMP, $HOME), перенаправления, значения параметров
 * (--out=…, -I…, @файл), пути внутри кода (python -c "open('…')"), обёртки
 * (cmd /c, powershell -c, bash -c), ссылки внутри папки, ведущие наружу.
 * `cd папка` в цепочке учитывается: `cd src && node ../test/x.js` — внутри.
 *
 * Сама программа по полному пути («C:\Program Files\Git\bin\git.exe») выходом
 * не считается: наружу смотрят её аргументы.
 *
 * Это эвристика, а не песочница: путь, собранный из частей, вычисленный
 * скриптом или лежащий в нём, не виден.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { splitCommand, stripPrefixes, innerCommands, baseProgram } = require('./dangerous');

const WIN = process.platform === 'win32';

// Метки вместо рабочей и текущей папки: пробелы в их путях не режут слово.
const WORKDIR = '\u0001';
const CWD = '\u0002';

const CD_PROGRAMS = new Set(['cd', 'chdir', 'pushd', 'set-location', 'sl', 'push-location']);
const MKDIR_PROGRAMS = new Set(['mkdir', 'md']);
const SHELLS = new Set(['cmd', 'powershell', 'pwsh', 'bash', 'sh', 'zsh', 'dash', 'ksh', 'wsl', 'iex', 'invoke-expression']);
// Текст сообщения — не путь: git commit -m "убрал ../foo".
const MESSAGE_FLAG = /^(?:-[a-z]*m|--message|-b|--body|-t|--title)$/;
const DEVICES = /^(?:nul|con|[\\/]dev[\\/](?:null|zero|u?random|tty|stdin|stdout|stderr|fd[\\/]\d+))$/i;
const POSIX_ROOTS = new Set(['etc', 'usr', 'home', 'root', 'var', 'tmp', 'opt', 'mnt', 'proc', 'srv']);

const isAbsolute = (p) => (WIN ? /^(?:[a-z]:[\\/]|\\\\)/i.test(p) : p.startsWith('/'));
// Сетевой путь до ответа пользователя не открываем: сама проверка — уже соединение с сервером.
const isNetwork = (p) => WIN && /^[\\/]{2}/.test(p);
const isDir = (p) => {
  if (isNetwork(p)) return false;
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
};

/** Подставить переменные с путём и заменить рабочую папку меткой. */
function prepare(text, workdir) {
  const value = (whole, name) => {
    if (/^(?:cd|pwd)$/i.test(name)) return CWD;
    if (/^home$/i.test(name)) return os.homedir();
    const v = process.env[name];
    if (!v) return whole;
    // список папок (PATH) — не путь; HOMEDRIVE и HOMEPATH — половинки пути
    if (/^(?:homedrive|homepath|systemdrive)$/i.test(name)) return v;
    return isAbsolute(v) && !v.includes(path.delimiter) ? v : whole;
  };
  const out = String(text || '')
    .replace(/%([a-z_]\w*)%/gi, value)
    .replace(/\$\{env:(\w+)\}|\$env:(\w+)/gi, (w, a, b) => value(w, a || b))
    .replace(/\$\{([A-Z][A-Z0-9_]*)\}|\$([A-Z][A-Z0-9_]*)\b/g, (w, a, b) => value(w, a || b))
    .replace(/\$(home|pwd)\b/gi, value);
  const parts = path.resolve(workdir).split(/[\\/]+/).filter(Boolean).map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  if (!parts.length) return out;
  return out.replace(new RegExp(`${WIN ? '' : '/'}${parts.join('[\\\\/]+')}(?=$|[\\\\/\\s"'\`;,:)|&<>])`, WIN ? 'gi' : 'g'), WORKDIR);
}

/**
 * Абсолютный путь, если слово — путь, который может вести наружу; иначе null.
 * Обычные имена внутри папки — null, кроме существующих (там бывает ссылка),
 * вложенных (новый файл за ссылкой: link\новый.txt) и масок.
 */
function asPath(word, base, workdir) {
  let p = word;
  if (!p || DEVICES.test(p)) return null;
  const url = p.match(/^file:\/+(.*)$/i);
  if (url) p = /^[a-z]:/i.test(url[1]) ? url[1] : `/${url[1]}`;
  else if (p.includes('://')) return null;

  const marked = p.startsWith(WORKDIR) || p.startsWith(CWD);
  p = p.split(WORKDIR).join(workdir).split(CWD).join(base);
  if (/^~(?:$|[\\/])/.test(p)) return path.join(os.homedir(), p.slice(1));
  if (WIN) {
    p = p.replace(/^[\\/]{2}[?.][\\/](?=[a-z]:)/i, '');
    // Git Bash и WSL: /c/Users, /mnt/c/Users
    p = p.replace(/^\/(?:mnt\/)?([a-z])(?=\/)/i, (m, d) => (fs.existsSync(`${d}:\\`) ? `${d}:` : m));
    // «C:\папка:/app» (том Docker), «файл:поток» — путь до второго двоеточия
    if (/^[a-z]:/i.test(p)) p = p.slice(0, 2) + p.slice(2).replace(/:.*$/s, '');
  }
  if (marked) return path.resolve(p);
  if (WIN) {
    if (/^[a-z]:/i.test(p)) {
      if (!fs.existsSync(`${p.slice(0, 2)}\\`)) return null; // «%h:\n», «a:b» — не диск
      if (/^[a-z]:[\\/]/i.test(p)) return path.resolve(p);
      // «D:» и «D:файл»: другой диск — наружу, тот же — относительно текущей папки
      if (p.slice(0, 2).toLowerCase() === path.parse(base).root.slice(0, 2).toLowerCase()) return path.resolve(base, p.slice(2));
      return path.resolve(`${p.slice(0, 2)}\\`, p.slice(2));
    }
    if (/^(?:\\\\|\/\/)[\w.-]+[\\/]+[\w$.-]+/.test(p)) return path.normalize(p); // \\сервер\папка
  }
  if (/^[\\/]/.test(p) && (WIN || p[0] === '/')) {
    if (p === '/') return path.resolve(base, p);
    // /b, /nologo, /p:x=y, шаблон sed «/начало/» — не пути: первая папка должна быть на диске
    const first = p.split(/[\\/]+/)[1];
    if (!first || first.includes(':')) return null;
    if (!POSIX_ROOTS.has(first) && !fs.existsSync(path.resolve(base, `/${first}`))) return null;
    return path.resolve(base, p);
  }
  if (p.split(WIN ? /[\\/]/ : '/').includes('..')) return path.resolve(base, p);
  if (p === '.' || p.startsWith('-')) return null;
  const abs = path.resolve(base, p);
  return /[\\/*?[]/.test(p) || fs.existsSync(abs) ? abs : null;
}

/** Пути одного слова: слово целиком и его куски (--out=…, a,b, @файл, код в кавычках). */
function pathsInWord(word, base, workdir) {
  const spaced = /\s/.test(word);
  const found = [];
  const add = (p) => {
    const abs = p && asPath(p, base, workdir);
    if (abs) found.push(abs);
    return !!abs;
  };
  const rooted = /^(?:[\u0001\u0002~]|\.{1,2}[\\/]|[\\/]|[a-z]:[\\/])/i.test(word);
  const whole = (!spaced || rooted) && !/^-|[<>"']/.test(word) && add(word);
  word.split(/[\s"'(),;<>|=@]+/).forEach((piece, i) => {
    if (whole && i === 0) return;
    if (piece === '/') return; // деление, «a / b»
    const value = piece
      .replace(/^(?:--?|\/)[a-z][\w-]*:(?=.)/i, '') // -Path:…, /out:…
      .replace(/^-[a-z](?=\.\.|~|[\\/]|[a-z]:[\\/]|[\u0001\u0002])/i, ''); // -I../inc, -oC:\x
    add(value);
  });
  return found;
}

/** Файл, который запускается: расширение программы (Windows) или право на запуск. */
function isProgramFile(abs) {
  if (isNetwork(abs)) return false;
  if (WIN) return /\.(?:exe|cmd|bat|com|ps1)$/i.test(abs) || ['.exe', '.cmd', '.bat', '.com'].some((ext) => fs.existsSync(abs + ext));
  try {
    fs.accessSync(abs, fs.constants.X_OK);
    return fs.statSync(abs).isFile();
  } catch {
    return false;
  }
}

function collect(text, start, ctx, depth) {
  const { workdir, outside, visit } = ctx;
  let base = start;
  const found = [];
  const created = new Set(); // mkdir build && cd build && cmake ..
  const segments = splitCommand(text);
  for (const [n, segment] of segments.entries()) {
    // cmd принимает слитно: cd.., cd\, dir/b
    const glued = segment[0].match(/^(cd|chdir|pushd|dir|type|md)([.\\/].*)$/i);
    const raw = glued ? [glued[1], glued[2], ...segment.slice(1)] : segment;
    const words = stripPrefixes(raw);
    const at = raw.length - words.length; // где стоит программа
    const prog = baseProgram(words[0]);

    const inner = depth < 4 && words.length ? innerCommands(words) : [];
    for (const sub of inner) found.push(...collect(sub, base, ctx, depth + 1));
    if (inner.length && SHELLS.has(prog)) continue;
    if (visit && words.length) {
      const plain = (list) => list.map((w) => w.split(WORKDIR).join(workdir).split(CWD).join(base));
      visit({ words: plain(words), raw: plain(raw), base, later: segments.slice(n + 1).map(plain) });
    }

    const baseInside = !outside(base);
    raw.forEach((word, i) => {
      if ((prog === 'git' || prog === 'gh') && (MESSAGE_FLAG.test(raw[i - 1] || '') || /^--(?:message|body|title)=/.test(word))) return;
      if (i === at) {
        const abs = asPath(words[0], base, workdir);
        if (abs && isProgramFile(abs)) return;
      }
      for (const abs of pathsInWord(word, base, workdir)) {
        // Текущая папка уже снаружи — о ней спросили, имена внутри неё не повторяем.
        if (!baseInside && path.relative(base, abs) && !path.relative(base, abs).startsWith('..')) continue;
        if (outside(abs)) found.push(abs);
      }
    });

    const args = words.slice(1).filter((w) => !/^(?:-|\/d$)/i.test(w));
    if (MKDIR_PROGRAMS.has(prog)) for (const a of args) created.add(path.resolve(base, asPath(a, base, workdir) || a));
    if (CD_PROGRAMS.has(prog) && args[0]) {
      const target = /^[\\/]$/.test(args[0]) ? path.parse(base).root : asPath(args[0], base, workdir) || path.resolve(base, args[0]);
      if (args[0] === '\\' && WIN) found.push(target);
      if (created.has(target) || isDir(target)) base = target;
    } else if (WIN && raw.length === 1 && /^[a-z]:$/i.test(raw[0])) base = asPath(raw[0], base, workdir) || base;
  }
  return found;
}

/**
 * Абсолютные пути вне рабочей папки, которые видны в команде (без повторов).
 *   cwd — где команда выполнится; outside(abs) → не null, если путь снаружи;
 *   visit({ words, raw, base, later }) — необязательный обход частей команды:
 *   обёртки развёрнуты, base — текущая папка части, later — части после неё.
 */
function outsidePaths(command, { workdir, cwd, outside, visit }) {
  const root = path.resolve(String(workdir || '.'));
  const ctx = { workdir: root, outside, visit };
  const found = collect(prepare(command, root), path.resolve(root, cwd || '.'), ctx, 0);
  const seen = new Map(found.map((p) => [WIN ? p.toLowerCase() : p, p]));
  return [...seen.values()];
}

module.exports = { outsidePaths };
