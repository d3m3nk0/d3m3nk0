'use strict';

const { tr } = require('../i18n/i18n');

/**
 * Встроенные инструменты агента.
 *
 * Каждый инструмент: { name, description, input_schema, run(input, ctx) }.
 * input_schema — обычный JSON Schema, он же уходит в API модели.
 * ctx: { workdir, allowOutside, signal }
 */

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { isUtf8 } = require('node:buffer');
const { Worker } = require('node:worker_threads');
const { childEnv } = require('./child-env');
const { decodeOutput, utf8Command } = require('./console-encoding');
const { tool: memoryTool } = require('./memory');
const { tool: todoTool } = require('./tasks');
const { tools: skillTools } = require('./skills');
const { webTools } = require('./web-search');
const { tool: scanTool } = require('./security-scan');
const { tool: knownTool } = require('./scan-compare');
const { tool: fileTool } = require('./file-check');
const { tool: networkTool } = require('./network-check');
const { tool: reverseTool } = require('./reverse');
const { imageSize, shrinkImage, renderPdfPage } = require('./vision');

const MAX_OUTPUT = 30000; // символов на результат инструмента
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'out', '.venv', '__pycache__', '.cache', '.d3m3nk0']);

// read_file: сколько строк отдать, если limit не задан.
const READ_MAX_LINES = 2000;

// glob_search и grep_search: глубина папок. За ссылки обход не заходит, кругов нет; предел — от
// чудовищного дерева. При 8 терялись проекты Java: app/src/main/java/com/фирма/проект/…
const SEARCH_DEPTH = 40;

// grep_search: сколько всего времени можно потратить на сверку с шаблоном.
// Обычный поиск укладывается в доли секунды, дольше считает только шаблон
// с катастрофическим перебором вроде «(a+)+$».
const GREP_TIMEOUT_MS = 10000;

// Картинки для view_image. Отправляем модели не больше IMAGE_MAX_SEND
// (у Anthropic предел 5 МБ на картинку); в окне большие уменьшаются до
// IMAGE_MAX_SIDE по длинной стороне — модели крупнее и не нужно.
const IMAGE_TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };
const IMAGE_MAX_READ = 40 * 1048576;
const IMAGE_MAX_SEND = 4.5 * 1048576;
const IMAGE_SHRINK_BYTES = 1.5 * 1048576;
const IMAGE_MAX_SIDE = 1600;

// read_pdf: за один вызов не больше PDF_MAX_PAGES страниц, без pages — первые
// PDF_DEFAULT_PAGES. Курс RDM — по 30–60 страниц: целиком он съел бы лимит.
const PDF_MAX_PAGES = 20;
const PDF_DEFAULT_PAGES = 10;

/**
 * Разобрать «1-5, 8, 10-12» в список номеров страниц (по порядку, без повторов).
 * Ошибка — если номер вне 1..total или страниц больше PDF_MAX_PAGES.
 */
function parsePages(spec, total) {
  if (spec == null || String(spec).trim() === '') {
    return Array.from({ length: Math.min(total, PDF_DEFAULT_PAGES) }, (_, i) => i + 1);
  }
  const set = new Set();
  for (const part of String(spec).split(',')) {
    const m = part.trim().match(/^(\d+)\s*(?:[-–]\s*(\d+))?$/);
    if (!m) throw new Error(tr('Не понял страницы «{part}». Пример: "1-5, 8"', { part: part.trim() }));
    const a = Number(m[1]);
    // «1-3» у PDF из одной страницы — не ошибка: отдаём то, что есть.
    const b = Math.min(m[2] ? Number(m[2]) : a, total);
    if (a < 1 || a > total || a > b) throw new Error(tr('Страница {page} вне документа (в нём {total} стр.)', { page: a, total }));
    for (let n = a; n <= b; n++) set.add(n);
    if (set.size > PDF_MAX_PAGES) throw new Error(tr('За раз можно не больше {max} страниц — разбейте на части', { max: PDF_MAX_PAGES }));
  }
  return [...set].sort((x, y) => x - y);
}

/** «1, 2, 3, 5» → «1–3, 5» для подписи. */
function pagesLabel(list) {
  const out = [];
  for (let i = 0; i < list.length; i++) {
    let j = i;
    while (j + 1 < list.length && list[j + 1] === list[j] + 1) j++;
    out.push(i === j ? `${list[i]}` : `${list[i]}–${list[j]}`);
    i = j;
  }
  return out.join(', ');
}

function truncate(text, max = MAX_OUTPUT) {
  if (text.length <= max) return text;
  const head = text.slice(0, max);
  return `${head}\n\n${tr('[...обрезано: показано {max} из {len} символов]', { max, len: text.length })}`;
}

/** Вывод команды: начало и конец, без середины. Ошибка сборки и итог тестов — в последних строках. */
function truncateMiddle(text, { max = MAX_OUTPUT, lost = 0 } = {}) {
  if (text.length <= max && !lost) return text;
  const head = Math.floor(max / 3);
  const cut = text.length > max ? [text.slice(0, head), text.slice(text.length - (max - head))] : text.split(GAP);
  return `${cut[0].replace(GAP, '\n')}\n\n${tr('[...середина вывода вырезана, ниже — его конец]')}\n\n${(cut[1] || '').replace(GAP, '\n')}`;
}
const GAP = '\u0000\u0000';

/**
 * Сборщик вывода: первые и последние half байт, середина длинного вывода в памяти не копится.
 * text(decode) — строка; вырезанное помечено GAP. Режем по строкам, чтобы не разрезать букву.
 */
