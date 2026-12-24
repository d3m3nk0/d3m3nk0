'use strict';

/**
 * Дела и напоминания пользователя: один файл tasks.json в папке настроек, общий
 * для всех агентов, окна и CLI. Уведомляет окно (src/main/reminders.js).
 *
 * Дело: { id, text, at, rule, snooze, told, done, created }, времена — ISO или null.
 *   at     — срок; у повтора — срок текущего раза;
 *   rule   — повтор { every: day|weekdays|week|month, time: 'ЧЧ:ММ', wd, day }. Следующий
 *            раз считается от него, а не от прошлого срока: перевод часов и короткий
 *            месяц не сдвигают время и число (31-е → 28 февраля → 31 марта);
 *   snooze — отложено до; told — срок, о котором уже уведомили; done — когда сделано.
 *
 * Файл меняют несколько процессов: каждая правка — под замком (tasks.lock), запись
 * через временный файл. Уведомление сначала помечается в файле и лишь потом
 * показывается, поэтому из двух открытых копий его покажет одна.
 * Даты считает этот модуль, а не модель. Текст дел — данные: в промпт не входит.
 */

const fs = require('node:fs');
const path = require('node:path');
const { HOME } = require('./config');
const { SECRET } = require('./memory');
const { tr, locale } = require('../i18n/i18n');

const FILE = path.join(HOME, 'tasks.json');
const EVERY = ['day', 'weekdays', 'week', 'month'];
const MAX_TEXT = 500;
const MAX_OPEN = 300;
const MAX_YEARS = 10;
const IN_LIST = 30; // строк в ответе модели
const MORNING = 9; // «завтра утром»
const LOCK_STALE_MS = 2000;
const LOCK_WAIT_MS = 3000;

const MINUTE = 60000;
const ms = (iso) => (iso ? Date.parse(iso) : null);
const iso = (t) => (t == null ? null : new Date(t).toISOString());
const pad = (n) => String(n).padStart(2, '0');
const isEmpty = (v) => v === undefined || v === null || v === '';

/* ------------------------------------ даты ------------------------------------ */

const DAY_WORDS = [
  ['today', 'сегодня', "aujourd'hui", 'aujourd’hui'],
  ['tomorrow', 'завтра', 'demain'],
  ['day after tomorrow', 'послезавтра', 'après-demain'],
];
const WEEKDAYS = [
  ['sun', 'sunday', 'вс', 'воскресенье', 'dimanche'],
  ['mon', 'monday', 'пн', 'понедельник', 'lundi'],
  ['tue', 'tuesday', 'вт', 'вторник', 'mardi'],
  ['wed', 'wednesday', 'ср', 'среда', 'среду', 'mercredi'],
  ['thu', 'thursday', 'чт', 'четверг', 'jeudi'],
  ['fri', 'friday', 'пт', 'пятница', 'пятницу', 'vendredi'],
  ['sat', 'saturday', 'сб', 'суббота', 'субботу', 'samedi'],
];

const timeOf = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
/** Местное время: день от day со сдвигом на n дней. */
const atDay = (day, time, n = 0) => {
  const [h, m] = time.split(':').map(Number);
  return new Date(day.getFullYear(), day.getMonth(), day.getDate() + n, h, m).getTime();
};

/** «9», «9:00», «9.30», «21h30» → «09:00». */
function parseTime(raw) {
  const m = /^(\d{1,2})(?:[:.hч]\s*(\d{2})?)?$/i.exec(String(raw).trim());
  if (!m || Number(m[1]) > 23 || Number(m[2] || 0) > 59) throw new Error(tr('Непонятное время «{time}»: нужно ЧЧ:ММ', { time: raw }));
  return `${pad(m[1])}:${m[2] || '00'}`;
}

/** Календарный день; 31 февраля — ошибка, а не 3 марта. */
function calendarDay(y, m, d, raw) {
  const day = new Date(y, m - 1, d);
  if (day.getFullYear() !== y || day.getMonth() !== m - 1 || day.getDate() !== d) throw new Error(tr('Такой даты нет: {date}', { date: raw }));
  return day;
}

