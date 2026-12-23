'use strict';

/**
 * Скиллы: инструкции «как делать такую-то работу», которые агент пишет себе сам.
 *
 * Формат — открытый стандарт Agent Skills: skills/<имя>/SKILL.md с шапкой
 * name и description. В промпте нового чата — только имена и описания; текст
 * агент открывает через skill_read, когда скилл подходит к задаче. Рядом с
 * SKILL.md могут лежать подробности (references/, scripts/): их открывает тот же
 * skill_read с file, и только внутри папки этого скилла.
 *
 * Свои скиллы — в настройках пользователя. Скиллы режима «Защитник» лежат в
 * программе (src/skills/defender) и открываются, только пока он включён: имя
 * называет инструкция режима. Из рабочей папки скиллы не берутся: в чужом
 * проекте их написал бы кто угодно.
 */

const fs = require('node:fs');
const path = require('node:path');
const { HOME } = require('./config');
const { tr } = require('../i18n/i18n');

const DIR = path.join(HOME, 'skills');
const DEFENDER_DIR = path.join(__dirname, '..', 'skills', 'defender');
const FILE = 'SKILL.md';
const PREV = 'SKILL.prev.md'; // прошлая версия: неудачную правку можно вернуть
const NAME_RE = /^[a-z0-9](?:[a-z0-9-]{0,46}[a-z0-9])?$/;
const RESERVED = /^(?:con|prn|aux|nul|com\d|lpt\d)$/; // имена устройств Windows
const DESC_MAX = 240;
const BODY_MAX = 12000;
const IN_PROMPT = 30; // скиллов в промпте
const FILE_MAX = 12000; // символов файла скилла за один вызов
const FILES_MAX = 60; // файлов в списке под текстом скилла

function skillFile(name, dir) {
  if (typeof name !== 'string' || !NAME_RE.test(name) || RESERVED.test(name)) throw new Error(tr('Имя скилла: латиница, цифры и «-», например fix-pdf-tables'));
  return path.join(dir, name, FILE);
}

const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