function outputKeeper(half = MAX_OUTPUT * 2) {
  const head = [];
  const tail = [];
  let headBytes = 0;
  let tailBytes = 0;
  let lost = 0;
  const wholeChars = (b, from) => {
    let i = from;
    while (i < b.length && i < from + 3 && (b[i] & 0xc0) === 0x80) i++;
    return i;
  };
  return {
    get lost() { return lost; },
    push(d) {
      if (headBytes < half) {
        head.push(d);
        headBytes += d.length;
        return;
      }
      tail.push(d);
      tailBytes += d.length;
      while (tailBytes - tail[0].length >= half) {
        lost += tail[0].length;
        tailBytes -= tail.shift().length;
      }
    },
    text(decode) {
      if (!lost) return decode(Buffer.concat([...head, ...tail]));
      const a = Buffer.concat(head);
      const b = Buffer.concat(tail);
      const end = a.lastIndexOf(0x0a);
      const start = b.indexOf(0x0a);
      let last = a.length; // нет ни одного переноса: отступаем до начала последней буквы UTF-8
      if (end < 0) while (last > a.length - 4 && last > 0 && a[last - 1] >= 0x80) last--;
      return decode(Buffer.concat([a.subarray(0, end < 0 ? last : end), Buffer.from(GAP), b.subarray(start < 0 ? wholeChars(b, 0) : start + 1)]));
    },
  };
}

/**
 * region у view_image: четыре числа в пикселях. Принимаем и float — модель
 * иногда округляет не до целого; отрицательные и нулевые размеры отвергаем,
 * иначе nativeImage молча вернёт пустое изображение.
 */
function parseRegion(region) {
  if (!Array.isArray(region) || region.length !== 4 || !region.every((v) => Number.isFinite(Number(v)))) {
    throw new Error(tr('region — массив из четырёх чисел: [x, y, ширина, высота] в пикселях'));
  }
  const [x, y, width, height] = region.map((v) => Math.round(Number(v)));
  if (width <= 0 || height <= 0) throw new Error(tr('region: ширина и высота должны быть больше нуля'));
  if (x < 0 || y < 0) throw new Error(tr('region: x и y не могут быть отрицательными'));
  return { x, y, width, height };
}

// Мелкий фрагмент (штамп, подпись размера) увеличиваем, чтобы модели хватило
// пикселей на буквы: до CROP_UPSCALE_TARGET по длинной стороне, не больше чем в
// CROP_UPSCALE_MAX раз (сильнее — только размытое пятно, новых деталей не будет).
const CROP_UPSCALE_TARGET = 800;
const CROP_UPSCALE_MAX = 3;

/**
 * План обрезки по реальному размеру картинки (геометрия — в ядре, чтобы её можно
 * было проверить без окна; nativeImage в main.js только режет и масштабирует).
 *  - region начинается за краем → ошибка с настоящим размером, модель поправит запрос;
 *  - region выходит за край частично → обрезаем по краю, clamped: true;
 *  - маленький фрагмент → scale > 1 и размер на выходе outWidth × outHeight.
 */
function cropPlan(region, { width, height }) {
  if (!(width > 0 && height > 0)) throw new Error(tr('Не удалось прочитать размер картинки'));
  if (region.x >= width || region.y >= height) {
    throw new Error(
      tr('region начинается за краем картинки: она {w}×{h} px, а x={x}, y={y}. Допустимо x от 0 до {maxX}, y от 0 до {maxY}.', {
        w: width, h: height, x: region.x, y: region.y, maxX: width - 1, maxY: height - 1,
      }),
    );
  }
  const w = Math.min(region.width, width - region.x);
  const h = Math.min(region.height, height - region.y);
  const long = Math.max(w, h);
  const scale = long < CROP_UPSCALE_TARGET ? Math.min(CROP_UPSCALE_MAX, CROP_UPSCALE_TARGET / long) : 1;
  return {
    rect: { x: region.x, y: region.y, width: w, height: h },
    clamped: w !== region.width || h !== region.height,
    scale,
    outWidth: Math.max(1, Math.round(w * scale)),
    outHeight: Math.max(1, Math.round(h * scale)),
    imageWidth: width,
    imageHeight: height,
  };
}

/** view_image для PDF: одна страница (или её фрагмент) картинкой. */
async function viewPdfPage(abs, input, ctx) {
  const page = input.page == null ? 1 : Number(input.page);
  const region = input.region === undefined ? null : parseRegion(input.region);
  const out = await renderPdfPage(await fsp.readFile(abs), page, {
    maxSide: IMAGE_MAX_SIDE, maxBytes: IMAGE_SHRINK_BYTES, region, plan: cropPlan, signal: ctx.signal,
  });
  const rel = path.relative(ctx.workdir, abs) || path.basename(abs);
  const r = out.rect;
  const note = r
    ? tr(', фрагмент x={x}, y={y}, {w}×{h} из картинки {iw}×{ih}', { x: r.x, y: r.y, w: r.width, h: r.height, iw: out.full.width, ih: out.full.height }) +
      (out.clamped ? tr(' (region выходил за край — обрезан по краю)') : '')
    : `, ${out.width}×${out.height} px`;
  return {
    text: tr(
      'PDF {file}: страница {page} из {total} показана картинкой ({kb} КБ{note}). Изображение передано тебе вместе с этим результатом — ты его видишь. Мелкий текст не разобрать — открой часть страницы через region, не додумывай.',
      { file: rel, page, total: out.total, kb: Math.round(out.data.length / 1024), note },
    ),
    image: {
      media_type: out.mediaType, data: out.data.toString('base64'), path: tr('{file}, стр. {page}', { file: rel, page }),
      bytes: out.data.length, width: out.width, height: out.height,
    },
  };
}

