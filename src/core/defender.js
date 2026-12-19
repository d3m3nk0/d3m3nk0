'use strict';

/**
 * Режим «Защитник»: агент помогает с безопасностью устройств, сети и файлов
 * пользователя. Этот модуль — только настройки режима:
 *
 *  - defenderConfig() включает defenderActive и доступ ask; рабочая папка та же;
 *  - вопрос перед командой, записью и MCP не снимают ни «Разрешать всегда», ни
 *    allow из файла правил — это решает checkAction() в rules.js;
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

module.exports = { defenderConfig };
