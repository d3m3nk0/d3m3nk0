'use strict';

/**
 * Перевод интерфейса: русский (исходный), английский, французский.
 *
 * Ключ — сама русская строка, как она написана в коде: tr('Новая сессия').
 * Переменные — в фигурных скобках: tr('Сессия {id} загружена', { id }).
 * Нет перевода — показывается русский текст (и тест полноты словаря падает).
 *
 * Один файл для Node (главный процесс, CLI, ядро) и для окна (обычный <script>,
 * без require): в окне API лежит в window.I18N, словарь — в window.I18N_DICT.
 *
 * Текущий язык — один на процесс: главный процесс и CLI ставят его из
 * config.language, окно — при загрузке настроек и при переключении.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./dict'));
  else root.I18N = factory(root.I18N_DICT);
})(typeof self !== 'undefined' ? self : this, function (ENTRIES) {
  const LANGS = ['ru', 'en', 'fr'];
  const LANG_NAMES = { ru: 'Русский', en: 'English', fr: 'Français' };
  const LOCALES = { ru: 'ru-RU', en: 'en-GB', fr: 'fr-FR' };

  // ru -> { en, fr }. Дубликаты ключей — ошибка словаря (ловит тест).
  const MAP = new Map();
  const DUPLICATES = [];
  for (const [ru, en, fr] of ENTRIES) {
    if (MAP.has(ru)) DUPLICATES.push(ru);
    MAP.set(ru, { en, fr });
  }

  let current = 'ru';

  const normalize = (lang) => (LANGS.includes(lang) ? lang : 'ru');

  function fill(text, vars) {
    if (!vars) return text;
    return text.replace(/\{(\w+)\}/g, (m, k) => (Object.prototype.hasOwnProperty.call(vars, k) ? String(vars[k]) : m));
  }

  /** Перевод на заданный язык. */
  function t(lang, ru, vars) {
    const l = normalize(lang);
    let text = ru;
    if (l !== 'ru') {
      const e = MAP.get(ru);
      if (e && e[l]) text = e[l];
    }
    return fill(text, vars);
  }

  /** Перевод на текущий язык процесса. */
  const tr = (ru, vars) => t(current, ru, vars);

  function setLang(lang) {
    current = normalize(lang);
    return current;
  }

  const getLang = () => current;
  const locale = (lang = current) => LOCALES[normalize(lang)];
  const has = (ru) => MAP.has(ru);
  const missing = (lang) => [...MAP].filter(([, e]) => !e[lang]).map(([ru]) => ru);

  return { LANGS, LANG_NAMES, t, tr, setLang, getLang, locale, has, missing, DUPLICATES, keys: () => [...MAP.keys()] };
});