/** Лежит ли target внутри dir (или совпадает с ней). */
function isWithin(dir, target) {
  const rel = path.relative(dir, target);
  return rel === '' || (!rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel));
}

/**
 * Настоящий путь с раскрытыми ссылками (symlink, junction в Windows).
 * Файла может ещё не быть (write_file): раскрываем ближайшую существующую
 * папку-предка и дописываем остаток пути.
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

/**
 * Папки с ключами и журналами: .d3m3nk0 рабочей папки, config.json и его копии рядом
 * (config.json.broken-…, config.backup-….json — в них те же ключи), sessions, undo
 * (прежние версии файлов), tasks.json (дела, их меняет инструмент todo), phrases.json (готовые фразы), characters (характеры: их пишет человек) и security
 * (отчёты осмотра, список «это моё») в D3M3NK0_HOME. Встроенные инструменты в них не ходят ни в каком режиме —
 * агенту незачем читать собственные ключи, а прочитанное уходит модели.
 */
function secretReason(abs, ctx) {
  const { CONFIG_FILE, SESSIONS_DIR, SECURITY_DIR, UNDO_DIR } = require('./config');
  const secrets = [path.join(ctx.workdir, '.d3m3nk0'), CONFIG_FILE, SESSIONS_DIR, SECURITY_DIR, UNDO_DIR, path.join(path.dirname(CONFIG_FILE), 'characters')];
  const real = realPath(abs);
  const home = path.dirname(CONFIG_FILE);
  const isCopy = (dir, p) => isWithin(dir, p) && /^(?:config|tasks\.|phrases\.)/i.test(path.relative(dir, p));
  const hit = secrets.some((s) => isWithin(s, abs) || isWithin(realPath(s), real)) || isCopy(home, abs) || isCopy(realPath(home), real);
  return hit ? tr('Доступ закрыт: здесь настройки d3m3nk0 с ключами, журналы сессий, дела, фразы, характеры или отчёты осмотра ({path})', { path: abs }) : null;
}

/**
 * Путь вне рабочей папки? Абсолютный путь — да, null — внутри. Та же проверка,
 * что в resolvePath (и с раскрытыми ссылками): гейт спрашивает о выходе наружу
 * в yolo до вызова инструмента.
 */
function outsidePath(raw, workdir) {
  const p = raw ? String(raw) : '.';
  const abs = path.isAbsolute(p) ? path.normalize(p) : path.resolve(workdir, p);
  const outside = !isWithin(workdir, abs) || !isWithin(realPath(workdir), realPath(abs));
  return outside ? abs : null;
}

/**
 * Какой существующий файл потеряет содержимое при write_file: настоящий путь
 * (ссылки раскрыты) или null — файла нет, он пуст или это папка. Для гейта в
 * allow-edits. Не удалось проверить файл — считаем, что он есть: лучше спросить.
 */
function overwriteTarget(raw, workdir) {
  let abs = path.resolve(workdir, raw ? String(raw) : '.');
  // Windows: «файл::$DATA» — это сам файл, а не новый.
  if (process.platform === 'win32') abs = path.join(path.dirname(abs), path.basename(abs).replace(/(.):.*$/, '$1'));
  try {
    const st = fs.statSync(abs);
    if (!st.isFile() || st.size === 0) return null;
  } catch (e) {
    if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return null;
  }
  return realPath(abs);
}

/** Не показывать в list_dir / glob_search / grep_search: ключи и read: deny из правил проекта. */
function hiddenFrom(ctx) {
  return (full) => !!secretReason(full, ctx) || !!(ctx.hidden && ctx.hidden(full));
}

function resolvePath(input, ctx) {
  const raw = input && input.path ? input.path : '.';
  const abs = path.isAbsolute(raw) ? path.normalize(raw) : path.resolve(ctx.workdir, raw);
  // Сравниваем и как написано, и с раскрытыми ссылками: ссылка внутри рабочей
  // папки на чужую папку (ln -s, mklink /J) не должна выводить наружу.
  const outside = !isWithin(ctx.workdir, abs) || !isWithin(realPath(ctx.workdir), realPath(abs));
  if (outside && !ctx.allowOutside) {
    throw new Error(
      tr('Путь вне рабочей папки: {path}. Рабочая папка: {workdir}. Если файл оттуда нужен, пусть пользователь скопирует его в рабочую папку или выберет другую рабочую папку.', {
        path: abs, workdir: ctx.workdir,
      })
    );
  }
  const secret = secretReason(abs, ctx);
  if (secret) throw new Error(secret);
  return abs;
}

// skip(full) → true: элемент не показывать и в папку не заходить (папки с ключами).
async function* walk(dir, depth = 0, maxDepth = 8, skip = null) {
  if (depth > maxDepth) return;
  let entries;
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (skip && skip(full)) continue;
    if (e.isDirectory()) {
      if (SKIP_DIRS.has(e.name)) continue;
      yield { type: 'dir', path: full, name: e.name };
      yield* walk(full, depth + 1, maxDepth, skip);
    } else if (e.isFile()) {
      yield { type: 'file', path: full, name: e.name };
    } else if (e.isSymbolicLink()) {
      // Symlink или junction: только имя. Внутрь не заходим — цель может быть
      // вне рабочей папки или выше по дереву (бесконечный обход).
      if (SKIP_DIRS.has(e.name)) continue;
      yield { type: 'link', path: full, name: e.name };
    }
  }
}

