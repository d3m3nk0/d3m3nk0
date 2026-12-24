'use strict';

/**
 * Долгая память агента: два файла в папке настроек (у добавленных агентов —
 * в своей, см. agents.js), memory/USER.md (кто
 * пользователь, чего он хочет) и memory/MEMORY.md (заметки о машине и работе).
 *
 * Оба целиком уходят в системный промпт каждого нового чата, поэтому короткие:
 * предел в LIMITS. Записи разделяет строка «§» — как в Hermes, чтобы его файлы
 * подходили без переделки. В репозиторий память не попадает.
 *
 * Пишет агент инструментом memory (с вопросом, см. rules.js) и пользователь в
 * настройках. Ключи и пароли не сохраняются: память уходит провайдеру модели.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { HOME } = require('./config');
const { tr } = require('../i18n/i18n');

const DIR = path.join(HOME, 'memory');
const FILES = { user: 'USER.md', notes: 'MEMORY.md' };
const LIMITS = { user: 2000, notes: 3000 };
const SEP = '\n§\n';

const SECRET = /\b(?:sk-[\w-]{16,}|gsk_\w{16,}|gh[pousr]_\w{20,}|github_pat_\w{20,}|AKIA[0-9A-Z]{16}|AIza[\w-]{30,}|xox[abprs]-[\w-]{10,})|-----BEGIN [A-Z ]*PRIVATE KEY-----/;

const entriesOf = (text) => String(text || '').replace(/\r\n?/g, '\n').split(/\n?^§[ \t]*$\n?/m).map((e) => e.trim()).filter(Boolean);

function readFile(file) {
  try {
    return fs.readFileSync(file, 'utf8').replace(/^\ufeff/, '').replace(/\r\n?/g, '\n').trim();
  } catch {
    return '';
  }
}

/** { user, notes } — тексты файлов; нет файла — пустая строка. */
function readMemory(dir = DIR) {
  return { user: readFile(path.join(dir, FILES.user)), notes: readFile(path.join(dir, FILES.notes)) };
}

function checkTarget(target) {
  if (!Object.hasOwn(FILES, target)) throw new Error(tr('Память: target — user или notes'));
}

/** Проверить и записать файл целиком. Запись через временный файл: сбой не оставит половину. */
function writeMemory(target, raw, dir = DIR) {
  checkTarget(target);
  const text = entriesOf(raw).join(SEP);
  if (SECRET.test(text)) throw new Error(tr('Похоже на ключ или токен: в память такое не записывается'));
  if (text.length > LIMITS[target]) {
    throw new Error(tr('{file}: {n} символов при пределе {max}. Сократите или уберите лишнее', { file: FILES[target], n: text.length, max: LIMITS[target] }));
  }
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, FILES[target]);
  fs.writeFileSync(`${file}.tmp`, text ? `${text}\n` : '', 'utf8');
  fs.renameSync(`${file}.tmp`, file);
  return text;
}

/** Правка одной записи: add — дописать, replace / remove — запись, в которой есть old. */
function editMemory({ action, target, text, old }, dir = DIR) {
  checkTarget(target);
  const entries = entriesOf(readMemory(dir)[target]);
  const fresh = String(text || '').trim();
  if (action !== 'remove' && !fresh) throw new Error(tr('Память: нет текста записи (text)'));
  if (action === 'add') {
    if (entries.includes(fresh)) return tr('Такая запись уже есть');
    entries.push(fresh);
  } else if (action === 'replace' || action === 'remove') {
    const part = String(old || '').trim();
    const hits = part ? entries.filter((e) => e.includes(part)) : [];
    if (hits.length !== 1) throw new Error(tr('Память: old должен встречаться ровно в одной записи, а найдено: {n}', { n: hits.length }));
    entries.splice(entries.indexOf(hits[0]), 1, ...(action === 'replace' ? [fresh] : []));
  } else {
    throw new Error(tr('Память: action — add, replace или remove'));
  }
  const saved = writeMemory(target, entries.join(SEP), dir);
  return tr('Записано в {file}: {n} из {max} символов. Новые чаты это увидят', { file: FILES[target], n: saved.length, max: LIMITS[target] });
}

/** Память Hermes Agent (memories/USER.md, MEMORY.md) или null. Только по кнопке пользователя. */
function hermesMemory({ env = process.env, home = os.homedir() } = {}) {
  const dirs = [env.HERMES_HOME, env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'hermes'), path.join(home, '.hermes')].filter(Boolean);
  for (const d of dirs) {
    const found = readMemory(path.join(d, 'memories'));
    if (found.user || found.notes) return found;
  }
  return null;
}

/** Добавить чужую память к своей без повторов. Не помещается — ничего не меняется. */
function mergeMemory(extra, dir = DIR) {
  const own = readMemory(dir);
  const next = {};
  for (const target of Object.keys(FILES)) {
    const entries = entriesOf(own[target]);
    for (const e of entriesOf(extra[target])) if (!entries.includes(e)) entries.push(e);
    next[target] = entries.join(SEP);
  }
  return saveMemory(next, dir);
}

/** Записать оба файла; ошибка во втором возвращает первый как был. */
function saveMemory(next, dir = DIR) {
  const before = readMemory(dir);
  writeMemory('user', next.user, dir);
  try {
    writeMemory('notes', next.notes, dir);
  } catch (e) {
    writeMemory('user', before.user, dir);
    throw e;
  }
  return readMemory(dir);
}

const tool = {
  name: 'memory',
  description:
    'Память между чатами: user — о пользователе, notes — о машине и проектах. add — запись в 1–2 предложения (text), ' +
    'replace / remove — запись, где есть old. Без хода задачи, ключей и паролей.',
  input_schema: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: ['add', 'replace', 'remove'] },
      target: { type: 'string', enum: ['user', 'notes'] },
      text: { type: 'string' },
      old: { type: 'string' },
    },
    required: ['action', 'target'],
  },
  run: async (input, ctx) => editMemory(input || {}, ctx?.memoryDir),
};

module.exports = { DIR, FILES, LIMITS, SECRET, readMemory, writeMemory, saveMemory, editMemory, hermesMemory, mergeMemory, tool };
