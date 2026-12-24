'use strict';
const { DEFAULTS } = require('./config');
const { parseLimits, parseThreshold } = require('./profiles');
const { tr } = require('../i18n/i18n');
const { SERVICE_IDS } = require('./web-search');

/**
 * Проверка настроек из окна (config:set). Значения проверяет главный процесс:
 * окно может прислать что угодно. Пустое поле — значение по умолчанию.
 * Ошибка несёт field — имя настройки, чтобы окно показало её у нужного поля.
 */

const bad = (field, message) => Object.assign(new Error(message), { field });
const isEmpty = (v) => v === undefined || v === null || String(v).trim() === '';

function number(patch, field, { min, max, whole = true, zero = false }, message) {
  if (!(field in patch)) return;
  if (isEmpty(patch[field])) {
    patch[field] = DEFAULTS[field];
    return;
  }
  const n = Number(String(patch[field]).replace(/[\s_]/g, '').replace(',', '.'));
  const ok = Number.isFinite(n) && (!whole || Number.isInteger(n)) && ((zero && n === 0) || (n >= min && n <= max));
  if (!ok) throw bad(field, message);
  patch[field] = n;
}

const SOUNDS = ['cat', 'drop', 'wood', 'demon'];
const CHOICES = { provider: ['anthropic', 'openai'], permissionMode: ['ask', 'allow-edits', 'yolo'], language: ['ru', 'en', 'fr'], soundReady: SOUNDS, soundAsk: SOUNDS, soundUpdate: SOUNDS, soundRemind: SOUNDS };

/** Копия правки с проверенными значениями; неверное значение — ошибка с field. */
function cleanSettings(raw, config = {}) {
  const patch = { ...raw };
  for (const [field, values] of Object.entries(CHOICES)) {
    if (field in patch && !values.includes(patch[field])) throw bad(field, tr('Неизвестное значение настройки {field}', { field }));
  }
  number(patch, 'temperature', { min: 0, max: 2, whole: false }, tr('Температура: число от 0 до 2'));
  number(patch, 'toolResultTruncateTokens', { min: 100, max: 100000, zero: true }, tr('Обрезка старых результатов: 0 или от 100 до 100000 токенов'));
  for (const field of ['responseTimeoutMs', 'idleTimeoutMs']) {
    number(patch, field, { min: 10000, max: 600000 }, tr('Ожидание модели: от 10 до 600 секунд'));
  }
  if ('summarizeThreshold' in patch) {
    try {
      patch.summarizeThreshold = parseThreshold(patch.summarizeThreshold) ?? DEFAULTS.summarizeThreshold;
    } catch (e) {
      throw bad('summarizeThreshold', e.message);
    }
  }
  // Бюджет и длина ответа связаны: меняют одно — сверяем с сохранённым другим.
  if ('contextBudget' in patch || 'maxTokens' in patch) {
    const pick = (field) => {
      const v = field in patch ? patch[field] : config[field];
      return isEmpty(v) ? DEFAULTS[field] : v;
    };
    let limits;
    try {
      limits = parseLimits({ contextBudget: pick('contextBudget'), maxResponseTokens: pick('maxTokens') });
    } catch (e) {
      throw bad('maxTokens' in patch ? 'maxTokens' : 'contextBudget', e.message);
    }
    if ('contextBudget' in patch) patch.contextBudget = limits.contextBudget;
    if ('maxTokens' in patch) patch.maxTokens = limits.maxResponseTokens;
  }
  // «Создатель» и «Защитник» вместе не работают: включили один — второй выключается.
  if (patch.creatorMode) patch.defenderMode = false;
  else if (patch.defenderMode) patch.creatorMode = false;
  for (const field of ['notify', 'notifySound', 'brief']) if (field in patch) patch[field] = patch[field] !== false;
  if ('reminders' in patch) patch.reminders = patch.reminders === true;
  if ('webSearch' in patch) patch.webSearch = patch.webSearch === true;
  if ('searchServices' in patch) {
    const chosen = Array.isArray(patch.searchServices) ? patch.searchServices : [];
    patch.searchServices = SERVICE_IDS.filter((id) => chosen.includes(id));
    if (!patch.searchServices.length) throw bad('searchServices', tr('Оставьте хотя бы один сервис поиска или выключите поиск'));
  }
  if ('separateServer' in patch) patch.separateServer = patch.separateServer === true;
  return patch;
}

module.exports = { cleanSettings };