/** Откуда искать: { root, isFile }. Нет такого пути — ошибка, а не «Совпадений нет». */
async function searchRoot(input, ctx, { files = false } = {}) {
  const root = resolvePath(input, ctx);
  const st = await fsp.stat(root).catch(() => null);
  if (!st) throw new Error(tr('Нет такого файла или папки: {path}', { path: root }));
  if (!st.isDirectory() && !(files && st.isFile())) throw new Error(tr('Это не папка: {path}', { path: root }));
  return { root, isFile: st.isFile() };
}

/**
 * Glob -> RegExp.
 * Поддерживает *, ?, **, **\/ (ноль или больше папок) и {a,b}.
 */
function toGlobRegex(pattern) {
  const src = String(pattern).replace(/\\/g, '/').replace(/^(?:\.\/)+/, '');
  let out = '^';
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === '*') {
      if (src[i + 1] === '*') {
        if (src[i + 2] === '/') {
          out += '(?:.*/)?'; // **/ — ноль или больше папок
          i += 2;
        } else {
          out += '.*';
          i += 1;
        }
      } else {
        out += '[^/]*';
      }
    } else if (c === '?') {
      out += '[^/]';
    } else if (c === '{' && /^\{[^{}]*,[^{}]*\}/.test(src.slice(i))) {
      const end = src.indexOf('}', i);
      out += `(?:${src.slice(i + 1, end).split(',').map((p) => toGlobRegex(p).source.slice(1, -1)).join('|')})`;
      i = end;
    } else {
      out += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
  }
  return new RegExp(out + '$', 'i');
}

/** Модель забыла поле или прислала не текст: без проверки файл стал бы пустым или получил слово «undefined». */
function needText(input, name) {
  if (typeof input[name] !== 'string') throw new Error(tr('Нет текста в поле {name}: файл не изменён', { name }));
}

/** Текст файла: UTF-8 или UTF-16 с меткой (так пишет «>» в PowerShell). utf8: false — часть букв не прочиталась. */
function decodeFile(buf) {
  if (buf[0] === 0xff && buf[1] === 0xfe) return { text: new TextDecoder('utf-16le').decode(buf), utf8: false, utf16: true };
  if (buf[0] === 0xfe && buf[1] === 0xff) return { text: new TextDecoder('utf-16be').decode(buf), utf8: false, utf16: true };
  return { text: buf.toString('utf8'), utf8: isUtf8(buf), utf16: false };
}

// Команды, которые ещё идут, не гаснут вместе с d3m3nk0: на POSIX они в своей
// группе процессов, а на Windows у окна Electron нет консоли, и дерево
// (cmd.exe и его потомки) переживает выход. При выходе гасим их сами.
const running = new Set();

/**
 * Погасить все идущие команды синхронно: в 'exit' и will-quit асинхронный
 * taskkill уже не успевает. Возвращает, сколько команд было погашено.
 */
function killRunning({ kill = killTreeSync } = {}) {
  const n = running.size;
  for (const child of running) kill(child);
  running.clear();
  return n;
}
process.once('exit', () => killRunning());

/** Запомнить идущий процесс, чтобы погасить при выходе. Возвращает «забыть». */
function trackChild(child) {
  running.add(child);
  return () => running.delete(child);
}

/**
 * Окружение run_command. Python в трубу пишет в кодировке ANSI (cp1252), и её
 * не отличить от OEM — просим UTF-8, если пользователь не задал своё.
 */
function commandEnv(passthrough) {
  const env = childEnv({ passthrough });
  if (!env.PYTHONIOENCODING) env.PYTHONIOENCODING = 'utf-8';
  return env;
}

function killTreeSync(child) {
  if (!child.pid) return;
  if (process.platform !== 'win32') return killTree(child); // process.kill и так синхронный
  const r = spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', timeout: 5000 });
  if (r.error) {
    try {
      child.kill();
    } catch {
      // уже завершился
    }
  }
}

/**
 * Завершить команду вместе с её потомками. Windows: taskkill /T убивает дерево
 * (child.kill() гасит только cmd.exe). POSIX: сигнал всей группе процессов —
 * run_command запускает оболочку с detached, она лидер своей группы.
 */
function killTree(child) {
  if (!child.pid) return;
  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => child.kill());
    } else {
      process.kill(-child.pid, 'SIGKILL');
    }
  } catch {
    try {
      child.kill('SIGKILL');
    } catch {
      // уже завершился
    }
  }
}

/**
 * Сверка строк с шаблоном в отдельном потоке (grep-worker.js): регулярку в
 * своём потоке прервать нельзя, а чужой — можно, по времени или по «Стопу».
 * timeoutMs — на все файлы вместе; чтение с диска в него не входит.
 */
class LineMatcher {
  constructor(pattern, { signal, timeoutMs }) {
    this.signal = signal;
    this.left = timeoutMs;
    this.worker = new Worker(path.join(__dirname, 'grep-worker.js'), { workerData: { pattern } });
    this.worker.on('error', () => {}); // ошибку между запросами увидит следующий match() по выходу потока
    this.ready = new Promise((resolve) => {
      this.worker.once('online', resolve);
      this.worker.once('exit', () => {
        this.exited = true;
        resolve();
      });
    });
  }

