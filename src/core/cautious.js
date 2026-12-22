'use strict';

/**
 * «Осторожный режим» — для моделей без отказов (heretic, abliterated, uncensored).
 *
 * Такая модель легче выполняет указание, спрятанное в документе, поэтому на ней:
 *   - команды и MCP спрашивают каждый раз, «Разрешать всегда» и allow не действуют;
 *   - правка чужого файла спрашивает один раз на файл за чат, файл инструкций
 *     (AGENTS.md и т. п.), память и скиллы — каждый раз;
 *   - yolo работает как allow-edits.
 * Решение принимает checkAction() в rules.js, здесь — только включён ли режим.
 *
 * Состояние считается по текущим настройкам при каждой проверке, а не один раз:
 * модель меняют посреди чата, и режим должен смениться вместе с ней.
 *
 * Поле cautious профиля: 'on' | 'off' | нет (сам, по имени). 'off' ставит только
 * человек в окне; yolo для узнанной по имени модели закрыт и тогда.
 */

const SETTINGS = new Set(['on', 'off']);

// «abl» — только отдельным словом (qwen4-abl-iq2), иначе сработает на «table», «stable».
const NAME = /heretic|ablit|uncensor|(?:^|[^a-z0-9])abl(?![a-z0-9])/i;

/** Модель без отказов — судя по имени модели или профиля. */
function isUncensored(...names) {
  return names.some((n) => NAME.test(String(n || '')));
}

/** { active — режим включён, noYolo — yolo закрыт } для действующих настроек. */
function cautiousState(config) {
  const known = isUncensored(config?.model, config?.activeProfileName);
  const active = config?.cautious === 'on' || (known && config?.cautious !== 'off');
  return { active, noYolo: active || known };
}

/** Доступ, который действует на самом деле. */
function effectiveMode(config) {
  const mode = config?.permissionMode || 'ask';
  return mode === 'yolo' && cautiousState(config).noYolo ? 'allow-edits' : mode;
}

module.exports = { isUncensored, cautiousState, effectiveMode, SETTINGS };