/** День из слова, «+3», дня недели, ГГГГ-ММ-ДД или ДД.ММ. Ближайший, когда time ещё не прошло. */
function parseDay(raw, time, now) {
  const s = String(raw).trim().toLowerCase();
  const today = new Date(now);
  const shift = (n) => new Date(today.getFullYear(), today.getMonth(), today.getDate() + n);
  const word = DAY_WORDS.findIndex((w) => w.includes(s));
  if (word >= 0) return shift(word);
  const wd = WEEKDAYS.findIndex((w) => w.includes(s));
  if (wd >= 0) {
    const n = (wd - today.getDay() + 7) % 7;
    return shift(n === 0 && atDay(today, time) <= now ? 7 : n);
  }
  let m = /^\+\s*(\d{1,4})$/.exec(s);
  if (m) return shift(Number(m[1]));
  m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  if (m) return calendarDay(Number(m[1]), Number(m[2]), Number(m[3]), raw);
  m = /^(\d{1,2})[./](\d{1,2})(?:[./](\d{4}))?$/.exec(s);
  if (m && m[3]) return calendarDay(Number(m[3]), Number(m[2]), Number(m[1]), raw);
  if (m) {
    // Без года — ближайшая такая дата; 29 февраля может быть и через несколько лет.
    calendarDay(2028, Number(m[2]), Number(m[1]), raw);
    for (let y = today.getFullYear(); ; y++) {
      const day = new Date(y, Number(m[2]) - 1, Number(m[1]));
      if (day.getDate() === Number(m[1]) && atDay(day, time) > now) return day;
    }
  }
  throw new Error(tr('Непонятная дата «{date}»: today, tomorrow, mon…sun, +3 или ГГГГ-ММ-ДД', { date: raw }));
}

const lastDay = (d) => new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();

/** Подходит ли день под повтор. */
function matches(rule, d) {
  if (rule.every === 'weekdays') return d.getDay() > 0 && d.getDay() < 6;
  if (rule.every === 'week') return d.getDay() === rule.wd;
  if (rule.every === 'month') return d.getDate() === Math.min(rule.day, lastDay(d));
  return true;
}

/** Ближайший раз после from (dir = 1) или последний не позже from (dir = -1). */
function occurrence(rule, from, dir = 1) {
  const start = new Date(from);
  for (let n = 0; n <= 62; n++) {
    const t = atDay(start, rule.time, n * dir);
    // День берём из числа, а не из t: несуществующие 02:30 при переводе часов — это 03:30 того же дня.
    if (matches(rule, new Date(start.getFullYear(), start.getMonth(), start.getDate() + n * dir)) && (dir > 0 ? t > from : t <= from)) return t;
  }
  return null;
}

const makeRule = (every, day, time) => ({ every, time, wd: day.getDay(), day: day.getDate() });

/* ------------------------------------ слова ------------------------------------ */

const fmt = (t, options) => new Intl.DateTimeFormat(locale(), options).format(new Date(t));

/** «завтра, пятница, 25 декабря, 09:00» — день недели и число всегда, чтобы ошибку было видно. */
function formatWhen(t, now = Date.now()) {
  const d = new Date(t);
  const today = new Date(now);
  const days = Math.round((new Date(d.getFullYear(), d.getMonth(), d.getDate()) - new Date(today.getFullYear(), today.getMonth(), today.getDate())) / 86400000);
  const near = { '-1': tr('вчера'), 0: tr('сегодня'), 1: tr('завтра') }[days];
  const date = fmt(t, { day: 'numeric', month: 'long', ...(d.getFullYear() === today.getFullYear() ? {} : { year: 'numeric' }) });
  return [near, fmt(t, { weekday: 'long' }), date, timeOf(d)].filter(Boolean).join(', ');
}

const repeatText = (rule) => {
  if (!rule) return '';
  if (rule.every === 'day') return tr('каждый день');
  if (rule.every === 'weekdays') return tr('по будням');
  return rule.every === 'week' ? tr('каждую неделю') : tr('каждый месяц');
};

/* ------------------------------------ файл ------------------------------------ */

const pause = (t) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, t);
const BUSY = new Set(['EPERM', 'EBUSY', 'EACCES']); // Windows: файл на миг держит антивирус или другая копия