  /** Совпадения [{ line, text }] или null — время вышло, поток остановлен. */
  async match(text, max) {
    await this.ready; // запуск потока — не время шаблона
    if (this.signal?.aborted) throw new Error(tr('прервано'));
    if (this.exited) throw new Error(tr('Поток поиска остановился'));
    const started = Date.now();
    let timer;
    let onMessage;
    let onExit;
    let onAbort;
    try {
      return await new Promise((resolve, reject) => {
        onMessage = resolve;
        onExit = () => reject(new Error(tr('Поток поиска остановился')));
        onAbort = () => reject(new Error(tr('прервано')));
        timer = setTimeout(() => resolve(null), Math.max(1, this.left));
        this.worker.once('message', onMessage);
        this.worker.once('exit', onExit);
        this.signal?.addEventListener('abort', onAbort, { once: true });
        this.worker.postMessage({ text, max });
      });
    } finally {
      this.left -= Date.now() - started;
      clearTimeout(timer);
      this.worker.off('message', onMessage);
      this.worker.off('exit', onExit);
      this.signal?.removeEventListener('abort', onAbort);
    }
  }

  async close() {
    await this.worker.terminate();
  }
}

const tools = [
  {
    name: 'read_file',
    description:
      'Прочитать текстовый файл. Возвращает содержимое с номерами строк. ' +
      'Используй offset/limit для больших файлов.',
    input_schema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Путь к файлу (относительно рабочей папки или абсолютный)' },
        offset: { type: 'integer', description: 'С какой строки начать (1-based)' },
        limit: { type: 'integer', description: 'Сколько строк вернуть, от 1; по умолчанию 2000' },
      },
      required: ['path'],
    },
    async run(input, ctx) {
      const file = resolvePath(input, ctx);
      // 0 и отрицательные slice() понимает по-своему: отдал бы весь файл или без хвоста.
      const limit = Math.floor(Number(input.limit ?? READ_MAX_LINES));
      if (!(limit >= 1)) throw new Error(tr('limit — сколько строк вернуть, целое число от 1 (получено: {limit}). Без limit — до {max} строк.', { limit: input.limit, max: READ_MAX_LINES }));
      const { text, utf8, utf16 } = decodeFile(await fsp.readFile(file));
      const lines = text.split(/\r?\n/);
      const offset = Math.max(1, input.offset || 1);
      const slice = lines.slice(offset - 1, offset - 1 + limit);
      const numbered = slice.map((l, i) => `${String(offset + i).padStart(5)}: ${l}`).join('\n');
      const note = slice.length < lines.length - (offset - 1) ? `\n${tr('[...строки {from}-{to} из {total}]', { from: offset, to: offset + slice.length - 1, total: lines.length })}` : '';
      const broken = utf8 || utf16 ? '' : `\n${tr('[Файл не в UTF-8: часть букв не прочиталась (�). Не переписывай его целиком — буквы пропадут]')}`;
      return truncate(numbered + note) + broken;
    },
  },
  {
    name: 'write_file',
    description: 'Создать файл или полностью перезаписать существующий. Родительские папки создаются автоматически.',
    input_schema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Путь к файлу' },
        content: { type: 'string', description: 'Новое содержимое целиком' },
      },
      required: ['path', 'content'],
    },
    async run(input, ctx) {
      const file = resolvePath(input, ctx);
      needText(input, 'content');
      await fsp.mkdir(path.dirname(file), { recursive: true });
      await fsp.writeFile(file, input.content, 'utf8');
      return tr('Записан {file} ({bytes} байт)', { file, bytes: Buffer.byteLength(input.content, 'utf8') });
    },
  },
  {
    name: 'edit_file',
    description:
      'Точечная замена в файле: найти old_string и заменить на new_string. ' +
      'old_string должен встречаться ровно один раз, иначе используй replace_all.',
    input_schema: {
      type: 'object',
      properties: {
        path: { type: 'string' },
        old_string: { type: 'string', description: 'Точный фрагмент для замены' },
        new_string: { type: 'string', description: 'Чем заменить' },
        replace_all: { type: 'boolean', description: 'Заменить все вхождения' },
      },
      required: ['path', 'old_string', 'new_string'],
    },
    async run(input, ctx) {
      const file = resolvePath(input, ctx);
      // Пустой old_string «находится» везде: с replace_all он разрезал бы файл
      // по каждой букве, поэтому такой вызов отвергаем сразу.
      if (!String(input.old_string ?? '')) throw new Error(tr('old_string пуст — нечего заменять'));
      needText(input, 'new_string');
      const { text, utf8 } = decodeFile(await fsp.readFile(file));
      // Записанный обратно как UTF-8, такой файл потерял бы все буквы, а не только в месте правки.
      if (!utf8) throw new Error(tr('Файл не в UTF-8: правка испортила бы остальной текст, он не изменён. Правь командой с нужной кодировкой'));
      // Файл с концами строк Windows: модель видит и присылает «\n», поэтому приводим к CRLF
      // и фрагмент, и замену — иначе многострочный не найдётся, а новые строки лягут с «\n».
      const crlf = text.includes('\r\n') && !/(?:^|[^\r])\n/.test(text);
      const eol = (s) => (crlf ? String(s).replace(/\r?\n/g, '\r\n') : s);
      const from = eol(input.old_string);
      const to = eol(input.new_string);
      const count = text.split(from).length - 1;
      if (count === 0) throw new Error(tr('old_string не найден в файле'));
      if (count > 1 && !input.replace_all) {
        throw new Error(tr('old_string встречается {count} раз; уточни фрагмент или включи replace_all', { count }));
      }
      // Замена функцией, а не строкой: в new_string символы $& $` $' $1 — это
      // шаблоны String.replace, и код вроде "цена: $&" молча превратился бы
      // в копию old_string.
      const next = input.replace_all
        ? text.split(from).join(to)
        : text.replace(from, () => to);
      await fsp.writeFile(file, next, 'utf8');
      return tr('Изменён {file}: заменено {n} вхождений', { file, n: input.replace_all ? count : 1 });
    },
  },
  {
    name: 'list_dir',
    description:
      'Показать содержимое папки (по умолчанию рабочей) в виде дерева. ' +
      'Symlink и junction помечены, их содержимое не показано.',
    input_schema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Папка, по умолчанию рабочая' },
        depth: { type: 'integer', description: 'Глубина, по умолчанию 2' },
      },
    },
    async run(input, ctx) {
      const { root } = await searchRoot(input, ctx);
      const depth = Math.min(Math.max(input.depth ?? 2, 1), 8);
      const out = [];
      const base = path.relative(ctx.workdir, root) || '.';
      out.push(base + '/');
      for await (const item of walk(root, 0, depth, hiddenFrom(ctx))) {
        const rel = path.relative(root, item.path);
        const level = rel.split(path.sep).length;
        if (level > depth) continue;
        const mark = item.type === 'dir' ? '/' : item.type === 'link' ? ` ${tr('(ссылка)')}` : '';
        out.push(`${'  '.repeat(level)}${item.name}${mark}`);
      }
      return truncate(out.join('\n'));
    },
  },
  {
    name: 'glob_search',
    description: 'Найти файлы по glob-шаблону, например "**/*.js" или "src/**/*.py".',
    input_schema: {
      type: 'object',
      properties: {
        pattern: { type: 'string', description: 'Glob-шаблон относительно папки поиска' },
        path: { type: 'string', description: 'Где искать, по умолчанию рабочая папка' },
      },
      required: ['pattern'],
    },
    async run(input, ctx) {
      const { root } = await searchRoot(input, ctx);
      const re = toGlobRegex(input.pattern);
      const hits = [];
      for await (const item of walk(root, 0, SEARCH_DEPTH, hiddenFrom(ctx))) {
        if (item.type !== 'file') continue;
        const rel = path.relative(root, item.path).split(path.sep).join('/');
        if (re.test(rel) || re.test(item.name)) hits.push(rel);
        if (hits.length >= 500) break;
      }
      if (!hits.length) return tr('Совпадений нет');
      return truncate(hits.sort().join('\n'));
    },
  },
  {
    name: 'grep_search',
    description: 'Поиск по содержимому файлов регулярным выражением (JS RegExp, без флагов).',
    input_schema: {
      type: 'object',
      properties: {
        pattern: { type: 'string', description: 'Регулярное выражение' },
        path: { type: 'string', description: 'Где искать, по умолчанию рабочая папка' },
        include: { type: 'string', description: 'Glob-фильтр имён файлов, например "*.js"' },
        max_results: { type: 'integer', description: 'Предел совпадений, по умолчанию 100' },
      },
      required: ['pattern'],
    },
    async run(input, ctx) {
      const { root, isFile } = await searchRoot(input, ctx, { files: true });
      new RegExp(input.pattern); // ошибка в шаблоне — сразу, до обхода папки
      const include = input.include ? toGlobRegex(input.include) : null;
      const max = Math.max(1, Math.min(input.max_results || 100, 500));
      const out = [];
      const timeoutMs = ctx.grepTimeoutMs || GREP_TIMEOUT_MS; // в ctx — только для тестов
      const matcher = new LineMatcher(input.pattern, { signal: ctx.signal, timeoutMs });
      const items = isFile ? [{ type: 'file', path: root, name: path.basename(root) }] : walk(root, 0, SEARCH_DEPTH, hiddenFrom(ctx));
      try {
        for await (const item of items) {
          if (ctx.signal?.aborted) throw new Error(tr('прервано'));
          if (item.type !== 'file') continue;
          const rel = path.relative(isFile ? ctx.workdir : root, item.path).split(path.sep).join('/');
          if (include && !isFile && !(include.test(rel) || include.test(item.name))) continue;
          let text;
          try {
            const st = await fsp.stat(item.path);
            if (st.size > 2_000_000) continue; // не читаем гигантов
            text = decodeFile(await fsp.readFile(item.path)).text;
          } catch {
            continue;
          }
          if (text.includes('\u0000')) continue; // бинарный
          const hits = await matcher.match(text, max - out.length);
          if (!hits) {
            // Не «Совпадений нет»: остальные файлы не проверены, модель должна это знать.
            const why = tr('Поиск остановлен на файле {file}: шаблон считается дольше {sec} с. Упростите его — обычно виноваты вложенные повторы вроде (a+)+.', { file: rel, sec: timeoutMs / 1000 });
            if (!out.length) throw new Error(why);
            return `${truncate(out.join('\n'))}\n[${why}]`;
          }
          for (const hit of hits) out.push(`${rel}:${hit.line}: ${hit.text}`);
          if (out.length >= max) return truncate(out.join('\n') + `\n${tr('[...достигнут предел {max}]', { max })}`);
        }
      } finally {
        await matcher.close();
      }
      return out.length ? truncate(out.join('\n')) : tr('Совпадений нет');
    },
  },
  {
    name: 'run_command',
    description:
      'Выполнить команду оболочки в рабочей папке. Возвращает stdout, stderr и код выхода. ' +
      'Долгие команды ограничены таймаутом.',
    input_schema: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'Команда целиком' },
        timeout_ms: { type: 'integer', description: 'Таймаут, по умолчанию 60000' },
        cwd: { type: 'string', description: 'Рабочая папка команды, по умолчанию рабочая папка агента' },
      },
      required: ['command'],
    },
    async run(input, ctx) {
      const cwd = input.cwd ? resolvePath({ path: input.cwd }, ctx) : ctx.workdir;
      const timeout = Math.min(input.timeout_ms || 60000, 600000);
      if (ctx.signal?.aborted) return tr('Команда не запущена: прервано пользователем');
      return await new Promise((resolve) => {
        const isWin = process.platform === 'win32';
        const utf8 = utf8Command(input.command, { cwd });
        const child = spawn(utf8 ? utf8.file : input.command, utf8 ? utf8.args : [], {
          cwd,
          shell: utf8 ? false : isWin ? true : '/bin/sh',
          windowsVerbatimArguments: !!utf8,
          windowsHide: true,
          // Только белый список переменных: ключи из окружения команде не видны (issue #6).
          env: { ...commandEnv(ctx.envPassthrough), ...utf8?.env },
          // Своя группа процессов (POSIX): по таймауту и «Стопу» гасим всю
          // группу, а не только оболочку — иначе `sleep 60; …` живёт дальше,
          // держит stdout открытым, и 'close' не приходит до его конца.
          detached: !isWin,
        });
        running.add(child);
        // Байты, а не строки: кодировку видно только по всему выводу
        // (UTF-8 или OEM-кодировка консоли, см. console-encoding.js).
        const out = { stdout: outputKeeper(), stderr: outputKeeper() };
        const text = (name) => truncateMiddle(out[name].text(decodeOutput).trim(), { lost: out[name].lost });
        let killed = false;
        let aborted = false;
        let done = false;
        const finish = (text) => {
          if (done) return;
          done = true;
          running.delete(child);
          clearTimeout(timer);
          clearTimeout(grace);
          ctx.signal?.removeEventListener('abort', onAbort);
          resolve(text);
        };
        const report = (code) => {
          const why = killed ? ` ${tr('(таймаут)')}` : aborted ? ` ${tr('(прервано пользователем)')}` : '';
          const parts = [`exit code: ${code}${why}`];
          const stdout = text('stdout');
          const stderr = text('stderr');
          if (stdout) parts.push(`stdout:\n${stdout}`);
          if (stderr) parts.push(`stderr:\n${stderr}`);
          return parts.join('\n');
        };
        let grace = null;
        const stop = () => {
          killTree(child);
          // Потомок мог уйти из группы и держать трубы: не ждём его вечно.
          grace = setTimeout(() => finish(report(null)), 2000);
        };
        const timer = setTimeout(() => {
          killed = true;
          stop();
        }, timeout);
        const onAbort = () => {
          aborted = true;
          stop();
        };
        ctx.signal?.addEventListener('abort', onAbort, { once: true });
        child.stdout.on('data', (d) => out.stdout.push(d));
        child.stderr.on('data', (d) => out.stderr.push(d));
        child.on('error', (e) => {
          finish(tr('Не удалось запустить команду: {error}', { error: e.message }));
        });
        child.on('close', (code) => finish(report(code)));
      });
    },
  },

  {
    name: 'read_pdf',
    description:
      'Прочитать текст из PDF в рабочей папке (курсы, задачи, формуляры). Читай частями: ' +
      `pages — например "1-5, 8" (за раз до ${PDF_MAX_PAGES} страниц; без pages — первые ${PDF_DEFAULT_PAGES}). ` +
      'Рисунки, схемы и сканы так не читаются — посмотри страницу через view_image с page.',
    input_schema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Путь к PDF (относительно рабочей папки)' },
        pages: { type: 'string', description: 'Страницы: "3", "1-5", "1-5, 8, 10-12"' },
      },
      required: ['path'],
    },
    async run(input, ctx) {
      const abs = resolvePath(input, ctx);
      if (path.extname(abs).toLowerCase() !== '.pdf') throw new Error(tr('Это не PDF: {name}', { name: path.basename(abs) }));
      const data = new Uint8Array(await fsp.readFile(abs));
      const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
      const task = pdfjs.getDocument({ data, isEvalSupported: false, useSystemFonts: true, verbosity: 0 });
      try {
        const doc = await task.promise;
        const total = doc.numPages;
        const list = parsePages(input.pages, total);
        const rel = path.relative(ctx.workdir, abs) || path.basename(abs);
        const parts = [tr('PDF {file}: {total} стр. Показаны страницы {pages}.', { file: rel, total, pages: pagesLabel(list) })];
        for (const n of list) {
          if (ctx.signal?.aborted) throw new Error(tr('прервано'));
          const content = await (await doc.getPage(n)).getTextContent();
          let text = '';
          for (const it of content.items) text += (it.str || '') + (it.hasEOL ? '\n' : ' ');
          text = text.replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim();
          parts.push(`${tr('--- страница {n} ---', { n })}\n${text || tr('(текста нет — скан или рисунок; посмотри страницу: view_image с этим же path и page: {n})', { n })}`);
        }
        const last = list[list.length - 1];
        if (last < total) {
          const next = `${last + 1}-${Math.min(total, last + PDF_DEFAULT_PAGES)}`;
          parts.push(tr('[Дальше есть ещё страницы. Продолжить: read_pdf с pages "{next}"]', { next }));
        }
        return truncate(parts.join('\n\n'));
      } finally {
        await task.destroy().catch(() => {});
      }
    },
  },

  {
    name: 'view_image',
    description:
      'Посмотреть картинку (png, jpg, jpeg, gif, webp) или страницу PDF (номер в page, по одной за вызов) из рабочей папки. ' +
      'Для схем, сканов, фото, скриншотов; не превращай их в base64 сам. ' +
      'Мелкое (подпись, размер, текст скана) смотри крупнее: region [x, y, ширина, высота] в пикселях. ' +
      'region у картинок — только в окне агента, у PDF — везде.',
    input_schema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Путь относительно рабочей папки' },
        page: { type: 'integer', description: 'Номер страницы PDF, по умолчанию 1' },
        region: {
          type: 'array',
          items: { type: 'number' },
          minItems: 4,
          maxItems: 4,
          description: '[x, y, ширина, высота] от левого верхнего угла',
        },
      },
      required: ['path'],
    },
    async run(input, ctx) {
      const abs = resolvePath(input, ctx);
      const ext = path.extname(abs).toLowerCase();
      if (ext === '.pdf') return await viewPdfPage(abs, input, ctx);
      const mediaType = IMAGE_TYPES[ext];
      if (!mediaType) throw new Error(tr('Не картинка или формат не поддержан: {ext}. Можно: {allowed}', { ext: ext || tr('без расширения'), allowed: [...Object.keys(IMAGE_TYPES), '.pdf'].join(', ') }));
      const stat = await fsp.stat(abs);
      if (!stat.isFile()) throw new Error(tr('Это не файл: {name}', { name: abs }));
      if (stat.size > IMAGE_MAX_READ) throw new Error(tr('Картинка слишком большая: {mb} МБ (предел {max} МБ)', { mb: Math.round(stat.size / 1048576), max: IMAGE_MAX_READ / 1048576 }));

      let region = null;
      if (input.region !== undefined) {
        region = parseRegion(input.region);
        // nativeImage есть только в Electron: в CLI честно говорим, а не режем наугад.
        if (!ctx.cropImage) {
          throw new Error(tr('Обрезка (region) доступна только в окне агента: в CLI нет графической библиотеки. Открой окно или посмотри картинку целиком.'));
        }
      }

      let data = await fsp.readFile(abs);
      let type = mediaType;
      let note = '';
      if (region) {
        // cropImage (main.js) считает план через cropPlan: за краем — бросает ошибку с размером.
        const cropped = await ctx.cropImage(data, region);
        if (!cropped) throw new Error(tr('Не удалось обрезать: файл не читается как картинка.'));
        data = cropped.data;
        type = cropped.mediaType || 'image/png';
        const r = cropped.rect || region;
        note =
          tr(', фрагмент x={x}, y={y}, {w}×{h} из картинки {iw}×{ih}', { x: r.x, y: r.y, w: r.width, h: r.height, iw: cropped.imageWidth, ih: cropped.imageHeight }) +
          (cropped.clamped ? tr(' (region выходил за край — обрезан по краю)') : '') +
          (cropped.scale > 1 ? tr(', увеличен до {w}×{h}', { w: cropped.width, h: cropped.height }) : '');
      }
      // Размер нужен модели, чтобы назвать region: он считается в пикселях самого файла.
      const original = region ? null : imageSize(data);
      if (original) note += `, ${original.width}×${original.height} px`;
      // Большие картинки уменьшаются: в окне — nativeImage, в CLI — canvas.
      const resized = await (ctx.resizeImage || shrinkImage)(data, { maxSide: IMAGE_MAX_SIDE, maxBytes: IMAGE_SHRINK_BYTES });
      if (resized) {
        data = resized.data;
        type = resized.mediaType;
        note += tr(', уменьшена до {w}×{h}', { w: resized.width, h: resized.height });
      }
      if (data.length > IMAGE_MAX_SEND) {
        throw new Error(
          tr('Картинка {mb} МБ — больше {max} МБ, модели её не отправить. Уменьшите её или откройте агента в окне (там картинки уменьшаются сами).', { mb: Math.round(data.length / 1048576), max: IMAGE_MAX_SEND / 1048576 }),
        );
      }
      const rel = path.relative(ctx.workdir, abs) || path.basename(abs);
      const size = resized || imageSize(data);
      return {
        // Модели нужно однозначно: изображение — это файл, который она открыла сама,
        // а не вставка пользователя; пользователь видит то же превью в окне.
        text: tr(
          'Файл {file} открыт ({kb} КБ{note}). Его изображение передано тебе вместе с этим результатом — ты его видишь. Пользователь видит ту же картинку в карточке инструмента. Мелкий текст читай осторожно: если не уверен в цифрах или буквах, так и скажи, не додумывай.',
          { file: rel, kb: Math.round(data.length / 1024), note },
        ),
        image: { media_type: type, data: data.toString('base64'), path: rel, bytes: data.length, ...(size ? { width: size.width, height: size.height } : {}) },
      };
    },
  },
  // Память и скиллы: живут в папке настроек, а не в рабочей.
  memoryTool,
  ...skillTools,
  todoTool, // дела пользователя: общие для всех агентов
];

// Инструменты режима «Защитник»: их схемы уходят модели, только пока он включён.
const defenderTools = [scanTool, knownTool, fileTool, networkTool, reverseTool];

const byName = new Map([...tools, ...defenderTools, ...webTools].map((t) => [t.name, t]));

function toolSchemas(extra = []) {
  return [...tools, ...extra].map((t) => ({
    name: t.name,
    description: t.description,
    input_schema: t.input_schema,
  }));
}

async function runTool(name, input, ctx, extra = []) {
  const tool = byName.get(name) || extra.find((t) => t.name === name);
  if (!tool) throw new Error(tr('Неизвестный инструмент: {name}', { name }));
  return await tool.run(input, ctx);
}

module.exports = { tools, defenderTools, webTools, toolSchemas, runTool, killRunning, trackChild, killTree, resolvePath, isWithin, realPath, toGlobRegex, outsidePath, overwriteTarget, truncate, parsePages, parseRegion, cropPlan, MAX_OUTPUT, IMAGE_MAX_SEND, IMAGE_MAX_SIDE, PDF_MAX_PAGES, CROP_UPSCALE_TARGET, CROP_UPSCALE_MAX };
