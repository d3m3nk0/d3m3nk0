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
 * В config.json: agents: [{ id, name }], activeAgent: id | null (null — главный).
 * Имя главного — подпись в окне и сюда не попадает.
 */

const path = require('node:path');
const { HOME } = require('./config');
const { tr } = require('../i18n/i18n');

const MAIN = 'main';
const NAME_MAX = 40;
const ID_RE = /^a-[a-z0-9-]{1,40}$/; // id идёт в путь папки: config.json могли поправить руками

const extraAgents = (config) => (Array.isArray(config?.agents) ? config.agents : []).filter((a) => ID_RE.test(a?.id));
const findAgent = (config, id) => extraAgents(config).find((a) => a.id === id) || null;
/** Кто работает сейчас. Агента удалили — главный. */
const activeId = (config) => findAgent(config, config?.activeAgent)?.id || MAIN;
const agentDir = (id) => path.join(HOME, 'agents', id);

/** Для окна: [{ id, name }], главный первым и без имени. */
const listAgents = (config) => [{ id: MAIN, name: null }, ...extraAgents(config).map(({ id, name }) => ({ id, name }))];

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

function addAgent(config, name) {
  const agent = { id: `a-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`, name: cleanName(name) };
  return { agents: [...extraAgents(config), agent], activeAgent: agent.id };
}

function renameAgent(config, id, name) {
  mustFind(config, id);
  const clean = cleanName(name);
  return { agents: extraAgents(config).map((a) => (a.id === id ? { ...a, name: clean } : a)) };
}

function removeAgent(config, id) {
  mustFind(config, id);
  const active = activeId(config);
  return { agents: extraAgents(config).filter((a) => a.id !== id), activeAgent: active === id || active === MAIN ? null : active };
}

function useAgent(config, id) {
  return { activeAgent: id === MAIN ? null : mustFind(config, id).id };
}

/** Настройки с учётом агента: где его память и показывать ли список скиллов. */
function agentConfig(config) {
  const id = activeId(config);
  if (id === MAIN) return { ...config, agentId: null, memoryDir: undefined, skillsOnDemand: false };
  return { ...config, agentId: id, memoryDir: path.join(agentDir(id), 'memory'), skillsOnDemand: true };
}

module.exports = { MAIN, NAME_MAX, listAgents, findAgent, activeId, agentDir, addAgent, renameAgent, removeAgent, useAgent, agentConfig };