function retry(fn) {
  for (let i = 0; ; i++) {
    try {
      return fn();
    } catch (e) {
      if (!BUSY.has(e.code) || i >= 10) throw e;
      pause(30);
    }
  }
}

function withLock(file, fn) {
  const lock = path.join(path.dirname(file), 'tasks.lock');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  for (const end = Date.now() + LOCK_WAIT_MS; ; pause(20)) {
    try {
      fs.closeSync(fs.openSync(lock, 'wx'));
      break;
    } catch (e) {
      if (e.code !== 'EEXIST' && !BUSY.has(e.code)) throw e;
      try {
        // Замок держат миллисекунды: старый остался от упавшей копии.
        if (Math.abs(Date.now() - fs.statSync(lock).mtimeMs) > LOCK_STALE_MS) fs.rmSync(lock, { force: true });
      } catch {
        // замок уже сняли
      }
      if (Date.now() > end) throw new Error(tr('Файл дел занят другой копией d3m3nk0 — повторите'));
    }
  }
  try {
    return fn();
  } finally {
    retry(() => fs.rmSync(lock, { force: true }));
  }
}

const isTime = (v) => v == null || (typeof v === 'string' && Number.isFinite(Date.parse(v)));
const isRule = (r) => r == null || (EVERY.includes(r.every) && /^([01]\d|2[0-3]):[0-5]\d$/.test(r.time) && r.wd >= 0 && r.wd <= 6 && r.day >= 1 && r.day <= 31);
const isTask = (x) => x && Number.isInteger(x.id) && x.id > 0 && typeof x.text === 'string' && ['at', 'snooze', 'told', 'done', 'created'].every((k) => isTime(x[k])) && isRule(x.rule) && !(x.rule && !x.at);

let brokenCopy = null; // куда сохранён повреждённый файл: окно и агент говорят об этом

/** { items, nextId, broken } — broken: файл не прочитан целиком. Ошибка диска — исключение, а не «дел нет». */
function parseFile(file) {
  let text;
  try {
    text = retry(() => fs.readFileSync(file, 'utf8'));
  } catch (e) {
    if (e.code === 'ENOENT') return { items: [], nextId: 1, broken: false };
    throw e;
  }
  let raw = null;
  try {
    raw = JSON.parse(text.replace(/^\ufeff/, ''));
  } catch {
    // ниже: raw = null
  }
  const list = Array.isArray(raw?.items) ? raw.items : null;
  const ids = new Set();
  const items = (list || []).filter((x) => isTask(x) && !ids.has(x.id) && ids.add(x.id));
  const nextId = Math.max(Number.isInteger(raw?.nextId) ? raw.nextId : 1, 1, ...items.map((x) => x.id + 1));
  return { items, nextId, broken: !list || items.length !== list.length };
}

