'use strict';

/**
 * Скиллы: инструкции «как делать такую-то работу», которые агент пишет себе сам.
 *
 * Формат — открытый стандарт Agent Skills: skills/<имя>/SKILL.md с шапкой
 * name и description. В промпте нового чата — только имена и описания; текст
 * агент открывает через skill_read, когда скилл подходит к задаче.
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

function skillFile(name, dir) {
  if (typeof name !== 'string' || !NAME_RE.test(name) || RESERVED.test(name)) throw new Error(tr('Имя скилла: латиница, цифры и «-», например fix-pdf-tables'));
  return path.join(dir, name, FILE);
}

const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

function parseSkill(raw) {
  const text = String(raw).replace(/^\ufeff/, '').replace(/\r\n?/g, '\n');
  const head = text.match(/^---\n([\s\S]*?)\n---\n?/);
  const description = head?.[1].match(/^description:[ \t]*(.*)$/m)?.[1].trim().replace(/^(["'])(.*)\1$/, '$2') || '';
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
    description: 'Открыть свой скилл из списка «Скиллы». Без name — показать список.',
    input_schema: { type: 'object', properties: { name: { type: 'string' } } },
    run: async (input, ctx) => {
      if (!input?.name) {
        const dirs = [ctx?.defenderActive && DEFENDER_DIR, ctx?.ownSkills !== false && DIR].filter(Boolean);
        return dirs.flatMap((dir) => listSkills(dir)).map((s) => `- ${s.name}: ${s.description}`).join('\n') || tr('(пока пусто)');
      }
      // Скилл режима важнее своего с тем же именем. ownSkills: false — память и скиллы выключены.
      if (ctx?.defenderActive && listSkills(DEFENDER_DIR).some((s) => s.name === input?.name)) return readSkill(input.name, DEFENDER_DIR);
      return readSkill(input?.name, ctx?.ownSkills === false ? DEFENDER_DIR : DIR);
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

module.exports = { DIR, IN_PROMPT, listSkills, readSkill, saveSkill, parseSkill, skillFile, tools };
