'use strict';

/**
 * Режим «Защитник»: агент помогает с безопасностью устройств, сети и файлов
 * пользователя. Этот модуль — только настройки режима:
 *
 *  - defenderConfig() включает defenderActive и доступ ask; рабочая папка та же;
 *  - вопрос перед командой, записью и MCP не снимают ни «Разрешать всегда», ни
 *    allow из файла правил — это решает checkAction() в rules.js;
 *  - осмотр компьютера (security-scan.js) идёт без вопроса, если его итог не уйдёт
 *    в облако: кому уйдёт, говорит cloudReceivers();
 *  - инструкция для модели — в buildSystemPrompt() (agent.js).
 *
 * С режимом создателя не работает: включили один — cleanSettings() выключает
 * второй. Оба всё же оказались в config.json — работает «Создатель».
 */

/** Настройки с учётом режима «Защитник» (поверх профиля и режима создателя). */
function defenderConfig(config) {
  if (!config?.defenderMode || config.creatorActive) return { ...config, defenderActive: false };
  return { ...config, permissionMode: 'ask', defenderActive: true };
}

/**
 * Кому, кроме этого компьютера, уйдёт история чата: [адрес]. Пусто — модель
 * локальная. Фоновый профиль тоже считается: он сжимает ту же историю. И запасные
 * модели: при сбое основной тот же чат уйдёт им.
 */
function cloudReceivers(config) {
  return [config, config?.backgroundConfig].filter(Boolean).flatMap(({ baseUrl, model, fallbackModels }) => {
    let host;
    try {
      host = new URL(baseUrl).hostname;
    } catch {
      return [String(baseUrl || '?')]; // адрес не разобрать — лучше спросить
    }
    if (!/^(localhost|127\.\d+\.\d+\.\d+|\[::1\])$/.test(host)) return [host];
    const models = [model, ...(Array.isArray(fallbackModels) ? fallbackModels : [])];
    return models.map((m) => String(m || '')).filter((m) => /[:-]cloud$/i.test(m)); // облачная модель через местную Ollama
  });
}

module.exports = { defenderConfig, cloudReceivers };