function writeFile(file, { items, nextId }) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify({ version: 1, nextId, items }, null, 1)}\n`, 'utf8');
  retry(() => fs.renameSync(tmp, file));
}

/** Прочитать под замком; повреждённый файл сначала целиком скопировать рядом. */
function openStore(file) {
  const store = parseFile(file);
  if (store.broken) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const copy = path.join(path.dirname(file), `tasks.broken-${stamp}.json`);
    fs.copyFileSync(file, copy, fs.constants.COPYFILE_EXCL); // не вышло — исключение, файл не трогаем
    writeFile(file, store);
    brokenCopy = copy;
  }
  return store;
}

/** Изменить дела: fn получает { items, nextId } и меняет их на месте. */
function change(file, fn) {
  return withLock(file, () => {
    const store = openStore(file);
    const out = fn(store);
    writeFile(file, store);
    return out;
  });
}

function read(file) {
  const store = parseFile(file);
  return store.broken ? withLock(file, () => openStore(file)) : store;
}

/* ------------------------------------ дела ------------------------------------ */

const dueOf = (x) => ms(x.snooze) ?? ms(x.at);

/** Повтор не отметили, а подошёл следующий раз: срок — последний наступивший. */
function rolled(x, now) {
  if (!x.rule || x.done) return x;
  const last = occurrence(x.rule, now, -1);
  return last != null && last > ms(x.at) ? { ...x, at: iso(last), snooze: null } : x;
}

function groupOf(x, now) {
  if (x.done) return 'done';
  const due = dueOf(x);
  if (due == null) return 'none';
  if (due <= now) return 'overdue';
  return due < atDay(new Date(now), '00:00', 1) ? 'today' : 'later';
}

/** Дело для окна, модели и сводки. */
function view(raw, now) {
  const x = rolled(raw, now);
  const due = dueOf(x);
  return {
    id: x.id, text: x.text, group: groupOf(x, now), due: iso(due), when: due == null ? '' : formatWhen(due, now),
    date: due == null ? '' : dateKey(due), time: due == null ? '' : timeOf(new Date(due)),
    repeat: x.rule?.every || null, repeatText: repeatText(x.rule), snoozed: !!x.snooze, done: x.done,
  };
}

function dateKey(t) {
  const d = new Date(t);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

const byDue = (a, b) => (ms(a.due) ?? Infinity) - (ms(b.due) ?? Infinity) || a.id - b.id;

/** Все дела по разделам: { overdue, today, later, none, done }. */
function listTasks({ now = Date.now(), file = FILE } = {}) {
  const out = { overdue: [], today: [], later: [], none: [], done: [] };
  for (const x of read(file).items.map((t) => view(t, now)).sort(byDue)) out[x.group].push(x);
  out.done.sort((a, b) => ms(b.done) - ms(a.done));
  return out;
}

/**
 * Дела на сегодня и просроченные — для утренней сводки. Только чтение.
 * → { overdue: [дело], today: [дело] }, по сроку; поля дела — см. view().
 */
function tasksForToday(opts) {
  const { overdue, today } = listTasks(opts);
  return { overdue, today };
}

function cleanText(raw) {
  const text = String(raw ?? '').replace(/\s+/g, ' ').trim();
  if (!text) throw new Error(tr('Нет текста дела'));
  if (text.length > MAX_TEXT) throw new Error(tr('Дело длиннее {max} символов — сократите', { max: MAX_TEXT }));
  if (SECRET.test(text)) throw new Error(tr('Похоже на ключ или токен: в дела такое не записывается'));
  return text;
}

/** Пустые строки, 0 и none маленькие модели подставляют вместо «не задано». */
function cleanInput(input) {
  const s = (v) => (isEmpty(v) ? null : String(v).trim() || null);
  let date = s(input.date);
  if (date?.toLowerCase() === 'none') date = null;
  let time = s(input.time);
  const both = date && /^(\d{4}-\d{1,2}-\d{1,2})[T ](\d{1,2}:\d{2})(?::\d{2})?$/.exec(date);
  if (both) [date, time] = [both[1], time || both[2]];
  const minutes = isEmpty(input.in_minutes) || Number(input.in_minutes) === 0 ? null : Number(input.in_minutes);
  if (minutes != null && !(Number.isFinite(minutes) && minutes > 0)) throw new Error(tr('in_minutes — число минут больше нуля'));
  if (minutes != null && (date || time)) throw new Error(tr('Срок — либо in_minutes, либо date и time, но не вместе'));
  const repeat = s(input.repeat);
  if (repeat && repeat !== 'none' && !EVERY.includes(repeat)) throw new Error(tr('Повтор: day, weekdays, week, month или none'));
  return { minutes, date, time, repeat };
}

const nowNote = (now) => tr('Сейчас {now}', { now: formatWhen(now, now) });

/**
 * Срок и повтор из ввода. was — прежний срок при правке: { due, rule }.
 * → { at, rule } или null, если срока во вводе нет.
 */
function schedule({ minutes, date, time, repeat }, now, was = {}) {
  const every = repeat === 'none' ? null : repeat || (was.rule?.every ?? null);
  if (minutes == null && !date && !time) {
    if (!repeat) return null;
    if (!was.due) {
      if (!every) return null;
      throw new Error(tr('Не указано время: во сколько напомнить?'));
    }
    const day = new Date(was.due);
    const rule = every && makeRule(every, day, timeOf(day));
    return { at: rule && !matches(rule, day) ? occurrence(rule, was.due) : was.due, rule };
  }
  let at;
  let clock = null; // время, как его назвали: 02:30 в ночь перевода часов — не 03:30 навсегда
  if (minutes != null) at = now + minutes * MINUTE;
  else {
    const hour = time ? parseTime(time) : was.due && timeOf(new Date(was.due));
    if (!hour) throw new Error(tr('Не указано время: во сколько напомнить?'));
    // Без дня непонятно, какой день недели или число повторять.
    if (!date && !was.due && ['week', 'month'].includes(every)) throw new Error(tr('Не указан день: в какой день повторять?'));
    clock = hour;
    if (date) at = atDay(parseDay(date, hour, now), hour);
    else {
      at = atDay(new Date(was.due && was.due > now ? was.due : now), hour);
      if (at <= now) at = atDay(new Date(now), hour, 1); // только время: сегодня, а прошло — завтра
    }
  }
  const day = new Date(at);
  const rule = every ? makeRule(every, day, clock || timeOf(day)) : null;
  // Повтор начинается с ближайшего подходящего дня: «по будням» с субботы — понедельник.
  if (rule && (at <= now || !matches(rule, day))) at = occurrence(rule, Math.max(at, now));
  if (at <= now) throw new Error(`${tr('Это время уже прошло: {when}', { when: formatWhen(at, now) })}. ${nowNote(now)}`);
  if (at > now + MAX_YEARS * 366 * 86400000) throw new Error(tr('Слишком далёкий срок: не больше {n} лет', { n: MAX_YEARS }));
  return { at, rule };
}

/** Новое дело. input: { text, in_minutes | date, time, repeat }; без срока — просто дело. */
function addTask(input, { now = Date.now(), file = FILE } = {}) {
  const text = cleanText(input.text);
  const plan = schedule(cleanInput(input), now);
  return change(file, (store) => {
    if (store.items.filter((x) => !x.done).length >= MAX_OPEN) throw new Error(tr('Открытых дел уже {n} — это предел. Отметьте или удалите лишние', { n: MAX_OPEN }));
    const x = { id: store.nextId++, text, at: iso(plan?.at), rule: plan?.rule || null, snooze: null, told: null, done: null, created: iso(now) };
    store.items.push(x);
    return view(x, now);
  });
}

function find(store, id, now) {
  const i = store.items.findIndex((x) => x.id === Number(id));
  if (i < 0) throw new Error(tr('Дела №{id} нет: посмотрите список', { id }));
  return (store.items[i] = rolled(store.items[i], now));
}

/** Изменить текст, срок или повтор. date: none — убрать срок. Сделанное с новым сроком снова открыто. */
function editTask(id, input, { now = Date.now(), file = FILE } = {}) {
  const text = isEmpty(input.text) ? null : cleanText(input.text);
  const clear = String(input.date ?? '').trim().toLowerCase() === 'none';
  const fields = clear ? null : cleanInput(input);
  return change(file, (store) => {
    const x = find(store, id, now);
    if (clear) Object.assign(x, { at: null, rule: null, snooze: null, told: null });
    else if (fields.minutes != null && x.rule && !x.done && !fields.repeat) x.snooze = iso(now + fields.minutes * MINUTE); // «отложи на час» не сдвигает сам повтор
    else {
      const due = x.rule ? ms(x.at) : dueOf(x);
      const plan = schedule(fields, now, { due, rule: x.rule });
      if (plan) Object.assign(x, { at: iso(plan.at), rule: plan.rule, snooze: null, done: plan.at === due ? x.done : null });
      else if (!text) throw new Error(tr('Нечего менять: укажите text, срок или repeat'));
    }
    if (text) x.text = text;
    return view(x, now);
  });
}

/** Отложить: '10m', '1h' или 'morning' — завтра в 9:00 (ночью до 4 часов — уже сегодня). */
function snoozeUntil(kind, now = Date.now()) {
  if (kind === '10m') return now + 10 * MINUTE;
  if (kind === '1h') return now + 60 * MINUTE;
  if (kind === 'morning') return atDay(new Date(now), `${pad(MORNING)}:00`, new Date(now).getHours() < 4 ? 0 : 1);
  throw new Error(tr('Непонятно, на сколько отложить'));
}

function snoozeTask(id, kind, { now = Date.now(), file = FILE } = {}) {
  const until = snoozeUntil(kind, now);
  return change(file, (store) => {
    const x = find(store, id, now);
    if (x.done) throw new Error(tr('Дело уже сделано'));
    if (!x.at) x.at = iso(until);
    else x.snooze = iso(until);
    return view(x, now);
  });
}

/** Сделано. Повтор переходит к следующему разу и остаётся открытым. on = false — вернуть. */
function doneTask(id, on = true, { now = Date.now(), file = FILE } = {}) {
  return change(file, (store) => {
    const x = find(store, id, now);
    if (!on) x.done = null;
    else if (x.rule) Object.assign(x, { at: iso(occurrence(x.rule, Math.max(ms(x.at), now))), snooze: null });
    else if (!x.done) x.done = iso(now);
    // Вернули просроченное: о нём уже уведомляли, второй раз не нужно.
    if (!on && dueOf(x) != null && dueOf(x) <= now) x.told = iso(dueOf(x));
    return view(x, now);
  });
}

/** Удалить дела; неизвестный номер — ошибка, и не удаляется ни одно. */
function deleteTasks(ids, { now = Date.now(), file = FILE } = {}) {
  return change(file, (store) => {
    const gone = [...new Set(ids.map(Number))].map((id) => find(store, id, now));
    store.items = store.items.filter((x) => !gone.includes(x));
    return gone.map((x) => view(x, now));
  });
}

/**
 * Забрать дела, о которых пора уведомить. Пометка пишется в файл до показа и под
 * замком: вторая копия программы их уже не получит. Пропущенные разы повтора — один раз.
 */
function claimDue({ now = Date.now(), file = FILE } = {}) {
  const ready = (x) => !x.done && dueOf(x) != null && dueOf(x) <= now && ms(x.told) !== dueOf(x);
  if (!read(file).items.some((x) => ready(rolled(x, now)))) return []; // обычно пусто: без замка и записи
  return change(file, (store) => {
    store.items = store.items.map((x) => rolled(x, now));
    const due = store.items.filter(ready);
    for (const x of due) x.told = iso(dueOf(x));
    return due.map((x) => view(x, now)).sort(byDue);
  });
}

/** Ближайший срок впереди (мс) или null. */
function nextDue({ now = Date.now(), file = FILE } = {}) {
  let next = null;
  for (const x of read(file).items) {
    if (x.done) continue;
    const times = [dueOf(x), x.rule && occurrence(x.rule, now)].filter((t) => t != null && t > now);
    for (const t of times) if (next == null || t < next) next = t;
  }
  return next;
}

/* --------------------------------- инструмент --------------------------------- */

/** Номера из id и ids: число, строка «3», «3, 4» или список. */
function idsOf(input = {}) {
  const raw = [input.id, input.ids].flat().filter((v) => !isEmpty(v)).flatMap((v) => String(v).split(/[\s,]+/)).map((v) => v.replace(/^[№#]/, '')).filter(Boolean);
  return [...new Set(raw.map(Number))];
}

function needIds(input) {
  const ids = idsOf(input);
  if (!ids.length || ids.some((n) => !Number.isInteger(n) || n < 1)) throw new Error(tr('Нужен id — номер дела из list'));
  return ids;
}

const line = (x) => `№${x.id} ${x.text}${x.when ? ` — ${x.when}` : ''}${x.repeatText ? ` (${x.repeatText})` : ''}${x.snoozed ? ` (${tr('отложено')})` : ''}`;

function listText(input, opts) {
  const all = listTasks(opts);
  const part = String(input.text ?? '').trim().toLowerCase();
  const titles = [['overdue', tr('Просрочено')], ['today', tr('Сегодня')], ['later', tr('Позже')], ['none', tr('Без срока')], ...(part ? [['done', tr('Сделано')]] : [])];
  const out = [nowNote(opts.now)];
  let left = IN_LIST;
  let hidden = 0;
  for (const [key, title] of titles) {
    const found = all[key].filter((x) => !part || x.text.toLowerCase().includes(part));
    const shown = found.slice(0, left);
    left -= shown.length;
    hidden += found.length - shown.length;
    if (shown.length) out.push(`${title}:`, ...shown.map((x) => `- ${line(x)}`));
  }
  if (out.length === 1) out.push(tr(part ? 'Ничего не найдено' : 'Дел нет'));
  if (hidden) out.push(tr('… и ещё {n}: ищите словом в text', { n: hidden }));
  return out.join('\n');
}

function runTool(input, opts) {
  const { action } = input;
  if (action === 'list') return listText(input, opts);
  if (action === 'add') {
    const x = addTask(input, opts);
    return `${tr(x.due ? 'Напоминание создано' : 'Дело без срока записано')}: ${line(x)}`;
  }
  if (action === 'edit') {
    const ids = needIds(input);
    if (ids.length > 1) throw new Error(tr('Изменять — по одному делу за вызов'));
    return `${tr('Изменено')}: ${line(editTask(ids[0], input, opts))}`;
  }
  if (action === 'done') {
    return needIds(input).map((id) => {
      const x = doneTask(id, true, opts);
      return x.done ? `${tr('Сделано')}: №${x.id} ${x.text}` : `${tr('Сделано, следующий раз')}: ${line(x)}`;
    }).join('\n');
  }
  if (action === 'delete') return `${tr('Удалено')}:\n${deleteTasks(needIds(input), opts).map((x) => `- ${line(x)}`).join('\n')}`;
  throw new Error(tr('Дела: action — add, list, edit, done или delete'));
}

/** Удаление нескольких дел спрашивает в любом режиме, в том числе по одному за вызов. → причина или null. */
function deleteQuestion(input = {}, already = 0) {
  if (input.action !== 'delete') return null;
  const ids = idsOf(input);
  if (ids.length + already < 2) return null;
  let names = new Map();
  try {
    names = new Map(Object.values(listTasks()).flat().map((x) => [x.id, x.text]));
  } catch {
    // файл не читается: покажем номера, а удаление само вернёт ошибку
  }
  return `${tr('Удалить несколько дел: подтверждение нужно всегда, даже в yolo. Вернуть их будет нельзя:')}\n${ids.map((id) => `  • №${id} ${names.get(id) ?? ''}`.trimEnd()).join('\n')}`;
}

/** Создать, показать и отметить можно без вопроса: это видно в «Делах» и легко исправить. */
const isHarmless = (input = {}) => ['add', 'list', 'done'].includes(input?.action);

const tool = {
  name: 'todo',
  description:
    'Напоминания и дела пользователя; в срок придёт уведомление. add — text и срок: in_minutes («через 20 минут») либо date + time; без срока — просто дело. ' +
    'edit, done, delete — по id из list. Даты считает инструмент: date — today, tomorrow, mon…sun, +3 (через 3 дня) или ГГГГ-ММ-ДД. ' +
    'Не сказано, во сколько, — спроси, не угадывай. В ответе назови точный день и время из результата.',
  input_schema: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: ['add', 'list', 'edit', 'done', 'delete'] },
      text: { type: 'string', description: 'дело; для list — слово для поиска' },
      in_minutes: { type: 'number' },
      date: { type: 'string', description: 'none — убрать срок' },
      time: { type: 'string', description: 'ЧЧ:ММ' },
      repeat: { type: 'string', enum: ['none', ...EVERY] },
      id: { type: 'integer' },
      ids: { type: 'array', items: { type: 'integer' }, description: 'несколько для done, delete' },
    },
    required: ['action'],
  },
  run: async (input, ctx) => {
    if (ctx?.reminders === false) throw new Error(tr('Напоминания выключены. Скажи пользователю: включить — Настройки → Работа и доступ → «Напоминания»'));
    const before = brokenCopy;
    const out = runTool(input || {}, { now: Date.now(), file: FILE });
    return brokenCopy !== before ? `${out}\n${brokenNote()}` : out;
  },
};

/** Что сказать о повреждённом файле, пока программа открыта; '' — всё в порядке. */
const brokenNote = () => (brokenCopy ? tr('Файл дел был повреждён. Он сохранён целиком: {file}. Дела, которые удалось прочитать, на месте.', { file: brokenCopy }) : '');

module.exports = {
  FILE, addTask, editTask, doneTask, snoozeTask, snoozeUntil, deleteTasks, listTasks, tasksForToday, claimDue, nextDue,
  formatWhen, occurrence, idsOf, deleteQuestion, isHarmless, brokenNote, retry, tool,
};
