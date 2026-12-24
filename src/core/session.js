'use strict';
const { tr } = require('../i18n/i18n');

/**
 * Сессии: append-only журнал в ~/.d3m3nk0/sessions/<id>.jsonl.
 *
 * Формат строки: {"ts": 1234, "entry": {...}}
 * Внутри entry — канонические сообщения агента, чтобы историю можно было
 * восстановить и продолжить разговор.
 *
 * Имя сессии — записи kind: 'meta' (сообщениями НЕ считаются: load() берёт
 * только kind: 'message', старый код meta просто пропускает):
 *  - авто-имя { kind: 'meta', meta: { name } } — ОДИН раз, по первому сообщению
 *    пользователя (session-name.js, без модели); действует первая такая запись;
 *  - ручное { kind: 'meta', meta: { name, source: 'manual' } } — Session.rename();
 *    действует ПОСЛЕДНЯЯ ручная запись, и она всегда важнее авто-имени.
 * Авто-имя после любой записи meta больше не пишется — ручное не затирается.
 *
 * Рабочая папка сессии — { kind: 'meta', meta: { workdir } }, пишется при первом
 * сообщении пользователя (папка, в которой начат разговор); действует последняя.
 * По ней окно группирует чаты под папками-проектами. Старые журналы без неё
 * получают папку, в которой их продолжили. Там же agent — id добавленного
 * агента (agents.js); у чатов главного его нет.
 *
 * Резюме кота-суммаризатора — { kind: 'summary', summary: { sections, covered, at, edited } }:
 * covered — сколько первых сообщений журнала оно заменяет в АКТИВНОЙ истории.
 * Действует последнее. Сами сообщения из журнала не удаляются никогда.
 * Итог хода — { kind: 'turn', outcome }: done | stopped | error | guard | length (ответ
 * обрезан по длине) | ask (окно закрыли, пока агент ждал решения). Пишется в конце каждого
 * хода; нет его после последнего сообщения — ход оборвался. Читает brief.js.
 * Фоновый запрос — { kind: 'background', background: { task, model, route, free, usage, ok } }:
 * его расход считается отдельно от ответов чата (backgroundUsage).
 */

const fs = require('node:fs');
const path = require('node:path');
const { SESSIONS_DIR, ensureHome } = require('./config');
const { sessionName } = require('./session-name');
const { removeHistory } = require('./edit-history');

/** Сообщение пользователя с текстом (а не результаты инструментов). */
function isUserText(entry) {
  return entry?.kind === 'message' && entry.message?.role === 'user' && (entry.message.blocks || []).some((b) => b.type === 'text');
}

function textOf(message) {
  return (message.blocks || [])
    .filter((b) => b.type === 'text')
    .map((b) => b.text)
    .join(' ');
}

const MANUAL_NAME_MAX = 80;

/**
 * Действующее имя по записям meta в порядке журнала: последняя ручная, иначе
 * первое авто-имя, иначе null.
 */
function pickName(metas) {
  let auto = null;
  let manual = null;
  for (const m of metas) {
    if (typeof m?.name !== 'string' || !m.name) continue;
    if (m.source === 'manual') manual = m.name;
    else if (auto == null) auto = m.name;
  }
  return manual ?? auto;
}

/** Ручное имя как ввёл пользователь: без переносов и управляющих символов, до 80 знаков. */
function cleanManualName(raw) {
  const name = String(raw ?? '')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MANUAL_NAME_MAX)
    .trim();
  if (!name) throw new Error(tr('Имя сессии не может быть пустым'));
  return name;
}

/** Из журнала: действующее имя (pickName) и текст первого сообщения пользователя. */
function scanJournal(file) {
  const out = { name: null, firstText: null, workdir: null, agent: null };
  let raw = '';
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    return out;
  }
  const metas = [];
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    let entry;
    try {
      entry = JSON.parse(line).entry;
    } catch {
      continue; // битая строка не должна ломать чтение
    }
    if (entry?.kind === 'meta') {
      metas.push(entry.meta);
      if (typeof entry.meta?.workdir === 'string' && entry.meta.workdir) out.workdir = entry.meta.workdir;
      if (typeof entry.meta?.agent === 'string' && entry.meta.agent) out.agent = entry.meta.agent;
    }
    else if (out.firstText == null && isUserText(entry)) out.firstText = textOf(entry.message);
  }
  out.name = pickName(metas);
  return out;
}

