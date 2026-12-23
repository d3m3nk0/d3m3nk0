'use strict';

/**
 * Откат правок: перед write_file и edit_file прежняя версия файла копируется в
 * ~/.d3m3nk0/undo/<id сессии>/, и человек может вернуть её кнопкой или /undo.
 *
 * В папке сессии:
 *  - <sha256> — содержимое файла как есть, байт в байт; одинаковое хранится один раз;
 *  - index.jsonl — записи { id, turn, file, before, after, at }: before и after —
 *    sha256 до и после, null — файла не было. turn — ход пользователя.
 * Возврат — такая же запись, но без turn и с revert: true. Перед ним сохраняется
 * нынешняя версия, поэтому и сам возврат можно отменить: ничего не теряется.
 *
 * Не видно изменений, сделанных командами (run_command) и плагинами: их файлы
 * заранее неизвестны. Копии живут KEEP_DAYS дней и удаляются вместе с чатом.
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { UNDO_DIR } = require('./config');
const { realPath } = require('./tools');
const { tr } = require('../i18n/i18n');

const MAX_FILE = 20 * 1024 * 1024; // больше — копию не делаем, агент скажет об этом
const KEEP_DAYS = 30;
const MAX_TOTAL = 500 * 1024 * 1024; // на все чаты; сверх — удаляются самые старые
const ID_RE = /^[A-Za-z0-9_-]+$/;
const HASH_RE = /^[0-9a-f]{64}$/;

const hashOf = (data) => crypto.createHash('sha256').update(data).digest('hex');
const samePath = (a, b) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);
const newId = () => crypto.randomBytes(6).toString('hex');

/** Содержимое файла или null, если его нет. Папка и слишком большой файл — ошибка. */
function readVersion(file) {
  let st;
  try {
    st = fs.statSync(file);
  } catch (e) {
    if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return null;
    throw e;
  }
  if (!st.isFile()) throw new Error(tr('это не файл'));
  if (st.size > MAX_FILE) throw new Error(tr('файл больше {mb} МБ', { mb: MAX_FILE / 1024 / 1024 }));
  return fs.readFileSync(file);
}

/** Какой файл изменит вызов: ссылки раскрыты, «файл::$DATA» в Windows — сам файл. */
function targetOf(raw, workdir) {
  let abs = path.resolve(workdir, String(raw ?? ''));
  if (process.platform === 'win32') abs = path.join(path.dirname(abs), path.basename(abs).replace(/(.):.*$/, '$1'));
  return realPath(abs);
}

class EditHistory {
  constructor(sessionId, { dir = UNDO_DIR } = {}) {
    if (!ID_RE.test(String(sessionId))) throw new Error(tr('Недопустимый id сессии: {id}', { id: sessionId }));
    this.dir = path.join(dir, sessionId);
    this.index = path.join(this.dir, 'index.jsonl');
  }

  entries() {
    let raw = '';
    try {
      raw = fs.readFileSync(this.index, 'utf8');
    } catch {
      return [];
    }
    return raw.split('\n').flatMap((line) => {
      try {
        const e = JSON.parse(line);
        return e && typeof e === 'object' ? [e] : [];
      } catch {
        return []; // пустая или оборванная строка
      }
    });
  }

  edits() {
    return this.entries().filter((e) => e.id && typeof e.file === 'string');
  }

  append(entry) {
    fs.mkdirSync(this.dir, { recursive: true });
    fs.appendFileSync(this.index, `${JSON.stringify(entry)}\n`, 'utf8');
    return entry;
  }

  /** Сохранить содержимое, вернуть его sha256. Файл появляется целиком или никак. */
  save(data) {
    if (data === null) return null;
    const hash = hashOf(data);
    const blob = path.join(this.dir, hash);
    if (fs.existsSync(blob)) return hash;
    fs.mkdirSync(this.dir, { recursive: true });
    const draft = `${blob}.${process.pid}.tmp`;
    fs.writeFileSync(draft, data);
    fs.renameSync(draft, blob);
    return hash;
  }

  /** Сохранённая версия; испорченная копия — ошибка, а не чужой текст в файле. */
  load(hash) {
    if (hash === null) return null;
    let data = null;
    try {
      if (HASH_RE.test(hash)) data = fs.readFileSync(path.join(this.dir, hash));
    } catch {
      // копии уже нет — скажем ниже
    }
    if (!data || hashOf(data) !== hash) throw new Error(tr('сохранённая копия не найдена или повреждена'));
    return data;
  }

  /** До правки: копия нынешней версии (null — это папка). Бросает ошибку, если скопировать не вышло. */
  before(file) {
    if (fs.statSync(file, { throwIfNoEntry: false })?.isDirectory()) return null; // запись и сама не выйдет
    return { file, before: this.save(readVersion(file)) };
  }

