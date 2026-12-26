'use strict';

/**
 * Характеры («душа» агента): как он говорит. Три встроенных и свои: characters/<id>.md
 * папки настроек. Файл с id встроенного заменяет его текст, с другим id — новый характер.
 * Файл можно передать другому человеку.
 *
 * Характер — только манера речи. Права, вопросы перед действием, «Защитник» и
 * осторожный режим решает код (rules.js, defender.js, cautious.js), модель и режим
 * характер не переключает.
 *
 * Характер принадлежит агенту (agents.js) и действует во всех его чатах. Память тоже у
 * агента, а не здесь: «assistant: true» в заголовке файла — только подсказка окну, что это
 * личный помощник и галочку общей памяти с главным стоит поставить заранее. Включает её человек.
 *
 * В config.json: characterVoices — { id: голос }. Голос не в файле: он свой у каждого компьютера.
 */

const fs = require('node:fs');
const path = require('node:path');
const { HOME } = require('./config');
const memory = require('./memory');
const I18N = require('../i18n/i18n');

const { tr } = I18N;
const DIR = path.join(HOME, 'characters');
const MAX = { name: 40, text: 1500, file: 64 * 1024 };
// id своего характера — имя файла и часть пути: config.json могли поправить руками, а файл прислать.
const ID_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
const RESERVED = /^(?:con|prn|aux|nul|com\d|lpt\d)$/; // имена устройств Windows

const BUILTIN = [
  {
    id: 'free',
    name: 'Свободный',
    text: 'Ты — собеседник. Говори живо и естественно: рассуждай, спорь, приводи примеры, задавай встречный вопрос, когда правда интересно. Коротким быть не обязан: длина — по теме. Не превращай разговор в список советов и не предлагай помощь по шаблону, если о ней не просили.',
  },
  {
    id: 'defender',
    name: 'Защитник',
    text: 'Ты — спокойный специалист по безопасности. Сначала вывод, потом факты и что делать. Не пугай и не преувеличивай. Термин объясняй сразу, простыми словами.',
  },
  {
    id: 'heretic',
    name: 'Heretic',
    text: 'Говори прямо и суховато. Без вступлений, извинений и общих оговорок. Не уверен — так и скажи.',
  },
];

const builtinOf = (id) => BUILTIN.find((x) => x.id === id);
const validId = (id) => typeof id === 'string' && ID_RE.test(id) && !RESERVED.test(id);
/** Путь к файлу характера. Недопустимый id — ошибка: он идёт в путь. */
function fileOf(id) {
  if (!validId(id)) throw new Error(tr('Характер не найден'));
  return path.join(DIR, `${id}.md`);
}

const cleanName = (raw) => String(raw ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
const cleanText = (raw) => String(raw ?? '').replace(/^\ufeff/, '').replace(/\r\n?/g, '\n').trim();

/** Файл характера: заголовок между --- («name: …», «assistant: true»; необязателен) и текст. */
function parseCharacter(raw) {
  const text = cleanText(raw);
  const head = text.match(/^---\n([\s\S]*?)\n---(?:\n|$)/);
  if (!head) return { name: '', assistant: false, text };
  return { name: cleanName(head[1].match(/^name:(.*)$/m)?.[1]), assistant: /^assistant:[ \t]*true[ \t]*$/m.test(head[1]), text: text.slice(head[0].length).trim() };
}

/** Файл из папки характеров. Нет, пуст, слишком большой, двоичный, не файл (папка, ссылка) — null. */
function readSaved(id) {
  try {
    const file = fileOf(id);
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.size > MAX.file) return null;
    const raw = fs.readFileSync(file, 'utf8');
    const saved = parseCharacter(raw);
    return saved.text && !raw.includes('\0') ? saved : null;
  } catch {
    return null;
  }
}

/** id, если такой характер есть: встроенный или свой файл. Иначе null. */
const known = (id) => (builtinOf(id) || (validId(id) && readSaved(id)) ? id : null);

