'use strict';

/**
 * Агенты: несколько «личностей» d3m3nk0 с раздельной памятью. Модель, права,
 * плагины и рабочая папка у них общие — это не профили провайдеров (profiles.js).
 *
 *  - главный ('main') есть всегда: память в HOME/memory, список скиллов в промпте;
 *  - добавленный начинает с пустой памяти в HOME/agents/<id>/memory. Скиллы у всех
 *    общие, но их список в его промпт не входит: он открывает его сам (skill_read
 *    без имени). Поэтому новый чат у него короче.
 *
 * У каждого свой характер (characters.js), он действует во всех чатах агента. shared —
 * агент работает с памятью и списком скиллов главного: тот же помощник с другим голосом.
 *
 * В config.json: agents: [{ id, name, character, shared }], activeAgent: id | null (null —
 * главный), character — характер главного.
 * Имя главного — подпись в окне и сюда не попадает.
 */

const path = require('node:path');
const { HOME } = require('./config');
const characters = require('./characters');
const { tr } = require('../i18n/i18n');

const MAIN = 'main';
const NAME_MAX = 40;
const ID_RE = /^a-[a-z0-9-]{1,40}$/; // id идёт в путь папки: config.json могли поправить руками

const extraAgents = (config) => (Array.isArray(config?.agents) ? config.agents : []).filter((a) => ID_RE.test(a?.id));
const findAgent = (config, id) => extraAgents(config).find((a) => a.id === id) || null;
/** Кто работает сейчас. Агента удалили — главный. */
const activeId = (config) => findAgent(config, config?.activeAgent)?.id || MAIN;
const agentDir = (id) => path.join(HOME, 'agents', id);

/** Для окна: [{ id, name, character, shared }], главный первым и без имени. */
const listAgents = (config) => [
  { id: MAIN, name: null, character: characters.known(config?.character), shared: false },
  ...extraAgents(config).map((a) => ({ id: a.id, name: a.name, character: characters.known(a.character), shared: a.shared === true })),
];

function cleanName(raw) {
  const name = String(raw ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, NAME_MAX).trim();
  if (!name) throw new Error(tr('Имя агента не может быть пустым'));
  return name;
}

function mustFind(config, id) {
  const agent = findAgent(config, id);
  if (!agent) throw new Error(tr('Агент не найден'));
  return agent;
}

// Правки настроек: каждая возвращает то, что записать в config.json.

/** Характер из окна: null — без него, незнакомый — ошибка. */
function cleanCharacter(id) {
  if (id != null && !characters.known(id)) throw new Error(tr('Характер не найден'));
  return id ?? null;
}

function addAgent(config, name, { character = null, shared = false } = {}) {
  const agent = { id: `a-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`, name: cleanName(name), character: cleanCharacter(character), shared: shared === true };
  return { agents: [...extraAgents(config), agent], activeAgent: agent.id };
}

function renameAgent(config, id, name) {
  mustFind(config, id);
  const clean = cleanName(name);
  return { agents: extraAgents(config).map((a) => (a.id === id ? { ...a, name: clean } : a)) };
}

/** Имя, характер и память. У главного здесь только характер: имя — подпись в окне, память его. */
function setupAgent(config, id, { name, character = null, shared = false } = {}) {
  if (id === MAIN) return { character: cleanCharacter(character) };
  mustFind(config, id);
  const next = { name: cleanName(name), character: cleanCharacter(character), shared: shared === true };
  return { agents: extraAgents(config).map((a) => (a.id === id ? { ...a, ...next } : a)) };
}

function removeAgent(config, id) {
  mustFind(config, id);
  const active = activeId(config);
  return { agents: extraAgents(config).filter((a) => a.id !== id), activeAgent: active === id || active === MAIN ? null : active };
}

function useAgent(config, id) {
  return { activeAgent: id === MAIN ? null : mustFind(config, id).id };
}

/** Настройки с учётом агента: характер, где его память и показывать ли список скиллов. */
function agentConfig(config) {
  const id = activeId(config);
  const own = id === MAIN ? null : findAgent(config, id);
  const base = characters.characterConfig(config, own ? own.character : config?.character);
  if (!own || own.shared === true) return { ...base, agentId: own ? id : null, memoryDir: undefined, skillsOnDemand: false };
  return { ...base, agentId: id, memoryDir: path.join(agentDir(id), 'memory'), skillsOnDemand: true };
}

module.exports = { MAIN, NAME_MAX, listAgents, findAgent, activeId, agentDir, addAgent, renameAgent, setupAgent, removeAgent, useAgent, agentConfig };