  /** После правки: запись { id, turn, … } или null, если файл не изменился. */
  after(point, turn) {
    const now = readVersion(point.file);
    const after = now === null ? null : hashOf(now);
    if (after === point.before) return null;
    return this.append({ id: newId(), turn, file: point.file, before: point.before, after, at: Date.now() });
  }

  /**
   * Что вернёт запрос { turn } или { ids }: у каждого файла — версия до первой из
   * этих правок. same — файл уже такой; changed — после них его меняли ещё раз.
   */
  plan({ turn, ids } = {}) {
    const wanted = new Set(Array.isArray(ids) ? ids : []);
    const files = new Map();
    for (const e of this.edits()) {
      if (!(turn ? e.turn === turn : wanted.has(e.id))) continue;
      const first = files.get(e.file);
      if (first) {
        if (e.before !== first.after) first.between = true; // между правками файл менял кто-то ещё
        first.after = e.after;
      } else files.set(e.file, { file: e.file, before: e.before, after: e.after, between: false });
    }
    return [...files.values()].map(({ between, ...f }) => {
      let now;
      try {
        const data = readVersion(f.file);
        now = data === null ? null : hashOf(data);
      } catch {
        now = undefined; // не прочитать — причину назовёт revert()
      }
      return { ...f, same: now === f.before, changed: now !== f.before && (between || now !== f.after) };
    });
  }

  /**
   * Вернуть файлы. Один не вышел (занят другой программой) — остальные возвращаются.
   * → { done: [{ id, file, removed }], failed: [{ file, error }], same: число }
   */
  revert(selector) {
    const out = { done: [], failed: [], same: 0 };
    for (const f of this.plan(selector)) {
      if (f.same) {
        out.same++;
        continue;
      }
      try {
        // Папку с тех пор могли заменить ссылкой: запись ушла бы в чужое место.
        if (!samePath(realPath(f.file), f.file)) throw new Error(tr('путь теперь ведёт в другое место'));
        const data = this.load(f.before);
        const now = this.save(readVersion(f.file));
        if (data === null) fs.unlinkSync(f.file);
        else {
          fs.mkdirSync(path.dirname(f.file), { recursive: true });
          fs.writeFileSync(f.file, data);
        }
        const e = this.append({ id: newId(), revert: true, file: f.file, before: now, after: f.before, at: Date.now() });
        out.done.push({ id: e.id, file: f.file, removed: data === null });
      } catch (e) {
        out.failed.push({ file: f.file, error: e.message });
      }
    }
    return out;
  }

  /** Последний ход, в котором ещё есть что вернуть (для /undo), или null. */
  lastTurn() {
    const turns = [...new Set(this.edits().map((e) => e.turn).filter(Boolean))].reverse();
    return turns.find((turn) => this.plan({ turn }).some((f) => !f.same)) || null;
  }

  /** Возвраты, о которых модель ещё не знает: [{ file, removed }], по одному на файл. */
  untold() {
    const files = new Map();
    for (const e of this.entries()) {
      if (e.told) files.clear();
      else if (e.revert) files.set(e.file, { file: e.file, removed: e.after === null });
    }
    return [...files.values()];
  }

  markTold() {
    this.append({ told: true, at: Date.now() });
  }
}

/** Удалить копии чата. */
function removeHistory(sessionId, { dir = UNDO_DIR } = {}) {
  if (ID_RE.test(String(sessionId))) fs.rmSync(path.join(dir, sessionId), { recursive: true, force: true });
}

/** Уборка при запуске: копии старше KEEP_DAYS и самые старые сверх MAX_TOTAL. */
function pruneHistory({ dir = UNDO_DIR, now = Date.now(), maxTotal = MAX_TOTAL } = {}) {
  let names = [];
  try {
    names = fs.readdirSync(dir).filter((n) => ID_RE.test(n));
  } catch {
    return; // копий ещё не было
  }
  const chats = names.flatMap((name) => {
    try {
      const stats = fs.readdirSync(path.join(dir, name)).map((f) => fs.statSync(path.join(dir, name, f)));
      return [{ name, at: Math.max(0, ...stats.map((s) => s.mtimeMs)), size: stats.reduce((n, s) => n + s.size, 0) }];
    } catch {
      return [];
    }
  }).sort((a, b) => b.at - a.at);
  let total = 0;
  for (const c of chats) {
    total += c.size;
    if (now - c.at <= KEEP_DAYS * 86400000 && total <= maxTotal) continue;
    try {
      removeHistory(c.name, { dir });
    } catch {
      // файл занят — уберём в следующий раз
    }
  }
}

module.exports = { EditHistory, targetOf, removeHistory, pruneHistory, newId, MAX_FILE, KEEP_DAYS };