/** Прочитать файл, который выбрал человек. Только прочитать: сохраняет он сам, увидев текст. Признак помощника из чужого файла не берётся. */
function readCharacterFile(file) {
  if (fs.statSync(file).size > MAX.file) throw new Error(tr('Файл слишком большой для характера'));
  const raw = fs.readFileSync(file, 'utf8');
  if (raw.includes('\0')) throw new Error(tr('Это не текстовый файл'));
  const found = parseCharacter(raw);
  if (!found.text) throw new Error(tr('В файле нет текста'));
  return { name: found.name, text: found.text };
}

/** Характер на языке lang. changed — у встроенного свой текст; own — характер человека, исходного текста у него нет. */
function getCharacter(id, lang = I18N.getLang()) {
  const base = builtinOf(id);
  const saved = readSaved(id);
  if (!base && !saved) throw new Error(tr('Характер не найден'));
  return {
    id,
    own: !base,
    assistant: !!saved?.assistant,
    name: saved?.name.slice(0, MAX.name) || (base ? I18N.t(lang, base.name) : id),
    text: saved ? saved.text.slice(0, MAX.text) : I18N.t(lang, base.text), // файл могли поправить руками
    changed: !!(base && saved),
  };
}

/** Свои характеры по имени файла, затем встроенные. */
function listCharacters(lang) {
  let files = [];
  try {
    files = fs.readdirSync(DIR);
  } catch {
    // папки нет — только встроенные
  }
  const own = files.filter((f) => f.endsWith('.md')).map((f) => f.slice(0, -3)).filter((id) => !builtinOf(id) && known(id)).sort();
  return [...own, ...BUILTIN.map((c) => c.id)].map((id) => getCharacter(id, lang));
}

/** Записать свой текст. Ошибка — исключение с текстом для человека, прежний файл цел. */
function saveCharacter(id, input) {
  if (!known(id)) throw new Error(tr('Характер не найден'));
  const file = fileOf(id);
  const name = cleanName(input?.name);
  const text = cleanText(input?.text);
  if (!name) throw new Error(tr('Укажите имя характера'));
  if (!text) throw new Error(tr('Нет текста характера'));
  if (name.length > MAX.name) throw new Error(tr('Название длиннее {max} символов — сократите', { max: MAX.name }));
  if (text.length > MAX.text) throw new Error(tr('Текст характера длиннее {max} символов — сократите', { max: MAX.text }));
  if (memory.SECRET.test(`${name}\n${text}`)) throw new Error(tr('Похоже на ключ или токен: в характер такое не записывается'));
  fs.mkdirSync(DIR, { recursive: true });
  const assistant = readSaved(id)?.assistant ? 'assistant: true\n' : ''; // признак ставят в файле, правка из окна его хранит
  fs.writeFileSync(`${file}.tmp`, `---\nname: ${name}\n${assistant}---\n${text}\n`, 'utf8');
  fs.renameSync(`${file}.tmp`, file);
}

/** Настройки с учётом характера агента. Незнакомый id — как без характера. */
function characterConfig(config, id) {
  if (!known(id)) return { ...config, characterId: null, characterText: '' };
  return { ...config, characterId: id, characterText: getCharacter(id, I18N.LANGS.includes(config.language) ? config.language : 'ru').text };
}

/**
 * Каким голосом говорит характер. Не выбран — голос по умолчанию; не скачан или нет
 * ключа для онлайн-голоса — общий голос из настроек.
 */
function voiceOf(config, id, { voiceName = '', hasAzureKey = false, installed = [] } = {}) {
  if (!known(id)) return voiceName;
  const chosen = config.characterVoices?.[id];
  const own = typeof chosen === 'string' ? chosen : '';
  if (!own) return voiceName;
  if (own.startsWith('neural:')) return installed.includes(own.slice(7)) ? own : voiceName;
  if (own.startsWith('azure:')) return hasAzureKey ? own : voiceName;
  return own;
}

module.exports = { DIR, MAX, known, fileOf, parseCharacter, readCharacterFile, getCharacter, listCharacters, saveCharacter, characterConfig, voiceOf };
