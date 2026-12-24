'use strict';

/**
 * Часы сводки дня (brief.js): какой сегодня день и как здороваться. Без DOM — проверяется
 * тестом с подставным временем. День меняется в полночь по местному времени.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.BriefDay = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const pad = (n) => String(n).padStart(2, '0');

  /** «2026-12-25» */
  const key = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

  /** Ключ перевода. Ночью — «Добрый вечер»: «Доброй ночи» — это прощание. */
  function hello(d = new Date()) {
    const h = d.getHours();
    return h >= 5 && h < 12 ? 'Доброе утро!' : h >= 12 && h < 18 ? 'Добрый день!' : 'Добрый вечер!';
  }

  /** Пора ли показать саму: seen — день последнего показа. Часы перевели назад — тоже другой день. */
  const due = (seen, d = new Date()) => seen !== key(d);

  return { key, hello, due };
});