// Закреплённые сессии: массив id в sessions/pinned.json (не .jsonl — в список не попадает).
const PINNED_FILE = path.join(SESSIONS_DIR, 'pinned.json');
// id сессии идёт в путь файла: только буквы, цифры, «-» и «_», чтобы не выйти из папки.
const ID_RE = /^[A-Za-z0-9_-]+$/;

function checkId(id) {
  if (typeof id !== 'string' || !ID_RE.test(id)) throw new Error(tr('Недопустимый id сессии: {id}', { id }));
  return id;
}

function readPinned() {
  try {
    const arr = JSON.parse(fs.readFileSync(PINNED_FILE, 'utf8'));
    return new Set(Array.isArray(arr) ? arr.filter((x) => typeof x === 'string') : []);
  } catch {
    return new Set();
  }
}

function writePinned(set) {
  ensureHome();
  fs.writeFileSync(PINNED_FILE, JSON.stringify([...set], null, 2), 'utf8');
}

function newId() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}-${Math.random().toString(36).slice(2, 6)}`;
}

/**
 * Расход фоновых запросов (суммаризация) по записям журнала, отдельно
 * бесплатный и платный маршрут. В счётчик ответов чата не входит.
 */
function backgroundUsage(entries) {
  const total = { free: { input: 0, output: 0, requests: 0 }, paid: { input: 0, output: 0, requests: 0 } };
  for (const e of entries) {
    const b = e.entry?.kind === 'background' ? e.entry.background : null;
    if (!b) continue;
    const slot = b.free ? total.free : total.paid;
    slot.requests += 1;
    slot.input += Number(b.usage?.input) || 0;
    slot.output += Number(b.usage?.output) || 0;
  }
  return total;
}

/**
 * Дописать запись. Последняя строка журнала может быть оборвана (выключился компьютер,
 * кончилось место): без переноса новая запись приклеилась бы к ней и тоже пропала.
 */
function appendEntry(file, entry) {
  const fd = fs.openSync(file, 'a+');
  try {
    const { size } = fs.fstatSync(fd);
    const last = Buffer.alloc(1);
    const torn = size > 0 && fs.readSync(fd, last, 0, 1, size - 1) === 1 && last[0] !== 0x0a;
    fs.writeFileSync(fd, `${torn ? '\n' : ''}${JSON.stringify({ ts: Date.now(), entry })}\n`, 'utf8');
  } finally {
    fs.closeSync(fd);
  }
}

class Session {
  /** @param {string} [id] @param {{ workdir?: string, agent?: string }} [opts] папка, где идёт разговор, и добавленный агент */
  constructor(id, { workdir, agent } = {}) {
    ensureHome();
    // id приходит из окна (session:load): проверяем, чтобы «../…» не вывел журнал из папки сессий.
    this.id = id ? checkId(id) : newId();
    this.file = path.join(SESSIONS_DIR, `${this.id}.jsonl`);
    this.meta = { name: null };
    this.named = false; // имя уже определено (или его не из чего сделать) — больше не трогаем
    this.workdir = workdir || null;
    this.agent = agent || null;
    this.workdirSaved = false;
  }

  append(entry) {
    appendEntry(this.file, entry);
    if (!this.named && isUserText(entry)) this.ensureName();
    if (!this.workdirSaved && isUserText(entry)) this.ensureWorkdir();
  }

  /** Записать папку и агента сессии, если в журнале их ещё нет (одна запись на журнал). */
  ensureWorkdir() {
    this.workdirSaved = true;
    if (!this.workdir && !this.agent) return;
    const saved = scanJournal(this.file);
    const meta = { ...(this.workdir && !saved.workdir && { workdir: this.workdir }), ...(this.agent && !saved.agent && { agent: this.agent }) };
    if (!Object.keys(meta).length) return;
    appendEntry(this.file, { kind: 'meta', meta });
  }

  /**
   * Имя по ПЕРВОМУ сообщению пользователя. Сессия могла быть открыта заново
   * (new Session(id) для старого журнала) — поэтому смотрим журнал, а не
   * только текущее сообщение: если имя уже есть, оно не меняется; если журнал
   * старый и без имени, имя берётся из самого первого сообщения в нём.
   */
  ensureName() {
    this.named = true;
    const { name, firstText } = scanJournal(this.file);
    if (name != null) {
      this.meta = { name };
      return;
    }
    const fresh = sessionName(firstText);
    if (!fresh) return; // одни символы — имени нет, в списке будет начало сообщения
    this.meta = { name: fresh };
    appendEntry(this.file, { kind: 'meta', meta: this.meta });
  }

  static exists(id) {
    return fs.existsSync(Session.fileOf(id));
  }

  static load(id) {
    const file = Session.fileOf(id);
    const entries = [];
    if (!fs.existsSync(file)) return { id, messages: [], entries };
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try {
        const rec = JSON.parse(line);
        entries.push(rec);
      } catch {
        // битая строка не должна ломать загрузку всей сессии
      }
    }
    const messages = entries.filter((e) => e.entry && e.entry.kind === 'message').map((e) => e.entry.message);
    const metas = entries.filter((e) => e.entry?.kind === 'meta').map((e) => e.entry.meta);
    const workdir = metas.filter((m) => typeof m?.workdir === 'string' && m.workdir).pop()?.workdir || null;
    const agent = metas.filter((m) => typeof m?.agent === 'string' && m.agent).pop()?.agent || null;
    // Резюме кота-суммаризатора: действует последнее; сообщения журнала не трогаются.
    const summaries = entries.filter((e) => e.entry?.kind === 'summary' && e.entry.summary).map((e) => e.entry.summary);
    return { id, messages, entries, meta: { name: pickName(metas), workdir, agent }, summary: summaries.pop() || null, backgroundUsage: backgroundUsage(entries) };
  }

  /**
   * Переименовать сессию вручную: запись { kind: 'meta', meta: { name, source: 'manual' } }.
   * Перезаписывает авто-имя и прошлое ручное; авто-имя после этого не пишется.
   * Старая сессия без meta получает запись в журнале именно здесь.
   * @returns {string} сохранённое имя
   */
  static rename(id, rawName) {
    const file = Session.fileOf(id);
    if (!fs.existsSync(file)) throw new Error(tr('Сессия не найдена: {id}', { id }));
    const name = cleanManualName(rawName);
    appendEntry(file, { kind: 'meta', meta: { name, source: 'manual' } });
    return name;
  }

  /** Путь к журналу сессии; id проверяется, чтобы не выйти из папки сессий. */
  static fileOf(id) {
    return path.join(SESSIONS_DIR, `${checkId(id)}.jsonl`);
  }

  /** Закрепить или открепить сессию. Закреплённые идут первыми в list(). */
  static setPinned(id, pinned) {
    checkId(id);
    const set = readPinned();
    if (pinned) set.add(id);
    else set.delete(id);
    writePinned(set);
  }

  /**
   * Удалить сессию. trash(file) — функция «в Корзину» (в окне это
   * shell.trashItem); без неё файл удаляется насовсем.
   */
  static async remove(id, { trash } = {}) {
    const file = Session.fileOf(id);
    if (fs.existsSync(file)) {
      if (trash) await trash(file);
      else fs.unlinkSync(file);
    }
    removeHistory(id); // копии для отката правок без чата не нужны
    const set = readPinned();
    if (set.delete(id)) writePinned(set);
  }

  /** Имя, начало первого сообщения, папка и агент чата. */
  static info(id) {
    const { name, firstText, workdir, agent } = scanJournal(Session.fileOf(id));
    // Старые журналы без записи meta: имя считается на лету, в журнал не пишется.
    return { name: name ?? sessionName(firstText), title: (firstText || '').slice(0, 60), workdir, agent };
  }

  static list() {
    ensureHome();
    const pinned = readPinned();
    return fs
      .readdirSync(SESSIONS_DIR)
      .filter((f) => f.endsWith('.jsonl'))
      .map((f) => {
        const id = f.replace(/\.jsonl$/, '');
        return { id, mtime: fs.statSync(path.join(SESSIONS_DIR, f)).mtimeMs, ...Session.info(id), pinned: pinned.has(id) };
      })
      .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.mtime - a.mtime);
  }
}

module.exports = { Session, MANUAL_NAME_MAX, backgroundUsage };
