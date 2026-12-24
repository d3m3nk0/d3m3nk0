'use strict';

/**
 * Готовые фразы пользователя: phrases.json в папке настроек, общий для всех агентов.
 * Окно вставляет текст в поле ввода, отправляет его человек. Модель этот файл не видит,
 * а встроенные инструменты в него не ходят (secretReason в tools.js): иначе подсунутое
 * указание дождалось бы, пока фразу вставят и отправят от имени человека.
 *
 * Фраза: { id, title, text }; title может быть пустым — тогда в списке начало текста.
 * Файла ещё нет — примеры на языке программы; записываются они с первой правкой.
 */

const fs = require('node:fs');
const path = require('node:path');
const { HOME } = require('./config');
const { SECRET } = require('./memory');
const { retry } = require('./tasks');
const { tr } = require('../i18n/i18n');

const FILE = path.join(HOME, 'phrases.json');
const MAX = { title: 60, text: 4000, count: 200 };

const examples = () => [
  [tr('Коротко'), tr('Ответь коротко: сначала вывод, потом причина в двух-трёх предложениях.')],
  [tr('Объясни просто'), tr('Объясни простыми словами и на примере, как для новичка:')],
  [tr('Проверь текст'), tr('Проверь текст: исправь ошибки, не меняя смысла, и отдельно перечисли, что исправлено.')],
  [tr('Найди причину ошибки'), tr('Найди причину ошибки. Сначала объясни, что произошло, потом предложи самое маленькое исправление. Файлы пока не меняй.')],
  [tr('Сначала план'), tr('Сначала покажи план по шагам. Файлы не меняй и команды не выполняй, пока я не отвечу.')],
].map(([title, text], i) => ({ id: i + 1, title, text }));

const isPhrase = (x) => x && Number.isInteger(x.id) && x.id > 0 && typeof x.title === 'string' && typeof x.text === 'string' && !!x.text.trim();

/** { items, nextId, broken }. Ошибка диска — исключение, а не «фраз нет»: иначе правка стёрла бы файл. */
function read(file) {
  let raw = null;
  try {
    raw = retry(() => fs.readFileSync(file, 'utf8'));
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
    const items = examples();
    return { items, nextId: items.length + 1, broken: false };
  }
  let data = null;
  try {
    data = JSON.parse(raw.replace(/^\ufeff/, ''));
  } catch {
    // ниже: data = null
  }
  const list = Array.isArray(data?.items) ? data.items : null;
  const seen = new Set();
  const items = (list || []).filter((x) => isPhrase(x) && !seen.has(x.id) && seen.add(x.id)).map(({ id, title, text }) => ({ id, title, text }));
  const nextId = Math.max(Number.isInteger(data?.nextId) ? data.nextId : 1, 1, ...items.map((x) => x.id + 1));
  return { items, nextId, broken: !list || items.length !== list.length };
}

function listPhrases({ file = FILE } = {}) {
  const { items, broken } = read(file);
  return { items, note: broken ? tr('Файл phrases.json повреждён: показано то, что удалось прочитать. Перед первой правкой d3m3nk0 сохранит его копию рядом.') : '' };
}

function change(file, fn) {
  const store = read(file);
  fn(store);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (store.broken) fs.copyFileSync(file, path.join(path.dirname(file), `phrases.broken-${new Date().toISOString().replace(/[:.]/g, '-')}.json`), fs.constants.COPYFILE_EXCL);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify({ version: 1, nextId: store.nextId, items: store.items }, null, 1)}\n`, 'utf8');
  retry(() => fs.renameSync(tmp, file));
}

function clean(input) {
  const title = String(input?.title ?? '').replace(/\s+/g, ' ').trim();
  const text = String(input?.text ?? '').replace(/\r\n?/g, '\n').trim();
  if (!text) throw new Error(tr('Нет текста фразы'));
  if (title.length > MAX.title) throw new Error(tr('Название длиннее {max} символов — сократите', { max: MAX.title }));
  if (text.length > MAX.text) throw new Error(tr('Фраза длиннее {max} символов — сократите', { max: MAX.text }));
  if (SECRET.test(`${title}\n${text}`)) throw new Error(tr('Похоже на ключ или токен: в фразы такое не записывается'));
  return { title, text };
}

const find = (store, id) => {
  const x = store.items.find((p) => p.id === id);
  if (!x) throw new Error(tr('Этой фразы уже нет'));
  return x;
};

const OPS = {
  add(store, _id, input) {
    const next = clean(input);
    if (store.items.length >= MAX.count) throw new Error(tr('Фраз уже {max} — удалите лишние', { max: MAX.count }));
    store.items.push({ id: store.nextId++, ...next });
  },
  edit(store, id, input) {
    Object.assign(find(store, id), clean(input));
  },
  delete(store, id) {
    store.items.splice(store.items.indexOf(find(store, id)), 1);
  },
};

/** op — add | edit | delete. Ошибка — исключение с текстом для человека, файл не тронут. */
function changePhrase(op, id, input, { file = FILE } = {}) {
  if (!Object.hasOwn(OPS, op)) throw new Error(`phrases: ${op}`);
  change(file, (store) => OPS[op](store, id, input));
  return listPhrases({ file });
}

module.exports = { FILE, MAX, listPhrases, changePhrase };