function parseSkill(raw) {
  const text = String(raw).replace(/^\ufeff/, '').replace(/\r\n?/g, '\n');
  const head = text.match(/^---\n([\s\S]*?)\n---\n?/);
  let description = head?.[1].match(/^description:[ \t]*(.*)$/m)?.[1].trim() || '';
  try {
    description = String(JSON.parse(description)); // так пишет saveSkill: \" и \\ внутри кавычек
  } catch {
    description = description.replace(/^(["'])(.*)\1$/, '$2');
  }
  return { description: oneLine(description).slice(0, DESC_MAX), body: (head ? text.slice(head[0].length) : text).trim() };
}

/** [{ name, description }] по алфавиту; папки без SKILL.md пропускаются. */
function listSkills(dir = DIR) {
  let names = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return []; // скиллов ещё нет
  }
  return names.filter((n) => NAME_RE.test(n)).sort().flatMap((name) => {
    try {
      return [{ name, description: parseSkill(fs.readFileSync(path.join(dir, name, FILE), 'utf8')).description }];
    } catch {
      return [];
    }
  });
}

function readSkill(name, dir = DIR) {
  const file = skillFile(name, dir);
  if (!fs.existsSync(file)) throw new Error(tr('Скилла {name} нет. Есть: {list}', { name, list: listSkills(dir).map((s) => s.name).join(', ') || '—' }));
  return parseSkill(fs.readFileSync(file, 'utf8')).body.slice(0, BODY_MAX);
}

/**
 * Настоящая папка скилла. Сама она может быть ссылкой (общие скиллы нескольких
 * агентов), но не на папку настроек: там ключи и журналы.
 */
function skillRoot(name, dir) {
  const { realPath } = require('./tools'); // tools.js подключает этот файл
  return realPath(path.dirname(skillFile(name, dir)));
}

/** Файл лежит в папке скилла, а не за ссылкой и не среди настроек с ключами. */
function isSkillFile(root, file, dir) {
  const { isWithin, realPath } = require('./tools');
  const real = realPath(file);
  return isWithin(root, real) && (!isWithin(realPath(HOME), real) || isWithin(realPath(dir), real));
}

/** Файлы рядом с SKILL.md: пути через «/», по алфавиту. За ссылки не заходим. */
function listFiles(name, dir = DIR) {
  const root = skillRoot(name, dir);
  const out = [];
  const visit = (folder, depth) => {
    let entries = [];
    try {
      entries = fs.readdirSync(folder, { withFileTypes: true });
    } catch {
      return; // папка не читается — в списке её нет
    }
    for (const e of entries) {
      const full = path.join(folder, e.name);
      if (/^(?:\.|__pycache__$|node_modules$)/.test(e.name) || !isSkillFile(root, full, dir)) continue;
      if (e.isDirectory() && depth < 3) visit(full, depth + 1);
      else if (e.isFile() && !(depth === 0 && (e.name === FILE || e.name === PREV))) out.push(path.relative(root, full).split(path.sep).join('/'));
    }
  };
  visit(root, 0);
  return out.sort();
}

const filesLine = (files) => files.slice(0, FILES_MAX).join(', ') + (files.length > FILES_MAX ? ', …' : '');

/** Файл скилла с строки from; длинный — частью, с указанием, откуда читать дальше. */
function readSkillFile(name, file, from = 1, dir = DIR) {
  readSkill(name, dir); // нет такого скилла — понятная ошибка
  const root = skillRoot(name, dir);
  const full = path.resolve(root, String(file).replace(/\\/g, '/'));
  if (!isSkillFile(root, full, dir)) throw new Error(tr('Файл вне папки скилла: {file}', { file }));
  if (!fs.statSync(full, { throwIfNoEntry: false })?.isFile()) throw new Error(tr('В скилле {name} нет файла {file}. Есть: {list}', { name, file, list: filesLine(listFiles(name, dir)) || '—' }));
  const raw = fs.readFileSync(full);
  if (raw.includes(0)) throw new Error(tr('Это не текст: {file}', { file }));
  const lines = raw.toString('utf8').replace(/^\ufeff/, '').replace(/\r\n?/g, '\n').split('\n');
  const start = Math.max(1, Math.floor(Number(from)) || 1);
  if (start > lines.length) throw new Error(tr('В файле {file} всего строк: {total}', { file, total: lines.length }));
  let end = start - 1; // последняя показанная строка
  for (let size = 0; end < lines.length; end++) {
    size += lines[end].length + 1;
    if (size > FILE_MAX && end >= start) break;
  }
  // Одна строка длиннее предела (сжатый код) режется: иначе она заняла бы всё окно модели.
  const part = lines.slice(start - 1, end).join('\n');
  const text = part.length > FILE_MAX ? `${part.slice(0, FILE_MAX)} […]` : part;
  return end < lines.length ? `${text}\n\n${tr('[Строки {start}–{end} из {total}. Дальше — from: {next}]', { start, end, total: lines.length, next: end + 1 })}` : text;
}

function saveSkill({ name, description, content }, dir = DIR) {
  const file = skillFile(name, dir);
  const desc = oneLine(description);
  const body = String(content ?? '').trim();
  if (!desc || desc.length > DESC_MAX) throw new Error(tr('Описание скилла: от 1 до {max} символов', { max: DESC_MAX }));
  if (!body || body.length > BODY_MAX) throw new Error(tr('Текст скилла: от 1 до {max} символов', { max: BODY_MAX }));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const had = fs.existsSync(file);
  if (had) fs.copyFileSync(file, path.join(path.dirname(file), PREV));
  fs.writeFileSync(`${file}.tmp`, `---\nname: ${name}\ndescription: ${JSON.stringify(desc)}\n---\n\n${body}\n`, 'utf8');
  fs.renameSync(`${file}.tmp`, file);
  return tr(had ? 'Скилл {name} обновлён' : 'Скилл {name} сохранён', { name });
}

const tools = [
  {
    name: 'skill_read',
    description: 'Открыть свой скилл из списка «Скиллы». Без name — показать список. file — файл этого скилла, например references/a.md; from — с какой строки.',
    input_schema: { type: 'object', properties: { name: { type: 'string' }, file: { type: 'string' }, from: { type: 'integer' } } },
    run: async (input, ctx) => {
      if (!input?.name) {
        const dirs = [ctx?.defenderActive && DEFENDER_DIR, ctx?.ownSkills !== false && DIR].filter(Boolean);
        return dirs.flatMap((dir) => listSkills(dir)).map((s) => `- ${s.name}: ${s.description}`).join('\n') || tr('(пока пусто)');
      }
      // Скилл режима важнее своего с тем же именем. ownSkills: false — память и скиллы выключены.
      const builtIn = ctx?.defenderActive && listSkills(DEFENDER_DIR).some((s) => s.name === input.name);
      const dir = builtIn || ctx?.ownSkills === false ? DEFENDER_DIR : DIR;
      if (input.file) return readSkillFile(input.name, input.file, input.from, dir);
      const text = readSkill(input.name, dir);
      const files = listFiles(input.name, dir);
      return files.length ? `${text}\n\n${tr('Файлы этого скилла (открыть — skill_read с file): {list}', { list: filesLine(files) })}` : text;
    },
  },
  {
    name: 'skill_save',
    description:
      'Сохранить или обновить скилл. name — как fix-pdf-tables; description — одна строка: что делает и когда нужен; ' +
      'content — Markdown: шаги, команды, ловушки, проверка. Без ключей и личных данных.',
    input_schema: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        description: { type: 'string' },
        content: { type: 'string' },
      },
      required: ['name', 'description', 'content'],
    },
    run: async (input) => saveSkill(input || {}),
  },
];

module.exports = { DIR, IN_PROMPT, listSkills, readSkill, readSkillFile, listFiles, saveSkill, parseSkill, skillFile, tools };
